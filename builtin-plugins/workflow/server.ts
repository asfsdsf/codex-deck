import { PluginError } from "../../api/plugins/errors";
import type { PluginDefinition, ServiceObject } from "../../api/plugins/types";
import {
  getWorkflowDetail,
  listProjectWorkflows,
  registerWorkflowRoutes,
  watchWorkflowChanges,
} from "../../api/server/workflow-routes";
import { toErrorMessage } from "../../api/server/utils";
import {
  optionalText,
  requiredText,
  serviceInput,
} from "../panes/service-input";
import type { WorkflowService } from "../panes/service-types";
import type { PaneServerDeps } from "../server-context";

export const WORKFLOW_SERVICE_METHODS = ["list", "get"] as const;

function workflowService(): WorkflowService {
  return {
    list: (params) =>
      listProjectWorkflows(optionalText(serviceInput(params), "project")),
    get: async (params) => {
      const key = requiredText(serviceInput(params), "key", 512);
      try {
        return await getWorkflowDetail(key);
      } catch (error) {
        const message = toErrorMessage(error);
        if (message.toLowerCase().includes("not found"))
          throw new PluginError("not-found", message);
        throw error;
      }
    },
  };
}

/**
 * The Workflow built-in: the workflow API (mounted at
 * /api/plugins/codex-deck.workflow/routes), the read-only `workflow` service
 * and `workflow/changed` events. Running workflows keep running on the daemon
 * while the built-in is disabled.
 */
export function workflowServer(deps: PaneServerDeps): PluginDefinition {
  return {
    provides: ["workflow"],
    async apply(ctx) {
      // In remote mode browsers reach workflows only through requests the CLI
      // relays; a service call cannot tell those apart, so it is plugin-only.
      const browsersMayRead = !deps.workflowRouteUnavailable(new Headers());
      registerWorkflowRoutes(ctx.routes, {
        workflowRouteUnavailable: deps.workflowRouteUnavailable,
      });
      ctx.provide("workflow", workflowService() as unknown as ServiceObject, {
        expose: browsersMayRead ? WORKFLOW_SERVICE_METHODS : [],
      });
      await ctx.effect(() =>
        watchWorkflowChanges((workflowKey) =>
          deps.publish("workflow/changed", { workflowKey }),
        ),
      );
    },
  };
}
