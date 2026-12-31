import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import type { Context, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { streamSSE } from "hono/streaming";
import {
  CodexAppServerRpcError,
  CodexAppServerTransportError,
  getCodexAppServerClient,
  type CodexAppServerClientFacade,
} from "../codex-app-server";
import { CodexInputError } from "../codex-input-error";
import { parseOutputSchemaInput } from "../codex-output-schema";
import {
  parseApprovalPolicy,
  parseApprovalsReviewer,
} from "../codex-permissions";
import { RealtimeVoiceError } from "../codex-realtime";
import { parseReviewTarget } from "../codex-review";
import {
  parseAttachmentInput,
  parseForkBoundary,
  parseRevertTurnId,
  ThreadHistoryRequestError,
} from "../codex-thread-history";
import {
  isUnsupportedThreadQueueError,
  THREAD_QUEUE_UNSUPPORTED_MESSAGE,
  type CodexQueueInputItem,
} from "../codex-thread-queue";
import {
  changeThreadWorkingDirectory,
  CodexWorkspaceError,
} from "../codex-working-directory";
import { parseSessionCheckout } from "../codex-worktree-git";
import {
  clearGitWorktreeParentCache,
  resolveGitWorktreeParent,
} from "../git-worktree-parent";
import type { LlmConversations } from "../llm-conversations";
import { llmConversationMessages } from "../llm-messages";
import type { CodexElicitationResponse } from "../mcp-elicitation";
import { planMessageSend } from "../plugins/before-message";
import { isPluginError } from "../plugins/errors";
import type { FirstMessageJobs } from "../plugins/first-message";
import type { PluginHost } from "../plugins/host";
import type { PluginIngest } from "../plugins/ingest";
import { serviceTierAvailable } from "../service-tiers";
import { sideConversationItems } from "../session-origins";
import {
  archiveSession,
  AttachedSessionConflictError,
  deleteSession,
  editConversationMessage,
  fixDanglingTurns,
  getConversation,
  getConversationMessageWindow,
  getSessionContext,
  getSessions,
  getSessionWaitState,
  refreshSessionRollout,
  sessionExists,
  type CodexApprovalResponsePayload,
  type CodexAppServerEvent,
  type CodexHomeDescriptor,
  type CodexThreadGoalStatus,
  type ConversationMessage,
  type SessionsRemovedEvent,
} from "../storage";
import { onLlmHistoryChange } from "../watcher";
import type {
  AgentDescriptor,
  AgentSessionView,
  AgentsServerService,
} from "../../builtin-plugins/agents/types";
import { agentOriginId } from "../../builtin-plugins/agents/types";
import { applyIdeContextForSend } from "./ide-context-routes";
import {
  AGENT_PAGE_SESSION_API_COMMANDS,
  applyAgentSessionSettings,
  CHAT_SESSION_API_COMMANDS,
  clampWaitMs,
  CODEX_SESSION_API_COMMANDS,
  extractAgentTurnSummary,
  extractLatestAssistantText,
  findAgentChoice,
  INIT_AGENTS_MD_PROMPT,
  isAgentHomeId,
  isLlmHomeId,
  isNonSteerableTurnErrorMessage,
  normalizeSessionSendInput,
  parseCollaborationModeValue,
  parseEffortValue,
  parsePermissionCommandArgs,
  parseServiceTierValue,
  parseSessionApprovalPolicy,
  parseSessionPermission,
  parseSessionSendMode,
  parseSessionSlashCommand,
  parseUserInputAnswersPayload,
  providerIdFromHomeId,
  resolveAgentSessionKey,
  resolveLlmSessionRef,
  SessionApiError,
  type SessionHomeKind,
  type SessionPermissionLevel,
  type SessionSlashCommandSpec,
} from "./session-api-helpers";
import {
  normalizeCwdPath,
  parseOptionalString,
  responseStatusForError,
  toErrorMessage,
} from "./utils";

const FIRST_MESSAGE_CONTEXT_KEY = "plugin-context";
const INTERRUPT_SETTLE_TIMEOUT_MS = 10_000;
const INTERRUPT_POLL_MS = 150;
const WAIT_FALLBACK_POLL_MS = 1_000;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SessionApiDeps {
  /** Current Codex home id served by this process (e.g. `"main"` or secondary id). */
  currentHomeId: () => string;
  /** Main Codex home id (`"main"`). */
  mainHomeId: string;
  /** All configured homes (Codex + Chat + Agent) with paths & availability. */
  listHomes: () => Promise<
    Array<
      CodexHomeDescriptor & {
        path?: string | null;
        type?: string;
        typeName?: string;
      }
    >
  >;
  /** Configured Agent homes (from Agents built-in). */
  agents: () => AgentsServerService | undefined;
  /** Chat provider conversations store (main home). */
  llm: LlmConversations;
  /** Plugin host (for first-message / before-send transforms). */
  pluginHost: PluginHost;
  /** First-message jobs runner. */
  firstMessage: FirstMessageJobs;
  /** Plugin event ingest (records manual actions & thread replacements). */
  ingest: PluginIngest;
  /** Ensure Codex app-server event subscription is active. */
  subscribeAppServer: () => void;
  /** Subscribe to live Codex app-server events on this process. */
  onAppServerEvent: (
    listener: (event: CodexAppServerEvent) => void,
  ) => () => void;
  /** Wake live browser conversation streams for a thread. */
  wakeConversation: (threadId: string) => void;
  /** Broadcast removed sessions to connected browsers. */
  emitSessionsRemoved: (event: SessionsRemovedEvent) => void;
  /** Delegate workspace endpoints (`/diff`, `/files`, `/skills`, `/hooks`, `/terminals`, `/ide`) to the same Hono app. */
  internalFetch: (request: Request) => Promise<Response>;
  /** Override Codex client (for tests); defaults to `getCodexAppServerClient`. */
  getClient?: () => CodexAppServerClientFacade;
}

interface ResolvedSessionTarget {
  kind: SessionHomeKind;
  homeId: string;
  /** Canonical Codex threadId, Agent key (`<agentId>/<sessionId>`), or Chat conversationId. */
  sessionId: string;
  agentId?: string;
  rawAgentSessionId?: string;
  providerId?: string;
}

function pluginErrorStatus(code: string): 400 | 403 | 404 | 409 | 501 | 503 {
  switch (code) {
    case "invalid-input":
      return 400;
    case "not-permitted":
      return 403;
    case "not-found":
      return 404;
    case "conflict":
    case "busy":
      return 409;
    case "service-unavailable":
      return 503;
    default:
      return 400;
  }
}

function sendErrorResponse(c: Context, error: unknown): Response {
  if (error instanceof SessionApiError) {
    return c.json({ error: error.message, code: error.code }, error.status);
  }
  if (isPluginError(error)) {
    return c.json(
      { error: error.message, code: error.code },
      pluginErrorStatus(error.code),
    );
  }
  if (error instanceof HTTPException) {
    return c.json(
      { error: error.message, code: `http-${error.status}` },
      error.status,
    );
  }
  if (
    error instanceof CodexWorkspaceError ||
    error instanceof ThreadHistoryRequestError ||
    error instanceof RealtimeVoiceError
  ) {
    return c.json(
      { error: error.message, code: "request-error" },
      error.status as 400,
    );
  }
  if (error instanceof CodexInputError) {
    return c.json({ error: error.message, code: "invalid-input" }, 400);
  }
  if (error instanceof AttachedSessionConflictError) {
    return c.json({ error: error.message, code: "conflict" }, 409);
  }
  if (isUnsupportedThreadQueueError(error)) {
    return c.json(
      {
        error: THREAD_QUEUE_UNSUPPORTED_MESSAGE,
        code: "unsupported",
        unsupported: true,
      },
      501,
    );
  }
  const message = toErrorMessage(error);
  const lowered = message.toLowerCase();
  if (
    lowered.includes("session not found") ||
    lowered.includes("request not found") ||
    lowered.includes("conversation not found")
  ) {
    return c.json({ error: message, code: "not-found" }, 404);
  }
  if (lowered.includes("already in progress")) {
    return c.json({ error: message, code: "conflict" }, 409);
  }
  return c.json(
    { error: message, code: "error" },
    responseStatusForError(error),
  );
}

async function readJsonRecord(c: Context): Promise<Record<string, unknown>> {
  const raw = await c.req.json().catch(() => undefined);
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new SessionApiError(
      400,
      "invalid-input",
      "Request body must be a JSON object.",
    );
  }
  return raw as Record<string, unknown>;
}

function queryHomeId(c: Context): string | null {
  const value = (
    c.req.query("homeId") ??
    c.req.query("codexHome") ??
    ""
  ).trim();
  return value || null;
}

function isGoalStatus(value: unknown): value is CodexThreadGoalStatus {
  return (
    value === "active" ||
    value === "paused" ||
    value === "blocked" ||
    value === "usageLimited" ||
    value === "budgetLimited" ||
    value === "complete"
  );
}

function parseReviewInstructionsToTarget(args: string): unknown {
  const trimmed = args.trim();
  if (!trimmed) return { type: "uncommittedChanges" };
  const baseMatch = /^base\s+(\S+)$/i.exec(trimmed);
  if (baseMatch) return { type: "baseBranch", branch: baseMatch[1] };
  const commitMatch = /^commit\s+(\S+)(?:\s+([\s\S]+))?$/i.exec(trimmed);
  if (commitMatch) {
    return {
      type: "commit",
      sha: commitMatch[1],
      ...(commitMatch[2]?.trim() ? { title: commitMatch[2].trim() } : {}),
    };
  }
  if (/^uncommitted$/i.test(trimmed)) return { type: "uncommittedChanges" };
  return { type: "custom", instructions: trimmed };
}

function extractTotalTokensFromContext(
  context: Awaited<ReturnType<typeof getSessionContext>> | null,
): number {
  const usage = context?.tokenUsage;
  if (!usage) return 0;
  if (
    typeof usage.totalTokens === "number" &&
    Number.isFinite(usage.totalTokens)
  ) {
    return usage.totalTokens;
  }
  const sum = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
  return Number.isFinite(sum) ? sum : 0;
}

/**
 * Unified, server-authoritative Session Control API (`/api/v1/*`).
 *
 * Every operation executes directly on the owning Codex Deck server process:
 * - Main Codex home -> main process `getCodexAppServerClient()`
 * - Secondary Codex homes -> forwarded by `create-server.ts` via
 *   `homeRuntimeManager` to that home's own forked runtime process
 * - ACP Agent homes (`agent:<id>`) -> main process `AgentsRuntime`
 * - Chat Provider homes (`llm:<id>`) -> main process `LlmConversations`
 */
