import type { BuiltinPluginMeta } from "../types";

export const recapPlugin: BuiltinPluginMeta = {
  manifest: {
    id: "codex-deck.recap",
    uuid: "755ffd07-10f3-4f64-8081-aa4a2b0921bb",
    name: "Conversation recap",
    version: "1.0.0",
    description: "Generate and view a conversation catch-up summary.",
    author: "Codex Deck",
    homes: ["codex"],
  },
  canDisable: true,
  defaultEnabled: true,
  hasClient: true,
};
