/**
 * The client plugin registry of one Codex home. It reconciles the server's
 * plugin snapshot with running client module instances, keyed by
 * `{id, enabled, rev}`: a changed or disabled plugin is disposed (ctx
 * aborted, disposers LIFO) and a new revision is applied. A module that fails
 * to load or whose `apply` throws marks only that plugin errored.
 *
 * Contributions live in per-kind stores readable with useSyncExternalStore.
 */
import { SHELL_PART_PLUGINS } from "../../builtin-plugins/shell-parts";
import type {
  ClientContext,
  ClientModule,
  DeckAppActions,
  DeckAppState,
  DeckConnection,
  DeckContext,
  DeckTransportMeta,
  PaneSide,
  PluginHomeKind,
  PluginInfo,
  PluginSessionStatus,
  PluginSnapshot,
  PluginSource,
} from "../../plugin-sdk";
import type { WebTransport } from "../transport/types";
import {
  applyAppStateTransforms,
  composeAppActions,
  composeTransport,
  defaultAppState,
  noopAppActions,
} from "./composition-runtime";
import type {
  PluginEventsResponse,
  PluginListResponse,
} from "../../api/plugins/http-types";
import { AssistantStore } from "../ai/assistant-store";
import { apiCodexHomeId, MAIN_CODEX_HOME_ID } from "../codex-home-scope";
import {
  createClientContext,
  errorMessage,
  type ClientContextHandle,
  type DeckNavigator,
} from "./context";
import {
  ContributionStores,
  SessionUiStore,
  sessionToggleIsOn,
  type PluginSessionTipEntry,
  type PluginSessionToggleEntry,
} from "./contributions";
import {
  PluginEventHub,
  type PluginEventsSubscribe,
  type VisibilitySource,
} from "./events";
import {
  PluginModuleLoader,
  pluginClientRevision,
  type BuiltinClientModules,
  type PluginModuleSource,
} from "./loader";
import {
  callPluginService,
  untilAborted,
  type PluginServiceCallInput,
  type PluginServiceTransport,
} from "./services";
import type { StateEventSource, StateStorage } from "./state";
import { derived, ToastStore, ValueStore, type Readable } from "./store";

export const DEFAULT_APPLY_TIMEOUT_MS = 10_000;
const REFRESH_DELAY_MS = 150;

/** The plugin HTTP API of one home, as the registry needs it. */
export interface PluginRegistryApi
  extends PluginModuleSource, PluginServiceTransport {
  list(): Promise<PluginListResponse>;
  toggle(
    pluginId: string,
    threadId: string,
    enabled: boolean,
  ): Promise<unknown>;
  statusAction(
    pluginId: string,
    threadId: string,
    actionId: string,
  ): Promise<unknown>;
}

/** What reconcile needs; a full PluginListResponse also works. */
export interface PluginReconcileSnapshot {
  plugins: PluginSnapshot[];
  cursor?: string;
  sessionUi?: PluginListResponse["sessionUi"];
  composition?: PluginListResponse["composition"];
}

export type PluginClientStatus = "loading" | "active" | "error";

export interface PluginClientState {
  id: string;
  name: string;
  source: PluginSource;
  rev: string;
  status: PluginClientStatus;
  error: string | null;
  /**
   * The kinds of home whose pages show the plugin: those it supports that
   * the user did not turn it off for.
   */
  serves: readonly PluginHomeKind[];
}

/** The kinds of home a plugin's pages show it in, from its snapshot. */
export function servedHomes(snapshot: PluginSnapshot): PluginHomeKind[] {
  const homes = snapshot.homes ?? ["codex", "agent", "chat"];
  const off = snapshot.disabledHomes ?? [];
  return homes.filter((kind) => !off.includes(kind));
}

export interface PluginSessionToggleState extends PluginSessionToggleEntry {
  /** Threads the user turned on; with `defaultOn`, threads without a choice are on too. */
  threads: ReadonlySet<string>;
  /** Whether threads without a choice of their own are on. */
  defaultOn: boolean;
  /** A thread's own choice, else the default or a follower that is on. */
  isOn(threadId: string): boolean;
  /** Optimistic; reverted (and toasted) when the server refuses. */
  set(threadId: string, enabled: boolean): Promise<void>;
}

