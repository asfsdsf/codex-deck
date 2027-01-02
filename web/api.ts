import type { CodexBackgroundTerminal } from "@codex-deck/api";
import {
  FILES_ROUTES,
  GIT_ROUTES,
  HOOKS_ROUTES,
  TERMINAL_ROUTES,
  WORKFLOW_ROUTES,
} from "../builtin-plugins/panes/routes";
import type { CodexOperationalNotification } from "@codex-deck/api";
import type { CodexHookRun } from "@codex-deck/api";
import type { CodexMemoryStatus, CodexThreadMemory } from "@codex-deck/api";
import type { CodexReviewTarget, CodexReviewResult } from "@codex-deck/api";
import type {
  DiffGuideStartRequest,
  DiffGuideStartResponse,
  DiffGuideContentResponse,
  DiffGuideSummary,
  DiffGuideSourceResponse,
  ConversationMessage,
  CodexCollaborationModeOption,
  CodexThreadStateResponse,
  CodexThreadSummary,
  CodexThreadGoalClearResponse,
  CodexThreadGoalGetResponse,
  CodexThreadGoalSetRequest,
  CodexThreadGoalSetResponse,
  CodexThreadNameSetRequest,
  CodexThreadNameSetResponse,
  CodexThreadForkResponse,
  CodexThreadSideStartResponse,
  CodexThreadCompactResponse,
  CodexThreadArchiveResponse,
  CodexMemoriesResetResponse,
  CodexMemoriesSettingsResponse,
  CodexMemoriesSettingsWriteRequest,
  CodexMemoriesSettingsWriteResponse,
  CodexPetSelectionRequest,
  CodexPetSelectionResponse,
  CodexPetsResponse,
  CodexThreadAgentListResponse,
  CodexThreadAgentActionRequest,
  CodexThreadAgentActionResponse,
  CodexThreadSummariesRequest,
  CodexThreadSummariesResponse,
  CodexModelOption,
  CodexAgentWaitConfig,
  CodexConfigDefaultsResponse,
  CodexDeckConfigFileResponse,
  CodexDeckConfigWriteRequest,
  CodexDeckConfigWriteResponse,
  CodexDeckUpdateRequest,
  CodexDeckUpdateOutputResponse,
  CodexDeckUpdateResponse,
  CodexDeckUpdateStatusResponse,
  CodexHomeConfigFileResponse,
  CodexHomeConfigWriteResponse,
  CodexHomeDescriptor,
  CodexSessionContextResponse,
  DeleteTerminalResponse,
  DeleteWorkflowResponse,
  DeleteSessionOptions,
  DeleteSessionResponse,
  FixDanglingSessionResponse,
  EditConversationMessageResponse,
  SessionExistsResponse,
  SessionContentSearchResponse,
  SessionFileContentResponse,
  SessionFileSearchResponse,
  SessionGitActionRequest,
  SessionGitGraphResponse,
  SessionGitPatchResponse,
  SessionGitStatusResponse,
  SessionFileTreeResponse,
  SessionFileTreeNodesResponse,
  SessionHooksConfigWriteRequest,
  SessionHooksConfigWriteResponse,
  SessionHooksResponse,
  SessionSkillConfigWriteRequest,
  CreateWorkflowRequest,
  SystemContextResponse,
  WorkflowActionResponse,
  WorkflowBindSessionRequest,
  WorkflowControlMessageRequest,
  WorkflowCreateResponse,
  WorkflowDaemonStatusResponse,
  WorkflowDetailResponse,
  WorkflowSessionLookupResult,
  WorkflowLogResponse,
  WorkflowSessionLookupResponse,
  WorkflowSessionRoleSummary,
  WorkflowSessionRolesResponse,
  WorkflowSummary,
  SessionSkillConfigWriteResponse,
  SessionSkillsResponse,
  TerminalListResponse,
  TerminalSummary,
  TerminalBindingResponse,
  TerminalBindSessionRequest,
  TerminalSessionRoleSummary,
  TerminalSessionRolesResponse,
  CreateTerminalRequest,
  TerminalCommandResponse,
  TerminalInputResponse,
  TerminalInputRequest,
  TerminalPersistMessageActionRequest,
  TerminalPersistMessageActionResponse,
  TerminalChatActionRequest,
  TerminalChatActionResponse,
  TerminalResizeRequest,
  TerminalSnapshotResponse,
  SessionDiffMode,
  SessionDiffResponse,
  SessionTerminalRunOutputResponse,
  SessionTerminalRunsResponse,
  TranslateTextRequest,
  TranslateTextResponse,
  CreateCodexThreadRequest,
  CreateCodexThreadResponse,
  CodexUserInputRequest,
  CodexUserInputResponsePayload,
  CodexApprovalRequest,
  CodexPendingRequestsResponse,
  CodexPendingThreadRequests,
  CodexApprovalResponsePayload,
  SendCodexMessageInputItem,
  SendCodexMessageRequest,
  SendCodexMessageResponse,
  CodexThreadWriterResponse,
} from "@codex-deck/api";
import { getRemoteAuthHint } from "@zuoyehaoduoa/wire";
import type {
  RemoteMachineDescription,
  RemoteServerTrustPins,
} from "./remote-client";
export type { RemoteServerTrustPins };
export { subscribeCodexDeckUpdateOutput } from "./transport";
import {
  isRemoteLatencyLoggingEnabled as isRemoteLatencyLoggingEnabledTransport,
  notifyConversationMutation,
  notifyWorkflowMutation as notifyWorkflowMutationTransport,
  remoteClient,
  requestJson,
  requestCodexSnapshot,
  setRemoteLatencyLoggingEnabled as setRemoteLatencyLoggingEnabledTransport,
  subscribeConversationStream as subscribeTransportConversationStream,
  subscribeSessionsStream as subscribeTransportSessionsStream,
  subscribeTerminalsStream as subscribeTransportTerminalsStream,
  subscribeTerminalStream as subscribeTransportTerminalStream,
  subscribeWorkflowDaemonStatusStream as subscribeTransportWorkflowDaemonStatusStream,
  subscribeWorkflowDetailStream as subscribeTransportWorkflowDetailStream,
  subscribeWorkflowsStream as subscribeTransportWorkflowsStream,
} from "./transport";
import { readRemoteConversationSnapshot } from "./transport/remote";
import { requestTranslation } from "./transport/translation";
import { requestLocalJson } from "./transport/shared";
import { isAbsoluteFilePath } from "./path-utils";
import {
  addCodexHomeToApiUrl,
  getActiveCodexHomeId,
  pinCodexHomeToApiUrl,
} from "./codex-home-scope";
import type {
  ConversationStreamHandlers,
  ConversationStreamSubscriptionOptions,
  SessionsStreamHandlers,
  TerminalsStreamHandlers,
  TerminalStreamHandlers,
  TerminalStreamSubscriptionOptions,
  WorkflowDaemonStatusStreamHandlers,
  WorkflowDetailStreamHandlers,
  WorkflowsStreamHandlers,
} from "./transport";

export type {
  ConversationStreamBatch,
  ConversationStreamHandlers,
  ConversationStreamPhase,
  ConversationStreamSubscriptionOptions,
  SessionsStreamHandlers,
  TerminalsStreamHandlers,
  TerminalStreamHandlers,
  TerminalStreamSubscriptionOptions,
  WorkflowDaemonStatusStreamHandlers,
  WorkflowDetailStreamHandlers,
  WorkflowsStreamHandlers,
} from "./transport";
export type { RemoteMachineDescription } from "./remote-client";

interface CodexModelsResponse {
  models: CodexModelOption[];
}

interface CodexHomesResponse {
  homes: CodexHomeDescriptor[];
  mainHomeId: string;
  /** The Agents built-in runs in the main home. */
  agents: boolean;
}

export interface RemoteAdminSetupToken {
  id: string;
  label: string;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  lastUsedAt: number | null;
}

interface CodexCollaborationModesResponse {
  modes: CodexCollaborationModeOption[];
}

interface InterruptCodexThreadResponse {
  ok: boolean;
}

interface CodexUserInputRequestsResponse {
  requests: CodexUserInputRequest[];
}

interface CodexApprovalRequestsResponse {
  requests: CodexApprovalRequest[];
}

export async function getSystemContext(): Promise<SystemContextResponse> {
  return requestJson<SystemContextResponse>("/api/system/context");
}

export async function listCodexHomes(): Promise<CodexHomesResponse> {
  const response = await requestJson<CodexHomesResponse>("/api/codex-homes");
  return {
    homes: Array.isArray(response.homes) ? response.homes : [],
    mainHomeId:
      typeof response.mainHomeId === "string" && response.mainHomeId.trim()
        ? response.mainHomeId
        : "main",
    agents: response.agents === true,
  };
}

const CODEX_DECK_CONFIG_PREFETCH_TTL_MS = 30_000;
let preloadedCodexDeckConfig: {
  expiresAt: number;
  promise: Promise<CodexDeckConfigFileResponse>;
} | null = null;

// Config belongs to the connected CLI, not the selected Codex home. Drop
// prefetches on login, logout, and machine changes, including in-flight reads.
remoteClient.subscribe(() => {
  preloadedCodexDeckConfig = null;
});

function loadCodexDeckConfig() {
  if (
    preloadedCodexDeckConfig &&
    preloadedCodexDeckConfig.expiresAt > Date.now()
  ) {
    return preloadedCodexDeckConfig;
  }

  const entry = {
    expiresAt: Date.now() + CODEX_DECK_CONFIG_PREFETCH_TTL_MS,
    promise: requestJson<CodexDeckConfigFileResponse>("/api/codex-deck/config"),
  };
  preloadedCodexDeckConfig = entry;
  void entry.promise.catch(() => {
    if (preloadedCodexDeckConfig === entry) {
      preloadedCodexDeckConfig = null;
    }
  });
  return entry;
}

export function preloadCodexDeckConfig(): void {
  loadCodexDeckConfig();
}

export async function getCodexDeckConfig(options?: {
  refresh?: boolean;
}): Promise<CodexDeckConfigFileResponse> {
  if (options?.refresh) {
    preloadedCodexDeckConfig = null;
  }
  const entry = loadCodexDeckConfig();

  try {
    return await entry.promise;
  } finally {
    if (preloadedCodexDeckConfig === entry) {
      preloadedCodexDeckConfig = null;
    }
  }
}

export async function applyCodexDeckConfig(
  input: CodexDeckConfigWriteRequest,
): Promise<CodexDeckConfigWriteResponse> {
  preloadedCodexDeckConfig = null;
  try {
    return await requestJson<CodexDeckConfigWriteResponse>(
      "/api/codex-deck/config",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(input),
      },
    );
  } finally {
    preloadedCodexDeckConfig = null;
  }
}

