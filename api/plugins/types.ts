/**
 * The Codex Deck plugin contract. Built-in and package plugins run in the
 * daemon process of their Codex home and receive the same `PluginContext`.
 *
 * Maps such as `PluginEventMap` and `PluginServiceMap` are interfaces so that
 * plugins can extend them through declaration merging (see plugin-sdk).
 */
import type { Hono } from "hono";

export type Disposer = () => void | Promise<void>;
export type Json =
  | null
  | boolean
  | number
  | string
  | Json[]
  | { [key: string]: Json };

/* ------------------------------------------------------------------ */
/* Definition and manifest                                            */
/* ------------------------------------------------------------------ */

export type PluginInject =
  | readonly string[]
  | { required?: readonly string[]; optional?: readonly string[] };

export interface PluginDefinition<C = unknown> {
  /** Services this plugin needs. It activates only once all required ones exist. */
  inject?: PluginInject;
  /** Services this plugin provides, known before `apply` so dependents can wait. */
  provides?: readonly string[];
  /** Validate the stored configuration; a throw marks the plugin failed. */
  config?: { parse(input: unknown): C };
  apply(ctx: PluginContext, config: C): void | Promise<void>;
}

/**
 * Where a plugin package comes from: a Git repository (a branch, tag or
 * commit, and a folder inside it), an npm package spec or tarball, or a folder
 * on the Codex Deck machine.
 */
export type PluginPackageSource =
  | { kind: "git"; url: string; ref?: string; directory?: string }
  | { kind: "path"; path: string }
  | { kind: "npm"; spec: string; registry?: string; directory?: string };

/**
 * Where an installed package was imported from; `commit` for Git sources,
 * `version` for resolved npm packages.
 */
export type PluginPackageOrigin = PluginPackageSource & {
  commit?: string;
  version?: string;
};

/** One entry of `plugin.json` `dependencies`. */
export interface PluginDependency {
  /** The `uuid` of the plugin this one needs. */
  uuid: string;
  /** Shown while the dependency is not installed. */
  name?: string;
  /** A version range such as `>=1.2.1` or `>2.1 <3.0.0`; any version when omitted. */
  version?: string;
  /** A Git repository to import the dependency from… */
  git?: string;
  /** …at this branch, tag or commit (default branch when omitted)… */
  ref?: string;
  /** …from this folder of the repository (or npm package) when not at root. */
  directory?: string;
  /** An npm package spec (for example `@scope/my-plugin@^1.0.0`) to import from… */
  npm?: string;
  /** …from a custom npm registry URL (default npm registry when omitted). */
  registry?: string;
  /**
   * Or a folder on the Codex Deck machine: absolute, `~/…`, or relative to
   * where the dependent plugin was imported from.
   */
  path?: string;
  /**
   * Where this plugin's session toggle is on, the dependency's is on too,
   * unless the session has a choice of its own for the dependency.
   */
  toggle?: boolean;
}

/** `plugin.json`: package metadata only; every contribution is registered in code. */
/**
 * The kinds of home the picker offers: Codex homes, agent homes (other
 * coding agents over ACP) and chat providers.
 */
export type PluginHomeKind = "codex" | "agent" | "chat";
export const PLUGIN_HOME_KINDS: readonly PluginHomeKind[] = [
  "codex",
  "agent",
  "chat",
];

export interface PluginManifest {
  id: string;
  /** Unique identity that never changes between versions (a UUID). */
  uuid: string;
  name: string;
  version: string;
  description: string;
  author?: string;
  /** Plugins that must be installed and enabled for this one to run. */
  dependencies?: PluginDependency[];
  /** ESM module whose default export is a `PluginDefinition`. */
  server?: string;
  /** Self-contained ESM client module (see web/plugin-host). */
  client?: string;
  /**
   * The kinds of home whose pages show the plugin; every kind when omitted.
   * A plugin that reads Codex rollouts or drives Codex declares `["codex"]`.
   */
  homes?: PluginHomeKind[];
  /**
   * Plugins this one is written to stand in for (ids). The user chooses
   * whether it does; `ctx.plugin.replaces` lists the ones it replaces now.
   */
  replaces?: string[];
}

export type PluginSource = "builtin" | "package";

/**
 * How one dependency stands in a Codex home: `ok` (installed, a matching
 * version, enabled and runnable), `missing`, `incompatible` (installed at a
 * version outside the range), `disabled`, or `blocked` (enabled, but its own
 * dependencies are not met).
 */
