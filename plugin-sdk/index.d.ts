/**
 * Codex Deck plugin SDK: the single source of types for server plugins,
 * client modules and events.
 *
 * Server plugins (`server.mjs`) default-export `definePlugin({ apply(ctx) })`
 * and receive a `PluginContext`. Client modules (`client.mjs`) default-export
 * `defineClient({ apply(ctx) })` and receive a `ClientContext`. Every
 * registration returns a `Dispose` and is also released when the plugin
 * unloads (`ctx.signal` aborts).
 *
 * Plugins type their own events and services by declaration merging, for
 * example `interface PluginEventMap { "my-plugin/changed": { id: string } }`.
 *
 * `PluginServiceMap` already lists the host's `lease`, the core services
 * (`ai`, `bridge`, `sessions`, `codexSessions`, `chat`, `systemPrompt`, `codex`) and the pane
 * services (`files`, `git`, `terminal`, `workflow`, `hooks`) and
 * `codex-deck.turn-changes`, so `ctx.use`, `ctx.get` and `ctx.services.call`
 * are typed for them.
 */
import type { ComponentType } from "react";
import type {
  AiInteractiveSendInput,
  AiService,
} from "../api/plugins/core/ai-types";
import type {
  Json,
  PluginDefinition,
  PluginEvent,
  PluginEventMap,
  PluginHomeKind,
  PluginInfo,
  PluginSessionStatus,
  ServiceName,
  ServiceType,
} from "../api/plugins/types";

export type * from "../api/plugins/types";
export type { PluginErrorCode } from "../api/plugins/errors";

/* Core services (`codex-deck.core`). Importing them also merges their
 * `PluginServiceMap` entries. */
export type {
  AiBinding,
  AiComposerOptions,
  AiHome,
  AiInteractiveSendInput,
  AiReceipt,
  AiSendInput,
  AiService,
  AiSessionRef,
  AiSessionView,
  BridgeFileChange,
  BridgeHome,
  BridgeHomeKind,
  BridgeListOptions,
  BridgeMessage,
  BridgeMessageKind,
  BridgeMessagesOptions,
  BridgeMessagesPage,
  BridgeService,
  BridgeSessionRef,
  BridgeSessionState,
  BridgeSessionSummary,
  BridgeToolCall,
  BridgeTurn,
  ChatCompleteInput,
  ChatCompletion,
  ChatProvider,
  ChatService,
  CodexFacadeBlocked,
  CodexFacadeService,
  CodexSessionRef,
  CodexSessionRequest,
  CodexSessionState,
  CodexSessionView,
  CodexSessionsService,
  CoreCodexHome,
  CoreTurnEndStatus,
  CoreTurnError,
  CoreTurnStatus,
  GuardedAction,
  GuardedPhase,
  GuardedSubmission,
  GuardedSubmitInput,
  RequestRef,
  SessionItem,
  SessionItemsOptions,
  SessionItemsPage,
  SessionListOptions,
  SessionState,
  SessionSummary,
  SessionTree,
  SessionTreeNode,
  SessionTurn,
  SessionTurnEnd,
  SessionsService,
  SystemPromptBase,
  SystemPromptInput,
  SystemPromptService,
  ThreadRef,
  TurnsOptions,
} from "../api/plugins/core/types";

/* Pane services (the Files, Git, Terminal, Workflow and Hooks built-ins). */
export type {
  FilesService,
  GitService,
  HooksService,
  TerminalRead,
  TerminalService,
  WorkflowService,
  WorkspaceEntry,
  WorkspaceFileContent,
  WorkspaceListing,
} from "../builtin-plugins/panes/service-types";
/* The Turn changes built-in's service. */
export type {
  TurnChangesDiff,
  TurnChangesService,
  TurnChangesSummary,
  TurnFileDiff,
  TurnFileSummary,
} from "../builtin-plugins/turn-changes/types";
export type {
  CodexHookRun,
  SessionGitGraphResponse,
  SessionGitPatchResponse,
  SessionGitStatusResponse,
  SessionHooksResponse,
  TerminalSnapshotResponse,
  TerminalStreamEvent,
  TerminalSummary,
  WorkflowDetailResponse,
  WorkflowSummary,
} from "../api/storage";

/** Identity helper that types a server plugin definition. */
export declare function definePlugin<C = unknown>(
  definition: PluginDefinition<C>,
): PluginDefinition<C>;

