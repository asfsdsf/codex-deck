import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

let cached: string | null = null;

/**
 * The Codex Deck package folder (a checkout or the installed npm package),
 * found by walking up to its package.json. Holds native/, browser-control/,
 * browser-extension/ and dist/.
 */
export function packageRoot(): string {
  if (cached) return cached;
  let directory = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 8; depth++) {
    const manifest = join(directory, "package.json");
    if (existsSync(manifest)) {
      try {
        const name = JSON.parse(readFileSync(manifest, "utf8")).name;
        if (name === "codex-deck" || name === "@zuoyehaoduoa/codex-deck") {
          cached = directory;
          return directory;
        }
      } catch {
        // keep walking
      }
    }
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  cached = process.cwd();
  return cached;
}