export type PluginDependencyStatus =
  | "ok"
  | "missing"
  | "incompatible"
  | "disabled"
  | "blocked";

export interface PluginDependencyState {
  uuid: string;
  /** The installed plugin's name, else the manifest's `name`, else null. */
  name: string | null;
  /** The required version range, or null for any version. */
  version: string | null;
  /** Where the manifest says the dependency can be imported from. */
  source: PluginPackageSource | null;
  status: PluginDependencyStatus;
  installed: {
    id: string;
    name: string;
    version: string;
    scope: PluginScope;
    source: PluginSource;
    enabled: boolean;
    /** For global plugins, whether enabled globally across all Codex homes. */
    globalEnabled?: boolean;
  } | null;
}

/**
 * Where a plugin is installed. A `home` plugin belongs to one Codex home. A
 * `global` plugin is shared by every Codex home: its files, storage, secrets,
 * `dataDir` and configuration live under `<main home>/codex-deck/global/`,
 * and each home may still disable it for itself.
 */
export type PluginScope = "home" | "global";

export interface PluginInfo {
  id: string;
  uuid: string;
  name: string;
  version: string;
  description: string;
  source: PluginSource;
  scope: PluginScope;
  /** Content hash of the package files ("builtin" for built-ins). */
  hash: string;
  /**
   * Plugins this one runs instead of. It may provide their services and emit
   * their events, and their routes reach this plugin.
   */
  replaces?: readonly string[];
}

export interface PluginHomeInfo {
  id: string;
  path: string;
  label: string;
  isMain: boolean;
}

/* ------------------------------------------------------------------ */
/* Events                                                             */
/* ------------------------------------------------------------------ */

export interface ThreadTurnEnd {
  threadId: string;
  turnId: string;
  at: number;
  error: { message: string; additionalDetails: string | null } | null;
}

/** Observe-only events. Plugins add `"<plugin id>/<name>"` entries by merging. */
export interface PluginEventMap {
  /** Invalidate a visible assistant, without broadcasting any prompt or reply. */
  "ai/changed": { homeId: string; session: string; removed: boolean };
  "thread/status-changed": { threadId: string; status: string };
  "thread/interactions-changed": {
    threadId: string;
    kind: "approval" | "user-input" | "elicitation";
    pending: boolean;
  };
  "thread/queue-changed": { threadId: string };
  "thread/replaced": { threadId: string; replacedThreadId: string };
  "turn/started": { threadId: string; turnId: string };
  "turn/completed": ThreadTurnEnd;
  "turn/failed": ThreadTurnEnd;
  "turn/interrupted": ThreadTurnEnd;
  "turn/error": {
    threadId: string;
    turnId: string | null;
    willRetry: boolean;
    message: string;
  };
  "item/completed": {
    threadId: string;
    turnId: string | null;
    itemId: string | null;
    item: Json;
  };
  "session/added": { threadIds: string[] };
  "session/updated": { threadIds: string[] };
  "session/removed": { threadIds: string[] };
  "session/manual-action": { threadId: string; kind: string };
  "subagent/activity": {
    threadId: string;
    agentThreadId: string | null;
    kind: string;
  };
  "plugin/toggle-changed": {
    pluginId: string;
    threadId: string;
    enabled: boolean;
    /**
     * Set when the change came through a plugin that follows this one (a
     * dependent with `toggle: true`): its id. The session's own choice for
     * this plugin did not change.
     */
    via?: string;
  };
  /** A plugin turned its session toggle on or off for sessions without a choice. */
  "plugin/toggle-default-changed": { pluginId: string; enabled: boolean };
  "plugin/config-changed": { pluginId: string };
  "plugin/state-changed": { pluginId: string; state: PluginState["kind"] };
  /** A patch file or a replacement changed what runs or how it is shown. */
  "plugin/composition-changed": Record<string, never>;
  "runner/changed": { holder: boolean; pid: number | null };
  /** Delivered only to the plugin that owns the status. */
  "ui/status-action": { threadId: string; actionId: string };
  "ui/status-changed": {
    pluginId: string;
    threadId: string;
    status: PluginSessionStatus | null;
  };
  "ui/toast": {
    pluginId: string;
    level: PluginToast["level"];
    title: string;
    body: string | null;
    threadId: string | null;
  };
  "ui/push": { pluginId: string; topic: string; payload: Json };
  /** Delivered only to the plugin that owns the Codex session. */
  "codexSession/turn-ended": {
    sessionId: string;
    key: string;
    threadId: string;
    turnId: string;
    requestId: string | null;
    status: "completed" | "failed" | "interrupted";
    error: { message: string } | null;
    finalText: string;
  };
  /**
   * A turn ended in a session of any kind of home (the `bridge` service's
   * session key). Published by the core for Codex threads, agent sessions
   * and chat conversations.
   */
  "bridge/turn-ended": {
    session: string;
    home: string;
    kind: "codex" | "agent" | "chat";
    turnId: string;
    status: "completed" | "failed" | "interrupted";
    at: number;
  };
  "workspace/files-changed": { cwd: string };
  "terminal/changed": { terminalId: string | null };
  "workflow/changed": { workflowKey: string | null };
  "hooks/run": { threadId: string | null; event: string };
}

