import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Copy,
  FileUp,
  GitBranch,
  Loader2,
  Power,
  Puzzle,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { describeDependencyProblem } from "../../api/plugins/dependencies";
import type {
  PluginListResponse,
  PluginLogsResponse,
} from "../../api/plugins/http-types";
import {
  PLUGIN_MANIFEST_FILE,
  PLUGIN_MANIFEST_MAX_BYTES,
  PLUGIN_PACKAGE_IGNORED_NAMES,
  parsePluginManifest,
} from "../../api/plugins/manifest";
import { satisfiesVersionRange } from "../../api/plugins/semver";
import type {
  PluginPackageSource,
  PluginScope,
  PluginSnapshot,
} from "../../plugin-sdk";
import {
  installedDependencies,
  type DependencyPlan,
  type PlanPackage,
  type PlanRoot,
} from "../deck-plugin-dependency-plan";
import { createPluginApi, type PluginApi } from "../deck-plugins-api";
import { AiButton, pluginPreset } from "../ai/ai-button";
import { bytesToBase64 } from "../bytes-to-base64";
import { MAIN_CODEX_HOME_ID } from "../codex-home-scope";
import { useNativeSnapshot } from "../hooks/use-native-snapshot";
import {
  UnsavedChangesScope,
  useUnsavedChangesGuard,
} from "../hooks/use-unsaved-changes";
import {
  usePaneEntries,
  usePluginClients,
  usePluginRegistry,
  useSettingsPages,
  useViews,
} from "../plugin-host/react";
import {
  DependencyPlanCard,
  InstalledDependenciesCard,
  dependentsOf,
  originLabel,
  useDependencyPlan,
} from "./deck-plugin-dependencies";
import {
  CompositionNotices,
  PatchFilesCard,
  ReplacementCard,
  replacementOf,
} from "./deck-plugin-composition";
import { PluginSourceForm } from "./deck-plugin-source-form";
import {
  AllHomesBadge,
  Callout,
  StateBadge,
  message,
  panel,
  primaryButton,
  secondaryButton,
  type StateTone,
} from "./deck-plugin-ui";

const PACKAGE_MAX_FILES = 256;
const PACKAGE_MAX_BYTES = 8 * 1024 * 1024;

