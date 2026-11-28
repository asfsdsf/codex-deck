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

/** Built-ins backed by Moonshot's Kimi Computer Use (KimiCU.app, macOS). */
export const computerUsePlugin = kimiPlugin(
  "computer-use",
  "Computer use",
  "Let Codex operate macOS apps in the background through Kimi Computer Use.",
);

export const browserUsePlugin = kimiPlugin(
  "browser-use",
  "Browser use",
  "Let Codex read and operate pages in Chrome or Edge through the Kimi browser extension.",
);
