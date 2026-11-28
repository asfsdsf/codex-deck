import type { BuiltinPluginMeta } from "../types";

export const managerPlugin: BuiltinPluginMeta = {
  manifest: {
    id: "codex-deck.manager",
    name: "Plugin manager",
    version: "1.0.0",
    description: "Manage built-in and installed Deck plugins.",
    author: "Codex Deck",
  },
  canDisable: false,
  defaultEnabled: true,
  hasClient: true,
};
