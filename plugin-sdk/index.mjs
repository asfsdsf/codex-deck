// @ts-self-types="../dist/plugin-sdk/index.d.ts"
/**
 * Codex Deck plugin SDK runtime helpers. Bundled types live in
 * `dist/plugin-sdk/index.d.ts` (exported as `codex-deck/plugin-sdk`).
 */

/** Identity helper that types a server plugin definition. */
export function definePlugin(definition) {
  return definition;
}

/** Identity helper that types a client module. */
export function defineClient(module) {
  return module;
}
