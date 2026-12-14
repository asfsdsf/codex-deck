import type { BuiltinPluginMeta } from "../types";

export const workflowNotificationsPlugin: BuiltinPluginMeta = {
  manifest: {
    id: "codex-deck.workflow-notifications",
    uuid: "0150df6c-75ce-48b9-a5b2-e62f38c78637",
    name: "Workflow notifications",
    version: "1.0.0",
    description:
      "Notify the devices that opted in when a workflow completes or fails.",
    author: "Codex Deck",
    homes: ["codex"],
  },
  canDisable: true,
  defaultEnabled: true,
  hasClient: false,
  dependsOn: ["codex-deck.notifications", "codex-deck.workflow"],
  splitFrom: "codex-deck.notifications",
};