function codexHomeConfigUrl(homeId: string): string {
  return `/api/codex-deck/config/homes/${encodeURIComponent(homeId)}`;
}

/** An additional Codex home's own settings file. */
export async function getCodexHomeConfig(
  homeId: string,
): Promise<CodexHomeConfigFileResponse> {
  return requestJson<CodexHomeConfigFileResponse>(codexHomeConfigUrl(homeId));
}

export async function applyCodexHomeConfig(
  homeId: string,
  input: CodexDeckConfigWriteRequest,
): Promise<CodexHomeConfigWriteResponse> {
  return requestJson<CodexHomeConfigWriteResponse>(codexHomeConfigUrl(homeId), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(input),
  });
}

export async function getCodexDeckUpdateStatus(): Promise<CodexDeckUpdateStatusResponse> {
  return requestJson<CodexDeckUpdateStatusResponse>("/api/codex-deck/update");
}

export async function getCodexDeckUpdateOutput(): Promise<CodexDeckUpdateOutputResponse> {
  return requestJson<CodexDeckUpdateOutputResponse>(
    "/api/codex-deck/update/output",
  );
}

export async function checkCodexDeckNpmUpdate(): Promise<CodexDeckUpdateStatusResponse> {
  return requestJson<CodexDeckUpdateStatusResponse>(
    "/api/codex-deck/update/check",
    { method: "POST" },
  );
}

export async function updateCodexDeckDaemon(
  input: CodexDeckUpdateRequest,
): Promise<CodexDeckUpdateResponse> {
  return requestJson<CodexDeckUpdateResponse>("/api/codex-deck/update", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(input),
  });
}

const READONLY_CLI_CACHE_TTL_MS = 30_000;
const THREAD_STATE_CACHE_TTL_MS = 250;
const SESSION_ROLE_CACHE_TTL_MS = 250;
const WORKFLOW_SESSION_LOOKUP_CACHE_TTL_MS = 250;

interface TimedCacheEntry<T> {
  value: T;
  expiresAt: number;
}

function createKeyedTimedLoader<T>(ttlMs: number) {
  const cache = new Map<string, TimedCacheEntry<T>>();
  const inFlight = new Map<string, Promise<T>>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  // A key can contain an entire list of session IDs and never be read again.
  // All entries have the same TTL, so one timer can drain them in write order.
  function scheduleExpiry() {
    if (timer !== undefined) return;
    const now = Date.now();
    for (const [key, entry] of cache) {
      if (entry.expiresAt > now) {
        timer = setTimeout(() => {
          timer = undefined;
          scheduleExpiry();
        }, entry.expiresAt - now);
        (timer as { unref?: () => void }).unref?.();
        break;
      }
      cache.delete(key);
    }
  }

  return {
    async getOrLoad(key: string, load: () => Promise<T>): Promise<T> {
      const cached = cache.get(key);
      if (cached && cached.expiresAt > Date.now()) {
        return cached.value;
      }
      if (cached) cache.delete(key);

      const existing = inFlight.get(key);
      if (existing) {
        return existing;
      }

      const promise = load();
      inFlight.set(key, promise);
      try {
        const value = await promise;
        // An invalidated load must not overwrite or detach a newer request.
        if (inFlight.get(key) === promise) {
          cache.set(key, { value, expiresAt: Date.now() + ttlMs });
          scheduleExpiry();
        }
        return value;
      } finally {
        if (inFlight.get(key) === promise) inFlight.delete(key);
      }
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
      if (!cache.size && timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    },
  };
}

function homeScopedCacheKey(key: string): string {
  return `${getActiveCodexHomeId()}:${key}`;
}

function currentHomeThreadCachePrefix(
  threadId: string,
  homeId = getActiveCodexHomeId(),
): string {
  return `${homeId}:${threadId}:`;
}

const loadCodexModels = createKeyedTimedLoader<CodexModelOption[]>(
  READONLY_CLI_CACHE_TTL_MS,
);

const loadCodexCollaborationModes = createKeyedTimedLoader<
  CodexCollaborationModeOption[]
>(READONLY_CLI_CACHE_TTL_MS);

const loadCodexConfigDefaults =
  createKeyedTimedLoader<CodexConfigDefaultsResponse>(
    READONLY_CLI_CACHE_TTL_MS,
  );

const codexThreadStateLoader = createKeyedTimedLoader<CodexThreadStateResponse>(
  THREAD_STATE_CACHE_TTL_MS,
);
const workflowBySessionLoader =
  createKeyedTimedLoader<WorkflowSessionLookupResponse | null>(
    WORKFLOW_SESSION_LOOKUP_CACHE_TTL_MS,
  );
const workflowSessionRolesLoader = createKeyedTimedLoader<
  WorkflowSessionRoleSummary[]
>(SESSION_ROLE_CACHE_TTL_MS);
const terminalSessionRolesLoader = createKeyedTimedLoader<
  TerminalSessionRoleSummary[]
>(SESSION_ROLE_CACHE_TTL_MS);

function resetApiRequestCaches(): void {
  preloadedCodexDeckConfig = null;
  loadCodexModels.clearMatching(() => true);
  loadCodexCollaborationModes.clearMatching(() => true);
  loadCodexConfigDefaults.clearMatching(() => true);
  codexThreadStateLoader.clearMatching(() => true);
  workflowBySessionLoader.clearMatching(() => true);
  workflowSessionRolesLoader.clearMatching(() => true);
  terminalSessionRolesLoader.clearMatching(() => true);
}

export const __TEST_ONLY__ = {
  createKeyedTimedLoader,
  resetApiRequestCaches,
};

async function requestJsonAndNotifyConversation<T>(
  sessionId: string,
  url: string,
  init?: RequestInit,
): Promise<T> {
  const response = await requestJson<T>(url, init);
  notifyConversationMutation(sessionId);
  return response;
}

async function requestJsonAndNotifyWorkflow<T>(
  workflowKey: string | null | undefined,
  url: string,
  init?: RequestInit,
): Promise<T> {
  const response = await requestJson<T>(url, init);
  notifyWorkflowMutationTransport(workflowKey);
  return response;
}

async function requestRemoteServerJson<T>(
  serverUrl: string,
  path: string,
  init?: RequestInit,
): Promise<T> {
  const response = await fetch(
    new URL(path, serverUrl.trim().replace(/\/+$/, "")),
    {
      credentials: "include",
      ...init,
    },
  );
  const text = await response.text();
  let payload: (T | { error?: string; code?: string }) | null = null;
  // Parse failures are tracked explicitly; valid JSON may contain `text`.
  let nonJsonText: string | null = null;

  if (text.length > 0) {
    try {
      payload = JSON.parse(text) as
        | T
        | {
            error?: string;
            code?: string;
          };
    } catch {
      nonJsonText = text;
    }
  }

  if (!response.ok) {
    const code =
      payload &&
      typeof payload === "object" &&
      !Array.isArray(payload) &&
      typeof (payload as { code?: string }).code === "string"
        ? (payload as { code: string }).code
        : null;
    const error =
      payload &&
      typeof payload === "object" &&
      !Array.isArray(payload) &&
      typeof (payload as { error?: string }).error === "string"
        ? (payload as { error: string }).error
        : nonJsonText !== null
          ? response.headers.get("content-type")?.includes("text/html")
            ? `Remote server returned an HTML error page (${response.status}). The remote tunnel or proxy may be unstable.`
            : `Remote server returned a non-JSON response (${response.status}, ${response.headers.get("content-type") || "unknown"}): ${nonJsonText.replace(/\s+/g, " ").trim().slice(0, 200)}`
          : null;
    const requestError = new Error(
      error ?? `Request failed with status ${response.status}`,
    ) as Error & {
      cause?: { code: string | null; status: number; error: string | null };
    };
    requestError.cause = {
      code,
      status: response.status,
      error: typeof error === "string" ? error : null,
    };
    throw requestError;
  }

  if (nonJsonText !== null) {
    throw new Error(
      `Remote server returned a non-JSON response (${response.headers.get("content-type") || "unknown"}): ${nonJsonText
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 200)}`,
    );
  }

  if (payload === null) {
    return {} as T;
  }

  return payload as T;
}

export function isRemoteTransportEnabled(): boolean {
  return remoteClient.isConnected();
}

export function isRemoteAccountAuthenticated(): boolean {
  return remoteClient.isAuthenticated();
}

export function hasSavedRemoteAccount(serverUrl: string): boolean {
  return remoteClient.hasSavedLogin(serverUrl);
}

export async function restoreSavedRemoteAccount(
  serverUrl: string,
  pins?: RemoteServerTrustPins,
): Promise<RemoteMachineDescription[] | null> {
  return remoteClient.restoreSavedLogin(serverUrl, pins);
}

export async function loginRemoteWithCredentials(
  serverUrl: string,
  username: string,
  password: string,
  pins?: RemoteServerTrustPins,
): Promise<RemoteMachineDescription[]> {
  return remoteClient.login(serverUrl, username, password, pins);
}

export async function loginRemoteAdmin(
  serverUrl: string,
  password: string,
): Promise<void> {
  try {
    await requestRemoteServerJson<{ success: boolean }>(
      serverUrl,
      "/v1/admin/auth/login",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ password }),
      },
    );
  } catch (error) {
    const errorWithCause = error as Error & { cause?: unknown };
    const cause =
      errorWithCause.cause &&
      typeof errorWithCause.cause === "object" &&
      !Array.isArray(errorWithCause.cause)
        ? (errorWithCause.cause as { code?: string; error?: string })
        : null;
    throw new Error(
      getRemoteAuthHint({
        context: "admin",
        code: cause?.code ?? null,
        error: cause?.error ?? (error instanceof Error ? error.message : null),
      }),
    );
  }
}

export async function logoutRemoteAdmin(serverUrl: string): Promise<void> {
  await requestRemoteServerJson<{ success: boolean }>(
    serverUrl,
    "/v1/admin/auth/logout",
    {
      method: "POST",
    },
  );
}

export async function listRemoteAdminSetupTokens(
  serverUrl: string,
): Promise<RemoteAdminSetupToken[]> {
  const payload = await requestRemoteServerJson<{
    tokens: RemoteAdminSetupToken[];
  }>(serverUrl, "/v1/admin/setup-tokens");
  return Array.isArray(payload.tokens) ? payload.tokens : [];
}

export async function createRemoteAdminSetupToken(
  serverUrl: string,
  label: string,
): Promise<{ token: RemoteAdminSetupToken; rawToken: string }> {
  return requestRemoteServerJson<{
    token: RemoteAdminSetupToken;
    rawToken: string;
  }>(serverUrl, "/v1/admin/setup-tokens", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ label }),
  });
}

