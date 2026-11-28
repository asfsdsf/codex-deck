/**
 * Codex Deck plugin SDK runtime helpers. Types live in index.d.ts.
 */

/** Identity helper that types a server plugin definition. */
export function definePlugin(definition) {
  return definition;
}

/** Identity helper that types a client module. */
export function defineClient(module) {
  return module;
}
