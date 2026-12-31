import {
  filterCatalog,
  filterHubFilters,
  type PatchIndex,
  type Principal,
  anonymousPrincipal,
} from "./acl.js";
import { mergeCatalog, type Catalog } from "./catalog.js";
import { recorderPublic, type HubConfig, type RecorderConfig } from "./config.js";
import {
  filterMatches,
  groupByRecorder,
  mergeFiltersForRecorder,
  parseTrpAudioHeader,
  wrapAudio,
  type HubFilter,
} from "./listenHub.js";
import type { WebSocket } from "ws";
import type { HubStore } from "./store.js";
import { TrpUpstream, type StandingPatch } from "./upstream/trp.js";

export interface ClientSession {
  id: string;
  principal: Principal;
  /** Upstream listen + PCM fan-out (cards with audio on). */
  filters: HubFilter[];
  /**
   * What live/history/patches to push. Often the same as filters when the
   * console's "only active cards" setting is on; all card talkgroups when off.
   */
  interest: HubFilter[];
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

  constructor(
    readonly config: HubConfig,
    readonly store: HubStore,
  ) {
    // Recorders live in SQLite; config.recorders is the in-memory working set.
    config.recorders = store.listRecorders();
    for (const r of config.recorders) {
      this.store.ensureDefaultGrant(r.id);
      this.attachUpstream(r);
    }
  }

  /** Auth off ⇒ no ACL (full catalog). Auth on ⇒ filter by principal. */
  get aclEnabled(): boolean {
    return this.config.auth !== "off";
  }

  start(): void {
    for (const up of this.upstreams.values()) up.start();
  }

  stop(): void {
    for (const up of this.upstreams.values()) up.stop();
    this.clients.clear();
  }

  health(opts?: { includeRecorders?: boolean }) {
    const includeRecorders = opts?.includeRecorders !== false;
    return {
      ok: true,
      auth: this.config.auth,
      catalogVersion: this.catalogVersion,
      clients: this.clients.size,
      clientFilters: [...this.clients.values()].reduce((n, c) => n + c.filters.length, 0),
      recorderCount: this.config.recorders.length,
      ...(includeRecorders
        ? {
            recorders: this.listRecorders().map((r) => {
              const up = this.upstreams.get(r.id);
              return { ...r, audio: up?.audioStats() };
            }),
          }
        : {}),
    };
  }

  listRecorders() {
    return this.config.recorders.map((r) => {
      const up = this.upstreams.get(r.id);
      return recorderPublic(r, !!up?.connected, up?.version);
    });
  }

  /**
   * Admin list: with auth on, only the caller's own instances (hub admins see all).
   * Never used for anonymous sessions when ACL is enabled — callers must require sign-in first.
   */
  listRecordersFor(user: { id: string; hubAdmin: boolean } | null | undefined) {
    const all = this.listRecorders();
    if (!this.aclEnabled) return all;
    if (!user) return [];
    if (user.hubAdmin) return all;
    return all.filter((r) => r.ownerId === user.id);
  }

  getCatalog(): Catalog {
    return this.catalog;
  }

  catalogFor(principal: Principal): Catalog {
    if (!this.aclEnabled) return this.catalog;
    return filterCatalog(this.catalog, this.store.allGrants(), principal, this.patchesByRecorder());
  }

  /**
   * Unfiltered catalog sliced to the given recorder ids — for the Admin Sharing tree
   * so owners see systems/TGs even when their own listen ACL is narrow.
   */
  catalogForRecorders(recorderIds: readonly string[]): Catalog {
    const want = new Set(recorderIds);
    return {
      recorders: this.catalog.recorders.filter((r) => want.has(r.id)),
      systems: this.catalog.systems.filter((s) => want.has(s.recorder)),
      talkgroups: this.catalog.talkgroups.filter((t) => want.has(t.recorder)),
    };
  }

  /** Whether the principal may hear/see this talkgroup (incl. patch expand). */
  mayAccess(principal: Principal, recorder: string, system: string, talkgroup?: number): boolean {
    if (!this.aclEnabled) return true;
    const filtered = filterHubFilters(
      [{ recorder, system, talkgroup }],
      this.store.allGrants(),
      principal,
      this.catalogTgsByRecorder(),
      this.patchesByRecorder(),
    );
    return filtered.length > 0;
  }

  isOwner(recorderId: string, userId: string | null | undefined): boolean {
    if (!userId) return false;
    const r = this.config.recorders.find((x) => x.id === recorderId);
    return !!r && r.ownerId === userId;
  }

