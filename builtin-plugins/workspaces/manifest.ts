import type { BuiltinPluginMeta } from "../types";

export const WORKSPACES_PLUGIN_ID = "codex-deck.workspaces";

export const workspacesPlugin: BuiltinPluginMeta = {
  manifest: {
    id: WORKSPACES_PLUGIN_ID,
    uuid: "10d3fd7b-8adc-4fd6-bf22-830d6f7b16e5",
    name: "Workspaces",
    version: "1.0.0",
    description:
      "Save the project, selection, session list options and pane layout, and switch between them from the sidebar.",
    author: "Codex Deck",
    homes: ["codex"],
  },
  canDisable: true,
  defaultEnabled: true,
  hasClient: true,
  dependsOn: ["codex-deck.sessions"],
  splitFrom: "codex-deck.sessions",
};
