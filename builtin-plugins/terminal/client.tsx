import { lazy } from "react";
import { Terminal } from "lucide-react";
import type { ClientModule } from "../../plugin-sdk";
import { shellPiece } from "../client-types";

const TerminalView = lazy(() => import("./terminal-view"));

const client: ClientModule = {
  apply(ctx) {
    ctx.panes.register("left", {
      id: "terminal",
      title: "Terminal",
      description: "Open and manage interactive terminals",
      icon: Terminal,
      order: 10,
      component: shellPiece(TerminalView),
    });
  },
};

export default client;