export async function updateRemoteAdminSetupToken(
  serverUrl: string,
  tokenId: string,
  input: { label?: string; enabled?: boolean },
): Promise<RemoteAdminSetupToken> {
  const payload = await requestRemoteServerJson<{
    success: boolean;
    token: RemoteAdminSetupToken;
  }>(serverUrl, `/v1/admin/setup-tokens/${encodeURIComponent(tokenId)}`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(input),
  });
  return payload.token;
}

export async function regenerateRemoteAdminSetupToken(
  serverUrl: string,
  tokenId: string,
): Promise<{ token: RemoteAdminSetupToken; rawToken: string }> {
  return requestRemoteServerJson<{
    token: RemoteAdminSetupToken;
    rawToken: string;
  }>(
    serverUrl,
    `/v1/admin/setup-tokens/${encodeURIComponent(tokenId)}/regenerate`,
    {
      method: "POST",
    },
  );
}

export async function deleteRemoteAdminSetupToken(
  serverUrl: string,
  tokenId: string,
): Promise<void> {
  await requestRemoteServerJson<{ success: boolean }>(
    serverUrl,
    `/v1/admin/setup-tokens/${encodeURIComponent(tokenId)}`,
    {
      method: "DELETE",
    },
  );
}

export async function rotateRemoteAdminPassword(
  serverUrl: string,
  oldPassword: string,
  newPassword: string,
): Promise<void> {
  await requestRemoteServerJson<{ success: boolean }>(
    serverUrl,
    "/v1/admin/password",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ oldPassword, newPassword }),
    },
  );
}

export async function disconnectRemoteTransport(): Promise<void> {
  await remoteClient.disconnect();
}

export function subscribeRemoteTransport(listener: () => void): () => void {
  return remoteClient.subscribe(listener);
}

export function getRemoteMachines(): RemoteMachineDescription[] {
  return remoteClient.getMachines();
}

export async function refreshRemoteMachines(): Promise<
  RemoteMachineDescription[]
> {
  return remoteClient.refreshMachines();
}

export function getSelectedRemoteMachineId(): string | null {
  return remoteClient.getSelectedMachineId();
}

export function setSelectedRemoteMachineId(machineId: string | null): void {
  remoteClient.setSelectedMachineId(machineId);
}

export function isRemoteLatencyLoggingEnabled(): boolean {
  return isRemoteLatencyLoggingEnabledTransport();
}

export function setRemoteLatencyLoggingEnabled(enabled: boolean): void {
  setRemoteLatencyLoggingEnabledTransport(enabled);
}

export async function listProjects(): Promise<string[]> {
  return requestJson<string[]>("/api/projects");
}

export async function listWorkflows(
  project?: string | null,
): Promise<WorkflowSummary[]> {
  const params = new URLSearchParams();
  if (project) {
    params.set("project", project);
  }
  const path =
    params.size > 0
      ? `${WORKFLOW_ROUTES}/workflows?${params.toString()}`
      : `${WORKFLOW_ROUTES}/workflows`;
  const response = await requestJson<{ workflows: WorkflowSummary[] }>(path);
  return Array.isArray(response.workflows) ? response.workflows : [];
}

export async function getWorkflowDetail(
  key: string,
): Promise<WorkflowDetailResponse> {
  return requestJson<WorkflowDetailResponse>(
    `${WORKFLOW_ROUTES}/workflows/${encodeURIComponent(key)}`,
  );
}

export async function getWorkflowBySession(
  sessionId: string,
): Promise<WorkflowSessionLookupResponse | null> {
  const normalizedSessionId = sessionId.trim();
  return workflowBySessionLoader.getOrLoad(
    homeScopedCacheKey(normalizedSessionId),
    async () => {
      const response = await requestJson<WorkflowSessionLookupResult>(
        `${WORKFLOW_ROUTES}/workflows/by-session/${encodeURIComponent(normalizedSessionId)}`,
      );
      return response.match ?? null;
    },
  );
}

export async function getWorkflowSessionRoles(
  sessionIds: string[],
): Promise<WorkflowSessionRoleSummary[]> {
  const normalizedSessionIds = [...sessionIds]
    .map((sessionId) => sessionId.trim())
    .filter((sessionId) => sessionId.length > 0)
    .sort();
  const cacheKey = homeScopedCacheKey(normalizedSessionIds.join("|"));
  return workflowSessionRolesLoader.getOrLoad(cacheKey, async () => {
    const response = await requestJson<WorkflowSessionRolesResponse>(
      `${WORKFLOW_ROUTES}/workflows/session-roles`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ sessionIds: normalizedSessionIds }),
      },
    );
    return Array.isArray(response.sessions) ? response.sessions : [];
  });
}

export async function getWorkflowLog(
  key: string,
  options: { scope: "scheduler" | "task" | "daemon"; taskId?: string | null },
): Promise<WorkflowLogResponse> {
  const params = new URLSearchParams({ scope: options.scope });
  if (options.taskId) {
    params.set("taskId", options.taskId);
  }
  return requestJson<WorkflowLogResponse>(
    `${WORKFLOW_ROUTES}/workflows/${encodeURIComponent(key)}/log?${params.toString()}`,
  );
}

export async function getWorkflowDaemonStatus(): Promise<WorkflowDaemonStatusResponse> {
  return requestJson<WorkflowDaemonStatusResponse>(
    `${WORKFLOW_ROUTES}/workflows/daemon-status`,
  );
}

export async function createWorkflow(
  input: CreateWorkflowRequest,
): Promise<WorkflowCreateResponse> {
  return requestJsonAndNotifyWorkflow<WorkflowCreateResponse>(
    null,
    `${WORKFLOW_ROUTES}/workflows/create`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    },
  );
}

export async function deleteWorkflow(
  key: string,
  options?: { deleteSessions?: boolean },
): Promise<DeleteWorkflowResponse> {
  const query = options?.deleteSessions ? "?deleteSessions=true" : "";
  return requestJsonAndNotifyWorkflow<DeleteWorkflowResponse>(
    key,
    `${WORKFLOW_ROUTES}/workflows/${encodeURIComponent(key)}${query}`,
    { method: "DELETE" },
  );
}

export async function validateWorkflow(
  key: string,
): Promise<WorkflowActionResponse> {
  return requestJsonAndNotifyWorkflow<WorkflowActionResponse>(
    key,
    `${WORKFLOW_ROUTES}/workflows/${encodeURIComponent(key)}/validate`,
    { method: "POST" },
  );
}

export async function reconcileWorkflow(
  key: string,
): Promise<WorkflowActionResponse> {
  return requestJsonAndNotifyWorkflow<WorkflowActionResponse>(
    key,
    `${WORKFLOW_ROUTES}/workflows/${encodeURIComponent(key)}/reconcile`,
    { method: "POST" },
  );
}

export async function triggerWorkflow(
  key: string,
): Promise<WorkflowActionResponse> {
  return requestJsonAndNotifyWorkflow<WorkflowActionResponse>(
    key,
    `${WORKFLOW_ROUTES}/workflows/${encodeURIComponent(key)}/trigger`,
    { method: "POST" },
  );
}

export async function stopWorkflowProcesses(
  key: string,
): Promise<WorkflowActionResponse> {
  return requestJsonAndNotifyWorkflow<WorkflowActionResponse>(
    key,
    `${WORKFLOW_ROUTES}/workflows/${encodeURIComponent(key)}/stop-processes`,
    { method: "POST" },
  );
}

export async function launchWorkflowTask(
  key: string,
  taskId: string,
): Promise<WorkflowActionResponse> {
  return requestJsonAndNotifyWorkflow<WorkflowActionResponse>(
    key,
    `${WORKFLOW_ROUTES}/workflows/${encodeURIComponent(key)}/launch-task`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ taskId }),
    },
  );
}

export async function previewWorkflowMerge(
  key: string,
): Promise<WorkflowActionResponse> {
  return requestJsonAndNotifyWorkflow<WorkflowActionResponse>(
    key,
    `${WORKFLOW_ROUTES}/workflows/${encodeURIComponent(key)}/merge-preview`,
    { method: "POST" },
  );
}

export async function applyWorkflowMerge(
  key: string,
): Promise<WorkflowActionResponse> {
  return requestJsonAndNotifyWorkflow<WorkflowActionResponse>(
    key,
    `${WORKFLOW_ROUTES}/workflows/${encodeURIComponent(key)}/merge-apply`,
    { method: "POST" },
  );
}

export async function bindWorkflowSession(
  key: string,
  input: WorkflowBindSessionRequest,
): Promise<WorkflowActionResponse> {
  return requestJsonAndNotifyWorkflow<WorkflowActionResponse>(
    key,
    `${WORKFLOW_ROUTES}/workflows/${encodeURIComponent(key)}/bound-session`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    },
  );
}

export async function sendWorkflowControlMessage(
  key: string,
  input: WorkflowControlMessageRequest,
): Promise<WorkflowActionResponse> {
  return requestJsonAndNotifyWorkflow<WorkflowActionResponse>(
    key,
    `${WORKFLOW_ROUTES}/workflows/${encodeURIComponent(key)}/control-message`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    },
  );
}

export async function startWorkflowDaemon(): Promise<WorkflowActionResponse> {
  return requestJsonAndNotifyWorkflow<WorkflowActionResponse>(
    null,
    `${WORKFLOW_ROUTES}/workflows/daemon-start`,
    {
      method: "POST",
    },
  );
}

export async function stopWorkflowDaemon(): Promise<WorkflowActionResponse> {
  return requestJsonAndNotifyWorkflow<WorkflowActionResponse>(
    null,
    `${WORKFLOW_ROUTES}/workflows/daemon-stop`,
    {
      method: "POST",
    },
  );
}

export function subscribeSessionsStream(
  handlers: SessionsStreamHandlers,
): () => void {
  return subscribeTransportSessionsStream(handlers);
}

export function subscribeConversationStream(
  sessionId: string,
  handlers: ConversationStreamHandlers,
  options: ConversationStreamSubscriptionOptions = {},
): () => void {
  return subscribeTransportConversationStream(sessionId, handlers, options);
}

export function subscribeWorkflowsStream(
  handlers: WorkflowsStreamHandlers,
): () => void {
  return subscribeTransportWorkflowsStream(handlers);
}

export function subscribeWorkflowDaemonStatusStream(
  handlers: WorkflowDaemonStatusStreamHandlers,
): () => void {
  return subscribeTransportWorkflowDaemonStatusStream(handlers);
}

