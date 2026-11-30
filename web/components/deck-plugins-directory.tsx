import {
  ArrowLeft,
  FileUp,
  Puzzle,
  RefreshCw,
  RotateCcw,
  Search,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  PLUGIN_MANIFEST_FILE,
  PLUGIN_MANIFEST_MAX_BYTES,
  PLUGIN_PACKAGE_IGNORED_NAMES,
  parsePluginManifest,
} from "../../api/plugins/manifest";
import type {
  PluginListResponse,
  PluginLogsResponse,
} from "../../api/plugins/http-types";
import type {
  PluginManifest,
  PluginScope,
  PluginSnapshot,
} from "../../plugin-sdk";
import { createPluginApi } from "../deck-plugins-api";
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

const PACKAGE_MAX_FILES = 256;
const PACKAGE_MAX_BYTES = 8 * 1024 * 1024;

const secondaryButton =
  "inline-flex min-h-8 items-center justify-center gap-2 rounded-md border border-zinc-700 px-3 py-1 text-sm text-zinc-200 hover:bg-zinc-800 disabled:opacity-50";
const primaryButton =
  "inline-flex min-h-8 items-center justify-center rounded-md bg-zinc-100 px-3 py-1 text-sm font-medium text-zinc-950 hover:bg-zinc-200 disabled:opacity-50";
const panel = "rounded-lg border border-zinc-800 bg-zinc-950 p-3";

interface UploadFile {
  path: string;
  contentBase64: string;
}

interface ImportedPluginPackage {
  manifest: PluginManifest;
  files: UploadFile[];
  totalBytes: number;
}

function message(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(
      ...bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length)),
    );
  }
  return btoa(binary);
}

