import type { CoreSessionSnapshot } from "./plugins/core/types";
import { emptyHomeActivity } from "./home-activity";
import type { HomeActivity, StopIdleResult } from "./storage";
import {
  CodexInputError,
  CodexThreadHeldElsewhereError,
} from "./codex-input-error";
import {
  getAnswerRestriction,
  readConversationItemMetadata,
} from "./conversation-item-metadata";
import {
  ATTACHED_SIDE_CHAT_SOURCE,
  sideConversationItems,
} from "./session-origins";
import { CodexOrganizationService } from "./codex-organization";
import { resolveRolloutSource } from "./rollout-files";
import { isPathWithinDirectory } from "./path-utils";
import {
  readConfigDiagnostics,
  retainedWarnings,
  type ConfigDiagnostics,
} from "./codex-diagnostics";
import {
  readDaybreak,
  selectCyberProgram,
  type DaybreakState,
} from "./codex-daybreak";
import {
  readExperimentalFeatures,
  writeExperimentalFeatures,
  type ExperimentalFeature,
  type ExperimentalWriteResult,
} from "./codex-native";
import {
  addThreadAttachment,
  listThreadAttachments,
  removeThreadAttachment,
  revertThreadBeforeTurn,
  type CodexThreadAttachment,
  type CodexThreadAttachmentInput,
  type CodexThreadRevertResult,
} from "./codex-thread-history";
import { RecapManager, type ConversationRecap } from "./codex-recap";
import * as threadQueue from "./codex-thread-queue";
import type {
  CodexQueueInputItem,
  CodexQueuedMessage,
  CodexThreadQueueSnapshot,
} from "./codex-thread-queue";
import { CodexExtensions } from "./codex-extensions";
import { RealtimeVoiceManager } from "./codex-realtime";
import {
  readUsageDashboard,
  type UsageDashboardSnapshot,
} from "./codex-native";
import {
  WorktreeService,
  WorktreeManager,
  resolveWorktreeRoot,
  type WorktreeBinding,
  type CodexWorktreeList,
  type CodexWorktreeMode,
  type CodexWorktreeStartResult,
} from "./codex-worktrees";
import { cachedSessionDetails, getCodexDir } from "./storage/runtime";
import {
  normalizeThreadContext,
  ThreadContextStore,
} from "./codex-thread-context";
import {
  GuardianReviewStore,
  type CodexGuardianSnapshot,
} from "./codex-guardian";
import {
  PermissionManager,
  type CodexPermissionSelection,
  type CodexPermissionSnapshot,
  type PermissionReadOptions,
} from "./codex-permissions";
import {
  nativePages,
  nativeRecord,
  type NativeRpc,
  type NativeScope,
  type McpInventorySnapshot,
  type McpServerInventory,
  type McpRuntimeUpdate,
} from "./codex-native";
import {
  parseBackgroundTerminal,
  type CodexBackgroundTerminal,
} from "./background-terminals";
import {
  OperationalNotificationStore,
  type CodexOperationalNotification,
} from "./operational-notifications";
import { HookRunStore, parseHookRun, type CodexHookRun } from "./hook-runs";
import type { CodexMemoryStatus, CodexThreadMemory } from "./codex-memory";
import { modelServiceTiers, constrainServiceTiers } from "./service-tiers";
import type { CodexModelServiceTier } from "./service-tiers";
export type { CodexModelServiceTier } from "./service-tiers";
import {
  parseReviewTarget,
  type CodexReviewTarget,
  type CodexReviewResult,
} from "./codex-review";
import {
  spawn,
  spawnSync,
  type ChildProcessWithoutNullStreams,
} from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  open,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, extname, join, resolve } from "node:path";
import {
  createInterface,
  type Interface as ReadlineInterface,
} from "node:readline";
import { StringDecoder } from "node:string_decoder";
import type { CodexDeckProxyConfig } from "./config";
import {
  codexProxyEnvironment,
  hasCodexProxyEnvironment,
  proxyConfigFromEnvironment,
} from "./codex-proxy";
import { proxiedFetch } from "./proxy-fetch";
import WebSocket from "ws";
import {
  parseElicitationRequest,
  validateElicitationResponse,
  type CodexElicitationRequest,
  type CodexElicitationResponse,
} from "./mcp-elicitation";
import type {
  CodexAgentWaitConfig,
  CodexAppServerEvent,
  CodexCollabAgentState,
  CodexCollabAgentStatus,
  CodexPendingThreadRequests,
  CodexTurnError,
} from "./storage";
import {
  CODEX_DECK_TOOL_NAMESPACE,
  CodexDeckDynamicToolHost,
  failureResponse,
  type DynamicToolCallResponse,
} from "./codex-dynamic-tools";
import {
  CODEX_TUI_MCP_SERVER_NAME,
  startCodexTuiMcpServer,
  type CodexTuiMcpServer,
  type CodexTuiMcpToolCall,
} from "./codex-tui-mcp";
import {
  buildHookStateBatchWriteInput,
  parseHooksListResult,
} from "./codex-app-server-hooks";

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_MODEL_LIMIT = 200;
/** A bare TOML key, so `mcp_servers.<name>` stays a two-segment key path. */
const MCP_SERVER_CONFIG_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const MODELS_CACHE_TTL_MS = 30_000;
const PROVIDER_MODELS_REQUEST_TIMEOUT_MS = 10_000;
const COLLABORATION_MODES_CACHE_TTL_MS = 30_000;
const THREAD_STATE_CACHE_TTL_MS = 250;
// plugin/list has no pagination. A curated catalog with 25k entries can
// exceed 145 MiB in one message on the local Codex control socket.
const MAX_APP_SERVER_MESSAGE_BYTES = 256 * 1024 * 1024;
/** How long Stop waits for Codex to unload a session before answering. */
const THREAD_RELEASE_WAIT_MS = 5_000;
/**
 * Codex keeps a session nobody is subscribed to loaded for 60 s by default.
 * Codex Deck unsubscribes only to stop a session, so it unloads at once and
 * frees the session for other programs; held sessions are unaffected.
 */
const APP_SERVER_ARGS = ["app-server", "-c", "thread_unload_delay_secs=0"];

function findSharedAppServerSocket(codexHome: string): string | null {
  if (process.platform === "win32") return null;
  const path = join(codexHome, "app-server-control", "app-server-control.sock");
  try {
    return statSync(path).isSocket() ? path : null;
  } catch {
    return null;
  }
}

export type CodexReasoningEffort =
  | "none"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max"
  | "ultra"
  | (string & {});

export type CodexServiceTier = string;

export type CodexAuthMode =
  | "apiKey"
  | "chatgpt"
  | "chatgptAuthTokens"
  | "agentIdentity";

export interface CodexModelOption {
  id: string;
  displayName: string;
  description: string;
  isDefault: boolean;
  hidden: boolean;
  defaultReasoningEffort: CodexReasoningEffort | null;
  supportedReasoningEfforts: CodexReasoningEffort[];
  serviceTiers?: CodexModelServiceTier[];
  defaultServiceTier?: string | null;
}

export interface CodexCollaborationModeSettings {
  model?: string | null;
  reasoningEffort?: CodexReasoningEffort | null;
  developerInstructions?: string | null;
}

export interface CodexCollaborationModeOption {
  mode: string;
  name: string;
  model?: string | null;
  reasoningEffort?: CodexReasoningEffort | null;
  developerInstructions?: string | null;
}

export interface CodexCollaborationModeInput {
  mode: string;
  settings?: CodexCollaborationModeSettings;
}

export type CodexSkillScope = "user" | "repo" | "system" | "admin" | "unknown";

export interface CodexSkillInterface {
  displayName: string | null;
  shortDescription: string | null;
  iconSmall: string | null;
  iconLarge: string | null;
  brandColor: string | null;
  defaultPrompt: string | null;
}

export interface CodexSkillToolDependency {
  type: string;
  value: string;
  description: string | null;
  transport: string | null;
  command: string | null;
  url: string | null;
}

export interface CodexSkillDependencies {
  tools: CodexSkillToolDependency[];
}

export interface CodexSkillMetadata {
  name: string;
  description: string;
  shortDescription: string | null;
  interface: CodexSkillInterface | null;
  dependencies: CodexSkillDependencies | null;
  path: string;
  scope: CodexSkillScope;
  enabled: boolean;
}

export interface CodexSkillErrorInfo {
  path: string;
  message: string;
}

export type CodexHookTrustStatus =
  | "managed"
  | "untrusted"
  | "trusted"
  | "modified";

export type CodexHookSource =
  | "system"
  | "user"
  | "project"
  | "mdm"
  | "sessionFlags"
  | "plugin"
  | "cloudRequirements"
  | "cloudManagedConfig"
  | "legacyManagedConfigFile"
  | "legacyManagedConfigMdm"
  | "unknown";

export type CodexHookEventName =
  | "preToolUse"
  | "permissionRequest"
  | "postToolUse"
  | "preCompact"
  | "postCompact"
  | "sessionStart"
  | "userPromptSubmit"
  | "subagentStart"
  | "subagentStop"
  | "stop";

export type CodexHookHandlerType = "command" | "prompt" | "agent";

export interface CodexHookErrorInfo {
  path: string;
  message: string;
}

export interface CodexHookMetadata {
  key: string;
  eventName: CodexHookEventName;
  handlerType: CodexHookHandlerType;
  matcher: string | null;
  command: string | null;
  timeoutSec: number;
  statusMessage: string | null;
  sourcePath: string;
  source: CodexHookSource;
  pluginId: string | null;
  displayOrder: number;
  enabled: boolean;
  isManaged: boolean;
  currentHash: string;
  trustStatus: CodexHookTrustStatus;
}

export interface CodexHooksListEntry {
  cwd: string;
  hooks: CodexHookMetadata[];
  warnings: string[];
  errors: CodexHookErrorInfo[];
}

export interface CodexHooksListInput {
  cwd: string;
}

export interface CodexHookStateUpdate {
  key: string;
  enabled?: boolean;
  trustedHash?: string | null;
}

export interface CodexSkillsListEntry {
  cwd: string;
  skills: CodexSkillMetadata[];
  errors: CodexSkillErrorInfo[];
}

export interface CodexSkillsListInput {
  cwd: string;
  forceReload?: boolean;
}

export interface CodexSkillsConfigWriteResult {
  effectiveEnabled: boolean;
}

export interface CodexMemoriesSettings {
  useMemories: boolean;
  generateMemories: boolean;
}

export type CodexThreadMemoryMode = "enabled" | "disabled";

export interface CreateCodexThreadInput {
  cwd: string;
  model?: string | null;
  effort?: CodexReasoningEffort | null;
  readOnly?: boolean;
  /**
   * Replace the model's system prompt for this thread. Codex stores it with
   * the thread, so it also applies after resume, fork and compaction.
   */
  baseInstructions?: string;
  /** Developer instructions Codex keeps with the thread (`thread/start`). */
  developerInstructions?: string;
  /** The thread's approval policy, for threads another app drives unattended. */
  approvalPolicy?: "untrusted" | "on-failure" | "on-request" | "never";
  /** The thread's sandbox mode. */
  sandbox?: "read-only" | "workspace-write" | "danger-full-access";
}

export interface SendCodexMessageInput {
  threadId: string;
  text?: string;
  input?: SendCodexInputItem[];
  cwd?: string;
  model?: string | null;
  serviceTier?: CodexServiceTier | null;
  effort?: CodexReasoningEffort | null;
  collaborationMode?: CodexCollaborationModeInput | null;
  /** Inherit the thread's model and reasoning effort instead of home defaults. */
  inheritModelSettings?: boolean;
  /** Steer the running turn when there is one; otherwise start a turn. */
  steerActiveTurn?: boolean;
  /** Turn the caller believes is running; the steer precondition. */
  expectedTurnId?: string | null;
  /** JSON Schema constraining this turn's final answer (turn/start only). */
  outputSchema?: Record<string, unknown> | null;
  /**
   * Developer-level context blocks keyed by source (for example a plugin ID).
   * They are stored for the thread, attached to the next turn/start as Codex
   * `additionalContext`, and attached again after compaction or rollback.
   */
  additionalContext?: Record<string, string>;
  /** Recheck host preconditions immediately before submitting to Codex. */
  beforeSubmit?: () => void;
  readOnly?: boolean;
  /** The turn's approval policy, for unattended plugin-owned threads. */
  approvalPolicy?: "untrusted" | "on-failure" | "on-request" | "never";
  /** The turn's sandbox mode, for unattended plugin-owned threads. */
  sandbox?: "read-only" | "workspace-write" | "danger-full-access";
}

export interface CompactThenQueueMessageInput extends Pick<
  SendCodexMessageInput,
  "cwd" | "model" | "serviceTier" | "effort" | "collaborationMode"
> {
  threadId: string;
  input: CodexQueueInputItem[];
  clientUserMessageId: string;
}

export type CodexRawResponseItem = Record<string, unknown>;

export type SendCodexInputItem =
  | {
      type: "text";
      text: string;
    }
  | {
      type: "image";
      url: string;
    }
  | {
      type: "audio";
      url: string;
    };

export interface SendCodexMessageResult {
  turnId: string | null;
  steered?: boolean;
}

/** A session as plugins read it; the core never passes `path` on to plugins. */
export type CodexPluginSession = CoreSessionSnapshot & { path: string | null };

export type CodexTurnStatus =
  | "inProgress"
  | "completed"
  | "failed"
  | "interrupted";

export interface CodexThreadState {
  threadId: string;
  activeTurnId: string | null;
  isGenerating: boolean;
  requestedTurnId: string | null;
  requestedTurnStatus: CodexTurnStatus | null;
}

/**
 * A session Codex Deck's app-server holds: loaded there, so it has Codex's
 * writer lock for the session and no other program can open it. On Codex's
 * shared daemon only the sessions this connection opened count.
 */
export interface CodexHeldThread {
  threadId: string;
  /** "active": a turn runs; "stopping": stopped here, not unloaded yet. */
  status: "idle" | "active" | "error" | "stopping";
}

export interface CodexStatusProviderInfo {
  id: string | null;
  url: string | null;
  apiKeyMasked: string | null;
}

export interface CodexThreadStatusDetails {
  authMode: CodexAuthMode | null;
  fastMode: boolean;
  serviceTier: CodexServiceTier | null;
  provider: CodexStatusProviderInfo | null;
}

export interface CodexThreadLiveStatus {
  threadId: string;
  authMode: CodexAuthMode | null;
  providerId: string | null;
  providerUrl: string | null;
  apiKeyMasked: string | null;
  showProviderDetails: boolean;
  serviceTier: CodexServiceTier | null;
  fastMode: boolean;
}

export type CodexThreadRuntimeStatus =
  | "notLoaded"
  | "idle"
  | "systemError"
  | "active"
  | "unknown";

export interface CodexThreadSummary {
  threadId: string;
  name: string | null;
  preview: string;
  cwd: string;
  agentNickname: string | null;
  agentRole: string | null;
  parentThreadId: string | null;
  attachedToThreadId?: string;
  canAcceptDirectInput: boolean | null;
  agentPath: string | null;
  source: string | null;
  status: CodexThreadRuntimeStatus;
  updatedAt: number | null;
}

export type CodexThreadGoalStatus =
  | "active"
  | "paused"
  | "blocked"
  | "usageLimited"
  | "budgetLimited"
  | "complete";

export interface CodexThreadGoal {
  threadId: string;
  objective: string;
  status: CodexThreadGoalStatus;
  tokenBudget?: number | null;
  tokensUsed: number;
  timeUsedSeconds: number;
  createdAt: number;
  updatedAt: number;
}

export interface SetCodexThreadGoalInput {
  threadId: string;
  objective?: string | null;
  status?: CodexThreadGoalStatus | null;
  tokenBudget?: number | null;
}

type JsonRpcRequestId = string | number;

export interface CodexUserInputQuestionOption {
  label: string;
  description: string;
}

export interface CodexUserInputQuestion {
  id: string;
  header: string;
  question: string;
  isOther: boolean;
  isSecret: boolean;
  options: CodexUserInputQuestionOption[];
}

export interface CodexUserInputRequest {
  requestId: string;
  threadId: string;
  turnId: string;
  itemId: string;
  isBlocking?: boolean;
  questions: CodexUserInputQuestion[];
}

export interface CodexUserInputResponsePayload {
  answers: Record<string, { answers: string[] }>;
}

export type CodexApprovalRequestKind =
  | "commandExecution"
  | "humanCommand"
  | "fileChange"
  | "permissions";

export type CodexApprovalScope = "turn" | "session";

export interface CodexApprovalDecisionOption {
  id: string;
  label: string;
  description: string;
}

export interface CodexApprovalRequest {
  requestId: string;
  threadId: string;
  turnId: string | null;
  itemId: string;
  kind: CodexApprovalRequestKind;
  reason: string | null;
  command: string | null;
  cwd: string | null;
  permissions: Record<string, unknown> | null;
  availableDecisions: CodexApprovalDecisionOption[];
}

export interface CodexApprovalResponsePayload {
  decisionId?: string;
  grant?: "allow" | "deny";
  scope?: CodexApprovalScope;
}

export interface CodexLiveTerminalRun {
  threadId: string;
  processId: string;
  callId: string;
  command: string;
  output: string;
  isRunning: boolean;
  updatedAt: number;
}

interface PendingUserInputRequest {
  requestId: string;
  rawRequestId: JsonRpcRequestId;
  threadId: string;
  turnId: string;
  itemId: string;
  isBlocking: boolean;
  responseInFlight?: boolean;
  questions: CodexUserInputQuestion[];
}

interface PendingApprovalDecisionOption extends CodexApprovalDecisionOption {
  decision: unknown;
}

interface PendingApprovalRequest {
  requestId: string;
  rawRequestId: JsonRpcRequestId;
  threadId: string;
  turnId: string | null;
  itemId: string;
  kind: CodexApprovalRequestKind;
  reason: string | null;
  command: string | null;
  cwd: string | null;
  permissions: Record<string, unknown> | null;
  availableDecisions: PendingApprovalDecisionOption[];
  responseInFlight?: boolean;
}

interface AppServerTurnRecord {
  id?: unknown;
  status?: unknown;
  items?: unknown;
}

interface AppServerThreadRecord {
  id?: unknown;
  name?: unknown;
  preview?: unknown;
  cwd?: unknown;
  parentThreadId?: unknown;
  parent_thread_id?: unknown;
  attachedToThreadId?: unknown;
  canAcceptDirectInput?: unknown;
  can_accept_direct_input?: unknown;
  agentPath?: unknown;
  agent_path?: unknown;
  source?: unknown;
  threadSource?: unknown;
  thread_source?: unknown;
  path?: unknown;
  agentNickname?: unknown;
  agent_nickname?: unknown;
  agentRole?: unknown;
  agent_role?: unknown;
  status?: unknown;
  updatedAt?: unknown;
  updated_at?: unknown;
}

interface AppServerThreadResumeRecord {
  thread?: unknown;
  model?: unknown;
  modelProvider?: unknown;
  serviceTier?: unknown;
  cwd?: unknown;
  reasoningEffort?: unknown;
  instructionSources?: unknown;
  approvalPolicy?: unknown;
}

interface ActiveCodexConfig {
  daybreakEnabled?: boolean;
  model: string | null;
  modelProvider: string | null;
  reasoningEffort: CodexReasoningEffort | null;
  serviceTier: CodexServiceTier | null;
  approvalPolicy: string | null;
  sandboxMode: string | null;
  providerBaseUrl: string | null;
  mcpServerNames?: string[];
}

interface ProviderRequestConfig {
  baseUrl: string | null;
  envKey: string | null;
  experimentalBearerToken: string | null;
  headers: Record<string, string>;
  envHeaders: Record<string, string>;
  queryParams: Record<string, string>;
}

interface CodexAuthFileStatus {
  authMode: CodexAuthMode | null;
  apiKey: string | null;
}

interface CodexAuthFileCredentials {
  authMode: CodexAuthMode | null;
  token: string | null;
}

const DEFAULT_CODEX_AGENT_WAIT_CONFIG: CodexAgentWaitConfig = {
  minTimeoutMs: 10_000,
  maxTimeoutMs: 3_600_000,
  defaultTimeoutMs: 30_000,
};

export interface CodexTurnFileDiff {
  path: string;
  diff: string;
  kind: string;
}

export interface CodexLastTurnDiff {
  threadId: string;
  turnId: string | null;
  files: CodexTurnFileDiff[];
}

export class CodexAppServerRpcError extends Error {
  public readonly code: number;
  public readonly data: unknown;

  public constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "CodexAppServerRpcError";
    this.code = code;
    this.data = data;
  }
}

export class CodexAppServerTransportError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "CodexAppServerTransportError";
  }
}

export class CodexSharedConnectionClosedError extends CodexAppServerTransportError {
  constructor() {
    super("shared app-server connection closed");
    this.name = "CodexSharedConnectionClosedError";
  }
}

interface PendingRequest {
  timer: NodeJS.Timeout;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

interface ReadCacheEntry<T> {
  value: T;
  expiresAt: number;
}

function sanitizeAppServerJsonText(text: string): string {
  let result = "";
  let inString = false;
  let escapeNext = false;

  for (const char of text) {
    if (inString) {
      if (escapeNext) {
        result += char;
        escapeNext = false;
        continue;
      }

      if (char === "\\") {
        result += char;
        escapeNext = true;
        continue;
      }

      if (char === '"') {
        result += char;
        inString = false;
        continue;
      }

      const code = char.charCodeAt(0);
      if (code <= 0x1f) {
        if (char === "\n") {
          result += "\\n";
        } else if (char === "\r") {
          result += "\\r";
        } else if (char === "\t") {
          result += "\\t";
        } else {
          result += `\\u${code.toString(16).padStart(4, "0")}`;
        }
        continue;
      }

      result += char;
      continue;
    }

    result += char;
    if (char === '"') {
      inString = true;
    }
  }

  return result;
}

function parseAppServerJsonMessage(
  text: string,
): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    const sanitized = sanitizeAppServerJsonText(text);
    if (sanitized === text) {
      console.error(
        `[codex-deck] failed to parse app-server stdout message: ${text.slice(0, 200)}`,
      );
      return null;
    }

    try {
      const parsed = JSON.parse(sanitized);
      console.warn(
        "[codex-deck] recovered app-server stdout message containing raw control characters",
      );
      return parsed && typeof parsed === "object"
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      console.error(
        `[codex-deck] failed to parse sanitized app-server stdout message: ${sanitized.slice(0, 200)}`,
      );
      return null;
    }
  }
}

class AppServerStdoutMessageParser {
  private readonly decoder = new StringDecoder("utf8");
  // Scan each chunk directly. Appending to and then indexing a growing
  // string copies the whole partial response for every chunk of plugin/list.
  private readonly fragments: string[] = [];
  private depth = 0;
  private inString = false;
  private escapeNext = false;

  public push(chunk: Buffer | string): Record<string, unknown>[] {
    const text = typeof chunk === "string" ? chunk : this.decoder.write(chunk);
    return this.pushText(text);
  }

  public finish(): Record<string, unknown>[] {
    const trailing = this.decoder.end();
    const messages = trailing ? this.pushText(trailing) : [];
    this.reset();
    return messages;
  }

  public reset(): void {
    this.fragments.length = 0;
    this.depth = 0;
    this.inString = false;
    this.escapeNext = false;
  }

  private pushText(text: string): Record<string, unknown>[] {
    if (!text) {
      return [];
    }

    const messages: Record<string, unknown>[] = [];
    let start = this.depth > 0 ? 0 : -1;

    for (let i = 0; i < text.length; i++) {
      const char = text[i];

      if (start === -1) {
        if (char === "{") {
          start = i;
          this.depth = 1;
          this.inString = false;
          this.escapeNext = false;
        }
        continue;
      }

      if (this.inString) {
        if (this.escapeNext) {
          this.escapeNext = false;
        } else if (char === "\\") {
          this.escapeNext = true;
        } else if (char === '"') {
          this.inString = false;
        }
        continue;
      }

      if (char === '"') {
        this.inString = true;
        continue;
      }

      if (char === "{") {
        this.depth += 1;
        continue;
      }

      if (char === "}") {
        this.depth -= 1;
        if (this.depth === 0) {
          this.fragments.push(text.slice(start, i + 1));
          const raw = this.fragments.join("");
          this.fragments.length = 0;
          start = -1;
          const parsed = parseAppServerJsonMessage(raw);
          if (parsed) {
            messages.push(parsed);
          }
        }
      }
    }

    if (start !== -1) this.fragments.push(text.slice(start));

    return messages;
  }
}

function createReadCoalescer() {
  const cache = new Map<string, ReadCacheEntry<unknown>>();
  const inFlight = new Map<string, Promise<unknown>>();

  return {
    async getOrLoad<T>(
      key: string,
      ttlMs: number,
      loader: () => Promise<T>,
    ): Promise<T> {
      if (ttlMs > 0) {
        const cached = cache.get(key);
        if (cached && cached.expiresAt > Date.now()) {
          return cached.value as T;
        }
        if (cached) {
          cache.delete(key);
        }
      }

      const existing = inFlight.get(key);
      if (existing) {
        return existing as Promise<T>;
      }

      const promise: Promise<T> = (async () => {
        try {
          const value = await loader();
          if (ttlMs > 0) {
            cache.set(key, {
              value,
              expiresAt: Date.now() + ttlMs,
            });
          }
          return value;
        } finally {
          inFlight.delete(key);
        }
      })();

      inFlight.set(key, promise);
      return promise;
    },

    clearKey(key: string): void {
      cache.delete(key);
      inFlight.delete(key);
    },

    clearMatching(matcher: (key: string) => boolean): void {
      for (const key of cache.keys()) {
        if (matcher(key)) {
          cache.delete(key);
        }
      }
      for (const key of inFlight.keys()) {
        if (matcher(key)) {
          inFlight.delete(key);
        }
      }
    },
  };
}

interface SpawnSpec {
  command: string;
  args: string[];
  shell?: boolean;
}

interface CodexAppServerClientOptions {
  executablePath?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  requestTimeoutMs?: number;
  userAgent?: string;
  /** Client version reported to app-server; defaults to `codex --version`. */
  clientVersion?: string;
  /** null disables discovery; a path overrides the selected home's socket. */
  sharedSocketPath?: string | null;
  /**
   * The home's proxy as the settings have it now, read on each use. Unlike
   * proxy variables in `env`, a change applies without a new client: the
   * app-server restarts before the next turn once no turn runs.
   */
  proxy?: () => CodexDeckProxyConfig | undefined;
  readOnly?: boolean;
  /** Called whenever the sessions this app-server holds change. */
  onHeldThreadsChanged?: () => void;
  onHomeActivityChanged?: () => void;
}

export class CodexAppServerClient {
  private readonly executablePath: string;
  private readonly cwd: string | undefined;
  private readonly env: NodeJS.ProcessEnv | undefined;
  private readonly requestTimeoutMs: number;
  private readonly userAgent: string;
  private readonly configuredClientVersion: string | null;
  private serverUserAgent: string | null = null;
  private codexTuiMcpServer: CodexTuiMcpServer | null = null;
  private codexTuiMcpStart: Promise<CodexTuiMcpServer | null> | null = null;
  private codexTuiMcpGeneration = 0;
  private readonly codexTuiWorktreeOperations = new Map<
    string,
    {
      threadId: string;
      startedAt: number;
      settled: boolean;
      value?: Record<string, unknown>;
      error?: string;
    }
  >();
  private readonly rolloutOriginatorChecked = new Set<string>();
  private readonly sharedSocketPath: string | null | undefined;
  private readonly readProxy: (() => CodexDeckProxyConfig | undefined) | null;
  private readonly readOnly: boolean;

  private process: ChildProcessWithoutNullStreams | null = null;
  /** The proxy variables the running app-server (or shared socket) got. */
  private connectedProxyKey: string | null = null;
  private sharedSocket: WebSocket | null = null;
  private connectionInFlight: Promise<void> | null = null;
  private readonly sharedThreadSubscriptions = new Set<string>();
  private stderrReader: ReadlineInterface | null = null;
  private readonly stdoutMessageParser = new AppServerStdoutMessageParser();
  private initialized = false;
  private serverFailed = false;
  /** A send, review, compact or queue action may precede turn/started. */
  private readonly startingTurns = new Map<string, number>();
  private turnStartRevision = 0;
  private readonly onHomeActivityChanged?: () => void;
  private initializeInFlight: Promise<void> | null = null;
  private requestId = 0;
  private pending = new Map<number, PendingRequest>();
  private pendingUserInputRequests = new Map<string, PendingUserInputRequest>();
  private pendingApprovalRequests = new Map<string, PendingApprovalRequest>();
  private pendingElicitations = new Map<
    string,
    {
      request: CodexElicitationRequest;
      rawRequestId: JsonRpcRequestId;
      responseInFlight: boolean;
    }
  >();
  private operationalNotifications = new OperationalNotificationStore();
  public listOperationalNotifications(
    threadId?: string | null,
  ): CodexOperationalNotification[] {
    return this.operationalNotifications.list(threadId);
  }

  private hookRuns = new HookRunStore();
  public listHookRuns(threadId: string): CodexHookRun[] {
    return this.hookRuns.list(threadId);
  }

  private backgroundTerminalChangeId = 0;
  private liveTerminalRunsByThread = new Map<
    string,
    Map<string, CodexLiveTerminalRun>
  >();
  private liveTerminalProcessByItemByThread = new Map<
    string,
    Map<string, string>
  >();
  private liveTerminalPendingDeltaByItemByThread = new Map<
    string,
    Map<string, string>
  >();
  private appServerEventListeners = new Set<
    (event: CodexAppServerEvent) => void
  >();
  private readonly readCoalescer = createReadCoalescer();
  private readonly liveActiveTurnIdsByThread = new Map<string, string>();
  /** Keep the user's choices across an empty thread replacement until the first turn. */
  private readonly newlyStartedThreads = new Map<
    string,
    { worktree?: WorktreeBinding; permissions?: CodexPermissionSelection }
  >();
  /** Sessions this app-server holds (see `CodexHeldThread`). */
  private readonly heldThreads = new Map<string, "idle" | "active" | "error">();
  // Other homes only see the activity feed, not the selected home's thread
  // summaries. Keep known names while held, without reading any extra threads.
  private readonly heldThreadNames = new Map<string, string>();
  /** Held sessions asked to stop that have not unloaded yet. */
  private readonly releasingThreadIds = new Set<string>();
  /**
   * Sessions whose send or Start was refused because another program has
   * them open; cleared once one opens here.
   */
  private readonly heldElsewhereThreadIds = new Set<string>();
  private readonly heldThreadListeners = new Set<() => void>();
  private authFileFingerprint: string | null = null;
  private authReloadInFlight: Promise<void> | null = null;
  /** Once the shared daemon's auth is stale, keep using a dedicated server. */
  private sharedAppServerDisabled = false;
  private lastKnownProviderId: string | null = null;
  private lastKnownProviderBaseUrl: string | null = null;
  private providerReloadInFlight: Promise<void> | null = null;
  private proxyReloadInFlight: Promise<void> | null = null;
  /** A proxy change whose restart already waits for a turn, logged once. */
  private deferredProxyKey: string | null = null;
  private appServerRestartInFlight: Promise<boolean> | null = null;
  // Client-provided dynamic tools (`codex_deck` namespace); see api/codex-dynamic-tools.ts.
  private readonly dynamicTools = new CodexDeckDynamicToolHost({
    request: (method, params) => this.request(method, params),
    setThreadName: (threadId, name) => this.setThreadName(threadId, name),
    archiveThread: (threadId) => this.archiveThread(threadId),
  });

  public constructor(options: CodexAppServerClientOptions = {}) {
    this.readOnly = options.readOnly === true;
    this.executablePath =
      options.executablePath?.trim() || resolveCodexExecutablePath();
    this.cwd = options.cwd;
    this.env = options.env ? { ...options.env } : undefined;
    this.requestTimeoutMs =
      options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.userAgent = options.userAgent ?? "codex-deck/0.2.4";
    this.configuredClientVersion =
      typeof options.clientVersion === "string" && options.clientVersion.trim()
        ? options.clientVersion.trim()
        : null;
    this.sharedSocketPath = options.sharedSocketPath;
    this.readProxy = options.proxy ?? null;
    this.onHomeActivityChanged = options.onHomeActivityChanged;
    if (options.onHeldThreadsChanged)
      this.heldThreadListeners.add(options.onHeldThreadsChanged);
  }

  public listRetainedWarnings(
    threadId?: string | null,
  ): CodexOperationalNotification[] {
    return retainedWarnings(
      this.operationalNotifications.listWarnings(threadId),
    );
  }
  public getConfigDiagnostics(
    threadId?: string | null,
  ): Promise<ConfigDiagnostics> {
    return readConfigDiagnostics(
      (method, params) => this.request(method, params),
      threadId,
    );
  }

  public getDaybreak(
    threadId: string,
    model?: string | null,
  ): Promise<DaybreakState> {
    return readDaybreak(
      (method, params) =>
        this.requestNativeThread(
          method,
          params,
          method === "experimentalFeature/list" ? threadId : null,
        ),
      threadId,
      model,
    );
  }
  public async setDaybreak(
    threadId: string,
    enabled: boolean,
    model?: string | null,
  ): Promise<DaybreakState> {
    const state = await this.getDaybreak(threadId, model);
    if (enabled) selectCyberProgram(state, true, model || state.model);
    await this.request("thread/metadata/update", {
      threadId,
      daybreakEnabled: enabled,
    });
    this.notifyNativeState("daybreak", threadId);
    return { ...state, enabled };
  }
  private async applyDaybreakToTurn(
    threadId: string,
    params: Record<string, unknown>,
    config: ActiveCodexConfig,
  ): Promise<void> {
    let thread: Record<string, unknown> | null = null;
    try {
      thread = asRecord(
        asRecord(
          await this.request("thread/read", { threadId, includeTurns: false }),
        )?.thread,
      );
    } catch (error) {
      if (
        !(
          error instanceof CodexAppServerRpcError &&
          (error.code === -32601 || shouldRetryAfterResume(error))
        )
      )
        throw error;
      // A new thread may not have a persisted rollout yet. Its configured
      // default still applies; old servers retain their automatic behavior.
    }
    const enabled =
      typeof thread?.daybreakEnabled === "boolean"
        ? thread.daybreakEnabled
        : config.daybreakEnabled;
    if (enabled === undefined || thread?.ephemeral === true) return;
    const collaboration = asRecord(params.collaborationMode);
    const settings = asRecord(collaboration?.settings);
    const model =
      asString(settings?.model) ||
      asString(params.model) ||
      asString(thread?.model) ||
      config.model;
    const state = await readDaybreak(
      (method, payload) =>
        method === "thread/read" && thread
          ? Promise.resolve({ thread })
          : this.requestNativeThread(
              method,
              payload,
              method === "experimentalFeature/list" ? threadId : null,
            ),
      threadId,
      model,
      config.modelProvider,
    );
    const program = selectCyberProgram(
      { ...state, enabled },
      enabled,
      model || state.model,
    );
    if (program) params.cyberAccessProgram = program;
  }

  public listExperimentalFeatures(
    threadId?: string | null,
  ): Promise<ExperimentalFeature[]> {
    return readExperimentalFeatures(
      (method, params) => this.requestNativeThread(method, params, threadId),
      threadId,
    );
  }
  public writeExperimentalFeatures(
    threadId: string | null,
    updates: Record<string, boolean>,
  ): Promise<ExperimentalWriteResult> {
    return writeExperimentalFeatures(
      (method, params) =>
        this.requestNativeThread(
          method,
          params,
          method === "experimentalFeature/list" ? threadId : null,
        ),
      threadId,
      updates,
      () => {
        this.readCoalescer.clearMatching(() => true);
        this.notifyNativeState("experimental");
        this.notifyNativeState("diagnostics");
        this.notifyNativeState("daybreak");
      },
    );
  }

