import { loadConfig, saveConfig } from "./config.js";
import { Hub } from "./hub.js";
import { startServer } from "./server.js";
import { HubStore } from "./store.js";

function main(): void {
  const config = loadConfig();
  const store = new HubStore();

  // One-shot: move recorders out of config.json into SQLite, then strip them from the file.
  const imported = store.importRecordersIfEmpty(config.recorders);
  if (imported > 0 || config.recorders.length > 0) {
    config.recorders = [];
    saveConfig(config);
    if (imported > 0) {
      console.log(`migrated ${imported} recorder(s) from config.json → SQLite`);
    }
  }

  const hub = new Hub(config, store);
  hub.start();
  startServer(hub, config.listen.host, config.listen.port);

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
