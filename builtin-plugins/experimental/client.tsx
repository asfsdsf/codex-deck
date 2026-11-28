import { lazy } from "react";
import type { ClientModule, ViewProps } from "../../plugin-sdk";

const ExperimentalFeatures = lazy(() => import("./experimental-features"));

function ExperimentalView({ context }: ViewProps) {
  return <ExperimentalFeatures threadId={context.threadId} />;
}

const TITLE = "Experimental features";

const client: ClientModule = {
  apply(ctx) {
    ctx.views.register({
      id: "experimental",
      title: TITLE,
      component: ExperimentalView,
    });
    ctx.commands.register({
      id: "experimental",
      title: TITLE,
      description: "Discover and configure experimental features",
      run: () => ctx.navigate.view("experimental"),
    });
  },
};

export default client;
