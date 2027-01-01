/**
 * Shared, browser-safe contracts of the Agents built-in: its settings, the
 * agents and homes it offers, and what the browser reads from the service.
 *
 * The built-in keeps no session history of its own. Session lists and
 * transcripts come from each agent over ACP (`session/list`,
 * `session/load`); what the server holds in memory for an open session is a
 * view of what the agent sent, gone when the process stops.
 */
import type {
  CodexApprovalRequest,
  CodexHomeDescriptor,
  CodexManagedWorktree,
  CodexWorktreeList,
  HomeActivity,
  ConversationMessage,
  SessionCheckout,
} from "../../api/storage";
import {
  normalizeProxyUrl,
  PROXY_MODES,
  PROXY_URL_HINT,
  type ProxyMode,
} from "../../api/proxy-url";
import { AGENT_CATALOG, catalogEntry } from "./catalog";

export const AGENTS_PLUGIN_ID = "codex-deck.agents";
/** Client-visible plugin events pushed over the shared realtime stream. */
export const AGENT_SESSION_CHANGED_EVENT = `${AGENTS_PLUGIN_ID}/session-changed`;
export const AGENT_SESSIONS_CHANGED_EVENT = `${AGENTS_PLUGIN_ID}/sessions-changed`;
export const AGENT_STATUS_CHANGED_EVENT = `${AGENTS_PLUGIN_ID}/status-changed`;
export const AGENT_SETTINGS_CHANGED_EVENT = `${AGENTS_PLUGIN_ID}/settings-changed`;
/** The type of an agent home whose command the user gives. */
export const CUSTOM_AGENT_TYPE = "custom";

const HOME_ID = /^[A-Za-z0-9_-]{1,40}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** Never set for an agent: moving HOME moves every tool the agent runs. */
const RESERVED_ENV = new Set(["HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH"]);
/** How long an agent home's process may sit unused when it sets nothing. */
export const DEFAULT_AGENT_IDLE_MINUTES = 10;
/** The longest idle time a home may set: a week. */
export const MAX_AGENT_IDLE_MINUTES = 7 * 24 * 60;

/**
 * An agent home the user added, as a Codex home is added: an agent type
 * (one of the catalog, or a custom command) and, where the type has a home
 * variable, the folder it keeps its settings, sign-in and sessions in.
 */
export interface AgentHomeSetting {
  /** Unique among agent homes; the picker entry is `agent:<id>`. */
  id: string;
  label: string;
  /** A catalog agent id, or `custom`. */
  type: string;
  /**
   * The home folder (absolute or `~/…`); empty leaves the home variable as
   * Codex Deck has it (the agent's default home). Always empty for a type
   * without a home variable.
   */
  path: string;
  env: Record<string, string>;
  /** Custom type: the command that starts the agent in ACP mode. */
  command: string;
  args: string[];
  /** Custom type: the variable that selects its home; empty when none. */
  homeEnv: string;
  /**
   * The sign-in method last chosen for this home (an id the agent offers),
   * applied again each time its process starts. Never a credential.
   */
  authMethod?: string;
  /**
   * Minutes the home's process may go unused before Codex Deck stops it
   * (closing its open sessions); 0 keeps it running. Unset is
   * `DEFAULT_AGENT_IDLE_MINUTES`.
   */
  idleMinutes?: number;
  /**
   * The proxy the agent starts with: Main settings' (the default; saved
   * unset), the home's own (`proxyUrl`), or none. The home's environment
   * variables win over it.
   */
  proxyMode?: ProxyMode;
  /** The home's own proxy URL, kept only when `proxyMode` is "custom". */
  proxyUrl?: string;
}

export interface AgentsSettings {
  homes: AgentHomeSetting[];
}

export const EMPTY_AGENTS_SETTINGS: AgentsSettings = { homes: [] };

/** An agent home as the picker and settings show it, its command resolved. */
export interface AgentDescriptor {
  id: string;
  label: string;
  type: string;
  /** The type's name: "Claude Code", "Custom", … */
  typeName: string;
  custom: boolean;
  command: string;
  args: string[];
  env: Record<string, string>;
  homeEnv: string | null;
  /** The chosen folder, or null for the default home. */
  homePath: string | null;
  /** Where the default home is (for display). */
  defaultHome: string | null;
  install: string | null;
  /** The executable found for `command`, or null when it is not installed. */
  resolvedCommand: string | null;
  available: boolean;
  unavailableReason: string | null;
}

