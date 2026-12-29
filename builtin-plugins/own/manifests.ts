import type { BuiltinPluginMeta } from "../types";

function builtin(
  id: string,
  uuid: string,
  name: string,
  description: string,
): BuiltinPluginMeta {
  return {
    manifest: {
      id: `codex-deck.${id}`,
      uuid,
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
  "842407f2-6e5b-4dfe-8115-92d1b9f47b7e",
  "Computer use",
  "Let Codex operate Windows and macOS apps through Codex Deck's open source helper.",
);

export const browserUsePlugin = builtin(
  "browser-use",
  "84eb7fad-68a2-4b8d-a9e0-310f380e3153",
  "Browser use",
  "Let Codex read and operate pages in Chrome or Edge, with Codex Deck in the browser side panel.",
);
