import type { BuiltinPluginMeta } from "../types";

export const translationPlugin: BuiltinPluginMeta = {
  manifest: {
    id: "codex-deck.translation",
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
