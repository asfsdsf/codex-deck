/**
 * The agents Codex Deck can start over ACP (Agent Client Protocol), with the
 * command that starts each one as an ACP server on stdio. Codex is not here:
 * Codex sessions keep going through Codex Deck's own app-server integration.
 *
 * `homeEnv` names the variable through which an agent chooses where it keeps
 * its settings, sign-ins and sessions (its home). Only agents with such a
 * variable get home choices; Codex Deck never changes HOME to move an agent.
 *
 * Browser-safe: shared by the server and the settings page.
 */

export interface AgentCatalogEntry {
  id: string;
  name: string;
  description: string;
  /** The executable, looked up on PATH unless it is a path. */
  command: string;
  args: string[];
  /** The variable that selects the agent's home; absent when it has none. */
  homeEnv?: string;
  /** Where the agent keeps its data when no home is chosen (for display). */
  defaultHome?: string;
  /** How to get the command, shown when it is not installed. */
  install?: string;
  /**
   * What the permission choice is called when Codex Deck approves every
   * request for the agent (it has no such mode over ACP); "Full Access" when
   * unset.
   */
  autoApproveLabel?: string;
}

export const AGENT_CATALOG: readonly AgentCatalogEntry[] = [
  {
    id: "claude",
    name: "Claude Code",
    description:
      "Anthropic's Claude Code through the claude-agent-acp adapter, fetched by npx on first use.",
    command: "npx",
    args: ["-y", "@agentclientprotocol/claude-agent-acp"],
    homeEnv: "CLAUDE_CONFIG_DIR",
    defaultHome: "~/.claude",
    install: "Needs Node.js (npx) and a Claude sign-in.",
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    description:
      "Google's Gemini CLI in ACP mode. A chosen home holds its own .gemini folder.",
    command: "gemini",
    args: ["--acp"],
    homeEnv: "GEMINI_CLI_HOME",
    defaultHome: "~",
    install: "npm install -g @google/gemini-cli",
  },
  {
    id: "agy",
    name: "Antigravity CLI",
    description:
      "Google Antigravity's CLI (agy) as an ACP server. It keeps ACP sessions apart from its terminal and desktop-app conversations.",
    command: "agy",
    args: ["acp"],
    homeEnv: "GEMINI_HOME",
    defaultHome: "~/.gemini",
    install: "Install the Antigravity CLI from antigravity.google.",
    // Its terminal's always-proceed mode, which ACP does not offer.
    autoApproveLabel: "Turbo",
  },
  {
    id: "opencode",
    name: "OpenCode",
    description: "OpenCode's ACP server.",
    command: "opencode",
    args: ["acp"],
    install: "brew install opencode (or npm install -g opencode-ai)",
  },
  {
    id: "qwen",
    name: "Qwen Code",
    description: "Qwen Code in ACP mode.",
    command: "qwen",
    args: ["--acp"],
    install: "npm install -g @qwen-code/qwen-code",
  },
  {
    id: "goose",
    name: "Goose",
    description: "Block's Goose agent.",
    command: "goose",
    args: ["acp"],
  },
  {
    id: "kimi",
    name: "Kimi Code",
    description: "Moonshot's Kimi Code CLI.",
    command: "kimi",
    args: ["acp"],
    homeEnv: "KIMI_CODE_HOME",
    defaultHome: "~/.kimi-code",
    install: "npm install -g @moonshot-ai/kimi-code",
  },
  {
    id: "dsh",
    name: "DeepSeek harness",
    description:
      "DeepSeek's harness (dsh) with its built-in ACP profile. It continues earlier sessions without sending their messages again; the DeepSeek harness addition plugin reads them from dsh's session files.",
    command: "dsh",
    args: ["--profile", "acp"],
    homeEnv: "DSH_HOME",
    defaultHome: "~/.dsh",
    install: "npm install -g @deepseek-ai/dsh",
  },
  {
    id: "copilot",
    name: "GitHub Copilot",
    description: "GitHub Copilot CLI in ACP mode.",
    command: "copilot",
    args: ["--acp", "--stdio"],
  },
  {
    id: "cursor",
    name: "Cursor Agent",
    description: "Cursor's agent CLI.",
    command: "cursor-agent",
    args: ["acp"],
  },
  {
    id: "kiro",
    name: "Kiro",
    description: "Kiro's CLI.",
    command: "kiro-cli",
    args: ["acp"],
  },
  {
    id: "droid",
    name: "Factory Droid",
    description: "Factory's Droid in ACP output mode.",
    command: "droid",
    args: ["exec", "--output-format", "acp"],
  },
  {
    id: "auggie",
    name: "Augment Code",
    description: "Augment Code's CLI.",
    command: "auggie",
    args: ["--acp"],
  },
  {
    id: "codebuddy",
    name: "CodeBuddy",
    description: "Tencent CodeBuddy Code.",
    command: "codebuddy",
    args: ["--acp"],
  },
  {
    id: "qoder",
    name: "Qoder CLI",
    description: "Qoder's CLI.",
    command: "qodercli",
    args: ["--acp"],
  },
  {
    id: "vibe",
    name: "Mistral Vibe",
    description: "Mistral's Vibe agent.",
    command: "vibe-acp",
    args: [],
  },
  {
    id: "hermes",
    name: "Hermes Agent",
    description: "Nous Research's Hermes agent.",
    command: "hermes",
    args: ["acp"],
  },
];

export function catalogEntry(id: string): AgentCatalogEntry | undefined {
  return AGENT_CATALOG.find((entry) => entry.id === id);
}
