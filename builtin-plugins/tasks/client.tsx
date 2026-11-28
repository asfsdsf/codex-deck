import { lazy } from "react";
import type { ClientModule, IconProps } from "../../plugin-sdk";
import { RightPaneIcon } from "../../web/components/deepseek/right-pane-icons";
import { builtinShell } from "../../web/plugins/builtin-shell";
import { shellPiece } from "../client-types";

const TasksView = lazy(() => import("./tasks-view"));

function TasksIcon({ size, className }: IconProps) {
  return <RightPaneIcon name="tasks" size={size} className={className} />;
}

const client: ClientModule = {
  apply(ctx) {
    ctx.panes.register("right", {
      id: "tasks",
      title: "Tasks",
      description: "Subagents spawned by this session",
      icon: TasksIcon,
      order: 30,
      component: shellPiece(TasksView),
      onOpen: () => builtinShell.refreshTerminalRuns(),
    });
  },
};

export default client;