  private worktrees = new WorktreeService({
    codexHome: () => this.env?.CODEX_HOME || getCodexDir(),
    // The managed pool is a host preference. Project config cannot redirect it.
    readDesktopConfig: async () => {
      const result = asRecord(
        await this.request("config/read", { includeLayers: false }),
      );
      return asRecord(asRecord(result?.config)?.desktop);
    },
    readProjects: async (cwd) => {
      const result = asRecord(
        await this.request("config/read", { includeLayers: false, cwd }),
      );
      return asRecord(asRecord(result?.config)?.projects);
    },
    listAgents: (id) => this.listAgentThreads(id),
    getThreadSummary: (id) => this.getThreadSummary(id),
    forkThread: (id, options) => this.forkThread(id, options),
    createThread: (cwd, settings) => this.startThread({ cwd, ...settings }),
    isEmptyThread: (id) => this.newlyStartedThreads.has(id),
    onNewOwner: (id, binding) => {
      const pending = this.newlyStartedThreads.get(id);
      if (pending) pending.worktree = binding;
    },
    readOwner: async (id) => {
      const result = await this.readThread(id, false);
      const path = asTrimmedString(asRecord(asRecord(result)?.thread)?.path);
      if (!path) return null;
      const home = this.env?.CODEX_HOME || getCodexDir();
      const rollout = await realpath(await resolveRolloutSource(path));
      const archived = isPathWithinDirectory(
        rollout,
        join(await realpath(home), "archived_sessions"),
      );
      return { ...extractThreadSummaryFromResult(result), archived };
    },
    hasQueuedInput: async (id) =>
      (await this.listThreadQueue(id)).items.length > 0,
    archiveThread: (id) => this.archiveThread(id),
    hasBackgroundTerminals: async (id) =>
      (await this.listBackgroundTerminals(id)).length > 0,
    notify: () => this.notifyNativeState("worktrees"),
  });
  public createWorkspaceThread: WorktreeService["createSession"] = (input) =>
    this.worktrees.createSession(input);
  public listWorktrees(
    threadId: string | null,
    cwd?: string | null,
  ): Promise<CodexWorktreeList> {
    return this.worktrees.list(threadId, cwd);
  }
  public startWorktree(
    threadId: string,
    mode: CodexWorktreeMode,
    cwd?: string | null,
  ): Promise<CodexWorktreeStartResult> {
    return this.worktrees.start(threadId, mode, cwd);
  }
  public removeWorktree(
    threadId: string | null,
    root: string,
    cwd?: string | null,
  ): Promise<{ message: string }> {
    return this.worktrees.remove(threadId, root, cwd);
  }
  private guardianReviews = new GuardianReviewStore(
    (method, params, threadId) =>
      this.requestNativeThread(method, params, threadId),
    (id) => this.notifyNativeState("guardian", id),
  );
  public readGuardianReviews(threadId: string): CodexGuardianSnapshot {
    return this.guardianReviews.snapshot(threadId);
  }
  public approveGuardianDenial(
    threadId: string,
    reviewId: string,
  ): Promise<CodexGuardianSnapshot> {
    return this.guardianReviews.approveDenial(threadId, reviewId);
  }
  private permissions = new PermissionManager(
    (method, params, threadId) =>
      this.requestNativeThread(method, params, threadId),
    (id) => this.notifyNativeState("permissions", id),
    (id) => this.inspectThreadForPermissions(id),
  );
  public readPermissions(
    threadId: string,
    options?: PermissionReadOptions,
  ): Promise<CodexPermissionSnapshot> {
    return this.permissions.read(threadId, options);
  }
  public previewPermissions(
    cwd: string | null,
  ): Promise<CodexPermissionSnapshot> {
    return this.permissions.preview(cwd);
  }
  // A metadata-only `thread/read`, never resuming: loading a thread here
  // would take its writer from a Codex CLI that has it open.
  private async inspectThreadForPermissions(
    threadId: string,
  ): Promise<{ loaded: boolean; path: string | null }> {
    if (
      this.newlyStartedThreads.has(threadId) ||
      this.sharedThreadSubscriptions.has(threadId)
    )
      return { loaded: true, path: null };
    const thread = asRecord(
      asRecord(
        await this.request("thread/read", { threadId, includeTurns: false }),
      )?.thread,
    );
    const status = toThreadRuntimeStatus(thread?.status);
    return {
      loaded: status !== "notLoaded" && status !== "unknown",
      path: asTrimmedString(thread?.path) ?? null,
    };
  }
  public async applyPermissions(
    threadId: string,
    selection: CodexPermissionSelection,
  ): Promise<CodexPermissionSnapshot> {
    const snapshot = await this.permissions.apply(threadId, selection);
    const pending = this.newlyStartedThreads.get(threadId);
    if (pending) pending.permissions = selection;
    return snapshot;
  }
  private recaps = new RecapManager(
    (method, params) => this.request(method, params),
    (id) => this.notifyNativeState("recap", id),
  );
  /** Per-thread developer context re-attached after compaction. */
  private readonly threadContexts = new ThreadContextStore(() =>
    join(this.env?.CODEX_HOME || getCodexDir(), "codex-deck", "thread-context"),
  );

  public readonly organization = new CodexOrganizationService({
    rpc: (method, params) => this.request(method, params),
    notify: (scope, id) => this.notifyNativeState(scope, id),
  });
  public getRecap(threadId: string): ConversationRecap | null {
    return this.recaps.get(threadId);
  }
  private realtimeVoice = new RealtimeVoiceManager({
    rpc: (method, params) => this.request(method, params),
    threadRpc: (method, params, id) =>
      this.requestNativeThread(method, params, id),
    notify: (id) => this.notifyNativeState("voice", id),
    historyChanged: (id) => this.notifyNativeState("voice-history", id),
  });
  public getRealtimeVoice(): RealtimeVoiceManager {
    return this.realtimeVoice;
  }
  public startRecap(threadId: string, history: string): ConversationRecap {
    return this.recaps.start(threadId, history);
  }

  public readUsageDashboard(
    threadId?: string | null,
  ): Promise<UsageDashboardSnapshot> {
    return readUsageDashboard(
      (method, params) => this.request(method, params),
      threadId,
    );
  }
  public async consumeResetCredit(
    idempotencyKey: string,
    creditId?: string | null,
  ): Promise<{ outcome: string }> {
    if (!idempotencyKey.trim())
      throw new Error("A reset attempt ID is required");
    const result = nativeRecord(
      await this.request("account/rateLimitResetCredit/consume", {
        idempotencyKey,
        ...(creditId ? { creditId } : {}),
      }),
    );
    if (
      !["reset", "nothingToReset", "noCredit", "alreadyRedeemed"].includes(
        String(result.outcome),
      )
    )
      throw new Error("Invalid reset-credit response");
    this.notifyNativeState("usage");
    return { outcome: String(result.outcome) };
  }

  private extensions = new CodexExtensions(
    async (method, params, options = {}) => {
      await this.reloadAuthIfChanged();
      if (!options.timeoutMs)
        return this.requestNativeThread(method, params ?? {}, options.threadId);
      await this.ensureConnected();
      await this.ensureInitialized();
      return this.requestRaw(method, params ?? {}, options.timeoutMs);
    },
    (scope, threadId) => this.notifyNativeState(scope, threadId ?? null),
  );
  public getExtensions(): CodexExtensions {
    return this.extensions;
  }

  private mcpUpdates: McpRuntimeUpdate[] = [];
  // OAuth completion carries the login ID, but may omit the environment.
  private mcpLoginScopes = new Map<string, string | null>();
  private notifyNativeState(
    scope: NativeScope,
    threadId: string | null = null,
  ) {
    this.emitAppServerEvent({
      type: "native_state_changed",
      scope,
      threadId,
      revision: randomUUID(),
    });
  }
  private async requestNativeThread(
    method: string,
    params: Record<string, unknown>,
    threadId?: string | null,
  ): Promise<unknown> {
    if (threadId) {
      await this.ensureConnected();
      await this.ensureInitialized();
      if (
        this.sharedSocket &&
        !this.newlyStartedThreads.has(threadId) &&
        !this.sharedThreadSubscriptions.has(threadId)
      )
        await this.resumeThread(threadId);
    }
    try {
      return await this.request(method, params);
    } catch (error) {
      if (!threadId || !shouldRetryAfterResume(error)) throw error;
      await this.resumeThread(threadId);
      return this.request(method, params);
    }
  }
  private threadQueueRpc(threadId: string): NativeRpc {
    // Queue reads/edits go to the thread store and need no resume; only
    // thread/queue/start needs the thread loaded on this app-server.
    return async (method, params) => {
      try {
        return await this.request(method, params);
      } catch (error) {
        if (
          !(error instanceof CodexAppServerRpcError) ||
          !/resume the thread before/i.test(error.message)
        )
          throw error;
        await this.resumeThread(threadId);
        return this.request(method, params);
      }
    };
  }
  public listThreadQueue(threadId: string): Promise<CodexThreadQueueSnapshot> {
    return threadQueue.listThreadQueue(this.threadQueueRpc(threadId), threadId);
  }
  public async mutateThreadQueue<T>(
    threadId: string,
    work: (rpc: NativeRpc) => Promise<T>,
  ): Promise<T> {
    this.clearThreadStateCache(threadId);
    try {
      return await this.withTurnStart(threadId, () =>
        work(this.threadQueueRpc(threadId)),
      );
    } finally {
      this.clearThreadStateCache(threadId);
      // thread/queue/changed only reaches subscribed connections.
      this.notifyNativeState("queue", threadId);
    }
  }
  public async listMcpServers(
    threadId?: string | null,
  ): Promise<McpInventorySnapshot> {
    const id = threadId?.trim() || null;
    const servers = await nativePages<McpServerInventory>(
      (method, params) => this.requestNativeThread(method, params, id),
      "mcpServerStatus/list",
      { ...(id ? { threadId: id } : {}), detail: "full" },
    );
    for (const server of servers) {
      if (
        typeof server?.name !== "string" ||
        !server.tools ||
        typeof server.tools !== "object" ||
        !Array.isArray(server.resources) ||
        !Array.isArray(server.resourceTemplates)
      )
        throw new Error("Invalid MCP server inventory");
    }
    return {
      servers,
      updates: this.mcpUpdates
        .filter((update) => !update.threadId || update.threadId === id)
        .map((update) => {
          const scope = update.loginId
            ? this.mcpLoginScopes.get(update.loginId)
            : undefined;
          return scope === undefined
            ? update
            : { ...update, environmentId: scope };
        }),
    };
  }
  /** `mcpServer/resource/read` scoped to the originating tool call. */
  public async readMcpAppResource(input: {
    threadId: string;
    server: string;
    uri: string;
    originCallId: string;
    environmentId?: string | null;
    meta?: Record<string, unknown>;
  }): Promise<unknown> {
    return this.requestNativeThread(
      "mcpServer/resource/read",
      {
        threadId: input.threadId,
        server: input.server,
        uri: input.uri,
        originCallId: input.originCallId,
        ...(input.environmentId != null
          ? { environmentId: input.environmentId }
          : {}),
        ...(input.meta ? { _meta: input.meta } : {}),
      },
      input.threadId,
    );
  }
  public async callMcpServerTool(input: {
    threadId: string;
    server: string;
    environmentId?: string | null;
    tool: string;
    arguments: Record<string, unknown>;
  }): Promise<unknown> {
    return this.requestNativeThread(
      "mcpServer/tool/call",
      {
        threadId: input.threadId,
        server: input.server,
        ...(input.environmentId != null
          ? { environmentId: input.environmentId }
          : {}),
        tool: input.tool,
        arguments: input.arguments,
      },
      input.threadId,
    );
  }
  public async loginMcpServer(
    name: string,
    threadId?: string | null,
    environmentId?: string | null,
  ): Promise<{ authorizationUrl: string; loginId?: string }> {
    const result = nativeRecord(
      await this.requestNativeThread(
        "mcpServer/oauth/login",
        {
          name: name.trim(),
          ...(threadId ? { threadId } : {}),
          ...(environmentId != null ? { environmentId } : {}),
        },
        threadId,
      ),
    );
    if (
      typeof result.authorizationUrl !== "string" ||
      !/^https?:\/\//i.test(result.authorizationUrl)
    )
      throw new Error("Invalid MCP authorization URL");
    if (typeof result.loginId === "string") {
      this.mcpLoginScopes.set(result.loginId, environmentId ?? null);
      if (this.mcpLoginScopes.size > 256) {
        const oldest = this.mcpLoginScopes.keys().next().value;
        if (oldest !== undefined) this.mcpLoginScopes.delete(oldest);
      }
    }
    this.notifyNativeState("mcp", threadId || null);
    return {
      authorizationUrl: result.authorizationUrl,
      ...(typeof result.loginId === "string"
        ? { loginId: result.loginId }
        : {}),
    };
  }
  public async reloadMcpServers(): Promise<void> {
    await this.request("config/mcpServer/reload", {});
    this.mcpUpdates = [];
    this.notifyNativeState("mcp");
    this.notifyNativeState("diagnostics");
  }
  /** The `[mcp_servers]` tables of the effective home config, by name. */
  public async readMcpServerConfigs(): Promise<
    Record<string, Record<string, unknown>>
  > {
    const result = asRecord(
      await this.request("config/read", { includeLayers: false }),
    );
    const servers = asRecord(asRecord(result?.config)?.mcp_servers) ?? {};
    const entries: Record<string, Record<string, unknown>> = {};
    for (const [name, value] of Object.entries(servers)) {
      const entry = asRecord(value);
      if (entry) entries[name] = entry;
    }
    return entries;
  }
  /**
   * Writes (or, with `null`, removes) `[mcp_servers.<name>]` in the user
   * config.toml through Codex's own editor, then reloads MCP servers.
   */
  public async writeMcpServerConfig(
    name: string,
    value: Record<string, unknown> | null,
  ): Promise<void> {
    if (!MCP_SERVER_CONFIG_NAME.test(name)) {
      throw new Error(`Invalid MCP server name: ${name}`);
    }
    const result = asRecord(
      await this.request("config/value/write", {
        keyPath: `mcp_servers.${name}`,
        value,
        mergeStrategy: "replace",
      }),
    );
    if (!asTrimmedString(result?.status)) {
      throw new CodexAppServerTransportError(
        "Invalid config/value/write response from codex app-server",
      );
    }
    await this.reloadMcpServers();
  }

  public async listModels(
    limit = DEFAULT_MODEL_LIMIT,
  ): Promise<CodexModelOption[]> {
    return this.readCoalescer.getOrLoad(
      `models:${limit}`,
      MODELS_CACHE_TTL_MS,
      async () => {
        const result = await this.request("model/list", { limit });
        if (!result || typeof result !== "object") {
          throw new CodexAppServerTransportError(
            "Invalid model/list response from codex app-server",
          );
        }

        const data = (result as { data?: unknown }).data;
        if (!Array.isArray(data)) {
          throw new CodexAppServerTransportError(
            "Missing model data in codex app-server response",
          );
        }

        const models: CodexModelOption[] = [];

        for (const entry of data) {
          if (!entry || typeof entry !== "object") {
            continue;
          }

          const record = entry as Record<string, unknown>;
          const fallbackModelName = asString(record.model)?.trim();
          const id = asString(record.id)?.trim() || fallbackModelName;
          if (!id) {
            continue;
          }

          const supported = collectSupportedReasoningEfforts(
            record.supportedReasoningEfforts,
          );

          models.push({
            id,
            displayName: asString(record.displayName)?.trim() || id,
            description: asString(record.description)?.trim() || "",
            isDefault: record.isDefault === true,
            hidden: record.hidden === true,
            defaultReasoningEffort: toReasoningEffort(
              record.defaultReasoningEffort,
            ),
            supportedReasoningEfforts: supported,
            ...(Array.isArray(record.inputModalities)
              ? {
                  inputModalities: record.inputModalities.filter(
                    (entry): entry is string => typeof entry === "string",
                  ),
                }
              : {}),
            ...(modelServiceTiers(record) !== undefined
              ? {
                  serviceTiers: modelServiceTiers(record),
                  defaultServiceTier: asString(record.defaultServiceTier),
                }
              : {}),
          });
        }

        if (models.some((model) => model.serviceTiers !== undefined)) {
          const [config, requirements] = await Promise.all([
            this.request("config/read", { includeLayers: false }),
            this.request("configRequirements/read", {}).catch((error) => {
              if (
                error instanceof CodexAppServerRpcError &&
                error.code === -32601
              )
                return {};
              throw error;
            }),
          ]);
          for (const model of models) {
            if (!model.serviceTiers) continue;
            model.serviceTiers = constrainServiceTiers(
              model.serviceTiers,
              config,
              requirements,
            );
            if (
              !model.serviceTiers.some(
                (tier) => tier.id === model.defaultServiceTier,
              )
            )
              model.defaultServiceTier = null;
          }
        }
        return models;
      },
    );
  }

  public async fetchProviderModels(
    cwd?: string | null,
  ): Promise<CodexModelOption[]> {
    await this.reloadAuthIfChanged();

    const normalizedCwd = typeof cwd === "string" ? cwd.trim() : "";
    const configReadResult = await this.request("config/read", {
      includeLayers: false,
      ...(normalizedCwd ? { cwd: normalizedCwd } : {}),
    });
    const providerId =
      extractActiveProviderIdFromConfigReadResult(configReadResult);
    const providerConfig = extractProviderRequestConfig(
      configReadResult,
      providerId,
    );
    const authStatus = extractAuthStatusResult(
      await this.request("getAuthStatus", {
        includeToken: true,
        refreshToken: false,
      }),
    );
    const authFileStatus = this.readCodexAuthFileStatus();
    const effectiveAuthMode = authStatus.authMode ?? authFileStatus.authMode;
    const baseUrl = normalizeProviderBaseUrl(
      providerId,
      providerConfig.baseUrl,
      effectiveAuthMode,
    );
    if (!baseUrl) {
      throw new Error(
        "The active model provider does not define a base_url for model discovery",
      );
    }

    const url = buildProviderModelsUrl(baseUrl, providerConfig.queryParams);
    const headers = new Headers({
      Accept: "application/json",
      "User-Agent": this.serverUserAgent ?? this.userAgent,
      originator: "codex-tui",
      ...providerConfig.headers,
    });
    for (const [headerName, envName] of Object.entries(
      providerConfig.envHeaders,
    )) {
      const value = readNonEmptyRuntimeEnvVar(envName, this.env);
      if (value) {
        headers.set(headerName, value);
      }
    }

    const configuredProviderApiKey =
      readNonEmptyRuntimeEnvVar(providerConfig.envKey, this.env) ??
      providerConfig.experimentalBearerToken;
    const apiKey =
      configuredProviderApiKey ??
      authStatus.authToken ??
      authFileStatus.apiKey ??
      readNonEmptyRuntimeEnvVar("CODEX_API_KEY", this.env) ??
      readNonEmptyRuntimeEnvVar("OPENAI_API_KEY", this.env);
    const isLoginAuth =
      effectiveAuthMode === "chatgpt" ||
      effectiveAuthMode === "chatgptAuthTokens" ||
      effectiveAuthMode === "agentIdentity";
    if (
      isLoginAuth &&
      !configuredProviderApiKey &&
      !headers.has("authorization") &&
      !headers.has("x-api-key")
    ) {
      throw new Error(
        "Model discovery requires Codex API key authentication and is unavailable in login mode",
      );
    }
    if (apiKey && !headers.has("authorization") && !headers.has("x-api-key")) {
      headers.set("Authorization", `Bearer ${apiKey}`);
    }
    if (!headers.has("authorization") && !headers.has("x-api-key")) {
      throw new Error("No API key is available for provider model discovery");
    }

    // Discovery runs in this process, so it goes through the proxy this
    // home gives its app-server.
    const response = await proxiedFetch(
      proxyConfigFromEnvironment(this.appServerEnvironment()),
      url,
      {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(PROVIDER_MODELS_REQUEST_TIMEOUT_MS),
      },
    );
    const responseText = await response.text();
    const payload = parseProviderModelsPayload(responseText);
    if (!response.ok) {
      const detail = getProviderModelsErrorMessage(payload, responseText);
      throw new Error(
        `Model provider request failed with status ${response.status}${detail ? `: ${detail}` : ""}`,
      );
    }

    return normalizeProviderModels(payload);
  }

  public async listCollaborationModes(): Promise<
    CodexCollaborationModeOption[]
  > {
    return this.readCoalescer.getOrLoad(
      "collaboration-modes",
      COLLABORATION_MODES_CACHE_TTL_MS,
      async () => {
        const result = await this.request("collaborationMode/list", {});
        if (!result || typeof result !== "object") {
          throw new CodexAppServerTransportError(
            "Invalid collaborationMode/list response from codex app-server",
          );
        }

        const data = (result as { data?: unknown }).data;
        if (!Array.isArray(data)) {
          throw new CodexAppServerTransportError(
            "Missing collaboration mode data in codex app-server response",
          );
        }

        const modes: CodexCollaborationModeOption[] = [];

        for (const entry of data) {
          if (!entry || typeof entry !== "object") {
            continue;
          }

          const record = entry as Record<string, unknown>;
          const mode = asString(record.mode)?.trim();
          if (!mode) {
            continue;
          }

          const reasoningEffort = toReasoningEffort(
            record.reasoning_effort ?? record.reasoningEffort,
          );

          modes.push({
            mode,
            name: asString(record.name)?.trim() || mode,
            model: asNullableString(record.model),
            ...(reasoningEffort ? { reasoningEffort } : {}),
            developerInstructions: asNullableString(
              record.developer_instructions ?? record.developerInstructions,
            ),
          });
        }

        return modes;
      },
    );
  }

  public async getAgentWaitConfig(
    cwd?: string | null,
  ): Promise<CodexAgentWaitConfig> {
    const result = await this.request("config/read", {
      includeLayers: false,
      ...(typeof cwd === "string" && cwd.trim() ? { cwd: cwd.trim() } : {}),
    });
    return extractAgentWaitConfigFromConfigReadResult(result);
  }

  public async listSkills(
    input: CodexSkillsListInput,
  ): Promise<CodexSkillsListEntry[]> {
    const cwd = input.cwd.trim();
    if (!cwd) {
      throw new Error("cwd is required");
    }

    const result = await this.request("skills/list", {
      cwds: [cwd],
      forceReload: input.forceReload === true,
    });
    if (!result || typeof result !== "object") {
      throw new CodexAppServerTransportError(
        "Invalid skills/list response from codex app-server",
      );
    }

    const data = (result as { data?: unknown }).data;
    if (!Array.isArray(data)) {
      throw new CodexAppServerTransportError(
        "Missing skills data in codex app-server response",
      );
    }

    const entries: CodexSkillsListEntry[] = [];
    for (const entryValue of data) {
      const entryRecord = asRecord(entryValue);
      if (!entryRecord) {
        continue;
      }

      const skills: CodexSkillMetadata[] = [];
      const skillValues = Array.isArray(entryRecord.skills)
        ? entryRecord.skills
        : [];
      for (const skillValue of skillValues) {
        const skillRecord = asRecord(skillValue);
        if (!skillRecord) {
          continue;
        }

        const name = asTrimmedString(skillRecord.name);
        const path = asTrimmedString(skillRecord.path);
        if (!name || !path) {
          continue;
        }

        const interfaceRecord = asRecord(skillRecord.interface);
        const dependenciesRecord = asRecord(skillRecord.dependencies);
        const toolDependencies: CodexSkillToolDependency[] = [];
        if (dependenciesRecord && Array.isArray(dependenciesRecord.tools)) {
          for (const toolValue of dependenciesRecord.tools) {
            const toolRecord = asRecord(toolValue);
            if (!toolRecord) {
              continue;
            }

            const type = asTrimmedString(toolRecord.type);
            const value = asTrimmedString(toolRecord.value);
            if (!type || !value) {
              continue;
            }

            toolDependencies.push({
              type,
              value,
              description: asNullableString(toolRecord.description),
              transport: asNullableString(toolRecord.transport),
              command: asNullableString(toolRecord.command),
              url: asNullableString(toolRecord.url),
            });
          }
        }

        skills.push({
          name,
          description: asString(skillRecord.description)?.trim() || "",
          shortDescription: asNullableString(
            skillRecord.shortDescription ?? skillRecord.short_description,
          ),
          interface: interfaceRecord
            ? {
                displayName: asNullableString(interfaceRecord.displayName),
                shortDescription: asNullableString(
                  interfaceRecord.shortDescription ??
                    interfaceRecord.short_description,
                ),
                iconSmall: asNullableString(
                  interfaceRecord.iconSmall ?? interfaceRecord.icon_small,
                ),
                iconLarge: asNullableString(
                  interfaceRecord.iconLarge ?? interfaceRecord.icon_large,
                ),
                brandColor: asNullableString(
                  interfaceRecord.brandColor ?? interfaceRecord.brand_color,
                ),
                defaultPrompt: asNullableString(
                  interfaceRecord.defaultPrompt ??
                    interfaceRecord.default_prompt,
                ),
              }
            : null,
          dependencies: dependenciesRecord
            ? {
                tools: toolDependencies,
              }
            : null,
          path,
          scope: toSkillScope(skillRecord.scope),
          enabled: skillRecord.enabled !== false,
        });
      }

      const errors: CodexSkillErrorInfo[] = [];
      const errorValues = Array.isArray(entryRecord.errors)
        ? entryRecord.errors
        : [];
      for (const errorValue of errorValues) {
        const errorRecord = asRecord(errorValue);
        if (!errorRecord) {
          continue;
        }
        const path = asTrimmedString(errorRecord.path);
        const message = asTrimmedString(errorRecord.message);
        if (!path || !message) {
          continue;
        }
        errors.push({
          path,
          message,
        });
      }

      entries.push({
        cwd: asTrimmedString(entryRecord.cwd) ?? cwd,
        skills,
        errors,
      });
    }

    return entries;
  }

  public async listHooks(
    input: CodexHooksListInput,
  ): Promise<CodexHooksListEntry[]> {
    const cwd = input.cwd.trim();
    if (!cwd) {
      throw new Error("cwd is required");
    }

    const result = await this.request("hooks/list", {
      cwds: [cwd],
    });
    if (!result || typeof result !== "object") {
      throw new CodexAppServerTransportError(
        "Invalid hooks/list response from codex app-server",
      );
    }

    const data = (result as { data?: unknown }).data;
    if (!Array.isArray(data)) {
      throw new CodexAppServerTransportError(
        "Missing hooks data in codex app-server response",
      );
    }

    return parseHooksListResult(data, cwd);
  }

  public async writeHookState(updates: CodexHookStateUpdate[]): Promise<void> {
    const result = await this.request(
      "config/batchWrite",
      buildHookStateBatchWriteInput(updates),
    );
    const record = asRecord(result);
    const status = asTrimmedString(record?.status);
    if (!status) {
      throw new CodexAppServerTransportError(
        "Invalid config/batchWrite response from codex app-server",
      );
    }
  }

  public async writeSkillConfig(
    path: string,
    enabled: boolean,
  ): Promise<CodexSkillsConfigWriteResult> {
    const normalizedPath = path.trim();
    if (!normalizedPath) {
      throw new Error("path is required");
    }

    const result = await this.request("skills/config/write", {
      path: normalizedPath,
      enabled,
    });
    if (!result || typeof result !== "object") {
      throw new CodexAppServerTransportError(
        "Invalid skills/config/write response from codex app-server",
      );
    }

    const effectiveEnabled = asBoolean(
      (result as { effectiveEnabled?: unknown }).effectiveEnabled,
    );
    if (effectiveEnabled === null) {
      throw new CodexAppServerTransportError(
        "Missing effectiveEnabled in skills/config/write response",
      );
    }

    return {
      effectiveEnabled,
    };
  }

  public async readMemorySettings(
    cwd?: string | null,
  ): Promise<CodexMemoriesSettings> {
    const normalizedCwd = typeof cwd === "string" ? cwd.trim() : "";
    const result = await this.request("config/read", {
      includeLayers: false,
      cwd: normalizedCwd || null,
    });
    return extractMemorySettingsFromConfigReadResult(result);
  }

  public async writeMemorySettings(
    settings: CodexMemoriesSettings,
  ): Promise<CodexMemoriesSettings> {
    await this.writeConfigValue("memories.use_memories", settings.useMemories);
    await this.writeConfigValue(
      "memories.generate_memories",
      settings.generateMemories,
    );
    return {
      useMemories: settings.useMemories,
      generateMemories: settings.generateMemories,
    };
  }

  public async setThreadMemoryMode(
    threadId: string,
    mode: CodexThreadMemoryMode,
  ): Promise<void> {
    const normalizedThreadId = threadId.trim();
    if (!normalizedThreadId) {
      throw new Error("threadId is required");
    }
    if (mode !== "enabled" && mode !== "disabled") {
      throw new Error("mode is invalid");
    }

    await this.request("thread/memoryMode/set", {
      threadId: normalizedThreadId,
      mode,
    });
  }

  public async readThreadMemory(threadId: string): Promise<CodexThreadMemory> {
    const id = threadId.trim();
    if (!id) throw new Error("threadId is required");
    const read = () => this.request("thread/memory/read", { threadId: id });
    let result;
    try {
      result = await read();
    } catch (error) {
      if (!shouldRetryAfterResume(error)) throw error;
      await this.resumeThread(id);
      result = await read();
    }
    const record = asRecord(result);
    if (
      !record ||
      (record.summary !== null && typeof record.summary !== "string")
    ) {
      throw new CodexAppServerTransportError(
        "Invalid thread/memory/read response",
      );
    }
    return { summary: record.summary as string | null };
  }

  public async readMemoryStatus(): Promise<CodexMemoryStatus> {
    const record = asRecord(await this.request("memory/status", {}));
    if (
      !record ||
      typeof record.v2Ready !== "boolean" ||
      typeof record.v2ConsolidatedThreads !== "number" ||
      !Number.isSafeInteger(record.v2ConsolidatedThreads) ||
      record.v2ConsolidatedThreads < 0
    ) {
      throw new CodexAppServerTransportError("Invalid memory/status response");
    }
    return {
      v2Ready: record.v2Ready,
      v2ConsolidatedThreads: record.v2ConsolidatedThreads,
    };
  }

  public async resetMemories(): Promise<void> {
    await this.request("memory/reset", {});
  }

  private async resolveClientVersion(): Promise<string> {
    if (this.configuredClientVersion) return this.configuredClientVersion;
    const detected = await detectCodexCliVersion(
      this.executablePath,
      this.env,
      this.cwd,
    );
    // Keep the old fallback if the CLI cannot be probed (for example a test
    // double); normal installs always match the codex binary version.
    return detected ?? "0.2.4";
  }

