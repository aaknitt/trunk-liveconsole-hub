import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { recorderWsUrl } from "./urls.js";

export type RecorderMode = "pull" | "bridge";

export interface RecorderConfig {
  /** Stable id on the hub (clients name filters by this). Unique in this hub. */
  id: string;
  /** Friendly name in the admin UI (optional). */
  label?: string;
  /**
   * How the hub reaches TRP:
   * - `pull` (default): hub dials `url`
   * - `bridge`: outbound agent dials the hub; `url` is a placeholder (`bridge://<id>`)
   */
  mode?: RecorderMode;
  /** WebSocket URL of the recorder's API (`ws://host:8080/api/ws`), or `bridge://…` in bridge mode. */
  url: string;
  /** TRP access token (`trp_…`), when signing in is on (pull mode). Empty or omitted: none. */
  token?: string;
  /** Secret the outbound bridge presents on `/bridge` (bridge mode). */
  bridgeToken?: string;
  /** Hub user id of the instance owner (sharing rules). */
  ownerId?: string;
}

export interface OidcConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  scopes?: string;
  tokenUrl?: string;
  userInfoUrl?: string;
  authorizeUrl?: string;
}

export interface HubConfig {
  listen: { host: string; port: number };
  /** `"off"` = open LAN; `"oidc"` = login + sharing ACLs. */
  auth: "off" | "oidc";
  /** Emails promoted to hubAdmin on first OIDC login. */
  admins: string[];
  oidc?: OidcConfig;
  recorders: RecorderConfig[];
}

export function configPath(path = process.env.HUB_CONFIG ?? "config.json"): string {
  return resolve(path);
}

export function loadConfig(path = process.env.HUB_CONFIG ?? "config.json"): HubConfig {
  const file = configPath(path);
  if (!existsSync(file)) {
    const fresh: HubConfig = { listen: { host: "0.0.0.0", port: 9090 }, auth: "off", admins: [], recorders: [] };
    saveConfig(fresh, file);
    return applyEnvOverrides(fresh);
  }
  const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
  return applyEnvOverrides(validateConfig(raw));
}

/**
 * Secrets and admins from the environment (systemd `EnvironmentFile=.env`).
 * Provider-prefixed so Google and GitHub can coexist later:
 *   GOOGLE_OIDC_CLIENT_ID, GOOGLE_OIDC_CLIENT_SECRET
 *   GITHUB_OIDC_CLIENT_ID, GITHUB_OIDC_CLIENT_SECRET  (reserved)
 *   OIDC_REDIRECT_URI, HUB_ADMINS (comma-separated emails)
 * Today only Google is wired into the single `oidc` slot.
 */
export function applyEnvOverrides(config: HubConfig): HubConfig {
  const adminsEnv = process.env.HUB_ADMINS?.trim();
  const admins = adminsEnv
    ? adminsEnv.split(",").map((a) => a.trim().toLowerCase()).filter(Boolean)
    : config.admins;

  if (config.auth !== "oidc" && !config.oidc) {
    return { ...config, admins };
  }

  const base = config.oidc ?? {
    issuer: "https://accounts.google.com",
    clientId: "",
    clientSecret: "",
    redirectUri: "",
  };
  // Prefer GOOGLE_* ; accept legacy OIDC_CLIENT_* for one release.
  const clientId =
    process.env.GOOGLE_OIDC_CLIENT_ID?.trim() ||
    process.env.OIDC_CLIENT_ID?.trim() ||
    base.clientId;
  const clientSecret =
    process.env.GOOGLE_OIDC_CLIENT_SECRET?.trim() ||
    process.env.OIDC_CLIENT_SECRET?.trim() ||
    base.clientSecret;
  const redirectUri = process.env.OIDC_REDIRECT_URI?.trim() || base.redirectUri;
  const issuer = process.env.GOOGLE_OIDC_ISSUER?.trim() || process.env.OIDC_ISSUER?.trim() || base.issuer;
  const oidc: OidcConfig = {
    ...base,
    issuer,
    clientId,
    clientSecret,
    redirectUri,
  };
  if (config.auth === "oidc" && (!oidc.clientId || !oidc.clientSecret || !oidc.redirectUri || !oidc.issuer)) {
    throw new Error(
      'auth "oidc" needs issuer, redirectUri, clientId, clientSecret (config.oidc and/or GOOGLE_OIDC_* env)',
    );
  }
  return {
    ...config,
    admins,
    ...(config.auth === "oidc" || config.oidc ? { oidc } : {}),
  };
}