export interface AgentsState {
  settings: AgentsSettings;
  /** Every agent home, in settings order. */
  agents: AgentDescriptor[];
}

/** Server-only context for additions that read an agent's native settings. */
export interface AgentConfigHome {
  id: string;
  label: string;
  type: string;
  typeName: string;
  homeEnv: string | null;
  /** Effective absolute directory, including the launch environment and default. */
  homePath: string | null;
  /** OS home for agents which keep fixed paths under the user directory. */
  userHome: string;
  /** Identity of the agent command, home and explicit environment. */
  revision: string;
  /** Look up a config variable as the child process sees it. */
  env(name: string): string | undefined;
  /** The most recent session/new response in this process, before user changes. */
  initial: {
    current: string | null;
    models: Pick<AgentChoice, "id" | "name">[];
    effort: string | null;
    efforts: string[];
  } | null;
}

/**
 * Whether an agent home can be used in this Codex Deck. Its process is
 * `starting` until the agent answers `initialize`, and `down` when it does
 * not run (never started, stopped after sitting idle, exited, or failed to
 * start). A running process is `opening` while it creates or loads a session
 * (some agents start a program of their own for each one, which can take
 * long or fail), `failing` when the last session it was asked for did not
 * open, and `up` otherwise.
 */
export interface AgentRunStatus {
  /** The agent home. */
  agentId: string;
  state: "up" | "starting" | "opening" | "failing" | "down";
  /**
   * `down`: why the last start failed. `failing`: why the last session did
   * not open. Null otherwise.
   */
  error: string | null;
}

/** What a connected agent told Codex Deck in `initialize`. */
export interface AgentConnectionInfo {
  /** The agent home. */
  agentId: string;
  name: string | null;
  version: string | null;
  protocolVersion: number | null;
  canList: boolean;
  canLoad: boolean;
  canResume: boolean;
  canClose: boolean;
  images: boolean;
  audio?: boolean;
  authMethods: { id: string; name: string; description: string | null }[];
}

export interface AgentSessionSummary {
  /** The browser's handle: the agent home and the agent's session id. */
  key: string;
  sessionId: string;
  cwd: string;
  /** Main repository directory when `cwd` is inside a linked Git worktree. */
  worktreeParent?: string;
  title: string | null;
  updatedAt: string | null;
  /** Open in this Codex Deck process. */
  open: boolean;
  running: boolean;
  /** Permission requests waiting for an answer (open sessions only). */
  waiting?: number;
}

/**
 * The agent home's open sessions as they change (running, title, waiting
 * approvals), for the session list; `revision` is for the next long poll.
 */
export interface AgentSessionsWatch {
  revision: number;
  sessions: AgentSessionSummary[];
}

export interface AgentSessionList {
  /** False when the agent cannot list sessions; only open ones are shown. */
  supported: boolean;
  sessions: AgentSessionSummary[];
  nextCursor: string | null;
  /** The agent wants a sign-in first; `error` says what it answered. */
  needsSignIn?: boolean;
  error?: string | null;
}

/**
 * What `watch` answers. A session that is no longer open in this process
 * (its agent stopped while idle) is `{ missing: true }`, not an error, so a
 * browser can tell it apart through any transport and open it again.
 */
export type AgentWatchResult =
  | AgentSessionView
  /** `stopped`: closed on request (Stop); not to be opened again by itself. */
  | { missing: true; stopped?: boolean };

/**
 * What `history` answers: the messages just before `before`, oldest first.
 * A browser whose `epoch` differs drops it (its next `watch` starts over).
 */
export interface AgentHistoryWindow {
  epoch: string;
  messages: ConversationMessage[];
  /** The first message's `sequence`; 0 once the transcript's start came. */
  historyStart: number;
  totalMessages: number;
}

/** What `history` answers: a window, or a session no longer open. */
export type AgentHistoryResult = AgentHistoryWindow | { missing: true };

