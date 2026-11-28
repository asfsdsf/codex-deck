import { lazy } from "react";
import { Zap } from "lucide-react";
import type { ClientModule } from "../../plugin-sdk";
import { builtinShell } from "../../web/plugins/builtin-shell";
import { shellPiece } from "../client-types";

const HooksView = lazy(() => import("./hooks-view"));

const TITLE = "Hooks";
const DESCRIPTION = "Manage automation and view executions";

const client: ClientModule = {
  apply(ctx) {
    ctx.panes.register("right", {
      id: "hooks",
      title: TITLE,
      description: DESCRIPTION,
      icon: Zap,
      order: 50,
      component: shellPiece(HooksView),
      onOpen: () => builtinShell.refreshHooks(),
    });
    ctx.commands.register({
      id: "hooks",
      title: TITLE,
      description: DESCRIPTION,
      requiresSession: true,
      run: () => {
        ctx.navigate.pane("right", "hooks");
      },
    });
  },
};

export default client;
