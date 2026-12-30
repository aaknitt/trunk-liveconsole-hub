import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { recorderWsUrl } from "./urls.js";

export interface RecorderConfig {
  /** Stable id on the hub (clients name filters by this). Unique in this hub. */
  id: string;
  /** Friendly name in the admin UI (optional). */
  label?: string;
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

export function configPath(path = process.env.HUB_CONFIG ?? "config.json"): string {
  return resolve(path);
}

export function loadConfig(path = process.env.HUB_CONFIG ?? "config.json"): HubConfig {
  const file = configPath(path);
  if (!existsSync(file)) {
    const fresh: HubConfig = { listen: { host: "0.0.0.0", port: 9090 }, auth: "off", recorders: [] };
    saveConfig(fresh, file);
    return fresh;
  }
  const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
  return validateConfig(raw);
}

export function saveConfig(config: HubConfig, path = process.env.HUB_CONFIG ?? "config.json"): void {
  const file = configPath(path);
  const body = {
    listen: config.listen,
    auth: config.auth,
    recorders: config.recorders.map((r) => ({
      id: r.id,
      ...(r.label ? { label: r.label } : {}),
      url: r.url,
      ...(r.token ? { token: r.token } : {}),
    })),
  };
  writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`, "utf8");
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

  if (o.auth !== undefined && o.auth !== "off") {
    throw new Error('config.auth must be "off" in this version (OIDC/Google come later)');
  }

  const list = o.recorders === undefined ? [] : o.recorders;
  if (!Array.isArray(list)) throw new Error("config.recorders must be an array");

  const seen = new Set<string>();
  const recorders: RecorderConfig[] = list.map((r, i) => parseRecorder(r, i, seen));

  return { listen: { host, port }, auth: "off", recorders };
}

export function parseRecorder(r: unknown, index: number, seen: Set<string>): RecorderConfig {
  if (!r || typeof r !== "object") throw new Error(`recorders[${index}] must be an object`);
  const R = r as Record<string, unknown>;
  const id = String(R.id ?? "").trim();
  if (!id) throw new Error(`recorders[${index}].id is required`);
  if (seen.has(id)) throw new Error(`duplicate recorder id "${id}"`);
  seen.add(id);
  const label = R.label === undefined || R.label === null || R.label === "" ? undefined : String(R.label);
  const url = recorderWsUrl(String(R.url ?? "").trim());
  const token = R.token === undefined || R.token === null || R.token === "" ? undefined : String(R.token);
  return { id, url, ...(label ? { label } : {}), ...(token ? { token } : {}) };
}

/** Public view of a recorder (token never returned in full). */
export function recorderPublic(r: RecorderConfig, connected: boolean, version?: string) {
  return {
    id: r.id,
    label: r.label ?? r.id,
    url: r.url,
    hasToken: !!r.token,
    connected,
    version: version ?? null,
  };
}
