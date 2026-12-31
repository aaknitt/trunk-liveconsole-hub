import WebSocket from "ws";
import {
  BRIDGE_API,
  parseBridgeJson,
  unpackAudioBinary,
  type BridgeChannel,
} from "../bridgeProtocol.js";
import {
  fromTrpConfig,
  talkgroupsFromTrp,
  type CatalogTalkgroup,
  type RecorderSnapshot,
} from "../catalog.js";
import { parseStoredCall, parseStoredCalls, type HubCallEntry } from "../calls.js";
import type { RecorderConfig } from "../config.js";
import type { UpstreamListen } from "../listenHub.js";
import { parseTrpCalls, type LiveCall, type LiveSnapshot } from "../live.js";
import { recorderHttpBase } from "../urls.js";
import {
  compileUnitNames,
  parseUnitAliases,
  resolveUnitName,
  withUnitName,
  type UnitNameRow,
  type UnitNamesMode,
} from "../unitNames.js";

type MsgHandler = (msg: Record<string, unknown>) => void;
type BinHandler = (buf: Buffer) => void;
type StatusHandler = () => void;
type LiveHandler = () => void;
type HistoryHandler = () => void;
type ConcludedHandler = (entry: HubCallEntry) => void;
type PatchesHandler = (system: string, patches: unknown[]) => void;

export interface StandingPatch {
  supergroup: { talkgroup: number; alphaTag?: string };
  members: { talkgroup: number; alphaTag?: string }[];
}

const HISTORY_LIMIT = 200;

interface SystemRef {
  shortName: string;
  name?: string;
  id?: number;
  enabled?: boolean;
  unitNames?: { mode?: UnitNamesMode | string };
}

export interface UpstreamAudioStats {
  framesIn: number;
  framesMapped: number;
  framesUnmapped: number;
  lastUnmappedIndex?: number;
  indexMapSize: number;
  listening: boolean;
}

/**
 * One Trunk Recorder Pro upstream: a control socket (catalog) and a listen socket (audio).
 * No browser Origin — allowed as a non-browser client.
 */
export class TrpUpstream {
  connected = false;
  version?: string;
  capabilities: string[] = [];
  private config: { systems?: SystemRef[]; conventional?: SystemRef[] } | null = null;
  private talkgroupRows = new Map<string, CatalogTalkgroup[]>();
  /** status.systemNames[i] / status.systems[].index → shortName (audio header uses the index). */
  private indexToShort = new Map<number, string>();
  private liveCalls: LiveCall[] = [];
  private liveNowS = 0;
  /** system → unit name rows (exact + regex), as TRP `unitNames` messages. */
  private unitNameRows = new Map<string, UnitNameRow[]>();
  /** system → compiled rows (lazy; cleared when rows change). */
  private unitNameCompiled = new Map<string, [RegExp, string][]>();
  /** system → OTA talker aliases (`units` CSV + `unitAlias`). */
  private unitAliases = new Map<string, Map<number, string>>();
  private history: HubCallEntry[] = [];
  private patches = new Map<string, StandingPatch[]>();
  private queryWait = new Map<number, (r: { entries: HubCallEntry[]; next?: string; error?: string }) => void>();
  private nextQueryId = 1;

  private control: WebSocket | null = null;
  private audio: WebSocket | null = null;
  private controlTimer: ReturnType<typeof setTimeout> | null = null;
  private audioTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private lastListen: string = "";
  private audioGreeted = false;
  /** Latest listen apply waiting for the audio socket's hello. */
  private pendingListen: (() => void) | null = null;