/** Identity helper that types a client module. */
export declare function defineClient<M extends ClientModule>(module: M): M;

/* ------------------------------------------------------------------ */
/* Client modules                                                     */
/* ------------------------------------------------------------------ */

export type Dispose = () => void;

/** Default export of a plugin's `client.mjs`. */
export interface ClientModule {
  apply(ctx: ClientContext): void | Promise<void>;
}

export type DeckTheme = "light" | "dark";
export type DeckConnection = "local" | "remote";
export type PaneSide = "left" | "right";

/** What the app is showing right now. */
export interface DeckContext {
  /**
   * The plugin registry's home: the Codex home shown, or `main` while an
   * agent home or a chat provider is shown (the main home serves them).
   */
  homeId: string;
  /** The kind of home shown; `origin` is its picker id (`agent:…`, `llm:…`). */
  homeKind: PluginHomeKind;
  origin: string;
  /**
   * The session shown, as the `bridge` service names it: a Codex thread id,
   * `<agent>/<session>` for an agent session, `llm:<provider>/<conversation>`
   * for a chat conversation.
   */
  threadId: string | null;
  cwd: string | null;
  /** A right pane showing a workflow project instead of a session. */
  workflowKey?: string | null;
  model: string | null;
  theme: DeckTheme;
  mobile: boolean;
  visible: boolean;
  connection: DeckConnection;
}

/* ------------------------------------------------------------------ */
/* UI pieces                                                          */
/* ------------------------------------------------------------------ */

export interface MountHandle<P> {
  update?(props: P): void;
  dispose(): void;
}

/** A framework-agnostic piece: mount into `el`, update on prop changes. */
export interface Mountable<P> {
  mount(el: HTMLElement, props: P): MountHandle<P> | (() => void);
}

/** A React component (built-ins) or a mountable (any framework). */
export type UiPiece<P> = ComponentType<P> | Mountable<P>;

/**
 * `"shadow"` mounts the piece into an open shadow root whose host mirrors the
 * app's `data-theme`; app styles do not apply inside it.
 */
export type UiIsolation = "none" | "shadow";

export interface PieceOptions {
  isolation?: UiIsolation;
}

export interface IconProps {
  size?: number;
  className?: string;
}

/** A lucide icon name (kebab-case, for example `"bot"`) or a component. */
export type IconSpec = string | ComponentType<IconProps>;

/** Props of dialogs, settings pages and panes. */
export interface ViewProps {
  context: DeckContext;
  /** Inline arguments, for example from a slash command. */
  args?: string;
  /** Whether the piece is currently shown (panes stay mounted while hidden). */
  active: boolean;
  close(): void;
  /** Report unsaved edits so leaving the surface asks first. */
  setDirty(dirty: boolean): void;
}

/** Extra props each slot receives. Extend by declaration merging. */
export interface DeckSlotPropsMap {
  "session.toolbar": Record<never, never>;
  "session.footer": Record<never, never>;
  /** After the last message of each turn that ended, in the conversation. */
  "session.turn-end": {
    threadId: string;
    turnId: string;
    status: "completed" | "interrupted";
  };
  "app.sidebar": Record<never, never>;
  "memory.settings": Record<never, never>;
  /** Left of each row of the Codex and agent session lists, one piece per row. */
  "session-list.status": SessionListStatusProps;
  /** Under each session a deep search of the Codex session list found. */
  "session-list.search-result": SessionListSearchResultProps;
}

/** Props of the `session-list.search-result` slot. */
export interface SessionListSearchResultProps {
  sessionId: string;
  /** The words the deep search looked for. */
  query: string;
  /** Whether the search includes attached sessions (side chats). */
  includeAttached: boolean;
  /**
   * Open the session with `query` in its find bar, at a message (and a
   * block of it) when given. Message numbers are the conversation's.
   */
  open(target?: { messageNumber: number; blockIndex: number | null }): void;
}

