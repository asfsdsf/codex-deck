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
      ai: {
        docPath: "/doc/plugins/codex-deck.tasks",
        preset:
          "Help interpret the Tasks pane, which tracks subagents spawned by the source session. Explain task ownership, state and handoff. Curl the live Tasks documentation URL below if you need Codex Deck task APIs or right-pane details. Ask for task details if they aren't available. Do not invent progress.",
        suggestions: [
          "Which tasks need my attention?",
          "How do I follow a subagent?",
        ],
      },
      icon: TasksIcon,
      order: 30,
      component: shellPiece(TasksView),
      onOpen: () => builtinShell.refreshTerminalRuns(),
    });
  },
};

export default client;