export interface FirstMessageDraft {
  threadId: string;
  cwd: string | null;
  model: string | null;
  effort: string | null;
  mode: string | null;
  /** The message as currently transformed. */
  text: string;
  /** The message the user typed. */
  originalText: string;
  imageCount: number;
  audioCount: number;
  /** Developer instructions added for this session only. */
  context: string[];
  /** Replacement base instructions, or null to keep Codex's. */
  baseInstructions: string | null;
}

/**
 * A message the user is sending to an idle Codex session (see "Before-message
 * checks" in docs/DECK_PLUGINS.md). Listeners may only set `compactFirst`
 * and `reason`.
 */
export interface MessageSendPlan {
  threadId: string;
  /** The message text; images are only counted. */
  text: string;
  imageCount: number;
  /**
   * Compact the session first; the message waits in the session's queue and
   * is sent when the compaction completes.
   */
  compactFirst: boolean;
  /** Why the session is compacted first, for the user. */
  reason: string | null;
}

/** Transform (waterfall) events: each listener receives and may return the value. */
export interface PluginTransformMap {
  "session/before-first-message": FirstMessageDraft;
  "session/before-message": MessageSendPlan;
}

export interface GuardedSubmitRequest {
  callerPluginId: string;
  threadId: string;
  action: "message" | "compact";
  text: string | null;
}

/** Veto events: the first listener returning `{ veto }` stops the action. */
export interface PluginVetoMap {
  "session/before-guarded-submit": GuardedSubmitRequest;
}

export interface PluginEvent<P = unknown> {
  name: string;
  seq: number;
  /** Changes whenever the daemon restarts; cursors from another epoch reset. */
  epoch: string;
  at: number;
  payload: P;
  threadId: string | null;
  /** Owner-only events carry the receiving plugin's id. */
  to: string | null;
  /** Whether browsers may receive it through the push stream. */
  client: boolean;
}

export interface EventMeta {
  name: string;
  seq: number;
  epoch: string;
  at: number;
}

export interface ListenOptions {
  threadId?: string;
}

export interface ChainOptions {
  /** Lower runs earlier; ties run in registration order. */
  order?: number;
  /** Shown to users while the listener runs (for example a waiting banner). */
  label?: string;
}

export interface TransformMeta {
  signal: AbortSignal;
  /** Report progress shown while the chain runs. */
  progress(detail: string): void;
}

export type ObserveListener<P> = (
  payload: P,
  meta: EventMeta,
) => void | Promise<void>;
export type TransformListener<V> = (
  value: V,
  meta: TransformMeta,
) => V | void | Promise<V | void>;
export type VetoListener<P> = (
  payload: P,
) => { veto: string } | void | Promise<{ veto: string } | void>;

export interface EventCursorPage {
  events: PluginEvent[];
  cursor: string;
  /** True when the requested cursor is from another epoch or expired. */
  reset: boolean;
}

/* ------------------------------------------------------------------ */
/* Services                                                           */
/* ------------------------------------------------------------------ */

/** Who is calling a service method. */
export type PluginCaller =
  | { kind: "plugin"; pluginId: string }
  | { kind: "browser"; pluginId: string | null };

export type ServiceObject = Record<string, unknown>;
export type ServiceImpl =
  | ServiceObject
  | ((caller: PluginCaller) => ServiceObject);

export interface ProvideOptions {
  /** Methods browsers may call through POST /api/plugins/services/:name/:method. */
  expose?: readonly string[];
}

