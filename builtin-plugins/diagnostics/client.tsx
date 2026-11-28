import { lazy } from "react";
import type { ClientModule, ViewProps } from "../../plugin-sdk";

const RetainedWarnings = lazy(() => import("./retained-warnings"));
const ConfigDiagnostics = lazy(() => import("./config-diagnostics"));

function WarningsView({ context }: ViewProps) {
  return <RetainedWarnings threadId={context.threadId} />;
}

function ConfigDiagnosticsView({ context }: ViewProps) {
  return <ConfigDiagnostics threadId={context.threadId} />;
}

const client: ClientModule = {
  apply(ctx) {
    ctx.views.register({
      id: "warnings",
      title: "Retained warnings",
      component: WarningsView,
    });
    ctx.views.register({
      id: "debug-config",
      title: "Configuration diagnostics",
      component: ConfigDiagnosticsView,
    });
    ctx.commands.register({
      id: "warnings",
      title: "Retained warnings",
      description: "Read retained configuration warnings and deprecations",
      run: () => ctx.navigate.view("warnings"),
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