  /** Outbound bridge agent WebSocket (bridge mode). */
  private bridge: WebSocket | null = null;
  private bridgeHttpWait = new Map<
    number,
    {
      resolve: (r: { status: number; contentType?: string; body: Buffer; error?: string }) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private nextBridgeHttpId = 1;

  private framesIn = 0;
  private framesMapped = 0;
  private framesUnmapped = 0;
  private lastUnmappedIndex?: number;
  private unmappedLogAt = 0;

  onStatus: StatusHandler | null = null;
  onCatalog: StatusHandler | null = null;
  onLive: LiveHandler | null = null;
  onHistory: HistoryHandler | null = null;
  onConcluded: ConcludedHandler | null = null;
  onPatches: PatchesHandler | null = null;
  onAudio: BinHandler | null = null;
  onControlMessage: MsgHandler | null = null;

  constructor(readonly cfg: RecorderConfig) {}

  get id(): string {
    return this.cfg.id;
  }

  get mode(): "pull" | "bridge" {
    return this.cfg.mode === "bridge" ? "bridge" : "pull";
  }

  start(): void {
    this.closed = false;
    if (this.mode === "bridge") {
      // Wait for an agent on /bridge; no outbound dial.
      return;
    }
    this.openControl();
  }

  stop(): void {
    this.closed = true;
    if (this.controlTimer) clearTimeout(this.controlTimer);
    if (this.audioTimer) clearTimeout(this.audioTimer);
    this.controlTimer = this.audioTimer = null;
    this.pendingListen = null;
    this.control?.close();
    this.audio?.close();
    this.control = this.audio = null;
    this.detachBridge("upstream stopped");
    this.connected = false;
    this.audioGreeted = false;
  }

  /** True when a bridge agent is currently attached (bridge mode). */
  get bridgeAttached(): boolean {
    return !!this.bridge && this.bridge.readyState === WebSocket.OPEN;
  }

  /**
   * Attach an authenticated outbound bridge WebSocket. Replaces any previous bridge.
   * The first JSON message (bridgeHello) was already consumed by the server.
   */
  acceptBridge(ws: WebSocket): void {
    if (this.mode !== "bridge") {
      ws.close(4000, "recorder is pull mode");
      return;
    }
    this.detachBridge("replaced");
    this.bridge = ws;
    this.connected = false;
    this.audioGreeted = false;
    this.pendingListen = null;

    ws.send(
      JSON.stringify({
        type: "bridgeWelcome",
        api: BRIDGE_API,
        recorderId: this.id,
      }),
    );

    ws.on("message", (data, isBinary) => {
      if (isBinary) {
        const frame = unpackAudioBinary(Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer));
        if (!frame) return;
        this.framesIn += 1;
        this.onAudio?.(frame);
        return;
      }
      const msg = parseBridgeJson(data.toString());
      if (!msg) return;
      this.handleBridgeMessage(msg);
    });

    ws.on("close", () => {
      if (this.bridge === ws) {
        this.bridge = null;
        const was = this.connected;
        this.connected = false;
        this.audioGreeted = false;
        this.failBridgeHttp("bridge disconnected");
        if (was) this.onStatus?.();
      }
    });

    ws.on("error", () => {
      // close handler clears state
    });
  }

  snapshot(): RecorderSnapshot {
    const { systems, talkgroups } = fromTrpConfig(this.id, this.config, this.talkgroupRows);
    return {
      id: this.id,
      ...(this.cfg.label ? { label: this.cfg.label } : {}),
      connected: this.connected,
      ...(this.version ? { version: this.version } : {}),
      capabilities: [...this.capabilities],
      systems,
      talkgroups,
    };
  }

  shortNameForIndex(index: number): string | undefined {
    return this.indexToShort.get(index);
  }

  liveSnapshot(): LiveSnapshot {
    // Resolve labels for every radio on the air (and known aliases) like client.js unitName.
    const units: Record<string, Record<string, string>> = {};
    const need = new Map<string, Set<number>>();
    const add = (system: string, unit: number) => {
      let set = need.get(system);
      if (!set) need.set(system, (set = new Set()));
      set.add(unit);
    };
    for (const call of this.liveCalls) for (const u of call.sources) add(call.system, u);
    for (const [sys, map] of this.unitAliases) for (const u of map.keys()) add(sys, u);
    for (const [sys, rows] of this.unitNameRows) {
      for (const r of rows) {
        if (r.unit.startsWith("/")) continue;
        const n = Number(r.unit);
        if (Number.isFinite(n)) add(sys, n);
      }
    }
    for (const [sys, set] of need) {
      const out: Record<string, string> = {};
      for (const u of set) {
        const name = this.unitName(sys, u);
        if (name) out[String(u)] = name;
      }
      if (Object.keys(out).length) units[sys] = out;
    }
    return { recorder: this.id, nowS: this.liveNowS, calls: this.liveCalls, units };
  }

