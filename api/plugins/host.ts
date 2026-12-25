import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Hono } from "hono";
import type { CodexDeckProxyConfig } from "../config";
import {
  describeDependencyProblem,
  evaluateDependencies,
  type DependencyCandidate,
} from "./dependencies";
import {
  PROTECTED_PLUGINS,
  composePlugins,
  mergeConfig,
  type CompositionProblem,
  type PluginComposition,
  type UiPatch,
} from "./composition";
import { PluginPatchStore, type PluginPatchFile } from "./patches";
import { PluginError, pluginErrorBody, pluginErrorStatus } from "./errors";
import { PluginEventBus } from "./events";
import { createProxyFetch, type PluginFetch } from "./fetch";
import { PackageLoader, type PackageRecord } from "./loader";
import { RunnerLock } from "./lock";
import { PluginLogs } from "./logs";
import { pluginHomes } from "./manifest";
import {
  PLUGIN_SWITCHABLE_HOMES,
  PluginRegistry,
  type PluginRegistryEntry,
} from "./registry";
import { createPluginSecrets } from "./secrets";
import { ServiceRegistry } from "./services";
import { createPluginStorage } from "./storage";
import type {
  Disposer,
  Json,
  PluginContext,
  PluginDefinition,
  PluginDependencyState,
  PluginHomeInfo,
  PluginHomeKind,
  PluginInfo,
  PluginManifest,
  PluginPackageOrigin,
  PluginScope,
  PluginSnapshot,
  PluginState,
} from "./types";
import { PluginUiStore } from "./ui";

/** A plugin shipped with Codex Deck. `definition` is null for client-only built-ins. */
export interface BuiltinPlugin {
  manifest: PluginManifest;
  definition: PluginDefinition<any> | null;
  canDisable: boolean;
  defaultEnabled: boolean;
  hasClient: boolean;
  /** Test harnesses run a plugin under package rules; defaults to "builtin". */
  source?: "builtin" | "package";
  /**
   * `global`: one shared configuration, storage and `dataDir` for every Codex
   * home (under the global directory). Defaults to "home".
   */
  scope?: PluginScope;
  /** The built-in this one was split out of (see `BuiltinPluginMeta`). */
  splitFrom?: string;
}

/** Plugins shared by every Codex home. */
export interface PluginHostGlobalOptions {
  /** `<main home>/codex-deck/global` */
  deckDir: string;
  /**
   * The global runner lock, contested only by processes of the main home.
   * `false` (the default) skips it: the host holds `globalLease` only when
   * `runner` is true.
   */
  runnerLock?: { port?: number | null } | false;
  runner?: boolean;
}

export interface PluginHostTiming {
  activationMs?: number;
  disposeMs?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
  maxAttempts?: number;
  registryPollMs?: number;
}

export interface PluginHostOptions {
  home: PluginHomeInfo;
  /** `<home>/codex-deck` */
  deckDir: string;
  builtins: BuiltinPlugin[];
  /**
   * Plugins shared by every Codex home: packages in `<global>/plugins` and
   * built-ins whose scope is "global". Without it every plugin is the home's.
   */
  global?: PluginHostGlobalOptions;
  /** Load package plugins from `<deckDir>/plugins` (default true). */
  packages?: boolean;
  /** Watch package files and poll the registry (default true). */
  watch?: boolean;
  /**
   * Per-home runner lock. `false` skips the lock: the host is the runner unless
   * `runner` is false (useful for tests and passive hosts).
   */
  runnerLock?: { port?: number | null } | false;
  runner?: boolean;
  proxy?: () => CodexDeckProxyConfig | undefined;
  /**
   * Run only the built-ins, as shipped: no packages, patch files or
   * replacements. For getting back in after a customization went wrong.
   */
  safeMode?: boolean;
  bus?: PluginEventBus;
  logs?: PluginLogs;
  now?: () => number;
  timing?: PluginHostTiming;
}

interface Entry {
  id: string;
  manifest: PluginManifest;
  source: "builtin" | "package";
  scope: PluginScope;
  hash: string;
  definition: PluginDefinition<any> | null;
  loadError: string | null;
  canDisable: boolean;
  defaultEnabled: boolean;
  /** The built-in this one was split out of. */
  splitFrom: string | null;
  hasClient: boolean;
  clientRev: string | null;
  record: PackageRecord | null;
}

interface Unit {
  key: string;
  pluginId: string;
  entry: Entry;
  definition: PluginDefinition<any>;
  inject: { required: string[]; optional: string[] };
  provides: string[];
  parent: Unit | null;
  children: Set<Unit>;
  state: PluginState;
  attempts: number;
  retryAt: number | null;
  /** Activation generation; registrations from an older generation are rejected. */
  generation: number;
  bound: Map<string, symbol | null>;
  abort: AbortController | null;
  disposers: Disposer[];
  routes: Hono | null;
  activatedOrder: number;
  config: unknown;
  hash: string;
  /** The plugins it was started in place of. */
  replaces: readonly string[];
}

const HOST_ID = "codex-deck.host";
const GLOBAL_CONFLICT =
  "A plugin installed for all Codex homes already uses this id.";

function normalizeInject(definition: PluginDefinition<any>) {
  const inject = definition.inject;
  if (!inject) return { required: [], optional: [] };
  if (Array.isArray(inject)) return { required: [...inject], optional: [] };
  const value = inject as {
    required?: readonly string[];
    optional?: readonly string[];
  };
  return {
    required: [...(value.required ?? [])],
    optional: [...(value.optional ?? [])],
  };
}

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/**
 * Runs every plugin of one Codex home in this process, including the global
 * plugins the home has not disabled. Activation follows `inject`: a plugin
 * starts once its required services exist and restarts when a provider it
 * uses changes; dependents always stop before providers.
 */
export class PluginHost {
  readonly bus: PluginEventBus;
  readonly logs: PluginLogs;
  readonly services: ServiceRegistry;
  readonly ui: PluginUiStore;
  /** The home's registry: per-home enablement of every plugin, configuration of its own. */
  readonly registry: PluginRegistry;
  readonly loader: PackageLoader;
  /** Configuration and global enablement of global plugins (null without global plugins). */
  readonly globalRegistry: PluginRegistry | null;
  readonly globalLoader: PackageLoader | null;
  readonly bootId = randomUUID();
  private entries = new Map<string, Entry>();
  /**
   * For each plugin, the enabled, unblocked plugins whose session toggle also
   * turns its toggle on (`dependencies[].toggle`). Rebuilt on reconcile.
   */
  private toggleFollowers: ReadonlyMap<string, readonly string[]> = new Map();
  private units = new Map<string, Unit>();
  private pending: Promise<void> = Promise.resolve();
  private scheduled = false;
  private stopped = false;
  private started = false;
  private activationCounter = 0;
  private childCounter = 0;
  private lock: RunnerLock | null = null;
  private leaseDispose: Disposer | null = null;
  private globalLock: RunnerLock | null = null;
  private globalLeaseDispose: Disposer | null = null;
  private timers = new Set<NodeJS.Timeout>();
  private cleanup: Disposer[] = [];
  private fetcher: (signal?: AbortSignal) => PluginFetch;
  private now: () => number;
  private timing: Required<PluginHostTiming>;
  private packageErrors: Array<{ id: string; dir: string; error: string }> = [];
  /** Enabled plugins that cannot run because of their dependencies. */
  private blocked = new Set<string>();
  /** Patch files, lowest layer first. */
  readonly patches: readonly PluginPatchStore[];
  /** Replaced plugin -> the plugin running instead, as last reconciled. */
  private replaced: ReadonlyMap<string, string> = new Map();
  /** What browsers were last told about the composition. */
  private compositionKey: string | null = null;
  /** Whether each plugin without a server half was enabled at the last reconcile. */
  private clientOnlyEnabled = new Map<string, boolean>();
  /** Global plugins' last observed `globalEnabled:homeEnabled` pair for client refreshes. */
  private globalChoices = new Map<string, string>();
  /** Kinds of home each plugin is turned off for (the registry's, cached). */
  private disabledHomes = new Map<string, PluginHomeKind[]>();

