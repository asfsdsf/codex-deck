/**
 * Contract of the `codex-deck.core` built-in: the services it provides and the
 * dependencies (`CoreDeps`) the server injects. Everything here is type-only.
 */
import type { CodexAppServerClientFacade } from "../../codex-app-server";
import type { LlmTurn } from "../../llm-types";
import type { ConversationMessage } from "../../storage";
import type { Json, PluginVetoMap } from "../types";
import type { AiService, CoreAiDeps } from "./ai-types";

export type * from "./ai-types";

/* ------------------------------------------------------------------ */
/* Session state                                                      */
/* ------------------------------------------------------------------ */

export type CoreTurnStatus =
  | "inProgress"
  | "completed"
  | "failed"
  | "interrupted";
export type CoreTurnEndStatus = "completed" | "failed" | "interrupted";

export interface CoreTurnError {
  message: string;
  additionalDetails: string | null;
}

/**
 * A session as Codex Deck reads it (the shape of the app-server's
 * `readPluginSession`). It may carry fields such as the rollout `path`; the
 * core never passes those on to plugins.
 */
export interface CoreSessionSnapshot {
  threadId: string;
  cwd?: string | null;
  codexHome?: string | null;
  interactive: boolean;
  activeTurnId: string | null;
  pendingInteraction: boolean;
  queue?: import("../../codex-thread-queue").CodexThreadQueueSnapshot;
  queuedMessages: boolean;
  turns: Array<{
    id: string;
    status: CoreTurnStatus | null;
    error: CoreTurnError | null;
    userText: string;
    assistantText?: string;
    compaction?: boolean;
    completedAt: number | null;
  }>;
}

/** Live ACP sessions in the main process. A send starts a turn synchronously
 * or refuses it before dispatch, and must never queue or reopen a session. */
export interface CoreAgentSessions {
  readPluginSession(key: string): CoreSessionSnapshot;
  submitPluginMessage(
    key: string,
    text: string,
    expectedTurnId: string,
  ): { turnId: string };
}

export interface SessionTurn {
  id: string;
  status: CoreTurnStatus | null;
  error: CoreTurnError | null;
  userText: string;
  assistantText: string;
  /** The turn compacted the conversation. */
  compaction: boolean;
  completedAt: number | null;
}

/** `sessions.state()`: what plugins may know about a user session. */
export interface SessionState {
  threadId: string;
  cwd: string | null;
  codexHome: string | null;
  interactive: boolean;
  activeTurnId: string | null;
  pendingInteraction: boolean;
  queuedMessages: boolean;
  /** Changes on every manual action, toggle change, turn start, wait or queue change. */
  revision: string;
  /** Latest manual action on the session (ms), 0 when none was recorded. */
  manualActionAt: number;
  turns: SessionTurn[];
}

export interface SessionTurnEnd {
  threadId: string;
  turnId: string;
  status: CoreTurnEndStatus;
  at: number | null;
  error: CoreTurnError | null;
}

export interface SessionSummary {
  threadId: string;
  title: string;
  cwd: string;
  createdAt: number | null;
  updatedAt: number;
}

export interface SessionListOptions {
  /** Only sessions updated at or after this time (ms). */
  updatedSince?: number;
  /** Only sessions whose working directory equals this path. */
  cwd?: string;
  /** Default 100, at most 1000. */
  limit?: number;
}

/** Browsers send a single JSON object; plugins may pass the id directly. */
export type ThreadRef = string | { threadId: string };
export type RequestRef = string | { requestId: string };

export interface TurnsOptions {
  /** Return the turns after this one (it must exist). */
  afterTurnId?: string;
  /** Take the last `limit` matching turns, still in chronological order. */
  latest?: boolean;
  /** Default 100, at most 1000. */
  limit?: number;
}

/* ------------------------------------------------------------------ */
/* Rollout records and the sub-agent tree                             */
/* ------------------------------------------------------------------ */

export interface SessionItemsOptions {
  /** The cursor of the previous page; omitted or null reads from the start. */
  cursor?: string | null;
  /** Only records whose `type` or `payload.type` is listed (at most 64). */
  types?: string[];
  /**
   * Bytes of the rollout to scan (default 1 MiB, at most 8 MiB). A single
   * record longer than this is still returned whole.
   */
  maxBytes?: number;
}

export interface SessionItem {
  /** Byte offset of the record's line in the (decompressed) rollout. */
  offset: number;
  /** The JSON record as Codex wrote it. */
  record: Json;
}

