import type { Context } from "hono";
import type { CodexAppServerClientFacade } from "../api/codex-app-server";
import { isPluginError, pluginErrorStatus } from "../api/plugins/errors";
import { responseStatusForError, toErrorMessage } from "../api/server/utils";

export interface BuiltinCodexRouteOptions {
  /** Subscribe the server to app-server events before a route reads live state. */
  subscribe?: () => void;
  /** The `codex` service of the plugin context (`ctx.use("codex")`). */
  getClient: () => Partial<CodexAppServerClientFacade>;
}

/** HTTP status of a route failure, whether or not it crossed a service. */
export function builtinRouteErrorStatus(error: unknown) {
  return (
    isPluginError(error)
      ? pluginErrorStatus(error)
      : responseStatusForError(error)
  ) as 500;
}

/** Native routes keep validation in their feature module and share error transport. */
export function builtinCodexRouteRunner(deps: BuiltinCodexRouteOptions) {
  return async (
    c: Context,
    work: (client: Partial<CodexAppServerClientFacade>) => Promise<unknown>,
  ) => {
    try {
      deps.subscribe?.();
      const result = await work(deps.getClient());
      return result instanceof Response ? result : c.json(result);
    } catch (error) {
      return c.json(
        { error: toErrorMessage(error) },
        builtinRouteErrorStatus(error),
      );
    }
  };
}
