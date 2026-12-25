/**
 * What it takes to give a plugin its dependencies: which are installed,
 * which can be imported from the source a `plugin.json` names (and were
 * fetched for review), which are disabled and can be enabled, and which block
 * the import because an installed version is outside the required range.
 *
 * Pure: the Plugins window renders a plan and runs it (deck-plugin-dependencies).
 * Whether the plugin will run afterwards is decided with the host's own
 * dependency rules (api/plugins/dependencies.ts) over the plugins it would have.
 */
import {
  blockedPlugins,
  evaluateDependencies,
  type DependencyCandidate,
} from "../api/plugins/dependencies";
import { canResolveSource } from "../api/plugins/manifest";
import { satisfiesVersionRange } from "../api/plugins/semver";
import type {
  PluginDependency,
  PluginDependencyState,
  PluginManifest,
  PluginPackageOrigin,
  PluginPackageSource,
  PluginSnapshot,
} from "../api/plugins/types";

/** At most this many packages are fetched for one plan. */
export const PLAN_MAX_FETCHED = 16;

/** A package read for import: chosen in the browser or fetched by the server. */
export interface PlanPackage {
  manifest: PluginManifest;
  files: Array<{ path: string; contentBase64: string }>;
  totalBytes: number;
  /** Where it came from; null for a folder chosen in the browser. */
  origin: PluginPackageOrigin | null;
}

export type FetchState =
  | { status: "fetching" }
  | { status: "fetched"; pkg: PlanPackage }
  | { status: "failed"; error: string };

/** Whether to import missing dependencies from their sources. */
export type ImportDecision = "ask" | "import" | "skip";

/** The plugin whose dependencies are planned. */
export interface PlanRoot {
  id: string;
  uuid: string;
  name: string;
  version: string;
  dependencies: readonly PluginDependency[];
  origin: PluginPackageOrigin | null;
  /** `import`: a package about to be installed; `enable`: an installed plugin. */
  mode: "import" | "enable";
}

export type PlanRowStatus =
  /** Installed, a matching version, enabled and running. */
  | "ok"
  /** Installed and matching, but disabled: enabled with the plugin. */
  | "disabled"
  /** Installed, matching and enabled, but its own dependencies are not met. */
  | "blocked"
  /** Installed at a version outside a required range: the import fails. */
  | "incompatible"
  /** Not installed and no source to import it from. */
  | "missing"
  /** Not installed; its source can be fetched. */
  | "fetchable"
  | "fetching"
  /** Fetched, the right plugin at a matching version: imported with it. */
  | "fetched"
  /** Fetched at a version outside a required range: the import fails. */
  | "wrong-version"
  /** The fetch failed, or the source holds another plugin. */
  | "failed";

export interface PlanRequirement {
  /** Name of the plugin that needs it. */
  by: string;
  range: string | null;
}

export interface PlanRow {
  uuid: string;
  name: string;
  requirements: PlanRequirement[];
  /** The source to fetch it from (the first a requirer names). */
  source: PluginPackageSource | null;
  /** The origin of the plugin naming `source`, for relative paths. */
  relativeTo: PluginPackageOrigin | null;
  /** A relative path named next to a folder chosen in the browser. */
  unresolvable: boolean;
  status: PlanRowStatus;
  installed: PluginSnapshot | null;
  fetched: PlanPackage | null;
  error: string | null;
  /** 0 for the root's own dependencies. */
  depth: number;
  /** Whether it is enabled as part of the plan (disabled rows only). */
  enable: boolean;
}

export interface DependencyPlan {
  rows: PlanRow[];
  /** Reasons the plan cannot be carried out; the import must fail. */
  blocking: string[];
  /** Rows that can be fetched now. */
  toFetch: PlanRow[];
  /** Fetched packages to install, dependencies first. */
  toInstall: PlanPackage[];
  /** Installed plugins (ids) to enable in this Codex home. */
  toEnable: string[];
  /** Global plugins (ids) to enable globally across all Codex homes. */
  toEnableGlobal: string[];
  /** The root's dependencies that are still not ready once the plan ran. */
  unmet: PluginDependencyState[];
}

function wanted(row: PlanRow): string {
  const ranges = row.requirements
    .map((requirement) => requirement.range)
    .filter((range): range is string => !!range);
  return ranges.length ? ranges.join(" and ") : "any version";
}

function fitsAll(version: string, row: PlanRow): boolean {
  return row.requirements.every((requirement) =>
    satisfiesVersionRange(version, requirement.range),
  );
}

/** An installed plugin's dependencies, as the host reported them. */
export function installedDependencies(
  plugin: PluginSnapshot,
): PluginDependency[] {
  return plugin.dependencies.map((state) => ({
    uuid: state.uuid,
    ...(state.name ? { name: state.name } : {}),
    ...(state.version ? { version: state.version } : {}),
    ...(state.source?.kind === "git"
      ? {
          git: state.source.url,
          ...(state.source.ref ? { ref: state.source.ref } : {}),
          ...(state.source.directory
            ? { directory: state.source.directory }
            : {}),
        }
      : state.source?.kind === "npm"
        ? {
            npm: state.source.spec,
            ...(state.source.registry
              ? { registry: state.source.registry }
              : {}),
            ...(state.source.directory
              ? { directory: state.source.directory }
              : {}),
          }
        : state.source
          ? { path: state.source.path }
          : {}),
  }));
}

