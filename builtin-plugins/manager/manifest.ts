import type { BuiltinPluginMeta } from "../types";

export const managerPlugin: BuiltinPluginMeta = {
  manifest: {
    id: "codex-deck.manager",
    uuid: "7a624d7c-f73e-4bf8-bb47-4f3edd1a83b2",
    name: "Plugin manager",
    version: "1.0.0",
    description: "Manage built-in and installed Deck plugins.",
    author: "Codex Deck",
  },
  canDisable: false,
  defaultEnabled: true,
  hasClient: true,
};
