import { lazy } from "react";
import type { ClientModule, SlotProps, ViewProps } from "../../plugin-sdk";

const MemoryInsights = lazy(() => import("./memory-insights"));

function MemoryInsightsView({ context }: ViewProps) {
  return <MemoryInsights threadId={context.threadId} />;
}

function MemorySettingsInsights({ context }: SlotProps<"memory.settings">) {
  return <MemoryInsights threadId={context.threadId} />;
}

const TITLE = "Memory insights";

const client: ClientModule = {
  apply(ctx) {
    ctx.slots.register("memory.settings", {
      id: "insights-inline",
      title: TITLE,
      component: MemorySettingsInsights,
    });
    ctx.views.register({
      id: "memory-insights",
      title: TITLE,
      component: MemoryInsightsView,
    });
    ctx.commands.register({
      id: "memory-insights",
      title: TITLE,
      description: "Inspect memory readiness and conversation summaries",
      run: () => ctx.navigate.view("memory-insights"),
    });
  },
};

export default client;
