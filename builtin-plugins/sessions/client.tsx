import { lazy } from "react";
import { Code2 } from "lucide-react";
import type { ClientModule } from "../../plugin-sdk";
import { shellPiece } from "../client-types";

const SessionList = lazy(() => import("./session-list"));

const client: ClientModule = {
  apply(ctx) {
    ctx.panes.register("left", {
      id: "sessions",
      title: "Codex",
      description: "Browse and search Codex conversations",
      ai: {
        docPath: "/doc/plugins/codex-deck.sessions",
        preset:
          "Help find and organize conversations in this Codex home using project grouping, search and the session list. Curl the live Sessions documentation URL below to inspect session APIs, homes, and left-pane extensions. Explain how to choose a home and start or resume a conversation.",
        suggestions: [
          "How do I find an older session?",
          "How do I change homes?",
        ],
      },
      icon: Code2,
      // Keep Codex ahead of package panes that use the default order of 0.
      order: -10,
      component: shellPiece(SessionList),
    });
  },
};

export default client;
