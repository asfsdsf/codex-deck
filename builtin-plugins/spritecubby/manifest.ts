import type { BuiltinPluginMeta } from "../types";
import { SPRITECUBBY_PLUGIN_ID } from "./types";

/**
 * SpriteCubby: a pixel office of agents, run from a checkout and shown as a
 * view. One office serves every Codex home: its settings and state are global.
 */
export const spritecubbyPlugin: BuiltinPluginMeta = {
  manifest: {
    id: SPRITECUBBY_PLUGIN_ID,
    name: "SpriteCubby",
    version: "1.0.0",
    description:
      "Run a SpriteCubby pixel office from a folder or Git repository and show it in the left pane. Its Codex agents share their sessions with the Codex pane.",
    author: "Codex Deck",
  },
  canDisable: true,
  defaultEnabled: true,
  hasClient: true,
  scope: "global",
};
