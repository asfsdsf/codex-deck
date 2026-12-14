import { lazy } from "react";
import type { ClientModule, ViewProps } from "../../plugin-sdk";

const RetainedWarnings = lazy(() => import("./retained-warnings"));

function WarningsView({ context }: ViewProps) {
  return <RetainedWarnings threadId={context.threadId} />;
}

const client: ClientModule = {
  apply(ctx) {
    ctx.views.register({
      id: "warnings",
      title: "Retained warnings",
      component: WarningsView,
    });
    ctx.commands.register({
      id: "warnings",
      title: "Retained warnings",
      description: "Read retained configuration warnings and deprecations",
      run: () => ctx.navigate.view("warnings"),
    });
  },
};

export default client;