  /** Add or replace a recorder; persists to SQLite and (re)connects. */
  upsertRecorder(rec: RecorderConfig): void {
    const existing = this.config.recorders.findIndex((r) => r.id === rec.id);
    if (existing >= 0) {
      const prev = this.config.recorders[existing];
      this.config.recorders[existing] = {
        ...rec,
        ownerId: rec.ownerId ?? prev.ownerId,
      };
    } else {
      this.config.recorders.push(rec);
      this.store.ensureDefaultGrant(rec.id);
    }
    this.store.upsertRecorder(this.config.recorders.find((r) => r.id === rec.id)!);

    const old = this.upstreams.get(rec.id);
    if (old) {
      old.stop();
      this.upstreams.delete(rec.id);
    }
    const up = this.attachUpstream(this.config.recorders.find((r) => r.id === rec.id)!);
    up.start();
    this.rebuildCatalog();
    this.syncListens();
  }

  /**
   * Attach an outbound bridge agent WebSocket to a bridge-mode recorder.
   * Returns an error string if rejected.
   */
  acceptBridge(recorderId: string, token: string, ws: WebSocket): string | null {
    const rec = this.config.recorders.find((r) => r.id === recorderId);
    if (!rec || rec.mode !== "bridge") return "unknown bridge recorder";
    if (!rec.bridgeToken || rec.bridgeToken !== token) return "invalid bridge token";
    const up = this.upstreams.get(recorderId);
    if (!up) return "recorder not started";
    up.acceptBridge(ws);
    return null;
  }

