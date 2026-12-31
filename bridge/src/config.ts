import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export interface BridgeConfig {
  /** Hub web origin (https://…) — used to derive bridgeUrl if omitted. */
  hubUrl?: string;
  /** WebSocket URL of the hub bridge endpoint (wss://…/bridge). */
  bridgeUrl: string;
  /** Join token from hub Admin (bridge mode). */
  token: string;
  /** Must match the recorder id on the hub. */
  recorderId: string;
  /** Local TRP dashboard URL (http://127.0.0.1:8080). */
  trpUrl: string;
  /** TRP View token when signing-in is on; omit or "" if off. */
  trpToken?: string;
}

export function loadBridgeConfig(path = process.env.BRIDGE_CONFIG ?? "bridge.json"): BridgeConfig {
  const file = resolve(path);
  if (!existsSync(file)) {
    throw new Error(`config not found: ${file} (copy config.example.json)`);
  }
  const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  const token = String(raw.token ?? "").trim();
  const recorderId = String(raw.recorderId ?? "").trim();
  if (!token) throw new Error("config.token is required");
  if (!recorderId) throw new Error("config.recorderId is required");

  let bridgeUrl = String(raw.bridgeUrl ?? "").trim();
  const hubUrl = String(raw.hubUrl ?? "").trim();
  if (!bridgeUrl) {
    if (!hubUrl) throw new Error("config.bridgeUrl or config.hubUrl is required");
    const u = new URL(hubUrl);
    u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
    u.pathname = "/bridge";
    u.search = "";
    u.hash = "";
    bridgeUrl = u.toString().replace(/\/$/, "");
  }

  const trpUrl = String(raw.trpUrl ?? "http://127.0.0.1:8080").trim();
  if (!trpUrl) throw new Error("config.trpUrl is required");
  const trpToken = String(raw.trpToken ?? "").trim();

  return {
    ...(hubUrl ? { hubUrl } : {}),
    bridgeUrl,
    token,
    recorderId,
    trpUrl,
    ...(trpToken ? { trpToken } : {}),
  };
}

/** Local TRP /api/ws URL (+ optional token query). */
export function trpWsUrl(trpUrl: string, trpToken?: string): string {
  const withScheme = /^[a-z]+:\/\//i.test(trpUrl) ? trpUrl : `http://${trpUrl}`;
  const u = new URL(withScheme);
  if (u.protocol === "http:") u.protocol = "ws:";
  else if (u.protocol === "https:") u.protocol = "wss:";
  u.pathname = "/api/ws";
  u.hash = "";
  if (trpToken) u.searchParams.set("token", trpToken);
  else u.search = "";
  return u.toString().replace(/\/$/, "");
}

export function trpHttpBase(trpUrl: string): string {
  const withScheme = /^[a-z]+:\/\//i.test(trpUrl) ? trpUrl : `http://${trpUrl}`;
  const u = new URL(withScheme);
  if (u.protocol === "ws:") u.protocol = "http:";
  else if (u.protocol === "wss:") u.protocol = "https:";
  u.pathname = "";
  u.search = "";
  u.hash = "";
  return u.toString().replace(/\/$/, "");
}
