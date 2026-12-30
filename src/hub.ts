import { mergeCatalog, type Catalog } from "./catalog.js";
import { recorderPublic, saveConfig, type HubConfig, type RecorderConfig } from "./config.js";
import {
  filterMatches,
  groupByRecorder,
  mergeFiltersForRecorder,
  parseTrpAudioHeader,
  wrapAudio,
  type HubFilter,
} from "./listenHub.js";
import { TrpUpstream } from "./upstream/trp.js";

export interface ClientSession {
  id: string;
  filters: HubFilter[];
  sendJson(msg: unknown): void;
  sendBinary(buf: Buffer): void;
}

/**
 * Owns upstream recorders, the merged catalog, and listen fan-out to clients.
 */
export class Hub {
  readonly upstreams = new Map<string, TrpUpstream>();
  private clients = new Map<string, ClientSession>();
  private catalog: Catalog = { systems: [], talkgroups: [], recorders: [] };
  private catalogVersion = 0;
  private persistPath: string;

  constructor(
    readonly config: HubConfig,
    persistPath = process.env.HUB_CONFIG ?? "config.json",
  ) {
    this.persistPath = persistPath;
    for (const r of config.recorders) this.attachUpstream(r);
  }

  start(): void {
    for (const up of this.upstreams.values()) up.start();
  }

  stop(): void {
    for (const up of this.upstreams.values()) up.stop();
    this.clients.clear();
  }

  health() {
    return {
      ok: true,
      auth: this.config.auth,
      catalogVersion: this.catalogVersion,
      clients: this.clients.size,
      recorders: this.listRecorders(),
    };
  }

  listRecorders() {
    return this.config.recorders.map((r) => {
      const up = this.upstreams.get(r.id);
      return recorderPublic(r, !!up?.connected, up?.version);
    });
  }

  getCatalog(): Catalog {
    return this.catalog;
  }

  /** Add or replace a recorder; persists config and (re)connects. */
  upsertRecorder(rec: RecorderConfig): void {
    const existing = this.config.recorders.findIndex((r) => r.id === rec.id);
    if (existing >= 0) this.config.recorders[existing] = rec;
    else this.config.recorders.push(rec);
    this.persist();

    const old = this.upstreams.get(rec.id);
    if (old) {
      old.stop();
      this.upstreams.delete(rec.id);
    }
    const up = this.attachUpstream(rec);
    up.start();
    this.rebuildCatalog();
    this.syncListens();
  }

  removeRecorder(id: string): boolean {
    const i = this.config.recorders.findIndex((r) => r.id === id);
    if (i < 0) return false;
    this.config.recorders.splice(i, 1);
    this.persist();
    const up = this.upstreams.get(id);
    if (up) {
      up.stop();
      this.upstreams.delete(id);
    }
    for (const c of this.clients.values()) {
      c.filters = c.filters.filter((f) => f.recorder !== id);
    }
    this.rebuildCatalog();
    this.syncListens();
    return true;
  }

  addClient(client: ClientSession): void {
    this.clients.set(client.id, client);
    client.sendJson({
      type: "hello",
      version: "0.1.0",
      api: 1,
      access: "listen",
      capabilities: ["listenFilters", "hub"],
      hub: true,
      auth: this.config.auth,
    });
    client.sendJson({ type: "catalog", version: this.catalogVersion, ...this.catalog });
  }

  removeClient(id: string): void {
    if (!this.clients.delete(id)) return;
    this.syncListens();
  }

  setClientFilters(id: string, filters: HubFilter[]): void {
    const c = this.clients.get(id);
    if (!c) return;
    c.filters = filters.filter((f) => this.upstreams.has(f.recorder) && f.system);
    this.syncListens();
  }

  handleClientMessage(id: string, msg: Record<string, unknown>): void {
    if (msg.type === "listen") {
      if (msg.on === false) {
        this.setClientFilters(id, []);
        return;
      }
      this.setClientFilters(id, normalizeClientFilters(msg));
      return;
    }
    if (msg.type === "ping") {
      this.clients.get(id)?.sendJson({ type: "pong", t: msg.t });
    }
  }

  private persist(): void {
    saveConfig(this.config, this.persistPath);
  }

  private attachUpstream(r: RecorderConfig): TrpUpstream {
    const up = new TrpUpstream(r);
    up.onStatus = () => this.rebuildCatalog();
    up.onCatalog = () => this.rebuildCatalog();
    up.onAudio = (frame) => this.fanoutAudio(up, frame);
    this.upstreams.set(r.id, up);
    return up;
  }

  private rebuildCatalog(): void {
    const snaps = [...this.upstreams.values()].map((u) => u.snapshot());
    this.catalog = mergeCatalog(snaps);
    this.catalogVersion += 1;
    const msg = { type: "catalog", version: this.catalogVersion, ...this.catalog };
    for (const c of this.clients.values()) c.sendJson(msg);
  }

  private syncListens(): void {
    const all = [...this.clients.values()].flatMap((c) => c.filters);
    const byRec = groupByRecorder(all);
    for (const [id, up] of this.upstreams) {
      up.setListen(mergeFiltersForRecorder(byRec.get(id) ?? []));
    }
  }

  private fanoutAudio(up: TrpUpstream, frame: Buffer): void {
    const hdr = parseTrpAudioHeader(frame);
    if (!hdr) return;
    const shortName = up.shortNameForIndex(hdr.systemIndex);
    if (!shortName) return;

    const wrapped = wrapAudio(up.id, shortName, frame);
    for (const c of this.clients.values()) {
      if (filterMatches(c.filters, up.id, shortName, hdr.talkgroup)) {
        c.sendBinary(wrapped);
      }
    }
  }
}

function normalizeClientFilters(msg: Record<string, unknown>): HubFilter[] {
  const out: HubFilter[] = [];
  const filters = msg.filters;
  if (Array.isArray(filters)) {
    for (const f of filters) {
      if (!f || typeof f !== "object") continue;
      const F = f as Record<string, unknown>;
      const recorder = String(F.recorder ?? "");
      const system = String(F.system ?? "");
      if (!recorder || !system) continue;
      const tg = F.talkgroup;
      out.push(
        typeof tg === "number" && Number.isFinite(tg)
          ? { recorder, system, talkgroup: tg }
          : { recorder, system },
      );
    }
    return out;
  }
  const recorder = String(msg.recorder ?? "");
  const system = typeof msg.system === "string" ? msg.system : "";
  if (!recorder || !system) return out;
  const tg = msg.talkgroup;
  out.push(
    typeof tg === "number" && Number.isFinite(tg) ? { recorder, system, talkgroup: tg } : { recorder, system },
  );
  return out;
}
