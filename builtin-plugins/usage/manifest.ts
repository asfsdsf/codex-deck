import type { BuiltinPluginMeta } from "../types";

export const usagePlugin: BuiltinPluginMeta = {
  manifest: {
    id: "codex-deck.usage",
    name: "Usage dashboard",
    version: "1.0.0",
    description: "Inspect usage, rate limits, credit estimates and resets.",
    author: "Codex Deck",
  },
  canDisable: true,
  defaultEnabled: true,
  hasClient: true,
};
