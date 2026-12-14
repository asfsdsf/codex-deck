import { Activity } from "lucide-react";
import { lazy } from "react";
import type { ClientModule, ViewProps } from "../../plugin-sdk";
import { monitorPerformance, takeStartupSamples } from "./performance";

const PerformanceView = lazy(() => import("./performance-view"));

/** Settings → Performance and `/performance`: timings of this tab. */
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
  },
};

export default client;
