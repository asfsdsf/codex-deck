import type { BuiltinPluginMeta } from "../types";

export const recapPlugin: BuiltinPluginMeta = {
  manifest: {
    id: "codex-deck.recap",
    name: "Conversation recap",
    version: "1.0.0",
    description: "Generate and view a conversation catch-up summary.",
    author: "Codex Deck",
  },
  canDisable: true,
  defaultEnabled: true,
  hasClient: true,
};