/** A session that could not start or open until the user signs in. */
export interface AgentSignInNeeded {
  needsSignIn: true;
  error: string;
}

/** What `newSession` and `openSession` answer. */
export type AgentSessionResult = AgentSessionView | AgentSignInNeeded;

export interface AgentWorktreeStartResult {
  mode: "new";
  checkout: CodexManagedWorktree;
  session: AgentSessionView;
  previousSessionId: string;
  warning: string | null;
}

/** What `startWorktree` answers. */
export type AgentWorktreeStartResponse =
  | AgentWorktreeStartResult
  | AgentSignInNeeded;

export type AgentSessionStatus =
  | "loading"
  | "idle"
  | "running"
  | "closed"
  | "error";

export interface AgentChoice {
  id: string;
  name: string;
  description: string | null;
}

export interface AgentConfigOption {
  id: string;
  name: string;
  description: string | null;
  /** ACP's semantic category: "mode", "model", "thought_level" or null. */
  category: string | null;
  type: "select" | "boolean";
  value: string | boolean;
  options: AgentChoice[];
}

export interface AgentCommand {
  name: string;
  description: string;
  hint: string | null;
}

/** An ACP permission request shaped as a Codex approval card. */
export type AgentPermissionRequest = CodexApprovalRequest;

/** Push payload announcing that an open agent session changed or closed. */
export interface AgentSessionChangedEvent {
  key: string;
  agentId: string;
  epoch: string;
  version: number;
  revision: number;
  closed?: boolean;
}

/** Push payload announcing that an agent home's open-session list changed. */
export interface AgentSessionsChangedEvent {
  agentId: string;
  revision: number;
}

/** One open session as a browser sees it. */
export interface AgentSessionView {
  key: string;
  /** The agent home. */
  agentId: string;
  sessionId: string;
  cwd: string;
  /** Main repository directory when `cwd` is inside a linked Git worktree. */
  worktreeParent?: string;
  title: string | null;
  status: AgentSessionStatus;
  error: string | null;
  /** Changes when the transcript is rebuilt; a browser then starts over. */
  epoch: string;
  /**
   * The last message change sent: the next `watch` sends those after it.
   * Behind the transcript's own when an update was cut to size; the next
   * `watch` then answers at once.
   */
  revision: number;
  /** True when `watch` cut the message batch to size and more changes remain. */
  hasMore?: boolean;
  /** Raised on any change (messages, status, requests, options). */
  version: number;
  /**
   * When `reset`, the newest messages (from the last conversation page's
   * start, as a Codex session opens; `historyStart` says where they begin);
   * otherwise those changed after the `revision` asked for, by `sequence`.
   */
  messages: ConversationMessage[];
  reset: boolean;
  /**
   * When `reset`: the first message's `sequence`, the earlier ones to load
   * with `history`; 0 when every message came. Otherwise 0.
   */
  historyStart: number;
  /** Messages the conversation shows, for its pager (`messageNumber`s). */
  totalMessages: number;
  permissions: AgentPermissionRequest[];
  /**
   * Codex Deck approves every permission request of the session itself (the
   * Full Access or Turbo choice for agents without such a mode).
   */
  autoApprove: boolean;
  modes: { current: string | null; available: AgentChoice[] };
  models: { current: string | null; available: AgentChoice[] };
  configOptions: AgentConfigOption[];
  commands: AgentCommand[];
  images: boolean;
  audio?: boolean;
  /** Why earlier messages are missing, when the agent could not replay them. */
  historyNote: string | null;
  /** Steers on their way into the turn, then messages waiting for it. */
  queue: {
    id: string;
    text: string;
    images: string[];
    /** Sent to the agent mid-turn, not yet in the conversation (a steer). */
    steered: boolean;
  }[];
  /** Context tokens used of the window, from the agent's `usage_update`. */
  usage: { used: number; size: number } | null;
}

/** An agent home in the Codex home and provider picker. */
export function agentOriginId(agentId: string): string {
  return `agent:${agentId}`;
}

