import { PluginError } from "../../api/plugins/errors";
import type { PluginDefinition, ServiceObject } from "../../api/plugins/types";
import { registerHookRunRoutes } from "../../api/server/hook-run-routes";
import {
  buildHooksResponse,
  registerHooksRoutes,
} from "../../api/server/hooks-routes";
import { requiredText, serviceInput } from "../panes/service-input";
import type { HooksService } from "../panes/service-types";
import type { PaneServerDeps } from "../server-context";

export const HOOKS_SERVICE_METHODS = ["list", "runs"] as const;

/**
 * The Hooks built-in: the hooks pane's routes (mounted at
 * /api/plugins/codex-deck.hooks/routes), the read-only `hooks` service and
 * `hooks/run` events. Hook state is read and written through `codex`.
 */
export function hooksServer(deps: PaneServerDeps): PluginDefinition {
  return {
    inject: ["codex"],
    provides: ["hooks"],
    async apply(ctx) {
      const client = () => ctx.use("codex");
      registerHooksRoutes(ctx.routes, {
        resolveSessionProjectPath: deps.resolveSessionProjectPath,
        resolveWorkflowProjectPath: deps.resolveWorkflowProjectPath,
        workflowRouteUnavailable: deps.workflowRouteUnavailable,
        getClient: client,
      });
      registerHookRunRoutes(ctx.routes, client);
      const service: HooksService = {
        list: async (params) => {
          const threadId = requiredText(serviceInput(params), "threadId", 256);
          const cwd = await deps.resolveSessionProjectPath(threadId);
          if (cwd === undefined)
            throw new PluginError("not-found", "Session not found.");
          return buildHooksResponse(
            threadId,
            cwd,
            "Session has no project directory.",
            "Project directory is unavailable.",
            client(),
          );
        },
        runs: async (params) => {
          const threadId = requiredText(serviceInput(params), "threadId", 256);
          return client().listHookRuns?.(threadId) ?? [];
        },
      };
      ctx.provide("hooks", service as unknown as ServiceObject, {
        expose: HOOKS_SERVICE_METHODS,
      });
      await ctx.effect(() =>
        deps.onAppServerEvent((event) => {
          if (event.type !== "hook_run") return;
          deps.publish(
            "hooks/run",
            { threadId: event.threadId || null, event: event.run.eventName },
            { threadId: event.threadId || null },
          );
        }),
      );
    },
  };
}
