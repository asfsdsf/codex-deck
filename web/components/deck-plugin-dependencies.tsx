/**
 * Plugin dependencies in the Plugins window: the plan that gives a plugin its
 * dependencies (import review and the enable prompt) and the dependency card
 * of an installed plugin.
 */
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Link2,
  Loader2,
  PackageCheck,
  Power,
  XCircle,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  describeSource,
  isAbsoluteSourcePath,
  isValidPluginUuid,
} from "../../api/plugins/manifest";
import type {
  PluginDependencyState,
  PluginPackageOrigin,
  PluginSnapshot,
} from "../../api/plugins/types";
import {
  PLAN_MAX_FETCHED,
  buildDependencyPlan,
  needsAttention,
  type DependencyPlan,
  type FetchState,
  type ImportDecision,
  type PlanRoot,
  type PlanRow,
} from "../deck-plugin-dependency-plan";
import type { PluginApi } from "../deck-plugins-api";
import {
  Callout,
  StateBadge,
  VersionChip,
  linkButton,
  message,
  panel,
  primaryButton,
  secondaryButton,
  type StateTone,
} from "./deck-plugin-ui";

/* ------------------------------------------------------------------ */
/* Plan state                                                         */
/* ------------------------------------------------------------------ */

export interface DependencyPlanState {
  plan: DependencyPlan;
  decision: ImportDecision;
  decide(decision: ImportDecision): void;
  retry(uuid: string): void;
  setEnable(uuid: string, enable: boolean): void;
  /** Some dependency is still being fetched. */
  fetching: boolean;
}

/**
 * The dependency plan of `root`. Once the user chooses to import missing
 * dependencies, every fetchable one is fetched and checked, then the ones they
 * need in turn.
 */
