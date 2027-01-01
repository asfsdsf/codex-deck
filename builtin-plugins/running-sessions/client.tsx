import { lazy } from "react";
import { Activity } from "lucide-react";
import type { ClientModule } from "../../plugin-sdk";
import { RUNNING_PANE } from "./sessions";

const RunningSessions = lazy(() => import("./running-sessions"));

const client: ClientModule = {
  apply(ctx) {
    const pane = {
      id: RUNNING_PANE,
      icon: Activity,
      description: "Live conversations across all homes and providers",
      component: RunningSessions,
      requiresSession: false,
      ai: {
        docPath: "/doc/plugins/codex-deck.running-sessions",
        preset:
          "Help the user find running sessions across Codex homes, agent homes and chat providers. Consult the live documentation below for activity and navigation. Explain how to open a session and where to find turns waiting for input.",
        suggestions: [
          "Which sessions appear here?",
          "Where are sessions waiting for me?",
        ],
      },
    };
    ctx.panes.register("left", { ...pane, title: "Running", order: 25 });
    ctx.panes.register("right", {
      ...pane,
      title: "Running sessions",
      order: 35,
    });
  },
};

export default client;