/** Props of the `session-list.status` slot. */
export interface SessionListStatusProps {
  /** Whose list: a Codex home's, or an agent home's (an agent over ACP). */
  origin:
    | { kind: "codex"; homeId: string }
    | { kind: "agent"; homeId: string; agentId: string };
  sessionId: string;
  /** The session's folder. */
  cwd: string;
  /**
   * The row's state: a turn running that this page knows of, approvals or
   * answers waiting, a finished turn not yet read, or none of these.
   */
  state: "running" | "waiting" | "unread" | "idle";
  /** The row's words for `state` ("Waiting for approval"), if any. */
  stateLabel: string | null;
  /** Whether Codex Deck holds the session, where the list knows (agent homes). */
  held?: boolean;
}

export type DeckSlotName = keyof DeckSlotPropsMap | (string & {});

export type SlotProps<S extends string = DeckSlotName> = {
  context: DeckContext;
  slot: S;
  setDirty(dirty: boolean): void;
} & (S extends keyof DeckSlotPropsMap
  ? DeckSlotPropsMap[S]
  : Record<string, unknown>);

export interface LayoutProps {
  context: DeckContext;
  side: PaneSide;
  [key: string]: unknown;
}

/* ------------------------------------------------------------------ */
/* Registrations                                                      */
/* ------------------------------------------------------------------ */

export interface SlotRegistration<
  S extends string = DeckSlotName,
> extends PieceOptions {
  /** Unique within the plugin and slot. */
  id: string;
  component: UiPiece<SlotProps<S>>;
  /** Lower renders first; defaults to 0. */
  order?: number;
  title?: string;
}

/** Props of a file viewer, shown in the Files pane's Preview mode. */
export interface FileViewerProps {
  context: DeckContext;
  /** The file, as the Files pane names it (relative to the workspace). */
  path: string;
  /** The whole text of the file. */
  content: string;
  /**
   * Text of a file this file refers to. `href` is resolved against the
   * file's folder (or the workspace root when it starts with "/"). Null for
   * URLs, and for missing, binary or very large files.
   */
  readText(href: string): Promise<string | null>;
  /** A `data:` URL of an image or PDF this file refers to, or null. */
  readDataUrl(href: string): Promise<string | null>;
  /** Show a file this file refers to in the Files pane; false for URLs. */
  openFile(href: string): boolean;
}

/** Renders files with the given extensions in the Files pane. */
export interface FileViewerRegistration extends PieceOptions {
  /** Unique within the plugin. */
  id: string;
  /** File name endings it renders, with the dot, for example `[".html"]`. */
  extensions: string[];
  /** Label of the Files pane's mode button; defaults to "Preview". */
  title?: string;
  /** Lower wins when several viewers match a file; defaults to 0. */
  order?: number;
  component: UiPiece<FileViewerProps>;
}

/** A proposed operation is displayed as JSON. Only a user's click invokes run. */
export interface AiAction {
  /** Use "configure" to replace the generic package configuration proposal. */
  id: string;
  label: string;
  /** Explain the action and the JSON arguments the model should propose. */
  description: string;
  /** Validate the arguments here. The context is pinned when the user opens the assistant. */
  run(
    args: Record<string, Json>,
    context: DeckContext,
  ): void | string | Promise<void | string>;
}

export interface AiPreset {
  /** Instructions for this surface, sent before its first user message. */
  preset: string;
  /** Default "session". "home" shares one assistant across the origin's sessions. */
  scope?: "session" | "home";
  /** A home picker id. The current origin is the default. */
  defaultHomeId?: string;
  suggestions?: string[];
  actions?: AiAction[];
}

export interface AiAssistantOptions extends AiPreset {
  /** Stable within this plugin. */
  id: string;
  title: string;
}

/** A dialog opened with `ctx.navigate.view(id, args)`. */
export interface ViewRegistration extends PieceOptions {
  ai?: AiPreset;
  id: string;
  title: string;
  description?: string;
  component: UiPiece<ViewProps>;
}

export interface PaneRegistration extends PieceOptions {
  /** Customize the assistant the shell places in every pane. */
  ai?: AiPreset;
  id: string;
  title: string;
  description?: string;
  icon?: IconSpec;
  /** Lower comes first; defaults to 0. */
  order?: number;
  component: UiPiece<ViewProps>;
  /**
   * Left panes only: a view for the center of the app, shown while this pane
   * is open (as Terminal and Workflow do), with `component` in the left pane.
   * It stays mounted after it is first shown; `active` is false while hidden.
   */
  main?: UiPiece<ViewProps>;
  /** Only offered while a session is selected. */
  requiresSession?: boolean;
  /** Runs each time the user opens the pane (for example to refresh it). */
  onOpen?(context: DeckContext): void | Promise<void>;
}

