import type { BuiltinPluginMeta } from "../types";

function panePlugin(
  id: string,
  name: string,
  description: string,
  options: { required?: boolean } = {},
): BuiltinPluginMeta {
  return {
    manifest: {
      id: `codex-deck.${id}`,
      name,
      description,
      version: "1.0.0",
      author: "Codex Deck",
    },
    canDisable: !options.required,
    defaultEnabled: true,
    hasClient: true,
  };
}

/** Layout and pane built-ins; their client modules register the panes. */
export const panePlugins = [
  panePlugin(
    "left-pane",
    "Left pane",
    "Project navigation and workspace views",
  ),
  panePlugin(
    "right-pane",
    "Right pane",
    "Workspace tools, tabs, and split panes",
  ),
  panePlugin("terminal", "Terminal", "Open and manage interactive terminals"),
  panePlugin("sessions", "Sessions", "Browse and search Codex conversations", {
    required: true,
  }),
  panePlugin(
    "workflow",
    "Workflow",
    "Manage workflows and their task sessions",
  ),
  panePlugin("files", "Files", "Browse workspace files"),
  panePlugin("git", "Git", "Changes in the working tree"),
  panePlugin("tasks", "Tasks", "Subagents spawned by this session"),
  panePlugin("skills", "Skills", "Explore and manage agent capabilities"),
  panePlugin("hooks", "Hooks", "Manage automation and view executions"),
  panePlugin("process", "Process", "Background processes and live output"),
];
