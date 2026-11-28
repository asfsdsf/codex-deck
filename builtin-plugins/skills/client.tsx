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
