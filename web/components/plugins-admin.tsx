import { useCallback, useEffect, useRef, useState } from "react";
import type {
  CodexPluginDetailView,
  CodexPluginView,
} from "../../api/codex-plugins";
import {
  addCodexMarketplace,
  getCodexPlugins,
  installCodexPlugin,
  readCodexPlugin,
  removeCodexMarketplace,
  setCodexPluginEnabled,
  uninstallCodexPlugin,
  upgradeCodexMarketplaces,
} from "../extensions-api";
import { useNativeSnapshot } from "../hooks/use-native-snapshot";
import { AppLink } from "./apps-admin";
import DeckPluginsDirectory from "./deck-plugins-directory";

const button =
  "min-h-9 rounded border border-zinc-700 px-3 py-1.5 disabled:opacity-50";
const primary =
  "min-h-9 rounded bg-cyan-600 px-3 py-1.5 text-white disabled:opacity-50";
const field = "min-h-9 min-w-0 rounded border border-zinc-700 bg-zinc-950 px-2";

type Pending =
  | { kind: "install"; plugin: CodexPluginView }
  | { kind: "uninstall"; plugin: CodexPluginView }
  | { kind: "removeMarketplace"; name: string; displayName: string }
  | { kind: "addMarketplace"; source: string; refName: string };
interface AuthFlow {
  pluginName: string;
  apps: CodexPluginDetailView["apps"];
  index: number;
}

const target = (plugin: CodexPluginView) => ({
  pluginId: plugin.id,
  marketplaceName: plugin.marketplaceName,
});

