import { applyDraftSelection } from "../../builtin-plugins/agents/controls";
import { registerOrganizationRoutes } from "./organization-routes";
import { registerHomeActivity } from "./home-activity";
import { HOME_ACTIVITY_PATH } from "../home-activity";
import { registerNativeWorkflowRoutes } from "./native-workflow-routes";
import { registerThreadQueueRoutes } from "./thread-queue-routes";
import { parseOutputSchemaInput } from "../codex-output-schema";
import { registerWorkspaceRoutes } from "./workspace-routes";
import { parseSessionCheckout } from "../codex-worktree-git";
import {
  clearGitWorktreeParentCache,
  resolveGitWorktreeParent,
  resolveGitWorktreeParents,
} from "../git-worktree-parent";
import { CodexWorkspaceError } from "../codex-working-directory";
import { registerRealtimeVoiceRoutes } from "./realtime-voice-routes";
import { registerBackgroundTerminalRoutes } from "./background-terminal-routes";
import { registerOperationalNotificationRoutes } from "./operational-notification-routes";
import { serviceTierAvailable } from "../service-tiers";
import { registerReviewRoutes } from "./review-routes";
import { registerExtensionRoutes } from "./extension-routes";
import { PluginHost } from "../plugins/host";
import { globalPluginDeckDir } from "../plugins/paths";
import { PluginError } from "../plugins/errors";
import { FirstMessageJobs } from "../plugins/first-message";
import { planMessageSend } from "../plugins/before-message";
import type { CodexQueueInputItem } from "../codex-thread-queue";
import { createPluginIngest, createRolloutTurnEnds } from "../plugins/ingest";
import {
  pluginSseBatch,
  registerPluginRoutes,
  watchPluginClientEvents,
} from "../plugins/http-routes";
import {
  PLUGIN_SSE_EVENT,
  PLUGIN_SSE_SINCE_PARAM,
  type PluginEventsResponse,
} from "../plugins/http-types";
import type { PluginHomeInfo } from "../plugins/types";
import { hostDeps } from "../plugins/core";
import {
  coreCodexClient,
  coreCodexFacade,
  missingThreadAsNotFound,
} from "../plugins/core/app-server";
import type {
  CoreAgentSessions,
  CoreBridgeDeps,
  CoreDeps,
} from "../plugins/core/types";
import { HTTPException } from "hono/http-exception";
import { coreBuiltin } from "../../builtin-plugins/core/server";
import { DECK_BUILTIN_PLUGINS } from "../../builtin-plugins/catalog";
import {
  createOfficeProxy,
  type OfficeProxyTarget,
} from "../../builtin-plugins/spritecubby/proxy";
import { SPRITECUBBY_PLUGIN_ID } from "../../builtin-plugins/spritecubby/types";
import {
  AGENTS_PLUGIN_ID,
  type AgentsServerService,
} from "../../builtin-plugins/agents/types";
import type { CodexHomeDescriptor } from "../storage";
import { builtinServerDefinitions } from "../../builtin-plugins/server";
import { codexProxyEnvironment } from "../codex-proxy";
import { registerThreadHistoryRoutes } from "./thread-history-routes";
import { registerSessionApiRoutes } from "./session-api-routes";
import { sideConversationItems } from "../session-origins";
import { getAnswerRestriction } from "../conversation-item-metadata";
import { Hono, type Context } from "hono";
import { generatedImageDataUrl } from "../generated-images";
import type { CodexElicitationResponse } from "../mcp-elicitation";
import { cors } from "hono/cors";
import { registerWebAssets } from "./web-assets";
import { streamSSE } from "hono/streaming";
import { serve } from "@hono/node-server";
import type { ServerType } from "@hono/node-server";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createTwoFilesPatch } from "diff";
import {
  initStorage,
  loadStorage,
  getCodexDir,
  getSessions,
  getSessionSearchFileEntries,
  getProjects,
  getSessionContext,
  getCodexConfigDefaults,
  getConversation,
  RestrictedConversationError,
  getConversationRawChunk,
  getConversationRawWindow,
  getConversationMessageWindow,
  getConversationMessageUpdates,
  getConversationMedia,
  ingestConversationLiveEvent,
  getConversationStream,
  editConversationMessage,
  deleteSession,
  AttachedSessionConflictError,
  archiveSession,
  fixDanglingTurns,
  getSessionWaitState,
  sessionExists,
  getSessionTerminalRunOutput,
  getSessionTerminalRuns,
  invalidateHistoryCache,
  syncSessionFileIndex,
  type SessionsRemovedEvent,
  type CodexThreadStateResponse,
  type CodexAppServerEvent,
  type CodexThreadNameSetRequest,
  type CodexThreadNameSetResponse,
  type CodexThreadGoalClearResponse,
  type CodexThreadGoalGetResponse,
  type CodexThreadGoalSetRequest,
  type CodexThreadGoalSetResponse,
  type CodexThreadGoalStatus,
  type CodexThreadForkResponse,
  type CodexThreadSideStartResponse,
  type CodexThreadCompactResponse,
  type CodexThreadArchiveResponse,
  type CodexMemoriesResetResponse,
  type CodexMemoriesSettingsWriteRequest,
  type CodexMemoriesSettingsWriteResponse,
  type CodexAgentWaitConfig,
  type CodexThreadAgentListResponse,
  type CodexAgentAction,
  type CodexThreadAgentActionRequest,
  type CodexThreadAgentActionResponse,
  type CodexThreadSummariesRequest,
  type CodexThreadSummariesResponse,
  type CodexUserInputRequest,
  type CodexUserInputResponsePayload,
  type CodexApprovalRequest,
  type CodexApprovalResponsePayload,
  type CodexPendingRequestsResponse,
  type CodexPendingThreadRequests,
  type CreateCodexThreadRequest,
  type SendCodexMessageInputItem,
  type SendCodexMessageRequest,
  type SendCodexMessageResponse,
  type CodexThreadWriterResponse,
  type ConversationMessage,
  type EditConversationMessageRequest,
  type ConversationRawChunkResponse,
  type ConversationRawWindowResponse,
  type SessionDiffMode,
  type SessionDiffResponse,
  type SessionTerminalRunOutputResponse,
  type SessionTerminalRunsResponse,
  type SessionFileTreeResponse,
  type SessionFileTreeNodesResponse,
  type SessionFileSearchResponse,
  type SessionFileContentResponse,
  type SessionContentSearchResponse,
  type SessionsDeltaResponse,
  type SessionHooksResponse,
  type SessionHooksConfigWriteRequest,
  type SessionHooksConfigWriteResponse,
  type SessionSkillsResponse,
  type SessionSkillConfigWriteRequest,
  type SessionSkillConfigWriteResponse,
  type WorkflowActionResponse,
  type WorkflowBindSessionRequest,
  type WorkflowControlMessageRequest,
  type WorkflowCreateResponse,
  type WorkflowDaemonStatusResponse,
  type WorkflowDetailResponse,
  type WorkflowLogResponse,
  type WorkflowSessionLookupResult,
  type WorkflowSessionRolesRequest,
  type WorkflowSessionRolesResponse,
  type WorkflowSummary,
  type CreateWorkflowRequest,
  type TerminalSummary,
  type TerminalListResponse,
  type CreateTerminalRequest,
  type TerminalSnapshotResponse,
  type TerminalInputRequest,
  type TerminalResizeRequest,
  type TerminalClaimWriteRequest,
  type TerminalReleaseWriteRequest,
  type TerminalCommandResponse,
  type TerminalEventsResponse,
  type TerminalStreamEvent,
} from "../storage";
import {
  searchSessionContent,
  SessionSearchCommandUnavailableError,
} from "../session-content-search";
import {
  SESSIONS_STREAM_FIRST_PAGE_SIZE,
  SESSIONS_STREAM_HEARTBEAT_MS,
  SESSIONS_STREAM_PAGE_SIZE,
} from "../sessions-stream";
import {
  initWatcher,
  startWatcher,
  stopWatcher,
  onHistoryChange,
  offHistoryChange,
  onSessionChange,
  offSessionChange,
  onWorkflowChange,
  offWorkflowChange,
  onDiffGuideChange,
  onLlmProvidersChange,
} from "../watcher";
import { basename, dirname, isAbsolute, join, resolve } from "path";
import { homedir } from "os";
import { fileURLToPath } from "url";
import { createReadStream } from "fs";
import { readFileSync, existsSync, realpathSync } from "fs";
import { open as openFile, readdir, realpath, stat } from "fs/promises";
import open from "open";
import { isPathWithinDirectory, splitPathSegments } from "../path-utils";
import { isAbsoluteFilePath } from "../../web/path-utils";
import { getInlinePreviewDescriptor } from "../file-preview";
import { sessionLinksToFile, workflowLinksToFile } from "./message-file-links";
import {
  CodexAppServerClient,
  CodexAppServerRpcError,
  CodexAppServerTransportError,
  closeCodexAppServerClient,
  configureCodexAppServerClient,
  getCodexAppServerClient,
  restartCodexAppServerClient,
  isCodexReasoningEffort,
  isCodexServiceTier,
  type CodexCollaborationModeInput,
  type CodexServiceTier,
  type CodexThreadSummary,
  type CodexLiveTerminalRun,
  type CodexReasoningEffort,
  type CodexThreadMemoryMode,
} from "../codex-app-server";
import {
  closeLocalTerminalManager,
  getLocalTerminalManager,
} from "../local-terminal";
import { INTERNAL_REMOTE_PROXY_ACCESS_HEADER } from "../remote/internal-proxy";
import { RemoteServerClient } from "../remote/remote-server-client";
import { registerDiffGuideRoutes } from "./diff-guide-routes";
import { registerDocRoutes, resolveDocOrigin } from "./doc-routes";
import { registerSystemRoutes } from "./system-routes";
import { registerSettingsRoutes } from "./settings-routes";
import {
  MAX_LONG_POLL_WAIT_MS,
  normalizeCwdPath,
  parseOptionalString,
  parseNonNegativeInteger,
  responseStatusForError,
  toErrorMessage,
  waitForAbortableTimeout,
} from "./utils";
import {
  listCodexPets,
  petAssetEtag,
  resolveCodexPetAsset,
  selectCodexPet,
} from "../pets";
import {
  applyIdeContextForSend,
  registerIdeContextRoutes,
} from "./ide-context-routes";
import { registerMcpAppRoutes } from "./mcp-app-routes";
import { getWorkflowSummaryByKey, listWorkflows } from "../workflows";
import { CodexHomeRuntimeManager } from "../codex-home-runtime-manager";
import {
  buildCodexHomeRegistry,
  MAIN_CODEX_HOME_ID,
  toCodexHomeDescriptor,
  type ResolvedCodexHome,
} from "../codex-home-registry";
import {
  loadCodexDeckConfig,
  loadCodexDeckHomeConfig,
  readCodexHomeProxy,
  type CodexDeckConfig,
  type CodexDeckMainHomeSource,
  type CodexDeckProxyConfig,
} from "../config";
import { resolveTranslationSettings } from "../translation-settings";
import { equalCodexProxyConfig } from "../codex-proxy";
import { registerConfigRoutes } from "./config-routes";
import { registerLlmRoutes } from "./llm-routes";
import { registerConversationHoverSettingsRoutes } from "./conversation-hover-settings-routes";
import { registerDaemonUpdateRoutes } from "./daemon-update-routes";
import {
  createDaemonUpdaterOptionsFromEnvironment,
  DaemonUpdater,
} from "../daemon-updater";
import {
  getTerminalBindingsByTerminalIds,
  onTerminalBindingChange,
} from "../terminal-bindings";
import {
  addSessionConversationResolver,
  addSessionMediaResolver,
  addSessionProjectResolver,
  resolveExternalSessionConversation,
  resolveExternalSessionMedia,
  resolveSessionProjectPath,
  resolveWorkflowProjectPath,
} from "./route-helpers";
import { allowedExtensionOrigins } from "../../browser-control/protocol.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const DEFAULT_CONVERSATION_CHUNK_MAX_BYTES = 512 * 1024;
const DEFAULT_CONVERSATION_RAW_CHUNK_MAX_BYTES = 512 * 1024;
const DEFAULT_CONVERSATION_STREAM_BATCH_MAX_BYTES = 128 * 1024;
const CONVERSATION_RECONCILE_INTERVAL_MS = 2_000;
const SESSION_DELTA_LOG_LIMIT = 500;
/** Thread context key (and Codex tag) of the first-message plugins' context. */
const FIRST_MESSAGE_CONTEXT_KEY = "plugin-context";
const ENABLE_WAIT_MODE_DETECTION_LOG = false;

function getWebDistPath(): string {
  const prodPath = join(__dirname, "web");
  if (existsSync(prodPath)) {
    return prodPath;
  }
  // Source runs under api/server. Production bundles run under dist.
  return join(__dirname, "..", "..", "dist", "web");
}

/**
 * The Codex home whose plugins this process runs: the main home, or for a
 * forked home runtime the entry of its main home's catalog with this path.
 */
function pluginHomeInfo(
  codexDir: string,
  mainCatalog: ResolvedCodexHome[] | null,
): PluginHomeInfo {
  if (!mainCatalog)
    return {
      id: MAIN_CODEX_HOME_ID,
      label: "Main",
      path: codexDir,
      isMain: true,
    };
  let canonical = resolve(codexDir);
  try {
    canonical = realpathSync.native(canonical);
  } catch {
    // A missing directory keeps its resolved path.
  }
  const home = mainCatalog.find(
    (candidate) => !candidate.isMain && candidate.path === canonical,
  );
  return {
    id: home?.id ?? basename(canonical),
    label: home?.label ?? basename(canonical),
    path: codexDir,
    isMain: false,
  };
}

function logWaitModeDetected(
  source: "thread-state-fallback" | "degraded-thread-state",
  threadId: string,
  requestedTurnId: string | null,
  activeTurnId: string | null,
  danglingTurnIds: string[],
): void {
  if (!ENABLE_WAIT_MODE_DETECTION_LOG) {
    return;
  }

  const danglingSummary =
    danglingTurnIds.length > 0 ? danglingTurnIds.join(",") : "none";
  console.log(
    `[codex-deck] wait mode detected (${source}) threadId=${threadId} requestedTurnId=${requestedTurnId ?? "none"} activeTurnId=${activeTurnId ?? "none"} danglingTurnIds=${danglingSummary}`,
  );
}

function mergeTerminalOutputText(persisted: string, live: string): string {
  if (!persisted) {
    return live;
  }
  if (!live) {
    return persisted;
  }
  if (live.includes(persisted)) {
    return live;
  }
  if (persisted.includes(live)) {
    return persisted;
  }
  return live.length >= persisted.length ? live : persisted;
}

function toIsoTimestampFromMs(ms: number): string | null {
  if (!Number.isFinite(ms) || ms <= 0) {
    return null;
  }
  return new Date(ms).toISOString();
}

async function withTerminalBindings(
  terminals: TerminalSummary[],
): Promise<TerminalSummary[]> {
  if (terminals.length === 0) {
    return [];
  }

  const [bindings, worktreeParents] = await Promise.all([
    getTerminalBindingsByTerminalIds(
      terminals.map((terminal) => terminal.terminalId),
    ),
    resolveGitWorktreeParents(terminals.map((terminal) => terminal.project)),
  ]);
  return terminals.map((terminal) => {
    const worktreeParent = worktreeParents.get(terminal.project.trim());
    return {
      ...terminal,
      boundSessionId: bindings[terminal.terminalId] ?? null,
      ...(worktreeParent ? { worktreeParent } : {}),
    };
  });
}

function parseOptionalEffort(
  value: unknown,
): CodexReasoningEffort | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  return isCodexReasoningEffort(value) ? value : undefined;
}

function parseOptionalServiceTier(
  value: unknown,
): CodexServiceTier | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  return isCodexServiceTier(value) ? value : undefined;
}

const CODEX_AGENT_ACTIONS = new Set<CodexAgentAction>([
  "send_message",
  "followup_task",
  "wait",
  "interrupt_agent",
]);
const CODEX_AGENT_WAIT_MIN_TIMEOUT_MS = 10_000;
const CODEX_AGENT_WAIT_MAX_TIMEOUT_MS = 3_600_000;
const DEFAULT_CODEX_AGENT_WAIT_CONFIG: CodexAgentWaitConfig = {
  minTimeoutMs: CODEX_AGENT_WAIT_MIN_TIMEOUT_MS,
  maxTimeoutMs: CODEX_AGENT_WAIT_MAX_TIMEOUT_MS,
  defaultTimeoutMs: 30_000,
};

function isCodexAgentAction(value: unknown): value is CodexAgentAction {
  return (
    typeof value === "string" &&
    CODEX_AGENT_ACTIONS.has(value as CodexAgentAction)
  );
}

function isStrictDescendantThread(
  threadId: string,
  ancestorThreadId: string,
  summariesById: Map<string, CodexThreadSummary>,
): boolean {
  let currentId = threadId;
  const visited = new Set<string>();

  while (!visited.has(currentId)) {
    visited.add(currentId);
    const summary = summariesById.get(currentId);
    const parentThreadId = summary?.parentThreadId?.trim() ?? "";
    if (!parentThreadId) {
      return false;
    }
    if (parentThreadId === ancestorThreadId) {
      return true;
    }
    currentId = parentThreadId;
  }

  return false;
}

function filterStrictDescendantThreads(
  ancestorThreadId: string,
  summaries: CodexThreadSummary[],
): CodexThreadSummary[] {
  const summariesById = new Map(
    summaries.map((summary) => [summary.threadId, summary]),
  );
  return summaries
    .filter(
      (summary) =>
        summary.threadId !== ancestorThreadId &&
        isStrictDescendantThread(
          summary.threadId,
          ancestorThreadId,
          summariesById,
        ),
    )
    .sort((left, right) => {
      const leftUpdated = left.updatedAt ?? 0;
      const rightUpdated = right.updatedAt ?? 0;
      if (rightUpdated !== leftUpdated) {
        return rightUpdated - leftUpdated;
      }
      return left.threadId.localeCompare(right.threadId);
    });
}

async function listStrictDescendantThreads(
  client: ReturnType<typeof getCodexAppServerClient>,
  ancestorThreadId: string,
): Promise<CodexThreadSummary[]> {
  if (client.listAgentThreads) {
    const summaries = await client.listAgentThreads(ancestorThreadId);
    return filterStrictDescendantThreads(ancestorThreadId, summaries);
  }

  if (!client.listLoadedThreadIds || !client.getThreadSummary) {
    throw new Error(
      "Agent thread listing is not available for this codex client",
    );
  }

  const loadedThreadIds = await client.listLoadedThreadIds();
  const candidateIds = [...new Set([ancestorThreadId, ...loadedThreadIds])];
  const results = await Promise.allSettled(
    candidateIds.map((threadId) => client.getThreadSummary!(threadId)),
  );
  const summaries = results
    .filter(
      (result): result is PromiseFulfilledResult<CodexThreadSummary> =>
        result.status === "fulfilled",
    )
    .map((result) => result.value);
  return filterStrictDescendantThreads(ancestorThreadId, summaries);
}

function getAgentActionTarget(
  action: CodexAgentAction,
  target: CodexThreadSummary,
): string {
  return target.agentPath?.trim() || target.threadId;
}

function buildCodexAgentActionInstruction(input: {
  action: CodexAgentAction;
  target: CodexThreadSummary;
  message?: string;
  timeoutMs?: number;
}): string {
  const toolName = input.action === "wait" ? "wait_agent" : input.action;
  const target = getAgentActionTarget(input.action, input.target);
  const toolArguments =
    input.action === "wait"
      ? { timeout_ms: input.timeoutMs }
      : { target, ...(input.message ? { message: input.message } : {}) };
  const targetDescription = input.target.agentPath
    ? `${input.target.agentPath} (${input.target.threadId})`
    : input.target.threadId;

  return [
    "The Codex Deck UI requested a parent-mediated sub-agent control action.",
    `Invoke the collaboration tool \`${toolName}\` now; do not merely describe the action.`,
    `Selected target: ${targetDescription}.`,
    input.action === "wait"
      ? "The V2 wait_agent tool monitors collaboration activity globally and accepts only the timeout argument; use the selected target as context for this wait."
      : "Use the selected target's canonical agent path (or its thread id fallback) exactly as provided.",
    `Call arguments: ${JSON.stringify(toolArguments)}`,
    "After the tool call completes, briefly report its result to the user.",
  ].join("\n");
}

async function readCodexAgentWaitConfig(
  client: ReturnType<typeof getCodexAppServerClient>,
  cwd?: string | null,
): Promise<CodexAgentWaitConfig> {
  if (!client.getAgentWaitConfig) {
    return { ...DEFAULT_CODEX_AGENT_WAIT_CONFIG };
  }

  return client.getAgentWaitConfig(cwd);
}

function isCodexThreadGoalStatus(
  value: unknown,
): value is CodexThreadGoalStatus {
  return (
    value === "active" ||
    value === "paused" ||
    value === "blocked" ||
    value === "usageLimited" ||
    value === "budgetLimited" ||
    value === "complete"
  );
}

function parseOptionalCollaborationMode(
  value: unknown,
): CodexCollaborationModeInput | null | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (value === null) {
    return null;
  }

  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }

  const record = value as Record<string, unknown>;
  const mode = typeof record.mode === "string" ? record.mode.trim() : "";
  if (!mode) {
    return undefined;
  }

  const settingsValue = record.settings;
  if (settingsValue === undefined || settingsValue === null) {
    return { mode };
  }

  if (
    typeof settingsValue !== "object" ||
    Array.isArray(settingsValue) ||
    !settingsValue
  ) {
    return undefined;
  }

  const settingsRecord = settingsValue as Record<string, unknown>;
  const model = parseOptionalString(settingsRecord.model);
  if (settingsRecord.model !== undefined && model === undefined) {
    return undefined;
  }

  const hasReasoningEffortCamel = Object.prototype.hasOwnProperty.call(
    settingsRecord,
    "reasoningEffort",
  );
  const hasReasoningEffortSnake = Object.prototype.hasOwnProperty.call(
    settingsRecord,
    "reasoning_effort",
  );
  const hasReasoningEffort = hasReasoningEffortCamel || hasReasoningEffortSnake;
  const reasoningEffortRaw = hasReasoningEffortCamel
    ? settingsRecord.reasoningEffort
    : hasReasoningEffortSnake
      ? settingsRecord.reasoning_effort
      : undefined;
  const reasoningEffort = parseOptionalEffort(reasoningEffortRaw);
  if (hasReasoningEffort && reasoningEffort === undefined) {
    return undefined;
  }

  const hasDeveloperInstructionsCamel = Object.prototype.hasOwnProperty.call(
    settingsRecord,
    "developerInstructions",
  );
  const hasDeveloperInstructionsSnake = Object.prototype.hasOwnProperty.call(
    settingsRecord,
    "developer_instructions",
  );
  const hasDeveloperInstructions =
    hasDeveloperInstructionsCamel || hasDeveloperInstructionsSnake;
  const developerInstructionsRaw = hasDeveloperInstructionsCamel
    ? settingsRecord.developerInstructions
    : hasDeveloperInstructionsSnake
      ? settingsRecord.developer_instructions
      : undefined;
  const developerInstructions = parseOptionalString(developerInstructionsRaw);
  if (hasDeveloperInstructions && developerInstructions === undefined) {
    return undefined;
  }

  const settings = {
    ...(model !== null ? { model } : {}),
    ...(reasoningEffort !== null ? { reasoningEffort } : {}),
    ...(developerInstructions !== null ? { developerInstructions } : {}),
  };

  if (Object.keys(settings).length === 0) {
    return { mode };
  }

  return {
    mode,
    settings,
  };
}

function parseSendMessageInputItems(
  value: unknown,
): SendCodexMessageInputItem[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    return undefined;
  }

  const parsed: SendCodexMessageInputItem[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return undefined;
    }

    const record = item as Record<string, unknown>;
    const type = typeof record.type === "string" ? record.type : "";
    if (type === "text") {
      if (typeof record.text !== "string") {
        return undefined;
      }
      const text = record.text.trim();
      if (!text) {
        continue;
      }
      parsed.push({
        type: "text",
        text,
      });
      continue;
    }

    if (type === "image") {
      if (typeof record.url !== "string") {
        return undefined;
      }
      const url = record.url.trim();
      if (!url) {
        continue;
      }
      parsed.push({
        type: "image",
        url,
      });
      continue;
    }

    if (type === "audio") {
      if (typeof record.url !== "string") {
        return undefined;
      }
      const url = record.url.trim();
      if (!url) {
        continue;
      }
      if (!/^(data:audio\/[a-z0-9.+-]+[;,]|https:\/\/)/i.test(url)) {
        return undefined;
      }
      parsed.push({
        type: "audio",
        url,
      });
      continue;
    }

    return undefined;
  }

  return parsed;
}

function isThreadStateUnavailableError(error: unknown): boolean {
  if (!(error instanceof CodexAppServerRpcError)) {
    return false;
  }

  const message = error.message.toLowerCase();
  return (
    message.includes("thread not found") ||
    message.includes("thread not loaded") ||
    message.includes("unknown thread") ||
    message.includes("not materialized yet") ||
    message.includes("includeturns is unavailable before first user message") ||
    message.includes("no rollout found for thread id")
  );
}

interface GitCommandResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

const SESSION_DIFF_MODES: SessionDiffMode[] = [
  "unstaged",
  "staged",
  "working-tree",
  "last-turn",
];

const FILE_CONTENT_PAGE_BYTES = 128 * 1024;
const FILE_CONTENT_BINARY_SNIFF_BYTES = 32 * 1024;
const FILE_CONTENT_PAGE_LINES = 1000;
const FILE_CONTENT_LONG_LINE_THRESHOLD = 10_000;
const FILE_CONTENT_ANALYZE_CHUNK_BYTES = 64 * 1024;
const FILE_CONTENT_INLINE_PREVIEW_MAX_BYTES = 8 * 1024 * 1024;
const FILE_SEARCH_DEFAULT_LIMIT = 40;
const FILE_SEARCH_MAX_LIMIT = 100;

