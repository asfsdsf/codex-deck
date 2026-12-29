import type { PluginDefinition } from "../../api/plugins/types";
import {
  NOTIFICATIONS,
  NOTIFICATIONS_DEVICES_CHANGED,
} from "../notifications/manifest";

/**
 * Watches the Workflow built-in's workflows and asks Notifications to alert
 * the opted-in devices when one completes or fails. Workflows are read only
 * while a device is opted in; each time devices change, the current states
 * become the new baseline, so no alert reports an older change.
 */
export function workflowNotificationsServer(): PluginDefinition {
  return {
    inject: ["workflow", NOTIFICATIONS],
    apply(ctx) {
      const workflow = ctx.use("workflow");
      const notifications = ctx.use(NOTIFICATIONS);
      const states = new Map<string, string>();
      async function check(baseline: boolean) {
        if (!(await notifications.hasDevices())) return;
        const summaries = await workflow.list();
        const known = new Set(summaries.map((item) => item.key));
        for (const key of states.keys())
          if (!known.has(key)) states.delete(key);
        for (const item of summaries) {
          const previous = states.get(item.key);
          states.set(item.key, item.status);
          if (
            !baseline &&
            previous &&
            previous !== item.status &&
            (item.status === "completed" || item.status === "failed")
          )
            await notifications.notify({
              category: item.status,
              workflow: item.key,
            });
        }
      }
      // Let the event bus wait for the opt-in baseline before processing a
      // subsequent workflow change, even when reading device storage is slow.
      const start = () =>
        check(true).catch(() =>
          ctx.logger.warn(
            "Workflow notifications are waiting for the workflow list.",
          ),
        );
      void start();
      ctx.on(NOTIFICATIONS_DEVICES_CHANGED, start);
      ctx.on("workflow/changed", () => check(false));
    },
  };
}