export interface SessionItemsPage {
  /** Complete records in file order. Unparsable lines are skipped. */
  items: SessionItem[];
  /** Opaque; pass it to the next call. It always sits at a line boundary. */
  cursor: string;
  /**
   * The cursor's rollout was replaced, rewritten or truncated: this page
   * restarts at offset 0, so drop everything derived from earlier pages.
   */
  reset: boolean;
  /** The scan reached the end of the rollout (a partial last line stays unread). */
  done: boolean;
}

export interface SessionTreeNode {
  threadId: string;
  parentThreadId: string | null;
  /** 0 for the root. */
  depth: number;
  /** Sub-agent nickname Codex assigned (for example "Feynman"). */
  nickname: string | null;
  /** Sub-agent role (for example "explorer"). */
  role: string | null;
  /** Status of the spawn edge from the parent (`open`, `closed`); null for the root or when unknown. */
  status: string | null;
  /** Thread name or title, at most 200 characters. */
  title: string | null;
  cwd: string | null;
  createdAt: number | null;
  updatedAt: number | null;
}

export interface SessionTree {
  rootThreadId: string;
  /** The root first, then breadth-first; at most 512 nodes. */
  nodes: SessionTreeNode[];
}

/* ------------------------------------------------------------------ */
/* Guarded submissions                                                */
/* ------------------------------------------------------------------ */

export type GuardedAction =
  PluginVetoMap["session/before-guarded-submit"]["action"];

export interface GuardedSubmitInput {
  threadId: string;
  action?: GuardedAction;
  /** Message text (default "continue"); ignored for compaction. */
  text?: string | null;
  /** Caller-chosen idempotency key. */
  requestId: string;
  /**
   * The turn being answered; it must still be the last turn. It is a failed
   * turn or, for a message, the completed compaction that the caller's own
   * guarded compaction of the failed turn before it started.
   */
  expectedTurnId: string;
  /** `SessionState.revision` the decision was based on. */
  revision: string;
  /** Deadline (ms); the submission is refused once it has passed. */
  expiresAt: number;
}

export type GuardedPhase = "intent" | "accepted" | "ambiguous" | "abandoned";

