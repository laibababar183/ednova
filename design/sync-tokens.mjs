// design/tokens.css aur design/ui.css ko ek app ke andar copy karta hai (web aur extension dono yahi files use
// karte hain). Istemal: node ../design/sync-tokens.mjs <target folder>, ya app ke andar `npm run tokens`.
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DESIGN_FILES = ["tokens.css", "ui.css"];

/** Dono design files target folder mein copy karta hai. */
export function syncTokens(target) {
  const source = dirname(fileURLToPath(import.meta.url));
  mkdirSync(target, { recursive: true });
  for (const file of DESIGN_FILES)
    copyFileSync(join(source, file), join(target, file));
  return DESIGN_FILES.map((file) => join(target, file));
}

if (process.argv[2]) {
  for (const path of syncTokens(resolve(process.argv[2])))
    console.log(`copied ${path}`);
}