  constructor(private options: PluginHostOptions) {
    this.now = options.now ?? Date.now;
    this.timing = {
      activationMs: 10_000,
      disposeMs: 5_000,
      retryBaseMs: 1_000,
      retryMaxMs: 300_000,
      maxAttempts: 5,
      registryPollMs: 5_000,
      ...options.timing,
    };
    this.logs = options.logs ?? new PluginLogs({ now: this.now });
    this.bus =
      options.bus ??
      new PluginEventBus({
        now: this.now,
        onListenerError: ({ pluginId, name, mode, error }) =>
          this.logs.add(
            pluginId,
            "error",
            `${mode} ${name}`,
            message(error),
            error,
          ),
      });
    this.services = new ServiceRegistry(
      ({ pluginId, service, method, error }) =>
        this.logs.add(
          pluginId,
          "error",
          `service ${service}.${method}`,
          message(error),
          error,
        ),
    );
    this.ui = new PluginUiStore(
      (id) => this.dataRootOf(id),
      this.bus,
      () => this.toggleFollowers,
    );
    this.registry = new PluginRegistry(
      join(options.deckDir, "plugin-registry.json"),
    );
    this.loader = new PackageLoader({
      pluginsDir: join(options.deckDir, "plugins"),
      cacheDir: join(options.deckDir, "plugin-cache"),
    });
    const global = options.global;
    this.globalRegistry = global
      ? new PluginRegistry(join(global.deckDir, "plugin-registry.json"))
      : null;
    this.patches = [
      ...(global ? [new PluginPatchStore("global", global.deckDir)] : []),
      new PluginPatchStore("home", options.deckDir),
    ];
    this.globalLoader = global
      ? new PackageLoader({
          pluginsDir: join(global.deckDir, "plugins"),
          cacheDir: join(global.deckDir, "plugin-cache"),
        })
      : null;
    this.fetcher = createProxyFetch(options.proxy ?? (() => undefined));
  }

  get home(): PluginHomeInfo {
    return this.options.home;
  }

  /** `<home>/codex-deck/plugin-data` */
  get dataRoot(): string {
    return join(this.options.deckDir, "plugin-data");
  }

  /** `<main home>/codex-deck/global`, or null without global plugins. */
  get globalDeckDir(): string | null {
    return this.options.global?.deckDir ?? null;
  }

  /** The directory holding `plugins/`, `plugin-data/`… of a scope. */
  deckDirOf(scope: PluginScope): string {
    return scope === "global" && this.options.global
      ? this.options.global.deckDir
      : this.options.deckDir;
  }

  /** The scope of a known plugin (an unknown id reads as "home"). */
  scopeOf(id: string): PluginScope {
    return this.entries.get(id)?.scope ?? "home";
  }

  /** Plugins whose session toggle also turns this plugin's on. */
  followersOf(id: string): readonly string[] {
    return this.toggleFollowers.get(id) ?? [];
  }

  /** `plugin-data` of the plugin's scope. */
  dataRootOf(id: string): string {
    return join(this.deckDirOf(this.scopeOf(id)), "plugin-data");
  }

  /** The registry holding the plugin's configuration. */
  configRegistryOf(id: string): PluginRegistry {
    return this.scopeOf(id) === "global" && this.globalRegistry
      ? this.globalRegistry
      : this.registry;
  }

  loaderOf(id: string): PackageLoader {
    return this.scopeOf(id) === "global" && this.globalLoader
      ? this.globalLoader
      : this.loader;
  }

  get safeMode(): boolean {
    return this.options.safeMode === true;
  }

  private get loadsPackages(): boolean {
    return this.options.packages !== false && !this.safeMode;
  }

  /** The plugins this one runs instead of. */
  private replacesOf(id: string): string[] {
    return [...this.replaced]
      .flatMap(([target, by]) => (by === id ? [target] : []))
      .sort();
  }

  /**
   * The plugin whose server half runs for `id`. A client-only replacement
   * keeps the original's server half (and, in browsers, the reverse).
   */
  private serverOf(id: string, replaced = this.replaced): string {
    const by = replaced.get(id);
    return by && this.entries.get(by)?.definition ? by : id;
  }

  get isRunner(): boolean {
    return this.leaseDispose !== null;
  }

  /** Whether this process runs the work of every home (`globalLease`). */
  get isGlobalRunner(): boolean {
    return this.globalLeaseDispose !== null;
  }

