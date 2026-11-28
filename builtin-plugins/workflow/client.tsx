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
      icon: Workflow,
      order: 30,
      component: shellPiece(WorkflowView),
    });
  },
};

export default client;