  removeRecorder(id: string): boolean {
    const i = this.config.recorders.findIndex((r) => r.id === id);
    if (i < 0) return false;
    this.config.recorders.splice(i, 1);
    this.store.removeRecorder(id);
    this.store.removeGrants(id);
    const up = this.upstreams.get(id);
    if (up) {
      up.stop();
      this.upstreams.delete(id);
    }
    for (const c of this.clients.values()) {
      c.filters = c.filters.filter((f) => f.recorder !== id);
      c.interest = c.interest.filter((f) => f.recorder !== id);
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
      user: client.principal.userId
        ? {
            id: client.principal.userId,
            hubAdmin: client.principal.hubAdmin,
          }
        : null,
    });
    const cat = this.catalogFor(client.principal);
    client.sendJson({ type: "catalog", version: this.catalogVersion, ...cat });
  }

  removeClient(id: string): void {
    if (!this.clients.delete(id)) return;
    this.syncListens();
  }

  setClientFilters(id: string, filters: HubFilter[]): void {
    const c = this.clients.get(id);
    if (!c) return;
    let next = filters.filter((f) => this.upstreams.has(f.recorder) && f.system);
    if (this.aclEnabled) {
      next = filterHubFilters(
        next,
        this.store.allGrants(),
        c.principal,
        this.catalogTgsByRecorder(),
        this.patchesByRecorder(),
      );
    }
    c.filters = next;
    this.syncListens();
  }

  setClientInterest(id: string, filters: HubFilter[]): void {
    const c = this.clients.get(id);
    if (!c) return;
    let next = filters.filter((f) => this.upstreams.has(f.recorder) && f.system);
    if (this.aclEnabled) {
      next = filterHubFilters(
        next,
        this.store.allGrants(),
        c.principal,
        this.catalogTgsByRecorder(),
        this.patchesByRecorder(),
      );
    }
    c.interest = next;
    this.pushInterestSnapshot(c);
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
    if (msg.type === "interest") {
      this.setClientInterest(id, normalizeClientFilters(msg));
      return;
    }
    if (msg.type === "callsQuery") {
      void this.handleCallsQuery(id, msg);
      return;
    }
    if (msg.type === "ping") {
      this.clients.get(id)?.sendJson({ type: "pong", t: msg.t });
    }
  }

  /** After grants change, push a fresh filtered catalog to every client. */
  pushCatalogs(): void {
    for (const c of this.clients.values()) {
      c.sendJson({ type: "catalog", version: this.catalogVersion, ...this.catalogFor(c.principal) });
      // Re-clamp interest/listen to the new ACL.
      this.setClientFilters(c.id, c.filters);
      this.setClientInterest(c.id, c.interest);
    }
  }

  private async handleCallsQuery(clientId: string, msg: Record<string, unknown>): Promise<void> {
    const client = this.clients.get(clientId);
    if (!client) return;
    const reqId = msg.id;
    const recorder = String(msg.recorder ?? "");
    const system = typeof msg.system === "string" ? msg.system : undefined;
    const talkgroup = typeof msg.talkgroup === "number" ? msg.talkgroup : undefined;
    const up = this.upstreams.get(recorder);
    if (!up) {
      client.sendJson({ type: "callsResult", id: reqId, recorder, entries: [], error: "Unknown recorder." });
      return;
    }
    if (system && !this.mayAccess(client.principal, recorder, system, talkgroup)) {
      client.sendJson({ type: "callsResult", id: reqId, recorder, entries: [], error: "Not allowed." });
      return;
    }
    const result = await up.queryCalls({
      ...(system ? { system } : {}),
      ...(talkgroup !== undefined ? { talkgroup } : {}),
      ...(typeof msg.limit === "number" ? { limit: msg.limit } : {}),
    });
    let entries = result.entries ?? [];
    if (this.aclEnabled) {
      entries = entries.filter((e) => {
        const sys = e.record.short_name ?? "";
        return sys && this.mayAccess(client.principal, recorder, sys, e.record.talkgroup);
      });
    }
    client.sendJson({ type: "callsResult", id: reqId, recorder, ...result, entries });
  }

  private attachUpstream(r: RecorderConfig): TrpUpstream {
    const up = new TrpUpstream(r);
    up.onStatus = () => this.rebuildCatalog();
    up.onCatalog = () => this.rebuildCatalog();
    up.onLive = () => this.fanoutLive(up);
    up.onHistory = () => {
      for (const c of this.clients.values()) {
        const entries = filterHistory(up.historyEntries(), c.interest, up.id);
        if (!clientWantsRecorder(c.interest, up.id)) continue;
        c.sendJson({ type: "history", recorder: up.id, entries });
      }
    };
    up.onConcluded = (entry) => {
      for (const c of this.clients.values()) {
        if (!entryMatchesInterest(entry, c.interest)) continue;
        c.sendJson({ type: "concluded", recorder: up.id, entry });
      }
    };
    up.onPatches = (system, patches) => {
      for (const c of this.clients.values()) {
        if (!clientWantsSystem(c.interest, up.id, system)) continue;
        c.sendJson({ type: "patches", recorder: up.id, system, patches });
      }
      // Patch links change effective ACL — refresh catalogs when auth is on.
      if (this.aclEnabled) this.pushCatalogs();
    };
    up.onAudio = (frame) => this.fanoutAudio(up, frame);
    this.upstreams.set(r.id, up);
    return up;
  }

  private rebuildCatalog(): void {
    const snaps = [...this.upstreams.values()].map((u) => u.snapshot());
    this.catalog = mergeCatalog(snaps);
    this.catalogVersion += 1;
    for (const c of this.clients.values()) {
      c.sendJson({ type: "catalog", version: this.catalogVersion, ...this.catalogFor(c.principal) });
    }
  }

  private syncListens(): void {
    const all = [...this.clients.values()].flatMap((c) => c.filters);
    const byRec = groupByRecorder(all);
    for (const [id, up] of this.upstreams) {
      up.setListen(mergeFiltersForRecorder(byRec.get(id) ?? []));
    }
  }

  private fanoutLive(up: TrpUpstream): void {
    const snap = up.liveSnapshot();
    for (const c of this.clients.values()) {
      if (!clientWantsRecorder(c.interest, up.id)) continue;
      const calls = snap.calls.filter((call) =>
        c.interest.some(
          (f) =>
            f.recorder === up.id &&
            f.system === call.system &&
            (f.talkgroup === undefined ||
              f.talkgroup === call.talkgroup ||
              (call.patched ?? []).some((p) => p.talkgroup === f.talkgroup)),
        ),
      );
      c.sendJson({
        type: "live",
        recorder: snap.recorder,
        nowS: snap.nowS,
        calls,
        units: snap.units,
      });
    }
  }

  /** After interest changes: current live/history/patches for what it now wants. */
  private pushInterestSnapshot(client: ClientSession): void {
    for (const up of this.upstreams.values()) {
      if (!clientWantsRecorder(client.interest, up.id)) {
        client.sendJson({ type: "live", recorder: up.id, nowS: up.liveSnapshot().nowS, calls: [], units: {} });
        client.sendJson({ type: "history", recorder: up.id, entries: [] });
        continue;
      }
      const snap = up.liveSnapshot();
      const calls = snap.calls.filter((call) =>
        client.interest.some(
          (f) =>
            f.recorder === up.id &&
            f.system === call.system &&
            (f.talkgroup === undefined ||
              f.talkgroup === call.talkgroup ||
              (call.patched ?? []).some((p) => p.talkgroup === f.talkgroup)),
        ),
      );
      client.sendJson({ type: "live", recorder: snap.recorder, nowS: snap.nowS, calls, units: snap.units });
      client.sendJson({
        type: "history",
        recorder: up.id,
        entries: filterHistory(up.historyEntries(), client.interest, up.id),
      });
      for (const { system, patches } of up.allPatches()) {
        if (!clientWantsSystem(client.interest, up.id, system)) continue;
        client.sendJson({ type: "patches", recorder: up.id, system, patches });
      }
    }
  }

  private fanoutAudio(up: TrpUpstream, frame: Buffer): void {
    const hdr = parseTrpAudioHeader(frame);
    if (!hdr) return;

    let shortName = up.shortNameForIndex(hdr.systemIndex);
    if (!shortName) shortName = this.guessSystem(up, hdr.talkgroup);
    if (!shortName) {
      up.noteUnmapped(hdr.systemIndex);
      return;
    }
    up.noteMapped();

    const wrapped = wrapAudio(up.id, shortName, frame);
    for (const c of this.clients.values()) {
      if (filterMatches(c.filters, up.id, shortName, hdr.talkgroup)) {
        c.sendBinary(wrapped);
      }
    }
  }

  private guessSystem(up: TrpUpstream, talkgroup: number): string | undefined {
    const hits = new Set<string>();
    for (const c of this.clients.values()) {
      for (const f of c.filters) {
        if (f.recorder !== up.id) continue;
        if (f.talkgroup !== undefined && f.talkgroup !== talkgroup) continue;
        hits.add(f.system);
      }
    }
    if (hits.size === 1) return [...hits][0];

    const names = up.configShortNames();
    if (hits.size === 0 && names.length === 1) return names[0];
    return undefined;
  }

  private catalogTgsByRecorder(): Map<string, { system: string; talkgroup: number }[]> {
    const m = new Map<string, { system: string; talkgroup: number }[]>();
    for (const t of this.catalog.talkgroups) {
      const list = m.get(t.recorder) ?? [];
      list.push({ system: t.system, talkgroup: t.talkgroup });
      m.set(t.recorder, list);
    }
    return m;
  }

  private patchesByRecorder(): Map<string, PatchIndex> {
    const out = new Map<string, PatchIndex>();
    for (const [id, up] of this.upstreams) {
      out.set(id, patchesToIndex(up.allPatches()));
    }
    return out;
  }
}

