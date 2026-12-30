import WebSocket from "ws";
import {
  fromTrpConfig,
  talkgroupsFromTrp,
  type CatalogTalkgroup,
  type RecorderSnapshot,
} from "../catalog.js";
import type { RecorderConfig } from "../config.js";
import type { UpstreamListen } from "../listenHub.js";

type MsgHandler = (msg: Record<string, unknown>) => void;
type BinHandler = (buf: Buffer) => void;
type StatusHandler = () => void;

interface SystemRef {
  shortName: string;
  name?: string;
  id?: number;
  enabled?: boolean;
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
  /** status systems[].index → shortName (audio header uses the index). */
  private indexToShort = new Map<number, string>();

  private control: WebSocket | null = null;
  private audio: WebSocket | null = null;
  private controlTimer: ReturnType<typeof setTimeout> | null = null;
  private audioTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private lastListen: string = "";

  onStatus: StatusHandler | null = null;
  onCatalog: StatusHandler | null = null;
  onAudio: BinHandler | null = null;
  onControlMessage: MsgHandler | null = null;

  constructor(readonly cfg: RecorderConfig) {}

  get id(): string {
    return this.cfg.id;
  }

  start(): void {
    this.closed = false;
    this.openControl();
  }

  stop(): void {
    this.closed = true;
    if (this.controlTimer) clearTimeout(this.controlTimer);
    if (this.audioTimer) clearTimeout(this.audioTimer);
    this.controlTimer = this.audioTimer = null;
    this.control?.close();
    this.audio?.close();
    this.control = this.audio = null;
    this.connected = false;
  }

  snapshot(): RecorderSnapshot {
    const { systems, talkgroups } = fromTrpConfig(this.id, this.config, this.talkgroupRows);
    return {
      id: this.id,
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

  /** Apply the union listen for this recorder (opens the audio socket when needed). */
  setListen(want: UpstreamListen | false): void {
    const key = want === false ? "off" : JSON.stringify(want);
    if (key === this.lastListen) return;
    this.lastListen = key;

    if (want === false) {
      if (this.audio?.readyState === WebSocket.OPEN) {
        this.audio.send(JSON.stringify({ type: "listen", on: false, system: null, talkgroup: null }));
      }
      this.audio?.close();
      this.audio = null;
      return;
    }

    this.ensureAudio(() => {
      if (!this.audio || this.audio.readyState !== WebSocket.OPEN) return;
      const codec = this.capabilities.includes("audioOpus") ? "opus" : undefined;
      this.audio.send(
        JSON.stringify({
          type: "listen",
          on: true,
          system: want.system,
          talkgroup: want.talkgroup,
          filters: want.filters,
          ...(codec ? { codec } : {}),
        }),
      );
    });
  }

  private wsUrl(): string {
    const u = new URL(this.cfg.url);
    if (this.cfg.token) u.searchParams.set("token", this.cfg.token);
    return u.toString();
  }

  private openControl(): void {
    if (this.closed) return;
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
        break;
      }
      case "config": {
        const c = msg.config as { systems?: SystemRef[]; conventional?: SystemRef[] } | undefined;
        this.config = c ?? null;
        this.onCatalog?.();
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
        const status = msg.status as { systems?: { shortName?: string; index?: number; name?: string }[] } | undefined;
        if (status?.systems) {
          this.indexToShort.clear();
          for (const s of status.systems) {
            if (typeof s.shortName === "string" && typeof s.index === "number") {
              this.indexToShort.set(s.index, s.shortName);
            }
          }
        }
        break;
      }
      default:
        break;
    }
  }

  private ensureAudio(then: () => void): void {
    if (this.audio?.readyState === WebSocket.OPEN) {
      then();
      return;
    }
    if (this.audio && (this.audio.readyState === WebSocket.CONNECTING || this.audio.readyState === WebSocket.CLOSING)) {
      this.audio.once("open", then);
      return;
    }

    const ws = new WebSocket(this.wsUrl());
    this.audio = ws;
    let greeted = false;

    ws.on("open", () => {
      // wait for hello before listen
    });

    ws.on("message", (data, isBinary) => {
      if (isBinary) {
        this.onAudio?.(Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer));
        return;
      }
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(data.toString()) as Record<string, unknown>;
      } catch {
        return;
      }
      if (msg.type === "hello" && !greeted) {
        greeted = true;
        then();
      }
    });

    ws.on("close", () => {
      if (this.audio === ws) this.audio = null;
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
}
