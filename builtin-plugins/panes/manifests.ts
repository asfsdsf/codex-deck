import type { BuiltinPluginMeta } from "../types";

function panePlugin(
  id: string,
  uuid: string,
  name: string,
  description: string,
  options: { required?: boolean } = {},
): BuiltinPluginMeta {
  return {
    manifest: {
      id: `codex-deck.${id}`,
      uuid,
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
    "a70c6e21-a2eb-416a-9933-62aa863c7268",
    "Left pane",
    "Project navigation and workspace views",
  ),
  panePlugin(
    "right-pane",
    "431df711-bd87-4862-b57e-ac9615224593",
    "Right pane",
    "Workspace tools, tabs, and split panes",
  ),
  panePlugin(
    "terminal",
    "04b579f4-4db3-4107-9343-b5f81b989e07",
    "Terminal",
    "Open and manage interactive terminals",
  ),
  panePlugin(
    "sessions",
    "5b82cebe-825b-4d82-b504-d498e1c439c0",
    "Sessions",
    "Browse and search Codex conversations",
    {
      required: true,
    },
  ),
  panePlugin(
    "workflow",
    "cf5bcf44-81fc-447b-abb3-0b1827c1b050",
    "Workflow",
    "Manage workflows and their task sessions",
  ),
  panePlugin(
    "files",
    "58a7bbe2-c49a-4d7e-82f2-384354101daf",
    "Files",
    "Browse workspace files",
  ),
  panePlugin(
    "git",
    "491744a0-0e74-4c74-9161-21afd5d58742",
    "Git",
    "Changes in the working tree",
  ),
  panePlugin(
    "tasks",
    "3e03c9cf-0059-425b-8ce5-824e00c8538f",
    "Tasks",
    "Subagents spawned by this session",
  ),
  panePlugin(
    "skills",
    "fc112bf4-9948-433a-bb3e-fd85612c94d6",
    "Skills",
    "Explore and manage agent capabilities",
  ),
  panePlugin(
    "hooks",
    "ccbac39b-18ed-46c8-b7f6-1404ace347f9",
    "Hooks",
    "Manage automation and view executions",
  ),
  panePlugin(
    "process",
    "bafee2ce-b248-4015-9435-1e28ced493d5",
    "Process",
    "Background processes and live output",
  ),
];