export function subscribeWorkflowDetailStream(
  workflowKey: string,
  handlers: WorkflowDetailStreamHandlers,
): () => void {
  return subscribeTransportWorkflowDetailStream(workflowKey, handlers);
}

export function subscribeTerminalStream(
  handlers: TerminalStreamHandlers,
  options: TerminalStreamSubscriptionOptions,
): () => void {
  return subscribeTransportTerminalStream(handlers, options);
}

export function notifyWorkflowMutation(workflowKey?: string | null): void {
  notifyWorkflowMutationTransport(workflowKey);
}

export async function listCodexModels(
  homeId?: string,
): Promise<CodexModelOption[]> {
  return loadCodexModels.getOrLoad(
    homeId ?? getActiveCodexHomeId(),
    async () => {
      const payload = await requestCodexSnapshot<CodexModelsResponse>(
        pinCodexHomeToApiUrl("/api/codex/models", homeId),
      );
      return Array.isArray(payload.models) ? payload.models : [];
    },
  );
}

export async function fetchCodexModels(
  cwd?: string | null,
  homeId?: string,
): Promise<CodexModelOption[]> {
  const payload = await requestJson<CodexModelsResponse>(
    pinCodexHomeToApiUrl("/api/codex/models/fetch", homeId),
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ cwd: cwd?.trim() || null }),
    },
  );
  return Array.isArray(payload.models) ? payload.models : [];
}

export async function listCodexCollaborationModes(
  homeId?: string,
): Promise<CodexCollaborationModeOption[]> {
  return loadCodexCollaborationModes.getOrLoad(
    homeId ?? getActiveCodexHomeId(),
    async () => {
      const payload =
        await requestCodexSnapshot<CodexCollaborationModesResponse>(
          pinCodexHomeToApiUrl("/api/codex/collaboration-modes", homeId),
        );
      return Array.isArray(payload.modes) ? payload.modes : [];
    },
  );
}

export async function getCodexConfigDefaults(
  homeId?: string,
): Promise<CodexConfigDefaultsResponse> {
  return loadCodexConfigDefaults.getOrLoad(
    homeId ?? getActiveCodexHomeId(),
    () =>
      requestJson<CodexConfigDefaultsResponse>(
        pinCodexHomeToApiUrl("/api/codex/defaults", homeId),
      ),
  );
}

export async function createCodexThread(
  input: CreateCodexThreadRequest,
): Promise<CreateCodexThreadResponse> {
  return requestJson<CreateCodexThreadResponse>("/api/codex/threads", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(input),
  });
}

export async function sendCodexMessage(
  threadId: string,
  input: SendCodexMessageRequest,
  homeId?: string,
): Promise<SendCodexMessageResponse> {
  const normalizedThreadId = threadId.trim();
  codexThreadStateLoader.clearMatching((key) =>
    key.startsWith(currentHomeThreadCachePrefix(normalizedThreadId, homeId)),
  );
  return requestJsonAndNotifyConversation<SendCodexMessageResponse>(
    normalizedThreadId,
    pinCodexHomeToApiUrl(
      `/api/codex/threads/${encodeURIComponent(normalizedThreadId)}/messages`,
      homeId,
    ),
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    },
  );
}

export async function getCodexThreadState(
  threadId: string,
  turnId?: string | null,
  options?: {
    includeStatusDetails?: boolean;
    homeId?: string;
  },
): Promise<CodexThreadStateResponse> {
  const normalizedThreadId = threadId.trim();
  const params = new URLSearchParams();
  if (typeof turnId === "string" && turnId.trim()) {
    params.set("turnId", turnId.trim());
  }
  if (options?.includeStatusDetails) {
    params.set("includeStatusDetails", "true");
  }
  const query = params.toString();
  const cacheKey = [
    options?.homeId ?? getActiveCodexHomeId(),
    normalizedThreadId,
    params.get("turnId") ?? "",
    options?.includeStatusDetails ? "status" : "",
  ].join(":");
  return codexThreadStateLoader.getOrLoad(cacheKey, () =>
    requestCodexSnapshot<CodexThreadStateResponse>(
      pinCodexHomeToApiUrl(
        `/api/codex/threads/${encodeURIComponent(normalizedThreadId)}/state${query ? `?${query}` : ""}`,
        options?.homeId,
      ),
    ),
  );
}

/**
 * Whether another app has the session open, as found when a send or Start
 * was refused. Never opens the session.
 */
export function getCodexThreadWriter(
  threadId: string,
): Promise<CodexThreadWriterResponse> {
  return requestJson<CodexThreadWriterResponse>(
    `/api/codex/threads/${encodeURIComponent(threadId.trim())}/writer`,
  );
}

/** Try to open the session here again (Codex CLI's R); rejects if still open elsewhere. */
export function retryCodexThreadWriter(
  threadId: string,
): Promise<CodexThreadWriterResponse> {
  const normalizedThreadId = threadId.trim();
  return requestJsonAndNotifyConversation<CodexThreadWriterResponse>(
    normalizedThreadId,
    `/api/codex/threads/${encodeURIComponent(normalizedThreadId)}/writer/retry`,
    { method: "POST" },
  );
}

export async function interruptCodexThread(
  threadId: string,
  homeId?: string,
): Promise<InterruptCodexThreadResponse> {
  const normalizedThreadId = threadId.trim();
  codexThreadStateLoader.clearMatching((key) =>
    key.startsWith(currentHomeThreadCachePrefix(normalizedThreadId, homeId)),
  );
  return requestJsonAndNotifyConversation<InterruptCodexThreadResponse>(
    normalizedThreadId,
    pinCodexHomeToApiUrl(
      `/api/codex/threads/${encodeURIComponent(normalizedThreadId)}/interrupt`,
      homeId,
    ),
    {
      method: "POST",
    },
  );
}

export async function setCodexThreadName(
  threadId: string,
  input: CodexThreadNameSetRequest,
  homeId?: string,
): Promise<CodexThreadNameSetResponse> {
  return requestJson<CodexThreadNameSetResponse>(
    pinCodexHomeToApiUrl(
      `/api/codex/threads/${encodeURIComponent(threadId)}/name`,
      homeId,
    ),
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    },
  );
}

export async function forkCodexThread(
  threadId: string,
): Promise<CodexThreadForkResponse> {
  return requestJson<CodexThreadForkResponse>(
    `/api/codex/threads/${encodeURIComponent(threadId)}/fork`,
    {
      method: "POST",
    },
  );
}

export function implementCodexPlanInFreshThread(
  threadId: string,
  markdown: string,
) {
  return requestJson<{ thread: CodexThreadSummary; turnId: string | null }>(
    `/api/codex/threads/${encodeURIComponent(threadId)}/implement-plan`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ markdown }),
    },
  );
}

export async function forkCodexThreadAtTurn(
  threadId: string,
  boundary: { lastTurnId: string } | { beforeTurnId: string },
): Promise<CodexThreadForkResponse> {
  return requestJson<CodexThreadForkResponse>(
    `/api/codex/threads/${encodeURIComponent(threadId)}/fork-at`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(boundary),
    },
  );
}

/** Rewinds history before a turn; workspace files are not reverted. */
export function revertCodexThread(
  threadId: string,
  beforeTurnId: string,
): Promise<import("@codex-deck/api").CodexThreadRevertResult> {
  return requestJsonAndNotifyConversation(
    threadId,
    `/api/codex/threads/${encodeURIComponent(threadId)}/revert`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ beforeTurnId }),
    },
  );
}

export function getCodexThreadAttachments(threadId: string): Promise<{
  attachments: import("@codex-deck/api").CodexThreadAttachment[];
}> {
  return requestJson(
    `/api/codex/threads/${encodeURIComponent(threadId)}/attachments`,
  );
}

export function addCodexThreadAttachment(
  threadId: string,
  input: { attachmentType: string; identityKey: string; payload: unknown },
): Promise<{
  outcome: "created" | "existing";
  attachment: import("@codex-deck/api").CodexThreadAttachment;
}> {
  return requestJson(
    `/api/codex/threads/${encodeURIComponent(threadId)}/attachments`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
  );
}

export function removeCodexThreadAttachment(
  threadId: string,
  input: { attachmentType: string; identityKey: string },
): Promise<{ ok: boolean }> {
  return requestJson(
    `/api/codex/threads/${encodeURIComponent(threadId)}/attachments/remove`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
  );
}

export function startDiffGuide(
  input: DiffGuideStartRequest,
): Promise<DiffGuideStartResponse> {
  return requestJson("/api/diff-guides/start", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function retryDiffGuide(
  sessionId: string,
): Promise<DiffGuideStartResponse> {
  return requestJson(
    `/api/diff-guides/${encodeURIComponent(sessionId)}/retry`,
    { method: "POST" },
  );
}

export function getDiffGuides(homeId?: string): Promise<DiffGuideSummary[]> {
  return requestJson(pinCodexHomeToApiUrl("/api/diff-guides", homeId));
}

export function getDiffGuide(
  sessionId: string,
): Promise<DiffGuideContentResponse> {
  return requestJson(`/api/diff-guides/${encodeURIComponent(sessionId)}`);
}

export function getDiffGuideSource(
  sessionId: string,
  input: {
    path: string;
    side: "left" | "right";
    start: number;
    limit: number;
  },
): Promise<DiffGuideSourceResponse> {
  const query = new URLSearchParams({
    path: input.path,
    side: input.side,
    start: String(input.start),
    limit: String(input.limit),
  });
  return requestJson(
    `/api/diff-guides/${encodeURIComponent(sessionId)}/source?${query}`,
  );
}

export function listCodexSideThreads(threadId: string) {
  return requestCodexSnapshot<{ threads: CodexThreadSummary[] }>(
    `/api/codex/threads/${encodeURIComponent(threadId)}/side`,
  );
}

export async function startCodexSideThread(
  threadId: string,
): Promise<CodexThreadSideStartResponse> {
  return requestJson<CodexThreadSideStartResponse>(
    `/api/codex/threads/${encodeURIComponent(threadId)}/side`,
    {
      method: "POST",
    },
  );
}

export async function compactCodexThread(
  threadId: string,
): Promise<CodexThreadCompactResponse> {
  return requestJson<CodexThreadCompactResponse>(
    `/api/codex/threads/${encodeURIComponent(threadId)}/compact`,
    {
      method: "POST",
    },
  );
}

export async function archiveCodexThread(
  threadId: string,
  homeId?: string,
): Promise<CodexThreadArchiveResponse> {
  return requestJson<CodexThreadArchiveResponse>(
    pinCodexHomeToApiUrl(
      `/api/codex/threads/${encodeURIComponent(threadId)}/archive`,
      homeId,
    ),
    {
      method: "POST",
    },
  );
}

export async function getCodexMemoriesSettings(
  cwd?: string | null,
): Promise<CodexMemoriesSettingsResponse> {
  const params = new URLSearchParams();
  if (typeof cwd === "string" && cwd.trim()) {
    params.set("cwd", cwd.trim());
  }
  const query = params.toString();
  return requestJson<CodexMemoriesSettingsResponse>(
    `/api/codex/memories${query ? `?${query}` : ""}`,
  );
}

export async function writeCodexMemoriesSettings(
  input: CodexMemoriesSettingsWriteRequest,
): Promise<CodexMemoriesSettingsWriteResponse> {
  return requestJson<CodexMemoriesSettingsWriteResponse>(
    "/api/codex/memories",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    },
  );
}

export async function resetCodexMemories(): Promise<CodexMemoriesResetResponse> {
  return requestJson<CodexMemoriesResetResponse>("/api/codex/memories/reset", {
    method: "POST",
  });
}

export async function getCodexPets(): Promise<CodexPetsResponse> {
  return requestJson<CodexPetsResponse>("/api/codex/pets");
}

export async function selectCodexPet(
  input: CodexPetSelectionRequest,
): Promise<CodexPetSelectionResponse> {
  return requestJson<CodexPetSelectionResponse>("/api/codex/pets", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(input),
  });
}

