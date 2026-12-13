import type { BuiltinPluginMeta } from "../types";

export const experimentalPlugin: BuiltinPluginMeta = {
  manifest: {
    id: "codex-deck.experimental",
    uuid: "4ba322d3-09ce-4b03-bad3-41ad301ac807",
    name: "Experimental settings",
    version: "1.0.0",
    description: "Discover and configure experimental Codex features.",
    author: "Codex Deck",
    homes: ["codex"],
  },
  canDisable: true,
  defaultEnabled: true,
  hasClient: true,
};