  private async ensureCodexTuiMcpServer(): Promise<CodexTuiMcpServer | null> {
    if (!this.dynamicTools.isEnabled) return null;
    if (this.codexTuiMcpServer) return this.codexTuiMcpServer;
    if (this.codexTuiMcpStart) return this.codexTuiMcpStart;
    const generation = this.codexTuiMcpGeneration;
    const start = startCodexTuiMcpServer({
      executeTool: (call) => this.executeCodexTuiMcpTool(call),
    })
      .then((server) => {
        if (generation !== this.codexTuiMcpGeneration) {
          void server.close();
          return null;
        }
        this.codexTuiMcpServer = server;
        return server;
      })
      .catch((error) => {
        console.warn(
          `[codex-deck] failed to start codex_tui MCP server: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        if (generation === this.codexTuiMcpGeneration) {
          this.codexTuiMcpStart = null;
        }
        return null;
      });
    this.codexTuiMcpStart = start;
    return start;
  }

  private async closeCodexTuiMcpServer(): Promise<void> {
    this.codexTuiMcpGeneration += 1;
    const pending = this.codexTuiMcpStart;
    const server = this.codexTuiMcpServer;
    this.codexTuiMcpStart = null;
    this.codexTuiMcpServer = null;
    if (server) await server.close().catch(() => {});
    if (pending) {
      const started = await pending.catch(() => null);
      if (started && started !== server) {
        await started.close().catch(() => {});
      }
    }
  }

  private applyCodexTuiMcpConfig(
    params: Record<string, unknown>,
    server: CodexTuiMcpServer,
  ): void {
    params.config = {
      ...(asRecord(params.config) ?? {}),
      [`mcp_servers.${CODEX_TUI_MCP_SERVER_NAME}`]: server.serverConfig,
    };
  }

  private async executeCodexTuiMcpTool(
    call: CodexTuiMcpToolCall,
  ): Promise<DynamicToolCallResponse> {
    try {
      if (
        call.tool === "create_worktree" ||
        call.tool === "get_worktree_creation_status" ||
        call.tool === "list_worktrees"
      ) {
        return await this.executeCodexTuiWorktreeTool(call);
      }
      if (
        call.tool === "create_thread" ||
        call.tool === "send_message_to_thread" ||
        call.tool === "fork_thread"
      ) {
        return await this.executeCodexTuiDelegationTool(call);
      }
      return await this.dynamicTools.executeTool({
        threadId: call.threadId,
        turnId: call.turnId,
        callId: call.callId,
        namespace: CODEX_DECK_TOOL_NAMESPACE,
        tool: call.tool,
        arguments: call.arguments,
      });
    } catch (error) {
      return failureResponse(
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  private async executeCodexTuiDelegationTool(
    call: CodexTuiMcpToolCall,
  ): Promise<DynamicToolCallResponse> {
    const args = call.arguments;
    try {
      if (call.tool === "create_thread") {
        const prompt = validateCodexTuiPrompt(args.prompt, 1_000);
        const delegated = codexDelegationPrompt(call.threadId, prompt);
        validateCodexTuiPrompt(delegated, 1_256);
        const model =
          typeof args.model === "string" && args.model.trim()
            ? args.model.trim()
            : null;
        if (
          args.model !== undefined &&
          (typeof args.model !== "string" || !args.model.trim())
        ) {
          throw new Error("model must not be empty");
        }
        if (
          args.title !== undefined &&
          (typeof args.title !== "string" || !args.title.trim())
        ) {
          throw new Error("title must not be empty");
        }
        const read = await this.request("thread/read", {
          threadId: call.threadId,
          includeTurns: false,
        });
        const source = asRecord(asRecord(read)?.thread);
        if (!source) {
          throw new Error("Invalid thread/read response from codex app-server");
        }
        if (source.ephemeral === true) {
          throw new Error(
            "ephemeral tasks cannot create inspectable background tasks",
          );
        }
        const cwd = asTrimmedString(source.cwd);
        if (!cwd) throw new Error("Source thread has no working directory");
        const threadId = await this.createThread({ cwd, model });
        if (typeof args.title === "string") {
          await this.setThreadName(threadId, args.title.trim()).catch(() => {});
        }
        await this.sendMessage({ threadId, text: delegated });
        return codexTuiToolSuccess({ threadId });
      }
      if (call.tool === "send_message_to_thread") {
        const threadId = args.threadId;
        if (typeof threadId !== "string" || !threadId.trim()) {
          throw new Error("threadId must not be empty");
        }
        const prompt = validateCodexTuiPrompt(args.prompt, 1_000);
        const delegated = codexDelegationPrompt(call.threadId, prompt);
        validateCodexTuiPrompt(delegated, 1_256);
        if (
          args.model !== undefined &&
          (typeof args.model !== "string" || !args.model.trim())
        ) {
          throw new Error("model must not be empty");
        }
        await this.sendMessage({
          threadId: threadId.trim(),
          text: delegated,
          ...(typeof args.model === "string"
            ? { model: args.model.trim() }
            : {}),
        });
        return codexTuiToolSuccess({ threadId: threadId.trim() });
      }
      const threadId =
        typeof args.threadId === "string" && args.threadId.trim()
          ? args.threadId.trim()
          : call.threadId;
      const forked = await this.forkThread(threadId);
      return codexTuiToolSuccess({
        environment: { type: "same-directory" },
        sourceThreadId: threadId,
        threadId: forked.threadId,
        continuation:
          "The fork contains completed history only. If the source thread was running, the active turn and unfinished response are not in the child. Send a follow-up message to threadId only if the task requires work to continue there.",
      });
    } catch (error) {
      return failureResponse(
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  private async executeCodexTuiWorktreeTool(
    call: CodexTuiMcpToolCall,
  ): Promise<DynamicToolCallResponse> {
    const args = call.arguments;
    let result: { value?: Record<string, unknown>; error?: string };
    try {
      if (call.tool === "get_worktree_creation_status") {
        const operationId = args.operationId;
        if (typeof operationId !== "string" || !operationId.trim()) {
          throw new Error("operationId must not be empty");
        }
        if (Buffer.byteLength(operationId, "utf8") > 128) {
          throw new Error("operationId is too long");
        }
        const operation = this.codexTuiWorktreeOperations.get(operationId);
        if (!operation || operation.threadId !== call.threadId) {
          throw new Error(
            "Unknown operation. Inspect this task's worktree attachments before creating another checkout.",
          );
        }
        if (!operation.settled) {
          result = { value: { type: "pending", operationId } };
        } else if (operation.error) {
          result = { error: operation.error };
        } else {
          result = { value: operation.value ?? {} };
        }
      } else if (call.tool === "list_worktrees") {
        const cursor =
          typeof args.cursor === "string" && args.cursor.trim()
            ? args.cursor.trim()
            : null;
        if (cursor && Buffer.byteLength(cursor, "utf8") > 512) {
          throw new Error("cursor is too long");
        }
        const page = asRecord(
          await this.request("thread/attachment/list", {
            threadId: call.threadId,
            ...(cursor ? { cursor } : {}),
            limit: 100,
          }),
        );
        const entries = Array.isArray(page?.data) ? page.data : [];
        const data = entries.flatMap((raw) => {
          const item = asRecord(raw);
          if (!item) return [];
          const type = asTrimmedString(item.attachmentType);
          if (type !== "worktree" && type !== "archived_worktree") return [];
          const payload =
            type === "archived_worktree"
              ? asRecord(asRecord(item.payload)?.worktree)
              : asRecord(item.payload);
          let entry: Record<string, unknown> = {
            id: item.id ?? null,
            type,
            root: payload?.root ?? null,
            workspaceRoot: payload?.workspaceRoot ?? null,
            sourceCwd: payload?.sourceCwd ?? null,
          };
          if (Buffer.byteLength(JSON.stringify(entry), "utf8") > 650) {
            entry = {
              id: item.id ?? null,
              type,
              truncated: true,
              message:
                "Inspect this attachment in the worktree browser for its full paths.",
            };
          }
          return [entry];
        });
        result = {
          value: {
            data,
            nextCursor: asTrimmedString(page?.nextCursor),
          },
        };
      } else {
        if (args.allowAsync !== true) {
          throw new Error(
            "Use allowAsync: true and a revision of at most 128 bytes",
          );
        }
        const ref =
          typeof args.ref === "string" && args.ref.trim()
            ? args.ref.trim()
            : undefined;
        if (args.ref !== undefined && typeof args.ref !== "string") {
          throw new Error("ref must be a string");
        }
        if (ref && Buffer.byteLength(ref, "utf8") > 128) {
          throw new Error(
            "Use allowAsync: true and a revision of at most 128 bytes",
          );
        }
        const now = Date.now();
        for (const [id, operation] of this.codexTuiWorktreeOperations) {
          if (
            (operation.settled && now - operation.startedAt > 3_600_000) ||
            this.codexTuiWorktreeOperations.size > 64
          ) {
            this.codexTuiWorktreeOperations.delete(id);
          }
        }
        const read = await this.request("thread/read", {
          threadId: call.threadId,
          includeTurns: false,
        });
        const thread = asRecord(asRecord(read)?.thread);
        if (!thread) {
          throw new Error("Invalid thread/read response from codex app-server");
        }
        if (thread.ephemeral === true) {
          throw new Error(
            "Side conversations cannot retain worktree attachments. Request a new worktree in the main conversation.",
          );
        }
        const sourceCwd = asTrimmedString(thread.cwd);
        if (!sourceCwd)
          throw new Error("Source thread has no working directory");
        const operationId = randomUUID();
        const operation = {
          threadId: call.threadId,
          startedAt: now,
          settled: false,
        } as {
          threadId: string;
          startedAt: number;
          settled: boolean;
          value?: Record<string, unknown>;
          error?: string;
        };
        this.codexTuiWorktreeOperations.set(operationId, operation);
        void this.createCodexTuiWorktree(call.threadId, sourceCwd, ref)
          .then((value) => {
            operation.settled = true;
            operation.value = value;
          })
          .catch((error) => {
            operation.settled = true;
            operation.error =
              error instanceof Error ? error.message : String(error);
          });
        result = {
          value: {
            type: "pending",
            operationId,
            message:
              "Creation is running. Poll status; do not repeat creation. Work on independent tasks while waiting.",
          },
        };
      }
    } catch (error) {
      result = {
        error: error instanceof Error ? error.message : String(error),
      };
    }
    if (result.error) {
      return {
        contentItems: [
          { type: "inputText", text: JSON.stringify({ error: result.error }) },
        ],
        success: false,
      };
    }
    const text = JSON.stringify(result.value ?? {});
    if (Buffer.byteLength(text, "utf8") > 999) {
      return {
        contentItems: [
          {
            type: "inputText",
            text: "Worktree result exceeds the display limit. Use the worktree browser to inspect retained checkouts; do not repeat creation.",
          },
        ],
        success: false,
      };
    }
    return {
      contentItems: [{ type: "inputText", text }],
      success: true,
    };
  }

  private async createCodexTuiWorktree(
    threadId: string,
    sourceCwd: string,
    ref: string | undefined,
  ): Promise<Record<string, unknown>> {
    const configRead = await this.request("config/read", {
      includeLayers: false,
      cwd: sourceCwd,
    });
    const desktop = asRecord(asRecord(asRecord(configRead)?.config)?.desktop);
    const codexHome = this.env?.CODEX_HOME || getCodexDir();
    const manager = new WorktreeManager(
      resolveWorktreeRoot(codexHome, desktop),
    );
    const checkout = await manager.create(
      sourceCwd,
      ref ? { mode: "worktree", ref, includeChanges: false } : undefined,
    );
    const payload = {
      root: checkout.root,
      workspaceRoot: checkout.cwd,
      sourceCwd: checkout.sourceCwd,
    };
    try {
      await manager.bindThread(checkout.root, threadId);
    } catch {
      // The registration below is authoritative for the app-server store.
    }
    let registrationFailed = false;
    try {
      await this.request("thread/attachment/add", {
        threadId,
        attachmentType: "worktree",
        identityKey: checkout.root,
        payload,
      });
    } catch {
      registrationFailed = true;
    }
    return {
      type: registrationFailed ? "registrationFailed" : "created",
      worktree: payload,
      message: registrationFailed
        ? "Checkout retained; registration failed. Do not create a duplicate. Inspect the worktree browser to recover."
        : "Keep the task cwd. Use the returned workspaceRoot explicitly and request filesystem permissions if needed.",
    };
  }

  private async writeConfigValue(
    keyPath: string,
    value: boolean,
  ): Promise<void> {
    const result = await this.request("config/value/write", {
      keyPath,
      value,
      mergeStrategy: "replace",
    });
    const record = asRecord(result);
    const status = asTrimmedString(record?.status);
    if (!status) {
      throw new CodexAppServerTransportError(
        "Invalid config/value/write response from codex app-server",
      );
    }
  }

  public async createThread(input: CreateCodexThreadInput): Promise<string> {
    return (await this.startThread(input)).threadId;
  }

  /** An empty thread may have no rollout to read yet. Use the summary from thread/start. */
  private async startThread(
    input: CreateCodexThreadInput,
  ): Promise<CodexThreadSummary> {
    const readOnly = input.readOnly || this.readOnly;
    const cwd = input.cwd.trim();
    if (!cwd) {
      throw new Error("cwd is required");
    }

    await this.reloadProxyIfChanged();
    await this.reloadAuthIfChanged();

    const params: Record<string, unknown> = {
      cwd,
      ephemeral: false,
    };
    const activeConfig = await this.readActiveConfig(cwd);
    await this.reloadProviderIfChanged(activeConfig);
    if (activeConfig.modelProvider) {
      params.modelProvider = activeConfig.modelProvider;
    }

    if (typeof input.model === "string" && input.model.trim()) {
      params.model = input.model.trim();
    } else if (activeConfig.model) {
      params.model = activeConfig.model;
    }

    // thread/start does not support direct effort override; use config as best effort.
    const effort = input.effort ?? activeConfig.reasoningEffort;
    if (effort) {
      params.config = {
        model_reasoning_effort: effort,
      };
    }
    if (readOnly) this.applyReadOnlyThreadParams(params, activeConfig);
    if (typeof input.baseInstructions === "string" && input.baseInstructions) {
      params.baseInstructions = input.baseInstructions;
    }
    let mcpServer: CodexTuiMcpServer | null = null;
    if (!readOnly) {
      if (input.developerInstructions)
        params.developerInstructions = input.developerInstructions;
      const approvalPolicy =
        input.approvalPolicy ?? activeConfig.approvalPolicy;
      if (approvalPolicy) params.approvalPolicy = approvalPolicy;
      const sandbox = input.sandbox ?? activeConfig.sandboxMode;
      if (sandbox) params.sandbox = sandbox;
      params.threadSource = "user";
      params.config = {
        ...(asRecord(params.config) ?? {}),
        // A fresh TUI chat opts out of goal tools (LaunchOverrides::disable_goals).
        "features.goals": false,
      };
      mcpServer = await this.ensureCodexTuiMcpServer();
      if (mcpServer) this.applyCodexTuiMcpConfig(params, mcpServer);
    }

    let result: unknown;
    if (readOnly || mcpServer || !this.dynamicTools.isEnabled) {
      result = await this.request("thread/start", params);
    } else {
      result = await this.dynamicTools.requestThreadStart(
        params,
        { cwd, mcpServerNames: activeConfig.mcpServerNames },
        (startParams) => this.request("thread/start", startParams),
      );
    }
    const summary = extractThreadSummaryFromResult(result);
    this.newlyStartedThreads.set(summary.threadId, {});
    return summary;
  }

  private readonly planHandoffs = new Set<string>();

  public async implementPlanInFreshThread(sourceId: string, markdown: string) {
    if (this.planHandoffs.has(sourceId)) {
      throw new CodexInputError(
        "A plan handoff is already in progress for this conversation.",
      );
    }

    this.planHandoffs.add(sourceId);
    const codexHome = this.env?.CODEX_HOME || getCodexDir();
    let threadId: string | undefined;
    let attachmentDirectory: string | undefined;
    let prepared = false;
    try {
      const source = await this.getThreadSummary(sourceId);
      if (source.canAcceptDirectInput === false) {
        throw new CodexInputError(
          "This conversation cannot start an implementation.",
        );
      }
      threadId = await this.createThread({ cwd: source.cwd });
      const thread = await this.getThreadSummary(threadId);
      let attachmentPath: string | undefined;
      try {
        const root = resolve(codexHome, "attachments");
        await mkdir(root, { recursive: true, mode: 0o700 });
        attachmentDirectory = await mkdtemp(join(root, "approved-plan-"));
        const path = join(attachmentDirectory, "approved-plan.md");
        await writeFile(path, markdown, { flag: "wx", mode: 0o600 });
        attachmentPath = path;
      } catch {
        // Codex can insert the plan into the new thread when it cannot read a file.
        if (attachmentDirectory) {
          await rm(attachmentDirectory, { recursive: true, force: true }).catch(
            () => {},
          );
          attachmentDirectory = undefined;
        }
      }

      let result: unknown;
      try {
        result = await this.request("thread/prepareApprovedPlan", {
          threadId,
          markdown,
          ...(attachmentPath ? { attachmentPath } : {}),
        });
      } catch (error) {
        if (error instanceof CodexAppServerRpcError && error.code === -32601) {
          throw new CodexInputError(
            "This version of Codex does not support implementing a plan in a new conversation.",
          );
        }
        throw error;
      }
      const prompt = asTrimmedString(asRecord(result)?.prompt);
      if (!prompt)
        throw new Error("Codex did not return an implementation prompt.");
      prepared = true;
      // Once sent, keep the attachment even if a connection fails before the reply.
      const { turnId } = await this.sendMessage({
        threadId,
        cwd: thread.cwd,
        text: prompt,
      });
      return { thread, turnId };
    } catch (error) {
      if (!prepared && threadId) {
        this.newlyStartedThreads.delete(threadId);
        await this.request("thread/unsubscribe", { threadId }).catch(() => {});
        if (attachmentDirectory) {
          await rm(attachmentDirectory, { recursive: true, force: true }).catch(
            () => {},
          );
        }
      }
      throw error;
    } finally {
      this.planHandoffs.delete(sourceId);
    }
  }

  public async setThreadName(threadId: string, name: string): Promise<void> {
    const normalizedThreadId = threadId.trim();
    if (!normalizedThreadId) {
      throw new Error("threadId is required");
    }

    const normalizedName = name.trim();
    if (!normalizedName) {
      throw new Error("name is required");
    }

    const payload = {
      threadId: normalizedThreadId,
      name: normalizedName,
    };

    try {
      await this.request("thread/name/set", payload);
    } catch (error) {
      if (!shouldRetryAfterResume(error)) {
        throw error;
      }

      await this.resumeThread(normalizedThreadId);
      await this.request("thread/name/set", payload);
    }
    this.noteHeldThreadName(normalizedThreadId, normalizedName);
  }

  public async forkThread(
    threadId: string,
    options: {
      cwd?: string;
      lastTurnId?: string;
      beforeTurnId?: string;
      attachToSource?: boolean;
    } = {},
  ): Promise<CodexThreadSummary> {
    const normalizedThreadId = threadId.trim();
    if (!normalizedThreadId) {
      throw new Error("threadId is required");
    }
    const params: Record<string, unknown> = {
      threadId: normalizedThreadId,
      persistExtendedHistory: true,
      ...(options.cwd ? { cwd: options.cwd, deferGoalContinuation: true } : {}),
      ...(options.lastTurnId ? { lastTurnId: options.lastTurnId } : {}),
      ...(options.beforeTurnId ? { beforeTurnId: options.beforeTurnId } : {}),
      ...(options.attachToSource
        ? {
            attachToSource: true,
            excludeTurns: true,
            threadSource: ATTACHED_SIDE_CHAT_SOURCE,
          }
        : { threadSource: "user" }),
    };
    if (!this.readOnly) {
      await this.ensureLegacyDeckRolloutOriginator(normalizedThreadId);
      const mcpServer = await this.ensureCodexTuiMcpServer();
      if (mcpServer) this.applyCodexTuiMcpConfig(params, mcpServer);
    }

    // A truncated fork or a side chat may not contain the turn that carried
    // this thread's context, so the fork attaches it again on its next turn.
    const inheritContext = async (summary: CodexThreadSummary) => {
      await this.threadContexts
        .copy(normalizedThreadId, summary.threadId, {
          historyMayLackContext: Boolean(
            options.lastTurnId ||
            options.beforeTurnId ||
            options.attachToSource,
          ),
        })
        .catch(() => {});
      return summary;
    };
    try {
      const result = await this.request("thread/fork", params);
      return inheritContext(extractThreadSummaryFromResult(result));
    } catch (error) {
      if (!shouldRetryAfterResume(error)) {
        throw error;
      }

      await this.resumeThread(normalizedThreadId);
      const result = await this.request("thread/fork", params);
      return inheritContext(extractThreadSummaryFromResult(result));
    }
  }

  /**
   * Codex fixes a thread's system prompt when the thread starts, and a thread
   * with no turns cannot be resumed with new settings (it has no rollout).
   * Start a replacement thread with `baseInstructions` for a session that has
   * not sent anything yet, and return its ID.
   */
  public async replaceEmptyThread(
    threadId: string,
    input: Omit<CreateCodexThreadInput, "readOnly"> & {
      baseInstructions: string;
    },
  ): Promise<string> {
    if (!input.baseInstructions.trim()) {
      throw new CodexInputError("baseInstructions is required.");
    }
    let turns: unknown[] = [];
    try {
      turns = extractTurnsFromThreadReadResult(
        await this.readThreadWithTurns(threadId.trim()),
      );
    } catch (error) {
      if (!isUnmaterializedThreadError(error)) throw error;
    }
    if (turns.length > 0) {
      throw new CodexInputError(
        "A session's system prompt can only be set before its first message.",
      );
    }
    const pending = this.newlyStartedThreads.get(threadId);
    const binding = pending?.worktree;
    if (binding && resolve(input.cwd) !== resolve(binding.checkout.cwd))
      throw new CodexInputError(
        "The new session must stay in its managed worktree.",
      );
    const replacement = await this.createThread({
      cwd: input.cwd,
      ...(input.model ? { model: input.model } : {}),
      ...(input.effort ? { effort: input.effort } : {}),
      baseInstructions: input.baseInstructions,
    });
    if (pending?.permissions)
      await this.applyPermissions(replacement, pending.permissions);
    if (binding) {
      await binding.manager.replaceOwner(
        binding.checkout.root,
        threadId,
        replacement,
      );
      this.notifyNativeState("worktrees");
    }
    if (pending) {
      this.newlyStartedThreads.delete(threadId);
      this.newlyStartedThreads.set(replacement, pending);
    }
    return replacement;
  }

  public async startSideChat(threadId: string): Promise<CodexThreadSummary> {
    const source = asRecord(
      asRecord(await this.readThread(threadId, false))?.thread,
    );
    if (
      asTrimmedString(source?.attachedToThreadId) ||
      source?.canAcceptDirectInput === false
    ) {
      throw new CodexInputError(
        "Select a main conversation to start a side chat.",
      );
    }
    let thread: CodexThreadSummary | undefined;
    if (
      source?.historyMode === "paginated" &&
      source.ephemeral !== true &&
      // Not Object.hasOwn: the web typecheck (ES2021 lib) reaches this file
      // through the plugin SDK's service types.
      Object.prototype.hasOwnProperty.call(source, "attachedToThreadId")
    ) {
      try {
        thread = await this.forkThread(threadId, { attachToSource: true });
      } catch (error) {
        if (
          !(
            error instanceof CodexAppServerRpcError &&
            error.code === -32601 &&
            error.message === "attached threads is not supported yet"
          )
        ) {
          throw error;
        }
      }
    }
    thread ??= await this.forkThread(threadId);
    try {
      await this.injectThreadItems(
        thread.threadId,
        sideConversationItems(Boolean(thread.attachedToThreadId)),
      );
    } catch (error) {
      if (thread.attachedToThreadId) {
        await this.request("thread/delete", {
          threadId: thread.threadId,
        }).catch(() => {});
      }
      throw error;
    }
    this.notifyNativeState("side-chats", threadId);
    return thread;
  }

  public async listSideChats(threadId: string): Promise<CodexThreadSummary[]> {
    const filters = {
      attachedToThreadId: threadId,
      archived: false,
      modelProviders: [],
      useStateDbOnly: true,
      sortDirection: "asc",
    };
    // Servers predating attached threads silently ignore the filter.
    try {
      await this.request("thread/list", {
        ...filters,
        parentThreadId: threadId,
        limit: 1,
      });
      return [];
    } catch (error) {
      if (!(error instanceof CodexAppServerRpcError) || error.code !== -32600)
        throw error;
      if (!error.message.includes("attachedToThreadId cannot be combined"))
        return [];
    }
    const entries = await nativePages<unknown>(
      (method, params) => this.request(method, params),
      "thread/list",
      filters,
    );
    return entries.flatMap((entry) => {
      const summary = extractThreadSummaryFromValue(entry);
      if (summary?.attachedToThreadId !== threadId) return [];

      // thread/list can omit the specific thread source even for saved side chats.
      const thread = asRecord(entry);
      const threadSource = asTrimmedString(
        thread?.threadSource ?? thread?.thread_source,
      );
      if (threadSource && threadSource !== ATTACHED_SIDE_CHAT_SOURCE) return [];
      return [{ ...summary, source: ATTACHED_SIDE_CHAT_SOURCE }];
    });
  }

  /** `thread/revert`: drop the selected turn and later ones (files are kept). */
  public async revertThread(
    threadId: string,
    beforeTurnId: string,
  ): Promise<CodexThreadRevertResult> {
    const id = threadId.trim();
    if (!id) throw new Error("threadId is required");
    const rpc = (method: string, params: Record<string, unknown>) =>
      this.requestNativeThread(method, params, id);
    const result = await revertThreadBeforeTurn(rpc, rpc, id, beforeTurnId);
    this.clearThreadStateCache(id);
    this.notifyNativeState("history", id);
    return result;
  }

  // Attachments live on stored threads; none of these calls load the thread.
  public listThreadAttachments(
    threadId: string,
  ): Promise<CodexThreadAttachment[]> {
    return listThreadAttachments(
      (method, params) => this.request(method, params),
      threadId.trim(),
    );
  }

  public async addThreadAttachment(
    threadId: string,
    input: CodexThreadAttachmentInput,
  ): Promise<{
    outcome: "created" | "existing";
    attachment: CodexThreadAttachment;
  }> {
    const id = threadId.trim();
    const result = await addThreadAttachment(
      (method, params) => this.request(method, params),
      id,
      input,
    );
    this.notifyNativeState("attachments", id);
    return result;
  }

  public async removeThreadAttachment(
    threadId: string,
    input: Omit<CodexThreadAttachmentInput, "payload">,
  ): Promise<void> {
    const id = threadId.trim();
    await removeThreadAttachment(
      (method, params) => this.request(method, params),
      id,
      input,
    );
    this.notifyNativeState("attachments", id);
  }

  public async injectThreadItems(
    threadId: string,
    items: CodexRawResponseItem[],
  ): Promise<void> {
    const normalizedThreadId = threadId.trim();
    if (!normalizedThreadId) {
      throw new Error("threadId is required");
    }

    if (!Array.isArray(items) || items.length === 0) {
      throw new Error("items are required");
    }

    const payload = {
      threadId: normalizedThreadId,
      items,
    };

    try {
      await this.request("thread/inject_items", payload);
    } catch (error) {
      if (!shouldRetryAfterResume(error)) {
        throw error;
      }

      await this.resumeThread(normalizedThreadId);
      await this.request("thread/inject_items", payload);
    }
  }

  public async compactThread(threadId: string): Promise<void> {
    return this.withTurnStart(threadId, () => this.startCompaction(threadId));
  }

  private async startCompaction(threadId: string): Promise<void> {
    const normalizedThreadId = threadId.trim();
    if (!normalizedThreadId) {
      throw new Error("threadId is required");
    }

    try {
      await this.request("thread/compact/start", {
        threadId: normalizedThreadId,
      });
    } catch (error) {
      if (!shouldRetryAfterResume(error)) {
        throw error;
      }

      await this.resumeThread(normalizedThreadId);
      await this.request("thread/compact/start", {
        threadId: normalizedThreadId,
      });
    }
  }

  /**
   * Compact a thread, then put a message on its shared queue, which the
   * app-server sends once the compaction completes. Returns null, having
   * changed nothing, when a queued message would reach Codex without what a
   * turn Codex Deck starts carries (stored thread context, a pending
   * environment selection, a cyber access program, read-only turns), when
   * the queue is unsupported or already holds messages, or when the
   * compaction does not start. The caller then sends the message normally.
   */
  public async compactThenQueueMessage(
    input: CompactThenQueueMessageInput,
  ): Promise<CodexQueuedMessage | null> {
    return this.withTurnStart(input.threadId, () =>
      this.tryCompactAndQueue(input),
    );
  }

  private async tryCompactAndQueue(
    input: CompactThenQueueMessageInput,
  ): Promise<CodexQueuedMessage | null> {
    const threadId = input.threadId.trim();
    if (!threadId) {
      throw new Error("threadId is required");
    }
    if (this.readOnly) return null;
    const context = await this.threadContexts.read(threadId);
    if (context && Object.keys(context.entries).length > 0) return null;
    const queue = await this.listThreadQueue(threadId).catch(() => null);
    if (!queue?.supported || queue.items.length > 0) return null;

    await this.reloadProxyIfChanged();
    await this.reloadAuthIfChanged();
    const params: Record<string, unknown> = {};
    if (typeof input.cwd === "string" && input.cwd.trim()) {
      params.cwd = input.cwd.trim();
    }
    const activeConfig = await this.resolveTurnSettings(input, params);
    await this.reloadProviderIfChanged(activeConfig);
    await this.applyDaybreakToTurn(threadId, params, activeConfig);
    this.organization.environments.applyPendingSelection(threadId, params);
    if (
      params.cyberAccessProgram !== undefined ||
      params.environments !== undefined
    )
      return null;
    await this.reloadAuthIfChanged();

    try {
      this.clearThreadStateCache(threadId);
      await this.compactThread(threadId);
    } catch (error) {
      console.warn(`Could not compact ${threadId} before a message:`, error);
      return null;
    }
    // The compaction runs with the thread's settings; the queued message
    // runs with the sender's, as a turn/start would.
    try {
      await this.updateThreadSettingsForTurn(threadId, params);
    } catch (error) {
      console.warn(
        `Could not apply the message settings of ${threadId}:`,
        error,
      );
    }
    return this.mutateThreadQueue(threadId, (rpc) =>
      threadQueue.addThreadQueueMessage(
        rpc,
        threadId,
        input.input,
        input.clientUserMessageId,
      ),
    );
  }

  public async archiveThread(threadId: string): Promise<void> {
    const normalizedThreadId = threadId.trim();
    if (!normalizedThreadId) {
      throw new Error("threadId is required");
    }

    try {
      await this.request("thread/archive", {
        threadId: normalizedThreadId,
      });
    } catch (error) {
      if (!shouldRetryAfterResume(error)) {
        throw error;
      }

      await this.resumeThread(normalizedThreadId);
      await this.request("thread/archive", {
        threadId: normalizedThreadId,
      });
    }
  }

  public async getThreadGoal(
    threadId: string,
  ): Promise<CodexThreadGoal | null> {
    const normalizedThreadId = threadId.trim();
    if (!normalizedThreadId) {
      throw new Error("threadId is required");
    }

    const payload = {
      threadId: normalizedThreadId,
    };

    try {
      const result = await this.request("thread/goal/get", payload);
      return extractThreadGoalFromNullableResult(result);
    } catch (error) {
      if (!shouldRetryAfterResume(error)) {
        throw error;
      }

      await this.resumeThread(normalizedThreadId);
      const result = await this.request("thread/goal/get", payload);
      return extractThreadGoalFromNullableResult(result);
    }
  }

  public async setThreadGoal(
    input: SetCodexThreadGoalInput,
  ): Promise<CodexThreadGoal> {
    const normalizedThreadId = input.threadId.trim();
    if (!normalizedThreadId) {
      throw new Error("threadId is required");
    }

    const payload: Record<string, unknown> = {
      threadId: normalizedThreadId,
    };

    if (input.objective !== undefined) {
      payload.objective =
        typeof input.objective === "string" ? input.objective.trim() : null;
    }
    if (input.status !== undefined) {
      payload.status = input.status;
    }
    if (input.tokenBudget !== undefined) {
      payload.tokenBudget = input.tokenBudget;
    }

    try {
      const result = await this.request("thread/goal/set", payload);
      return extractThreadGoalFromSetResult(result);
    } catch (error) {
      if (!shouldRetryAfterResume(error)) {
        throw error;
      }

      await this.resumeThread(normalizedThreadId);
      const result = await this.request("thread/goal/set", payload);
      return extractThreadGoalFromSetResult(result);
    }
  }

  public async clearThreadGoal(threadId: string): Promise<boolean> {
    const normalizedThreadId = threadId.trim();
    if (!normalizedThreadId) {
      throw new Error("threadId is required");
    }

    const payload = {
      threadId: normalizedThreadId,
    };

    try {
      const result = await this.request("thread/goal/clear", payload);
      return extractThreadGoalClearResult(result);
    } catch (error) {
      if (!shouldRetryAfterResume(error)) {
        throw error;
      }

      await this.resumeThread(normalizedThreadId);
      const result = await this.request("thread/goal/clear", payload);
      return extractThreadGoalClearResult(result);
    }
  }

  public async getThreadSummary(threadId: string): Promise<CodexThreadSummary> {
    const normalizedThreadId = threadId.trim();
    if (!normalizedThreadId) {
      throw new Error("threadId is required");
    }

    const result = await this.readThread(normalizedThreadId, false);
    return extractThreadSummaryFromResult(result);
  }

  public async getThreadLiveStatus(
    threadId: string,
  ): Promise<CodexThreadLiveStatus> {
    const normalizedThreadId = threadId.trim();
    if (!normalizedThreadId) {
      throw new Error("threadId is required");
    }

    await this.reloadAuthIfChanged();

    const resumeParams: Record<string, unknown> = {
      threadId: normalizedThreadId,
      persistExtendedHistory: true,
    };
    if (!this.readOnly) {
      await this.ensureLegacyDeckRolloutOriginator(normalizedThreadId);
    }
    const activeConfig = await this.readActiveConfig();
    await this.reloadProviderIfChanged(activeConfig);
    const resumeResult = await this.request("thread/resume", resumeParams);
    const resumeRecord = asRecord(
      resumeResult,
    ) as AppServerThreadResumeRecord | null;
    if (!resumeRecord) {
      throw new CodexAppServerTransportError(
        "Invalid thread/resume response from codex app-server",
      );
    }

    const thread = asRecord(resumeRecord.thread);
    const resumedThreadId = asTrimmedString(thread?.id) ?? normalizedThreadId;
    let providerId =
      asTrimmedString(resumeRecord.modelProvider) ??
      asTrimmedString(thread?.modelProvider) ??
      null;
    const cwd =
      asTrimmedString(resumeRecord.cwd) ?? asTrimmedString(thread?.cwd) ?? null;
    const serviceTier = toServiceTier(resumeRecord.serviceTier);

    const authStatusResult = await this.request("getAuthStatus", {
      includeToken: true,
      refreshToken: false,
    });
    const authStatus = extractAuthStatusResult(authStatusResult);

    let configuredProviderUrl: string | null = null;
    let configuredProviderEnvKey: string | null = null;
    if (cwd) {
      const configReadResult = await this.request("config/read", {
        includeLayers: false,
        cwd,
      });
      providerId =
        providerId ??
        extractActiveProviderIdFromConfigReadResult(configReadResult);
      configuredProviderUrl = extractProviderBaseUrlFromConfigReadResult(
        configReadResult,
        providerId,
      );
      configuredProviderEnvKey = extractProviderEnvKeyFromConfigReadResult(
        configReadResult,
        providerId,
      );
    }

    const providerUrl = normalizeProviderBaseUrl(
      providerId,
      configuredProviderUrl,
      authStatus.authMode,
    );
    const isLoginAuth =
      authStatus.authMode === "chatgpt" ||
      authStatus.authMode === "chatgptAuthTokens" ||
      authStatus.authMode === "agentIdentity";
    const apiKeyMasked = maskApiKey(
      resolveRuntimeProviderApiKey(
        providerId,
        configuredProviderEnvKey,
        authStatus.authToken,
      ),
    );
    const showProviderDetails = !isLoginAuth;

    return {
      threadId: resumedThreadId,
      authMode: authStatus.authMode,
      providerId,
      providerUrl: showProviderDetails ? providerUrl : null,
      apiKeyMasked: showProviderDetails ? apiKeyMasked : null,
      showProviderDetails,
      serviceTier,
      fastMode: serviceTier === "fast",
    };
  }

  public async listLoadedThreadIds(): Promise<string[]> {
    // Stopping or restarting a large home must account for later pages too.
    const data = await nativePages<unknown>(
      (method, params) => this.request(method, params),
      "thread/loaded/list",
      {},
    );

    const ids: string[] = [];
    for (const value of data) {
      const id = asString(value)?.trim();
      if (!id)
        throw new CodexAppServerTransportError("Invalid loaded thread id");
      ids.push(id);
    }

    return ids;
  }

  /** Called whenever the sessions this app-server holds change. */
  public onHeldThreadsChanged(listener: () => void): () => void {
    this.heldThreadListeners.add(listener);
    return () => {
      this.heldThreadListeners.delete(listener);
    };
  }

  /** The held sessions as last reported, without asking the app-server. */
  public heldThreadSnapshot(): CodexHeldThread[] {
    return [...this.heldThreads].map(([threadId, status]) => ({
      threadId,
      status: this.releasingThreadIds.has(threadId) ? "stopping" : status,
    }));
  }

  private noteHeldThreadName(id: string, value: unknown): void {
    if (!this.heldThreads.has(id) || value === undefined) return;
    const name = asTrimmedString(value);
    if (name === (this.heldThreadNames.get(id) ?? null)) return;
    if (name) this.heldThreadNames.set(id, name);
    else this.heldThreadNames.delete(id);
    this.onHomeActivityChanged?.();
  }

  private heldSessionDetails(id: string) {
    const details = cachedSessionDetails(id);
    return { ...details, title: this.heldThreadNames.get(id) ?? details.title };
  }

  /** A read of in-memory state only, even for a home that has never run Codex. */
  public homeActivity(includeOpen = false): HomeActivity {
    const waiting = new Set(
      this.listPendingRequestIdsByThread().map((item) => item.threadId),
    );
    const running: string[] = [];
    const openDetails: HomeActivity["openDetails"] = includeOpen
      ? [...waiting].map((id) => ({
          ...this.heldSessionDetails(id),
          status: "waiting",
        }))
      : undefined;
    let idle = 0;
    let open = waiting.size;
    for (const [threadId, status] of this.heldThreads) {
      if (waiting.has(threadId)) continue;
      open++;
      const state = this.threadRunning(threadId)
        ? "running"
        : this.releasingThreadIds.has(threadId)
          ? "stopping"
          : status === "error"
            ? "error"
            : "idle";
      if (state === "running") running.push(threadId);
      if (state === "idle") idle++;
      openDetails?.push({
        ...this.heldSessionDetails(threadId),
        status: state,
      });
    }
    return {
      open,
      idle,
      running,
      waiting: [...waiting],
      ...(openDetails?.length && { openDetails }),
      state: this.initialized
        ? "up"
        : this.initializeInFlight
          ? "starting"
          : this.serverFailed
            ? "failed"
            : "down",
      ...(this.sharedSocket && { shared: true }),
    };
  }

  /**
   * The sessions this app-server holds. A standalone app-server is asked
   * (`thread/loaded/list`): every session loaded there is Codex Deck's. It
   * is never started for this; one that is not running holds nothing.
   */
  public async listHeldThreads(): Promise<CodexHeldThread[]> {
    if (this.process && !this.sharedSocket) {
      const loaded = new Set(await this.listLoadedThreadIds());
      let changed = false;
      for (const threadId of [...this.heldThreads.keys()]) {
        if (loaded.has(threadId)) continue;
        this.heldThreads.delete(threadId);
        this.heldThreadNames.delete(threadId);
        this.releasingThreadIds.delete(threadId);
        changed = true;
      }
      for (const threadId of loaded) {
        if (this.heldThreads.has(threadId)) continue;
        this.heldThreads.set(threadId, "idle");
        changed = true;
      }
      if (changed) this.notifyHeldThreadsChanged();
    }
    return this.heldThreadSnapshot();
  }

  /**
   * Start: open a session in this app-server, taking Codex's writer lock for
   * it. Codex refuses while another program has the session open.
   */
  public async holdThread(threadId: string): Promise<void> {
    const id = threadId.trim();
    if (!id) {
      throw new Error("threadId is required");
    }
    // Start is where a session picks up a changed proxy.
    await this.reloadProxyIfChanged();
    try {
      await this.resumeThread(id);
    } catch (error) {
      this.noteHeldElsewhere(id, error);
      throw error;
    }
  }

  /**
   * Whether the last send or Start of the session was refused because
   * another program has it open (Codex CLI's "open in another app").
   */
  public isThreadHeldElsewhere(threadId: string): boolean {
    return this.heldElsewhereThreadIds.has(threadId.trim());
  }

  private noteHeldElsewhere(threadId: string, error: unknown): void {
    if (
      !(error instanceof CodexThreadHeldElsewhereError) ||
      this.heldElsewhereThreadIds.has(threadId)
    )
      return;
    this.heldElsewhereThreadIds.add(threadId);
    this.notifyNativeState("writer", threadId);
  }

  private clearHeldElsewhere(threadId: string): void {
    if (this.heldElsewhereThreadIds.delete(threadId))
      this.notifyNativeState("writer", threadId);
  }

  /**
   * Stop: end the session's running turn, then unsubscribe. Codex unloads
   * the session once it is idle, at once with `thread_unload_delay_secs=0`,
   * which frees its writer lock for other programs. The app-server and its
   * other sessions keep running.
   */
  public async releaseThread(threadId: string): Promise<void> {
    const id = threadId.trim();
    if (!id) {
      throw new Error("threadId is required");
    }
    if (!this.process && !this.sharedSocket) {
      return;
    }
    await this.unloadThread(id, false);
  }

  private threadRunning(id: string): boolean {
    return (
      this.heldThreads.get(id) === "active" ||
      this.liveActiveTurnIdsByThread.has(id) ||
      this.startingTurns.has(id) ||
      this.realtimeVoice.hasLiveSession(id)
    );
  }

  private idleForRelease(id: string): boolean {
    return (
      this.heldThreads.get(id) === "idle" &&
      !this.releasingThreadIds.has(id) &&
      !this.threadRunning(id) &&
      !this.listPendingRequestIdsByThread().some((item) => item.threadId === id)
    );
  }

  /** Bulk Stop must never issue turn/interrupt, even if another tab just sent. */
  public async stopIdleSessions(): Promise<StopIdleResult> {
    const result = { stopped: 0, skipped: 0, failed: 0 };
    const candidates = [...this.heldThreads.keys()].filter((id) =>
      this.idleForRelease(id),
    );
    const connection = this.process ?? this.sharedSocket;
    const stopNext = async () => {
      for (let id = candidates.pop(); id; id = candidates.pop()) {
        if (
          !connection ||
          connection !== (this.process ?? this.sharedSocket) ||
          !this.idleForRelease(id)
        ) {
          result.skipped++;
          continue;
        }
        try {
          const thread = await this.requestRaw(
            "thread/read",
            {
              threadId: id,
              includeTurns: false,
            },
            this.requestTimeoutMs,
          );
          if (
            extractThreadStatusFromReadResult(thread) !== "idle" ||
            connection !== (this.process ?? this.sharedSocket) ||
            !this.idleForRelease(id)
          ) {
            result.skipped++;
            continue;
          }
          await this.unloadThread(id, true);
          result.stopped++;
        } catch {
          result.failed++;
        }
      }
    };
    // Bound simultaneous reads and unload listeners even on a large home.
    await Promise.all(
      Array.from({ length: Math.min(candidates.length, 8) }, stopNext),
    );
    return result;
  }

  private async unloadThread(id: string, idleOnly: boolean): Promise<void> {
    const alreadyStopping = this.releasingThreadIds.has(id);
    this.releasingThreadIds.add(id);
    this.notifyHeldThreadsChanged();
    let stopping = false;
    try {
      if (!idleOnly) {
        const turnId =
          this.liveActiveTurnIdsByThread.get(id) ??
          (this.heldThreads.get(id) === "active"
            ? (await this.getThreadState(id)).activeTurnId
            : null);
        if (turnId && turnId !== "unknown") {
          await this.request("turn/interrupt", { threadId: id, turnId }).catch(
            (error: unknown) => {
              if (!shouldRetryAfterResume(error)) throw error;
            },
          );
        }
      }
      // For idle-only release, write on the checked connection without any
      // asynchronous reconnect or initialization between the check and write.
      const response = idleOnly
        ? await this.requestRaw(
            "thread/unsubscribe",
            { threadId: id },
            this.requestTimeoutMs,
          )
        : await this.request("thread/unsubscribe", { threadId: id });
      const status = asString(asRecord(response)?.status);
      if (idleOnly && !status)
        throw new Error("Missing thread/unsubscribe status");
      this.newlyStartedThreads.delete(id);
      this.sharedThreadSubscriptions.delete(id);
      this.clearThreadStateCache(id);
      if (status === "notSubscribed" && !this.sharedSocket) {
        // Still unloading from an earlier Stop; otherwise Codex keeps it open
        // for another session (a sub-agent's parent), not for this one.
        if (alreadyStopping) {
          stopping = true;
          return;
        }
        throw new CodexInputError(
          "Codex keeps this session open for another session, so it cannot be stopped on its own.",
        );
      }
      stopping = true;
      if (status !== "unsubscribed" || this.sharedSocket) {
        // Not loaded at all, or on Codex's shared daemon, where only this
        // connection's hold ends: Codex Deck no longer holds it.
        this.dropHeldThread(id);
        return;
      }
      await this.waitForThreadRelease(id, THREAD_RELEASE_WAIT_MS);
    } finally {
      if (!stopping) {
        this.releasingThreadIds.delete(id);
        this.notifyHeldThreadsChanged();
      }
    }
  }

  private waitForThreadRelease(
    threadId: string,
    timeoutMs: number,
  ): Promise<void> {
    if (!this.heldThreads.has(threadId)) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.heldThreadListeners.delete(check);
        resolve();
      };
      const check = () => {
        if (!this.heldThreads.has(threadId)) done();
      };
      const timer = setTimeout(done, timeoutMs);
      this.heldThreadListeners.add(check);
    });
  }

  /** Track a session's reported status; `opened`: this client opened it. */
  private noteHeldThread(
    threadId: string,
    status: CodexThreadRuntimeStatus,
    opened = false,
  ): void {
    if (status === "notLoaded") {
      this.dropHeldThread(threadId);
      return;
    }
    // On Codex's shared daemon, sessions other clients opened are not ours.
    if (!opened && this.sharedSocket && !this.heldThreads.has(threadId)) {
      return;
    }
    const current = this.heldThreads.get(threadId);
    const next =
      status === "active"
        ? "active"
        : status === "idle"
          ? "idle"
          : status === "systemError"
            ? "error"
            : opened
              ? (current ?? "idle")
              : null;
    if (!next) {
      return;
    }
    const reopened = opened && this.releasingThreadIds.delete(threadId);
    if (current === next && !reopened) {
      return;
    }
    this.heldThreads.set(threadId, next);
    this.notifyHeldThreadsChanged();
  }

  private dropHeldThread(threadId: string): void {
    this.heldThreadNames.delete(threadId);
    const released = this.releasingThreadIds.delete(threadId);
    if (!this.heldThreads.delete(threadId) && !released) {
      return;
    }
    this.notifyHeldThreadsChanged();
  }

  /** The app-server or the connection to it is gone: nothing is held. */
  private clearHeldThreads(): void {
    if (this.heldThreads.size === 0 && this.releasingThreadIds.size === 0) {
      return;
    }
    this.heldThreads.clear();
    this.heldThreadNames.clear();
    this.releasingThreadIds.clear();
    this.notifyHeldThreadsChanged();
  }

  private notifyHeldThreadsChanged(): void {
    this.onHomeActivityChanged?.();
    for (const listener of [...this.heldThreadListeners]) {
      try {
        listener();
      } catch (error) {
        console.error("[codex-deck] held session listener failed", error);
      }
    }
  }

  public async listAgentThreads(
    ancestorThreadId: string,
  ): Promise<CodexThreadSummary[]> {
    const normalizedAncestorThreadId = ancestorThreadId.trim();
    if (!normalizedAncestorThreadId) {
      throw new Error("ancestorThreadId is required");
    }

    const threads: CodexThreadSummary[] = [];
    let cursor: string | null = null;
    const seenCursors = new Set<string | null>();

    while (seenCursors.add(cursor) && threads.length < 1000) {
      const result = await this.request("thread/list", {
        cursor,
        limit: 100,
        sortKey: "updated_at",
        sortDirection: "desc",
        modelProviders: [],
        sourceKinds: ["subAgentThreadSpawn"],
        archived: false,
        useStateDbOnly: true,
        ancestorThreadId: normalizedAncestorThreadId,
      });
      const record = asRecord(result);
      const data = record?.data;
      if (!Array.isArray(data)) {
        throw new CodexAppServerTransportError(
          "Missing agent thread data in codex app-server response",
        );
      }

      for (const value of data) {
        const summary = extractThreadSummaryFromValue(value);
        if (!summary || summary.threadId === normalizedAncestorThreadId) {
          continue;
        }
        threads.push(summary);
        if (threads.length >= 1000) {
          break;
        }
      }

      const nextCursor = asTrimmedString(record?.nextCursor);
      if (!nextCursor) {
        break;
      }
      cursor = nextCursor;
    }

    return threads;
  }

  private async withTurnStart<T>(
    threadId: string,
    work: () => Promise<T>,
  ): Promise<T> {
    const id = threadId.trim();
    this.turnStartRevision++;
    this.startingTurns.set(id, (this.startingTurns.get(id) ?? 0) + 1);
    this.onHomeActivityChanged?.();
    try {
      return await work();
    } finally {
      const remaining = (this.startingTurns.get(id) ?? 1) - 1;
      if (remaining) this.startingTurns.set(id, remaining);
      else this.startingTurns.delete(id);
      this.onHomeActivityChanged?.();
    }
  }

  public async sendMessage(
    input: SendCodexMessageInput,
  ): Promise<SendCodexMessageResult> {
    try {
      return await this.withTurnStart(input.threadId, () =>
        this.deliverMessage(input),
      );
    } catch (error) {
      this.noteHeldElsewhere(input.threadId.trim(), error);
      throw error;
    }
  }

  private async deliverMessage(
    input: SendCodexMessageInput,
  ): Promise<SendCodexMessageResult> {
    const threadId = input.threadId.trim();
    if (!threadId) {
      throw new Error("threadId is required");
    }

    await this.reloadProxyIfChanged();
    await this.reloadAuthIfChanged();

    const normalizedInput: SendCodexInputItem[] = [];
    if (Array.isArray(input.input)) {
      for (const item of input.input) {
        if (!item || typeof item !== "object") {
          continue;
        }

        if (item.type === "text") {
          const text = item.text.trim();
          if (!text) {
            continue;
          }
          normalizedInput.push({
            type: "text",
            text,
          });
          continue;
        }

        if (item.type === "image" || item.type === "audio") {
          const url = item.url.trim();
          if (!url) {
            continue;
          }
          normalizedInput.push({
            type: item.type,
            url,
          });
        }
      }
    }

    if (normalizedInput.length === 0) {
      const text = typeof input.text === "string" ? input.text.trim() : "";
      if (text) {
        normalizedInput.push({
          type: "text",
          text,
        });
      }
    }

    if (normalizedInput.length === 0) {
      throw new Error("input is required");
    }

    // Stored before submission: if this send fails, the next turn/start on the
    // thread still carries the context.
    await this.threadContexts.add(
      threadId,
      normalizeThreadContext(input.additionalContext),
    );

    const params: Record<string, unknown> = {
      threadId,
      input: normalizedInput.map((item) =>
        item.type === "text"
          ? { type: "text", text: item.text }
          : { type: item.type, url: item.url },
      ),
      attachments: [],
      // TUI-compatible turn attribution: app-server uses these for
      // x-codex-turn-metadata (turn_trigger/workspace_kind) as well.
      clientUserMessageId: randomUUID(),
      turnTrigger: "user",
    };

    if (typeof input.cwd === "string" && input.cwd.trim()) {
      params.cwd = input.cwd.trim();
    }

    if (input.outputSchema) {
      params.outputSchema = input.outputSchema;
    }

    const activeConfig = await this.resolveTurnSettings(input, params);
    await this.reloadProviderIfChanged(activeConfig);

    await this.applyDaybreakToTurn(threadId, params, activeConfig);
    this.organization.environments.applyPendingSelection(threadId, params);
    if (input.readOnly || this.readOnly) {
      params.approvalPolicy = "never";
      params.sandboxPolicy = { type: "readOnly" };
    } else {
      if (input.approvalPolicy) {
        params.approvalPolicy = input.approvalPolicy;
      }
      if (input.sandbox === "read-only") {
        params.sandboxPolicy = { type: "readOnly" };
      } else if (input.sandbox === "workspace-write") {
        params.sandboxPolicy = { type: "workspaceWrite" };
      } else if (input.sandbox === "danger-full-access") {
        params.sandboxPolicy = { type: "dangerFullAccess" };
      }
    }

    // Provider-switching tools commonly write config.toml before auth.json.
    // Re-check after reading the new provider config so a credential update
    // that raced with the first check is loaded before the turn starts.
    await this.reloadAuthIfChanged();

    if (
      this.sharedSocket &&
      !this.newlyStartedThreads.has(threadId) &&
      !this.sharedThreadSubscriptions.has(threadId)
    ) {
      // The daemon may already have this thread loaded for another app. A
      // resume subscribes our connection before turn/start can succeed there.
      await this.resumeThread(
        threadId,
        activeConfig,
        input.inheritModelSettings === true,
      );
    }

    // turn/steer cannot carry an output schema; it applies to a new turn.
    if (input.steerActiveTurn && !input.outputSchema) {
      const steered = await this.steerActiveTurn(
        threadId,
        params.input,
        input.expectedTurnId,
      );
      if (steered) {
        return steered;
      }
    }

    try {
      this.clearThreadStateCache(threadId);
      await this.updateThreadSettingsForTurn(threadId, params);
      const withContext = await this.attachThreadContext(threadId, params);
      input.beforeSubmit?.();
      const result = await this.startTurn(threadId, params);
      this.organization.environments.confirmSelection(threadId, params);
      if (this.newlyStartedThreads.get(threadId)?.worktree)
        this.notifyNativeState("worktrees");
      this.newlyStartedThreads.delete(threadId);
      const turnId = extractTurnIdFromTurnStartResult(result);
      if (withContext) await this.confirmThreadContext(threadId, turnId);
      return { turnId };
    } catch (error) {
      if (!shouldRetryAfterResume(error)) {
        throw error;
      }

      await this.resumeThread(
        threadId,
        activeConfig,
        input.inheritModelSettings === true,
      );
      this.newlyStartedThreads.delete(threadId);
      this.clearThreadStateCache(threadId);
      await this.updateThreadSettingsForTurn(threadId, params);
      const withContext = await this.attachThreadContext(threadId, params);
      input.beforeSubmit?.();
      const result = await this.startTurn(threadId, params);
      this.organization.environments.confirmSelection(threadId, params);
      const turnId = extractTurnIdFromTurnStartResult(result);
      if (withContext) await this.confirmThreadContext(threadId, turnId);
      return { turnId };
    }
  }

  /**
   * Fill a turn's model, service tier, effort and collaboration mode the way
   * turn/start receives them, defaulting to the home's configuration.
   * `params.cwd`, when set, selects the project configuration.
   */
  private async resolveTurnSettings(
    input: Pick<
      SendCodexMessageInput,
      | "model"
      | "serviceTier"
      | "effort"
      | "collaborationMode"
      | "inheritModelSettings"
    >,
    params: Record<string, unknown>,
  ): Promise<ActiveCodexConfig> {
    if (typeof input.model === "string" && input.model.trim()) {
      params.model = input.model.trim();
    }

    if (input.serviceTier === null) {
      params.serviceTier = null;
    } else if (input.serviceTier !== undefined) {
      params.serviceTier = input.serviceTier;
    }

    if (input.effort) {
      params.effort = input.effort;
    }

    if (input.collaborationMode === null) {
      params.collaborationMode = null;
    } else if (input.collaborationMode !== undefined) {
      params.collaborationMode = toCollaborationModePayload(
        input.collaborationMode,
      );
    }

    const activeConfig = await this.readActiveConfig(
      typeof params.cwd === "string" ? params.cwd : undefined,
    );
    if (
      !input.inheritModelSettings &&
      typeof params.model !== "string" &&
      activeConfig.model
    ) {
      params.model = activeConfig.model;
    }
    if (input.serviceTier === null) {
      // An explicit reset must overwrite any tier stored on this thread. A
      // missing turn/start tier would preserve the previous selection.
      if (activeConfig.serviceTier !== null) {
        params.serviceTier = activeConfig.serviceTier;
      } else {
        const models = await this.listModels();
        const requestedModel =
          input.model?.trim() ||
          input.collaborationMode?.settings?.model?.trim() ||
          activeConfig.model;
        const model = requestedModel
          ? models.find((entry) => entry.id === requestedModel)
          : models.find((entry) => entry.isDefault);
        params.serviceTier = model?.defaultServiceTier ?? "default";
      }
    } else if (
      params.serviceTier === undefined &&
      activeConfig.serviceTier !== null
    ) {
      params.serviceTier = activeConfig.serviceTier;
    }
    if (
      !input.inheritModelSettings &&
      typeof params.effort !== "string" &&
      activeConfig.reasoningEffort
    ) {
      params.effort = activeConfig.reasoningEffort;
    }
    return activeConfig;
  }

  /** Attach stored context that the thread's history may be missing. */
  private async attachThreadContext(
    threadId: string,
    params: Record<string, unknown>,
  ): Promise<boolean> {
    const context = await this.threadContexts.pendingContext(threadId);
    if (!context) {
      delete params.additionalContext;
      return false;
    }
    params.additionalContext = context;
    return true;
  }

  private async confirmThreadContext(
    threadId: string,
    turnId: string | null,
  ): Promise<void> {
    // The turn was accepted; a bookkeeping failure must not fail the send.
    await this.threadContexts
      .markInjected(threadId, turnId)
      .catch((error) =>
        console.warn("Could not record injected thread context:", error),
      );
  }

  /**
   * Compaction rebuilds history without turn-level context, and a rollback
   * can remove the turn that carried it. Either way, attach it again.
   */
  private trackThreadContext(method: string, params: unknown): void {
    const record = asRecord(params);
    const threadId = asTrimmedString(record?.threadId);
    if (!threadId) return;
    if (
      method === "thread/compacted" ||
      (method === "item/completed" &&
        asRecord(record?.item)?.type === "contextCompaction")
    ) {
      void this.threadContexts.markMissing(threadId).catch(() => {});
    } else if (method === "thread/reverted") {
      void this.recheckThreadContextAfterRevert(threadId).catch(() => {});
    }
  }

  private async recheckThreadContextAfterRevert(
    threadId: string,
  ): Promise<void> {
    const record = await this.threadContexts.read(threadId);
    if (!record || record.pending || !Object.keys(record.entries).length)
      return;
    const turnIds = new Set(
      extractTurnsFromThreadReadResult(
        await this.readThreadWithTurns(threadId),
      ).map((turn) => asTrimmedString(asRecord(turn)?.id)),
    );
    if (!record.injectedTurnId || !turnIds.has(record.injectedTurnId)) {
      await this.threadContexts.markMissing(threadId);
    }
  }

  private async startTurn(
    threadId: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    const previousLiveTurnId = this.liveActiveTurnIdsByThread.get(threadId);
    const observedTurnIds = new Set<string>();
    const unsubscribe = this.subscribeAppServerEvents((event) => {
      if (
        event.type === "thread_status" &&
        event.threadId === threadId &&
        event.turnId
      ) {
        observedTurnIds.add(event.turnId);
      }
    });
    try {
      const result = await this.request("turn/start", params);
      const turnId = extractTurnIdFromTurnStartResult(result);
      const status = toTurnStatus(asRecord(asRecord(result)?.turn)?.status);
      if (
        turnId &&
        (status === null || status === "inProgress") &&
        !observedTurnIds.has(turnId) &&
        this.liveActiveTurnIdsByThread.get(threadId) === previousLiveTurnId
      ) {
        // Startup instructions (including AGENTS.md) can delay turn/started
        // and history after the send succeeds. The accepted turn is already
        // running. Do not overwrite lifecycle events that beat the response.
        this.liveActiveTurnIdsByThread.set(threadId, turnId);
        this.clearThreadStateCache(threadId);
        this.emitAppServerEvent({
          type: "thread_status",
          threadId,
          status: "active",
          turnId,
        });
      }
      return result;
    } finally {
      unsubscribe();
    }
  }

  /**
   * Mirrors Codex TUI submission: steer the running turn, retry once on a
   * stale turn id, and return null so the caller starts a turn when none is
   * running. Non-steerable (review/compact) turns throw so the web app queues.
   */
  private async steerActiveTurn(
    threadId: string,
    input: unknown,
    callerExpectedTurnId?: string | null,
  ): Promise<SendCodexMessageResult | null> {
    this.clearThreadStateCache(threadId);
    // Prefer the turn the browser saw; a stale id is resolved by the
    // app-server's "no active turn" / turn-mismatch replies below.
    let expectedTurnId =
      callerExpectedTurnId?.trim() ||
      (await this.getThreadState(threadId)).activeTurnId;
    let retriedAfterMismatch = false;
    while (expectedTurnId) {
      try {
        const result = await this.request("turn/steer", {
          threadId,
          input,
          expectedTurnId,
        });
        this.clearThreadStateCache(threadId);
        const turnId = asString(
          (result as { turnId?: unknown } | null)?.turnId,
        )?.trim();
        return { turnId: turnId || expectedTurnId, steered: true };
      } catch (error) {
        if (!(error instanceof CodexAppServerRpcError)) {
          throw error;
        }
        if (
          error.message === "no active turn to steer" ||
          shouldRetryAfterResume(error)
        ) {
          return null;
        }
        const actualTurnId = parseSteerTurnMismatch(error.message);
        if (
          actualTurnId &&
          !retriedAfterMismatch &&
          actualTurnId !== expectedTurnId
        ) {
          expectedTurnId = actualTurnId;
          retriedAfterMismatch = true;
          continue;
        }
        throw error;
      }
    }
    return null;
  }

  public async interruptThread(
    threadId: string,
    expectedTurnId?: string,
  ): Promise<void> {
    const normalizedThreadId = threadId.trim();
    if (!normalizedThreadId) {
      throw new Error("threadId is required");
    }

    this.clearThreadStateCache(normalizedThreadId);
    const threadState = await this.getThreadState(normalizedThreadId);
    const activeTurnId = threadState.activeTurnId;
    if (!activeTurnId || (expectedTurnId && activeTurnId !== expectedTurnId)) {
      return;
    }

    try {
      await this.request("turn/interrupt", {
        threadId: normalizedThreadId,
        turnId: activeTurnId,
      });
      this.clearThreadStateCache(normalizedThreadId);
    } catch (error) {
      if (!shouldRetryAfterResume(error)) {
        throw error;
      }

      await this.resumeThread(normalizedThreadId);
      this.clearThreadStateCache(normalizedThreadId);
      const refreshedThreadState =
        await this.getThreadState(normalizedThreadId);
      if (
        !refreshedThreadState.activeTurnId ||
        (expectedTurnId && refreshedThreadState.activeTurnId !== expectedTurnId)
      ) {
        return;
      }

      await this.request("turn/interrupt", {
        threadId: normalizedThreadId,
        turnId: refreshedThreadState.activeTurnId,
      });
      this.clearThreadStateCache(normalizedThreadId);
    }
  }

  public async startReview(
    threadId: string,
    target: CodexReviewTarget,
  ): Promise<CodexReviewResult> {
    return this.withTurnStart(threadId, () =>
      this.startInlineReview(threadId, target),
    );
  }

  private async startInlineReview(
    threadId: string,
    target: CodexReviewTarget,
  ): Promise<CodexReviewResult> {
    const id = threadId.trim();
    if (!id) throw new Error("threadId is required");
    const params = {
      threadId: id,
      target: parseReviewTarget(target),
      // Match Codex CLI: run the native reviewer in the current conversation.
      delivery: "inline",
    };
    await this.ensureConnected();
    await this.ensureInitialized();
    if (
      this.sharedSocket &&
      !this.newlyStartedThreads.has(id) &&
      !this.sharedThreadSubscriptions.has(id)
    ) {
      // A loaded shared thread can accept review/start without subscribing our
      // connection. Subscribe first so every browser receives review events.
      await this.resumeThread(id);
    }
    let result: unknown;
    try {
      result = await this.request("review/start", params);
    } catch (error) {
      if (!shouldRetryAfterResume(error)) throw error;
      await this.resumeThread(id);
      result = await this.request("review/start", params);
    }
    const record = result as {
      reviewThreadId?: string;
      turn?: { id?: string };
    };
    this.clearThreadStateCache(id);
    const reviewThreadId = record.reviewThreadId ?? id;
    this.newlyStartedThreads.delete(id);
    this.clearThreadStateCache(reviewThreadId);
    if (this.sharedSocket && reviewThreadId !== id) {
      await this.resumeThread(reviewThreadId);
    }
    return {
      threadId: reviewThreadId,
      turnId: record.turn?.id ?? null,
    };
  }

  public async listBackgroundTerminals(
    threadId: string,
  ): Promise<CodexBackgroundTerminal[]> {
    const id = threadId.trim();
    if (!id) throw new Error("threadId is required");
    const list = async () => {
      const terminals = new Map<string, CodexBackgroundTerminal>();
      const seen = new Set<string>();
      let cursor: string | null = null;
      for (let page = 0; page < 100; page++) {
        const result = asRecord(
          await this.request("thread/backgroundTerminals/list", {
            threadId: id,
            cursor,
            limit: 100,
          }),
        );
        if (
          !result ||
          !Array.isArray(result.data) ||
          (result.nextCursor !== null && typeof result.nextCursor !== "string")
        )
          throw new CodexAppServerTransportError(
            "Invalid background terminal list response",
          );
        for (const entry of result.data) {
          const terminal = parseBackgroundTerminal(entry);
          terminals.set(terminal.processId, terminal);
        }
        cursor = result.nextCursor as string | null;
        if (!cursor) return [...terminals.values()];
        if (seen.has(cursor))
          throw new CodexAppServerTransportError(
            "Repeated background terminal cursor",
          );
        seen.add(cursor);
      }
      throw new CodexAppServerTransportError(
        "Background terminal pagination limit exceeded",
      );
    };
    try {
      return await list();
    } catch (error) {
      if (!shouldRetryAfterResume(error)) throw error;
      // Not loaded, so no live terminals. Loading the session just to list
      // them would hold it here (Codex's writer lock) and keep it from the
      // program the user handed it to.
      return [];
    }
  }

  public async terminateBackgroundTerminal(
    threadId: string,
    processId: string,
  ): Promise<boolean> {
    const id = threadId.trim(),
      process = processId.trim();
    if (!id || !process) throw new Error("threadId and processId are required");
    const stop = () =>
      this.request("thread/backgroundTerminals/terminate", {
        threadId: id,
        processId: process,
      });
    let result;
    try {
      result = await stop();
    } catch (error) {
      if (!shouldRetryAfterResume(error)) throw error;
      await this.resumeThread(id);
      result = await stop();
    }
    const record = asRecord(result);
    if (!record || typeof record.terminated !== "boolean")
      throw new CodexAppServerTransportError(
        "Invalid background terminal termination response",
      );
    if (record.terminated) {
      const run = this.liveTerminalRunsByThread.get(id)?.get(process);
      if (run) {
        run.isRunning = false;
        run.updatedAt = Date.now();
      }
    }
    this.emitAppServerEvent({
      type: "background_terminals_changed",
      threadId: id,
      changeId: ++this.backgroundTerminalChangeId,
    });
    return record.terminated;
  }

  public async cleanBackgroundTerminals(threadId: string): Promise<void> {
    const normalizedThreadId = threadId.trim();
    if (!normalizedThreadId) {
      throw new Error("threadId is required");
    }

    try {
      await this.request("thread/backgroundTerminals/clean", {
        threadId: normalizedThreadId,
      });
    } catch (error) {
      if (!shouldRetryAfterResume(error)) {
        throw error;
      }

      await this.resumeThread(normalizedThreadId);
      await this.request("thread/backgroundTerminals/clean", {
        threadId: normalizedThreadId,
      });
    }
    for (const run of this.liveTerminalRunsByThread
      .get(normalizedThreadId)
      ?.values() ?? []) {
      run.isRunning = false;
      run.updatedAt = Date.now();
    }
    this.emitAppServerEvent({
      type: "background_terminals_changed",
      threadId: normalizedThreadId,
      changeId: ++this.backgroundTerminalChangeId,
    });
  }

  public async watchPluginSession(threadId: string): Promise<void> {
    await this.resumeThread(threadId);
  }

  public async readPluginSession(
    threadId: string,
  ): Promise<CodexPluginSession> {
    const [result, queue] = await Promise.all([
      this.readThreadWithTurns(threadId),
      this.listThreadQueue(threadId),
    ]);
    const thread = asRecord(asRecord(result)?.thread);
    const turns = extractTurnsFromThreadReadResult(result).map((value) => {
      const turn = asRecord(value) ?? {};
      const items = Array.isArray(turn.items) ? turn.items : [];
      const userText = items
        .flatMap((item) => {
          const record = asRecord(item);
          if (record?.type !== "userMessage") return [];
          return (Array.isArray(record.content) ? record.content : []).flatMap(
            (part) => {
              const entry = asRecord(part);
              return entry?.type === "text" && typeof entry.text === "string"
                ? [entry.text]
                : [];
            },
          );
        })
        .join("\n");
      const rawTime = turn.completedAt ?? turn.completed_at;
      const answers = items
        .map(asRecord)
        .filter((item) => item?.type === "agentMessage");
      const finalAnswers = answers.filter(
        (item) => item?.phase === "final_answer",
      );
      const timestamp =
        typeof rawTime === "number"
          ? rawTime < 1e12
            ? rawTime * 1000
            : rawTime
          : typeof rawTime === "string"
            ? Date.parse(rawTime)
            : NaN;
      return {
        id: asTrimmedString(turn.id) ?? "",
        status: toTurnStatus(turn.status),
        error: parseTurnError(turn.error),
        userText,
        assistantText: (finalAnswers.length
          ? finalAnswers
          : answers.filter((item) => !item?.phase)
        )
          .map((item) => (typeof item?.text === "string" ? item.text : ""))
          .join("\n"),
        compaction: items.some(
          (item) => asRecord(item)?.type === "contextCompaction",
        ),
        completedAt: Number.isFinite(timestamp) ? timestamp : null,
      };
    });
    const live = this.liveActiveTurnIdsByThread.get(threadId);
    return {
      threadId,
      cwd: asTrimmedString(thread?.cwd),
      path: asTrimmedString(thread?.path),
      codexHome: this.env?.CODEX_HOME || getCodexDir(),
      interactive:
        !!thread &&
        thread.canAcceptDirectInput !== false &&
        thread.archived !== true,
      activeTurnId:
        live ??
        [...turns].reverse().find((turn) => turn.status === "inProgress")?.id ??
        (extractThreadStatusFromReadResult(result) === "active"
          ? "unknown"
          : null),
      pendingInteraction:
        this.listPendingUserInputRequests(threadId).length > 0 ||
        this.listPendingApprovalRequests(threadId).length > 0 ||
        this.listPendingElicitations(threadId).length > 0,
      // If queue state cannot be verified, automatic submissions remain blocked.
      queue,
      queuedMessages: !queue.supported || queue.items.length > 0,
      turns,
    };
  }

  public async getThreadState(
    threadId: string,
    requestedTurnId?: string | null,
  ): Promise<CodexThreadState> {
    const normalizedThreadId = threadId.trim();
    if (!normalizedThreadId) {
      throw new Error("threadId is required");
    }

    const normalizedRequestedTurnId =
      typeof requestedTurnId === "string" && requestedTurnId.trim()
        ? requestedTurnId.trim()
        : null;

    // The first turn can start before its rollout is materialized. Live
    // lifecycle notifications are authoritative during that gap.
    const liveTurnId = this.liveActiveTurnIdsByThread.get(normalizedThreadId);
    if (
      liveTurnId &&
      (!normalizedRequestedTurnId || normalizedRequestedTurnId === liveTurnId)
    ) {
      return {
        threadId: normalizedThreadId,
        activeTurnId: liveTurnId,
        isGenerating: true,
        requestedTurnId: normalizedRequestedTurnId,
        requestedTurnStatus: normalizedRequestedTurnId ? "inProgress" : null,
      };
    }

    const state = await this.readCoalescer.getOrLoad(
      this.getThreadStateCacheKey(
        normalizedThreadId,
        normalizedRequestedTurnId,
      ),
      THREAD_STATE_CACHE_TTL_MS,
      async () => {
        const result = await this.readThreadWithTurns(
          normalizedThreadId,
          false,
        );

        const turns = extractTurnsFromThreadReadResult(result);
        let activeTurnId: string | null = null;
        let requestedTurnStatus: CodexTurnStatus | null = null;

        for (let index = turns.length - 1; index >= 0; index -= 1) {
          const turn = turns[index];
          if (!turn || typeof turn !== "object") {
            continue;
          }

          const turnId = asString(turn.id)?.trim() ?? "";
          const turnStatus = toTurnStatus(turn.status);

          if (
            normalizedRequestedTurnId &&
            turnId === normalizedRequestedTurnId &&
            turnStatus
          ) {
            requestedTurnStatus = turnStatus;
          }

          if (!activeTurnId && turnStatus === "inProgress" && turnId) {
            activeTurnId = turnId;
          }
        }

        const threadRuntimeStatus = extractThreadStatusFromReadResult(result);
        return {
          threadId: normalizedThreadId,
          activeTurnId,
          isGenerating:
            activeTurnId !== null || threadRuntimeStatus === "active",
          requestedTurnId: normalizedRequestedTurnId,
          requestedTurnStatus,
        };
      },
    );

    // A turn may have started while the history read was in flight.
    const latestLiveTurnId =
      this.liveActiveTurnIdsByThread.get(normalizedThreadId);
    return latestLiveTurnId
      ? {
          ...state,
          activeTurnId: latestLiveTurnId,
          isGenerating: true,
          requestedTurnStatus:
            normalizedRequestedTurnId === latestLiveTurnId
              ? "inProgress"
              : state.requestedTurnStatus,
        }
      : state;
  }

  public async getLastTurnDiff(threadId: string): Promise<CodexLastTurnDiff> {
    const normalizedThreadId = threadId.trim();
    if (!normalizedThreadId) {
      throw new Error("threadId is required");
    }

    const result = await this.readThreadWithTurns(normalizedThreadId);
    const turns = extractTurnsFromThreadReadResult(result);

    for (let index = turns.length - 1; index >= 0; index -= 1) {
      const turn = turns[index];
      if (!turn || typeof turn !== "object") {
        continue;
      }

      const files = extractFileChangesFromTurn(turn);
      if (files.length === 0) {
        continue;
      }

      const turnId = asString(turn.id)?.trim() || null;
      return {
        threadId: normalizedThreadId,
        turnId,
        files,
      };
    }

    const latestTurn = turns[turns.length - 1];
    const latestTurnId =
      latestTurn && typeof latestTurn === "object"
        ? asString(latestTurn.id)?.trim() || null
        : null;

    return {
      threadId: normalizedThreadId,
      turnId: latestTurnId,
      files: [],
    };
  }

  public listPendingUserInputRequests(
    threadId: string,
  ): CodexUserInputRequest[] {
    const normalizedThreadId = threadId.trim();
    if (!normalizedThreadId) {
      throw new Error("threadId is required");
    }

    return [...this.pendingUserInputRequests.values()]
      .filter((request) => request.threadId === normalizedThreadId)
      .map((request) => ({
        requestId: request.requestId,
        threadId: request.threadId,
        turnId: request.turnId,
        itemId: request.itemId,
        isBlocking: request.isBlocking,
        questions: request.questions,
      }));
  }

  public listPendingApprovalRequests(threadId: string): CodexApprovalRequest[] {
    const normalizedThreadId = threadId.trim();
    if (!normalizedThreadId) {
      throw new Error("threadId is required");
    }

    return [...this.pendingApprovalRequests.values()]
      .filter((request) => request.threadId === normalizedThreadId)
      .map((request) => ({
        requestId: request.requestId,
        threadId: request.threadId,
        turnId: request.turnId,
        itemId: request.itemId,
        kind: request.kind,
        reason: request.reason,
        command: request.command,
        cwd: request.cwd,
        permissions: request.permissions,
        availableDecisions: request.availableDecisions.map((option) => ({
          id: option.id,
          label: option.label,
          description: option.description,
        })),
      }));
  }

  public async submitUserInput(
    threadId: string,
    requestId: string,
    response: CodexUserInputResponsePayload,
  ): Promise<void> {
    const normalizedThreadId = threadId.trim();
    if (!normalizedThreadId) {
      throw new Error("threadId is required");
    }

    const normalizedRequestId = requestId.trim();
    if (!normalizedRequestId) {
      throw new Error("requestId is required");
    }

    const pendingRequest =
      this.pendingUserInputRequests.get(normalizedRequestId);
    if (!pendingRequest || pendingRequest.threadId !== normalizedThreadId) {
      throw new Error("request not found");
    }

    validateUserInputResponsePayload(response);

    if (pendingRequest.responseInFlight) {
      throw new Error("request response already in progress");
    }
    pendingRequest.responseInFlight = true;
    try {
      await this.respondToServerRequest(pendingRequest.rawRequestId, response);
      if (
        this.pendingUserInputRequests.get(normalizedRequestId) ===
        pendingRequest
      ) {
        this.removePendingUserInputRequest(normalizedRequestId);
      }
    } finally {
      pendingRequest.responseInFlight = false;
    }
  }

  /** Pending request IDs for every thread that is blocked on the user. */
  public listPendingRequestIdsByThread(): CodexPendingThreadRequests[] {
    const byThread = new Map<string, CodexPendingThreadRequests>();
    const entry = (threadId: string) => {
      let value = byThread.get(threadId);
      if (!value) {
        value = { threadId, approvalRequestIds: [], questionRequestIds: [] };
        byThread.set(threadId, value);
      }
      return value;
    };
    for (const request of this.pendingApprovalRequests.values())
      entry(request.threadId).approvalRequestIds.push(request.requestId);
    for (const request of this.pendingUserInputRequests.values())
      entry(request.threadId).questionRequestIds.push(request.requestId);
    for (const { request } of this.pendingElicitations.values())
      entry(request.threadId).questionRequestIds.push(request.requestId);
    return [...byThread.values()];
  }

  public listPendingElicitations(threadId: string): CodexElicitationRequest[] {
    return [...this.pendingElicitations.values()]
      .filter((pending) => pending.request.threadId === threadId.trim())
      .map((pending) => structuredClone(pending.request));
  }

  public async submitElicitation(
    threadId: string,
    requestId: string,
    response: CodexElicitationResponse,
  ): Promise<void> {
    const id = requestId.trim();
    const pending = this.pendingElicitations.get(id);
    if (!pending || pending.request.threadId !== threadId.trim())
      throw new Error("request not found");
    validateElicitationResponse(pending.request, response);
    if (pending.responseInFlight)
      throw new Error("request response already in progress");
    pending.responseInFlight = true;
    try {
      await this.respondToServerRequest(pending.rawRequestId, {
        action: response.action,
        content: response.content ?? null,
        _meta: null,
      });
      if (this.pendingElicitations.get(id) === pending)
        this.removePendingElicitation(id);
    } finally {
      pending.responseInFlight = false;
    }
  }

  private removePendingElicitation(requestId: string): void {
    const pending = this.pendingElicitations.get(requestId);
    if (!pending) return;
    this.pendingElicitations.delete(requestId);
    this.emitAppServerEvent({
      type: "elicitation_requests_changed",
      threadId: pending.request.threadId,
      requestId,
      pending: false,
    });
  }

  private clearPendingElicitations(): void {
    for (const id of this.pendingElicitations.keys())
      this.removePendingElicitation(id);
  }

  public async submitApproval(
    threadId: string,
    requestId: string,
    response: CodexApprovalResponsePayload,
  ): Promise<void> {
    const normalizedThreadId = threadId.trim();
    if (!normalizedThreadId) {
      throw new Error("threadId is required");
    }

    const normalizedRequestId = requestId.trim();
    if (!normalizedRequestId) {
      throw new Error("requestId is required");
    }

    const pendingRequest =
      this.pendingApprovalRequests.get(normalizedRequestId);
    if (!pendingRequest || pendingRequest.threadId !== normalizedThreadId) {
      throw new Error("request not found");
    }

    validateApprovalResponsePayload(response);
    const result = this.buildApprovalResult(pendingRequest, response);

    // Another client may be answering the same request; only one response
    // may reach the app-server for a given request id.
    if (pendingRequest.responseInFlight) {
      throw new Error("request response already in progress");
    }
    pendingRequest.responseInFlight = true;
    try {
      await this.respondToServerRequest(pendingRequest.rawRequestId, result);
      if (
        this.pendingApprovalRequests.get(normalizedRequestId) === pendingRequest
      ) {
        this.removePendingApprovalRequest(normalizedRequestId);
      }
    } finally {
      pendingRequest.responseInFlight = false;
    }
  }

  private buildApprovalResult(
    pendingRequest: PendingApprovalRequest,
    response: CodexApprovalResponsePayload,
  ): unknown {
    if (pendingRequest.kind === "permissions") {
      const grant = response.grant;
      if (grant !== "allow" && grant !== "deny") {
        throw new Error("response.grant must be 'allow' or 'deny'");
      }

      const scope = response.scope ?? "turn";
      if (scope !== "turn" && scope !== "session") {
        throw new Error("response.scope must be 'turn' or 'session'");
      }

      return {
        scope,
        permissions:
          grant === "allow"
            ? (pendingRequest.permissions ?? {})
            : ({} as Record<string, unknown>),
      };
    }

    const decisionId = asTrimmedString(response.decisionId);
    if (!decisionId) {
      throw new Error("response.decisionId is required");
    }

    if (
      pendingRequest.kind === "humanCommand" &&
      !["accept", "decline", "cancel"].includes(decisionId)
    ) {
      throw new Error("Human checkpoints require a one-time decision.");
    }

    const selectedDecision = pendingRequest.availableDecisions.find(
      (option) => option.id === decisionId,
    );
    if (!selectedDecision) {
      throw new Error("response.decisionId is invalid");
    }

    return { decision: selectedDecision.decision };
  }

  public listLiveTerminalRuns(threadId: string): CodexLiveTerminalRun[] {
    const normalizedThreadId = threadId.trim();
    if (!normalizedThreadId) {
      throw new Error("threadId is required");
    }

    this.pruneLiveTerminalRuns(normalizedThreadId);
    const runs = this.liveTerminalRunsByThread.get(normalizedThreadId);
    if (!runs || runs.size === 0) {
      return [];
    }

    return [...runs.values()].sort(
      (left, right) => right.updatedAt - left.updatedAt,
    );
  }

  public subscribeAppServerEvents(
    listener: (event: CodexAppServerEvent) => void,
  ): () => void {
    this.appServerEventListeners.add(listener);
    return () => {
      this.appServerEventListeners.delete(listener);
    };
  }

  public getLiveTerminalRun(
    threadId: string,
    processId: string,
  ): CodexLiveTerminalRun | null {
    const normalizedThreadId = threadId.trim();
    const normalizedProcessId = processId.trim();
    if (!normalizedThreadId || !normalizedProcessId) {
      throw new Error("threadId and processId are required");
    }

    this.pruneLiveTerminalRuns(normalizedThreadId);
    return (
      this.liveTerminalRunsByThread
        .get(normalizedThreadId)
        ?.get(normalizedProcessId) ?? null
    );
  }

  /**
   * Rollouts written by older Deck versions persist `originator: codex-deck`.
   * Codex prefers a resumed thread's persisted originator over the client's
   * `codex-tui` initialize identity, so migrate the session meta before the
   * app-server loads or forks the thread.
   */
  private async ensureLegacyDeckRolloutOriginator(
    threadId: string,
  ): Promise<void> {
    if (this.readOnly || this.rolloutOriginatorChecked.has(threadId)) return;
    this.rolloutOriginatorChecked.add(threadId);
    try {
      const result = await this.request("thread/read", {
        threadId,
        includeTurns: false,
      });
      const path = asTrimmedString(asRecord(asRecord(result)?.thread)?.path);
      if (path) await patchLegacyDeckRolloutOriginator(path);
    } catch {
      this.rolloutOriginatorChecked.delete(threadId);
    }
  }

  private async resumeThread(
    threadId: string,
    activeConfig?: ActiveCodexConfig,
    inheritModelSettings = true,
  ): Promise<void> {
    this.clearThreadStateCache(threadId);
    const params: Record<string, unknown> = {
      threadId,
      persistExtendedHistory: true,
    };
    const config = activeConfig ?? (await this.readActiveConfig());
    // Any config override on a cold resume can reapply home model defaults.
    // Reads and inherited sends let Codex restore the saved thread settings.
    if (!inheritModelSettings)
      this.applyActiveConfigToResumeParams(params, config);
    if (this.readOnly) this.applyReadOnlyThreadParams(params, config);
    if (!this.readOnly) {
      await this.ensureLegacyDeckRolloutOriginator(threadId);
      const mcpServer = await this.ensureCodexTuiMcpServer();
      if (mcpServer) this.applyCodexTuiMcpConfig(params, mcpServer);
    }
    await this.request("thread/resume", params);
    this.clearThreadStateCache(threadId);
  }

  private async updateThreadSettingsForTurn(
    threadId: string,
    turnParams: Record<string, unknown>,
  ): Promise<void> {
    const params: Record<string, unknown> = {
      threadId,
    };

    if (typeof turnParams.model === "string" && turnParams.model.trim()) {
      params.model = turnParams.model.trim();
    }

    if (turnParams.serviceTier !== undefined) {
      params.serviceTier = turnParams.serviceTier;
    }

    if (typeof turnParams.effort === "string" && turnParams.effort.trim()) {
      params.effort = turnParams.effort.trim();
    }

    if (turnParams.collaborationMode !== undefined) {
      params.collaborationMode = turnParams.collaborationMode;
    }

    if (Object.keys(params).length === 1) {
      return;
    }

    try {
      await this.request("thread/settings/update", params);
      this.clearThreadStateCache(threadId);
    } catch (error) {
      if (!shouldIgnoreThreadSettingsUpdateError(error)) {
        throw error;
      }
    }
  }

  private async readActiveConfig(
    cwd?: string | null,
  ): Promise<ActiveCodexConfig> {
    const result = await this.request("config/read", {
      includeLayers: false,
      ...(typeof cwd === "string" && cwd.trim() ? { cwd: cwd.trim() } : {}),
    });
    return extractActiveConfigFromConfigReadResult(result);
  }

  private applyActiveConfigToResumeParams(
    params: Record<string, unknown>,
    activeConfig: ActiveCodexConfig,
  ): void {
    if (activeConfig.model) {
      params.model = activeConfig.model;
    }
    if (activeConfig.modelProvider) {
      params.modelProvider = activeConfig.modelProvider;
    }
    if (activeConfig.serviceTier !== null) {
      params.serviceTier = activeConfig.serviceTier;
    }
    if (activeConfig.reasoningEffort) {
      params.config = {
        ...(asRecord(params.config) ?? {}),
        model_reasoning_effort: activeConfig.reasoningEffort,
      };
    }
  }

  private applyReadOnlyThreadParams(
    params: Record<string, unknown>,
    config: ActiveCodexConfig,
  ): void {
    params.sandbox = "read-only";
    params.approvalPolicy = "never";
    params.dynamicTools = [];
    params.config = {
      ...asRecord(params.config),
      default_permissions: ":read-only",
      mcp_servers: Object.fromEntries(
        (config.mcpServerNames ?? []).map((name) => [name, { enabled: false }]),
      ),
    };
  }

  private getThreadStateCacheKey(
    threadId: string,
    requestedTurnId: string | null,
  ): string {
    return `thread-state:${threadId}:${requestedTurnId ?? ""}`;
  }

  private clearThreadStateCache(threadId: string): void {
    const normalizedThreadId = threadId.trim();
    if (!normalizedThreadId) {
      return;
    }

    this.readCoalescer.clearMatching((key) =>
      key.startsWith(`thread-state:${normalizedThreadId}:`),
    );
  }

  private async readThread(
    threadId: string,
    includeTurns: boolean,
  ): Promise<unknown> {
    const requestPayload = {
      threadId,
      includeTurns,
    };

    try {
      return await this.request("thread/read", requestPayload);
    } catch (error) {
      if (!shouldRetryAfterResume(error)) {
        throw error;
      }

      await this.resumeThread(threadId);
      return await this.request("thread/read", requestPayload);
    }
  }

  private async readThreadWithTurns(
    threadId: string,
    includeItems = true,
  ): Promise<unknown> {
    const metadata = (await this.readThread(threadId, false)) as {
      thread?: Record<string, unknown>;
    };
    if (metadata?.thread?.historyMode !== "paginated") {
      return this.readThread(threadId, true);
    }

    // Request ascending pages explicitly: state and diff readers inspect the
    // newest turn last. Never treat a failed page as a complete history.
    const pages = async (method: string, extra: Record<string, unknown>) => {
      const records: Record<string, unknown>[] = [];
      const seen = new Set<string>();
      let cursor: string | undefined;
      do {
        let page: {
          data?: Record<string, unknown>[];
          nextCursor?: string | null;
        };
        try {
          page = (await this.request(method, {
            threadId,
            limit: 100,
            sortDirection: "asc",
            ...extra,
            ...(cursor ? { cursor } : {}),
          })) as typeof page;
        } catch (error) {
          // Before the first user message, a paginated thread has metadata but
          // no materialized history. It must remain eligible for its first turn.
          if (
            method === "thread/turns/list" &&
            cursor === undefined &&
            error instanceof CodexAppServerRpcError &&
            error.code === -32600 &&
            /not materialized yet; thread\/turns\/list is unavailable before first user message/i.test(
              error.message,
            )
          ) {
            return [];
          }
          throw error;
        }
        if (!Array.isArray(page?.data)) {
          throw new Error(`Invalid ${method} history page`);
        }
        records.push(...page.data);
        cursor = page.nextCursor ?? undefined;
        if (cursor !== undefined) {
          if (typeof cursor !== "string" || !cursor || seen.has(cursor)) {
            throw new Error(`Non-advancing ${method} history cursor`);
          }
          seen.add(cursor);
        }
      } while (cursor !== undefined);
      return records;
    };

    try {
      const turns = new Map<string, Record<string, unknown>>();
      for (const turn of await pages("thread/turns/list", {
        itemsView: "notLoaded",
      })) {
        if (typeof turn.id !== "string")
          throw new Error("Invalid history turn");
        turns.set(turn.id, { ...turn, items: [] });
      }
      if (!includeItems || turns.size === 0)
        return {
          ...metadata,
          thread: { ...metadata.thread, turns: [...turns.values()] },
        };
      const items = new Map<string, Map<string, unknown>>();
      for (const entry of await pages("thread/items/list", {})) {
        const item = entry.item as Record<string, unknown> | undefined;
        if (typeof entry.turnId !== "string" || typeof item?.id !== "string") {
          throw new Error("Invalid history item");
        }
        const turnItems = items.get(entry.turnId) ?? new Map();
        turnItems.set(item.id, item);
        items.set(entry.turnId, turnItems);
      }
      for (const [id, turn] of turns) {
        turn.items = [...(items.get(id)?.values() ?? [])];
      }
      return {
        ...metadata,
        thread: { ...metadata.thread, turns: [...turns.values()] },
      };
    } catch (error) {
      // Transitional servers may advertise paginated storage before exposing
      // both methods. Other failures must remain visible to callers.
      if (error instanceof CodexAppServerRpcError && error.code === -32601) {
        return this.readThread(threadId, true);
      }
      throw error;
    }
  }

  public async close(): Promise<void> {
    this.rejectAll(new CodexAppServerTransportError("app-server closed"));
    this.extensions.plugins.clearCatalog();
    this.clearPendingUserInputRequests();
    this.clearPendingApprovalRequests();
    this.clearPendingElicitations();
    this.recaps.cancelAll();
    this.realtimeVoice.resetAll("The Codex app-server stopped, ending voice.");
    this.hookRuns.clear();
    this.liveTerminalRunsByThread.clear();
    this.liveTerminalProcessByItemByThread.clear();
    this.liveTerminalPendingDeltaByItemByThread.clear();
    for (const message of this.stdoutMessageParser.finish()) {
      this.handleStdoutMessage(message);
    }
    this.liveActiveTurnIdsByThread.clear();
    this.readCoalescer.clearMatching(() => true);

    this.stderrReader?.close();
    this.stderrReader = null;

    // This is only our connection. Never stop the shared Codex daemon, which
    // may be running turns for the desktop app or other clients.
    const socket = this.sharedSocket;
    this.sharedSocket = null;
    this.sharedThreadSubscriptions.clear();
    socket?.close();

    if (this.process) {
      try {
        this.process.kill("SIGTERM");
      } catch {
        // Ignore process kill errors during shutdown.
      }
    }

    this.process = null;
    this.connectedProxyKey = null;
    this.initialized = false;
    this.initializeInFlight = null;
    this.serverUserAgent = null;
    this.rolloutOriginatorChecked.clear();
    await this.closeCodexTuiMcpServer();
    this.clearHeldThreads();
    this.onHomeActivityChanged?.();
  }

  /** A manual restart is per home. Never kill work in another page or client. */
  public async restartIfIdle(): Promise<void> {
    const revision = this.turnStartRevision;
    const connection = this.process ?? this.sharedSocket;
    const busy = () =>
      this.startingTurns.size > 0 ||
      this.initializeInFlight ||
      this.connectionInFlight ||
      this.appServerRestartInFlight ||
      this.releasingThreadIds.size > 0 ||
      this.listPendingRequestIdsByThread().length > 0 ||
      this.realtimeVoice.hasAnyLiveSession() ||
      [...this.heldThreads].some(
        ([id, status]) =>
          status === "active" || this.liveActiveTurnIdsByThread.has(id),
      );
    if (
      busy() ||
      (connection &&
        (!this.serverFailed || this.heldThreads.size > 0) &&
        (await this.anyTurnRunning(true))) ||
      revision !== this.turnStartRevision ||
      connection !== (this.process ?? this.sharedSocket) ||
      busy()
    ) {
      throw new CodexInputError(
        "Wait for all sessions in this home to finish before restarting Codex.",
      );
    }
    if (!(await this.restartAppServer())) {
      await this.ensureConnected();
      await this.ensureInitialized();
    }
  }

  public async restartAppServer(): Promise<boolean> {
    if (this.appServerRestartInFlight) {
      return this.appServerRestartInFlight;
    }

    const restart = this.restartAppServerInner();
    this.appServerRestartInFlight = restart;
    try {
      return await restart;
    } finally {
      this.appServerRestartInFlight = null;
    }
  }

  private async restartAppServerInner(): Promise<boolean> {
    const wasShared = this.sharedSocket !== null;
    const wasRunning = this.process !== null || wasShared;
    this.readCoalescer.clearMatching(() => true);
    this.newlyStartedThreads.clear();
    this.lastKnownProviderId = null;
    this.lastKnownProviderBaseUrl = null;
    if (!wasRunning) {
      return false;
    }

    console.warn(
      wasShared
        ? "[codex-deck] reconnecting to shared codex app-server"
        : "[codex-deck] restarting codex app-server",
    );
    await this.close();
    if (wasShared) await this.ensureConnected();
    else this.ensureStarted();
    try {
      await this.ensureInitialized();
    } catch (error) {
      await this.close();
      throw error;
    }
    return true;
  }

  private resolveAuthFilePath(): string {
    const codexHome =
      this.env?.CODEX_HOME?.trim() ||
      process.env.CODEX_HOME?.trim() ||
      join(homedir(), ".codex");
    return join(codexHome, "auth.json");
  }

  private readCodexAuthFileCredentials(): CodexAuthFileCredentials | null {
    try {
      const payload = JSON.parse(
        readFileSync(this.resolveAuthFilePath(), "utf-8"),
      ) as Record<string, unknown>;
      const apiKey =
        asTrimmedString(payload.OPENAI_API_KEY) ??
        asTrimmedString(payload.CODEX_API_KEY);
      const authMode =
        toAuthMode(payload.auth_mode ?? payload.authMode) ??
        (apiKey ? "apiKey" : null);
      const tokens = asRecord(payload.tokens);
      const accessToken = asTrimmedString(
        tokens?.access_token ?? tokens?.accessToken,
      );
      const token =
        authMode === "apiKey"
          ? apiKey
          : authMode === "chatgpt" || authMode === "chatgptAuthTokens"
            ? accessToken
            : (accessToken ?? apiKey);
      return authMode || token ? { authMode, token } : null;
    } catch {
      return null;
    }
  }

  private readCodexAuthFileStatus(): CodexAuthFileStatus {
    try {
      const payload = JSON.parse(
        readFileSync(this.resolveAuthFilePath(), "utf-8"),
      ) as Record<string, unknown>;
      return {
        authMode: toAuthMode(payload.auth_mode ?? payload.authMode),
        apiKey:
          asTrimmedString(payload.OPENAI_API_KEY) ??
          asTrimmedString(payload.CODEX_API_KEY) ??
          null,
      };
    } catch {
      return { authMode: null, apiKey: null };
    }
  }

  private readAuthFileFingerprint(): string {
    try {
      const content = readFileSync(this.resolveAuthFilePath());
      return createHash("sha256").update(content).digest("hex");
    } catch {
      return "absent";
    }
  }

  private rebaselineAuthFileFingerprint(): void {
    this.authFileFingerprint = this.readAuthFileFingerprint();
  }

  /**
   * The app-server subprocess caches ~/.codex/auth.json at startup and the
   * protocol offers no way to re-read it. When the file changes externally
   * (for example, the user swaps credentials while switching provider),
   * restart the subprocess so the next request picks up the new auth. The
   * restart is skipped while any loaded thread is actively generating; the
   * next idle call retries.
   */
  private async reloadAuthIfChanged(): Promise<void> {
    const existing = this.authReloadInFlight;
    if (existing) {
      await existing;
      return;
    }

    const reload = this.reloadAuthIfChangedInner();
    this.authReloadInFlight = reload;
    try {
      await reload;
    } finally {
      this.authReloadInFlight = null;
    }
  }

  private async reloadAuthIfChangedInner(): Promise<void> {
    if (this.sharedSocket) {
      await this.reloadSharedAuthIfChanged();
      return;
    }
    if (!this.process || this.authFileFingerprint === null) {
      return;
    }

    const currentFingerprint = this.readAuthFileFingerprint();
    if (currentFingerprint === this.authFileFingerprint) {
      return;
    }

    // Keep the old baseline while a turn runs, so a later call retries.
    if (await this.anyTurnRunning()) {
      console.warn(
        "[codex-deck] auth.json changed but a thread is actively generating; deferring app-server restart",
      );
      return;
    }

    console.warn("[codex-deck] auth.json changed; restarting codex app-server");
    await this.close();
    this.readCoalescer.clearMatching(() => true);
    this.lastKnownProviderId = null;
    this.lastKnownProviderBaseUrl = null;
  }

  private async reloadSharedAuthIfChanged(): Promise<void> {
    if (!this.sharedSocket || this.authFileFingerprint === null) {
      return;
    }

    const currentFingerprint = this.readAuthFileFingerprint();
    if (currentFingerprint === this.authFileFingerprint) {
      return;
    }

    const credentials = this.readCodexAuthFileCredentials();
    let matches = true;
    if (credentials) {
      try {
        const status = extractAuthStatusResult(
          await this.request("getAuthStatus", {
            includeToken: true,
            refreshToken: false,
          }),
        );
        matches = authStatusMatchesFile(status, credentials);
      } catch {
        // Keep the old baseline so a later call retries the check.
        return;
      }
    }
    if (matches) {
      this.authFileFingerprint = currentFingerprint;
      return;
    }

    // Keep the old baseline while a turn runs, so a later call retries.
    if (await this.anyTurnRunning()) {
      console.warn(
        "[codex-deck] auth.json changed but a thread is actively generating; deferring app-server switch",
      );
      return;
    }

    console.warn(
      "[codex-deck] auth.json changed; switching from stale shared codex app-server to a dedicated app-server",
    );
    for (const threadId of [...this.heldThreads.keys()]) {
      await this.request("thread/unsubscribe", { threadId }).catch(() => {});
    }
    await this.close();
    this.readCoalescer.clearMatching(() => true);
    this.lastKnownProviderId = null;
    this.lastKnownProviderBaseUrl = null;
    this.sharedAppServerDisabled = true;
  }

  /**
   * The app-server subprocess caches the model provider (including its
   * base_url) at startup. When the configured provider or its base_url
   * changes externally (for example, the user edits config.toml), restart
   * the subprocess so the next request picks up the new provider config.
   * The restart is skipped while any loaded thread is actively generating;
   * the next idle call retries.
   */
  private async reloadProviderIfChanged(
    activeConfig: ActiveCodexConfig,
  ): Promise<void> {
    const existing = this.providerReloadInFlight;
    if (existing) {
      await existing;
      return;
    }

    const reload = this.reloadProviderIfChangedInner(activeConfig);
    this.providerReloadInFlight = reload;
    try {
      await reload;
    } finally {
      this.providerReloadInFlight = null;
    }
  }

  private async reloadProviderIfChangedInner(
    activeConfig: ActiveCodexConfig,
  ): Promise<void> {
    if (!this.process) {
      return;
    }

    const currentProvider = activeConfig.modelProvider;
    const currentProviderBaseUrl = activeConfig.providerBaseUrl;

    // Lazily baseline the provider on the first call after process startup.
    if (this.lastKnownProviderId === null) {
      this.lastKnownProviderId = currentProvider;
      this.lastKnownProviderBaseUrl = currentProviderBaseUrl;
      return;
    }

    const providerChanged = currentProvider !== this.lastKnownProviderId;
    const baseUrlChanged =
      currentProviderBaseUrl !== this.lastKnownProviderBaseUrl;
    if (!providerChanged && !baseUrlChanged) {
      return;
    }

    // Keep the old baseline while a turn runs, so a later call retries.
    if (await this.anyTurnRunning()) {
      console.warn(
        "[codex-deck] model provider config changed but a thread is actively generating; deferring app-server restart",
      );
      return;
    }

    console.warn(
      providerChanged
        ? "[codex-deck] model provider changed; restarting codex app-server"
        : "[codex-deck] model provider base_url changed; restarting codex app-server",
    );
    await this.close();
    this.readCoalescer.clearMatching(() => true);
    this.lastKnownProviderId = null;
    this.lastKnownProviderBaseUrl = null;
  }

  /** The proxy variables the app-server should run with now. */
  private proxyEnvironment(): NodeJS.ProcessEnv {
    return this.readProxy ? codexProxyEnvironment(this.readProxy()) : {};
  }

  /** `env` with the current proxy, as a new app-server would get it. */
  private appServerEnvironment(): NodeJS.ProcessEnv {
    return { ...this.env, ...this.proxyEnvironment() };
  }

  /**
   * Whether a turn runs in a session this app-server holds; true when that
   * cannot be checked, so a restart waits. A standalone app-server holds
   * every session loaded in it; on Codex's shared daemon only the ones this
   * client opened are its own.
   */
  private async anyTurnRunning(requireKnownStatus = false): Promise<boolean> {
    try {
      const threadIds = this.sharedSocket
        ? [...this.heldThreads.keys()]
        : await this.listLoadedThreadIds();
      for (const threadId of threadIds) {
        const status = extractThreadStatusFromReadResult(
          await this.request("thread/read", { threadId, includeTurns: false }),
        );
        if (status === "active" || (requireKnownStatus && status === "unknown"))
          return true;
      }
      return false;
    } catch {
      return true;
    }
  }

  /**
   * The app-server keeps the proxy variables it started with. When the
   * proxy settings changed since, restart it (or leave Codex's shared
   * daemon, which has its own) so the next turn goes through the new proxy.
   * Skipped while a turn runs; the next call retries.
   */
  private async reloadProxyIfChanged(): Promise<void> {
    if (!this.readProxy) return;
    const existing = this.proxyReloadInFlight;
    if (existing) {
      await existing;
      return;
    }
    const reload = this.reloadProxyIfChangedInner();
    this.proxyReloadInFlight = reload;
    try {
      await reload;
    } finally {
      this.proxyReloadInFlight = null;
    }
  }

  private async reloadProxyIfChangedInner(): Promise<void> {
    if (!this.process && !this.sharedSocket) return;
    const next = JSON.stringify(this.proxyEnvironment());
    if (this.connectedProxyKey === null || next === this.connectedProxyKey)
      return;
    if (await this.anyTurnRunning()) {
      if (this.deferredProxyKey !== next) {
        this.deferredProxyKey = next;
        console.warn(
          "[codex-deck] proxy settings changed but a thread is actively generating; deferring app-server restart",
        );
      }
      return;
    }
    this.deferredProxyKey = null;
    console.warn(
      "[codex-deck] proxy settings changed; restarting codex app-server",
    );
    if (this.sharedSocket) {
      // Let the daemon unload this client's sessions, so the app-server
      // that replaces it can open them.
      for (const threadId of [...this.heldThreads.keys()])
        await this.request("thread/unsubscribe", { threadId }).catch(() => {});
    }
    await this.close();
    this.readCoalescer.clearMatching(() => true);
    this.lastKnownProviderId = null;
    this.lastKnownProviderBaseUrl = null;
  }

  private ensureStarted(): void {
    if (this.process) {
      return;
    }

    const spawnSpec = createCodexAppServerSpawnSpec(this.executablePath);
    // Capture the auth snapshot before spawning. If auth.json changes while
    // the child is starting, the next pre-turn check must see the difference
    // instead of incorrectly treating the new file as already loaded.
    const authFileFingerprint = this.readAuthFileFingerprint();
    const proxyEnvironment = this.proxyEnvironment();
    const inheritedTerm =
      this.env?.TERM?.trim() || process.env.TERM?.trim() || "";
    // The app-server uses the terminal identity in its User-Agent. A daemon
    // service often has no terminal or TERM=dumb, unlike an interactive TUI.
    const terminalEnvironment =
      inheritedTerm && inheritedTerm.toLowerCase() !== "dumb"
        ? {}
        : { TERM: "xterm-256color" };
    const child = spawn(spawnSpec.command, spawnSpec.args, {
      cwd: this.cwd,
      env: {
        ...process.env,
        ...this.env,
        ...proxyEnvironment,
        ...terminalEnvironment,
        CODEX_USER_AGENT: this.userAgent,
        CODEX_CLIENT_ID: `codex-deck-${randomUUID()}`,
      },
      shell: spawnSpec.shell,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.authFileFingerprint = authFileFingerprint;
    this.connectedProxyKey = JSON.stringify(proxyEnvironment);

    child.on("exit", (code, signal) => {
      if (this.process !== child) {
        return;
      }
      this.handleProcessExit(
        `app-server exited (code=${String(code)}, signal=${String(signal)})`,
      );
    });

    child.on("error", (error) => {
      if (this.process !== child) {
        return;
      }
      this.handleProcessExit(`app-server process error: ${error.message}`);
    });

    child.stdout.on("data", (chunk: Buffer) => {
      if (this.process !== child) {
        return;
      }
      for (const message of this.stdoutMessageParser.push(chunk)) {
        this.handleStdoutMessage(message);
      }
    });

    this.stderrReader = createInterface({ input: child.stderr });
    this.stderrReader.on("line", (line) => {
      const text = line.trim();
      if (!text) {
        return;
      }
      console.error(`[codex app-server] ${text}`);
    });

    this.process = child;
  }

  private async ensureConnected(): Promise<void> {
    if (this.process || this.sharedSocket?.readyState === WebSocket.OPEN) {
      return;
    }
    if (this.connectionInFlight) return this.connectionInFlight;

    const connect = async () => {
      const codexHome =
        this.env?.CODEX_HOME?.trim() ||
        process.env.CODEX_HOME?.trim() ||
        join(homedir(), ".codex");
      const proxyEnvironment = this.proxyEnvironment();
      const socketPath = this.sharedAppServerDisabled
        ? null
        : hasCodexProxyEnvironment({
              ...this.env,
              ...proxyEnvironment,
            })
          ? null
          : this.sharedSocketPath === undefined
            ? findSharedAppServerSocket(codexHome)
            : this.sharedSocketPath;
      if (socketPath) {
        try {
          await this.connectSharedAppServer(socketPath);
          const hasTuiIdentity = await this.sharedAppServerHasTuiIdentity();
          if (!hasTuiIdentity) {
            console.warn(
              "[codex-deck] shared codex app-server was initialized by a different client; starting a dedicated app-server",
            );
            await this.close();
            this.sharedAppServerDisabled = true;
          } else if (!(await this.sharedAppServerHasCurrentAuth())) {
            console.warn(
              "[codex-deck] shared codex app-server has stale auth; starting a dedicated app-server",
            );
            await this.close();
            this.sharedAppServerDisabled = true;
          } else {
            this.authFileFingerprint = this.readAuthFileFingerprint();
            this.connectedProxyKey = JSON.stringify(proxyEnvironment);
            return;
          }
        } catch {
          // Older installations and stale daemon sockets still use the
          // standalone app-server. Never retry a turn after a lost connection.
        }
      }
      this.ensureStarted();
    };
    this.connectionInFlight = connect();
    try {
      await this.connectionInFlight;
    } finally {
      this.connectionInFlight = null;
    }
  }

  private async connectSharedAppServer(socketPath: string): Promise<void> {
    const socket = new WebSocket(`ws+unix://${socketPath}:/`, {
      handshakeTimeout: 1_000,
      maxPayload: MAX_APP_SERVER_MESSAGE_BYTES,
    });
    this.sharedSocket = socket;
    try {
      await new Promise<void>((resolve, reject) => {
        let opened = false;
        let closeReason: string | undefined;
        socket.once("open", () => {
          opened = true;
          resolve();
        });
        socket.on("message", (data) => {
          if (this.sharedSocket !== socket) return;
          try {
            const message: unknown = JSON.parse(data.toString());
            const record = asRecord(message);
            if (record) this.handleStdoutMessage(record);
          } catch {
            closeReason = "Invalid app-server JSON";
            socket.close(1002, "Invalid app-server JSON");
          }
        });
        socket.on("error", (error) => {
          if (!opened) reject(error);
          // ws emits the cause before close. Preserve it for pending RPCs
          // without exposing any of the message contents.
          if (
            (error as NodeJS.ErrnoException).code ===
            "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH"
          )
            closeReason = `Shared app-server message exceeded the ${MAX_APP_SERVER_MESSAGE_BYTES / 1024 / 1024} MiB limit`;
        });
        socket.on("close", () => {
          if (!opened) reject(new Error("app-server socket closed"));
          if (this.sharedSocket !== socket) return;
          this.sharedSocket = null;
          this.handleProcessExit(
            closeReason ?? new CodexSharedConnectionClosedError(),
          );
        });
      });
    } catch (error) {
      if (this.sharedSocket === socket) this.sharedSocket = null;
      socket.terminate();
      throw error;
    }
  }

  private async sharedAppServerHasCurrentAuth(): Promise<boolean> {
    const credentials = this.readCodexAuthFileCredentials();
    if (!credentials) {
      return true;
    }
    try {
      await this.ensureInitialized();
      const status = extractAuthStatusResult(
        await this.requestRaw(
          "getAuthStatus",
          { includeToken: true, refreshToken: false },
          this.requestTimeoutMs,
        ),
      );
      return authStatusMatchesFile(status, credentials);
    } catch {
      return false;
    }
  }

  private async sharedAppServerHasTuiIdentity(): Promise<boolean> {
    try {
      await this.ensureInitialized();
    } catch {
      return false;
    }
    // The managed daemon keeps the originator of its first initiating client
    // for the whole process. A daemon first opened by an older Deck (or
    // another client) would keep sending that originator despite our
    // `codex-tui` initialize request, so prefer a dedicated app-server.
    return (
      !this.serverUserAgent || this.serverUserAgent.startsWith("codex-tui/")
    );
  }

  private async ensureInitialized(): Promise<void> {
    if (this.initialized) {
      return;
    }

    if (this.initializeInFlight) {
      return this.initializeInFlight;
    }

    this.initializeInFlight = (async () => {
      const clientVersion = await this.resolveClientVersion();
      const result = await this.requestRaw(
        "initialize",
        {
          clientInfo: {
            // Mirror the official interactive client so originator/User-Agent
            // and response metadata match a direct `codex` TUI session.
            name: "codex-tui",
            version: clientVersion,
          },
          capabilities: {
            experimentalApi: true,
            requiredHumanApproval: true,
            mcpServerOpenaiFormElicitation: true,
            extensions: {
              "openai/form": {},
              "openai/elicitation": { form: {} },
            },
          },
        },
        this.requestTimeoutMs,
      );

      if (!result || typeof result !== "object") {
        throw new CodexAppServerTransportError(
          "Invalid initialize response from codex app-server",
        );
      }
      this.serverUserAgent =
        asTrimmedString(asRecord(result)?.userAgent) ?? null;

      await this.writeMessage({ method: "initialized", params: {} });
      this.initialized = true;
      this.serverFailed = false;
    })()
      .catch((error) => {
        this.serverFailed = true;
        throw error;
      })
      .finally(() => {
        this.initializeInFlight = null;
        this.onHomeActivityChanged?.();
      });
    this.onHomeActivityChanged?.();

    return this.initializeInFlight;
  }

  private async request(method: string, params: unknown): Promise<unknown> {
    await this.ensureConnected();

    if (method !== "initialize") {
      await this.ensureInitialized();
    }

    let result: unknown;
    try {
      result = await this.requestRaw(method, params, this.requestTimeoutMs);
    } catch (error) {
      if (
        method === "thread/resume" &&
        error instanceof CodexAppServerRpcError &&
        /already has an active writer/i.test(error.message)
      )
        throw new CodexThreadHeldElsewhereError(
          asTrimmedString(asRecord(params)?.threadId) ?? null,
        );
      throw error;
    }
    if (this.sharedSocket && method === "thread/resume") {
      const threadId = asTrimmedString(asRecord(params)?.threadId);
      if (threadId) this.sharedThreadSubscriptions.add(threadId);
    }
    if (
      method === "thread/start" ||
      method === "thread/resume" ||
      method === "thread/fork"
    ) {
      // These responses carry the thread's permission settings.
      const thread = asRecord(asRecord(result)?.thread);
      const threadId =
        asTrimmedString(thread?.id) ??
        (method === "thread/resume"
          ? asTrimmedString(asRecord(params)?.threadId)
          : null);
      if (threadId) {
        this.permissions.observe(threadId, result);
        this.clearHeldElsewhere(threadId);
        this.noteHeldThread(
          threadId,
          toThreadRuntimeStatus(thread?.status),
          true,
        );
        this.noteHeldThreadName(threadId, thread?.name);
      }
    }
    return result;
  }

  private async requestRaw(
    method: string,
    params: unknown,
    timeoutMs: number,
  ): Promise<unknown> {
    if (!this.process && !this.sharedSocket) {
      throw new CodexAppServerTransportError("app-server failed to start");
    }

    const id = ++this.requestId;

    const payload = {
      jsonrpc: "2.0",
      id,
      method,
      params,
    };

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new CodexAppServerTransportError(
            `app-server request timed out: ${method}`,
          ),
        );
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });

      void this.writeMessage(payload).catch((error: Error) => {
        const pendingRequest = this.pending.get(id);
        if (!pendingRequest) {
          return;
        }

        clearTimeout(pendingRequest.timer);
        this.pending.delete(id);
        pendingRequest.reject(
          new CodexAppServerTransportError(
            `Failed to write app-server request: ${error.message}`,
          ),
        );
      });
    });
  }

  private writeMessage(payload: unknown): Promise<void> {
    return new Promise((resolve, reject) => {
      const callback = (error?: Error | null) => {
        if (error) reject(error);
        else resolve();
      };
      const text = JSON.stringify(payload);
      if (this.sharedSocket?.readyState === WebSocket.OPEN) {
        this.sharedSocket.send(text, callback);
      } else if (this.process) {
        this.process.stdin.write(`${text}\n`, callback);
      } else {
        reject(new CodexAppServerTransportError("app-server is not connected"));
      }
    });
  }

  private handleStdoutMessage(message: Record<string, unknown>): void {
    const idValue = message.id;
    const method = typeof message.method === "string" ? message.method : null;
    const hasResult = Object.prototype.hasOwnProperty.call(message, "result");
    const hasError = Object.prototype.hasOwnProperty.call(message, "error");

    if ((hasResult || hasError) && typeof idValue === "number") {
      this.resolvePendingRequest(idValue, message);
      return;
    }

    if (
      method &&
      !hasResult &&
      !hasError &&
      !Object.prototype.hasOwnProperty.call(message, "id")
    ) {
      this.handleServerNotification(method, message.params);
      return;
    }

    if (
      (typeof idValue === "number" || typeof idValue === "string") &&
      method &&
      Object.prototype.hasOwnProperty.call(message, "params")
    ) {
      if (this.recaps.rejectInteraction(message.params)) {
        void this.writeMessage({
          id: idValue,
          error: {
            code: -32600,
            message: "Interactions are disabled for isolated recaps.",
          },
        }).catch(() => {});
        return;
      }
      if (method === "item/tool/requestUserInput") {
        if (this.handleRequestUserInput(idValue, message.params)) {
          return;
        }
      }

      if (method === "mcpServer/elicitation/request") {
        const request = parseElicitationRequest(
          String(idValue),
          message.params,
        );
        if (request) {
          this.pendingElicitations.set(String(idValue), {
            request,
            rawRequestId: idValue,
            responseInFlight: false,
          });
          this.emitAppServerEvent({
            type: "elicitation_requests_changed",
            threadId: request.threadId,
            requestId: request.requestId,
            pending: true,
          });
          return;
        }
      }

      if (this.handleApprovalRequest(idValue, method, message.params)) {
        return;
      }

      if (method === "item/tool/call") {
        // Answered once by the backend (never by browsers), including failures.
        void this.dynamicTools.handleToolCallRequest(
          idValue,
          message.params,
          (response) => this.respondToServerRequest(idValue, response),
        );
        return;
      }

      void this.respondMethodNotFound(idValue, method);
    }
  }

  private handleServerNotification(method: string, params: unknown): void {
    this.trackThreadContext(method, params);
    if (this.recaps.handleNotification(method, params)) return;
    if (this.realtimeVoice.handleNotification(method, params)) return;
    this.permissions.handleNotification(method, params);
    if (this.guardianReviews.handleNotification(method, params)) return;
    if (this.extensions.handleNotification(method, params)) return;
    if (this.organization.handleNotification(method, params)) return;
    if (method === "account/rateLimits/updated") {
      this.notifyNativeState("usage");
      return;
    }
    if (method === "thread/attachment/updated") {
      const threadId = asTrimmedString(asRecord(params)?.threadId);
      if (threadId) this.notifyNativeState("attachments", threadId);
      return;
    }
    if (method === "thread/reverted") {
      // Reverts from any client (TUI, desktop, other tabs) replace the rollout.
      const threadId = asTrimmedString(asRecord(params)?.threadId);
      if (threadId) {
        this.clearThreadStateCache(threadId);
        this.notifyNativeState("history", threadId);
      }
      return;
    }
    if (
      method === "mcpServer/startupStatus/updated" ||
      method === "mcpServer/oauthLogin/completed"
    ) {
      const value = asRecord(params);
      if (value && typeof value.name === "string") {
        const update = {
          ...value,
          name: value.name,
          threadId: typeof value.threadId === "string" ? value.threadId : null,
        } as McpRuntimeUpdate;
        this.mcpUpdates = this.mcpUpdates.filter(
          (old) =>
            !(
              old.name === update.name &&
              old.threadId === update.threadId &&
              (old.environmentId ?? null) === (update.environmentId ?? null) &&
              (old.loginId ?? null) === (update.loginId ?? null) &&
              (old.status !== undefined) === (update.status !== undefined)
            ),
        );
        this.mcpUpdates.push(update);
        this.mcpUpdates = this.mcpUpdates.slice(-256);
        this.notifyNativeState("mcp", update.threadId);
      }
      return;
    }
    const notification = this.operationalNotifications.record(method, params);
    if (notification) {
      this.emitAppServerEvent({
        type: "operational_notification",
        threadId: notification.threadId,
        notification,
      });
      if (["warning", "configWarning", "deprecationNotice"].includes(method)) {
        this.notifyNativeState("diagnostics", notification.threadId);
      }
      return;
    }
    if (method === "account/updated" || method === "account/login/completed") {
      // The app-server rewrites auth.json itself (for example on ChatGPT
      // token refresh). Re-baseline the fingerprint so those self-writes do
      // not trigger a needless subprocess restart.
      this.rebaselineAuthFileFingerprint();
      this.notifyNativeState("daybreak");
      this.notifyNativeState("usage");
      return;
    }

    if (method === "thread/status/changed") {
      this.handleThreadStatusChangedNotification(params);
      this.dynamicTools.handleThreadStatusChanged(params);
      return;
    }

    if (method === "thread/closed") {
      // Unloaded (stopped here, or by Codex): its writer lock is free.
      const threadId = asTrimmedString(asRecord(params)?.threadId);
      if (threadId) {
        this.newlyStartedThreads.delete(threadId);
        this.sharedThreadSubscriptions.delete(threadId);
        this.liveActiveTurnIdsByThread.delete(threadId);
        this.clearThreadStateCache(threadId);
        this.dropHeldThread(threadId);
      }
      return;
    }

    if (method === "thread/queue/changed") {
      const threadId = asTrimmedString(asRecord(params)?.threadId);
      if (threadId) this.notifyNativeState("queue", threadId);
      return;
    }

    if (method === "thread/started") {
      this.handleThreadStartedNotification(params);
      return;
    }

    if (method === "thread/name/updated") {
      const record = asRecord(params);
      const id = asTrimmedString(record?.threadId);
      if (id) this.noteHeldThreadName(id, record?.threadName);
    }
    if (
      [
        "thread/deleted",
        "thread/archived",
        "thread/unarchived",
        "thread/name/updated",
      ].includes(method)
    ) {
      this.notifyNativeState("side-chats");
    }

    if (method === "turn/started" || method === "turn/completed") {
      this.handleTurnLifecycleNotification(method, params);
      return;
    }

    if (!params || typeof params !== "object") {
      return;
    }

    if (method === "hook/started" || method === "hook/completed") {
      const event = parseHookRun(params);
      if (event) {
        this.hookRuns.record(event);
        this.emitAppServerEvent({ type: "hook_run", ...event });
      }
      return;
    }

    if (method === "item/started") {
      this.handleItemStartedNotification(params);
      return;
    }

    if (method === "item/completed") {
      this.handleItemCompletedNotification(params);
      return;
    }

    if (method === "item/commandExecution/outputDelta") {
      this.handleCommandExecutionOutputDeltaNotification(params);
      return;
    }

    if (method === "item/agentMessage/delta") {
      this.handleAgentMessageDeltaNotification(params);
      return;
    }

    if (method === "item/plan/delta") {
      this.handlePlanDeltaNotification(params);
      return;
    }

    if (method === "item/reasoning/summaryTextDelta") {
      this.handleReasoningSummaryDeltaNotification(params);
      return;
    }

    if (method === "item/reasoning/textDelta") {
      this.handleReasoningTextDeltaNotification(params);
      return;
    }

    if (method === "error") {
      this.handleErrorNotification(params);
      return;
    }

    if (method === "serverRequest/resolved") {
      this.handleServerRequestResolved(params);
    }
  }

  private handleThreadStartedNotification(params: unknown): void {
    const record = asRecord(params);
    const thread = asRecord(record?.thread);
    const threadId = asTrimmedString(
      thread?.id ?? record?.threadId ?? record?.thread_id,
    );
    if (!threadId) {
      return;
    }

    this.emitAppServerEvent({
      type: "thread_status",
      threadId,
      status: toThreadRuntimeStatus(thread?.status),
      turnId: null,
    });
  }

  private handleThreadStatusChangedNotification(params: unknown): void {
    const record = asRecord(params);
    const threadId = asTrimmedString(record?.threadId ?? record?.thread_id);
    if (!threadId) {
      return;
    }

    const status = toThreadRuntimeStatus(record?.status);
    if (
      status === "idle" ||
      status === "notLoaded" ||
      status === "systemError"
    ) {
      this.liveActiveTurnIdsByThread.delete(threadId);
    }
    this.clearThreadStateCache(threadId);
    this.emitAppServerEvent({
      type: "thread_status",
      threadId,
      status,
      turnId: null,
    });
  }

  private handleTurnLifecycleNotification(
    method: "turn/started" | "turn/completed",
    params: unknown,
  ): void {
    const record = asRecord(params);
    const turn = asRecord(record?.turn);
    const threadId = asTrimmedString(record?.threadId ?? record?.thread_id);
    const turnId = asTrimmedString(
      turn?.id ?? record?.turnId ?? record?.turn_id,
    );
    if (!threadId) {
      return;
    }
    if (this.realtimeVoice.hasLiveSession(threadId)) {
      this.notifyNativeState("voice-history", threadId);
    }

    if (turnId) {
      if (method === "turn/started") {
        this.liveActiveTurnIdsByThread.set(threadId, turnId);
      } else if (this.liveActiveTurnIdsByThread.get(threadId) === turnId) {
        this.liveActiveTurnIdsByThread.delete(threadId);
      }
    }
    this.clearThreadStateCache(threadId);
    this.emitAppServerEvent({
      type: "thread_status",
      threadId,
      status: method === "turn/started" ? "active" : "idle",
      turnId,
      ...(method === "turn/completed"
        ? {
            terminalStatus: toTurnStatus(turn?.status),
            error: parseTurnError(turn?.error),
            timestamp: Date.now(),
          }
        : {}),
    });
  }

  private handleErrorNotification(params: unknown): void {
    const notification = asRecord(params);
    if (!notification) {
      return;
    }

    const threadId = asTrimmedString(
      notification.threadId ?? notification.thread_id,
    );
    const turnId = asTrimmedString(notification.turnId ?? notification.turn_id);
    if (!threadId || !turnId) {
      return;
    }

    const error = parseTurnError(notification.error);
    const willRetry =
      notification.willRetry === true || notification.will_retry === true;
    this.emitAppServerEvent({
      type: "error",
      threadId,
      turnId,
      willRetry,
      error,
    });

    this.clearThreadStateCache(threadId);
  }

  private emitAppServerEvent(event: CodexAppServerEvent): void {
    if (event.type === "thread_status") {
      this.noteHeldThread(event.threadId, event.status);
    }
    if (
      event.type === "approval_requests_changed" ||
      event.type === "user_input_requests_changed" ||
      event.type === "elicitation_requests_changed" ||
      (event.type === "native_state_changed" && event.scope === "voice")
    )
      this.onHomeActivityChanged?.();
    for (const listener of this.appServerEventListeners) {
      listener(event);
    }
  }

  private parseTextDeltaNotification(params: unknown): {
    threadId: string;
    turnId: string;
    itemId: string;
    delta: string;
  } | null {
    const notification = asRecord(params);
    if (!notification) {
      return null;
    }

    const threadId = asTrimmedString(
      notification.threadId ?? notification.thread_id,
    );
    const turnId = asTrimmedString(notification.turnId ?? notification.turn_id);
    const itemId = asTrimmedString(notification.itemId ?? notification.item_id);
    const delta = asString(notification.delta) ?? "";
    if (!threadId || !turnId || !itemId || !delta) {
      return null;
    }

    return { threadId, turnId, itemId, delta };
  }

  private handleAgentMessageDeltaNotification(params: unknown): void {
    const notification = this.parseTextDeltaNotification(params);
    if (!notification) {
      return;
    }

    this.emitAppServerEvent({
      type: "assistant_delta",
      ...notification,
    });
  }

  private handlePlanDeltaNotification(params: unknown): void {
    const notification = this.parseTextDeltaNotification(params);
    if (!notification) {
      return;
    }

    this.emitAppServerEvent({
      type: "plan_delta",
      ...notification,
    });
  }

  private handleReasoningSummaryDeltaNotification(params: unknown): void {
    const notification = this.parseTextDeltaNotification(params);
    if (!notification) {
      return;
    }

    const record = asRecord(params);
    const summaryIndex =
      asFiniteNumber(record?.summaryIndex ?? record?.summary_index) ?? 0;

    this.emitAppServerEvent({
      type: "reasoning_summary_delta",
      ...notification,
      summaryIndex,
    });
  }

  private handleReasoningTextDeltaNotification(params: unknown): void {
    const notification = this.parseTextDeltaNotification(params);
    if (!notification) {
      return;
    }

    const record = asRecord(params);
    const contentIndex =
      asFiniteNumber(record?.contentIndex ?? record?.content_index) ?? 0;

    this.emitAppServerEvent({
      type: "reasoning_text_delta",
      ...notification,
      contentIndex,
    });
  }

  private handleItemStartedNotification(params: unknown): void {
    const notification = asRecord(params);
    if (!notification) {
      return;
    }

    const threadId = asTrimmedString(
      notification.threadId ?? notification.thread_id,
    );
    const item = asRecord(notification.item);
    if (!threadId || !item) {
      return;
    }

    const turnId = asTrimmedString(notification.turnId ?? notification.turn_id);
    const itemId = asTrimmedString(item.id);
    const startedType = String(item.type).replace(/_/g, "").toLowerCase();
    if (
      turnId &&
      itemId &&
      ["agentmessage", "reasoning", "plan", "imagegeneration"].includes(
        startedType,
      )
    ) {
      const metadata = readConversationItemMetadata(notification, item);
      this.emitAppServerEvent({
        type:
          startedType === "imagegeneration"
            ? "image_generation_updated"
            : "item_started",
        threadId,
        turnId,
        itemId,
        item:
          startedType === "imagegeneration"
            ? item
            : { type: item.type, id: itemId },
        metadata,
      });
    }

    this.emitCollabAgentItemEvent(
      threadId,
      asTrimmedString(notification.turnId ?? notification.turn_id),
      item,
    );

    const itemType = asTrimmedString(item.type)?.toLowerCase() ?? "";
    if (itemType !== "commandexecution" && itemType !== "command_execution") {
      return;
    }

    const processId = asTrimmedString(item.processId ?? item.process_id);
    const callId = asTrimmedString(item.id);
    if (!processId || !callId) {
      return;
    }

    const command = asTrimmedString(item.command) ?? "(unknown command)";
    const updatedAt = Date.now();
    const output = this.consumePendingLiveDelta(threadId, callId);

    this.setLiveTerminalRun(threadId, processId, {
      threadId,
      processId,
      callId,
      command,
      output,
      isRunning: true,
      updatedAt,
    });
    this.mapLiveTerminalProcessId(threadId, callId, processId);
  }

  private handleItemCompletedNotification(params: unknown): void {
    const notification = asRecord(params);
    if (!notification) {
      return;
    }

    const threadId = asTrimmedString(
      notification.threadId ?? notification.thread_id,
    );
    const item = asRecord(notification.item);
    if (!threadId || !item) {
      return;
    }

    const turnId = asTrimmedString(notification.turnId ?? notification.turn_id);
    const itemId = asTrimmedString(item.id);
    const completedType = asTrimmedString(item.type)
      ?.toLowerCase()
      .replace(/_/g, "");
    if (
      turnId &&
      itemId &&
      ["agentmessage", "reasoning", "plan", "imagegeneration"].includes(
        completedType ?? "",
      )
    ) {
      const metadata = readConversationItemMetadata(notification, item);
      this.emitAppServerEvent({
        type: "item_completed",
        threadId,
        turnId,
        itemId,
        item: getAnswerRestriction(metadata.moderation)
          ? { id: itemId, type: item.type, phase: item.phase }
          : item,
        metadata,
      });
    }

    this.emitCollabAgentItemEvent(
      threadId,
      asTrimmedString(notification.turnId ?? notification.turn_id),
      item,
    );

    const itemType = asTrimmedString(item.type)?.toLowerCase() ?? "";
    if (itemType !== "commandexecution" && itemType !== "command_execution") {
      return;
    }

    const callId = asTrimmedString(item.id);
    const processId =
      asTrimmedString(item.processId ?? item.process_id) ??
      (callId ? this.getLiveProcessIdForItem(threadId, callId) : null);
    if (!processId) {
      return;
    }

    const runsForThread = this.liveTerminalRunsByThread.get(threadId);
    const existing = runsForThread?.get(processId);
    const command =
      asTrimmedString(item.command) ?? existing?.command ?? "(unknown command)";
    const aggregatedOutput = asString(
      item.aggregatedOutput ?? item.aggregated_output,
    );

    this.setLiveTerminalRun(threadId, processId, {
      threadId,
      processId,
      callId: callId ?? existing?.callId ?? processId,
      command,
      output:
        typeof aggregatedOutput === "string"
          ? chooseLongerOutput(existing?.output ?? "", aggregatedOutput)
          : (existing?.output ?? ""),
      isRunning: false,
      updatedAt: Date.now(),
    });

    if (callId) {
      this.unmapLiveTerminalProcessId(threadId, callId);
      this.consumePendingLiveDelta(threadId, callId);
    }
  }

  private emitCollabAgentItemEvent(
    threadId: string,
    turnId: string | null,
    item: Record<string, unknown>,
  ): void {
    const itemType = asTrimmedString(item.type)?.toLowerCase() ?? "";
    const itemId = asTrimmedString(item.id);
    if (!itemId) {
      return;
    }

    if (itemType === "subagentactivity" || itemType === "sub_agent_activity") {
      const agentThreadId = asTrimmedString(
        item.agentThreadId ?? item.agent_thread_id,
      );
      const agentPath = asTrimmedString(item.agentPath ?? item.agent_path);
      const kind = toSubAgentActivityKind(item.kind);
      if (!agentThreadId || !agentPath || !kind) {
        return;
      }

      this.emitAppServerEvent({
        type: "subagent_activity",
        threadId,
        turnId,
        itemId,
        agentThreadId,
        agentPath,
        kind,
      });
      return;
    }

    if (
      itemType !== "collabagenttoolcall" &&
      itemType !== "collab_agent_tool_call"
    ) {
      return;
    }

    const tool = toCollabAgentTool(item.tool);
    const status = toCollabAgentToolCallStatus(item.status);
    const senderThreadId = asTrimmedString(
      item.senderThreadId ?? item.sender_thread_id,
    );
    if (!tool || !status || !senderThreadId) {
      return;
    }

    const receiverThreadIds = Array.isArray(
      item.receiverThreadIds ?? item.receiver_thread_ids,
    )
      ? ((item.receiverThreadIds ?? item.receiver_thread_ids) as unknown[])
          .map((value) => asTrimmedString(value))
          .filter((value): value is string => value !== null)
      : [];

    this.emitAppServerEvent({
      type: "collab_agent_tool_call",
      threadId,
      turnId,
      itemId,
      tool,
      status,
      senderThreadId,
      receiverThreadIds,
      prompt: asString(item.prompt),
      model: asTrimmedString(item.model),
      reasoningEffort: toReasoningEffort(
        item.reasoningEffort ?? item.reasoning_effort,
      ),
      agentsStates: toCollabAgentStates(
        item.agentsStates ?? item.agents_states,
      ),
    });
  }

  private handleCommandExecutionOutputDeltaNotification(params: unknown): void {
    const notification = asRecord(params);
    if (!notification) {
      return;
    }

    const threadId = asTrimmedString(
      notification.threadId ?? notification.thread_id,
    );
    const itemId = asTrimmedString(notification.itemId ?? notification.item_id);
    const delta = asString(notification.delta) ?? "";
    if (!threadId || !itemId || !delta) {
      return;
    }

    const processId = this.getLiveProcessIdForItem(threadId, itemId);
    if (!processId) {
      this.appendPendingLiveDelta(threadId, itemId, delta);
      return;
    }

    const runsForThread = this.liveTerminalRunsByThread.get(threadId);
    const existing = runsForThread?.get(processId);
    const baseOutput = existing?.output ?? "";

    this.setLiveTerminalRun(threadId, processId, {
      threadId,
      processId,
      callId: existing?.callId ?? itemId,
      command: existing?.command ?? "(unknown command)",
      output: `${baseOutput}${delta}`,
      isRunning: existing?.isRunning ?? true,
      updatedAt: Date.now(),
    });
  }

  private setLiveTerminalRun(
    threadId: string,
    processId: string,
    run: CodexLiveTerminalRun,
  ): void {
    let runsForThread = this.liveTerminalRunsByThread.get(threadId);
    if (!runsForThread) {
      runsForThread = new Map<string, CodexLiveTerminalRun>();
      this.liveTerminalRunsByThread.set(threadId, runsForThread);
    }
    runsForThread.set(processId, run);
  }

  private mapLiveTerminalProcessId(
    threadId: string,
    itemId: string,
    processId: string,
  ): void {
    let processByItem = this.liveTerminalProcessByItemByThread.get(threadId);
    if (!processByItem) {
      processByItem = new Map<string, string>();
      this.liveTerminalProcessByItemByThread.set(threadId, processByItem);
    }
    processByItem.set(itemId, processId);
  }

  private unmapLiveTerminalProcessId(threadId: string, itemId: string): void {
    const processByItem = this.liveTerminalProcessByItemByThread.get(threadId);
    if (!processByItem) {
      return;
    }

    processByItem.delete(itemId);
    if (processByItem.size === 0) {
      this.liveTerminalProcessByItemByThread.delete(threadId);
    }
  }

  private getLiveProcessIdForItem(
    threadId: string,
    itemId: string,
  ): string | null {
    return (
      this.liveTerminalProcessByItemByThread.get(threadId)?.get(itemId) ?? null
    );
  }

  private appendPendingLiveDelta(
    threadId: string,
    itemId: string,
    delta: string,
  ): void {
    let pendingByItem =
      this.liveTerminalPendingDeltaByItemByThread.get(threadId);
    if (!pendingByItem) {
      pendingByItem = new Map<string, string>();
      this.liveTerminalPendingDeltaByItemByThread.set(threadId, pendingByItem);
    }
    pendingByItem.set(itemId, `${pendingByItem.get(itemId) ?? ""}${delta}`);
  }

  private consumePendingLiveDelta(threadId: string, itemId: string): string {
    const pendingByItem =
      this.liveTerminalPendingDeltaByItemByThread.get(threadId);
    if (!pendingByItem) {
      return "";
    }

    const pending = pendingByItem.get(itemId) ?? "";
    pendingByItem.delete(itemId);
    if (pendingByItem.size === 0) {
      this.liveTerminalPendingDeltaByItemByThread.delete(threadId);
    }
    return pending;
  }

  private pruneLiveTerminalRuns(threadId: string): void {
    const runsForThread = this.liveTerminalRunsByThread.get(threadId);
    if (!runsForThread || runsForThread.size === 0) {
      return;
    }

    const now = Date.now();
    const completedRetentionMs = 5 * 60 * 1000;
    for (const [processId, run] of runsForThread.entries()) {
      if (!run.isRunning && now - run.updatedAt > completedRetentionMs) {
        runsForThread.delete(processId);
      }
    }

    if (runsForThread.size === 0) {
      this.liveTerminalRunsByThread.delete(threadId);
    }
  }

  private handleRequestUserInput(
    requestId: JsonRpcRequestId,
    params: unknown,
  ): boolean {
    const normalized = parseRequestUserInputParams(params);
    if (!normalized) {
      return false;
    }

    this.pendingUserInputRequests.set(String(requestId), {
      requestId: String(requestId),
      rawRequestId: requestId,
      threadId: normalized.threadId,
      turnId: normalized.turnId,
      itemId: normalized.itemId,
      isBlocking: normalized.isBlocking,
      questions: normalized.questions,
    });

    this.emitAppServerEvent({
      type: "user_input_requests_changed",
      threadId: normalized.threadId,
      requestId: String(requestId),
      pending: true,
    });
    return true;
  }

  private removePendingUserInputRequest(requestId: string): void {
    const request = this.pendingUserInputRequests.get(requestId);
    if (!request) return;
    this.pendingUserInputRequests.delete(requestId);
    this.emitAppServerEvent({
      type: "user_input_requests_changed",
      threadId: request.threadId,
      requestId,
      pending: false,
    });
  }

  private clearPendingUserInputRequests(): void {
    for (const requestId of this.pendingUserInputRequests.keys()) {
      this.removePendingUserInputRequest(requestId);
    }
  }

  private handleServerRequestResolved(params: unknown): void {
    if (!params || typeof params !== "object") {
      return;
    }

    const record = params as Record<string, unknown>;
    const requestId = record.requestId;
    if (typeof requestId !== "string" && typeof requestId !== "number") {
      return;
    }

    this.removePendingUserInputRequest(String(requestId));
    this.removePendingElicitation(String(requestId));
    this.removePendingApprovalRequest(String(requestId));
  }

  private handleApprovalRequest(
    requestId: JsonRpcRequestId,
    method: string,
    params: unknown,
  ): boolean {
    const request =
      method === "item/commandExecution/requestApproval"
        ? parseCommandExecutionApprovalRequest(requestId, params)
        : method === "item/fileChange/requestApproval"
          ? parseFileChangeApprovalRequest(requestId, params)
          : method === "item/permissions/requestApproval"
            ? parsePermissionsApprovalRequest(requestId, params)
            : method === "execCommandApproval"
              ? parseLegacyCommandApprovalRequest(requestId, params)
              : method === "applyPatchApproval"
                ? parseLegacyFileChangeApprovalRequest(requestId, params)
                : null;

    if (!request) {
      return false;
    }

    this.pendingApprovalRequests.set(String(requestId), request);
    this.emitAppServerEvent({
      type: "approval_requests_changed",
      threadId: request.threadId,
      requestId: request.requestId,
      pending: true,
    });
    return true;
  }

  private removePendingApprovalRequest(requestId: string): void {
    const request = this.pendingApprovalRequests.get(requestId);
    if (!request) return;
    this.pendingApprovalRequests.delete(requestId);
    this.emitAppServerEvent({
      type: "approval_requests_changed",
      threadId: request.threadId,
      requestId,
      pending: false,
    });
  }

  private clearPendingApprovalRequests(): void {
    for (const requestId of this.pendingApprovalRequests.keys())
      this.removePendingApprovalRequest(requestId);
  }

  private resolvePendingRequest(
    requestId: number,
    message: Record<string, unknown>,
  ): void {
    const pendingRequest = this.pending.get(requestId);
    if (!pendingRequest) {
      return;
    }

    this.pending.delete(requestId);
    clearTimeout(pendingRequest.timer);

    if (Object.prototype.hasOwnProperty.call(message, "error")) {
      const errorValue = message.error;
      if (errorValue && typeof errorValue === "object") {
        const errorObj = errorValue as Record<string, unknown>;
        const code = typeof errorObj.code === "number" ? errorObj.code : -32000;
        const errorMessage =
          asString(errorObj.message)?.trim() || "Unknown app-server error";

        pendingRequest.reject(
          new CodexAppServerRpcError(code, errorMessage, errorObj.data),
        );
        return;
      }

      pendingRequest.reject(
        new CodexAppServerRpcError(
          -32000,
          "Unknown app-server error (malformed error payload)",
        ),
      );
      return;
    }

    pendingRequest.resolve(message.result);
  }

  private async respondMethodNotFound(
    requestId: JsonRpcRequestId,
    method: string,
  ): Promise<void> {
    if (!this.process && !this.sharedSocket) {
      return;
    }

    const payload = {
      jsonrpc: "2.0",
      id: requestId,
      error: {
        code: -32601,
        message: `Method not handled by codex-deck client: ${method}`,
      },
    };

    await this.writeMessage(payload).catch(() => {});
  }

  private async respondToServerRequest(
    requestId: JsonRpcRequestId,
    result: unknown,
  ): Promise<void> {
    if (!this.process && !this.sharedSocket) {
      throw new CodexAppServerTransportError("app-server failed to start");
    }

    const payload = {
      jsonrpc: "2.0",
      id: requestId,
      result,
    };

    await this.writeMessage(payload);
  }

  private handleProcessExit(
    reason: string | CodexAppServerTransportError,
  ): void {
    this.extensions.plugins.clearCatalog();
    this.sharedThreadSubscriptions.clear();
    for (const message of this.stdoutMessageParser.finish()) {
      this.handleStdoutMessage(message);
    }
    this.liveActiveTurnIdsByThread.clear();
    this.readCoalescer.clearMatching(() => true);
    this.stderrReader?.close();
    this.stderrReader = null;

    this.process = null;
    this.serverFailed = true;
    this.clearHeldThreads();
    this.initialized = false;
    this.initializeInFlight = null;
    this.onHomeActivityChanged?.();
    this.recaps.cancelAll();
    this.realtimeVoice.resetAll("The Codex app-server stopped, ending voice.");
    this.hookRuns.clear();
    this.liveTerminalRunsByThread.clear();
    this.liveTerminalProcessByItemByThread.clear();
    this.liveTerminalPendingDeltaByItemByThread.clear();
    this.clearPendingUserInputRequests();
    this.clearPendingApprovalRequests();
    this.clearPendingElicitations();
    this.dynamicTools.reset();

    this.rejectAll(
      typeof reason === "string"
        ? new CodexAppServerTransportError(reason)
        : reason,
    );
  }

  private rejectAll(error: Error): void {
    for (const pendingRequest of this.pending.values()) {
      clearTimeout(pendingRequest.timer);
      pendingRequest.reject(error);
    }
    this.pending.clear();
  }
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function asTrimmedString(value: unknown): string | null {
  const text = asString(value)?.trim();
  return text ? text : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function toSkillScope(value: unknown): CodexSkillScope {
  const scope = asTrimmedString(value)?.toLowerCase();
  if (
    scope === "user" ||
    scope === "repo" ||
    scope === "system" ||
    scope === "admin"
  ) {
    return scope;
  }
  return "unknown";
}

function chooseLongerOutput(left: string, right: string): string {
  if (!left) {
    return right;
  }
  if (!right) {
    return left;
  }
  if (right.includes(left)) {
    return right;
  }
  if (left.includes(right)) {
    return left;
  }
  return right.length >= left.length ? right : left;
}

function asNullableString(value: unknown): string | null {
  if (value === null) {
    return null;
  }
  return asString(value);
}

function asFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return null;
}

