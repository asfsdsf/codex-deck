/**
 * `codex-deck --dump-plugins`: what a home would run and which layer decided
 * it, read from disk without importing plugin code or starting anything.
 */
import { join } from "node:path";
import {
  composePlugins,
  mergeConfig,
  type CompositionPlugin,
} from "./composition";
import type { BuiltinPlugin } from "./host";
import { PackageLoader } from "./loader";
import { PluginPatchStore } from "./patches";
import { PluginRegistry } from "./registry";
import type { Json, PluginManifest, PluginScope } from "./types";

type DumpBuiltin = Pick<
  BuiltinPlugin,
  "manifest" | "canDisable" | "defaultEnabled" | "scope"
>;

export interface PluginDump {
  files: Array<{ file: string; exists: boolean; error: string | null }>;
  plugins: Array<{
    id: string;
    source: "builtin" | "package";
    scope: PluginScope;
    state: "runs" | "disabled" | "blocked" | "replaced";
    globalEnabled?: boolean;
    homeEnabled?: boolean;
    replacedBy?: string;
    config?: Json;
    setBy?: { enabled?: string; replaceWith?: string; config?: string[] };
  }>;
  ui: Record<string, unknown>;
  problems: string[];
}

export async function dumpPlugins(options: {
  deckDir: string;
  globalDeckDir: string;
  builtins: readonly DumpBuiltin[];
}): Promise<PluginDump> {
  const { deckDir, globalDeckDir, builtins } = options;
  const scan = (dir: string) =>
    new PackageLoader({
      pluginsDir: join(dir, "plugins"),
      cacheDir: join(dir, "plugin-cache"),
    }).scan();
  const [home, global, stored, globalStored] = await Promise.all([
    scan(deckDir),
    scan(globalDeckDir),
    new PluginRegistry(join(deckDir, "plugin-registry.json")).read(),
    new PluginRegistry(join(globalDeckDir, "plugin-registry.json")).read(),
  ]);
  const problems = [...global.errors, ...home.errors].map(
    ({ id, error }) => `${id}: ${error}`,
  );
  const plugins = new Map<string, CompositionPlugin>();
  const homeEnabledMap = new Map<string, boolean>();
  const globalEnabledMap = new Map<string, boolean>();
  const add = (
    manifest: PluginManifest,
    source: "builtin" | "package",
    scope: PluginScope,
    canDisable: boolean,
    defaultEnabled: boolean,
  ) => {
    const { id, uuid } = manifest;
    const owner = [...plugins.values()].find(
      (plugin) => plugin.id === id || plugin.uuid === uuid,
    );
    if (owner) {
      problems.push(`${id}: ${owner.id} already uses its id or UUID.`);
      return;
    }
    const homeOn = !canDisable || (stored[id]?.enabled ?? defaultEnabled);
    const globalOn =
      scope !== "global" || !canDisable || (globalStored[id]?.enabled ?? true);
    homeEnabledMap.set(id, homeOn);
    if (scope === "global") globalEnabledMap.set(id, globalOn);
    plugins.set(id, {
      id,
      uuid,
      name: manifest.name,
      version: manifest.version,
      dependencies: manifest.dependencies ?? [],
      source,
      scope,
      canDisable,
      enabled: scope === "global" ? globalOn && homeOn : homeOn,
      ...(scope === "global" ? { globalEnabled: globalOn } : {}),
      replacedBy: stored[id]?.replacedBy,
    });
  };
  for (const item of builtins)
    add(
      item.manifest,
      "builtin",
      item.scope ?? "home",
      item.canDisable,
      item.defaultEnabled,
    );
  for (const { manifest } of global.records)
    add(manifest, "package", "global", true, true);
  for (const { manifest } of home.records)
    add(manifest, "package", "home", true, true);

  const patches = [
    new PluginPatchStore("global", globalDeckDir),
    new PluginPatchStore("home", deckDir),
  ];
  const files = await Promise.all(patches.map((patch) => patch.read()));
  const composition = composePlugins(
    [...plugins.values()],
    await Promise.all(patches.map((patch) => patch.layer())),
  );
  return {
    files: files.map(({ file, exists, error }) => ({ file, exists, error })),
    plugins: [...plugins.values()]
      .sort((left, right) => left.id.localeCompare(right.id))
      .map(({ id, source, scope }) => {
        const by = composition.replaced.get(id);
        const saved = (scope === "global" ? globalStored : stored)[id]?.config;
        const config = (composition.config.get(id) ?? []).reduce<
          Json | undefined
        >((value, patch) => mergeConfig(value, patch), saved);
        const pins = composition.pins.get(id);
        return {
          id,
          source,
          scope,
          state: by
            ? "replaced"
            : !composition.own.get(id)
              ? "disabled"
              : composition.blocked.has(id)
                ? "blocked"
                : "runs",
          ...(scope === "global"
            ? {
                globalEnabled: globalEnabledMap.get(id) ?? true,
                homeEnabled: homeEnabledMap.get(id) ?? true,
              }
            : {}),
          ...(by ? { replacedBy: by } : {}),
          ...(config === undefined ? {} : { config }),
          ...(pins && Object.keys(pins).length ? { setBy: pins } : {}),
        };
      }),
    ui: composition.ui,
    problems: [
      ...problems,
      ...composition.problems.map((problem) => problem.message),
    ],
  };
}