  /* ---------------------------------------------------------------- */
  /* Lifecycle                                                        */
  /* ---------------------------------------------------------------- */

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    await mkdir(this.options.deckDir, { recursive: true });
    this.cleanup.push(this.services.subscribe(() => this.schedule()));
    this.cleanup.push(this.registry.subscribe(() => this.schedule()));
    if (this.globalRegistry)
      this.cleanup.push(this.globalRegistry.subscribe(() => this.schedule()));
    if (this.options.runnerLock === false)
      this.setRunner(this.options.runner !== false);
    else {
      this.lock = new RunnerLock({
        file: join(this.options.deckDir, "runner.lock"),
        port: this.options.runnerLock?.port ?? null,
        bootId: this.bootId,
        now: this.now,
        onChange: (holder) => this.setRunner(holder),
      });
      this.lock.start();
    }
    const global = this.options.global;
    if (global) {
      await mkdir(global.deckDir, { recursive: true });
      if (global.runnerLock) {
        this.globalLock = new RunnerLock({
          file: join(global.deckDir, "runner.lock"),
          port: global.runnerLock.port ?? null,
          bootId: this.bootId,
          now: this.now,
          onChange: (holder) => this.setGlobalRunner(holder),
        });
        this.globalLock.start();
      } else if (global.runner) this.setGlobalRunner(true);
    }
    await this.serialize(() => this.refreshEntries());
    if (this.options.watch !== false) {
      if (this.loadsPackages)
        for (const loader of [this.loader, this.globalLoader])
          if (loader)
            this.cleanup.push(
              loader.watch((ids) => {
                void this.serialize(() => this.refreshEntries(ids)).catch(
                  () => {},
                );
              }),
            );
      const poll = setInterval(
        () => this.schedule(),
        this.timing.registryPollMs,
      );
      poll.unref?.();
      this.cleanup.push(() => clearInterval(poll));
    }
    await this.reconcile();
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    for (const dispose of this.cleanup.splice(0).reverse())
      await Promise.resolve()
        .then(dispose)
        .catch(() => {});
    await this.serialize(async () => {
      const units = [...this.units.values()]
        .filter((unit) => unit.state.kind === "active")
        .sort((left, right) => right.activatedOrder - left.activatedOrder);
      for (const unit of units)
        await this.disposeUnit(unit, { kind: "disabled" });
    }).catch(() => {});
    this.leaseDispose?.();
    this.leaseDispose = null;
    this.globalLeaseDispose?.();
    this.globalLeaseDispose = null;
    await Promise.all([this.lock?.stop(), this.globalLock?.stop()]);
    this.bus.dispose();
  }

  /** Re-run activation; calls are serialized and coalesced. */
  reconcile(): Promise<void> {
    return this.serialize(() => this.reconcileNow());
  }

  private schedule(): void {
    if (this.scheduled || this.stopped || !this.started) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      void this.reconcile().catch(() => {});
    });
  }

  private serialize(work: () => Promise<void>): Promise<void> {
    const next = this.pending
      .catch(() => {})
      .then(() => {
        if (this.stopped && work !== undefined) return work();
        return work();
      });
    this.pending = next.catch(() => {});
    return next;
  }

  private setRunner(holder: boolean): void {
    if (holder && !this.leaseDispose && !this.stopped) {
      this.leaseDispose = this.services.register(HOST_ID, "lease", {
        bootId: this.bootId,
        since: this.now(),
        pid: process.pid,
      });
    } else if (!holder && this.leaseDispose) {
      this.leaseDispose();
      this.leaseDispose = null;
    }
    this.bus.publish(
      "runner/changed",
      { holder, pid: holder ? process.pid : null },
      { client: true },
    );
  }

  private setGlobalRunner(holder: boolean): void {
    if (holder && !this.globalLeaseDispose && !this.stopped) {
      this.globalLeaseDispose = this.services.register(HOST_ID, "globalLease", {
        bootId: this.bootId,
        since: this.now(),
        pid: process.pid,
      });
    } else if (!holder && this.globalLeaseDispose) {
      this.globalLeaseDispose();
      this.globalLeaseDispose = null;
    }
  }

  /* ---------------------------------------------------------------- */
  /* Entries                                                          */
  /* ---------------------------------------------------------------- */

  private async refreshEntries(changed?: string[]): Promise<void> {
    if (!this.entries.size || !changed)
      for (const builtin of this.options.builtins) {
        const id = builtin.manifest.id;
        if (this.entries.has(id)) continue;
        this.entries.set(id, {
          id,
          manifest: builtin.manifest,
          source: builtin.source ?? "builtin",
          scope:
            builtin.scope === "global" && this.options.global
              ? "global"
              : "home",
          hash: "builtin",
          definition: builtin.definition,
          loadError: null,
          canDisable: builtin.canDisable,
          defaultEnabled: builtin.defaultEnabled,
          splitFrom: builtin.splitFrom ?? null,
          hasClient: builtin.hasClient,
          clientRev: builtin.hasClient
            ? `builtin:${builtin.manifest.version}`
            : null,
          record: null,
        });
      }
    if (!changed) await this.adoptSplitBuiltins();
    if (this.loadsPackages) await this.refreshPackages();
    await this.reconcileNow();
  }

  private async refreshPackages(): Promise<void> {
    const [home, global] = await Promise.all([
      this.loader.scan(),
      this.globalLoader?.scan() ?? { records: [], errors: [] },
    ]);
    this.packageErrors = [...global.errors, ...home.errors];
    const found: Array<{ record: PackageRecord; scope: PluginScope }> = [];
    const globalIds = new Set<string>();
    for (const record of global.records) {
      globalIds.add(record.id);
      found.push({ record, scope: "global" });
    }
    for (const record of home.records) {
      // One id, one plugin: the copy shared by every home wins.
      if (globalIds.has(record.id))
        this.packageErrors.push({
          id: record.id,
          dir: record.dir,
          error: GLOBAL_CONFLICT,
        });
      else found.push({ record, scope: "home" });
    }
    const seen = new Set<string>();
    // One UUID, one plugin: built-ins first, then global, then home packages.
    const uuidOwners = new Map<string, string>();
    for (const entry of this.entries.values())
      if (entry.source === "builtin" && entry.manifest.uuid)
        uuidOwners.set(entry.manifest.uuid, entry.id);
    for (const { record, scope } of found) {
      const owner = uuidOwners.get(record.manifest.uuid);
      if (owner !== undefined && owner !== record.id) {
        this.packageErrors.push({
          id: record.id,
          dir: record.dir,
          error: `The plugin ${owner} already uses the UUID ${record.manifest.uuid}.`,
        });
        continue;
      }
      uuidOwners.set(record.manifest.uuid, record.id);
      seen.add(record.id);
      if (this.entries.get(record.id)?.source === "builtin") {
        this.packageErrors.push({
          id: record.id,
          dir: record.dir,
          error: "A built-in plugin already uses this id.",
        });
        continue;
      }
      const current = this.entries.get(record.id);
      if (
        current &&
        current.hash === record.hash &&
        current.scope === scope &&
        current.record?.dir === record.dir
      )
        continue;
      const loader =
        scope === "global" && this.globalLoader
          ? this.globalLoader
          : this.loader;
      let definition: PluginDefinition<any> | null = null;
      let loadError: string | null = null;
      try {
        definition = (await loader.load(record)).definition;
      } catch (error) {
        loadError = message(error);
        this.logs.add(record.id, "error", "load", loadError, error);
      }
      this.entries.set(record.id, {
        id: record.id,
        manifest: record.manifest,
        source: "package",
        scope,
        hash: record.hash,
        definition,
        loadError,
        canDisable: true,
        defaultEnabled: true,
        splitFrom: null,
        hasClient: !!record.manifest.client,
        clientRev: record.clientRev,
        record,
      });
      const unit = this.units.get(record.id);
      if (unit) {
        unit.attempts = 0;
        unit.retryAt = null;
        // A package that moved between scopes restarts with its new data.
        if (current && current.scope !== scope) unit.hash = "";
      }
      this.bus.publish(
        "plugin/state-changed",
        { pluginId: record.id, state: "activating" },
        { client: true },
      );
    }
    for (const entry of [...this.entries.values()])
      if (entry.source === "package" && !seen.has(entry.id)) {
        this.entries.delete(entry.id);
        this.bus.publish(
          "plugin/state-changed",
          { pluginId: entry.id, state: "disabled" },
          { client: true },
        );
      }
  }

  /**
   * A built-in split out of another starts disabled where the user had
   * disabled that one. Written once, so it never follows later changes.
   */
  private async adoptSplitBuiltins(): Promise<void> {
    try {
      const stored = await this.registry.read();
      const off = [...this.entries.values()].flatMap((entry) =>
        entry.splitFrom &&
        !stored[entry.id] &&
        stored[entry.splitFrom]?.enabled === false
          ? [entry.id]
          : [],
      );
      if (off.length) await this.registry.setEnabledMany(off, false);
    } catch (error) {
      this.logs.add(HOST_ID, "error", "registry", message(error), error);
    }
  }

  /**
   * What runs in this home: the registries' choices (global enablement AND
   * home enablement for global plugins) with the patch files on top.
   * `enableHome` / `enableGlobal` preview plugins as if the respective
   * registry had them enabled.
   */
  private async compose(
    options: {
      enableHome?: Iterable<string>;
      enableGlobal?: Iterable<string>;
    } = {},
  ): Promise<{
    composition: PluginComposition;
    stored: Record<string, PluginRegistryEntry>;
    globalStored: Record<string, PluginRegistryEntry>;
    globalEnabled: Map<string, boolean>;
    homeEnabled: Map<string, boolean>;
  }> {
    let stored: Record<string, PluginRegistryEntry> = {};
    let globalStored: Record<string, PluginRegistryEntry> = {};
    try {
      stored = await this.registry.read();
    } catch (error) {
      this.logs.add(HOST_ID, "error", "registry", message(error), error);
    }
    if (this.globalRegistry) {
      try {
        globalStored = await this.globalRegistry.read();
      } catch (error) {
        this.logs.add(HOST_ID, "error", "registry", message(error), error);
      }
    }
    this.disabledHomes = new Map(
      Object.entries(stored).flatMap(([id, entry]) =>
        entry.disabledHomes ? [[id, entry.disabledHomes]] : [],
      ),
    );
    const forcedHome = new Set(options.enableHome);
    const forcedGlobal = new Set(options.enableGlobal);
    const globalEnabled = new Map<string, boolean>();
    const homeEnabled = new Map<string, boolean>();
    const layers = this.safeMode
      ? []
      : await Promise.all(this.patches.map((patch) => patch.layer()));
    const composition = composePlugins(
      [...this.entries.values()].map((entry) => {
        const isGlobal = entry.scope === "global";
        const homeOn =
          !entry.canDisable ||
          forcedHome.has(entry.id) ||
          (stored[entry.id]?.enabled ?? entry.defaultEnabled);
        const globalOn =
          !isGlobal ||
          !entry.canDisable ||
          forcedGlobal.has(entry.id) ||
          (globalStored[entry.id]?.enabled ?? true);
        homeEnabled.set(entry.id, homeOn);
        if (isGlobal) globalEnabled.set(entry.id, globalOn);
        return {
          id: entry.id,
          uuid: entry.manifest.uuid,
          name: entry.manifest.name,
          version: entry.manifest.version,
          scope: entry.scope,
          source: entry.source,
          dependencies: entry.manifest.dependencies ?? [],
          canDisable: entry.canDisable,
          enabled: isGlobal ? globalOn && homeOn : homeOn,
          ...(isGlobal ? { globalEnabled: globalOn } : {}),
          replacedBy: this.safeMode ? null : stored[entry.id]?.replacedBy,
          broken: this.brokenReason(entry),
        };
      }),
      layers,
    );
    for (const { file, error } of layers)
      if (error)
        composition.problems.unshift({
          pluginId: HOST_ID,
          message: `${file} is not used as it is now: ${error}`,
        });
    return { composition, stored, globalStored, globalEnabled, homeEnabled };
  }

  /** Why a plugin cannot stand in for another right now, if it cannot. */
  private brokenReason(entry: Entry): string | null {
    if (entry.loadError) return entry.loadError;
    const state = this.units.get(entry.id)?.state;
    return state?.kind === "failed" && state.nextRetryAt === null
      ? state.error
      : null;
  }

  /** Browsers refetch when a patch or replacement changes what they show. */
  private announceComposition(composition: PluginComposition): void {
    const key = JSON.stringify([
      composition.ui,
      [...composition.replaced],
      [...composition.pins],
      composition.problems,
    ]);
    const before = this.compositionKey;
    this.compositionKey = key;
    if (before === null || before === key) return;
    for (const problem of composition.problems)
      this.logs.add(problem.pluginId, "warn", "composition", problem.message);
    this.bus.publish("plugin/composition-changed", {}, { client: true });
  }

  /** Which enabled, unblocked plugins follow each plugin's session toggle. */
  private followersIndex(
    enabled: Map<string, boolean>,
    blocked: Set<string>,
  ): Map<string, string[]> {
    const index = new Map<string, string[]>();
    for (const follower of this.entries.values()) {
      if (!enabled.get(follower.id) || blocked.has(follower.id)) continue;
      for (const dependency of follower.manifest.dependencies ?? []) {
        if (dependency.toggle !== true) continue;
        const target = this.uuidOwner(dependency.uuid);
        if (!target || target === follower.id) continue;
        index.set(target, [...(index.get(target) ?? []), follower.id].sort());
      }
    }
    return index;
  }

  /** Browsers refetch on state changes, also for plugins without a unit. */
  private updateBlocked(blocked: Set<string>): void {
    const changed = [
      ...[...blocked].filter((id) => !this.blocked.has(id)),
      ...[...this.blocked].filter((id) => !blocked.has(id)),
    ];
    this.blocked = blocked;
    for (const id of changed) {
      const entry = this.entries.get(id);
      this.bus.publish(
        "plugin/state-changed",
        {
          pluginId: id,
          state: blocked.has(id)
            ? "blocked"
            : entry?.definition
              ? "waiting"
              : "active",
        },
        { client: true },
      );
    }
  }

  /**
   * Plugins without a server half have no unit to report their state, so
   * browsers learn here that one was turned on or off (by any tab or
   * process) and load or unload its client module.
   */
  private announceClientOnly(
    enabled: Map<string, boolean>,
    blocked: ReadonlySet<string>,
  ): void {
    for (const entry of this.entries.values()) {
      if (entry.definition) continue;
      const now = enabled.get(entry.id) ?? false;
      const before = this.clientOnlyEnabled.get(entry.id);
      this.clientOnlyEnabled.set(entry.id, now);
      if (before === undefined || before === now) continue;
      this.bus.publish(
        "plugin/state-changed",
        {
          pluginId: entry.id,
          state: !now
            ? "disabled"
            : blocked.has(entry.id)
              ? "blocked"
              : "active",
        },
        { client: true },
      );
    }
  }

  /**
   * Broadcast when a global plugin's global or recorded per-home enablement
   * changes, even if its effective state in this home remained disabled.
   */
  private announceGlobalChoices(
    globalEnabled: ReadonlyMap<string, boolean>,
    homeEnabled: ReadonlyMap<string, boolean>,
    enabled: ReadonlyMap<string, boolean>,
    blocked: ReadonlySet<string>,
  ): void {
    const live = new Set<string>();
    for (const entry of this.entries.values()) {
      if (entry.scope !== "global") continue;
      live.add(entry.id);
      const next = `${globalEnabled.get(entry.id) ?? true}:${homeEnabled.get(entry.id) ?? entry.defaultEnabled}`;
      const before = this.globalChoices.get(entry.id);
      this.globalChoices.set(entry.id, next);
      if (before === undefined || before === next) continue;
      const isEnabled = enabled.get(entry.id) ?? false;
      this.bus.publish(
        "plugin/state-changed",
        {
          pluginId: entry.id,
          state: !isEnabled
            ? "disabled"
            : blocked.has(entry.id)
              ? "blocked"
              : (this.units.get(entry.id)?.state.kind ?? "active"),
        },
        { client: true },
      );
    }
    for (const id of this.globalChoices.keys())
      if (!live.has(id)) this.globalChoices.delete(id);
  }

  /* ---------------------------------------------------------------- */
  /* Reconcile                                                        */
  /* ---------------------------------------------------------------- */

  private desiredUnits(
    enabled: Map<string, boolean>,
    blocked: ReadonlySet<string>,
    replaced: ReadonlyMap<string, string>,
  ): Set<string> {
    const desired = new Set<string>();
    for (const entry of this.entries.values())
      if (
        enabled.get(entry.id) &&
        !blocked.has(entry.id) &&
        this.serverOf(entry.id, replaced) === entry.id &&
        entry.definition &&
        !entry.loadError
      )
        desired.add(entry.id);
    for (const unit of this.units.values())
      if (unit.parent && unit.parent.state.kind === "active")
        desired.add(unit.key);
    return desired;
  }

  /** Each plugin's stored configuration and origin, from the registry of its scope. */
  private configMap(
    patches: ReadonlyMap<string, Json[]>,
    home: Record<string, PluginRegistryEntry>,
    global: Record<string, PluginRegistryEntry>,
  ): Record<string, { config?: Json; origin?: PluginPackageOrigin }> {
    type Stored = Record<
      string,
      { config?: Json; origin?: PluginPackageOrigin }
    >;
    const result: Stored = {};
    for (const entry of this.entries.values()) {
      const stored = entry.scope === "global" ? global : home;
      if (stored[entry.id]) result[entry.id] = stored[entry.id];
      for (const patch of patches.get(entry.id) ?? [])
        result[entry.id] = {
          ...result[entry.id],
          config: mergeConfig(result[entry.id]?.config, patch),
        };
    }
    return result;
  }

  private async reconcileNow(): Promise<void> {
    if (this.stopped) return;
    const { composition, stored, globalStored, globalEnabled, homeEnabled } =
      await this.compose();
    const { enabled, blocked, replaced } = composition;
    const configs = this.configMap(composition.config, stored, globalStored);
    this.replaced = replaced;
    this.announceComposition(composition);
    this.updateBlocked(blocked);
    this.toggleFollowers = this.followersIndex(enabled, blocked);
    this.announceClientOnly(enabled, blocked);
    this.announceGlobalChoices(globalEnabled, homeEnabled, enabled, blocked);
    for (let round = 0; round < 32; round++) {
      const desired = this.desiredUnits(enabled, blocked, replaced);
      // 1. Stop units that should not run as they are.
      const stale = new Set<Unit>();
      for (const unit of this.units.values()) {
        if (unit.state.kind !== "active") continue;
        const entry = this.entries.get(unit.pluginId);
        const changedConfig =
          !unit.parent &&
          JSON.stringify(configs[unit.pluginId]?.config ?? null) !==
            JSON.stringify(unit.config ?? null);
        if (
          !desired.has(unit.key) ||
          !entry ||
          entry.hash !== unit.hash ||
          changedConfig ||
          (!unit.parent &&
            this.replacesOf(unit.key).join() !== unit.replaces.join()) ||
          [...unit.inject.required, ...unit.inject.optional].some(
            (name) =>
              (this.services.tokenOf(name) ?? null) !==
              (unit.bound.get(name) ?? null),
          )
        )
          stale.add(unit);
      }
      if (stale.size) {
        for (const unit of this.withDependents(stale).sort(
          (left, right) => right.activatedOrder - left.activatedOrder,
        ))
          await this.disposeUnit(
            unit,
            desired.has(unit.key)
              ? { kind: "waiting", missing: [] }
              : { kind: "disabled" },
          );
        for (const unit of [...this.units.values()])
          if (unit.parent && !desired.has(unit.key))
            this.units.delete(unit.key);
        continue;
      }
      // 2. Activate units whose required services exist.
      let progressed = false;
      for (const key of desired) {
        const unit = this.unitFor(key, configs);
        if (!unit || unit.state.kind === "active") continue;
        if (
          unit.state.kind === "failed" &&
          (unit.retryAt === null || this.now() < unit.retryAt)
        )
          continue;
        const missing = unit.inject.required.filter(
          (name) => !this.services.has(name),
        );
        if (missing.length) {
          if (
            unit.state.kind !== "waiting" ||
            unit.state.missing.join() !== missing.join()
          )
            this.setState(unit, { kind: "waiting", missing });
          continue;
        }
        await this.activate(unit);
        progressed = true;
        break;
      }
      // 3. Units no longer desired become disabled.
      for (const unit of this.units.values())
        if (
          !desired.has(unit.key) &&
          unit.state.kind !== "disabled" &&
          unit.state.kind !== "active"
        ) {
          this.clearRetry(unit);
          this.setState(unit, { kind: "disabled" });
        }
      if (!progressed) return;
    }
    this.logs.add(
      HOST_ID,
      "warn",
      "reconcile",
      "Plugin activation did not settle.",
    );
  }

  /** The units in `seed` plus every active unit that (transitively) injects their services. */
  private withDependents(seed: Set<Unit>): Unit[] {
    const result = new Set(seed);
    let grew = true;
    while (grew) {
      grew = false;
      const provided = new Set<string>();
      for (const unit of result)
        for (const name of unit.provides) provided.add(name);
      for (const unit of this.units.values()) {
        if (result.has(unit) || unit.state.kind !== "active") continue;
        const parentGone = unit.parent && result.has(unit.parent);
        const uses = [...unit.inject.required, ...unit.inject.optional].some(
          (name) => provided.has(name),
        );
        if (parentGone || uses) {
          result.add(unit);
          grew = true;
        }
      }
    }
    return [...result];
  }

  private unitFor(
    key: string,
    configs: Record<string, { config?: Json }>,
  ): Unit | null {
    const existing = this.units.get(key);
    if (existing) {
      if (!existing.parent) {
        const entry = this.entries.get(key);
        if (entry?.definition && entry.hash !== existing.hash) {
          existing.entry = entry;
          existing.definition = entry.definition;
          existing.inject = normalizeInject(entry.definition);
          existing.provides = [...(entry.definition.provides ?? [])];
          existing.hash = entry.hash;
          existing.attempts = 0;
          existing.retryAt = null;
        }
        existing.config = configs[key]?.config ?? null;
      }
      return existing;
    }
    const entry = this.entries.get(key);
    if (!entry?.definition) return null;
    const unit: Unit = {
      key,
      pluginId: key,
      entry,
      definition: entry.definition,
      inject: normalizeInject(entry.definition),
      provides: [...(entry.definition.provides ?? [])],
      parent: null,
      children: new Set(),
      state: { kind: "waiting", missing: [] },
      attempts: 0,
      retryAt: null,
      generation: 0,
      bound: new Map(),
      abort: null,
      disposers: [],
      routes: null,
      activatedOrder: 0,
      config: configs[key]?.config ?? null,
      hash: entry.hash,
      replaces: [],
    };
    this.units.set(key, unit);
    return unit;
  }

  private setState(unit: Unit, state: PluginState): void {
    unit.state = state;
    if (!unit.parent)
      this.bus.publish(
        "plugin/state-changed",
        { pluginId: unit.pluginId, state: state.kind },
        { client: true },
      );
  }

  private clearRetry(unit: Unit) {
    unit.retryAt = null;
  }

  /* ---------------------------------------------------------------- */
  /* Activation and disposal                                          */
  /* ---------------------------------------------------------------- */

  private async activate(unit: Unit): Promise<void> {
    const generation = ++unit.generation;
    unit.replaces = unit.parent
      ? unit.parent.replaces
      : this.replacesOf(unit.key);
    unit.abort = new AbortController();
    unit.disposers = [];
    unit.routes = null;
    unit.bound = new Map(
      [...unit.inject.required, ...unit.inject.optional].map((name) => [
        name,
        this.services.tokenOf(name),
      ]),
    );
    this.setState(unit, { kind: "activating" });
    try {
      const config = unit.definition.config
        ? unit.definition.config.parse(unit.config ?? undefined)
        : (unit.config ?? undefined);
      const ctx = await this.createContext(unit, generation, config);
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new PluginError(
                "timeout",
                `apply() did not finish within ${this.timing.activationMs} ms.`,
              ),
            ),
          this.timing.activationMs,
        );
      });
      try {
        await Promise.race([
          Promise.resolve().then(() => unit.definition.apply(ctx, config)),
          timeout,
        ]);
      } finally {
        clearTimeout(timer);
      }
      if (generation !== unit.generation) return;
      unit.attempts = 0;
      unit.retryAt = null;
      unit.activatedOrder = ++this.activationCounter;
      this.setState(unit, { kind: "active", since: this.now() });
      this.logs.add(unit.pluginId, "info", "host", `${unit.key} active.`);
    } catch (error) {
      this.logs.add(unit.pluginId, "error", "apply", message(error), error);
      await this.disposeUnit(unit, null);
      this.fail(unit, message(error));
    }
  }

  private fail(unit: Unit, error: string): void {
    unit.attempts += 1;
    const exhausted = unit.attempts >= this.timing.maxAttempts;
    const delay = Math.min(
      this.timing.retryBaseMs * 2 ** (unit.attempts - 1),
      this.timing.retryMaxMs,
    );
    unit.retryAt = exhausted ? null : this.now() + delay;
    this.setState(unit, {
      kind: "failed",
      error,
      attempts: unit.attempts,
      nextRetryAt: unit.retryAt,
    });
    // A replacement that gave up hands its place back.
    if (exhausted) this.schedule();
    else {
      const timer = setTimeout(() => {
        this.timers.delete(timer);
        this.schedule();
      }, delay);
      timer.unref?.();
      this.timers.add(timer);
    }
  }

  /** Stop a unit: children first, then its registrations in reverse order. */
  private async disposeUnit(
    unit: Unit,
    next: PluginState | null,
  ): Promise<void> {
    for (const child of [...unit.children].reverse())
      if (child.state.kind === "active" || child.state.kind === "activating")
        await this.disposeUnit(child, { kind: "disabled" });
    unit.generation++;
    if (unit.state.kind === "active")
      this.setState(unit, { kind: "disposing" });
    unit.abort?.abort(new PluginError("canceled", "Plugin stopped."));
    const disposers = unit.disposers.splice(0).reverse();
    const deadline = this.now() + this.timing.disposeMs;
    for (const dispose of disposers) {
      const remaining = Math.max(0, deadline - this.now());
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          Promise.resolve().then(dispose),
          new Promise((resolve) => {
            timer = setTimeout(resolve, remaining);
          }),
        ]);
      } catch (error) {
        this.logs.add(unit.pluginId, "warn", "dispose", message(error), error);
      } finally {
        clearTimeout(timer);
      }
    }
    unit.routes = null;
    unit.abort = null;
    if (next) this.setState(unit, next);
  }

  /* ---------------------------------------------------------------- */
  /* Context                                                          */
  /* ---------------------------------------------------------------- */

  private async createContext(
    unit: Unit,
    generation: number,
    config: unknown,
  ): Promise<PluginContext> {
    const owner = unit.pluginId;
    const entry = unit.entry;
    const signal = unit.abort!.signal;
    const live = () => generation === unit.generation && !signal.aborted;
    const track = (dispose: Disposer): Disposer => {
      if (!live()) {
        void Promise.resolve()
          .then(dispose)
          .catch(() => {});
        throw new PluginError("canceled", "The plugin is no longer active.");
      }
      let done = false;
      const once: Disposer = async () => {
        if (done) return;
        done = true;
        const index = unit.disposers.indexOf(once);
        if (index >= 0) unit.disposers.splice(index, 1);
        await dispose();
      };
      unit.disposers.push(once);
      return once;
    };
    const guard = (source: string, fn: () => unknown) =>
      Promise.resolve()
        .then(fn)
        .catch((error) => {
          if (!live()) return;
          this.logs.add(owner, "error", source, message(error), error);
        });
    const injected = new Set([
      ...unit.inject.required,
      ...unit.inject.optional,
    ]);
    const caller = { kind: "plugin" as const, pluginId: owner };
    const dataRoot = join(this.deckDirOf(entry.scope), "plugin-data");
    const dataDir = join(dataRoot, owner, "files");
    await mkdir(dataDir, { recursive: true, mode: 0o700 });
    const info: PluginInfo = {
      id: owner,
      uuid: entry.manifest.uuid,
      name: entry.manifest.name,
      version: entry.manifest.version,
      description: entry.manifest.description,
      source: entry.source,
      scope: entry.scope,
      hash: entry.hash,
      replaces: unit.replaces,
    };
    let routes: Hono | null = null;
    const ctx: PluginContext = {
      plugin: info,
      home: this.options.home,
      config,
      signal,
      dataDir,
      logger: this.logs.logger(owner),
      effect: async (setup) => {
        if (!live())
          throw new PluginError("canceled", "The plugin is no longer active.");
        const dispose = await setup();
        if (typeof dispose === "function") track(dispose);
      },
      setTimeout: (fn, ms) => {
        const timer = setTimeout(() => void guard("timer", fn), ms);
        timer.unref?.();
        return track(() => clearTimeout(timer));
      },
      setInterval: (fn, ms) => {
        let running = false;
        const timer = setInterval(() => {
          if (running) return;
          running = true;
          void guard("interval", fn).finally(() => {
            running = false;
          });
        }, ms);
        timer.unref?.();
        return track(() => clearInterval(timer));
      },
      on: (
        name: string,
        listener: (payload: any, meta: any) => unknown,
        options?: { threadId?: string },
      ) => track(this.bus.subscribe(owner, name, listener as never, options)),
      transform: (name, listener, options) =>
        track(
          this.bus.registerTransform(owner, name, listener as never, options),
        ),
      veto: (name, listener, options) =>
        track(this.bus.registerVeto(owner, name, listener as never, options)),
      emit: (name, payload, options) => {
        if (![owner, ...unit.replaces].some((id) => name.startsWith(`${id}/`)))
          throw new PluginError(
            "invalid-input",
            `Plugin events must be named "${owner}/<name>".`,
          );
        if (!live()) return;
        this.bus.publish(name, payload, {
          threadId: options?.threadId ?? null,
          client: options?.client ?? false,
        });
      },
      events: {
        recent: (options) => this.bus.recent({ ...options, forPlugin: owner }),
      },
      provide: (name, impl, options) => {
        if (!unit.provides.includes(name))
          throw new PluginError(
            "invalid-input",
            `${owner} must list "${name}" in provides before providing it.`,
          );
        if (
          entry.source === "package" &&
          name !== owner &&
          !name.startsWith(`${owner}.`) &&
          !unit.replaces.some((id) =>
            this.entries.get(id)?.definition?.provides?.includes(name),
          )
        )
          throw new PluginError(
            "invalid-input",
            `Package services must be named "${owner}" or "${owner}.<name>", or be a service of a plugin it replaces.`,
          );
        if (!live())
          throw new PluginError("canceled", "The plugin is no longer active.");
        return track(this.services.register(owner, name, impl, options));
      },
      get: ((name: string) => {
        if (!injected.has(name))
          throw new PluginError(
            "invalid-input",
            `${unit.key} must inject "${name}" before using it.`,
          );
        return this.services.resolve(name, caller);
      }) as PluginContext["get"],
      use: ((name: string) => {
        const service = ctx.get(name);
        if (!service)
          throw new PluginError(
            "service-unavailable",
            `Service ${name} is not available.`,
          );
        return service;
      }) as PluginContext["use"],
      child: (definition) => this.addChild(unit, definition, track),
      get routes() {
        if (!routes) {
          routes = new Hono();
          routes.onError((error, c) => {
            if (live())
              hostLogs.add(
                owner,
                "error",
                `route ${c.req.method} ${c.req.path}`,
                message(error),
                error,
              );
            return c.json(
              pluginErrorBody(error),
              pluginErrorStatus(error) as 400,
            );
          });
          unit.routes = routes;
        }
        return routes;
      },
      storage: createPluginStorage(join(dataRoot, owner, "kv")),
      secrets: createPluginSecrets(join(dataRoot, owner, "secrets.json")),
      http: { fetch: this.fetcher(signal) },
      ui: this.ui.forPlugin(owner),
    };
    const hostLogs = this.logs;
    return ctx;
  }

  private addChild(
    parent: Unit,
    definition: PluginDefinition<void>,
    track: (dispose: Disposer) => Disposer,
  ): Disposer {
    if (!definition || typeof definition.apply !== "function")
      throw new PluginError(
        "invalid-input",
        "A child plugin needs an apply function.",
      );
    const key = `${parent.key}#${++this.childCounter}`;
    const child: Unit = {
      key,
      pluginId: parent.pluginId,
      entry: parent.entry,
      definition,
      inject: normalizeInject(definition),
      provides: [...(definition.provides ?? [])],
      parent,
      children: new Set(),
      state: { kind: "waiting", missing: [] },
      attempts: 0,
      retryAt: null,
      generation: 0,
      bound: new Map(),
      abort: null,
      disposers: [],
      routes: null,
      activatedOrder: 0,
      config: undefined,
      hash: parent.hash,
      replaces: parent.replaces,
    };
    parent.children.add(child);
    this.units.set(key, child);
    this.schedule();
    return track(async () => {
      parent.children.delete(child);
      if (child.state.kind === "active")
        await this.disposeUnit(child, { kind: "disabled" });
      this.units.delete(key);
    });
  }

  /* ---------------------------------------------------------------- */
  /* Management                                                       */
  /* ---------------------------------------------------------------- */

  has(id: string): boolean {
    return this.entries.has(id);
  }

  /** Scan package plugins now (after an install or uninstall) and reconcile. */
  rescanPackages(): Promise<void> {
    return this.serialize(() => this.refreshEntries([]));
  }

  /**
   * Enable or disable a plugin. With `scope: "home"` (the default), updates
   * this Codex home's choice and refuses (`conflict`, with the unmet
   * dependencies as details) unless every dependency is installed at a
   * matching version and enabled; `alsoEnable` enables those plugins in the
   * same write, so plugins that need each other can be enabled together.
   * With `scope: "global"`, enables or disables a global plugin across all
   * Codex homes while keeping each home's recorded choice intact.
   */
  async setEnabled(
    id: string,
    enabled: boolean,
    alsoEnable: readonly string[] = [],
    scope: PluginScope = "home",
  ): Promise<void> {
    const entry = this.entries.get(id);
    if (!entry) throw new PluginError("not-found", `Unknown plugin ${id}.`);
    if (scope === "global" && !this.globalRegistry)
      throw new PluginError(
        "not-permitted",
        "This Codex Deck cannot manage plugins for all Codex homes.",
      );
    if (!enabled && !entry.canDisable)
      throw new PluginError(
        "not-permitted",
        `${entry.manifest.name} is required.`,
      );
    const ids = enabled ? [...new Set([id, ...alsoEnable])] : [id];
    for (const other of ids) {
      const target = this.entries.get(other);
      if (!target)
        throw new PluginError("not-found", `Unknown plugin ${other}.`);
      if (scope === "global" && target.scope !== "global")
        throw new PluginError(
          "not-permitted",
          `${target.manifest.name} is not a global plugin.`,
        );
    }
    const { composition: current } = await this.compose(
      enabled
        ? scope === "global"
          ? { enableGlobal: ids }
          : { enableHome: ids }
        : {},
    );
    for (const other of ids) {
      const file = current.pins.get(other)?.enabled;
      if (file)
        throw new PluginError(
          "conflict",
          `${this.entries.get(other)!.manifest.name} is turned on or off by ${file}. Change it there.`,
        );
    }
    if (enabled && scope === "home") {
      const { candidates, blocked } = current;
      for (const other of ids) {
        if (!blocked.has(other)) continue;
        const target = this.entries.get(other)!;
        const unmet = evaluateDependencies(
          target.manifest.dependencies,
          candidates,
          blocked,
        ).filter((state) => state.status !== "ok");
        throw new PluginError(
          "conflict",
          `${target.manifest.name} cannot be enabled: ${unmet.map(describeDependencyProblem).join("; ")}.`,
          { pluginId: other, dependencies: unmet },
        );
      }
    }
    if (scope === "global") {
      await this.globalRegistry!.setEnabledMany(ids, enabled);
    } else {
      if (!enabled) {
        // Built-ins split out of this one keep running: they are on their own now.
        const stored = await this.registry.read();
        const split = [...this.entries.values()].flatMap((other) =>
          other.splitFrom === id && !stored[other.id] ? [other.id] : [],
        );
        if (split.length) await this.registry.setEnabledMany(split, true);
      }
      await this.registry.setEnabledMany(ids, enabled);
    }
    for (const other of ids) {
      const unit = this.units.get(other);
      if (unit) {
        unit.attempts = 0;
        unit.retryAt = null;
      }
    }
    await this.reconcile();
    // A global plugin's tips are shared with the homes that still run it,
    // so clear them only when disabling a home plugin or disabling globally.
    if (!enabled && (scope === "global" || entry.scope !== "global"))
      await this.ui.clearStatuses(id).catch(() => {});
  }

  /**
   * Run `by` instead of a plugin, or the plugin itself again (`null`). The
   * replacement must be installed, enabled and able to run.
   */
  async setReplacement(id: string, by: string | null): Promise<void> {
    const entry = this.entries.get(id);
    if (!entry) throw new PluginError("not-found", `Unknown plugin ${id}.`);
    const file = (await this.compose()).composition.pins.get(id)?.replaceWith;
    if (file)
      throw new PluginError(
        "conflict",
        `What runs instead of ${entry.manifest.name} is set by ${file}. Change it there.`,
      );
    if (by !== null) {
      const stand = this.entries.get(by);
      if (!stand) throw new PluginError("not-found", `Unknown plugin ${by}.`);
      if (PROTECTED_PLUGINS.has(id))
        throw new PluginError(
          "not-permitted",
          `${entry.manifest.name} cannot be replaced.`,
        );
      if (!stand.manifest.replaces?.includes(id))
        throw new PluginError(
          "not-permitted",
          `${stand.manifest.name} does not say it can replace ${entry.manifest.name}.`,
        );
      if (this.replaced.has(by))
        throw new PluginError(
          "conflict",
          `${stand.manifest.name} is itself replaced.`,
        );
    }
    await this.registry.setReplacement(id, by);
    await this.reconcile();
  }

  /** The patch files as they are on disk. */
  readPatches(): Promise<PluginPatchFile[]> {
    return Promise.all(this.patches.map((patch) => patch.read()));
  }

  /** Save one patch file and apply it. */
  async writePatch(
    scope: PluginScope,
    text: string,
    expectedRev: string,
  ): Promise<void> {
    const store = this.patches.find((patch) => patch.scope === scope);
    if (!store)
      throw new PluginError(
        "not-permitted",
        "This Codex Deck has no patch file for all Codex homes.",
      );
    await store.write(text, expectedRev);
    await this.reconcile();
  }

  /**
   * Whether a plugin serves a kind of home: its manifest supports the kind
   * and the user did not turn it off for it. (A Codex home turns a plugin
   * off with `setEnabled`; this does not read that.)
   */
  enabledFor(id: string, kind: PluginHomeKind): boolean {
    const entry = this.entries.get(id);
    if (!entry) return false;
    return (
      pluginHomes(entry.manifest).includes(kind) &&
      !(this.disabledHomes.get(id) ?? []).includes(kind)
    );
  }

  /** Turn a plugin on or off for agent homes or chat providers. */
  async setHomeEnabled(
    id: string,
    kind: PluginHomeKind,
    enabled: boolean,
  ): Promise<void> {
    const entry = this.entries.get(id);
    if (!entry) throw new PluginError("not-found", `Unknown plugin ${id}.`);
    if (!PLUGIN_SWITCHABLE_HOMES.includes(kind))
      throw new PluginError(
        "invalid-input",
        "Only agent homes and chat providers are turned on and off apart.",
      );
    if (enabled && !pluginHomes(entry.manifest).includes(kind))
      throw new PluginError(
        "not-permitted",
        `${entry.manifest.name} does not support ${kind === "agent" ? "agent homes" : "chat providers"}.`,
      );
    await this.registry.setHomeEnabled(id, kind, enabled);
    await this.compose();
    this.bus.publish(
      "plugin/state-changed",
      { pluginId: id, state: this.units.get(id)?.state.kind ?? "active" },
      { client: true },
    );
  }

  /** The plugin that uses a UUID, if any. */
  uuidOwner(uuid: string): string | null {
    for (const entry of this.entries.values())
      if (entry.manifest.uuid === uuid) return entry.id;
    return null;
  }

  /**
   * How the dependencies of a package about to be installed stand in this
   * home, counting the package itself as installed and enabled (it replaces
   * any plugin with its id).
   */
  async previewDependencies(
    manifest: PluginManifest,
    scope: PluginScope,
  ): Promise<PluginDependencyState[]> {
    const candidates = (await this.compose()).composition.candidates.filter(
      (candidate) => candidate.id !== manifest.id,
    );
    candidates.push({
      id: manifest.id,
      uuid: manifest.uuid,
      name: manifest.name,
      version: manifest.version,
      scope,
      source: "package",
      enabled: true,
      dependencies: manifest.dependencies ?? [],
    });
    return evaluateDependencies(manifest.dependencies, candidates);
  }

  async setConfig(
    id: string,
    config: Json | null,
    expected?: Json | null,
  ): Promise<void> {
    const entry = this.entries.get(id);
    if (!entry) throw new PluginError("not-found", `Unknown plugin ${id}.`);
    // A reviewed proposal must still match the saved settings and pass the
    // plugin's parser before replacing a working configuration.
    if (expected !== undefined && entry.definition?.config) {
      try {
        entry.definition.config.parse(config ?? undefined);
      } catch (error) {
        throw new PluginError("invalid-input", message(error));
      }
    }
    await this.configRegistryOf(id).setConfig(id, config, expected);
    this.bus.publish(
      "plugin/config-changed",
      { pluginId: id },
      { client: true },
    );
    await this.reconcile();
  }

  async getConfig(id: string): Promise<Json | null> {
    if (!this.entries.has(id))
      throw new PluginError("not-found", `Unknown plugin ${id}.`);
    return (await this.configRegistryOf(id).getConfig(id)) ?? null;
  }

  /** Manual restart; also resets the failure backoff. */
  async restart(id: string): Promise<void> {
    const unit = this.units.get(id);
    if (!this.entries.has(id))
      throw new PluginError("not-found", `Unknown plugin ${id}.`);
    await this.serialize(async () => {
      if (unit) {
        if (unit.state.kind === "active")
          for (const affected of this.withDependents(new Set([unit])).sort(
            (left, right) => right.activatedOrder - left.activatedOrder,
          ))
            await this.disposeUnit(affected, { kind: "waiting", missing: [] });
        unit.attempts = 0;
        unit.retryAt = null;
        if (unit.state.kind === "failed")
          this.setState(unit, { kind: "waiting", missing: [] });
      }
      await this.refreshEntries([id]);
    });
  }

  /** Stop the plugin whose code raised an unattributed error (see attribute()). */
  async failPlugin(id: string, error: unknown): Promise<void> {
    const unit = this.units.get(id);
    if (!unit) return;
    this.logs.add(id, "error", "process", message(error), error);
    await this.serialize(async () => {
      await this.disposeUnit(unit, null);
      this.fail(unit, message(error));
    });
  }

  /** The package plugin whose snapshot code appears in an error's stack, if any. */
  attribute(error: unknown): string | null {
    const stack = error instanceof Error ? (error.stack ?? "") : "";
    const match = /plugin-cache[\\/]([^\\/]+)[\\/]/.exec(stack);
    return match && this.entries.has(match[1]) ? match[1] : null;
  }

  /** Dispatch a request to a plugin's routes (path already relative to /routes). */
  async fetchRoute(id: string, request: Request): Promise<Response> {
    // The app's own requests to a built-in reach the plugin in its place.
    const unit = this.units.get(this.serverOf(id));
    // `new Response`, not `Response.json`: once @hono/node-server replaced the
    // global Response, the static helper builds an instance of the original
    // class, which the HTTP layer would not recognise as a response.
    if (!unit || unit.state.kind !== "active" || !unit.routes)
      return new Response(
        JSON.stringify({
          error: `Plugin ${id} has no active routes.`,
          code: "service-unavailable",
          state: unit?.state.kind ?? "disabled",
        }),
        {
          status: unit ? 503 : 404,
          headers: { "Content-Type": "application/json" },
        },
      );
    // Requests still running when the plugin stops (streams, long polls) end.
    const signal = unit.abort
      ? AbortSignal.any([request.signal, unit.abort.signal])
      : request.signal;
    return unit.routes.fetch(new Request(request, { signal }));
  }

  entry(id: string): {
    manifest: PluginManifest;
    record: PackageRecord | null;
    source: "builtin" | "package";
    scope: PluginScope;
  } | null {
    const entry = this.entries.get(id);
    return entry
      ? {
          manifest: entry.manifest,
          record: entry.record,
          source: entry.source,
          scope: entry.scope,
        }
      : null;
  }

  async snapshot(): Promise<{
    plugins: PluginSnapshot[];
    packageErrors: Array<{ id: string; dir: string; error: string }>;
    runner: { holder: boolean; pid: number | null };
    composition: {
      ui: Record<string, UiPatch>;
      problems: CompositionProblem[];
      safeMode: boolean;
    };
  }> {
    const {
      composition,
      stored: homeStored,
      globalStored,
      globalEnabled,
      homeEnabled,
    } = await this.compose();
    const { candidates, blocked, replaced } = composition;
    const stored = this.configMap(composition.config, homeStored, globalStored);
    const plugins: PluginSnapshot[] = [];
    for (const entry of this.entries.values()) {
      const unit = this.units.get(entry.id);
      const isEnabled = composition.own.get(entry.id) ?? false;
      const by = replaced.get(entry.id);
      let state: PluginState;
      if (by) state = { kind: "replaced", by };
      else if (!isEnabled) state = { kind: "disabled" };
      else if (blocked.has(entry.id)) state = { kind: "blocked" };
      else if (entry.loadError)
        state = {
          kind: "failed",
          error: entry.loadError,
          attempts: 0,
          nextRetryAt: null,
        };
      else if (!entry.definition) state = { kind: "active", since: 0 };
      else state = unit?.state ?? { kind: "waiting", missing: [] };
      const definition = entry.definition;
      plugins.push({
        info: {
          id: entry.id,
          uuid: entry.manifest.uuid,
          name: entry.manifest.name,
          version: entry.manifest.version,
          description: entry.manifest.description,
          source: entry.source,
          scope: entry.scope,
          hash: entry.hash,
          replaces: [...replaced]
            .flatMap(([id, stand]) => (stand === entry.id ? [id] : []))
            .sort(),
        },
        enabled: isEnabled,
        ...(entry.scope === "global"
          ? {
              globalEnabled: globalEnabled.get(entry.id) ?? true,
              homeEnabled: homeEnabled.get(entry.id) ?? entry.defaultEnabled,
            }
          : {}),
        canDisable: entry.canDisable,
        state,
        provides: [...(definition?.provides ?? [])],
        inject: definition
          ? normalizeInject(definition)
          : { required: [], optional: [] },
        hasClient: entry.hasClient,
        clientRev: entry.clientRev,
        lastError: this.logs.lastError(entry.id),
        dependencies: evaluateDependencies(
          entry.manifest.dependencies,
          candidates,
          blocked,
        ),
        origin:
          entry.source === "package"
            ? (stored[entry.id]?.origin ?? null)
            : null,
        homes: pluginHomes(entry.manifest),
        disabledHomes: (this.disabledHomes.get(entry.id) ?? []).filter((kind) =>
          pluginHomes(entry.manifest).includes(kind),
        ),
        canReplace: [...(entry.manifest.replaces ?? [])],
        replaceable: !PROTECTED_PLUGINS.has(entry.id),
        pins: composition.pins.get(entry.id) ?? {},
      });
    }
    plugins.sort((left, right) => left.info.id.localeCompare(right.info.id));
    let runnerPid: number | null = null;
    if (this.lock)
      runnerPid = (await this.lock.holder().catch(() => null))?.pid ?? null;
    else runnerPid = process.pid;
    return {
      plugins,
      packageErrors: this.packageErrors,
      runner: { holder: this.isRunner, pid: runnerPid },
      composition: {
        ui: composition.ui,
        problems: composition.problems,
        safeMode: this.safeMode,
      },
    };
  }
}