function sourceOf(dependency: PluginDependency): PluginPackageSource | null {
  if (dependency.git)
    return {
      kind: "git",
      url: dependency.git,
      ...(dependency.ref ? { ref: dependency.ref } : {}),
      ...(dependency.directory ? { directory: dependency.directory } : {}),
    };
  if (dependency.npm)
    return {
      kind: "npm",
      spec: dependency.npm,
      ...(dependency.registry ? { registry: dependency.registry } : {}),
      ...(dependency.directory ? { directory: dependency.directory } : {}),
    };
  return dependency.path ? { kind: "path", path: dependency.path } : null;
}

/** Topological order: every package after the packages it depends on. */
function dependenciesFirst(packages: PlanPackage[]): PlanPackage[] {
  const byUuid = new Map(packages.map((pkg) => [pkg.manifest.uuid, pkg]));
  const ordered: PlanPackage[] = [];
  const visited = new Set<string>();
  const visit = (pkg: PlanPackage) => {
    if (visited.has(pkg.manifest.uuid)) return;
    visited.add(pkg.manifest.uuid);
    for (const dependency of pkg.manifest.dependencies ?? []) {
      const next = byUuid.get(dependency.uuid);
      if (next) visit(next);
    }
    ordered.push(pkg);
  };
  packages.forEach(visit);
  return ordered;
}

export interface BuildPlanInput {
  root: PlanRoot;
  /** The home's plugins (the plugin list snapshot). */
  installed: readonly PluginSnapshot[];
  decision: ImportDecision;
  fetches: ReadonlyMap<string, FetchState>;
  /** Disabled dependencies the user chose not to enable. */
  keepDisabled?: ReadonlySet<string>;
}

