import type { BuiltinPluginMeta } from "../types";
import { SESSION_PROCESS_PLUGIN_ID } from "./types";

export const sessionProcessPlugin: BuiltinPluginMeta = {
  manifest: {
    id: SESSION_PROCESS_PLUGIN_ID,
    uuid: "1f8313e9-8c53-4bd6-872d-a5fd46748325",
    name: "Session process",
    version: "1.0.0",
    description:
      "Show beside each session whether Codex Deck holds it (running, idle or not open here), and start or stop it from there.",
    author: "Codex Deck",
    homes: ["codex", "agent"],
  },
  canDisable: true,
  defaultEnabled: true,
  hasClient: true,
};
