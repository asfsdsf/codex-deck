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
      ai: {
        docPath: "/doc/plugins/codex-deck.hooks",
        preset:
          "Explain the Hooks pane, which manages automation and shows executions. Help design a hook or trace a failure from its event, match conditions and output. Curl the live Hooks documentation URL below to verify hook APIs and supported configuration before proposing changes.",
        suggestions: ["Help me set up a hook", "Why didn't my hook run?"],
      },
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