function asNullableFiniteNumber(value: unknown): number | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  return asFiniteNumber(value);
}

function toReasoningEffort(value: unknown): CodexReasoningEffort | null {
  if (typeof value !== "string") {
    return null;
  }

  const normalized = value.trim();
  return normalized ? (normalized as CodexReasoningEffort) : null;
}

function toServiceTier(value: unknown): CodexServiceTier | null {
  return typeof value === "string" && value.trim() && value.length <= 128
    ? value.trim()
    : null;
}

function toAuthMode(value: unknown): CodexAuthMode | null {
  if (
    value === "apiKey" ||
    value === "apikey" ||
    value === "chatgpt" ||
    value === "chatgptAuthTokens" ||
    value === "agentIdentity"
  ) {
    return value === "apikey" ? "apiKey" : value;
  }
  return null;
}

function maskApiKey(value: string | null): string | null {
  if (!value) {
    return null;
  }

  const token = value.trim();
  if (!token) {
    return null;
  }

  if (token.length <= 8) {
    const visiblePrefix = token.slice(0, Math.min(2, token.length));
    const visibleSuffix =
      token.length > 4 ? token.slice(Math.max(token.length - 2, 0)) : "";
    const maskLength = Math.max(
      token.length - visiblePrefix.length - visibleSuffix.length,
      1,
    );
    return `${visiblePrefix}${"*".repeat(maskLength)}${visibleSuffix}`;
  }

  return `${token.slice(0, 5)}${"*".repeat(4)}${token.slice(-5)}`;
}

