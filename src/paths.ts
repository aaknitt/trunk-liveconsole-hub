/**
 * Absolute paths for config + SQLite so restarts don't depend on process cwd
 * (nohup/systemd/cron otherwise create empty DBs and look like data was wiped).
 */

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Repo root (parent of `src/` or `dist/`). */
export function hubRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "..");
}

export function resolveHubConfigPath(path = process.env.HUB_CONFIG ?? "config.json"): string {
  return resolve(hubRoot(), path);
}

export function resolveHubStorePath(path = process.env.HUB_STORE ?? "data/hub.sqlite"): string {
  return resolve(hubRoot(), path);
}