function parseSessionDiffMode(
  value: string | undefined,
): SessionDiffMode | null {
  if (
    value === "unstaged" ||
    value === "staged" ||
    value === "working-tree" ||
    value === "last-turn"
  ) {
    return value;
  }
  return null;
}

function normalizeRelativeProjectPath(value: string): string | null {
  if (/^(?:[a-z]:|[\\/])/i.test(value.trim())) return null;
  const normalized = value
    .trim()
    .replace(/\\/g, "/")
    .split("/")
    .filter((part) => part.length > 0 && part !== ".")
    .join("/");
  if (!normalized) {
    return null;
  }
  if (normalized.split("/").some((segment) => segment === "..")) {
    return null;
  }
  return normalized;
}

function parseFileSearchLimit(value: string | undefined): number {
  if (!value) {
    return FILE_SEARCH_DEFAULT_LIMIT;
  }
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 1) {
    return FILE_SEARCH_DEFAULT_LIMIT;
  }
  return Math.min(FILE_SEARCH_MAX_LIMIT, parsed);
}

function normalizeFileSearchQuery(value: string): string {
  return value
    .trim()
    .replace(/^["']+/, "")
    .toLowerCase();
}

function getBasename(path: string): string {
  const slashIndex = path.lastIndexOf("/");
  return slashIndex >= 0 ? path.slice(slashIndex + 1) : path;
}

function getFileSearchScore(
  path: string,
  normalizedQuery: string,
): [number, number] | null {
  const normalizedPath = path.toLowerCase();
  const normalizedBasename = getBasename(normalizedPath);

  if (normalizedPath === normalizedQuery) {
    return [0, 0];
  }

  if (normalizedPath.startsWith(normalizedQuery)) {
    return [1, normalizedPath.length];
  }

  if (normalizedBasename === normalizedQuery) {
    return [2, 0];
  }

  if (normalizedBasename.startsWith(normalizedQuery)) {
    return [3, normalizedBasename.length];
  }

  const segmentIndex = normalizedPath.indexOf(`/${normalizedQuery}`);
  if (segmentIndex >= 0) {
    return [4, segmentIndex];
  }

  const containsIndex = normalizedPath.indexOf(normalizedQuery);
  if (containsIndex >= 0) {
    return [5, containsIndex];
  }

  return null;
}

function searchProjectFiles(
  files: string[],
  query: string,
  limit: number,
): string[] {
  const normalizedQuery = normalizeFileSearchQuery(query);
  if (!normalizedQuery || files.length === 0) {
    return [];
  }

  return files
    .map((path) => ({
      path,
      score: getFileSearchScore(path, normalizedQuery),
    }))
    .filter(
      (entry): entry is { path: string; score: [number, number] } =>
        entry.score !== null,
    )
    .sort((a, b) => {
      if (a.score[0] !== b.score[0]) {
        return a.score[0] - b.score[0];
      }
      if (a.score[1] !== b.score[1]) {
        return a.score[1] - b.score[1];
      }
      return a.path.localeCompare(b.path);
    })
    .slice(0, limit)
    .map((entry) => entry.path);
}

/**
 * Safe wrapper around getSessionWaitState that returns a default "not waiting"
 * state on error instead of throwing. Used as a fallback when the RPC-based
 * thread state is unavailable.
 *
 * NOTE: This function intentionally does NOT auto-fix dangling turns.
 * Fixing dangling turns (appending synthetic completions to the session file)
 * must only be triggered by an explicit user action via the "Fix dangling"
 * button / POST /api/sessions/:id/fix-dangling endpoint.
 */
async function getSessionWaitStateSafe(sessionId: string) {
  try {
    return await getSessionWaitState(sessionId);
  } catch (error) {
    console.warn(
      `[codex-deck] failed to read session wait state for ${sessionId}: ${toErrorMessage(error)}`,
    );
    return {
      sessionId,
      isWaiting: false,
      activeTurnId: null,
      danglingTurnIds: [],
    };
  }
}

async function collectProjectFiles(projectPath: string): Promise<string[]> {
  const files: string[] = [];
  const stack: string[] = [""];

  while (stack.length > 0) {
    const relativeDir = stack.pop() ?? "";
    const absoluteDir = relativeDir
      ? join(projectPath, relativeDir)
      : projectPath;
    const entries = await readdir(absoluteDir, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));

    for (const entry of entries) {
      if (entry.name === ".git") {
        continue;
      }

      const relativePath = relativeDir
        ? `${relativeDir}/${entry.name}`
        : entry.name;

      if (entry.isDirectory()) {
        stack.push(relativePath);
        continue;
      }

      if (entry.isFile()) {
        files.push(relativePath);
      }
    }
  }

  files.sort((left, right) => left.localeCompare(right));
  return files;
}

interface ProjectDirectoryNode {
  name: string;
  path: string;
  isDirectory: boolean;
}

interface ProjectDirectoryNodePage {
  nodes: ProjectDirectoryNode[];
  nextCursor: number | null;
}

function normalizeRelativeDirectoryInput(dir: string | null): string {
  if (!dir) {
    return "";
  }
  const normalized = dir
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "");
  if (!normalized) {
    return "";
  }
  return splitPathSegments(normalized).join("/");
}

async function listProjectDirectoryNodes(
  projectPath: string,
  dir: string,
  cursor: number,
  limit: number,
): Promise<ProjectDirectoryNodePage> {
  const normalizedDir = normalizeRelativeDirectoryInput(dir);
  const absoluteDir = normalizedDir
    ? join(projectPath, normalizedDir)
    : projectPath;

  if (!isPathWithinDirectory(absoluteDir, projectPath)) {
    throw new Error("Requested directory is outside the project root.");
  }

  const directoryStat = await stat(absoluteDir);
  if (!directoryStat.isDirectory()) {
    throw new Error("Requested path is not a directory.");
  }

  const entries = await readdir(absoluteDir, { withFileTypes: true });
  const nodes = entries
    .filter((entry) => entry.name !== ".git")
    .map((entry) => {
      const path = normalizedDir
        ? `${normalizedDir}/${entry.name}`
        : entry.name;
      return {
        name: entry.name,
        path,
        isDirectory: entry.isDirectory(),
      } satisfies ProjectDirectoryNode;
    })
    .sort((left, right) => {
      if (left.isDirectory !== right.isDirectory) {
        return left.isDirectory ? -1 : 1;
      }
      return left.name.localeCompare(right.name);
    });

  const normalizedCursor =
    Number.isFinite(cursor) && cursor >= 0 ? Math.floor(cursor) : 0;
  const normalizedLimit =
    Number.isFinite(limit) && limit > 0
      ? Math.min(Math.floor(limit), 2000)
      : 500;
  const page = nodes.slice(
    normalizedCursor,
    normalizedCursor + normalizedLimit,
  );
  const nextCursor =
    normalizedCursor + page.length < nodes.length
      ? normalizedCursor + page.length
      : null;

  return {
    nodes: page,
    nextCursor,
  };
}

function toDataUrl(mediaType: string, content: Buffer): string {
  return `data:${mediaType};base64,${content.toString("base64")}`;
}

async function readProjectFilePage(
  filePath: string,
  page: number,
): Promise<{
  content: string;
  page: number;
  totalPages: number;
  paginationMode: "bytes" | "lines";
  lineStart: number | null;
  lineEnd: number | null;
  isBinary: boolean;
  previewKind: "image" | "pdf" | null;
  previewMediaType: string | null;
  previewDataUrl: string | null;
  previewUnavailableReason: string | null;
}> {
  const fileStat = await stat(filePath);
  if (!fileStat.isFile()) {
    throw new Error("Requested path is not a file.");
  }

  const fileSize = fileStat.size;
  const preview = getInlinePreviewDescriptor(filePath);
  const fileHandle = await openFile(filePath, "r");

  try {
    if (preview) {
      if (fileSize > FILE_CONTENT_INLINE_PREVIEW_MAX_BYTES) {
        return {
          content: "",
          page: 1,
          totalPages: 1,
          paginationMode: "bytes",
          lineStart: null,
          lineEnd: null,
          isBinary: true,
          previewKind: preview.kind,
          previewMediaType: preview.mediaType,
          previewDataUrl: null,
          previewUnavailableReason:
            "Preview is only available for files up to 8 MB.",
        };
      }

      const buffer = Buffer.alloc(fileSize);
      let totalBytesRead = 0;
      while (totalBytesRead < fileSize) {
        const { bytesRead } = await fileHandle.read(
          buffer,
          totalBytesRead,
          fileSize - totalBytesRead,
          totalBytesRead,
        );
        if (bytesRead <= 0) {
          break;
        }
        totalBytesRead += bytesRead;
      }

      return {
        content: "",
        page: 1,
        totalPages: 1,
        paginationMode: "bytes",
        lineStart: null,
        lineEnd: null,
        isBinary: true,
        previewKind: preview.kind,
        previewMediaType: preview.mediaType,
        previewDataUrl: toDataUrl(
          preview.mediaType,
          buffer.subarray(0, totalBytesRead),
        ),
        previewUnavailableReason: null,
      };
    }

    const sniffBytes = Math.min(fileSize, FILE_CONTENT_BINARY_SNIFF_BYTES);
    if (sniffBytes > 0) {
      const binaryProbe = Buffer.alloc(sniffBytes);
      const { bytesRead: probeRead } = await fileHandle.read(
        binaryProbe,
        0,
        sniffBytes,
        0,
      );
      const probeSlice = binaryProbe.subarray(0, probeRead);
      if (probeSlice.includes(0)) {
        return {
          content: "",
          page: 1,
          totalPages: 1,
          paginationMode: "bytes",
          lineStart: null,
          lineEnd: null,
          isBinary: true,
          previewKind: null,
          previewMediaType: null,
          previewDataUrl: null,
          previewUnavailableReason: null,
        };
      }
    }

    let hasVeryLongLine = false;
    const lineOffsets: number[] = fileSize > 0 ? [0] : [];
    if (fileSize > 0) {
      const inspectBuffer = Buffer.alloc(FILE_CONTENT_ANALYZE_CHUNK_BYTES);
      let position = 0;
      let currentLineLength = 0;

      while (position < fileSize) {
        const bytesToRead = Math.min(
          FILE_CONTENT_ANALYZE_CHUNK_BYTES,
          fileSize - position,
        );
        const { bytesRead } = await fileHandle.read(
          inspectBuffer,
          0,
          bytesToRead,
          position,
        );
        if (bytesRead <= 0) {
          break;
        }

        for (let index = 0; index < bytesRead; index += 1) {
          const byte = inspectBuffer[index];
          if (byte === 0x0a) {
            currentLineLength = 0;
            const nextLineOffset = position + index + 1;
            if (nextLineOffset < fileSize) {
              lineOffsets.push(nextLineOffset);
            }
            continue;
          }

          currentLineLength += 1;
          if (currentLineLength > FILE_CONTENT_LONG_LINE_THRESHOLD) {
            hasVeryLongLine = true;
            break;
          }
        }

        if (hasVeryLongLine) {
          break;
        }

        position += bytesRead;
      }
    }

    if (!hasVeryLongLine) {
      const totalLines = lineOffsets.length;
      const totalPages = Math.max(
        1,
        Math.ceil(totalLines / FILE_CONTENT_PAGE_LINES),
      );
      const normalizedPage = Math.min(Math.max(page, 1), totalPages);

      if (totalLines <= 0) {
        return {
          content: "",
          page: normalizedPage,
          totalPages,
          paginationMode: "lines",
          lineStart: 0,
          lineEnd: 0,
          isBinary: false,
          previewKind: null,
          previewMediaType: null,
          previewDataUrl: null,
          previewUnavailableReason: null,
        };
      }

      const lineStart = (normalizedPage - 1) * FILE_CONTENT_PAGE_LINES + 1;
      const lineEnd = Math.min(
        lineStart + FILE_CONTENT_PAGE_LINES - 1,
        totalLines,
      );
      const pageStartOffset = lineOffsets[lineStart - 1] ?? 0;
      const pageEndOffset =
        lineEnd >= totalLines ? fileSize : (lineOffsets[lineEnd] ?? fileSize);
      const bytesToRead = Math.max(0, pageEndOffset - pageStartOffset);

      let content = "";
      if (bytesToRead > 0) {
        const buffer = Buffer.alloc(bytesToRead);
        const { bytesRead } = await fileHandle.read(
          buffer,
          0,
          bytesToRead,
          pageStartOffset,
        );
        content = buffer
          .subarray(0, bytesRead)
          .toString("utf-8")
          .replace(/\r\n/g, "\n");
      }

      return {
        content,
        page: normalizedPage,
        totalPages,
        paginationMode: "lines",
        lineStart,
        lineEnd,
        isBinary: false,
        previewKind: null,
        previewMediaType: null,
        previewDataUrl: null,
        previewUnavailableReason: null,
      };
    }

    const totalPages =
      fileSize <= 0 ? 1 : Math.ceil(fileSize / FILE_CONTENT_PAGE_BYTES);
    const normalizedPage = Math.min(Math.max(page, 1), totalPages);
    const pageOffset = (normalizedPage - 1) * FILE_CONTENT_PAGE_BYTES;
    const bytesToRead = Math.max(
      0,
      Math.min(FILE_CONTENT_PAGE_BYTES, fileSize - pageOffset),
    );

    if (bytesToRead <= 0) {
      return {
        content: "",
        page: normalizedPage,
        totalPages,
        paginationMode: "bytes",
        lineStart: null,
        lineEnd: null,
        isBinary: false,
        previewKind: null,
        previewMediaType: null,
        previewDataUrl: null,
        previewUnavailableReason: null,
      };
    }

    const buffer = Buffer.alloc(bytesToRead);
    const { bytesRead } = await fileHandle.read(
      buffer,
      0,
      bytesToRead,
      pageOffset,
    );
    const content = buffer
      .subarray(0, bytesRead)
      .toString("utf-8")
      .replace(/\r\n/g, "\n");

    return {
      content,
      page: normalizedPage,
      totalPages,
      paginationMode: "bytes",
      lineStart: null,
      lineEnd: null,
      isBinary: false,
      previewKind: null,
      previewMediaType: null,
      previewDataUrl: null,
      previewUnavailableReason: null,
    };
  } finally {
    await fileHandle.close();
  }
}

function normalizeGitPathToken(value: string): string | null {
  let normalized = value.trim();
  if (!normalized || normalized === "/dev/null") {
    return null;
  }

  if (
    (normalized.startsWith('"') && normalized.endsWith('"')) ||
    (normalized.startsWith("'") && normalized.endsWith("'"))
  ) {
    normalized = normalized.slice(1, -1);
  }

  normalized = normalized.replace(/\\\\/g, "\\").replace(/\\"/g, '"');

  if (normalized.startsWith("a/") || normalized.startsWith("b/")) {
    normalized = normalized.slice(2);
  }

  return normalized.trim() || null;
}

function parseGitNameStatus(output: string): Map<string, string> {
  const statuses = new Map<string, string>();

  for (const line of output.replace(/\r\n/g, "\n").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }

    const parts = trimmed.split("\t");
    if (parts.length < 2) {
      continue;
    }

    const status = parts[0]?.trim() ?? "";
    const path =
      status.startsWith("R") || status.startsWith("C")
        ? (parts[2]?.trim() ?? "")
        : (parts[1]?.trim() ?? "");

    if (!status || !path) {
      continue;
    }

    statuses.set(path, status);
  }

  return statuses;
}

function extractPathFromDiffChunk(chunk: string): string | null {
  const lines = chunk.split("\n");
  let minusPath: string | null = null;
  let plusPath: string | null = null;

  for (const line of lines) {
    if (line.startsWith("--- ")) {
      minusPath = normalizeGitPathToken(line.slice(4));
      continue;
    }
    if (line.startsWith("+++ ")) {
      plusPath = normalizeGitPathToken(line.slice(4));
    }
  }

  if (plusPath) {
    return plusPath;
  }
  if (minusPath) {
    return minusPath;
  }

  const firstLine = lines[0] ?? "";
  const headerMatch = firstLine.match(/^diff --git (.+?) (.+)$/);
  if (!headerMatch) {
    return null;
  }

  return (
    normalizeGitPathToken(headerMatch[2] ?? "") ??
    normalizeGitPathToken(headerMatch[1] ?? "")
  );
}

function splitGitDiffByFile(diffText: string): Map<string, string> {
  const byFile = new Map<string, string>();
  const normalized = diffText.replace(/\r\n/g, "\n");
  const headerRegex = /^diff --git .+$/gm;
  const starts = Array.from(normalized.matchAll(headerRegex))
    .map((match) => match.index ?? -1)
    .filter((index) => index >= 0);

  for (let index = 0; index < starts.length; index += 1) {
    const start = starts[index]!;
    const end = starts[index + 1] ?? normalized.length;
    const chunk = normalized.slice(start, end).trimEnd();
    const path = extractPathFromDiffChunk(chunk);
    if (!path) {
      continue;
    }

    const existing = byFile.get(path);
    byFile.set(path, existing ? `${existing}\n${chunk}` : chunk);
  }

  return byFile;
}

function inferStatusFromDiff(diff: string): string {
  if (/\nnew file mode /m.test(diff)) {
    return "A";
  }
  if (/\ndeleted file mode /m.test(diff)) {
    return "D";
  }
  if (/\nrename from /m.test(diff) || /\nrename to /m.test(diff)) {
    return "R";
  }
  return "M";
}

function firstLineOrFallback(text: string, fallback: string): string {
  const firstLine = text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return firstLine ?? fallback;
}

async function runGitCommand(
  projectPath: string,
  args: string[],
): Promise<GitCommandResult> {
  return new Promise((resolve) => {
    const child = spawn("git", args, {
      cwd: projectPath,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, 10_000);

    child.stdout.on("data", (chunk: Buffer | string) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer | string) => {
      stderr += chunk.toString();
    });

    child.on("error", (error) => {
      clearTimeout(timeout);
      resolve({
        exitCode: -1,
        stdout,
        stderr: `${stderr}\n${error.message}`.trim(),
        timedOut,
      });
    });

    child.on("close", (exitCode) => {
      clearTimeout(timeout);
      resolve({
        exitCode,
        stdout,
        stderr,
        timedOut,
      });
    });
  });
}

