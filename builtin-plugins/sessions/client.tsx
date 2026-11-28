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
      icon: Code2,
      order: 20,
      component: shellPiece(SessionList),
    });
  },
};

export default client;
