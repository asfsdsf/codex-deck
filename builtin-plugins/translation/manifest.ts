import type { BuiltinPluginMeta } from "../types";

export const translationPlugin: BuiltinPluginMeta = {
  manifest: {
    id: "codex-deck.translation",
    uuid: "47d21d10-3a79-43ec-ab36-409a004822c7",
    name: "Translation",
    version: "1.0.0",
    description:
      "Translate conversation text using the configured translation backend.",
    author: "Codex Deck",
  },
  canDisable: true,
  defaultEnabled: true,
  hasClient: false,
};
