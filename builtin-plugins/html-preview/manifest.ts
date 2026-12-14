import type { BuiltinPluginMeta } from "../types";

export const HTML_PREVIEW_PLUGIN_ID = "codex-deck.html-preview";

export const htmlPreviewPlugin: BuiltinPluginMeta = {
  manifest: {
    id: HTML_PREVIEW_PLUGIN_ID,
    uuid: "e465e44b-686a-49bb-b281-1d761be4ade3",
    name: "HTML preview",
    version: "1.0.0",
    description:
      "Render HTML files in the Files pane, with their code a click away.",
    author: "Codex Deck",
    homes: ["codex", "agent"],
  },
  canDisable: true,
  defaultEnabled: true,
  hasClient: true,
  dependsOn: ["codex-deck.files"],
};
