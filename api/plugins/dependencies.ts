/**
 * Plugin dependencies: how each `plugin.json` dependency stands among the
 * plugins of a Codex home. Browser-safe: the host decides with it which
 * plugins may run, and the Plugins window previews an import with it.
 */
import { dependencySource } from "./manifest";
import { satisfiesVersionRange } from "./semver";
import type {
  PluginDependency,
  PluginDependencyState,
  PluginScope,
  PluginSource,
} from "./types";

/** A plugin of the home, as far as dependencies are concerned. */
export interface DependencyCandidate {
  id: string;
  uuid: string;
  name: string;
  version: string;
  scope: PluginScope;
  source: PluginSource;
  enabled: boolean;
  /** For global plugins, whether enabled globally across all Codex homes. */
  globalEnabled?: boolean;
  dependencies: readonly PluginDependency[];
}

function usable(
  dependency: PluginDependency,
  byUuid: ReadonlyMap<string, DependencyCandidate>,
  blocked: ReadonlySet<string>,
): boolean {
  const candidate = byUuid.get(dependency.uuid);
  return (
    !!candidate &&
    candidate.enabled &&
    !blocked.has(candidate.id) &&
    satisfiesVersionRange(candidate.version, dependency.version)
  );
}

function indexByUuid(
  candidates: readonly DependencyCandidate[],
): Map<string, DependencyCandidate> {
  const byUuid = new Map<string, DependencyCandidate>();
  // The first plugin with a UUID wins; the host refuses duplicates anyway.
  for (const candidate of candidates)
    if (!byUuid.has(candidate.uuid)) byUuid.set(candidate.uuid, candidate);
  return byUuid;
}

/**
 * Enabled plugins that cannot run: a dependency is missing, incompatible,
 * disabled, or blocked itself. Plugins that depend on each other in a cycle
 * run when nothing outside the cycle blocks them.
 */
export function blockedPlugins(
  candidates: readonly DependencyCandidate[],
): Set<string> {
  const byUuid = indexByUuid(candidates);
  const blocked = new Set<string>();
  let changed = true;
  while (changed) {
    changed = false;
    for (const candidate of candidates) {
      if (!candidate.enabled || blocked.has(candidate.id)) continue;
      if (
        candidate.dependencies.some(
          (dependency) => !usable(dependency, byUuid, blocked),
        )
      ) {
        blocked.add(candidate.id);
        changed = true;
      }
    }
  }
  return blocked;
}

/** The state of each dependency among `candidates`. */
export function evaluateDependencies(
  dependencies: readonly PluginDependency[] | undefined,
  candidates: readonly DependencyCandidate[],
  blocked: ReadonlySet<string> = blockedPlugins(candidates),
): PluginDependencyState[] {
  if (!dependencies?.length) return [];
  const byUuid = indexByUuid(candidates);
  return dependencies.map((dependency) => {
    const candidate = byUuid.get(dependency.uuid) ?? null;
    const status: PluginDependencyState["status"] = !candidate
      ? "missing"
      : !satisfiesVersionRange(candidate.version, dependency.version)
        ? "incompatible"
        : !candidate.enabled
          ? "disabled"
          : blocked.has(candidate.id)
            ? "blocked"
            : "ok";
    return {
      uuid: dependency.uuid,
      name: candidate?.name ?? dependency.name ?? null,
      version: dependency.version ?? null,
      source: dependencySource(dependency),
      status,
      installed: candidate && {
        id: candidate.id,
        name: candidate.name,
        version: candidate.version,
        scope: candidate.scope,
        source: candidate.source,
        enabled: candidate.enabled,
        ...(candidate.globalEnabled !== undefined
          ? { globalEnabled: candidate.globalEnabled }
          : {}),
      },
    };
  });
}

/** A one-line reason for a dependency that is not `ok`. */
export function describeDependencyProblem(
  state: PluginDependencyState,
): string {
  const name = state.name ?? state.uuid;
  const wanted = state.version ? ` ${state.version}` : "";
  switch (state.status) {
    case "missing":
      return `${name}${wanted} is not installed`;
    case "incompatible":
      return `${name} ${state.installed?.version} is installed, but${wanted || " another version"} is required`;
    case "disabled":
      return state.installed?.globalEnabled === false
        ? `${name} is disabled globally`
        : `${name} is disabled`;
    case "blocked":
      return `${name} cannot run: its own dependencies are not met`;
    default:
      return `${name} is ready`;
  }
}
