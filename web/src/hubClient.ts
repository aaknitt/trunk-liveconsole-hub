import type { CallEntry, StandingPatch } from "trunk-liveconsole";

export type HubFilter = { recorder: string; system: string; talkgroup?: number };

export type Catalog = {
  version?: number;
  systems: { recorder: string; shortName: string; name?: string }[];
  talkgroups: {
    recorder: string;
    system: string;
    talkgroup: number;
    alphaTag?: string;
    description?: string;
    tag?: string;
    group?: string;
  }[];
  recorders: { id: string; label?: string; connected: boolean; version?: string; capabilities?: string[] }[];
};

export type LiveCall = {
  id: number;
  system: string;
  talkgroup: number;
  alphaTag?: string;
  freqHz?: number;
  state?: string;
  reason?: string | null;
  encrypted?: boolean;
  decrypted?: boolean;
  emergency?: boolean;
  startS?: number;
  sources: number[];
  patched?: { talkgroup: number; alphaTag?: string }[];
};

export type LiveSnapshot = {
  recorder: string;
  nowS: number;
  calls: LiveCall[];
  units: Record<string, Record<string, string>>;
};

export type ChunkHandler = (info: {
  recorder: string;
  system: string;
  talkgroup: number;
  callId: number;
  pcm: Float32Array;
}) => void;

/** WebSocket to the hub: catalog, live calls, history, patches, and hub-wrapped PCM. */
export class HubClient {
  private ws: WebSocket | null = null;
  private filters: HubFilter[] = [];
  private interest: HubFilter[] = [];
  private retries = 0;
  private nextId = 1;
  private asked = new Map<number, (r: { entries: CallEntry[]; next?: string; error?: string }) => void>();

  catalog: Catalog = { systems: [], talkgroups: [], recorders: [] };
  live = new Map<string, LiveSnapshot>();
  history = new Map<string, CallEntry[]>();
  /** `recorder|system` → patches */
  patches = new Map<string, StandingPatch[]>();
  connected = false;
  onChange: (() => void) | null = null;
  onChunk: ChunkHandler | null = null;

  connect(): void {
    const u = new URL("/ws", location.href);
    u.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(u);
    ws.binaryType = "arraybuffer";
    this.ws = ws;

    ws.onopen = () => {
      this.connected = true;
      this.retries = 0;
      this.pushListen();
      this.pushInterest();
      this.onChange?.();
    };
    ws.onclose = () => {
      this.connected = false;
      this.ws = null;
      this.onChange?.();
      const delay = Math.min(8000, 500 * 2 ** this.retries++);
      setTimeout(() => this.connect(), delay);
    };
    ws.onerror = () => {};
    ws.onmessage = (ev) => {
      if (typeof ev.data !== "string") {
        this.handleBinary(ev.data as ArrayBuffer);
        return;
      }
      this.handleJson(JSON.parse(ev.data) as Record<string, unknown>);
    };
  }

  setFilters(filters: HubFilter[]): void {
    this.filters = filters;
    this.pushListen();
  }

  setInterest(filters: HubFilter[]): void {
    this.interest = filters;
    this.pushInterest();
  }

