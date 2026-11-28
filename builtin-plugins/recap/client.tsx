import { lazy } from "react";
import type { ClientModule, ViewProps } from "../../plugin-sdk";

const ConversationRecap = lazy(() => import("./conversation-recap"));

function RecapView({ context }: ViewProps) {
  return context.threadId ? (
    <ConversationRecap threadId={context.threadId} />
  ) : (
    <p>Select a session for a recap.</p>
  );
}

const TITLE = "Conversation recap";

const client: ClientModule = {
  apply(ctx) {
    ctx.views.register({ id: "recap", title: TITLE, component: RecapView });
    ctx.commands.register({
      id: "recap",
      title: TITLE,
      description: "Generate a brief conversation catch-up",
      requiresSession: true,
      run: () => ctx.navigate.view("recap"),
    });
  },
};

export default client;