/** Replaces a whole side of the app; the highest priority wins. */
export interface LayoutRegistration<P = LayoutProps> extends PieceOptions {
  ai?: AiPreset;
  component: UiPiece<P>;
  priority?: number;
}

export interface SettingsRegistration extends PieceOptions {
  ai?: AiPreset;
  /** Defaults to the plugin id; `ctx.navigate.settings(id)` opens it. */
  id?: string;
  title: string;
  description?: string;
  /** Shown beside the title in the Settings navigation; defaults to a package. */
  icon?: IconSpec;
  order?: number;
  component: UiPiece<ViewProps>;
}

export interface CommandRunInput {
  /** Text typed after the command name (empty when none). */
  args: string;
  context: DeckContext;
}

/** A slash command, invoked as `/<id>`. */
export interface CommandRegistration {
  id: string;
  title: string;
  description: string;
  supportsInlineArgs?: boolean;
  requiresSession?: boolean;
  run(input: CommandRunInput): void | Promise<void>;
}

export type SessionToggleIndicator = "leading" | "trailing" | "none";

/** A per-session switch in the session menu, stored by the server. */
export interface SessionToggleRegistration {
  label: string;
  /** Shown on the session row while the toggle is on. */
  icon?: IconSpec;
  /** Row position of that icon; defaults to "trailing". */
  indicator?: SessionToggleIndicator;
}

export interface SessionTipProps {
  context: DeckContext;
  threadId: string;
  status: PluginSessionStatus;
  /** Delivered to the plugin's server as a `ui/status-action` event. */
  runAction(actionId: string): Promise<void>;
}

/** Renders the plugin's `ctx.ui.status` for the selected session. */
export interface SessionTipRegistration extends PieceOptions {
  /** Defaults to the app's tip (phase, reason and action buttons). */
  component?: UiPiece<SessionTipProps>;
}

/* ------------------------------------------------------------------ */
/* Client context                                                     */
/* ------------------------------------------------------------------ */

/** The browser never exposes complete and compares the last seen binding
 * before sending. The server checks the same contract at runtime. */
type BrowserService<K> = K extends "ai"
  ? Pick<AiService, "homes" | "destination" | "get" | "unbind"> & {
      send(input: AiInteractiveSendInput): ReturnType<AiService["send"]>;
    }
  : ServiceType<K>;
type ServiceMethodName<K> = Extract<keyof BrowserService<K>, string>;
type ServiceParams<F> = F extends (params: infer P, ...rest: never[]) => unknown
  ? P
  : unknown;
type ServiceResult<F> = F extends (...args: never[]) => infer R
  ? Awaited<R>
  : unknown;

export interface ServiceCallOptions {
  /** Aborting cancels the server job of a long call. */
  signal?: AbortSignal;
}

export interface ClientServices {
  /** Call an `expose`d service method on the server. */
  call<K extends ServiceName, M extends ServiceMethodName<K>>(
    service: K,
    method: M,
    params?: ServiceParams<BrowserService<K>[M]>,
    options?: ServiceCallOptions,
  ): Promise<ServiceResult<BrowserService<K>[M]>>;
}

export type ClientEventListener<P = unknown> = (
  payload: P,
  event: PluginEvent<P>,
) => void;

export interface ClientEvents {
  /**
   * Listen to browser-visible events (`client: true`). `type` is a full
   * event name, `"prefix/*"` or `"*"`. Owner-only events reach only the
   * plugin they are addressed to.
   */
  on<N extends keyof PluginEventMap>(
    type: N,
    listener: ClientEventListener<PluginEventMap[N]>,
  ): Dispose;
  on(type: string, listener: ClientEventListener): Dispose;
  /** Messages the plugin's server sent with `ctx.ui.push(topic, payload)`. */
  onPush<T = Json>(topic: string, listener: ClientEventListener<T>): Dispose;
  /** Events were missed (daemon restart, long sleep): reload your state. */
  onResync(listener: () => void): Dispose;
}

export type ToastTone = "info" | "success" | "warning" | "error";

export interface ToastInput {
  message: string;
  tone?: ToastTone;
  title?: string;
  /** Defaults to 5 s (8 s for errors); 0 keeps it until dismissed. */
  durationMs?: number;
}

