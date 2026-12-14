import type { BuiltinPluginMeta } from "../types";

export const performancePlugin: BuiltinPluginMeta = {
  manifest: {
    id: "codex-deck.performance",
    uuid: "7b4457cc-fb54-4e83-85d5-afc66a944cc0",
    name: "Performance",
    version: "1.0.0",
    description:
      "Measure this tab's loading, rendering and remote request times. Samples stay in the browser.",
    author: "Codex Deck",
    homes: ["codex"],
  },
  canDisable: true,
  defaultEnabled: true,
  hasClient: true,
  splitFrom: "codex-deck.diagnostics",
};
