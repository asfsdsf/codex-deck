import type { ClientModule, PluginDefinition } from "./index";

export type * from "./index";

/** Identity helper that types a server plugin definition. */
export function definePlugin<C = unknown>(
  definition: PluginDefinition<C>,
): PluginDefinition<C> {
  return definition;
}

/** Identity helper that types a client module. */
export function defineClient<M extends ClientModule>(module: M): M {
  return module;
}
