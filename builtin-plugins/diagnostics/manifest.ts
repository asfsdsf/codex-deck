import type { BuiltinPluginMeta } from "../types";

export const diagnosticsPlugin: BuiltinPluginMeta = {
  manifest: {
    id: "codex-deck.diagnostics",
    name: "Diagnostics",
    version: "1.0.0",
    description: "Inspect retained warnings and configuration value origins.",
    author: "Codex Deck",
  },
  canDisable: true,
  defaultEnabled: true,
  hasClient: true,
};