  /** Display name for a radio — same rules as Live Console / client.js `unitName`. */
  unitName(system: string, unit: number): string {
    let compiled = this.unitNameCompiled.get(system);
    if (!compiled) {
      compiled = compileUnitNames(this.unitNameRows.get(system) ?? []);
      this.unitNameCompiled.set(system, compiled);
    }
    const alias = this.unitAliases.get(system)?.get(unit);
    const mode = this.unitNamesMode(system);
    return resolveUnitName(mode, compiled, alias, unit);
  }

  private unitNamesMode(system: string): UnitNamesMode | string | undefined {
    const list = [...(this.config?.systems ?? []), ...(this.config?.conventional ?? [])];
    return list.find((s) => s.shortName === system)?.unitNames?.mode;
  }

  historyEntries(): HubCallEntry[] {
    return this.history;
  }

  patchesOf(system: string): StandingPatch[] {
    return this.patches.get(system) ?? [];
  }

  allPatches(): { system: string; patches: StandingPatch[] }[] {
    return [...this.patches.entries()].map(([system, patches]) => ({ system, patches }));
  }

  httpBase(): string {
    if (this.mode === "bridge") return "";
    return recorderHttpBase(this.cfg.url);
  }

  token(): string | undefined {
    return this.cfg.token;
  }

