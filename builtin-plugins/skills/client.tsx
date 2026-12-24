import { lazy } from "react";
import { Sparkles } from "lucide-react";
import type { ClientModule } from "../../plugin-sdk";
import { builtinShell } from "../../web/plugins/builtin-shell";
import { shellPiece } from "../client-types";

const SkillsView = lazy(() => import("./skills-view"));

const TITLE = "Skills";
const DESCRIPTION = "Explore and manage agent capabilities";

const client: ClientModule = {
  apply(ctx) {
    ctx.panes.register("right", {
      id: "skills",
      title: TITLE,
      description: DESCRIPTION,
      ai: {
        docPath: "/doc/plugins/codex-deck.skills",
        preset:
          "Help use and manage skills in Codex Deck. Explain when a skill is selected, its SKILL.md instructions and where it is installed. Curl the live Skills documentation URL below if you need Codex Deck skills endpoints or pane details. Ask which skill and scope the user means before suggesting changes.",
        suggestions: ["Help me write a skill", "Why isn't a skill available?"],
      },
      icon: Sparkles,
      order: 40,
      component: shellPiece(SkillsView),
      onOpen: () => builtinShell.refreshSkills(),
    });
    ctx.commands.register({
      id: "skills",
      title: TITLE,
      description: DESCRIPTION,
      requiresSession: true,
      run: () => {
        ctx.navigate.pane("right", "skills");
      },
    });
  },
};

export default client;
