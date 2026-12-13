import type { BuiltinPluginMeta } from "../types";

export const exportPlugin: BuiltinPluginMeta = {
  manifest: {
    id: "codex-deck.export",
    uuid: "ee77258c-d057-4eb3-ab60-b86329193acf",
    name: "Transcript export",
    version: "1.0.0",
    description: "Download the available conversation as Markdown.",
    author: "Codex Deck",
    homes: ["codex"],
  },
  canDisable: true,
  defaultEnabled: true,
  hasClient: true,
};
