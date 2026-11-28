import type { BuiltinPluginMeta } from "../types";

export const experimentalPlugin: BuiltinPluginMeta = {
  manifest: {
    id: "codex-deck.experimental",
    name: "Experimental settings",
    version: "1.0.0",
    description: "Discover and configure experimental Codex features.",
    author: "Codex Deck",
  },
  canDisable: true,
  defaultEnabled: true,
  hasClient: true,
};
