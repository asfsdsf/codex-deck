import type { BuiltinPluginMeta } from "../types";

export const memoryPlugin: BuiltinPluginMeta = {
  manifest: {
    id: "codex-deck.memory",
    uuid: "658cb993-65bc-4550-9c76-dfe14cf998d6",
    name: "Memory insights",
    version: "1.0.0",
    description: "Inspect memory readiness and conversation memory summaries.",
    author: "Codex Deck",
    homes: ["codex"],
  },
  canDisable: true,
  defaultEnabled: true,
  hasClient: true,
};