  /** Fetch a call file via the bridge agent (bridge mode) or return null to use HTTP. */
  async fetchCallFile(
    relPath: string,
    ext: string,
  ): Promise<{ status: number; contentType?: string; body: Buffer; error?: string } | null> {
    if (this.mode !== "bridge") return null;
    if (!this.bridge || this.bridge.readyState !== WebSocket.OPEN) {
      return { status: 502, body: Buffer.alloc(0), error: "bridge not connected" };
    }
    const encoded = relPath.split("/").map(encodeURIComponent).join("/");
    const path = `/calls/${encoded}.${ext}`;
    const id = this.nextBridgeHttpId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.bridgeHttpWait.delete(id);
        resolve({ status: 504, body: Buffer.alloc(0), error: "bridge http timeout" });
      }, 30000);
      this.bridgeHttpWait.set(id, { resolve, timer });
      this.bridgeSend({ type: "httpGet", id, path });
    });
  }

  /** Ask the recorder's call store (needs `calls` capability). */
  queryCalls(query: { system?: string; talkgroup?: number; limit?: number }): Promise<{ entries: HubCallEntry[]; next?: string; error?: string }> {
    if (!this.capabilities.includes("calls")) {
      return Promise.resolve({ entries: [], error: "This recorder has no call store (no calls capability)." });
    }
    if (!this.controlOpen()) {
      return Promise.resolve({ entries: [], error: "Recorder not connected." });
    }
    const id = this.nextQueryId++;
    return new Promise((resolve) => {
      this.queryWait.set(id, resolve);
      this.sendControlJson({ type: "callsQuery", id, ...query });
      setTimeout(() => {
        if (this.queryWait.has(id)) {
          this.queryWait.delete(id);
          resolve({ entries: [], error: "Call store query timed out." });
        }
      }, 15000);
    });
  }

  /** Short names known from config (fallback when status hasn't mapped an index yet). */
  configShortNames(): string[] {
    const out: string[] = [];
    for (const s of this.config?.systems ?? []) {
      if (s.shortName) out.push(s.shortName);
    }
    for (const s of this.config?.conventional ?? []) {
      if (s.shortName) out.push(s.shortName);
    }
    return out;
  }

  audioStats(): UpstreamAudioStats {
    return {
      framesIn: this.framesIn,
      framesMapped: this.framesMapped,
      framesUnmapped: this.framesUnmapped,
      ...(this.lastUnmappedIndex !== undefined ? { lastUnmappedIndex: this.lastUnmappedIndex } : {}),
      indexMapSize: this.indexToShort.size,
      listening: this.lastListen !== "" && this.lastListen !== "off",
    };
  }

  noteMapped(): void {
    this.framesMapped += 1;
  }

  noteUnmapped(index: number): void {
    this.framesUnmapped += 1;
    this.lastUnmappedIndex = index;
    const now = Date.now();
    if (now - this.unmappedLogAt > 5000) {
      this.unmappedLogAt = now;
      console.warn(
        `[${this.id}] dropping audio: no short name for system index ${index} (map size ${this.indexToShort.size})`,
      );
    }
  }

  /** Apply the union listen for this recorder (opens the audio socket when needed). */
  setListen(want: UpstreamListen | false): void {
    const key = want === false ? "off" : JSON.stringify(want);
    if (key === this.lastListen) return;
    this.lastListen = key;

    if (want === false) {
      this.pendingListen = null;
      if (this.audioOpen()) {
        this.sendAudioJson({ type: "listen", on: false, system: null, talkgroup: null });
      }
      this.closeAudioSocket();
      this.audioGreeted = false;
      return;
    }

    this.ensureAudio(() => {
      if (!this.audioOpen()) return;
      // Only send `filters` when the recorder advertises listenFilters. Older / mixed
      // builds parse that field and reject string short names (`expected u32`), which
      // kills the whole listen. Without it: one system/talkgroup (or null = all), and
      // the hub filters on fan-out.
      const multi = this.capabilities.includes("listenFilters");
      const msg: Record<string, unknown> = {
        type: "listen",
        on: true,
        // PCM for the built-in HTML client (Opus later when the client can decode it).
        system: want.system,
        talkgroup: want.talkgroup,
      };
      if (multi) msg.filters = want.filters;
      this.sendAudioJson(msg);
    });
  }

  private wsUrl(): string {
    const u = new URL(this.cfg.url);
    if (this.cfg.token) u.searchParams.set("token", this.cfg.token);
    return u.toString();
  }

  private controlOpen(): boolean {
    if (this.mode === "bridge") return this.bridgeAttached && this.connected;
    return !!this.control && this.control.readyState === WebSocket.OPEN;
  }

  private audioOpen(): boolean {
    if (this.mode === "bridge") return this.bridgeAttached && this.audioGreeted;
    return !!this.audio && this.audio.readyState === WebSocket.OPEN;
  }

  private sendControlJson(msg: Record<string, unknown>): void {
    if (this.mode === "bridge") {
      this.bridgeSend({ type: "up", ch: "control", msg });
      return;
    }
    if (this.control?.readyState === WebSocket.OPEN) this.control.send(JSON.stringify(msg));
  }

  private sendAudioJson(msg: Record<string, unknown>): void {
    if (this.mode === "bridge") {
      this.bridgeSend({ type: "up", ch: "audio", msg });
      return;
    }
    if (this.audio?.readyState === WebSocket.OPEN) this.audio.send(JSON.stringify(msg));
  }

  private bridgeSend(msg: Record<string, unknown>): void {
    if (this.bridge?.readyState === WebSocket.OPEN) this.bridge.send(JSON.stringify(msg));
  }

  private closeAudioSocket(): void {
    if (this.mode === "bridge") {
      this.bridgeSend({ type: "closeAudio" });
      this.audioGreeted = false;
      return;
    }
    this.audio?.close();
    this.audio = null;
  }

  private detachBridge(reason: string): void {
    this.failBridgeHttp(reason);
    if (this.bridge) {
      try {
        this.bridge.close();
      } catch {
        /* ignore */
      }
      this.bridge = null;
    }
  }

  private failBridgeHttp(error: string): void {
    for (const [id, w] of this.bridgeHttpWait) {
      clearTimeout(w.timer);
      w.resolve({ status: 502, body: Buffer.alloc(0), error });
      this.bridgeHttpWait.delete(id);
    }
  }

  private handleBridgeMessage(msg: Record<string, unknown>): void {
    switch (msg.type) {
      case "up": {
        const ch = msg.ch as BridgeChannel;
        const inner = msg.msg;
        if (!inner || typeof inner !== "object") return;
        const m = inner as Record<string, unknown>;
        if (ch === "control") {
          this.handleControl(m);
          this.onControlMessage?.(m);
        } else if (ch === "audio") {
          if (m.type === "status") this.ingestStatusMessage(m);
          if (m.type === "hello" && !this.audioGreeted) {
            this.audioGreeted = true;
            const go = this.pendingListen;
            this.pendingListen = null;
            go?.();
          }
        }
        break;
      }
      case "httpResult": {
        const id = Number(msg.id);
        const wait = this.bridgeHttpWait.get(id);
        if (!wait) break;
        this.bridgeHttpWait.delete(id);
        clearTimeout(wait.timer);
        const status = Number(msg.status) || 502;
        const contentType = typeof msg.contentType === "string" ? msg.contentType : undefined;
        const error = typeof msg.error === "string" ? msg.error : undefined;
        let body = Buffer.alloc(0);
        if (typeof msg.body === "string" && msg.body) {
          try {
            body = Buffer.from(msg.body, "base64");
          } catch {
            body = Buffer.alloc(0);
          }
        }
        wait.resolve({ status, contentType, body, error });
        break;
      }
      default:
        break;
    }
  }

  private openControl(): void {
    if (this.closed) return;
    if (this.mode === "bridge") return;
    const ws = new WebSocket(this.wsUrl());
    this.control = ws;

    ws.on("open", () => {
      // wait for hello
    });

    ws.on("message", (data, isBinary) => {
      if (isBinary) return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(data.toString()) as Record<string, unknown>;
      } catch {
        return;
      }
      this.handleControl(msg);
      this.onControlMessage?.(msg);
    });

    ws.on("close", () => {
      if (this.control === ws) this.control = null;
      const was = this.connected;
      this.connected = false;
      if (was) this.onStatus?.();
      this.scheduleControl();
    });

    ws.on("error", () => {
      // close will reconnect
    });
  }

  private scheduleControl(): void {
    if (this.closed || this.controlTimer) return;
    this.controlTimer = setTimeout(() => {
      this.controlTimer = null;
      this.openControl();
    }, 3000);
  }

  private handleControl(msg: Record<string, unknown>): void {
    switch (msg.type) {
      case "hello": {
        this.version = typeof msg.version === "string" ? msg.version : undefined;
        this.capabilities = Array.isArray(msg.capabilities) ? (msg.capabilities as string[]) : [];
        this.connected = true;
        this.onStatus?.();
        this.resumeListenAfterConnect();
        break;
      }
      case "config": {
        const c = msg.config as { systems?: SystemRef[]; conventional?: SystemRef[] } | undefined;
        this.config = c ?? null;
        this.subscribeDecode();
        this.onCatalog?.();
        break;
      }
      case "history": {
        this.history = parseStoredCalls(this.id, msg.entries).slice(0, HISTORY_LIMIT);
        this.onHistory?.();
        break;
      }
      case "concluded": {
        const entry = parseStoredCall(this.id, msg.entry);
        if (entry) {
          this.history = [entry, ...this.history.filter((e) => e.path !== entry.path)].slice(0, HISTORY_LIMIT);
          this.onConcluded?.(entry);
        }
        break;
      }
      case "decodeDetail": {
        const system = String(msg.system ?? "");
        if (!system) break;
        const patches = parsePatches(msg.patches);
        if (patches.length) this.patches.set(system, patches);
        else this.patches.delete(system);
        this.onPatches?.(system, patches);
        break;
      }
      case "callsResult": {
        const id = Number(msg.id);
        const resolve = this.queryWait.get(id);
        if (!resolve) break;
        this.queryWait.delete(id);
        resolve({
          entries: parseStoredCalls(this.id, msg.entries),
          ...(typeof msg.next === "string" ? { next: msg.next } : {}),
          ...(typeof msg.error === "string" ? { error: msg.error } : {}),
        });
        break;
      }
      case "talkgroups": {
        const system = String(msg.system ?? "");
        const rows = Array.isArray(msg.talkgroups) ? (msg.talkgroups as Parameters<typeof talkgroupsFromTrp>[2]) : [];
        this.talkgroupRows.set(system, talkgroupsFromTrp(this.id, system, rows));
        this.onCatalog?.();
        break;
      }
      case "status": {
        this.ingestStatusMessage(msg);
        break;
      }
      case "unitNames": {
        const system = String(msg.system ?? "");
        if (!system || !Array.isArray(msg.unitNames)) break;
        const rows: UnitNameRow[] = [];
        for (const row of msg.unitNames) {
          if (!row || typeof row !== "object") continue;
          const r = row as { unit?: unknown; name?: unknown };
          const unit = typeof r.unit === "string" || typeof r.unit === "number" ? String(r.unit) : "";
          const name = typeof r.name === "string" ? r.name.trim() : "";
          if (!unit || !name) continue;
          rows.push({ unit, name });
        }
        this.unitNameRows.set(system, rows);
        this.unitNameCompiled.delete(system);
        this.onLive?.();
        break;
      }
      case "unitNameEdited": {
        const system = String(msg.system ?? "");
        const unit = Number(msg.unit);
        if (!system || !Number.isFinite(unit)) break;
        const name = typeof msg.name === "string" ? msg.name : "";
        this.unitNameRows.set(system, withUnitName(this.unitNameRows.get(system) ?? [], unit, name));
        this.unitNameCompiled.delete(system);
        this.onLive?.();
        break;
      }
      case "units": {
        const system = String(msg.system ?? "");
        const csv = typeof msg.csv === "string" ? msg.csv : "";
        if (!system || !csv) break;
        const parsed = parseUnitAliases(csv);
        const map = new Map<number, string>();
        for (const [u, alias] of Object.entries(parsed)) map.set(Number(u), alias);
        this.unitAliases.set(system, map);
        this.onLive?.();
        break;
      }
      case "unitAlias": {
        const system = String(msg.system ?? "");
        const unit = Number(msg.unit);
        const alias = typeof msg.alias === "string" ? msg.alias.trim() : "";
        if (!system || !Number.isFinite(unit) || !alias) break;
        const map = this.unitAliases.get(system) ?? new Map<number, string>();
        map.set(unit, alias);
        this.unitAliases.set(system, map);
        this.onLive?.();
        break;
      }
      default:
        break;
    }
  }

  private ingestStatusMessage(msg: Record<string, unknown>): void {
    this.ingestStatus(msg.status);
    if (msg.status && typeof msg.status === "object") {
      const nowS = (msg.status as { nowS?: unknown }).nowS;
      if (typeof nowS === "number") this.liveNowS = nowS;
    }
    this.liveCalls = parseTrpCalls(msg.calls, this.indexToShort);
    this.onLive?.();
  }

  /** Prefer status.systemNames[i]; also take status.systems[].index + shortName. */
  private ingestStatus(raw: unknown): void {
    if (!raw || typeof raw !== "object") return;
    const status = raw as {
      systemNames?: unknown;
      systems?: { shortName?: string; index?: number; name?: string }[];
    };

    const next = new Map<number, string>();

    if (Array.isArray(status.systemNames)) {
      status.systemNames.forEach((name, i) => {
        if (typeof name === "string" && name) next.set(i, name);
      });
    }

    if (Array.isArray(status.systems)) {
      for (const s of status.systems) {
        if (typeof s.shortName === "string" && typeof s.index === "number") {
          next.set(s.index, s.shortName);
        }
      }
    }

    if (next.size > 0) this.indexToShort = next;
  }

  private ensureAudio(then: () => void): void {
    this.pendingListen = then;

    if (this.mode === "bridge") {
      if (!this.bridgeAttached) return;
      if (this.audioGreeted) {
        const go = this.pendingListen;
        this.pendingListen = null;
        go();
        return;
      }
      this.bridgeSend({ type: "openAudio" });
      return;
    }

    if (this.audio?.readyState === WebSocket.OPEN && this.audioGreeted) {
      const go = this.pendingListen;
      this.pendingListen = null;
      go();
      return;
    }

    if (this.audio && (this.audio.readyState === WebSocket.CONNECTING || this.audio.readyState === WebSocket.OPEN)) {
      // Wait for hello (OPEN without greet) or for open+hello (CONNECTING).
      return;
    }

    const ws = new WebSocket(this.wsUrl());
    this.audio = ws;
    this.audioGreeted = false;

    ws.on("open", () => {
      // wait for hello before listen
    });

    ws.on("message", (data, isBinary) => {
      if (isBinary) {
        this.framesIn += 1;
        this.onAudio?.(Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer));
        return;
      }
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(data.toString()) as Record<string, unknown>;
      } catch {
        return;
      }
      if (msg.type === "status") {
        this.ingestStatusMessage(msg);
      }
      if (msg.type === "hello" && !this.audioGreeted) {
        this.audioGreeted = true;
        const go = this.pendingListen;
        this.pendingListen = null;
        go?.();
      }
    });

    ws.on("close", () => {
      if (this.audio === ws) this.audio = null;
      this.audioGreeted = false;
      if (!this.closed && this.lastListen !== "off" && this.lastListen !== "") {
        this.scheduleAudio();
      }
    });

    ws.on("error", () => {});
  }

  private scheduleAudio(): void {
    if (this.closed || this.audioTimer) return;
    this.audioTimer = setTimeout(() => {
      this.audioTimer = null;
      const want = this.lastListen === "off" || this.lastListen === "" ? false : (JSON.parse(this.lastListen) as UpstreamListen);
      this.lastListen = ""; // force re-apply
      this.setListen(want);
    }, 3000);
  }

  /** Ask for decode detail (patches) on every configured system. */
  private subscribeDecode(): void {
    if (!this.controlOpen()) return;
    const names = this.configShortNames();
    if (!names.length) return;
    this.sendControlJson({ type: "subscribe", topics: names.map((s) => `decode:${s}`) });
  }

  /** After (re)connect, force-apply the last listen if clients still want audio. */
  private resumeListenAfterConnect(): void {
    if (!this.lastListen || this.lastListen === "off") return;
    const want = JSON.parse(this.lastListen) as UpstreamListen;
    this.lastListen = "";
    this.setListen(want);
  }
}

function parsePatches(raw: unknown): StandingPatch[] {
  if (!Array.isArray(raw)) return [];
  const out: StandingPatch[] = [];
  for (const p of raw) {
    if (!p || typeof p !== "object") continue;
    const P = p as Record<string, unknown>;
    const sg = P.supergroup;
    if (!sg || typeof sg !== "object") continue;
    const S = sg as Record<string, unknown>;
    const tg = Number(S.talkgroup);
    if (!Number.isFinite(tg)) continue;
    const members = Array.isArray(P.members)
      ? P.members
          .map((m) => {
            if (!m || typeof m !== "object") return null;
            const M = m as Record<string, unknown>;
            const mtg = Number(M.talkgroup);
            if (!Number.isFinite(mtg)) return null;
            return {
              talkgroup: mtg,
              ...(typeof M.alphaTag === "string" ? { alphaTag: M.alphaTag } : {}),
            };
          })
          .filter((x): x is NonNullable<typeof x> => !!x)
      : [];
    out.push({
      supergroup: {
        talkgroup: tg,
        ...(typeof S.alphaTag === "string" ? { alphaTag: S.alphaTag } : {}),
      },
      members,
    });
  }
  return out;
}