export interface PluginSessionTipState extends PluginSessionTipEntry {
  statuses: Readonly<Record<string, PluginSessionStatus>>;
  runAction(threadId: string, actionId: string): Promise<void>;
}

export interface PluginClientRegistryOptions {
  homeId: string;
  api: PluginRegistryApi;
  /** A short-lived menu host can send notices to the page. */
  toasts?: ToastStore;
  /** A bound assistant may live in a different home's runtime. */
  apiForHome?: (homeId: string) => PluginServiceTransport;
  connection?: DeckConnection;
  /** Defaults to a loader over `api`. */
  loader?: PluginModuleLoader;
  /** Live plugin events; without it the registry only sees snapshots. */
  subscribeEvents?: PluginEventsSubscribe;
  visibility?: VisibilitySource;
  stateStorage?: StateStorage | null;
  stateEvents?: StateEventSource | null;
  /** Initial app context (theme, mobile, ...). */
  context?: Partial<DeckContext>;
  applyTimeoutMs?: number;
  /**
   * Run only the built-ins, as shipped, in this page (`?safeMode=1`): the way
   * back in when a plugin or patch broke the app's own interface.
   */
  safeMode?: boolean;
  /** Delay before an event-triggered snapshot refetch. */
  refreshDelayMs?: number;
}

interface PluginInstance {
  id: string;
  snapshot: PluginSnapshot;
  client: PluginClientState;
  handle: ClientContextHandle;
  disposed: boolean;
}

const EMPTY_THREADS: ReadonlySet<string> = new Set();

function documentTheme(): DeckContext["theme"] {
  return typeof document !== "undefined" &&
    document.documentElement?.getAttribute("data-theme") === "light"
    ? "light"
    : "dark";
}

function documentVisible(): boolean {
  return (
    typeof document === "undefined" || document.visibilityState !== "hidden"
  );
}

function sameContext(a: DeckContext, b: DeckContext): boolean {
  return (Object.keys(a) as Array<keyof DeckContext>).every((key) =>
    Object.is(a[key], b[key]),
  );
}

