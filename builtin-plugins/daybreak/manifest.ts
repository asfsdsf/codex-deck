import type { BuiltinPluginMeta } from "../types";

export const daybreakPlugin: BuiltinPluginMeta = {
  manifest: {
    id: "codex-deck.daybreak",
    name: "Daybreak",
    version: "1.0.0",
    description: "Manage eligible Daybreak access for new turns.",
    author: "Codex Deck",
  },
  canDisable: true,
  defaultEnabled: true,
  hasClient: true,
};
