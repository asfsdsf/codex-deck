import type { Hono } from "hono";
import type { CodexAppServerClientFacade } from "../../api/codex-app-server";
import { toErrorMessage } from "../../api/server/utils";
import { builtinRouteErrorStatus } from "../server-context";

/** Mounted at /api/plugins/codex-deck.memory/routes. */
export function registerMemoryInsightRoutes(
  app: Hono,
  getClient: () => Partial<
    Pick<CodexAppServerClientFacade, "readThreadMemory" | "readMemoryStatus">
  >,
) {
  app.get("/memories/status", async (c) => {
    try {
      const client = getClient();
      if (!client.readMemoryStatus)
        return c.json({ error: "Memory readiness is unavailable." }, 501);
      return c.json(await client.readMemoryStatus());
    } catch (error) {
      return c.json(
        { error: toErrorMessage(error) },
        builtinRouteErrorStatus(error),
      );
    }
  });
  app.get("/threads/:id/memory", async (c) => {
    try {
      const client = getClient();
      if (!client.readThreadMemory)
        return c.json(
          { error: "Thread memory summaries are unavailable." },
          501,
        );
      return c.json(await client.readThreadMemory(c.req.param("id")));
    } catch (error) {
      return c.json(
        { error: toErrorMessage(error) },
        builtinRouteErrorStatus(error),
      );
    }
  });
}