function authStatusMatchesFile(
  status: { authMode: CodexAuthMode | null; authToken: string | null },
  credentials: CodexAuthFileCredentials,
): boolean {
  if (credentials.authMode && status.authMode !== credentials.authMode) {
    return false;
  }
  const tokenMode =
    credentials.authMode === "apiKey" ||
    credentials.authMode === "chatgpt" ||
    credentials.authMode === "chatgptAuthTokens";
  if (
    tokenMode &&
    credentials.token &&
    status.authToken !== credentials.token
  ) {
    return false;
  }
  return true;
}

function normalizeProviderBaseUrl(
  providerId: string | null,
  configuredBaseUrl: string | null,
  authMode: CodexAuthMode | null,
): string | null {
  const trimmedConfigured = configuredBaseUrl?.trim() ?? "";

  if (providerId === "amazon-bedrock" && trimmedConfigured) {
    return trimmedConfigured;
  }

  if (providerId === "openai") {
    if (
      authMode === "chatgpt" ||
      authMode === "chatgptAuthTokens" ||
      authMode === "agentIdentity"
    ) {
      return "https://chatgpt.com/backend-api/codex";
    }

    return trimmedConfigured || "https://api.openai.com/v1";
  }

  return trimmedConfigured || null;
}

function readNonEmptyRuntimeEnvVar(
  name: string | null,
  runtimeEnv?: NodeJS.ProcessEnv,
): string | null {
  if (!name) {
    return null;
  }

  const value = runtimeEnv?.[name] ?? process.env[name];
  return typeof value === "string" ? value.trim() || null : null;
}

