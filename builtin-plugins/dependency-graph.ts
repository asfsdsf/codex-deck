import { pluginHomes } from "../api/plugins/manifest";
import type { BuiltinPluginMeta } from "./types";

/**
 * Rules for the built-ins' `dependsOn`, checked when the catalog loads:
 *
 * - a built-in depends only on other built-ins, never on itself;
 * - a required built-in depends only on required ones, so nothing can block it;
 * - a dependent serves no kind of home its dependency does not serve;
 * - there are no loops, direct or through other built-ins.
 *
 * Returns one line per problem; empty when the graph is sound.
 */
export function builtinDependencyProblems(
  plugins: readonly BuiltinPluginMeta[],
): string[] {
  const byId = new Map(plugins.map((plugin) => [plugin.manifest.id, plugin]));
  const problems: string[] = [];
  for (const plugin of plugins) {
    const id = plugin.manifest.id;
    if (plugin.splitFrom !== undefined && !byId.has(plugin.splitFrom))
      problems.push(`${id} is split from unknown built-in ${plugin.splitFrom}`);
    for (const dependencyId of plugin.dependsOn ?? []) {
      const dependency = byId.get(dependencyId);
      if (dependencyId === id) {
        problems.push(`${id} depends on itself`);
        continue;
      }
      if (!dependency) {
        problems.push(`${id} depends on unknown built-in ${dependencyId}`);
        continue;
      }
      if (!plugin.canDisable && dependency.canDisable)
        problems.push(
          `required ${id} depends on ${dependencyId}, which can be disabled`,
        );
      const served = pluginHomes(dependency.manifest);
      const missing = pluginHomes(plugin.manifest).filter(
        (kind) => !served.includes(kind),
      );
      if (missing.length)
        problems.push(
          `${id} serves ${missing.join(", ")} homes, which ${dependencyId} does not`,
        );
    }
  }
  const loop = dependencyLoop(plugins);
  if (loop) problems.push(`dependency loop: ${loop.join(" → ")}`);
  return problems;
}

/** The first loop in `dependsOn`, as ids from a built-in back to itself. */
export function dependencyLoop(
  plugins: readonly BuiltinPluginMeta[],
): string[] | null {
  const edges = new Map(
    plugins.map((plugin) => [plugin.manifest.id, plugin.dependsOn ?? []]),
  );
  const done = new Set<string>();
  const path: string[] = [];
  const visit = (id: string): string[] | null => {
    const start = path.indexOf(id);
    if (start >= 0) return [...path.slice(start), id];
    if (done.has(id) || !edges.has(id)) return null;
    path.push(id);
    for (const next of edges.get(id)!) {
      const loop = visit(next);
      if (loop) return loop;
    }
    path.pop();
    done.add(id);
    return null;
  };
  for (const id of edges.keys()) {
    const loop = visit(id);
    if (loop) return loop;
  }
  return null;
}

/** Writes each built-in's `dependsOn` into its manifest as UUID dependencies. */
export function linkBuiltinDependencies(
  plugins: readonly BuiltinPluginMeta[],
): void {
  const byId = new Map(plugins.map((plugin) => [plugin.manifest.id, plugin]));
  for (const plugin of plugins) {
    if (!plugin.dependsOn?.length) continue;
    plugin.manifest.dependencies = plugin.dependsOn.map((id) => {
      const { uuid, name } = byId.get(id)!.manifest;
      return { uuid, name };
    });
  }
}
