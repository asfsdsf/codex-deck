import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  // Built-ins that keep files (agent homes) get a scratch folder.
  const dataDir = mkdtempSync(join(tmpdir(), "codex-deck-builtin-routes-"));
  const definitions = builtinServerDefinitions({
    subscribe: options.subscribe,
    getTranslationCommand: options.getTranslationCommand,
    agentsDir: join(dataDir, "agents"),
  });
  for (const [id, definition] of Object.entries(definitions)) {
    // Built-ins that need another built-in's service run only in a host.
    const inject = definition.inject;
    const required: readonly string[] = !inject
      ? []
      : Array.isArray(inject)
        ? inject
        : ((inject as { required?: readonly string[] }).required ?? []);
    if (required.some((name) => name !== "codex")) continue;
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
      dataDir: join(dataDir, id),
      storage: {
        get: async () => null,
        set: async () => 1,
        update: async () => null,
        delete: async () => false,
        list: async () => [],
      },
      use: (name: string) => {
        if (name !== "codex") throw new Error(`Unexpected service ${name}.`);
        return getClient();
      },
      get: (name: string) => (name === "codex" ? getClient() : undefined),
      // Built-ins that only provide services (no routes) still register them;
      // children (runner-only work) do not run without a host.
      provide: () => () => {},
      on: () => () => {},
      emit: () => {},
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
