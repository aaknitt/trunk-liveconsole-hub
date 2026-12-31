import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadConfig, parseRecorder, saveConfig, type RecorderConfig } from "./config.js";
import { Hub } from "./hub.js";
import { resolveHubStorePath } from "./paths.js";
import { startServer } from "./server.js";
import { HubStore } from "./store.js";

function backupPath(): string {
  return join(dirname(resolveHubStorePath()), "recorders.backup.json");
}

function writeRecorderBackup(recorders: RecorderConfig[]): void {
  if (!recorders.length) return;
  const file = backupPath();
  const dir = dirname(file);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(file, `${JSON.stringify({ version: 1, recorders }, null, 2)}\n`, "utf8");
}

function readRecorderBackup(): RecorderConfig[] {
  const file = backupPath();
  if (!existsSync(file)) return [];
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as { recorders?: unknown };
    if (!Array.isArray(raw.recorders)) return [];
    const seen = new Set<string>();
    return raw.recorders.map((r, i) => parseRecorder(r, i, seen));
  } catch {
    return [];
  }
}

function migrateRecorders(store: HubStore, fromConfig: RecorderConfig[]): number {
  // Prefer config.json (legacy), then a previous migration backup.
  const candidates = fromConfig.length ? fromConfig : readRecorderBackup();
  if (!candidates.length) return 0;

  // Never strip the only copy until SQLite actually holds them.
  writeRecorderBackup(candidates);
  const imported = store.importRecordersIfEmpty(candidates);
  const inDb = store.listRecorders().length;
  if (inDb === 0) {
    console.error("recorder migration failed: SQLite still empty; left config/backup intact");
    return 0;
  }
  return imported > 0 ? imported : inDb;
}

function main(): void {
  const config = loadConfig();
  const store = new HubStore();

  const migrated = migrateRecorders(store, config.recorders);
  if (migrated > 0 || config.recorders.length > 0) {
    // Only clear config.json once SQLite has rows (or already had them).
    if (store.listRecorders().length > 0 && config.recorders.length > 0) {
      config.recorders = [];
      saveConfig(config);
      console.log(`migrated recorder(s) → SQLite (${store.listRecorders().length} in database)`);
    }
  }

  const hub = new Hub(config, store);
  hub.start();
  startServer(hub, config.listen.host, config.listen.port);
  console.log(`store: ${resolveHubStorePath()}`);

  const shutdown = () => {
    console.log("shutting down…");
    hub.stop();
    store.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
