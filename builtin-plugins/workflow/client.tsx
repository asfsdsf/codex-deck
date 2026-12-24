import { lazy } from "react";
import { Workflow } from "lucide-react";
import type { ClientModule } from "../../plugin-sdk";
import { shellPiece } from "../client-types";

const WorkflowView = lazy(() => import("./workflow-view"));

const client: ClientModule = {
  apply(ctx) {
    ctx.panes.register("left", {
      id: "workflow",
      title: "Workflow",
      description: "Manage workflows and their task sessions",
      ai: {
        scope: "home",
        docPath: "/doc/plugins/codex-deck.workflow",
        preset:
          "Help the user manage Codex Deck workflows and their task sessions. Curl the live Workflow documentation URL below for workflow APIs, task progress rules, and the full Workflow UI guide. Explain how to choose a project, prepare tasks and monitor progress. Ask which workflow they mean before discussing a specific run.",
        suggestions: [
          "Help me plan a workflow",
          "Where do I see task progress?",
        ],
      },
      icon: Workflow,
      order: 30,
      component: shellPiece(WorkflowView),
    });
  },
};

export default client;