/** Only the live settings needed to render an agent's composer. */
export type AgentComposerState = Pick<
  AgentSessionView,
  | "key"
  | "agentId"
  | "modes"
  | "models"
  | "configOptions"
  | "autoApprove"
  | "usage"
  | "images"
  | "audio"
  | "commands"
  | "queue"
  | "permissions"
>;

/** Server-only methods of the service (Codex Deck's home catalog). */
export interface AgentsServerService {
  listSessions(input: {
    agentId: string;
    cwd?: string | null;
    cursor?: string | null;
  }): Promise<AgentSessionList>;
  newSession(input: {
    agentId: string;
    cwd: string;
    checkout?: SessionCheckout;
  }): Promise<AgentSessionResult>;
  listWorktrees?(input: {
    agentId: string;
    sessionId?: string | null;
    cwd?: string | null;
  }): Promise<CodexWorktreeList>;
  startWorktree?(input: {
    agentId: string;
    sessionId: string;
    currentCwd?: string | null;
  }): Promise<AgentWorktreeStartResponse>;
  removeWorktree?(input: {
    agentId: string;
    sessionId?: string | null;
    root: string;
    currentCwd?: string | null;
  }): Promise<{ message: string }>;
  openSession(input: {
    agentId: string;
    sessionId: string;
    cwd: string;
  }): Promise<AgentSessionResult>;
  closeSession(input: { key: string }): Promise<{ ok: true }>;
  watch(
    input: {
      key: string;
      epoch?: string | null;
      revision?: number;
      version?: number;
      waitMs?: number;
    },
    call?: { signal?: AbortSignal },
  ): Promise<AgentWatchResult>;
  history(input: { key: string; before?: number }): AgentHistoryResult;
  prompt(input: {
    key: string;
    text?: string;
    images?: { data: string; mimeType: string }[];
    audio?: { data: string; mimeType: string }[];
    idleOnly?: boolean;
  }): Promise<{ ok: true; queued: string | null }>;
  steer(input: {
    key: string;
    text?: string;
    images?: { data: string; mimeType: string }[];
    audio?: { data: string; mimeType: string }[];
  }): Promise<{ ok: true; queued: string | null; steered: string | null }>;
  cancel(input: { key: string }): { ok: true };
  respondPermission(input: {
    key: string;
    requestId: string;
    optionId: string;
  }): { ok: true };
  setMode(input: { key: string; modeId: string }): Promise<AgentSessionView>;
  setModel(input: { key: string; modelId: string }): Promise<AgentSessionView>;
  setConfigOption(input: {
    key: string;
    configId: string;
    value: string | boolean;
  }): Promise<AgentSessionView>;
  setAutoApprove(input: { key: string; on: boolean }): AgentSessionView;
  cancelQueued(input: { key: string; id: string }): { ok: true };
  editQueued(input: { key: string; id: string; text: string }): { ok: true };
  moveQueued(input: { key: string; id: string; direction: "up" | "down" }): {
    ok: true;
  };
  sendQueuedNow(input: { key: string; id: string }): { ok: true };
  assistantHistory(
    key: string,
    cwd: string,
  ): Promise<{
    messages: ConversationMessage[];
    running: boolean;
    waiting: boolean;
    composer: AgentComposerState;
  }>;
  promptAssistant(
    key: string,
    text: string,
    preset?: string,
    images?: { data: string; mimeType: string }[],
  ): Promise<void>;
  /** Each agent home as an entry of the home picker. */
  origins(): Promise<CodexHomeDescriptor[]>;
  /** In-memory summaries of agents this process has tried to run. */
  homeActivity(includeOpen?: boolean): Record<string, HomeActivity>;
  /**
   * Each agent home with its type and folder, for built-ins that find which
   * home keeps another app's sessions (SpriteCubby's office agents).
   */
  homes(): Promise<AgentDescriptor[]>;
  /** Read and recheck settings under the home store lock, without starting ACP. */
  withConfigHome?<T>(
    agentId: string,
    work: (read: () => Promise<AgentConfigHome>) => Promise<T>,
  ): Promise<T>;
  /**
   * The project folder of an agent session (`<home>/<session>` key) that is
   * open or was listed; undefined for any other ID.
   */
  sessionCwd(key: string): Promise<string | undefined>;
  /**
   * The messages of an open agent session, with `uuid` led by its position
   * (`<n>:`) as Codex's readers of a transcript expect; undefined otherwise.
   */
  sessionMessages(key: string): Promise<ConversationMessage[] | undefined>;
  /** Resolve a large media item emitted by address for an open agent session. */
  sessionMedia(
    key: string,
    sequence: number,
    hash: string,
  ): Promise<{ mimeType: string; bytes: Buffer } | undefined>;
  /** Sessions of an agent home this process knows (open or listed). */
  knownSessions(agentId: string): Promise<AgentSessionSummary[]>;
  /** An open or listed session's folder and whether a turn runs. */
  sessionState(
    key: string,
  ): Promise<{ cwd: string; running: boolean; open: boolean } | undefined>;
}

