import type { BuiltinPluginMeta } from "../types";
import { AGENTS_PLUGIN_ID } from "./types";

/**
 * Agents: Claude Code, Gemini CLI, Antigravity CLI, OpenCode and other
 * coding agents over ACP, each with its own homes. Codex keeps its own
 * integration. One list of agents serves every Codex home.
 *
 * Its server half runs the agents and lists each agent and home in Codex
 * Deck's home and provider picker, next to Codex homes and chat providers;
 * picking one opens the agent's workspace (`workspace.tsx`), and its
 * settings sit in Settings › Codex homes. Disabled, it lists nothing.
 */
export const agentsPlugin: BuiltinPluginMeta = {
  manifest: {
    id: AGENTS_PLUGIN_ID,
    uuid: "71b7a99a-117e-4446-9a2a-6454eb4b6826",
    name: "Agents",
    version: "1.0.0",
    description:
      "Run other coding agents (Claude Code, Gemini CLI, Antigravity CLI, OpenCode and more) over the Agent Client Protocol, with a home per agent where the agent supports one. Sessions and their history stay in each agent's own store.",
    author: "Codex Deck",
  },
  canDisable: true,
  defaultEnabled: true,
  hasClient: false,
  scope: "global",
};