export function registerSessionApiRoutes(app: Hono, deps: SessionApiDeps) {
  const getClient = () => (deps.getClient ?? getCodexAppServerClient)();

  const requireAgents = (): AgentsServerService => {
    const service = deps.agents();
    if (!service) {
      throw new SessionApiError(
        503,
        "service-unavailable",
        "The Agents plugin is not enabled on this Codex Deck instance.",
      );
    }
    return service;
  };

  const resolveHomeKind = async (
    rawHomeId: string | null,
  ): Promise<{ kind: SessionHomeKind; homeId: string }> => {
    if (!rawHomeId) {
      return { kind: "codex", homeId: deps.currentHomeId() };
    }
    if (isAgentHomeId(rawHomeId)) {
      return { kind: "agent", homeId: rawHomeId };
    }
    if (isLlmHomeId(rawHomeId)) {
      return { kind: "llm", homeId: rawHomeId };
    }
    // Also support bare agent id when it matches an existing agent home and not a Codex home.
    const homes = await deps.listHomes();
    const exact = homes.find((h) => h.id === rawHomeId);
    if (exact) {
      const kind: SessionHomeKind =
        exact.kind === "agent"
          ? "agent"
          : exact.kind === "llm"
            ? "llm"
            : "codex";
      return { kind, homeId: exact.id };
    }
    const bareAgent = homes.find(
      (h) => h.kind === "agent" && h.agentId === rawHomeId,
    );
    if (bareAgent) {
      return { kind: "agent", homeId: bareAgent.id };
    }
    if (rawHomeId === deps.currentHomeId()) {
      return { kind: "codex", homeId: rawHomeId };
    }
    throw new SessionApiError(404, "not-found", `Unknown home: ${rawHomeId}`);
  };

  const resolveSessionTarget = async (
    c: Context,
    bodyHomeId?: unknown,
  ): Promise<ResolvedSessionTarget> => {
    const rawId = c.req.param("id")?.trim() ?? "";
    if (!rawId) {
      throw new SessionApiError(
        400,
        "invalid-input",
        "session id is required.",
      );
    }
    const explicitHome =
      queryHomeId(c) ??
      (typeof bodyHomeId === "string" && bodyHomeId.trim()
        ? bodyHomeId.trim()
        : null);

    if (explicitHome) {
      const resolved = await resolveHomeKind(explicitHome);
      if (resolved.kind === "agent") {
        const ref = resolveAgentSessionKey(rawId, resolved.homeId);
        if (!ref) {
          throw new SessionApiError(
            400,
            "invalid-input",
            "Invalid agent session id.",
          );
        }
        return {
          kind: "agent",
          homeId: resolved.homeId,
          sessionId: ref.key,
          agentId: ref.agentId,
          rawAgentSessionId: ref.sessionId,
        };
      }
      if (resolved.kind === "llm") {
        const ref = resolveLlmSessionRef(rawId, resolved.homeId);
        if (!ref) {
          throw new SessionApiError(
            400,
            "invalid-input",
            "Invalid chat conversation id.",
          );
        }
        return {
          kind: "llm",
          homeId: resolved.homeId,
          sessionId: ref.conversationId,
          providerId: ref.providerId,
        };
      }
      return {
        kind: "codex",
        homeId: resolved.homeId,
        sessionId: rawId,
      };
    }

    // Auto-detect from sessionId when homeId is omitted
    const llmRef = resolveLlmSessionRef(rawId, null);
    if (llmRef) {
      return {
        kind: "llm",
        homeId: `llm:${llmRef.providerId}`,
        sessionId: llmRef.conversationId,
        providerId: llmRef.providerId,
      };
    }
    const agentRef = resolveAgentSessionKey(rawId, null);
    if (agentRef) {
      const homes = await deps.listHomes();
      if (
        homes.some((h) => h.kind === "agent" && h.agentId === agentRef.agentId)
      ) {
        return {
          kind: "agent",
          homeId: agentOriginId(agentRef.agentId),
          sessionId: agentRef.key,
          agentId: agentRef.agentId,
          rawAgentSessionId: agentRef.sessionId,
        };
      }
    }
    return {
      kind: "codex",
      homeId: deps.currentHomeId(),
      sessionId: rawId,
    };
  };

  const ensureValidCwd = async (rawCwd: unknown): Promise<string> => {
    const cwd = typeof rawCwd === "string" ? normalizeCwdPath(rawCwd) : "";
    if (!cwd) {
      throw new SessionApiError(400, "invalid-input", "cwd is required.");
    }
    try {
      const info = await stat(cwd);
      if (!info.isDirectory()) {
        throw new SessionApiError(
          400,
          "invalid-input",
          `Project path is not a directory: ${cwd}`,
        );
      }
    } catch (error) {
      if (error instanceof SessionApiError) throw error;
      const code =
        typeof error === "object" && error !== null && "code" in error
          ? (error as { code?: unknown }).code
          : null;
      if (code === "ENOENT") {
        throw new SessionApiError(
          400,
          "invalid-input",
          `Project path does not exist: ${cwd}`,
        );
      }
      throw error;
    }
    return cwd;
  };

  const formatAgentSessionState = (
    target: ResolvedSessionTarget,
    view: AgentSessionView,
    messages?: ConversationMessage[],
  ) => {
    const allMessages = messages ?? view.messages ?? [];
    const output = extractAgentTurnSummary(allMessages);
    return {
      sessionId: view.key,
      rawSessionId: view.sessionId,
      homeId: target.homeId,
      homeKind: "agent" as const,
      agentId: view.agentId,
      exists: true,
      open: view.status !== "closed",
      held: view.status !== "closed",
      title: view.title,
      cwd: view.cwd,
      ...(view.worktreeParent ? { worktreeParent: view.worktreeParent } : {}),
      status:
        view.permissions.length > 0 && view.status === "running"
          ? "waiting"
          : view.status,
      activeTurnId: view.status === "running" ? "active" : null,
      isGenerating: view.status === "running",
      error: view.error ?? output.errorMessage,
      latestAssistantText: output.finalText,
      pendingInteraction: view.permissions.length > 0,
      pendingInteractions: {
        questions: [],
        approvals: view.permissions,
        elicitations: [],
        agentPermissions: view.permissions,
        autoReviewDenials: [],
      },
      queue: {
        supported: true,
        items: view.queue,
      },
      composer: {
        models: view.models,
        modes: view.modes,
        configOptions: view.configOptions,
        autoApprove: view.autoApprove,
        commands: view.commands,
        images: view.images,
        audio: view.audio === true,
      },
      usage: view.usage,
      tokensUsed: view.usage?.used ?? 0,
      version: view.version,
      revision: view.revision,
      epoch: view.epoch,
    };
  };

  const readCodexSessionSnapshot = async (
    threadId: string,
    homeId: string,
    options: {
      turnId?: string | null;
      includeStatusDetails?: boolean;
    } = {},
  ) => {
    deps.subscribeAppServer();
    const client = getClient();
    const [
      existsInfo,
      stateResult,
      pluginSession,
      contextResult,
      threadSummary,
    ] = await Promise.all([
      sessionExists(threadId).catch(() => ({ exists: false })),
      client.getThreadState(threadId, options.turnId ?? null).catch(() => null),
      client.readPluginSession?.(threadId).catch(() => null) ??
        Promise.resolve(null),
      getSessionContext(threadId).catch(() => null),
      client.getThreadSummary?.(threadId).catch(() => null) ??
        Promise.resolve(null),
    ]);
    const questions = client.listPendingUserInputRequests(threadId);
    const approvals = client.listPendingApprovalRequests?.(threadId) ?? [];
    const elicitations = client.listPendingElicitations?.(threadId) ?? [];
    const autoReviewDenials =
      client.readGuardianReviews?.(threadId)?.denials ?? [];
    const heldList = client.heldThreadSnapshot?.() ?? [];
    const heldEntry = heldList.find((entry) => entry.threadId === threadId);
    const heldElsewhere = client.isThreadHeldElsewhere?.(threadId) ?? false;

    let statusDetails: unknown = null;
    if (options.includeStatusDetails && client.getThreadLiveStatus) {
      statusDetails = await client
        .getThreadLiveStatus(threadId)
        .catch(() => null);
    }

    let isGenerating = stateResult?.isGenerating ?? false;
    let activeTurnId =
      stateResult?.activeTurnId ?? pluginSession?.activeTurnId ?? null;
    let requestedTurnStatus = stateResult?.requestedTurnStatus ?? null;
    if (!isGenerating) {
      const waitState = await getSessionWaitState(threadId).catch(() => null);
      if (waitState?.isWaiting) {
        isGenerating = true;
        activeTurnId = activeTurnId ?? waitState.activeTurnId;
      }
    }

    const turns = pluginSession?.turns ?? [];
    const requestedTurn = options.turnId
      ? (turns.find((t) => t.id === options.turnId) ?? null)
      : null;
    const latestTurn = requestedTurn ?? turns.at(-1) ?? null;
    if (!requestedTurnStatus && requestedTurn?.status) {
      requestedTurnStatus = requestedTurn.status;
    }

    let latestAssistantText = latestTurn?.assistantText?.trim() ?? "";
    if (!latestAssistantText && existsInfo.exists) {
      const messages = await getConversation(threadId).catch(() => []);
      latestAssistantText = extractLatestAssistantText(messages);
    }

    const pendingInteraction =
      questions.length > 0 || approvals.length > 0 || elicitations.length > 0;

    const status = pendingInteraction
      ? "waiting"
      : isGenerating
        ? "running"
        : heldEntry?.status === "error"
          ? "error"
          : "idle";

    const cwd = pluginSession?.cwd ?? threadSummary?.cwd ?? null;
    const queue = pluginSession?.queue ??
      (await client
        .listThreadQueue?.(threadId)
        .catch(() => ({ supported: false, items: [] }))) ?? {
        supported: false,
        items: [],
      };
    const tokensUsed = extractTotalTokensFromContext(contextResult);
    const exists =
      existsInfo.exists ||
      Boolean(threadSummary) ||
      Boolean(pluginSession) ||
      Boolean(heldEntry) ||
      Boolean(stateResult?.activeTurnId);

    return {
      sessionId: threadId,
      homeId,
      homeKind: "codex" as const,
      exists,
      open: Boolean(heldEntry),
      held: Boolean(heldEntry),
      heldElsewhere,
      title: threadSummary?.name ?? threadSummary?.preview ?? null,
      cwd,
      worktreeParent: cwd
        ? await resolveGitWorktreeParent(cwd).catch(() => null)
        : null,
      interactive: pluginSession?.interactive ?? true,
      status,
      activeTurnId,
      isGenerating,
      requestedTurnId: options.turnId ?? null,
      requestedTurnStatus,
      latestTurn: latestTurn
        ? {
            id: latestTurn.id,
            status: latestTurn.status,
            error: latestTurn.error,
            userText: latestTurn.userText,
            assistantText: latestTurn.assistantText ?? "",
            completedAt: latestTurn.completedAt,
          }
        : null,
      turnsCount: turns.length,
      latestAssistantText,
      error: latestTurn?.error?.message ?? null,
      pendingInteraction,
      pendingInteractions: {
        questions,
        approvals,
        elicitations,
        agentPermissions: [],
        autoReviewDenials,
      },
      queue,
      tokensUsed,
      context: contextResult,
      ...(statusDetails ? { statusDetails } : {}),
    };
  };

  /** Wait until a Codex thread's active turn settles after interrupt (for stop_and_send). */
  const waitForCodexInterruptSettle = async (
    threadId: string,
    signal?: AbortSignal,
  ): Promise<void> => {
    const client = getClient();
    const deadline = Date.now() + INTERRUPT_SETTLE_TIMEOUT_MS;
    const isIdle = async () => {
      const state = await client
        .getThreadState(threadId, null)
        .catch(() => null);
      return !state || (!state.isGenerating && !state.activeTurnId);
    };
    if (await isIdle()) return;

    await new Promise<void>((resolve) => {
      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        unsub();
        clearInterval(poll);
        clearTimeout(timer);
        signal?.removeEventListener("abort", done);
        resolve();
      };
      const unsub = deps.onAppServerEvent((event) => {
        if (
          event.threadId === threadId &&
          event.type === "thread_status" &&
          (event.terminalStatus || event.status === "idle")
        ) {
          done();
        }
      });
      const poll = setInterval(() => {
        void isIdle().then((idle) => {
          if (idle || Date.now() >= deadline) done();
        });
      }, INTERRUPT_POLL_MS);
      poll.unref?.();
      const timer = setTimeout(done, INTERRUPT_SETTLE_TIMEOUT_MS);
      timer.unref?.();
      signal?.addEventListener("abort", done, { once: true });
    });
  };

  /** Wait for a Codex, Agent, or Chat turn to settle (or block on interaction). */
  const waitForSessionSettle = async (
    target: ResolvedSessionTarget,
    options: {
      turnId?: string | null;
      timeoutMs: number;
      stopOnInteraction?: boolean;
      signal?: AbortSignal;
      baseMessageCount?: number;
    },
  ) => {
    const deadline = Date.now() + options.timeoutMs;

    if (target.kind === "agent") {
      const agents = requireAgents();
      let lastVersion = -1;
      let lastRevision = -1;
      let lastEpoch: string | null = null;
      while (!options.signal?.aborted) {
        const remaining = deadline - Date.now();
        const waitMs = Math.max(0, Math.min(remaining, 15_000));
        const watched = await agents.watch(
          {
            key: target.sessionId,
            epoch: lastEpoch,
            revision: lastRevision,
            version: lastVersion,
            waitMs: lastVersion >= 0 ? waitMs : 0,
          },
          { signal: options.signal },
        );
        if ("missing" in watched && watched.missing) {
          return {
            done: true,
            timedOut: false,
            waitingForInteraction: false,
            status: watched.stopped ? "interrupted" : "closed",
            turnId: null,
            assistantText: "",
            error: watched.stopped
              ? "Agent session was stopped."
              : "Agent session is no longer open.",
            tokensUsed: 0,
            session: null,
          };
        }
        const view = watched as AgentSessionView;
        lastVersion = view.version;
        lastRevision = view.revision;
        lastEpoch = view.epoch;

        const hasPerms = view.permissions.length > 0;
        if (options.stopOnInteraction && hasPerms) {
          const allMessages =
            (await agents
              .sessionMessages(target.sessionId)
              .catch(() => null)) ?? view.messages;
          return {
            done: false,
            timedOut: false,
            waitingForInteraction: true,
            status: "waiting",
            turnId: null,
            assistantText: extractAgentTurnSummary(
              allMessages,
              options.baseMessageCount ?? 0,
            ).finalText,
            error: null,
            tokensUsed: view.usage?.used ?? 0,
            session: formatAgentSessionState(target, view, allMessages),
          };
        }

        if (view.status !== "running") {
          const allMessages =
            (await agents
              .sessionMessages(target.sessionId)
              .catch(() => null)) ?? view.messages;
          const summary = extractAgentTurnSummary(
            allMessages,
            options.baseMessageCount ?? 0,
          );
          const resolvedStatus =
            view.status === "closed" || view.status === "error"
              ? "failed"
              : summary.interrupted
                ? "interrupted"
                : summary.errorMessage && !summary.finalText
                  ? "failed"
                  : "completed";
          return {
            done: true,
            timedOut: false,
            waitingForInteraction: false,
            status: resolvedStatus,
            turnId: null,
            assistantText: summary.finalText,
            error:
              resolvedStatus === "completed"
                ? null
                : (view.error ??
                  summary.errorMessage ??
                  (resolvedStatus === "interrupted"
                    ? "Agent turn was interrupted."
                    : "Agent turn failed.")),
            tokensUsed: view.usage?.used ?? 0,
            session: formatAgentSessionState(target, view, allMessages),
          };
        }

        if (Date.now() >= deadline) {
          const allMessages =
            (await agents
              .sessionMessages(target.sessionId)
              .catch(() => null)) ?? view.messages;
          return {
            done: false,
            timedOut: true,
            waitingForInteraction: hasPerms,
            status: hasPerms ? "waiting" : "running",
            turnId: null,
            assistantText: extractAgentTurnSummary(
              allMessages,
              options.baseMessageCount ?? 0,
            ).finalText,
            error: null,
            tokensUsed: view.usage?.used ?? 0,
            session: formatAgentSessionState(target, view, allMessages),
          };
        }
      }
      throw new SessionApiError(409, "canceled", "Wait was aborted.");
    }

    if (target.kind === "llm") {
      const providerId = target.providerId!;
      const convId = target.sessionId;
      const checkLlm = async () => {
        const conv = await deps.llm.read(providerId, convId).catch(() => null);
        const lastTurn = conv?.turns.at(-1) ?? null;
        const active = deps.llm.isActive(providerId, convId);
        const settled =
          !active &&
          (!lastTurn || Boolean(lastTurn.assistant || lastTurn.error));
        return { conv, lastTurn, settled };
      };
      const initial = await checkLlm();
      if (initial.settled) {
        return {
          done: true,
          timedOut: false,
          waitingForInteraction: false,
          status: initial.lastTurn?.error ? "failed" : "completed",
          turnId: initial.conv ? String(initial.conv.turns.length - 1) : null,
          assistantText: initial.lastTurn?.assistant ?? "",
          error: initial.lastTurn?.error ?? null,
          tokensUsed: 0,
          session: initial.conv,
        };
      }
      return await new Promise((resolve) => {
        let done = false;
        const finish = async (timedOut: boolean) => {
          if (done) return;
          done = true;
          unsub();
          clearInterval(poll);
          clearTimeout(timer);
          options.signal?.removeEventListener("abort", onAbort);
          const finalState = await checkLlm();
          resolve({
            done: finalState.settled,
            timedOut: timedOut && !finalState.settled,
            waitingForInteraction: false,
            status: !finalState.settled
              ? "running"
              : finalState.lastTurn?.error
                ? "failed"
                : "completed",
            turnId: finalState.conv
              ? String(finalState.conv.turns.length - 1)
              : null,
            assistantText: finalState.lastTurn?.assistant ?? "",
            error: finalState.lastTurn?.error ?? null,
            tokensUsed: 0,
            session: finalState.conv,
          });
        };
        const onAbort = () => void finish(true);
        const unsub = deps.llm.onTurnEnded((event) => {
          if (
            event.providerId === providerId &&
            event.conversationId === convId
          ) {
            void finish(false);
          }
        });
        const poll = setInterval(() => {
          void checkLlm().then((state) => {
            if (state.settled) void finish(false);
          });
        }, WAIT_FALLBACK_POLL_MS);
        poll.unref?.();
        const timer = setTimeout(
          () => void finish(true),
          Math.max(100, deadline - Date.now()),
        );
        timer.unref?.();
        options.signal?.addEventListener("abort", onAbort, { once: true });
      });
    }

    // Codex session wait
    deps.subscribeAppServer();
    const evaluateCodex = async () => {
      const snap = await readCodexSessionSnapshot(
        target.sessionId,
        target.homeId,
        { turnId: options.turnId },
      );
      if (options.stopOnInteraction && snap.pendingInteraction) {
        return { ready: true, waitingForInteraction: true, snap };
      }
      if (options.turnId) {
        const status = snap.requestedTurnStatus ?? snap.latestTurn?.status;
        if (
          status === "completed" ||
          status === "failed" ||
          status === "interrupted"
        ) {
          return { ready: true, waitingForInteraction: false, snap };
        }
      }
      if (!snap.isGenerating && !snap.activeTurnId) {
        return { ready: true, waitingForInteraction: false, snap };
      }
      return { ready: false, waitingForInteraction: false, snap };
    };

    const first = await evaluateCodex();
    if (first.ready) {
      const turnStatus = first.waitingForInteraction
        ? "waiting"
        : (first.snap.requestedTurnStatus ??
          first.snap.latestTurn?.status ??
          "completed");
      return {
        done: !first.waitingForInteraction,
        timedOut: false,
        waitingForInteraction: first.waitingForInteraction,
        status: turnStatus,
        turnId: options.turnId ?? first.snap.latestTurn?.id ?? null,
        assistantText: first.snap.latestAssistantText,
        error: first.snap.error,
        tokensUsed: first.snap.tokensUsed,
        session: first.snap,
      };
    }

    return await new Promise((resolve) => {
      let settled = false;
      let checking = false;
      let recheck = false;

      const finish = (
        done: boolean,
        timedOut: boolean,
        waitingForInteraction: boolean,
        snap: Awaited<ReturnType<typeof readCodexSessionSnapshot>>,
      ) => {
        if (settled) return;
        settled = true;
        unsub();
        clearInterval(poll);
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
        const turnStatus = waitingForInteraction
          ? "waiting"
          : done
            ? (snap.requestedTurnStatus ??
              snap.latestTurn?.status ??
              "completed")
            : "running";
        resolve({
          done,
          timedOut,
          waitingForInteraction,
          status: turnStatus,
          turnId: options.turnId ?? snap.latestTurn?.id ?? null,
          assistantText: snap.latestAssistantText,
          error: snap.error,
          tokensUsed: snap.tokensUsed,
          session: snap,
        });
      };

      const check = () => {
        if (settled) return;
        if (checking) {
          recheck = true;
          return;
        }
        checking = true;
        void evaluateCodex()
          .then((res) => {
            if (settled) return;
            if (res.ready) {
              finish(
                !res.waitingForInteraction,
                false,
                res.waitingForInteraction,
                res.snap,
              );
            }
          })
          .catch(() => {})
          .finally(() => {
            checking = false;
            if (recheck && !settled) {
              recheck = false;
              check();
            }
          });
      };

      const onAbort = () => {
        void readCodexSessionSnapshot(target.sessionId, target.homeId, {
          turnId: options.turnId,
        })
          .then((snap) => finish(false, true, snap.pendingInteraction, snap))
          .catch(() =>
            resolve({
              done: false,
              timedOut: true,
              waitingForInteraction: false,
              status: "running",
              turnId: options.turnId ?? null,
              assistantText: "",
              error: null,
              tokensUsed: 0,
              session: null,
            }),
          );
      };

      const unsub = deps.onAppServerEvent((event) => {
        if (event.threadId !== target.sessionId) return;
        if (
          event.type === "thread_status" ||
          event.type === "error" ||
          (options.stopOnInteraction &&
            (event.type === "user_input_requests_changed" ||
              event.type === "approval_requests_changed" ||
              event.type === "elicitation_requests_changed"))
        ) {
          check();
        }
      });

      const poll = setInterval(check, WAIT_FALLBACK_POLL_MS);
      poll.unref?.();
      const timer = setTimeout(onAbort, Math.max(100, deadline - Date.now()));
      timer.unref?.();
      options.signal?.addEventListener("abort", onAbort, { once: true });
    });
  };

  /** Unified Codex/Agent/Chat message delivery (default, steer, queue, stop_and_send, start). */
  const sendMessageToSession = async (
    target: ResolvedSessionTarget,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> => {
    const mode = parseSessionSendMode(body.mode ?? body.delivery);
    const wait = body.wait === true;
    const waitTimeoutMs = clampWaitMs(body.timeoutMs, body.timeoutSeconds);
    const stopOnInteraction = body.stopOnInteraction === true;

    // Optional web-composer-equivalent slash command parsing on POST /messages
    if (body.parseSlashCommand === true && typeof body.text === "string") {
      const parsedCmd = parseSessionSlashCommand({ input: body.text });
      if (parsedCmd) {
        const known =
          target.kind === "codex"
            ? CODEX_SESSION_API_COMMANDS.some(
                (cmd) =>
                  cmd.name === parsedCmd.resolvedName ||
                  cmd.aliases?.includes(parsedCmd.typedName),
              )
            : target.kind === "agent"
              ? AGENT_PAGE_SESSION_API_COMMANDS.some(
                  (cmd) =>
                    cmd.name === parsedCmd.resolvedName ||
                    cmd.aliases?.includes(parsedCmd.typedName),
                )
              : CHAT_SESSION_API_COMMANDS.some(
                  (cmd) =>
                    cmd.name === parsedCmd.resolvedName ||
                    cmd.aliases?.includes(parsedCmd.typedName),
                );
        if (known) {
          return executeSlashCommand(target, parsedCmd, signal);
        }
      }
    }

    const normalized = await normalizeSessionSendInput(body);

    if (target.kind === "agent") {
      const agents = requireAgents();
      const priorMessages = await agents
        .sessionMessages(target.sessionId)
        .catch(() => []);
      const baseMessageCount = Array.isArray(priorMessages)
        ? priorMessages.length
        : 0;
      const ignoreUnsupported = body.ignoreUnsupportedAttachments === true;

      // Ensure session is open if caller passed cwd and it wasn't open yet
      const watchedBefore = await agents.watch({
        key: target.sessionId,
        waitMs: 0,
      });
      if ("missing" in watchedBefore && watchedBefore.missing) {
        const cwd =
          typeof body.cwd === "string" && body.cwd.trim()
            ? normalizeCwdPath(body.cwd)
            : ((await agents.sessionCwd(target.sessionId)) ?? "");
        if (!cwd) {
          throw new SessionApiError(
            404,
            "not-found",
            "Agent session is not open. Pass cwd or call POST /api/v1/sessions/:id/open first.",
          );
        }
        const reopened = await agents.openSession({
          agentId: target.agentId!,
          sessionId: target.rawAgentSessionId!,
          cwd,
        });
        if ("needsSignIn" in reopened) {
          throw new SessionApiError(403, "not-permitted", reopened.error);
        }
      }

      const currentView = await agents.watch({
        key: target.sessionId,
        waitMs: 0,
      });
      const supportsImages =
        !("missing" in currentView) && currentView.images === true;
      const supportsAudio =
        !("missing" in currentView) && currentView.audio === true;

      const agentImages = normalized.images
        .filter(
          (item): item is { url: string; data: string; mimeType: string } =>
            Boolean(item.data && item.mimeType),
        )
        .map(({ data, mimeType }) => ({ data, mimeType }));
      const agentAudio = normalized.audio
        .filter(
          (item): item is { url: string; data: string; mimeType: string } =>
            Boolean(item.data && item.mimeType),
        )
        .map(({ data, mimeType }) => ({ data, mimeType }));

      if (
        normalized.images.length > 0 &&
        agentImages.length === 0 &&
        !ignoreUnsupported
      ) {
        throw new SessionApiError(
          400,
          "invalid-input",
          "Agent sessions require base64/data-URL or local-path images (not remote HTTPS image URLs).",
        );
      }
      if (agentImages.length > 0 && !supportsImages && !ignoreUnsupported) {
        throw new SessionApiError(
          400,
          "unsupported",
          "This agent does not advertise image prompt support.",
        );
      }
      if (agentAudio.length > 0 && !supportsAudio && !ignoreUnsupported) {
        throw new SessionApiError(
          400,
          "unsupported",
          "This agent does not advertise audio/voice prompt support.",
        );
      }

      const finalImages = supportsImages ? agentImages : [];
      const finalAudio = supportsAudio ? agentAudio : [];

      let delivery: "started" | "steered" | "queued" | "stop_and_sent" =
        "started";
      let queuedId: string | null = null;
      let steeredId: string | null = null;

      if (mode === "default" || mode === "steer") {
        const res = await agents.steer({
          key: target.sessionId,
          text: normalized.text,
          images: finalImages,
          audio: finalAudio,
        });
        queuedId = res.queued;
        steeredId = res.steered;
        delivery = res.steered ? "steered" : res.queued ? "queued" : "started";
      } else if (mode === "queue") {
        const res = await agents.prompt({
          key: target.sessionId,
          text: normalized.text,
          images: finalImages,
          audio: finalAudio,
        });
        queuedId = res.queued;
        delivery = res.queued ? "queued" : "started";
      } else if (mode === "stop_and_send") {
        const res = await agents.prompt({
          key: target.sessionId,
          text: normalized.text,
          images: finalImages,
          audio: finalAudio,
        });
        if (res.queued) {
          agents.sendQueuedNow({ key: target.sessionId, id: res.queued });
          delivery = "stop_and_sent";
        } else {
          delivery = "started";
        }
      } else {
        // mode === "start" (idle only)
        await agents.prompt({
          key: target.sessionId,
          text: normalized.text,
          images: finalImages,
          audio: finalAudio,
          idleOnly: true,
        });
        delivery = "started";
      }

      const baseResult: Record<string, unknown> = {
        ok: true,
        sessionId: target.sessionId,
        homeId: target.homeId,
        homeKind: "agent",
        delivery,
        turnId: null,
        ...(queuedId ? { queuedItemId: queuedId } : {}),
        ...(steeredId ? { steeredItemId: steeredId, steered: true } : {}),
      };
      if (wait) {
        const settled = await waitForSessionSettle(target, {
          timeoutMs: waitTimeoutMs,
          stopOnInteraction,
          signal,
          baseMessageCount,
        });
        return { ...baseResult, wait: settled };
      }
      return baseResult;
    }

    if (target.kind === "llm") {
      if (
        normalized.audio.length > 0 &&
        body.ignoreUnsupportedAttachments !== true
      ) {
        throw new SessionApiError(
          400,
          "unsupported",
          "Chat provider sessions do not support audio attachments.",
        );
      }
      const providerId = target.providerId!;
      const convId = target.sessionId;
      if (mode === "stop_and_send" && deps.llm.isActive(providerId, convId)) {
        deps.llm.interrupt(providerId, convId);
        // Wait briefly for in-flight turn to unwind.
        const stopDeadline = Date.now() + 5_000;
        while (
          deps.llm.isActive(providerId, convId) &&
          Date.now() < stopDeadline
        ) {
          await new Promise((r) => setTimeout(r, 100));
        }
      }
      const existing = await deps.llm
        .read(providerId, convId)
        .catch(() => null);
      const expectedTurns =
        typeof body.expectedTurns === "number" &&
        Number.isSafeInteger(body.expectedTurns)
          ? body.expectedTurns
          : (existing?.turns.length ?? 0);
      const requestId =
        typeof body.requestId === "string" && body.requestId.trim()
          ? body.requestId.trim()
          : randomUUID();
      const imageUrls = normalized.images.map((item) => item.url);
      await deps.llm.send(providerId, convId, {
        message: normalized.text,
        images: imageUrls,
        expectedTurns,
        requestId,
        ...(typeof body.model === "string" && body.model.trim()
          ? { model: body.model.trim() }
          : {}),
        ...(typeof body.effort === "string" && body.effort.trim()
          ? { reasoningEffort: body.effort.trim() }
          : typeof body.reasoningEffort === "string" &&
              body.reasoningEffort.trim()
            ? { reasoningEffort: body.reasoningEffort.trim() }
            : {}),
      });
      const baseResult: Record<string, unknown> = {
        ok: true,
        sessionId: convId,
        homeId: target.homeId,
        homeKind: "llm",
        delivery: mode === "stop_and_send" ? "stop_and_sent" : "started",
        turnId: String(expectedTurns),
        requestId,
      };
      if (wait) {
        const settled = await waitForSessionSettle(target, {
          timeoutMs: waitTimeoutMs,
          signal,
        });
        return { ...baseResult, wait: settled };
      }
      return baseResult;
    }

    // Codex session send
    deps.subscribeAppServer();
    const client = getClient();
    const threadId = target.sessionId;

    const cwd = parseOptionalString(body.cwd);
    if (body.cwd !== undefined && cwd === undefined) {
      throw new SessionApiError(400, "invalid-input", "cwd must be a string.");
    }
    const normalizedCwd =
      typeof cwd === "string" ? normalizeCwdPath(cwd) : undefined;

    const model = parseOptionalString(body.model);
    if (body.model !== undefined && model === undefined) {
      throw new SessionApiError(
        400,
        "invalid-input",
        "model must be a string or null.",
      );
    }
    const effort = parseEffortValue(body.effort ?? body.reasoningEffort);
    const serviceTier = parseServiceTierValue(body.serviceTier);
    const collaborationMode = parseCollaborationModeValue(
      body.collaborationMode,
    );
    const permission = parseSessionPermission(body.permission ?? body.sandbox);
    const approvalPolicy =
      parseSessionApprovalPolicy(body.approvalPolicy) ??
      (permission ? "never" : undefined);
    const outputSchema = parseOutputSchemaInput(body.outputSchema);
    if (!outputSchema.ok) {
      throw new SessionApiError(400, "invalid-input", outputSchema.error);
    }

    if (serviceTier) {
      const availableModels = await client.listModels();
      const requestedModel = model || collaborationMode?.settings?.model;
      const selectedModel =
        availableModels.find((entry) => entry.id === requestedModel) ??
        (!requestedModel
          ? availableModels.find((entry) => entry.isDefault)
          : undefined);
      if (!serviceTierAvailable(selectedModel, serviceTier)) {
        throw new SessionApiError(
          400,
          "invalid-input",
          "serviceTier is unavailable for this model or policy.",
        );
      }
    }

    let threadCwd: string | null = null;
    if (client.getThreadSummary) {
      const summary = await client.getThreadSummary(threadId).catch(() => null);
      if (summary) {
        if (summary.canAcceptDirectInput === false) {
          throw new SessionApiError(
            403,
            "not-permitted",
            "This sub-agent is controlled by its parent. Direct input is disabled.",
          );
        }
        threadCwd = summary.cwd?.trim() || null;
      }
    }

    // Check current turn status for default / start / stop_and_send routing
    const currentState = await client
      .getThreadState(threadId, null)
      .catch(() => null);
    const isRunning = Boolean(
      currentState?.isGenerating || currentState?.activeTurnId,
    );

    if (mode === "start" && isRunning) {
      throw new SessionApiError(
        409,
        "busy",
        "Session already has an active turn. Use mode 'steer', 'queue', or 'stop_and_send'.",
      );
    }

    if (mode === "queue") {
      const queueItems = normalized.codexInput.filter(
        (item): item is CodexQueueInputItem =>
          item.type === "text" || item.type === "image",
      );
      if (queueItems.length !== normalized.codexInput.length) {
        throw new SessionApiError(
          400,
          "unsupported",
          "Audio attachments cannot be queued in Codex's shared queue; send when idle or use mode 'steer' / 'stop_and_send'.",
        );
      }
      if (!client.addThreadQueueMessage) {
        throw new SessionApiError(
          501,
          "unsupported",
          THREAD_QUEUE_UNSUPPORTED_MESSAGE,
        );
      }
      const clientUserMessageId =
        typeof body.requestId === "string" && body.requestId.trim()
          ? body.requestId.trim()
          : randomUUID();
      deps.ingest.manualAction(threadId, "queue");
      const item = await client.addThreadQueueMessage(
        threadId,
        queueItems,
        clientUserMessageId,
      );
      deps.wakeConversation(threadId);
      const baseResult: Record<string, unknown> = {
        ok: true,
        sessionId: threadId,
        homeId: target.homeId,
        homeKind: "codex",
        delivery: "queued",
        turnId: null,
        queuedItem: item,
        queuedItemId: item.id,
      };
      if (wait) {
        const settled = await waitForSessionSettle(target, {
          timeoutMs: waitTimeoutMs,
          stopOnInteraction,
          signal,
        });
        return { ...baseResult, wait: settled };
      }
      return baseResult;
    }

    let interruptedBeforeSend = false;
    if (mode === "stop_and_send" && isRunning) {
      deps.ingest.manualAction(threadId, "interrupt");
      await client.interruptThread(threadId);
      await waitForCodexInterruptSettle(threadId, signal);
      interruptedBeforeSend = true;
    }

    let finalInput = normalized.codexInput;
    let additionalContext: Record<string, string> | undefined =
      body.additionalContext &&
      typeof body.additionalContext === "object" &&
      !Array.isArray(body.additionalContext)
        ? Object.fromEntries(
            Object.entries(body.additionalContext as Record<string, unknown>)
              .filter(([, v]) => typeof v === "string")
              .map(([k, v]) => [k, v as string]),
          )
        : undefined;

    let targetThreadId = threadId;

    // Optional first-message plugin hook chain (matches web composer's first-message transforms)
    if (body.runFirstMessageHooks === true && normalized.text) {
      const started = deps.firstMessage.start({
        threadId,
        cwd: normalizedCwd ?? threadCwd ?? null,
        text: normalized.text,
        model: model ?? null,
        effort: effort ?? null,
        mode: collaborationMode?.mode ?? "default",
        imageCount: normalized.images.length,
        audioCount: normalized.audio.length,
      });
      if (started.jobId) {
        const hookDeadline = Date.now() + 120_000;
        let job = deps.firstMessage.read(started.jobId);
        while (job.state === "running" && Date.now() < hookDeadline) {
          await new Promise((r) => setTimeout(r, 150));
          job = deps.firstMessage.read(started.jobId);
        }
        if (job.state === "done") {
          const claimed = deps.firstMessage.claim(started.jobId, threadId);
          if (claimed?.context.length) {
            additionalContext = {
              ...(additionalContext ?? {}),
              [FIRST_MESSAGE_CONTEXT_KEY]: claimed.context.join("\n\n"),
            };
          }
          if (job.result?.text && job.result.text.trim() !== normalized.text) {
            finalInput = [
              { type: "text", text: job.result.text.trim() },
              ...finalInput.filter((item) => item.type !== "text"),
            ];
          }
          if (claimed?.baseInstructions && client.replaceEmptyThread) {
            const replacementCwd = normalizedCwd ?? threadCwd;
            if (replacementCwd) {
              targetThreadId = await client.replaceEmptyThread(threadId, {
                cwd: replacementCwd,
                ...(model ? { model } : {}),
                ...(effort ? { effort } : {}),
                baseInstructions: claimed.baseInstructions,
              });
              deps.ingest.threadReplaced(targetThreadId, threadId);
            }
          }
        }
      }
    }

    const withIdeContext =
      body.ideContext === true
        ? await applyIdeContextForSend(
            finalInput,
            normalizedCwd ?? threadCwd ?? null,
          )
        : null;

    const shouldSteer = mode === "steer" || (mode === "default" && isRunning);
    const expectedTurnId =
      typeof body.expectedTurnId === "string" && body.expectedTurnId.trim()
        ? body.expectedTurnId.trim()
        : (currentState?.activeTurnId ?? undefined);

    if (
      body.allowCompactFirst === true &&
      !shouldSteer &&
      client.compactThenQueueMessage &&
      targetThreadId === threadId &&
      !withIdeContext &&
      !outputSchema.value
    ) {
      const queueItems = finalInput.filter(
        (item): item is CodexQueueInputItem =>
          item.type === "text" || item.type === "image",
      );
      if (queueItems.length === finalInput.length) {
        const plan = await planMessageSend(deps.pluginHost, {
          threadId,
          text: normalized.text,
          imageCount: normalized.images.length,
        });
        const item = plan
          ? await client.compactThenQueueMessage({
              threadId,
              input: queueItems,
              clientUserMessageId: randomUUID(),
              ...(normalizedCwd ? { cwd: normalizedCwd } : {}),
              ...(model !== undefined ? { model } : {}),
              ...(serviceTier !== undefined ? { serviceTier } : {}),
              ...(effort !== undefined ? { effort } : {}),
              ...(collaborationMode !== undefined ? { collaborationMode } : {}),
            })
          : null;
        if (plan && item) {
          deps.wakeConversation(threadId);
          return {
            ok: true,
            sessionId: threadId,
            homeId: target.homeId,
            homeKind: "codex",
            delivery: "queued",
            turnId: null,
            queuedAfterCompaction: { item, reason: plan.reason },
          };
        }
      }
    }

    deps.ingest.manualAction(targetThreadId, "messages");

    try {
      const sendResult = await client.sendMessage({
        threadId: targetThreadId,
        input: withIdeContext?.input ?? finalInput,
        ...(normalizedCwd ? { cwd: normalizedCwd } : {}),
        ...(model !== undefined ? { model } : {}),
        ...(serviceTier !== undefined ? { serviceTier } : {}),
        ...(effort !== undefined ? { effort } : {}),
        ...(collaborationMode !== undefined ? { collaborationMode } : {}),
        ...(shouldSteer ? { steerActiveTurn: true } : {}),
        ...(shouldSteer && expectedTurnId ? { expectedTurnId } : {}),
        ...(outputSchema.value ? { outputSchema: outputSchema.value } : {}),
        ...(additionalContext ? { additionalContext } : {}),
        ...(approvalPolicy ? { approvalPolicy } : {}),
        ...(permission ? { sandbox: permission } : {}),
        ...(model === undefined && effort === undefined
          ? { inheritModelSettings: true }
          : {}),
      });
      deps.wakeConversation(targetThreadId);

      const baseResult: Record<string, unknown> = {
        ok: true,
        sessionId: targetThreadId,
        ...(targetThreadId !== threadId ? { replacedSessionId: threadId } : {}),
        homeId: target.homeId,
        homeKind: "codex",
        delivery: sendResult.steered
          ? "steered"
          : interruptedBeforeSend
            ? "stop_and_sent"
            : "started",
        turnId: sendResult.turnId,
        ...(sendResult.steered ? { steered: true } : {}),
        ...(withIdeContext ? { ideContext: withIdeContext.ideContext } : {}),
      };
      if (wait) {
        const settled = await waitForSessionSettle(
          { ...target, sessionId: targetThreadId },
          {
            turnId: sendResult.turnId,
            timeoutMs: waitTimeoutMs,
            stopOnInteraction,
            signal,
          },
        );
        return { ...baseResult, wait: settled };
      }
      return baseResult;
    } catch (error) {
      // Match web input box: if steering a review/compact turn fails as non-steerable,
      // automatically fall back to queueing in `default` mode.
      const message = toErrorMessage(error);
      if (
        mode === "default" &&
        shouldSteer &&
        isNonSteerableTurnErrorMessage(message) &&
        client.addThreadQueueMessage
      ) {
        const queueItems = finalInput.filter(
          (item): item is CodexQueueInputItem =>
            item.type === "text" || item.type === "image",
        );
        if (queueItems.length === finalInput.length) {
          const item = await client.addThreadQueueMessage(
            targetThreadId,
            queueItems,
            randomUUID(),
          );
          deps.wakeConversation(targetThreadId);
          return {
            ok: true,
            sessionId: targetThreadId,
            homeId: target.homeId,
            homeKind: "codex",
            delivery: "queued",
            turnId: null,
            queuedItem: item,
            queuedItemId: item.id,
          };
        }
      }
      throw error;
    }
  };

  /** Unified slash command dispatcher across Codex, Agent, and Chat sessions. */
  const executeSlashCommand = async (
    target: ResolvedSessionTarget,
    cmd: NonNullable<ReturnType<typeof parseSessionSlashCommand>>,
    signal?: AbortSignal,
    options: { forwardUnknownAsMessage?: boolean } = {},
  ): Promise<Record<string, unknown>> => {
    const forwardUnknown = options.forwardUnknownAsMessage !== false;

    if (target.kind === "agent") {
      const agents = requireAgents();
      const watched = await agents.watch({ key: target.sessionId, waitMs: 0 });
      if ("missing" in watched && watched.missing) {
        throw new SessionApiError(
          404,
          "not-found",
          "Agent session is not open.",
        );
      }
      const view = watched as AgentSessionView;
      const agentCommandNames = new Set(
        (view.commands ?? []).map((item) =>
          item.name.startsWith("/")
            ? item.name.toLowerCase()
            : `/${item.name.toLowerCase()}`,
        ),
      );
      if (agentCommandNames.has(cmd.typedName)) {
        const res = await sendMessageToSession(
          target,
          { text: cmd.raw, mode: "default" },
          signal,
        );
        return {
          ok: true,
          command: cmd.typedName,
          kind: "message",
          result: res,
        };
      }

      switch (cmd.resolvedName) {
        case "/status":
          return {
            ok: true,
            command: "/status",
            kind: "info",
            result: formatAgentSessionState(target, view),
          };
        case "/pwd":
          return {
            ok: true,
            command: "/pwd",
            kind: "info",
            result: { cwd: view.cwd },
          };
        case "/copy": {
          const allMessages =
            (await agents
              .sessionMessages(target.sessionId)
              .catch(() => null)) ?? view.messages;
          return {
            ok: true,
            command: "/copy",
            kind: "info",
            result: { text: extractLatestAssistantText(allMessages) },
          };
        }
        case "/new": {
          const created = await agents.newSession({
            agentId: view.agentId,
            cwd: view.cwd,
          });
          if ("needsSignIn" in created) {
            throw new SessionApiError(403, "not-permitted", created.error);
          }
          return {
            ok: true,
            command: "/new",
            kind: "action",
            result: formatAgentSessionState(
              {
                ...target,
                sessionId: created.key,
                rawAgentSessionId: created.sessionId,
              },
              created,
            ),
          };
        }
        case "/model": {
          if (!cmd.args) {
            return {
              ok: true,
              command: "/model",
              kind: "info",
              result: view.models,
            };
          }
          const updated = await applyAgentSessionSettings(agents, view, {
            model: cmd.args,
          });
          return {
            ok: true,
            command: "/model",
            kind: "action",
            result: formatAgentSessionState(target, updated),
          };
        }
        case "/collab": {
          if (!cmd.args) {
            return {
              ok: true,
              command: "/collab",
              kind: "info",
              result: view.modes,
            };
          }
          const updated = await applyAgentSessionSettings(agents, view, {
            mode: cmd.args,
          });
          return {
            ok: true,
            command: "/collab",
            kind: "action",
            result: formatAgentSessionState(target, updated),
          };
        }
        case "/plan": {
          const modeOpt = view.configOptions.find(
            (o) =>
              o.type === "select" && (o.category === "mode" || o.id === "mode"),
          );
          const choices = modeOpt ? modeOpt.options : view.modes.available;
          const planChoice = choices.find(
            (c) => /\bplan\b/i.test(c.id) || /\bplan\b/i.test(c.name),
          );
          if (!planChoice) {
            throw new SessionApiError(
              400,
              "unsupported",
              "Plan mode is unavailable for this agent session.",
            );
          }
          const updated = await applyAgentSessionSettings(agents, view, {
            mode: planChoice.id,
          });
          if (cmd.args && !/^(on|off)$/i.test(cmd.args)) {
            const sent = await sendMessageToSession(
              target,
              { text: cmd.args, mode: "default" },
              signal,
            );
            return {
              ok: true,
              command: "/plan",
              kind: "action",
              result: {
                session: formatAgentSessionState(target, updated),
                message: sent,
              },
            };
          }
          return {
            ok: true,
            command: "/plan",
            kind: "action",
            result: formatAgentSessionState(target, updated),
          };
        }
        case "/worktree": {
          if (!cmd.args || cmd.args === "list") {
            if (!agents.listWorktrees) {
              throw new SessionApiError(
                503,
                "service-unavailable",
                "Worktrees are unavailable.",
              );
            }
            return {
              ok: true,
              command: "/worktree",
              kind: "info",
              result: await agents.listWorktrees({
                agentId: view.agentId,
                sessionId: view.sessionId,
                cwd: view.cwd,
              }),
            };
          }
          if (cmd.args === "new") {
            if (!agents.startWorktree) {
              throw new SessionApiError(
                503,
                "service-unavailable",
                "Worktrees are unavailable.",
              );
            }
            const started = await agents.startWorktree({
              agentId: view.agentId,
              sessionId: view.sessionId,
              currentCwd: view.cwd,
            });
            if ("needsSignIn" in started) {
              throw new SessionApiError(403, "not-permitted", started.error);
            }
            return {
              ok: true,
              command: "/worktree",
              kind: "action",
              result: started,
            };
          }
          throw new SessionApiError(
            400,
            "invalid-input",
            "Usage: /worktree [list | new]",
          );
        }
        default: {
          if (forwardUnknown) {
            const res = await sendMessageToSession(
              target,
              { text: cmd.raw, mode: "default" },
              signal,
            );
            return {
              ok: true,
              command: cmd.typedName,
              kind: "message",
              result: res,
            };
          }
          throw new SessionApiError(
            400,
            "unknown-command",
            `Unknown slash command: ${cmd.typedName}`,
          );
        }
      }
    }

    if (target.kind === "llm") {
      const conv = await deps.llm
        .read(target.providerId!, target.sessionId)
        .catch(() => null);
      switch (cmd.resolvedName) {
        case "/status":
          return {
            ok: true,
            command: "/status",
            kind: "info",
            result: {
              sessionId: target.sessionId,
              homeId: target.homeId,
              turns: conv?.turns.length ?? 0,
              active: deps.llm.isActive(target.providerId!, target.sessionId),
            },
          };
        case "/new":
          return {
            ok: true,
            command: "/new",
            kind: "action",
            result: {
              sessionId: randomUUID(),
              homeId: target.homeId,
              homeKind: "llm",
            },
          };
        case "/copy":
          return {
            ok: true,
            command: "/copy",
            kind: "info",
            result: {
              text: conv
                ? extractLatestAssistantText(
                    llmConversationMessages(conv.id, conv.turns),
                  )
                : "",
            },
          };
        default:
          if (forwardUnknown) {
            const res = await sendMessageToSession(
              target,
              { text: cmd.raw, mode: "default" },
              signal,
            );
            return {
              ok: true,
              command: cmd.typedName,
              kind: "message",
              result: res,
            };
          }
          throw new SessionApiError(
            400,
            "unknown-command",
            `Unknown slash command: ${cmd.typedName}`,
          );
      }
    }

    // Codex session slash commands
    deps.subscribeAppServer();
    const client = getClient();
    const threadId = target.sessionId;

    switch (cmd.resolvedName) {
      case "/compact": {
        if (!client.compactThread) {
          throw new SessionApiError(
            503,
            "service-unavailable",
            "Thread compact is unavailable.",
          );
        }
        deps.ingest.manualAction(threadId, "compact");
        await client.compactThread(threadId);
        return {
          ok: true,
          command: "/compact",
          kind: "action",
          result: { ok: true },
        };
      }
      case "/rename": {
        if (!cmd.args) {
          throw new SessionApiError(
            400,
            "invalid-input",
            "Usage: /rename <name>",
          );
        }
        if (!client.setThreadName) {
          throw new SessionApiError(
            503,
            "service-unavailable",
            "Thread rename is unavailable.",
          );
        }
        await client.setThreadName(threadId, cmd.args);
        return {
          ok: true,
          command: "/rename",
          kind: "action",
          result: { ok: true, name: cmd.args },
        };
      }
      case "/fork": {
        if (!client.forkThread) {
          throw new SessionApiError(
            503,
            "service-unavailable",
            "Thread fork is unavailable.",
          );
        }
        const thread = await client.forkThread(threadId);
        return {
          ok: true,
          command: "/fork",
          kind: "action",
          result: { thread },
        };
      }
      case "/side": {
        let thread;
        if (client.startSideChat) {
          thread = await client.startSideChat(threadId);
        } else if (client.forkThread && client.injectThreadItems) {
          thread = await client.forkThread(threadId);
          await client.injectThreadItems(
            thread.threadId,
            sideConversationItems(),
          );
        } else {
          throw new SessionApiError(
            503,
            "service-unavailable",
            "Side conversations are unavailable.",
          );
        }
        let messageResult: Record<string, unknown> | undefined;
        if (cmd.args) {
          messageResult = await sendMessageToSession(
            { ...target, sessionId: thread.threadId },
            { text: cmd.args, cwd: thread.cwd, mode: "start" },
            signal,
          );
        }
        return {
          ok: true,
          command: "/side",
          kind: "action",
          result: {
            thread,
            parentThreadId: threadId,
            ...(messageResult ? { message: messageResult } : {}),
          },
        };
      }
      case "/archive": {
        if (!client.archiveThread) {
          throw new SessionApiError(
            503,
            "service-unavailable",
            "Thread archive is unavailable.",
          );
        }
        deps.ingest.manualAction(threadId, "archive");
        await client.archiveThread(threadId);
        await archiveSession(threadId);
        deps.emitSessionsRemoved({
          sessionIds: [threadId],
          actorClientId: null,
          timestampMs: Date.now(),
        });
        return {
          ok: true,
          command: "/archive",
          kind: "action",
          result: { ok: true },
        };
      }
      case "/review": {
        if (!client.startReview) {
          throw new SessionApiError(
            503,
            "service-unavailable",
            "Code review is unavailable.",
          );
        }
        const reviewTarget = parseReviewTarget(
          parseReviewInstructionsToTarget(cmd.args),
        );
        deps.ingest.manualAction(threadId, "review");
        const result = await client.startReview(threadId, reviewTarget);
        deps.wakeConversation(threadId);
        return { ok: true, command: "/review", kind: "action", result };
      }
      case "/goal": {
        const lower = cmd.args.toLowerCase();
        if (!cmd.args) {
          if (!client.getThreadGoal) {
            throw new SessionApiError(
              503,
              "service-unavailable",
              "Thread goal is unavailable.",
            );
          }
          return {
            ok: true,
            command: "/goal",
            kind: "info",
            result: { goal: await client.getThreadGoal(threadId) },
          };
        }
        if (lower === "clear") {
          if (!client.clearThreadGoal) {
            throw new SessionApiError(
              503,
              "service-unavailable",
              "Thread goal is unavailable.",
            );
          }
          return {
            ok: true,
            command: "/goal",
            kind: "action",
            result: { cleared: await client.clearThreadGoal(threadId) },
          };
        }
        if (!client.setThreadGoal) {
          throw new SessionApiError(
            503,
            "service-unavailable",
            "Thread goal is unavailable.",
          );
        }
        if (lower === "pause" || lower === "resume") {
          const goal = await client.setThreadGoal({
            threadId,
            status: lower === "pause" ? "paused" : "active",
          });
          return {
            ok: true,
            command: "/goal",
            kind: "action",
            result: { goal },
          };
        }
        const goal = await client.setThreadGoal({
          threadId,
          objective: cmd.args,
          status: "active",
        });
        return { ok: true, command: "/goal", kind: "action", result: { goal } };
      }
      case "/plan": {
        const modes = await client.listCollaborationModes();
        const planMode = modes.find((m) => m.mode === "plan");
        if (!planMode) {
          throw new SessionApiError(
            400,
            "unsupported",
            "Plan mode is unavailable.",
          );
        }
        if (!cmd.args || /^(on|off)$/i.test(cmd.args)) {
          return {
            ok: true,
            command: "/plan",
            kind: "info",
            result: {
              mode: /^off$/i.test(cmd.args) ? "default" : "plan",
              planMode,
            },
          };
        }
        const sent = await sendMessageToSession(
          target,
          {
            text: cmd.args,
            collaborationMode: {
              mode: "plan",
              settings: {
                ...(planMode.model ? { model: planMode.model } : {}),
                ...(planMode.reasoningEffort
                  ? { reasoningEffort: planMode.reasoningEffort }
                  : {}),
                ...(planMode.developerInstructions !== undefined
                  ? { developerInstructions: planMode.developerInstructions }
                  : {}),
              },
            },
          },
          signal,
        );
        return { ok: true, command: "/plan", kind: "action", result: sent };
      }
      case "/cd": {
        if (!client.getThreadSummary || !client.forkThread) {
          throw new SessionApiError(
            503,
            "service-unavailable",
            "Changing working directory is unavailable.",
          );
        }
        const result = await changeThreadWorkingDirectory(
          {
            getThreadSummary: client.getThreadSummary,
            forkThread: client.forkThread,
            archiveThread: client.archiveThread,
            hasBackgroundTerminals: client.listBackgroundTerminals
              ? async (id) =>
                  (await client.listBackgroundTerminals!(id)).length > 0
              : undefined,
          },
          threadId,
          cmd.args || "~",
        );
        return { ok: true, command: "/cd", kind: "action", result };
      }
      case "/pwd": {
        const snap = await readCodexSessionSnapshot(threadId, target.homeId);
        return {
          ok: true,
          command: "/pwd",
          kind: "info",
          result: { cwd: snap.cwd },
        };
      }
      case "/status": {
        const snap = await readCodexSessionSnapshot(threadId, target.homeId, {
          includeStatusDetails: true,
        });
        return { ok: true, command: "/status", kind: "info", result: snap };
      }
      case "/permissions": {
        if (!cmd.args) {
          if (!client.readPermissions) {
            throw new SessionApiError(
              503,
              "service-unavailable",
              "Permissions are unavailable.",
            );
          }
          return {
            ok: true,
            command: "/permissions",
            kind: "info",
            result: await client.readPermissions(threadId, { resume: true }),
          };
        }
        if (!client.applyPermissions) {
          throw new SessionApiError(
            503,
            "service-unavailable",
            "Permissions are unavailable.",
          );
        }
        const selection = parsePermissionCommandArgs(cmd.args);
        const applied = await client.applyPermissions(threadId, selection);
        return {
          ok: true,
          command: "/permissions",
          kind: "action",
          result: applied,
        };
      }
      case "/approve": {
        if (!cmd.args) {
          return {
            ok: true,
            command: "/approve",
            kind: "info",
            result: client.readGuardianReviews?.(threadId) ?? { denials: [] },
          };
        }
        if (!client.approveGuardianDenial) {
          throw new SessionApiError(
            503,
            "service-unavailable",
            "Auto-review approval is unavailable.",
          );
        }
        const result = await client.approveGuardianDenial(threadId, cmd.args);
        return { ok: true, command: "/approve", kind: "action", result };
      }
      case "/model": {
        const models = await client.listModels();
        return {
          ok: true,
          command: "/model",
          kind: "info",
          result: { models },
        };
      }
      case "/collab": {
        const modes = await client.listCollaborationModes();
        return {
          ok: true,
          command: "/collab",
          kind: "info",
          result: { modes },
        };
      }
      case "/worktree": {
        if (!cmd.args || cmd.args === "list") {
          if (!client.listWorktrees) {
            throw new SessionApiError(
              503,
              "service-unavailable",
              "Worktrees are unavailable.",
            );
          }
          return {
            ok: true,
            command: "/worktree",
            kind: "info",
            result: await client.listWorktrees(threadId, null),
          };
        }
        if (cmd.args === "new" || cmd.args === "fork") {
          if (!client.startWorktree) {
            throw new SessionApiError(
              503,
              "service-unavailable",
              "Worktrees are unavailable.",
            );
          }
          return {
            ok: true,
            command: "/worktree",
            kind: "action",
            result: await client.startWorktree(threadId, cmd.args),
          };
        }
        throw new SessionApiError(
          400,
          "invalid-input",
          "Usage: /worktree [list | new | fork]",
        );
      }
      case "/stop": {
        const resp = await deps.internalFetch(
          new Request(
            `http://127.0.0.1/api/sessions/${encodeURIComponent(threadId)}/terminal-runs/clean`,
            { method: "POST" },
          ),
        );
        const data = await resp.json().catch(() => ({ ok: resp.ok }));
        return { ok: resp.ok, command: "/stop", kind: "action", result: data };
      }
      case "/init": {
        const sent = await sendMessageToSession(
          target,
          { text: INIT_AGENTS_MD_PROMPT, mode: "default" },
          signal,
        );
        return { ok: true, command: "/init", kind: "action", result: sent };
      }
      case "/copy": {
        const messages = await getConversation(threadId).catch(() => []);
        return {
          ok: true,
          command: "/copy",
          kind: "info",
          result: { text: extractLatestAssistantText(messages) },
        };
      }
      case "/new": {
        const snap = await readCodexSessionSnapshot(threadId, target.homeId);
        if (!snap.cwd) {
          throw new SessionApiError(
            400,
            "invalid-input",
            "Current session working directory is unknown.",
          );
        }
        const newThreadId = await client.createThread({ cwd: snap.cwd });
        return {
          ok: true,
          command: "/new",
          kind: "action",
          result: {
            sessionId: newThreadId,
            homeId: target.homeId,
            homeKind: "codex",
            cwd: snap.cwd,
          },
        };
      }
      case "/attachments": {
        if (!client.listThreadAttachments) {
          throw new SessionApiError(
            503,
            "service-unavailable",
            "Attachments are unavailable.",
          );
        }
        return {
          ok: true,
          command: "/attachments",
          kind: "info",
          result: { attachments: await client.listThreadAttachments(threadId) },
        };
      }
      case "/memories": {
        const [status, threadMemory] = await Promise.all([
          client.readMemoryStatus?.().catch(() => null) ?? null,
          client.readThreadMemory?.(threadId).catch(() => null) ?? null,
        ]);
        return {
          ok: true,
          command: "/memories",
          kind: "info",
          result: { status, threadMemory },
        };
      }
      case "/agent": {
        const resp = await deps.internalFetch(
          new Request(
            `http://127.0.0.1/api/codex/threads/${encodeURIComponent(threadId)}/agent-threads`,
          ),
        );
        const data = await resp.json().catch(() => ({ threads: [] }));
        return { ok: resp.ok, command: "/agent", kind: "info", result: data };
      }
      case "/voice": {
        if (!client.getRealtimeVoice) {
          throw new SessionApiError(
            501,
            "unsupported",
            "Realtime voice is unavailable.",
          );
        }
        const voice = client.getRealtimeVoice();
        const lower = cmd.args.toLowerCase();
        if (!cmd.args || lower === "status") {
          return {
            ok: true,
            command: "/voice",
            kind: "info",
            result: await voice.snapshot(threadId, null),
          };
        }
        if (lower === "voices" || lower === "settings") {
          return {
            ok: true,
            command: "/voice",
            kind: "info",
            result: await voice.listVoices(threadId),
          };
        }
        if (lower.startsWith("set ")) {
          const voiceName = cmd.args.slice(4).trim() || null;
          return {
            ok: true,
            command: "/voice",
            kind: "action",
            result: await voice.setVoice(voiceName, threadId),
          };
        }
        if (lower === "stop") {
          return {
            ok: true,
            command: "/voice",
            kind: "action",
            result: await voice.stop(threadId, "session-api", { error: null }),
          };
        }
        throw new SessionApiError(
          400,
          "invalid-input",
          "Usage: /voice [status | voices | set <voice> | stop]",
        );
      }
      case "/ide": {
        const resp = await deps.internalFetch(
          new Request("http://127.0.0.1/api/codex/ide-context"),
        );
        const data = await resp.json().catch(() => ({}));
        return { ok: resp.ok, command: "/ide", kind: "info", result: data };
      }
      default: {
        if (forwardUnknown) {
          const sent = await sendMessageToSession(
            target,
            { text: cmd.raw, mode: "default" },
            signal,
          );
          return {
            ok: true,
            command: cmd.typedName,
            kind: "message",
            result: sent,
          };
        }
        throw new SessionApiError(
          400,
          "unknown-command",
          `Unknown slash command: ${cmd.typedName}`,
        );
      }
    }
  };

  /* ================================================================== */
  /* 0. Homes discovery                                                 */
  /* ================================================================== */

  app.get("/api/v1/homes", async (c) => {
    try {
      const [homes, agentDescriptors] = await Promise.all([
        deps.listHomes(),
        deps
          .agents()
          ?.homes()
          .catch(() => [] as AgentDescriptor[]) ??
          Promise.resolve([] as AgentDescriptor[]),
      ]);
      const agentById = new Map(agentDescriptors.map((a) => [a.id, a]));
      const normalized = homes.map((h) => {
        const kind: SessionHomeKind =
          h.kind === "agent" ? "agent" : h.kind === "llm" ? "llm" : "codex";
        const agentMeta =
          kind === "agent" && h.agentId ? agentById.get(h.agentId) : undefined;
        return {
          id: h.id,
          kind,
          label: h.label,
          available: h.available !== false,
          unavailableReason: h.unavailableReason ?? null,
          ...(kind === "codex" ? { isMain: h.isMain === true } : {}),
          ...(h.path ? { path: h.path } : {}),
          ...(kind === "agent"
            ? {
                agentId: h.agentId,
                type: agentMeta?.type ?? h.type ?? "",
                typeName: agentMeta?.typeName ?? h.typeName ?? "Agent",
                path:
                  agentMeta?.homePath ?? agentMeta?.defaultHome ?? h.path ?? "",
              }
            : {}),
          ...(kind === "llm"
            ? {
                model: h.model ?? null,
                reasoningEffort: h.reasoningEffort ?? null,
              }
            : {}),
        };
      });
      return c.json({
        homes: normalized,
        mainHomeId: deps.mainHomeId,
        currentHomeId: deps.currentHomeId(),
      });
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  /* ================================================================== */
  /* 1. Session list, create, pending interactions                      */
  /* ================================================================== */

  app.get("/api/v1/sessions", async (c) => {
    try {
      const { kind, homeId } = await resolveHomeKind(queryHomeId(c));
      const cwdFilter = c.req.query("cwd")?.trim()
        ? normalizeCwdPath(c.req.query("cwd")!)
        : null;
      const query = c.req.query("query")?.trim().toLowerCase() ?? "";
      const limitRaw = c.req.query("limit");
      const limit =
        limitRaw && /^\d+$/.test(limitRaw)
          ? Math.min(1000, Math.max(1, Number(limitRaw)))
          : 100;
      const cursor = c.req.query("cursor")?.trim() || null;

      if (kind === "agent") {
        const agents = requireAgents();
        const agentId = homeId.slice("agent:".length);
        const list = await agents.listSessions({
          agentId,
          cwd: cwdFilter,
          cursor,
        });
        let rows = list.sessions.map((s) => ({
          sessionId: s.key,
          rawSessionId: s.sessionId,
          homeId,
          homeKind: "agent" as const,
          agentId,
          title: s.title,
          cwd: s.cwd,
          worktreeParent: s.worktreeParent ?? null,
          updatedAt: s.updatedAt ? Date.parse(s.updatedAt) || null : null,
          open: s.open,
          held: s.open,
          running: s.running,
          waiting: s.waiting ?? 0,
        }));
        if (query) {
          rows = rows.filter((r) =>
            `${r.title ?? ""} ${r.cwd} ${r.rawSessionId}`
              .toLowerCase()
              .includes(query),
          );
        }
        return c.json({
          homeId,
          homeKind: "agent",
          supported: list.supported,
          sessions: rows.slice(0, limit),
          nextCursor: list.nextCursor,
          ...(list.needsSignIn
            ? { needsSignIn: true, error: list.error ?? null }
            : {}),
        });
      }

      if (kind === "llm") {
        const providerId = providerIdFromHomeId(homeId);
        const list = await deps.llm.list(providerId);
        let rows = list.map((item) => ({
          sessionId: item.id,
          homeId,
          homeKind: "llm" as const,
          providerId,
          title: item.title,
          cwd: null,
          updatedAt: item.updatedAt,
          open: deps.llm.isActive(providerId, item.id),
          held: deps.llm.isActive(providerId, item.id),
          running: deps.llm.isActive(providerId, item.id),
          waiting: 0,
        }));
        if (query) {
          rows = rows.filter((r) =>
            `${r.title ?? ""} ${r.sessionId}`.toLowerCase().includes(query),
          );
        }
        return c.json({
          homeId,
          homeKind: "llm",
          supported: true,
          sessions: rows.slice(0, limit),
          nextCursor: null,
        });
      }

      // Codex sessions
      const includeAttached = c.req.query("includeAttached") === "true";
      const all = await getSessions();
      const heldMap = new Map(
        (getClient().heldThreadSnapshot?.() ?? []).map((entry) => [
          entry.threadId,
          entry.status,
        ]),
      );
      const pendingByThread = new Map(
        (getClient().listPendingRequestIdsByThread?.() ?? []).map((entry) => [
          entry.threadId,
          entry.approvalRequestIds.length + entry.questionRequestIds.length,
        ]),
      );
      let rows = all
        .filter((s) => includeAttached || !s.origin?.attached)
        .filter((s) => !cwdFilter || normalizeCwdPath(s.project) === cwdFilter)
        .filter(
          (s) =>
            !query ||
            `${s.display} ${s.project} ${s.id}`.toLowerCase().includes(query),
        )
        .map((s) => {
          const heldStatus = heldMap.get(s.id);
          return {
            sessionId: s.id,
            homeId,
            homeKind: "codex" as const,
            title: s.display,
            cwd: s.project,
            worktreeParent: s.worktreeParent ?? null,
            createdAt: s.createdAt ?? null,
            updatedAt: s.timestamp,
            open: heldStatus !== undefined,
            held: heldStatus !== undefined,
            running: heldStatus === "active",
            waiting: pendingByThread.get(s.id) ?? 0,
          };
        });
      rows = rows.slice(0, limit);
      return c.json({
        homeId,
        homeKind: "codex",
        supported: true,
        sessions: rows,
        nextCursor: null,
      });
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.get("/api/v1/sessions/pending-interactions", async (c) => {
    try {
      const { kind, homeId } = await resolveHomeKind(queryHomeId(c));
      if (kind === "agent") {
        const agents = requireAgents();
        const agentId = homeId.slice("agent:".length);
        const known = await agents.knownSessions(agentId);
        const threads = known
          .filter((s) => (s.waiting ?? 0) > 0)
          .map((s) => ({
            sessionId: s.key,
            homeId,
            approvals: s.waiting ?? 0,
            questions: 0,
            elicitations: 0,
          }));
        return c.json({ homeId, homeKind: "agent", threads });
      }
      if (kind === "llm") {
        return c.json({ homeId, homeKind: "llm", threads: [] });
      }
      const client = getClient();
      const threads = client.listPendingRequestIdsByThread?.() ?? [];
      return c.json({ homeId, homeKind: "codex", threads });
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.post("/api/v1/sessions", async (c) => {
    try {
      const body = await readJsonRecord(c);
      const rawHomeId =
        queryHomeId(c) ??
        (typeof body.homeId === "string" && body.homeId.trim()
          ? body.homeId.trim()
          : null);
      const { kind, homeId } = await resolveHomeKind(rawHomeId);

      if (kind === "llm") {
        const providerId = providerIdFromHomeId(homeId);
        // Validate provider exists.
        const providers = await deps.llm.providers();
        if (!providers.some((p) => p.id === homeId)) {
          throw new SessionApiError(
            404,
            "not-found",
            `Unknown chat provider home: ${homeId}`,
          );
        }
        const requestedId =
          typeof body.sessionId === "string" && body.sessionId.trim()
            ? body.sessionId.trim()
            : randomUUID();
        if (!UUID_RE.test(requestedId)) {
          throw new SessionApiError(
            400,
            "invalid-input",
            "Chat sessionId must be a UUID.",
          );
        }
        return c.json(
          {
            ok: true,
            session: {
              sessionId: requestedId,
              homeId,
              homeKind: "llm",
              providerId,
              title: null,
              cwd: null,
              status: "idle",
            },
          },
          201,
        );
      }

      const cwd = await ensureValidCwd(body.cwd);
      const permission = parseSessionPermission(
        body.permission ?? body.sandbox,
      );
      const model = parseOptionalString(body.model);
      if (body.model !== undefined && model === undefined) {
        throw new SessionApiError(
          400,
          "invalid-input",
          "model must be a string or null.",
        );
      }
      const mode = parseOptionalString(body.mode);
      if (body.mode !== undefined && mode === undefined) {
        throw new SessionApiError(
          400,
          "invalid-input",
          "mode must be a string or null.",
        );
      }

      if (kind === "agent") {
        const agents = requireAgents();
        const agentId = homeId.slice("agent:".length);
        const checkout =
          body.checkout !== undefined
            ? parseSessionCheckout(body.checkout)
            : undefined;
        const created = await agents.newSession({
          agentId,
          cwd,
          ...(checkout ? { checkout } : {}),
        });
        if ("needsSignIn" in created) {
          throw new SessionApiError(403, "not-permitted", created.error);
        }
        if (checkout?.mode === "worktree") clearGitWorktreeParentCache();
        const effortRaw =
          typeof body.effort === "string" && body.effort.trim()
            ? body.effort.trim()
            : typeof body.reasoningEffort === "string" &&
                body.reasoningEffort.trim()
              ? body.reasoningEffort.trim()
              : undefined;
        const configOptions =
          body.configOptions &&
          typeof body.configOptions === "object" &&
          !Array.isArray(body.configOptions)
            ? (body.configOptions as Record<string, string | boolean>)
            : undefined;
        const configured = await applyAgentSessionSettings(agents, created, {
          mode,
          model,
          effort: effortRaw,
          permission,
          ...(typeof body.autoApprove === "boolean"
            ? { autoApprove: body.autoApprove }
            : {}),
          configOptions,
        });
        return c.json(
          {
            ok: true,
            session: formatAgentSessionState(
              {
                kind: "agent",
                homeId,
                sessionId: configured.key,
                agentId,
                rawAgentSessionId: configured.sessionId,
              },
              configured,
            ),
          },
          201,
        );
      }

      // Codex session create
      deps.subscribeAppServer();
      const client = getClient();
      const effort = parseEffortValue(body.effort ?? body.reasoningEffort);
      const approvalPolicy =
        parseSessionApprovalPolicy(body.approvalPolicy) ??
        (permission ? "never" : undefined);
      const baseInstructions =
        typeof body.baseInstructions === "string" &&
        body.baseInstructions.trim()
          ? body.baseInstructions
          : undefined;
      const developerInstructions =
        typeof body.developerInstructions === "string" &&
        body.developerInstructions.trim()
          ? body.developerInstructions
          : undefined;

      let threadId: string;
      let resolvedCwd = cwd;
      if (body.checkout !== undefined) {
        const checkout = parseSessionCheckout(body.checkout);
        if (!client.createWorkspaceThread) {
          throw new SessionApiError(
            503,
            "service-unavailable",
            "Checkout selection is unavailable on this server.",
          );
        }
        const created = await client.createWorkspaceThread({
          cwd,
          model,
          effort,
          checkout,
          ...(approvalPolicy ? { approvalPolicy } : {}),
          ...(permission ? { sandbox: permission } : {}),
          ...(baseInstructions ? { baseInstructions } : {}),
          ...(developerInstructions ? { developerInstructions } : {}),
        });
        if (checkout.mode === "worktree") clearGitWorktreeParentCache();
        threadId = created.threadId;
        resolvedCwd = created.cwd || cwd;
      } else {
        threadId = await client.createThread({
          cwd,
          model,
          effort,
          ...(approvalPolicy ? { approvalPolicy } : {}),
          ...(permission ? { sandbox: permission } : {}),
          ...(baseInstructions ? { baseInstructions } : {}),
          ...(developerInstructions ? { developerInstructions } : {}),
        });
      }

      // Optional permissionProfile (matches Codex web UI permission picker)
      if (
        body.permissionProfile &&
        typeof body.permissionProfile === "object" &&
        !Array.isArray(body.permissionProfile) &&
        client.applyPermissions
      ) {
        const prof = body.permissionProfile as Record<string, unknown>;
        if (typeof prof.profileId === "string" && prof.profileId.trim()) {
          const profPolicy =
            prof.approvalPolicy == null
              ? null
              : parseApprovalPolicy(prof.approvalPolicy);
          const profReviewer =
            prof.approvalsReviewer == null
              ? null
              : parseApprovalsReviewer(prof.approvalsReviewer);
          await client.applyPermissions(threadId, {
            profileId: prof.profileId.trim(),
            approvalPolicy: profPolicy ?? null,
            approvalsReviewer: profReviewer ?? null,
          });
        }
      }

      if (
        typeof body.name === "string" &&
        body.name.trim() &&
        client.setThreadName
      ) {
        await client.setThreadName(threadId, body.name.trim());
      }

      const worktreeParent = await resolveGitWorktreeParent(resolvedCwd);
      return c.json(
        {
          ok: true,
          session: {
            sessionId: threadId,
            threadId,
            homeId,
            homeKind: "codex",
            cwd: resolvedCwd,
            ...(worktreeParent ? { worktreeParent } : {}),
            ...(permission ? { permission } : {}),
            ...(model ? { model } : {}),
            ...(effort ? { effort } : {}),
            open: true,
            held: true,
            status: "idle",
          },
        },
        201,
      );
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  /* ================================================================== */
  /* 2. Single-session state, update, delete, open, stop, interrupt     */
  /* ================================================================== */

  app.get("/api/v1/sessions/:id", async (c) => {
    try {
      const target = await resolveSessionTarget(c);
      if (target.kind === "agent") {
        const agents = requireAgents();
        const watched = await agents.watch({
          key: target.sessionId,
          waitMs: 0,
        });
        if ("missing" in watched && watched.missing) {
          const state = await agents.sessionState(target.sessionId);
          return c.json({
            sessionId: target.sessionId,
            rawSessionId: target.rawAgentSessionId,
            homeId: target.homeId,
            homeKind: "agent",
            agentId: target.agentId,
            exists: Boolean(state),
            open: false,
            held: false,
            stopped: watched.stopped === true,
            cwd: state?.cwd ?? null,
            status: watched.stopped ? "closed" : "closed",
            activeTurnId: null,
            isGenerating: false,
            pendingInteraction: false,
            pendingInteractions: {
              questions: [],
              approvals: [],
              elicitations: [],
              agentPermissions: [],
              autoReviewDenials: [],
            },
            queue: { supported: true, items: [] },
            tokensUsed: 0,
          });
        }
        const view = watched as AgentSessionView;
        const allMessages = await agents
          .sessionMessages(target.sessionId)
          .catch(() => undefined);
        return c.json(formatAgentSessionState(target, view, allMessages));
      }

      if (target.kind === "llm") {
        const conv = await deps.llm.read(target.providerId!, target.sessionId);
        const lastTurn = conv.turns.at(-1) ?? null;
        const active = deps.llm.isActive(target.providerId!, target.sessionId);
        return c.json({
          sessionId: conv.id,
          homeId: target.homeId,
          homeKind: "llm",
          providerId: target.providerId,
          exists: true,
          open: active,
          held: active,
          title: conv.title,
          cwd: null,
          status: active ? "running" : lastTurn?.error ? "error" : "idle",
          activeTurnId: active ? String(conv.turns.length - 1) : null,
          isGenerating: active,
          turnsCount: conv.turns.length,
          latestAssistantText: lastTurn?.assistant ?? "",
          error: lastTurn?.error ?? null,
          pendingInteraction: false,
          pendingInteractions: {
            questions: [],
            approvals: [],
            elicitations: [],
            agentPermissions: [],
            autoReviewDenials: [],
          },
          queue: { supported: false, items: [] },
          tokensUsed: 0,
        });
      }

      const turnId = c.req.query("turnId")?.trim() || null;
      const includeStatusDetails =
        c.req.query("includeStatusDetails") === "true";
      const snap = await readCodexSessionSnapshot(
        target.sessionId,
        target.homeId,
        { turnId, includeStatusDetails },
      );
      return c.json(snap);
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.patch("/api/v1/sessions/:id", async (c) => {
    try {
      const body = await readJsonRecord(c);
      const target = await resolveSessionTarget(c, body.homeId);
      if (target.kind === "agent") {
        const agents = requireAgents();
        const watched = await agents.watch({
          key: target.sessionId,
          waitMs: 0,
        });
        if ("missing" in watched && watched.missing) {
          throw new SessionApiError(
            404,
            "not-found",
            "Agent session is not open.",
          );
        }
        const configured = await applyAgentSessionSettings(
          agents,
          watched as AgentSessionView,
          {
            mode: typeof body.mode === "string" ? body.mode : undefined,
            model: typeof body.model === "string" ? body.model : undefined,
            effort:
              typeof body.effort === "string"
                ? body.effort
                : typeof body.reasoningEffort === "string"
                  ? body.reasoningEffort
                  : undefined,
            permission: parseSessionPermission(body.permission ?? body.sandbox),
            ...(typeof body.autoApprove === "boolean"
              ? { autoApprove: body.autoApprove }
              : {}),
            ...(body.configOptions &&
            typeof body.configOptions === "object" &&
            !Array.isArray(body.configOptions)
              ? {
                  configOptions: body.configOptions as Record<
                    string,
                    string | boolean
                  >,
                }
              : {}),
          },
        );
        return c.json({
          ok: true,
          session: formatAgentSessionState(target, configured),
        });
      }

      if (target.kind === "llm") {
        throw new SessionApiError(
          400,
          "unsupported",
          "Chat conversations do not support PATCH metadata updates; pass model/effort on POST /messages.",
        );
      }

      const client = getClient();
      const rawName = body.name ?? body.title;
      if (typeof rawName === "string" && rawName.trim()) {
        if (!client.setThreadName) {
          throw new SessionApiError(
            503,
            "service-unavailable",
            "Thread rename is unavailable.",
          );
        }
        await client.setThreadName(target.sessionId, rawName.trim());
      }
      if (
        body.permissionProfile &&
        typeof body.permissionProfile === "object" &&
        !Array.isArray(body.permissionProfile) &&
        client.applyPermissions
      ) {
        const prof = body.permissionProfile as Record<string, unknown>;
        if (typeof prof.profileId === "string" && prof.profileId.trim()) {
          await client.applyPermissions(target.sessionId, {
            profileId: prof.profileId.trim(),
            approvalPolicy:
              prof.approvalPolicy == null
                ? null
                : (parseApprovalPolicy(prof.approvalPolicy) ?? null),
            approvalsReviewer:
              prof.approvalsReviewer == null
                ? null
                : (parseApprovalsReviewer(prof.approvalsReviewer) ?? null),
          });
        }
      }
      return c.json({
        ok: true,
        session: await readCodexSessionSnapshot(
          target.sessionId,
          target.homeId,
        ),
      });
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.delete("/api/v1/sessions/:id", async (c) => {
    try {
      const target = await resolveSessionTarget(c);
      if (target.kind === "agent") {
        const agents = requireAgents();
        await agents.closeSession({ key: target.sessionId });
        return c.json({
          ok: true,
          sessionId: target.sessionId,
          homeId: target.homeId,
          homeKind: "agent",
          closed: true,
          deleted: false,
          note: "ACP agent sessions are closed in Codex Deck; disk deletion is controlled by the agent CLI.",
        });
      }
      if (target.kind === "llm") {
        const res = await deps.llm.deleteConversation(
          target.providerId!,
          target.sessionId,
        );
        return c.json({
          ok: true,
          sessionId: target.sessionId,
          homeId: target.homeId,
          homeKind: "llm",
          deleted: res.deleted,
        });
      }

      const deleteDiffGuide = c.req.query("deleteDiffGuide") !== "false";
      const clientId = c.req.query("clientId")?.trim() || null;
      const client = getClient();
      // Release any live hold cleanly before deleting rollout files.
      await client.releaseThread?.(target.sessionId).catch(() => {});
      deps.ingest.manualAction(target.sessionId, "delete");
      const response = await deleteSession(target.sessionId, {
        deleteDiffGuide,
      });
      deps.emitSessionsRemoved({
        sessionIds: [response.sessionId],
        actorClientId: clientId,
        timestampMs: Date.now(),
      });
      return c.json({
        ok: true,
        ...response,
        homeId: target.homeId,
        homeKind: "codex",
      });
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  const handleOpenSession = async (c: Context) => {
    try {
      const body = await readJsonRecord(c);
      const target = await resolveSessionTarget(c, body.homeId);
      if (target.kind === "agent") {
        const agents = requireAgents();
        const cwd =
          typeof body.cwd === "string" && body.cwd.trim()
            ? normalizeCwdPath(body.cwd)
            : ((await agents.sessionCwd(target.sessionId)) ?? "");
        if (!cwd) {
          throw new SessionApiError(
            400,
            "invalid-input",
            "cwd is required to open an agent session that is not already listed.",
          );
        }
        const opened = await agents.openSession({
          agentId: target.agentId!,
          sessionId: target.rawAgentSessionId!,
          cwd,
        });
        if ("needsSignIn" in opened) {
          throw new SessionApiError(403, "not-permitted", opened.error);
        }
        return c.json({
          ok: true,
          session: formatAgentSessionState(target, opened),
        });
      }
      if (target.kind === "llm") {
        const conv = await deps.llm.read(target.providerId!, target.sessionId);
        return c.json({ ok: true, session: conv });
      }
      const client = getClient();
      if (!client.holdThread) {
        throw new SessionApiError(
          501,
          "unsupported",
          "Opening/holding Codex sessions is unavailable on this server.",
        );
      }
      await client.holdThread(target.sessionId);
      return c.json({
        ok: true,
        sessionId: target.sessionId,
        homeId: target.homeId,
        heldElsewhere:
          client.isThreadHeldElsewhere?.(target.sessionId) ?? false,
      });
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  };
  app.post("/api/v1/sessions/:id/open", handleOpenSession);
  app.post("/api/v1/sessions/:id/start", handleOpenSession);

  const handleStopSession = async (c: Context) => {
    try {
      const body = await readJsonRecord(c);
      const target = await resolveSessionTarget(c, body.homeId);
      if (target.kind === "agent") {
        const agents = requireAgents();
        await agents.closeSession({ key: target.sessionId });
        return c.json({ ok: true, sessionId: target.sessionId, stopped: true });
      }
      if (target.kind === "llm") {
        const interrupted = deps.llm.interrupt(
          target.providerId!,
          target.sessionId,
        );
        return c.json({
          ok: true,
          sessionId: target.sessionId,
          stopped: interrupted,
        });
      }
      const client = getClient();
      if (!client.releaseThread) {
        throw new SessionApiError(
          501,
          "unsupported",
          "Stopping/unloading Codex sessions is unavailable on this server.",
        );
      }
      await client.releaseThread(target.sessionId);
      return c.json({ ok: true, sessionId: target.sessionId, stopped: true });
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  };
  app.post("/api/v1/sessions/:id/stop", handleStopSession);
  app.post("/api/v1/sessions/:id/close", handleStopSession);

  app.post("/api/v1/sessions/:id/interrupt", async (c) => {
    try {
      const body = await readJsonRecord(c);
      const target = await resolveSessionTarget(c, body.homeId);
      if (target.kind === "agent") {
        const agents = requireAgents();
        agents.cancel({ key: target.sessionId });
        return c.json({
          ok: true,
          sessionId: target.sessionId,
          interrupted: true,
        });
      }
      if (target.kind === "llm") {
        const interrupted = deps.llm.interrupt(
          target.providerId!,
          target.sessionId,
        );
        return c.json({ ok: true, sessionId: target.sessionId, interrupted });
      }
      deps.ingest.manualAction(target.sessionId, "interrupt");
      await getClient().interruptThread(target.sessionId);
      return c.json({
        ok: true,
        sessionId: target.sessionId,
        interrupted: true,
      });
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  /* ================================================================== */
  /* 3. Wait & live SSE events                                          */
  /* ================================================================== */

  const handleWait = async (c: Context) => {
    try {
      const body = c.req.method === "POST" ? await readJsonRecord(c) : {};
      const target = await resolveSessionTarget(c, body.homeId);
      const turnId =
        (typeof body.turnId === "string" && body.turnId.trim()) ||
        c.req.query("turnId")?.trim() ||
        null;
      const timeoutMs = clampWaitMs(
        body.timeoutMs ?? c.req.query("timeoutMs"),
        body.timeoutSeconds ?? c.req.query("timeoutSeconds"),
      );
      const stopOnInteraction =
        body.stopOnInteraction === true ||
        c.req.query("stopOnInteraction") === "true";
      const baseMessageCount =
        typeof body.baseMessageCount === "number" &&
        Number.isFinite(body.baseMessageCount)
          ? Math.max(0, Math.trunc(body.baseMessageCount))
          : 0;
      const result = await waitForSessionSettle(target, {
        turnId,
        timeoutMs,
        stopOnInteraction,
        signal: c.req.raw.signal,
        baseMessageCount,
      });
      return c.json(result);
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  };
  app.post("/api/v1/sessions/:id/wait", handleWait);
  app.get("/api/v1/sessions/:id/wait", handleWait);

  app.get("/api/v1/sessions/:id/events", async (c) => {
    try {
      const target = await resolveSessionTarget(c);
      return streamSSE(c, async (stream) => {
        let closed = false;
        let release!: () => void;
        const disconnected = new Promise<void>((resolve) => {
          release = () => {
            closed = true;
            resolve();
          };
        });
        stream.onAbort(release);
        const sendEvent = (event: string, data: unknown) => {
          if (closed) return;
          void stream
            .writeSSE({ event, data: JSON.stringify(data) })
            .catch(release);
        };
        const heartbeat = setInterval(
          () => sendEvent("heartbeat", { timestamp: Date.now() }),
          15_000,
        );
        heartbeat.unref?.();

        if (target.kind === "codex") {
          deps.subscribeAppServer();
          sendEvent("ready", {
            sessionId: target.sessionId,
            homeId: target.homeId,
            homeKind: "codex",
          });
          const unsub = deps.onAppServerEvent((event) => {
            if (event.threadId === target.sessionId) {
              sendEvent("session", event);
            }
          });
          try {
            await disconnected;
          } finally {
            clearInterval(heartbeat);
            unsub();
          }
          return;
        }

        if (target.kind === "llm") {
          sendEvent("ready", {
            sessionId: target.sessionId,
            homeId: target.homeId,
            homeKind: "llm",
          });
          const unsubTurn = deps.llm.onTurnEnded((event) => {
            if (
              event.providerId === target.providerId &&
              event.conversationId === target.sessionId
            ) {
              sendEvent("turn_ended", event);
            }
          });
          const unsubHistory = onLlmHistoryChange((providerId) => {
            if (providerId === target.providerId) {
              sendEvent("changed", {
                sessionId: target.sessionId,
                providerId,
              });
            }
          });
          try {
            await disconnected;
          } finally {
            clearInterval(heartbeat);
            unsubTurn();
            unsubHistory();
          }
          return;
        }

        // Agent SSE via watch loop
        const agents = requireAgents();
        sendEvent("ready", {
          sessionId: target.sessionId,
          homeId: target.homeId,
          homeKind: "agent",
        });
        let version = -1;
        let revision = -1;
        let epoch: string | null = null;
        try {
          while (!closed && !c.req.raw.signal.aborted) {
            const watched = await agents.watch(
              {
                key: target.sessionId,
                epoch,
                revision,
                version,
                waitMs: version >= 0 ? 15_000 : 0,
              },
              { signal: c.req.raw.signal },
            );
            if (closed || c.req.raw.signal.aborted) break;
            if ("missing" in watched && watched.missing) {
              sendEvent("closed", watched);
              break;
            }
            const view = watched as AgentSessionView;
            const changed =
              view.version !== version ||
              view.epoch !== epoch ||
              view.revision !== revision;
            version = view.version;
            revision = view.revision;
            epoch = view.epoch;
            if (changed) {
              sendEvent("session", {
                status: view.status,
                version: view.version,
                revision: view.revision,
                permissions: view.permissions,
                queue: view.queue,
                usage: view.usage,
                error: view.error,
              });
            }
          }
        } catch {
          // Stream closed or aborted.
        } finally {
          clearInterval(heartbeat);
        }
      });
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  /* ================================================================== */
  /* 4. Messages (read, send with all modes + media, edit)              */
  /* ================================================================== */

  app.get("/api/v1/sessions/:id/messages", async (c) => {
    try {
      const target = await resolveSessionTarget(c);
      const limitRaw = c.req.query("limit");
      const limit =
        limitRaw && /^\d+$/.test(limitRaw)
          ? Math.min(2000, Math.max(1, Number(limitRaw)))
          : undefined;
      const beforeRaw = c.req.query("before");
      const before =
        beforeRaw && /^\d+$/.test(beforeRaw) ? Number(beforeRaw) : undefined;

      if (target.kind === "agent") {
        const agents = requireAgents();
        if (before !== undefined) {
          const hist = agents.history({ key: target.sessionId, before });
          return c.json({
            sessionId: target.sessionId,
            homeId: target.homeId,
            homeKind: "agent",
            ...hist,
          });
        }
        const messages = (await agents.sessionMessages(target.sessionId)) ?? [];
        const sliced = limit ? messages.slice(-limit) : messages;
        return c.json({
          sessionId: target.sessionId,
          homeId: target.homeId,
          homeKind: "agent",
          messages: sliced,
          totalMessages: messages.length,
        });
      }

      if (target.kind === "llm") {
        const conv = await deps.llm.read(target.providerId!, target.sessionId);
        const messages = llmConversationMessages(conv.id, conv.turns);
        const sliced = limit ? messages.slice(-limit) : messages;
        return c.json({
          sessionId: conv.id,
          homeId: target.homeId,
          homeKind: "llm",
          messages: sliced,
          turns: conv.turns,
          totalMessages: messages.length,
        });
      }

      if (before !== undefined) {
        const window = await getConversationMessageWindow(
          target.sessionId,
          before,
        );
        const messages = limit
          ? window.messages.slice(-limit)
          : window.messages;
        return c.json({
          sessionId: target.sessionId,
          homeId: target.homeId,
          homeKind: "codex",
          ...window,
          messages,
        });
      }
      const messages = await getConversation(target.sessionId);
      const sliced = limit ? messages.slice(-limit) : messages;
      return c.json({
        sessionId: target.sessionId,
        homeId: target.homeId,
        homeKind: "codex",
        messages: sliced,
        totalMessages: messages.length,
      });
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.post("/api/v1/sessions/:id/messages", async (c) => {
    try {
      const body = await readJsonRecord(c);
      const target = await resolveSessionTarget(c, body.homeId);
      const result = await sendMessageToSession(target, body, c.req.raw.signal);
      return c.json(result);
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.patch("/api/v1/sessions/:id/messages/:editId", async (c) => {
    try {
      const body = await readJsonRecord(c);
      const target = await resolveSessionTarget(c, body.homeId);
      if (target.kind !== "codex") {
        throw new SessionApiError(
          400,
          "unsupported",
          "Message editing is only supported for Codex sessions.",
        );
      }
      const editId = c.req.param("editId")?.trim();
      if (!editId) {
        throw new SessionApiError(400, "invalid-input", "editId is required.");
      }
      const text = typeof body.text === "string" ? body.text : "";
      const expectedText =
        typeof body.expectedText === "string" ? body.expectedText : "";
      const result = await editConversationMessage(target.sessionId, {
        editId,
        expectedText,
        text,
      });
      deps.wakeConversation(target.sessionId);
      return c.json(result);
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  /* ================================================================== */
  /* 5. Shared Message Queue                                            */
  /* ================================================================== */

  app.get("/api/v1/sessions/:id/queue", async (c) => {
    try {
      const target = await resolveSessionTarget(c);
      if (target.kind === "agent") {
        const agents = requireAgents();
        const watched = await agents.watch({
          key: target.sessionId,
          waitMs: 0,
        });
        if ("missing" in watched && watched.missing) {
          return c.json({ supported: true, items: [] });
        }
        return c.json({
          supported: true,
          items: (watched as AgentSessionView).queue,
        });
      }
      if (target.kind === "llm") {
        return c.json({ supported: false, items: [] });
      }
      const client = getClient();
      if (!client.listThreadQueue)
        return c.json({ supported: false, items: [] });
      return c.json(await client.listThreadQueue(target.sessionId));
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.post("/api/v1/sessions/:id/queue", async (c) => {
    try {
      const body = await readJsonRecord(c);
      const target = await resolveSessionTarget(c, body.homeId);
      const result = await sendMessageToSession(
        target,
        { ...body, mode: "queue" },
        c.req.raw.signal,
      );
      return c.json(result);
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.patch("/api/v1/sessions/:id/queue/:itemId", async (c) => {
    try {
      const body = await readJsonRecord(c);
      const target = await resolveSessionTarget(c, body.homeId);
      const itemId = c.req.param("itemId")?.trim();
      if (!itemId) {
        throw new SessionApiError(400, "invalid-input", "itemId is required.");
      }
      const text = typeof body.text === "string" ? body.text : "";
      if (!text.trim()) {
        throw new SessionApiError(400, "invalid-input", "text is required.");
      }
      if (target.kind === "agent") {
        requireAgents().editQueued({ key: target.sessionId, id: itemId, text });
        return c.json({ ok: true });
      }
      if (target.kind !== "codex") {
        throw new SessionApiError(
          501,
          "unsupported",
          "Queue is unsupported for chat homes.",
        );
      }
      const client = getClient();
      if (!client.updateThreadQueueMessage) {
        throw new SessionApiError(
          501,
          "unsupported",
          THREAD_QUEUE_UNSUPPORTED_MESSAGE,
        );
      }
      return c.json({
        ok: true,
        item: await client.updateThreadQueueMessage(
          target.sessionId,
          itemId,
          text,
        ),
      });
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.delete("/api/v1/sessions/:id/queue/:itemId", async (c) => {
    try {
      const target = await resolveSessionTarget(c);
      const itemId = c.req.param("itemId")?.trim();
      if (!itemId) {
        throw new SessionApiError(400, "invalid-input", "itemId is required.");
      }
      if (target.kind === "agent") {
        requireAgents().cancelQueued({ key: target.sessionId, id: itemId });
        return c.json({ ok: true, deleted: true });
      }
      if (target.kind !== "codex") {
        throw new SessionApiError(
          501,
          "unsupported",
          "Queue is unsupported for chat homes.",
        );
      }
      const client = getClient();
      if (!client.deleteThreadQueueMessage) {
        throw new SessionApiError(
          501,
          "unsupported",
          THREAD_QUEUE_UNSUPPORTED_MESSAGE,
        );
      }
      return c.json({
        ok: true,
        deleted: await client.deleteThreadQueueMessage(
          target.sessionId,
          itemId,
        ),
      });
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.post("/api/v1/sessions/:id/queue/reorder", async (c) => {
    try {
      const body = await readJsonRecord(c);
      const target = await resolveSessionTarget(c, body.homeId);
      if (target.kind !== "codex") {
        throw new SessionApiError(
          501,
          "unsupported",
          "Queue reorder is only supported for Codex sessions.",
        );
      }
      const ids = body.ids;
      if (
        !Array.isArray(ids) ||
        ids.length === 0 ||
        !ids.every((id) => typeof id === "string" && id.trim()) ||
        new Set(ids).size !== ids.length
      ) {
        throw new SessionApiError(
          400,
          "invalid-input",
          "ids must be a non-empty array of unique item ids.",
        );
      }
      const client = getClient();
      if (!client.reorderThreadQueue) {
        throw new SessionApiError(
          501,
          "unsupported",
          THREAD_QUEUE_UNSUPPORTED_MESSAGE,
        );
      }
      await client.reorderThreadQueue(
        target.sessionId,
        ids.map((id: string) => id.trim()),
      );
      return c.json({ ok: true });
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.post("/api/v1/sessions/:id/queue/:itemId/move", async (c) => {
    try {
      const body = await readJsonRecord(c);
      const target = await resolveSessionTarget(c, body.homeId);
      const itemId = c.req.param("itemId")?.trim();
      if (!itemId) {
        throw new SessionApiError(400, "invalid-input", "itemId is required.");
      }
      if (body.direction !== "up" && body.direction !== "down") {
        throw new SessionApiError(
          400,
          "invalid-input",
          "direction must be 'up' or 'down'.",
        );
      }
      if (target.kind === "agent") {
        requireAgents().moveQueued({
          key: target.sessionId,
          id: itemId,
          direction: body.direction,
        });
        return c.json({ ok: true, moved: true });
      }
      if (target.kind !== "codex") {
        throw new SessionApiError(
          501,
          "unsupported",
          "Queue is unsupported for chat homes.",
        );
      }
      const client = getClient();
      if (!client.moveThreadQueueMessage) {
        throw new SessionApiError(
          501,
          "unsupported",
          THREAD_QUEUE_UNSUPPORTED_MESSAGE,
        );
      }
      return c.json({
        ok: true,
        moved: await client.moveThreadQueueMessage(
          target.sessionId,
          itemId,
          body.direction,
        ),
      });
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.post("/api/v1/sessions/:id/queue/:itemId/start", async (c) => {
    try {
      const body = await readJsonRecord(c);
      const target = await resolveSessionTarget(c, body.homeId);
      const itemId = c.req.param("itemId")?.trim();
      if (!itemId) {
        throw new SessionApiError(400, "invalid-input", "itemId is required.");
      }
      if (target.kind === "agent") {
        requireAgents().sendQueuedNow({ key: target.sessionId, id: itemId });
        return c.json({ ok: true, turnId: null });
      }
      if (target.kind !== "codex") {
        throw new SessionApiError(
          501,
          "unsupported",
          "Queue is unsupported for chat homes.",
        );
      }
      const client = getClient();
      if (!client.startThreadQueueMessage) {
        throw new SessionApiError(
          501,
          "unsupported",
          THREAD_QUEUE_UNSUPPORTED_MESSAGE,
        );
      }
      // Mirror web UI "Send now": interrupt active turn if running before starting queued item.
      const state = await client
        .getThreadState(target.sessionId, null)
        .catch(() => null);
      if (state?.isGenerating || state?.activeTurnId) {
        await client.interruptThread(target.sessionId);
        await waitForCodexInterruptSettle(target.sessionId, c.req.raw.signal);
      }
      const result = await client.startThreadQueueMessage(
        target.sessionId,
        itemId,
      );
      deps.wakeConversation(target.sessionId);
      return c.json({ ok: true, turnId: result.turnId });
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  /* ================================================================== */
  /* 6. Interactive Questions, Approvals, Elicitations & Auto-Review    */
  /* ================================================================== */

  app.get("/api/v1/sessions/:id/interactions", async (c) => {
    try {
      const target = await resolveSessionTarget(c);
      if (target.kind === "agent") {
        const agents = requireAgents();
        const watched = await agents.watch({
          key: target.sessionId,
          waitMs: 0,
        });
        const perms =
          "missing" in watched && watched.missing
            ? []
            : (watched as AgentSessionView).permissions;
        return c.json({
          sessionId: target.sessionId,
          homeId: target.homeId,
          questions: [],
          approvals: perms,
          elicitations: [],
          agentPermissions: perms,
          autoReviewDenials: [],
        });
      }
      if (target.kind === "llm") {
        return c.json({
          sessionId: target.sessionId,
          homeId: target.homeId,
          questions: [],
          approvals: [],
          elicitations: [],
          agentPermissions: [],
          autoReviewDenials: [],
        });
      }
      deps.subscribeAppServer();
      const client = getClient();
      return c.json({
        sessionId: target.sessionId,
        homeId: target.homeId,
        questions: client.listPendingUserInputRequests(target.sessionId),
        approvals: client.listPendingApprovalRequests?.(target.sessionId) ?? [],
        elicitations: client.listPendingElicitations?.(target.sessionId) ?? [],
        agentPermissions: [],
        autoReviewDenials:
          client.readGuardianReviews?.(target.sessionId)?.denials ?? [],
      });
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.post("/api/v1/sessions/:id/questions/:requestId/respond", async (c) => {
    try {
      const body = await readJsonRecord(c);
      const target = await resolveSessionTarget(c, body.homeId);
      const requestId = c.req.param("requestId")?.trim();
      if (!requestId) {
        throw new SessionApiError(
          400,
          "invalid-input",
          "requestId is required.",
        );
      }
      if (target.kind !== "codex") {
        throw new SessionApiError(
          400,
          "unsupported",
          "User-input question responses are for Codex sessions; for Agent permissions use /approvals/:requestId/respond or /interactions/:requestId/respond.",
        );
      }
      const payload = parseUserInputAnswersPayload(body);
      await getClient().submitUserInput(target.sessionId, requestId, payload);
      return c.json({ ok: true });
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  const handleApprovalRespond = async (
    target: ResolvedSessionTarget,
    requestId: string,
    body: Record<string, unknown>,
  ) => {
    if (target.kind === "agent") {
      const agents = requireAgents();
      let optionId =
        (typeof body.optionId === "string" && body.optionId.trim()) ||
        (typeof body.decisionId === "string" && body.decisionId.trim()) ||
        "";
      if (!optionId && (body.grant === "allow" || body.grant === "deny")) {
        const watched = await agents.watch({
          key: target.sessionId,
          waitMs: 0,
        });
        if (!("missing" in watched && watched.missing)) {
          const req = (watched as AgentSessionView).permissions.find(
            (p) => p.requestId === requestId,
          );
          const match = req?.availableDecisions?.find((d) =>
            body.grant === "allow"
              ? /allow|approve|accept/i.test(d.id) ||
                /allow|approve|accept/i.test(d.label)
              : /deny|reject|decline|cancel/i.test(d.id) ||
                /deny|reject|decline|cancel/i.test(d.label),
          );
          if (match) optionId = match.id;
        }
      }
      if (!optionId) {
        throw new SessionApiError(
          400,
          "invalid-input",
          "optionId (or decisionId / grant) is required.",
        );
      }
      agents.respondPermission({
        key: target.sessionId,
        requestId,
        optionId,
      });
      return { ok: true };
    }

    if (target.kind !== "codex") {
      throw new SessionApiError(
        400,
        "unsupported",
        "Approval responses are not supported for chat sessions.",
      );
    }
    const client = getClient();
    if (!client.submitApproval) {
      throw new SessionApiError(
        501,
        "unsupported",
        "Approval requests are not supported on this server.",
      );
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
      throw new SessionApiError(
        400,
        "invalid-input",
        "decisionId, grant, or scope is required.",
      );
    }
    await client.submitApproval(target.sessionId, requestId, response);
    return { ok: true };
  };

  app.post("/api/v1/sessions/:id/approvals/:requestId/respond", async (c) => {
    try {
      const body = await readJsonRecord(c);
      const target = await resolveSessionTarget(c, body.homeId);
      const requestId = c.req.param("requestId")?.trim();
      if (!requestId) {
        throw new SessionApiError(
          400,
          "invalid-input",
          "requestId is required.",
        );
      }
      return c.json(await handleApprovalRespond(target, requestId, body));
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.post(
    "/api/v1/sessions/:id/elicitations/:requestId/respond",
    async (c) => {
      try {
        const body = await readJsonRecord(c);
        const target = await resolveSessionTarget(c, body.homeId);
        const requestId = c.req.param("requestId")?.trim();
        if (!requestId) {
          throw new SessionApiError(
            400,
            "invalid-input",
            "requestId is required.",
          );
        }
        if (target.kind !== "codex") {
          throw new SessionApiError(
            400,
            "unsupported",
            "MCP elicitations are only supported for Codex sessions.",
          );
        }
        const client = getClient();
        if (!client.submitElicitation) {
          throw new SessionApiError(
            503,
            "service-unavailable",
            "Elicitation is unavailable.",
          );
        }
        await client.submitElicitation(
          target.sessionId,
          requestId,
          body as unknown as CodexElicitationResponse,
        );
        return c.json({ ok: true });
      } catch (error) {
        return sendErrorResponse(c, error);
      }
    },
  );

  app.post(
    "/api/v1/sessions/:id/interactions/:requestId/respond",
    async (c) => {
      try {
        const body = await readJsonRecord(c);
        const target = await resolveSessionTarget(c, body.homeId);
        const requestId = c.req.param("requestId")?.trim();
        if (!requestId) {
          throw new SessionApiError(
            400,
            "invalid-input",
            "requestId is required.",
          );
        }
        if (target.kind === "agent") {
          return c.json(await handleApprovalRespond(target, requestId, body));
        }
        if (target.kind !== "codex") {
          throw new SessionApiError(
            400,
            "unsupported",
            "Interactions are not supported for chat sessions.",
          );
        }

        const client = getClient();
        const explicitKind =
          typeof body.kind === "string" ? body.kind.trim().toLowerCase() : "";

        if (
          explicitKind === "question" ||
          explicitKind === "user-input" ||
          explicitKind === "user_input" ||
          (!explicitKind && "answers" in body)
        ) {
          const payload = parseUserInputAnswersPayload(body);
          await client.submitUserInput(target.sessionId, requestId, payload);
          return c.json({ ok: true, kind: "question" });
        }
        if (
          explicitKind === "elicitation" ||
          (!explicitKind &&
            (body.action === "accept" ||
              body.action === "decline" ||
              body.action === "cancel"))
        ) {
          if (!client.submitElicitation) {
            throw new SessionApiError(
              503,
              "service-unavailable",
              "Elicitation is unavailable.",
            );
          }
          await client.submitElicitation(
            target.sessionId,
            requestId,
            body as unknown as CodexElicitationResponse,
          );
          return c.json({ ok: true, kind: "elicitation" });
        }
        if (
          explicitKind === "approval" ||
          explicitKind === "permission" ||
          "decisionId" in body ||
          "grant" in body ||
          "scope" in body
        ) {
          await handleApprovalRespond(target, requestId, body);
          return c.json({ ok: true, kind: "approval" });
        }

        // Auto-detect by looking up requestId across pending lists.
        if (
          client
            .listPendingUserInputRequests(target.sessionId)
            .some((r) => r.requestId === requestId)
        ) {
          const payload = parseUserInputAnswersPayload(body);
          await client.submitUserInput(target.sessionId, requestId, payload);
          return c.json({ ok: true, kind: "question" });
        }
        if (
          (client.listPendingApprovalRequests?.(target.sessionId) ?? []).some(
            (r) => r.requestId === requestId,
          )
        ) {
          await handleApprovalRespond(target, requestId, body);
          return c.json({ ok: true, kind: "approval" });
        }
        throw new SessionApiError(
          404,
          "not-found",
          `Pending interaction request not found: ${requestId}`,
        );
      } catch (error) {
        return sendErrorResponse(c, error);
      }
    },
  );

  app.post("/api/v1/sessions/:id/auto-review/:reviewId/approve", async (c) => {
    try {
      const target = await resolveSessionTarget(c);
      const reviewId = c.req.param("reviewId")?.trim();
      if (!reviewId) {
        throw new SessionApiError(
          400,
          "invalid-input",
          "reviewId is required.",
        );
      }
      if (target.kind !== "codex") {
        throw new SessionApiError(
          400,
          "unsupported",
          "Auto-review is only supported for Codex sessions.",
        );
      }
      const client = getClient();
      if (!client.approveGuardianDenial) {
        throw new SessionApiError(
          503,
          "service-unavailable",
          "Auto-review is unavailable.",
        );
      }
      return c.json(
        await client.approveGuardianDenial(target.sessionId, reviewId),
      );
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  /* ================================================================== */
  /* 7. Slash Commands                                                  */
  /* ================================================================== */

  app.get("/api/v1/sessions/:id/commands", async (c) => {
    try {
      const target = await resolveSessionTarget(c);
      if (target.kind === "agent") {
        const agents = requireAgents();
        const watched = await agents.watch({
          key: target.sessionId,
          waitMs: 0,
        });
        const agentCommands: SessionSlashCommandSpec[] =
          "missing" in watched && watched.missing
            ? []
            : ((watched as AgentSessionView).commands ?? []).map((cmd) => ({
                name: cmd.name.startsWith("/") ? cmd.name : `/${cmd.name}`,
                description: cmd.description,
                supportsInlineArgs: Boolean(cmd.hint),
                source: "agent" as const,
              }));
        const taken = new Set(agentCommands.map((c) => c.name.toLowerCase()));
        const merged = [
          ...agentCommands,
          ...AGENT_PAGE_SESSION_API_COMMANDS.filter(
            (c) => !taken.has(c.name.toLowerCase()),
          ),
        ];
        return c.json({
          sessionId: target.sessionId,
          homeId: target.homeId,
          commands: merged,
        });
      }
      if (target.kind === "llm") {
        return c.json({
          sessionId: target.sessionId,
          homeId: target.homeId,
          commands: CHAT_SESSION_API_COMMANDS,
        });
      }
      return c.json({
        sessionId: target.sessionId,
        homeId: target.homeId,
        commands: CODEX_SESSION_API_COMMANDS,
      });
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.post("/api/v1/sessions/:id/commands", async (c) => {
    try {
      const body = await readJsonRecord(c);
      const target = await resolveSessionTarget(c, body.homeId);
      const parsed = parseSessionSlashCommand(body);
      if (!parsed) {
        throw new SessionApiError(
          400,
          "invalid-input",
          "Provide command (e.g. '/compact') or input (e.g. '/rename New title').",
        );
      }
      const result = await executeSlashCommand(
        target,
        parsed,
        c.req.raw.signal,
        {
          forwardUnknownAsMessage: body.forwardUnknownAsMessage !== false,
        },
      );
      return c.json(result);
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  /* ================================================================== */
  /* 8. Config & Permissions                                            */
  /* ================================================================== */

  app.get("/api/v1/sessions/:id/config", async (c) => {
    try {
      const target = await resolveSessionTarget(c);
      if (target.kind === "agent") {
        const agents = requireAgents();
        const watched = await agents.watch({
          key: target.sessionId,
          waitMs: 0,
        });
        if ("missing" in watched && watched.missing) {
          throw new SessionApiError(
            404,
            "not-found",
            "Agent session is not open.",
          );
        }
        const view = watched as AgentSessionView;
        return c.json({
          sessionId: target.sessionId,
          homeId: target.homeId,
          homeKind: "agent",
          models: view.models,
          modes: view.modes,
          configOptions: view.configOptions,
          autoApprove: view.autoApprove,
          images: view.images,
          audio: view.audio === true,
        });
      }
      if (target.kind === "llm") {
        const models = await deps.llm
          .listModels(target.providerId!)
          .catch(() => []);
        const settings = await deps.llm.settings(target.providerId!);
        return c.json({
          sessionId: target.sessionId,
          homeId: target.homeId,
          homeKind: "llm",
          models,
          defaultModel: settings.model,
          reasoningEffort: settings.reasoningEffort,
        });
      }
      const client = getClient();
      const [models, collaborationModes, permissions] = await Promise.all([
        client.listModels().catch(() => []),
        client.listCollaborationModes().catch(() => []),
        client
          .readPermissions?.(target.sessionId, { resume: false })
          .catch(() => null) ?? Promise.resolve(null),
      ]);
      return c.json({
        sessionId: target.sessionId,
        homeId: target.homeId,
        homeKind: "codex",
        models,
        collaborationModes,
        permissions,
      });
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.patch("/api/v1/sessions/:id/config", async (c) => {
    try {
      const body = await readJsonRecord(c);
      const target = await resolveSessionTarget(c, body.homeId);
      if (target.kind === "agent") {
        const agents = requireAgents();
        const watched = await agents.watch({
          key: target.sessionId,
          waitMs: 0,
        });
        if ("missing" in watched && watched.missing) {
          throw new SessionApiError(
            404,
            "not-found",
            "Agent session is not open.",
          );
        }
        const updated = await applyAgentSessionSettings(
          agents,
          watched as AgentSessionView,
          {
            mode: typeof body.mode === "string" ? body.mode : undefined,
            model: typeof body.model === "string" ? body.model : undefined,
            effort:
              typeof body.effort === "string"
                ? body.effort
                : typeof body.reasoningEffort === "string"
                  ? body.reasoningEffort
                  : undefined,
            permission: parseSessionPermission(body.permission ?? body.sandbox),
            ...(typeof body.autoApprove === "boolean"
              ? { autoApprove: body.autoApprove }
              : {}),
            ...(body.configOptions &&
            typeof body.configOptions === "object" &&
            !Array.isArray(body.configOptions)
              ? {
                  configOptions: body.configOptions as Record<
                    string,
                    string | boolean
                  >,
                }
              : {}),
          },
        );
        return c.json({
          ok: true,
          session: formatAgentSessionState(target, updated),
        });
      }
      if (target.kind !== "codex") {
        throw new SessionApiError(
          400,
          "unsupported",
          "Chat conversations take model/reasoningEffort per POST /messages.",
        );
      }
      const client = getClient();
      if (
        typeof body.profileId === "string" &&
        body.profileId.trim() &&
        client.applyPermissions
      ) {
        const applied = await client.applyPermissions(target.sessionId, {
          profileId: body.profileId.trim(),
          approvalPolicy:
            body.approvalPolicy == null
              ? null
              : (parseApprovalPolicy(body.approvalPolicy) ?? null),
          approvalsReviewer:
            body.approvalsReviewer == null
              ? null
              : (parseApprovalsReviewer(body.approvalsReviewer) ?? null),
        });
        return c.json({ ok: true, permissions: applied });
      }
      return c.json({
        ok: true,
        note: "For Codex sessions, model/effort/collaborationMode/serviceTier/sandbox are applied per turn on POST /messages or via permission profiles.",
      });
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.get("/api/v1/sessions/:id/permissions", async (c) => {
    try {
      const target = await resolveSessionTarget(c);
      if (target.kind === "agent") {
        const agents = requireAgents();
        const watched = await agents.watch({
          key: target.sessionId,
          waitMs: 0,
        });
        if ("missing" in watched && watched.missing) {
          throw new SessionApiError(
            404,
            "not-found",
            "Agent session is not open.",
          );
        }
        const view = watched as AgentSessionView;
        return c.json({
          homeKind: "agent",
          autoApprove: view.autoApprove,
          modes: view.modes,
          configOptions: view.configOptions,
        });
      }
      if (target.kind !== "codex") {
        throw new SessionApiError(
          400,
          "unsupported",
          "Chat sessions do not have sandbox permissions.",
        );
      }
      const client = getClient();
      if (!client.readPermissions) {
        throw new SessionApiError(
          503,
          "service-unavailable",
          "Permissions are unavailable.",
        );
      }
      return c.json(
        await client.readPermissions(target.sessionId, {
          resume: c.req.query("resume") !== "0",
        }),
      );
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.post("/api/v1/sessions/:id/permissions", async (c) => {
    try {
      const body = await readJsonRecord(c);
      const target = await resolveSessionTarget(c, body.homeId);
      if (target.kind === "agent") {
        const agents = requireAgents();
        const watched = await agents.watch({
          key: target.sessionId,
          waitMs: 0,
        });
        if ("missing" in watched && watched.missing) {
          throw new SessionApiError(
            404,
            "not-found",
            "Agent session is not open.",
          );
        }
        const permission = parseSessionPermission(
          body.permission ?? body.sandbox,
        );
        const updated = await applyAgentSessionSettings(
          agents,
          watched as AgentSessionView,
          {
            permission,
            ...(typeof body.autoApprove === "boolean"
              ? { autoApprove: body.autoApprove }
              : {}),
            ...(typeof body.mode === "string" ? { mode: body.mode } : {}),
          },
        );
        return c.json({
          ok: true,
          autoApprove: updated.autoApprove,
          modes: updated.modes,
          configOptions: updated.configOptions,
        });
      }
      if (target.kind !== "codex") {
        throw new SessionApiError(
          400,
          "unsupported",
          "Chat sessions do not have sandbox permissions.",
        );
      }
      const client = getClient();
      if (!client.applyPermissions) {
        throw new SessionApiError(
          503,
          "service-unavailable",
          "Permissions are unavailable.",
        );
      }
      let profileId =
        typeof body.profileId === "string" ? body.profileId.trim() : "";
      const permission = parseSessionPermission(
        body.permission ?? body.sandbox,
      );
      if (!profileId && permission) {
        profileId = `:${permission}`;
      }
      if (!profileId) {
        throw new SessionApiError(
          400,
          "invalid-input",
          "profileId or permission is required.",
        );
      }
      const approvalPolicy =
        body.approvalPolicy == null
          ? null
          : parseApprovalPolicy(body.approvalPolicy);
      const approvalsReviewer =
        body.approvalsReviewer == null
          ? null
          : parseApprovalsReviewer(body.approvalsReviewer);
      if (body.approvalPolicy != null && !approvalPolicy) {
        throw new SessionApiError(
          400,
          "invalid-input",
          "Invalid approvalPolicy.",
        );
      }
      if (body.approvalsReviewer != null && !approvalsReviewer) {
        throw new SessionApiError(
          400,
          "invalid-input",
          "Invalid approvalsReviewer.",
        );
      }
      return c.json(
        await client.applyPermissions(target.sessionId, {
          profileId,
          approvalPolicy: approvalPolicy ?? null,
          approvalsReviewer: approvalsReviewer ?? null,
        }),
      );
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  /* ================================================================== */
  /* 9. Thread History, Branching, Review, Plan, Compaction, Archive    */
  /* ================================================================== */

  app.post("/api/v1/sessions/:id/fork", async (c) => {
    try {
      const body = await readJsonRecord(c);
      const target = await resolveSessionTarget(c, body.homeId);
      if (target.kind !== "codex") {
        throw new SessionApiError(
          400,
          "unsupported",
          "Fork is only supported for Codex sessions.",
        );
      }
      const client = getClient();
      if (!client.forkThread) {
        throw new SessionApiError(
          503,
          "service-unavailable",
          "Thread fork is unavailable.",
        );
      }
      const boundary =
        body.lastTurnId !== undefined || body.beforeTurnId !== undefined
          ? parseForkBoundary(body)
          : undefined;
      const thread = await client.forkThread(
        target.sessionId,
        boundary ?? undefined,
      );
      return c.json({ ok: true, thread });
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.post("/api/v1/sessions/:id/revert", async (c) => {
    try {
      const body = await readJsonRecord(c);
      const target = await resolveSessionTarget(c, body.homeId);
      if (target.kind !== "codex") {
        throw new SessionApiError(
          400,
          "unsupported",
          "Revert is only supported for Codex sessions.",
        );
      }
      const client = getClient();
      if (!client.revertThread) {
        throw new SessionApiError(
          503,
          "service-unavailable",
          "Conversation rewind is unavailable.",
        );
      }
      const beforeTurnId = parseRevertTurnId(body);
      deps.ingest.manualAction(target.sessionId, "revert");
      const result = await client.revertThread(target.sessionId, beforeTurnId);
      await refreshSessionRollout(target.sessionId).catch(() => {});
      deps.wakeConversation(target.sessionId);
      return c.json({ ok: true, ...result });
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.get("/api/v1/sessions/:id/side", async (c) => {
    try {
      const target = await resolveSessionTarget(c);
      if (target.kind !== "codex") {
        return c.json({ threads: [] });
      }
      deps.subscribeAppServer();
      const threads =
        (await getClient().listSideChats?.(target.sessionId)) ?? [];
      return c.json({ threads });
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.post("/api/v1/sessions/:id/side", async (c) => {
    try {
      const body = await readJsonRecord(c);
      const target = await resolveSessionTarget(c, body.homeId);
      if (target.kind !== "codex") {
        throw new SessionApiError(
          400,
          "unsupported",
          "Side chats are only supported for Codex sessions.",
        );
      }
      deps.subscribeAppServer();
      const client = getClient();
      let thread;
      if (client.startSideChat) {
        thread = await client.startSideChat(target.sessionId);
      } else if (client.forkThread && client.injectThreadItems) {
        thread = await client.forkThread(target.sessionId);
        await client.injectThreadItems(
          thread.threadId,
          sideConversationItems(),
        );
      } else {
        throw new SessionApiError(
          503,
          "service-unavailable",
          "Side chats are unavailable.",
        );
      }
      const initialPrompt =
        typeof body.prompt === "string" && body.prompt.trim()
          ? body.prompt.trim()
          : typeof body.text === "string" && body.text.trim()
            ? body.text.trim()
            : null;
      let messageResult: Record<string, unknown> | undefined;
      if (initialPrompt) {
        messageResult = await sendMessageToSession(
          { ...target, sessionId: thread.threadId },
          { text: initialPrompt, cwd: thread.cwd, mode: "start" },
          c.req.raw.signal,
        );
      }
      return c.json({
        ok: true,
        thread,
        parentThreadId: target.sessionId,
        ...(messageResult ? { message: messageResult } : {}),
      });
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.post("/api/v1/sessions/:id/compact", async (c) => {
    try {
      const body = await readJsonRecord(c);
      const target = await resolveSessionTarget(c, body.homeId);
      if (target.kind !== "codex") {
        throw new SessionApiError(
          400,
          "unsupported",
          "Compact is only supported for Codex sessions.",
        );
      }
      const client = getClient();
      if (!client.compactThread) {
        throw new SessionApiError(
          503,
          "service-unavailable",
          "Thread compact is unavailable.",
        );
      }
      deps.ingest.manualAction(target.sessionId, "compact");
      await client.compactThread(target.sessionId);
      return c.json({ ok: true });
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.post("/api/v1/sessions/:id/archive", async (c) => {
    try {
      const body = await readJsonRecord(c);
      const target = await resolveSessionTarget(c, body.homeId);
      if (target.kind !== "codex") {
        throw new SessionApiError(
          400,
          "unsupported",
          "Archive is only supported for Codex sessions.",
        );
      }
      const client = getClient();
      if (!client.archiveThread) {
        throw new SessionApiError(
          503,
          "service-unavailable",
          "Thread archive is unavailable.",
        );
      }
      deps.ingest.manualAction(target.sessionId, "archive");
      await client.archiveThread(target.sessionId);
      await archiveSession(target.sessionId);
      deps.emitSessionsRemoved({
        sessionIds: [target.sessionId],
        actorClientId: null,
        timestampMs: Date.now(),
      });
      return c.json({ ok: true });
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.post("/api/v1/sessions/:id/review", async (c) => {
    try {
      const body = await readJsonRecord(c);
      const target = await resolveSessionTarget(c, body.homeId);
      if (target.kind !== "codex") {
        throw new SessionApiError(
          400,
          "unsupported",
          "Code review is only supported for Codex sessions.",
        );
      }
      const client = getClient();
      if (!client.startReview) {
        throw new SessionApiError(
          503,
          "service-unavailable",
          "Code review is unavailable.",
        );
      }
      const reviewTarget = parseReviewTarget(
        body.target !== undefined
          ? body.target
          : typeof body.instructions === "string"
            ? parseReviewInstructionsToTarget(body.instructions)
            : { type: "uncommittedChanges" },
      );
      deps.ingest.manualAction(target.sessionId, "review");
      const result = await client.startReview(target.sessionId, reviewTarget);
      deps.wakeConversation(target.sessionId);
      return c.json({ ok: true, ...result });
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.post("/api/v1/sessions/:id/implement-plan", async (c) => {
    try {
      const body = await readJsonRecord(c);
      const target = await resolveSessionTarget(c, body.homeId);
      if (target.kind !== "codex") {
        throw new SessionApiError(
          400,
          "unsupported",
          "Fresh plan handoff is only supported for Codex sessions.",
        );
      }
      if (
        typeof body.markdown !== "string" ||
        !body.markdown.trim() ||
        Buffer.byteLength(body.markdown, "utf8") > 1_000_000
      ) {
        throw new SessionApiError(
          400,
          "invalid-input",
          "A nonempty markdown plan under 1 MB is required.",
        );
      }
      const client = getClient();
      if (!client.implementPlanInFreshThread) {
        throw new SessionApiError(
          503,
          "service-unavailable",
          "Fresh plan handoff is unavailable.",
        );
      }
      const result = await client.implementPlanInFreshThread(
        target.sessionId,
        body.markdown,
      );
      deps.wakeConversation(result.thread.threadId);
      return c.json({ ok: true, ...result });
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.post("/api/v1/sessions/:id/working-directory", async (c) => {
    try {
      const body = await readJsonRecord(c);
      const target = await resolveSessionTarget(c, body.homeId);
      if (target.kind !== "codex") {
        throw new SessionApiError(
          400,
          "unsupported",
          "Changing working directory is only supported for Codex sessions.",
        );
      }
      const path = typeof body.path === "string" ? body.path : "";
      if (!path.trim()) {
        throw new SessionApiError(400, "invalid-input", "path is required.");
      }
      const client = getClient();
      if (!client.getThreadSummary || !client.forkThread) {
        throw new SessionApiError(
          503,
          "service-unavailable",
          "Changing working directory is unavailable.",
        );
      }
      const result = await changeThreadWorkingDirectory(
        {
          getThreadSummary: client.getThreadSummary,
          forkThread: client.forkThread,
          archiveThread: client.archiveThread,
          hasBackgroundTerminals: client.listBackgroundTerminals
            ? async (id) =>
                (await client.listBackgroundTerminals!(id)).length > 0
            : undefined,
        },
        target.sessionId,
        path,
        typeof body.currentCwd === "string" ? body.currentCwd : undefined,
      );
      return c.json({ ok: true, ...result });
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  // Explicit manual-only fix-dangling endpoint (never invoked automatically).
  app.post("/api/v1/sessions/:id/fix-dangling", async (c) => {
    try {
      const target = await resolveSessionTarget(c);
      if (target.kind !== "codex") {
        throw new SessionApiError(
          400,
          "unsupported",
          "Fix dangling is only supported for Codex sessions.",
        );
      }
      const result = await fixDanglingTurns(target.sessionId);
      deps.wakeConversation(target.sessionId);
      return c.json(result);
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  /* ================================================================== */
  /* 10. Goal, Durable Attachments, Worktrees, Realtime Voice, Subagents*/
  /* ================================================================== */

  app.get("/api/v1/sessions/:id/goal", async (c) => {
    try {
      const target = await resolveSessionTarget(c);
      if (target.kind !== "codex") return c.json({ goal: null });
      const client = getClient();
      if (!client.getThreadGoal) {
        throw new SessionApiError(
          503,
          "service-unavailable",
          "Thread goal is unavailable.",
        );
      }
      return c.json({ goal: await client.getThreadGoal(target.sessionId) });
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.post("/api/v1/sessions/:id/goal", async (c) => {
    try {
      const body = await readJsonRecord(c);
      const target = await resolveSessionTarget(c, body.homeId);
      if (target.kind !== "codex") {
        throw new SessionApiError(
          400,
          "unsupported",
          "Thread goals are only supported for Codex sessions.",
        );
      }
      const client = getClient();
      if (!client.setThreadGoal) {
        throw new SessionApiError(
          503,
          "service-unavailable",
          "Thread goal is unavailable.",
        );
      }
      const objective =
        body.objective === null
          ? null
          : typeof body.objective === "string"
            ? body.objective.trim()
            : undefined;
      const status =
        body.status === null
          ? null
          : isGoalStatus(body.status)
            ? body.status
            : undefined;
      const tokenBudget =
        body.tokenBudget === null || typeof body.tokenBudget === "number"
          ? body.tokenBudget
          : undefined;
      if (
        objective === undefined &&
        status === undefined &&
        tokenBudget === undefined
      ) {
        throw new SessionApiError(
          400,
          "invalid-input",
          "objective, status, or tokenBudget is required.",
        );
      }
      const goal = await client.setThreadGoal({
        threadId: target.sessionId,
        ...(objective !== undefined ? { objective } : {}),
        ...(status !== undefined ? { status } : {}),
        ...(tokenBudget !== undefined ? { tokenBudget } : {}),
      });
      return c.json({ ok: true, goal });
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.delete("/api/v1/sessions/:id/goal", async (c) => {
    try {
      const target = await resolveSessionTarget(c);
      if (target.kind !== "codex") {
        throw new SessionApiError(
          400,
          "unsupported",
          "Thread goals are only supported for Codex sessions.",
        );
      }
      const client = getClient();
      if (!client.clearThreadGoal) {
        throw new SessionApiError(
          503,
          "service-unavailable",
          "Thread goal is unavailable.",
        );
      }
      return c.json({
        ok: true,
        cleared: await client.clearThreadGoal(target.sessionId),
      });
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.get("/api/v1/sessions/:id/attachments", async (c) => {
    try {
      const target = await resolveSessionTarget(c);
      if (target.kind !== "codex") return c.json({ attachments: [] });
      const client = getClient();
      if (!client.listThreadAttachments) {
        throw new SessionApiError(
          503,
          "service-unavailable",
          "Thread attachments are unavailable.",
        );
      }
      return c.json({
        attachments: await client.listThreadAttachments(target.sessionId),
      });
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.post("/api/v1/sessions/:id/attachments", async (c) => {
    try {
      const body = await readJsonRecord(c);
      const target = await resolveSessionTarget(c, body.homeId);
      if (target.kind !== "codex") {
        throw new SessionApiError(
          400,
          "unsupported",
          "Thread attachments are only supported for Codex sessions.",
        );
      }
      const client = getClient();
      if (!client.addThreadAttachment) {
        throw new SessionApiError(
          503,
          "service-unavailable",
          "Thread attachments are unavailable.",
        );
      }
      const input = parseAttachmentInput(body, true);
      return c.json(await client.addThreadAttachment(target.sessionId, input));
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.delete("/api/v1/sessions/:id/attachments", async (c) => {
    try {
      const body = await readJsonRecord(c);
      const target = await resolveSessionTarget(c, body.homeId);
      if (target.kind !== "codex") {
        throw new SessionApiError(
          400,
          "unsupported",
          "Thread attachments are only supported for Codex sessions.",
        );
      }
      const client = getClient();
      if (!client.removeThreadAttachment) {
        throw new SessionApiError(
          503,
          "service-unavailable",
          "Thread attachments are unavailable.",
        );
      }
      const { attachmentType, identityKey } = parseAttachmentInput(body, false);
      await client.removeThreadAttachment(target.sessionId, {
        attachmentType,
        identityKey,
      });
      return c.json({ ok: true });
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.get("/api/v1/sessions/:id/worktrees", async (c) => {
    try {
      const target = await resolveSessionTarget(c);
      const cwd = normalizeCwdPath(c.req.query("cwd") ?? "") || null;
      if (target.kind === "agent") {
        const agents = requireAgents();
        if (!agents.listWorktrees) {
          throw new SessionApiError(
            503,
            "service-unavailable",
            "Worktrees are unavailable.",
          );
        }
        return c.json(
          await agents.listWorktrees({
            agentId: target.agentId!,
            sessionId: target.rawAgentSessionId ?? target.sessionId,
            cwd,
          }),
        );
      }
      if (target.kind !== "codex") {
        throw new SessionApiError(
          400,
          "unsupported",
          "Worktrees are only supported for Codex and agent sessions.",
        );
      }
      const client = getClient();
      if (!client.listWorktrees) {
        throw new SessionApiError(
          503,
          "service-unavailable",
          "Worktrees are unavailable.",
        );
      }
      return c.json(await client.listWorktrees(target.sessionId, cwd));
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.post("/api/v1/sessions/:id/worktrees", async (c) => {
    try {
      const body = await readJsonRecord(c);
      const target = await resolveSessionTarget(c, body.homeId);
      if (target.kind === "agent") {
        if (body.mode !== "new") {
          throw new SessionApiError(
            400,
            "invalid-input",
            body.mode === "fork"
              ? "Agent sessions only support mode 'new' for worktrees."
              : "mode must be 'new'.",
          );
        }
        const agents = requireAgents();
        if (!agents.startWorktree) {
          throw new SessionApiError(
            503,
            "service-unavailable",
            "Worktrees are unavailable.",
          );
        }
        const started = await agents.startWorktree({
          agentId: target.agentId!,
          sessionId: target.rawAgentSessionId ?? target.sessionId,
          currentCwd:
            typeof body.currentCwd === "string" ? body.currentCwd : undefined,
        });
        if ("needsSignIn" in started) {
          throw new SessionApiError(403, "not-permitted", started.error);
        }
        return c.json(started);
      }
      if (target.kind !== "codex") {
        throw new SessionApiError(
          400,
          "unsupported",
          "Worktrees are only supported for Codex and agent sessions.",
        );
      }
      if (body.mode !== "new" && body.mode !== "fork") {
        throw new SessionApiError(
          400,
          "invalid-input",
          "mode must be 'new' or 'fork'.",
        );
      }
      const client = getClient();
      if (!client.startWorktree) {
        throw new SessionApiError(
          503,
          "service-unavailable",
          "Worktrees are unavailable.",
        );
      }
      return c.json(
        await client.startWorktree(
          target.sessionId,
          body.mode,
          typeof body.currentCwd === "string" ? body.currentCwd : undefined,
        ),
      );
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.delete("/api/v1/sessions/:id/worktrees", async (c) => {
    try {
      const body = await readJsonRecord(c);
      const target = await resolveSessionTarget(c, body.homeId);
      if (typeof body.root !== "string" || !body.root.trim()) {
        throw new SessionApiError(400, "invalid-input", "root is required.");
      }
      const currentCwd =
        typeof body.currentCwd === "string"
          ? normalizeCwdPath(body.currentCwd) || null
          : null;
      if (target.kind === "agent") {
        const agents = requireAgents();
        if (!agents.removeWorktree) {
          throw new SessionApiError(
            503,
            "service-unavailable",
            "Worktrees are unavailable.",
          );
        }
        return c.json(
          await agents.removeWorktree({
            agentId: target.agentId!,
            sessionId: target.rawAgentSessionId ?? target.sessionId,
            root: body.root.trim(),
            currentCwd,
          }),
        );
      }
      if (target.kind !== "codex") {
        throw new SessionApiError(
          400,
          "unsupported",
          "Worktrees are only supported for Codex and agent sessions.",
        );
      }
      const client = getClient();
      if (!client.removeWorktree) {
        throw new SessionApiError(
          503,
          "service-unavailable",
          "Worktrees are unavailable.",
        );
      }
      return c.json(
        await client.removeWorktree(
          target.sessionId,
          body.root.trim(),
          currentCwd,
        ),
      );
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.get("/api/v1/sessions/:id/voice", async (c) => {
    try {
      const target = await resolveSessionTarget(c);
      if (target.kind !== "codex") {
        throw new SessionApiError(
          501,
          "unsupported",
          "Realtime voice is only supported for Codex sessions.",
        );
      }
      const client = getClient();
      if (!client.getRealtimeVoice) {
        throw new SessionApiError(
          501,
          "unsupported",
          "Realtime voice is unavailable.",
        );
      }
      const voice = client.getRealtimeVoice();
      const clientId = c.req.query("clientId")?.trim() || null;
      const [snapshot, voices, history] = await Promise.all([
        voice.snapshot(target.sessionId, clientId),
        voice.listVoices(target.sessionId).catch(() => null),
        voice.listHistory(target.sessionId, {}).catch(() => null),
      ]);
      return c.json({ snapshot, voices, history });
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.post("/api/v1/sessions/:id/voice/start", async (c) => {
    try {
      const body = await readJsonRecord(c);
      const target = await resolveSessionTarget(c, body.homeId);
      if (target.kind !== "codex") {
        throw new SessionApiError(
          501,
          "unsupported",
          "Realtime voice is only supported for Codex sessions.",
        );
      }
      const client = getClient();
      if (!client.getRealtimeVoice) {
        throw new SessionApiError(
          501,
          "unsupported",
          "Realtime voice is unavailable.",
        );
      }
      const clientId =
        typeof body.clientId === "string" && body.clientId.trim()
          ? body.clientId.trim()
          : randomUUID();
      return c.json(
        await client.getRealtimeVoice().start(target.sessionId, {
          clientId,
          sdp: typeof body.sdp === "string" ? body.sdp : "",
          voice: typeof body.voice === "string" ? body.voice : null,
        }),
      );
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.post("/api/v1/sessions/:id/voice/heartbeat", async (c) => {
    try {
      const body = await readJsonRecord(c);
      const target = await resolveSessionTarget(c, body.homeId);
      if (target.kind !== "codex") {
        throw new SessionApiError(
          501,
          "unsupported",
          "Realtime voice is only supported for Codex sessions.",
        );
      }
      const client = getClient();
      if (!client.getRealtimeVoice) {
        throw new SessionApiError(
          501,
          "unsupported",
          "Realtime voice is unavailable.",
        );
      }
      const clientId =
        typeof body.clientId === "string" && body.clientId.trim()
          ? body.clientId.trim()
          : "";
      if (!clientId) {
        throw new SessionApiError(
          400,
          "invalid-input",
          "clientId is required.",
        );
      }
      return c.json(
        await client.getRealtimeVoice().heartbeat(target.sessionId, clientId),
      );
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.post("/api/v1/sessions/:id/voice/stop", async (c) => {
    try {
      const body = await readJsonRecord(c);
      const target = await resolveSessionTarget(c, body.homeId);
      if (target.kind !== "codex") {
        throw new SessionApiError(
          501,
          "unsupported",
          "Realtime voice is only supported for Codex sessions.",
        );
      }
      const client = getClient();
      if (!client.getRealtimeVoice) {
        throw new SessionApiError(
          501,
          "unsupported",
          "Realtime voice is unavailable.",
        );
      }
      const clientId =
        typeof body.clientId === "string" && body.clientId.trim()
          ? body.clientId.trim()
          : "session-api";
      return c.json(
        await client.getRealtimeVoice().stop(target.sessionId, clientId, {
          error: typeof body.error === "string" ? body.error : null,
        }),
      );
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.post("/api/v1/sessions/:id/voice/settings", async (c) => {
    try {
      const body = await readJsonRecord(c);
      const target = await resolveSessionTarget(c, body.homeId);
      if (target.kind !== "codex") {
        throw new SessionApiError(
          501,
          "unsupported",
          "Realtime voice is only supported for Codex sessions.",
        );
      }
      const client = getClient();
      if (!client.getRealtimeVoice) {
        throw new SessionApiError(
          501,
          "unsupported",
          "Realtime voice is unavailable.",
        );
      }
      if (body.voice !== null && typeof body.voice !== "string") {
        throw new SessionApiError(
          400,
          "invalid-input",
          "voice must be a string or null.",
        );
      }
      return c.json(
        await client
          .getRealtimeVoice()
          .setVoice(body.voice as string | null, target.sessionId),
      );
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.get("/api/v1/sessions/:id/subagents", async (c) => {
    try {
      const target = await resolveSessionTarget(c);
      if (target.kind !== "codex") return c.json({ threads: [] });
      return deps.internalFetch(
        new Request(
          `http://127.0.0.1/api/codex/threads/${encodeURIComponent(target.sessionId)}/agent-threads`,
        ),
      );
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.post("/api/v1/sessions/:id/subagents/action", async (c) => {
    try {
      const body = await readJsonRecord(c);
      const target = await resolveSessionTarget(c, body.homeId);
      if (target.kind !== "codex") {
        throw new SessionApiError(
          400,
          "unsupported",
          "Subagent actions are only supported for Codex sessions.",
        );
      }
      return deps.internalFetch(
        new Request(
          `http://127.0.0.1/api/codex/threads/${encodeURIComponent(target.sessionId)}/agent-actions`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          },
        ),
      );
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  /* ================================================================== */
  /* 11. Workspace Inspection Delegates (Context, Diff, Files, etc.)    */
  /* ================================================================== */

  app.get("/api/v1/sessions/:id/context", async (c) => {
    try {
      const target = await resolveSessionTarget(c);
      if (target.kind !== "codex") {
        return c.json({
          sessionId: target.sessionId,
          homeKind: target.kind,
          context: null,
        });
      }
      return deps.internalFetch(
        new Request(
          `http://127.0.0.1/api/sessions/${encodeURIComponent(target.sessionId)}/context`,
        ),
      );
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.get("/api/v1/sessions/:id/diff", async (c) => {
    try {
      const target = await resolveSessionTarget(c);
      const url = new URL(
        `http://127.0.0.1/api/sessions/${encodeURIComponent(target.sessionId)}/diff`,
      );
      const mode = c.req.query("mode");
      if (mode) url.searchParams.set("mode", mode);
      return deps.internalFetch(new Request(url));
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.get("/api/v1/sessions/:id/files", async (c) => {
    try {
      const target = await resolveSessionTarget(c);
      const encodedId = encodeURIComponent(target.sessionId);
      const filePath = c.req.query("path");
      const query = c.req.query("query");
      if (filePath !== undefined) {
        const url = new URL(
          `http://127.0.0.1/api/sessions/${encodedId}/file-content`,
        );
        url.searchParams.set("path", filePath);
        return deps.internalFetch(new Request(url));
      }
      if (query !== undefined) {
        const url = new URL(
          `http://127.0.0.1/api/sessions/${encodedId}/file-search`,
        );
        url.searchParams.set("query", query);
        const limit = c.req.query("limit");
        if (limit) url.searchParams.set("limit", limit);
        return deps.internalFetch(new Request(url));
      }
      return deps.internalFetch(
        new Request(`http://127.0.0.1/api/sessions/${encodedId}/file-tree`),
      );
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.get("/api/v1/sessions/:id/terminals", async (c) => {
    try {
      const target = await resolveSessionTarget(c);
      if (target.kind !== "codex") return c.json({ runs: [] });
      return deps.internalFetch(
        new Request(
          `http://127.0.0.1/api/sessions/${encodeURIComponent(target.sessionId)}/terminal-runs`,
        ),
      );
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.post("/api/v1/sessions/:id/terminals/clean", async (c) => {
    try {
      const target = await resolveSessionTarget(c);
      if (target.kind !== "codex") return c.json({ ok: true });
      return deps.internalFetch(
        new Request(
          `http://127.0.0.1/api/sessions/${encodeURIComponent(target.sessionId)}/terminal-runs/clean`,
          { method: "POST" },
        ),
      );
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.get("/api/v1/sessions/:id/skills", async (c) => {
    try {
      const target = await resolveSessionTarget(c);
      if (target.kind !== "codex") return c.json({ skills: [] });
      return deps.internalFetch(
        new Request(
          `http://127.0.0.1/api/sessions/${encodeURIComponent(target.sessionId)}/skills`,
        ),
      );
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.post("/api/v1/sessions/:id/skills/config", async (c) => {
    try {
      const body = await readJsonRecord(c);
      const target = await resolveSessionTarget(c, body.homeId);
      if (target.kind !== "codex") {
        throw new SessionApiError(
          400,
          "unsupported",
          "Skills config is only supported for Codex sessions.",
        );
      }
      return deps.internalFetch(
        new Request(
          `http://127.0.0.1/api/sessions/${encodeURIComponent(target.sessionId)}/skills/config`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          },
        ),
      );
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });

  app.get("/api/v1/sessions/:id/hooks", async (c) => {
    try {
      const target = await resolveSessionTarget(c);
      if (target.kind !== "codex") return c.json({ hooks: [] });
      return deps.internalFetch(
        new Request(
          `http://127.0.0.1/api/plugins/codex-deck.hooks/routes/sessions/${encodeURIComponent(target.sessionId)}/hooks`,
        ),
      );
    } catch (error) {
      return sendErrorResponse(c, error);
    }
  });
}
