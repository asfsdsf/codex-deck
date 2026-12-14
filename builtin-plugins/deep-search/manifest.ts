import type { BuiltinPluginMeta } from "../types";

export const DEEP_SEARCH_PLUGIN_ID = "codex-deck.deep-search";

export const deepSearchPlugin: BuiltinPluginMeta = {
  manifest: {
    id: DEEP_SEARCH_PLUGIN_ID,
    uuid: "a75ba9a0-582b-4e50-9fea-25a80d1d57af",
    name: "Deep search",
    version: "1.0.0",
    description:
      "Show the matching messages under each session a deep search finds, and open the conversation at one.",
    author: "Codex Deck",
    homes: ["codex"],
  },
  canDisable: true,
  defaultEnabled: true,
  hasClient: true,
  dependsOn: ["codex-deck.sessions"],
  splitFrom: "codex-deck.sessions",
};
