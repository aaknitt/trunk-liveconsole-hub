import { loadConfig } from "./config.js";
import { Hub } from "./hub.js";
import { startServer } from "./server.js";

function main(): void {
  const config = loadConfig();
  const hub = new Hub(config);
  hub.start();
  startServer(hub, config.listen.host, config.listen.port);

  const shutdown = () => {
    console.log("shutting down…");
    hub.stop();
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
