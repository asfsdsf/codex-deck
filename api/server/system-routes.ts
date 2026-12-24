import type { Hono } from "hono";
import { getSystemContextSnapshot } from "../system-context";
import type { SystemContextResponse } from "../storage";

export interface SystemRouteOptions {
  getLocalOrigin?: () => string | undefined;
}

export function registerSystemRoutes(
  app: Hono,
  options: SystemRouteOptions = {},
): void {
  app.get("/api/system/context", async (c) => {
    const localOrigin = options.getLocalOrigin?.();
    const response: SystemContextResponse = {
      ...getSystemContextSnapshot(),
      ...(localOrigin ? { localOrigin } : {}),
    };
    return c.json(response);
  });
}
