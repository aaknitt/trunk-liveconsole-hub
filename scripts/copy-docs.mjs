import { cpSync, mkdirSync, existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "docs");
const dest = join(root, "public", "docs");

if (!existsSync(src)) {
  console.warn("copy-docs: no docs/ folder");
  process.exit(0);
}
mkdirSync(dest, { recursive: true });
for (const name of readdirSync(src)) {
  if (!name.endsWith(".md")) continue;
  cpSync(join(src, name), join(dest, name));
  console.log(`copy-docs: ${name}`);
}
