import { lazy } from "react";
import { WorkspaceSettings, WorkspaceSwitcher } from "./workspace-settings";
import { Code2, LayoutDashboard } from "lucide-react";
import type { ClientModule } from "../../plugin-sdk";
import { shellPiece } from "../client-types";

const SessionList = lazy(() => import("./session-list"));

const client: ClientModule = {
  apply(ctx) {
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
    ctx.panes.register("left", {
      id: "sessions",
      title: "Codex",
      description: "Browse and search Codex conversations",
      icon: Code2,
      order: 20,
      component: shellPiece(SessionList),
    });
  },
};

export default client;
