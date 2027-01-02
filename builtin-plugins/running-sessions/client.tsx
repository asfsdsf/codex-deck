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
      description:
        "Search running and open sessions across homes and providers",
      component: RunningSessions,
      requiresSession: false,
      ai: {
        docPath: "/doc/plugins/codex-deck.running-sessions",
        preset:
          "Help the user find open sessions across Codex homes, agent homes and chat providers. Consult the live documentation below for search, View options, collapsible groups, previews, session menus and navigation. Explain how session actions follow the owning home, how pins work in Running and when Stop ends an active turn.",
        suggestions: [
          "How can I see all open sessions?",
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
