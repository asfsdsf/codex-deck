import { lazy } from "react";
import { Terminal } from "lucide-react";
import type { ClientModule } from "../../plugin-sdk";
import { shellPiece } from "../client-types";

const ProcessView = lazy(() => import("./process-view"));

const TITLE = "Process";
const DESCRIPTION = "Background processes and live output";

const client: ClientModule = {
  apply(ctx) {
    ctx.panes.register("right", {
      id: "process",
      title: TITLE,
      description: DESCRIPTION,
      icon: Terminal,
      order: 60,
      component: shellPiece(ProcessView),
    });
    ctx.commands.register({
      id: "ps",
      title: TITLE,
      description: DESCRIPTION,
      requiresSession: true,
      run: () => {
        ctx.navigate.pane("right", "process");
      },
    });
  },
};

export default client;
