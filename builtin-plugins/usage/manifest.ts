import type { BuiltinPluginMeta } from "../types";

export const usagePlugin: BuiltinPluginMeta = {
  manifest: {
    id: "codex-deck.usage",
    uuid: "6cc7c971-80df-417d-9a38-a5760fc6a96d",
    name: "Usage dashboard",
    version: "1.0.0",
    description: "Inspect usage, rate limits, credit estimates and resets.",
    author: "Codex Deck",
    homes: ["codex"],
  },
  canDisable: true,
  defaultEnabled: true,
  hasClient: true,
};
