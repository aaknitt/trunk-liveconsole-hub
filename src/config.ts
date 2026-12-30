import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export interface RecorderConfig {
  /** Stable id on the hub (clients name filters by this). */
  id: string;
  /** WebSocket URL of the recorder's API (`ws://host:8080/api/ws`). */
  url: string;
  /** TRP access token (`trp_…`), when signing in is on. Empty or omitted: none. */
  token?: string;
}

export interface HubConfig {
  listen: { host: string; port: number };
  /** MVP: only `"off"` (Tailnet / private). OIDC/Google/proxy come later. */
  auth: "off";
  recorders: RecorderConfig[];
}

export function loadConfig(path = process.env.HUB_CONFIG ?? "config.json"): HubConfig {
  const raw = JSON.parse(readFileSync(resolve(path), "utf8")) as unknown;
  return validateConfig(raw);
}

export function validateConfig(raw: unknown): HubConfig {
  if (!raw || typeof raw !== "object") throw new Error("config must be an object");
  const o = raw as Record<string, unknown>;

  const listen = o.listen;
  if (!listen || typeof listen !== "object") throw new Error("config.listen is required");
  const L = listen as Record<string, unknown>;
  const host = typeof L.host === "string" && L.host ? L.host : "0.0.0.0";
  const port = Number(L.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("config.listen.port must be 1–65535");

  if (o.auth !== "off") throw new Error('config.auth must be "off" in this version (OIDC/Google come later)');

  if (!Array.isArray(o.recorders) || o.recorders.length === 0) {
    throw new Error("config.recorders must be a non-empty array");
  }
  const seen = new Set<string>();
  const recorders: RecorderConfig[] = o.recorders.map((r, i) => {
    if (!r || typeof r !== "object") throw new Error(`config.recorders[${i}] must be an object`);
    const R = r as Record<string, unknown>;
    const id = String(R.id ?? "").trim();
    if (!id) throw new Error(`config.recorders[${i}].id is required`);
    if (seen.has(id)) throw new Error(`duplicate recorder id "${id}"`);
    seen.add(id);
    const url = String(R.url ?? "").trim();
    if (!url.startsWith("ws://") && !url.startsWith("wss://")) {
      throw new Error(`config.recorders[${i}].url must be ws:// or wss://`);
    }
    const token = R.token === undefined || R.token === null || R.token === "" ? undefined : String(R.token);
    return { id, url, ...(token ? { token } : {}) };
  });

  return { listen: { host, port }, auth: "off", recorders };
}
