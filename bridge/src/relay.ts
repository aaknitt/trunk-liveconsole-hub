import WebSocket from "ws";
import { trpHttpBase, trpWsUrl, type BridgeConfig } from "./config.js";

const BRIDGE_API = 1;
const BRIDGE_BIN_AUDIO = 0xa0;

/**
 * Keeps a hub `/bridge` session open and relays TRP control + audio sockets
 * (plus HTTP GETs for call-file proxy).
 */
export class BridgeRelay {
  private hub: WebSocket | null = null;
  private control: WebSocket | null = null;
  private audio: WebSocket | null = null;
  private closed = false;
  private hubTimer: ReturnType<typeof setTimeout> | null = null;
  private welcomed = false;

  constructor(readonly cfg: BridgeConfig) {}

  start(): void {
    this.closed = false;
    this.openHub();
  }

  stop(): void {
    this.closed = true;
    if (this.hubTimer) clearTimeout(this.hubTimer);
    this.hubTimer = null;
    this.control?.close();
    this.audio?.close();
    this.hub?.close();
    this.control = this.audio = this.hub = null;
  }

  private openHub(): void {
    if (this.closed) return;
    const ws = new WebSocket(this.cfg.bridgeUrl);
    this.hub = ws;
    this.welcomed = false;

    ws.on("open", () => {
      ws.send(
        JSON.stringify({
          type: "bridgeHello",
          api: BRIDGE_API,
          token: this.cfg.token,
          recorderId: this.cfg.recorderId,
        }),
      );
    });

    ws.on("message", (data, isBinary) => {
      if (isBinary) return; // hub → agent is JSON only
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(data.toString()) as Record<string, unknown>;
      } catch {
        return;
      }
      void this.onHubMessage(msg);
    });

    ws.on("close", () => {
      if (this.hub === ws) this.hub = null;
      this.welcomed = false;
      this.control?.close();
      this.audio?.close();
      this.control = this.audio = null;
      this.scheduleHub();
    });

    ws.on("error", (err) => {
      console.warn("[bridge] hub socket error:", err.message);
    });
  }

  private scheduleHub(): void {
    if (this.closed || this.hubTimer) return;
    this.hubTimer = setTimeout(() => {
      this.hubTimer = null;
      this.openHub();
    }, 3000);
  }

  private async onHubMessage(msg: Record<string, unknown>): Promise<void> {
    switch (msg.type) {
      case "bridgeWelcome":
        console.log(`[bridge] welcomed as ${msg.recorderId}`);
        this.welcomed = true;
        this.openControl();
        break;
      case "bridgeReject":
        console.error("[bridge] rejected:", msg.error);
        this.hub?.close();
        break;
      case "up": {
        const ch = msg.ch === "audio" ? "audio" : "control";
        const inner = msg.msg;
        if (!inner || typeof inner !== "object") return;
        const sock = ch === "audio" ? this.audio : this.control;
        if (sock?.readyState === WebSocket.OPEN) sock.send(JSON.stringify(inner));
        break;
      }
      case "openAudio":
        this.openAudio();
        break;
      case "closeAudio":
        this.audio?.close();
        this.audio = null;
        break;
      case "httpGet":
        await this.handleHttpGet(Number(msg.id), String(msg.path ?? ""));
        break;
      default:
        break;
    }
  }

  private openControl(): void {
    if (this.control && (this.control.readyState === WebSocket.OPEN || this.control.readyState === WebSocket.CONNECTING)) {
      return;
    }
    const url = trpWsUrl(this.cfg.trpUrl, this.cfg.trpToken);
    const ws = new WebSocket(url);
    this.control = ws;

    ws.on("open", () => console.log("[bridge] TRP control connected"));

    ws.on("message", (data, isBinary) => {
      if (isBinary) return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(data.toString()) as Record<string, unknown>;
      } catch {
        return;
      }
      this.sendUp("control", msg);
    });

    ws.on("close", () => {
      if (this.control === ws) this.control = null;
      if (this.welcomed && !this.closed) {
        setTimeout(() => this.openControl(), 2000);
      }
    });

    ws.on("error", (err) => console.warn("[bridge] TRP control error:", err.message));
  }

  private openAudio(): void {
    if (this.audio && (this.audio.readyState === WebSocket.OPEN || this.audio.readyState === WebSocket.CONNECTING)) {
      return;
    }
    const url = trpWsUrl(this.cfg.trpUrl, this.cfg.trpToken);
    const ws = new WebSocket(url);
    this.audio = ws;

    ws.on("open", () => console.log("[bridge] TRP audio connected"));

    ws.on("message", (data, isBinary) => {
      if (isBinary) {
        const frame = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        this.sendAudioBinary(frame);
        return;
      }
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(data.toString()) as Record<string, unknown>;
      } catch {
        return;
      }
      this.sendUp("audio", msg);
    });

    ws.on("close", () => {
      if (this.audio === ws) this.audio = null;
    });

    ws.on("error", (err) => console.warn("[bridge] TRP audio error:", err.message));
  }

  private sendUp(ch: "control" | "audio", msg: Record<string, unknown>): void {
    if (this.hub?.readyState === WebSocket.OPEN) {
      this.hub.send(JSON.stringify({ type: "up", ch, msg }));
    }
  }

  private sendAudioBinary(frame: Buffer): void {
    if (this.hub?.readyState !== WebSocket.OPEN) return;
    const out = Buffer.allocUnsafe(1 + frame.length);
    out[0] = BRIDGE_BIN_AUDIO;
    frame.copy(out, 1);
    this.hub.send(out);
  }

  private async handleHttpGet(id: number, path: string): Promise<void> {
    if (!Number.isFinite(id) || !path.startsWith("/")) {
      this.sendHttpResult(id, 400, undefined, undefined, "bad path");
      return;
    }
    const base = trpHttpBase(this.cfg.trpUrl);
    const url = new URL(path, base.endsWith("/") ? base : base + "/");
    if (this.cfg.trpToken) url.searchParams.set("token", this.cfg.trpToken);
    try {
      const r = await fetch(url);
      const buf = Buffer.from(await r.arrayBuffer());
      this.sendHttpResult(id, r.status, r.headers.get("content-type") ?? undefined, buf.toString("base64"));
    } catch (e) {
      const err = e instanceof Error ? e.message : String(e);
      this.sendHttpResult(id, 502, undefined, undefined, err);
    }
  }

  private sendHttpResult(
    id: number,
    status: number,
    contentType?: string,
    body?: string,
    error?: string,
  ): void {
    if (this.hub?.readyState !== WebSocket.OPEN) return;
    this.hub.send(
      JSON.stringify({
        type: "httpResult",
        id,
        status,
        ...(contentType ? { contentType } : {}),
        ...(body ? { body } : {}),
        ...(error ? { error } : {}),
      }),
    );
  }
}
