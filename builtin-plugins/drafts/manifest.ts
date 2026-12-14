import type { BuiltinPluginMeta } from "../types";

export const draftsPlugin: BuiltinPluginMeta = {
  manifest: {
    id: "codex-deck.drafts",
    uuid: "7516640a-1609-4087-a442-7fbddc39ec19",
    name: "Drafts",
    version: "1.0.0",
    description:
      "Keep unsent messages in this browser for each conversation, across switches and reloads, and mark the conversations that have one.",
    author: "Codex Deck",
  },
  canDisable: true,
  defaultEnabled: true,
  hasClient: true,
  splitFrom: "codex-deck.sessions",
};
