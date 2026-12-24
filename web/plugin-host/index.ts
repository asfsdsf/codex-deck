/**
 * Browser plugin runtime: client modules are imported into the app (no
 * iframes) and register their UI through `ClientContext`.
 *
 * Typical wiring: one registry per Codex home and connection,
 *
 *   const registry = createPluginHost({ homeId });
 *   void registry.start(builtinClientModules);
 *   <PluginRegistryProvider registry={registry}>...</PluginRegistryProvider>
 *
 * and `registry.dispose()` when the home or connection changes.
 */
import type { DeckConnection } from "../../plugin-sdk";
import { getActiveCodexHomeId } from "../codex-home-scope";
import { createPluginApi } from "../deck-plugins-api";
import { getTransportConnection, subscribePluginEvents } from "../transport";
import {
  PluginClientRegistry,
  type PluginClientRegistryOptions,
} from "./registry";

export * from "./component";
export * from "./composition-runtime";
export * from "./contributions";
export * from "./context";
export * from "./events";
export * from "./loader";
export * from "./mount";
export * from "./react";
export * from "./registry";
export * from "./renderer";
export * from "./services";
export * from "./slot";
export * from "./state";
export * from "./store";
export { PluginToastHost } from "./toasts";

export interface PluginHostOptions extends Partial<
  Omit<PluginClientRegistryOptions, "homeId" | "connection">
> {
  homeId?: string;
  connection?: DeckConnection;
}

/** Whether the page was opened with `?safeMode=1`. */
export function isSafeModePage(): boolean {
  return (
    typeof location !== "undefined" &&
    new URLSearchParams(location.search).get("safeMode") === "1"
  );
}

/** A registry wired to the plugin HTTP API and the active transport. */
export function createPluginHost(
  options: PluginHostOptions = {},
): PluginClientRegistry {
  const homeId = options.homeId ?? getActiveCodexHomeId();
  return new PluginClientRegistry({
    ...options,
    homeId,
    safeMode: options.safeMode ?? isSafeModePage(),
    api: options.api ?? createPluginApi(homeId),
    apiForHome: options.apiForHome ?? createPluginApi,
    connection: options.connection ?? getTransportConnection(),
    subscribeEvents: options.subscribeEvents ?? subscribePluginEvents,
  });
}
