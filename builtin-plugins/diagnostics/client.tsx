import { Activity } from "lucide-react";
import { monitorPerformance, takeStartupSamples } from "./performance";
import { lazy } from "react";
import type { ClientModule, ViewProps } from "../../plugin-sdk";

const PerformanceView = lazy(() => import("./performance-view"));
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
    const samples = takeStartupSamples();
    void ctx.effect(() => monitorPerformance(samples));
    ctx.settings.register({
      title: "Performance",
      description:
        "Measure this tab’s loading, rendering and remote request times. Samples stay in the browser.",
      icon: Activity,
      order: 30,
      component: ({ active }: ViewProps) => (
        <PerformanceView samples={samples} active={active} />
      ),
    });
    ctx.commands.register({
      id: "performance",
      title: "Performance",
      description: "View browser and remote timings",
      run: () => ctx.navigate.settings(),
    });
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