async function buildGitDiffResponse(
  sessionId: string,
  mode: "unstaged" | "staged" | "working-tree",
  projectPath: string | null,
): Promise<SessionDiffResponse> {
  if (!projectPath) {
    return {
      sessionId,
      mode,
      projectPath,
      turnId: null,
      files: [],
      unavailableReason: "Session project path is unavailable.",
    };
  }

  const sharedArgs = ["--no-color", "--find-renames"];
  const comparisonArgs =
    mode === "staged"
      ? ["diff", "--cached"]
      : mode === "working-tree"
        ? ["diff", "HEAD"]
        : ["diff"];
  const nameStatusArgs = [...comparisonArgs, "--name-status", ...sharedArgs];
  const patchArgs = [...comparisonArgs, "--patch", ...sharedArgs];

  let [nameStatusResult, patchResult] = await Promise.all([
    runGitCommand(projectPath, nameStatusArgs),
    runGitCommand(projectPath, patchArgs),
  ]);

  // A repository without a commit has no HEAD to compare against yet. Combine
  // its index and worktree diffs instead so the Git page still opens usefully.
  if (
    mode === "working-tree" &&
    (nameStatusResult.exitCode !== 0 || patchResult.exitCode !== 0)
  ) {
    const [stagedNames, unstagedNames, stagedPatch, unstagedPatch] =
      await Promise.all([
        runGitCommand(projectPath, [
          "diff",
          "--cached",
          "--name-status",
          ...sharedArgs,
        ]),
        runGitCommand(projectPath, ["diff", "--name-status", ...sharedArgs]),
        runGitCommand(projectPath, [
          "diff",
          "--cached",
          "--patch",
          ...sharedArgs,
        ]),
        runGitCommand(projectPath, ["diff", "--patch", ...sharedArgs]),
      ]);
    nameStatusResult = {
      exitCode:
        stagedNames.exitCode === 0 && unstagedNames.exitCode === 0 ? 0 : 1,
      stdout: `${stagedNames.stdout}${unstagedNames.stdout}`,
      stderr: `${stagedNames.stderr}\n${unstagedNames.stderr}`,
      timedOut: stagedNames.timedOut || unstagedNames.timedOut,
    };
    patchResult = {
      exitCode:
        stagedPatch.exitCode === 0 && unstagedPatch.exitCode === 0 ? 0 : 1,
      stdout: `${stagedPatch.stdout}${unstagedPatch.stdout}`,
      stderr: `${stagedPatch.stderr}\n${unstagedPatch.stderr}`,
      timedOut: stagedPatch.timedOut || unstagedPatch.timedOut,
    };
  }

  if (nameStatusResult.timedOut || patchResult.timedOut) {
    return {
      sessionId,
      mode,
      projectPath,
      turnId: null,
      files: [],
      unavailableReason: "Timed out while reading git diff.",
    };
  }

  if (nameStatusResult.exitCode !== 0 || patchResult.exitCode !== 0) {
    const fallback = "Git diff is unavailable for this project.";
    const message = firstLineOrFallback(
      `${nameStatusResult.stderr}\n${patchResult.stderr}`,
      fallback,
    );
    return {
      sessionId,
      mode,
      projectPath,
      turnId: null,
      files: [],
      unavailableReason: message,
    };
  }

  const statusByPath = parseGitNameStatus(nameStatusResult.stdout);
  const diffByPath = splitGitDiffByFile(patchResult.stdout);

  if (mode === "working-tree") {
    const untracked = await runGitCommand(projectPath, [
      "ls-files",
      "--others",
      "--exclude-standard",
      "-z",
      "--",
    ]);
    if (untracked.timedOut || untracked.exitCode !== 0) {
      return {
        sessionId,
        mode,
        projectPath,
        turnId: null,
        files: [],
        unavailableReason: firstLineOrFallback(
          untracked.stderr,
          "Could not read untracked Git files.",
        ),
      };
    }

    const paths = untracked.stdout.split("\0").filter(Boolean);
    let nextPathIndex = 0;
    let untrackedTimedOut = false;
    const readUntrackedBatch = async () => {
      while (nextPathIndex < paths.length) {
        const path = paths[nextPathIndex++];
        if (!path) continue;
        const result = await runGitCommand(projectPath, [
          "diff",
          "--no-index",
          "--no-color",
          "--",
          "/dev/null",
          path,
        ]);
        if (result.timedOut) {
          untrackedTimedOut = true;
          continue;
        }
        // git diff --no-index returns 1 when the files differ, which is the
        // normal result for an untracked file.
        if (result.exitCode === 0 || result.exitCode === 1) {
          statusByPath.set(path, "A");
          diffByPath.set(path, result.stdout.trimEnd());
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(paths.length, 8) }, readUntrackedBatch),
    );
    if (untrackedTimedOut) {
      return {
        sessionId,
        mode,
        projectPath,
        turnId: null,
        files: [],
        unavailableReason: "Timed out while reading untracked Git files.",
      };
    }
  }
  const paths = new Set<string>([...statusByPath.keys(), ...diffByPath.keys()]);

  const files = [...paths]
    .map((path) => {
      const diff = diffByPath.get(path) ?? "";
      const status = statusByPath.get(path) ?? inferStatusFromDiff(diff);
      return {
        path,
        status,
        diff,
      };
    })
    .sort((left, right) => left.path.localeCompare(right.path));

  return {
    sessionId,
    mode,
    projectPath,
    turnId: null,
    files,
    unavailableReason: null,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function asTrimmedString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const normalized = value.trim();
  return normalized.length > 0 ? normalized : null;
}

function getFilePathFromToolInput(
  input: Record<string, unknown>,
): string | null {
  return (
    asTrimmedString(input.file_path) ?? asTrimmedString(input.path) ?? null
  );
}

function mergeSessionDiffFile(
  byPath: Map<string, { status: string; diff: string }>,
  path: string,
  status: string,
  diff: string,
): void {
  const normalizedPath = path.trim();
  if (!normalizedPath) {
    return;
  }

  const normalizedStatus = status.trim() || "M";
  const normalizedDiff = diff.trimEnd();
  const existing = byPath.get(normalizedPath);

  if (!existing) {
    byPath.set(normalizedPath, {
      status: normalizedStatus,
      diff: normalizedDiff,
    });
    return;
  }

  if (normalizedDiff && normalizedDiff !== existing.diff) {
    existing.diff = existing.diff
      ? `${existing.diff}\n\n${normalizedDiff}`
      : normalizedDiff;
  }

  if (existing.status === "M" && normalizedStatus !== "M") {
    existing.status = normalizedStatus;
  }
}

function createWritePseudoDiff(path: string, content: string): string {
  const normalizedPath = path.trim();
  if (!normalizedPath) {
    return "";
  }

  const normalizedContent = content.replace(/\r\n/g, "\n");
  const lines = normalizedContent.split("\n");
  const lineCount = lines.length;
  const header = [
    `diff --git a/${normalizedPath} b/${normalizedPath}`,
    `--- a/${normalizedPath}`,
    `+++ b/${normalizedPath}`,
    `@@ -1,${lineCount} +1,${lineCount} @@`,
  ];

  return `${header.join("\n")}\n${lines.map((line) => `+${line}`).join("\n")}`;
}

function parseApplyPatchInput(
  patchText: string,
): Array<{ path: string; status: string; diff: string }> {
  const lines = patchText.replace(/\r\n/g, "\n").split("\n");
  const resultByPath = new Map<string, { status: string; diff: string }>();

  let currentPath: string | null = null;
  let currentStatus = "M";
  let currentLines: string[] = [];

  const flushCurrent = () => {
    if (!currentPath) {
      currentLines = [];
      return;
    }

    const chunk = currentLines.join("\n").trimEnd();
    mergeSessionDiffFile(resultByPath, currentPath, currentStatus, chunk);
    currentPath = null;
    currentStatus = "M";
    currentLines = [];
  };

  for (const line of lines) {
    if (line.startsWith("*** Update File: ")) {
      flushCurrent();
      currentPath = line.slice("*** Update File: ".length).trim();
      currentStatus = "M";
      currentLines = [line];
      continue;
    }

    if (line.startsWith("*** Add File: ")) {
      flushCurrent();
      currentPath = line.slice("*** Add File: ".length).trim();
      currentStatus = "A";
      currentLines = [line];
      continue;
    }

    if (line.startsWith("*** Delete File: ")) {
      flushCurrent();
      currentPath = line.slice("*** Delete File: ".length).trim();
      currentStatus = "D";
      currentLines = [line];
      continue;
    }

    if (line.startsWith("*** End Patch")) {
      if (currentPath) {
        currentLines.push(line);
      }
      flushCurrent();
      continue;
    }

    if (currentPath) {
      currentLines.push(line);
    }
  }

  flushCurrent();

  return [...resultByPath.entries()].map(([path, entry]) => ({
    path,
    status: entry.status,
    diff: entry.diff,
  }));
}

function extractLastTurnFileChangesFromConversation(
  messages: ConversationMessage[],
): Array<{ path: string; status: string; diff: string }> {
  const parseMessageOffset = (message: ConversationMessage): number | null => {
    const value = message.uuid;
    if (typeof value !== "string") {
      return null;
    }

    const match = value.match(/^(\d+):/);
    if (!match) {
      return null;
    }

    const parsed = Number(match[1]);
    return Number.isFinite(parsed) ? parsed : null;
  };

  let lastUserOffset: number | null = null;
  for (const message of messages) {
    if (message?.type !== "user") {
      continue;
    }

    const offset = parseMessageOffset(message);
    if (offset === null) {
      continue;
    }

    if (lastUserOffset === null || offset > lastUserOffset) {
      lastUserOffset = offset;
    }
  }

  if (lastUserOffset === null) {
    return [];
  }

  const fileChanges = new Map<string, { status: string; diff: string }>();

  for (const message of messages) {
    if (message?.type !== "assistant") {
      continue;
    }

    const messageOffset = parseMessageOffset(message);
    if (messageOffset === null || messageOffset <= lastUserOffset) {
      continue;
    }

    const content = message.message?.content;
    if (!Array.isArray(content)) {
      continue;
    }

    for (const blockValue of content) {
      const block = asRecord(blockValue);
      if (!block || block.type !== "tool_use") {
        continue;
      }

      const toolName = (asTrimmedString(block.name) ?? "").toLowerCase();
      const toolInput = asRecord(block.input);
      if (!toolInput) {
        continue;
      }

      const filePath = getFilePathFromToolInput(toolInput);

      if (
        (toolName === "edit" || toolName.endsWith("_edit")) &&
        filePath &&
        typeof toolInput.old_string === "string" &&
        typeof toolInput.new_string === "string"
      ) {
        const diff = createTwoFilesPatch(
          `a/${filePath}`,
          `b/${filePath}`,
          toolInput.old_string,
          toolInput.new_string,
          "",
          "",
          { context: 3 },
        );
        mergeSessionDiffFile(fileChanges, filePath, "M", diff);
        continue;
      }

      if (
        (toolName === "write" || toolName.endsWith("_write")) &&
        filePath &&
        typeof toolInput.content === "string"
      ) {
        const diff = createWritePseudoDiff(filePath, toolInput.content);
        mergeSessionDiffFile(fileChanges, filePath, "M", diff);
        continue;
      }

      if (toolName === "multi_edit" && filePath) {
        const edits = Array.isArray(toolInput.edits) ? toolInput.edits : [];
        const chunks: string[] = [];

        for (const editValue of edits) {
          const edit = asRecord(editValue);
          if (!edit) {
            continue;
          }

          const oldString =
            typeof edit.old_string === "string" ? edit.old_string : null;
          const newString =
            typeof edit.new_string === "string" ? edit.new_string : null;
          if (oldString === null || newString === null) {
            continue;
          }

          chunks.push(
            createTwoFilesPatch(
              `a/${filePath}`,
              `b/${filePath}`,
              oldString,
              newString,
              "",
              "",
              { context: 3 },
            ),
          );
        }

        if (chunks.length > 0) {
          mergeSessionDiffFile(fileChanges, filePath, "M", chunks.join("\n"));
          continue;
        }
      }

      if (toolName === "apply_patch") {
        const patchText =
          asTrimmedString(toolInput.patch) ??
          asTrimmedString(toolInput.input) ??
          asTrimmedString(toolInput.raw);
        if (!patchText) {
          continue;
        }

        const parsedPatches = parseApplyPatchInput(patchText);
        for (const patch of parsedPatches) {
          mergeSessionDiffFile(
            fileChanges,
            patch.path,
            patch.status,
            patch.diff,
          );
        }
      }
    }
  }

  return [...fileChanges.entries()]
    .map(([path, entry]) => ({
      path,
      status: entry.status,
      diff: entry.diff,
    }))
    .sort((left, right) => left.path.localeCompare(right.path));
}

async function buildLastTurnDiffResponse(
  sessionId: string,
  projectPath: string | null,
): Promise<SessionDiffResponse> {
  const external = await resolveExternalSessionConversation(sessionId);
  const messages = external ?? (await getConversation(sessionId));
  const conversationFiles =
    extractLastTurnFileChangesFromConversation(messages);
  // An agent's session: its transcript is all there is (no Codex thread).
  if (conversationFiles.length > 0 || external) {
    return {
      sessionId,
      mode: "last-turn",
      projectPath,
      turnId: null,
      files: conversationFiles,
      unavailableReason: null,
    };
  }

  try {
    const turnDiff = await getCodexAppServerClient().getLastTurnDiff(sessionId);
    return {
      sessionId,
      mode: "last-turn",
      projectPath,
      turnId: turnDiff.turnId,
      files: turnDiff.files
        .map((entry) => ({
          path: entry.path,
          status: entry.kind,
          diff: entry.diff,
        }))
        .sort((left, right) => left.path.localeCompare(right.path)),
      unavailableReason: null,
    };
  } catch {
    return {
      sessionId,
      mode: "last-turn",
      projectPath,
      turnId: null,
      files: [],
      unavailableReason: null,
    };
  }
}

export interface ServerOptions {
  port: number;
  appVersion?: string;
  codexDir?: string;
  /** What selected `codexDir`, shown in Settings. */
  codexDirSource?: CodexDeckMainHomeSource;
  /** Main home's shared preferences when serving an additional-home runtime. */
  conversationHoverCodexHome?: string;
  hostname?: string;
  runtimeEntryPath?: string;
  warmAppServer?: boolean;
  additionalCodexHomes?: ResolvedCodexHome[];
  dev?: boolean;
  open?: boolean;
  remoteServerUrl?: string;
  remoteUsername?: string;
  remotePassword?: string;
  remoteSetupToken?: string;
  remoteMachineId?: string;
  remotePinnedRealmId?: string;
  remotePinnedOpaqueServerPublicKey?: string;
  remoteProxyAccessToken?: string;
  daemonUpdater?: DaemonUpdater;
}

interface SessionSkillsChangedEvent {
  sessionId: string;
  path: string;
  enabled: boolean;
  effectiveEnabled: boolean;
  timestampMs: number;
}

interface SessionDeltaEvent {
  version: number;
  changedSessionIds: string[];
  removedSessionIds: string[];
  skillsChangedSessionIds: string[];
  forceFullSnapshot: boolean;
  codexAppServerEvents: CodexAppServerEvent[];
}

const STARTUP_CONFIG_KEYS = ["port", "dir", "dev", "open"] as const;
const REMOTE_CONFIG_KEYS = [
  ["serverUrl", "remote.server_url"],
  ["username", "remote.username"],
  ["password", "remote.password"],
  ["setupToken", "remote.setup_token"],
  ["machineId", "remote.machine_id"],
  ["pinnedRealmId", "remote.pinned_realm_id"],
  ["pinnedOpaqueServerKey", "remote.pinned_opaque_server_key"],
] as const;

/** Every runtime reads these on each translation: no restart. */
const TRANSLATION_CONFIG_KEYS = [
  ["translationBackend", "translation_backend"],
  ["translationCommand", "translation_command"],
  ["translationProvider", "translation_provider"],
  ["translationPrompt", "translation_prompt"],
] as const;
const isTranslationConfigKey = (key: string) =>
  TRANSLATION_CONFIG_KEYS.some(([, name]) => name === key);

function getChangedConfigKeys(
  previous: CodexDeckConfig,
  next: CodexDeckConfig,
): string[] {
  const changed: string[] = [];
  for (const key of STARTUP_CONFIG_KEYS) {
    if (previous[key] !== next[key]) {
      changed.push(key);
    }
  }
  for (const [property, key] of TRANSLATION_CONFIG_KEYS) {
    if (previous[property] !== next[property]) {
      changed.push(key);
    }
  }
  if (!equalCodexProxyConfig(previous.proxy, next.proxy)) {
    changed.push("proxy");
  }
  if (
    JSON.stringify(previous.conversationHover ?? {}) !==
    JSON.stringify(next.conversationHover ?? {})
  ) {
    changed.push("conversation_hover");
  }
  if (
    JSON.stringify(previous.codexHomes ?? {}) !==
    JSON.stringify(next.codexHomes ?? {})
  ) {
    changed.push("codex_homes");
  }
  for (const [property, configKey] of REMOTE_CONFIG_KEYS) {
    if (previous.remote?.[property] !== next.remote?.[property]) {
      changed.push(configKey);
    }
  }
  return changed;
}

/** Whether two paths name one directory (Codex reports resolved paths, such as /private/var for /var). */
async function sameDirectory(a: string, b: string): Promise<boolean> {
  if (a === b) return true;
  const [left, right] = await Promise.all(
    [a, b].map((path) => realpath(path).catch(() => path)),
  );
  return left === right;
}

export function createServer(options: ServerOptions) {
  const {
    port,
    appVersion = "0.0.0",
    codexDir,
    hostname = "0.0.0.0",
    runtimeEntryPath,
    additionalCodexHomes = [],
    dev = false,
    open: shouldOpen = true,
    remoteServerUrl,
    remoteUsername,
    remotePassword,
    remoteSetupToken,
    remoteMachineId,
    remotePinnedRealmId,
    remotePinnedOpaqueServerPublicKey,
    remoteProxyAccessToken,
    daemonUpdater: configuredDaemonUpdater,
  } = options;

  initStorage(codexDir);
  // Proxies are read from the config files on each use, so an edit applies
  // without restarting Codex Deck. Main settings' `[proxy]` is the main
  // home's proxy and the one chat providers and agent homes use by default;
  // a home runtime layers its own file's `[proxy]` over it.
  const mainCodexHome = options.conversationHoverCodexHome ?? getCodexDir();
  const readMainProxy = (): CodexDeckProxyConfig | undefined =>
    readCodexHomeProxy(mainCodexHome);
  const readProxy = (): CodexDeckProxyConfig | undefined =>
    options.conversationHoverCodexHome
      ? readCodexHomeProxy(mainCodexHome, getCodexDir())
      : readMainProxy();
  const mainProxyListeners = new Set<() => void>();
  configureCodexAppServerClient({ codexHome: getCodexDir(), proxy: readProxy });
  initWatcher(getCodexDir());

  const readMainRunnerLockOrigin = (): string | undefined => {
    try {
      const parsed = JSON.parse(
        readFileSync(join(mainCodexHome, "codex-deck", "runner.lock"), "utf8"),
      ) as { port?: unknown };
      if (
        typeof parsed?.port === "number" &&
        Number.isInteger(parsed.port) &&
        parsed.port > 0 &&
        parsed.port <= 65535
      ) {
        return `http://127.0.0.1:${parsed.port}`;
      }
    } catch {
      // Lock file missing or unreadable.
    }
    return undefined;
  };
  let boundPort = port;
  const getLocalOrigin = () =>
    boundPort > 0
      ? `http://127.0.0.1:${boundPort}`
      : readMainRunnerLockOrigin();
  const allCodexHomes: ResolvedCodexHome[] = [
    {
      id: MAIN_CODEX_HOME_ID,
      label: "Main",
      path: getCodexDir(),
      isMain: true,
      available: true,
      unavailableReason: null,
    },
    ...additionalCodexHomes,
  ];
  const homeRuntimeManager = runtimeEntryPath
    ? new CodexHomeRuntimeManager(
        additionalCodexHomes,
        runtimeEntryPath,
        getCodexDir(),
        { getParentPort: () => boundPort },
      )
    : null;
  // Read from the config files on each use, so edits apply without
  // restarting anything. A home runtime layers its own file's translation_*
  // keys over the main config.
  const getTranslationSettings = () => {
    const mainConfig = loadCodexDeckConfig(mainCodexHome).config;
    return resolveTranslationSettings(
      mainConfig,
      mainCodexHome === getCodexDir()
        ? {}
        : loadCodexDeckHomeConfig(getCodexDir()),
    );
  };
  const daemonUpdater =
    configuredDaemonUpdater ??
    new DaemonUpdater(createDaemonUpdaterOptionsFromEnvironment(appVersion));

  const app = new Hono();
  const internalRemoteProxyAccessToken = remoteServerUrl
    ? remoteProxyAccessToken?.trim() || randomUUID()
    : null;
  const workflowRouteUnavailable = (headers: Headers): boolean => {
    if (!remoteServerUrl) {
      return false;
    }
    return (
      headers.get(INTERNAL_REMOTE_PROXY_ACCESS_HEADER) !==
      internalRemoteProxyAccessToken
    );
  };

  const devWebPort = Number(process.env.CODEX_DECK_DEV_WEB_PORT || 12000);
  if (dev) {
    app.use(
      "*",
      cors({
        origin: ["http://localhost:" + devWebPort],
        allowMethods: ["GET", "POST", "DELETE", "OPTIONS"],
        allowHeaders: ["Content-Type"],
      }),
    );
  }

  // Only Codex Deck itself and the Codex Deck Browser extension's side panel
  // may frame these pages; other sites cannot embed (and clickjack) them.
  const frameAncestors = ["'self'", ...allowedExtensionOrigins()].join(" ");
  app.use("*", async (c, next) => {
    await next();
    if (!c.res.headers.has("Content-Security-Policy"))
      c.header("Content-Security-Policy", `frame-ancestors ${frameAncestors}`);
    // Buffering a live stream at a reverse proxy delays even the heartbeat.
    if (c.res.headers.get("Content-Type")?.startsWith("text/event-stream"))
      c.header("X-Accel-Buffering", "no");
  });

  const llm = registerLlmRoutes(
    app,
    mainCodexHome,
    (listener) => hoverSettingsRoutes.subscribe(listener),
    readMainProxy,
  );
  // The Agents built-in's agents and homes, while it runs in the main home
  // (a disabled plugin offers none).
  const agentsService = () =>
    pluginHost.services.resolve(AGENTS_PLUGIN_ID, {
      kind: "plugin",
      pluginId: "codex-deck.host",
    }) as (AgentsServerService & CoreAgentSessions) | undefined;
  // An agent session's key (`<agent home>/<session>`) resolves to its project
  // folder, so the Files and Git panes serve agent sessions too.
  const removeAgentSessionResolver = addSessionProjectResolver(
    async (sessionId) =>
      sessionId.includes("/")
        ? agentsService()?.sessionCwd(sessionId)
        : undefined,
  );
  const removeAgentConversationResolver = addSessionConversationResolver(
    async (sessionId) =>
      sessionId.includes("/")
        ? agentsService()?.sessionMessages(sessionId)
        : undefined,
  );
  const removeAgentMediaResolver = addSessionMediaResolver(
    async (sessionId, sequence, hash) =>
      sessionId.includes("/")
        ? agentsService()?.sessionMedia(sessionId, sequence, hash)
        : undefined,
  );
  const agentOrigins = async (): Promise<CodexHomeDescriptor[]> => {
    const service = agentsService();
    if (!service) return [];
    try {
      return await service.origins();
    } catch {
      return [];
    }
  };
  const listOrigins = async () => [
    ...allCodexHomes.map(toCodexHomeDescriptor),
    ...(await llm.providers()),
    ...(await agentOrigins()),
  ];
  app.get("/api/codex-homes", async (c) =>
    c.json({
      homes: await listOrigins(),
      mainHomeId: MAIN_CODEX_HOME_ID,
      agents: !!agentsService(),
    }),
  );

  // One in-process plugin host per Codex home this process serves. A forked
  // home runtime reads the catalog of its main home to know its own id.
  const pluginCodexHomes = (): ResolvedCodexHome[] =>
    options.conversationHoverCodexHome
      ? buildCodexHomeRegistry({
          mainCodexHome: options.conversationHoverCodexHome,
          mainConfig: loadCodexDeckConfig(options.conversationHoverCodexHome)
            .config,
        })
      : allCodexHomes;
  const pluginServerDefinitions = builtinServerDefinitions({
    appVersion,
    agentsDir: join(mainCodexHome, "codex-deck", "agents"),
    agentManualAction: (key, kind) => pluginIngest.manualAction(key, kind),
    mainProxy: {
      read: readMainProxy,
      subscribe: (listener) => {
        mainProxyListeners.add(listener);
        return () => mainProxyListeners.delete(listener);
      },
    },
    subscribe: () => ensureAppServerEventSourceSubscribed(),
    getTranslationSettings,
    // Chat providers live in the main home, so every home's runtime can use them.
    translateWithProvider: (input) => llm.translate(input),
    deckUrl: () => getLocalOrigin() ?? null,
    bindHost: () => hostname,
    // An office agent whose CODEX_HOME is one of these runs through that
    // home's process (`?codexHome=<id>`); chat-provider homes run no Codex.
    codexHomes: () =>
      pluginCodexHomes()
        .filter((home) => home.kind !== "llm" && home.available)
        .map((home) => ({ id: home.id, label: home.label, path: home.path })),
    // Agent homes, which may keep the sessions of the office's other agents.
    agentHomes: async () => (await agentsService()?.homes()) ?? [],
    // SpriteCubby's office drives Codex sessions through this Codex Deck, the
    // same way the Codex pane does (create-server owns the app-server).
    codexDrive: {
      createThread: (input) => getCodexAppServerClient().createThread(input),
      sendMessage: (input) =>
        getCodexAppServerClient().sendMessage({
          ...input,
          inheritModelSettings: !input.model && !input.effort,
        }),
      interruptThread: (threadId) =>
        getCodexAppServerClient().interruptThread(threadId),
      threadState: (threadId) =>
        getCodexAppServerClient().getThreadState(threadId, null),
      sessionExists: async (threadId) => (await sessionExists(threadId)).exists,
      wakeConversation: (threadId) => {
        for (const listener of conversationWakeListeners) listener(threadId);
      },
      manualAction: (threadId, kind) =>
        pluginIngest.manualAction(threadId, kind),
      subscribe: () => ensureAppServerEventSourceSubscribed(),
    },
    // Which sessions this home's app-server holds, for the Session process
    // built-in; Start and Stop act on one session at a time.
    sessionProcesses: {
      list: async () =>
        (await getCodexAppServerClient().listHeldThreads?.()) ?? [],
      snapshot: () => getCodexAppServerClient().heldThreadSnapshot?.() ?? [],
      start: async (threadId) => {
        const client = getCodexAppServerClient();
        if (!client.holdThread)
          throw new PluginError(
            "service-unavailable",
            "This Codex Deck cannot start sessions.",
          );
        await client.holdThread(threadId);
      },
      stop: async (threadId) => {
        const client = getCodexAppServerClient();
        if (!client.releaseThread)
          throw new PluginError(
            "service-unavailable",
            "This Codex Deck cannot stop sessions.",
          );
        await client.releaseThread(threadId);
      },
      onChange: (listener) =>
        getCodexAppServerClient().onHeldThreadsChanged?.(listener) ??
        (() => {}),
    },
    panes: {
      resolveSessionProjectPath,
      resolveWorkflowProjectPath,
      workflowRouteUnavailable,
      emitAppServerEvent: (event) => emitAppServerEvent(event),
      onAppServerEvent: (listener) => {
        appServerEventListeners.add(listener);
        return () => {
          appServerEventListeners.delete(listener);
        };
      },
      publish: (name, payload, publishOptions) => {
        pluginHost.bus.publish(name, payload, {
          threadId: publishOptions?.threadId ?? null,
          client: false,
        });
      },
    },
  });
  // Chat storage answers HTTP errors; plugins get plugin errors.
  const chatCall = async <T>(read: () => Promise<T>): Promise<T> => {
    try {
      return await read();
    } catch (error) {
      if (error instanceof HTTPException)
        throw new PluginError(
          error.status === 404
            ? "not-found"
            : error.status === 409
              ? "conflict"
              : "invalid-input",
          error.message,
        );
      throw error;
    }
  };
  // Agent homes and chat providers are bridged in the main home's process,
  // which runs the agents and serves the browser's chat providers.
  const mainBridge: Partial<CoreBridgeDeps> = options.conversationHoverCodexHome
    ? {}
    : {
        origins: async () => [
          ...(await llm.providers()).map((home) => ({
            id: home.id,
            kind: "chat" as const,
            label: home.label,
          })),
          ...(await agentOrigins()).map((home) => ({
            id: home.id,
            kind: "agent" as const,
            label: home.label,
          })),
        ],
        agent: {
          sessions: async (agentId) =>
            ((await agentsService()?.knownSessions(agentId)) ?? []).map(
              (session) => {
                const updatedAt = session.updatedAt
                  ? Date.parse(session.updatedAt)
                  : NaN;
                return {
                  session: session.key,
                  home: `agent:${agentId}`,
                  kind: "agent" as const,
                  title: session.title ?? "",
                  cwd: session.cwd,
                  updatedAt: Number.isFinite(updatedAt) ? updatedAt : null,
                };
              },
            ),
          messages: async (key) => agentsService()?.sessionMessages(key),
          state: async (key) => agentsService()?.sessionState(key),
        },
        chat: {
          conversations: (providerId) => chatCall(() => llm.list(providerId)),
          read: (providerId, conversationId) =>
            chatCall(() => llm.read(providerId, conversationId)),
          onTurnEnded: (listener) => llm.onTurnEnded(listener),
        },
      };
  const requireAgents = () => {
    const service = agentsService();
    if (!service)
      throw new PluginError(
        "service-unavailable",
        "Enable the Agents plugin to use this home.",
      );
    return service;
  };
  // The regular new-session route and interactive assistants both create
  // owned worktrees through the selected home's app-server.
  const createCheckoutThread = async (
    input: CreateCodexThreadRequest & {
      checkout: NonNullable<CreateCodexThreadRequest["checkout"]>;
    },
  ) => {
    const client = getCodexAppServerClient();
    if (!client.createWorkspaceThread)
      throw new PluginError(
        "service-unavailable",
        "Checkout selection is unavailable on this server.",
      );
    ensureAppServerEventSourceSubscribed();
    const created = await client.createWorkspaceThread(input);
    if (input.checkout.mode === "worktree") clearGitWorktreeParentCache();
    return created;
  };
  const coreDeps: CoreDeps<ResolvedCodexHome> = {
    agentSessions: options.conversationHoverCodexHome
      ? undefined
      : {
          readPluginSession: (key) => requireAgents().readPluginSession(key),
          submitPluginMessage: (key, text, expectedTurnId) =>
            requireAgents().submitPluginMessage(key, text, expectedTurnId),
        },
    ai: {
      codex: {
        create: async (cwd, { permissionKey, checkout }) => {
          const client = getCodexAppServerClient();
          // Validate the profile before making any changes to the project.
          const option = permissionKey
            ? (await client.previewPermissions?.(cwd))?.options.find(
                (entry) => entry.key === permissionKey,
              )
            : undefined;
          if (
            permissionKey &&
            (!option || option.disabledReason || !client.applyPermissions)
          )
            throw new PluginError(
              "invalid-input",
              option?.disabledReason ||
                "The selected permission profile is unavailable.",
            );
          let session: string;
          if (checkout) {
            const created = await createCheckoutThread({ cwd, checkout });
            session = created.threadId;
            cwd = created.cwd || cwd;
          } else {
            session = await client.createThread({ cwd });
          }
          if (option) {
            try {
              await client.applyPermissions!(session, {
                profileId: option.profileId,
                approvalPolicy: option.approvalPolicy,
                approvalsReviewer: option.approvalsReviewer,
              });
            } catch (error) {
              return {
                session,
                cwd,
                setupError:
                  "Could not apply permissions. " + toErrorMessage(error),
              };
            }
          }
          return { session, cwd };
        },
        send: async (threadId, text, preset, composer) => {
          const effort = parseOptionalEffort(composer?.effort);
          const serviceTier = parseOptionalServiceTier(composer?.serviceTier);
          const collaborationMode = parseOptionalCollaborationMode(
            composer?.collaborationMode,
          );
          if (
            (composer?.effort !== undefined && effort === undefined) ||
            (composer?.serviceTier !== undefined &&
              serviceTier === undefined) ||
            (composer?.collaborationMode !== undefined &&
              collaborationMode === undefined)
          )
            throw new PluginError(
              "invalid-input",
              "Invalid Codex composer settings.",
            );
          const attachments = composer?.attachments ?? [];
          ensureAppServerEventSourceSubscribed();
          pluginIngest.manualAction(threadId, "messages");
          const result = await getCodexAppServerClient().sendMessage({
            threadId,
            ...(attachments.length
              ? {
                  input: [
                    ...(text ? [{ type: "text" as const, text }] : []),
                    ...attachments.map((url) =>
                      /^data:audio\//i.test(url)
                        ? { type: "audio" as const, url }
                        : { type: "image" as const, url },
                    ),
                  ],
                }
              : { text }),
            ...(composer?.model && { model: composer.model }),
            ...(effort !== undefined && { effort }),
            ...(serviceTier !== undefined && { serviceTier }),
            ...(collaborationMode !== undefined && { collaborationMode }),
            inheritModelSettings: true,
            ...(preset
              ? { additionalContext: { "deck-assistant": preset } }
              : {}),
          });
          for (const listener of conversationWakeListeners) listener(threadId);
          return result;
        },
      },
      agent: {
        homes: async () =>
          (await agentOrigins()).map(
            ({ id, label, available, unavailableReason }) => ({
              id,
              kind: "agent",
              label,
              available,
              unavailableReason: unavailableReason ?? null,
            }),
          ),
        create: async (agentId, cwd, { checkout, agentSelection }) => {
          const agents = requireAgents();
          const view = await agents.newSession({ agentId, cwd, checkout });
          if ("needsSignIn" in view)
            throw new PluginError("not-permitted", view.error);
          if (checkout?.mode === "worktree") clearGitWorktreeParentCache();
          const created = { session: view.key, cwd: view.cwd };
          if (!agentSelection) return created;
          try {
            const { key } = view;
            await applyDraftSelection(view, agentSelection, (method, params) =>
              method === "setModel"
                ? agents.setModel({ key, modelId: params.modelId })
                : agents.setConfigOption({
                    key,
                    configId: params.configId,
                    value: params.value,
                  }),
            );
          } catch (error) {
            return { ...created, setupError: toErrorMessage(error) };
          }
          return created;
        },
        read: (key, cwd) => requireAgents().assistantHistory(key, cwd),
        send: (key, text, preset, images) =>
          requireAgents().promptAssistant(key, text, preset, images),
      },
      chat: {
        read: (id, conversation) => chatCall(() => llm.read(id, conversation)),
        send: (id, conversation, input, preset) =>
          chatCall(() => llm.send(id, conversation, input, preset)),
      },
    },
    readSession: (threadId) =>
      missingThreadAsNotFound(async () => {
        const client = getCodexAppServerClient();
        if (!client.readPluginSession)
          throw new PluginError(
            "service-unavailable",
            "Plugin session state is unavailable.",
          );
        return client.readPluginSession(threadId);
      }),
    listSessions: async () =>
      (await getSessions()).map((session) => ({
        threadId: session.id,
        title: session.display,
        cwd: session.project,
        createdAt: session.createdAt ?? null,
        updatedAt: session.timestamp,
      })),
    // Automatic submissions keep the thread's own model and effort.
    sendMessage: (threadId, text, validate) =>
      getCodexAppServerClient().sendMessage({
        threadId,
        text,
        beforeSubmit: validate,
        inheritModelSettings: true,
      }),
    compactThread: async (threadId, validate) => {
      const client = getCodexAppServerClient();
      if (!client.compactThread)
        throw new PluginError(
          "service-unavailable",
          "Thread compaction is unavailable.",
        );
      validate();
      await client.compactThread(threadId);
      // The compaction turn is identified later from history.
      return { turnId: null };
    },
    watchSession: async (threadId) => {
      ensureAppServerEventSourceSubscribed();
      await getCodexAppServerClient().watchPluginSession?.(threadId);
    },
    rolloutPath: async (threadId) =>
      getSessionSearchFileEntries().find(
        (entry) => entry.sessionId === threadId,
      )?.filePath ?? null,
    cli: { env: () => codexProxyEnvironment(readProxy()) },
    ...hostDeps(() => pluginHost),
    homes: pluginCodexHomes,
    codexClientForHome: (home, clientOptions) =>
      coreCodexClient(
        new CodexAppServerClient({
          cwd: home.path,
          readOnly: clientOptions?.readOnly !== false,
          env: { CODEX_HOME: home.path },
          proxy: () =>
            readCodexHomeProxy(
              mainCodexHome,
              home.isMain ? undefined : home.path,
            ),
        }),
      ),
    llm: {
      providers: () => llm.providers(),
      complete: (params, signal) => llm.completeForPlugin(params, signal),
    },
    codexFacade: () => coreCodexFacade(getCodexAppServerClient()),
    bridge: {
      codexMessages: (threadId) => getConversation(threadId),
      // A plugin reads agent and chat sessions only where it serves them.
      enabledFor: (pluginId, kind) => pluginHost.enabledFor(pluginId, kind),
      ...mainBridge,
    },
    sessionApi: {
      origin: () => getLocalOrigin() ?? null,
      request: async (path, init) => {
        if (typeof path !== "string" || !path.startsWith("/api/v1/")) {
          throw new PluginError(
            "invalid-input",
            "sessionApi.request path must start with /api/v1/.",
          );
        }
        const origin = getLocalOrigin() ?? "http://127.0.0.1";
        const url = new URL(path, origin);
        if (options.conversationHoverCodexHome) {
          let reqHome =
            url.searchParams.get("homeId")?.trim() ||
            url.searchParams.get("codexHome")?.trim() ||
            "";
          if (!reqHome && typeof init?.body === "string") {
            try {
              const parsed = JSON.parse(init.body) as { homeId?: unknown };
              if (typeof parsed?.homeId === "string" && parsed.homeId.trim()) {
                reqHome = parsed.homeId.trim();
              }
            } catch {
              // Non-JSON body
            }
          }
          let targetsMainOnlySession = false;
          const sessionPathMatch = /^\/api\/v1\/sessions\/([^/]+)/.exec(
            url.pathname,
          );
          if (sessionPathMatch) {
            try {
              const decodedId = decodeURIComponent(sessionPathMatch[1] ?? "");
              if (decodedId.includes("/") || decodedId.startsWith("llm:")) {
                targetsMainOnlySession = true;
              }
            } catch {
              // Malformed percent-encoding; let route handler reject it.
            }
          }
          if (
            url.pathname === "/api/v1/homes" ||
            targetsMainOnlySession ||
            (reqHome && reqHome !== pluginHost.home.id)
          ) {
            const mainOrigin = readMainRunnerLockOrigin();
            if (mainOrigin) {
              return fetch(new URL(path, mainOrigin), init);
            }
          }
        }
        return Promise.resolve(app.fetch(new Request(url, init)));
      },
    },
  };
  const pluginHost: PluginHost = new PluginHost({
    home: pluginHomeInfo(
      getCodexDir(),
      options.conversationHoverCodexHome ? pluginCodexHomes() : null,
    ),
    deckDir: join(getCodexDir(), "codex-deck"),
    // Plugins shared by every home live in the main home; only its processes
    // contest the global runner, so work done once for all homes runs there.
    global: {
      deckDir: globalPluginDeckDir(
        options.conversationHoverCodexHome ?? getCodexDir(),
      ),
      runnerLock: options.conversationHoverCodexHome ? false : { port },
    },
    builtins: [
      coreBuiltin(coreDeps),
      ...DECK_BUILTIN_PLUGINS.map((meta) => ({
        ...meta,
        definition: pluginServerDefinitions[meta.manifest.id] ?? null,
      })),
    ],
    runnerLock: { port },
    proxy: readProxy,
    safeMode: process.env.CODEXDECK_SAFE_MODE === "1",
  });
  const pluginFirstMessage = new FirstMessageJobs(pluginHost);
  const pluginIngest = createPluginIngest(pluginHost);
  // Turns run outside this daemon (the Codex CLI in a terminal) end only in
  // their rollouts; the session watcher feeds the appended bytes.
  const pluginRolloutTurnEnds = createRolloutTurnEnds(pluginIngest);

  const forwardCodexHomeRequest = async (
    c: Parameters<Parameters<typeof app.use>[1]>[0],
    next: () => Promise<void>,
    options: { docMode?: boolean } = {},
  ) => {
    const homeId = c.req.query("codexHome")?.trim();
    if (!homeId || homeId === MAIN_CODEX_HOME_ID) {
      await next();
      return;
    }
    const home = allCodexHomes.find(
      (candidate) => !candidate.isMain && candidate.id === homeId,
    );
    if (!home) {
      return c.json({ error: "Unknown Codex home" }, 404);
    }
    if (!home.available) {
      return c.json(
        { error: home.unavailableReason || "Codex home is unavailable" },
        409,
      );
    }
    if (!homeRuntimeManager) {
      return c.json({ error: "Additional Codex homes are unavailable" }, 503);
    }
    if (options.docMode) {
      const originUrl = new URL(resolveDocOrigin(c));
      const headers = new Headers(c.req.raw.headers);
      headers.set("x-forwarded-proto", originUrl.protocol.replace(/:$/, ""));
      headers.set("x-forwarded-host", originUrl.host);
      headers.delete("x-forwarded-port"); // Already resolved into the authority.
      headers.set("x-codex-deck-doc-home", homeId);
      const forwarded = new Request(c.req.raw, { headers });
      return homeRuntimeManager.fetch(homeId, forwarded);
    }
    return homeRuntimeManager.fetch(homeId, c.req.raw);
  };

  app.use("/doc", async (c, next) =>
    forwardCodexHomeRequest(c, next, { docMode: true }),
  );
  app.use("/doc/*", async (c, next) =>
    forwardCodexHomeRequest(c, next, { docMode: true }),
  );

  app.use("/api/*", async (c, next) => {
    if (
      c.req.path === HOME_ACTIVITY_PATH ||
      c.req.path === "/api/codex-deck/config" ||
      c.req.path.startsWith("/api/codex-deck/config/") ||
      c.req.path.startsWith("/api/codex-deck/hover-settings") ||
      c.req.path.startsWith("/api/codex-deck/update")
    ) {
      await next();
      return;
    }
    // Unified Session API (`/api/v1/*`): handle `/api/v1/homes`, Agent homes
    // (`agent:*`), Chat provider homes (`llm:*`), and main Codex home on the
    // main process, and forward secondary Codex homes via `homeRuntimeManager`
    // whether specified via `?homeId=`, `?codexHome=`, or JSON body `homeId`.
    if (c.req.path === "/api/v1/homes") {
      await next();
      return;
    }
    if (c.req.path.startsWith("/api/v1/")) {
      if (!homeRuntimeManager) {
        await next();
        return;
      }
      let targetHomeId =
        c.req.query("homeId")?.trim() || c.req.query("codexHome")?.trim() || "";
      if (
        !targetHomeId &&
        ["POST", "PATCH", "PUT", "DELETE"].includes(c.req.method) &&
        c.req.header("content-type")?.toLowerCase().includes("application/json")
      ) {
        const cloned = await c.req.raw
          .clone()
          .json()
          .catch(() => null);
        if (
          cloned &&
          typeof cloned === "object" &&
          !Array.isArray(cloned) &&
          typeof (cloned as { homeId?: unknown }).homeId === "string"
        ) {
          targetHomeId = (cloned as { homeId: string }).homeId.trim();
        }
      }
      if (
        !targetHomeId ||
        targetHomeId === MAIN_CODEX_HOME_ID ||
        targetHomeId.startsWith("agent:") ||
        targetHomeId.startsWith("llm:")
      ) {
        await next();
        return;
      }
      const secondaryCodexHome = allCodexHomes.find(
        (candidate) => !candidate.isMain && candidate.id === targetHomeId,
      );
      if (secondaryCodexHome) {
        if (!secondaryCodexHome.available) {
          return c.json(
            {
              error:
                secondaryCodexHome.unavailableReason ||
                "Codex home is unavailable",
              code: "service-unavailable",
            },
            409,
          );
        }
        return homeRuntimeManager.fetch(targetHomeId, c.req.raw);
      }
      // Bare agent id (e.g. `agy`) is resolved on the main process.
      const configuredAgents = await agentOrigins();
      if (configuredAgents.some((a) => a.agentId === targetHomeId)) {
        await next();
        return;
      }
      return c.json(
        { error: `Unknown home: ${targetHomeId}`, code: "not-found" },
        404,
      );
    }
    return forwardCodexHomeRequest(c, next);
  });
  // A manual mutation invalidates pending plugin automation on that session
  // (its revision changes) before the mutation runs, whichever browser sent it.
  app.use("/api/*", async (c, next) => {
    if (["GET", "HEAD", "OPTIONS"].includes(c.req.method)) return next();
    const match =
      /^\/api\/codex\/threads\/([^/]+)\/(messages|interrupt|archive|compact|revert|queue(?:\/.*)?|review|items)$/.exec(
        c.req.path,
      ) ??
      (c.req.method === "DELETE"
        ? /^\/api\/sessions\/([^/]+)$/.exec(c.req.path)
        : null);
    if (match)
      pluginIngest.manualAction(
        decodeURIComponent(match[1]),
        match[2] ?? "delete",
      );
    return next();
  });
  const sessionsRemovedListeners = new Set<
    (event: SessionsRemovedEvent) => void
  >();
  const skillsChangedListeners = new Set<
    (event: SessionSkillsChangedEvent) => void
  >();
  const appServerEventListeners = new Set<
    (event: CodexAppServerEvent) => void
  >();
  const conversationWakeListeners = new Set<(sessionId: string) => void>();
  let unsubscribeAppServerEventSource: (() => void) | null = null;
  const ensureAppServerEventSourceSubscribed = () => {
    if (unsubscribeAppServerEventSource) {
      return;
    }

    const appServerEventSource = getCodexAppServerClient();
    if (typeof appServerEventSource.subscribeAppServerEvents !== "function") {
      return;
    }

    unsubscribeAppServerEventSource =
      appServerEventSource.subscribeAppServerEvents(emitAppServerEvent);
  };
  const sessionsDeltaWaiters = new Set<() => void>();
  let sessionsDeltaVersion = 1;
  const sessionDeltaEvents: SessionDeltaEvent[] = [];

  const notifySessionDeltaWaiters = () => {
    for (const notify of sessionsDeltaWaiters) {
      notify();
    }
  };

  // Plugins see session list changes as session/added|updated|removed. One
  // refresh runs at a time and changes arriving meanwhile coalesce into the
  // next one. Nothing is published before `initialize` records the baseline.
  let pluginSessionsTracking = false;
  let pluginSessionsRefresh: Promise<void> = Promise.resolve();
  let pluginSessionsRefreshQueued = false;
  const refreshPluginSessions = (): Promise<void> => {
    if (!pluginSessionsTracking) return pluginSessionsRefresh;
    if (pluginSessionsRefreshQueued) return pluginSessionsRefresh;
    pluginSessionsRefreshQueued = true;
    pluginSessionsRefresh = pluginSessionsRefresh.then(async () => {
      pluginSessionsRefreshQueued = false;
      if (!pluginSessionsTracking) return;
      try {
        pluginIngest.sessionsListed(await getSessions());
      } catch (error) {
        console.error("Plugin session refresh failed:", error);
      }
    });
    return pluginSessionsRefresh;
  };

  const recordSessionDeltaEvent = (event: {
    changedSessionIds?: string[];
    removedSessionIds?: string[];
    skillsChangedSessionIds?: string[];
    forceFullSnapshot?: boolean;
    codexAppServerEvents?: CodexAppServerEvent[];
  }) => {
    const changedSessionIds = [
      ...new Set(
        (event.changedSessionIds ?? [])
          .map((value) => value.trim())
          .filter(Boolean),
      ),
    ];
    const removedSessionIds = [
      ...new Set(
        (event.removedSessionIds ?? [])
          .map((value) => value.trim())
          .filter(Boolean),
      ),
    ];
    const skillsChangedSessionIds = [
      ...new Set(
        (event.skillsChangedSessionIds ?? [])
          .map((value) => value.trim())
          .filter(Boolean),
      ),
    ];
    const forceFullSnapshot = Boolean(event.forceFullSnapshot);
    const codexAppServerEvents = event.codexAppServerEvents ?? [];

    if (
      !forceFullSnapshot &&
      changedSessionIds.length === 0 &&
      removedSessionIds.length === 0 &&
      skillsChangedSessionIds.length === 0 &&
      codexAppServerEvents.length === 0
    ) {
      return;
    }

    sessionsDeltaVersion += 1;
    sessionDeltaEvents.push({
      version: sessionsDeltaVersion,
      changedSessionIds,
      removedSessionIds,
      skillsChangedSessionIds,
      forceFullSnapshot,
      codexAppServerEvents,
    });
    if (sessionDeltaEvents.length > SESSION_DELTA_LOG_LIMIT) {
      sessionDeltaEvents.splice(
        0,
        sessionDeltaEvents.length - SESSION_DELTA_LOG_LIMIT,
      );
    }
    notifySessionDeltaWaiters();
    if (
      forceFullSnapshot ||
      changedSessionIds.length > 0 ||
      removedSessionIds.length > 0
    )
      void refreshPluginSessions();
  };

  const waitForSessionDeltaChange = (
    currentVersion: number,
    waitMs: number,
    signal: AbortSignal,
  ): Promise<boolean> => {
    if (waitMs <= 0 || sessionsDeltaVersion > currentVersion) {
      return Promise.resolve(sessionsDeltaVersion > currentVersion);
    }

    return new Promise((resolve) => {
      let settled = false;
      let timeout: NodeJS.Timeout | null = null;

      const cleanup = () => {
        if (timeout) {
          clearTimeout(timeout);
        }
        sessionsDeltaWaiters.delete(onDeltaChange);
        signal.removeEventListener("abort", onAbort);
      };

      const finish = (changed: boolean) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        resolve(changed);
      };

      const onDeltaChange = () => {
        finish(sessionsDeltaVersion > currentVersion);
      };

      const onAbort = () => {
        finish(false);
      };

      timeout = setTimeout(() => {
        finish(sessionsDeltaVersion > currentVersion);
      }, waitMs);

      sessionsDeltaWaiters.add(onDeltaChange);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  };

  const buildSessionsDeltaResponse = async (
    sinceVersion: number,
  ): Promise<SessionsDeltaResponse> => {
    const currentVersion = sessionsDeltaVersion;
    const normalizedSinceVersion =
      Number.isFinite(sinceVersion) && sinceVersion >= 0
        ? Math.floor(sinceVersion)
        : 0;
    const eventsStartVersion = sessionDeltaEvents[0]?.version ?? currentVersion;
    const bufferedCodexAppServerEvents = sessionDeltaEvents.flatMap(
      (event) => event.codexAppServerEvents,
    );

    if (
      normalizedSinceVersion <= 0 ||
      normalizedSinceVersion < eventsStartVersion - 1
    ) {
      return {
        version: currentVersion,
        isFullSnapshot: true,
        sessions: await getSessions(),
        updates: [],
        removedSessionIds: [],
        skillsChangedSessionIds: [],
        codexAppServerEvents: bufferedCodexAppServerEvents,
      };
    }

    const relevantEvents = sessionDeltaEvents.filter(
      (event) => event.version > normalizedSinceVersion,
    );
    if (relevantEvents.length === 0) {
      return {
        version: currentVersion,
        isFullSnapshot: false,
        sessions: [],
        updates: [],
        removedSessionIds: [],
        skillsChangedSessionIds: [],
        codexAppServerEvents: [],
      };
    }

    if (relevantEvents.some((event) => event.forceFullSnapshot)) {
      return {
        version: currentVersion,
        isFullSnapshot: true,
        sessions: await getSessions(),
        updates: [],
        removedSessionIds: [],
        skillsChangedSessionIds: [],
        codexAppServerEvents: bufferedCodexAppServerEvents,
      };
    }

    const changedSessionIds = new Set<string>();
    const removedSessionIds = new Set<string>();
    const skillsChangedSessionIds = new Set<string>();
    const codexAppServerEvents: CodexAppServerEvent[] = [];

    for (const event of relevantEvents) {
      for (const sessionId of event.changedSessionIds) {
        changedSessionIds.add(sessionId);
      }
      for (const sessionId of event.removedSessionIds) {
        removedSessionIds.add(sessionId);
      }
      for (const sessionId of event.skillsChangedSessionIds) {
        skillsChangedSessionIds.add(sessionId);
      }
      codexAppServerEvents.push(...event.codexAppServerEvents);
    }

    const sessions = await getSessions();
    const sessionById = new Map(
      sessions.map((session) => [session.id, session]),
    );
    const updates = [...changedSessionIds]
      .map((sessionId) => sessionById.get(sessionId))
      .filter((session): session is NonNullable<typeof session> =>
        Boolean(session),
      );
    const finalRemovedSessionIds = [...removedSessionIds].filter(
      (sessionId) => !sessionById.has(sessionId),
    );

    return {
      version: currentVersion,
      isFullSnapshot: false,
      sessions: [],
      updates,
      removedSessionIds: finalRemovedSessionIds,
      skillsChangedSessionIds: [...skillsChangedSessionIds],
      codexAppServerEvents,
    };
  };

  const emitSessionsRemoved = (event: SessionsRemovedEvent) => {
    recordSessionDeltaEvent({
      removedSessionIds: event.sessionIds,
    });
    for (const listener of sessionsRemovedListeners) {
      listener(event);
    }
  };

  const emitSkillsChanged = (event: SessionSkillsChangedEvent) => {
    recordSessionDeltaEvent({
      skillsChangedSessionIds: [event.sessionId],
    });
    for (const listener of skillsChangedListeners) {
      listener(event);
    }
  };

  const conversationEventQueues = new Map<string, Promise<void>>();
  const homeActivity = registerHomeActivity(app, {
    host: pluginHost,
    runtimes: homeRuntimeManager,
    agents: agentsService,
    chat: llm,
  });
  const emitAppServerEvent = (event: CodexAppServerEvent) => {
    try {
      pluginIngest.appServerEvent(event);
    } catch (error) {
      console.error("Plugin event ingest failed:", error);
    }
    if (
      event.type === "workspace_files_changed" ||
      event.type === "native_state_changed" ||
      event.type === "background_terminals_changed" ||
      event.type === "hook_run" ||
      event.type === "operational_notification"
    ) {
      recordSessionDeltaEvent({ codexAppServerEvents: [event] });
      for (const listener of appServerEventListeners) listener(event);
      return;
    }
    const previous =
      conversationEventQueues.get(event.threadId) ?? Promise.resolve();
    const work = previous
      .then(async () => {
        await ingestConversationLiveEvent(event);
        for (const listener of conversationWakeListeners)
          listener(event.threadId);
      })
      .catch((error) =>
        console.error("Conversation live update failed:", error),
      );
    conversationEventQueues.set(event.threadId, work);
    void work.finally(() => {
      if (conversationEventQueues.get(event.threadId) === work)
        conversationEventQueues.delete(event.threadId);
    });
    if (
      event.type === "thread_status" ||
      event.type === "user_input_requests_changed" ||
      event.type === "elicitation_requests_changed" ||
      event.type === "approval_requests_changed" ||
      event.type === "subagent_activity" ||
      event.type === "collab_agent_tool_call" ||
      event.type === "error"
    ) {
      recordSessionDeltaEvent({ codexAppServerEvents: [event] });
    }
    for (const listener of appServerEventListeners) {
      listener(event);
    }
  };

  app.get("/api/sessions", async (c) => {
    const sessions = await getSessions();
    return c.json(sessions);
  });

  app.get("/api/sessions/search", async (c) => {
    const query = c.req.query("query")?.trim() ?? "";
    if (!query) {
      return c.json({ error: "query is required" }, 400);
    }
    if (query.length > 500) {
      return c.json({ error: "query must be at most 500 characters" }, 400);
    }

    try {
      const [result, sessions] = await Promise.all([
        searchSessionContent({
          query,
          searchRoot: join(getCodexDir(), "sessions"),
          sessionFiles: getSessionSearchFileEntries(),
          signal: c.req.raw.signal,
        }),
        getSessions(),
      ]);
      const activeSessionIds = new Set(
        sessions
          .filter(
            (session) =>
              c.req.query("includeAttachedThreads") === "true" ||
              !session.origin?.attached,
          )
          .map((session) => session.id),
      );
      const moderatedSessionIds = new Set(result.moderatedSessionIds);
      const sessionIds: string[] = [];
      const match = query.toLocaleLowerCase();
      for (const sessionId of result.sessionIds) {
        if (!activeSessionIds.has(sessionId)) continue;
        // Parsing a whole conversation is expensive, so only rollouts that
        // carry moderation metadata get the hidden-answer check.
        if (moderatedSessionIds.has(sessionId)) {
          const messages = await getConversation(sessionId);
          if (
            messages.some((message) => getAnswerRestriction(message.moderation))
          ) {
            const found = messages.some(
              (message) =>
                !getAnswerRestriction(message.moderation) &&
                JSON.stringify(message.message?.content ?? "")
                  .toLocaleLowerCase()
                  .includes(match),
            );
            if (!found) continue;
          }
        }
        sessionIds.push(sessionId);
      }
      return c.json({
        query: result.query,
        command: result.command,
        sessionIds,
      } satisfies SessionContentSearchResponse);
    } catch (error) {
      const message = toErrorMessage(error);
      return c.json(
        { error: message },
        error instanceof SessionSearchCommandUnavailableError ? 503 : 500,
      );
    }
  });

  app.get("/api/sessions/delta", async (c) => {
    ensureAppServerEventSourceSubscribed();
    const sinceVersionRaw = c.req.query("sinceVersion");
    const parsedSinceVersion =
      sinceVersionRaw !== undefined
        ? parseNonNegativeInteger(sinceVersionRaw)
        : 0;
    if (sinceVersionRaw !== undefined && parsedSinceVersion === null) {
      return c.json(
        { error: "sinceVersion must be a non-negative integer" },
        400,
      );
    }
    const sinceVersion = parsedSinceVersion ?? 0;

    const waitMsRaw = c.req.query("waitMs");
    const parsedWaitMs =
      waitMsRaw !== undefined ? parseNonNegativeInteger(waitMsRaw) : 0;
    if (waitMsRaw !== undefined && parsedWaitMs === null) {
      return c.json({ error: "waitMs must be a non-negative integer" }, 400);
    }
    const waitMs = Math.min(parsedWaitMs ?? 0, MAX_LONG_POLL_WAIT_MS);

    await waitForSessionDeltaChange(sinceVersion, waitMs, c.req.raw.signal);
    const response = await buildSessionsDeltaResponse(sinceVersion);
    return c.json(response satisfies SessionsDeltaResponse);
  });

  app.get("/api/sessions/:id/exists", async (c) => {
    const sessionId = c.req.param("id")?.trim();
    if (!sessionId) {
      return c.json({ error: "session id is required" }, 400);
    }

    try {
      const response = await sessionExists(sessionId);
      return c.json(response);
    } catch (error) {
      return c.json(
        {
          error: toErrorMessage(error),
        },
        responseStatusForError(error),
      );
    }
  });

  app.delete("/api/sessions/:id", async (c) => {
    const sessionId = c.req.param("id")?.trim();
    if (!sessionId) {
      return c.json({ error: "session id is required" }, 400);
    }

    const deleteDiffGuide = c.req.query("deleteDiffGuide");
    if (
      deleteDiffGuide !== undefined &&
      deleteDiffGuide !== "true" &&
      deleteDiffGuide !== "false"
    ) {
      return c.json({ error: "deleteDiffGuide must be true or false" }, 400);
    }

    const actorClientIdRaw = c.req.query("clientId");
    const actorClientId =
      typeof actorClientIdRaw === "string" && actorClientIdRaw.trim()
        ? actorClientIdRaw.trim()
        : null;

    try {
      const response = await deleteSession(sessionId, {
        deleteDiffGuide: deleteDiffGuide !== "false",
      });
      emitSessionsRemoved({
        sessionIds: [response.sessionId],
        actorClientId,
        timestampMs: Date.now(),
      });
      return c.json(response);
    } catch (error) {
      if (error instanceof AttachedSessionConflictError) {
        return c.json({ error: error.message }, 409);
      }
      const message = toErrorMessage(error);
      if (message.toLowerCase().includes("session not found")) {
        return c.json({ error: message }, 404);
      }

      return c.json(
        {
          error: message,
        },
        responseStatusForError(error),
      );
    }
  });

  app.get("/api/projects", async (c) => {
    const projects = await getProjects();
    return c.json(projects);
  });
  registerSystemRoutes(app, { getLocalOrigin });
  const hoverSettingsRoutes = registerConversationHoverSettingsRoutes(
    app,
    options.conversationHoverCodexHome ?? getCodexDir(),
  );
  // Rebuilds the additional homes from `mainConfig`. A home whose path or
  // availability changed restarts on its next request.
  const rebuildCodexHomes = async (mainConfig: CodexDeckConfig) => {
    const registry = buildCodexHomeRegistry({
      mainCodexHome: getCodexDir(),
      mainConfig,
    });
    const nextAdditionalHomes = registry.filter((home) => !home.isMain);
    await homeRuntimeManager?.updateHomes(nextAdditionalHomes);
    allCodexHomes.splice(0, allCodexHomes.length, ...registry);
  };
  registerConfigRoutes(app, {
    codexHome: getCodexDir(),
    codexHomeSource: options.codexDirSource,
    homes: {
      get: (homeId) =>
        allCodexHomes.find((home) => home.id === homeId && !home.isMain) ??
        null,
      apply: async (_homeId, previousConfig, nextConfig) => {
        // The home's runtime reads translation_* and [proxy] on each use.
        const changedKeys = getChangedConfigKeys(
          previousConfig,
          nextConfig,
        ).filter((key) => isTranslationConfigKey(key) || key === "proxy");
        return {
          appliedKeys: changedKeys,
          restartRequiredKeys: [],
          homes: await listOrigins(),
          mainHomeId: MAIN_CODEX_HOME_ID,
        };
      },
    },
    applyConfig: async (previousConfig, nextConfig) => {
      const changedKeys = getChangedConfigKeys(previousConfig, nextConfig);
      const appliedKeys: string[] = [];

      if (changedKeys.includes("conversation_hover")) {
        hoverSettingsRoutes.refresh();
        appliedKeys.push("conversation_hover");
      }

      // Every runtime reads translation_* on each use.
      appliedKeys.push(...changedKeys.filter(isTranslationConfigKey));

      if (changedKeys.includes("codex_homes")) {
        await rebuildCodexHomes(nextConfig);
        appliedKeys.push("codex_homes");
      }

      // Every runtime reads [proxy] on each use; agent homes on Main
      // settings restart with it once idle.
      if (changedKeys.includes("proxy")) {
        appliedKeys.push("proxy");
        for (const listener of [...mainProxyListeners]) listener();
      }

      return {
        appliedKeys,
        restartRequiredKeys: changedKeys.filter(
          (key) => !appliedKeys.includes(key),
        ),
        homes: await listOrigins(),
        mainHomeId: MAIN_CODEX_HOME_ID,
      };
    },
  });
  registerDaemonUpdateRoutes(app, daemonUpdater);
  registerSettingsRoutes(app);
  const diffGuides = registerDiffGuideRoutes(app);

  app.get("/api/sessions/stream", async (c) => {
    return streamSSE(c, async (stream) => {
      let isConnected = true;
      const disconnectController = new AbortController();
      const includeSessions = c.req.query("sessions") !== "0";
      const knownSessions = new Map<string, string>();
      const terminalManager = getLocalTerminalManager();
      let previousTerminalsPayload = "";
      let previousWorkflowsPayload = "";
      let unsubscribeTerminals: (() => void) | null = null;
      let unsubscribeTerminalBindings: (() => void) | null = null;
      let unsubscribeHoverSettings: (() => void) | null = null;
      let unsubscribeDiffGuides: (() => void) | null = null;
      let unsubscribeOrigins: (() => void) | null = null;
      // Present (even empty) when the page follows plugin events.
      const pluginsSince = c.req.query(PLUGIN_SSE_SINCE_PARAM);
      let unsubscribePlugins: (() => void | Promise<void>) | null = null;

      const cleanup = () => {
        if (!isConnected) {
          return;
        }
        isConnected = false;
        disconnectController.abort();
        void unsubscribePlugins?.();
        unsubscribePlugins = null;
        unsubscribeOrigins?.();
        unsubscribeOrigins = null;
        if (includeSessions) {
          unsubscribeDiffGuides?.();
          appServerEventListeners.delete(handleDiffGuideEvent);
          offHistoryChange(handleSessionsChange);
          offSessionChange(handleSessionsChange);
          offWorkflowChange(handleWorkflowsChange);
          sessionsRemovedListeners.delete(handleSessionsRemoved);
          skillsChangedListeners.delete(handleSkillsChanged);
          appServerEventListeners.delete(handleAppServerEvent);
          if (unsubscribeTerminals) {
            unsubscribeTerminals();
            unsubscribeTerminals = null;
          }
          if (unsubscribeTerminalBindings) {
            unsubscribeTerminalBindings();
            unsubscribeTerminalBindings = null;
          }
        }
        if (unsubscribeHoverSettings) {
          unsubscribeHoverSettings();
          unsubscribeHoverSettings = null;
        }
      };

      let diffGuideRefresh = Promise.resolve();
      let previousDiffGuidesPayload = "";
      const knownDiffGuideSessionIds = new Set<string>();
      const writeDiffGuides = () => {
        diffGuideRefresh = diffGuideRefresh
          .then(async () => {
            if (!isConnected) return;
            const guides = await diffGuides.summaries();
            knownDiffGuideSessionIds.clear();
            for (const guide of guides)
              knownDiffGuideSessionIds.add(guide.sessionId);
            const payload = JSON.stringify(guides);
            if (payload === previousDiffGuidesPayload || !isConnected) return;
            previousDiffGuidesPayload = payload;
            await stream.writeSSE({ event: "diffGuides", data: payload });
          })
          .catch(() => {});
        return diffGuideRefresh;
      };
      const handleDiffGuideEvent = (event: CodexAppServerEvent) => {
        if (
          (event.type === "thread_status" || event.type === "error") &&
          knownDiffGuideSessionIds.has(event.threadId)
        )
          void writeDiffGuides();
      };

      const writeTerminals = async () => {
        if (!isConnected) {
          return;
        }

        const terminals = await withTerminalBindings(
          terminalManager.listTerminals(),
        );
        const payload = JSON.stringify(terminals);
        if (payload === previousTerminalsPayload) {
          return;
        }
        previousTerminalsPayload = payload;
        await stream.writeSSE({
          event: "terminals",
          data: payload,
        });
      };

      const writeWorkflows = async () => {
        if (!isConnected) {
          return;
        }

        const workflows = await listWorkflows();
        const payload = JSON.stringify(workflows);
        if (payload === previousWorkflowsPayload) {
          return;
        }
        previousWorkflowsPayload = payload;
        await stream.writeSSE({
          event: "workflows",
          data: payload,
        });
      };

      let sessionsRefresh = Promise.resolve();
      const handleSessionsChange = (
        changedSessionId?: string,
        _filePath?: string,
      ) => {
        // A fork and its boundary can arrive together. Serialize
        // refreshes so a later event cannot reuse an earlier in-flight snapshot.
        sessionsRefresh = sessionsRefresh.then(async () => {
          if (!isConnected) {
            return;
          }
          if (
            changedSessionId &&
            knownDiffGuideSessionIds.has(changedSessionId)
          )
            void writeDiffGuides();
          try {
            const sessions = await getSessions();
            const updateMap = new Map<string, (typeof sessions)[number]>();
            const newOrUpdated = sessions.filter((s) => {
              const known = knownSessions.get(s.id);
              return known !== JSON.stringify(s);
            });
            for (const session of newOrUpdated) {
              updateMap.set(session.id, session);
            }

            if (changedSessionId) {
              const changedSession = sessions.find(
                (s) => s.id === changedSessionId,
              );
              if (changedSession) {
                updateMap.set(changedSession.id, changedSession);
              }
            }

            knownSessions.clear();
            for (const session of sessions) {
              knownSessions.set(session.id, JSON.stringify(session));
            }

            const updates = Array.from(updateMap.values());
            if (updates.length > 0) {
              await stream.writeSSE({
                event: "sessionsUpdate",
                data: JSON.stringify(updates),
              });
            }
          } catch {
            cleanup();
          }
        });
        return sessionsRefresh;
      };

      const handleTerminalsChange = async () => {
        if (!isConnected) {
          return;
        }

        try {
          await writeTerminals();
        } catch {
          cleanup();
        }
      };

      const handleWorkflowsChange = async () => {
        if (!isConnected) {
          return;
        }

        try {
          await writeWorkflows();
        } catch {
          cleanup();
        }
      };

      const handleSessionsRemoved = async (event: SessionsRemovedEvent) => {
        if (!isConnected) {
          return;
        }

        for (const sessionId of event.sessionIds) {
          knownSessions.delete(sessionId);
        }

        try {
          await stream.writeSSE({
            event: "sessionsRemoved",
            data: JSON.stringify(event),
          });
        } catch {
          cleanup();
        }
      };

      const handleSkillsChanged = async (event: SessionSkillsChangedEvent) => {
        if (!isConnected) {
          return;
        }

        try {
          await stream.writeSSE({
            event: "skillsChanged",
            data: JSON.stringify(event),
          });
        } catch {
          cleanup();
        }
      };

      const handleAppServerEvent = async (event: CodexAppServerEvent) => {
        if (!isConnected) {
          return;
        }

        try {
          await stream.writeSSE({
            event: "codexAppServerEvent",
            data: JSON.stringify(event),
          });
        } catch {
          cleanup();
        }
      };

      if (includeSessions) {
        onHistoryChange(handleSessionsChange);
        unsubscribeDiffGuides = onDiffGuideChange(() => {
          void writeDiffGuides();
        });
        appServerEventListeners.add(handleDiffGuideEvent);
        onSessionChange(handleSessionsChange);
        onWorkflowChange(handleWorkflowsChange);
        sessionsRemovedListeners.add(handleSessionsRemoved);
        skillsChangedListeners.add(handleSkillsChanged);
        appServerEventListeners.add(handleAppServerEvent);
        ensureAppServerEventSourceSubscribed();
        unsubscribeTerminals = terminalManager.subscribeTerminals(() => {
          void handleTerminalsChange();
        });
        unsubscribeTerminalBindings = onTerminalBindingChange(() => {
          void handleTerminalsChange();
        });
      }
      unsubscribeOrigins = onLlmProvidersChange(() => {
        if (!isConnected) return;
        void stream
          .writeSSE({ event: "originsChanged", data: "{}" })
          .catch(cleanup);
      });
      stream.onAbort(cleanup);
      c.req.raw.signal.addEventListener("abort", cleanup, { once: true });

      // From the start, so a browser knows the connection works (and watches
      // it for stalls) while the session list is still being read and sent.
      const heartbeats = (async () => {
        while (isConnected) {
          await stream.writeSSE({
            event: "heartbeat",
            data: JSON.stringify({ timestamp: Date.now() }),
          });
          await waitForAbortableTimeout(
            SESSIONS_STREAM_HEARTBEAT_MS,
            disconnectController.signal,
          );
        }
      })().catch(cleanup);

      const startPluginEvents = () => {
        if (pluginsSince === undefined || !isConnected) return;
        // Replay from the page's cursor, then follow without a gap: the
        // watcher starts from the replayed batch's cursor.
        const writePlugins = (batch: PluginEventsResponse) => {
          void stream
            .writeSSE({
              event: PLUGIN_SSE_EVENT,
              data: JSON.stringify(batch),
            })
            .catch(cleanup);
        };
        const initial = pluginSseBatch(pluginHost, pluginsSince);
        unsubscribePlugins = watchPluginClientEvents(
          pluginHost,
          initial.cursor,
          writePlugins,
        );
        writePlugins(initial);
      };

      const startHoverSettings = () => {
        if (!isConnected) return;
        unsubscribeHoverSettings = hoverSettingsRoutes.subscribe((settings) => {
          void stream
            .writeSSE({
              event: "hoverSettings",
              data: JSON.stringify(settings),
            })
            .catch(cleanup);
        });
      };

      try {
        if (!includeSessions) {
          startPluginEvents();
          startHoverSettings();
          await heartbeats;
          return;
        }
        const sessions = await getSessions();
        for (const s of sessions) {
          knownSessions.set(s.id, JSON.stringify(s));
        }
        // A long list goes out in pages, the newest sessions first, so a
        // slow or lossy connection shows the top of the list early and keeps
        // delivering events. Later pages are taken from `knownSessions`, so a
        // session updated meanwhile is not sent older than its update.
        const pageIds = sessions
          .map((session) => ({
            id: session.id,
            at: session.lastUserMessageAt ?? session.timestamp,
          }))
          .sort((left, right) => right.at - left.at)
          .map((entry) => entry.id);
        const writeSessionsPage = (event: string, ids: string[]) => {
          const page: string[] = [];
          for (const id of ids) {
            const json = knownSessions.get(id);
            if (json !== undefined) page.push(json);
          }
          return stream.writeSSE({ event, data: `[${page.join(",")}]` });
        };

        await writeSessionsPage(
          "sessions",
          pageIds.slice(0, SESSIONS_STREAM_FIRST_PAGE_SIZE),
        );
        startPluginEvents();
        await writeDiffGuides();
        if (!isConnected) return;
        startHoverSettings();
        await writeTerminals();
        await writeWorkflows();
        for (
          let start = SESSIONS_STREAM_FIRST_PAGE_SIZE;
          start < pageIds.length && isConnected;
          start += SESSIONS_STREAM_PAGE_SIZE
        ) {
          await writeSessionsPage(
            "sessionsUpdate",
            pageIds.slice(start, start + SESSIONS_STREAM_PAGE_SIZE),
          );
        }
        await heartbeats;
      } catch {
        // Connection closed
      } finally {
        cleanup();
      }
    });
  });

  app.get("/api/sessions/:id/context", async (c) => {
    const sessionId = c.req.param("id")?.trim();
    if (!sessionId) {
      return c.json({ error: "session id is required" }, 400);
    }

    try {
      const context = await getSessionContext(sessionId);
      return c.json(context);
    } catch (error) {
      console.warn(
        `[codex-deck] degraded context response for ${sessionId}: ${toErrorMessage(error)}`,
      );
      return c.json({
        sessionId,
        contextLeftPercent: null,
        usedTokens: null,
        modelContextWindow: null,
        tokenUsage: null,
      });
    }
  });

  // Fix dangling turns: appends synthetic completions for unfinished turns.
  // This is a DESTRUCTIVE operation (mutates the session file) and must ONLY
  // be triggered by an explicit user action (the "Fix dangling" button in the
  // web UI). It must never be called automatically by server-side logic.
  app.post("/api/sessions/:id/fix-dangling", async (c) => {
    const sessionId = c.req.param("id")?.trim();
    if (!sessionId) {
      return c.json({ error: "session id is required" }, 400);
    }

    try {
      const result = await fixDanglingTurns(sessionId);
      return c.json(result);
    } catch (error) {
      const message = toErrorMessage(error);
      if (message.toLowerCase().includes("session file not found")) {
        return c.json({ error: message }, 404);
      }

      return c.json(
        {
          error: message,
        },
        responseStatusForError(error),
      );
    }
  });

  app.get("/api/sessions/:id/diff", async (c) => {
    const sessionId = c.req.param("id")?.trim();
    if (!sessionId) {
      return c.json({ error: "session id is required" }, 400);
    }

    const mode = parseSessionDiffMode(c.req.query("mode"));
    if (!mode) {
      return c.json(
        {
          error: `mode must be one of: ${SESSION_DIFF_MODES.join(", ")}`,
        },
        400,
      );
    }

    const projectPath = await resolveSessionProjectPath(sessionId);
    if (projectPath === undefined) {
      return c.json({ error: "session not found" }, 404);
    }

    const response =
      mode === "last-turn"
        ? await buildLastTurnDiffResponse(sessionId, projectPath)
        : await buildGitDiffResponse(
            sessionId,
            mode === "staged"
              ? "staged"
              : mode === "working-tree"
                ? "working-tree"
                : "unstaged",
            projectPath,
          );

    return c.json(response);
  });

  app.get("/api/workflow-project/:key/diff", async (c) => {
    const workflowKey = c.req.param("key")?.trim();
    if (!workflowKey) {
      return c.json({ error: "workflow key is required" }, 400);
    }
    if (workflowRouteUnavailable(c.req.raw.headers)) {
      return c.json(
        { error: "Workflow pane is unavailable in remote mode." },
        501,
      );
    }

    const mode = parseSessionDiffMode(c.req.query("mode"));
    if (!mode) {
      return c.json(
        {
          error: `mode must be one of: ${SESSION_DIFF_MODES.join(", ")}`,
        },
        400,
      );
    }

    const projectPath = await resolveWorkflowProjectPath(workflowKey);
    if (projectPath === undefined) {
      return c.json({ error: "workflow not found" }, 404);
    }

    if (mode === "last-turn") {
      const response: SessionDiffResponse = {
        sessionId: workflowKey,
        mode: "last-turn",
        projectPath,
        turnId: null,
        files: [],
        unavailableReason: "Last-turn diff is unavailable without a session.",
      };
      return c.json(response);
    }

    const response = await buildGitDiffResponse(
      workflowKey,
      mode === "staged"
        ? "staged"
        : mode === "working-tree"
          ? "working-tree"
          : "unstaged",
      projectPath,
    );
    return c.json(response);
  });

  app.get("/api/sessions/:id/terminal-runs", async (c) => {
    const sessionId = c.req.param("id")?.trim();
    if (!sessionId) {
      return c.json({ error: "session id is required" }, 400);
    }

    if ((await resolveSessionProjectPath(sessionId)) === undefined) {
      return c.json({ error: "session not found" }, 404);
    }

    const response: SessionTerminalRunsResponse =
      await getSessionTerminalRuns(sessionId);

    const liveRuns: CodexLiveTerminalRun[] =
      getCodexAppServerClient().listLiveTerminalRuns?.(sessionId) ?? [];
    if (liveRuns.length > 0) {
      const mergedByProcessId = new Map(
        response.runs.map((run) => [run.processId, run]),
      );

      for (const liveRun of liveRuns) {
        if (!liveRun.isRunning) {
          continue;
        }

        const existing = mergedByProcessId.get(liveRun.processId);
        if (existing) {
          existing.isRunning = true;
          if (!existing.command || existing.command === "(unknown command)") {
            existing.command = liveRun.command || existing.command;
          }
          existing.latestActivityAt =
            toIsoTimestampFromMs(liveRun.updatedAt) ??
            existing.latestActivityAt;
          continue;
        }

        mergedByProcessId.set(liveRun.processId, {
          processId: liveRun.processId,
          callId: liveRun.callId,
          command: liveRun.command || "(unknown command)",
          isRunning: true,
          startedAt: null,
          endedAt: null,
          latestActivityAt: toIsoTimestampFromMs(liveRun.updatedAt),
        });
      }

      response.runs = [...mergedByProcessId.values()].sort((left, right) => {
        const leftTs = left.latestActivityAt
          ? Date.parse(left.latestActivityAt)
          : 0;
        const rightTs = right.latestActivityAt
          ? Date.parse(right.latestActivityAt)
          : 0;
        return rightTs - leftTs;
      });
    }

    return c.json(response);
  });

  app.post("/api/sessions/:id/terminal-runs/clean", async (c) => {
    const sessionId = c.req.param("id")?.trim();
    if (!sessionId) {
      return c.json({ error: "session id is required" }, 400);
    }

    if ((await resolveSessionProjectPath(sessionId)) === undefined) {
      return c.json({ error: "session not found" }, 404);
    }

    const cleanBackgroundTerminals =
      getCodexAppServerClient().cleanBackgroundTerminals;
    if (typeof cleanBackgroundTerminals !== "function") {
      return c.json(
        { error: "Background terminal cleanup is unavailable." },
        501,
      );
    }

    try {
      ensureAppServerEventSourceSubscribed();
      await cleanBackgroundTerminals(sessionId);
      return c.json({ ok: true });
    } catch (error) {
      return c.json(
        {
          error: toErrorMessage(error),
        },
        responseStatusForError(error),
      );
    }
  });

  app.get("/api/sessions/:id/terminal-runs/:processId", async (c) => {
    const sessionId = c.req.param("id")?.trim();
    if (!sessionId) {
      return c.json({ error: "session id is required" }, 400);
    }

    const processId = c.req.param("processId")?.trim();
    if (!processId) {
      return c.json({ error: "process id is required" }, 400);
    }

    if ((await resolveSessionProjectPath(sessionId)) === undefined) {
      return c.json({ error: "session not found" }, 404);
    }

    const persistedResponse: SessionTerminalRunOutputResponse | null =
      await getSessionTerminalRunOutput(sessionId, processId);
    const liveRun =
      getCodexAppServerClient().getLiveTerminalRun?.(sessionId, processId) ??
      null;

    if (!persistedResponse && !liveRun) {
      return c.json({ error: "terminal run not found" }, 404);
    }

    if (persistedResponse && !liveRun) {
      return c.json(persistedResponse);
    }

    if (!persistedResponse && liveRun) {
      return c.json({
        sessionId,
        processId: liveRun.processId,
        command: liveRun.command || "(unknown command)",
        isRunning: liveRun.isRunning,
        output: liveRun.output,
        unavailableReason: null,
      } satisfies SessionTerminalRunOutputResponse);
    }

    const response = persistedResponse as SessionTerminalRunOutputResponse;
    const live = liveRun as CodexLiveTerminalRun;

    return c.json({
      ...response,
      command:
        response.command && response.command !== "(unknown command)"
          ? response.command
          : live.command || response.command,
      isRunning: live.isRunning,
      output: mergeTerminalOutputText(response.output, live.output),
    } satisfies SessionTerminalRunOutputResponse);
  });

  app.get("/api/sessions/:id/file-tree", async (c) => {
    const sessionId = c.req.param("id")?.trim();
    if (!sessionId) {
      return c.json({ error: "session id is required" }, 400);
    }

    const projectPath = await resolveSessionProjectPath(sessionId);
    if (projectPath === undefined) {
      return c.json({ error: "session not found" }, 404);
    }

    if (!projectPath) {
      const response: SessionFileTreeResponse = {
        sessionId,
        projectPath: null,
        files: [],
        unavailableReason: "Session has no project directory.",
      };
      return c.json(response);
    }

    try {
      const projectStat = await stat(projectPath);
      if (!projectStat.isDirectory()) {
        const response: SessionFileTreeResponse = {
          sessionId,
          projectPath,
          files: [],
          unavailableReason: "Project directory is unavailable.",
        };
        return c.json(response);
      }
    } catch {
      const response: SessionFileTreeResponse = {
        sessionId,
        projectPath,
        files: [],
        unavailableReason: "Project directory is unavailable.",
      };
      return c.json(response);
    }

    try {
      const files = await collectProjectFiles(projectPath);
      const response: SessionFileTreeResponse = {
        sessionId,
        projectPath,
        files,
        unavailableReason: null,
      };
      return c.json(response);
    } catch {
      const response: SessionFileTreeResponse = {
        sessionId,
        projectPath,
        files: [],
        unavailableReason: "Failed to read project file tree.",
      };
      return c.json(response);
    }
  });

  app.get("/api/sessions/:id/file-tree/nodes", async (c) => {
    const sessionId = c.req.param("id")?.trim();
    if (!sessionId) {
      return c.json({ error: "session id is required" }, 400);
    }

    const projectPath = await resolveSessionProjectPath(sessionId);
    if (projectPath === undefined) {
      return c.json({ error: "session not found" }, 404);
    }

    const dir = normalizeRelativeDirectoryInput(c.req.query("dir") ?? "");
    const cursorRaw = c.req.query("cursor");
    const cursorParsed = cursorRaw ? Number.parseInt(cursorRaw, 10) : 0;
    const cursor =
      Number.isFinite(cursorParsed) && cursorParsed >= 0 ? cursorParsed : 0;
    const limitRaw = c.req.query("limit");
    const limitParsed = limitRaw ? Number.parseInt(limitRaw, 10) : 500;
    const limit =
      Number.isFinite(limitParsed) && limitParsed > 0
        ? Math.min(limitParsed, 2000)
        : 500;

    if (!projectPath) {
      const response: SessionFileTreeNodesResponse = {
        sessionId,
        projectPath: null,
        dir,
        nodes: [],
        nextCursor: null,
        unavailableReason: "Session has no project directory.",
      };
      return c.json(response);
    }

    try {
      const { nodes, nextCursor } = await listProjectDirectoryNodes(
        projectPath,
        dir,
        cursor,
        limit,
      );
      const response: SessionFileTreeNodesResponse = {
        sessionId,
        projectPath,
        dir,
        nodes,
        nextCursor,
        unavailableReason: null,
      };
      return c.json(response);
    } catch (error) {
      const response: SessionFileTreeNodesResponse = {
        sessionId,
        projectPath,
        dir,
        nodes: [],
        nextCursor: null,
        unavailableReason: toErrorMessage(error),
      };
      return c.json(response);
    }
  });

  app.get("/api/workflow-project/:key/file-tree/nodes", async (c) => {
    const workflowKey = c.req.param("key")?.trim();
    if (!workflowKey) {
      return c.json({ error: "workflow key is required" }, 400);
    }
    if (workflowRouteUnavailable(c.req.raw.headers)) {
      return c.json(
        { error: "Workflow pane is unavailable in remote mode." },
        501,
      );
    }

    const projectPath = await resolveWorkflowProjectPath(workflowKey);
    if (projectPath === undefined) {
      return c.json({ error: "workflow not found" }, 404);
    }

    const dir = normalizeRelativeDirectoryInput(c.req.query("dir") ?? "");
    const cursorRaw = c.req.query("cursor");
    const cursorParsed = cursorRaw ? Number.parseInt(cursorRaw, 10) : 0;
    const cursor =
      Number.isFinite(cursorParsed) && cursorParsed >= 0 ? cursorParsed : 0;
    const limitRaw = c.req.query("limit");
    const limitParsed = limitRaw ? Number.parseInt(limitRaw, 10) : 500;
    const limit =
      Number.isFinite(limitParsed) && limitParsed > 0
        ? Math.min(limitParsed, 2000)
        : 500;

    if (!projectPath) {
      const response: SessionFileTreeNodesResponse = {
        sessionId: workflowKey,
        projectPath: null,
        dir,
        nodes: [],
        nextCursor: null,
        unavailableReason: "Workflow has no project directory.",
      };
      return c.json(response);
    }

    try {
      const { nodes, nextCursor } = await listProjectDirectoryNodes(
        projectPath,
        dir,
        cursor,
        limit,
      );
      const response: SessionFileTreeNodesResponse = {
        sessionId: workflowKey,
        projectPath,
        dir,
        nodes,
        nextCursor,
        unavailableReason: null,
      };
      return c.json(response);
    } catch (error) {
      const response: SessionFileTreeNodesResponse = {
        sessionId: workflowKey,
        projectPath,
        dir,
        nodes: [],
        nextCursor: null,
        unavailableReason: toErrorMessage(error),
      };
      return c.json(response);
    }
  });

  const searchComposerFiles = async (c: Context) => {
    const sessionId = c.req.param("id")?.trim() ?? "";

    const query = c.req.query("query") ?? "";
    const limit = parseFileSearchLimit(c.req.query("limit"));

    const projectPath = sessionId
      ? await resolveSessionProjectPath(sessionId)
      : normalizeCwdPath(c.req.query("cwd") ?? "");
    if (!sessionId && !projectPath)
      return c.json({ error: "cwd is required" }, 400);
    if (projectPath === undefined) {
      return c.json({ error: "session not found" }, 404);
    }

    if (!projectPath) {
      const response: SessionFileSearchResponse = {
        sessionId,
        projectPath: null,
        query,
        files: [],
        unavailableReason: "Session has no project directory.",
      };
      return c.json(response);
    }

    try {
      const projectStat = await stat(projectPath);
      if (!projectStat.isDirectory()) {
        const response: SessionFileSearchResponse = {
          sessionId,
          projectPath,
          query,
          files: [],
          unavailableReason: "Project directory is unavailable.",
        };
        return c.json(response);
      }
    } catch {
      const response: SessionFileSearchResponse = {
        sessionId,
        projectPath,
        query,
        files: [],
        unavailableReason: "Project directory is unavailable.",
      };
      return c.json(response);
    }

    const normalizedQuery = normalizeFileSearchQuery(query);
    if (!normalizedQuery) {
      const response: SessionFileSearchResponse = {
        sessionId,
        projectPath,
        query,
        files: [],
        unavailableReason: null,
      };
      return c.json(response);
    }

    try {
      const files = await collectProjectFiles(projectPath);
      const response: SessionFileSearchResponse = {
        sessionId,
        projectPath,
        query,
        files: searchProjectFiles(files, query, limit),
        unavailableReason: null,
      };
      return c.json(response);
    } catch {
      const response: SessionFileSearchResponse = {
        sessionId,
        projectPath,
        query,
        files: [],
        unavailableReason: "Failed to search project files.",
      };
      return c.json(response);
    }
  };
  app.get("/api/sessions/:id/file-search", searchComposerFiles);
  app.get("/api/codex/draft/file-search", searchComposerFiles);

  app.get("/api/workflow-project/:key/file-search", async (c) => {
    if (workflowRouteUnavailable(c.req.raw.headers))
      return c.json(
        { error: "Workflow pane is unavailable in remote mode." },
        409,
      );
    const sessionId = c.req.param("key");
    const projectPath = await resolveWorkflowProjectPath(sessionId);
    if (!projectPath) return c.json({ error: "Project not found." }, 404);
    const query = c.req.query("query") ?? "";
    try {
      const files = normalizeFileSearchQuery(query)
        ? searchProjectFiles(
            await collectProjectFiles(projectPath),
            query,
            parseFileSearchLimit(c.req.query("limit")),
          )
        : [];
      return c.json({
        sessionId,
        projectPath,
        query,
        files,
        unavailableReason: null,
      } satisfies SessionFileSearchResponse);
    } catch {
      return c.json({
        sessionId,
        projectPath,
        query,
        files: [],
        unavailableReason: "Failed to search project files.",
      } satisfies SessionFileSearchResponse);
    }
  });

  app.get("/api/sessions/:id/generated-image/:itemId", async (c) => {
    const messages = await getConversation(c.req.param("id"));
    const itemId = c.req.param("itemId");
    const block = messages
      .flatMap((m) =>
        Array.isArray(m.message?.content) ? m.message.content : [],
      )
      .find((b) => b.type === "image_generation" && b.id === itemId);
    if (!block?.generatedImage)
      return c.json({ error: "Generated image not found" }, 404);
    const inline = generatedImageDataUrl(block.generatedImage.result);
    if (inline) return c.json({ dataUrl: inline });
    const savedPath = block.generatedImage.savedPath;
    if (!savedPath || !/\.(png|jpe?g|webp|gif|avif)$/i.test(savedPath)) {
      return c.json(
        {
          error:
            "Image preview is unavailable; no local raster image was saved",
        },
        404,
      );
    }
    try {
      const page = await readProjectFilePage(savedPath, 1);
      if (!page.previewDataUrl)
        return c.json(
          { error: page.previewUnavailableReason ?? "Image unavailable" },
          413,
        );
      return c.json({ dataUrl: page.previewDataUrl });
    } catch {
      return c.json({ error: "Saved image is unavailable" }, 404);
    }
  });

  for (const [scope, resolveProject, linksToFile] of [
    ["sessions", resolveSessionProjectPath, sessionLinksToFile],
    ["workflow-project", resolveWorkflowProjectPath, workflowLinksToFile],
  ] as const) {
    app.get(`/api/${scope}/:id/file-content`, async (c) => {
      const sessionId = c.req.param("id").trim();
      const workflow = scope === "workflow-project";
      if (!sessionId) {
        return c.json(
          {
            error: workflow
              ? "workflow key is required"
              : "session id is required",
          },
          400,
        );
      }
      if (workflow && workflowRouteUnavailable(c.req.raw.headers)) {
        return c.json(
          { error: "Workflow pane is unavailable in remote mode." },
          501,
        );
      }

      const requested = c.req.query("path");
      const linkedPath = c.req.query("linkedPath");
      if (!requested && !linkedPath) {
        return c.json({ error: "path query is required" }, 400);
      }
      const pageRaw = c.req.query("page");
      const page = pageRaw ? Number.parseInt(pageRaw, 10) : 1;
      if (!Number.isFinite(page) || page < 1) {
        return c.json({ error: "page query must be a positive integer" }, 400);
      }

      // The ordinary path parameter always names a workspace file. Only an
      // exact message link can request a single absolute, read-only preview.
      const path = linkedPath ?? normalizeRelativeProjectPath(requested ?? "");
      if (
        !path ||
        path.includes("\0") ||
        (linkedPath !== undefined &&
          (requested !== undefined ||
            !isAbsolute(path) ||
            !isAbsoluteFilePath(path) ||
            splitPathSegments(path).includes("..")))
      ) {
        return c.json({ error: "path query is invalid" }, 400);
      }
      if (splitPathSegments(path).includes(".git")) {
        return c.json({ error: "path is outside allowed tree" }, 403);
      }

      const projectPath = await resolveProject(sessionId);
      if (projectPath === undefined) {
        return c.json(
          { error: workflow ? "workflow not found" : "session not found" },
          404,
        );
      }
      const unavailable = (unavailableReason: string) =>
        c.json({
          sessionId,
          projectPath,
          path,
          content: "",
          page: 1,
          totalPages: 1,
          paginationMode: "bytes",
          lineStart: null,
          lineEnd: null,
          isBinary: false,
          previewKind: null,
          previewMediaType: null,
          previewDataUrl: null,
          previewUnavailableReason: null,
          unavailableReason,
        } satisfies SessionFileContentResponse);

      try {
        let filePath: string;
        if (linkedPath) {
          if (!(await linksToFile(sessionId, path))) {
            return c.json(
              { error: "File is not linked in this conversation." },
              403,
            );
          }
          filePath = await realpath(path);
          // An image symlink must not turn an inline preview into a text or PDF read.
          if (
            getInlinePreviewDescriptor(path)?.kind === "image" &&
            getInlinePreviewDescriptor(filePath)?.kind !== "image"
          ) {
            return c.json({ error: "Invalid image target." }, 403);
          }
        } else {
          if (!projectPath) {
            return unavailable(
              workflow
                ? "Workflow has no project directory."
                : "Session has no project directory.",
            );
          }
          const root = await realpath(projectPath);
          filePath = await realpath(resolve(root, path));
          if (!isPathWithinDirectory(filePath, root)) {
            return c.json({ error: "path is outside project directory" }, 403);
          }
        }
        if (splitPathSegments(filePath).includes(".git")) {
          return c.json({ error: "path is outside allowed tree" }, 403);
        }
        const contentPage = await readProjectFilePage(filePath, page);
        return c.json({
          sessionId,
          projectPath,
          path,
          ...contentPage,
          unavailableReason: null,
        } satisfies SessionFileContentResponse);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          return c.json({ error: "file not found" }, 404);
        }
        return unavailable("Failed to read file content.");
      }
    });
  }

  const listComposerSkills = async (c: Context) => {
    const sessionId = c.req.param("id")?.trim() ?? "";

    const projectPath = sessionId
      ? await resolveSessionProjectPath(sessionId)
      : normalizeCwdPath(c.req.query("cwd") ?? "");
    if (!sessionId && !projectPath)
      return c.json({ error: "cwd is required" }, 400);
    if (projectPath === undefined) {
      return c.json({ error: "session not found" }, 404);
    }

    if (!projectPath) {
      const response: SessionSkillsResponse = {
        sessionId,
        projectPath: null,
        cwd: null,
        skills: [],
        errors: [],
        unavailableReason: "Session has no project directory.",
      };
      return c.json(response);
    }

    try {
      const projectStat = await stat(projectPath);
      if (!projectStat.isDirectory()) {
        const response: SessionSkillsResponse = {
          sessionId,
          projectPath,
          cwd: projectPath,
          skills: [],
          errors: [],
          unavailableReason: "Project directory is unavailable.",
        };
        return c.json(response);
      }
    } catch {
      const response: SessionSkillsResponse = {
        sessionId,
        projectPath,
        cwd: projectPath,
        skills: [],
        errors: [],
        unavailableReason: "Project directory is unavailable.",
      };
      return c.json(response);
    }

    const listSkills = getCodexAppServerClient().listSkills;
    if (typeof listSkills !== "function") {
      return c.json(
        {
          error: "Skills listing is unavailable.",
        },
        501,
      );
    }

    try {
      const entries = await listSkills({
        cwd: projectPath,
      });
      const selectedEntry =
        entries.find((entry) => entry.cwd === projectPath) ??
        entries[0] ??
        null;

      const response: SessionSkillsResponse = {
        sessionId,
        projectPath,
        cwd: selectedEntry?.cwd ?? projectPath,
        skills: selectedEntry?.skills ?? [],
        errors: selectedEntry?.errors ?? [],
        unavailableReason: null,
      };
      return c.json(response);
    } catch (error) {
      return c.json(
        {
          error: toErrorMessage(error),
        },
        responseStatusForError(error),
      );
    }
  };
  app.get("/api/sessions/:id/skills", listComposerSkills);
  app.get("/api/codex/draft/skills", listComposerSkills);

  app.get("/api/workflow-project/:key/skills", async (c) => {
    const workflowKey = c.req.param("key")?.trim();
    if (!workflowKey) {
      return c.json({ error: "workflow key is required" }, 400);
    }
    if (workflowRouteUnavailable(c.req.raw.headers)) {
      return c.json(
        { error: "Workflow pane is unavailable in remote mode." },
        501,
      );
    }

    const projectPath = await resolveWorkflowProjectPath(workflowKey);
    if (projectPath === undefined) {
      return c.json({ error: "workflow not found" }, 404);
    }

    if (!projectPath) {
      const response: SessionSkillsResponse = {
        sessionId: workflowKey,
        projectPath: null,
        cwd: null,
        skills: [],
        errors: [],
        unavailableReason: "Workflow has no project directory.",
      };
      return c.json(response);
    }

    try {
      const projectStat = await stat(projectPath);
      if (!projectStat.isDirectory()) {
        const response: SessionSkillsResponse = {
          sessionId: workflowKey,
          projectPath,
          cwd: projectPath,
          skills: [],
          errors: [],
          unavailableReason: "Project directory is unavailable.",
        };
        return c.json(response);
      }
    } catch {
      const response: SessionSkillsResponse = {
        sessionId: workflowKey,
        projectPath,
        cwd: projectPath,
        skills: [],
        errors: [],
        unavailableReason: "Project directory is unavailable.",
      };
      return c.json(response);
    }

    const listSkills = getCodexAppServerClient().listSkills;
    if (typeof listSkills !== "function") {
      return c.json(
        {
          error: "Skills listing is unavailable.",
        },
        501,
      );
    }

    try {
      const entries = await listSkills({
        cwd: projectPath,
      });
      const selectedEntry =
        entries.find((entry) => entry.cwd === projectPath) ??
        entries[0] ??
        null;

      const response: SessionSkillsResponse = {
        sessionId: workflowKey,
        projectPath,
        cwd: selectedEntry?.cwd ?? projectPath,
        skills: selectedEntry?.skills ?? [],
        errors: selectedEntry?.errors ?? [],
        unavailableReason: null,
      };
      return c.json(response);
    } catch (error) {
      return c.json(
        {
          error: toErrorMessage(error),
        },
        responseStatusForError(error),
      );
    }
  });

  app.post("/api/workflow-project/:key/skills/config", async (c) => {
    const workflowKey = c.req.param("key")?.trim();
    if (!workflowKey) {
      return c.json({ error: "workflow key is required" }, 400);
    }
    if (workflowRouteUnavailable(c.req.raw.headers)) {
      return c.json(
        { error: "Workflow pane is unavailable in remote mode." },
        501,
      );
    }

    if ((await resolveWorkflowProjectPath(workflowKey)) === undefined) {
      return c.json({ error: "workflow not found" }, 404);
    }

    let body: Partial<SessionSkillConfigWriteRequest>;
    try {
      body = (await c.req.json()) as Partial<SessionSkillConfigWriteRequest>;
    } catch {
      return c.json({ error: "invalid json body" }, 400);
    }
    const path = typeof body.path === "string" ? body.path.trim() : "";
    if (!path) {
      return c.json({ error: "path is required" }, 400);
    }
    if (typeof body.enabled !== "boolean") {
      return c.json({ error: "enabled must be a boolean" }, 400);
    }

    const writeSkillConfig = getCodexAppServerClient().writeSkillConfig;
    if (typeof writeSkillConfig !== "function") {
      return c.json(
        {
          error: "Skill configuration updates are unavailable.",
        },
        501,
      );
    }

    try {
      const result = await writeSkillConfig(path, body.enabled);
      const response: SessionSkillConfigWriteResponse = {
        sessionId: workflowKey,
        path,
        enabled: body.enabled,
        effectiveEnabled: result.effectiveEnabled,
      };
      return c.json(response);
    } catch (error) {
      return c.json(
        {
          error: toErrorMessage(error),
        },
        responseStatusForError(error),
      );
    }
  });

  app.post("/api/sessions/:id/skills/config", async (c) => {
    const sessionId = c.req.param("id")?.trim();
    if (!sessionId) {
      return c.json({ error: "session id is required" }, 400);
    }

    if ((await resolveSessionProjectPath(sessionId)) === undefined) {
      return c.json({ error: "session not found" }, 404);
    }

    let body: Partial<SessionSkillConfigWriteRequest>;
    try {
      body = (await c.req.json()) as Partial<SessionSkillConfigWriteRequest>;
    } catch {
      return c.json({ error: "invalid json body" }, 400);
    }
    const path = typeof body.path === "string" ? body.path.trim() : "";
    if (!path) {
      return c.json({ error: "path is required" }, 400);
    }
    if (typeof body.enabled !== "boolean") {
      return c.json({ error: "enabled must be a boolean" }, 400);
    }

    const writeSkillConfig = getCodexAppServerClient().writeSkillConfig;
    if (typeof writeSkillConfig !== "function") {
      return c.json(
        {
          error: "Skill configuration updates are unavailable.",
        },
        501,
      );
    }

    try {
      const result = await writeSkillConfig(path, body.enabled);
      const response: SessionSkillConfigWriteResponse = {
        sessionId,
        path,
        enabled: body.enabled,
        effectiveEnabled: result.effectiveEnabled,
      };
      emitSkillsChanged({
        ...response,
        timestampMs: Date.now(),
      });
      return c.json(response);
    } catch (error) {
      return c.json(
        {
          error: toErrorMessage(error),
        },
        responseStatusForError(error),
      );
    }
  });

  app.get("/api/conversation/:id", async (c) => {
    const sessionId = c.req.param("id");
    const messages = await getConversation(sessionId);
    return c.json(messages);
  });

  app.patch("/api/conversation/:id/messages/:editId", async (c) => {
    const sessionId = c.req.param("id")?.trim();
    const editId = c.req.param("editId")?.trim();
    if (!sessionId || !editId) {
      return c.json({ error: "session id and edit id are required" }, 400);
    }

    let body: Pick<EditConversationMessageRequest, "expectedText" | "text">;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid JSON body" }, 400);
    }
    if (
      typeof body.expectedText !== "string" ||
      typeof body.text !== "string"
    ) {
      return c.json({ error: "expectedText and text are required" }, 400);
    }

    try {
      const response = await editConversationMessage(sessionId, {
        editId,
        expectedText: body.expectedText,
        text: body.text,
      });
      const appServerRestarted =
        response.sessionRecordsUpdated > 0
          ? await restartCodexAppServerClient()
          : false;
      return c.json({ ...response, appServerRestarted });
    } catch (error) {
      const message = toErrorMessage(error);
      const normalized = message.toLowerCase();
      if (
        normalized.includes("not found") ||
        normalized.includes("session file not found")
      ) {
        return c.json({ error: message }, 404);
      }
      if (
        normalized.includes("changed before") ||
        normalized.includes("more than one message") ||
        normalized.includes("while a turn is active")
      ) {
        return c.json({ error: message }, 409);
      }
      if (
        normalized.includes("is required") ||
        normalized.includes("too large") ||
        normalized.includes("not an editable")
      ) {
        return c.json({ error: message }, 400);
      }
      return c.json({ error: message }, 500);
    }
  });

  app.get("/api/conversation/:id/chunk", async (c) => {
    const sessionId = c.req.param("id");
    const offsetParam = c.req.query("offset");
    const parsedOffset = offsetParam ? parseInt(offsetParam, 10) : 0;
    const offset =
      Number.isFinite(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;

    const maxPayloadBytesParam = c.req.query("maxPayloadBytes");
    const parsedMaxPayloadBytes = maxPayloadBytesParam
      ? parseInt(maxPayloadBytesParam, 10)
      : DEFAULT_CONVERSATION_CHUNK_MAX_BYTES;
    const maxPayloadBytes =
      Number.isFinite(parsedMaxPayloadBytes) && parsedMaxPayloadBytes > 0
        ? parsedMaxPayloadBytes
        : DEFAULT_CONVERSATION_CHUNK_MAX_BYTES;

    const chunk = await getConversationStream(sessionId, offset, {
      maxPayloadBytes,
    });
    return c.json(chunk);
  });

  app.get("/api/conversation/:id/raw-chunk", async (c) => {
    const sessionId = c.req.param("id");
    const offsetParam = c.req.query("offset");
    const parsedOffset = offsetParam ? parseInt(offsetParam, 10) : 0;
    const offset =
      Number.isFinite(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;

    const maxBytesParam = c.req.query("maxBytes");
    const parsedMaxBytes = maxBytesParam
      ? parseInt(maxBytesParam, 10)
      : DEFAULT_CONVERSATION_RAW_CHUNK_MAX_BYTES;
    const maxBytes =
      Number.isFinite(parsedMaxBytes) && parsedMaxBytes > 0
        ? parsedMaxBytes
        : DEFAULT_CONVERSATION_RAW_CHUNK_MAX_BYTES;

    try {
      const chunk = await getConversationRawChunk(sessionId, offset, maxBytes);
      return c.json(chunk satisfies ConversationRawChunkResponse);
    } catch (error) {
      if (!(error instanceof RestrictedConversationError)) throw error;
      return c.json({ error: error.message }, 409);
    }
  });

  // The conversation view gets large inline images and audio by address
  // and loads each when shown; `inlineMedia=1` keeps them (snapshots).
  app.get("/api/conversation/:id/messages", async (c) => {
    ensureAppServerEventSourceSubscribed();
    const before = Number(c.req.query("beforeSequence"));
    return c.json(
      await getConversationMessageWindow(
        c.req.param("id"),
        Number.isFinite(before) && before > 0 ? before : undefined,
        { mediaByAddress: c.req.query("inlineMedia") !== "1" },
      ),
    );
  });

  app.get("/api/conversation/:id/updates", async (c) => {
    ensureAppServerEventSourceSubscribed();
    const offset = Number(c.req.query("offset"));
    return c.json(
      await getConversationMessageUpdates(
        c.req.param("id"),
        Number.isFinite(offset) && offset > 0 ? offset : 0,
        undefined,
        { mediaByAddress: true },
      ),
    );
  });

  /**
   * One image or audio item a message sent by address. The bytes, cached
   * for good (the address names its content); `format=json` answers
   * `{ dataUrl }` for the remote relay, which carries JSON only.
   */
  app.get("/api/conversation/:id/media/:hash", async (c) => {
    const sessionId = c.req.param("id");
    const hash = c.req.param("hash");
    const sequence = Number(c.req.query("sequence"));
    if (!/^[0-9a-f]{32}$/.test(hash) || !Number.isInteger(sequence))
      return c.json({ error: "Invalid media address" }, 400);
    const external = await resolveExternalSessionMedia(
      sessionId,
      sequence,
      hash,
    );
    if (external) {
      if (c.req.query("format") === "json") {
        return c.json({
          dataUrl: `data:${external.mimeType};base64,${external.bytes.toString("base64")}`,
        });
      }
      return c.body(new Uint8Array(external.bytes), 200, {
        "Content-Type": external.mimeType,
        "Cache-Control": "private, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      });
    }
    const dataUrl = await getConversationMedia(sessionId, sequence, hash);
    if (!dataUrl) return c.json({ error: "Media not found" }, 404);
    if (c.req.query("format") === "json") return c.json({ dataUrl });
    const comma = dataUrl.indexOf(",");
    const mimeType = dataUrl.slice(5, dataUrl.indexOf(";"));
    return c.body(Buffer.from(dataUrl.slice(comma + 1), "base64"), 200, {
      "Content-Type": mimeType,
      "Cache-Control": "private, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    });
  });

  app.get("/api/conversation/:id/window", async (c) => {
    const sessionId = c.req.param("id");
    const beforeOffsetParam = c.req.query("beforeOffset");
    const parsedBeforeOffset = beforeOffsetParam
      ? parseInt(beforeOffsetParam, 10)
      : NaN;
    const beforeOffset =
      Number.isFinite(parsedBeforeOffset) && parsedBeforeOffset >= 0
        ? parsedBeforeOffset
        : undefined;

    const maxBytesParam = c.req.query("maxBytes");
    const parsedMaxBytes = maxBytesParam
      ? parseInt(maxBytesParam, 10)
      : DEFAULT_CONVERSATION_RAW_CHUNK_MAX_BYTES;
    const maxBytes =
      Number.isFinite(parsedMaxBytes) && parsedMaxBytes > 0
        ? parsedMaxBytes
        : DEFAULT_CONVERSATION_RAW_CHUNK_MAX_BYTES;

    try {
      const window = await getConversationRawWindow(
        sessionId,
        beforeOffset,
        maxBytes,
      );
      return c.json(window satisfies ConversationRawWindowResponse);
    } catch (error) {
      if (!(error instanceof RestrictedConversationError)) throw error;
      return c.json({ error: error.message }, 409);
    }
  });

  app.get("/api/conversation/:id/stream", async (c) => {
    const sessionId = c.req.param("id");
    const offsetParam = c.req.query("offset");
    const parsedOffset = offsetParam ? parseInt(offsetParam, 10) : 0;
    let offset =
      Number.isFinite(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;

    return streamSSE(c, async (stream) => {
      let isConnected = true;
      let fileId: string | null = c.req.query("fileId") || null;
      let writeInFlight: Promise<void> | null = null;
      let writeRequested = false;
      let emitWhenEmptyRequested = false;
      const disconnectController = new AbortController();
      let reconcileTimer: ReturnType<typeof setInterval> | null = null;

      const writeConversationBatches = async (
        emitWhenEmpty: boolean,
      ): Promise<void> => {
        let firstBatch = true;

        while (isConnected) {
          const previousOffset = offset;
          const {
            messages: batchMessages,
            nextOffset: batchNextOffset,
            done,
            fileId: batchFileId,
            totalMessages,
          } = await (c.req.query("numbered") === "true"
            ? getConversationMessageUpdates(
                sessionId,
                offset,
                DEFAULT_CONVERSATION_STREAM_BATCH_MAX_BYTES,
                { mediaByAddress: true },
              )
            : getConversationStream(sessionId, offset, {
                maxPayloadBytes: DEFAULT_CONVERSATION_STREAM_BATCH_MAX_BYTES,
                skipToolNameBootstrap:
                  c.req.query("skipToolNameBootstrap") === "true",
              }));
          if (fileId && batchFileId && batchFileId !== fileId) {
            offset = 0;
            fileId = null;
            await stream.writeSSE({
              event: "reset",
              data: JSON.stringify({ sessionId }),
            });
            firstBatch = true;
            continue;
          }
          if (batchFileId) {
            fileId = batchFileId;
          }
          offset = batchNextOffset;

          if (
            (emitWhenEmpty && firstBatch) ||
            batchMessages.length > 0 ||
            batchNextOffset > previousOffset
          ) {
            await stream.writeSSE({
              event: "messages",
              data: JSON.stringify({
                messages: batchMessages,
                nextOffset: batchNextOffset,
                done,
                fileId: batchFileId,
                totalMessages,
              }),
            });
          }

          if (done || batchNextOffset <= previousOffset) {
            break;
          }

          firstBatch = false;
        }
      };

      const scheduleConversationWrite = async (
        emitWhenEmpty: boolean,
      ): Promise<void> => {
        writeRequested = true;
        emitWhenEmptyRequested ||= emitWhenEmpty;
        if (writeInFlight) {
          return writeInFlight;
        }

        writeInFlight = (async () => {
          while (isConnected && writeRequested) {
            writeRequested = false;
            const shouldEmitWhenEmpty = emitWhenEmptyRequested;
            emitWhenEmptyRequested = false;
            await writeConversationBatches(shouldEmitWhenEmpty);
          }
        })();

        try {
          await writeInFlight;
        } finally {
          writeInFlight = null;
        }
      };

      const cleanup = () => {
        if (!isConnected) {
          return;
        }
        isConnected = false;
        disconnectController.abort();
        offSessionChange(handleSessionChange);
        conversationWakeListeners.delete(handleSessionChange);
        if (reconcileTimer) {
          clearInterval(reconcileTimer);
          reconcileTimer = null;
        }
      };

      const handleSessionChange = async (changedSessionId: string) => {
        if (changedSessionId !== sessionId || !isConnected) {
          return;
        }

        try {
          await scheduleConversationWrite(false);
        } catch {
          cleanup();
        }
      };

      onSessionChange(handleSessionChange);
      conversationWakeListeners.add(handleSessionChange);
      ensureAppServerEventSourceSubscribed();
      reconcileTimer = setInterval(() => {
        void handleSessionChange(sessionId);
      }, CONVERSATION_RECONCILE_INTERVAL_MS);
      stream.onAbort(cleanup);
      c.req.raw.signal.addEventListener("abort", cleanup, { once: true });

      try {
        await scheduleConversationWrite(true);

        while (isConnected) {
          await stream.writeSSE({
            event: "heartbeat",
            data: JSON.stringify({ timestamp: Date.now() }),
          });
          await waitForAbortableTimeout(30000, disconnectController.signal);
        }
      } catch {
        // Connection closed
      } finally {
        cleanup();
      }
    });
  });

  app.get("/api/codex/models", async (c) => {
    try {
      const models = await getCodexAppServerClient().listModels();
      return c.json({ models });
    } catch (error) {
      return c.json(
        {
          error: toErrorMessage(error),
        },
        responseStatusForError(error),
      );
    }
  });

  app.post("/api/codex/models/fetch", async (c) => {
    try {
      const requestText = await c.req.text();
      const body = requestText
        ? (JSON.parse(requestText) as { cwd?: unknown })
        : {};
      const cwd = parseOptionalString(body?.cwd);
      if (body?.cwd !== undefined && cwd === undefined) {
        return c.json({ error: "cwd must be a string" }, 400);
      }

      const fetchProviderModels = getCodexAppServerClient().fetchProviderModels;
      if (!fetchProviderModels) {
        return c.json(
          { error: "Provider model discovery is unavailable" },
          503,
        );
      }
      const models = await fetchProviderModels(cwd);
      return c.json({ models });
    } catch (error) {
      return c.json(
        {
          error: toErrorMessage(error),
        },
        responseStatusForError(error),
      );
    }
  });

  app.get("/api/codex/collaboration-modes", async (c) => {
    try {
      const modes = await getCodexAppServerClient().listCollaborationModes();
      return c.json({ modes });
    } catch (error) {
      return c.json(
        {
          error: toErrorMessage(error),
        },
        responseStatusForError(error),
      );
    }
  });

  app.get("/api/codex/defaults", async (c) => {
    try {
      const defaults = await getCodexConfigDefaults();
      return c.json(defaults);
    } catch (error) {
      return c.json(
        {
          error: toErrorMessage(error),
        },
        responseStatusForError(error),
      );
    }
  });

  app.post("/api/codex/threads", async (c) => {
    try {
      const body = (await c.req.json()) as Partial<CreateCodexThreadRequest>;
      const cwd =
        typeof body.cwd === "string" ? normalizeCwdPath(body.cwd) : "";
      if (!cwd) {
        return c.json(
          {
            error: "cwd is required",
          },
          400,
        );
      }

      try {
        const cwdStats = await stat(cwd);
        if (!cwdStats.isDirectory()) {
          return c.json(
            {
              error: `Project path is not a directory: ${cwd}`,
            },
            400,
          );
        }
      } catch (error) {
        const errorCode =
          typeof error === "object" &&
          error !== null &&
          "code" in error &&
          typeof error.code === "string"
            ? error.code
            : null;

        if (errorCode === "ENOENT") {
          return c.json(
            {
              error: `Project path does not exist: ${cwd}`,
            },
            400,
          );
        }

        throw error;
      }

      const model = parseOptionalString(body.model);
      if (body.model !== undefined && model === undefined) {
        return c.json({ error: "model must be a string or null" }, 400);
      }

      const effort = parseOptionalEffort(body.effort);
      if (body.effort !== undefined && effort === undefined) {
        return c.json({ error: "effort is invalid" }, 400);
      }

      if (body.checkout !== undefined) {
        const checkout = parseSessionCheckout(body.checkout);
        const created = await createCheckoutThread({
          cwd,
          model,
          effort,
          checkout,
        });
        const worktreeParent = await resolveGitWorktreeParent(
          created.cwd || cwd,
        );
        return c.json({
          ...created,
          ...(worktreeParent ? { worktreeParent } : {}),
        });
      }
      const threadId = await getCodexAppServerClient().createThread({
        cwd,
        model,
        effort,
      });
      const worktreeParent = await resolveGitWorktreeParent(cwd);

      return c.json({
        threadId,
        ...(worktreeParent ? { worktreeParent } : {}),
      });
    } catch (error) {
      if (error instanceof CodexWorkspaceError)
        return c.json({ error: error.message }, error.status);
      if (error instanceof PluginError && error.code === "service-unavailable")
        return c.json({ error: error.message }, 503);
      return c.json(
        {
          error: toErrorMessage(error),
        },
        responseStatusForError(error),
      );
    }
  });

  app.post("/api/codex/threads/summaries", async (c) => {
    try {
      const client = getCodexAppServerClient();
      if (!client.getThreadSummary) {
        return c.json(
          {
            error: "Thread summaries are not available for this codex client",
          },
          503,
        );
      }

      const body = (await c.req.json()) as Partial<CodexThreadSummariesRequest>;
      if (!Array.isArray(body.threadIds)) {
        return c.json({ error: "threadIds must be an array" }, 400);
      }

      const threadIds = [...new Set(body.threadIds)]
        .filter((value): value is string => typeof value === "string")
        .map((value) => value.trim())
        .filter((value) => value.length > 0);

      if (threadIds.length === 0) {
        const empty: CodexThreadSummariesResponse = { threads: [] };
        return c.json(empty);
      }

      const results = await Promise.allSettled(
        threadIds.map((threadId) => client.getThreadSummary!(threadId)),
      );
      const threads = results
        .filter(
          (result): result is PromiseFulfilledResult<CodexThreadSummary> =>
            result.status === "fulfilled",
        )
        .map((result) => result.value);

      const response: CodexThreadSummariesResponse = {
        threads,
      };
      return c.json(response);
    } catch (error) {
      return c.json(
        {
          error: toErrorMessage(error),
        },
        responseStatusForError(error),
      );
    }
  });

  app.post("/api/codex/threads/:id/name", async (c) => {
    const threadId = c.req.param("id")?.trim();
    if (!threadId) {
      return c.json({ error: "thread id is required" }, 400);
    }

    try {
      const client = getCodexAppServerClient();
      if (!client.setThreadName) {
        return c.json(
          {
            error: "Thread rename is not available for this codex client",
          },
          503,
        );
      }

      const body = (await c.req.json()) as Partial<CodexThreadNameSetRequest>;
      const name = typeof body.name === "string" ? body.name.trim() : "";
      if (!name) {
        return c.json({ error: "name is required" }, 400);
      }

      await client.setThreadName(threadId, name);
      const response: CodexThreadNameSetResponse = {
        ok: true,
      };
      return c.json(response);
    } catch (error) {
      return c.json(
        {
          error: toErrorMessage(error),
        },
        responseStatusForError(error),
      );
    }
  });

  app.post("/api/codex/threads/:id/fork", async (c) => {
    const threadId = c.req.param("id")?.trim();
    if (!threadId) {
      return c.json({ error: "thread id is required" }, 400);
    }

    try {
      const client = getCodexAppServerClient();
      if (!client.forkThread) {
        return c.json(
          {
            error: "Thread fork is not available for this codex client",
          },
          503,
        );
      }

      const thread = await client.forkThread(threadId);
      const response: CodexThreadForkResponse = {
        thread,
      };
      return c.json(response);
    } catch (error) {
      return c.json(
        {
          error: toErrorMessage(error),
        },
        responseStatusForError(error),
      );
    }
  });

  app.get("/api/codex/threads/:id/side", async (c) => {
    const threadId = c.req.param("id")?.trim();
    if (!threadId) return c.json({ error: "thread id is required" }, 400);
    try {
      ensureAppServerEventSourceSubscribed();
      const client = getCodexAppServerClient();
      return c.json({
        threads: (await client.listSideChats?.(threadId)) ?? [],
      });
    } catch (error) {
      return c.json(
        { error: toErrorMessage(error) },
        responseStatusForError(error),
      );
    }
  });

  app.post("/api/codex/threads/:id/side", async (c) => {
    const threadId = c.req.param("id")?.trim();
    if (!threadId) {
      return c.json({ error: "thread id is required" }, 400);
    }

    try {
      ensureAppServerEventSourceSubscribed();
      const client = getCodexAppServerClient();
      if (client.startSideChat) {
        const thread = await client.startSideChat(threadId);
        return c.json({
          thread,
          parentThreadId: threadId,
        } satisfies CodexThreadSideStartResponse);
      }
      if (!client.forkThread) {
        return c.json(
          {
            error: "Thread fork is not available for this codex client",
          },
          503,
        );
      }
      if (!client.injectThreadItems) {
        return c.json(
          {
            error: "Side conversations are not available for this codex client",
          },
          503,
        );
      }

      const thread = await client.forkThread(threadId);
      await client.injectThreadItems(thread.threadId, sideConversationItems());
      const response: CodexThreadSideStartResponse = {
        thread,
        parentThreadId: threadId,
      };
      return c.json(response);
    } catch (error) {
      return c.json(
        {
          error: toErrorMessage(error),
        },
        responseStatusForError(error),
      );
    }
  });

  app.post("/api/codex/threads/:id/compact", async (c) => {
    const threadId = c.req.param("id")?.trim();
    if (!threadId) {
      return c.json({ error: "thread id is required" }, 400);
    }

    try {
      const client = getCodexAppServerClient();
      if (!client.compactThread) {
        return c.json(
          {
            error: "Thread compact is not available for this codex client",
          },
          503,
        );
      }

      await client.compactThread(threadId);
      const response: CodexThreadCompactResponse = {
        ok: true,
      };
      return c.json(response);
    } catch (error) {
      return c.json(
        {
          error: toErrorMessage(error),
        },
        responseStatusForError(error),
      );
    }
  });

  app.post("/api/codex/threads/:id/archive", async (c) => {
    const threadId = c.req.param("id")?.trim();
    if (!threadId) {
      return c.json({ error: "thread id is required" }, 400);
    }

    try {
      const client = getCodexAppServerClient();
      if (!client.archiveThread) {
        return c.json(
          {
            error: "Thread archive is not available for this codex client",
          },
          503,
        );
      }

      await client.archiveThread(threadId);
      await archiveSession(threadId);
      emitSessionsRemoved({
        sessionIds: [threadId],
        actorClientId: null,
        timestampMs: Date.now(),
      });
      const response: CodexThreadArchiveResponse = {
        ok: true,
      };
      return c.json(response);
    } catch (error) {
      return c.json(
        {
          error: toErrorMessage(error),
        },
        responseStatusForError(error),
      );
    }
  });

  app.get("/api/codex/threads/:id/goal", async (c) => {
    const threadId = c.req.param("id")?.trim();
    if (!threadId) {
      return c.json({ error: "thread id is required" }, 400);
    }

    try {
      const client = getCodexAppServerClient();
      if (!client.getThreadGoal) {
        return c.json(
          {
            error: "Thread goal is not available for this codex client",
          },
          503,
        );
      }

      const goal = await client.getThreadGoal(threadId);
      const response: CodexThreadGoalGetResponse = {
        goal,
      };
      return c.json(response);
    } catch (error) {
      return c.json(
        {
          error: toErrorMessage(error),
        },
        responseStatusForError(error),
      );
    }
  });

  app.post("/api/codex/threads/:id/goal", async (c) => {
    const threadId = c.req.param("id")?.trim();
    if (!threadId) {
      return c.json({ error: "thread id is required" }, 400);
    }

    try {
      const client = getCodexAppServerClient();
      if (!client.setThreadGoal) {
        return c.json(
          {
            error: "Thread goal is not available for this codex client",
          },
          503,
        );
      }

      const body = (await c.req.json()) as Partial<CodexThreadGoalSetRequest>;
      const objective =
        body.objective === null
          ? null
          : typeof body.objective === "string"
            ? body.objective.trim()
            : undefined;
      const status =
        body.status === null
          ? null
          : isCodexThreadGoalStatus(body.status)
            ? body.status
            : undefined;

      if (body.objective !== undefined && objective !== null && !objective) {
        return c.json({ error: "goal objective is required" }, 400);
      }
      if (body.status !== undefined && status === undefined) {
        return c.json({ error: "invalid goal status" }, 400);
      }
      if (
        body.tokenBudget !== undefined &&
        body.tokenBudget !== null &&
        (typeof body.tokenBudget !== "number" ||
          !Number.isFinite(body.tokenBudget) ||
          body.tokenBudget < 0)
      ) {
        return c.json({ error: "invalid goal token budget" }, 400);
      }
      if (
        objective === undefined &&
        status === undefined &&
        body.tokenBudget === undefined
      ) {
        return c.json({ error: "goal update is required" }, 400);
      }

      const goal = await client.setThreadGoal({
        threadId,
        ...(objective !== undefined ? { objective } : {}),
        ...(status !== undefined ? { status } : {}),
        ...(body.tokenBudget !== undefined
          ? { tokenBudget: body.tokenBudget }
          : {}),
      });
      const response: CodexThreadGoalSetResponse = {
        goal,
      };
      return c.json(response);
    } catch (error) {
      return c.json(
        {
          error: toErrorMessage(error),
        },
        responseStatusForError(error),
      );
    }
  });

  app.delete("/api/codex/threads/:id/goal", async (c) => {
    const threadId = c.req.param("id")?.trim();
    if (!threadId) {
      return c.json({ error: "thread id is required" }, 400);
    }

    try {
      const client = getCodexAppServerClient();
      if (!client.clearThreadGoal) {
        return c.json(
          {
            error: "Thread goal is not available for this codex client",
          },
          503,
        );
      }

      const cleared = await client.clearThreadGoal(threadId);
      const response: CodexThreadGoalClearResponse = {
        cleared,
      };
      return c.json(response);
    } catch (error) {
      return c.json(
        {
          error: toErrorMessage(error),
        },
        responseStatusForError(error),
      );
    }
  });

  app.get("/api/codex/threads/:id/agent-threads", async (c) => {
    const threadId = c.req.param("id")?.trim();
    if (!threadId) {
      return c.json({ error: "thread id is required" }, 400);
    }

    try {
      const client = getCodexAppServerClient();
      const threads = await listStrictDescendantThreads(client, threadId);

      const response: CodexThreadAgentListResponse = {
        threads,
      };
      return c.json(response);
    } catch (error) {
      return c.json(
        {
          error: toErrorMessage(error),
        },
        responseStatusForError(error),
      );
    }
  });

  app.get("/api/codex/threads/:id/agent-wait-config", async (c) => {
    const controllerThreadId = c.req.param("id")?.trim();
    if (!controllerThreadId) {
      return c.json({ error: "controller thread id is required" }, 400);
    }

    try {
      const client = getCodexAppServerClient();
      const controllerSummary = client.getThreadSummary
        ? await client.getThreadSummary(controllerThreadId)
        : null;
      const config = await readCodexAgentWaitConfig(
        client,
        controllerSummary?.cwd ?? null,
      );
      return c.json(config);
    } catch (error) {
      return c.json(
        {
          error: toErrorMessage(error),
        },
        responseStatusForError(error),
      );
    }
  });

  app.post("/api/codex/threads/:id/agent-actions", async (c) => {
    const controllerThreadId = c.req.param("id")?.trim();
    if (!controllerThreadId) {
      return c.json({ error: "controller thread id is required" }, 400);
    }

    try {
      const body =
        (await c.req.json()) as Partial<CodexThreadAgentActionRequest>;
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return c.json({ error: "request body must be an object" }, 400);
      }

      if (!isCodexAgentAction(body.action)) {
        return c.json({ error: "action is invalid" }, 400);
      }

      const targetThreadId =
        typeof body.targetThreadId === "string"
          ? body.targetThreadId.trim()
          : "";
      if (!targetThreadId) {
        return c.json({ error: "targetThreadId is required" }, 400);
      }

      const message =
        typeof body.message === "string" ? body.message.trim() : "";
      if (
        (body.action === "send_message" || body.action === "followup_task") &&
        !message
      ) {
        return c.json({ error: "message is required for this action" }, 400);
      }
      if (body.message !== undefined && typeof body.message !== "string") {
        return c.json({ error: "message must be a string" }, 400);
      }

      const client = getCodexAppServerClient();
      let controllerSummary: CodexThreadSummary | null = null;
      if (client.getThreadSummary) {
        controllerSummary = await client.getThreadSummary(controllerThreadId);
        if (controllerSummary.canAcceptDirectInput === false) {
          return c.json(
            {
              error:
                "This sub-agent is controlled by its parent. Direct input is disabled.",
            },
            403,
          );
        }
      }

      const waitConfig =
        body.action === "wait"
          ? await readCodexAgentWaitConfig(
              client,
              controllerSummary?.cwd ?? null,
            )
          : DEFAULT_CODEX_AGENT_WAIT_CONFIG;
      const timeoutMs =
        body.timeoutMs === undefined
          ? waitConfig.defaultTimeoutMs
          : body.timeoutMs;
      if (
        body.action === "wait" &&
        (typeof timeoutMs !== "number" ||
          !Number.isInteger(timeoutMs) ||
          timeoutMs < waitConfig.minTimeoutMs ||
          timeoutMs > waitConfig.maxTimeoutMs)
      ) {
        return c.json(
          {
            error: `timeoutMs must be an integer between ${waitConfig.minTimeoutMs} and ${waitConfig.maxTimeoutMs}`,
          },
          400,
        );
      }

      const descendants = await listStrictDescendantThreads(
        client,
        controllerThreadId,
      );
      const target = descendants.find(
        (thread) => thread.threadId === targetThreadId,
      );
      if (!target) {
        return c.json(
          { error: "target thread is not a descendant of the controller" },
          404,
        );
      }

      const instruction = buildCodexAgentActionInstruction({
        action: body.action,
        target,
        ...(message ? { message } : {}),
        ...(body.action === "wait" ? { timeoutMs } : {}),
      });
      const result = await client.sendMessage({
        threadId: controllerThreadId,
        text: instruction,
      });

      for (const listener of conversationWakeListeners) {
        listener(controllerThreadId);
      }

      const response: CodexThreadAgentActionResponse = {
        ok: true,
        action: body.action,
        controllerThreadId,
        targetThreadId,
        turnId: result.turnId,
      };
      return c.json(response);
    } catch (error) {
      return c.json(
        {
          error: toErrorMessage(error),
        },
        responseStatusForError(error),
      );
    }
  });

  registerBackgroundTerminalRoutes(app, {
    subscribe: ensureAppServerEventSourceSubscribed,
  });
  registerOperationalNotificationRoutes(app);
  registerNativeWorkflowRoutes(app, {
    subscribe: ensureAppServerEventSourceSubscribed,
  });
  registerThreadQueueRoutes(app, {
    subscribe: ensureAppServerEventSourceSubscribed,
    wake: (id) => {
      for (const listener of conversationWakeListeners) listener(id);
    },
  });
  registerExtensionRoutes(app, {
    subscribe: ensureAppServerEventSourceSubscribed,
  });
  const officeProxy = createOfficeProxy({
    enabled: () => !remoteServerUrl,
    target: async () => {
      const service = pluginHost.services.resolve(SPRITECUBBY_PLUGIN_ID, {
        kind: "plugin",
        pluginId: "codex-deck.host",
      });
      return service
        ? await (
            service.proxyTarget as () => Promise<OfficeProxyTarget | null>
          )()
        : null;
    },
  });
  officeProxy.register(app);
  registerPluginRoutes(app, {
    host: pluginHost,
    firstMessage: pluginFirstMessage,
    deckDir: join(getCodexDir(), "codex-deck"),
    homeId: pluginHost.home.id,
    homes: () =>
      pluginCodexHomes().map((home) => ({
        id: home.id,
        label: home.label,
        path: home.path,
      })),
    ingest: pluginIngest,
  });
  registerIdeContextRoutes(app);
  registerMcpAppRoutes(app, {
    subscribe: ensureAppServerEventSourceSubscribed,
  });
  registerWorkspaceRoutes(app, {
    subscribe: ensureAppServerEventSourceSubscribed,
  });
  registerRealtimeVoiceRoutes(app, {
    subscribe: ensureAppServerEventSourceSubscribed,
  });
  registerOrganizationRoutes(app, {
    subscribe: ensureAppServerEventSourceSubscribed,
  });
  registerReviewRoutes(app, {
    subscribe: ensureAppServerEventSourceSubscribed,
    wake: (id) => {
      for (const listener of conversationWakeListeners) listener(id);
    },
  });
  registerThreadHistoryRoutes(app, {
    subscribe: ensureAppServerEventSourceSubscribed,
    wake: (id) => {
      for (const listener of conversationWakeListeners) listener(id);
    },
  });
  registerSessionApiRoutes(app, {
    currentHomeId: () => pluginHost.home.id,
    mainHomeId: MAIN_CODEX_HOME_ID,
    listHomes: async () => [
      ...pluginCodexHomes().map((home) => ({
        ...toCodexHomeDescriptor(home),
        path: home.path,
      })),
      ...(await llm.providers()),
      ...(await agentOrigins()),
    ],
    agents: agentsService,
    llm,
    pluginHost,
    firstMessage: pluginFirstMessage,
    ingest: pluginIngest,
    subscribeAppServer: ensureAppServerEventSourceSubscribed,
    onAppServerEvent: (listener) => {
      ensureAppServerEventSourceSubscribed();
      appServerEventListeners.add(listener);
      return () => {
        appServerEventListeners.delete(listener);
      };
    },
    wakeConversation: (id) => {
      for (const listener of conversationWakeListeners) listener(id);
    },
    emitSessionsRemoved,
    internalFetch: (request) => Promise.resolve(app.fetch(request)),
  });

  app.post("/api/codex/threads/:id/messages", async (c) => {
    const threadId = c.req.param("id")?.trim();
    if (!threadId) {
      return c.json({ error: "thread id is required" }, 400);
    }

    try {
      const client = getCodexAppServerClient();
      const body = (await c.req.json()) as Partial<SendCodexMessageRequest>;
      const inputItems = parseSendMessageInputItems(body.input);
      if (body.input !== undefined && inputItems === undefined) {
        return c.json({ error: "input is invalid" }, 400);
      }
      const text = typeof body.text === "string" ? body.text.trim() : "";
      const input =
        inputItems && inputItems.length > 0
          ? inputItems
          : text
            ? [{ type: "text", text } satisfies SendCodexMessageInputItem]
            : [];
      if (input.length === 0) {
        return c.json({ error: "text or input is required" }, 400);
      }

      const cwd = parseOptionalString(body.cwd);
      if (body.cwd !== undefined && cwd === undefined) {
        return c.json({ error: "cwd must be a string" }, 400);
      }
      const normalizedCwd =
        typeof cwd === "string" ? normalizeCwdPath(cwd) : cwd;

      const model = parseOptionalString(body.model);
      if (body.model !== undefined && model === undefined) {
        return c.json({ error: "model must be a string or null" }, 400);
      }

      const effort = parseOptionalEffort(body.effort);
      if (body.effort !== undefined && effort === undefined) {
        return c.json({ error: "effort is invalid" }, 400);
      }

      const serviceTier = parseOptionalServiceTier(body.serviceTier);
      if (body.serviceTier !== undefined && serviceTier === undefined) {
        return c.json({ error: "serviceTier is invalid" }, 400);
      }

      if (serviceTier) {
        const availableModels = await client.listModels();
        const requestedModel = model || body.collaborationMode?.settings?.model;
        const selectedModel =
          availableModels.find((entry) => entry.id === requestedModel) ??
          (!requestedModel
            ? availableModels.find((entry) => entry.isDefault)
            : undefined);
        if (!serviceTierAvailable(selectedModel, serviceTier))
          return c.json(
            { error: "serviceTier is unavailable for this model or policy" },
            400,
          );
      }

      const collaborationMode = parseOptionalCollaborationMode(
        body.collaborationMode,
      );
      if (
        body.collaborationMode !== undefined &&
        collaborationMode === undefined
      ) {
        return c.json({ error: "collaborationMode is invalid" }, 400);
      }

      const outputSchema = parseOutputSchemaInput(body.outputSchema);
      if (!outputSchema.ok) {
        return c.json({ error: outputSchema.error }, 400);
      }

      let threadCwd: string | null = null;
      if (client.getThreadSummary) {
        const threadSummary = await client.getThreadSummary(threadId);
        if (threadSummary.canAcceptDirectInput === false) {
          return c.json(
            {
              error:
                "This sub-agent is controlled by its parent. Direct input is disabled.",
            },
            403,
          );
        }
        threadCwd = threadSummary.cwd?.trim() || null;
      }

      if (
        body.beforeFirstMessageHookJobId !== undefined &&
        (typeof body.beforeFirstMessageHookJobId !== "string" ||
          body.beforeFirstMessageHookJobId.length > 128)
      ) {
        return c.json({ error: "beforeFirstMessageHookJobId is invalid" }, 400);
      }
      // The browser names a finished first-message job; its developer context
      // and base instructions are taken from the server, once.
      const hookResult = body.beforeFirstMessageHookJobId
        ? pluginFirstMessage.claim(body.beforeFirstMessageHookJobId, threadId)
        : null;
      const hookContext = hookResult?.context.length
        ? { [FIRST_MESSAGE_CONTEXT_KEY]: hookResult.context.join("\n\n") }
        : null;

      // A system prompt is fixed when a thread starts, so a hook that sets one
      // moves the still-empty session to a new thread started with it.
      let targetThreadId = threadId;
      if (hookResult?.baseInstructions) {
        if (!client.replaceEmptyThread) {
          return c.json(
            { error: "This server cannot set a session's system prompt." },
            501,
          );
        }
        const replacementCwd = normalizedCwd || threadCwd;
        if (!replacementCwd) {
          return c.json(
            { error: "The session's working directory is unknown." },
            400,
          );
        }
        targetThreadId = await client.replaceEmptyThread(threadId, {
          cwd: replacementCwd,
          ...(model ? { model } : {}),
          ...(effort ? { effort } : {}),
          baseInstructions: hookResult.baseInstructions,
        });
        // Plugins keyed records and status to the empty thread's ID.
        pluginIngest.threadReplaced(targetThreadId, threadId);
      }

      // Codex CLI `/ide`: fetch fresh IDE context for this turn.
      const withIdeContext =
        body.ideContext === true
          ? await applyIdeContextForSend(input, normalizedCwd || threadCwd)
          : null;

      // A plugin may have the session compacted before this message (for a
      // provider that refuses long sessions). The message then waits in the
      // shared queue, which carries only its text and images, so only plain
      // messages for the thread as it is qualify.
      const queueInput = input.filter(
        (item): item is CodexQueueInputItem =>
          item.type === "text" || item.type === "image",
      );
      if (
        body.allowCompactFirst === true &&
        client.compactThenQueueMessage &&
        queueInput.length === input.length &&
        targetThreadId === threadId &&
        !hookResult &&
        !withIdeContext &&
        !outputSchema.value &&
        body.steerActiveTurn !== true &&
        (!normalizedCwd ||
          (threadCwd !== null &&
            (await sameDirectory(normalizeCwdPath(threadCwd), normalizedCwd))))
      ) {
        const plan = await planMessageSend(pluginHost, {
          threadId,
          text: queueInput
            .map((item) => (item.type === "text" ? item.text : ""))
            .filter(Boolean)
            .join("\n"),
          imageCount: queueInput.filter((item) => item.type === "image").length,
        });
        const item = plan
          ? await client.compactThenQueueMessage({
              threadId,
              input: queueInput,
              clientUserMessageId: randomUUID(),
              ...(normalizedCwd ? { cwd: normalizedCwd } : {}),
              ...(model !== undefined ? { model } : {}),
              ...(serviceTier !== undefined ? { serviceTier } : {}),
              ...(effort !== undefined ? { effort } : {}),
              ...(collaborationMode !== undefined ? { collaborationMode } : {}),
            })
          : null;
        if (plan && item) {
          for (const listener of conversationWakeListeners) {
            listener(threadId);
          }
          const response: SendCodexMessageResponse = {
            ok: true,
            turnId: null,
            queuedAfterCompaction: { item, reason: plan.reason },
          };
          return c.json(response);
        }
      }

      const result = await client.sendMessage({
        threadId: targetThreadId,
        input: withIdeContext?.input ?? input,
        ...(normalizedCwd ? { cwd: normalizedCwd } : {}),
        ...(model !== undefined ? { model } : {}),
        ...(serviceTier !== undefined ? { serviceTier } : {}),
        ...(effort !== undefined ? { effort } : {}),
        ...(collaborationMode !== undefined ? { collaborationMode } : {}),
        ...(body.steerActiveTurn === true ? { steerActiveTurn: true } : {}),
        ...(body.steerActiveTurn === true &&
        typeof body.expectedTurnId === "string" &&
        body.expectedTurnId.trim()
          ? { expectedTurnId: body.expectedTurnId.trim() }
          : {}),
        ...(outputSchema.value ? { outputSchema: outputSchema.value } : {}),
        ...(hookContext ? { additionalContext: hookContext } : {}),
      });

      for (const listener of conversationWakeListeners) {
        listener(targetThreadId);
      }

      const response: SendCodexMessageResponse = {
        ok: true,
        turnId: result.turnId,
        ...(result.steered ? { steered: true } : {}),
        ...(withIdeContext ? { ideContext: withIdeContext.ideContext } : {}),
        ...(targetThreadId !== threadId
          ? { threadId: targetThreadId, replacedThreadId: threadId }
          : {}),
      };
      return c.json(response);
    } catch (error) {
      return c.json(
        {
          error: toErrorMessage(error),
        },
        responseStatusForError(error),
      );
    }
  });

  // Whether another app has the session open: known once a send or Start
  // was refused. Reading it never opens the session here.
  app.get("/api/codex/threads/:id/writer", (c) => {
    const threadId = c.req.param("id")?.trim();
    if (!threadId) {
      return c.json({ error: "thread id is required" }, 400);
    }
    const response: CodexThreadWriterResponse = {
      threadId,
      heldElsewhere:
        getCodexAppServerClient().isThreadHeldElsewhere?.(threadId) ?? false,
    };
    return c.json(response);
  });

  // Codex CLI's "R to retry": open the session here again.
  app.post("/api/codex/threads/:id/writer/retry", async (c) => {
    const threadId = c.req.param("id")?.trim();
    if (!threadId) {
      return c.json({ error: "thread id is required" }, 400);
    }
    const client = getCodexAppServerClient();
    if (!client.holdThread) {
      return c.json({ error: "This server cannot open sessions." }, 501);
    }
    try {
      await client.holdThread(threadId);
      const response: CodexThreadWriterResponse = {
        threadId,
        heldElsewhere: client.isThreadHeldElsewhere?.(threadId) ?? false,
      };
      return c.json(response);
    } catch (error) {
      return c.json(
        { error: toErrorMessage(error) },
        responseStatusForError(error),
      );
    }
  });

  app.get("/api/codex/threads/:id/state", async (c) => {
    const threadId = c.req.param("id")?.trim();
    if (!threadId) {
      return c.json({ error: "thread id is required" }, 400);
    }

    const requestedTurnIdRaw = c.req.query("turnId");
    const requestedTurnId =
      typeof requestedTurnIdRaw === "string" && requestedTurnIdRaw.trim()
        ? requestedTurnIdRaw.trim()
        : null;
    const includeStatusDetails = c.req.query("includeStatusDetails") === "true";

    try {
      const state = await getCodexAppServerClient().getThreadState(
        threadId,
        requestedTurnId,
      );
      let statusDetails: CodexThreadStateResponse["statusDetails"] = null;
      if (
        includeStatusDetails &&
        typeof getCodexAppServerClient().getThreadLiveStatus === "function"
      ) {
        try {
          const liveStatus =
            await getCodexAppServerClient().getThreadLiveStatus!(threadId);
          statusDetails = {
            authMode: liveStatus.authMode,
            fastMode: liveStatus.fastMode,
            serviceTier: liveStatus.serviceTier,
            provider: liveStatus.showProviderDetails
              ? {
                  id: liveStatus.providerId,
                  url: liveStatus.providerUrl,
                  apiKeyMasked: liveStatus.apiKeyMasked,
                }
              : null,
          };
        } catch (statusError) {
          console.warn(
            `[codex-deck] degraded live status details for ${threadId}: ${toErrorMessage(statusError)}`,
          );
        }
      }
      let response: CodexThreadStateResponse = {
        threadId: state.threadId,
        activeTurnId: state.activeTurnId,
        isGenerating: state.isGenerating,
        requestedTurnId: state.requestedTurnId,
        requestedTurnStatus: state.requestedTurnStatus,
        statusDetails,
      };

      const hasAmbiguousGeneratingState =
        response.isGenerating &&
        response.activeTurnId === null &&
        response.requestedTurnStatus !== "inProgress";
      if (!response.isGenerating || hasAmbiguousGeneratingState) {
        const waitState = await getSessionWaitStateSafe(threadId);
        if (waitState.isWaiting) {
          logWaitModeDetected(
            "thread-state-fallback",
            threadId,
            requestedTurnId,
            waitState.activeTurnId,
            waitState.danglingTurnIds,
          );

          const requestedTurnStatus =
            response.requestedTurnStatus ??
            (requestedTurnId &&
            waitState.danglingTurnIds.includes(requestedTurnId)
              ? "inProgress"
              : null);

          response = {
            ...response,
            activeTurnId: response.activeTurnId ?? waitState.activeTurnId,
            isGenerating: true,
            requestedTurnStatus,
          };
        } else if (hasAmbiguousGeneratingState) {
          response = {
            ...response,
            activeTurnId: null,
            isGenerating: false,
          };
        }
      }

      return c.json(response);
    } catch (error) {
      if (
        isThreadStateUnavailableError(error) ||
        error instanceof CodexAppServerRpcError ||
        error instanceof CodexAppServerTransportError
      ) {
        console.warn(
          `[codex-deck] degraded thread state response for ${threadId}: ${toErrorMessage(error)}`,
        );
        const waitState = await getSessionWaitStateSafe(threadId);
        if (waitState.isWaiting) {
          logWaitModeDetected(
            "degraded-thread-state",
            threadId,
            requestedTurnId,
            waitState.activeTurnId,
            waitState.danglingTurnIds,
          );
        }

        const response: CodexThreadStateResponse = {
          threadId,
          activeTurnId: waitState.activeTurnId,
          isGenerating: waitState.isWaiting,
          requestedTurnId,
          requestedTurnStatus:
            requestedTurnId &&
            waitState.danglingTurnIds.includes(requestedTurnId)
              ? "inProgress"
              : null,
          statusDetails: null,
        };
        return c.json(response);
      }

      return c.json(
        {
          error: toErrorMessage(error),
        },
        responseStatusForError(error),
      );
    }
  });

  app.post("/api/codex/threads/:id/interrupt", async (c) => {
    const threadId = c.req.param("id")?.trim();
    if (!threadId) {
      return c.json({ error: "thread id is required" }, 400);
    }

    try {
      await getCodexAppServerClient().interruptThread(threadId);
      return c.json({ ok: true });
    } catch (error) {
      return c.json(
        {
          error: toErrorMessage(error),
        },
        responseStatusForError(error),
      );
    }
  });

  app.get("/api/codex/threads/:id/requests/elicitations", (c) => {
    ensureAppServerEventSourceSubscribed();
    const requests =
      getCodexAppServerClient().listPendingElicitations?.(c.req.param("id")) ??
      [];
    return c.json({ requests });
  });

  app.post(
    "/api/codex/threads/:id/requests/elicitations/:requestId/respond",
    async (c) => {
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return c.json(
          { error: "Invalid elicitation response: expected JSON" },
          400,
        );
      }
      try {
        const client = getCodexAppServerClient();
        if (!client.submitElicitation)
          return c.json({ error: "Elicitation is unavailable" }, 503);
        await client.submitElicitation(
          c.req.param("id"),
          c.req.param("requestId"),
          body as CodexElicitationResponse,
        );
        return c.json({ ok: true });
      } catch (error) {
        const message = toErrorMessage(error);
        if (message.includes("request not found"))
          return c.json({ error: message }, 404);
        if (message.includes("already in progress"))
          return c.json({ error: message }, 409);
        if (message.startsWith("Invalid elicitation response:"))
          return c.json({ error: message }, 400);
        return c.json({ error: message }, responseStatusForError(error));
      }
    },
  );

  app.get("/api/codex/threads/:id/requests/user-input", async (c) => {
    const threadId = c.req.param("id")?.trim();
    if (!threadId) {
      return c.json({ error: "thread id is required" }, 400);
    }

    try {
      const requests =
        getCodexAppServerClient().listPendingUserInputRequests(threadId);
      return c.json({ requests: requests as CodexUserInputRequest[] });
    } catch (error) {
      if (
        error instanceof CodexAppServerRpcError ||
        error instanceof CodexAppServerTransportError
      ) {
        console.warn(
          `[codex-deck] degraded user-input requests response for ${threadId}: ${toErrorMessage(error)}`,
        );
        return c.json({ requests: [] });
      }

      return c.json(
        {
          error: toErrorMessage(error),
        },
        responseStatusForError(error),
      );
    }
  });

  app.post(
    "/api/codex/threads/:id/requests/user-input/:requestId/respond",
    async (c) => {
      const threadId = c.req.param("id")?.trim();
      if (!threadId) {
        return c.json({ error: "thread id is required" }, 400);
      }

      const requestId = c.req.param("requestId")?.trim();
      if (!requestId) {
        return c.json({ error: "request id is required" }, 400);
      }

      try {
        const body =
          (await c.req.json()) as Partial<CodexUserInputResponsePayload>;
        if (
          !body ||
          typeof body !== "object" ||
          Array.isArray(body) ||
          !body.answers ||
          typeof body.answers !== "object" ||
          Array.isArray(body.answers)
        ) {
          return c.json({ error: "response.answers must be an object" }, 400);
        }

        const response: CodexUserInputResponsePayload = {
          answers: body.answers as CodexUserInputResponsePayload["answers"],
        };

        await getCodexAppServerClient().submitUserInput(
          threadId,
          requestId,
          response,
        );

        return c.json({ ok: true });
      } catch (error) {
        const message = toErrorMessage(error);
        const lowered = message.toLowerCase();
        if (lowered.includes("request not found")) {
          return c.json({ error: message }, 404);
        }
        if (lowered.includes("request response already in progress")) {
          return c.json({ error: message }, 409);
        }
        if (lowered.includes("response.answers")) {
          return c.json({ error: message }, 400);
        }

        return c.json(
          {
            error: message,
          },
          responseStatusForError(error),
        );
      }
    },
  );

  app.get("/api/codex/requests/pending", (c) => {
    try {
      const client = getCodexAppServerClient();
      const threads: CodexPendingThreadRequests[] =
        typeof client.listPendingRequestIdsByThread === "function"
          ? client.listPendingRequestIdsByThread()
          : [];
      return c.json({ threads } satisfies CodexPendingRequestsResponse);
    } catch (error) {
      console.warn(
        `[codex-deck] degraded pending requests response: ${toErrorMessage(error)}`,
      );
      return c.json({ threads: [] } satisfies CodexPendingRequestsResponse);
    }
  });

  app.get("/api/codex/threads/:id/requests/approvals", async (c) => {
    const threadId = c.req.param("id")?.trim();
    if (!threadId) {
      return c.json({ error: "thread id is required" }, 400);
    }

    try {
      const client = getCodexAppServerClient();
      if (typeof client.listPendingApprovalRequests !== "function") {
        return c.json({ requests: [] as CodexApprovalRequest[] });
      }

      const requests = client.listPendingApprovalRequests(threadId);
      return c.json({ requests: requests as CodexApprovalRequest[] });
    } catch (error) {
      if (
        error instanceof CodexAppServerRpcError ||
        error instanceof CodexAppServerTransportError
      ) {
        console.warn(
          `[codex-deck] degraded approval requests response for ${threadId}: ${toErrorMessage(error)}`,
        );
        return c.json({ requests: [] });
      }

      return c.json(
        {
          error: toErrorMessage(error),
        },
        responseStatusForError(error),
      );
    }
  });

  app.post(
    "/api/codex/threads/:id/requests/approvals/:requestId/respond",
    async (c) => {
      const threadId = c.req.param("id")?.trim();
      if (!threadId) {
        return c.json({ error: "thread id is required" }, 400);
      }

      const requestId = c.req.param("requestId")?.trim();
      if (!requestId) {
        return c.json({ error: "request id is required" }, 400);
      }

      try {
        const client = getCodexAppServerClient();
        if (typeof client.submitApproval !== "function") {
          return c.json({ error: "approval requests are not supported" }, 501);
        }

        const body =
          (await c.req.json()) as Partial<CodexApprovalResponsePayload>;
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          return c.json({ error: "response must be an object" }, 400);
        }

        const response: CodexApprovalResponsePayload = {
          ...(typeof body.decisionId === "string"
            ? { decisionId: body.decisionId }
            : {}),
          ...(body.grant === "allow" || body.grant === "deny"
            ? { grant: body.grant }
            : {}),
          ...(body.scope === "turn" || body.scope === "session"
            ? { scope: body.scope }
            : {}),
        };

        if (
          response.decisionId === undefined &&
          response.grant === undefined &&
          response.scope === undefined
        ) {
          return c.json(
            {
              error:
                "response.decisionId, response.grant, or response.scope is required",
            },
            400,
          );
        }

        await client.submitApproval(threadId, requestId, response);

        return c.json({ ok: true });
      } catch (error) {
        const message = toErrorMessage(error);
        const lowered = message.toLowerCase();
        if (lowered.includes("request not found")) {
          return c.json({ error: message }, 404);
        }
        if (
          lowered.includes("response.decisionid") ||
          lowered.includes("response.grant") ||
          lowered.includes("response.scope") ||
          lowered.includes("response must be an object")
        ) {
          return c.json({ error: message }, 400);
        }

        return c.json(
          {
            error: message,
          },
          responseStatusForError(error),
        );
      }
    },
  );

  registerDocRoutes(app, {
    host: pluginHost,
    homes: () => listOrigins(),
  });

  const webDistPath = getWebDistPath();

  registerWebAssets(app, webDistPath);

  app.get("/*", async (c) => {
    const indexPath = join(webDistPath, "index.html");
    try {
      const html = readFileSync(indexPath, "utf-8");
      c.header("Cache-Control", "no-cache");
      return c.html(html);
    } catch {
      return c.text("UI not found. Run 'pnpm build' first.", 404);
    }
  });

  const handleHistoryChange = () => {
    invalidateHistoryCache();
    recordSessionDeltaEvent({
      forceFullSnapshot: true,
    });
  };

  const handleSessionChange = (sessionId: string, filePath: string) => {
    void (async () => {
      const result = await syncSessionFileIndex(sessionId, filePath).catch(
        () => "updated" as const,
      );
      if (result === "removed") {
        pluginRolloutTurnEnds.forget(filePath);
        emitSessionsRemoved({
          sessionIds: [sessionId],
          actorClientId: null,
          timestampMs: Date.now(),
        });
        return;
      }

      recordSessionDeltaEvent({
        changedSessionIds: [sessionId],
      });
      // Like the session list, turn ends reach plugins only once they started.
      if (pluginSessionsTracking)
        await pluginRolloutTurnEnds
          .changed(sessionId, filePath)
          .catch((error) =>
            console.error("Plugin rollout turn ends failed:", error),
          );
    })();
  };

  onHistoryChange(handleHistoryChange);
  onSessionChange(handleSessionChange);

  startWatcher();

  let httpServer: ServerType | null = null;
  let remoteServerClient: RemoteServerClient | null = null;
  let initializationPromise: Promise<void> | null = null;
  // The host stops only after a start in progress has finished.
  let serverStopping = false;
  let pluginStartup: Promise<void> | null = null;
  const initialize = (): Promise<void> => {
    if (!initializationPromise) {
      initializationPromise = loadStorage().then(async () => {
        if (!serverStopping) {
          pluginStartup = (async () => {
            // The first listing is the baseline; later changes reach plugins.
            pluginIngest.sessionsListed(await getSessions());
            pluginSessionsTracking = true;
            await pluginHost.start();
          })().catch((error) => {
            // Codex Deck keeps serving sessions even when plugins cannot start.
            console.error("Plugins could not start:", error);
          });
          await pluginStartup;
        }
        await homeRuntimeManager?.startBackgroundHomes();
      });
      if (options.warmAppServer) {
        // The initial page requests these immediately. Start the app-server
        // work while storage builds its session index so neither path waits
        // for the other before the browser connects.
        const appServer = getCodexAppServerClient();
        void Promise.allSettled([
          Promise.resolve().then(() => appServer.listModels()),
          Promise.resolve().then(() => appServer.listCollaborationModes()),
        ]);
      }
    }
    return initializationPromise;
  };

  return {
    app,
    port,
    initialize,
    homeActivity,
    start: async () => {
      await initialize();
      httpServer = await new Promise<ServerType>((resolveServer, reject) => {
        const server = serve(
          {
            fetch: app.fetch,
            port,
            // Bind to IPv4 explicitly. In WSL, binding to Node's default "::"
            // can make localhost forwarding to Windows browsers unreliable.
            hostname,
          },
          () => {
            server.off("error", handleStartupError);
            resolveServer(server);
          },
        );
        const handleStartupError = (error: Error) => {
          reject(error);
        };
        server.once("error", handleStartupError);
      });
      officeProxy.attach(httpServer);
      const address = httpServer.address();
      const listeningPort =
        address && typeof address === "object" ? address.port : port;
      boundPort = listeningPort;
      const openUrl = `http://localhost:${dev ? devWebPort : listeningPort}/`;

      if (
        remoteServerUrl &&
        remoteUsername &&
        remotePassword &&
        remoteSetupToken &&
        remoteMachineId
      ) {
        remoteServerClient = new RemoteServerClient({
          serverUrl: remoteServerUrl,
          username: remoteUsername,
          password: remotePassword,
          setupToken: remoteSetupToken,
          machineId: remoteMachineId,
          codexDir: getCodexDir(),
          localPort: listeningPort,
          pinnedRealmId: remotePinnedRealmId,
          pinnedOpaqueServerPublicKey: remotePinnedOpaqueServerPublicKey,
          appFetch: async (request) => app.fetch(request),
          internalProxyAccessToken: internalRemoteProxyAccessToken,
        });
        await remoteServerClient.start();
        const firstLoginBootstrapUrl =
          remoteServerClient.getFirstLoginBootstrapUrl();
        if (firstLoginBootstrapUrl) {
          console.log(
            `[codex-deck remote] First-login URL (paste into web app Server URL field): ${firstLoginBootstrapUrl}`,
          );
        }
      }

      console.log(`\n  codex-deck is running at ${openUrl}\n`);
      if (!dev && shouldOpen) {
        open(openUrl).catch(console.error);
      }

      return httpServer;
    },
    /**
     * Stop the package plugin whose code raised an otherwise unhandled error.
     * Returns false when the error is not attributable to a plugin.
     */
    failPluginForError: (error: unknown): boolean => {
      const pluginId = pluginHost.attribute(error);
      if (!pluginId) return false;
      void pluginHost.failPlugin(pluginId, error).catch(() => {});
      return true;
    },
    stop: () => {
      serverStopping = true;
      homeActivity.dispose();
      officeProxy.close();
      pluginSessionsTracking = false;
      pluginFirstMessage.dispose();
      const pluginsStopped = (pluginStartup ?? Promise.resolve()).then(() =>
        pluginHost.stop(),
      );
      hoverSettingsRoutes.stop();
      removeAgentSessionResolver();
      removeAgentConversationResolver();
      removeAgentMediaResolver();
      offHistoryChange(handleHistoryChange);
      offSessionChange(handleSessionChange);
      if (unsubscribeAppServerEventSource) {
        unsubscribeAppServerEventSource();
        unsubscribeAppServerEventSource = null;
      }
      stopWatcher();
      void closeCodexAppServerClient();
      void closeLocalTerminalManager();
      void remoteServerClient?.stop();
      if (httpServer) {
        httpServer.close();
      }
      // Resolves once every forked Codex home runtime has exited.
      const runtimesStopped = homeRuntimeManager?.stop();
      return Promise.all([pluginsStopped, runtimesStopped]).then(() => {});
    },
  };
}