export interface GuardedSubmission {
  requestId: string;
  threadId: string;
  expectedTurnId: string;
  action: GuardedAction;
  text: string | null;
  /**
   * `intent`: recorded, not confirmed sent; `ambiguous`: the send failed in a
   * way that may still have reached Codex; `abandoned`: given up by the caller.
   */
  phase: GuardedPhase;
  /** The turn the submission started, once known. */
  turnId: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface SessionsService {
  list(options?: SessionListOptions): Promise<SessionSummary[]>;
  state(thread: ThreadRef): Promise<SessionState>;
  /** Turns oldest first, after `afterTurnId` when given. */
  turns(
    thread: ThreadRef | ({ threadId: string } & TurnsOptions),
    options?: TurnsOptions,
  ): Promise<SessionTurn[]>;
  /** The most recent turn that ended, or null. */
  lastTurnEnd(thread: ThreadRef): Promise<SessionTurnEnd | null>;
  /**
   * Incremental, lossless read of the thread's rollout records (session
   * meta, turn context, response items, events), including archived and
   * compressed rollouts. Loop until `done`; keep the cursor for later reads.
   */
  items(
    thread: ThreadRef | ({ threadId: string } & SessionItemsOptions),
    options?: SessionItemsOptions,
  ): Promise<SessionItemsPage>;
  /** The sub-agent family the thread belongs to, from its root down. */
  tree(thread: ThreadRef): Promise<SessionTree>;
  /**
   * Answer a failed last turn with a message or a compaction. Guards: the
   * caller's session toggle, the runner lease, an interactive idle session
   * with nothing pending or queued, the failed `expectedTurnId` as last turn,
   * a matching revision, the deadline and the veto chain. One intent exists
   * per failed turn; repeating a request (or another request for the same
   * failed turn) returns the first intent. A caller whose compaction answered
   * a failed turn may answer that compaction, once it completed, with one
   * message (compact, then continue).
   */
  submitGuarded(input: GuardedSubmitInput): Promise<GuardedSubmission>;
  /** The caller's intent, reconciled against history; null when unknown. */
  submission(request: RequestRef): Promise<GuardedSubmission | null>;
  /**
   * Give up an unaccepted intent once the session revision moved on. The
   * failed turn stays answered by it: no new submission can target it.
   */
  abandon(request: RequestRef): Promise<GuardedSubmission>;
}

/* ------------------------------------------------------------------ */
/* Session bridge                                                     */
/* ------------------------------------------------------------------ */

/**
 * The kinds of home the picker offers. Each one bridges its sessions to the
 * same shape: a Codex home's threads, an agent home's ACP sessions, a chat
 * provider's conversations.
 */
export type BridgeHomeKind = "codex" | "agent" | "chat";

/** A home whose sessions the bridge reads. */
export interface BridgeHome {
  /** `main` or a Codex home id, `agent:<id>`, or `llm:<uuid>`. */
  id: string;
  kind: BridgeHomeKind;
  label: string;
}

/**
 * What a message is, whatever home it comes from:
 * - `user`: what the user sent;
 * - `assistant`: the model's reply text;
 * - `reasoning`: its visible thinking;
 * - `tool`: a tool call with its result once it ended;
 * - `other`: notices such as errors, an interrupted turn or a compaction.
 */
export type BridgeMessageKind =
  | "user"
  | "assistant"
  | "reasoning"
  | "tool"
  | "other";

/** A file a tool call changed, when the home reports it. */
export interface BridgeFileChange {
  /** As the tool named it: relative to the session's folder when it can be. */
  path: string;
  kind: "add" | "delete" | "update";
  /** The patch or diff text, when known. */
  diff: string | null;
}

export interface BridgeToolCall {
  name: string;
  callId: string | null;
  input: Json;
  /** The result as text; null while the tool runs. */
  output: string | null;
  isError: boolean;
  /** Files it changed (edits and patches). */
  changes: BridgeFileChange[];
}

export interface BridgeMessage {
  /** Stable within the session. */
  id: string;
  kind: BridgeMessageKind;
  /** The turn the message belongs to. */
  turnId: string | null;
  /** When it was written (ms), if known. */
  at: number | null;
  /**
   * The text: what the user sent, the reply, the reasoning, a short line for
   * a tool (`name` and its first input line) or the notice.
   */
  text: string;
  /** Images attached to a user message (counted, not sent). */
  images: number;
  /** Set on `tool` messages. */
  tool: BridgeToolCall | null;
  /** The home's own type of an `other` message (`system_error`, `turn_aborted`, `compaction`...). */
  type: string | null;
}

export interface BridgeMessagesOptions {
  /** Only this turn's messages. */
  turnId?: string;
  /** Return the messages after this one (it must exist). */
  afterId?: string;
  /** Only these kinds. */
  kinds?: BridgeMessageKind[];
  /** Default 200, at most 1000. */
  limit?: number;
}

export interface BridgeMessagesPage {
  messages: BridgeMessage[];
  /** The id to pass as `afterId` for the next page; null at the end. */
  next: string | null;
}

/** A turn: one user message and everything that answered it. */
export type BridgeTurn = SessionTurn & {
  /** When the user message was sent (ms), if known. */
  startedAt: number | null;
};

export interface BridgeSessionSummary {
  /** The session key plugins pass back (`DeckContext.threadId`). */
  session: string;
  home: string;
  kind: BridgeHomeKind;
  title: string;
  /** Agent and Codex sessions have a folder; chat conversations do not. */
  cwd: string | null;
  updatedAt: number | null;
}

export interface BridgeSessionState {
  session: string;
  home: string;
  kind: BridgeHomeKind;
  cwd: string | null;
  /** A turn is running. */
  running: boolean;
  activeTurnId: string | null;
}

export interface BridgeListOptions {
  /** A home id from `homes()`; default this process's Codex home. */
  home?: string;
  /** Default 100, at most 1000. */
  limit?: number;
}

/** Browsers send one object; plugins may pass the key directly. */
export type BridgeSessionRef = string | { session: string };

/**
 * `bridge`: the sessions of every home in one shape. Session keys are the
 * `threadId` the shell gives plugins: a Codex thread id,
 * `<agent id>/<session id>` (each part URI-encoded) for an agent session,
 * `llm:<provider uuid>/<conversation id>` for a chat conversation.
 * Agent homes and chat providers are bridged in the main home's process.
 */
export interface BridgeService {
  /** The homes this process bridges that the caller is enabled for. */
  homes(): Promise<BridgeHome[]>;
  list(options?: BridgeListOptions): Promise<BridgeSessionSummary[]>;
  state(session: BridgeSessionRef): Promise<BridgeSessionState>;
  /** Turns oldest first, after `afterTurnId` when given. */
  turns(
    session: BridgeSessionRef | ({ session: string } & TurnsOptions),
    options?: TurnsOptions,
  ): Promise<BridgeTurn[]>;
  /** Messages oldest first. */
  messages(
    session: BridgeSessionRef | ({ session: string } & BridgeMessagesOptions),
    options?: BridgeMessagesOptions,
  ): Promise<BridgeMessagesPage>;
}

/** What the core reads behind the bridge (filled by the server). */
export interface CoreBridgeDeps {
  /** A Codex session of this home as the conversation view reads it. */
  codexMessages(threadId: string): Promise<ConversationMessage[]>;
  /** Agent homes and chat providers; only the main home's process has them. */
  origins?(): Promise<BridgeHome[]>;
  agent?: {
    /** Sessions the runtime knows (open or listed); never starts an agent. */
    sessions(agentId: string): Promise<BridgeSessionSummary[]>;
    /** An open session's messages; undefined when it is not open. */
    messages(key: string): Promise<ConversationMessage[] | undefined>;
    /** An open or listed session; undefined when unknown. */
    state(
      key: string,
    ): Promise<{ cwd: string | null; running: boolean } | undefined>;
  };
  /* Agent turn ends arrive as the Agents built-in's `turn-ended` event. */
  chat?: {
    conversations(
      providerId: string,
    ): Promise<Array<{ id: string; title: string; updatedAt: number }>>;
    read(
      providerId: string,
      conversationId: string,
    ): Promise<{ turns: LlmTurn[] }>;
    /** Calls back when a conversation's turn has its reply or error. */
    onTurnEnded(
      listener: (event: {
        providerId: string;
        conversationId: string;
        turn: number;
        status: CoreTurnEndStatus;
        at: number;
      }) => void,
    ): () => void;
  };
  /** Whether a plugin is enabled for a kind of home (the registry's choice). */
  enabledFor?(pluginId: string, kind: BridgeHomeKind): boolean;
}

/* ------------------------------------------------------------------ */
/* Plugin-owned Codex sessions                                        */
/* ------------------------------------------------------------------ */

export interface CoreCodexHome {
  id: string;
  label: string;
  path: string;
  available: boolean;
  unavailableReason: string | null;
}

export type CodexSessionPermission =
  | "read-only"
  | "workspace-write"
  | "danger-full-access";

export interface CodexSessionRef {
  sessionId: string;
  key: string;
  threadId: string;
  homeId: string;
  cwd: string;
  /** Sandbox level the session was created with (omitted when `"read-only"`). */
  permission?: CodexSessionPermission;
}

export interface CodexSessionState {
  threadId: string;
  cwd: string | null;
  interactive: boolean;
  activeTurnId: string | null;
  pendingInteraction: boolean;
  queuedMessages: boolean;
  turns: SessionTurn[];
}

export interface CodexSessionRequest {
  requestId: string;
  /** Last turn of the thread when the request was made. */
  previousTurnId: string | null;
  phase: GuardedPhase;
  turnId: string | null;
  createdAt: number;
}

export interface CodexSessionView extends CodexSessionRef {
  session: CodexSessionState;
  submission: CodexSessionRequest | null;
}

export interface CodexSessionsService {
  homes(): Promise<CoreCodexHome[]>;
  /** One thread per (caller, home, key); reused across restarts. */
  ensure(input: {
    key: string;
    homeId: string;
    cwd: string;
    /** Sandbox permission level; defaults to `"read-only"`. */
    permission?: CodexSessionPermission;
    /** Optional model slug override; omitted uses the home's default model. */
    model?: string | null;
    /** Optional reasoning effort override; omitted uses the home's default effort. */
    effort?: string | null;
  }): Promise<CodexSessionRef>;
  submit(input: {
    sessionId: string;
    requestId: string;
    text: string;
    outputSchema?: Record<string, unknown> | null;
    model?: string | null;
    effort?: string | null;
  }): Promise<CodexSessionRequest>;
  get(input: {
    sessionId: string;
    requestId?: string;
  }): Promise<CodexSessionView>;
  interrupt(input: {
    sessionId: string;
    requestId: string;
  }): Promise<{ interrupted: boolean }>;
  /** Give up an ambiguous request that never reached the (idle) thread. */
  abandon(input: {
    sessionId: string;
    requestId: string;
  }): Promise<CodexSessionRequest>;
  list(): Promise<CodexSessionRef[]>;
  /** Forget the session (the Codex thread itself is kept). */
  remove(input: { sessionId: string }): Promise<{ removed: boolean }>;
}

/* ------------------------------------------------------------------ */
/* Chat and Codex facade                                              */
/* ------------------------------------------------------------------ */

export interface ChatProvider {
  id: string;
  label: string;
  model: string | null;
  reasoningEffort: string | null;
}

export interface ChatCompleteInput {
  providerId: string;
  /** Blank or omitted: the prompt is sent as the only message. */
  instructions?: string;
  prompt: string;
  /** JSON Schema of the structured reply. */
  schema: Record<string, unknown>;
}

export interface ChatCompletion {
  /** HTTP status of the provider (404 when the provider does not exist). */
  status: number;
  content?: string;
}

export interface ChatService {
  providers(): Promise<ChatProvider[]>;
  complete(
    input: ChatCompleteInput,
    options?: { signal?: AbortSignal },
  ): Promise<ChatCompletion>;
}

/* ------------------------------------------------------------------ */
/* System prompt                                                      */
/* ------------------------------------------------------------------ */

export interface SystemPromptInput {
  /** Model slug; default: the top-level `model` of the home's config.toml. */
  model?: string | null;
  /** Working directory the session would start in (project config applies). */
  cwd?: string | null;
}

export interface SystemPromptBase {
  /** The base instructions Codex gives a new session. */
  text: string;
  model: string | null;
  /** `cli`: rendered by the Codex CLI; `rollout`: the newest recorded session. */
  source: "cli" | "rollout";
}

export interface SystemPromptService {
  /**
   * The base instructions (system prompt) Codex would use for a new session
   * of this home. Cached for 10 minutes per model, cwd and config.toml
   * version. Rejects with `timeout` when the CLI hangs, `upstream` when it
   * fails, and `not-found` when no source has them.
   */
  base(
    input?: SystemPromptInput,
    options?: { signal?: AbortSignal },
  ): Promise<SystemPromptBase>;
}

export interface SessionApiService {
  /** Local HTTP origin of Codex Deck server (e.g. `http://127.0.0.1:12001`), or null if unbound. */
  origin(): string | null;
  /**
   * Dispatch a request to Codex Deck's `/api/v1/*` Session API through the
   * owning Codex Deck server (including multi-home forwarding to secondary
   * Codex homes), ensuring every session process is owned by Codex Deck.
   */
  request(path: string, init?: RequestInit): Promise<Response>;
}

/** App-server methods that start, steer, compact or interrupt turns. */
export type CodexFacadeBlocked =
  | "sendMessage"
  | "compactThread"
  | "compactThenQueueMessage"
  | "interruptThread"
  | "startThreadQueueMessage"
  | "implementPlanInFreshThread";

/** The app-server facade without methods that drive turns. */
export type CodexFacadeService = Omit<
  Partial<CodexAppServerClientFacade>,
  CodexFacadeBlocked
>;

/* ------------------------------------------------------------------ */
/* Dependencies                                                       */
/* ------------------------------------------------------------------ */

/** Minimal app-server event: turn ends carry `turnId` and `terminalStatus`. */
export interface CoreCodexEvent {
  type: string;
  threadId?: unknown;
  turnId?: unknown;
  terminalStatus?: unknown;
  error?: unknown;
}

/**
 * The app-server methods plugin-owned sessions use (a `CodexAppServerClient`
 * fits; see `coreCodexClient` in ./app-server). `readPluginSession` must reject
 * with a `not-found` PluginError when the thread does not exist.
 */
export interface CoreCodexClient {
  createThread(input: {
    cwd: string;
    readOnly?: boolean;
    approvalPolicy?: "untrusted" | "on-failure" | "on-request" | "never";
    sandbox?: CodexSessionPermission;
    model?: string | null;
    effort?: string | null;
  }): Promise<string>;
  readPluginSession(threadId: string): Promise<CoreSessionSnapshot>;
  sendMessage(input: {
    threadId: string;
    text?: string;
    additionalContext?: Record<string, string>;
    outputSchema?: Record<string, unknown> | null;
    readOnly?: boolean;
    approvalPolicy?: "untrusted" | "on-failure" | "on-request" | "never";
    sandbox?: CodexSessionPermission;
    model?: string | null;
    effort?: string | null;
    inheritModelSettings?: boolean;
    beforeSubmit?: () => void;
  }): Promise<{ turnId: string | null }>;
  interruptThread(threadId: string, expectedTurnId?: string): Promise<void>;
  subscribeAppServerEvents?(
    listener: (event: CoreCodexEvent) => void,
  ): () => void;
  close?(): Promise<void>;
}

export interface CoreChatDeps {
  providers(): Promise<
    Array<{
      id: string;
      label: string;
      model?: string | null;
      reasoningEffort?: string | null;
    }>
  >;
  /** `LlmConversations.completeForPlugin`, through the provider's proxy setting. */
  complete(
    params: {
      providerId: string;
      instructions: string;
      prompt: string;
      schema: Record<string, unknown>;
    },
    signal: AbortSignal,
  ): Promise<{ status: number; content?: string }>;
}

export interface CoreProcessInput {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Aborted on timeout or cancel; the process must be killed then. */
  signal: AbortSignal;
}

/** Run a process to completion; reject when it fails or exits non-zero. */
export type CoreProcessRunner = (
  input: CoreProcessInput,
) => Promise<{ stdout: string }>;

/** How the core runs the Codex CLI (read-only `codex debug` commands). */
export interface CoreCliDeps {
  /** The Codex binary (default: `CODEX_CLI_PATH`, else `codex`). */
  codexPath?(): string;
  /** Extra environment such as the proxy; `CODEX_HOME` is always the home. */
  env?(): NodeJS.ProcessEnv;
  /** Default: `execFile`. */
  run?: CoreProcessRunner;
  /** Per command (default 30 s). */
  timeoutMs?: number;
}

/**
 * What the core built-in needs from the server. create-server.ts wires the
 * real implementations; tests pass fakes. Every function is called lazily
 * (never during construction).
 */
export interface CoreDeps<H extends CoreCodexHome = CoreCodexHome> {
  /** Only the main home runs agent sessions. */
  agentSessions?: CoreAgentSessions;
  /** Session creation and native messages for the unified assistant. */
  ai?: CoreAiDeps;
  /** Read a user session of this home (app-server `readPluginSession`). */
  readSession(threadId: string): Promise<CoreSessionSnapshot>;
  /** Sessions of this home; may pre-filter, the core filters and limits again. */
  listSessions(options: SessionListOptions): Promise<SessionSummary[]>;
  /** Send a message; `validate` must run immediately before submitting. */
  sendMessage(
    threadId: string,
    text: string,
    validate: () => void,
  ): Promise<{ turnId: string | null }>;
  /** Start compacting; `validate` must run immediately before the request. */
  compactThread(
    threadId: string,
    validate: () => void,
  ): Promise<{ turnId: string | null }>;
  /** Resume a session so its live events arrive (called when a toggle turns on). */
  watchSession?(threadId: string): Promise<void>;
  /**
   * The rollout file the server's session index selected for a thread. The
   * core also looks in the state DB and the home's session directories, and
   * never passes the path on to plugins.
   */
  rolloutPath?(threadId: string): Promise<string | null>;
  /** Running the Codex CLI for `systemPrompt`. */
  cli?: CoreCliDeps;
  /** Whether this process holds the runner lease of the home. */
  isRunner(): boolean;
  /** Whether a plugin's session toggle is on (`PluginUiStore.isOn`). */
  isToggleOn(pluginId: string, threadId: string): Promise<boolean>;
  /** Run a veto chain on the plugin bus. */
  veto<N extends keyof PluginVetoMap>(
    name: N,
    payload: PluginVetoMap[N],
  ): Promise<{ veto: string; pluginId: string } | null>;
  /**
   * Publish on the plugin bus; `to` makes the event owner-only, `client`
   * lets browsers receive it.
   */
  publish(
    name: string,
    payload: unknown,
    options: { to?: string | null; threadId?: string | null; client?: boolean },
  ): void;
  /** Codex homes plugin-owned sessions may use. */
  homes(): H[];
  /** A dedicated client for a home; the core closes it when it stops (`readOnly` defaults to true). */
  codexClientForHome(
    home: H,
    options?: { readOnly?: boolean },
  ): CoreCodexClient;
  llm: CoreChatDeps;
  /** The main app-server facade (methods that drive turns are removed). */
  codexFacade(): Partial<CodexAppServerClientFacade>;
  /** Sessions of every kind of home, for the `bridge` service. */
  bridge?: CoreBridgeDeps;
  /** Server-authoritative `/api/v1/*` Session API dispatcher. */
  sessionApi?: SessionApiService;
}

declare module "../types" {
  interface PluginServiceMap {
    ai: AiService;
    sessions: SessionsService;
    bridge: BridgeService;
    codexSessions: CodexSessionsService;
    sessionApi: SessionApiService;
    chat: ChatService;
    codex: CodexFacadeService;
    systemPrompt: SystemPromptService;
  }
}