function patchesToIndex(rows: { system: string; patches: StandingPatch[] }[]): PatchIndex {
  const idx: PatchIndex = new Map();
  for (const { system, patches } of rows) {
    const groups: number[][] = [];
    for (const p of patches) {
      const nums = [p.supergroup.talkgroup, ...p.members.map((m) => m.talkgroup)];
      groups.push([...new Set(nums)]);
    }
    if (groups.length) idx.set(system, groups);
  }
  return idx;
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

function clientWantsRecorder(interest: readonly HubFilter[], recorder: string): boolean {
  return interest.some((f) => f.recorder === recorder);
}

function clientWantsSystem(interest: readonly HubFilter[], recorder: string, system: string): boolean {
  return interest.some((f) => f.recorder === recorder && f.system === system);
}

function entryMatchesInterest(
  entry: { recorder: string; record: { short_name?: string; talkgroup: number; patched_talkgroups?: number[] } },
  interest: readonly HubFilter[],
): boolean {
  const system = entry.record.short_name ?? "";
  if (!system) return false;
  return interest.some((f) => {
    if (f.recorder !== entry.recorder || f.system !== system) return false;
    if (f.talkgroup === undefined) return true;
    if (f.talkgroup === entry.record.talkgroup) return true;
    return (entry.record.patched_talkgroups ?? []).includes(f.talkgroup);
  });
}

function filterHistory<T extends { recorder: string; record: { short_name?: string; talkgroup: number; patched_talkgroups?: number[] } }>(
  entries: readonly T[],
  interest: readonly HubFilter[],
  recorder: string,
): T[] {
  if (!clientWantsRecorder(interest, recorder)) return [];
  return entries.filter((e) => entryMatchesInterest(e, interest));
}

// Re-export for tests / callers that need a default principal.
export { anonymousPrincipal };
