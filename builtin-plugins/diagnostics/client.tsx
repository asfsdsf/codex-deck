import { lazy } from "react";
import type { ClientModule, ViewProps } from "../../plugin-sdk";

const ConfigDiagnostics = lazy(() => import("./config-diagnostics"));

function ConfigDiagnosticsView({ context }: ViewProps) {
  return <ConfigDiagnostics threadId={context.threadId} />;
}

const client: ClientModule = {
  apply(ctx) {
    ctx.views.register({
      id: "debug-config",
      title: "Configuration diagnostics",
      component: ConfigDiagnosticsView,
    });
    ctx.commands.register({
      id: "debug-config",
      title: "Configuration diagnostics",
      description:
        "Inspect configuration layers, value origins, and requirements",
      run: () => ctx.navigate.view("debug-config"),
    });
  },
};

export default client;
