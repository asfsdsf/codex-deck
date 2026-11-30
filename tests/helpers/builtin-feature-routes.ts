import { Hono } from "hono";
import type { CodexAppServerClientFacade } from "../../api/codex-app-server";
import { PLUGIN_API_BASE } from "../../api/plugins/http-types";
import type { PluginContext } from "../../api/plugins/types";
import { builtinServerDefinitions } from "../../builtin-plugins/server";
import { registerNativeWorkflowRoutes as mcp } from "../../api/server/native-workflow-routes";

/**
 * Built-in plugin routes mounted where the host serves them, without a host.
 * Services the built-ins provide are not registered anywhere.
 */
export function registerBuiltinPluginRoutes(
  app: Hono,
  options: {
    getClient?: () => Partial<CodexAppServerClientFacade>;
    subscribe?: () => void;
    getTranslationCommand?: () => string | undefined;
  } = {},
) {
  const getClient = options.getClient ?? (() => ({}));
  const definitions = builtinServerDefinitions({
    subscribe: options.subscribe,
    getTranslationCommand: options.getTranslationCommand,
  });
  for (const [id, definition] of Object.entries(definitions)) {
    const routes = new Hono();
    const ctx = {
      plugin: {
        id,
        name: id,
        version: "0.0.0",
        description: id,
        source: "builtin",
        scope: "home",
        hash: "builtin",
      },
      routes,
      signal: new AbortController().signal,
      home: { id: "main", path: "/codex-home", label: "Main", isMain: true },
      use: (name: string) => {
        if (name !== "codex") throw new Error(`Unexpected service ${name}.`);
        return getClient();
      },
      get: (name: string) => (name === "codex" ? getClient() : undefined),
      // Built-ins that only provide services (no routes) still register them;
      // children (runner-only work) do not run without a host.
      provide: () => () => {},
      child: () => () => {},
    } as unknown as PluginContext;
    void definition.apply(ctx, undefined);
    app.route(`${PLUGIN_API_BASE}/${id}/routes`, routes);
  }
}

export function registerNativeWorkflowRoutes(
  app: Hono,
  options: Parameters<typeof mcp>[1] = {},
) {
  mcp(app, options);
  registerBuiltinPluginRoutes(app, {
    getClient: options.getClient as () => Partial<CodexAppServerClientFacade>,
    subscribe: options.subscribe,
  });
}
