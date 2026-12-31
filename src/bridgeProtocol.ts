/**
 * Wire protocol between the hub and an outbound bridge agent.
 *
 * Bridge dials `wss://hub/bridge`, sends bridgeHello, then relays TRP control/audio
 * sockets and optional HTTP GETs for call files. One WebSocket; JSON text frames plus
 * binary audio (1-byte channel prefix).
 */

import { randomBytes } from "node:crypto";

export const BRIDGE_API = 1;

/** Binary frame: audio PCM/Opus from TRP → hub. */
export const BRIDGE_BIN_AUDIO = 0xa0;

export type BridgeChannel = "control" | "audio";

export interface BridgeHello {
  type: "bridgeHello";
  api: number;
  token: string;
  recorderId: string;
}

export interface BridgeWelcome {
  type: "bridgeWelcome";
  api: number;
  recorderId: string;
}

export interface BridgeReject {
  type: "bridgeReject";
  error: string;
}

/** JSON message on a logical TRP socket (either direction). */
export interface BridgeUp {
  type: "up";
  ch: BridgeChannel;
  msg: Record<string, unknown>;
}

export interface BridgeOpenAudio {
  type: "openAudio";
}

export interface BridgeCloseAudio {
  type: "closeAudio";
}

export interface BridgeHttpGet {
  type: "httpGet";
  id: number;
  path: string; // e.g. /calls/foo/bar.wav
}

export interface BridgeHttpResult {
  type: "httpResult";
  id: number;
  status: number;
  contentType?: string;
  /** Base64 body; omitted or empty on error. */
  body?: string;
  error?: string;
}

export type BridgeHubToAgent = BridgeWelcome | BridgeReject | BridgeUp | BridgeOpenAudio | BridgeCloseAudio | BridgeHttpGet;
export type BridgeAgentToHub = BridgeHello | BridgeUp | BridgeHttpResult;

export function parseBridgeJson(raw: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(raw) as unknown;
    if (!v || typeof v !== "object") return null;
    return v as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function packAudioBinary(frame: Buffer): Buffer {
  const out = Buffer.allocUnsafe(1 + frame.length);
  out[0] = BRIDGE_BIN_AUDIO;
  frame.copy(out, 1);
  return out;
}

export function unpackAudioBinary(buf: Buffer): Buffer | null {
  if (buf.length < 2 || buf[0] !== BRIDGE_BIN_AUDIO) return null;
  return buf.subarray(1);
}

export function newBridgeToken(): string {
  return randomBytes(32).toString("base64url");
}
