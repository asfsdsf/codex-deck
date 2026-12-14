import { LayoutDashboard } from "lucide-react";
import type { ClientModule } from "../../plugin-sdk";
import { WORKSPACES_PLUGIN_ID } from "./manifest";
import { WorkspaceSettings, WorkspaceSwitcher } from "./workspace-settings";

const LEGACY = `/${encodeURIComponent("codex-deck.sessions")}/layouts.v1.`;
const CURRENT = `/${encodeURIComponent(WORKSPACES_PLUGIN_ID)}/layouts.v1.`;

/**
 * Presets saved while Workspaces was part of Sessions live under that
 * plugin's browser state. Move them (for every home) the first time.
 */
function adoptSessionsPresets() {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith("codex-deck.plugin-state/") && key.includes(LEGACY))
        keys.push(key);
    }
    for (const key of keys) {
      const target = key.replace(LEGACY, CURRENT);
      const value = localStorage.getItem(key);
      if (value !== null && localStorage.getItem(target) === null)
        localStorage.setItem(target, value);
      localStorage.removeItem(key);
    }
  } catch {
    // Storage is unavailable: there is nothing saved to move.
  }
}

const client: ClientModule = {
  apply(ctx) {
    adoptSessionsPresets();
    ctx.settings.register({
      title: "Workspaces",
      description:
        "Save the current project, selection, list options and pane layout for this home in this browser.",
      order: 5,
      icon: LayoutDashboard,
      component: WorkspaceSettings,
    });
    ctx.commands.register({
      id: "workspaces",
      title: "Workspaces",
      description: "Save or restore a workspace layout",
      run: () => ctx.navigate.settings(),
    });
    ctx.slots.register("app.sidebar", {
      id: "workspaces",
      title: "Workspaces",
      component: WorkspaceSwitcher,
    });
  },
};

export default client;