export default function PluginsAdmin({
  homeId,
  cwd,
  threadId,
}: {
  homeId: string;
  cwd: string | null;
  threadId: string | null;
}) {
  const [tab, setTab] = useState("all");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState({ term: "", catalog: false });
  const [page, setPage] = useState(1);
  const forceRefetch = useRef(false);
  const resultsStart = useRef<HTMLFormElement | null>(null);
  const load = useCallback(() => {
    // Only an explicit Refresh should refetch the upstream catalog.
    const force = forceRefetch.current;
    forceRefetch.current = false;
    return getCodexPlugins(cwd, force, {
      page,
      installed: tab === "installed",
      marketplace: ["all", "installed", "add"].includes(tab) ? undefined : tab,
      search: query.term,
      searchCatalog: query.catalog,
    });
  }, [cwd, tab, page, query]);
  const { data, loading, error, refresh } = useNativeSnapshot(
    "plugins",
    null,
    load,
  );
  const [pending, setPending] = useState<Pending | null>(null);
  const [details, setDetails] = useState<CodexPluginDetailView | null>(null);
  const [authFlow, setAuthFlow] = useState<AuthFlow | null>(null);
  const [busy, setBusy] = useState("");
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const [marketplaceSource, setMarketplaceSource] = useState("");
  const [marketplaceRef, setMarketplaceRef] = useState("");
  const pendingChangeRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const term = search.trim();
    if (term === query.term) return;
    const timeout = setTimeout(() => {
      setPage(1);
      setQuery({ term, catalog: false });
    }, 200);
    return () => clearTimeout(timeout);
  }, [search, query.term]);

  useEffect(() => {
    if (!pending) return;
    const frame = requestAnimationFrame(() =>
      pendingChangeRef.current?.scrollIntoView({
        block: "center",
        behavior: "smooth",
      }),
    );
    return () => cancelAnimationFrame(frame);
  }, [pending]);

  const act = async (label: string, work: () => Promise<void>) => {
    setBusy(label);
    setActionError("");
    setNotice("");
    try {
      await work();
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : String(reason));
      refresh();
    } finally {
      setBusy("");
    }
  };

  const marketplaces = data?.marketplaces ?? [];
  const visible = marketplaces.flatMap((marketplace) => marketplace.plugins);
  const info = data?.page;
  const total = info?.total ?? visible.length;
  const installedCount =
    info?.installed ?? visible.filter((plugin) => plugin.installed).length;
  const selectedMarketplace = marketplaces.find((entry) => entry.name === tab);
  const marketplaceLabel = (name: string) =>
    marketplaces.find((entry) => entry.name === name)?.displayName ?? name;

  const selectTab = (name: string) => {
    setTab(name);
    setPage(1);
    setDetails(null);
  };
  const goToPage = (number: number) => {
    setDetails(null);
    setPage(number);
    resultsStart.current?.scrollIntoView({ block: "start" });
  };
  const pager = info && info.matched > info.size && (
    <nav
      aria-label="Codex plugin pages"
      className="flex flex-wrap items-center justify-between gap-2"
    >
      <button
        type="button"
        className={button}
        disabled={loading || info.number <= 1}
        onClick={() => goToPage(info.number - 1)}
      >
        Previous
      </button>
      <span className="text-xs tabular-nums text-zinc-400">
        {((info.number - 1) * info.size + 1).toLocaleString()}–
        {Math.min(info.number * info.size, info.matched).toLocaleString()} of{" "}
        {info.matched.toLocaleString()}
      </span>
      <button
        type="button"
        className={button}
        disabled={loading || info.number * info.size >= info.matched}
        onClick={() => goToPage(info.number + 1)}
      >
        Next
      </button>
    </nav>
  );

  const confirm = () => {
    if (!pending) return;
    if (pending.kind === "install") {
      const plugin = pending.plugin;
      void act(`Installing ${plugin.displayName}…`, async () => {
        const result = await installCodexPlugin(cwd, target(plugin));
        refresh();
        setPending(null);
        if (result.appsNeedingAuth.length)
          setAuthFlow({
            pluginName: plugin.displayName,
            apps: result.appsNeedingAuth,
            index: 0,
          });
        else setNotice(`Installed ${plugin.displayName}.`);
      });
    } else if (pending.kind === "uninstall") {
      const plugin = pending.plugin;
      void act(`Uninstalling ${plugin.displayName}…`, async () => {
        await uninstallCodexPlugin(cwd, target(plugin));
        refresh();
        setPending(null);
        setDetails(null);
        setNotice(`Uninstalled ${plugin.displayName}.`);
      });
    } else if (pending.kind === "removeMarketplace") {
      const { name, displayName } = pending;
      void act(`Removing ${displayName}…`, async () => {
        await removeCodexMarketplace(cwd, name);
        setPending(null);
        selectTab("all");
        setNotice(`Removed ${displayName} marketplace.`);
      });
    } else {
      const { source, refName } = pending;
      void act("Adding marketplace…", async () => {
        const result = await addCodexMarketplace(cwd, source, refName || null);
        setPending(null);
        setMarketplaceSource("");
        setMarketplaceRef("");
        selectTab(result.marketplaceName);
        setNotice(
          result.alreadyAdded
            ? `${result.marketplaceName} marketplace was already added.`
            : `Added ${result.marketplaceName} marketplace.`,
        );
      });
    }
  };

  return (
    <div className="space-y-3 text-sm">
      <DeckPluginsDirectory
        key={homeId}
        homeId={homeId}
        cwd={cwd}
        threadId={threadId}
      />
      {data?.enabled && (
        <p className="text-zinc-400">
          {installedCount.toLocaleString()} of {total.toLocaleString()} Codex
          plugins installed.
        </p>
      )}
      {(error || actionError) && (
        <p role="alert" className="break-words text-red-400">
          {actionError || error}
        </p>
      )}
      {error && !data && (
        <button
          type="button"
          className={button}
          onClick={refresh}
          disabled={loading}
        >
          Retry
        </button>
      )}
      {busy && (
        <p role="status" className="text-zinc-400">
          {busy}
        </p>
      )}
      {notice && (
        <p role="status" className="text-emerald-300">
          {notice}
        </p>
      )}
      {loading && !data && <p role="status">Loading available plugins…</p>}
      {data && !data.enabled && (
        <p className="text-amber-300">{data.disabledReason}</p>
      )}

      {authFlow && authFlow.apps[authFlow.index] && (
        <section className="space-y-2 rounded-lg border border-cyan-500/30 bg-cyan-500/10 p-3">
          <p className="font-semibold">
            App setup {authFlow.index + 1}/{authFlow.apps.length}:{" "}
            {authFlow.apps[authFlow.index].name}
          </p>
          <p className="text-xs text-zinc-400">
            {authFlow.pluginName} needs this app. Install it on ChatGPT, then
            continue.
          </p>
          <div className="flex flex-wrap gap-2">
            <AppLink
              app={{ ...authFlow.apps[authFlow.index], isAccessible: false }}
            />
            <button
              type="button"
              className={button}
              onClick={() => {
                if (authFlow.index + 1 < authFlow.apps.length) {
                  setAuthFlow({ ...authFlow, index: authFlow.index + 1 });
                  return;
                }
                setNotice(
                  `Completed app setup flow for ${authFlow.pluginName} plugin.`,
                );
                setAuthFlow(null);
              }}
            >
              I&apos;ve installed it
            </button>
            <button
              type="button"
              className={button}
              onClick={() => {
                setNotice(
                  `Skipped remaining app setup for ${authFlow.pluginName} plugin. The plugin may not be usable until required apps are installed.`,
                );
                setAuthFlow(null);
              }}
            >
              Skip remaining app setup
            </button>
          </div>
        </section>
      )}

      {pending && (
        <div
          ref={pendingChangeRef}
          role="alertdialog"
          aria-label="Confirm plugin change"
          className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3"
        >
          <p className="font-semibold">
            {pending.kind === "install"
              ? `Install ${pending.plugin.displayName}?`
              : pending.kind === "uninstall"
                ? `Uninstall ${pending.plugin.displayName}?`
                : pending.kind === "removeMarketplace"
                  ? `Remove ${pending.displayName} marketplace?`
                  : `Add marketplace from ${pending.source}?`}
          </p>
          <p className="break-words text-zinc-300">
            {pending.kind === "install"
              ? `From ${marketplaceLabel(pending.plugin.marketplaceName)} · ${pending.plugin.sourceSummary}. Installed plugins can add skills, apps, MCP servers, and hooks for every Codex client on this machine.`
              : pending.kind === "uninstall"
                ? "Remove this plugin now for every Codex client on this machine."
                : pending.kind === "removeMarketplace"
                  ? "This removes the configured marketplace from Codex."
                  : `Codex downloads the marketplace${pending.refName ? ` at ${pending.refName}` : ""} and adds it to your config.`}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={Boolean(busy)}
              className="min-h-9 rounded bg-amber-600 px-3 py-1.5 text-white disabled:opacity-50"
              onClick={confirm}
            >
              {pending.kind === "install"
                ? "Install plugin"
                : pending.kind === "uninstall"
                  ? "Uninstall plugin"
                  : pending.kind === "removeMarketplace"
                    ? "Remove marketplace"
                    : "Add marketplace"}
            </button>
            <button
              type="button"
              className={button}
              onClick={() => setPending(null)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {data?.enabled && (
        <>
          <div
            role="tablist"
            aria-label="Plugin marketplaces"
            className="flex flex-wrap gap-1"
          >
            {[
              { id: "all", label: "All plugins" },
              { id: "installed", label: `Installed (${installedCount})` },
              ...marketplaces.map((entry) => ({
                id: entry.name,
                label: entry.displayName,
              })),
              { id: "add", label: "Add marketplace" },
            ].map((entry) => (
              <button
                key={entry.id}
                type="button"
                role="tab"
                aria-selected={tab === entry.id}
                onClick={() => selectTab(entry.id)}
                className={`min-h-9 rounded px-3 py-1.5 ${
                  tab === entry.id
                    ? "bg-zinc-700 text-zinc-100"
                    : "border border-zinc-700 text-zinc-300"
                }`}
              >
                {entry.label}
              </button>
            ))}
          </div>

          {tab === "add" ? (
            <form
              className="space-y-2 rounded-lg border border-zinc-700 p-3"
              onSubmit={(event) => {
                event.preventDefault();
                if (marketplaceSource.trim())
                  setPending({
                    kind: "addMarketplace",
                    source: marketplaceSource.trim(),
                    refName: marketplaceRef.trim(),
                  });
              }}
            >
              <label className="block space-y-1">
                <span className="text-xs text-zinc-400">
                  Marketplace source (Git URL, owner/repo, or local path)
                </span>
                <input
                  value={marketplaceSource}
                  spellCheck={false}
                  onChange={(event) => setMarketplaceSource(event.target.value)}
                  className={`${field} w-full`}
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs text-zinc-400">
                  Git ref (optional)
                </span>
                <input
                  value={marketplaceRef}
                  spellCheck={false}
                  onChange={(event) => setMarketplaceRef(event.target.value)}
                  className={`${field} w-full`}
                />
              </label>
              <button
                type="submit"
                disabled={Boolean(busy) || !marketplaceSource.trim()}
                className={primary}
              >
                Review marketplace
              </button>
            </form>
          ) : (
            <>
              <form
                ref={resultsStart}
                className="flex flex-wrap gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  setActionError("");
                  const term = search.trim();
                  setPage(1);
                  setQuery({ term, catalog: Boolean(term) });
                }}
              >
                <input
                  type="search"
                  value={search}
                  aria-label="Search plugins"
                  placeholder="Type to search plugins"
                  onChange={(event) => setSearch(event.target.value)}
                  className={`${field} w-full sm:w-auto sm:flex-1`}
                />
                <button
                  type="submit"
                  disabled={Boolean(busy) || !search.trim()}
                  className={`${button} grow sm:grow-0`}
                >
                  Search catalog
                </button>
                <button
                  type="button"
                  disabled={loading}
                  className={`${button} grow sm:grow-0`}
                  onClick={() => {
                    setActionError("");
                    forceRefetch.current = true;
                    refresh();
                  }}
                >
                  Refresh
                </button>
              </form>
              {selectedMarketplace && (
                <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400">
                  {selectedMarketplace.path && (
                    <span className="min-w-0 break-all">
                      {selectedMarketplace.path}
                    </span>
                  )}
                  {selectedMarketplace.upgradable && (
                    <button
                      type="button"
                      disabled={Boolean(busy)}
                      className={button}
                      onClick={() =>
                        void act(
                          `Upgrading ${selectedMarketplace.displayName} marketplace…`,
                          async () => {
                            const result = await upgradeCodexMarketplaces(
                              cwd,
                              selectedMarketplace.name,
                            );
                            refresh();
                            setNotice(
                              result.errors.length
                                ? result.errors
                                    .map(
                                      (entry) =>
                                        `${entry.marketplaceName}: ${entry.message}`,
                                    )
                                    .join("; ")
                                : `Upgraded ${selectedMarketplace.displayName} marketplace.`,
                            );
                          },
                        )
                      }
                    >
                      Upgrade marketplace
                    </button>
                  )}
                  {selectedMarketplace.removable && (
                    <button
                      type="button"
                      disabled={Boolean(busy)}
                      className={button}
                      onClick={() =>
                        setPending({
                          kind: "removeMarketplace",
                          name: selectedMarketplace.name,
                          displayName: selectedMarketplace.displayName,
                        })
                      }
                    >
                      Remove marketplace
                    </button>
                  )}
                </div>
              )}
              {data.loadErrors.map((entry) => (
                <p
                  key={entry.marketplacePath}
                  className="break-words text-xs text-amber-300"
                >
                  {entry.marketplacePath}: {entry.message}
                </p>
              ))}
              {loading && (
                <p role="status" className="text-zinc-400">
                  Loading plugins…
                </p>
              )}
              {!loading && !visible.length && (
                <p className="text-zinc-400">
                  {total
                    ? "No plugins match this view."
                    : "No plugins are available in the discovered marketplaces."}
                </p>
              )}
              {pager}
              <ul
                aria-label="Codex plugins"
                aria-busy={loading}
                className="space-y-2"
              >
                {visible.map((plugin) => (
                  <li
                    key={`${plugin.marketplaceName}:${plugin.id}`}
                    className="min-w-0 space-y-2 rounded-lg border border-zinc-700 bg-zinc-950/40 p-3"
                  >
                    <div className="min-w-0">
                      <p className="break-words font-semibold">
                        {plugin.displayName}
                        <span className="ml-2 inline-flex rounded-full border border-violet-500/30 bg-violet-500/10 px-2 py-0.5 text-[10px] font-medium text-violet-300">
                          Codex
                        </span>
                        {plugin.featured && (
                          <span className="ml-2 text-xs text-cyan-300">
                            Featured
                          </span>
                        )}
                      </p>
                      <p className="break-words text-xs text-zinc-400">
                        {plugin.statusLabel} ·{" "}
                        {marketplaceLabel(plugin.marketplaceName)}
                        {plugin.developer ? ` · ${plugin.developer}` : ""}
                      </p>
                      {plugin.description && (
                        <p className="mt-1 line-clamp-3 break-words text-zinc-300">
                          {plugin.description}
                        </p>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={Boolean(busy)}
                        className={button}
                        onClick={() =>
                          details?.plugin.id === plugin.id
                            ? setDetails(null)
                            : void act(
                                `Loading details for ${plugin.displayName}…`,
                                async () =>
                                  setDetails(
                                    await readCodexPlugin(cwd, target(plugin)),
                                  ),
                              )
                        }
                      >
                        {details?.plugin.id === plugin.id
                          ? "Hide details"
                          : "Details"}
                      </button>
                      {plugin.canInstall && (
                        <button
                          type="button"
                          disabled={Boolean(busy)}
                          className={primary}
                          onClick={() =>
                            setPending({ kind: "install", plugin })
                          }
                        >
                          Install
                        </button>
                      )}
                      {plugin.canToggle && (
                        <button
                          type="button"
                          disabled={Boolean(busy)}
                          className={button}
                          onClick={() =>
                            void act("Saving…", async () => {
                              await setCodexPluginEnabled(
                                cwd,
                                target(plugin),
                                !plugin.enabled,
                              );
                              refresh();
                            })
                          }
                        >
                          {plugin.enabled ? "Disable" : "Enable"}
                        </button>
                      )}
                      {plugin.canUninstall && (
                        <button
                          type="button"
                          disabled={Boolean(busy)}
                          className={button}
                          onClick={() =>
                            setPending({ kind: "uninstall", plugin })
                          }
                        >
                          Uninstall
                        </button>
                      )}
                      {!plugin.installed && plugin.installBlockedReason && (
                        <span className="self-center text-xs text-zinc-500">
                          {plugin.installBlockedReason}
                        </span>
                      )}
                      {plugin.installed &&
                        !plugin.canUninstall &&
                        plugin.uninstallBlockedReason && (
                          <span className="self-center text-xs text-zinc-500">
                            {plugin.uninstallBlockedReason}
                          </span>
                        )}
                    </div>
                    {details?.plugin.id === plugin.id && (
                      <div className="space-y-1 border-t border-zinc-700/60 pt-2 text-xs text-zinc-300">
                        {details.description && (
                          <p className="whitespace-pre-wrap break-words">
                            {details.description}
                          </p>
                        )}
                        <p className="break-all text-zinc-400">
                          Source: {plugin.sourceSummary}
                        </p>
                        {plugin.authPolicy && (
                          <p className="text-zinc-400">
                            Auth:{" "}
                            {plugin.authPolicy === "ON_INSTALL"
                              ? "on install"
                              : "on use"}
                          </p>
                        )}
                        {details.skills.length > 0 && (
                          <p>Skills: {details.skills.join(", ")}</p>
                        )}
                        {details.mcpServers.length > 0 && (
                          <p>MCP servers: {details.mcpServers.join(", ")}</p>
                        )}
                        {details.hooks.length > 0 && (
                          <p>Hooks: {details.hooks.join(", ")}</p>
                        )}
                        {details.apps.length > 0 && (
                          <div className="space-y-1">
                            <p>Apps:</p>
                            {details.apps.map((app) => (
                              <div
                                key={app.id}
                                className="flex flex-wrap items-center gap-2"
                              >
                                <span>{app.name}</span>
                                <AppLink
                                  app={{ ...app, isAccessible: false }}
                                />
                              </div>
                            ))}
                          </div>
                        )}
                        <p className="flex flex-wrap gap-3">
                          {[
                            ["Website", details.websiteUrl],
                            ["Privacy policy", details.privacyPolicyUrl],
                            ["Terms of service", details.termsOfServiceUrl],
                          ].map(([label, url]) =>
                            url ? (
                              <a
                                key={label}
                                href={url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-cyan-300 underline"
                              >
                                {label}
                              </a>
                            ) : null,
                          )}
                        </p>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
              {pager}
            </>
          )}
        </>
      )}
    </div>
  );
}
