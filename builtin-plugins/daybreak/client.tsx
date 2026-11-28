import { lazy } from "react";
import type { ClientModule, ViewProps } from "../../plugin-sdk";

const DaybreakSettings = lazy(() => import("./daybreak-settings"));

function DaybreakView({ context }: ViewProps) {
  return context.threadId ? (
    <DaybreakSettings threadId={context.threadId} model={context.model} />
  ) : (
    <p>Select a session to manage Daybreak.</p>
  );
}

const TITLE = "Daybreak selection";

const client: ClientModule = {
  apply(ctx) {
    ctx.views.register({
      id: "daybreak",
      title: TITLE,
      component: DaybreakView,
    });
    ctx.commands.register({
      id: "daybreak",
      title: TITLE,
      description: "Manage eligible Daybreak access for new turns",
      requiresSession: true,
      run: () => ctx.navigate.view("daybreak"),
    });
  },
};

export default client;
