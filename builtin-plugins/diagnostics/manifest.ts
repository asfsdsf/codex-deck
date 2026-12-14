import type { BuiltinPluginMeta } from "../types";

export const diagnosticsPlugin: BuiltinPluginMeta = {
  manifest: {
    id: "codex-deck.diagnostics",
    uuid: "42086cbe-87b2-46cd-ad5a-03520c7ac573",
    name: "Configuration diagnostics",
    version: "1.0.0",
    description:
      "Inspect configuration layers, value origins and requirements.",
    author: "Codex Deck",
    homes: ["codex"],
  },
  canDisable: true,
  defaultEnabled: true,
  hasClient: true,
};
