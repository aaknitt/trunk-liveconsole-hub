#!/usr/bin/env node
import { loadBridgeConfig } from "./config.js";
import { BridgeRelay } from "./relay.js";

const configPath = process.argv[2] || process.env.BRIDGE_CONFIG || "bridge.json";

let cfg;
try {
  cfg = loadBridgeConfig(configPath);
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  console.error(`Usage: liveconsole-bridge [bridge.json]`);
  process.exit(1);
}

console.log(`[bridge] recorderId=${cfg.recorderId}`);
console.log(`[bridge] hub=${cfg.bridgeUrl}`);
console.log(`[bridge] trp=${cfg.trpUrl}`);

const relay = new BridgeRelay(cfg);
relay.start();

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    console.log(`[bridge] ${sig}, stopping`);
    relay.stop();
    process.exit(0);
  });
}