  private pushInterest(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify({ type: "interest", filters: this.interest }));
  }

  queryCalls(query: {
    recorder: string;
    system?: string;
    talkgroup?: number;
    limit?: number;
  }): Promise<{ entries: CallEntry[]; next?: string; error?: string }> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.resolve({ entries: [], error: "Hub not connected." });
    }
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.asked.set(id, resolve);
      this.ws!.send(JSON.stringify({ type: "callsQuery", id, ...query }));
      setTimeout(() => {
        if (this.asked.has(id)) {
          this.asked.delete(id);
          resolve({ entries: [], error: "Call store query timed out." });
        }
      }, 16000);
    });
  }

  callUrl(entry: { recorder: string; path: string }, ext: "wav" | "m4a" | "json" = "wav"): string {
    const encoded = entry.path.split("/").map(encodeURIComponent).join("/");
    return `/api/recorders/${encodeURIComponent(entry.recorder)}/calls/${encoded}.${ext}`;
  }

  historyOf(recorder: string): CallEntry[] {
    return this.history.get(recorder) ?? [];
  }

  private pushListen(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    if (this.filters.length === 0) {
      this.ws.send(JSON.stringify({ type: "listen", on: false }));
      return;
    }
    this.ws.send(JSON.stringify({ type: "listen", on: true, filters: this.filters }));
  }

  private handleJson(msg: Record<string, unknown>): void {
    if (msg.type === "catalog") {
      this.catalog = {
        version: msg.version as number | undefined,
        systems: (msg.systems as Catalog["systems"]) ?? [],
        talkgroups: (msg.talkgroups as Catalog["talkgroups"]) ?? [],
        recorders: (msg.recorders as Catalog["recorders"]) ?? [],
      };
      this.onChange?.();
      return;
    }
    if (msg.type === "live" && typeof msg.recorder === "string") {
      this.live.set(msg.recorder, {
        recorder: msg.recorder,
        nowS: typeof msg.nowS === "number" ? msg.nowS : 0,
        calls: Array.isArray(msg.calls) ? (msg.calls as LiveSnapshot["calls"]) : [],
        units: msg.units && typeof msg.units === "object" ? (msg.units as LiveSnapshot["units"]) : {},
      });
      this.onChange?.();
      return;
    }
    if (msg.type === "history" && typeof msg.recorder === "string") {
      this.history.set(msg.recorder, Array.isArray(msg.entries) ? (msg.entries as CallEntry[]) : []);
      this.onChange?.();
      return;
    }
    if (msg.type === "concluded" && typeof msg.recorder === "string" && msg.entry) {
      const entry = msg.entry as CallEntry;
      const prev = this.history.get(msg.recorder) ?? [];
      this.history.set(msg.recorder, [entry, ...prev.filter((e) => e.path !== entry.path)].slice(0, 200));
      this.onChange?.();
      return;
    }
    if (msg.type === "patches" && typeof msg.recorder === "string" && typeof msg.system === "string") {
      const key = `${msg.recorder}|${msg.system}`;
      const patches = Array.isArray(msg.patches) ? (msg.patches as StandingPatch[]) : [];
      if (patches.length) this.patches.set(key, patches);
      else this.patches.delete(key);
      this.onChange?.();
      return;
    }
    if (msg.type === "callsResult") {
      const id = Number(msg.id);
      const resolve = this.asked.get(id);
      this.asked.delete(id);
      resolve?.({
        entries: Array.isArray(msg.entries) ? (msg.entries as CallEntry[]) : [],
        ...(typeof msg.next === "string" ? { next: msg.next } : {}),
        ...(typeof msg.error === "string" ? { error: msg.error } : {}),
      });
      return;
    }
    if (msg.type === "hello") this.onChange?.();
  }

  private handleBinary(buf: ArrayBuffer): void {
    const bytes = new Uint8Array(buf);
    if (bytes.length < 3 || bytes[0] !== 0x48) return;
    const idLen = bytes[1];
    if (bytes.length < 3 + idLen) return;
    const sysLen = bytes[2 + idLen];
    if (bytes.length < 3 + idLen + sysLen + 11) return;
    const recorder = new TextDecoder().decode(bytes.subarray(2, 2 + idLen));
    const system = new TextDecoder().decode(bytes.subarray(3 + idLen, 3 + idLen + sysLen));
    const frame = bytes.subarray(3 + idLen + sysLen);
    if (frame[0] !== 2) return;
    const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    const callId = view.getUint32(3, true);
    const talkgroup = view.getUint32(7, true);
    const pcm = new Float32Array((frame.length - 11) >> 1);
    for (let i = 0; i < pcm.length; i++) pcm[i] = view.getInt16(11 + 2 * i, true) / 32768;
    this.onChunk?.({ recorder, system, talkgroup, callId, pcm });
  }
}
