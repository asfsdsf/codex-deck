import type { BuiltinPluginMeta } from "../types";

export const agentConfigPlugin: BuiltinPluginMeta = {
  manifest: {
    id: "codex-deck.agent-config",
    uuid: "480d9b22-55ee-4ee6-a32b-475d3866298d",
    name: "Agent config",
    version: "1.0.0",
    description:
      "Preview model and reasoning defaults before creating an ACP session and edit the selected agent home’s native configuration.",
    author: "Codex Deck",
    homes: ["agent"],
  },
  canDisable: true,
  defaultEnabled: true,
  hasClient: true,
  scope: "global",
  dependsOn: ["codex-deck.agents"],
};