export function useDependencyPlan({
  api,
  root,
  installed,
}: {
  api: PluginApi;
  root: PlanRoot;
  installed: readonly PluginSnapshot[];
}): DependencyPlanState {
  const [decision, setDecision] = useState<ImportDecision>("ask");
  const [fetches, setFetches] = useState<ReadonlyMap<string, FetchState>>(
    () => new Map(),
  );
  const [keepDisabled, setKeepDisabled] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const started = useRef(new Set<string>());
  const alive = useRef(true);
  useEffect(() => {
    // Set again on every mount: StrictMode unmounts and remounts once.
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const plan = useMemo(
    () =>
      buildDependencyPlan({
        root,
        installed,
        decision,
        fetches,
        keepDisabled,
      }),
    [root, installed, decision, fetches, keepDisabled],
  );

  useEffect(() => {
    if (decision !== "import") return;
    for (const row of plan.toFetch) {
      if (started.current.has(row.uuid) || !row.source) continue;
      if (started.current.size >= PLAN_MAX_FETCHED) break;
      started.current.add(row.uuid);
      const uuid = row.uuid;
      setFetches((current) =>
        new Map(current).set(uuid, { status: "fetching" }),
      );
      void api
        .fetchPackage({ source: row.source, relativeTo: row.relativeTo })
        .then(
          (result): FetchState => ({
            status: "fetched",
            pkg: {
              manifest: result.manifest,
              files: result.files,
              totalBytes: result.totalBytes,
              origin: result.origin,
            },
          }),
          (reason): FetchState => ({
            status: "failed",
            error: message(reason),
          }),
        )
        .then((state) => {
          if (alive.current)
            setFetches((current) => new Map(current).set(uuid, state));
        });
    }
  }, [api, decision, plan.toFetch]);

  const retry = useCallback((uuid: string) => {
    started.current.delete(uuid);
    setFetches((current) => {
      const next = new Map(current);
      next.delete(uuid);
      return next;
    });
  }, []);

  const setEnable = useCallback((uuid: string, enable: boolean) => {
    setKeepDisabled((current) => {
      const next = new Set(current);
      if (enable) next.delete(uuid);
      else next.add(uuid);
      return next;
    });
  }, []);

  return {
    plan,
    decision,
    decide: setDecision,
    retry,
    setEnable,
    fetching: plan.rows.some((row) => row.status === "fetching"),
  };
}

/* ------------------------------------------------------------------ */
/* Pieces                                                             */
/* ------------------------------------------------------------------ */

function sourceLabel(row: PlanRow): string {
  if (!row.source) return "";
  const label = describeSource(row.source);
  // A relative path is next to the plugin that names it.
  if (row.source.kind === "path" && !isAbsoluteSourcePath(row.source.path))
    return `${label}, next to ${row.requirements[0]?.by ?? "the plugin naming it"}`;
  return label;
}

/** Where a package came from, for details lines. */
export function originLabel(
  origin: PluginPackageOrigin | null,
  installed = false,
): string {
  if (!origin)
    return installed
      ? "Not recorded (a folder chosen in the browser, or placed on disk)"
      : "A folder chosen in this browser";
  if (origin.kind === "path") return origin.path;
  if (origin.kind === "npm") {
    const version =
      origin.version && !origin.spec.includes(`@${origin.version}`)
        ? ` · v${origin.version}`
        : "";
    return `${describeSource(origin)}${version}`;
  }
  const commit =
    origin.commit && origin.commit !== origin.ref
      ? ` · commit ${origin.commit.slice(0, 7)}`
      : "";
  return `${describeSource(origin)}${commit}`;
}

/** Every distinct range the requirers ask for (all must hold). */
function rangesOf(row: PlanRow): string[] {
  return [
    ...new Set(
      row.requirements
        .map((requirement) => requirement.range)
        .filter((range): range is string => !!range),
    ),
  ];
}

interface RowLook {
  icon: ReactNode;
  tone: StateTone;
  label: string;
  detail: string;
}

const iconClass = "size-4";

function rowLook(row: PlanRow, mode: PlanRoot["mode"]): RowLook {
  const installed = row.installed?.info;
  const where = installed?.scope === "global" ? " · all homes" : "";
  switch (row.status) {
    case "ok":
      return {
        icon: <CheckCircle2 className={`${iconClass} text-emerald-400`} />,
        tone: "active",
        label: "Ready",
        detail: `v${installed?.version} is installed${where}.`,
      };
    case "disabled": {
      const globallyOff =
        row.installed?.info.scope === "global" &&
        row.installed.globalEnabled === false;
      const homeOff = globallyOff && row.installed?.homeEnabled === false;
      return {
        icon: <Power className={`${iconClass} text-amber-400`} />,
        tone: row.enable ? "busy" : "warn",
        label: row.enable
          ? "Will be enabled"
          : globallyOff
            ? "Disabled globally"
            : "Disabled",
        detail: globallyOff
          ? `v${installed?.version} is installed${where}, disabled globally${homeOff ? " and in this home" : ""}.`
          : `v${installed?.version} is installed${where} but disabled.`,
      };
    }
    case "blocked":
      return {
        icon: <AlertTriangle className={`${iconClass} text-amber-400`} />,
        tone: "warn",
        label: "Can't run",
        detail: `v${installed?.version} is installed, but its own dependencies are not met.`,
      };
    case "incompatible":
      return {
        icon: <XCircle className={`${iconClass} text-rose-400`} />,
        tone: "error",
        label: "Wrong version",
        detail: `v${installed?.version} is installed; update it to a matching version first.`,
      };
    case "missing":
      return {
        icon: <AlertTriangle className={`${iconClass} text-amber-400`} />,
        tone: "warn",
        label: "Missing",
        detail: row.unresolvable
          ? "Not installed. Its relative path can only be used when the plugin naming it is imported from a folder path or a Git repository."
          : mode === "enable"
            ? "Not installed, and plugin.json names no source for it. Import it first."
            : "Not installed, and plugin.json names no source for it.",
      };
    case "fetchable":
      return {
        icon: <Download className={`${iconClass} text-cyan-400`} />,
        tone: "idle",
        label: "Not installed",
        detail: `Can be imported from ${sourceLabel(row)}.`,
      };
    case "fetching":
      return {
        icon: <Loader2 className={`${iconClass} animate-spin text-cyan-400`} />,
        tone: "busy",
        label: "Fetching",
        detail: `Fetching ${sourceLabel(row)}…`,
      };
    case "fetched":
      return {
        icon: <PackageCheck className={`${iconClass} text-emerald-400`} />,
        tone: "active",
        label: "Will be imported",
        detail: `v${row.fetched?.manifest.version} from ${originLabel(row.fetched?.origin ?? null)}.`,
      };
    case "wrong-version":
      return {
        icon: <XCircle className={`${iconClass} text-rose-400`} />,
        tone: "error",
        label: "Wrong version",
        detail: `Its source has v${row.fetched?.manifest.version}.`,
      };
    default:
      return {
        icon: <XCircle className={`${iconClass} text-rose-400`} />,
        tone: "error",
        label: "Fetch failed",
        detail: row.error ?? `Could not fetch ${sourceLabel(row)}.`,
      };
  }
}

function DependencyRow({
  name,
  ranges,
  look,
  requiredBy,
  children,
}: {
  name: string;
  ranges: string[];
  look: RowLook;
  requiredBy?: string | null;
  children?: ReactNode;
}) {
  return (
    <li className="flex items-start gap-2.5 py-2.5 first:pt-0 last:pb-0">
      <span className="mt-0.5 shrink-0" aria-hidden="true">
        {look.icon}
      </span>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-1.5">
          {isValidPluginUuid(name) ? (
            <span
              title="This plugin is known only by its UUID until it is installed."
              className="min-w-0 break-all font-mono text-xs text-zinc-200"
            >
              {name}
            </span>
          ) : (
            <span className="min-w-0 break-words text-sm font-medium text-zinc-100">
              {name}
            </span>
          )}
          {ranges.map((range) => (
            <VersionChip key={range}>{range}</VersionChip>
          ))}
          <span className="ml-auto">
            <StateBadge label={look.label} tone={look.tone} />
          </span>
        </div>
        <p className="break-words text-xs leading-5 text-zinc-400">
          {look.detail}
          {requiredBy && (
            <span className="text-zinc-500"> Needed by {requiredBy}.</span>
          )}
        </p>
        {children}
      </div>
    </li>
  );
}

function names(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function unmetTitle(root: PlanRoot, unmet: PluginDependencyState[]): string {
  if (root.mode === "import") return `${root.name} will be installed disabled`;
  const missing = unmet.filter((state) => state.status === "missing");
  return missing.length === unmet.length
    ? `Import ${names(missing.map((state) => state.name ?? state.uuid))} first`
    : `${root.name} can’t be enabled yet`;
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/* ------------------------------------------------------------------ */
/* Plan card                                                          */
/* ------------------------------------------------------------------ */

/**
 * The dependencies of a plugin being imported or enabled, the prompt to
 * import missing ones from their sources, and what the result will be.
 */
export function DependencyPlanCard({
  state,
  root,
}: {
  state: DependencyPlanState;
  root: PlanRoot;
}) {
  const { plan, decision } = state;
  if (!plan.rows.length) return null;
  const attention = plan.rows.filter(needsAttention).length;
  const summary: { label: string; tone: StateTone } = plan.blocking.length
    ? { label: "Blocked", tone: "error" }
    : state.fetching
      ? { label: "Fetching…", tone: "busy" }
      : plan.unmet.length
        ? { label: `${attention || plan.unmet.length} not ready`, tone: "warn" }
        : { label: "Ready", tone: "active" };
  const fetchable = plan.toFetch;
  const missingNames = plan.unmet.map(
    (dependency) => dependency.name ?? dependency.uuid,
  );

  return (
    <section aria-label="Dependencies" className={`${panel} space-y-3`}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Link2 className="size-4 text-zinc-400" aria-hidden="true" />
          <h4 className="text-sm font-medium text-zinc-200">
            Dependencies{" "}
            <span className="font-normal text-zinc-500">
              ({plan.rows.length})
            </span>
          </h4>
        </div>
        <StateBadge {...summary} />
      </header>

      {decision === "ask" && fetchable.length > 0 && (
        <Callout
          tone="busy"
          role="group"
          icon={
            <Download className="size-4 text-cyan-400" aria-hidden="true" />
          }
          title={`Import ${fetchable.length === 1 ? "the missing plugin" : `${fetchable.length} missing plugins`} too?`}
          actions={
            <>
              <button
                type="button"
                className={primaryButton}
                onClick={() => state.decide("import")}
              >
                <Download className="size-3.5" aria-hidden="true" />
                {fetchable.length === 1 ? "Import it too" : "Import them too"}
              </button>
              <button
                type="button"
                className={secondaryButton}
                onClick={() => state.decide("skip")}
              >
                Not now
              </button>
            </>
          }
        >
          {names(fetchable.map((row) => row.name))}{" "}
          {fetchable.length === 1 ? "is" : "are"} not installed, but {root.name}
          ’s plugin.json says where to get{" "}
          {fetchable.length === 1 ? "it" : "them"}. Codex Deck fetches{" "}
          {fetchable.length === 1 ? "it" : "them"} now and checks the version;
          nothing is installed until you import.
        </Callout>
      )}

      <ul className="divide-y divide-zinc-800">
        {plan.rows.map((row) => {
          const look = rowLook(row, root.mode);
          const requiredBy =
            row.depth > 0
              ? names([...new Set(row.requirements.map((item) => item.by))])
              : null;
          return (
            <DependencyRow
              key={row.uuid}
              name={row.name}
              ranges={rangesOf(row)}
              look={look}
              requiredBy={requiredBy}
            >
              {row.status === "disabled" && (
                <label className="inline-flex items-center gap-2 text-xs text-zinc-300">
                  <input
                    type="checkbox"
                    checked={row.enable}
                    onChange={(event) =>
                      state.setEnable(row.uuid, event.currentTarget.checked)
                    }
                    className="accent-cyan-500"
                  />
                  {row.installed?.info.scope === "global" &&
                  row.installed.globalEnabled === false
                    ? row.installed.homeEnabled === false
                      ? `Enable it globally and in this home with ${root.name}`
                      : `Enable it globally with ${root.name}`
                    : `Enable it with ${root.name}`}
                </label>
              )}
              {row.status === "failed" && (
                <button
                  type="button"
                  className={linkButton}
                  onClick={() => state.retry(row.uuid)}
                >
                  Try again
                </button>
              )}
            </DependencyRow>
          );
        })}
      </ul>

      {decision === "skip" && fetchable.length > 0 && (
        <p className="flex flex-wrap items-center gap-x-2 text-xs text-zinc-400">
          Missing plugins won’t be imported.
          <button
            type="button"
            className={linkButton}
            onClick={() => state.decide("import")}
          >
            Import them after all
          </button>
        </p>
      )}

      {plan.blocking.length > 0 ? (
        <Callout
          tone="error"
          role="alert"
          icon={<XCircle className="size-4 text-rose-400" aria-hidden="true" />}
          title={
            root.mode === "import"
              ? `${root.name} can’t be imported`
              : `${root.name} can’t be enabled`
          }
        >
          <ul className="list-disc space-y-0.5 pl-4">
            {plan.blocking.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        </Callout>
      ) : state.fetching ? null : plan.unmet.length > 0 ? (
        <Callout
          tone="warn"
          role="status"
          icon={
            <AlertTriangle
              className="size-4 text-amber-400"
              aria-hidden="true"
            />
          }
          title={unmetTitle(root, plan.unmet)}
        >
          {root.mode === "import"
            ? "You can enable it once "
            : `${root.name} stays disabled until `}
          {names(missingNames)} {missingNames.length === 1 ? "is" : "are"}{" "}
          ready.
        </Callout>
      ) : (
        (plan.toInstall.length > 0 ||
          plan.toEnable.length > 0 ||
          plan.toEnableGlobal.length > 0) &&
        (() => {
          const enableCount = new Set([
            ...plan.toEnable,
            ...plan.toEnableGlobal,
          ]).size;
          return (
            <p className="flex items-start gap-2 text-xs text-emerald-300">
              <CheckCircle2
                className="mt-0.5 size-3.5 shrink-0"
                aria-hidden="true"
              />
              <span>
                {[
                  plan.toInstall.length
                    ? `${plural(plan.toInstall.length, "plugin")} will be imported`
                    : null,
                  enableCount
                    ? `${plural(enableCount, "plugin")} will be enabled`
                    : null,
                ]
                  .filter(Boolean)
                  .join(" and ")}{" "}
                with {root.name}.
              </span>
            </p>
          );
        })()
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Installed plugin                                                   */
/* ------------------------------------------------------------------ */

function stateLook(state: PluginDependencyState): RowLook {
  const installed = state.installed;
  const where = installed?.scope === "global" ? " · all homes" : "";
  const source = state.source ? describeSource(state.source) : null;
  switch (state.status) {
    case "ok":
      return {
        icon: <CheckCircle2 className={`${iconClass} text-emerald-400`} />,
        tone: "active",
        label: "Ready",
        detail: `v${installed?.version} is installed${where}.`,
      };
    case "disabled": {
      const globallyOff =
        installed?.scope === "global" && installed.globalEnabled === false;
      return {
        icon: <Power className={`${iconClass} text-amber-400`} />,
        tone: "warn",
        label: globallyOff ? "Disabled globally" : "Disabled",
        detail: globallyOff
          ? `v${installed?.version} is installed${where}, disabled globally.`
          : `v${installed?.version} is installed${where} but disabled.`,
      };
    }
    case "blocked":
      return {
        icon: <AlertTriangle className={`${iconClass} text-amber-400`} />,
        tone: "warn",
        label: "Can't run",
        detail: `v${installed?.version} is installed, but its own dependencies are not met.`,
      };
    case "incompatible":
      return {
        icon: <XCircle className={`${iconClass} text-rose-400`} />,
        tone: "error",
        label: "Wrong version",
        detail: `v${installed?.version} is installed.`,
      };
    default:
      return {
        icon: <AlertTriangle className={`${iconClass} text-amber-400`} />,
        tone: "warn",
        label: "Missing",
        detail: source
          ? `Not installed. Source: ${source}.`
          : "Not installed, and plugin.json names no source for it.",
      };
  }
}

/** How an installed plugin's dependencies stand, and who needs it. */
export function InstalledDependenciesCard({
  plugin,
  dependents,
  onOpen,
  showDependencies = true,
}: {
  plugin: PluginSnapshot;
  /** Installed plugins that list this one as a dependency. */
  dependents: PluginSnapshot[];
  onOpen(pluginId: string): void;
  /** False while a plan shows the dependencies instead. */
  showDependencies?: boolean;
}) {
  const listed = showDependencies && plugin.dependencies.length > 0;
  if (!listed && !dependents.length) return null;
  const unmet = plugin.dependencies.filter((state) => state.status !== "ok");
  return (
    <section aria-label="Dependencies" className={`${panel} space-y-3`}>
      {listed && (
        <>
          <header className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Link2 className="size-4 text-zinc-400" aria-hidden="true" />
              <h4 className="text-sm font-medium text-zinc-200">
                Dependencies{" "}
                <span className="font-normal text-zinc-500">
                  ({plugin.dependencies.length})
                </span>
              </h4>
            </div>
            <StateBadge
              {...(unmet.length
                ? { label: `${unmet.length} not ready`, tone: "warn" as const }
                : { label: "Ready", tone: "active" as const })}
            />
          </header>
          <ul className="divide-y divide-zinc-800">
            {plugin.dependencies.map((state) => (
              <DependencyRow
                key={state.uuid}
                name={state.name ?? state.uuid}
                ranges={state.version ? [state.version] : []}
                look={stateLook(state)}
              >
                {state.installed && state.status !== "ok" && (
                  <button
                    type="button"
                    className={linkButton}
                    onClick={() => onOpen(state.installed!.id)}
                  >
                    Open {state.installed.name}
                  </button>
                )}
              </DependencyRow>
            ))}
          </ul>
        </>
      )}
      {dependents.length > 0 && (
        <div
          className={
            listed ? "space-y-2 border-t border-zinc-800 pt-3" : "space-y-2"
          }
        >
          <h4 className="text-xs font-medium text-zinc-400">
            Needed by {plural(dependents.length, "plugin")}
          </h4>
          <div className="flex flex-wrap gap-1.5">
            {dependents.map((dependent) => (
              <button
                key={dependent.info.id}
                type="button"
                onClick={() => onOpen(dependent.info.id)}
                className="inline-flex min-h-7 items-center gap-1.5 rounded-full border border-zinc-700 px-2.5 text-xs text-zinc-300 hover:border-zinc-500 hover:bg-zinc-800"
              >
                {dependent.info.name}
                {!dependent.enabled && (
                  <span className="text-zinc-500">
                    (
                    {dependent.globalEnabled === false
                      ? "disabled globally"
                      : "disabled"}
                    )
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

/** Installed plugins that list `plugin` as a dependency. */
export function dependentsOf(
  plugin: PluginSnapshot,
  plugins: readonly PluginSnapshot[],
): PluginSnapshot[] {
  return plugins.filter(
    (other) =>
      other.info.id !== plugin.info.id &&
      other.dependencies.some((state) => state.uuid === plugin.info.uuid),
  );
}
