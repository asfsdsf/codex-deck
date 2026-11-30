/**
 * Applies the built-in client modules to a plugin registry, the way the app
 * does, without a server: tests read what the built-ins registered.
 */
import React from "react";
import type { PluginSnapshot } from "../../plugin-sdk";
import type { PluginListResponse } from "../../api/plugins/http-types";
import { DECK_BUILTIN_PLUGINS } from "../../builtin-plugins/catalog";
import type { BuiltinClientModules } from "../../web/plugin-host/loader";
import {
  PluginClientRegistry,
  type PluginRegistryApi,
} from "../../web/plugin-host/registry";

// Unit tests compile JSX to React.createElement (classic runtime).
(globalThis as { React?: typeof React }).React = React;

// Imported by path: the type-checked test program has no JSX support, so it
// must not pull in the built-in client modules (tsx runs them fine).
const BUILTIN_CLIENTS_MODULE = "../../builtin-plugins/client";

/** The app's built-in client module map (builtin-plugins/client.ts). */
export async function loadBuiltinClientModules(): Promise<BuiltinClientModules> {
  const module = (await import(BUILTIN_CLIENTS_MODULE)) as {
    builtinClientModules: BuiltinClientModules;
  };
  return module.builtinClientModules;
}

export function builtinSnapshot(
  id: string,
  options: { enabled?: boolean } = {},
): PluginSnapshot {
  const meta = DECK_BUILTIN_PLUGINS.find((plugin) => plugin.manifest.id === id);
  if (!meta) throw new Error(`Unknown built-in ${id}`);
  return {
    info: {
      id,
      name: meta.manifest.name,
      version: meta.manifest.version,
      description: meta.manifest.description,
      source: "builtin",
      scope: meta.scope ?? "home",
      hash: "builtin",
    },
    enabled: options.enabled ?? true,
    canDisable: meta.canDisable,
    state: { kind: "active", since: 1 },
    provides: [],
    inject: { required: [], optional: [] },
    hasClient: meta.hasClient,
    clientRev: meta.hasClient ? `builtin:${meta.manifest.version}` : null,
    lastError: null,
  };
}

export function fakePluginApi(
  overrides: Partial<PluginRegistryApi> = {},
): PluginRegistryApi {
  const list: PluginListResponse = {
    homeId: "main",
    cursor: "e1:0",
    plugins: [],
    packageErrors: [],
    runner: { holder: true, pid: 1 },
    sessionUi: {},
  };
  return {
    list: async () => list,
    toggle: async () => ({ ok: true }),
    statusAction: async () => ({ ok: true }),
    client: async (id) => {
      throw new Error(`no client for ${id}`);
    },
    asset: async (id) => {
      throw new Error(`no assets for ${id}`);
    },
    startServiceCall: async () => ({ done: true, result: null }),
    readJob: async () => ({ done: false }),
    cancelJob: async () => ({ ok: true }),
    ...overrides,
  };
}

/** A registry with every built-in client applied (or the listed ones). */
export async function applyBuiltinClients(
  ids?: string[],
  api: PluginRegistryApi = fakePluginApi(),
): Promise<PluginClientRegistry> {
  const builtinClientModules = await loadBuiltinClientModules();
  ids ??= Object.keys(builtinClientModules);
  const registry = new PluginClientRegistry({
    homeId: "main",
    api,
    stateStorage: null,
    stateEvents: null,
  });
  await registry.reconcile(
    { plugins: ids.map((id) => builtinSnapshot(id)) },
    builtinClientModules,
  );
  const failed = registry.plugins
    .getSnapshot()
    .filter((plugin) => plugin.status !== "active");
  if (failed.length)
    throw new Error(
      `Built-in clients failed: ${failed.map((plugin) => `${plugin.id}: ${plugin.error}`).join("; ")}`,
    );
  return registry;
}
