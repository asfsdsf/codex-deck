import type { BuiltinPluginMeta } from "../types";

export const exportPlugin: BuiltinPluginMeta = {
  manifest: {
    id: "codex-deck.export",
    name: "Transcript export",
    version: "1.0.0",
    description: "Download the available conversation as Markdown.",
    author: "Codex Deck",
  },
  canDisable: true,
  defaultEnabled: true,
  hasClient: true,
};
