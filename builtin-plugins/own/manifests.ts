import type { BuiltinPluginMeta } from "../types";

function builtin(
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

/** Computer use and Browser use: Codex Deck's own open source engines. */
export const computerUsePlugin = builtin(
  "computer-use",
  "Computer use",
  "Let Codex operate macOS apps through Codex Deck's open source helper.",
);

export const browserUsePlugin = builtin(
  "browser-use",
  "Browser use",
  "Let Codex read and operate pages in Chrome or Edge, with Codex Deck in the browser side panel.",
);
