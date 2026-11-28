import type { Hono } from "hono";
import type { CodexAppServerClientFacade } from "../codex-app-server";

export type HookRunsClient = Pick<
  Partial<CodexAppServerClientFacade>,
  "listHookRuns"
>;

/**
 * Hook runs of a thread, relative to where it is mounted (the Hooks built-in
 * serves it at /api/plugins/codex-deck.hooks/routes).
 */
export function registerHookRunRoutes(
  app: Hono,
  getClient: () => HookRunsClient,
) {
  app.get("/threads/:id/hook-runs", (c) => {
    const client = getClient();
    return c.json({ runs: client.listHookRuns?.(c.req.param("id")) ?? [] });
  });
}
