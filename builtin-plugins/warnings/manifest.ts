import type { BuiltinPluginMeta } from "../types";

export const warningsPlugin: BuiltinPluginMeta = {
  manifest: {
    id: "codex-deck.warnings",
    uuid: "a9ba3096-ce84-4b03-b85a-3538a493013e",
    name: "Retained warnings",
    version: "1.0.0",
    description: "Read the configuration warnings and deprecations Codex kept.",
    author: "Codex Deck",
    homes: ["codex"],
  },
  canDisable: true,
  defaultEnabled: true,
  hasClient: true,
  splitFrom: "codex-deck.diagnostics",
};
