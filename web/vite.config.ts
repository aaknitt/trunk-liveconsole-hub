import { defineConfig } from "vite";
import preact from "@preact/preset-vite";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const web = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [preact()],
  root: web,
  resolve: {
    alias: [
      {
        find: /^trunk-liveconsole\/styles\.css$/,
        replacement: resolve(web, "../../trunk-liveconsole/src/styles.css"),
      },
      {
        find: /^trunk-liveconsole$/,
        replacement: resolve(web, "../../trunk-liveconsole/src/index.ts"),
      },
    ],
    dedupe: ["preact"],
  },
  server: {
    port: 5173,
    proxy: {
      "/ws": { target: "http://127.0.0.1:9090", ws: true },
      "/api": "http://127.0.0.1:9090",
      "/admin": "http://127.0.0.1:9090",
      "/health": "http://127.0.0.1:9090",
      "/catalog": "http://127.0.0.1:9090",
      "/styles.css": "http://127.0.0.1:9090",
      "/admin.js": "http://127.0.0.1:9090",
    },
  },
  build: {
    outDir: resolve(web, "../public"),
    emptyOutDir: false,
  },
});