export function saveConfig(config: HubConfig, path = process.env.HUB_CONFIG ?? "config.json"): void {
  const file = configPath(path);
  const body: Record<string, unknown> = {
    listen: config.listen,
    auth: config.auth,
    admins: config.admins,
    recorders: config.recorders.map((r) => ({
      id: r.id,
      ...(r.label ? { label: r.label } : {}),
      ...(r.mode && r.mode !== "pull" ? { mode: r.mode } : {}),
      url: r.url,
      ...(r.token ? { token: r.token } : {}),
      ...(r.bridgeToken ? { bridgeToken: r.bridgeToken } : {}),
      ...(r.ownerId ? { ownerId: r.ownerId } : {}),
    })),
  };
  if (config.oidc) {
    // Prefer keeping client secrets in .env — don't rewrite them into config.json.
    const fromEnv = !!(
      process.env.GOOGLE_OIDC_CLIENT_ID ||
      process.env.GOOGLE_OIDC_CLIENT_SECRET ||
      process.env.OIDC_CLIENT_ID ||
      process.env.OIDC_CLIENT_SECRET
    );
    body.oidc = {
      issuer: config.oidc.issuer,
      redirectUri: config.oidc.redirectUri,
      ...(fromEnv
        ? {}
        : {
            clientId: config.oidc.clientId,
            clientSecret: config.oidc.clientSecret,
          }),
      ...(config.oidc.scopes ? { scopes: config.oidc.scopes } : {}),
      ...(config.oidc.tokenUrl ? { tokenUrl: config.oidc.tokenUrl } : {}),
      ...(config.oidc.userInfoUrl ? { userInfoUrl: config.oidc.userInfoUrl } : {}),
      ...(config.oidc.authorizeUrl ? { authorizeUrl: config.oidc.authorizeUrl } : {}),
    };
  }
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

  const auth = o.auth === undefined || o.auth === "off" ? "off" : o.auth === "oidc" ? "oidc" : null;
  if (!auth) throw new Error('config.auth must be "off" or "oidc"');

  const admins = Array.isArray(o.admins)
    ? o.admins.map((a) => String(a).trim().toLowerCase()).filter(Boolean)
    : [];

  let oidc: OidcConfig | undefined;
  if (o.oidc !== undefined || auth === "oidc") {
    const C = (o.oidc && typeof o.oidc === "object" ? o.oidc : {}) as Record<string, unknown>;
    const issuer = String(C.issuer ?? "https://accounts.google.com").trim();
    const clientId = String(C.clientId ?? "").trim();
    const clientSecret = String(C.clientSecret ?? "").trim();
    const redirectUri = String(C.redirectUri ?? "").trim();
    oidc = {
      issuer,
      clientId,
      clientSecret,
      redirectUri,
      ...(typeof C.scopes === "string" && C.scopes ? { scopes: C.scopes } : {}),
      ...(typeof C.tokenUrl === "string" && C.tokenUrl ? { tokenUrl: C.tokenUrl } : {}),
      ...(typeof C.userInfoUrl === "string" && C.userInfoUrl ? { userInfoUrl: C.userInfoUrl } : {}),
      ...(typeof C.authorizeUrl === "string" && C.authorizeUrl ? { authorizeUrl: C.authorizeUrl } : {}),
    };
  }
  // Full oidc credential check happens in applyEnvOverrides (env may supply secrets).

  const list = o.recorders === undefined ? [] : o.recorders;
  if (!Array.isArray(list)) throw new Error("config.recorders must be an array");

  const seen = new Set<string>();
  const recorders: RecorderConfig[] = list.map((r, i) => parseRecorder(r, i, seen));

  return {
    listen: { host, port },
    auth,
    admins,
    ...(oidc ? { oidc } : {}),
    recorders,
  };
}

export function parseRecorder(r: unknown, index: number, seen: Set<string>): RecorderConfig {
  if (!r || typeof r !== "object") throw new Error(`recorders[${index}] must be an object`);
  const R = r as Record<string, unknown>;
  const id = String(R.id ?? "").trim();
  if (!id) throw new Error(`recorders[${index}].id is required`);
  if (seen.has(id)) throw new Error(`duplicate recorder id "${id}"`);
  seen.add(id);
  const label = R.label === undefined || R.label === null || R.label === "" ? undefined : String(R.label);
  const modeRaw = R.mode === undefined || R.mode === null || R.mode === "" ? "pull" : String(R.mode);
  if (modeRaw !== "pull" && modeRaw !== "bridge") {
    throw new Error(`recorders[${index}].mode must be "pull" or "bridge"`);
  }
  const mode: RecorderMode = modeRaw;
  const rawUrl = String(R.url ?? "").trim();
  let url: string;
  if (mode === "bridge") {
    url = rawUrl && rawUrl.startsWith("bridge:") ? rawUrl : `bridge://${id}`;
  } else {
    url = recorderWsUrl(rawUrl);
  }
  const token = R.token === undefined || R.token === null || R.token === "" ? undefined : String(R.token);
  const bridgeToken =
    R.bridgeToken === undefined || R.bridgeToken === null || R.bridgeToken === ""
      ? undefined
      : String(R.bridgeToken);
  if (mode === "bridge" && !bridgeToken) {
    throw new Error(`recorders[${index}].bridgeToken is required in bridge mode`);
  }
  const ownerId = R.ownerId === undefined || R.ownerId === null || R.ownerId === "" ? undefined : String(R.ownerId);
  return {
    id,
    url,
    ...(mode !== "pull" ? { mode } : {}),
    ...(label ? { label } : {}),
    ...(token ? { token } : {}),
    ...(bridgeToken ? { bridgeToken } : {}),
    ...(ownerId ? { ownerId } : {}),
  };
}

/** Public view of a recorder (secrets never returned in full). */
export function recorderPublic(r: RecorderConfig, connected: boolean, version?: string) {
  return {
    id: r.id,
    label: r.label ?? r.id,
    mode: r.mode ?? "pull",
    url: r.url,
    hasToken: !!r.token,
    hasBridgeToken: !!r.bridgeToken,
    connected,
    version: version ?? null,
    ownerId: r.ownerId ?? null,
  };
}

/** Placeholder WS URL stored for bridge-mode recorders. */
export function bridgePlaceholderUrl(id: string): string {
  return `bridge://${id}`;
}
