import { join } from "node:path";

/**
 * `<main home>/codex-deck/global`: the plugins shared by every Codex home,
 * laid out like a home's `codex-deck` folder (`plugins/`, `plugin-data/`,
 * `plugin-cache/`, `plugin-registry.json`, `runner.lock`).
 */
export function globalPluginDeckDir(mainCodexHome: string): string {
  return join(mainCodexHome, "codex-deck", "global");
}
