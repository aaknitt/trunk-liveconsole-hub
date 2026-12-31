/**
 * ConsoleHost backed by the Live Console Hub WebSocket (multi-recorder).
 */

import {
  PatchBook,
  type CallEntry,
  type ChunkHandler,
  type ConsoleHost,
  type HostAccount,
  type HostCatalog,
  type HostChunk,
  type HostFeatures,
  type HostLiveSnapshot,
  type HostPlayer,
  type ListenWant,
  type ListenWantFn,
  type StandingPatch,
} from "trunk-liveconsole";
import { HubClient, type HubFilter } from "../hubClient.ts";

const FEATURES: HostFeatures = {
  multiRecorder: true,
  activeOnly: true,
  showAdmin: true,
  recordingPhase: false,
  autoAllowAudio: false,
  connectedLabel: "Hub connected",
  adminHref: "/admin",
  docsHref: "/docs",
};

interface Client {
  want: ListenWantFn;
  onChunk: ChunkHandler;
}

export class HubHost implements ConsoleHost {
  readonly features = FEATURES;
  readonly book = new PatchBook();
  authMode: "off" | "oidc" = "off";
  account: HostAccount | null = null;
  private client = new HubClient();
  private listeners = new Set<() => void>();
  private cards = new Map<string, Client>();
  private ctx: AudioContext | null = null;
  private interest: HubFilter[] = [];

  constructor() {
    this.client.onChange = () => {
      for (const [key, patches] of this.client.patches) {
        const i = key.indexOf("|");
        if (i < 0) continue;
        this.book.set(key.slice(i + 1), patches as StandingPatch[], key.slice(0, i));
      }
      this.bump();
    };
    this.client.onChunk = (info) => {
      const chunk: HostChunk = {
        recorder: info.recorder,
        system: info.system,
        talkgroup: info.talkgroup,
        callId: info.callId,
        pcm: info.pcm,
      };
      for (const c of this.cards.values()) c.onChunk(chunk);
    };
    this.client.connect();
    void this.loadAccount();
  }

  private async loadAccount(): Promise<void> {
    try {
      const r = await fetch("/api/me", { credentials: "same-origin" });
      if (!r.ok) return;
      const data = (await r.json()) as {
        auth?: string;
        user?: { id: string; email?: string; name?: string; hubAdmin?: boolean } | null;
      };
      this.authMode = data.auth === "oidc" ? "oidc" : "off";
      this.account = data.user
        ? {
            id: data.user.id,
            email: data.user.email,
            name: data.user.name,
            hubAdmin: data.user.hubAdmin,
          }
        : null;
      this.bump();
    } catch {
      /* ignore */
    }
  }

  get connected(): boolean {
    return this.client.connected;
  }

  get exited(): boolean {
    return false;
  }