/**
 * The `lease` service. The host registers it only while this process holds
 * the home's runner lock, so `inject: ["lease"]` runs a plugin (or a child)
 * in exactly one Codex Deck process of the home.
 */
export interface PluginLease {
  /** Identity of this Codex Deck process run. */
  bootId: string;
  /** When this process became the runner (ms). */
  since: number;
  pid: number;
}

/** Service name to interface. Built-ins and plugins add entries by merging. */
export interface PluginServiceMap {
  lease: PluginLease;
  /**
   * Like `lease`, for work that must run once for all Codex homes: registered
   * only in the one process of the main home that holds the global runner
   * lock (`<main home>/codex-deck/global/runner.lock`).
   */
  globalLease: PluginLease;
}

export type ServiceName = keyof PluginServiceMap | (string & {});
export type ServiceType<K> = K extends keyof PluginServiceMap
  ? PluginServiceMap[K]
  : ServiceObject;

/* ------------------------------------------------------------------ */
/* Storage, secrets, UI                                               */
/* ------------------------------------------------------------------ */

export interface StoredValue<T = Json> {
  value: T;
  rev: number;
}

export interface PluginStorage {
  get<T = Json>(key: string): Promise<StoredValue<T> | null>;
  /**
   * Write a value. With `ifRev`, the write happens only when the stored
   * revision matches (`null` = the key must not exist); otherwise it throws a
   * `conflict` PluginError. Returns the new revision.
   */
  set<T = Json>(
    key: string,
    value: T,
    options?: { ifRev?: number | null },
  ): Promise<number>;
  /** Compare-and-swap loop. Return `undefined` to delete the key. */
  update<T = Json>(
    key: string,
    fn: (current: T | undefined) => T | undefined | Promise<T | undefined>,
  ): Promise<StoredValue<T> | null>;
  delete(key: string, options?: { ifRev?: number }): Promise<boolean>;
  list(prefix?: string): Promise<string[]>;
}

export interface PluginSecrets {
  get(name: string): Promise<string | undefined>;
  names(): Promise<string[]>;
  set(name: string, value: string | null): Promise<void>;
}

export interface PluginSessionStatus {
  phase: string;
  reason: string;
  nextAt?: number | null;
  deadline?: number | null;
  actions?: Array<{ id: string; label: string }>;
}

export interface PluginToast {
  level: "info" | "success" | "warning" | "error";
  title: string;
  body?: string;
  threadId?: string;
}

export interface PluginUi {
  toggles: {
    /**
     * Whether this plugin's session toggle is on for the thread: the user's
     * choice for the session, else on where a plugin that follows it (a
     * dependent with `toggle: true`) is on, else the plugin's default.
     */
    isOn(threadId: string): Promise<boolean>;
    /**
     * Threads turned on: by the user, or through a plugin that follows this
     * one and was turned on. With a default on (this plugin's or a
     * follower's), sessions without a choice can be on too; ask `isOn` for
     * one session.
     */
    list(): Promise<string[]>;
    /** Whether sessions without a choice are on (initially false). */
    defaultOn(): Promise<boolean>;
    /**
     * Turn the toggle on or off for every session without a choice of its
     * own (for example from a setting "On for every session"). Sessions the
     * user switched keep their choice.
     */
    setDefault(enabled: boolean): Promise<void>;
  };
  status: {
    set(threadId: string, status: PluginSessionStatus | null): Promise<void>;
  };
  toast(toast: PluginToast): void;
  /** Push a message to this plugin's client modules (topic is plugin-local). */
  push(topic: string, payload: Json, options?: { threadId?: string }): void;
}

export interface PluginLogger {
  debug(message: string, data?: unknown): void;
  info(message: string, data?: unknown): void;
  warn(message: string, data?: unknown): void;
  error(message: string, data?: unknown): void;
}

export interface PluginLogEntry {
  at: number;
  level: "debug" | "info" | "warn" | "error";
  source: string;
  message: string;
}

/* ------------------------------------------------------------------ */
/* Context                                                            */
/* ------------------------------------------------------------------ */

export interface PluginContext {
  readonly plugin: PluginInfo;
  readonly home: PluginHomeInfo;
  readonly config: unknown;
  /** Aborted when the plugin is disposed. */
  readonly signal: AbortSignal;
  /** Private directory for this plugin's own files (created on demand). */
  readonly dataDir: string;
  readonly logger: PluginLogger;

