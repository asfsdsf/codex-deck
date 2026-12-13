import type { BuiltinPluginMeta } from "../types";
import { TURN_CHANGES_PLUGIN_ID } from "./types";

export const turnChangesPlugin: BuiltinPluginMeta = {
  manifest: {
    id: TURN_CHANGES_PLUGIN_ID,
    uuid: "15d9bdfa-0b1b-45a6-8c65-63eb319bbca7",
    name: "Turn changes",
    version: "1.0.0",
    description:
      "After a turn ends, list the files it changed and open their diffs in the right pane.",
    author: "Codex Deck",
    homes: ["codex", "agent"],
  },
  canDisable: true,
  defaultEnabled: true,
  hasClient: true,
};