/** Emitted as `codex-deck.agents/turn-ended` when a session's turn ends. */
export interface AgentTurnEndedEvent {
  key: string;
  agentId: string;
  status: "completed" | "failed" | "interrupted";
  at: number;
}

export function sessionKey(agentId: string, sessionId: string): string {
  return [agentId, sessionId].map(encodeURIComponent).join("/");
}

export function parseSessionKey(
  key: string,
): { agentId: string; sessionId: string } | null {
  const parts = key.split("/");
  if (parts.length !== 2) return null;
  try {
    const [agentId, sessionId] = parts.map(decodeURIComponent);
    if (!agentId || !sessionId) return null;
    return { agentId, sessionId };
  } catch {
    return null;
  }
}

function fail(message: string): never {
  throw new Error(message);
}

function record(value: unknown, what: string): Record<string, unknown> {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value))
    fail(`${what} must be an object.`);
  return value as Record<string, unknown>;
}

function text(value: unknown, what: string, fallback = ""): string {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "string") fail(`${what} must be text.`);
  return value.trim();
}

function textList(value: unknown, what: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string"))
    fail(`${what} must be a list of text.`);
  return value as string[];
}

function parseEnv(value: unknown, what: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, raw] of Object.entries(record(value, what))) {
    if (!ENV_NAME.test(name)) fail(`${what}: ${name} is not a variable name.`);
    if (RESERVED_ENV.has(name.toUpperCase()))
      fail(`${what}: Codex Deck never sets ${name} for an agent.`);
    if (typeof raw !== "string") fail(`${what}: ${name} must be text.`);
    env[name] = raw;
  }
  return env;
}

function isHomePath(path: string): boolean {
  return (
    path.startsWith("/") ||
    path === "~" ||
    path.startsWith("~/") ||
    /^[A-Za-z]:[\\/]/.test(path) ||
    path.startsWith("\\\\")
  );
}

function parseHomeEnv(value: unknown, what: string): string {
  const name = text(value, what);
  if (!name) return "";
  if (!ENV_NAME.test(name)) fail(`${what}: ${name} is not a variable name.`);
  if (RESERVED_ENV.has(name.toUpperCase()))
    fail(
      `${what}: Codex Deck never changes ${name}; use the agent's own home variable.`,
    );
  return name;
}

/** The proxy fields to keep: none for "main", the default. */
function parseProxy(
  value: Record<string, unknown>,
  label: string,
): Pick<AgentHomeSetting, "proxyMode" | "proxyUrl"> {
  const mode = value.proxyMode ?? "main";
  if (!PROXY_MODES.includes(mode as ProxyMode))
    fail(`${label}: the proxy is "main", "custom" or "off".`);
  if (mode === "main") return {};
  if (mode === "off") return { proxyMode: "off" };
  const proxyUrl = normalizeProxyUrl(
    typeof value.proxyUrl === "string" ? value.proxyUrl : "",
  );
  if (!proxyUrl) fail(`${label}: ${PROXY_URL_HINT}`);
  return { proxyMode: "custom", proxyUrl };
}

function parseIdleMinutes(value: unknown, label: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > MAX_AGENT_IDLE_MINUTES
  )
    fail(
      `${label}: the idle time is whole minutes from 0 to ${MAX_AGENT_IDLE_MINUTES}.`,
    );
  return value;
}

/** The name of an agent type, for labels and errors. */
export function agentTypeName(type: string): string {
  return type === CUSTOM_AGENT_TYPE
    ? "Custom"
    : (catalogEntry(type)?.name ?? type);
}

