import type { Catalog } from "./catalog.ts";

export type HubFilter = { recorder: string; system: string; talkgroup?: number };
export type ChunkHandler = (info: { recorder: string; system: string; talkgroup: number; pcm: Float32Array }) => void;

/** WebSocket to the hub: catalog pushes and hub-wrapped PCM. */
export class HubClient {
  private ws: WebSocket | null = null;
  private filters: HubFilter[] = [];
  private retries = 0;
  catalog: Catalog = { systems: [], talkgroups: [], recorders: [] };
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
      const msg = JSON.parse(ev.data) as { type: string } & Catalog & { version?: number };
      if (msg.type === "catalog") {
        this.catalog = {
          version: msg.version,
          systems: msg.systems ?? [],
          talkgroups: msg.talkgroups ?? [],
          recorders: msg.recorders ?? [],
        };
        this.onChange?.();
      } else if (msg.type === "hello") {
        this.onChange?.();
      }
    };
  }

  setFilters(filters: HubFilter[]): void {
    this.filters = filters;
    this.pushListen();
  }

  private pushListen(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    if (this.filters.length === 0) {
      this.ws.send(JSON.stringify({ type: "listen", on: false }));
      return;
    }
    this.ws.send(JSON.stringify({ type: "listen", on: true, filters: this.filters }));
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
    const talkgroup = view.getUint32(7, true);
    const pcm = new Float32Array((frame.length - 11) >> 1);
    for (let i = 0; i < pcm.length; i++) pcm[i] = view.getInt16(11 + 2 * i, true) / 32768;
    this.onChunk?.({ recorder, system, talkgroup, pcm });
  }
}