function resolveRuntimeProviderApiKey(
  providerId: string | null,
  configuredProviderEnvKey: string | null,
  authToken: string | null,
  runtimeEnv?: NodeJS.ProcessEnv,
): string | null {
  const directAuthToken = authToken?.trim() || null;
  if (directAuthToken) {
    return directAuthToken;
  }

  const configuredEnvApiKey = readNonEmptyRuntimeEnvVar(
    configuredProviderEnvKey,
    runtimeEnv,
  );
  if (configuredEnvApiKey) {
    return configuredEnvApiKey;
  }

  if (providerId === "openai") {
    return (
      readNonEmptyRuntimeEnvVar("CODEX_API_KEY", runtimeEnv) ??
      readNonEmptyRuntimeEnvVar("OPENAI_API_KEY", runtimeEnv)
    );
  }

  return null;
}

function extractStringRecord(value: unknown): Record<string, string> {
  const record = asRecord(value);
  if (!record) {
    return {};
  }

  const result: Record<string, string> = {};
  for (const [key, rawValue] of Object.entries(record)) {
    const normalizedKey = key.trim();
    const normalizedValue = asTrimmedString(rawValue);
    if (normalizedKey && normalizedValue) {
      result[normalizedKey] = normalizedValue;
    }
  }
  return result;
}

