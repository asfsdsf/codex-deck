import type { BuiltinPluginMeta } from "../types";

export const daybreakPlugin: BuiltinPluginMeta = {
  manifest: {
    id: "codex-deck.daybreak",
    uuid: "d09431e6-397d-4a0f-8f4d-36c2b67381ea",
    name: "Daybreak",
    version: "1.0.0",
    description: "Manage eligible Daybreak access for new turns.",
    author: "Codex Deck",
    homes: ["codex"],
  },
  canDisable: true,
  defaultEnabled: true,
  hasClient: true,
};