export async function getCodexThreadGoal(
  threadId: string,
): Promise<CodexThreadGoalGetResponse> {
  return requestJson<CodexThreadGoalGetResponse>(
    `/api/codex/threads/${encodeURIComponent(threadId)}/goal`,
  );
}

export async function setCodexThreadGoal(
  threadId: string,
  input: CodexThreadGoalSetRequest,
): Promise<CodexThreadGoalSetResponse> {
  return requestJsonAndNotifyConversation<CodexThreadGoalSetResponse>(
    threadId,
    `/api/codex/threads/${encodeURIComponent(threadId)}/goal`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    },
  );
}

export async function clearCodexThreadGoal(
  threadId: string,
): Promise<CodexThreadGoalClearResponse> {
  return requestJsonAndNotifyConversation<CodexThreadGoalClearResponse>(
    threadId,
    `/api/codex/threads/${encodeURIComponent(threadId)}/goal`,
    {
      method: "DELETE",
    },
  );
}

export async function listCodexAgentThreads(
  threadId: string,
): Promise<CodexThreadSummary[]> {
  const payload = await requestJson<CodexThreadAgentListResponse>(
    `/api/codex/threads/${encodeURIComponent(threadId)}/agent-threads`,
  );
  return Array.isArray(payload.threads) ? payload.threads : [];
}

export async function getCodexAgentWaitConfig(
  threadId: string,
): Promise<CodexAgentWaitConfig> {
  const normalizedThreadId = threadId.trim();
  return requestJson<CodexAgentWaitConfig>(
    `/api/codex/threads/${encodeURIComponent(normalizedThreadId)}/agent-wait-config`,
  );
}

export async function sendCodexAgentAction(
  controllerThreadId: string,
  input: CodexThreadAgentActionRequest,
): Promise<CodexThreadAgentActionResponse> {
  const normalizedThreadId = controllerThreadId.trim();
  codexThreadStateLoader.clearMatching((key) =>
    key.startsWith(currentHomeThreadCachePrefix(normalizedThreadId)),
  );
  return requestJsonAndNotifyConversation<CodexThreadAgentActionResponse>(
    normalizedThreadId,
    `/api/codex/threads/${encodeURIComponent(normalizedThreadId)}/agent-actions`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    },
  );
}

export async function getCodexThreadSummaries(
  input: CodexThreadSummariesRequest,
): Promise<CodexThreadSummariesResponse> {
  return requestCodexSnapshot<CodexThreadSummariesResponse>(
    "/api/codex/threads/summaries",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    },
  );
}

export async function listCodexUserInputRequests(
  threadId: string,
  homeId?: string,
): Promise<CodexUserInputRequest[]> {
  const payload = await requestJson<CodexUserInputRequestsResponse>(
    pinCodexHomeToApiUrl(
      `/api/codex/threads/${encodeURIComponent(threadId)}/requests/user-input`,
      homeId,
    ),
  );
  return Array.isArray(payload.requests) ? payload.requests : [];
}

export async function listCodexElicitations(
  threadId: string,
  homeId?: string,
): Promise<import("@codex-deck/api").CodexElicitationRequest[]> {
  const payload = await requestJson<{
    requests: import("@codex-deck/api").CodexElicitationRequest[];
  }>(
    pinCodexHomeToApiUrl(
      `/api/codex/threads/${encodeURIComponent(threadId)}/requests/elicitations`,
      homeId,
    ),
  );
  return payload.requests;
}

export async function respondCodexElicitation(
  threadId: string,
  requestId: string,
  response: import("@codex-deck/api").CodexElicitationResponse,
  homeId?: string,
): Promise<{ ok: boolean }> {
  return requestJsonAndNotifyConversation(
    threadId,
    pinCodexHomeToApiUrl(
      `/api/codex/threads/${encodeURIComponent(threadId)}/requests/elicitations/${encodeURIComponent(requestId)}/respond`,
      homeId,
    ),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(response),
    },
  );
}

export async function respondCodexUserInputRequest(
  threadId: string,
  requestId: string,
  response: CodexUserInputResponsePayload,
  homeId?: string,
): Promise<{ ok: boolean }> {
  return requestJsonAndNotifyConversation<{ ok: boolean }>(
    threadId,
    pinCodexHomeToApiUrl(
      `/api/codex/threads/${encodeURIComponent(threadId)}/requests/user-input/${encodeURIComponent(requestId)}/respond`,
      homeId,
    ),
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(response),
    },
  );
}

export async function listCodexPendingRequests(): Promise<
  CodexPendingThreadRequests[]
> {
  const payload = await requestJson<CodexPendingRequestsResponse>(
    "/api/codex/requests/pending",
  );
  return Array.isArray(payload.threads) ? payload.threads : [];
}

export async function listCodexApprovalRequests(
  threadId: string,
  homeId?: string,
): Promise<CodexApprovalRequest[]> {
  const payload = await requestJson<CodexApprovalRequestsResponse>(
    pinCodexHomeToApiUrl(
      `/api/codex/threads/${encodeURIComponent(threadId)}/requests/approvals`,
      homeId,
    ),
  );
  return Array.isArray(payload.requests) ? payload.requests : [];
}

export async function respondCodexApprovalRequest(
  threadId: string,
  requestId: string,
  response: CodexApprovalResponsePayload,
  homeId?: string,
): Promise<{ ok: boolean }> {
  return requestJsonAndNotifyConversation<{ ok: boolean }>(
    threadId,
    pinCodexHomeToApiUrl(
      `/api/codex/threads/${encodeURIComponent(threadId)}/requests/approvals/${encodeURIComponent(requestId)}/respond`,
      homeId,
    ),
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(response),
    },
  );
}

export async function getSessionContext(
  sessionId: string,
  homeId?: string,
): Promise<CodexSessionContextResponse> {
  return requestJson<CodexSessionContextResponse>(
    pinCodexHomeToApiUrl(
      `/api/sessions/${encodeURIComponent(sessionId)}/context`,
      homeId,
    ),
  );
}

export async function getSessionExists(
  sessionId: string,
): Promise<SessionExistsResponse> {
  return requestJson<SessionExistsResponse>(
    `/api/sessions/${encodeURIComponent(sessionId)}/exists`,
  );
}

export async function searchSessionContent(
  query: string,
  includeAttachedThreads = false,
  signal?: AbortSignal,
): Promise<SessionContentSearchResponse> {
  const params = new URLSearchParams({ query });
  if (includeAttachedThreads) params.set("includeAttachedThreads", "true");
  return requestJson<SessionContentSearchResponse>(
    `/api/sessions/search?${params.toString()}`,
    { signal },
  );
}

export async function deleteSession(
  sessionId: string,
  clientId?: string,
  options: DeleteSessionOptions = {},
  homeId?: string,
): Promise<DeleteSessionResponse> {
  const params = new URLSearchParams();
  if (clientId) params.set("clientId", clientId);
  if (options.deleteDiffGuide !== undefined) {
    params.set("deleteDiffGuide", String(options.deleteDiffGuide));
  }
  const query = params.size ? `?${params.toString()}` : "";
  return requestJson<DeleteSessionResponse>(
    pinCodexHomeToApiUrl(
      `/api/sessions/${encodeURIComponent(sessionId)}${query}`,
      homeId,
    ),
    {
      method: "DELETE",
    },
  );
}

export async function fixDanglingSession(
  sessionId: string,
): Promise<FixDanglingSessionResponse> {
  return requestJsonAndNotifyConversation<FixDanglingSessionResponse>(
    sessionId,
    `/api/sessions/${encodeURIComponent(sessionId)}/fix-dangling`,
    {
      method: "POST",
    },
  );
}

export async function getConversation(
  sessionId: string,
  homeId?: string,
): Promise<ConversationMessage[]> {
  if (remoteClient.isConnected()) {
    return readRemoteConversationSnapshot(remoteClient, sessionId, homeId);
  }

  return requestJson<ConversationMessage[]>(
    pinCodexHomeToApiUrl(
      `/api/conversation/${encodeURIComponent(sessionId)}`,
      homeId,
    ),
  );
}

export async function translateText(
  request: TranslateTextRequest,
  onProgress?: (text: string) => void,
): Promise<TranslateTextResponse> {
  const remote = remoteClient.isConnected();
  const homeId = getActiveCodexHomeId();
  return requestTranslation(request, {
    requestJson: <T>(url: string, init?: RequestInit) => {
      if (getActiveCodexHomeId() !== homeId)
        return Promise.reject(
          new Error("Selected Codex home changed during translation."),
        );
      return remote
        ? remoteClient.requestJson<T>(addCodexHomeToApiUrl(url, homeId), init)
        : requestLocalJson<T>(addCodexHomeToApiUrl(url, homeId), init);
    },
    createEventSource: remote
      ? undefined
      : (url) => new EventSource(addCodexHomeToApiUrl(url, homeId)),
    onProgress,
  });
}

export async function editConversationMessage(
  sessionId: string,
  editId: string,
  expectedText: string,
  text: string,
  homeId?: string,
): Promise<EditConversationMessageResponse> {
  return requestJsonAndNotifyConversation<EditConversationMessageResponse>(
    sessionId,
    pinCodexHomeToApiUrl(
      `/api/conversation/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(editId)}`,
      homeId,
    ),
    {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ expectedText, text }),
    },
  );
}

