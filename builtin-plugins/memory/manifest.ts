import type { BuiltinPluginMeta } from "../types";

export const memoryPlugin: BuiltinPluginMeta = {
  manifest: {
    id: "codex-deck.memory",
    name: "Memory insights",
    version: "1.0.0",
    description: "Inspect memory readiness and conversation memory summaries.",
    author: "Codex Deck",
  },
  canDisable: true,
  defaultEnabled: true,
  hasClient: true,
};