function decodeBase64Text(value: string): string {
  const binary = atob(value);
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

async function readPluginPackage(
  files: FileList | File[] | null,
): Promise<PlanPackage> {
  const selected = [...(files ?? [])];
  if (selected.length === 0) throw new Error("Select a plugin package folder.");
  if (selected.length > PACKAGE_MAX_FILES) {
    throw new Error(
      `A plugin package can contain at most ${PACKAGE_MAX_FILES} files.`,
    );
  }
  const relativePaths = selected.map((file) => file.webkitRelativePath);
  const hasRelativePaths = relativePaths.every(Boolean);
  if (!hasRelativePaths && relativePaths.some(Boolean)) {
    throw new Error("Choose files from a single plugin package folder.");
  }
  const folderName = hasRelativePaths
    ? relativePaths[0]?.split("/")[0]
    : undefined;
  let totalBytes = 0;
  const uploads: PlanPackage["files"] = [];
  for (const file of selected) {
    const parts = hasRelativePaths
      ? file.webkitRelativePath.split("/")
      : [file.name];
    if (
      (hasRelativePaths && parts[0] !== folderName) ||
      (hasRelativePaths && parts.length < 2)
    ) {
      throw new Error("Choose exactly one plugin package folder.");
    }
    const path = hasRelativePaths ? parts.slice(1).join("/") : file.name;
    if (path.split("/").some((part) => PLUGIN_PACKAGE_IGNORED_NAMES.has(part)))
      continue;
    if (
      path === PLUGIN_MANIFEST_FILE &&
      file.size > PLUGIN_MANIFEST_MAX_BYTES
    ) {
      throw new Error("plugin.json can be at most 128 KiB.");
    }
    totalBytes += file.size;
    if (totalBytes > PACKAGE_MAX_BYTES) {
      throw new Error("Plugin packages can be at most 8 MiB.");
    }
    uploads.push({
      path,
      contentBase64: bytesToBase64(new Uint8Array(await file.arrayBuffer())),
    });
  }
  const manifestUpload = uploads.find(
    (file) => file.path === PLUGIN_MANIFEST_FILE,
  );
  if (!manifestUpload) {
    throw new Error(
      "The selected folder must contain plugin.json at its root.",
    );
  }
  const manifest = parsePluginManifest(
    JSON.parse(decodeBase64Text(manifestUpload.contentBase64)),
  );
  for (const [kind, path] of [
    ["server", manifest.server],
    ["client", manifest.client],
  ] as const) {
    if (path && !uploads.some((file) => file.path === path))
      throw new Error(
        `The ${kind} module "${path}" is missing from the selected folder.`,
      );
  }
  if (!manifest.server && !manifest.client)
    throw new Error(
      "plugin.json must name a server module, a client module, or both.",
    );
  return { manifest, files: uploads, totalBytes, origin: null };
}

const pluginRuntimeStatuses = [
  "Active",
  "Replaced",
  "Needs plugins",
  "Waiting",
  "Starting",
  "Stopping",
  "Failed",
  "UI failed",
] as const;

type PluginStatusLabel =
  | "Disabled"
  | "Disabled globally"
  | (typeof pluginRuntimeStatuses)[number];

const pluginFilterGroups = [
  {
    id: "source",
    label: "Source",
    options: [
      { value: "builtin", label: "Built-in" },
      { value: "package", label: "Not built-in" },
    ],
  },
  {
    id: "enabled",
    label: "Enablement",
    options: [
      { value: "enabled", label: "Enabled" },
      { value: "disabled", label: "Disabled" },
    ],
  },
  {
    id: "scope",
    label: "Scope",
    options: [
      { value: "home", label: "This Codex home" },
      { value: "global", label: "All Codex homes" },
    ],
  },
  {
    id: "status",
    label: "Runtime status",
    options: pluginRuntimeStatuses.map((label) => ({ value: label, label })),
  },
] as const;

type PluginFilterGroup = (typeof pluginFilterGroups)[number]["id"];

/** The badge of a plugin's server state, folding in a failed client module. */
export function pluginStateBadge(
  plugin: Pick<PluginSnapshot, "enabled" | "state" | "globalEnabled">,
  clientError?: string | null,
): { label: PluginStatusLabel; tone: StateTone } {
  if (!plugin.enabled || plugin.state.kind === "disabled")
    return {
      label: plugin.globalEnabled === false ? "Disabled globally" : "Disabled",
      tone: "idle",
    };
  switch (plugin.state.kind) {
    case "replaced":
      return { label: "Replaced", tone: "idle" };
    case "blocked":
      return { label: "Needs plugins", tone: "warn" };
    case "waiting":
      return { label: "Waiting", tone: "warn" };
    case "activating":
      return { label: "Starting", tone: "busy" };
    case "disposing":
      return { label: "Stopping", tone: "busy" };
    case "failed":
      return { label: "Failed", tone: "error" };
    default:
      return clientError
        ? { label: "UI failed", tone: "error" }
        : { label: "Active", tone: "active" };
  }
}

function formatTime(at: number): string {
  return new Date(at).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

function names(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

const HOME_KIND_LABELS = {
  codex: "Codex homes",
  agent: "Agent homes",
  chat: "Chat providers",
} as const;

/**
 * The kinds of home a plugin serves. Agent homes and chat providers are
 * served by the main home, where each can be turned off apart.
 */
function HomeKindsCard({
  plugin,
  busy,
  mainHome,
  onChange,
}: {
  plugin: PluginSnapshot;
  busy: boolean;
  mainHome: boolean;
  onChange: (kind: "agent" | "chat", enabled: boolean) => void;
}) {
  const homes = plugin.homes ?? ["codex", "agent", "chat"];
  const off = plugin.disabledHomes ?? [];
  return (
    <section
      aria-label="Kinds of home"
      className="rounded-lg border border-zinc-800 bg-zinc-950/40 p-3 text-sm"
    >
      <h3 className="text-xs font-medium uppercase tracking-wide text-zinc-500">
        Works in
      </h3>
      <ul className="mt-2 flex flex-col gap-1.5">
        {(["codex", "agent", "chat"] as const).map((kind) => {
          const supported = homes.includes(kind);
          const on = supported && !off.includes(kind);
          return (
            <li
              key={kind}
              className="flex flex-wrap items-center justify-between gap-2"
            >
              <span className={supported ? "text-zinc-200" : "text-zinc-500"}>
                {HOME_KIND_LABELS[kind]}
                <span className="ml-2 text-xs text-zinc-500">
                  {!supported
                    ? "Not supported"
                    : kind === "codex"
                      ? plugin.info.scope === "global" &&
                        plugin.globalEnabled === false
                        ? "Disabled globally"
                        : plugin.info.scope === "global" &&
                            plugin.homeEnabled === false
                          ? "Disabled in this home"
                          : "Enabled per Codex home"
                      : on
                        ? "On"
                        : "Off"}
                </span>
              </span>
              {supported && kind !== "codex" && mainHome && (
                <button
                  type="button"
                  className={secondaryButton}
                  disabled={busy || !plugin.enabled}
                  aria-pressed={on}
                  title={
                    plugin.enabled
                      ? undefined
                      : plugin.globalEnabled === false
                        ? "Enable the plugin globally first."
                        : "Enable the plugin in the main home first."
                  }
                  onClick={() => onChange(kind, !on)}
                >
                  {on ? "Turn off" : "Turn on"}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {!mainHome && homes.some((kind) => kind !== "codex") && (
        <p className="mt-2 text-xs text-zinc-500">
          Agent homes and chat providers use the main home’s plugins; turn them
          on or off there.
        </p>
      )}
    </section>
  );
}

function PluginLogs({ load }: { load: () => Promise<PluginLogsResponse> }) {
  const [logs, setLogs] = useState<PluginLogsResponse | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const refresh = useCallback(() => {
    setLoading(true);
    setError("");
    void load()
      .then(setLogs, (reason) => setError(message(reason)))
      .finally(() => setLoading(false));
  }, [load]);
  useEffect(refresh, [refresh]);
  return (
    <div className={`${panel} space-y-2`}>
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-sm font-medium text-zinc-200">Logs</h4>
        <button
          type="button"
          className={secondaryButton}
          disabled={loading}
          onClick={refresh}
        >
          <RefreshCw className="size-3.5" aria-hidden="true" />
          {loading ? "Loading…" : "Refresh"}
        </button>
      </div>
      {error && (
        <p role="alert" className="break-words text-xs text-rose-300">
          {error}
        </p>
      )}
      {logs && logs.entries.length === 0 && (
        <p className="text-xs text-zinc-400">No log entries yet.</p>
      )}
      {logs && logs.entries.length > 0 && (
        <ol
          aria-label="Plugin log entries"
          className="max-h-64 space-y-1 overflow-auto font-mono text-[11px] leading-5"
        >
          {logs.entries.map((entry) => (
            <li key={entry.seq} className="break-words">
              <span className="text-zinc-500">{formatTime(entry.at)}</span>{" "}
              <span
                className={
                  entry.level === "error"
                    ? "text-rose-300"
                    : entry.level === "warn"
                      ? "text-amber-300"
                      : "text-zinc-400"
                }
              >
                {entry.level}
              </span>{" "}
              <span className="text-zinc-500">{entry.source}</span>{" "}
              <span className="text-zinc-200">{entry.message}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** Copies a value; falls back to selecting it where the clipboard is unavailable. */
function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  if (typeof navigator === "undefined" || !navigator.clipboard) return null;
  return (
    <button
      type="button"
      aria-label={copied ? `${label} copied` : `Copy ${label}`}
      title={copied ? "Copied" : `Copy ${label}`}
      onClick={() =>
        void navigator.clipboard.writeText(value).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        })
      }
      className="inline-grid size-6 shrink-0 place-items-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
    >
      {copied ? (
        <Check className="size-3.5 text-emerald-400" aria-hidden="true" />
      ) : (
        <Copy className="size-3.5" aria-hidden="true" />
      )}
    </button>
  );
}

/** Identity and provenance of a plugin, as label/value rows. */
function PluginDetails({
  rows,
}: {
  rows: Array<{
    label: string;
    value: string;
    mono?: boolean;
    copy?: boolean;
  } | null>;
}) {
  return (
    <dl
      className={`${panel} grid grid-cols-[max-content_minmax(0,1fr)] items-center gap-x-4 gap-y-1.5 text-xs`}
    >
      {rows.filter(Boolean).map((row) => (
        <div key={row!.label} className="contents">
          <dt className="text-zinc-500">{row!.label}</dt>
          <dd className="flex min-w-0 items-center gap-1 text-zinc-300">
            <span
              className={`min-w-0 break-all ${row!.mono ? "select-all font-mono text-[11px]" : ""}`}
            >
              {row!.value}
            </span>
            {row!.copy && <CopyButton value={row!.value} label={row!.label} />}
          </dd>
        </div>
      ))}
    </dl>
  );
}

const TRUST_WARNING =
  "Plugins run as trusted code in Codex Deck. A server module runs inside the Codex Deck process with your daemon’s filesystem and network access; a client module runs in this page with access to your sessions. Install only plugins you trust.";

/* ------------------------------------------------------------------ */
/* Import review                                                      */
/* ------------------------------------------------------------------ */

function ImportReview({
  api,
  pkg,
  plugins,
  ready,
  busy,
  progress,
  onImport,
}: {
  api: PluginApi;
  pkg: PlanPackage;
  plugins: PluginSnapshot[];
  /** The plugin list has loaded. */
  ready: boolean;
  busy: boolean;
  progress: string;
  onImport(scope: PluginScope, plan: DependencyPlan): void;
}) {
  const { manifest } = pkg;
  const [trusted, setTrusted] = useState(false);
  const existing = plugins.find((plugin) => plugin.info.id === manifest.id);
  const sameVersion = existing?.info.version === manifest.version;
  const root = useMemo<PlanRoot>(
    () => ({
      id: manifest.id,
      uuid: manifest.uuid,
      name: manifest.name,
      version: manifest.version,
      dependencies: manifest.dependencies ?? [],
      origin: pkg.origin,
      mode: "import",
    }),
    [manifest, pkg.origin],
  );
  const dependencyPlan = useDependencyPlan({ api, root, installed: plugins });
  const { plan } = dependencyPlan;
  const extra = plan.toInstall.length;
  // Installed plugins this version would no longer satisfy.
  const broken = plugins.filter((plugin) =>
    plugin.dependencies.some(
      (state) =>
        state.uuid === manifest.uuid &&
        !!state.version &&
        !satisfiesVersionRange(manifest.version, state.version),
    ),
  );
  const blocked =
    plan.blocking.length > 0 ||
    dependencyPlan.fetching ||
    (dependencyPlan.decision === "ask" && plan.toFetch.length > 0);

  return (
    <div className="space-y-4">
      <div>
        <h3 className="break-words text-lg font-semibold text-zinc-100">
          {manifest.name}
        </h3>
        <p className="mt-0.5 break-words text-xs text-zinc-400">
          {[manifest.author, `v${manifest.version}`, "Package"]
            .filter(Boolean)
            .join(" · ")}
        </p>
        <p className="mt-2 break-words text-sm text-zinc-300">
          {manifest.description}
        </p>
      </div>
      <PluginDetails
        rows={[
          { label: "ID", value: manifest.id, mono: true },
          { label: "UUID", value: manifest.uuid, mono: true, copy: true },
          { label: "Source", value: originLabel(pkg.origin) },
          {
            label: "Modules",
            value: [
              manifest.server && `server: ${manifest.server}`,
              manifest.client && `client: ${manifest.client}`,
            ]
              .filter(Boolean)
              .join(", "),
            mono: true,
          },
          {
            label: "Package",
            value: `${plural(pkg.files.length, "file")} · ${Math.max(1, Math.ceil(pkg.totalBytes / 1024))} KiB`,
          },
        ]}
      />
      <DependencyPlanCard state={dependencyPlan} root={root} />
      {broken.length > 0 && (
        <Callout
          tone="warn"
          role="note"
          icon={
            <AlertTriangle
              className="size-4 text-amber-400"
              aria-hidden="true"
            />
          }
          title={`v${manifest.version} doesn’t fit ${names(broken.map((plugin) => plugin.info.name))}`}
        >
          {broken
            .map((plugin) => {
              const range = plugin.dependencies.find(
                (state) => state.uuid === manifest.uuid,
              )?.version;
              return `${plugin.info.name} needs ${range}`;
            })
            .join("; ")}
          . {broken.length === 1 ? "It stops" : "They stop"} until a matching
          version is installed.
        </Callout>
      )}
      <Callout tone="warn" role="note">
        {TRUST_WARNING}
      </Callout>
      <label className="flex items-start gap-2 text-sm text-zinc-300">
        <input
          type="checkbox"
          checked={trusted}
          onChange={(event) => setTrusted(event.currentTarget.checked)}
          className="mt-0.5 accent-cyan-500"
        />
        <span>
          {extra
            ? `I trust these ${extra + 1} plugins.`
            : "I trust this plugin."}
        </span>
      </label>
      {sameVersion && (
        <p className="text-sm text-zinc-400">
          This version is already installed.
        </p>
      )}
      <div
        role="group"
        aria-label="Where to import the plugin"
        className={`${panel} space-y-2`}
      >
        <p className="text-sm text-zinc-300">
          {existing
            ? `v${existing.info.version} is installed ${existing.info.scope === "global" ? "for all Codex homes" : "for this Codex home"}. Importing it again there replaces it and keeps its settings and data.`
            : "Where should this plugin be installed?"}
          {extra === 1 && " Its dependency goes to the same place."}
          {extra > 1 && ` Its ${extra} dependencies go to the same place.`}
        </p>
        {progress && (
          <p
            role="status"
            className="flex items-center gap-2 text-sm text-cyan-300"
          >
            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
            {progress}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {(["global", "home"] as const).map((scope) => {
            // An installed plugin is replaced where it is installed.
            const preferred = existing
              ? existing.info.scope === scope
              : scope === "global";
            const where =
              scope === "global"
                ? "for all Codex homes"
                : "for this Codex home";
            return (
              <button
                key={scope}
                type="button"
                className={preferred ? primaryButton : secondaryButton}
                disabled={busy || !ready || sameVersion || !trusted || blocked}
                onClick={() => onImport(scope, plan)}
              >
                {extra
                  ? `Import ${extra + 1} plugins ${where}`
                  : `Import ${where}`}
              </button>
            );
          })}
        </div>
        <p className="text-xs text-zinc-400">
          For all Codex homes, one copy runs in every home with shared settings
          and data. It can be disabled globally or per Codex home. An id already
          used by a plugin of the other kind cannot be imported.
        </p>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Enable prompt                                                      */
/* ------------------------------------------------------------------ */

function EnablePrompt({
  api,
  plugin,
  plugins,
  busy,
  progress,
  onEnable,
  onCancel,
  onImportFolder,
  onImportSource,
}: {
  api: PluginApi;
  plugin: PluginSnapshot;
  plugins: PluginSnapshot[];
  busy: boolean;
  progress: string;
  onEnable(plan: DependencyPlan): void;
  onCancel(): void;
  onImportFolder(): void;
  onImportSource(): void;
}) {
  const { info } = plugin;
  const [trusted, setTrusted] = useState(false);
  const root = useMemo<PlanRoot>(
    () => ({
      id: info.id,
      uuid: info.uuid,
      name: info.name,
      version: info.version,
      dependencies: installedDependencies(plugin),
      origin: plugin.origin,
      mode: "enable",
    }),
    // The plan follows the plugin's dependencies, not every snapshot refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [info.id, info.uuid, info.version, JSON.stringify(plugin.dependencies)],
  );
  const dependencyPlan = useDependencyPlan({ api, root, installed: plugins });
  const { plan } = dependencyPlan;
  const extra = plan.toInstall.length;
  const missingWithoutSource = plan.rows.some(
    (row) => row.status === "missing",
  );
  const disabled =
    busy ||
    plan.blocking.length > 0 ||
    plan.unmet.length > 0 ||
    dependencyPlan.fetching ||
    (extra > 0 && !trusted);
  const already = plugin.enabled;
  const enableCount = new Set([...plan.toEnable, ...plan.toEnableGlobal]).size;
  const label = extra
    ? already
      ? `Import ${plural(extra, "plugin")}`
      : `Import ${plural(extra, "plugin")} and enable ${info.name}`
    : enableCount
      ? already
        ? `Enable ${plural(enableCount, "dependency", "dependencies")}`
        : `Enable ${info.name} and ${plural(enableCount, "dependency", "dependencies")}`
      : `Enable ${info.name}`;

  return (
    <section
      aria-label={`Dependencies of ${info.name}`}
      className="space-y-3 rounded-lg border border-cyan-500/30 bg-cyan-500/5 p-3"
    >
      <div>
        <h4 className="text-sm font-semibold text-zinc-100">
          {already
            ? `Get ${info.name} running`
            : `${info.name} needs other plugins`}
        </h4>
        <p className="mt-0.5 text-xs text-zinc-400">
          {already
            ? "It is enabled, but it can’t run until its dependencies are ready."
            : "It can be enabled once every dependency is installed at a matching version and enabled."}
        </p>
      </div>
      <DependencyPlanCard state={dependencyPlan} root={root} />
      {extra > 0 && (
        <>
          <Callout tone="warn" role="note">
            {TRUST_WARNING}
          </Callout>
          <label className="flex items-start gap-2 text-sm text-zinc-300">
            <input
              type="checkbox"
              checked={trusted}
              onChange={(event) => setTrusted(event.currentTarget.checked)}
              className="mt-0.5 accent-cyan-500"
            />
            <span>
              I trust{" "}
              {extra === 1
                ? `${plan.toInstall[0].manifest.name}`
                : `these ${extra} plugins`}
              .
            </span>
          </label>
        </>
      )}
      {progress && (
        <p
          role="status"
          className="flex items-center gap-2 text-sm text-cyan-300"
        >
          <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
          {progress}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={primaryButton}
          disabled={disabled}
          onClick={() => onEnable(plan)}
        >
          {label}
        </button>
        {missingWithoutSource && (
          <>
            <button
              type="button"
              className={secondaryButton}
              disabled={busy}
              onClick={onImportFolder}
            >
              <FileUp className="size-3.5" aria-hidden="true" />
              Import plugin folder
            </button>
            <button
              type="button"
              className={secondaryButton}
              disabled={busy}
              onClick={onImportSource}
            >
              <GitBranch className="size-3.5" aria-hidden="true" />
              Import from npm, Git or path
            </button>
          </>
        )}
        <button
          type="button"
          className={secondaryButton}
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Directory                                                          */
/* ------------------------------------------------------------------ */

type Confirmation = {
  kind: "disable" | "disable-global" | "uninstall";
  id: string;
};

interface Notice {
  text: string;
  tone: "success" | "warn";
}

function isNotice(value: unknown): value is Notice {
  return (
    !!value &&
    typeof value === "object" &&
    typeof (value as Notice).text === "string" &&
    ((value as Notice).tone === "success" || (value as Notice).tone === "warn")
  );
}

export default function DeckPluginsDirectory({
  homeId,
}: {
  homeId: string;
  threadId?: string | null;
  cwd?: string | null;
}) {
  const api = useMemo(() => createPluginApi(homeId), [homeId]);
  const loadPlugins = useCallback(() => api.list(), [api]);
  const { data, loading, error, refresh } =
    useNativeSnapshot<PluginListResponse>("deck-plugins", homeId, loadPlugins);
  const registry = usePluginRegistry();
  // Contributions and client states only describe this home's registry.
  const live = registry?.homeId === homeId ? registry : null;
  const clients = usePluginClients(live);
  const views = useViews(live);
  const settingsPages = useSettingsPages(live);
  const leftPanes = usePaneEntries("left", live);
  const rightPanes = usePaneEntries("right", live);

  useEffect(() => {
    if (!live?.hub) return;
    const stops = [
      "plugin/state-changed",
      "plugin/config-changed",
      "plugin/composition-changed",
    ].map((type) => live.hub!.on({ pluginId: null, type, listener: refresh }));
    return () => stops.forEach((stop) => stop());
  }, [live, refresh]);

  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState<
    Partial<Record<PluginFilterGroup, string[]>>
  >({});
  const [showFilters, setShowFilters] = useState(false);
  const filterPanelId = useId();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [imported, setImported] = useState<PlanPackage | null>(null);
  const [readingFile, setReadingFile] = useState(false);
  const [sourceFormOpen, setSourceFormOpen] = useState(false);
  const [fetchingSource, setFetchingSource] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState<Notice | null>(null);
  const [showLogs, setShowLogs] = useState(false);
  const [enablePromptFor, setEnablePromptFor] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const top = useRef<HTMLDivElement>(null);
  // Unsaved edits in the opened plugin's view are lost by going back.
  const unsaved = useUnsavedChangesGuard();

  const plugins = useMemo(() => data?.plugins ?? [], [data]);
  const view = imported
    ? `import:${imported.manifest.uuid}`
    : (selectedId ?? "list");
  // A new view starts at its top, also inside a scrolled dialog.
  useEffect(() => {
    top.current?.scrollIntoView({ block: "nearest" });
  }, [view]);
  const packageErrors = data?.packageErrors ?? [];
  const selected = imported
    ? null
    : (plugins.find((plugin) => plugin.info.id === selectedId) ?? null);
  const term = query.trim().toLowerCase();
  const filterCount = Object.values(filters).reduce(
    (count, selectedValues) => count + selectedValues.length,
    0,
  );
  const hasFilters = Boolean(term) || filterCount > 0;
  const matchesFilter = (group: PluginFilterGroup, value: string) => {
    const selectedValues = filters[group];
    return !selectedValues?.length || selectedValues.includes(value);
  };
  const clientError = (pluginId: string) =>
    clients.find(
      (client) => client.id === pluginId && client.status === "error",
    )?.error ?? null;
  const matches = plugins
    .filter(({ info, enabled }) => {
      return (
        matchesFilter("source", info.source) &&
        matchesFilter("enabled", enabled ? "enabled" : "disabled") &&
        matchesFilter("scope", info.scope) &&
        [info.name, info.description, info.id, info.uuid].some((value) =>
          value?.toLowerCase().includes(term),
        )
      );
    })
    .map((plugin) => ({
      plugin,
      badge: pluginStateBadge(plugin, clientError(plugin.info.id)),
    }))
    .filter(({ badge }) => matchesFilter("status", badge.label));

  const setFilterOption = (
    group: PluginFilterGroup,
    value: string,
    checked: boolean,
  ) => {
    setFilters((current) => {
      const selectedValues = current[group] ?? [];
      return {
        ...current,
        [group]: checked
          ? [...selectedValues, value]
          : selectedValues.filter((selected) => selected !== value),
      };
    });
  };

  const clearSearchAndFilters = () => {
    setQuery("");
    setFilters({});
    searchInput.current?.focus();
  };

  const resetMessages = () => {
    setActionError("");
    setNotice(null);
  };

  /** Run a change; a returned text (or `Notice`) becomes the notice. */
  const run = async (change: () => Promise<unknown>) => {
    setBusy(true);
    resetMessages();
    try {
      const done = await change();
      if (typeof done === "string") setNotice({ text: done, tone: "success" });
      else if (isNotice(done)) setNotice(done);
    } catch (reason) {
      setActionError(message(reason));
    } finally {
      setProgress("");
      refresh();
      void live?.refresh().catch(() => {});
      setBusy(false);
    }
  };

  const openPlugin = (pluginId: string | null) => {
    resetMessages();
    setShowLogs(false);
    setEnablePromptFor(null);
    setConfirmation(null);
    setSelectedId(pluginId);
  };

  const openImport = (pkg: PlanPackage) => {
    setSelectedId(null);
    setEnablePromptFor(null);
    setConfirmation(null);
    setSourceFormOpen(false);
    setImported(pkg);
  };

  const readPackage = async (files: FileList | File[] | null) => {
    setReadingFile(true);
    resetMessages();
    try {
      openImport(await readPluginPackage(files));
    } catch (reason) {
      setActionError(
        reason instanceof SyntaxError
          ? "plugin.json does not contain valid JSON."
          : message(reason),
      );
    } finally {
      setReadingFile(false);
    }
  };

  const fetchSource = async (source: PluginPackageSource) => {
    setFetchingSource(true);
    resetMessages();
    try {
      const result = await api.fetchPackage({ source });
      openImport({
        manifest: result.manifest,
        files: result.files,
        totalBytes: result.totalBytes,
        origin: result.origin,
      });
    } catch (reason) {
      setActionError(message(reason));
    } finally {
      setFetchingSource(false);
    }
  };

  /** Install fetched dependencies (dependencies first) and enable the chosen ones. */
  const applyPlan = async (
    plan: DependencyPlan,
    scope: PluginScope,
    total: number,
  ) => {
    for (const [index, dependency] of plan.toInstall.entries()) {
      setProgress(
        `Importing ${dependency.manifest.name} (${index + 1} of ${total})…`,
      );
      await api.install({
        files: dependency.files,
        scope,
        origin: dependency.origin,
      });
    }
  };

  const install = (scope: PluginScope, plan: DependencyPlan) => {
    if (!imported) return;
    const pkg = imported;
    const { manifest } = pkg;
    const total = plan.toInstall.length + 1;
    void run(async () => {
      await applyPlan(plan, scope, total);
      if (plan.toEnableGlobal.length) {
        setProgress(
          `Enabling ${plural(plan.toEnableGlobal.length, "dependency", "dependencies")} globally…`,
        );
        const [first, ...rest] = plan.toEnableGlobal;
        await api.setEnabled(first, true, rest, "global");
      }
      if (plan.toEnable.length) {
        setProgress(
          `Enabling ${plural(plan.toEnable.length, "dependency", "dependencies")}…`,
        );
        const [first, ...rest] = plan.toEnable;
        await api.setEnabled(first, true, rest);
      }
      setProgress(
        total > 1
          ? `Importing ${manifest.name} (${total} of ${total})…`
          : `Importing ${manifest.name}…`,
      );
      const result = await api.install({
        files: pkg.files,
        scope,
        origin: pkg.origin,
      });
      setQuery("");
      setImported(null);
      setSelectedId(manifest.id);
      const where =
        scope === "global" ? "for all Codex homes" : "for this Codex home";
      const withDependencies =
        total > 1
          ? ` with ${plural(total - 1, "dependency", "dependencies")}`
          : "";
      return result.unmet.length
        ? ({
            text: `Installed ${manifest.name}${withDependencies} ${where}, disabled: ${result.unmet.map(describeDependencyProblem).join("; ")}.`,
            tone: "warn",
          } satisfies Notice)
        : `Installed ${manifest.name}${withDependencies} ${where}.`;
    });
  };

  const enableWithPlan = (plugin: PluginSnapshot, plan: DependencyPlan) => {
    const { info } = plugin;
    const total = plan.toInstall.length;
    const enableCount = new Set([...plan.toEnable, ...plan.toEnableGlobal])
      .size;
    void run(async () => {
      await applyPlan(plan, info.scope === "global" ? "global" : "home", total);
      if (plan.toEnableGlobal.length) {
        setProgress(
          `Enabling ${plural(plan.toEnableGlobal.length, "dependency", "dependencies")} globally…`,
        );
        const [first, ...rest] = plan.toEnableGlobal;
        await api.setEnabled(first, true, rest, "global");
      }
      if (!plugin.enabled || plan.toEnable.length) {
        setProgress(`Enabling ${info.name}…`);
        await api.setEnabled(info.id, true, plan.toEnable);
      }
      setEnablePromptFor(null);
      const extra = total + enableCount;
      return `${plugin.enabled ? `${info.name} can run now` : `Enabled ${info.name}`}${extra ? ` with ${plural(extra, "dependency", "dependencies")}` : ""}.`;
    });
  };

  const requestEnable = (plugin: PluginSnapshot) => {
    resetMessages();
    setConfirmation(null);
    if (plugin.dependencies.every((state) => state.status === "ok"))
      void run(() => api.setEnabled(plugin.info.id, true));
    else setEnablePromptFor(plugin.info.id);
  };

  const disable = (plugin: PluginSnapshot) =>
    void run(async () => {
      await api.setEnabled(plugin.info.id, false);
      setConfirmation(null);
      if (plugin.info.scope === "global" && plugin.globalEnabled === false) {
        return `Saved ${plugin.info.name} as disabled in this home.`;
      }
      return undefined;
    });

  const recordHomeEnabled = (plugin: PluginSnapshot) =>
    void run(async () => {
      await api.setEnabled(plugin.info.id, true);
      setConfirmation(null);
      return `Saved ${plugin.info.name} as enabled in this home. It will take effect once enabled globally.`;
    });

  const disableGlobal = (plugin: PluginSnapshot) =>
    void run(async () => {
      await api.setEnabled(plugin.info.id, false, [], "global");
      setConfirmation(null);
      return `Disabled ${plugin.info.name} globally. Per-home settings are preserved.`;
    });

  const enableGlobal = (plugin: PluginSnapshot) =>
    void run(async () => {
      await api.setEnabled(plugin.info.id, true, [], "global");
      const homeOn = plugin.homeEnabled ?? true;
      return homeOn
        ? `Enabled ${plugin.info.name} globally.`
        : `Enabled ${plugin.info.name} globally. It stays disabled in this home because of this home’s setting.`;
    });

  const uninstall = (plugin: PluginSnapshot) => {
    const shared = plugin.info.scope === "global";
    void run(async () => {
      await api.uninstall(plugin.info.id);
      setConfirmation(null);
      setSelectedId(null);
      return `Uninstalled ${plugin.info.name}${shared ? " from all Codex homes" : ""}.`;
    });
  };

  const goBack = () =>
    unsaved.requestLeave(() => {
      setImported(null);
      openPlugin(null);
    });

  const navigator = live?.navigator();
  const opensFor = (pluginId: string) => [
    ...[...leftPanes, ...rightPanes]
      .filter((entry) => entry.pluginId === pluginId)
      .map((entry) => ({
        key: `pane:${entry.key}`,
        label: `Open ${entry.title}`,
        open: () => navigator?.pane(entry.side, entry.key) ?? false,
      })),
    ...views
      .filter((entry) => entry.pluginId === pluginId)
      .map((entry) => ({
        key: `view:${entry.key}`,
        label: `Open ${entry.title}`,
        open: () => {
          navigator?.view(entry.key);
          return true;
        },
      })),
    ...settingsPages
      .filter((entry) => entry.pluginId === pluginId)
      .map((entry) => ({
        key: `settings:${entry.key}`,
        label: /settings/i.test(entry.title)
          ? `Open ${entry.title}`
          : `Open ${entry.title} settings`,
        open: () => {
          navigator?.settings(entry.id);
          return true;
        },
      })),
  ];

  const importButtons = (
    <>
      <button
        type="button"
        className={secondaryButton}
        disabled={fetchingSource}
        aria-expanded={sourceFormOpen}
        onClick={() => {
          resetMessages();
          setSourceFormOpen((open) => !open);
        }}
      >
        <GitBranch className="size-4" aria-hidden="true" />
        Import from npm, Git or path
      </button>
      <button
        type="button"
        className={secondaryButton}
        disabled={readingFile}
        onClick={() => fileInput.current?.click()}
      >
        <FileUp className="size-4" aria-hidden="true" />
        {readingFile ? "Reading package…" : "Import plugin folder"}
      </button>
    </>
  );

  const sourceForm = sourceFormOpen && (
    <PluginSourceForm
      busy={fetchingSource}
      onFetch={(source) => void fetchSource(source)}
      onCancel={() => setSourceFormOpen(false)}
    />
  );

  const importedView = imported && (
    <ImportReview
      key={`${imported.manifest.uuid}:${imported.manifest.version}:${imported.files.length}:${imported.totalBytes}`}
      api={api}
      pkg={imported}
      plugins={plugins}
      ready={!!data}
      busy={busy}
      progress={progress}
      onImport={install}
    />
  );

  const assistant = ({ info, state }: PluginSnapshot, className?: string) => {
    const spec =
      settingsPages.find(
        (page) =>
          page.pluginId === info.id && page.ai?.scope !== "session" && page.ai,
      )?.ai ?? pluginPreset(info.name, info.description);
    return (
      <AiButton
        {...spec}
        className={className}
        id={"directory/" + info.uuid}
        title={info.name}
        pluginId={info.id}
        pluginUuid={info.uuid}
        pluginScope={info.scope}
        source={info.source}
        scope="home"
        docPath={spec.docPath ?? `/doc/plugins/${encodeURIComponent(info.id)}`}
        context={
          live ? undefined : { homeId, origin: homeId, homeKind: "codex" }
        }
        preset={`${spec.preset} Version ${info.version}. Scope: ${info.scope}. State when opened: ${state.kind}. Curl the live plugin and configuration documentation URLs below to inspect this plugin's settings, UI contributions, HTTP APIs, and README.`}
      />
    );
  };
  const selectedView =
    selected &&
    (() => {
      const { info, state } = selected;
      const shared = info.scope === "global";
      const globalEnabled = shared ? (selected.globalEnabled ?? true) : true;
      const homeEnabled = shared
        ? (selected.homeEnabled ?? selected.enabled)
        : selected.enabled;
      const failedClient = clientError(info.id);
      const badge = pluginStateBadge(selected, failedClient);
      const opens =
        selected.enabled && state.kind !== "blocked" ? opensFor(info.id) : [];
      const stoodInFor = plugins.filter(
        (plugin) => replacementOf(plugin) === info.id,
      );
      const enabledPin = selected.pins?.enabled;
      const dependents = dependentsOf(selected, plugins);
      const runningDependents = dependents.filter(
        (plugin) => plugin.enabled && plugin.state.kind !== "blocked",
      );
      const confirming =
        confirmation?.id === info.id ? confirmation.kind : null;
      return (
        <div className="space-y-4" data-ai-surface="">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="min-w-0 break-words text-lg font-semibold text-zinc-100">
                {info.name}
              </h3>
              <StateBadge {...badge} />
              {shared && <AllHomesBadge />}
              {assistant(selected)}
            </div>
            <p className="mt-0.5 break-words text-xs text-zinc-400">
              {[
                `v${info.version}`,
                info.source === "builtin" ? "Built-in" : "Package",
                shared ? "All Codex homes" : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            <p className="mt-2 break-words text-sm text-zinc-300">
              {info.description}
            </p>
          </div>
          <PluginDetails
            rows={[
              { label: "ID", value: info.id, mono: true },
              info.uuid
                ? { label: "UUID", value: info.uuid, mono: true, copy: true }
                : null,
              info.source === "package"
                ? { label: "Source", value: originLabel(selected.origin, true) }
                : null,
            ]}
          />
          {shared && selected.canDisable && !globalEnabled && !enabledPin && (
            <Callout
              tone="idle"
              role="note"
              icon={
                <Power className="size-4 text-zinc-400" aria-hidden="true" />
              }
              title="Disabled globally"
            >
              {homeEnabled ? (
                <>
                  This plugin is disabled across all Codex homes. This home’s
                  setting (
                  <span className="font-medium text-zinc-100">Enabled</span>) is
                  kept and will take effect once it is enabled globally.
                </>
              ) : (
                <>
                  This plugin is disabled across all Codex homes. This home’s
                  setting (
                  <span className="font-medium text-zinc-100">Disabled</span>)
                  is kept, so it will stay off in this home even after it is
                  enabled globally.
                </>
              )}
            </Callout>
          )}
          {selected.enabled && state.kind === "blocked" && (
            <Callout
              tone="warn"
              role="alert"
              icon={
                <AlertTriangle
                  className="size-4 text-amber-400"
                  aria-hidden="true"
                />
              }
              title={`${info.name} is waiting for other plugins`}
              actions={
                enablePromptFor !== info.id && (
                  <button
                    type="button"
                    className={secondaryButton}
                    disabled={busy}
                    onClick={() => setEnablePromptFor(info.id)}
                  >
                    Fix dependencies
                  </button>
                )
              }
            >
              It is enabled, but it can’t run until its dependencies are ready:{" "}
              {selected.dependencies
                .filter((dependency) => dependency.status !== "ok")
                .map(describeDependencyProblem)
                .join("; ")}
              .
            </Callout>
          )}
          {selected.enabled && state.kind === "failed" && (
            <div
              role="alert"
              className="space-y-1 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-sm text-rose-200"
            >
              <p className="break-words">{state.error}</p>
              <p className="text-xs text-rose-300/80">
                {state.attempts} failed{" "}
                {state.attempts === 1 ? "attempt" : "attempts"}
                {state.nextRetryAt
                  ? ` · next retry at ${formatTime(state.nextRetryAt)}`
                  : " · no more automatic retries"}
              </p>
            </div>
          )}
          {selected.enabled && state.kind === "waiting" && (
            <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-200">
              Waiting for services: {state.missing.join(", ") || "none"}. The
              plugin starts once another plugin provides them.
            </p>
          )}
          {failedClient && (
            <div
              role="alert"
              className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-sm text-rose-200"
            >
              <p className="min-w-0 flex-1 break-words">
                The plugin’s client module failed: {failedClient}
              </p>
              <button
                type="button"
                className={secondaryButton}
                disabled={busy}
                onClick={() => void run(() => live!.retry(info.id))}
              >
                Retry UI
              </button>
            </div>
          )}
          {selected.lastError && state.kind !== "failed" && (
            <p className="break-words rounded-lg border border-zinc-800 bg-zinc-950 p-3 text-xs text-zinc-400">
              Last error ({formatTime(selected.lastError.at)},{" "}
              {selected.lastError.source}): {selected.lastError.message}
            </p>
          )}
          {opens.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {opens.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className={primaryButton}
                  disabled={busy}
                  onClick={() => {
                    if (!item.open())
                      setActionError(
                        "Enable the containing pane to open this view.",
                      );
                  }}
                >
                  {item.label}
                </button>
              ))}
            </div>
          )}
          <ReplacementCard
            plugin={selected}
            plugins={plugins}
            busy={busy}
            onOpen={openPlugin}
            onReplace={(target, by) =>
              void run(async () => {
                await api.setReplacement(target.info.id, by?.info.id ?? null);
                return by
                  ? `${by.info.name} runs instead of ${target.info.name}.`
                  : `${target.info.name} runs again.`;
              })
            }
          />
          <HomeKindsCard
            plugin={selected}
            busy={busy}
            mainHome={api.homeId === MAIN_CODEX_HOME_ID}
            onChange={(kind, enabled) =>
              void run(async () => {
                await api.setHomeEnabled(info.id, kind, enabled);
                return `${info.name} is ${enabled ? "on" : "off"} for ${HOME_KIND_LABELS[kind].toLowerCase()}.`;
              })
            }
          />
          <InstalledDependenciesCard
            plugin={selected}
            dependents={dependents}
            onOpen={(pluginId) => openPlugin(pluginId)}
            showDependencies={enablePromptFor !== info.id}
          />
          {enablePromptFor === info.id && (
            <EnablePrompt
              key={info.id}
              api={api}
              plugin={selected}
              plugins={plugins}
              busy={busy}
              progress={progress}
              onEnable={(plan) => enableWithPlan(selected, plan)}
              onCancel={() => setEnablePromptFor(null)}
              onImportFolder={() => fileInput.current?.click()}
              onImportSource={() => {
                setEnablePromptFor(null);
                setSelectedId(null);
                setSourceFormOpen(true);
              }}
            />
          )}
          {confirming && (
            <Callout
              tone="warn"
              role="alert"
              icon={
                <AlertTriangle
                  className="size-4 text-amber-400"
                  aria-hidden="true"
                />
              }
              title={
                confirming === "disable-global"
                  ? `Disable ${info.name} globally?`
                  : confirming === "disable"
                    ? `Disable ${info.name}${shared ? " in this home" : ""}?`
                    : `Uninstall ${info.name}${shared ? " from all Codex homes" : ""}?`
              }
              actions={
                <>
                  <button
                    type="button"
                    className={primaryButton}
                    disabled={busy}
                    onClick={() =>
                      confirming === "disable-global"
                        ? disableGlobal(selected)
                        : confirming === "disable"
                          ? disable(selected)
                          : uninstall(selected)
                    }
                  >
                    {confirming === "disable-global"
                      ? "Disable globally"
                      : confirming === "disable"
                        ? "Disable"
                        : "Uninstall"}
                  </button>
                  <button
                    type="button"
                    className={secondaryButton}
                    disabled={busy}
                    onClick={() => setConfirmation(null)}
                  >
                    Cancel
                  </button>
                </>
              }
            >
              {(() => {
                const affected =
                  confirming === "uninstall" ? dependents : runningDependents;
                const one = affected.length === 1;
                return `${names(affected.map((plugin) => plugin.info.name))} ${one ? "needs" : "need"} it. ${one ? "It stops" : "They stop"} until ${info.name} is ${confirming === "uninstall" ? "imported" : "enabled"} again.`;
              })()}
            </Callout>
          )}
          <div className="flex flex-wrap gap-2">
            {selected.enabled &&
              state.kind !== "blocked" &&
              state.kind !== "replaced" && (
                <button
                  type="button"
                  className={secondaryButton}
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await api.restart(info.id);
                      return `Restarted ${info.name}.`;
                    })
                  }
                >
                  <RotateCcw className="size-3.5" aria-hidden="true" />
                  Restart
                </button>
              )}
            {selected.canDisable && shared && (
              <button
                type="button"
                className={secondaryButton}
                disabled={busy || Boolean(enabledPin)}
                title={enabledPin ? `Set by ${enabledPin}` : undefined}
                onClick={() => {
                  if (!globalEnabled) enableGlobal(selected);
                  else if (runningDependents.length)
                    setConfirmation({ kind: "disable-global", id: info.id });
                  else disableGlobal(selected);
                }}
              >
                {globalEnabled ? "Disable globally" : "Enable globally"}
              </button>
            )}
            {selected.canDisable && (
              <button
                type="button"
                className={secondaryButton}
                disabled={
                  busy || enablePromptFor === info.id || Boolean(enabledPin)
                }
                title={enabledPin ? `Set by ${enabledPin}` : undefined}
                onClick={() => {
                  if (!homeEnabled) {
                    if (globalEnabled) requestEnable(selected);
                    else recordHomeEnabled(selected);
                  } else if (globalEnabled && runningDependents.length)
                    setConfirmation({ kind: "disable", id: info.id });
                  else disable(selected);
                }}
              >
                {homeEnabled ? "Disable" : "Enable"}
                {shared ? " in this home" : ""}
              </button>
            )}
            <button
              type="button"
              className={secondaryButton}
              aria-pressed={showLogs}
              onClick={() => setShowLogs((value) => !value)}
            >
              {showLogs ? "Hide logs" : "Logs"}
            </button>
            {info.source === "package" && (
              <button
                type="button"
                className={secondaryButton}
                disabled={busy}
                onClick={() => {
                  if (dependents.length)
                    setConfirmation({ kind: "uninstall", id: info.id });
                  else uninstall(selected);
                }}
              >
                {shared ? "Uninstall from all homes" : "Uninstall"}
              </button>
            )}
            {!selected.canDisable && (
              <span className="self-center text-xs text-zinc-500">
                Required by Deck
              </span>
            )}
          </div>
          {stoodInFor.length > 0 && info.source === "package" && (
            <p className="text-xs text-zinc-500">
              If it is disabled, uninstalled or fails to start,{" "}
              {names(stoodInFor.map((plugin) => plugin.info.name))} runs again.
            </p>
          )}
          {showLogs && <PluginLogs load={() => api.logs(info.id)} />}
        </div>
      );
    })();

  const listView = (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-zinc-400" role="status">
          {hasFilters && data
            ? `Showing ${matches.length} of ${plugins.length} installed`
            : `Installed (${plugins.length})`}
        </span>
        <div className="flex flex-wrap gap-2">{importButtons}</div>
      </div>
      <p className="text-xs text-zinc-400">
        A plugin is a folder with <code>plugin.json</code> and its{" "}
        <code>server.mjs</code> and <code>client.mjs</code> modules. Plugins run
        as trusted code in Codex Deck.
      </p>
      {sourceForm}
      <CompositionNotices
        composition={data?.composition}
        pageSafeMode={live?.safeMode ?? false}
      />
      <PatchFilesCard
        api={api}
        onApplied={() => {
          refresh();
          void live?.refresh().catch(() => {});
        }}
      />
      {packageErrors.map((problem) => (
        <p
          key={problem.dir}
          role="alert"
          className="break-words rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200"
        >
          {problem.id || problem.dir} could not be loaded: {problem.error}
        </p>
      ))}
      <div className="flex gap-2">
        <label className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-950 px-3 focus-within:border-cyan-500">
          <Search
            className="size-4 shrink-0 text-zinc-400"
            aria-hidden="true"
          />
          <input
            ref={searchInput}
            type="search"
            value={query}
            aria-label="Search Deck plugins"
            placeholder="Search plugins"
            onChange={(event) => setQuery(event.currentTarget.value)}
            className="min-h-9 w-full min-w-0 bg-transparent text-sm outline-none placeholder:text-zinc-500"
          />
        </label>
        <button
          type="button"
          className={`${secondaryButton} shrink-0 focus-visible:outline-2 focus-visible:outline-cyan-500 aria-expanded:bg-zinc-800`}
          aria-expanded={showFilters}
          aria-controls={filterPanelId}
          onClick={() => setShowFilters((shown) => !shown)}
        >
          <SlidersHorizontal className="size-4" aria-hidden="true" />
          {filterCount ? `Filters (${filterCount})` : "Filters"}
        </button>
      </div>
      <div id={filterPanelId} hidden={!showFilters} className={panel}>
        <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
          {pluginFilterGroups.map(({ id, label, options }) => (
            <fieldset key={id} className="min-w-0">
              <legend className="text-xs font-medium text-zinc-400">
                {label}
              </legend>
              <div className="flex flex-wrap gap-x-3">
                {options.map(({ value, label: optionLabel }) => (
                  <label
                    key={value}
                    className="flex min-h-8 cursor-pointer items-center gap-2 text-sm text-zinc-200"
                  >
                    <input
                      type="checkbox"
                      className="size-4 shrink-0 accent-cyan-500 focus-visible:outline-2 focus-visible:outline-cyan-500"
                      checked={filters[id]?.includes(value) ?? false}
                      onChange={(event) =>
                        setFilterOption(id, value, event.currentTarget.checked)
                      }
                    />
                    {optionLabel}
                  </label>
                ))}
              </div>
            </fieldset>
          ))}
        </div>
      </div>
      {hasFilters && (
        <button
          className={secondaryButton}
          type="button"
          onClick={clearSearchAndFilters}
        >
          Clear search and filters
        </button>
      )}
      {loading && !data && (
        <p className="p-2 text-sm text-zinc-400" role="status">
          Loading plugins…
        </p>
      )}
      {data && matches.length === 0 && (
        <p className="rounded-lg border border-dashed border-zinc-700 p-4 text-sm text-zinc-400">
          {plugins.length
            ? "No plugins match your search and filters."
            : "No Codex Deck plugins are installed. Import a plugin folder to add one."}
        </p>
      )}
      <ul className="grid gap-2 sm:grid-cols-2">
        {matches.map(({ plugin, badge }) => {
          const unmet = plugin.dependencies.filter(
            (state) => state.status !== "ok",
          );
          return (
            <li
              key={plugin.info.id}
              className="relative min-w-0"
              data-ai-surface=""
            >
              <button
                type="button"
                onClick={() => openPlugin(plugin.info.id)}
                className="h-full w-full rounded-lg border border-zinc-800 bg-zinc-950 p-3 text-left transition-colors hover:border-zinc-600 hover:bg-zinc-800/55 focus-visible:outline-2 focus-visible:outline-cyan-500"
              >
                <span className="flex items-start gap-3 pr-7">
                  <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-cyan-500/12 text-cyan-400">
                    <Puzzle className="size-4" aria-hidden="true" />
                  </span>
                  <span className="min-w-0">
                    <span className="block break-words text-sm font-semibold text-zinc-100">
                      {plugin.info.name}
                    </span>
                    <span className="mt-1 flex flex-wrap gap-1">
                      <span className="inline-flex rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 text-[10px] font-medium text-cyan-300">
                        {plugin.info.source === "builtin"
                          ? "Built-in"
                          : "Codex Deck"}
                      </span>
                      {plugin.info.scope === "global" && <AllHomesBadge />}
                      <StateBadge {...badge} />
                      {unmet.length > 0 && plugin.state.kind !== "blocked" && (
                        <StateBadge
                          label="Needs plugins"
                          tone="warn"
                          title={unmet
                            .map(describeDependencyProblem)
                            .join("\n")}
                        />
                      )}
                    </span>
                  </span>
                </span>
                <span className="mt-2 block break-words text-sm text-zinc-400">
                  {plugin.info.description}
                </span>
              </button>
              {assistant(plugin, "absolute top-2 right-2")}
            </li>
          );
        })}
      </ul>
    </>
  );

  const contents = (
    <div className="relative space-y-4">
      <div
        ref={top}
        aria-hidden="true"
        className="absolute h-0 w-0 scroll-mt-24"
      />
      {error && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 text-sm"
          role="alert"
        >
          <span className="text-rose-300">{error}</span>
          <button className={secondaryButton} type="button" onClick={refresh}>
            Retry
          </button>
        </div>
      )}
      {actionError && (
        <p className="break-words text-sm text-rose-300" role="alert">
          {actionError}
        </p>
      )}
      {notice && (
        <p
          className={`break-words text-sm ${notice.tone === "warn" ? "text-amber-300" : "text-emerald-300"}`}
          role="status"
        >
          {notice.text}
        </p>
      )}
      <input
        ref={(input) => {
          fileInput.current = input;
          input?.setAttribute("webkitdirectory", "");
          input?.setAttribute("directory", "");
        }}
        type="file"
        multiple
        aria-label="Plugin package folder"
        className="hidden"
        onChange={(event) => {
          const files = [...(event.currentTarget.files ?? [])];
          event.currentTarget.value = "";
          if (files.length) void readPackage(files);
        }}
      />
      {imported || selected ? (
        <div className="space-y-4">
          <button
            type="button"
            disabled={busy}
            onClick={goBack}
            className="inline-flex min-h-8 items-center gap-2 text-sm text-zinc-400 hover:text-zinc-100"
          >
            <ArrowLeft className="size-4" /> Back to plugins
          </button>
          {importedView || selectedView}
        </div>
      ) : (
        listView
      )}
    </div>
  );
  return (
    <section className="space-y-3 rounded-lg border border-cyan-500/25 bg-cyan-500/5 p-3">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-zinc-100">
            Codex Deck plugins
          </h3>
          <p className="mt-0.5 text-xs text-zinc-400">
            Plugins of this Codex home, and plugins installed for all Codex
            homes.
          </p>
        </div>
        <span className="inline-flex rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 text-[10px] font-medium text-cyan-300">
          Codex Deck
        </span>
      </header>
      <UnsavedChangesScope scope={unsaved.scope}>
        {contents}
      </UnsavedChangesScope>
      {unsaved.dialog}
    </section>
  );
}