/** Validate settings from the browser or storage; throws a readable error. */
export function parseAgentsSettings(input: unknown): AgentsSettings {
  const root = record(input, "Settings");
  const list = root.homes ?? [];
  if (!Array.isArray(list)) fail("Agent homes must be a list.");
  const seen = new Set<string>();
  const homes = list.map((raw, index): AgentHomeSetting => {
    const value = record(raw, `Agent home ${index + 1}`);
    const id = text(value.id, `Agent home ${index + 1} ID`);
    if (!HOME_ID.test(id))
      fail(
        `Agent home "${id}": an ID is letters, digits, - and _, up to 40 characters.`,
      );
    if (seen.has(id)) fail(`The agent home ID "${id}" is used twice.`);
    seen.add(id);
    const label = text(value.label, `Agent home "${id}" label`) || id;
    const type = text(value.type, `${label} type`);
    const entry = catalogEntry(type);
    if (type !== CUSTOM_AGENT_TYPE && !entry)
      fail(`${label}: "${type}" is not an agent type.`);
    const custom = type === CUSTOM_AGENT_TYPE;
    const command = custom ? text(value.command, `${label} command`) : "";
    if (custom && !command) fail(`${label} needs a command.`);
    const homeEnv = custom
      ? parseHomeEnv(value.homeEnv, `${label} home variable`)
      : (entry?.homeEnv ?? "");
    const path = text(value.path, `${label} folder`);
    if (path && !homeEnv)
      fail(
        `${label}: ${agentTypeName(type)} has no home setting, so it cannot have a home folder.`,
      );
    if (path && !isHomePath(path))
      fail(`${label}: the folder must be an absolute path.`);
    const authMethod = text(value.authMethod, `${label} sign-in method`);
    const idleMinutes = parseIdleMinutes(value.idleMinutes, label);
    return {
      id,
      label,
      type,
      path,
      env: parseEnv(value.env, `${label} environment`),
      command,
      args: custom ? textList(value.args, `${label} arguments`) : [],
      homeEnv: custom ? homeEnv : "",
      ...(authMethod ? { authMethod } : {}),
      ...(idleMinutes !== undefined ? { idleMinutes } : {}),
      ...parseProxy(value, label),
    };
  });
  return { homes };
}

/** An agent home's launch details, before PATH lookup. */
export interface AgentLaunchSpec {
  id: string;
  label: string;
  type: string;
  typeName: string;
  custom: boolean;
  command: string;
  args: string[];
  env: Record<string, string>;
  homeEnv: string | null;
  homePath: string | null;
  defaultHome: string | null;
  install: string | null;
  authMethod: string | null;
  /** The home's idle time; null when it sets none (the default applies). */
  idleMinutes: number | null;
  proxyMode: ProxyMode;
  /** The home's own proxy ("custom"); null otherwise. */
  proxyUrl: string | null;
}

/** Every agent home with its type's command filled in. */
export function agentLaunchSpecs(settings: AgentsSettings): AgentLaunchSpec[] {
  return settings.homes.map((home): AgentLaunchSpec => {
    const custom = home.type === CUSTOM_AGENT_TYPE;
    const entry = custom ? undefined : catalogEntry(home.type);
    const homeEnv = (custom ? home.homeEnv : entry?.homeEnv) || null;
    return {
      id: home.id,
      label: home.label,
      type: home.type,
      typeName: agentTypeName(home.type),
      custom,
      command: custom ? home.command : (entry?.command ?? ""),
      args: custom ? home.args : (entry?.args ?? []),
      env: home.env,
      homeEnv,
      homePath: homeEnv && home.path ? home.path : null,
      defaultHome: entry?.defaultHome ?? null,
      install: entry?.install ?? null,
      authMethod: home.authMethod || null,
      idleMinutes: home.idleMinutes ?? null,
      proxyMode: home.proxyMode ?? "main",
      proxyUrl: home.proxyMode === "custom" ? (home.proxyUrl ?? null) : null,
    };
  });
}

/** The catalog, for the type picker. */
export { AGENT_CATALOG };