  /** Run setup now; its disposer (if any) runs when the plugin unloads (LIFO). */
  effect(
    setup: () => Disposer | void | Promise<Disposer | void>,
  ): Promise<void>;
  /** Timers stop with the plugin; an interval never overlaps its own runs. */
  setTimeout(fn: () => unknown, ms: number): Disposer;
  setInterval(fn: () => unknown, ms: number): Disposer;

  on<N extends keyof PluginEventMap>(
    name: N,
    listener: ObserveListener<PluginEventMap[N]>,
    options?: ListenOptions,
  ): Disposer;
  on(
    name: string,
    listener: ObserveListener<unknown>,
    options?: ListenOptions,
  ): Disposer;
  transform<N extends keyof PluginTransformMap>(
    name: N,
    listener: TransformListener<PluginTransformMap[N]>,
    options?: ChainOptions,
  ): Disposer;
  veto<N extends keyof PluginVetoMap>(
    name: N,
    listener: VetoListener<PluginVetoMap[N]>,
    options?: ChainOptions,
  ): Disposer;
  /** Emit an observe event; the name must start with "<plugin id>/". */
  emit(
    name: string,
    payload: Json,
    options?: { threadId?: string; client?: boolean },
  ): void;
  events: {
    recent(options?: { after?: string; names?: string[] }): EventCursorPage;
  };

  provide(name: string, impl: ServiceImpl, options?: ProvideOptions): Disposer;
  get<K extends ServiceName>(name: K): ServiceType<K> | undefined;
  /** Like `get`, but throws a `service-unavailable` PluginError. */
  use<K extends ServiceName>(name: K): ServiceType<K>;
  /** Mount a child plugin with its own inject list; it stops with the parent. */
  child(definition: PluginDefinition<void>): Disposer;

  /** Mounted at /api/plugins/<id>/routes/* while the plugin is active. */
  readonly routes: Hono;
  readonly storage: PluginStorage;
  readonly secrets: PluginSecrets;
  readonly http: {
    /** fetch() that honours Codex Deck's proxy settings. */
    fetch(
      input: string | URL | Request,
      init?: RequestInit & { timeoutMs?: number },
    ): Promise<Response>;
  };
  readonly ui: PluginUi;
}

/* ------------------------------------------------------------------ */
/* Host state                                                         */
/* ------------------------------------------------------------------ */

export type PluginState =
  | { kind: "disabled" }
  /** Enabled, but a dependency is missing, incompatible or not running. */
  | { kind: "blocked" }
  /** Another plugin runs in its place. */
  | { kind: "replaced"; by: string }
  | { kind: "waiting"; missing: string[] }
  | { kind: "activating" }
  | { kind: "active"; since: number }
  | {
      kind: "failed";
      error: string;
      attempts: number;
      nextRetryAt: number | null;
    }
  | { kind: "disposing" };

export interface PluginSnapshot {
  info: PluginInfo;
  enabled: boolean;
  /**
   * For a global plugin, whether it is enabled globally across all Codex homes
   * (from the global registry, before patch files). When false, the plugin is
   * disabled everywhere while each home's own choice (`homeEnabled`) stays
   * recorded until it is enabled globally again.
   */
  globalEnabled?: boolean;
  /**
   * For a global plugin, this Codex home's recorded enablement choice (from
   * this home's registry, before patch files). Takes effect while the plugin
   * is globally enabled.
   */
  homeEnabled?: boolean;
  canDisable: boolean;
  state: PluginState;
  provides: string[];
  inject: { required: string[]; optional: string[] };
  hasClient: boolean;
  /** Content hash of the client module, used by browsers as a cache key. */
  clientRev: string | null;
  lastError: PluginLogEntry | null;
  /** The manifest's dependencies and how each stands in this Codex home. */
  dependencies: PluginDependencyState[];
  /** Where the package was imported from, when known. */
  origin: PluginPackageOrigin | null;
  /** The kinds of home the plugin supports (its manifest's `homes`, or all). */
  homes: PluginHomeKind[];
  /**
   * Supported kinds the user turned it off for. Only agent homes and chat
   * providers: a Codex home turns a plugin off with `enabled`.
   */
  disabledHomes: PluginHomeKind[];
  /** Plugins its manifest says it can stand in for. */
  canReplace?: string[];
  /** Whether another plugin may stand in for it. */
  replaceable?: boolean;
  /** The patch files that fix its enablement, replacement or configuration. */
  pins?: { enabled?: string; replaceWith?: string; config?: string[] };
}