export function buildDependencyPlan(input: BuildPlanInput): DependencyPlan {
  const { root, installed, decision, fetches } = input;
  const keepDisabled = input.keepDisabled ?? new Set<string>();
  const byUuid = new Map(installed.map((plugin) => [plugin.info.uuid, plugin]));
  const rows = new Map<string, PlanRow>();
  const queue: Array<{
    by: string;
    dependencies: readonly PluginDependency[];
    origin: PluginPackageOrigin | null;
    depth: number;
  }> = [
    {
      by: root.name,
      dependencies: root.dependencies,
      origin: root.origin,
      depth: 0,
    },
  ];
  const expanded = new Set<string>([root.uuid]);

  while (queue.length) {
    const requirer = queue.shift()!;
    for (const dependency of requirer.dependencies) {
      if (dependency.uuid === root.uuid) continue;
      const source = sourceOf(dependency);
      let row = rows.get(dependency.uuid);
      if (!row) {
        row = {
          uuid: dependency.uuid,
          name: dependency.name ?? dependency.uuid,
          requirements: [],
          source: null,
          relativeTo: null,
          unresolvable: false,
          status: "missing",
          installed: byUuid.get(dependency.uuid) ?? null,
          fetched: null,
          error: null,
          depth: requirer.depth,
          enable: false,
        };
        rows.set(dependency.uuid, row);
      }
      row.requirements.push({
        by: requirer.by,
        range: dependency.version ?? null,
      });
      if (row.name === row.uuid && dependency.name) row.name = dependency.name;
      if (!row.source && source) {
        if (canResolveSource(source, requirer.origin)) {
          row.source = source;
          row.relativeTo = requirer.origin;
          row.unresolvable = false;
        } else row.unresolvable = true;
      }
    }
    // Expand what the new rows need in turn: plugins that will have to run.
    for (const row of rows.values()) {
      if (expanded.has(row.uuid)) continue;
      const fetch = fetches.get(row.uuid);
      if (row.installed) {
        const plugin = row.installed;
        const runs =
          plugin.enabled &&
          plugin.state.kind !== "blocked" &&
          plugin.state.kind !== "disabled";
        if (runs) continue;
        expanded.add(row.uuid);
        queue.push({
          by: plugin.info.name,
          dependencies: installedDependencies(plugin),
          origin: plugin.origin,
          depth: row.depth + 1,
        });
      } else if (decision === "import" && fetch?.status === "fetched") {
        expanded.add(row.uuid);
        queue.push({
          by: fetch.pkg.manifest.name,
          dependencies: fetch.pkg.manifest.dependencies ?? [],
          origin: fetch.pkg.origin,
          depth: row.depth + 1,
        });
      }
    }
  }

  // Statuses.
  let fetchedCount = 0;
  for (const row of rows.values()) {
    const plugin = row.installed;
    if (plugin) {
      row.name = plugin.info.name;
      if (!fitsAll(plugin.info.version, row)) row.status = "incompatible";
      else if (!plugin.enabled) {
        row.status = "disabled";
        row.enable = !keepDisabled.has(row.uuid);
      } else if (plugin.state.kind === "blocked") row.status = "blocked";
      else row.status = "ok";
      continue;
    }
    const fetch = fetches.get(row.uuid);
    if (!row.source || decision !== "import") {
      row.status = row.source ? "fetchable" : "missing";
      continue;
    }
    if (!fetch) row.status = "fetchable";
    else if (fetch.status === "fetching") row.status = "fetching";
    else if (fetch.status === "failed") {
      row.status = "failed";
      row.error = fetch.error;
    } else if (fetch.pkg.manifest.uuid !== row.uuid) {
      row.status = "failed";
      row.error = `The source holds ${fetch.pkg.manifest.name} (another plugin, UUID ${fetch.pkg.manifest.uuid}).`;
    } else {
      row.name = fetch.pkg.manifest.name;
      row.fetched = fetch.pkg;
      fetchedCount += 1;
      row.status = fitsAll(fetch.pkg.manifest.version, row)
        ? "fetched"
        : "wrong-version";
    }
  }

  const ordered = [...rows.values()].sort(
    (left, right) => left.depth - right.depth,
  );
  const blocking: string[] = [];
  for (const row of ordered) {
    if (row.status === "incompatible")
      blocking.push(
        `${row.name} ${row.installed!.info.version} is installed, but ${wanted(row)} is required. Update ${row.name} first.`,
      );
    else if (row.status === "wrong-version")
      blocking.push(
        `The source of ${row.name} has version ${row.fetched!.manifest.version}, but ${wanted(row)} is required.`,
      );
  }
  if (fetchedCount > PLAN_MAX_FETCHED)
    blocking.push(
      `At most ${PLAN_MAX_FETCHED} dependencies can be imported at once.`,
    );

  const toInstall = dependenciesFirst(
    ordered
      .filter((row) => row.status === "fetched")
      .map((row) => row.fetched!),
  );

  // Simulate the home after the plan, with the host's own rules.
  const byId = new Map(installed.map((plugin) => [plugin.info.id, plugin]));
  const candidates: DependencyCandidate[] = installed
    .filter((plugin) => plugin.info.id !== root.id)
    .map((plugin) => ({
      id: plugin.info.id,
      uuid: plugin.info.uuid,
      name: plugin.info.name,
      version: plugin.info.version,
      scope: plugin.info.scope,
      source: plugin.info.source,
      enabled: plugin.enabled,
      ...(plugin.globalEnabled !== undefined
        ? { globalEnabled: plugin.globalEnabled }
        : {}),
      dependencies: installedDependencies(plugin),
    }));
  for (const pkg of toInstall)
    candidates.push({
      id: pkg.manifest.id,
      uuid: pkg.manifest.uuid,
      name: pkg.manifest.name,
      version: pkg.manifest.version,
      scope: "home",
      source: "package",
      enabled: true,
      dependencies: pkg.manifest.dependencies ?? [],
    });
  const enabling = new Set(
    ordered
      .filter((row) => row.status === "disabled" && row.enable)
      .map((row) => row.installed!.info.id),
  );
  for (const candidate of candidates)
    if (enabling.has(candidate.id)) {
      candidate.enabled = true;
      if (candidate.globalEnabled === false) candidate.globalEnabled = true;
    }
  candidates.push({
    id: root.id,
    uuid: root.uuid,
    name: root.name,
    version: root.version,
    scope: "home",
    source: "package",
    enabled: true,
    dependencies: root.dependencies,
  });
  const blocked = blockedPlugins(candidates);
  // A dependency that would still be blocked cannot be enabled.
  const runnable = new Set([...enabling].filter((id) => !blocked.has(id)));
  const toEnableGlobal = [...runnable].filter((id) => {
    const plugin = byId.get(id);
    return plugin?.info.scope === "global" && plugin.globalEnabled === false;
  });
  const toEnable = [...runnable].filter((id) => {
    const plugin = byId.get(id);
    if (!plugin) return false;
    if (plugin.info.scope !== "global") return true;
    return plugin.globalEnabled === false
      ? plugin.homeEnabled === false
      : plugin.homeEnabled !== true;
  });
  for (const row of ordered)
    if (
      row.status === "disabled" &&
      row.installed &&
      !runnable.has(row.installed.info.id)
    )
      row.enable = false;
  for (const candidate of candidates)
    if (enabling.has(candidate.id) && !runnable.has(candidate.id)) {
      candidate.enabled = false;
      const original = byId.get(candidate.id);
      if (original?.globalEnabled !== undefined)
        candidate.globalEnabled = original.globalEnabled;
    }
  const unmet = evaluateDependencies(root.dependencies, candidates).filter(
    (state) => state.status !== "ok",
  );

  return {
    rows: ordered,
    blocking,
    toFetch: ordered.filter(
      (row) => row.status === "fetchable" && !row.installed && !!row.source,
    ),
    toInstall,
    toEnable,
    toEnableGlobal,
    unmet,
  };
}

/** Rows whose dependency is not ready, and nothing in the plan readies it. */
export function needsAttention(row: PlanRow): boolean {
  return !(
    row.status === "ok" ||
    row.status === "fetched" ||
    (row.status === "disabled" && row.enable)
  );
}
