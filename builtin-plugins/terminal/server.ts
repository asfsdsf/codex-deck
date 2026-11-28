import { PluginError } from "../../api/plugins/errors";
import type { PluginDefinition, ServiceObject } from "../../api/plugins/types";
import {
  listTerminalsWithBindings,
  readTerminalEvents,
  registerTerminalRoutes,
  watchTerminalChanges,
} from "../../api/server/terminal-routes";
import {
  optionalCount,
  requiredText,
  serviceInput,
} from "../panes/service-input";
import type { TerminalService } from "../panes/service-types";
import type { PaneServerDeps } from "../server-context";

export const TERMINAL_SERVICE_METHODS = ["list", "read"] as const;

function terminalService(): TerminalService {
  return {
    list: () => listTerminalsWithBindings(),
    read: async (params) => {
      const input = serviceInput(params);
      const terminalId = requiredText(input, "terminalId", 256);
      const result = readTerminalEvents(
        terminalId,
        optionalCount(input, "fromSeq") ?? 0,
      );
      if (!result) throw new PluginError("not-found", "Terminal not found.");
      return { terminalId, ...result };
    },
  };
}

/**
 * The Terminal built-in: the terminal API (mounted at
 * /api/plugins/codex-deck.terminal/routes), the read-only `terminal` service
 * and `terminal/changed` events. The terminal manager stays a process-wide
 * singleton, so write ownership (claim-write) and `fromSeq` replay are shared
 * by every browser exactly as before.
 */
export function terminalServer(deps: PaneServerDeps): PluginDefinition {
  return {
    provides: ["terminal"],
    async apply(ctx) {
      await ctx.effect(() => registerTerminalRoutes(ctx.routes));
      ctx.provide("terminal", terminalService() as unknown as ServiceObject, {
        expose: TERMINAL_SERVICE_METHODS,
      });
      await ctx.effect(() =>
        watchTerminalChanges((terminalId) =>
          deps.publish("terminal/changed", { terminalId }),
        ),
      );
    },
  };
}
