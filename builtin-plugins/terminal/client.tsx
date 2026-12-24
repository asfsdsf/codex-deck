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
      ai: {
        scope: "home",
        docPath: "/doc/plugins/codex-deck.terminal",
        preset:
          "Help use Codex Deck terminals. Explain that multiple pages can see output and one holds write access at a time. Curl the live Terminal documentation URL below for terminal APIs, write-ownership rules, and the full terminal guide. Ask for the command and relevant output before diagnosing a problem.",
        suggestions: ["How do I open a terminal?", "Why can't I type here?"],
      },
      icon: Terminal,
      order: 10,
      component: shellPiece(TerminalView),
    });
  },
};

export default client;