function withTimeout<T>(
  value: Promise<T>,
  ms: number,
  message: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    value,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

export class PluginClientRegistry {
  readonly assistant = new AssistantStore();
  readonly homeId: string;
  readonly stores = new ContributionStores();
  readonly sessionUi = new SessionUiStore();
  readonly toasts: ToastStore;
  readonly context: ValueStore<DeckContext>;
  readonly baseAppState: ValueStore<DeckAppState>;
  readonly appState: Readable<DeckAppState>;
  readonly loader: PluginModuleLoader;
  readonly hub: PluginEventHub | null;
  /** Client module instances and their state, in apply order. */
  readonly plugins = new ValueStore<readonly PluginClientState[]>([]);
  /** The last snapshot request failure, or null. */
  readonly loadError = new ValueStore<string | null>(null);
  /** Whether a server snapshot has been reconciled at least once. */
  readonly snapshotLoaded = new ValueStore<boolean>(false);
  readonly sessionToggles: Readable<readonly PluginSessionToggleState[]>;
  readonly sessionTips: Readable<readonly PluginSessionTipState[]>;

  private readonly api: PluginRegistryApi;
  private readonly apiForHome?: PluginClientRegistryOptions["apiForHome"];
  readonly safeMode: boolean;
  private readonly applyTimeoutMs: number;
  private readonly refreshDelayMs: number;
  private readonly stateStorage: StateStorage | null | undefined;
  private readonly stateEvents: StateEventSource | null | undefined;
  private readonly instances = new Map<string, PluginInstance>();
  private builtins: BuiltinClientModules = {};
  private lastSnapshot: PluginReconcileSnapshot | null = null;
  private navigatorValue: Partial<DeckNavigator> | null = null;
  private baseAppActionsValue: Partial<DeckAppActions> | null = null;
  private seq = 0;
  private pending: {
    snapshot: PluginReconcileSnapshot;
    builtins: BuiltinClientModules;
  } | null = null;
  private running: Promise<void> | null = null;
  private refreshing: Promise<void> | null = null;
  private refreshQueued = false;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private readonly lifetime = new AbortController();

  constructor(options: PluginClientRegistryOptions) {
    this.homeId = options.homeId;
    this.api = options.api;
    this.toasts = options.toasts ?? new ToastStore();
    this.apiForHome = options.apiForHome;
    this.safeMode = options.safeMode === true;
    this.applyTimeoutMs = options.applyTimeoutMs ?? DEFAULT_APPLY_TIMEOUT_MS;
    this.refreshDelayMs = options.refreshDelayMs ?? REFRESH_DELAY_MS;
    this.stateStorage = options.stateStorage;
    this.stateEvents = options.stateEvents;
    this.loader =
      options.loader ??
      new PluginModuleLoader({ homeId: options.homeId, source: options.api });
    this.context = new ValueStore<DeckContext>({
      homeId: options.homeId,
      homeKind: "codex",
      origin: options.homeId,
      threadId: null,
      cwd: null,
      model: null,
      theme: documentTheme(),
      mobile: false,
      visible: documentVisible(),
      connection: options.connection ?? "local",
      ...options.context,
    });
    this.baseAppState = new ValueStore<DeckAppState>(
      defaultAppState(options.homeId, options.connection ?? "local"),
    );
    this.appState = derived(
      [this.baseAppState, this.stores.sortedAppControllers],
      (state, controllers) =>
        applyAppStateTransforms(state, controllers, (entry, error, where) =>
          this.reportPluginError(entry.pluginId, error, where),
        ),
    );
    this.hub = options.subscribeEvents
      ? new PluginEventHub({
          subscribe: options.subscribeEvents,
          homeId: options.homeId,
          visibility: options.visibility,
          onReset: () => this.scheduleRefresh(0),
        })
      : null;
    this.listenToHostEvents();

    this.sessionToggles = derived(
      [this.stores.patchedToggles, this.sessionUi],
      (toggles, ui) =>
        toggles.map((entry) => {
          const state = ui[entry.pluginId];
          return {
            ...entry,
            threads: state?.toggles ?? EMPTY_THREADS,
            defaultOn: state?.defaultOn ?? false,
            isOn: (threadId: string) =>
              sessionToggleIsOn(ui, entry.pluginId, threadId),
            set: (threadId: string, enabled: boolean) =>
              this.setSessionToggle(entry.pluginId, threadId, enabled),
          };
        }),
    );
    this.sessionTips = derived(
      [this.stores.patchedTips, this.sessionUi],
      (tips, ui) =>
        tips.map((entry) => ({
          ...entry,
          statuses: ui[entry.pluginId]?.statuses ?? {},
          runAction: (threadId: string, actionId: string) =>
            this.runStatusAction(entry.pluginId, threadId, actionId),
        })),
    );
  }

  /** Load the snapshot, apply client modules and follow plugin events. */
  /** Never rejects: a failed snapshot is reported through `loadError`. */
  async start(builtins: BuiltinClientModules = this.builtins): Promise<void> {
    this.builtins = builtins;
    try {
      await this.refresh();
    } catch (error) {
      console.error("Plugin snapshot failed:", error);
    }
    // Without a snapshot cursor the first event batch resyncs, which retries
    // the snapshot.
    if (!this.disposed) this.hub?.start();
  }

  /** Refetch the snapshot and reconcile; concurrent calls coalesce. */
  refresh(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.refreshing) {
      this.refreshQueued = true;
      return this.refreshing;
    }
    const run = async () => {
      try {
        do {
          this.refreshQueued = false;
          const snapshot = await untilAborted(
            this.api.list(),
            this.lifetime.signal,
          );
          if (this.disposed) return;
          await this.reconcile(snapshot, this.builtins);
        } while (this.refreshQueued && !this.disposed);
        this.loadError.set(null);
        if (!this.disposed) this.snapshotLoaded.set(true);
      } catch (error) {
        if (this.disposed) return;
        this.loadError.set(errorMessage(error));
        throw error;
      } finally {
        this.refreshing = null;
      }
    };
    this.refreshing = run();
    return this.refreshing;
  }

  /**
   * Bring client instances in line with `snapshot`. Calls are serialized;
   * while one runs, only the newest pending snapshot is processed next.
   */
  reconcile(
    snapshot: PluginReconcileSnapshot,
    builtins: BuiltinClientModules = this.builtins,
  ): Promise<void> {
    if (this.disposed) return Promise.resolve();
    this.pending = { snapshot, builtins };
    if (!this.running) {
      this.running = (async () => {
        try {
          while (this.pending && !this.disposed) {
            const next = this.pending;
            this.pending = null;
            await this.process(next.snapshot, next.builtins);
          }
        } catch (error) {
          if (!this.disposed) throw error;
        } finally {
          this.running = null;
        }
      })();
    }
    return this.running;
  }

  /** Re-apply one errored (or any) plugin from the last snapshot. */
  async retry(pluginId: string): Promise<void> {
    const instance = this.instances.get(pluginId);
    if (instance) await this.disposeInstance(instance);
    if (this.lastSnapshot) await this.reconcile(this.lastSnapshot);
  }

  /** Update what plugins see through `ctx.context`. */
  setContext(patch: Partial<DeckContext>): void {
    const current = this.context.getSnapshot();
    const next = { ...current, ...patch, homeId: this.homeId };
    if (current.connection !== next.connection) this.assistant.set(null);
    if (!sameContext(current, next)) this.context.set(next);
  }

  /** The app's navigation actions behind `ctx.navigate`. */
  setNavigator(navigator: Partial<DeckNavigator> | null): void {
    this.navigatorValue = navigator;
  }

  /** Update the raw shell state; `appState` applies registered `transformState` layers. */
  setAppState(state: DeckAppState): void {
    this.baseAppState.set(state);
  }

  /** Provide the shipped shell actions behind `ctx.app.actions` and `ctx.navigate`. */
  setBaseAppActions(actions: Partial<DeckAppActions> | null): void {
    this.baseAppActionsValue = actions;
  }

  /** Composed shell actions, with registered `ctx.app` wrappers applied outermost-first. */
  appActions(): DeckAppActions {
    const fallback = noopAppActions();
    const base = this.baseAppActionsValue;
    const nav = this.navigatorValue;
    const shipped: DeckAppActions = {
      selectSession: base?.selectSession ?? fallback.selectSession,
      createSession: base?.createSession ?? fallback.createSession,
      selectHome: base?.selectHome ?? fallback.selectHome,
      selectCenterView: base?.selectCenterView ?? fallback.selectCenterView,
      sendMessage: base?.sendMessage ?? fallback.sendMessage,
      stopTurn: base?.stopTurn ?? fallback.stopTurn,
      setInteractionError:
        base?.setInteractionError ?? fallback.setInteractionError,
      navigate: {
        session:
          nav?.session ?? base?.navigate?.session ?? fallback.navigate.session,
        pane: nav?.pane ?? base?.navigate?.pane ?? fallback.navigate.pane,
        view: nav?.view ?? base?.navigate?.view ?? fallback.navigate.view,
        settings:
          nav?.settings ??
          base?.navigate?.settings ??
          fallback.navigate.settings,
      },
    };
    const controllers = this.stores.sortedAppControllers.getSnapshot();
    if (controllers.length === 0) return shipped;
    return composeAppActions(
      shipped,
      controllers,
      () => this.appState.getSnapshot(),
      (entry, error, where) =>
        this.reportPluginError(entry.pluginId, error, where),
    );
  }

  /** Compose registered `ctx.transport` layers over `base`. */
  composeTransportFor(
    base: WebTransport,
    meta: DeckTransportMeta,
  ): WebTransport {
    const entries = this.stores.sortedTransports.getSnapshot();
    if (entries.length === 0) return base;
    return composeTransport(base, entries, meta, (entry, error, where) =>
      this.reportPluginError(entry.pluginId, error, where),
    );
  }

  /** Report a runtime failure attributed to a plugin id. */
  reportPluginError(pluginId: string, error: unknown, where: string): void {
    console.error(`Plugin ${pluginId} ${where} failed:`, error);
    this.toasts.push({
      tone: "error",
      title: this.pluginName(pluginId),
      message: errorMessage(error),
      pluginId,
    });
  }

  /** The context of a running plugin (for usePluginCtx). */
  contextOf(pluginId: string): ClientContext | null {
    const instance = this.instances.get(pluginId);
    return instance && !instance.disposed && !instance.handle.disposed
      ? instance.handle.ctx
      : null;
  }

  async setSessionToggle(
    pluginId: string,
    threadId: string,
    enabled: boolean,
  ): Promise<void> {
    const previous = this.sessionUi.choice(pluginId, threadId);
    this.sessionUi.setToggle(pluginId, threadId, enabled);
    try {
      await this.api.toggle(pluginId, threadId, enabled);
    } catch (error) {
      this.sessionUi.setChoice(pluginId, threadId, previous);
      this.toasts.push({
        tone: "error",
        title: this.pluginName(pluginId),
        message: errorMessage(error),
      });
      throw error;
    }
  }

  async runStatusAction(
    pluginId: string,
    threadId: string,
    actionId: string,
  ): Promise<void> {
    try {
      await this.api.statusAction(pluginId, threadId, actionId);
    } catch (error) {
      this.toasts.push({
        tone: "error",
        title: this.pluginName(pluginId),
        message: errorMessage(error),
      });
      throw error;
    }
  }

  /** Feed a batch from an external event source (normally the hub's own). */
  receiveEvents(batch: PluginEventsResponse): void {
    this.hub?.receive(batch);
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    // Stop waiting for imports and apply() before draining the disposers.
    // An apply can itself be waiting for a service cancelled by ctx.signal.
    this.lifetime.abort();
    this.assistant.set(null);
    this.pending = null;
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
    this.hub?.dispose();
    await this.running?.catch(() => {});
    for (const instance of [...this.instances.values()].reverse())
      await this.disposeInstance(instance);
  }

  /* ---------------------------------------------------------------- */

  private async process(
    snapshot: PluginReconcileSnapshot,
    builtins: BuiltinClientModules,
  ): Promise<void> {
    this.builtins = builtins;
    this.lastSnapshot = snapshot;
    if (snapshot.composition && !this.safeMode)
      this.stores.patches.set(snapshot.composition.ui);
    if (snapshot.sessionUi) this.sessionUi.replace(snapshot.sessionUi);
    this.hub?.adoptCursor(snapshot.cursor);

    const wanted = new Map<string, { snapshot: PluginSnapshot; rev: string }>();
    for (const plugin of snapshot.plugins) {
      const { id, source } = plugin.info;
      // A plugin blocked by its dependencies runs no client module either.
      if (wanted.has(id) || (this.safeMode && source !== "builtin")) continue;
      if (plugin.state.kind === "replaced") {
        // Without a client half in its place, the original's own runs.
        // The app's parts are covered one by one, so their built-in stays.
        if (
          SHELL_PART_PLUGINS.has(id)
            ? !plugin.enabled
            : this.standsIn(snapshot, plugin.state.by)
        )
          continue;
      } else if (!plugin.enabled || plugin.state.kind === "blocked") continue;
      if (source === "builtin" ? !builtins[id] : !plugin.hasClient) continue;
      wanted.set(id, { snapshot: plugin, rev: pluginClientRevision(plugin) });
    }

    for (const instance of [...this.instances.values()].reverse()) {
      const next = wanted.get(instance.id);
      if (next && next.rev === instance.client.rev) {
        instance.snapshot = next.snapshot;
        const { name, source } = next.snapshot.info;
        const serves = servedHomes(next.snapshot);
        const current = instance.client;
        if (
          name !== current.name ||
          source !== current.source ||
          serves.length !== current.serves.length ||
          serves.some((kind, index) => kind !== current.serves[index])
        ) {
          instance.client = { ...current, name, source, serves };
        }
        continue;
      }
      await this.disposeInstance(instance);
      if (this.disposed) return;
    }

    const added: PluginInstance[] = [];
    for (const { snapshot: plugin, rev } of wanted.values()) {
      if (this.instances.has(plugin.info.id)) continue;
      const instance: PluginInstance = {
        id: plugin.info.id,
        snapshot: plugin,
        client: {
          id: plugin.info.id,
          name: plugin.info.name,
          source: plugin.info.source,
          rev,
          status: "loading",
          error: null,
          serves: servedHomes(plugin),
        },
        handle: createClientContext({
          host: this.contextHost(),
          plugin: { ...plugin.info },
          rev,
        }),
        disposed: false,
      };
      this.instances.set(instance.id, instance);
      added.push(instance);
    }
    this.publish();
    if (added.length === 0) return;

    // A module download can be shared with the next visit to this home.
    // Stop waiting in this registry without cancelling the shared request.
    const modules = await untilAborted(
      Promise.all(
        added.map((instance) =>
          this.loader.loadClient(instance.snapshot, builtins).then(
            (module) => ({ module, error: null }),
            (error: unknown) => ({ module: null, error }),
          ),
        ),
      ),
      this.lifetime.signal,
    );
    if (this.disposed) return;
    // Start every apply in snapshot order (their synchronous registrations
    // keep that order), then wait for all of them.
    await Promise.all(
      added.map((instance, index) => {
        const { module, error } = modules[index];
        if (instance.disposed) return undefined;
        if (!module)
          return this.fail(
            instance,
            error ?? new Error(`${instance.id} has no client module.`),
          );
        return this.applyInstance(instance, module);
      }),
    );
    this.publish();
  }

  /** Whether a replacement's client module runs in place of the original's. */
  private standsIn(snapshot: PluginReconcileSnapshot, by: string): boolean {
    if (this.safeMode) return false;
    const plugin = snapshot.plugins.find((item) => item.info.id === by);
    if (!plugin?.hasClient) return false;
    const instance = this.instances.get(by);
    return !(
      instance?.client.status === "error" &&
      instance.client.rev === pluginClientRevision(plugin)
    );
  }

  private async applyInstance(
    instance: PluginInstance,
    module: ClientModule,
  ): Promise<void> {
    try {
      const result = module.apply(instance.handle.ctx);
      if (result && typeof (result as Promise<void>).then === "function")
        await withTimeout(
          untilAborted(result as Promise<void>, this.lifetime.signal),
          this.applyTimeoutMs,
          `apply() did not finish within ${
            this.applyTimeoutMs >= 1000
              ? `${Math.round(this.applyTimeoutMs / 1000)} s`
              : `${this.applyTimeoutMs} ms`
          }.`,
        );
      if (instance.disposed || this.disposed) return;
      instance.client = { ...instance.client, status: "active", error: null };
      this.publish();
    } catch (error) {
      await this.fail(instance, error);
    }
  }

  /** Mark one plugin errored and drop what it registered. */
  private async fail(instance: PluginInstance, error: unknown): Promise<void> {
    if (instance.disposed || this.disposed) return;
    console.error(`Plugin ${instance.id} client failed:`, error);
    instance.client = {
      ...instance.client,
      status: "error",
      error: errorMessage(error),
    };
    await instance.handle.dispose();
    this.publish();
    // The plugins it stood in for take their places back.
    if (instance.snapshot.info.replaces?.length && this.lastSnapshot) {
      this.pending ??= { snapshot: this.lastSnapshot, builtins: this.builtins };
      if (!this.running)
        void this.reconcile(this.pending.snapshot, this.pending.builtins);
    }
  }

  private async disposeInstance(instance: PluginInstance): Promise<void> {
    if (instance.disposed) return;
    if (this.assistant.getSnapshot()?.pluginId === instance.id)
      this.assistant.set(null);
    instance.disposed = true;
    if (this.instances.get(instance.id) === instance)
      this.instances.delete(instance.id);
    await instance.handle.dispose();
    this.publish();
  }

  private publish(): void {
    // Every plugin publishes separately while applying and unloading. Share
    // unchanged client rows between snapshots, including their home lists.
    const next = Array.from(
      this.instances.values(),
      (instance) => instance.client,
    );
    const current = this.plugins.getSnapshot();
    if (
      current.length === next.length &&
      current.every((item, index) => item === next[index])
    )
      return;
    this.plugins.set(next);
  }

  /** A plugin's display name from the last snapshot (its id when unknown). */
  pluginName(pluginId: string): string {
    return (
      this.instances.get(pluginId)?.snapshot.info.name ??
      this.lastSnapshot?.plugins.find((plugin) => plugin.info.id === pluginId)
        ?.info.name ??
      pluginId
    );
  }

  /** The app's navigation actions (routed through composed `ctx.app` layers). */
  navigator(): DeckNavigator {
    const navigate = this.appActions().navigate;
    return {
      session: (threadId, options) => navigate.session(threadId, options),
      pane: (side: PaneSide, key) => navigate.pane(side, key),
      view: (key, args) => navigate.view(key, args),
      settings: (id) => navigate.settings(id),
    };
  }

  /** Both client modules and the assistant window route AI destination choices
   * through the main home (shared globally) and session calls through the
   * destination's host. */
  callService<T = unknown>(input: PluginServiceCallInput): Promise<T> {
    let api: PluginServiceTransport = this.api;
    if (input.service === "ai" && input.method !== "homes") {
      const destination = (input.params as { homeId?: unknown } | null)?.homeId;
      const home =
        input.method === "destination"
          ? MAIN_CODEX_HOME_ID
          : typeof destination === "string"
            ? apiCodexHomeId(destination)
            : null;
      if (home && home !== this.homeId) {
        if (!this.apiForHome)
          return Promise.reject(
            new Error("This plugin host cannot reach another home."),
          );
        api = this.apiForHome(home);
      }
    }
    return callPluginService<T>(api, input);
  }

  private contextHost() {
    return {
      assistant: this.assistant,
      homeId: this.homeId,
      stores: this.stores,
      sessionUi: this.sessionUi,
      toasts: this.toasts,
      deckContext: this.context,
      appState: this.appState,
      loader: this.loader,
      hub: this.hub,
      stateStorage: this.stateStorage,
      stateEvents: this.stateEvents,
      nextSeq: () => ++this.seq,
      navigator: () => this.navigator(),
      appActions: () => this.appActions(),
      callService: (input: PluginServiceCallInput) => this.callService(input),
      reportError: (plugin: PluginInfo, error: unknown, where: string) => {
        console.error(`Plugin ${plugin.id} ${where} failed:`, error);
        this.toasts.push({
          tone: "error",
          title: plugin.name,
          message: errorMessage(error),
          pluginId: plugin.id,
        });
      },
    };
  }

  private scheduleRefresh(delayMs = this.refreshDelayMs): void {
    if (this.disposed || this.refreshTimer) return;
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      if (this.disposed) return;
      this.refresh().catch((error) =>
        console.error("Plugin snapshot refresh failed:", error),
      );
    }, delayMs);
  }

  private listenToHostEvents(): void {
    const hub = this.hub;
    if (!hub) return;
    hub.on({
      pluginId: null,
      type: "plugin/toggle-changed",
      listener: (event) => {
        const payload = event.payload as {
          pluginId: string;
          threadId: string;
          enabled: boolean;
          via?: string;
        };
        // Followed through another plugin's toggle, whose own event carries
        // the change: the session made no choice for this plugin.
        if (payload.via) return;
        this.sessionUi.setToggle(
          payload.pluginId,
          payload.threadId,
          payload.enabled,
        );
      },
    });
    hub.on({
      pluginId: null,
      type: "plugin/toggle-default-changed",
      listener: (event) => {
        const payload = event.payload as { pluginId: string; enabled: boolean };
        this.sessionUi.setDefault(payload.pluginId, payload.enabled === true);
      },
    });
    hub.on({
      pluginId: null,
      type: "ui/status-changed",
      listener: (event) => {
        const payload = event.payload as {
          pluginId: string;
          threadId: string;
          status: PluginSessionStatus | null;
        };
        this.sessionUi.setStatus(
          payload.pluginId,
          payload.threadId,
          payload.status,
        );
      },
    });
    hub.on({
      pluginId: null,
      type: "ui/toast",
      listener: (event) => {
        const payload = event.payload as {
          pluginId: string;
          level: "info" | "success" | "warning" | "error";
          title: string;
          body: string | null;
        };
        this.toasts.push({
          pluginId: payload.pluginId,
          tone: payload.level,
          title: payload.body ? payload.title : undefined,
          message: payload.body ?? payload.title,
        });
      },
    });
    hub.on({
      pluginId: null,
      type: "plugin/state-changed",
      listener: () => this.scheduleRefresh(),
    });
    hub.on({
      pluginId: null,
      type: "plugin/composition-changed",
      listener: () => this.scheduleRefresh(),
    });
  }
}