function extractProviderRequestConfig(
  result: unknown,
  providerId: string | null,
): ProviderRequestConfig {
  if (!providerId) {
    return {
      baseUrl: null,
      envKey: null,
      experimentalBearerToken: null,
      headers: {},
      envHeaders: {},
      queryParams: {},
    };
  }

  const config = extractConfigFromConfigReadResult(result);
  const providerTable = asRecord(config.model_providers);
  const providerConfig = providerTable
    ? asRecord(providerTable[providerId])
    : null;
  return {
    baseUrl: asTrimmedString(providerConfig?.base_url) ?? null,
    envKey: asTrimmedString(providerConfig?.env_key) ?? null,
    experimentalBearerToken:
      asTrimmedString(
        providerConfig?.experimental_bearer_token ??
          providerConfig?.experimentalBearerToken,
      ) ?? null,
    headers: extractStringRecord(providerConfig?.http_headers),
    envHeaders: extractStringRecord(providerConfig?.env_http_headers),
    queryParams: extractStringRecord(providerConfig?.query_params),
  };
}

function buildProviderModelsUrl(
  baseUrl: string,
  queryParams: Record<string, string>,
): URL {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error("The active model provider has an invalid base_url");
  }

  const normalizedPath = url.pathname.replace(/\/+$/, "");
  url.pathname = normalizedPath.endsWith("/models")
    ? normalizedPath
    : `${normalizedPath}/models`;
  for (const [name, value] of Object.entries(queryParams)) {
    if (!url.searchParams.has(name)) {
      url.searchParams.set(name, value);
    }
  }
  return url;
}

function parseProviderModelsPayload(responseText: string): unknown {
  if (!responseText.trim()) {
    return null;
  }
  try {
    return JSON.parse(responseText) as unknown;
  } catch {
    return null;
  }
}

function getProviderModelsErrorMessage(
  payload: unknown,
  responseText: string,
): string | null {
  const record = asRecord(payload);
  const nestedError = asRecord(record?.error);
  const message =
    asTrimmedString(record?.error) ??
    asTrimmedString(nestedError?.message) ??
    asTrimmedString(record?.message);
  if (message) {
    return message.slice(0, 300);
  }

  const normalizedText = responseText.replace(/\s+/g, " ").trim();
  return normalizedText ? normalizedText.slice(0, 300) : null;
}

export function normalizeProviderModels(payload: unknown): CodexModelOption[] {
  const record = asRecord(payload);
  const entries = Array.isArray(payload)
    ? payload
    : Array.isArray(record?.data)
      ? record.data
      : Array.isArray(record?.models)
        ? record.models
        : null;
  if (!entries) {
    throw new Error("Model provider returned an invalid model list");
  }

  const models: CodexModelOption[] = [];
  const seenIds = new Set<string>();
  for (const entry of entries) {
    const entryRecord = asRecord(entry);
    const id =
      (typeof entry === "string" ? entry.trim() : "") ||
      asTrimmedString(entryRecord?.id) ||
      asTrimmedString(entryRecord?.model) ||
      asTrimmedString(entryRecord?.name);
    if (!id || seenIds.has(id)) {
      continue;
    }
    seenIds.add(id);
    models.push({
      id,
      displayName:
        asTrimmedString(entryRecord?.displayName) ||
        asTrimmedString(entryRecord?.display_name) ||
        id,
      description: asTrimmedString(entryRecord?.description) || "",
      isDefault: false,
      hidden: false,
      defaultReasoningEffort: null,
      supportedReasoningEfforts: [],
    });
  }
  return models;
}

function collectSupportedReasoningEfforts(
  value: unknown,
): CodexReasoningEffort[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const efforts = new Set<CodexReasoningEffort>();

  for (const entry of value) {
    if (!entry || typeof entry !== "object") {
      continue;
    }

    const record = entry as Record<string, unknown>;
    const effort = toReasoningEffort(
      record.reasoningEffort ?? record.reasoning_effort,
    );

    if (effort) {
      efforts.add(effort);
    }
  }

  return [...efforts];
}

const DEFAULT_COMMAND_APPROVAL_DECISIONS_V2: unknown[] = [
  "accept",
  "acceptForSession",
  "decline",
  "cancel",
];
const DEFAULT_FILE_CHANGE_APPROVAL_DECISIONS_V2: unknown[] = [
  "accept",
  "acceptForSession",
  "decline",
  "cancel",
];
const DEFAULT_COMMAND_APPROVAL_DECISIONS_V1: unknown[] = [
  "approved",
  "approved_for_session",
  "denied",
  "abort",
];
const DEFAULT_FILE_CHANGE_APPROVAL_DECISIONS_V1: unknown[] = [
  "approved",
  "approved_for_session",
  "denied",
  "abort",
];

function normalizeDecisionVariant(value: unknown): string {
  if (typeof value === "string") {
    return value.trim();
  }
  const record = asRecord(value);
  if (!record) {
    return "";
  }
  const keys = Object.keys(record);
  if (keys.length !== 1) {
    return "";
  }
  return keys[0].trim();
}

function sanitizeOptionId(value: string): string {
  const normalized = value
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
  return normalized || "decision";
}

function humanizeDecisionVariant(value: string): string {
  const words = value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .trim()
    .split(/\s+/)
    .filter((part) => part.length > 0);

  if (words.length === 0) {
    return "Choose";
  }

  return words.map((part) => part[0].toUpperCase() + part.slice(1)).join(" ");
}

function describeApprovalDecisionVariant(value: string): {
  label: string;
  description: string;
} {
  switch (value) {
    case "accept":
    case "approved":
      return {
        label: "Allow once",
        description: "Approve only this request.",
      };
    case "acceptForSession":
    case "approved_for_session":
      return {
        label: "Allow for session",
        description: "Approve this and similar requests for this session.",
      };
    case "decline":
    case "denied":
      return {
        label: "Deny",
        description: "Reject this request and continue.",
      };
    case "cancel":
    case "abort":
      return {
        label: "Cancel",
        description: "Cancel this request.",
      };
    case "acceptWithExecpolicyAmendment":
    case "approved_execpolicy_amendment":
      return {
        label: "Allow and add exec policy",
        description: "Approve and save an execution policy amendment.",
      };
    case "applyNetworkPolicyAmendment":
    case "network_policy_amendment":
      return {
        label: "Apply network policy",
        description: "Apply a network policy amendment.",
      };
    default:
      return {
        label: humanizeDecisionVariant(value),
        description: "Approve with this decision variant.",
      };
  }
}

function normalizeApprovalDecisionOptions(
  decisions: unknown,
  fallback: unknown[],
): PendingApprovalDecisionOption[] {
  const sourceValues =
    Array.isArray(decisions) && decisions.length > 0 ? decisions : fallback;

  const options: PendingApprovalDecisionOption[] = [];
  const idCounts = new Map<string, number>();
  let fallbackIndex = 1;

  for (const decision of sourceValues) {
    const variant = normalizeDecisionVariant(decision);
    const baseId = sanitizeOptionId(variant || `decision_${fallbackIndex}`);
    const nextCount = (idCounts.get(baseId) ?? 0) + 1;
    idCounts.set(baseId, nextCount);
    const id = nextCount === 1 ? baseId : `${baseId}_${nextCount}`;
    const description = describeApprovalDecisionVariant(variant);

    options.push({
      id,
      label: description.label,
      description: description.description,
      decision,
    });

    fallbackIndex += 1;
  }

  return options;
}

function parseCommandExecutionApprovalRequest(
  requestId: JsonRpcRequestId,
  value: unknown,
): PendingApprovalRequest | null {
  const record = asRecord(value);
  if (!record) {
    return null;
  }

  const threadId = asTrimmedString(record.threadId ?? record.thread_id);
  const itemId = asTrimmedString(record.itemId ?? record.item_id);
  if (!threadId || !itemId) {
    return null;
  }

  const humanCommand = record.kind === "humanCommand";
  const allowedHumanDecisions = ["accept", "decline", "cancel"];
  const availableDecisions = normalizeApprovalDecisionOptions(
    record.availableDecisions ?? record.available_decisions,
    humanCommand
      ? allowedHumanDecisions
      : DEFAULT_COMMAND_APPROVAL_DECISIONS_V2,
  ).filter(
    (option) =>
      !humanCommand || allowedHumanDecisions.includes(String(option.decision)),
  );

  return {
    requestId: String(requestId),
    rawRequestId: requestId,
    threadId,
    turnId: asTrimmedString(record.turnId ?? record.turn_id) ?? null,
    itemId,
    kind: humanCommand ? "humanCommand" : "commandExecution",
    reason: asTrimmedString(record.reason) ?? null,
    command: asTrimmedString(record.command) ?? null,
    cwd: asTrimmedString(record.cwd) ?? null,
    permissions: null,
    availableDecisions,
  };
}

function parseFileChangeApprovalRequest(
  requestId: JsonRpcRequestId,
  value: unknown,
): PendingApprovalRequest | null {
  const record = asRecord(value);
  if (!record) {
    return null;
  }

  const threadId = asTrimmedString(record.threadId ?? record.thread_id);
  const itemId = asTrimmedString(record.itemId ?? record.item_id);
  if (!threadId || !itemId) {
    return null;
  }

  const availableDecisions = normalizeApprovalDecisionOptions(
    record.availableDecisions ?? record.available_decisions,
    DEFAULT_FILE_CHANGE_APPROVAL_DECISIONS_V2,
  );

  return {
    requestId: String(requestId),
    rawRequestId: requestId,
    threadId,
    turnId: asTrimmedString(record.turnId ?? record.turn_id) ?? null,
    itemId,
    kind: "fileChange",
    reason: asTrimmedString(record.reason) ?? null,
    command: null,
    cwd: null,
    permissions: null,
    availableDecisions,
  };
}

function parsePermissionsApprovalRequest(
  requestId: JsonRpcRequestId,
  value: unknown,
): PendingApprovalRequest | null {
  const record = asRecord(value);
  if (!record) {
    return null;
  }

  const threadId = asTrimmedString(record.threadId ?? record.thread_id);
  const itemId = asTrimmedString(record.itemId ?? record.item_id);
  const permissions = asRecord(record.permissions);
  if (!threadId || !itemId || !permissions) {
    return null;
  }

  return {
    requestId: String(requestId),
    rawRequestId: requestId,
    threadId,
    turnId: asTrimmedString(record.turnId ?? record.turn_id) ?? null,
    itemId,
    kind: "permissions",
    reason: asTrimmedString(record.reason) ?? null,
    command: null,
    cwd: null,
    permissions,
    availableDecisions: [],
  };
}

function parseLegacyCommandApprovalRequest(
  requestId: JsonRpcRequestId,
  value: unknown,
): PendingApprovalRequest | null {
  const record = asRecord(value);
  if (!record) {
    return null;
  }

  const threadId = asTrimmedString(
    record.conversationId ?? record.conversation_id,
  );
  const itemId = asTrimmedString(record.callId ?? record.call_id);
  if (!threadId || !itemId) {
    return null;
  }

  const availableDecisions = normalizeApprovalDecisionOptions(
    null,
    DEFAULT_COMMAND_APPROVAL_DECISIONS_V1,
  );

  return {
    requestId: String(requestId),
    rawRequestId: requestId,
    threadId,
    turnId: null,
    itemId,
    kind: "commandExecution",
    reason: asTrimmedString(record.reason) ?? null,
    command: Array.isArray(record.command)
      ? record.command
          .filter((entry): entry is string => typeof entry === "string")
          .join(" ")
      : (asTrimmedString(record.command) ?? null),
    cwd: asTrimmedString(record.cwd) ?? null,
    permissions: null,
    availableDecisions,
  };
}

function parseLegacyFileChangeApprovalRequest(
  requestId: JsonRpcRequestId,
  value: unknown,
): PendingApprovalRequest | null {
  const record = asRecord(value);
  if (!record) {
    return null;
  }

  const threadId = asTrimmedString(
    record.conversationId ?? record.conversation_id,
  );
  const itemId = asTrimmedString(record.callId ?? record.call_id);
  if (!threadId || !itemId) {
    return null;
  }

  const availableDecisions = normalizeApprovalDecisionOptions(
    null,
    DEFAULT_FILE_CHANGE_APPROVAL_DECISIONS_V1,
  );

  return {
    requestId: String(requestId),
    rawRequestId: requestId,
    threadId,
    turnId: null,
    itemId,
    kind: "fileChange",
    reason: asTrimmedString(record.reason) ?? null,
    command: null,
    cwd: null,
    permissions: null,
    availableDecisions,
  };
}

function parseRequestUserInputParams(value: unknown): {
  threadId: string;
  turnId: string;
  itemId: string;
  isBlocking: boolean;
  questions: CodexUserInputQuestion[];
} | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  const record = value as Record<string, unknown>;
  const threadId = asString(record.threadId)?.trim() ?? "";
  const turnId = asString(record.turnId)?.trim() ?? "";
  const itemId = asString(record.itemId)?.trim() ?? "";
  if (!threadId || !turnId || !itemId) {
    return null;
  }

  if (!Array.isArray(record.questions)) {
    return null;
  }

  const questions = record.questions
    .map((questionValue) => {
      if (
        !questionValue ||
        typeof questionValue !== "object" ||
        Array.isArray(questionValue)
      ) {
        return null;
      }

      const question = questionValue as Record<string, unknown>;
      const id = asString(question.id)?.trim() ?? "";
      const header = asString(question.header)?.trim() ?? "";
      const prompt = asString(question.question)?.trim() ?? "";
      if (!id || !prompt) {
        return null;
      }

      const options = Array.isArray(question.options)
        ? question.options
            .map((optionValue) => {
              if (
                !optionValue ||
                typeof optionValue !== "object" ||
                Array.isArray(optionValue)
              ) {
                return null;
              }
              const option = optionValue as Record<string, unknown>;
              const label = asString(option.label)?.trim() ?? "";
              if (!label) {
                return null;
              }
              return {
                label,
                description: asString(option.description) ?? "",
              };
            })
            .filter(
              (option): option is CodexUserInputQuestionOption => !!option,
            )
        : [];

      return {
        id,
        header: header || "Question",
        question: prompt,
        isOther: question.isOther === true,
        isSecret: question.isSecret === true,
        options,
      };
    })
    .filter((question): question is CodexUserInputQuestion => !!question);

  if (questions.length === 0) {
    return null;
  }

  return {
    threadId,
    turnId,
    itemId,
    isBlocking:
      typeof record.isBlocking === "boolean"
        ? record.isBlocking
        : record.autoResolutionMs == null,
    questions,
  };
}

function validateUserInputResponsePayload(
  value: unknown,
): asserts value is CodexUserInputResponsePayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("response must be an object");
  }

  const record = value as Record<string, unknown>;
  if (
    !Object.prototype.hasOwnProperty.call(record, "answers") ||
    !record.answers ||
    typeof record.answers !== "object" ||
    Array.isArray(record.answers)
  ) {
    throw new Error("response.answers must be an object");
  }

  const answers = record.answers as Record<string, unknown>;
  for (const [questionId, answerValue] of Object.entries(answers)) {
    if (!questionId.trim()) {
      throw new Error("response.answers has an empty question id");
    }
    if (
      !answerValue ||
      typeof answerValue !== "object" ||
      Array.isArray(answerValue)
    ) {
      throw new Error(`response.answers.${questionId} must be an object`);
    }
    const answerRecord = answerValue as Record<string, unknown>;
    if (!Array.isArray(answerRecord.answers)) {
      throw new Error(
        `response.answers.${questionId}.answers must be an array`,
      );
    }
    for (const option of answerRecord.answers) {
      if (typeof option !== "string") {
        throw new Error(
          `response.answers.${questionId}.answers entries must be strings`,
        );
      }
    }
  }
}

function validateApprovalResponsePayload(
  value: unknown,
): asserts value is CodexApprovalResponsePayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("response must be an object");
  }

  const record = value as Record<string, unknown>;
  if (
    record.decisionId !== undefined &&
    typeof record.decisionId !== "string"
  ) {
    throw new Error("response.decisionId must be a string");
  }

  if (
    record.grant !== undefined &&
    record.grant !== "allow" &&
    record.grant !== "deny"
  ) {
    throw new Error("response.grant must be 'allow' or 'deny'");
  }

  if (
    record.scope !== undefined &&
    record.scope !== "turn" &&
    record.scope !== "session"
  ) {
    throw new Error("response.scope must be 'turn' or 'session'");
  }
}

function extractTurnsFromThreadReadResult(
  result: unknown,
): AppServerTurnRecord[] {
  if (!result || typeof result !== "object") {
    return [];
  }

  const threadValue = (result as { thread?: unknown }).thread;
  if (!threadValue || typeof threadValue !== "object") {
    return [];
  }

  const turnsValue = (threadValue as { turns?: unknown }).turns;
  if (!Array.isArray(turnsValue) || turnsValue.length === 0) {
    return [];
  }

  return turnsValue as AppServerTurnRecord[];
}

function extractThreadStatusFromReadResult(
  result: unknown,
): CodexThreadRuntimeStatus {
  if (!result || typeof result !== "object") {
    return "unknown";
  }
  const threadValue = (result as { thread?: unknown }).thread;
  if (!threadValue || typeof threadValue !== "object") {
    return "unknown";
  }
  return toThreadRuntimeStatus((threadValue as { status?: unknown }).status);
}

function toThreadRuntimeStatus(value: unknown): CodexThreadRuntimeStatus {
  if (typeof value === "string") {
    const normalized = value.trim();
    if (
      normalized === "notLoaded" ||
      normalized === "idle" ||
      normalized === "systemError" ||
      normalized === "active"
    ) {
      return normalized;
    }
    return "unknown";
  }

  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return "unknown";
  }

  const type = asString((value as { type?: unknown }).type)?.trim();
  if (
    type === "notLoaded" ||
    type === "idle" ||
    type === "systemError" ||
    type === "active"
  ) {
    return type;
  }
  return "unknown";
}

function extractThreadSourceMetadata(thread: AppServerThreadRecord): {
  parentThreadId: string | null;
  canAcceptDirectInput: boolean | null;
  agentPath: string | null;
  agentNickname: string | null;
  agentRole: string | null;
  source: string | null;
} {
  const sourceValue = thread.source;
  const sourceRecord = asRecord(sourceValue);
  const subAgentRecord = sourceRecord
    ? asRecord(sourceRecord.subAgent ?? sourceRecord.sub_agent)
    : null;
  const threadSpawnRecord = subAgentRecord
    ? asRecord(subAgentRecord.threadSpawn ?? subAgentRecord.thread_spawn)
    : null;

  const parentThreadId =
    asTrimmedString(thread.parentThreadId ?? thread.parent_thread_id) ??
    asTrimmedString(
      threadSpawnRecord?.parentThreadId ?? threadSpawnRecord?.parent_thread_id,
    ) ??
    null;
  const canAcceptDirectInput =
    asBoolean(thread.canAcceptDirectInput ?? thread.can_accept_direct_input) ??
    null;
  const agentPath =
    asTrimmedString(thread.agentPath ?? thread.agent_path) ??
    asTrimmedString(
      threadSpawnRecord?.agentPath ?? threadSpawnRecord?.agent_path,
    ) ??
    null;
  const agentNickname =
    asTrimmedString(thread.agentNickname ?? thread.agent_nickname) ??
    asTrimmedString(
      threadSpawnRecord?.agentNickname ?? threadSpawnRecord?.agent_nickname,
    ) ??
    null;
  const agentRole =
    asTrimmedString(thread.agentRole ?? thread.agent_role) ??
    asTrimmedString(
      threadSpawnRecord?.agentRole ?? threadSpawnRecord?.agent_role,
    ) ??
    null;

  let source =
    asTrimmedString(thread.threadSource ?? thread.thread_source) ?? null;
  if (!source) {
    source = asTrimmedString(sourceValue);
  }
  if (!source && threadSpawnRecord) {
    source = "subagent_thread_spawn";
  }
  if (!source && subAgentRecord) {
    source = "subagent";
  }
  if (!source && sourceRecord) {
    const sourceKey = Object.keys(sourceRecord)[0]?.trim();
    source = sourceKey || null;
  }

  return {
    parentThreadId,
    canAcceptDirectInput,
    agentPath,
    agentNickname,
    agentRole,
    source,
  };
}

function extractThreadSummaryFromValue(
  value: unknown,
): CodexThreadSummary | null {
  const thread = asRecord(value) as AppServerThreadRecord | null;
  if (!thread) {
    return null;
  }

  const threadId = asTrimmedString(thread.id);
  if (!threadId) {
    return null;
  }

  const metadata = extractThreadSourceMetadata(thread);
  const attachedToThreadId = asTrimmedString(thread.attachedToThreadId);
  return {
    threadId,
    name: asNullableString(thread.name),
    preview: asString(thread.preview)?.trim() ?? "",
    cwd: asString(thread.cwd)?.trim() ?? "",
    agentNickname: metadata.agentNickname,
    agentRole: metadata.agentRole,
    parentThreadId: metadata.parentThreadId,
    ...(attachedToThreadId ? { attachedToThreadId } : {}),
    canAcceptDirectInput: metadata.canAcceptDirectInput,
    agentPath: metadata.agentPath,
    source: metadata.source,
    status: toThreadRuntimeStatus(thread.status),
    updatedAt: asFiniteNumber(thread.updatedAt ?? thread.updated_at),
  };
}

function extractThreadSummaryFromResult(result: unknown): CodexThreadSummary {
  if (!result || typeof result !== "object") {
    throw new CodexAppServerTransportError(
      "Invalid thread response from codex app-server",
    );
  }

  const threadValue = (result as { thread?: unknown }).thread;
  if (!threadValue || typeof threadValue !== "object") {
    throw new CodexAppServerTransportError(
      "Missing thread payload in codex app-server response",
    );
  }

  const summary = extractThreadSummaryFromValue(threadValue);
  if (!summary) {
    throw new CodexAppServerTransportError(
      "Missing thread id in codex app-server response",
    );
  }

  return summary;
}

function toSubAgentActivityKind(
  value: unknown,
): "started" | "interacted" | "interrupted" | null {
  const normalized = asTrimmedString(value)?.replaceAll("_", "").toLowerCase();
  if (normalized === "started") {
    return "started";
  }
  if (normalized === "interacted") {
    return "interacted";
  }
  if (normalized === "interrupted") {
    return "interrupted";
  }
  return null;
}

function toCollabAgentTool(
  value: unknown,
): "spawnAgent" | "sendInput" | "resumeAgent" | "wait" | "closeAgent" | null {
  const normalized = asTrimmedString(value)?.replaceAll("_", "").toLowerCase();
  switch (normalized) {
    case "spawnagent":
      return "spawnAgent";
    case "sendinput":
      return "sendInput";
    case "resumeagent":
      return "resumeAgent";
    case "wait":
      return "wait";
    case "closeagent":
      return "closeAgent";
    default:
      return null;
  }
}

function toCollabAgentToolCallStatus(
  value: unknown,
): "inProgress" | "completed" | "failed" | null {
  const normalized = asTrimmedString(value)?.replaceAll("_", "").toLowerCase();
  switch (normalized) {
    case "inprogress":
      return "inProgress";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    default:
      return null;
  }
}

function toCollabAgentStatus(value: unknown): CodexCollabAgentStatus | null {
  const normalized = asTrimmedString(value)?.replaceAll("_", "").toLowerCase();
  switch (normalized) {
    case "pendinginit":
      return "pendingInit";
    case "running":
      return "running";
    case "interrupted":
      return "interrupted";
    case "completed":
      return "completed";
    case "errored":
      return "errored";
    case "shutdown":
      return "shutdown";
    case "notfound":
      return "notFound";
    default:
      return null;
  }
}

function toCollabAgentStates(
  value: unknown,
): Record<string, CodexCollabAgentState> {
  const record = asRecord(value);
  if (!record) {
    return {};
  }

  const states: Record<string, CodexCollabAgentState> = {};
  for (const [threadId, stateValue] of Object.entries(record)) {
    const normalizedThreadId = threadId.trim();
    const stateRecord = asRecord(stateValue);
    const status = stateRecord ? toCollabAgentStatus(stateRecord.status) : null;
    if (!normalizedThreadId || !status) {
      continue;
    }
    states[normalizedThreadId] = {
      status,
      message: stateRecord ? asString(stateRecord.message) : null,
    };
  }
  return states;
}

function extractThreadGoalFromSetResult(result: unknown): CodexThreadGoal {
  const record = asRecord(result);
  const goal = record ? extractThreadGoal(record.goal) : null;
  if (!goal) {
    throw new CodexAppServerTransportError(
      "Missing goal payload in codex app-server response",
    );
  }
  return goal;
}

function extractThreadGoalFromNullableResult(
  result: unknown,
): CodexThreadGoal | null {
  const record = asRecord(result);
  if (!record || record.goal === null || record.goal === undefined) {
    return null;
  }

  const goal = extractThreadGoal(record.goal);
  if (!goal) {
    throw new CodexAppServerTransportError(
      "Invalid goal payload in codex app-server response",
    );
  }
  return goal;
}

function extractThreadGoalClearResult(result: unknown): boolean {
  const record = asRecord(result);
  if (!record || typeof record.cleared !== "boolean") {
    throw new CodexAppServerTransportError(
      "Invalid thread/goal/clear response from codex app-server",
    );
  }
  return record.cleared;
}

function extractMemorySettingsFromConfigReadResult(
  result: unknown,
): CodexMemoriesSettings {
  const record = asRecord(result);
  const config = asRecord(record?.config);
  if (!config) {
    throw new CodexAppServerTransportError(
      "Invalid config/read response from codex app-server",
    );
  }

  const memories = asRecord(config.memories);
  return {
    useMemories: asBoolean(memories?.use_memories) ?? false,
    generateMemories: asBoolean(memories?.generate_memories) ?? false,
  };
}

function extractActiveConfigFromConfigReadResult(
  result: unknown,
): ActiveCodexConfig {
  const config = extractConfigFromConfigReadResult(result);
  const modelProvider = asTrimmedString(config.model_provider);
  return {
    model: asTrimmedString(config.model),
    modelProvider,
    ...(typeof config.daybreak === "boolean"
      ? { daybreakEnabled: config.daybreak }
      : {}),
    reasoningEffort: toReasoningEffort(config.model_reasoning_effort),
    serviceTier: toServiceTier(config.model_service_tier),
    approvalPolicy: asTrimmedString(config.approval_policy),
    sandboxMode: asTrimmedString(config.sandbox_mode),
    providerBaseUrl: extractProviderBaseUrlFromConfigReadResult(
      result,
      modelProvider,
    ),
    mcpServerNames: Object.keys(asRecord(config.mcp_servers) ?? {}),
  };
}

function extractAgentWaitConfigFromConfigReadResult(
  result: unknown,
): CodexAgentWaitConfig {
  const config = extractConfigFromConfigReadResult(result);
  const features = asRecord(config.features);
  const multiAgentV2 = asRecord(
    features?.multi_agent_v2 ?? features?.multiAgentV2,
  );

  const readTimeout = (
    snakeCaseName: string,
    camelCaseName: string,
  ): number => {
    const value = asFiniteNumber(
      multiAgentV2?.[snakeCaseName] ?? multiAgentV2?.[camelCaseName],
    );
    return value !== null && Number.isInteger(value) && value >= 0
      ? value
      : DEFAULT_CODEX_AGENT_WAIT_CONFIG[
          snakeCaseName === "min_wait_timeout_ms"
            ? "minTimeoutMs"
            : snakeCaseName === "max_wait_timeout_ms"
              ? "maxTimeoutMs"
              : "defaultTimeoutMs"
        ];
  };

  const minTimeoutMs = readTimeout("min_wait_timeout_ms", "minWaitTimeoutMs");
  const maxTimeoutMs = readTimeout("max_wait_timeout_ms", "maxWaitTimeoutMs");
  const defaultTimeoutMs = readTimeout(
    "default_wait_timeout_ms",
    "defaultWaitTimeoutMs",
  );

  if (
    minTimeoutMs > maxTimeoutMs ||
    defaultTimeoutMs < minTimeoutMs ||
    defaultTimeoutMs > maxTimeoutMs
  ) {
    return { ...DEFAULT_CODEX_AGENT_WAIT_CONFIG };
  }

  return { minTimeoutMs, maxTimeoutMs, defaultTimeoutMs };
}

function extractConfigFromConfigReadResult(
  result: unknown,
): Record<string, unknown> {
  const record = asRecord(result);
  const config = asRecord(record?.config);
  if (!config) {
    throw new CodexAppServerTransportError(
      "Invalid config/read response from codex app-server",
    );
  }
  return config;
}

function extractProviderBaseUrlFromConfigReadResult(
  result: unknown,
  providerId: string | null,
): string | null {
  if (!providerId) {
    return null;
  }

  const config = extractConfigFromConfigReadResult(result);
  const providerTable = asRecord(config.model_providers);
  const providerConfig = providerTable
    ? asRecord(providerTable[providerId])
    : null;
  return asTrimmedString(providerConfig?.base_url) ?? null;
}

function extractProviderEnvKeyFromConfigReadResult(
  result: unknown,
  providerId: string | null,
): string | null {
  if (!providerId) {
    return null;
  }

  const config = extractConfigFromConfigReadResult(result);
  const providerTable = asRecord(config.model_providers);
  const providerConfig = providerTable
    ? asRecord(providerTable[providerId])
    : null;
  return asTrimmedString(providerConfig?.env_key) ?? null;
}

function extractActiveProviderIdFromConfigReadResult(
  result: unknown,
): string | null {
  const config = extractConfigFromConfigReadResult(result);
  return asTrimmedString(config.model_provider) ?? null;
}

function extractAuthStatusResult(result: unknown): {
  authMode: CodexAuthMode | null;
  authToken: string | null;
  requiresOpenaiAuth: boolean | null;
} {
  const record = asRecord(result);
  if (!record) {
    throw new CodexAppServerTransportError(
      "Invalid getAuthStatus response from codex app-server",
    );
  }

  return {
    authMode: toAuthMode(record.authMethod ?? record.auth_method),
    authToken: asTrimmedString(record.authToken ?? record.auth_token),
    requiresOpenaiAuth:
      asBoolean(record.requiresOpenaiAuth ?? record.requires_openai_auth) ??
      null,
  };
}

function extractThreadGoal(value: unknown): CodexThreadGoal | null {
  const record = asRecord(value);
  if (!record) {
    return null;
  }

  const threadId = asTrimmedString(record.threadId ?? record.thread_id);
  const objective = asTrimmedString(record.objective);
  const status = toThreadGoalStatus(record.status);
  const tokensUsed = asFiniteNumber(record.tokensUsed ?? record.tokens_used);
  const timeUsedSeconds = asFiniteNumber(
    record.timeUsedSeconds ?? record.time_used_seconds,
  );
  const createdAt = asFiniteNumber(record.createdAt ?? record.created_at);
  const updatedAt = asFiniteNumber(record.updatedAt ?? record.updated_at);
  if (
    !threadId ||
    !objective ||
    !status ||
    tokensUsed === null ||
    timeUsedSeconds === null ||
    createdAt === null ||
    updatedAt === null
  ) {
    return null;
  }

  const tokenBudget = asNullableFiniteNumber(
    record.tokenBudget ?? record.token_budget,
  );
  return {
    threadId,
    objective,
    status,
    ...(tokenBudget !== undefined ? { tokenBudget } : {}),
    tokensUsed,
    timeUsedSeconds,
    createdAt,
    updatedAt,
  };
}

function toThreadGoalStatus(value: unknown): CodexThreadGoalStatus | null {
  const normalized = asTrimmedString(value);
  if (
    normalized === "active" ||
    normalized === "paused" ||
    normalized === "blocked" ||
    normalized === "usageLimited" ||
    normalized === "budgetLimited" ||
    normalized === "complete"
  ) {
    return normalized;
  }
  return null;
}

function extractTurnIdFromTurnStartResult(result: unknown): string | null {
  if (!result || typeof result !== "object") {
    return null;
  }

  const turnValue = (result as { turn?: unknown }).turn;
  if (!turnValue || typeof turnValue !== "object") {
    return null;
  }

  const turnId = asString((turnValue as { id?: unknown }).id)?.trim();
  return turnId || null;
}

function extractFileChangesFromTurn(
  turnValue: AppServerTurnRecord,
): CodexTurnFileDiff[] {
  const itemsValue = turnValue.items;
  if (!Array.isArray(itemsValue) || itemsValue.length === 0) {
    return [];
  }

  const changesByPath = new Map<string, CodexTurnFileDiff>();

  for (const itemValue of itemsValue) {
    if (
      !itemValue ||
      typeof itemValue !== "object" ||
      Array.isArray(itemValue)
    ) {
      continue;
    }

    const item = itemValue as Record<string, unknown>;
    if (item.type !== "fileChange" || !Array.isArray(item.changes)) {
      continue;
    }

    for (const changeValue of item.changes) {
      if (
        !changeValue ||
        typeof changeValue !== "object" ||
        Array.isArray(changeValue)
      ) {
        continue;
      }

      const change = changeValue as Record<string, unknown>;
      const path = asString(change.path)?.trim() ?? "";
      if (!path) {
        continue;
      }

      const diff = asString(change.diff) ?? "";
      const kindValue = change.kind;
      const kind =
        kindValue && typeof kindValue === "object" && !Array.isArray(kindValue)
          ? asString((kindValue as Record<string, unknown>).type)?.trim() ||
            "unknown"
          : "unknown";

      const existing = changesByPath.get(path);
      if (!existing) {
        changesByPath.set(path, {
          path,
          diff,
          kind,
        });
        continue;
      }

      existing.diff =
        existing.diff && diff
          ? `${existing.diff}\n${diff}`
          : existing.diff || diff;
      if (existing.kind === "unknown" && kind !== "unknown") {
        existing.kind = kind;
      }
    }
  }

  return [...changesByPath.values()];
}

function toTurnStatus(value: unknown): CodexTurnStatus | null {
  if (
    value === "inProgress" ||
    value === "completed" ||
    value === "failed" ||
    value === "interrupted"
  ) {
    return value;
  }
  return null;
}

function parseTurnError(value: unknown): CodexTurnError | null {
  const record = asRecord(value);
  if (!record) {
    return null;
  }

  const message = asString(record.message)?.trim() ?? "";
  const additionalDetails = asString(
    record.additionalDetails ?? record.additional_details,
  );
  if (!message && additionalDetails === null) {
    return null;
  }

  return {
    message,
    additionalDetails,
  };
}