  get phase(): { phase: string; error: string | null } {
    return { phase: this.connected ? "running" : "idle", error: null };
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private bump(): void {
    for (const l of this.listeners) l();
  }

  catalog(): HostCatalog {
    const c = this.client.catalog;
    return {
      recorders: c.recorders.map((r) => ({
        id: r.id,
        connected: r.connected,
        name: r.label || r.id,
      })),
      systems: c.systems.map((s) => ({
        shortName: s.shortName,
        name: s.name,
        recorder: s.recorder,
      })),
      talkgroups: c.talkgroups.map((t) => ({
        recorder: t.recorder,
        system: t.system,
        talkgroup: t.talkgroup,
        alphaTag: t.alphaTag,
        description: t.description,
        tag: t.tag,
        group: t.group,
      })),
    };
  }

  live(recorder?: string): HostLiveSnapshot {
    if (!recorder) {
      return { nowS: 0, calls: [], units: {} };
    }
    const snap = this.client.live.get(recorder);
    if (!snap) return { recorder, nowS: 0, calls: [], units: {} };
    return {
      recorder,
      nowS: snap.nowS,
      calls: snap.calls.map((c) => ({
        id: c.id,
        system: c.system,
        talkgroup: c.talkgroup,
        recorder,
        alphaTag: c.alphaTag,
        freqHz: c.freqHz,
        state: c.state,
        reason: c.reason,
        encrypted: c.encrypted,
        decrypted: c.decrypted,
        emergency: c.emergency,
        startS: c.startS,
        sources: c.sources,
        patched: c.patched,
      })),
      units: snap.units,
    };
  }

  history(recorder?: string): CallEntry[] {
    if (!recorder) return [];
    return this.client.historyOf(recorder) as CallEntry[];
  }

  patches(recorder: string | undefined, system: string): StandingPatch[] {
    return this.book.get(system, recorder);
  }

  tgName(system: string, tg: number, recorder?: string): string {
    const hit = this.client.catalog.talkgroups.find(
      (t) => t.system === system && t.talkgroup === tg && (!recorder || t.recorder === recorder),
    );
    return hit?.alphaTag || `TG ${tg}`;
  }

  unitName(system: string, unit: number, recorder?: string): string {
    if (!recorder) return "";
    return this.client.live.get(recorder)?.units?.[system]?.[String(unit)] ?? "";
  }

  queryCalls(query: {
    system?: string;
    talkgroup?: number;
    recorder?: string;
    limit?: number;
    cursor?: string;
  }) {
    if (!query.recorder) {
      return Promise.resolve({ entries: [] as CallEntry[], error: "No recorder on this card." });
    }
    return this.client.queryCalls({
      recorder: query.recorder,
      system: query.system,
      talkgroup: query.talkgroup,
      limit: query.limit,
    }) as Promise<{ entries: CallEntry[]; next?: string; error?: string }>;
  }

  callUrl(entry: CallEntry, ext: "wav" | "m4a" | "json" = "wav"): string {
    const recorder = entry.recorder ?? "";
    return this.client.callUrl({ recorder, path: entry.path }, ext);
  }

  setListen(cardId: string, want: ListenWantFn, onChunk: ChunkHandler): void {
    this.cards.set(cardId, { want, onChunk });
    this.syncListen();
  }

  removeListen(cardId: string): void {
    if (!this.cards.delete(cardId)) return;
    this.syncListen();
  }

  refreshListen(): void {
    this.syncListen();
  }

  setInterest(filters: { recorder?: string; system: string; talkgroup?: number }[]): void {
    this.interest = filters
      .filter((f): f is HubFilter => !!f.recorder && !!f.system)
      .map((f) =>
        f.talkgroup === undefined
          ? { recorder: f.recorder!, system: f.system }
          : { recorder: f.recorder!, system: f.system, talkgroup: f.talkgroup },
      );
    this.client.setInterest(this.interest);
  }

  private syncListen(): void {
    const filters: HubFilter[] = [];
    const seen = new Set<string>();
    for (const c of this.cards.values()) {
      for (const f of wantToFilters(c.want())) {
        const k = `${f.recorder}|${f.system}|${f.talkgroup ?? "*"}`;
        if (seen.has(k)) continue;
        seen.add(k);
        filters.push(f);
      }
    }
    this.client.setFilters(filters);
  }

  ensureAudio(): void {
    if (!this.ctx) {
      this.ctx = new AudioContext({ sampleRate: 8000 });
      (globalThis as unknown as { __liveconsoleAudioCtx?: AudioContext }).__liveconsoleAudioCtx = this.ctx;
    }
    if (this.ctx.state === "suspended") void this.ctx.resume();
    (globalThis as unknown as { __liveconsoleAudioCtx?: AudioContext }).__liveconsoleAudioCtx = this.ctx;
  }

  createPlayer(output: AudioNode): HostPlayer {
    this.ensureAudio();
    const ctx = this.ctx!;
    const sources = new Set<AudioBufferSourceNode>();
    let next = ctx.currentTime + 0.05;
    return {
      play(chunk: HostChunk) {
        if (chunk.pcm.length === 0) return;
        if (ctx.state === "suspended") void ctx.resume();
        const buf = ctx.createBuffer(1, chunk.pcm.length, 8000);
        buf.getChannelData(0).set(chunk.pcm);
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(output);
        const start = Math.max(ctx.currentTime + 0.02, next);
        src.onended = () => sources.delete(src);
        sources.add(src);
        src.start(start);
        next = start + buf.duration;
      },
      stop() {
        for (const src of sources) {
          try {
            src.stop();
          } catch {
            /* */
          }
          try {
            src.disconnect();
          } catch {
            /* */
          }
        }
        sources.clear();
        next = ctx.currentTime + 0.02;
      },
      resume: async () => {
        if (ctx.state === "suspended") await ctx.resume();
      },
    };
  }

  dispose(): void {
    this.cards.clear();
    this.listeners.clear();
    this.client.setFilters([]);
    this.client.setInterest([]);
  }
}

function wantToFilters(want: ListenWant): HubFilter[] {
  const out: HubFilter[] = [];
  const rows = want.filters?.length
    ? want.filters
    : want.system
      ? [{ recorder: want.recorder, system: want.system, talkgroup: want.talkgroup }]
      : [];
  for (const f of rows) {
    if (!f.system || !f.recorder) continue;
    out.push(
      f.talkgroup === undefined
        ? { recorder: f.recorder, system: f.system }
        : { recorder: f.recorder, system: f.system, talkgroup: f.talkgroup },
    );
  }
  return out;
}