export async function getSessionDiff(
  sessionId: string,
  mode: Exclude<SessionDiffMode, "file-tree">,
  signal?: AbortSignal,
): Promise<SessionDiffResponse> {
  const params = new URLSearchParams({
    mode,
  });
  return requestJson<SessionDiffResponse>(
    `/api/sessions/${encodeURIComponent(sessionId)}/diff?${params.toString()}`,
    { signal },
  );
}

export async function getSessionGitStatus(
  sessionId: string,
  currentBranchOnly = false,
  includeGraph = true,
): Promise<SessionGitStatusResponse> {
  return requestJson<SessionGitStatusResponse>(
    `${GIT_ROUTES}/sessions/${encodeURIComponent(sessionId)}/git/status${!includeGraph ? "?graph=none" : currentBranchOnly ? "?graph=current" : ""}`,
  );
}

export async function applySessionGitAction(
  sessionId: string,
  action: SessionGitActionRequest,
): Promise<{ ok: boolean; status: SessionGitStatusResponse }> {
  return requestJsonAndNotifyConversation(
    sessionId,
    `${GIT_ROUTES}/sessions/${encodeURIComponent(sessionId)}/git/action`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(action),
    },
  );
}

export async function getWorkflowProjectDiff(
  workflowKey: string,
  mode: Exclude<SessionDiffMode, "file-tree">,
): Promise<SessionDiffResponse> {
  const params = new URLSearchParams({
    mode,
  });
  return requestJson<SessionDiffResponse>(
    `/api/workflow-project/${encodeURIComponent(workflowKey)}/diff?${params.toString()}`,
  );
}

export async function getWorkflowProjectGitStatus(
  workflowKey: string,
  currentBranchOnly = false,
  includeGraph = true,
): Promise<SessionGitStatusResponse> {
  return requestJson<SessionGitStatusResponse>(
    `${GIT_ROUTES}/workflow-project/${encodeURIComponent(workflowKey)}/git/status${!includeGraph ? "?graph=none" : currentBranchOnly ? "?graph=current" : ""}`,
  );
}

export async function applyWorkflowProjectGitAction(
  workflowKey: string,
  action: SessionGitActionRequest,
): Promise<{ ok: boolean; status: SessionGitStatusResponse }> {
  return requestJsonAndNotifyWorkflow(
    workflowKey,
    `${GIT_ROUTES}/workflow-project/${encodeURIComponent(workflowKey)}/git/action`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(action),
    },
  );
}

/** A Git page's project: a Codex thread's, or a workflow project's. */
export interface GitProjectScope {
  threadId?: string | null;
  workflowKey?: string | null;
}

function gitRouteBase(scope: GitProjectScope): string {
  if (scope.threadId)
    return `${GIT_ROUTES}/sessions/${encodeURIComponent(scope.threadId)}/git`;
  if (scope.workflowKey)
    return `${GIT_ROUTES}/workflow-project/${encodeURIComponent(scope.workflowKey)}/git`;
  throw new Error("Select a project to inspect its Git history.");
}

export async function getGitGraph(
  scope: GitProjectScope,
  options: { branch?: string; cursor?: string | null; count?: number } = {},
): Promise<SessionGitGraphResponse> {
  const params = new URLSearchParams();
  if (options.branch) params.set("branch", options.branch);
  if (options.cursor) params.set("cursor", options.cursor);
  if (options.count) params.set("count", String(options.count));
  const query = params.toString();
  return requestJson<SessionGitGraphResponse>(
    `${gitRouteBase(scope)}/graph${query ? `?${query}` : ""}`,
  );
}

export async function getGitCommitPatch(
  scope: GitProjectScope,
  hash: string,
  signal?: AbortSignal,
): Promise<SessionGitPatchResponse> {
  return requestJson<SessionGitPatchResponse>(
    `${gitRouteBase(scope)}/commit?${new URLSearchParams({ hash }).toString()}`,
    { signal },
  );
}

export async function getGitFilePatch(
  scope: GitProjectScope,
  path: string,
  staged: boolean,
  signal?: AbortSignal,
): Promise<SessionGitPatchResponse> {
  const params = new URLSearchParams({ path, staged: staged ? "1" : "0" });
  return requestJson<SessionGitPatchResponse>(
    `${gitRouteBase(scope)}/file-diff?${params.toString()}`,
    { signal },
  );
}

export async function getSessionTerminalRuns(
  sessionId: string,
): Promise<SessionTerminalRunsResponse> {
  return requestJson<SessionTerminalRunsResponse>(
    `/api/sessions/${encodeURIComponent(sessionId)}/terminal-runs`,
  );
}

export async function getSessionTerminalRunOutput(
  sessionId: string,
  processId: string,
): Promise<SessionTerminalRunOutputResponse> {
  return requestJson<SessionTerminalRunOutputResponse>(
    `/api/sessions/${encodeURIComponent(sessionId)}/terminal-runs/${encodeURIComponent(processId)}`,
  );
}

/** Project lookups before the first send do not require a Codex thread. */
type ComposerTarget = string | { cwd: string };

function composerProjectUrl(
  target: ComposerTarget,
  action: "file-search" | "skills",
  params = new URLSearchParams(),
) {
  const base =
    typeof target === "string"
      ? `/api/sessions/${encodeURIComponent(target)}`
      : "/api/codex/draft";
  if (typeof target !== "string") params.set("cwd", target.cwd);
  const query = params.toString();
  return `${base}/${action}${query ? `?${query}` : ""}`;
}

export async function getSessionSkills(
  target: ComposerTarget,
  homeId?: string,
): Promise<SessionSkillsResponse> {
  return requestJson<SessionSkillsResponse>(
    pinCodexHomeToApiUrl(composerProjectUrl(target, "skills"), homeId),
  );
}

export async function getSessionHooks(
  sessionId: string,
): Promise<SessionHooksResponse> {
  return requestJson<SessionHooksResponse>(
    `${HOOKS_ROUTES}/sessions/${encodeURIComponent(sessionId)}/hooks`,
  );
}

export async function setSessionHookState(
  sessionId: string,
  input: SessionHooksConfigWriteRequest,
): Promise<SessionHooksConfigWriteResponse> {
  return requestJson<SessionHooksConfigWriteResponse>(
    `${HOOKS_ROUTES}/sessions/${encodeURIComponent(sessionId)}/hooks/config`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    },
  );
}

export async function setSessionSkillEnabled(
  sessionId: string,
  input: SessionSkillConfigWriteRequest,
): Promise<SessionSkillConfigWriteResponse> {
  return requestJson<SessionSkillConfigWriteResponse>(
    `/api/sessions/${encodeURIComponent(sessionId)}/skills/config`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    },
  );
}

export async function cleanSessionBackgroundTerminalRuns(
  sessionId: string,
): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/terminal-runs/clean`,
    {
      method: "POST",
    },
  );
}

export async function listActiveTerminals(): Promise<TerminalSummary[]> {
  const response = await requestJson<TerminalListResponse>(
    `${TERMINAL_ROUTES}/terminals`,
  );
  return response.terminals;
}

export async function bindTerminalSession(
  terminalId: string,
  input: TerminalBindSessionRequest,
): Promise<TerminalBindingResponse> {
  return requestJson<TerminalBindingResponse>(
    `${TERMINAL_ROUTES}/terminals/${encodeURIComponent(terminalId)}/binding`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    },
  );
}

export async function getTerminalSessionRoles(
  sessionIds: string[],
): Promise<TerminalSessionRoleSummary[]> {
  const normalizedSessionIds = [...sessionIds]
    .map((sessionId) => sessionId.trim())
    .filter((sessionId) => sessionId.length > 0)
    .sort();
  const cacheKey = homeScopedCacheKey(normalizedSessionIds.join("|"));
  return terminalSessionRolesLoader.getOrLoad(cacheKey, async () => {
    const response = await requestJson<TerminalSessionRolesResponse>(
      `${TERMINAL_ROUTES}/terminals/session-roles`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ sessionIds: normalizedSessionIds }),
      },
    );
    return Array.isArray(response.sessions) ? response.sessions : [];
  });
}

export async function createTerminal(
  input: CreateTerminalRequest,
): Promise<TerminalSnapshotResponse> {
  return requestJson<TerminalSnapshotResponse>(`${TERMINAL_ROUTES}/terminals`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(input),
  });
}

export async function persistTerminalMessageAction(
  terminalId: string,
  input: TerminalPersistMessageActionRequest,
): Promise<TerminalPersistMessageActionResponse> {
  return requestJson<TerminalPersistMessageActionResponse>(
    `${TERMINAL_ROUTES}/terminals/${encodeURIComponent(terminalId)}/message-action`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    },
  );
}

export async function sendTerminalChatAction(
  terminalId: string,
  input: TerminalChatActionRequest,
): Promise<TerminalChatActionResponse> {
  return requestJson<TerminalChatActionResponse>(
    `${TERMINAL_ROUTES}/terminals/${encodeURIComponent(terminalId)}/chat-action`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    },
  );
}

export async function deleteTerminal(
  terminalId: string,
  options?: { deleteBoundSession?: boolean },
): Promise<DeleteTerminalResponse> {
  const query = options?.deleteBoundSession ? "?deleteBoundSession=true" : "";
  return requestJson<DeleteTerminalResponse>(
    `${TERMINAL_ROUTES}/terminals/${encodeURIComponent(terminalId)}${query}`,
    {
      method: "DELETE",
    },
  );
}

export async function sendTerminalInput(
  terminalId: string,
  input: TerminalInputRequest,
  clientId?: string,
): Promise<TerminalInputResponse> {
  const params = clientId ? `?clientId=${encodeURIComponent(clientId)}` : "";
  return requestJson<TerminalInputResponse>(
    `${TERMINAL_ROUTES}/terminals/${encodeURIComponent(terminalId)}/input${params}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    },
  );
}