function decodeBase64Text(value: string): string {
  const binary = atob(value);
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

function previewText(value: string): string {
  try {
    return decodeBase64Text(value);
  } catch {
    return "This file is not valid UTF-8 text.";
  }
}

function isTextPackageFile(path: string): boolean {
  return /\.(?:html?|css|[cm]?js|json|md|txt|svg)$/i.test(path);
}

async function readPluginPackage(
  files: FileList | File[] | null,
): Promise<ImportedPluginPackage> {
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
  const uploads: UploadFile[] = [];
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
  return { manifest, files: uploads, totalBytes };
}

type StateTone = "active" | "idle" | "busy" | "warn" | "error";

const TONE_CLASS: Record<StateTone, string> = {
  active: "border-emerald-500/35 bg-emerald-500/10 text-emerald-300",
  idle: "border-zinc-700 bg-zinc-800/60 text-zinc-400",
  busy: "border-cyan-500/35 bg-cyan-500/10 text-cyan-300",
  warn: "border-amber-500/40 bg-amber-500/10 text-amber-300",
  error: "border-rose-500/40 bg-rose-500/10 text-rose-300",
};

/** The badge of a plugin's server state, folding in a failed client module. */
export function pluginStateBadge(
  plugin: Pick<PluginSnapshot, "enabled" | "state">,
  clientError?: string | null,
): { label: string; tone: StateTone } {
  if (!plugin.enabled || plugin.state.kind === "disabled")
    return { label: "Disabled", tone: "idle" };
  switch (plugin.state.kind) {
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

/** Marks a plugin shared by every Codex home. */
function AllHomesBadge() {
  return (
    <span
      title="Installed for all Codex homes: one copy, settings and data shared by every home"
      className="inline-flex shrink-0 items-center rounded-full border border-violet-500/30 bg-violet-500/10 px-2 py-0.5 text-[10px] font-medium text-violet-300"
    >
      All homes
    </span>
  );
}

function StateBadge({ label, tone }: { label: string; tone: StateTone }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[10px] font-medium ${TONE_CLASS[tone]}`}
    >
      {label}
    </span>
  );
}

function formatTime(at: number): string {
  return new Date(at).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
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

interface ReviewedSource {
  id: string;
  files: Array<{ path: string; size: number; text: string | null }>;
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
    const stops = ["plugin/state-changed", "plugin/config-changed"].map(
      (type) => live.hub!.on({ pluginId: null, type, listener: refresh }),
    );
    return () => stops.forEach((stop) => stop());
  }, [live, refresh]);

  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [imported, setImported] = useState<ImportedPluginPackage | null>(null);
  const [readingFile, setReadingFile] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const [showLogs, setShowLogs] = useState(false);
  const [reviewed, setReviewed] = useState<ReviewedSource | null>(null);
  const [reviewingCode, setReviewingCode] = useState(false);
  const [reviewConfirmed, setReviewConfirmed] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  // Unsaved edits in the opened plugin's view are lost by going back.
  const unsaved = useUnsavedChangesGuard();

  const plugins = data?.plugins ?? [];
  const packageErrors = data?.packageErrors ?? [];
  const existing = imported
    ? plugins.find((plugin) => plugin.info.id === imported.manifest.id)
    : undefined;
  const selected = imported
    ? null
    : (plugins.find((plugin) => plugin.info.id === selectedId) ?? null);
  const sameVersion =
    imported && existing?.info.version === imported.manifest.version;
  const term = query.trim().toLowerCase();
  const matches = plugins.filter((plugin) =>
    [plugin.info.name, plugin.info.description, plugin.info.id].some((value) =>
      value?.toLowerCase().includes(term),
    ),
  );
  const clientError = (pluginId: string) =>
    clients.find(
      (client) => client.id === pluginId && client.status === "error",
    )?.error ?? null;

  const run = async (change: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    setActionError("");
    setNotice("");
    try {
      await change();
      if (done) setNotice(done);
    } catch (reason) {
      setActionError(message(reason));
    } finally {
      refresh();
      void live?.refresh().catch(() => {});
      setBusy(false);
    }
  };

  const readPackage = async (files: FileList | File[] | null) => {
    setReadingFile(true);
    setActionError("");
    setNotice("");
    try {
      const pluginPackage = await readPluginPackage(files);
      setSelectedId(null);
      setReviewConfirmed(false);
      setImported(pluginPackage);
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

  const reviewCode = async (pluginId: string) => {
    if (reviewed?.id === pluginId) {
      setReviewed(null);
      return;
    }
    setReviewingCode(true);
    setActionError("");
    try {
      const source = await api.source(pluginId);
      const files = await Promise.all(
        source.files.map(async (file) => ({
          ...file,
          text: isTextPackageFile(file.path)
            ? await api.sourceFile(pluginId, file.path).then(
                (result) => result.text,
                () => null,
              )
            : null,
        })),
      );
      setReviewed({ id: pluginId, files });
    } catch (reason) {
      setActionError(message(reason));
    } finally {
      setReviewingCode(false);
    }
  };

  const install = (scope: PluginScope) => {
    if (!imported) return;
    const id = imported.manifest.id;
    void run(
      async () => {
        await api.install({ files: imported.files, scope });
        setQuery("");
        setImported(null);
        setSelectedId(id);
      },
      `Installed ${imported.manifest.name} ${scope === "global" ? "for all Codex homes" : "for this Codex home"}.`,
    );
  };

  const goBack = () =>
    unsaved.requestLeave(() => {
      setImported(null);
      setSelectedId(null);
      setReviewConfirmed(false);
      setShowLogs(false);
      setActionError("");
      setNotice("");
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

  const importedView = imported && (
    <div className="space-y-4">
      <div>
        <h3 className="break-words text-lg font-semibold text-zinc-100">
          {imported.manifest.name}
        </h3>
        <p className="mt-0.5 break-words text-xs text-zinc-400">
          {[
            imported.manifest.author,
            `v${imported.manifest.version}`,
            "Package",
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
        <p className="mt-2 break-words text-sm text-zinc-300">
          {imported.manifest.description}
        </p>
      </div>
      <div className={`${panel} space-y-1 text-xs text-zinc-400`}>
        <p>
          Modules:{" "}
          <code>
            {[
              imported.manifest.server && `server: ${imported.manifest.server}`,
              imported.manifest.client && `client: ${imported.manifest.client}`,
            ]
              .filter(Boolean)
              .join(", ")}
          </code>
        </p>
        <p>
          {imported.files.length} files ·{" "}
          {Math.ceil(imported.totalBytes / 1024)} KiB
        </p>
      </div>
      <p
        role="note"
        className="rounded-lg border border-amber-400/40 bg-amber-400/10 p-3 text-sm text-amber-200"
      >
        Plugins run as trusted code in Codex Deck. A server module runs inside
        the Codex Deck process with your daemon’s filesystem and network access;
        a client module runs in this page with access to your sessions. Install
        only plugins you trust, after reviewing their files.
      </p>
      <details open className={panel}>
        <summary className="cursor-pointer text-sm text-zinc-300">
          Review package files ({imported.files.length})
        </summary>
        <ul className="mt-3 space-y-3">
          {imported.files.map((file) => (
            <li key={file.path} className="min-w-0">
              <p className="break-all text-xs font-medium text-zinc-300">
                {file.path}
              </p>
              {isTextPackageFile(file.path) && (
                <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded bg-zinc-900 p-2 text-xs text-zinc-400">
                  {previewText(file.contentBase64)}
                </pre>
              )}
            </li>
          ))}
        </ul>
      </details>
      <label className="flex items-start gap-2 text-sm text-zinc-300">
        <input
          type="checkbox"
          checked={reviewConfirmed}
          onChange={(event) => setReviewConfirmed(event.currentTarget.checked)}
          className="mt-0.5 accent-cyan-500"
        />
        <span>I reviewed the package source and trust this plugin.</span>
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
        </p>
        <div className="flex flex-wrap gap-2">
          {(["global", "home"] as const).map((scope) => {
            // An installed plugin is replaced where it is installed.
            const preferred = existing
              ? existing.info.scope === scope
              : scope === "global";
            return (
              <button
                key={scope}
                type="button"
                className={preferred ? primaryButton : secondaryButton}
                disabled={busy || !data || !!sameVersion || !reviewConfirmed}
                onClick={() => install(scope)}
              >
                {scope === "global"
                  ? "Import for all Codex homes"
                  : "Import for this Codex home"}
              </button>
            );
          })}
        </div>
        <p className="text-xs text-zinc-400">
          For all Codex homes, one copy runs in every home with shared settings
          and data, and each home can disable it. An id already used by a plugin
          of the other kind cannot be imported.
        </p>
      </div>
    </div>
  );

  const selectedView =
    selected &&
    (() => {
      const { info, state } = selected;
      const shared = info.scope === "global";
      const failedClient = clientError(info.id);
      const badge = pluginStateBadge(selected, failedClient);
      const opens = selected.enabled ? opensFor(info.id) : [];
      return (
        <div className="space-y-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="min-w-0 break-words text-lg font-semibold text-zinc-100">
                {info.name}
              </h3>
              <StateBadge {...badge} />
              {shared && <AllHomesBadge />}
            </div>
            <p className="mt-0.5 break-words text-xs text-zinc-400">
              {[
                `v${info.version}`,
                info.source === "builtin" ? "Built-in" : "Package",
                shared ? "All Codex homes" : null,
                info.id,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            <p className="mt-2 break-words text-sm text-zinc-300">
              {info.description}
            </p>
          </div>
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
          <div className="flex flex-wrap gap-2">
            {selected.enabled && (
              <button
                type="button"
                className={secondaryButton}
                disabled={busy}
                onClick={() =>
                  void run(
                    () => api.restart(info.id),
                    `Restarted ${info.name}.`,
                  )
                }
              >
                <RotateCcw className="size-3.5" aria-hidden="true" />
                Restart
              </button>
            )}
            {selected.canDisable && (
              <button
                type="button"
                className={secondaryButton}
                disabled={busy}
                onClick={() =>
                  void run(() => api.setEnabled(info.id, !selected.enabled))
                }
              >
                {selected.enabled ? "Disable" : "Enable"}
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
                disabled={busy || reviewingCode}
                onClick={() => void reviewCode(info.id)}
              >
                {reviewingCode
                  ? "Loading code…"
                  : reviewed?.id === info.id
                    ? "Hide code"
                    : "Review plugin code"}
              </button>
            )}
            {info.source === "package" && (
              <button
                type="button"
                className={secondaryButton}
                disabled={busy}
                onClick={() =>
                  void run(
                    async () => {
                      await api.uninstall(info.id);
                      setSelectedId(null);
                    },
                    `Uninstalled ${info.name}${shared ? " from all Codex homes" : ""}.`,
                  )
                }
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
          {showLogs && <PluginLogs load={() => api.logs(info.id)} />}
          {reviewed?.id === info.id && (
            <details open className={panel}>
              <summary className="cursor-pointer text-sm text-zinc-300">
                Plugin code
              </summary>
              <div className="mt-2 max-h-72 space-y-3 overflow-auto text-xs text-zinc-400">
                {reviewed.files.map((file) => (
                  <div key={file.path}>
                    <strong className="break-all text-zinc-300">
                      {file.path}
                    </strong>
                    {file.text === null ? (
                      <span className="ml-2 italic">
                        binary file · {file.size} bytes
                      </span>
                    ) : (
                      <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded bg-zinc-900 p-2 text-xs text-zinc-400">
                        {file.text}
                      </pre>
                    )}
                  </div>
                ))}
              </div>
            </details>
          )}
        </div>
      );
    })();

  const listView = (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-zinc-400">
          Installed ({plugins.length})
        </span>
        <button
          type="button"
          className={secondaryButton}
          disabled={readingFile}
          onClick={() => fileInput.current?.click()}
        >
          <FileUp className="size-4" />
          {readingFile ? "Reading package…" : "Import plugin folder"}
        </button>
      </div>
      <p className="text-xs text-zinc-400">
        A plugin is a folder with <code>plugin.json</code> and its{" "}
        <code>server.mjs</code> and <code>client.mjs</code> modules. Plugins run
        as trusted code in Codex Deck.
      </p>
      {packageErrors.map((problem) => (
        <p
          key={problem.dir}
          role="alert"
          className="break-words rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200"
        >
          {problem.id || problem.dir} could not be loaded: {problem.error}
        </p>
      ))}
      <label className="flex items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-950 px-3 focus-within:border-cyan-500">
        <Search className="size-4 shrink-0 text-zinc-400" />
        <input
          type="search"
          value={query}
          aria-label="Search Deck plugins"
          placeholder="Search plugins"
          onChange={(event) => setQuery(event.currentTarget.value)}
          className="min-h-9 w-full min-w-0 bg-transparent text-sm outline-none placeholder:text-zinc-500"
        />
      </label>
      {loading && !data && (
        <p className="p-2 text-sm text-zinc-400" role="status">
          Loading plugins…
        </p>
      )}
      {data && matches.length === 0 && (
        <p className="rounded-lg border border-dashed border-zinc-700 p-4 text-sm text-zinc-400">
          {term
            ? "No plugins match your search."
            : "No Codex Deck plugins are installed. Import a plugin folder to add one."}
        </p>
      )}
      <ul className="grid gap-2 sm:grid-cols-2">
        {matches.map((plugin) => {
          const badge = pluginStateBadge(plugin, clientError(plugin.info.id));
          return (
            <li key={plugin.info.id} className="min-w-0">
              <button
                type="button"
                onClick={() => {
                  setActionError("");
                  setNotice("");
                  setShowLogs(false);
                  setSelectedId(plugin.info.id);
                }}
                className="h-full w-full rounded-lg border border-zinc-800 bg-zinc-950 p-3 text-left transition-colors hover:border-zinc-600 hover:bg-zinc-800/55 focus-visible:outline-2 focus-visible:outline-cyan-500"
              >
                <span className="flex items-start gap-3">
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
                    </span>
                  </span>
                </span>
                <span className="mt-2 block break-words text-sm text-zinc-400">
                  {plugin.info.description}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );

  const contents = (
    <div className="space-y-4">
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
        <p className="break-words text-sm text-emerald-300" role="status">
          {notice}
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
