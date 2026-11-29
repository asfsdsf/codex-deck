import type { BuiltinPluginMeta } from "../types";

function kimiPlugin(
  id: string,
  name: string,
  description: string,
): BuiltinPluginMeta {
  return {
    manifest: {
      id: `codex-deck.${id}`,
      name,
      version: "1.0.0",
      description,
      author: "Codex Deck",
    },
    canDisable: true,
    defaultEnabled: true,
    hasClient: true,
  };
}

/** Computer use and Browser use: Codex Deck's open source engines, with Kimi as an alternative. */
export const computerUsePlugin = kimiPlugin(
  "computer-use",
  "Computer use",
  "Let Codex operate macOS apps through Codex Deck's open source helper (or Kimi Computer Use).",
);

export const browserUsePlugin = kimiPlugin(
  "browser-use",
  "Browser use",
  "Let Codex read and operate pages in Chrome or Edge, with a chat in the browser side panel.",
);