export async function resizeTerminal(
  terminalId: string,
  input: TerminalResizeRequest,
  clientId?: string,
): Promise<TerminalCommandResponse> {
  const params = clientId ? `?clientId=${encodeURIComponent(clientId)}` : "";
  return requestJson<TerminalCommandResponse>(
    `${TERMINAL_ROUTES}/terminals/${encodeURIComponent(terminalId)}/resize${params}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    },
  );
}

export async function restartTerminal(
  terminalId: string,
  clientId?: string,
  source: "restart" | "activate" = "restart",
): Promise<TerminalSnapshotResponse> {
  const params = new URLSearchParams();
  if (clientId) {
    params.set("clientId", clientId);
  }
  if (source !== "restart") {
    params.set("source", source);
  }
  return requestJson<TerminalSnapshotResponse>(
    `${TERMINAL_ROUTES}/terminals/${encodeURIComponent(terminalId)}/restart${
      params.size > 0 ? `?${params.toString()}` : ""
    }`,
    {
      method: "POST",
    },
  );
}

export async function claimTerminalWrite(
  terminalId: string,
  clientId: string,
): Promise<TerminalCommandResponse> {
  return requestJson<TerminalCommandResponse>(
    `${TERMINAL_ROUTES}/terminals/${encodeURIComponent(terminalId)}/claim-write`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ clientId }),
    },
  );
}

export async function releaseTerminalWrite(
  terminalId: string,
  clientId: string,
): Promise<TerminalCommandResponse> {
  return requestJson<TerminalCommandResponse>(
    `${TERMINAL_ROUTES}/terminals/${encodeURIComponent(terminalId)}/release-write`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ clientId }),
    },
  );
}

export function subscribeTerminalsStream(
  handlers: TerminalsStreamHandlers,
): () => void {
  return subscribeTransportTerminalsStream(handlers);
}

export async function getSessionFileTree(
  sessionId: string,
): Promise<SessionFileTreeResponse> {
  return requestJson<SessionFileTreeResponse>(
    `/api/sessions/${encodeURIComponent(sessionId)}/file-tree`,
  );
}

export async function getSessionFileTreeNodes(
  sessionId: string,
  dir: string = "",
  cursor: number = 0,
  limit: number = 500,
  signal?: AbortSignal,
): Promise<SessionFileTreeNodesResponse> {
  const params = new URLSearchParams({
    dir,
    cursor: String(Math.max(0, Math.floor(cursor))),
    limit: String(Math.max(1, Math.floor(limit))),
  });
  return requestJson<SessionFileTreeNodesResponse>(
    `/api/sessions/${encodeURIComponent(sessionId)}/file-tree/nodes?${params.toString()}`,
    { signal },
  );
}

export async function getWorkflowProjectFileTreeNodes(
  workflowKey: string,
  dir: string = "",
  cursor: number = 0,
  limit: number = 500,
  signal?: AbortSignal,
): Promise<SessionFileTreeNodesResponse> {
  const params = new URLSearchParams({
    dir,
    cursor: String(Math.max(0, Math.floor(cursor))),
    limit: String(Math.max(1, Math.floor(limit))),
  });
  return requestJson<SessionFileTreeNodesResponse>(
    `/api/workflow-project/${encodeURIComponent(workflowKey)}/file-tree/nodes?${params.toString()}`,
    { signal },
  );
}

export async function searchSessionFiles(
  target: ComposerTarget,
  query: string,
  limit: number = 40,
  homeId?: string,
): Promise<SessionFileSearchResponse> {
  const params = new URLSearchParams({
    query,
    limit: String(limit),
  });
  return requestJson<SessionFileSearchResponse>(
    pinCodexHomeToApiUrl(
      composerProjectUrl(target, "file-search", params),
      homeId,
    ),
  );
}

export async function searchWorkflowProjectFiles(
  workflowKey: string,
  query: string,
  limit = 40,
): Promise<SessionFileSearchResponse> {
  const params = new URLSearchParams({ query, limit: String(limit) });
  return requestJson(
    `/api/workflow-project/${encodeURIComponent(workflowKey)}/file-search?${params}`,
  );
}

function fileContentQuery(path: string, page: number): URLSearchParams {
  const key = isAbsoluteFilePath(path) ? "linkedPath" : "path";
  return new URLSearchParams({ [key]: path, page: String(page) });
}

export async function getSessionFileContent(
  sessionId: string,
  path: string,
  page: number = 1,
  signal?: AbortSignal,
  homeId?: string,
): Promise<SessionFileContentResponse> {
  const params = fileContentQuery(path, page);
  return requestJson<SessionFileContentResponse>(
    pinCodexHomeToApiUrl(
      `/api/sessions/${encodeURIComponent(sessionId)}/file-content?${params.toString()}`,
      homeId,
    ),
    { signal },
  );
}

export async function saveWorkspaceFile(
  scope: { threadId?: string | null; workflowKey?: string | null },
  path: string,
  content: string,
  expectedContent: string,
): Promise<{ saved: boolean }> {
  const key = scope.threadId ?? scope.workflowKey;
  if (!key) throw new Error("No workspace selected.");
  return requestJson(
    `${FILES_ROUTES}/${scope.threadId ? "sessions" : "workflow-project"}/${encodeURIComponent(key)}/file-content`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path, content, expectedContent }),
    },
  );
}

export async function uploadWorkspaceFile(
  scope: { threadId?: string | null; workflowKey?: string | null },
  path: string,
  data: string,
) {
  const key = scope.threadId ?? scope.workflowKey;
  if (!key) throw new Error("No workspace selected.");
  return requestJson<{ saved: boolean }>(
    `${FILES_ROUTES}/${scope.threadId ? "sessions" : "workflow-project"}/${encodeURIComponent(key)}/file-upload`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path, data }),
    },
  );
}

/**
 * An image or audio item a message sent by address, as a data URL: how the
 * remote relay carries it (locally the page loads the address itself).
 */
export async function getConversationMediaDataUrl(
  ref: string,
): Promise<string> {
  const { dataUrl } = await requestJson<{ dataUrl: string }>(
    `${ref}&format=json`,
  );
  return dataUrl;
}

export async function getGeneratedImage(
  sessionId: string,
  itemId: string,
  homeId?: string,
  signal?: AbortSignal,
): Promise<{ dataUrl: string }> {
  return requestJson(
    pinCodexHomeToApiUrl(
      `/api/sessions/${encodeURIComponent(sessionId)}/generated-image/${encodeURIComponent(itemId)}`,
      homeId,
    ),
    { signal },
  );
}

export async function getWorkflowProjectFileContent(
  workflowKey: string,
  path: string,
  page: number = 1,
  signal?: AbortSignal,
): Promise<SessionFileContentResponse> {
  const params = fileContentQuery(path, page);
  return requestJson<SessionFileContentResponse>(
    `/api/workflow-project/${encodeURIComponent(workflowKey)}/file-content?${params.toString()}`,
    { signal },
  );
}

export async function getWorkflowProjectSkills(
  workflowKey: string,
): Promise<SessionSkillsResponse> {
  return requestJson<SessionSkillsResponse>(
    `/api/workflow-project/${encodeURIComponent(workflowKey)}/skills`,
  );
}

export async function getWorkflowProjectHooks(
  workflowKey: string,
): Promise<SessionHooksResponse> {
  return requestJson<SessionHooksResponse>(
    `${HOOKS_ROUTES}/workflow-project/${encodeURIComponent(workflowKey)}/hooks`,
  );
}

export async function setWorkflowProjectHookState(
  workflowKey: string,
  input: SessionHooksConfigWriteRequest,
): Promise<SessionHooksConfigWriteResponse> {
  return requestJson<SessionHooksConfigWriteResponse>(
    `${HOOKS_ROUTES}/workflow-project/${encodeURIComponent(workflowKey)}/hooks/config`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    },
  );
}

export async function setWorkflowProjectSkillEnabled(
  workflowKey: string,
  input: SessionSkillConfigWriteRequest,
): Promise<SessionSkillConfigWriteResponse> {
  return requestJson<SessionSkillConfigWriteResponse>(
    `/api/workflow-project/${encodeURIComponent(workflowKey)}/skills/config`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    },
  );
}

export async function startCodexReview(
  threadId: string,
  target: CodexReviewTarget,
): Promise<CodexReviewResult> {
  codexThreadStateLoader.clearMatching((key) =>
    key.startsWith(currentHomeThreadCachePrefix(threadId)),
  );
  return requestJsonAndNotifyConversation<CodexReviewResult>(
    threadId,
    `/api/codex/threads/${encodeURIComponent(threadId)}/review`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target }),
    },
  );
}

export function getCodexMemoryStatus(): Promise<CodexMemoryStatus> {
  return requestJson("/api/plugins/codex-deck.memory/routes/memories/status");
}
export function getCodexThreadMemory(
  threadId: string,
): Promise<CodexThreadMemory> {
  return requestJson(
    `/api/plugins/codex-deck.memory/routes/threads/${encodeURIComponent(threadId)}/memory`,
  );
}

export function getCodexHookRuns(
  threadId: string,
): Promise<{ runs: CodexHookRun[] }> {
  return requestJson(
    `${HOOKS_ROUTES}/threads/${encodeURIComponent(threadId)}/hook-runs`,
  );
}

export function getCodexOperationalNotifications(
  threadId?: string | null,
  homeId?: string,
): Promise<{ notifications: CodexOperationalNotification[] }> {
  return requestJson(
    pinCodexHomeToApiUrl(
      `/api/codex/notifications${threadId ? `?threadId=${encodeURIComponent(threadId)}` : ""}`,
      homeId,
    ),
  );
}

export function getCodexBackgroundTerminals(
  threadId: string,
): Promise<{ terminals: CodexBackgroundTerminal[] }> {
  return requestJson(
    `/api/codex/threads/${encodeURIComponent(threadId)}/background-terminals`,
  );
}
export function terminateCodexBackgroundTerminal(
  threadId: string,
  processId: string,
): Promise<{ terminated: boolean }> {
  return requestJson(
    `/api/codex/threads/${encodeURIComponent(threadId)}/background-terminals/${encodeURIComponent(processId)}/terminate`,
    { method: "POST" },
  );
}

type CodexQueuedMessage = import("@codex-deck/api").CodexQueuedMessage;
function threadQueueUrl(threadId: string, suffix = ""): string {
  return `/api/codex/threads/${encodeURIComponent(threadId.trim())}/queue${suffix}`;
}
export function getCodexThreadQueue(
  threadId: string,
  homeId?: string,
): Promise<import("@codex-deck/api").CodexThreadQueueSnapshot> {
  return requestCodexSnapshot(
    pinCodexHomeToApiUrl(threadQueueUrl(threadId), homeId),
  );
}
/** `supported: false` means the app-server has no shared queue. */
export function addCodexThreadQueueMessage(
  threadId: string,
  input: SendCodexMessageInputItem[],
  clientUserMessageId?: string,
  homeId?: string,
): Promise<{ supported: boolean; item?: CodexQueuedMessage }> {
  return requestJson(pinCodexHomeToApiUrl(threadQueueUrl(threadId), homeId), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ input, clientUserMessageId }),
  });
}
export function updateCodexThreadQueueMessage(
  threadId: string,
  itemId: string,
  text: string,
  homeId?: string,
): Promise<{ item: CodexQueuedMessage }> {
  return requestJson(
    pinCodexHomeToApiUrl(
      threadQueueUrl(threadId, `/${encodeURIComponent(itemId)}`),
      homeId,
    ),
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    },
  );
}
export function deleteCodexThreadQueueMessage(
  threadId: string,
  itemId: string,
  homeId?: string,
): Promise<{ deleted: boolean }> {
  return requestJson(
    pinCodexHomeToApiUrl(
      threadQueueUrl(threadId, `/${encodeURIComponent(itemId)}`),
      homeId,
    ),
    {
      method: "DELETE",
    },
  );
}
export function reorderCodexThreadQueue(
  threadId: string,
  ids: string[],
): Promise<{ ok: boolean }> {
  return requestJson(threadQueueUrl(threadId, "/reorder"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids }),
  });
}
export function moveCodexThreadQueueMessage(
  threadId: string,
  itemId: string,
  direction: "up" | "down",
  homeId?: string,
): Promise<{ moved: boolean }> {
  return requestJson(
    pinCodexHomeToApiUrl(
      threadQueueUrl(threadId, `/${encodeURIComponent(itemId)}/move`),
      homeId,
    ),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ direction }),
    },
  );
}
export function startCodexThreadQueueMessage(
  threadId: string,
  itemId: string,
  homeId?: string,
): Promise<{ ok: boolean; turnId: string | null }> {
  return requestJsonAndNotifyConversation(
    threadId.trim(),
    pinCodexHomeToApiUrl(
      threadQueueUrl(threadId, `/${encodeURIComponent(itemId)}/start`),
      homeId,
    ),
    { method: "POST" },
  );
}

export function getCodexMcpInventory(
  threadId: string | null,
): Promise<import("@codex-deck/api").McpInventorySnapshot> {
  return requestJson(
    `/api/codex/mcp${threadId ? `?threadId=${encodeURIComponent(threadId)}` : ""}`,
  );
}
export function loginCodexMcpServer(
  name: string,
  threadId: string | null,
  environmentId?: string | null,
): Promise<{ authorizationUrl: string; loginId?: string }> {
  return requestJson("/api/codex/mcp/login", {
    method: "POST",
    body: JSON.stringify({ name, threadId, environmentId }),
  });
}
export function reloadCodexMcpServers(): Promise<{ ok: boolean }> {
  return requestJson("/api/codex/mcp/reload", { method: "POST" });
}

export function readCodexMcpAppResource(
  input: {
    threadId: string;
    callId: string;
  },
  homeId?: string,
): Promise<import("@codex-deck/api").CodexMcpAppResourceResponse> {
  return requestJson(
    pinCodexHomeToApiUrl("/api/codex/mcp-apps/resource", homeId),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
  );
}

export function callCodexMcpAppTool(
  input: {
    threadId: string;
    callId: string;
    tool: string;
    arguments: Record<string, unknown>;
  },
  homeId?: string,
): Promise<import("@codex-deck/api").CodexMcpAppToolCallResponse> {
  return requestJson(
    pinCodexHomeToApiUrl("/api/codex/mcp-apps/tool-call", homeId),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
  );
}

export function getCodexIdeContextStatus(input: {
  threadId?: string | null;
  cwd?: string | null;
}): Promise<import("@codex-deck/api").CodexIdeContextStatus> {
  const params = new URLSearchParams();
  if (input.threadId) params.set("threadId", input.threadId);
  if (input.cwd) params.set("cwd", input.cwd);
  const query = params.toString();
  return requestJson(`/api/codex/ide-context${query ? `?${query}` : ""}`);
}

export function getCodexUsageDashboard(
  threadId: string | null,
): Promise<import("@codex-deck/api").UsageDashboardSnapshot> {
  return requestJson(
    `/api/plugins/codex-deck.usage/routes/usage${threadId ? `?threadId=${encodeURIComponent(threadId)}` : ""}`,
  );
}
export function consumeCodexResetCredit(
  idempotencyKey: string,
  creditId: string | null,
): Promise<{ outcome: string }> {
  return requestJson(
    "/api/plugins/codex-deck.usage/routes/usage/reset-credit",
    {
      method: "POST",
      body: JSON.stringify({ idempotencyKey, creditId }),
    },
  );
}

export function getCodexRecap(
  threadId: string,
): Promise<{ recap: import("@codex-deck/api").ConversationRecap | null }> {
  return requestJson(
    `/api/plugins/codex-deck.recap/routes/threads/${encodeURIComponent(threadId)}/recap`,
  );
}
export function startCodexRecap(
  threadId: string,
): Promise<{ recap: import("@codex-deck/api").ConversationRecap }> {
  return requestJson(
    `/api/plugins/codex-deck.recap/routes/threads/${encodeURIComponent(threadId)}/recap`,
    { method: "POST" },
  );
}

export function getCodexExperimentalFeatures(
  threadId: string | null,
): Promise<{ features: import("@codex-deck/api").ExperimentalFeature[] }> {
  return requestJson(
    `/api/plugins/codex-deck.experimental/routes/experimental${threadId ? `?threadId=${encodeURIComponent(threadId)}` : ""}`,
  );
}
export function setCodexExperimentalFeatures(
  threadId: string | null,
  updates: Record<string, boolean>,
): Promise<import("@codex-deck/api").ExperimentalWriteResult> {
  return requestJson(
    "/api/plugins/codex-deck.experimental/routes/experimental",
    {
      method: "POST",
      body: JSON.stringify({ threadId, updates }),
    },
  );
}

export function getCodexDaybreak(
  threadId: string,
  model: string | null,
): Promise<import("@codex-deck/api").DaybreakState> {
  return requestJson(
    `/api/plugins/codex-deck.daybreak/routes/threads/${encodeURIComponent(threadId)}/daybreak${model ? `?model=${encodeURIComponent(model)}` : ""}`,
  );
}
export function setCodexDaybreak(
  threadId: string,
  enabled: boolean,
  model: string | null,
): Promise<import("@codex-deck/api").DaybreakState> {
  return requestJson(
    `/api/plugins/codex-deck.daybreak/routes/threads/${encodeURIComponent(threadId)}/daybreak`,
    { method: "POST", body: JSON.stringify({ enabled, model }) },
  );
}

export function getCodexWarnings(
  threadId: string | null,
): Promise<{ warnings: CodexOperationalNotification[] }> {
  return requestJson(
    `/api/plugins/codex-deck.warnings/routes/warnings${threadId ? `?threadId=${encodeURIComponent(threadId)}` : ""}`,
  );
}
export function getCodexConfigDiagnostics(
  threadId: string | null,
): Promise<import("@codex-deck/api").ConfigDiagnostics> {
  return requestJson(
    `/api/plugins/codex-deck.diagnostics/routes/debug-config${threadId ? `?threadId=${encodeURIComponent(threadId)}` : ""}`,
  );
}

export function changeCodexWorkingDirectory(
  threadId: string,
  path: string,
  currentCwd: string | null,
): Promise<import("@codex-deck/api").WorkingDirectoryChangeResult> {
  return requestJson(
    `/api/codex/threads/${encodeURIComponent(threadId)}/working-directory`,
    { method: "POST", body: JSON.stringify({ path, currentCwd }) },
  );
}

export function previewCodexPermissions(
  homeId: string,
  cwd?: string | null,
): Promise<import("@codex-deck/api").CodexPermissionSnapshot> {
  return requestJson(
    pinCodexHomeToApiUrl(
      "/api/codex/permissions" + (cwd ? "?cwd=" + encodeURIComponent(cwd) : ""),
      homeId,
    ),
  );
}

/**
 * `resume: false` reads without loading the thread on the app server: the
 * last settings seen, or those of its last turn.
 */
export function getCodexPermissions(
  threadId: string,
  options: { resume?: boolean; homeId?: string } = {},
): Promise<import("@codex-deck/api").CodexPermissionSnapshot> {
  return requestJson(
    pinCodexHomeToApiUrl(
      `/api/codex/threads/${encodeURIComponent(threadId)}/permissions${
        options.resume === false ? "?resume=0" : ""
      }`,
      options.homeId,
    ),
  );
}
export function setCodexPermissions(
  threadId: string,
  selection: import("@codex-deck/api").CodexPermissionSelection,
  homeId?: string,
): Promise<import("@codex-deck/api").CodexPermissionSnapshot> {
  return requestJson(
    pinCodexHomeToApiUrl(
      `/api/codex/threads/${encodeURIComponent(threadId)}/permissions`,
      homeId,
    ),
    { method: "POST", body: JSON.stringify(selection) },
  );
}

export function getCodexAutoReview(
  threadId: string,
  homeId?: string,
): Promise<import("@codex-deck/api").CodexGuardianSnapshot> {
  return requestJson(
    pinCodexHomeToApiUrl(
      `/api/codex/threads/${encodeURIComponent(threadId)}/auto-review`,
      homeId,
    ),
  );
}
export function approveCodexAutoReviewDenial(
  threadId: string,
  reviewId: string,
  homeId?: string,
): Promise<import("@codex-deck/api").CodexGuardianSnapshot> {
  return requestJson(
    pinCodexHomeToApiUrl(
      `/api/codex/threads/${encodeURIComponent(threadId)}/auto-review/${encodeURIComponent(reviewId)}/approve`,
      homeId,
    ),
    { method: "POST" },
  );
}

export async function getSessionBranches(cwd: string, homeId?: string) {
  const result = await requestJson<{
    repository: import("@codex-deck/api").SessionBranches | null;
  }>(
    pinCodexHomeToApiUrl(
      `/api/codex/worktrees/branches?cwd=${encodeURIComponent(cwd)}`,
      homeId,
    ),
  );
  return result.repository;
}

function worktreePath(threadId: string | null) {
  return threadId
    ? `/api/codex/threads/${encodeURIComponent(threadId)}/worktrees`
    : "/api/codex/worktrees";
}

export function getCodexWorktrees(
  threadId: string | null,
  cwd: string | null,
): Promise<import("@codex-deck/api").CodexWorktreeList> {
  return requestJson(
    `${worktreePath(threadId)}${cwd ? `?cwd=${encodeURIComponent(cwd)}` : ""}`,
  );
}
export function startCodexWorktree(
  threadId: string,
  mode: import("@codex-deck/api").CodexWorktreeMode,
  currentCwd: string | null,
): Promise<import("@codex-deck/api").CodexWorktreeStartResult> {
  return requestJson(worktreePath(threadId), {
    method: "POST",
    body: JSON.stringify({ mode, currentCwd }),
  });
}
export function removeCodexWorktree(
  threadId: string | null,
  root: string,
  currentCwd: string | null,
): Promise<{ message: string }> {
  return requestJson(`${worktreePath(threadId)}/remove`, {
    method: "POST",
    body: JSON.stringify({ root, currentCwd }),
  });
}
