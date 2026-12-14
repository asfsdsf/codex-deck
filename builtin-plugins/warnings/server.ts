import type { Hono } from "hono";
import {
  builtinCodexRouteRunner,
  type BuiltinCodexRouteOptions,
} from "../server-context";

/** Mounted at /api/plugins/codex-deck.warnings/routes. */
export function registerFeatureRoutes(
  app: Hono,
  deps: BuiltinCodexRouteOptions,
) {
  const run = builtinCodexRouteRunner(deps);
  app.get("/warnings", (c) =>
    run(c, async (client) => {
      if (!client.listRetainedWarnings)
        return c.json({ error: "Retained warnings unavailable." }, 501);
      return {
        warnings: client.listRetainedWarnings(c.req.query("threadId") || null),
      };
    }),
  );
}
