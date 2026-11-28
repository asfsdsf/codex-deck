import { lazy } from "react";
import type { ClientModule, ViewProps } from "../../plugin-sdk";

const TranscriptExport = lazy(() => import("./transcript-export"));

function ExportView({ context, args }: ViewProps) {
  return context.threadId ? (
    <TranscriptExport threadId={context.threadId} filename={args} />
  ) : (
    <p>Select a session to export.</p>
  );
}

const TITLE = "Export transcript";

const client: ClientModule = {
  apply(ctx) {
    ctx.views.register({ id: "export", title: TITLE, component: ExportView });
    ctx.commands.register({
      id: "export",
      title: TITLE,
      description: "Export the conversation as Markdown",
      supportsInlineArgs: true,
      requiresSession: true,
      run: ({ args }) => ctx.navigate.view("export", args),
    });
  },
};

export default client;
