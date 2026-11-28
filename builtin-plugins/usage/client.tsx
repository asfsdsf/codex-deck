import { lazy } from "react";
import type { ClientModule, ViewProps } from "../../plugin-sdk";

const UsageDashboard = lazy(() => import("./usage-dashboard"));

function UsageView({ context }: ViewProps) {
  return <UsageDashboard threadId={context.threadId} />;
}

const TITLE = "Usage dashboard";

const client: ClientModule = {
  apply(ctx) {
    ctx.views.register({ id: "usage", title: TITLE, component: UsageView });
    ctx.commands.register({
      id: "usage",
      title: TITLE,
      description: "View usage, rate limits, credit estimates, and resets",
      run: () => ctx.navigate.view("usage"),
    });
  },
};

export default client;
