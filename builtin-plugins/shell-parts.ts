import type { BuiltinPluginMeta } from "./types";

function shellPart(
  id: string,
  uuid: string,
  name: string,
  description: string,
  canDisable = false,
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
    canDisable,
    defaultEnabled: true,
    hasClient: true,
  };
}

/**
 * The app's own interface, as built-ins that register its parts
 * (`ctx.components`). Most are required, and any of them can be replaced.
 */
export const shellPartPlugins = [
  shellPart(
    "conversation",
    "5ac7ac4f-8f5d-41cd-8290-96b86278b249",
    "Conversation",
    "The conversation, its header, find bar, side chats and notices",
  ),
  shellPart(
    "composer",
    "b8dee231-d250-48a3-80ad-7c1bfb57c679",
    "Message composer",
    "The box messages are written and sent from",
  ),
  shellPart(
    "home-picker",
    "e675e57c-1ae0-4f9e-bbbb-7ed8d91cd35c",
    "Home picker",
    "Switch between Codex homes, agent homes and chat providers",
  ),
  shellPart(
    "settings",
    "cb0c3f9c-9fe5-44a9-8080-e62d60768d83",
    "Settings",
    "The Settings window",
  ),
  shellPart(
    "dialogs",
    "0bb6842f-6d83-4b83-ad27-cc4f7bd32dc4",
    "Dialogs",
    "Rename, delete, review, status and workflow dialogs",
  ),
  shellPart(
    "assistant",
    "4deb7f79-5b27-4806-a72c-75907c10ea6f",
    "Assistant and toasts",
    "The assistant window and the page's short messages",
  ),
  shellPart(
    "workspace-views",
    "c133cad7-b248-4800-80e8-810700b148a7",
    "Agent and chat workspaces",
    "What the page shows for agent homes and chat providers",
  ),
  shellPart(
    "pets",
    "72f94134-7e90-48c8-9f18-95afe4f4ee80",
    "Pets",
    "The companion on the page and its picker",
    true,
  ),
  shellPart(
    "transport",
    "359b4e25-559a-4a5d-9914-de9fd957e808",
    "Transport and connections",
    "HTTP requests, live session and conversation streams, and realtime updates",
  ),
  shellPart(
    "state",
    "36694532-f038-49dd-84e5-934fab8be2c6",
    "App state and actions",
    "Session selection, home switching, navigation, and message sending",
  ),
];

/**
 * They keep running under a replacement, which covers them part by part, so
 * one that draws a single dialog does not take the others away.
 */
export const SHELL_PART_PLUGINS: ReadonlySet<string> = new Set(
  shellPartPlugins.map((plugin) => plugin.manifest.id),
);
