import { lazy } from "react";
import type { ClientModule, IconProps } from "../../plugin-sdk";
import { RightPaneIcon } from "../../web/components/deepseek/right-pane-icons";
import { shellPiece } from "../client-types";

const GitView = lazy(() => import("./git-view"));

function GitIcon({ size, className }: IconProps) {
  return <RightPaneIcon name="git" size={size} className={className} />;
}

const TITLE = "Git";
const DESCRIPTION = "Changes in the working tree";

const client: ClientModule = {
  apply(ctx) {
    ctx.panes.register("right", {
      id: "git",
      title: TITLE,
      description: DESCRIPTION,
      ai: {
        docPath: "/doc/plugins/codex-deck.git",
        preset:
          "Help review the Git working tree in the source project. Distinguish staged, unstaged and untracked files. Use read-only inspection or ask for the diff. Curl the live Git documentation URL below if you need Codex Deck diff APIs or Git pane details. Do not stage, discard, commit or push changes without an explicit request.",
        suggestions: [
          "Review the working tree",
          "What should I test before committing?",
        ],
      },
      icon: GitIcon,
      order: 20,
      component: shellPiece(GitView),
    });
    ctx.commands.register({
      id: "diff",
      title: TITLE,
      description: DESCRIPTION,
      requiresSession: true,
      run: () => {
        ctx.navigate.pane("right", "git");
      },
    });
  },
};

export default client;