/** Parses app-server's "expected active turn id `a` but found `b`" error. */
function parseSteerTurnMismatch(message: string): string | null {
  const match = /^expected active turn id `[^`]*` but found `([^`]+)`$/.exec(
    message,
  );
  return match?.[1] ?? null;
}

/** A started thread that has no turns yet, so Codex has not written it. */
function isUnmaterializedThreadError(error: unknown): boolean {
  if (!(error instanceof CodexAppServerRpcError)) return false;
  const message = error.message.toLowerCase();
  return (
    message.includes("not materialized yet") ||
    message.includes("no rollout found for thread id")
  );
}

function shouldRetryAfterResume(error: unknown): boolean {
  if (!(error instanceof CodexAppServerRpcError)) {
    return false;
  }

  const message = error.message.toLowerCase();
  return (
    message.includes("thread not found") ||
    message.includes("thread not loaded") ||
    message.includes("not loaded") ||
    message.includes("unknown thread") ||
    message.includes("no rollout found for thread id") ||
    message.includes("not materialized yet")
  );
}

function shouldIgnoreThreadSettingsUpdateError(error: unknown): boolean {
  if (!(error instanceof CodexAppServerRpcError)) {
    return false;
  }

  const message = error.message.toLowerCase();
  return (
    shouldRetryAfterResume(error) ||
    error.code === -32601 ||
    message.includes("method not found") ||
    message.includes("unknown method") ||
    message.includes("not found")
  );
}

function toCollaborationModePayload(
  value: CodexCollaborationModeInput,
): Record<string, unknown> {
  const mode = value.mode.trim();
  const settings = value.settings;
  const payload: Record<string, unknown> = { mode };

  if (settings) {
    const normalizedSettings: Record<string, unknown> = {};

    if (typeof settings.model === "string" && settings.model.trim()) {
      normalizedSettings.model = settings.model.trim();
    }

    if (settings.reasoningEffort) {
      normalizedSettings.reasoning_effort = settings.reasoningEffort;
    }

    if (
      typeof settings.developerInstructions === "string" &&
      settings.developerInstructions.trim()
    ) {
      normalizedSettings.developer_instructions =
        settings.developerInstructions.trim();
    }

    if (Object.keys(normalizedSettings).length > 0) {
      payload.settings = normalizedSettings;
    }
  }

  return payload;
}

const codexCliVersionCache = new Map<string, Promise<string | null>>();

function parseCodexCliVersion(output: string): string | null {
  const labeled = output.match(
    /(?:codex-cli|codex)\s+(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/i,
  );
  if (labeled?.[1]) return labeled[1];
  const generic = output.match(/\b(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)\b/);
  return generic?.[1] ?? null;
}

function codexTuiToolSuccess(
  value: Record<string, unknown>,
): DynamicToolCallResponse {
  return {
    contentItems: [{ type: "inputText", text: JSON.stringify(value) }],
    success: true,
  };
}

function validateCodexTuiPrompt(value: unknown, maxBytes: number): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error("prompt must not be empty");
  }
  if (Buffer.byteLength(value, "utf8") > maxBytes) {
    throw new Error("prompt exceeded the maximum context budget");
  }
  return value;
}

function codexDelegationPrompt(sourceThreadId: string, prompt: string): string {
  const escape = (text: string) =>
    text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<codex_delegation>\n  <source_thread_id>${escape(sourceThreadId)}</source_thread_id>\n  <input>${escape(prompt)}</input>\n</codex_delegation>`;
}

/**
 * Rewrite only the leading `originator` value of a legacy rollout. The same
 * byte length keeps the file size and later offsets unchanged.
 */
async function patchLegacyDeckRolloutOriginator(
  filePath: string,
): Promise<void> {
  const handle = await open(filePath, "r+").catch(() => null);
  if (!handle) return;
  try {
    const chunks: Buffer[] = [];
    let total = 0;
    let offset = 0;
    const maxFirstLineBytes = 8 * 1024 * 1024;
    while (total < maxFirstLineBytes) {
      const chunk = Buffer.alloc(16 * 1024);
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, offset);
      if (bytesRead === 0) break;
      const slice = chunk.subarray(0, bytesRead);
      const newline = slice.indexOf(0x0a);
      if (newline >= 0) {
        chunks.push(slice.subarray(0, newline));
        total += newline;
        break;
      }
      chunks.push(slice);
      total += bytesRead;
      offset += bytesRead;
    }
    if (total === 0) return;
    const lineBuffer = Buffer.concat(chunks, total);
    const line = lineBuffer.toString("utf8");
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      return;
    }
    const payload = asRecord(asRecord(record)?.payload);
    if (
      asTrimmedString(asRecord(record)?.type) !== "session_meta" ||
      asTrimmedString(payload?.originator) !== "codex-deck"
    ) {
      return;
    }
    const match = /("originator"\s*:\s*)"codex-deck"/.exec(line);
    if (!match) return;
    const matched = match[0];
    const replacement = `${match[1]}"codex-tui"`.padEnd(matched.length, " ");
    const replacementBuffer = Buffer.from(replacement, "utf8");
    if (replacementBuffer.length !== Buffer.byteLength(matched, "utf8")) {
      return;
    }
    const matchOffset = Buffer.byteLength(line.slice(0, match.index), "utf8");
    await handle.write(
      replacementBuffer,
      0,
      replacementBuffer.length,
      matchOffset,
    );
  } finally {
    await handle.close();
  }
}

function detectCodexCliVersion(
  executablePath: string,
  env: NodeJS.ProcessEnv | undefined,
  cwd: string | undefined,
): Promise<string | null> {
  const cached = codexCliVersionCache.get(executablePath);
  if (cached) return cached;
  const detection = new Promise<string | null>((resolve) => {
    let output = "";
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(value);
    };
    let child: ReturnType<typeof spawn> | null = null;
    try {
      child = spawn(executablePath, ["--version"], {
        cwd,
        env: { ...process.env, ...env },
        shell: process.platform === "win32",
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch {
      finish(null);
      return;
    }
    timer = setTimeout(() => {
      child?.kill();
      finish(parseCodexCliVersion(output));
    }, 5_000);
    const collect = (chunk: Buffer | string) => {
      if (output.length < 4_096) output += chunk.toString();
    };
    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);
    child.once("error", () => finish(parseCodexCliVersion(output)));
    child.once("close", () => finish(parseCodexCliVersion(output)));
  });
  codexCliVersionCache.set(executablePath, detection);
  void detection.then((version) => {
    if (!version) codexCliVersionCache.delete(executablePath);
  });
  return detection;
}

function resolveCodexExecutablePath(): string {
  const envPath = stripWrappingQuotes(process.env["CODEX_CLI_PATH"]?.trim());
  if (envPath) {
    if (process.platform === "win32") {
      return resolveWindowsCommandPath(envPath) ?? envPath;
    }

    return envPath;
  }

  if (process.platform === "win32") {
    const pathCommand = resolveWindowsCommandPath("codex");
    if (pathCommand) {
      return pathCommand;
    }
  }

  if (isCommandAvailable("codex")) {
    return "codex";
  }

  const desktopPath = "/Applications/Codex.app/Contents/Resources/codex";
  if (existsSync(desktopPath)) {
    return desktopPath;
  }

  if (process.platform === "win32") {
    const windowsCandidates = [
      process.env["APPDATA"]
        ? join(process.env["APPDATA"], "npm", "codex.cmd")
        : null,
      process.env["APPDATA"]
        ? join(process.env["APPDATA"], "npm", "codex.exe")
        : null,
      process.env["LOCALAPPDATA"]
        ? join(process.env["LOCALAPPDATA"], "Programs", "Codex", "codex.exe")
        : null,
      process.env["LOCALAPPDATA"]
        ? join(process.env["LOCALAPPDATA"], "Codex", "codex.exe")
        : null,
      "C:\\Program Files\\Codex\\codex.exe",
      "C:\\Program Files (x86)\\Codex\\codex.exe",
    ];

    for (const candidate of windowsCandidates) {
      if (candidate && existsSync(candidate)) {
        return candidate;
      }
    }
  }

  return "codex";
}

function createCodexAppServerSpawnSpec(
  executablePath: string,
  platform: NodeJS.Platform = process.platform,
): SpawnSpec {
  if (platform === "win32") {
    const extension = extname(executablePath).toLowerCase();
    if (extension === ".cmd" || extension === ".bat") {
      return {
        command: [
          quoteWindowsShellArgument(executablePath),
          ...APP_SERVER_ARGS,
        ].join(" "),
        args: [],
        shell: true,
      };
    }
  }

  return {
    command: executablePath,
    args: [...APP_SERVER_ARGS],
  };
}

function resolveWindowsCommandPath(
  commandOrPath: string,
  options: {
    lookupCommand?: (command: string) => string[];
    pathExists?: (path: string) => boolean;
  } = {},
): string | null {
  const normalized = stripWrappingQuotes(commandOrPath.trim());
  if (!normalized) {
    return null;
  }

  const pathExists = options.pathExists ?? existsSync;
  if (isPathLikeCommand(normalized)) {
    return resolveWindowsPathCandidate(normalized, pathExists);
  }

  const matches =
    options.lookupCommand?.(normalized) ??
    queryWindowsCommandMatches(normalized);
  return pickPreferredWindowsCommandPath(matches);
}

function resolveWindowsPathCandidate(
  commandPath: string,
  pathExists: (path: string) => boolean,
): string | null {
  const extension = extname(commandPath).toLowerCase();
  if (extension) {
    return pathExists(commandPath) ? commandPath : null;
  }

  for (const candidateExtension of [".exe", ".cmd", ".bat", ".com"]) {
    const candidate = `${commandPath}${candidateExtension}`;
    if (pathExists(candidate)) {
      return candidate;
    }
  }

  return pathExists(commandPath) ? commandPath : null;
}

function queryWindowsCommandMatches(command: string): string[] {
  // where.exe writes the console code page, which can corrupt non-ASCII
  // profile names. Look up the native files on PATH without a subprocess.
  const matches: string[] = [];
  for (const entry of (process.env.PATH ?? "").split(delimiter)) {
    const dir = stripWrappingQuotes(entry.trim());
    if (!dir) continue;
    const candidate = resolveWindowsPathCandidate(
      join(dir, command),
      (path) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false,
    );
    if (candidate) matches.push(candidate);
  }
  return matches;
}

function pickPreferredWindowsCommandPath(paths: string[]): string | null {
  const ranked = paths
    .map((path) => ({
      path,
      rank: getWindowsCommandExtensionRank(extname(path).toLowerCase()),
    }))
    .sort((left, right) => left.rank - right.rank);

  return ranked[0]?.path ?? null;
}

function getWindowsCommandExtensionRank(extension: string): number {
  switch (extension) {
    case ".exe":
      return 0;
    case ".cmd":
      return 1;
    case ".bat":
      return 2;
    case ".com":
      return 3;
    case "":
      return 4;
    default:
      return 5;
  }
}

function isPathLikeCommand(value: string): boolean {
  return (
    /[\\/]/u.test(value) || /^[A-Za-z]:/u.test(value) || value.startsWith(".")
  );
}

function stripWrappingQuotes(value: string | undefined): string | undefined {
  if (!value) {
    return value;
  }

  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }

  return value;
}

function quoteWindowsShellArgument(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

function isCommandAvailable(command: string): boolean {
  const result = spawnSync(command, ["--version"], {
    windowsHide: true,
    stdio: "ignore",
  });

  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code;
    return code !== "ENOENT";
  }

  return result.status === 0;
}

let client: CodexAppServerClient | null = null;
let clientOverride: CodexAppServerClientFacade | null = null;
let configuredAppServerEnv: NodeJS.ProcessEnv = {};
let configuredAppServerProxy: (() => CodexDeckProxyConfig | undefined) | null =
  null;

export interface CodexAppServerClientFacade {
  createWorkspaceThread?: WorktreeService["createSession"];
  listWorktrees?: (
    threadId: string | null,
    cwd?: string | null,
  ) => Promise<CodexWorktreeList>;
  startWorktree?: (
    threadId: string,
    mode: CodexWorktreeMode,
    cwd?: string | null,
  ) => Promise<CodexWorktreeStartResult>;
  removeWorktree?: (
    threadId: string | null,
    root: string,
    cwd?: string | null,
  ) => Promise<{ message: string }>;
  readGuardianReviews?: (threadId: string) => CodexGuardianSnapshot;
  approveGuardianDenial?: (
    threadId: string,
    reviewId: string,
  ) => Promise<CodexGuardianSnapshot>;
  previewPermissions?: (cwd: string | null) => Promise<CodexPermissionSnapshot>;
  readPermissions?: (
    threadId: string,
    options?: PermissionReadOptions,
  ) => Promise<CodexPermissionSnapshot>;
  applyPermissions?: (
    threadId: string,
    selection: CodexPermissionSelection,
  ) => Promise<CodexPermissionSnapshot>;
  organization?: () => CodexOrganizationService;
  listRetainedWarnings?: (
    threadId?: string | null,
  ) => CodexOperationalNotification[];
  getConfigDiagnostics?: (
    threadId?: string | null,
  ) => Promise<ConfigDiagnostics>;
  getDaybreak?: (
    threadId: string,
    model?: string | null,
  ) => Promise<DaybreakState>;
  setDaybreak?: (
    threadId: string,
    enabled: boolean,
    model?: string | null,
  ) => Promise<DaybreakState>;
  listExperimentalFeatures?: (
    threadId?: string | null,
  ) => Promise<ExperimentalFeature[]>;
  writeExperimentalFeatures?: (
    threadId: string | null,
    updates: Record<string, boolean>,
  ) => Promise<ExperimentalWriteResult>;
  getRecap?: (threadId: string) => ConversationRecap | null;
  getRealtimeVoice?: () => RealtimeVoiceManager;
  startRecap?: (threadId: string, history: string) => ConversationRecap;
  readUsageDashboard?: (
    threadId?: string | null,
  ) => Promise<UsageDashboardSnapshot>;
  consumeResetCredit?: (
    idempotencyKey: string,
    creditId?: string | null,
  ) => Promise<{ outcome: string }>;
  listMcpServers?: (threadId?: string | null) => Promise<McpInventorySnapshot>;
  listThreadQueue?: (threadId: string) => Promise<CodexThreadQueueSnapshot>;
  addThreadQueueMessage?: (
    threadId: string,
    input: CodexQueueInputItem[],
    clientUserMessageId: string,
  ) => Promise<CodexQueuedMessage>;
  updateThreadQueueMessage?: (
    threadId: string,
    queuedSubmissionId: string,
    text: string,
  ) => Promise<CodexQueuedMessage>;
  deleteThreadQueueMessage?: (
    threadId: string,
    queuedSubmissionId: string,
  ) => Promise<boolean>;
  reorderThreadQueue?: (
    threadId: string,
    queuedSubmissionIds: string[],
  ) => Promise<void>;
  moveThreadQueueMessage?: (
    threadId: string,
    queuedSubmissionId: string,
    direction: "up" | "down",
  ) => Promise<boolean>;
  startThreadQueueMessage?: (
    threadId: string,
    queuedSubmissionId: string | null,
  ) => Promise<{ turnId: string | null }>;
  readMcpAppResource?: (input: {
    threadId: string;
    server: string;
    uri: string;
    originCallId: string;
    environmentId?: string | null;
    meta?: Record<string, unknown>;
  }) => Promise<unknown>;
  callMcpServerTool?: (input: {
    threadId: string;
    server: string;
    environmentId?: string | null;
    tool: string;
    arguments: Record<string, unknown>;
  }) => Promise<unknown>;
  loginMcpServer?: (
    name: string,
    threadId?: string | null,
    environmentId?: string | null,
  ) => Promise<{ authorizationUrl: string; loginId?: string }>;
  reloadMcpServers?: () => Promise<void>;
  readMcpServerConfigs?: () => Promise<Record<string, Record<string, unknown>>>;
  writeMcpServerConfig?: (
    name: string,
    value: Record<string, unknown> | null,
  ) => Promise<void>;
  getExtensions?: () => CodexExtensions;
  restartAppServer?: () => Promise<boolean>;
  homeActivity?: (includeOpen?: boolean) => HomeActivity;
  stopIdleSessions?: () => Promise<StopIdleResult>;
  restartIfIdle?: () => Promise<void>;
  listModels: (limit?: number) => Promise<CodexModelOption[]>;
  fetchProviderModels?: (cwd?: string | null) => Promise<CodexModelOption[]>;
  listCollaborationModes: () => Promise<CodexCollaborationModeOption[]>;
  getAgentWaitConfig?: (cwd?: string | null) => Promise<CodexAgentWaitConfig>;
  listOperationalNotifications?: (
    threadId?: string | null,
  ) => CodexOperationalNotification[];
  listHookRuns?: (threadId: string) => CodexHookRun[];
  listHooks?: (input: CodexHooksListInput) => Promise<CodexHooksListEntry[]>;
  writeHookState?: (updates: CodexHookStateUpdate[]) => Promise<void>;
  listSkills?: (input: CodexSkillsListInput) => Promise<CodexSkillsListEntry[]>;
  writeSkillConfig?: (
    path: string,
    enabled: boolean,
  ) => Promise<CodexSkillsConfigWriteResult>;
  readMemorySettings?: (cwd?: string | null) => Promise<CodexMemoriesSettings>;
  writeMemorySettings?: (
    settings: CodexMemoriesSettings,
  ) => Promise<CodexMemoriesSettings>;
  setThreadMemoryMode?: (
    threadId: string,
    mode: CodexThreadMemoryMode,
  ) => Promise<void>;
  readThreadMemory?: (threadId: string) => Promise<CodexThreadMemory>;
  readMemoryStatus?: () => Promise<CodexMemoryStatus>;
  resetMemories?: () => Promise<void>;
  implementPlanInFreshThread?: (
    sourceId: string,
    markdown: string,
  ) => Promise<{
    thread: CodexThreadSummary;
    turnId: string | null;
  }>;
  createThread: (input: CreateCodexThreadInput) => Promise<string>;
  replaceEmptyThread?: (
    threadId: string,
    input: Omit<CreateCodexThreadInput, "readOnly"> & {
      baseInstructions: string;
    },
  ) => Promise<string>;
  startSideChat?: (threadId: string) => Promise<CodexThreadSummary>;
  listSideChats?: (threadId: string) => Promise<CodexThreadSummary[]>;
  setThreadName?: (threadId: string, name: string) => Promise<void>;
  forkThread?: (
    threadId: string,
    options?: { cwd?: string; lastTurnId?: string; beforeTurnId?: string },
  ) => Promise<CodexThreadSummary>;
  revertThread?: (
    threadId: string,
    beforeTurnId: string,
  ) => Promise<CodexThreadRevertResult>;
  listThreadAttachments?: (
    threadId: string,
  ) => Promise<CodexThreadAttachment[]>;
  addThreadAttachment?: (
    threadId: string,
    input: CodexThreadAttachmentInput,
  ) => Promise<{
    outcome: "created" | "existing";
    attachment: CodexThreadAttachment;
  }>;
  removeThreadAttachment?: (
    threadId: string,
    input: Omit<CodexThreadAttachmentInput, "payload">,
  ) => Promise<void>;
  injectThreadItems?: (
    threadId: string,
    items: CodexRawResponseItem[],
  ) => Promise<void>;
  compactThread?: (threadId: string) => Promise<void>;
  compactThenQueueMessage?: (
    input: CompactThenQueueMessageInput,
  ) => Promise<CodexQueuedMessage | null>;
  archiveThread?: (threadId: string) => Promise<void>;
  getThreadGoal?: (threadId: string) => Promise<CodexThreadGoal | null>;
  setThreadGoal?: (input: SetCodexThreadGoalInput) => Promise<CodexThreadGoal>;
  clearThreadGoal?: (threadId: string) => Promise<boolean>;
  getThreadSummary?: (threadId: string) => Promise<CodexThreadSummary>;
  getThreadLiveStatus?: (threadId: string) => Promise<CodexThreadLiveStatus>;
  listLoadedThreadIds?: () => Promise<string[]>;
  listAgentThreads?: (
    ancestorThreadId: string,
  ) => Promise<CodexThreadSummary[]>;
  sendMessage: (
    input: SendCodexMessageInput,
  ) => Promise<SendCodexMessageResult>;
  readPluginSession?: (threadId: string) => Promise<CodexPluginSession>;
  watchPluginSession?: (threadId: string) => Promise<void>;
  getThreadState: (
    threadId: string,
    requestedTurnId?: string | null,
  ) => Promise<CodexThreadState>;
  getLastTurnDiff: (threadId: string) => Promise<CodexLastTurnDiff>;
  interruptThread: (threadId: string) => Promise<void>;
  startReview?: (
    threadId: string,
    target: CodexReviewTarget,
  ) => Promise<CodexReviewResult>;
  listBackgroundTerminals?: (
    threadId: string,
  ) => Promise<CodexBackgroundTerminal[]>;
  terminateBackgroundTerminal?: (
    threadId: string,
    processId: string,
  ) => Promise<boolean>;
  cleanBackgroundTerminals?: (threadId: string) => Promise<void>;
  listPendingElicitations?: (threadId: string) => CodexElicitationRequest[];
  submitElicitation?: (
    threadId: string,
    requestId: string,
    response: CodexElicitationResponse,
  ) => Promise<void>;
  listPendingUserInputRequests: (threadId: string) => CodexUserInputRequest[];
  submitUserInput: (
    threadId: string,
    requestId: string,
    response: CodexUserInputResponsePayload,
  ) => Promise<void>;
  listPendingApprovalRequests?: (threadId: string) => CodexApprovalRequest[];
  listPendingRequestIdsByThread?: () => CodexPendingThreadRequests[];
  submitApproval?: (
    threadId: string,
    requestId: string,
    response: CodexApprovalResponsePayload,
  ) => Promise<void>;
  listLiveTerminalRuns?: (threadId: string) => CodexLiveTerminalRun[];
  getLiveTerminalRun?: (
    threadId: string,
    processId: string,
  ) => CodexLiveTerminalRun | null;
  subscribeAppServerEvents?: (
    listener: (event: CodexAppServerEvent) => void,
  ) => () => void;
  /** Sessions the app-server holds (asks it; never starts it). */
  listHeldThreads?: () => Promise<CodexHeldThread[]>;
  /** Sessions the app-server holds, as last reported. */
  heldThreadSnapshot?: () => CodexHeldThread[];
  /** Open a session in the app-server (Start). */
  holdThread?: (threadId: string) => Promise<void>;
  /** Whether the session's last send or Start found it open in another app. */
  isThreadHeldElsewhere?: (threadId: string) => boolean;
  /** Unload a session from the app-server (Stop). */
  releaseThread?: (threadId: string) => Promise<void>;
  /** Held sessions changed, across client replacements. */
  onHeldThreadsChanged?: (listener: () => void) => () => void;
}

/** Listeners of the held sessions of whichever client is current. */
const heldThreadListeners = new Set<() => void>();
const homeActivityListeners = new Set<() => void>();

/** Reading the picker does not even construct a client for an unused home. */
export function getCodexHomeActivity(includeOpen = false): HomeActivity {
  return (
    (clientOverride ?? client)?.homeActivity?.(includeOpen) ??
    emptyHomeActivity("down")
  );
}

/** Subscribing never initializes Codex and survives client replacements. */
export function onCodexHomeActivityChanged(listener: () => void): () => void {
  homeActivityListeners.add(listener);
  return () => {
    homeActivityListeners.delete(listener);
  };
}

function notifyHeldThreadListeners(): void {
  for (const listener of [...heldThreadListeners]) listener();
}

export function getCodexAppServerClient(): CodexAppServerClientFacade {
  if (clientOverride) {
    return clientOverride;
  }

  if (!client) {
    client = new CodexAppServerClient({
      env: configuredAppServerEnv,
      // Through the module setting, so configuring again reaches this client.
      proxy: () => configuredAppServerProxy?.(),
      onHeldThreadsChanged: notifyHeldThreadListeners,
      onHomeActivityChanged: () => {
        for (const listener of homeActivityListeners) listener();
      },
    });
  }

  return {
    listHeldThreads: () => client!.listHeldThreads(),
    heldThreadSnapshot: () => client!.heldThreadSnapshot(),
    holdThread: (threadId: string) => client!.holdThread(threadId),
    isThreadHeldElsewhere: (threadId: string) =>
      client!.isThreadHeldElsewhere(threadId),
    releaseThread: (threadId: string) => client!.releaseThread(threadId),
    onHeldThreadsChanged: (listener: () => void) => {
      heldThreadListeners.add(listener);
      return () => {
        heldThreadListeners.delete(listener);
      };
    },
    restartAppServer: () => client!.restartAppServer(),
    homeActivity: (includeOpen) => client!.homeActivity(includeOpen),
    stopIdleSessions: () => client!.stopIdleSessions(),
    restartIfIdle: () => client!.restartIfIdle(),
    listModels: (limit?: number) => client!.listModels(limit),
    fetchProviderModels: (cwd?: string | null) =>
      client!.fetchProviderModels(cwd),
    listCollaborationModes: () => client!.listCollaborationModes(),
    getAgentWaitConfig: (cwd?: string | null) =>
      client!.getAgentWaitConfig(cwd),
    listHooks: (input: CodexHooksListInput) => client!.listHooks(input),
    writeHookState: (updates: CodexHookStateUpdate[]) =>
      client!.writeHookState(updates),
    listSkills: (input: CodexSkillsListInput) => client!.listSkills(input),
    writeSkillConfig: (path: string, enabled: boolean) =>
      client!.writeSkillConfig(path, enabled),
    listOperationalNotifications: (threadId?: string | null) =>
      client!.listOperationalNotifications(threadId),
    listHookRuns: (threadId: string) => client!.listHookRuns(threadId),
    readThreadMemory: (threadId: string) => client!.readThreadMemory(threadId),
    readMemoryStatus: () => client!.readMemoryStatus(),
    listRetainedWarnings: (id) => client!.listRetainedWarnings(id),
    getConfigDiagnostics: (id) => client!.getConfigDiagnostics(id),
    getDaybreak: (id, model) => client!.getDaybreak(id, model),
    setDaybreak: (id, enabled, model) =>
      client!.setDaybreak(id, enabled, model),
    listExperimentalFeatures: (id) => client!.listExperimentalFeatures(id),
    writeExperimentalFeatures: (id, updates) =>
      client!.writeExperimentalFeatures(id, updates),
    getRecap: (id) => client!.getRecap(id),
    getRealtimeVoice: () => client!.getRealtimeVoice(),
    startRecap: (id, history) => client!.startRecap(id, history),
    readUsageDashboard: (id) => client!.readUsageDashboard(id),
    consumeResetCredit: (key, id) => client!.consumeResetCredit(key, id),
    createWorkspaceThread: (input) => client!.createWorkspaceThread(input),
    listWorktrees: (id, cwd) => client!.listWorktrees(id, cwd),
    startWorktree: (id, mode, cwd) => client!.startWorktree(id, mode, cwd),
    removeWorktree: (id, root, cwd) => client!.removeWorktree(id, root, cwd),
    readGuardianReviews: (id) => client!.readGuardianReviews(id),
    approveGuardianDenial: (id, reviewId) =>
      client!.approveGuardianDenial(id, reviewId),
    readPermissions: (id, options) => client!.readPermissions(id, options),
    previewPermissions: (cwd) => client!.previewPermissions(cwd),
    applyPermissions: (id, selection) =>
      client!.applyPermissions(id, selection),
    listMcpServers: (id) => client!.listMcpServers(id),
    listThreadQueue: (id) => client!.listThreadQueue(id),
    addThreadQueueMessage: (id, input, clientId) =>
      client!.mutateThreadQueue(id, (rpc) =>
        threadQueue.addThreadQueueMessage(rpc, id, input, clientId),
      ),
    updateThreadQueueMessage: (id, itemId, text) =>
      client!.mutateThreadQueue(id, (rpc) =>
        threadQueue.updateThreadQueueMessage(rpc, id, itemId, text),
      ),
    deleteThreadQueueMessage: (id, itemId) =>
      client!.mutateThreadQueue(id, (rpc) =>
        threadQueue.deleteThreadQueueMessage(rpc, id, itemId),
      ),
    reorderThreadQueue: (id, ids) =>
      client!.mutateThreadQueue(id, (rpc) =>
        threadQueue.reorderThreadQueue(rpc, id, ids),
      ),
    moveThreadQueueMessage: (id, itemId, direction) =>
      client!.mutateThreadQueue(id, (rpc) =>
        threadQueue.moveThreadQueueMessage(rpc, id, itemId, direction),
      ),
    startThreadQueueMessage: (id, itemId) =>
      client!.mutateThreadQueue(id, (rpc) =>
        threadQueue.startThreadQueueMessage(rpc, id, itemId),
      ),
    readMcpAppResource: (input) => client!.readMcpAppResource(input),
    callMcpServerTool: (input) => client!.callMcpServerTool(input),
    loginMcpServer: (name, id, environmentId) =>
      client!.loginMcpServer(name, id, environmentId),
    reloadMcpServers: () => client!.reloadMcpServers(),
    readMcpServerConfigs: () => client!.readMcpServerConfigs(),
    writeMcpServerConfig: (name, value) =>
      client!.writeMcpServerConfig(name, value),
    getExtensions: () => client!.getExtensions(),
    organization: () => client!.organization,
    readMemorySettings: (cwd?: string | null) =>
      client!.readMemorySettings(cwd),
    writeMemorySettings: (settings: CodexMemoriesSettings) =>
      client!.writeMemorySettings(settings),
    setThreadMemoryMode: (threadId: string, mode: CodexThreadMemoryMode) =>
      client!.setThreadMemoryMode(threadId, mode),
    resetMemories: () => client!.resetMemories(),
    implementPlanInFreshThread: (sourceId, markdown) =>
      client!.implementPlanInFreshThread(sourceId, markdown),
    createThread: (input: CreateCodexThreadInput) =>
      client!.createThread(input),
    replaceEmptyThread: (threadId, input) =>
      client!.replaceEmptyThread(threadId, input),
    startSideChat: (threadId) => client!.startSideChat(threadId),
    listSideChats: (threadId) => client!.listSideChats(threadId),
    setThreadName: (threadId: string, name: string) =>
      client!.setThreadName(threadId, name),
    forkThread: (
      threadId: string,
      options?: { cwd?: string; lastTurnId?: string; beforeTurnId?: string },
    ) => client!.forkThread(threadId, options),
    revertThread: (threadId: string, beforeTurnId: string) =>
      client!.revertThread(threadId, beforeTurnId),
    listThreadAttachments: (threadId) =>
      client!.listThreadAttachments(threadId),
    addThreadAttachment: (threadId, input) =>
      client!.addThreadAttachment(threadId, input),
    removeThreadAttachment: (threadId, input) =>
      client!.removeThreadAttachment(threadId, input),
    injectThreadItems: (threadId: string, items: CodexRawResponseItem[]) =>
      client!.injectThreadItems(threadId, items),
    compactThread: (threadId: string) => client!.compactThread(threadId),
    compactThenQueueMessage: (input: CompactThenQueueMessageInput) =>
      client!.compactThenQueueMessage(input),
    archiveThread: (threadId: string) => client!.archiveThread(threadId),
    getThreadGoal: (threadId: string) => client!.getThreadGoal(threadId),
    setThreadGoal: (input: SetCodexThreadGoalInput) =>
      client!.setThreadGoal(input),
    clearThreadGoal: (threadId: string) => client!.clearThreadGoal(threadId),
    getThreadSummary: (threadId: string) => client!.getThreadSummary(threadId),
    getThreadLiveStatus: (threadId: string) =>
      client!.getThreadLiveStatus(threadId),
    listLoadedThreadIds: () => client!.listLoadedThreadIds(),
    listAgentThreads: (ancestorThreadId: string) =>
      client!.listAgentThreads(ancestorThreadId),
    sendMessage: (input: SendCodexMessageInput) => client!.sendMessage(input),
    readPluginSession: (threadId) => client!.readPluginSession(threadId),
    watchPluginSession: (threadId) => client!.watchPluginSession(threadId),
    getThreadState: (threadId: string, requestedTurnId?: string | null) =>
      client!.getThreadState(threadId, requestedTurnId),
    getLastTurnDiff: (threadId: string) => client!.getLastTurnDiff(threadId),
    interruptThread: (threadId: string) => client!.interruptThread(threadId),
    startReview: (threadId: string, target: CodexReviewTarget) =>
      client!.startReview(threadId, target),
    listBackgroundTerminals: (threadId: string) =>
      client!.listBackgroundTerminals(threadId),
    terminateBackgroundTerminal: (threadId: string, processId: string) =>
      client!.terminateBackgroundTerminal(threadId, processId),
    cleanBackgroundTerminals: (threadId: string) =>
      client!.cleanBackgroundTerminals(threadId),
    listPendingElicitations: (threadId: string) =>
      client!.listPendingElicitations(threadId),
    submitElicitation: (
      threadId: string,
      requestId: string,
      response: CodexElicitationResponse,
    ) => client!.submitElicitation(threadId, requestId, response),
    listPendingUserInputRequests: (threadId: string) =>
      client!.listPendingUserInputRequests(threadId),
    submitUserInput: (
      threadId: string,
      requestId: string,
      response: CodexUserInputResponsePayload,
    ) => client!.submitUserInput(threadId, requestId, response),
    listPendingApprovalRequests: (threadId: string) =>
      client!.listPendingApprovalRequests(threadId),
    listPendingRequestIdsByThread: () =>
      client!.listPendingRequestIdsByThread(),
    submitApproval: (
      threadId: string,
      requestId: string,
      response: CodexApprovalResponsePayload,
    ) => client!.submitApproval(threadId, requestId, response),
    listLiveTerminalRuns: (threadId: string) =>
      client!.listLiveTerminalRuns(threadId),
    getLiveTerminalRun: (threadId: string, processId: string) =>
      client!.getLiveTerminalRun(threadId, processId),
    subscribeAppServerEvents: (
      listener: (event: CodexAppServerEvent) => void,
    ) => client!.subscribeAppServerEvents(listener),
  };
}

export function setCodexAppServerClientForTests(
  override: CodexAppServerClientFacade | null,
): void {
  clientOverride = override;
}

/**
 * `proxy` is read before each turn: when it changed, the app-server restarts
 * once no turn runs (see `reloadProxyIfChanged`).
 */
export function configureCodexAppServerClient(input: {
  codexHome?: string | null;
  proxy?: () => CodexDeckProxyConfig | undefined;
}): void {
  configuredAppServerProxy = input.proxy ?? null;
  const nextCodexHome = input.codexHome?.trim() || null;
  const nextEnv: NodeJS.ProcessEnv = nextCodexHome
    ? { CODEX_HOME: nextCodexHome }
    : {};
  if (JSON.stringify(configuredAppServerEnv) === JSON.stringify(nextEnv))
    return;
  configuredAppServerEnv = nextEnv;

  if (client) {
    const current = client;
    client = null;
    void current.close().catch(() => {});
  }
}

export async function closeCodexAppServerClient(): Promise<void> {
  if (!client) {
    return;
  }

  const current = client;
  client = null;
  await current.close();
}

export async function restartCodexAppServerClient(): Promise<boolean> {
  if (clientOverride) {
    return (await clientOverride.restartAppServer?.()) ?? false;
  }
  if (!client) {
    return false;
  }
  return client.restartAppServer();
}

export function isCodexReasoningEffort(
  value: unknown,
): value is CodexReasoningEffort {
  return toReasoningEffort(value) !== null;
}

export function isCodexServiceTier(value: unknown): value is CodexServiceTier {
  return toServiceTier(value) !== null;
}

export const __TEST_ONLY__ = {
  AppServerStdoutMessageParser,
  CodexAppServerClient,
  createCodexAppServerSpawnSpec,
  createReadCoalescer,
  maskApiKey,
  resolveRuntimeProviderApiKey,
  pickPreferredWindowsCommandPath,
  resolveWindowsCommandPath,
  sanitizeAppServerJsonText,
};