/**
 * Where `ctx.navigate.session` opens a session. An agent home's session is
 * named by its key (`<agent home>/<session>`, as `DeckContext.threadId`
 * names it) with the agent home's picker id (`agent:<agent home>`) as
 * `homeId`.
 */
export interface NavigateSessionOptions {
  /**
   * The home the session belongs to, when it may not be the page's (a
   * global plugin's work can live in another home): a Codex home's id, or
   * an agent home's `agent:<id>`, or a chat provider's `llm:<uuid>`.
   * Chat session keys are `llm:<uuid>/<conversation>`.
   */
  homeId?: string;
  /**
   * An agent session's folder, used when the agent home has not listed the
   * session (agents need it to load one). Ignored for Codex threads.
   */
  cwd?: string;
}

export interface ClientNavigate {
  session(threadId: string, options?: NavigateSessionOptions): void;
  /** Open a pane by id (own panes first) or pane key; false when unknown. */
  pane(side: PaneSide, id: string): boolean;
  /** Open one of this plugin's views (or a view key) as a dialog. */
  view(id: string, args?: string): void;
  /** Open a settings page; defaults to this plugin's. */
  settings(id?: string): void;
}

export interface ClientContextStore {
  get(): DeckContext;
  subscribe(listener: (context: DeckContext) => void): Dispose;
}

/** Browser-local state (localStorage) scoped to this Codex home and plugin. */
export interface ClientState {
  get<T = Json>(key: string): T | undefined;
  /** `undefined` removes the key. */
  set<T = Json>(key: string, value: T | undefined): void;
  /** Called with the changed key, also for changes from other tabs. */
  subscribe(listener: (key: string) => void): Dispose;
}

/** Files of the plugin package, loaded through the transport. */
export interface ClientAssets {
  /** A blob URL for the file; revoked when the plugin unloads. */
  url(path: string): Promise<string>;
  text(path: string): Promise<string>;
  /** Import a self-contained ES module (relative imports do not resolve). */
  import<T = unknown>(path: string): Promise<T>;
  /** Inject a stylesheet (into `root`, for example a shadow root). */
  style(
    path: string,
    options?: { root?: Document | ShadowRoot | HTMLElement },
  ): Promise<Dispose>;
}

export interface ClientContext {
  readonly plugin: PluginInfo;
  /** Aborted when the plugin unloads. */
  readonly signal: AbortSignal;
  /** Run setup now; its disposer runs when the plugin unloads (LIFO). */
  effect(setup: () => Dispose | void | Promise<Dispose | void>): Promise<void>;

  readonly slots: {
    register<S extends DeckSlotName>(
      slot: S,
      registration: SlotRegistration<S>,
    ): Dispose;
  };
  readonly views: { register(registration: ViewRegistration): Dispose };
  readonly panes: {
    register(side: PaneSide, registration: PaneRegistration): Dispose;
  };
  readonly layouts: {
    register<P = LayoutProps>(
      side: PaneSide,
      registration: LayoutRegistration<P>,
    ): Dispose;
  };
  readonly settings: { register(registration: SettingsRegistration): Dispose };
  readonly commands: { register(registration: CommandRegistration): Dispose };
  readonly fileViewers: {
    register(registration: FileViewerRegistration): Dispose;
  };
  readonly session: {
    toggle(registration: SessionToggleRegistration): Dispose;
    tip(registration?: SessionTipRegistration): Dispose;
    /** Whether this plugin's toggle is on for the thread. */
    isOn(threadId: string): boolean;
  };

  readonly services: ClientServices;
  /** Open the shell's conversation window from a custom control. No message is sent on open. */
  readonly ai: {
    open(options: AiAssistantOptions): void;
    /** Anchor a window to a button and close it on the next click. */
    toggle(options: AiAssistantOptions, trigger: HTMLElement): void;
  };
  /** `services.call(<this plugin's id>, method, params)`. */
  readonly server: {
    call<T = unknown>(
      method: string,
      params?: unknown,
      options?: ServiceCallOptions,
    ): Promise<T>;
  };
  readonly events: ClientEvents;
  readonly notify: { toast(toast: ToastInput): Dispose };
  readonly navigate: ClientNavigate;
  readonly context: ClientContextStore;
  readonly state: ClientState;
  readonly assets: ClientAssets;
}
