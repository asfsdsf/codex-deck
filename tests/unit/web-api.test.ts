import assert from "node:assert/strict";
import test from "node:test";
import type {
  CodexAppServerEvent,
  CodexDeckUpdateOutputResponse,
  ConversationMessage,
  Session,
  WorkflowDaemonStatusResponse,
  WorkflowDetailResponse,
  WorkflowSummary,
} from "@codex-deck/api";
import { encodeBase64 } from "@zuoyehaoduoa/wire";
import {
  __TEST_ONLY__ as WEB_API_TEST_ONLY,
  applyCodexDeckConfig,
  applyWorkflowMerge,
  bindWorkflowSession,
  bindTerminalSession,
  cleanSessionBackgroundTerminalRuns,
  clearCodexThreadGoal,
  compactCodexThread,
  archiveCodexThread,
  checkCodexDeckNpmUpdate,
  createCodexThread,
  createTerminal,
  createWorkflow,
  deleteWorkflow,
  deleteSession,
  deleteTerminal,
  editConversationMessage,
  addCodexThreadQueueMessage,
  fetchCodexModels,
  fixDanglingSession,
  forkCodexThread,
  getCodexConfigDefaults,
  getCodexPermissions,
  previewCodexPermissions,
  setCodexPermissions,
  getCodexDeckConfig,
  preloadCodexDeckConfig,
  getCodexDeckUpdateOutput,
  getCodexDeckUpdateStatus,
  getCodexAgentWaitConfig,
  getSystemContext,
  getCodexThreadState,
  getCodexThreadGoal,
  getCodexThreadSummaries,
  getConversation,
  getGeneratedImage,
  readCodexMcpAppResource,
  callCodexMcpAppTool,
  getSessionContext,
  getSessionDiff,
  getSessionExists,
  getSessionFileContent,
  getSessionFileTree,
  getWorkflowProjectDiff,
  getWorkflowProjectFileContent,
  getWorkflowProjectFileTreeNodes,
  getWorkflowProjectSkills,
  getSessionTerminalRunOutput,
  getSessionTerminalRuns,
  getTerminalSessionRoles,
  sendTerminalChatAction,
  getSessionSkills,
  getWorkflowDaemonStatus,
  getWorkflowBySession,
  getWorkflowDetail,
  getWorkflowLog,
  getWorkflowSessionRoles,
  setSessionSkillEnabled,
  setWorkflowProjectSkillEnabled,
  interruptCodexThread,
  listCodexAgentThreads,
  listCodexCollaborationModes,
  listCodexModels,
  listActiveTerminals,
  listCodexApprovalRequests,
  listCodexUserInputRequests,
  listWorkflows,
  launchWorkflowTask,
  previewWorkflowMerge,
  reconcileWorkflow,
  restartTerminal,
  resizeTerminal,
  persistTerminalMessageAction,
  respondCodexApprovalRequest,
  respondCodexUserInputRequest,
  searchSessionFiles,
  searchSessionContent,
  sendTerminalInput,
  sendCodexAgentAction,
  sendCodexMessage,
  sendWorkflowControlMessage,
  setCodexThreadName,
  setCodexThreadGoal,
  startCodexSideThread,
  startWorkflowDaemon,
  stopWorkflowProcesses,
  stopWorkflowDaemon,
  subscribeConversationStream,
  subscribeCodexDeckUpdateOutput,
  subscribeSessionsStream,
  subscribeTerminalStream,
  subscribeWorkflowDaemonStatusStream,
  subscribeWorkflowDetailStream,
  subscribeWorkflowsStream,
  triggerWorkflow,
  updateCodexDeckDaemon,
  validateWorkflow,
} from "../../web/api";
import { RemoteClient } from "../../web/remote-client";
import {
  getActiveCodexHomeId,
  setActiveCodexHomeId,
} from "../../web/codex-home-scope";
import { remoteClient } from "../../web/transport";
import { responseItemMessageLine } from "./test-utils";

test.afterEach(() => {
  WEB_API_TEST_ONLY.resetApiRequestCaches();
});

test("timed API entries expire even if their keys are never read again", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const loader = WEB_API_TEST_ONLY.createKeyedTimedLoader<number>(250);
  const keys = () => {
    const seen: string[] = [];
    loader.clearMatching((key) => {
      seen.push(key);
      return false;
    });
    return seen;
  };
  await loader.getOrLoad("first", async () => 1);
  t.mock.timers.tick(100);
  await loader.getOrLoad("second", async () => 2);
  assert.deepEqual(keys(), ["first", "second"]);
  t.mock.timers.tick(150);
  assert.deepEqual(keys(), ["second"]);
  assert.equal(await loader.getOrLoad("second", async () => 3), 2);
  t.mock.timers.tick(100);
  assert.deepEqual(keys(), []);
});

test("invalidated loads cannot repopulate an API cache or detach their replacement", async () => {
  const loader = WEB_API_TEST_ONLY.createKeyedTimedLoader<string>(30_000);
  let finishOld!: (value: string) => void;
  let finishNew!: (value: string) => void;
  const old = loader.getOrLoad(
    "key",
    () =>
      new Promise((resolve) => {
        finishOld = resolve;
      }),
  );
  loader.clearMatching(() => true);
  const current = loader.getOrLoad(
    "key",
    () =>
      new Promise((resolve) => {
        finishNew = resolve;
      }),
  );
  finishOld("old");
  assert.equal(await old, "old");
  const shared = loader.getOrLoad("key", async () => "unexpected");
  finishNew("new");
  assert.equal(await current, "new");
  assert.equal(await shared, "new");
  assert.equal(await loader.getOrLoad("key", async () => "unexpected"), "new");
  loader.clearMatching(() => true);
});

function jsonResponse(body: unknown, status: number = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function flushAsyncWork(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

class ManualTimerController {
  private nextId = 1;
  private readonly callbacks = new Map<
    number,
    { callback: () => void; delay: number }
  >();

  public install(): () => void {
    const originalSetTimeout = globalThis.setTimeout;
    const originalClearTimeout = globalThis.clearTimeout;

    globalThis.setTimeout = ((callback: TimerHandler, delay?: number) => {
      const id = this.nextId++;
      const actualDelay =
        typeof delay === "number" && Number.isFinite(delay) ? delay : 0;
      this.callbacks.set(id, {
        delay: actualDelay,
        callback: () => {
          this.callbacks.delete(id);
          if (typeof callback === "function") {
            callback();
          }
        },
      });
      return id as unknown as ReturnType<typeof setTimeout>;
    }) as typeof globalThis.setTimeout;

    globalThis.clearTimeout = ((timeoutId: ReturnType<typeof setTimeout>) => {
      this.callbacks.delete(Number(timeoutId));
    }) as typeof globalThis.clearTimeout;

    return () => {
      globalThis.setTimeout = originalSetTimeout;
      globalThis.clearTimeout = originalClearTimeout;
      this.callbacks.clear();
    };
  }

  public async runNext(): Promise<void> {
    const next = this.callbacks.values().next().value as
      | { callback: () => void; delay: number }
      | undefined;
    assert.ok(next, "expected a pending timer callback");
    next.callback();
    await flushAsyncWork();
  }

  public pendingCount(): number {
    return this.callbacks.size;
  }

  public minPendingDelay(): number | null {
    let minDelay: number | null = null;
    for (const { delay } of this.callbacks.values()) {
      if (minDelay === null || delay < minDelay) {
        minDelay = delay;
      }
    }
    return minDelay;
  }

  public async runImmediate(): Promise<void> {
    const immediateEntry = Array.from(this.callbacks.values()).find(
      ({ delay }) => delay === 0,
    );
    assert.ok(immediateEntry, "expected an immediate timer callback");
    immediateEntry.callback();
    await flushAsyncWork();
  }
}

class MockEventSource {
  public static instances: MockEventSource[] = [];

  public readonly url: string;
  public onopen: (() => void) | null = null;
  public onerror: (() => void) | null = null;
  public closed = false;
  private readonly listeners = new Map<
    string,
    Array<(event: MessageEvent) => void>
  >();

  public constructor(url: string | URL) {
    this.url = String(url);
    MockEventSource.instances.push(this);
  }

  public addEventListener(
    eventName: string,
    handler: (event: MessageEvent) => void,
  ): void {
    const handlers = this.listeners.get(eventName) ?? [];
    handlers.push(handler);
    this.listeners.set(eventName, handlers);
  }

  public close(): void {
    this.closed = true;
  }

  public emit(eventName: string, data: unknown): void {
    const event = { data: JSON.stringify(data) } as MessageEvent;
    for (const handler of this.listeners.get(eventName) ?? []) {
      handler(event);
    }
  }

  public open(): void {
    this.onopen?.();
  }

  public fail(): void {
    this.onerror?.();
  }
}

function installMockEventSource(): () => void {
  const originalEventSource = globalThis.EventSource;
  MockEventSource.instances = [];
  globalThis.EventSource = MockEventSource as unknown as typeof EventSource;

  return () => {
    MockEventSource.instances = [];
    if (originalEventSource) {
      globalThis.EventSource = originalEventSource;
    } else {
      delete (globalThis as { EventSource?: typeof EventSource }).EventSource;
    }
  };
}

function mockRemoteConversationRequests(
  responses: Array<{
    messages: ConversationMessage[];
    nextOffset: number;
    done: boolean;
    historyStartSequence?: number;
  }>,
  paths?: string[],
): () => void {
  const originalIsConnected = RemoteClient.prototype.isConnected;
  const originalRequestJson = RemoteClient.prototype.requestJson;
  let requestIndex = 0;
  RemoteClient.prototype.isConnected = (() =>
    true) as typeof RemoteClient.prototype.isConnected;
  RemoteClient.prototype.requestJson = async function <T>(
    path: string,
  ): Promise<T> {
    paths?.push(path);
    assert.ok(
      path.startsWith("/api/conversation/remote-session/messages") ||
        path.startsWith("/api/conversation/remote-session/updates?"),
    );
    const response = responses[
      Math.min(requestIndex++, responses.length - 1)
    ] ?? { messages: [], nextOffset: 0, done: true };
    const url = new URL(path, "http://codex-deck.test");
    const isWindow = url.pathname.endsWith("/messages");
    const messages = response.messages.map((message, index) => ({
      ...message,
      sequence:
        message.sequence ??
        Number(message.uuid?.match(/(\d+)$/)?.[1] ?? index + 1),
      messageNumber:
        message.messageNumber ??
        Number(message.uuid?.match(/(\d+)$/)?.[1] ?? index + 1),
      revision: response.nextOffset,
    }));
    return {
      ...response,
      messages: isWindow
        ? messages
        : messages.filter(
            (message) =>
              message.revision > Number(url.searchParams.get("offset")),
          ),
      done: isWindow ? true : response.done,
      historyStartSequence: response.historyStartSequence ?? 0,
      fileId: "remote-session-file",
      totalMessages: Math.max(
        0,
        ...messages.map((message) => message.messageNumber),
      ),
    } as T;
  } as typeof RemoteClient.prototype.requestJson;
  return () => {
    RemoteClient.prototype.isConnected = originalIsConnected;
    RemoteClient.prototype.requestJson = originalRequestJson;
  };
}

function getMessageIdentifier(message: ConversationMessage): string {
  const content = message.message?.content;
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    const textBlock = content.find(
      (block) => block.type === "text" && typeof block.text === "string",
    );
    if (typeof textBlock?.text === "string") {
      return textBlock.text;
    }
  }
  return message.uuid ?? "";
}

function mockRemoteTerminalEventRequests(
  terminalId: string,
  responses: Array<{
    events: Array<{
      terminalId?: string;
      seq: number;
      type: "output" | "state" | "reset" | "ownership";
      chunk?: string;
      running?: boolean;
      output?: string;
      writeOwnerId?: string | null;
    }>;
    requiresReset: boolean;
    bootstrap?: {
      snapshot: {
        id?: string;
        terminalId?: string;
        running: boolean;
        cwd: string;
        shell: string;
        output: string;
        seq: number;
        writeOwnerId: string | null;
      };
      artifacts: null;
    } | null;
    snapshot: {
      id?: string;
      terminalId?: string;
      running: boolean;
      cwd: string;
      shell: string;
      output: string;
      seq: number;
      writeOwnerId: string | null;
    } | null;
  }>,
): () => void {
  const originalIsConnected = RemoteClient.prototype.isConnected;
  const originalRequestJson = RemoteClient.prototype.requestJson;
  let requestIndex = 0;

  RemoteClient.prototype.isConnected = (() =>
    true) as typeof RemoteClient.prototype.isConnected;
  RemoteClient.prototype.requestJson = async function <T>(
    path: string,
  ): Promise<T> {
    assert.equal(
      path.startsWith(
        `/api/plugins/codex-deck.terminal/routes/terminals/${encodeURIComponent(terminalId)}/events?fromSeq=`,
      ),
      true,
    );
    assert.equal(path.includes("waitMs=0"), true);
    const response = responses[
      Math.min(requestIndex, responses.length - 1)
    ] ?? {
      events: [],
      requiresReset: false,
      bootstrap: null,
      snapshot: null,
    };
    requestIndex += 1;
    return response as T;
  } as typeof RemoteClient.prototype.requestJson;

  return () => {
    RemoteClient.prototype.isConnected = originalIsConnected;
    RemoteClient.prototype.requestJson = originalRequestJson;
  };
}

function mockRemoteSessionsDeltaRequests(
  responses: Array<{
    version: number;
    isFullSnapshot: boolean;
    sessions: Session[];
    updates: Session[];
    removedSessionIds: string[];
    skillsChangedSessionIds: string[];
    codexAppServerEvents?: CodexAppServerEvent[];
  }>,
  conversationChunk = false,
): () => void {
  const originalIsConnected = RemoteClient.prototype.isConnected;
  const originalRequestJson = RemoteClient.prototype.requestJson;
  let requestIndex = 0;

  RemoteClient.prototype.isConnected = (() =>
    true) as typeof RemoteClient.prototype.isConnected;
  RemoteClient.prototype.requestJson = async function <T>(
    path: string,
  ): Promise<T> {
    if (
      conversationChunk &&
      path.startsWith("/api/conversation/remote-session/updates?")
    ) {
      const url = new URL(path, "http://codex-deck.test");
      const requestedOffset = Number.parseInt(
        url.searchParams.get("offset") ?? "0",
        10,
      );
      return {
        messages: [],
        totalMessages: 0,
        historyStartSequence: 0,
        nextOffset: Number.isFinite(requestedOffset) ? requestedOffset : 0,
        done: true,
        fileId: "remote-session-file",
      } as T;
    }

    assert.equal(path.startsWith("/api/sessions/delta?"), true);
    assert.equal(path.includes("waitMs=0"), true);
    const response = responses[
      Math.min(requestIndex, responses.length - 1)
    ] ?? {
      version: 1,
      isFullSnapshot: false,
      sessions: [],
      updates: [],
      removedSessionIds: [],
      skillsChangedSessionIds: [],
      codexAppServerEvents: [],
    };
    requestIndex += 1;
    return response as T;
  } as typeof RemoteClient.prototype.requestJson;

  return () => {
    RemoteClient.prototype.isConnected = originalIsConnected;
    RemoteClient.prototype.requestJson = originalRequestJson;
  };
}

function mockRemoteConversationAndSendRequests(
  responses: Array<{ messages: ConversationMessage[]; done: boolean }>,
): () => void {
  const restore = mockRemoteConversationRequests(
    responses.map((response, index) => ({
      ...response,
      nextOffset: index + 1,
    })),
  );
  const requestConversation = RemoteClient.prototype.requestJson;
  RemoteClient.prototype.requestJson = async function <T>(
    path: string,
  ): Promise<T> {
    if (path.startsWith("/api/codex/threads/remote-session/messages"))
      return { ok: true, turnId: "turn_123" } as T;
    return requestConversation.call(this, path) as Promise<T>;
  } as typeof RemoteClient.prototype.requestJson;
  return restore;
}

function mockRemoteWorkflowRequests(options: {
  workflows?: WorkflowSummary[][];
  daemonStatuses?: WorkflowDaemonStatusResponse[];
  details?: WorkflowDetailResponse[];
}): () => void {
  const originalIsConnected = RemoteClient.prototype.isConnected;
  const originalRequestJson = RemoteClient.prototype.requestJson;
  let workflowsIndex = 0;
  let daemonIndex = 0;
  let detailIndex = 0;

  const workflowResponses = options.workflows ?? [[]];
  const daemonResponses = options.daemonStatuses ?? [
    {
      state: "idle",
      pid: null,
      port: null,
      startedAt: null,
      lastHeartbeatAt: null,
      lastRequestAt: null,
      queueDepth: 0,
      activeProjects: [],
      activeWorkflows: [],
      daemonId: null,
      daemonLogPath: null,
    },
  ];
  const detailResponses = options.details ?? [];

  RemoteClient.prototype.isConnected = (() =>
    true) as typeof RemoteClient.prototype.isConnected;
  RemoteClient.prototype.requestJson = async function <T>(
    path: string,
  ): Promise<T> {
    if (path === "/api/plugins/codex-deck.workflow/routes/workflows/create") {
      return {
        ok: true,
        command: "create",
        workflowKey: "remote-flow",
        workflowPath: "/tmp/remote-flow.json",
        output: "created",
      } as T;
    }

    if (
      path === "/api/plugins/codex-deck.workflow/routes/workflows/daemon-start"
    ) {
      return {
        ok: true,
        command: "daemon-start",
        workflowKey: null,
        output: "started",
      } as T;
    }

    if (path === "/api/plugins/codex-deck.workflow/routes/workflows") {
      const workflows =
        workflowResponses[
          Math.min(workflowsIndex, workflowResponses.length - 1)
        ] ?? [];
      workflowsIndex += 1;
      return { workflows } as T;
    }

    if (
      path === "/api/plugins/codex-deck.workflow/routes/workflows/daemon-status"
    ) {
      const daemonStatus =
        daemonResponses[Math.min(daemonIndex, daemonResponses.length - 1)] ??
        daemonResponses[daemonResponses.length - 1];
      daemonIndex += 1;
      return daemonStatus as T;
    }

    if (
      path === "/api/plugins/codex-deck.workflow/routes/workflows/remote-flow"
    ) {
      const detail =
        detailResponses[Math.min(detailIndex, detailResponses.length - 1)] ??
        detailResponses[detailResponses.length - 1];
      detailIndex += 1;
      return detail as T;
    }

    throw new Error(`Unexpected remote workflow request: ${path}`);
  } as typeof RemoteClient.prototype.requestJson;

  return () => {
    RemoteClient.prototype.isConnected = originalIsConnected;
    RemoteClient.prototype.requestJson = originalRequestJson;
  };
}

function createWorkflowSummaryFixture() {
  return {
    key: "workflow-key",
    workflowPath: "/repo/.codex-deck/workflow-key.json",
    id: "workflow-key",
    title: "Workflow Title",
    status: "running" as const,
    projectRoot: "/repo",
    projectName: "repo",
    targetBranch: "main",
    updatedAt: "2026-03-16T00:00:00.000Z",
    createdAt: "2026-03-15T00:00:00.000Z",
    request: "Ship the feature",
    boundSessionId: "session-1",
    schedulerRunning: true,
    schedulerPendingTrigger: false,
    schedulerLastSessionId: "session-1",
    schedulerThreadId: "thread-1",
    schedulerLastReason: "manual",
    schedulerLastRunAt: "2026-03-16T00:00:00.000Z",
    schedulerLastTurnStatus: "completed",
    maxParallel: 2,
    mergePolicy: "squash",
    taskCounts: {
      total: 2,
      cancelled: 0,
      failed: 0,
      pending: 1,
      running: 1,
      success: 0,
    },
    recentOutcomes: [],
  };
}

function createWorkflowDetailFixture() {
  const summary = createWorkflowSummaryFixture();
  return {
    summary,
    boundSessionId: summary.boundSessionId,
    settings: {
      codexHome: "/tmp/codex-home",
      codexCliPath: "/usr/bin/codex",
      maxParallel: summary.maxParallel,
      mergePolicy: summary.mergePolicy,
      stopSignal: null,
    },
    scheduler: {
      running: true,
      pendingTrigger: false,
      lastRunAt: summary.schedulerLastRunAt,
      lastSessionId: summary.schedulerLastSessionId,
      threadId: summary.schedulerThreadId,
      lastTurnId: "turn-1",
      lastTurnStatus: "completed",
      lastReason: summary.schedulerLastReason,
      controllerMode: "plan",
      controller: {},
      builtInPrompt: null,
      lastComposedPrompt: null,
      controlMessages: [],
    },
    tasks: [
      {
        id: "task-1",
        name: "Task One",
        prompt: "Do the thing",
        dependsOn: [],
        status: "running" as const,
        sessionId: "session-2",
        branchName: "feature/task-1",
        worktreePath: "/repo/.codex-deck/worktrees/task-1",
        baseCommit: "abc123",
        resultCommit: null,
        startedAt: "2026-03-16T00:00:00.000Z",
        finishedAt: null,
        summary: null,
        failureReason: null,
        noOp: false,
        stopPending: false,
        runnerPid: 1234,
        ready: true,
      },
    ],
    history: [],
    raw: {
      workflow: {
        id: summary.id,
      },
    },
  };
}

test("codex config endpoints return normalized payloads", async () => {
  const calls: string[] = [];
  globalThis.fetch = async (input: RequestInfo | URL) => {
    calls.push(String(input));
    if (String(input).includes("/models")) {
      return jsonResponse({ models: [{ id: "o4-mini" }] });
    }
    if (String(input).includes("/defaults")) {
      return jsonResponse({
        model: "gpt-5.4",
        reasoningEffort: "xhigh",
        planModeReasoningEffort: "high",
      });
    }
    return jsonResponse({ modes: "invalid" });
  };

  const models = await listCodexModels();
  const modes = await listCodexCollaborationModes();
  const defaults = await getCodexConfigDefaults();

  assert.deepEqual(models, [{ id: "o4-mini" }]);
  assert.deepEqual(modes, []);
  assert.deepEqual(defaults, {
    model: "gpt-5.4",
    reasoningEffort: "xhigh",
    planModeReasoningEffort: "high",
  });
  assert.deepEqual(calls, [
    "/api/codex/models",
    "/api/codex/collaboration-modes",
    "/api/codex/defaults",
  ]);
});

test("fetchCodexModels asks the Codex Deck server to fetch provider models", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return jsonResponse({ models: [{ id: "provider-model" }] });
  };

  assert.deepEqual(await fetchCodexModels(" /repo "), [
    { id: "provider-model" },
  ]);
  assert.equal(calls[0]?.url, "/api/codex/models/fetch");
  assert.equal(calls[0]?.init?.method, "POST");
  assert.deepEqual(JSON.parse(String(calls[0]?.init?.body)), {
    cwd: "/repo",
  });
});

test("Codex Deck config endpoints load and apply the main home file", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return jsonResponse({
      ok: init?.method === "POST" ? true : undefined,
      path: "/codex/codex-deck/config.toml",
      content: 'translation_command = "cmd"\n',
      revision: "revision-2",
      appliedKeys: ["translation_command"],
      restartRequiredKeys: [],
      homes: [],
      mainHomeId: "main",
    });
  };

  const loaded = await getCodexDeckConfig();
  const applied = await applyCodexDeckConfig({
    content: loaded.content,
    revision: loaded.revision,
  });

  assert.equal(loaded.path, "/codex/codex-deck/config.toml");
  assert.equal(applied.ok, true);
  assert.deepEqual(
    calls.map((call) => call.url),
    ["/api/codex-deck/config", "/api/codex-deck/config"],
  );
  assert.equal(calls[1]?.init?.method, "POST");
  assert.deepEqual(JSON.parse(String(calls[1]?.init?.body)), {
    content: 'translation_command = "cmd"\n',
    revision: "revision-2",
  });
});

test("preloaded Codex Deck config is reused once and can be refreshed", async () => {
  let requests = 0;
  globalThis.fetch = async () => {
    requests += 1;
    return jsonResponse({
      path: "/codex/codex-deck/config.toml",
      content: `# load ${requests}\n`,
      revision: `revision-${requests}`,
    });
  };

  preloadCodexDeckConfig();
  const preloaded = await getCodexDeckConfig();
  assert.equal(preloaded.revision, "revision-1");
  assert.equal(requests, 1);

  await getCodexDeckConfig();
  assert.equal(requests, 2);

  preloadCodexDeckConfig();
  const refreshed = await getCodexDeckConfig({ refresh: true });
  assert.equal(refreshed.revision, "revision-4");
  assert.equal(requests, 4);
});

test("settings prefetch is invalidated by a remote machine change", async (t) => {
  const selectedMachine = remoteClient.getSelectedMachineId();
  t.after(() => remoteClient.setSelectedMachineId(selectedMachine));
  let requests = 0;
  globalThis.fetch = async () =>
    jsonResponse({ revision: `revision-${++requests}` });

  preloadCodexDeckConfig();
  remoteClient.setSelectedMachineId("another-machine");
  assert.equal((await getCodexDeckConfig()).revision, "revision-2");
});

test("saving settings discards a stale in-flight prefetch", async () => {
  let resolveStale!: (response: Response) => void;
  let reads = 0;
  globalThis.fetch = async (_input, init) => {
    if (init?.method === "POST") return jsonResponse({ revision: "saved" });
    if (++reads === 1)
      return new Promise<Response>((resolve) => {
        resolveStale = resolve;
      });
    return jsonResponse({ revision: "fresh" });
  };

  preloadCodexDeckConfig();
  await applyCodexDeckConfig({ content: "# updated", revision: "initial" });
  resolveStale(jsonResponse({ revision: "stale" }));
  assert.equal((await getCodexDeckConfig()).revision, "fresh");
});

test("failed settings prefetches can be retried and simultaneous readers share a request", async () => {
  let reads = 0;
  globalThis.fetch = async () => {
    if (++reads === 1) throw new Error("temporarily unavailable");
    return jsonResponse({ revision: "recovered" });
  };
  preloadCodexDeckConfig();
  await flushAsyncWork();
  const [first, second] = await Promise.all([
    getCodexDeckConfig(),
    getCodexDeckConfig(),
  ]);
  assert.equal(reads, 2);
  assert.equal(first.revision, "recovered");
  assert.deepEqual(first, second);
});

test("Codex Deck daemon update helpers use the management endpoints", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.endsWith("/check")) {
      return jsonResponse({ npm: { latestVersion: "0.3.0" } });
    }
    if (init?.method === "POST") {
      return jsonResponse({
        ok: true,
        method: "source",
        restartScheduled: true,
      });
    }
    return jsonResponse({
      daemonManaged: true,
      currentVersion: "0.2.1",
    });
  };

  await getCodexDeckUpdateStatus();
  await checkCodexDeckNpmUpdate();
  await updateCodexDeckDaemon({ method: "source", sourceRoot: "/repo" });
  await getCodexDeckUpdateOutput();

  assert.deepEqual(
    calls.map((call) => call.url),
    [
      "/api/codex-deck/update",
      "/api/codex-deck/update/check",
      "/api/codex-deck/update",
      "/api/codex-deck/update/output",
    ],
  );
  assert.equal(calls[1]?.init?.method, "POST");
  assert.deepEqual(JSON.parse(String(calls[2]?.init?.body)), {
    method: "source",
    sourceRoot: "/repo",
  });
});

test("daemon update output uses local SSE and closes on unsubscribe", () => {
  const restore = installMockEventSource();
  try {
    const received: CodexDeckUpdateOutputResponse[] = [];
    const unsubscribe = subscribeCodexDeckUpdateOutput({
      onOutput: (output) => received.push(output),
    });
    const source = MockEventSource.instances[0]!;
    assert.equal(source.url, "/api/codex-deck/update/stream");
    const output: CodexDeckUpdateOutputResponse = {
      updateId: "update-1",
      output: "Build error from stderr\n",
      updateInProgress: true,
      truncated: false,
    };
    source.emit("updateOutput", output);
    assert.deepEqual(received, [output]);
    unsubscribe();
    assert.equal(source.closed, true);
  } finally {
    restore();
  }
});

test("daemon update output polls remotely, deduplicates output, and cancels", async () => {
  const originalIsConnected = RemoteClient.prototype.isConnected;
  const originalRequestJson = RemoteClient.prototype.requestJson;
  const timers = new ManualTimerController();
  const restoreTimers = timers.install();
  let response: CodexDeckUpdateOutputResponse = {
    updateId: "remote-update",
    output: "Installing dependencies\n",
    updateInProgress: true,
    truncated: false,
  };
  RemoteClient.prototype.isConnected = () => true;
  RemoteClient.prototype.requestJson = async function <T>(path: string) {
    assert.equal(path, "/api/codex-deck/update/output");
    return response as T;
  };
  const received: CodexDeckUpdateOutputResponse[] = [];
  const unsubscribe = subscribeCodexDeckUpdateOutput({
    onOutput: (output) => received.push(output),
  });
  try {
    await flushAsyncWork();
    assert.deepEqual(received, [response]);
    assert.equal(timers.minPendingDelay(), 1_000);
    await timers.runNext();
    assert.equal(received.length, 1);
    response = {
      ...response,
      output: "Build failed\n",
      updateInProgress: false,
    };
    await timers.runNext();
    assert.equal(received.length, 2);
    assert.deepEqual(received[1], response);
    unsubscribe();
    assert.equal(timers.pendingCount(), 0);
  } finally {
    unsubscribe();
    RemoteClient.prototype.isConnected = originalIsConnected;
    RemoteClient.prototype.requestJson = originalRequestJson;
    restoreTimers();
  }
});

test("codex config endpoints reuse cached responses within a page", async () => {
  const calls: string[] = [];
  globalThis.fetch = async (input: RequestInfo | URL) => {
    calls.push(String(input));
    if (String(input).includes("/models")) {
      return jsonResponse({ models: [{ id: "gpt-5.4" }] });
    }
    if (String(input).includes("/collaboration-modes")) {
      return jsonResponse({ modes: [{ mode: "default", name: "Default" }] });
    }
    return jsonResponse({
      model: "gpt-5.4",
      reasoningEffort: "high",
      planModeReasoningEffort: "medium",
    });
  };

  await listCodexModels();
  await listCodexModels();
  await listCodexCollaborationModes();
  await listCodexCollaborationModes();
  await getCodexConfigDefaults();
  await getCodexConfigDefaults();

  assert.deepEqual(calls, [
    "/api/codex/models",
    "/api/codex/collaboration-modes",
    "/api/codex/defaults",
  ]);
});

test("createCodexThread and sendCodexMessage send JSON POST payloads", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });

    if (String(input).includes("/messages")) {
      return jsonResponse({ ok: true, turnId: "turn_123" });
    }

    return jsonResponse({ threadId: "thread_123" });
  };

  const created = await createCodexThread({ cwd: "/repo", model: "o4-mini" });
  const sent = await sendCodexMessage("thread/with/slash", {
    text: "hello",
    serviceTier: "fast",
  });

  assert.equal(created.threadId, "thread_123");
  assert.equal(sent.ok, true);
  assert.equal(sent.turnId, "turn_123");

  assert.equal(calls[0].url, "/api/codex/threads");
  assert.equal(calls[0].init?.method, "POST");
  assert.equal(
    calls[1].url,
    "/api/codex/threads/thread%2Fwith%2Fslash/messages",
  );
  assert.equal(calls[1].init?.method, "POST");
  assert.deepEqual(JSON.parse(String(calls[1].init?.body ?? "{}")), {
    text: "hello",
    serviceTier: "fast",
  });
});

test("agent APIs encode thread ids and forward action payloads", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.includes("/agent-threads")) {
      return jsonResponse({ threads: [] });
    }
    if (url.includes("/agent-wait-config")) {
      return jsonResponse({
        minTimeoutMs: 500,
        maxTimeoutMs: 1_000,
        defaultTimeoutMs: 750,
      });
    }
    return jsonResponse({
      ok: true,
      action: "followup_task",
      controllerThreadId: "parent/thread",
      targetThreadId: "child/thread",
      turnId: "turn-1",
    });
  };

  assert.deepEqual(await listCodexAgentThreads("parent/thread"), []);
  assert.deepEqual(await getCodexAgentWaitConfig("parent/thread"), {
    minTimeoutMs: 500,
    maxTimeoutMs: 1_000,
    defaultTimeoutMs: 750,
  });
  const response = await sendCodexAgentAction("parent/thread", {
    action: "followup_task",
    targetThreadId: "child/thread",
    message: "Continue the task",
  });

  assert.equal(response.ok, true);
  assert.equal(
    calls[0]?.url,
    "/api/codex/threads/parent%2Fthread/agent-threads",
  );
  assert.equal(
    calls[1]?.url,
    "/api/codex/threads/parent%2Fthread/agent-wait-config",
  );
  assert.equal(
    calls[2]?.url,
    "/api/codex/threads/parent%2Fthread/agent-actions",
  );
  assert.equal(calls[2]?.init?.method, "POST");
  assert.deepEqual(JSON.parse(String(calls[2]?.init?.body ?? "{}")), {
    action: "followup_task",
    targetThreadId: "child/thread",
    message: "Continue the task",
  });
});

test("thread state and request routes encode IDs and include query", async () => {
  const calls: string[] = [];
  globalThis.fetch = async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = String(input);
    calls.push(url);

    if (url.includes("/state")) {
      return jsonResponse({
        threadId: "thread",
        activeTurnId: null,
        isGenerating: false,
        requestedTurnId: "turn_abc",
        requestedTurnStatus: null,
        statusDetails: {
          authMode: "apiKey",
          fastMode: true,
          serviceTier: "fast",
          provider: {
            id: "openai",
            url: "https://api.openai.com/v1",
            apiKeyMasked: "sk-2h****jf8a7",
          },
        },
      });
    }

    if (url.endsWith("/requests/user-input")) {
      return jsonResponse({ requests: [{ requestId: "req" }] });
    }

    if (url.endsWith("/requests/approvals")) {
      return jsonResponse({ requests: [{ requestId: "approval-1" }] });
    }

    if (url.includes("/respond")) {
      return jsonResponse({ ok: true });
    }

    if (url.includes("/interrupt")) {
      return jsonResponse({ ok: true });
    }

    return jsonResponse({});
  };

  const state = await getCodexThreadState("thread#1", "  turn_abc  ", {
    includeStatusDetails: true,
  });
  const requests = await listCodexUserInputRequests("thread#1");
  const approvalRequests = await listCodexApprovalRequests("thread#1");
  const interrupt = await interruptCodexThread("thread#1");
  const response = await respondCodexUserInputRequest("thread#1", "req/1", {
    answers: { q1: { answers: ["yes"] } },
  });
  const approvalResponse = await respondCodexApprovalRequest(
    "thread#1",
    "approval/1",
    {
      decisionId: "accept",
    },
  );

  assert.equal(state.requestedTurnId, "turn_abc");
  assert.equal(state.statusDetails?.authMode, "apiKey");
  assert.equal(state.statusDetails?.fastMode, true);
  assert.equal(state.statusDetails?.provider?.id, "openai");
  assert.deepEqual(requests, [{ requestId: "req" }]);
  assert.deepEqual(approvalRequests, [{ requestId: "approval-1" }]);
  assert.equal(interrupt.ok, true);
  assert.equal(response.ok, true);
  assert.equal(approvalResponse.ok, true);
  assert.deepEqual(calls, [
    "/api/codex/threads/thread%231/state?turnId=turn_abc&includeStatusDetails=true",
    "/api/codex/threads/thread%231/requests/user-input",
    "/api/codex/threads/thread%231/requests/approvals",
    "/api/codex/threads/thread%231/interrupt",
    "/api/codex/threads/thread%231/requests/user-input/req%2F1/respond",
    "/api/codex/threads/thread%231/requests/approvals/approval%2F1/respond",
  ]);
});

test("thread management routes request expected endpoints", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    const url = String(input);

    if (url.includes("/name")) {
      return jsonResponse({ ok: true });
    }
    if (url.includes("/side")) {
      return jsonResponse({
        thread: {
          threadId: "thread-side",
          name: "Side Thread",
          preview: "side",
          cwd: "/repo",
          agentNickname: null,
          agentRole: null,
          status: "idle",
          updatedAt: Date.now(),
        },
        parentThreadId: "thread#1",
      });
    }
    if (url.includes("/fork")) {
      return jsonResponse({
        thread: {
          threadId: "thread-forked",
          name: "Forked Thread",
          preview: "hello",
          cwd: "/repo",
          agentNickname: null,
          agentRole: null,
          status: "idle",
          updatedAt: Date.now(),
        },
      });
    }
    if (url.includes("/compact")) {
      return jsonResponse({ ok: true });
    }
    if (url.includes("/archive")) {
      return jsonResponse({ ok: true });
    }
    if (url.includes("/goal")) {
      if (init?.method === "DELETE") {
        return jsonResponse({ cleared: true });
      }
      return jsonResponse({
        goal: {
          threadId: "thread#1",
          objective: "Improve benchmark coverage",
          status: "active",
          tokenBudget: null,
          tokensUsed: 0,
          timeUsedSeconds: 0,
          createdAt: 100,
          updatedAt: 100,
        },
      });
    }
    if (url.includes("/agent-threads")) {
      return jsonResponse({
        threads: [
          {
            threadId: "thread-agent",
            name: "Agent 1",
            preview: "agent preview",
            cwd: "/repo",
            agentNickname: "agent-1",
            agentRole: "explorer",
            status: "active",
            updatedAt: Date.now(),
          },
        ],
      });
    }
    return jsonResponse({
      threads: [
        {
          threadId: "thread-main",
          name: "Main",
          preview: "main preview",
          cwd: "/repo",
          agentNickname: null,
          agentRole: null,
          status: "idle",
          updatedAt: Date.now(),
        },
      ],
    });
  };

  const renamed = await setCodexThreadName("thread#1", { name: "New Name" });
  const forked = await forkCodexThread("thread#1");
  const side = await startCodexSideThread("thread#1");
  const compacted = await compactCodexThread("thread#1");
  const archived = await archiveCodexThread("thread#1");
  const goal = await getCodexThreadGoal("thread#1");
  const setGoal = await setCodexThreadGoal("thread#1", {
    objective: "Improve benchmark coverage",
    status: "active",
  });
  const clearedGoal = await clearCodexThreadGoal("thread#1");
  const agentThreads = await listCodexAgentThreads("thread#1");
  const summaries = await getCodexThreadSummaries({
    threadIds: ["thread#1", "thread#2"],
  });

  assert.equal(renamed.ok, true);
  assert.equal(forked.thread.threadId, "thread-forked");
  assert.equal(side.thread.threadId, "thread-side");
  assert.equal(side.parentThreadId, "thread#1");
  assert.equal(compacted.ok, true);
  assert.equal(archived.ok, true);
  assert.equal(goal.goal?.objective, "Improve benchmark coverage");
  assert.equal(setGoal.goal.status, "active");
  assert.equal(clearedGoal.cleared, true);
  assert.equal(agentThreads[0]?.threadId, "thread-agent");
  assert.equal(summaries.threads[0]?.threadId, "thread-main");

  assert.equal(calls[0].url, "/api/codex/threads/thread%231/name");
  assert.equal(calls[0].init?.method, "POST");
  assert.deepEqual(JSON.parse(String(calls[0].init?.body ?? "{}")), {
    name: "New Name",
  });

  assert.equal(calls[1].url, "/api/codex/threads/thread%231/fork");
  assert.equal(calls[1].init?.method, "POST");
  assert.equal(calls[2].url, "/api/codex/threads/thread%231/side");
  assert.equal(calls[2].init?.method, "POST");
  assert.equal(calls[3].url, "/api/codex/threads/thread%231/compact");
  assert.equal(calls[3].init?.method, "POST");
  assert.equal(calls[4].url, "/api/codex/threads/thread%231/archive");
  assert.equal(calls[4].init?.method, "POST");
  assert.equal(calls[5].url, "/api/codex/threads/thread%231/goal");
  assert.equal(calls[5].url, "/api/codex/threads/thread%231/goal");
  assert.equal(calls[5].init?.method, undefined);
  assert.equal(calls[6].url, "/api/codex/threads/thread%231/goal");
  assert.equal(calls[6].init?.method, "POST");
  assert.deepEqual(JSON.parse(String(calls[6].init?.body ?? "{}")), {
    objective: "Improve benchmark coverage",
    status: "active",
  });
  assert.equal(calls[7].url, "/api/codex/threads/thread%231/goal");
  assert.equal(calls[7].init?.method, "DELETE");
  assert.equal(calls[8].url, "/api/codex/threads/thread%231/agent-threads");
  assert.equal(calls[9].url, "/api/codex/threads/summaries");
  assert.equal(calls[9].init?.method, "POST");
  assert.deepEqual(JSON.parse(String(calls[9].init?.body ?? "{}")), {
    threadIds: ["thread#1", "thread#2"],
  });
});

test("workflow routes request expected endpoints over local transport", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const summary = createWorkflowSummaryFixture();
  const detail = createWorkflowDetailFixture();

  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });

    if (url === "/api/plugins/codex-deck.workflow/routes/workflows") {
      return jsonResponse({ workflows: [summary] });
    }
    if (
      url === "/api/plugins/codex-deck.workflow/routes/workflows/daemon-status"
    ) {
      return jsonResponse({
        state: "running",
        pid: 123,
        port: 7777,
        startedAt: "2026-03-16T00:00:00.000Z",
        lastHeartbeatAt: "2026-03-16T00:00:01.000Z",
        lastRequestAt: "2026-03-16T00:00:02.000Z",
        queueDepth: 1,
        activeProjects: ["/repo"],
        activeWorkflows: [summary.workflowPath],
        daemonId: "daemon-1",
        daemonLogPath: "/repo/.codex-deck/logs/daemon.log",
      });
    }
    if (
      url ===
        "/api/plugins/codex-deck.workflow/routes/workflows/workflow-key" &&
      (init?.method ?? "GET") === "GET"
    ) {
      return jsonResponse(detail);
    }
    if (
      url ===
        "/api/plugins/codex-deck.workflow/routes/workflows/workflow-key" &&
      (init?.method ?? "GET") === "DELETE"
    ) {
      return jsonResponse({
        ok: true,
        command: "delete",
        workflowKey: summary.key,
        output: "deleted",
      });
    }
    if (
      url ===
      "/api/plugins/codex-deck.workflow/routes/workflows/by-session/session-2"
    ) {
      return jsonResponse({
        match: {
          sessionId: "session-2",
          role: "task",
          taskId: "task-1",
          workflow: summary,
        },
      });
    }
    if (
      url ===
      "/api/plugins/codex-deck.workflow/routes/workflows/by-session/session-missing"
    ) {
      return jsonResponse({ match: null });
    }
    if (
      url === "/api/plugins/codex-deck.workflow/routes/workflows/session-roles"
    ) {
      return jsonResponse({
        sessions: [
          {
            sessionId: "session-1",
            role: "scheduler",
            taskId: null,
          },
          {
            sessionId: "session-2",
            role: "task",
            taskId: "task-1",
          },
        ],
      });
    }
    if (
      url ===
      "/api/plugins/codex-deck.workflow/routes/workflows/workflow-key/log?scope=task&taskId=task-1"
    ) {
      return jsonResponse({
        key: summary.key,
        scope: "task",
        taskId: "task-1",
        path: "/repo/.codex-deck/logs/task-1.log",
        content: "task log",
        unavailableReason: null,
      });
    }
    if (url === "/api/plugins/codex-deck.workflow/routes/workflows/create") {
      return jsonResponse({
        ok: true,
        command: "create",
        workflowKey: summary.key,
        workflowPath: summary.workflowPath,
        output: summary.workflowPath,
      });
    }
    return jsonResponse({
      ok: true,
      command: "ok",
      workflowKey: summary.key,
      output: "done",
    });
  };

  const listed = await listWorkflows();
  const daemonStatus = await getWorkflowDaemonStatus();
  const loadedDetail = await getWorkflowDetail(summary.key);
  const workflowBySession = await getWorkflowBySession("session-2");
  const missingWorkflowBySession =
    await getWorkflowBySession("session-missing");
  const workflowSessionRoles = await getWorkflowSessionRoles([
    "session-1",
    "session-2",
  ]);
  const loadedLog = await getWorkflowLog(summary.key, {
    scope: "task",
    taskId: "task-1",
  });
  const created = await createWorkflow({
    title: "Workflow Title",
    request: "Ship the feature",
    projectRoot: "/repo",
  });
  const deleted = await deleteWorkflow(summary.key);
  const validated = await validateWorkflow(summary.key);
  const reconciled = await reconcileWorkflow(summary.key);
  const triggered = await triggerWorkflow(summary.key);
  const launched = await launchWorkflowTask(summary.key, "task-1");
  const preview = await previewWorkflowMerge(summary.key);
  const applied = await applyWorkflowMerge(summary.key);
  const bound = await bindWorkflowSession(summary.key, {
    sessionId: "session-2",
  });
  const control = await sendWorkflowControlMessage(summary.key, {
    type: "enqueue-trigger",
    reason: "manual",
    payload: { force: true },
  });
  const stoppedProcesses = await stopWorkflowProcesses(summary.key);
  const started = await startWorkflowDaemon();
  const stopped = await stopWorkflowDaemon();

  assert.equal(listed[0]?.key, summary.key);
  assert.equal(daemonStatus.state, "running");
  assert.equal(loadedDetail.summary.key, summary.key);
  assert.equal(workflowBySession?.role, "task");
  assert.equal(missingWorkflowBySession, null);
  assert.deepEqual(workflowSessionRoles, [
    {
      sessionId: "session-1",
      role: "scheduler",
      taskId: null,
    },
    {
      sessionId: "session-2",
      role: "task",
      taskId: "task-1",
    },
  ]);
  assert.equal(workflowBySession?.taskId, "task-1");
  assert.equal(loadedLog.taskId, "task-1");
  assert.equal(created.workflowKey, summary.key);
  assert.equal(deleted.ok, true);
  assert.equal(validated.ok, true);
  assert.equal(reconciled.ok, true);
  assert.equal(triggered.ok, true);
  assert.equal(launched.ok, true);
  assert.equal(preview.ok, true);
  assert.equal(applied.ok, true);
  assert.equal(bound.ok, true);
  assert.equal(control.ok, true);
  assert.equal(stoppedProcesses.ok, true);
  assert.equal(started.ok, true);
  assert.equal(stopped.ok, true);

  assert.deepEqual(
    calls.map(({ url, init }) => `${url}:${init?.method ?? "GET"}`),
    [
      "/api/plugins/codex-deck.workflow/routes/workflows:GET",
      "/api/plugins/codex-deck.workflow/routes/workflows/daemon-status:GET",
      "/api/plugins/codex-deck.workflow/routes/workflows/workflow-key:GET",
      "/api/plugins/codex-deck.workflow/routes/workflows/by-session/session-2:GET",
      "/api/plugins/codex-deck.workflow/routes/workflows/by-session/session-missing:GET",
      "/api/plugins/codex-deck.workflow/routes/workflows/session-roles:POST",
      "/api/plugins/codex-deck.workflow/routes/workflows/workflow-key/log?scope=task&taskId=task-1:GET",
      "/api/plugins/codex-deck.workflow/routes/workflows/create:POST",
      "/api/plugins/codex-deck.workflow/routes/workflows/workflow-key:DELETE",
      "/api/plugins/codex-deck.workflow/routes/workflows/workflow-key/validate:POST",
      "/api/plugins/codex-deck.workflow/routes/workflows/workflow-key/reconcile:POST",
      "/api/plugins/codex-deck.workflow/routes/workflows/workflow-key/trigger:POST",
      "/api/plugins/codex-deck.workflow/routes/workflows/workflow-key/launch-task:POST",
      "/api/plugins/codex-deck.workflow/routes/workflows/workflow-key/merge-preview:POST",
      "/api/plugins/codex-deck.workflow/routes/workflows/workflow-key/merge-apply:POST",
      "/api/plugins/codex-deck.workflow/routes/workflows/workflow-key/bound-session:POST",
      "/api/plugins/codex-deck.workflow/routes/workflows/workflow-key/control-message:POST",
      "/api/plugins/codex-deck.workflow/routes/workflows/workflow-key/stop-processes:POST",
      "/api/plugins/codex-deck.workflow/routes/workflows/daemon-start:POST",
      "/api/plugins/codex-deck.workflow/routes/workflows/daemon-stop:POST",
    ],
  );
  assert.deepEqual(JSON.parse(String(calls[5].init?.body ?? "{}")), {
    sessionIds: ["session-1", "session-2"],
  });
  assert.deepEqual(JSON.parse(String(calls[7].init?.body ?? "{}")), {
    title: "Workflow Title",
    request: "Ship the feature",
    projectRoot: "/repo",
  });
  assert.deepEqual(JSON.parse(String(calls[12].init?.body ?? "{}")), {
    taskId: "task-1",
  });
  assert.deepEqual(JSON.parse(String(calls[15].init?.body ?? "{}")), {
    sessionId: "session-2",
  });
  assert.deepEqual(JSON.parse(String(calls[16].init?.body ?? "{}")), {
    type: "enqueue-trigger",
    reason: "manual",
    payload: { force: true },
  });
});

test("session deletion forwards the guide cleanup choice in local and remote mode", async () => {
  const calls: string[] = [];
  const response = { sessionId: "session/one" };
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(`${String(input)}:${init?.method}`);
    return jsonResponse(response);
  };
  await deleteSession("session/one", "client-1", { deleteDiffGuide: false });
  await deleteSession("session/one", undefined, { deleteDiffGuide: true });

  const originalIsConnected = RemoteClient.prototype.isConnected;
  const originalRequestJson = RemoteClient.prototype.requestJson;
  RemoteClient.prototype.isConnected = () => true;
  RemoteClient.prototype.requestJson = async function <T>(
    path: string,
    init?: RequestInit,
  ): Promise<T> {
    calls.push(`${path}:${init?.method}`);
    return response as T;
  };
  try {
    await deleteSession("session/one", "client-1", { deleteDiffGuide: false });
    await deleteSession("session/one", undefined, { deleteDiffGuide: true });
  } finally {
    RemoteClient.prototype.isConnected = originalIsConnected;
    RemoteClient.prototype.requestJson = originalRequestJson;
  }
  assert.deepEqual(calls, [
    "/api/sessions/session%2Fone?clientId=client-1&deleteDiffGuide=false:DELETE",
    "/api/sessions/session%2Fone?deleteDiffGuide=true:DELETE",
    "/api/sessions/session%2Fone?clientId=client-1&deleteDiffGuide=false:DELETE",
    "/api/sessions/session%2Fone?deleteDiffGuide=true:DELETE",
  ]);
});

test("deleteWorkflow forwards deleteSessions query when requested", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];

  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return jsonResponse({
      ok: true,
      command: "delete",
      workflowKey: "workflow-key",
      output: "Deleted workflow.",
      deletedSessionIds: ["session-1", "session-2"],
    });
  };

  const deleted = await deleteWorkflow("workflow-key", {
    deleteSessions: true,
  });

  assert.equal(deleted.ok, true);
  assert.deepEqual(deleted.deletedSessionIds, ["session-1", "session-2"]);
  assert.deepEqual(
    calls.map(({ url, init }) => `${url}:${init?.method ?? "GET"}`),
    [
      "/api/plugins/codex-deck.workflow/routes/workflows/workflow-key?deleteSessions=true:DELETE",
    ],
  );
});

test("workflow routes delegate to remote transport when connected", async () => {
  const summary = createWorkflowSummaryFixture();
  const detail = createWorkflowDetailFixture();
  const calls: Array<{
    path: string;
    init?: RequestInit;
  }> = [];
  const originalIsConnected = RemoteClient.prototype.isConnected;
  const originalRequestJson = RemoteClient.prototype.requestJson;

  RemoteClient.prototype.isConnected = (() =>
    true) as typeof RemoteClient.prototype.isConnected;
  RemoteClient.prototype.requestJson = async function <T>(
    path: string,
    init?: RequestInit,
  ): Promise<T> {
    calls.push({ path, init });

    if (path === "/api/plugins/codex-deck.workflow/routes/workflows") {
      return { workflows: [summary] } as T;
    }
    if (
      path === "/api/plugins/codex-deck.workflow/routes/workflows/daemon-status"
    ) {
      return {
        state: "running",
        pid: null,
        port: null,
        startedAt: null,
        lastHeartbeatAt: null,
        lastRequestAt: null,
        queueDepth: 0,
        activeProjects: [],
        activeWorkflows: [],
        daemonId: null,
        daemonLogPath: null,
      } as T;
    }
    if (
      path ===
        "/api/plugins/codex-deck.workflow/routes/workflows/workflow-key" &&
      (init?.method ?? "GET") === "GET"
    ) {
      return detail as T;
    }
    if (
      path ===
        "/api/plugins/codex-deck.workflow/routes/workflows/workflow-key" &&
      (init?.method ?? "GET") === "DELETE"
    ) {
      return {
        ok: true,
        command: "delete",
        workflowKey: summary.key,
        output: "deleted",
      } as T;
    }
    if (
      path ===
      "/api/plugins/codex-deck.workflow/routes/workflows/by-session/session-2"
    ) {
      return {
        match: {
          sessionId: "session-2",
          role: "task",
          taskId: "task-1",
          workflow: summary,
        },
      } as T;
    }
    if (
      path ===
      "/api/plugins/codex-deck.workflow/routes/workflows/by-session/session-missing"
    ) {
      return {
        match: null,
      } as T;
    }
    if (
      path === "/api/plugins/codex-deck.workflow/routes/workflows/session-roles"
    ) {
      return {
        sessions: [
          {
            sessionId: "session-1",
            role: "scheduler",
            taskId: null,
          },
          {
            sessionId: "session-2",
            role: "task",
            taskId: "task-1",
          },
        ],
      } as T;
    }
    if (
      path ===
      "/api/plugins/codex-deck.workflow/routes/workflows/workflow-key/log?scope=scheduler"
    ) {
      return {
        key: summary.key,
        scope: "scheduler",
        taskId: null,
        path: "/repo/.codex-deck/logs/scheduler.log",
        content: "scheduler log",
        unavailableReason: null,
      } as T;
    }
    if (path === "/api/plugins/codex-deck.workflow/routes/workflows/create") {
      return {
        ok: true,
        command: "create",
        workflowKey: summary.key,
        workflowPath: summary.workflowPath,
        output: summary.workflowPath,
      } as T;
    }
    return {
      ok: true,
      command: "ok",
      workflowKey: summary.key,
      output: "done",
    } as T;
  } as typeof RemoteClient.prototype.requestJson;

  try {
    const listed = await listWorkflows();
    const daemonStatus = await getWorkflowDaemonStatus();
    const loadedDetail = await getWorkflowDetail(summary.key);
    const workflowBySession = await getWorkflowBySession("session-2");
    const missingWorkflowBySession =
      await getWorkflowBySession("session-missing");
    const workflowSessionRoles = await getWorkflowSessionRoles([
      "session-1",
      "session-2",
    ]);
    const loadedLog = await getWorkflowLog(summary.key, {
      scope: "scheduler",
    });
    const created = await createWorkflow({
      title: "Workflow Title",
      request: "Ship the feature",
      projectRoot: "/repo",
    });
    const deleted = await deleteWorkflow(summary.key);
    const launched = await launchWorkflowTask(summary.key, "task-1");
    const bound = await bindWorkflowSession(summary.key, {
      sessionId: "session-2",
    });
    const control = await sendWorkflowControlMessage(summary.key, {
      type: "enqueue-trigger",
      reason: "manual",
      payload: { force: true },
    });
    const stoppedProcesses = await stopWorkflowProcesses(summary.key);
    const started = await startWorkflowDaemon();
    const stopped = await stopWorkflowDaemon();

    assert.equal(listed[0]?.key, summary.key);
    assert.equal(daemonStatus.state, "running");
    assert.equal(loadedDetail.summary.key, summary.key);
    assert.equal(workflowBySession?.role, "task");
    assert.equal(missingWorkflowBySession, null);
    assert.deepEqual(workflowSessionRoles, [
      {
        sessionId: "session-1",
        role: "scheduler",
        taskId: null,
      },
      {
        sessionId: "session-2",
        role: "task",
        taskId: "task-1",
      },
    ]);
    assert.equal(loadedLog.scope, "scheduler");
    assert.equal(created.workflowKey, summary.key);
    assert.equal(deleted.ok, true);
    assert.equal(launched.ok, true);
    assert.equal(bound.ok, true);
    assert.equal(control.ok, true);
    assert.equal(stoppedProcesses.ok, true);
    assert.equal(started.ok, true);
    assert.equal(stopped.ok, true);

    assert.deepEqual(
      calls.map(({ path, init }) => `${path}:${init?.method ?? "GET"}`),
      [
        "/api/plugins/codex-deck.workflow/routes/workflows:GET",
        "/api/plugins/codex-deck.workflow/routes/workflows/daemon-status:GET",
        "/api/plugins/codex-deck.workflow/routes/workflows/workflow-key:GET",
        "/api/plugins/codex-deck.workflow/routes/workflows/by-session/session-2:GET",
        "/api/plugins/codex-deck.workflow/routes/workflows/by-session/session-missing:GET",
        "/api/plugins/codex-deck.workflow/routes/workflows/session-roles:POST",
        "/api/plugins/codex-deck.workflow/routes/workflows/workflow-key/log?scope=scheduler:GET",
        "/api/plugins/codex-deck.workflow/routes/workflows/create:POST",
        "/api/plugins/codex-deck.workflow/routes/workflows/workflow-key:DELETE",
        "/api/plugins/codex-deck.workflow/routes/workflows/workflow-key/launch-task:POST",
        "/api/plugins/codex-deck.workflow/routes/workflows/workflow-key/bound-session:POST",
        "/api/plugins/codex-deck.workflow/routes/workflows/workflow-key/control-message:POST",
        "/api/plugins/codex-deck.workflow/routes/workflows/workflow-key/stop-processes:POST",
        "/api/plugins/codex-deck.workflow/routes/workflows/daemon-start:POST",
        "/api/plugins/codex-deck.workflow/routes/workflows/daemon-stop:POST",
      ],
    );
    assert.deepEqual(JSON.parse(String(calls[5].init?.body ?? "{}")), {
      sessionIds: ["session-1", "session-2"],
    });
    assert.deepEqual(JSON.parse(String(calls[7].init?.body ?? "{}")), {
      title: "Workflow Title",
      request: "Ship the feature",
      projectRoot: "/repo",
    });
    assert.deepEqual(JSON.parse(String(calls[9].init?.body ?? "{}")), {
      taskId: "task-1",
    });
    assert.deepEqual(JSON.parse(String(calls[10].init?.body ?? "{}")), {
      sessionId: "session-2",
    });
    assert.deepEqual(JSON.parse(String(calls[11].init?.body ?? "{}")), {
      type: "enqueue-trigger",
      reason: "manual",
      payload: { force: true },
    });
  } finally {
    RemoteClient.prototype.isConnected = originalIsConnected;
    RemoteClient.prototype.requestJson = originalRequestJson;
  }
});

test("conversation and session routes request expected endpoints", async () => {
  const calls: string[] = [];
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(`${String(input)}:${init?.method ?? "GET"}`);

    if (String(input).includes("/context")) {
      return jsonResponse({
        sessionId: "s",
        contextLeftPercent: 88,
        usedTokens: null,
        modelContextWindow: 200000,
        tokenUsage: {
          totalTokens: 12345,
          inputTokens: 8000,
          outputTokens: 4345,
        },
      });
    }

    if (String(input).includes("/exists")) {
      return jsonResponse({
        sessionId: "s",
        exists: true,
      });
    }

    if (
      String(input).includes("/api/sessions/abc?clientId=client-1") &&
      init?.method === "DELETE"
    ) {
      return jsonResponse({
        sessionId: "s",
        removedSessionFilePaths: [],
        removedHistoryEntries: 0,
        removedSessionIndexEntries: 0,
        sqlite: {
          dbPath: null,
          logsDbPath: null,
          threadsDeleted: 0,
          logsDeleted: 0,
          skippedReason: "state db not found",
          warnings: [],
        },
      });
    }

    if (String(input).includes("/fix-dangling")) {
      return jsonResponse({ sessionId: "s", danglingTurnIds: [] });
    }

    if (String(input).includes("/diff")) {
      return jsonResponse({
        sessionId: "s",
        mode: "unstaged",
        projectPath: "/repo",
        turnId: null,
        files: [],
        unavailableReason: null,
      });
    }

    if (String(input).includes("/file-tree")) {
      return jsonResponse({
        sessionId: "s",
        projectPath: "/repo",
        files: ["src/app.ts"],
        unavailableReason: null,
      });
    }

    if (String(input).includes("/file-content")) {
      return jsonResponse({
        sessionId: "s",
        projectPath: "/repo",
        path: "src/app.ts",
        content: "export {};",
        page: 1,
        totalPages: 1,
        paginationMode: "lines",
        lineStart: 1,
        lineEnd: 1,
        isBinary: false,
        unavailableReason: null,
      });
    }

    if (String(input).includes("/file-search")) {
      return jsonResponse({
        sessionId: "s",
        projectPath: "/repo",
        query: "app",
        files: ["src/app.ts"],
        unavailableReason: null,
      });
    }

    if (String(input).includes("/sessions/search")) {
      return jsonResponse({
        query: "deep text",
        command: "rg",
        sessionIds: ["abc"],
      });
    }

    if (String(input).includes("/terminal-runs/")) {
      if (String(input).includes("/terminal-runs/clean")) {
        return jsonResponse({ ok: true });
      }
      return jsonResponse({
        sessionId: "s",
        processId: "1000",
        command: "bash -lc tail -f app.log",
        isRunning: true,
        output: "streaming...\n",
        unavailableReason: null,
      });
    }

    if (String(input).includes("/terminal-runs")) {
      return jsonResponse({
        sessionId: "s",
        runs: [
          {
            processId: "1000",
            callId: "call_bg_1",
            command: "bash -lc tail -f app.log",
            isRunning: true,
            startedAt: null,
            endedAt: null,
            latestActivityAt: null,
          },
        ],
        unavailableReason: null,
      });
    }

    return jsonResponse([{ type: "user" }]);
  };

  const context = await getSessionContext("abc");
  const exists = await getSessionExists("abc");
  const deleted = await deleteSession("abc", "client-1");
  const fixed = await fixDanglingSession("abc");
  const conversation = await getConversation("abc");
  await editConversationMessage("abc", "item:message-1", "Before", "After");
  const diff = await getSessionDiff("abc", "unstaged");
  const tree = await getSessionFileTree("abc");
  const search = await searchSessionFiles("abc", "app", 10);
  const deepSearch = await searchSessionContent("deep text");
  const content = await getSessionFileContent("abc", "src/app.ts");
  const terminalRuns = await getSessionTerminalRuns("abc");
  const cleaned = await cleanSessionBackgroundTerminalRuns("abc");
  const terminalOutput = await getSessionTerminalRunOutput("abc", "1000");

  assert.equal(context.contextLeftPercent, 88);
  assert.equal(exists.exists, true);
  assert.equal(deleted.sessionId, "s");
  assert.equal((fixed as { sessionId?: string }).sessionId, "s");
  assert.deepEqual(conversation, [{ type: "user" }]);
  assert.equal(diff.mode, "unstaged");
  assert.deepEqual(tree.files, ["src/app.ts"]);
  assert.deepEqual(search.files, ["src/app.ts"]);
  assert.deepEqual(deepSearch.sessionIds, ["abc"]);
  assert.equal(content.path, "src/app.ts");
  assert.equal(terminalRuns.runs[0]?.processId, "1000");
  assert.equal(cleaned.ok, true);
  assert.equal(terminalOutput.processId, "1000");
  assert.deepEqual(calls, [
    "/api/sessions/abc/context:GET",
    "/api/sessions/abc/exists:GET",
    "/api/sessions/abc?clientId=client-1:DELETE",
    "/api/sessions/abc/fix-dangling:POST",
    "/api/conversation/abc:GET",
    "/api/conversation/abc/messages/item%3Amessage-1:PATCH",
    "/api/sessions/abc/diff?mode=unstaged:GET",
    "/api/sessions/abc/file-tree:GET",
    "/api/sessions/abc/file-search?query=app&limit=10:GET",
    "/api/sessions/search?query=deep+text:GET",
    "/api/sessions/abc/file-content?path=src%2Fapp.ts&page=1:GET",
    "/api/sessions/abc/terminal-runs:GET",
    "/api/sessions/abc/terminal-runs/clean:POST",
    "/api/sessions/abc/terminal-runs/1000:GET",
  ]);
});

test("workflow project routes request expected endpoints", async () => {
  const calls: string[] = [];
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(`${String(input)}:${init?.method ?? "GET"}`);

    if (String(input).includes("/skills/config")) {
      return jsonResponse({
        sessionId: "workflow-key",
        path: "/repo/.codex/skills/openai-docs/SKILL.md",
        enabled: false,
        effectiveEnabled: false,
      });
    }

    if (String(input).includes("/skills")) {
      return jsonResponse({
        sessionId: "workflow-key",
        projectPath: "/repo",
        cwd: "/repo",
        skills: [],
        errors: [],
        unavailableReason: null,
      });
    }

    if (String(input).includes("/file-content")) {
      return jsonResponse({
        sessionId: "workflow-key",
        projectPath: "/repo",
        path: "src/app.ts",
        content: "export const x = 1;\n",
        page: 1,
        totalPages: 1,
        paginationMode: "lines",
        lineStart: 1,
        lineEnd: 1,
        isBinary: false,
        unavailableReason: null,
      });
    }

    if (String(input).includes("/file-tree/nodes")) {
      return jsonResponse({
        sessionId: "workflow-key",
        projectPath: "/repo",
        dir: "",
        nodes: [],
        nextCursor: null,
        unavailableReason: null,
      });
    }

    if (String(input).includes("/diff")) {
      return jsonResponse({
        sessionId: "workflow-key",
        mode: "unstaged",
        projectPath: "/repo",
        turnId: null,
        files: [],
        unavailableReason: null,
      });
    }

    return jsonResponse({ ok: true });
  };

  const diff = await getWorkflowProjectDiff("workflow-key", "unstaged");
  const tree = await getWorkflowProjectFileTreeNodes("workflow-key");
  const content = await getWorkflowProjectFileContent(
    "workflow-key",
    "src/app.ts",
  );
  const skills = await getWorkflowProjectSkills("workflow-key");
  const configured = await setWorkflowProjectSkillEnabled("workflow-key", {
    path: "/repo/.codex/skills/openai-docs/SKILL.md",
    enabled: false,
  });

  assert.equal(diff.mode, "unstaged");
  assert.equal(tree.projectPath, "/repo");
  assert.equal(content.path, "src/app.ts");
  assert.equal(skills.skills.length, 0);
  assert.equal(configured.effectiveEnabled, false);
  assert.deepEqual(calls, [
    "/api/workflow-project/workflow-key/diff?mode=unstaged:GET",
    "/api/workflow-project/workflow-key/file-tree/nodes?dir=&cursor=0&limit=500:GET",
    "/api/workflow-project/workflow-key/file-content?path=src%2Fapp.ts&page=1:GET",
    "/api/workflow-project/workflow-key/skills:GET",
    "/api/workflow-project/workflow-key/skills/config:POST",
  ]);
});

test("subscribeConversationStream emits an initial remote snapshot before later deltas", async () => {
  const timerController = new ManualTimerController();
  const restoreTimers = timerController.install();
  const restoreRemoteClient = mockRemoteConversationRequests([
    {
      messages: [
        {
          type: "user",
          uuid: "msg-1",
          timestamp: "2026-03-16T00:00:00.000Z",
        } as ConversationMessage,
      ],
      nextOffset: 10,
      done: true,
    },
    {
      messages: [],
      nextOffset: 10,
      done: true,
    },
    {
      messages: [
        {
          type: "assistant",
          uuid: "msg-2",
          timestamp: "2026-03-16T00:00:01.000Z",
        } as ConversationMessage,
      ],
      nextOffset: 20,
      done: true,
    },
  ]);

  const messageBatches: ConversationMessage[][] = [];
  let heartbeatCount = 0;

  try {
    const unsubscribe = subscribeConversationStream("remote-session", {
      onMessages: (messages) => {
        messageBatches.push(messages);
      },
      onHeartbeat: () => {
        heartbeatCount += 1;
      },
    });

    await flushAsyncWork();
    assert.deepEqual(
      messageBatches.map((batch) => batch.map(getMessageIdentifier)),
      [["msg-1"]],
    );
    assert.equal(heartbeatCount, 1);

    await timerController.runNext();
    assert.deepEqual(
      messageBatches.map((batch) => batch.map(getMessageIdentifier)),
      [["msg-1"]],
    );
    assert.equal(heartbeatCount, 2);

    await timerController.runNext();
    assert.deepEqual(
      messageBatches.map((batch) => batch.map(getMessageIdentifier)),
      [["msg-1"], ["msg-2"]],
    );
    assert.equal(heartbeatCount, 3);

    unsubscribe();
  } finally {
    restoreRemoteClient();
    restoreTimers();
  }
});

test("subscribeSessionsStream maps local SSE events including skillsChanged", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const restoreEventSource = installMockEventSource();

  const sessionsPayloads: string[][] = [];
  const updatesPayloads: string[][] = [];
  const removedPayloads: string[][] = [];
  const skillsPayloads: string[] = [];

  try {
    const unsubscribe = subscribeSessionsStream({
      onSessions: (sessions) => {
        sessionsPayloads.push(sessions.map((session) => session.id));
      },
      onSessionsUpdate: (sessions) => {
        updatesPayloads.push(sessions.map((session) => session.id));
      },
      onSessionsRemoved: (sessionIds) => {
        removedPayloads.push(sessionIds);
      },
      onSkillsChanged: ({ sessionId }) => {
        skillsPayloads.push(sessionId);
      },
    });

    const eventSource = MockEventSource.instances[0];
    assert.ok(eventSource);
    assert.equal(eventSource.url, "/api/sessions/stream?pluginsSince=");

    eventSource.emit("sessions", [{ id: "session-a" }]);
    eventSource.emit("sessionsUpdate", [{ id: "session-b" }]);
    eventSource.emit("sessionsRemoved", { sessionIds: ["session-c"] });
    eventSource.emit("skillsChanged", { sessionId: "session-d" });

    assert.deepEqual(sessionsPayloads, [["session-a"]]);
    assert.deepEqual(updatesPayloads, [["session-b"]]);
    assert.deepEqual(removedPayloads, [["session-c"]]);
    assert.deepEqual(skillsPayloads, ["session-d"]);

    unsubscribe();
    // The stream closes after a short grace for a returning subscriber.
    t.mock.timers.tick(1_000);
    assert.equal(eventSource.closed, true);
  } finally {
    restoreEventSource();
  }
});

test("subscribeSessionsStream applies remote delta payloads", async () => {
  const timerController = new ManualTimerController();
  const restoreTimers = timerController.install();
  const restoreRemoteClient = mockRemoteSessionsDeltaRequests([
    {
      version: 2,
      isFullSnapshot: true,
      sessions: [
        {
          id: "session-a",
          display: "A",
          timestamp: 1,
          project: "/repo",
          projectName: "repo",
        },
      ],
      updates: [],
      removedSessionIds: [],
      skillsChangedSessionIds: [],
    },
    {
      version: 3,
      isFullSnapshot: false,
      sessions: [],
      updates: [
        {
          id: "session-b",
          display: "B",
          timestamp: 2,
          project: "/repo",
          projectName: "repo",
        },
      ],
      removedSessionIds: ["session-c"],
      skillsChangedSessionIds: ["session-d"],
    },
  ]);

  const sessionsPayloads: string[][] = [];
  const updatesPayloads: string[][] = [];
  const removedPayloads: string[][] = [];
  const skillsPayloads: string[] = [];

  try {
    const unsubscribe = subscribeSessionsStream({
      onSessions: (sessions) => {
        sessionsPayloads.push(sessions.map((session) => session.id));
      },
      onSessionsUpdate: (sessions) => {
        updatesPayloads.push(sessions.map((session) => session.id));
      },
      onSessionsRemoved: (sessionIds) => {
        removedPayloads.push(sessionIds);
      },
      onSkillsChanged: ({ sessionId }) => {
        skillsPayloads.push(sessionId);
      },
    });

    await flushAsyncWork();
    assert.deepEqual(sessionsPayloads, [["session-a"]]);
    assert.deepEqual(updatesPayloads, []);
    assert.deepEqual(removedPayloads, []);
    assert.deepEqual(skillsPayloads, []);

    await timerController.runNext();
    assert.deepEqual(updatesPayloads, [["session-b"]]);
    assert.deepEqual(removedPayloads, [["session-c"]]);
    assert.deepEqual(skillsPayloads, ["session-d"]);

    unsubscribe();
  } finally {
    restoreRemoteClient();
    restoreTimers();
  }
});

test("remote session deltas deliver app-server events to matching conversations", async () => {
  const timerController = new ManualTimerController();
  const restoreTimers = timerController.install();
  const fullSnapshotEvent: CodexAppServerEvent = {
    type: "subagent_activity",
    threadId: "remote-session",
    turnId: "turn-1",
    itemId: "activity-1",
    agentThreadId: "remote-child",
    agentPath: "/root/remote-child",
    kind: "started",
  };
  const incrementalEvent: CodexAppServerEvent = {
    type: "thread_status",
    threadId: "remote-session",
    status: "active",
    turnId: "turn-1",
  };
  const questionEvent: CodexAppServerEvent = {
    type: "user_input_requests_changed",
    threadId: "remote-session",
    requestId: "question-1",
    pending: true,
  };
  const answerEvent: CodexAppServerEvent = { ...questionEvent, pending: false };
  const restoreRemoteClient = mockRemoteSessionsDeltaRequests(
    [
      {
        version: 2,
        isFullSnapshot: true,
        sessions: [],
        updates: [],
        removedSessionIds: [],
        skillsChangedSessionIds: [],
        codexAppServerEvents: [fullSnapshotEvent, questionEvent],
      },
      {
        version: 3,
        isFullSnapshot: false,
        sessions: [],
        updates: [],
        removedSessionIds: [],
        skillsChangedSessionIds: [],
        codexAppServerEvents: [
          fullSnapshotEvent,
          questionEvent,
          incrementalEvent,
          answerEvent,
        ],
      },
    ],
    true,
  );
  const received: CodexAppServerEvent[] = [];

  try {
    const unsubscribeConversation = subscribeConversationStream(
      "remote-session",
      { onMessages: () => {} },
      {
        initialOffset: 1,
        onCodexAppServerEvent: (event) => received.push(event),
      },
    );
    const unsubscribeSessions = subscribeSessionsStream({
      onSessions: () => {},
      onSessionsUpdate: () => {},
      onSessionsRemoved: () => {},
    });

    await flushAsyncWork();
    assert.deepEqual(received, [fullSnapshotEvent, questionEvent]);

    await timerController.runNext();
    await timerController.runNext();
    assert.deepEqual(received, [
      fullSnapshotEvent,
      questionEvent,
      incrementalEvent,
      answerEvent,
    ]);

    unsubscribeSessions();
    unsubscribeConversation();
  } finally {
    restoreRemoteClient();
    restoreTimers();
  }
});

test("subscribeWorkflowsStream maps local SSE workflow updates and removals", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const restoreEventSource = installMockEventSource();
  const snapshots: string[][] = [];

  try {
    const workflowA = createWorkflowSummaryFixture();
    const workflowB = {
      ...createWorkflowSummaryFixture(),
      key: "workflow-b",
      workflowPath: "/repo/.codex-deck/workflow-b.json",
      id: "workflow-b",
      title: "Workflow B",
      schedulerRunning: false,
      updatedAt: "2026-03-15T00:00:00.000Z",
    };

    const unsubscribe = subscribeWorkflowsStream({
      onWorkflows: (workflows) => {
        snapshots.push(workflows.map((workflow) => workflow.key));
      },
    });

    const eventSource = MockEventSource.instances[0];
    assert.ok(eventSource);
    assert.equal(eventSource.url, "/api/sessions/stream?pluginsSince=");

    eventSource.emit("workflows", [workflowB]);
    eventSource.emit("workflowsUpdate", [workflowA]);
    eventSource.emit("workflowsRemoved", { workflowKeys: ["workflow-b"] });

    assert.deepEqual(snapshots, [
      ["workflow-b"],
      ["workflow-key", "workflow-b"],
      ["workflow-key"],
    ]);

    unsubscribe();
    // The stream closes after a short grace for a returning subscriber.
    t.mock.timers.tick(1_000);
    assert.equal(eventSource.closed, true);
  } finally {
    restoreEventSource();
  }
});

test("subscribeWorkflowsStream ignores duplicate local SSE payloads", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const restoreEventSource = installMockEventSource();
  const snapshots: string[][] = [];

  try {
    const workflow = createWorkflowSummaryFixture();

    const unsubscribe = subscribeWorkflowsStream({
      onWorkflows: (workflows) => {
        snapshots.push(workflows.map((item) => item.key));
      },
    });

    const eventSource = MockEventSource.instances.find(
      (instance) => instance.url === "/api/sessions/stream?pluginsSince=",
    );
    assert.ok(eventSource);

    eventSource.emit("workflows", [workflow]);
    eventSource.emit("workflows", [workflow]);
    eventSource.emit("workflowsUpdate", [workflow]);

    assert.deepEqual(snapshots, [["workflow-key"]]);

    unsubscribe();
    // The stream closes after a short grace for a returning subscriber.
    t.mock.timers.tick(1_000);
  } finally {
    restoreEventSource();
  }
});

test("local workflow list updates wake the selected workflow detail subscription immediately", async () => {
  const timerController = new ManualTimerController();
  const restoreTimers = timerController.install();
  const restoreEventSource = installMockEventSource();
  const initialDetail = createWorkflowDetailFixture();
  const updatedSummary = {
    ...createWorkflowSummaryFixture(),
    updatedAt: "2026-03-16T00:05:00.000Z",
    schedulerRunning: false,
    schedulerLastSessionId: "session-9",
    schedulerThreadId: "thread-9",
    schedulerLastTurnStatus: "completed",
  };
  const updatedDetail = {
    ...initialDetail,
    summary: updatedSummary,
    scheduler: {
      ...initialDetail.scheduler,
      running: false,
      lastSessionId: "session-9",
      threadId: "thread-9",
      lastTurnStatus: "completed",
    },
  } satisfies WorkflowDetailResponse;
  const detailResponses = [initialDetail, updatedDetail];
  let detailRequestIndex = 0;

  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (
      url ===
        "/api/plugins/codex-deck.workflow/routes/workflows/workflow-key" &&
      (init?.method ?? "GET") === "GET"
    ) {
      const response =
        detailResponses[
          Math.min(detailRequestIndex, detailResponses.length - 1)
        ] ?? updatedDetail;
      detailRequestIndex += 1;
      return jsonResponse(response);
    }
    throw new Error(`Unexpected local workflow request: ${url}`);
  };

  const sessionIds: Array<string | null> = [];

  try {
    const unsubscribeDetail = subscribeWorkflowDetailStream("workflow-key", {
      onWorkflowDetail: (detail) => {
        sessionIds.push(detail.scheduler.lastSessionId);
      },
    });
    const unsubscribeWorkflows = subscribeWorkflowsStream({
      onWorkflows: () => {},
    });

    await flushAsyncWork();
    assert.deepEqual(sessionIds, ["session-1"]);
    assert.equal(timerController.minPendingDelay(), 3000);

    const eventSource = MockEventSource.instances.find(
      (instance) => instance.url === "/api/sessions/stream?pluginsSince=",
    );
    assert.ok(eventSource);
    eventSource.emit("workflowsUpdate", [updatedSummary]);

    await flushAsyncWork();
    assert.deepEqual(sessionIds, ["session-1", "session-9"]);

    unsubscribeWorkflows();
    unsubscribeDetail();
  } finally {
    restoreEventSource();
    restoreTimers();
  }
});

test("assistant controls, file lookups and Stop stay on their destination while the main composer uses another home", async () => {
  const active = getActiveCodexHomeId();
  const originalFetch = globalThis.fetch;
  const paths: string[] = [];
  setActiveCodexHomeId("background");
  globalThis.fetch = async (input) => {
    const url = new URL(String(input), "http://codex-deck.test");
    paths.push(url.pathname + url.search);
    return jsonResponse({
      models: [{ id: url.searchParams.get("codexHome") }],
    });
  };
  try {
    assert.deepEqual(await listCodexModels(), [{ id: "background" }]);
    assert.deepEqual(await listCodexModels("main"), [{ id: "main" }]);
    assert.deepEqual(await listCodexModels(), [{ id: "background" }]);
    await listCodexCollaborationModes("main");
    await getCodexConfigDefaults("main");
    await fetchCodexModels("/repo", "main");
    await previewCodexPermissions("main", "/repo");
    await getCodexPermissions("thread", { homeId: "main", resume: false });
    await setCodexPermissions("thread", { profileId: ":read-only" }, "main");
    await getSessionSkills("thread", "main");
    await searchSessionFiles("thread", "file", 40, "main");
    await getSessionContext("thread", "main");
    await interruptCodexThread("thread", "main");
    await listCodexApprovalRequests("thread", "main");
    await respondCodexApprovalRequest(
      "thread",
      "approval",
      { decisionId: "accept" },
      "main",
    );
    await listCodexUserInputRequests("thread", "main");
    await respondCodexUserInputRequest(
      "thread",
      "request",
      { answers: { q: { answers: ["yes"] } } },
      "main",
    );
    await editConversationMessage(
      "thread",
      "message",
      "before",
      "after",
      "main",
    );
    await sendCodexMessage(
      "thread",
      { text: "question", steerActiveTurn: true },
      "main",
    );
    await addCodexThreadQueueMessage(
      "thread",
      [{ type: "text", text: "queued" }],
      "id",
      "main",
    );
    assert.deepEqual(paths, [
      "/api/codex/models?codexHome=background",
      "/api/codex/models?codexHome=main",
      "/api/codex/collaboration-modes?codexHome=main",
      "/api/codex/defaults?codexHome=main",
      "/api/codex/models/fetch?codexHome=main",
      "/api/codex/permissions?cwd=%2Frepo&codexHome=main",
      "/api/codex/threads/thread/permissions?resume=0&codexHome=main",
      "/api/codex/threads/thread/permissions?codexHome=main",
      "/api/sessions/thread/skills?codexHome=main",
      "/api/sessions/thread/file-search?query=file&limit=40&codexHome=main",
      "/api/sessions/thread/context?codexHome=main",
      "/api/codex/threads/thread/interrupt?codexHome=main",
      "/api/codex/threads/thread/requests/approvals?codexHome=main",
      "/api/codex/threads/thread/requests/approvals/approval/respond?codexHome=main",
      "/api/codex/threads/thread/requests/user-input?codexHome=main",
      "/api/codex/threads/thread/requests/user-input/request/respond?codexHome=main",
      "/api/conversation/thread/messages/message?codexHome=main",
      "/api/codex/threads/thread/messages?codexHome=main",
      "/api/codex/threads/thread/queue?codexHome=main",
    ]);
  } finally {
    globalThis.fetch = originalFetch;
    setActiveCodexHomeId(active);
  }
});

test("copying answers and loading images or widgets follow the embedded conversation's home", async () => {
  const active = getActiveCodexHomeId();
  const originalFetch = globalThis.fetch;
  const paths: string[] = [];
  setActiveCodexHomeId("background");
  globalThis.fetch = async (input) => {
    paths.push(String(input));
    return jsonResponse({});
  };
  try {
    const app = { threadId: "thread", callId: "call" };
    await getConversation("thread", "work");
    await getGeneratedImage("thread", "img", "main");
    await getSessionFileContent(
      "thread",
      "/tmp/a #1.png",
      1,
      undefined,
      "work",
    );
    await readCodexMcpAppResource(app, "work");
    await callCodexMcpAppTool(
      { ...app, tool: "details", arguments: {} },
      "work",
    );
    await getConversation("other");
    assert.deepEqual(paths, [
      "/api/conversation/thread?codexHome=work",
      "/api/sessions/thread/generated-image/img?codexHome=main",
      "/api/sessions/thread/file-content?linkedPath=%2Ftmp%2Fa+%231.png&page=1&codexHome=work",
      "/api/codex/mcp-apps/resource?codexHome=work",
      "/api/codex/mcp-apps/tool-call?codexHome=work",
      "/api/conversation/other?codexHome=background",
    ]);
  } finally {
    globalThis.fetch = originalFetch;
    setActiveCodexHomeId(active);
  }
});

test("embedded conversation loads, streams and reloads the requested home independently of the page", async () => {
  const restore = installMockEventSource();
  const originalFetch = globalThis.fetch;
  const active = getActiveCodexHomeId();
  const paths: string[] = [];
  setActiveCodexHomeId("work");
  globalThis.fetch = async (input) => {
    paths.push(String(input));
    return jsonResponse({
      messages: [],
      historyStartSequence: 0,
      nextOffset: 1,
      done: true,
      totalMessages: 0,
      fileId: "f",
    });
  };
  const stop = subscribeConversationStream(
    "a/b",
    { onMessages: () => {} },
    { homeId: "main" },
  );
  try {
    await flushAsyncWork();
    setActiveCodexHomeId("extra");
    MockEventSource.instances[0]!.emit("reset", {});
    await flushAsyncWork();
    assert.equal(paths.length, 2);
    assert.equal(MockEventSource.instances.length, 2);
    for (const path of [
      ...paths,
      ...MockEventSource.instances.map((source) => source.url),
    ]) {
      const url = new URL(path, "http://codex-deck.test");
      assert.deepEqual(url.searchParams.getAll("codexHome"), ["main"]);
      assert.match(
        url.pathname,
        /^\/api\/conversation\/a%2Fb\/(messages|stream)$/,
      );
    }
  } finally {
    stop();
    globalThis.fetch = originalFetch;
    setActiveCodexHomeId(active);
    restore();
  }
});

test("subscribeConversationStream bootstraps local windows and reloads them after a reset", async () => {
  const restoreEventSource = installMockEventSource();
  const originalFetch = globalThis.fetch;
  let requestCount = 0;
  let resetCount = 0;
  let heartbeatCount = 0;
  const batches: Array<{ texts: string[]; phase?: string; done?: boolean }> =
    [];
  globalThis.fetch = async () => {
    const text = `${responseItemMessageLine("user", requestCount++ === 0 ? "Original message" : "Edited message")}\n`;
    return jsonResponse({
      messages: [
        {
          type: "user",
          sequence: 1,
          messageNumber: 1,
          revision: 1,
          message: {
            role: "user",
            content: requestCount === 1 ? "Original message" : "Edited message",
          },
        },
      ],
      historyStartSequence: 0,
      nextOffset: 1,
      done: true,
      totalMessages: 1,
      fileId: `file-${requestCount}`,
    });
  };
  const unsubscribe = subscribeConversationStream("local-session", {
    onMessages: (messages, batch) =>
      batches.push({
        texts: messages.map(getMessageIdentifier),
        phase: batch?.phase,
        done: batch?.done,
      }),
    onReset: () => {
      resetCount += 1;
    },
    onHeartbeat: () => {
      heartbeatCount += 1;
    },
  });
  try {
    await flushAsyncWork();
    const stream = MockEventSource.instances[0]!;
    assert.ok(stream.url.includes("fileId=file-1"));
    stream.emit("heartbeat", {});
    stream.emit("reset", {});
    await flushAsyncWork();
    assert.deepEqual(batches, [
      { texts: ["Original message"], phase: "bootstrap", done: true },
      { texts: ["Edited message"], phase: "bootstrap", done: true },
    ]);
    assert.equal(resetCount, 1);
    assert.equal(heartbeatCount, 1);
    assert.equal(stream.closed, true);
  } finally {
    unsubscribe();
    globalThis.fetch = originalFetch;
    restoreEventSource();
  }
});

test("subscribeConversationStream tags local SSE batches as incremental after window bootstrap", async () => {
  const restoreEventSource = installMockEventSource();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    jsonResponse({
      messages: [],
      historyStartSequence: 0,
      nextOffset: 0,
      done: true,
      totalMessages: 0,
      fileId: "file-1",
    });
  const batches: Array<{
    uuids: string[];
    phase?: string;
    done?: boolean;
    nextOffset?: number;
  }> = [];
  const unsubscribe = subscribeConversationStream("local-session", {
    onMessages: (messages, batch) =>
      batches.push({
        uuids: messages.map((message) => message.uuid ?? ""),
        phase: batch?.phase,
        done: batch?.done,
        nextOffset: batch?.nextOffset,
      }),
  });
  try {
    await flushAsyncWork();
    const stream = MockEventSource.instances[0]!;
    stream.emit("messages", {
      messages: [{ type: "user", uuid: "local-msg-1" }],
      nextOffset: 10,
      done: false,
    });
    stream.emit("messages", {
      messages: [{ type: "assistant", uuid: "local-msg-2" }],
      nextOffset: 20,
      done: true,
    });
    assert.deepEqual(batches, [
      { uuids: [], phase: "bootstrap", done: true, nextOffset: 0 },
      {
        uuids: ["local-msg-1"],
        phase: "incremental",
        done: false,
        nextOffset: 10,
      },
      {
        uuids: ["local-msg-2"],
        phase: "incremental",
        done: true,
        nextOffset: 20,
      },
    ]);
  } finally {
    unsubscribe();
    globalThis.fetch = originalFetch;
    restoreEventSource();
  }
});

test("subscribeConversationStream tags bootstrap and incremental batches", async () => {
  const timerController = new ManualTimerController();
  const restoreTimers = timerController.install();
  const restoreRemoteClient = mockRemoteConversationRequests([
    {
      messages: [
        {
          type: "user",
          uuid: "msg-1",
          timestamp: "2026-03-16T00:00:00.000Z",
        } as ConversationMessage,
      ],
      nextOffset: 10,
      done: false,
    },
    {
      messages: [
        {
          type: "assistant",
          uuid: "msg-2",
          timestamp: "2026-03-16T00:00:01.000Z",
        } as ConversationMessage,
      ],
      nextOffset: 20,
      done: true,
    },
    {
      messages: [
        {
          type: "assistant",
          uuid: "msg-3",
          timestamp: "2026-03-16T00:00:02.000Z",
        } as ConversationMessage,
      ],
      nextOffset: 30,
      done: true,
    },
  ]);

  const phases: string[] = [];

  try {
    const unsubscribe = subscribeConversationStream("remote-session", {
      onMessages: (_messages, batch) => {
        phases.push(batch?.phase ?? "missing");
      },
    });

    await flushAsyncWork();
    await timerController.runNext();

    assert.deepEqual(phases, ["bootstrap", "incremental"]);

    unsubscribe();
  } finally {
    restoreRemoteClient();
    restoreTimers();
  }
});

test("an embedded remote reader keeps the same home for bootstrap, backfill and live polling", async () => {
  const timers = new ManualTimerController();
  const restoreTimers = timers.install();
  const paths: string[] = [];
  const restoreRemote = mockRemoteConversationRequests(
    [
      { messages: [], nextOffset: 12, done: true, historyStartSequence: 5 },
      { messages: [], nextOffset: 5, done: true, historyStartSequence: 0 },
      { messages: [], nextOffset: 15, done: true },
    ],
    paths,
  );
  const stop = subscribeConversationStream(
    "remote-session",
    { onMessages: () => {} },
    { homeId: "work" },
  );
  try {
    await flushAsyncWork();
    await timers.runNext();
    assert.deepEqual(
      paths.map((path) => path.split("/").at(-1)),
      [
        "messages?codexHome=work",
        "messages?beforeSequence=5&codexHome=work",
        "updates?offset=12&codexHome=work",
      ],
    );
  } finally {
    stop();
    restoreRemote();
    restoreTimers();
  }
});

test("subscribeConversationStream emits remote bootstrap immediately and backfills older history", async () => {
  const timerController = new ManualTimerController();
  const restoreTimers = timerController.install();
  const restoreRemoteClient = mockRemoteConversationRequests([
    {
      messages: [
        {
          type: "assistant",
          uuid: "msg-2",
          timestamp: "2026-03-16T00:00:01.000Z",
        } as ConversationMessage,
      ],
      nextOffset: 4096,
      historyStartSequence: 2,
      done: false,
    },
    {
      messages: [
        {
          type: "user",
          uuid: "msg-1",
          timestamp: "2026-03-16T00:00:00.000Z",
        } as ConversationMessage,
      ],
      nextOffset: 2048,
      done: true,
    },
  ]);

  const batches: Array<{
    ids: string[];
    phase: string | undefined;
    done: boolean | undefined;
  }> = [];

  try {
    const unsubscribe = subscribeConversationStream("remote-session", {
      onMessages: (messages, batch) => {
        batches.push({
          ids: messages.map(getMessageIdentifier),
          phase: batch?.phase,
          done: batch?.done,
        });
      },
    });

    await flushAsyncWork();
    await timerController.runNext();

    assert.deepEqual(batches, [
      {
        ids: ["msg-2"],
        phase: "bootstrap",
        done: true,
      },
      {
        ids: ["msg-1"],
        phase: "incremental",
        done: true,
      },
    ]);

    unsubscribe();
  } finally {
    restoreRemoteClient();
    restoreTimers();
  }
});

test("subscribeConversationStream resumes incrementally from an initial offset", async () => {
  const timerController = new ManualTimerController();
  const restoreTimers = timerController.install();
  const restoreRemoteClient = mockRemoteConversationRequests([
    {
      messages: [
        {
          type: "assistant",
          uuid: "msg-2",
          timestamp: "2026-03-16T00:00:01.000Z",
        } as ConversationMessage,
      ],
      nextOffset: 20,
      done: true,
    },
  ]);

  const phases: string[] = [];

  try {
    const unsubscribe = subscribeConversationStream(
      "remote-session",
      {
        onMessages: (_messages, batch) => {
          phases.push(batch?.phase ?? "missing");
        },
      },
      { initialOffset: 10 },
    );

    await flushAsyncWork();

    assert.deepEqual(phases, ["incremental"]);

    unsubscribe();
  } finally {
    restoreRemoteClient();
    restoreTimers();
  }
});

test("subscribeConversationStream emits an empty initial remote snapshot", async () => {
  const timerController = new ManualTimerController();
  const restoreTimers = timerController.install();
  const restoreRemoteClient = mockRemoteConversationRequests([
    {
      messages: [],
      nextOffset: 0,
      done: true,
    },
  ]);
  const messageBatches: ConversationMessage[][] = [];
  let heartbeatCount = 0;

  try {
    const unsubscribe = subscribeConversationStream("remote-session", {
      onMessages: (messages) => {
        messageBatches.push(messages);
      },
      onHeartbeat: () => {
        heartbeatCount += 1;
      },
    });

    await flushAsyncWork();

    assert.deepEqual(messageBatches, [[]]);
    assert.equal(heartbeatCount, 1);

    unsubscribe();
  } finally {
    restoreRemoteClient();
    restoreTimers();
  }
});

test("sendCodexMessage wakes the active remote conversation subscription immediately", async () => {
  const timerController = new ManualTimerController();
  const restoreTimers = timerController.install();
  const restoreRemoteClient = mockRemoteConversationAndSendRequests([
    {
      messages: [],
      done: true,
    },
    {
      messages: [
        {
          type: "user",
          uuid: "sent-message",
          timestamp: "2026-03-16T00:00:00.000Z",
        } as ConversationMessage,
      ],
      done: true,
    },
  ]);
  const messageBatches: string[][] = [];

  try {
    const unsubscribe = subscribeConversationStream("remote-session", {
      onMessages: (messages) => {
        messageBatches.push(messages.map(getMessageIdentifier));
      },
    });

    await flushAsyncWork();
    assert.deepEqual(messageBatches, [[]]);
    assert.equal(timerController.minPendingDelay(), 1500);

    const response = await sendCodexMessage("remote-session", {
      text: "hello",
    });
    assert.equal(response.ok, true);

    await flushAsyncWork();
    assert.deepEqual(messageBatches[0], []);
    assert.deepEqual(messageBatches.at(-1), ["sent-message"]);

    unsubscribe();
  } finally {
    restoreRemoteClient();
    restoreTimers();
  }
});

test("createWorkflow wakes the active remote workflows subscription immediately", async () => {
  const timerController = new ManualTimerController();
  const restoreTimers = timerController.install();
  const workflowSummary = {
    key: "remote-flow",
    id: "remote-flow",
    title: "Remote Flow",
    projectRoot: "/repo",
    projectName: "repo",
    status: "pending",
    schedulerRunning: false,
    schedulerPendingTrigger: false,
    targetBranch: "main",
    updatedAt: "2026-03-20T00:00:00.000Z",
    createdAt: "2026-03-20T00:00:00.000Z",
    request: "ship it",
    boundSessionId: null,
    taskCounts: {
      pending: 1,
      running: 0,
      success: 0,
      failed: 0,
      cancelled: 0,
      total: 1,
    },
    recentOutcomes: [],
  } satisfies WorkflowSummary;
  const restoreRemoteClient = mockRemoteWorkflowRequests({
    workflows: [[], [workflowSummary]],
  });
  const snapshots: string[][] = [];

  try {
    const unsubscribe = subscribeWorkflowsStream({
      onWorkflows: (workflows) => {
        snapshots.push(workflows.map((workflow) => workflow.key));
      },
    });

    await flushAsyncWork();
    assert.deepEqual(snapshots, [[]]);
    assert.equal(timerController.minPendingDelay(), 5000);

    const response = await createWorkflow({
      title: "Remote Flow",
      request: "ship it",
      projectRoot: "/repo",
    });
    assert.equal(response.workflowKey, "remote-flow");

    await flushAsyncWork();
    assert.deepEqual(snapshots.at(-1), ["remote-flow"]);

    unsubscribe();
  } finally {
    restoreRemoteClient();
    restoreTimers();
  }
});

test("startWorkflowDaemon and workflow mutations wake remote workflow detail subscriptions immediately", async () => {
  const timerController = new ManualTimerController();
  const restoreTimers = timerController.install();
  const detailBase = {
    summary: {
      key: "remote-flow",
      id: "remote-flow",
      title: "Remote Flow",
      projectRoot: "/repo",
      projectName: "repo",
      status: "pending",
      schedulerRunning: false,
      schedulerPendingTrigger: false,
      targetBranch: "main",
      updatedAt: "2026-03-20T00:00:00.000Z",
      createdAt: "2026-03-20T00:00:00.000Z",
      request: "ship it",
      boundSessionId: null,
      taskCounts: {
        pending: 1,
        running: 0,
        success: 0,
        failed: 0,
        cancelled: 0,
        total: 1,
      },
      recentOutcomes: [],
    },
    boundSessionId: null,
    settings: {
      codexHome: null,
      codexCliPath: null,
      maxParallel: 1,
      mergePolicy: null,
      stopSignal: null,
    },
    scheduler: {
      running: false,
      pendingTrigger: false,
      threadId: null,
      lastSessionId: null,
      lastTurnId: null,
      lastTurnStatus: null,
      lastRunAt: null,
      lastReason: null,
      builtInPrompt: null,
      lastComposedPrompt: null,
      controllerMode: null,
      controlMessages: [],
    },
    tasks: [],
    history: [],
    raw: {},
  } satisfies WorkflowDetailResponse;
  const restoreRemoteClient = mockRemoteWorkflowRequests({
    daemonStatuses: [
      {
        state: "stopped",
        pid: null,
        port: null,
        startedAt: null,
        lastHeartbeatAt: null,
        lastRequestAt: null,
        queueDepth: 0,
        activeProjects: [],
        activeWorkflows: [],
        daemonId: null,
        daemonLogPath: null,
      },
      {
        state: "running",
        pid: 123,
        port: 4567,
        startedAt: "2026-03-20T00:01:00.000Z",
        lastHeartbeatAt: "2026-03-20T00:01:02.000Z",
        lastRequestAt: "2026-03-20T00:01:03.000Z",
        queueDepth: 1,
        activeProjects: ["/repo"],
        activeWorkflows: ["/repo/.codex-deck/remote-flow.json"],
        daemonId: "daemon-1",
        daemonLogPath: "/repo/.codex-deck/logs/daemon.log",
      },
    ],
    details: [
      detailBase,
      {
        ...detailBase,
        summary: {
          ...detailBase.summary,
          schedulerPendingTrigger: true,
          updatedAt: "2026-03-20T00:02:00.000Z",
        },
        scheduler: {
          ...detailBase.scheduler,
          pendingTrigger: true,
        },
      },
    ],
  });
  const daemonStates: string[] = [];
  const pendingTriggerStates: boolean[] = [];

  try {
    const unsubscribeDaemon = subscribeWorkflowDaemonStatusStream({
      onDaemonStatus: (status) => {
        daemonStates.push(status.state);
      },
    });
    const unsubscribeDetail = subscribeWorkflowDetailStream("remote-flow", {
      onWorkflowDetail: (detail) => {
        pendingTriggerStates.push(detail.scheduler.pendingTrigger);
      },
    });

    await flushAsyncWork();
    assert.deepEqual(daemonStates, ["stopped"]);
    assert.deepEqual(pendingTriggerStates, [false]);
    assert.equal(timerController.minPendingDelay(), 3000);

    const daemonResponse = await startWorkflowDaemon();
    assert.equal(daemonResponse.ok, true);

    await flushAsyncWork();
    assert.deepEqual(daemonStates.at(-1), "running");
    assert.deepEqual(pendingTriggerStates.at(-1), true);

    unsubscribeDetail();
    unsubscribeDaemon();
  } finally {
    restoreRemoteClient();
    restoreTimers();
  }
});

test("remote workflow list updates wake the selected workflow detail subscription immediately", async () => {
  const timerController = new ManualTimerController();
  const restoreTimers = timerController.install();
  const initialSummary = {
    key: "remote-flow",
    id: "remote-flow",
    title: "Remote Flow",
    projectRoot: "/repo",
    projectName: "repo",
    status: "running",
    schedulerRunning: false,
    schedulerPendingTrigger: false,
    targetBranch: "main",
    updatedAt: "2026-03-20T00:00:00.000Z",
    createdAt: "2026-03-20T00:00:00.000Z",
    request: "ship it",
    boundSessionId: null,
    schedulerLastSessionId: null,
    schedulerThreadId: null,
    schedulerLastReason: null,
    schedulerLastRunAt: null,
    schedulerLastTurnStatus: null,
    maxParallel: 1,
    mergePolicy: null,
    taskCounts: {
      pending: 1,
      running: 0,
      success: 0,
      failed: 0,
      cancelled: 0,
      total: 1,
    },
    recentOutcomes: [],
  } satisfies WorkflowSummary;
  const initialDetail = {
    summary: initialSummary,
    boundSessionId: null,
    settings: {
      codexHome: null,
      codexCliPath: null,
      maxParallel: 1,
      mergePolicy: null,
      stopSignal: null,
    },
    scheduler: {
      running: false,
      pendingTrigger: false,
      threadId: null,
      lastSessionId: null,
      lastTurnId: null,
      lastTurnStatus: null,
      lastRunAt: null,
      lastReason: null,
      builtInPrompt: null,
      lastComposedPrompt: null,
      controllerMode: null,
      controlMessages: [],
    },
    tasks: [],
    history: [],
    raw: {},
  } satisfies WorkflowDetailResponse;
  const updatedSummary = {
    ...initialSummary,
    updatedAt: "2026-03-20T00:02:00.000Z",
    schedulerRunning: true,
    schedulerLastSessionId: "scheduler-1",
    schedulerThreadId: "scheduler-1",
    schedulerLastRunAt: "2026-03-20T00:02:00.000Z",
    schedulerLastTurnStatus: "completed",
  };
  const updatedDetail = {
    ...initialDetail,
    summary: updatedSummary,
    scheduler: {
      ...initialDetail.scheduler,
      running: true,
      lastSessionId: "scheduler-1",
      threadId: "scheduler-1",
      lastRunAt: "2026-03-20T00:02:00.000Z",
      lastTurnStatus: "completed",
    },
  } satisfies WorkflowDetailResponse;
  const restoreRemoteClient = mockRemoteWorkflowRequests({
    workflows: [[initialSummary], [updatedSummary]],
    details: [initialDetail, updatedDetail],
  });
  const sessionIds: Array<string | null> = [];

  try {
    const unsubscribeWorkflows = subscribeWorkflowsStream({
      onWorkflows: () => {},
    });
    const unsubscribeDetail = subscribeWorkflowDetailStream("remote-flow", {
      onWorkflowDetail: (detail) => {
        sessionIds.push(detail.scheduler.lastSessionId);
      },
    });

    await flushAsyncWork();
    assert.equal(sessionIds[0], null);

    if (!sessionIds.includes("scheduler-1")) {
      await timerController.runNext();
    }
    assert.ok(sessionIds.includes("scheduler-1"));

    unsubscribeDetail();
    unsubscribeWorkflows();
  } finally {
    restoreRemoteClient();
    restoreTimers();
  }
});

test("getConversation aggregates multiple remote chunks", async () => {
  const paths: string[] = [];
  const restoreRemoteClient = mockRemoteConversationRequests(
    [
      {
        messages: [
          {
            type: "assistant",
            uuid: "msg-2",
            timestamp: "2026-03-16T00:00:01.000Z",
          } as ConversationMessage,
        ],
        nextOffset: 4096,
        historyStartSequence: 2,
        done: false,
      },
      {
        messages: [
          {
            type: "user",
            uuid: "msg-1",
            timestamp: "2026-03-16T00:00:00.000Z",
          } as ConversationMessage,
        ],
        nextOffset: 2048,
        done: true,
      },
    ],
    paths,
  );

  try {
    const messages = await getConversation("remote-session", "work");
    assert.deepEqual(
      paths.map((path) => path.split("/").at(-1)),
      [
        "messages?inlineMedia=1&codexHome=work",
        "messages?inlineMedia=1&beforeSequence=2&codexHome=work",
      ],
    );
    assert.deepEqual(messages.map(getMessageIdentifier), ["msg-1", "msg-2"]);
  } finally {
    restoreRemoteClient();
  }
});

test("subscribeConversationStream drains multiple chunks in one poll", async () => {
  const timerController = new ManualTimerController();
  const restoreTimers = timerController.install();
  const restoreRemoteClient = mockRemoteConversationRequests([
    {
      messages: [
        {
          type: "user",
          uuid: "msg-1",
          timestamp: "2026-03-16T00:00:00.000Z",
        } as ConversationMessage,
      ],
      nextOffset: 10,
      done: true,
    },
    {
      messages: [
        {
          type: "assistant",
          uuid: "msg-2",
          timestamp: "2026-03-16T00:00:01.000Z",
        } as ConversationMessage,
      ],
      nextOffset: 15,
      done: false,
    },
    {
      messages: [
        {
          type: "assistant",
          uuid: "msg-3",
          timestamp: "2026-03-16T00:00:02.000Z",
        } as ConversationMessage,
      ],
      nextOffset: 20,
      done: true,
    },
  ]);

  const messageBatches: ConversationMessage[][] = [];

  try {
    const unsubscribe = subscribeConversationStream("remote-session", {
      onMessages: (messages) => {
        messageBatches.push(messages);
      },
    });
    await flushAsyncWork();

    await timerController.runNext();
    assert.deepEqual(
      messageBatches.map((batch) => batch.map(getMessageIdentifier)),
      [["msg-1"], ["msg-2", "msg-3"]],
    );

    unsubscribe();
  } finally {
    restoreRemoteClient();
    restoreTimers();
  }
});

test("subscribeTerminalStream replays remote terminal bootstrap and incremental events", async () => {
  const terminalId = "terminal-1";
  const timerController = new ManualTimerController();
  const restoreTimers = timerController.install();
  const restoreRemoteClient = mockRemoteTerminalEventRequests(terminalId, [
    {
      bootstrap: {
        snapshot: {
          id: terminalId,
          terminalId,
          running: true,
          cwd: "/repo",
          shell: "zsh",
          output: "prompt> ",
          seq: 7,
          writeOwnerId: null,
        },
        artifacts: null,
      },
      events: [{ terminalId, seq: 8, type: "output", chunk: "hello\n" }],
      requiresReset: false,
      snapshot: null,
    },
    {
      events: [],
      requiresReset: true,
      snapshot: {
        id: terminalId,
        terminalId,
        running: true,
        cwd: "/repo",
        shell: "zsh",
        output: "replayed\n",
        seq: 12,
        writeOwnerId: "client-a",
      },
    },
  ]);
  const events: Array<{ type: string; seq: number }> = [];

  try {
    const unsubscribe = subscribeTerminalStream(
      {
        onEvent: (event) => {
          events.push({ type: event.type, seq: event.seq });
        },
      },
      { terminalId, bootstrap: true },
    );

    await flushAsyncWork();
    assert.deepEqual(events, [
      { type: "bootstrap", seq: 7 },
      { type: "output", seq: 8 },
    ]);

    await timerController.runNext();
    assert.deepEqual(events, [
      { type: "bootstrap", seq: 7 },
      { type: "output", seq: 8 },
      { type: "reset", seq: 12 },
      { type: "ownership", seq: 12 },
    ]);

    unsubscribe();
  } finally {
    restoreRemoteClient();
    restoreTimers();
  }
});

test("terminal helper routes request expected endpoints", async () => {
  const terminalId = "terminal-1";
  const calls: string[] = [];
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(`${String(input)}:${init?.method ?? "GET"}`);

    if (
      String(input).endsWith(
        `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/binding`,
      )
    ) {
      if (init?.method === "POST") {
        return jsonResponse({
          terminalId,
          boundSessionId: "session-1",
        });
      }
      return jsonResponse({
        terminalId,
        boundSessionId: null,
      });
    }

    if (
      String(input).endsWith(
        "/api/plugins/codex-deck.terminal/routes/terminals/session-roles",
      )
    ) {
      return jsonResponse({
        sessions: [
          {
            sessionId: "session-1",
            role: "terminal",
            terminalId,
          },
        ],
      });
    }

    if (
      String(input).endsWith(
        "/api/plugins/codex-deck.terminal/routes/terminals",
      ) &&
      init?.method === "POST"
    ) {
      return jsonResponse({
        id: terminalId,
        terminalId,
        running: true,
        cwd: "/repo",
        shell: "zsh",
        output: "$ ",
        seq: 6,
        writeOwnerId: null,
      });
    }

    if (
      String(input).endsWith(
        "/api/plugins/codex-deck.terminal/routes/terminals",
      )
    ) {
      return jsonResponse({
        terminals: [
          {
            id: terminalId,
            terminalId,
            display: "repo",
            firstCommand: null,
            timestamp: 1,
            project: "/repo",
            projectName: "repo",
            cwd: "/repo",
            shell: "zsh",
            running: true,
          },
        ],
      });
    }

    if (
      String(input).includes(
        "/api/plugins/codex-deck.terminal/routes/terminals/",
      ) &&
      String(input).includes("/input")
    ) {
      return jsonResponse({
        ok: true,
        id: terminalId,
        terminalId,
        running: true,
        seq: 7,
        writeOwnerId: null,
        startSeq: 6,
        startOffset: 2,
      });
    }

    if (
      String(input).includes(
        "/api/plugins/codex-deck.terminal/routes/terminals/",
      ) &&
      String(input).includes("/resize")
    ) {
      return jsonResponse({
        ok: true,
        id: terminalId,
        terminalId,
        running: true,
        seq: 8,
        writeOwnerId: null,
      });
    }

    if (
      String(input).includes(
        "/api/plugins/codex-deck.terminal/routes/terminals/",
      ) &&
      String(input).includes("/interrupt")
    ) {
      return jsonResponse({
        ok: true,
        id: terminalId,
        terminalId,
        running: true,
        seq: 9,
        writeOwnerId: null,
      });
    }

    if (
      String(input).includes(
        "/api/plugins/codex-deck.terminal/routes/terminals/",
      ) &&
      String(input).includes("/restart")
    ) {
      return jsonResponse({
        id: terminalId,
        terminalId,
        running: true,
        cwd: "/repo",
        shell: "zsh",
        output: "",
        seq: 10,
        writeOwnerId: null,
      });
    }

    if (
      String(input).includes(
        `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}`,
      ) &&
      init?.method === "DELETE"
    ) {
      return jsonResponse({ ok: true });
    }

    return jsonResponse({
      id: terminalId,
      terminalId,
      running: true,
      cwd: "/repo",
      shell: "zsh",
      output: "$ ",
      seq: 6,
      writeOwnerId: null,
    });
  };

  const created = await createTerminal({ cwd: "/repo" });
  const list = await listActiveTerminals();
  const bound = await bindTerminalSession(terminalId, {
    sessionId: "session-1",
  });
  const sessionRoles = await getTerminalSessionRoles(["session-1"]);
  const inputResult = await sendTerminalInput(terminalId, { input: "ls\\n" });
  const resizeResult = await resizeTerminal(terminalId, {
    cols: 120,
    rows: 40,
  });
  const restarted = await restartTerminal(terminalId);
  const activated = await restartTerminal(terminalId, undefined, "activate");
  const deleted = await deleteTerminal(terminalId);

  assert.equal(created.running, true);
  assert.equal(list.length, 1);
  assert.equal(bound.boundSessionId, "session-1");
  assert.equal(sessionRoles[0]?.terminalId, terminalId);
  assert.equal(inputResult.seq, 7);
  assert.equal(inputResult.startSeq, 6);
  assert.equal(inputResult.startOffset, 2);
  assert.equal(resizeResult.seq, 8);
  assert.equal(restarted.seq, 10);
  assert.equal(activated.seq, 10);
  assert.equal(deleted.ok, true);
  assert.deepEqual(calls, [
    "/api/plugins/codex-deck.terminal/routes/terminals:POST",
    "/api/plugins/codex-deck.terminal/routes/terminals:GET",
    `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/binding:POST`,
    "/api/plugins/codex-deck.terminal/routes/terminals/session-roles:POST",
    `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/input:POST`,
    `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/resize:POST`,
    `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/restart:POST`,
    `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/restart?source=activate:POST`,
    `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}:DELETE`,
  ]);
});

test("deleteTerminal forwards deleteBoundSession query when requested", async () => {
  const terminalId = "terminal-1";
  const calls: string[] = [];

  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(`${String(input)}:${init?.method ?? "GET"}`);
    return jsonResponse({
      ok: true,
      deletedSessionIds: ["session-1"],
    });
  };

  const deleted = await deleteTerminal(terminalId, {
    deleteBoundSession: true,
  });

  assert.equal(deleted.ok, true);
  assert.deepEqual(deleted.deletedSessionIds, ["session-1"]);
  assert.deepEqual(calls, [
    `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}?deleteBoundSession=true:DELETE`,
  ]);
});

test("terminal message action helper route requests expected endpoint", async () => {
  const terminalId = "terminal-1";
  const sessionId = "session-1";
  const calls: string[] = [];
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(`${String(input)}:${init?.method ?? "GET"}`);

    if (
      String(input) ===
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/message-action`
    ) {
      return jsonResponse({
        terminalId,
        sessionId,
        messageKey: "message-1",
        stepActions: [
          {
            stepId: "step-1",
            decision: "rejected",
            reason: "Use a safer command.",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      });
    }

    return jsonResponse({ error: "unexpected route" }, 404);
  };

  const actionPersisted = await persistTerminalMessageAction(terminalId, {
    sessionId,
    messageKey: "message-1",
    stepId: "step-1",
    decision: "rejected",
    reason: "Use a safer command.",
  });

  assert.equal(actionPersisted.stepActions[0]?.decision, "rejected");
  assert.deepEqual(calls, [
    `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/message-action:POST`,
  ]);
});

test("sendTerminalChatAction requests expected endpoint", async () => {
  const terminalId = "terminal-1";
  const calls: string[] = [];
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(`${String(input)}:${init?.method ?? "GET"}`);

    if (
      String(input) ===
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/chat-action`
    ) {
      return jsonResponse({
        status: "completed",
        action: "send",
        terminalId,
        sessionId: "session-1",
        boundSessionId: "session-1",
        turnId: "turn-1",
        createdSession: false,
      });
    }

    return jsonResponse({ error: "unexpected route" }, 404);
  };

  const response = await sendTerminalChatAction(terminalId, {
    action: "send",
    text: "Please explain the failure.",
    images: ["data:image/png;base64,abc"],
    collaborationMode: {
      mode: "plan",
      settings: {
        developerInstructions: "Use read-only commands.",
      },
    },
  });

  assert.equal(response.status, "completed");
  assert.equal(response.turnId, "turn-1");
  assert.deepEqual(calls, [
    `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/chat-action:POST`,
  ]);
});

test("getSystemContext requests expected endpoint", async () => {
  const calls: string[] = [];
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(`${String(input)}:${init?.method ?? "GET"}`);
    return jsonResponse({
      osName: "macOS",
      osRelease: "macOS 15.4.1",
      osVersion: "15.4.1",
      architecture: "arm64",
      platform: "darwin",
      hostname: "host",
      defaultShell: "/bin/zsh",
    });
  };

  const result = await getSystemContext();
  assert.equal(result.osRelease, "macOS 15.4.1");
  assert.equal(result.defaultShell, "/bin/zsh");
  assert.deepEqual(calls, ["/api/system/context:GET"]);
});

test("session skills routes request expected endpoints", async () => {
  const calls: string[] = [];
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(`${String(input)}:${init?.method ?? "GET"}`);
    if (String(input).endsWith("/skills")) {
      return jsonResponse({
        sessionId: "abc",
        projectPath: "/repo",
        cwd: "/repo",
        skills: [
          {
            name: "openai-docs",
            description: "Use official OpenAI docs.",
            shortDescription: "OpenAI docs",
            interface: {
              displayName: "OpenAI Docs",
              shortDescription: "Docs lookup",
              iconSmall: null,
              iconLarge: null,
              brandColor: null,
              defaultPrompt: null,
            },
            dependencies: null,
            path: "/repo/.codex/skills/openai-docs/SKILL.md",
            scope: "repo",
            enabled: true,
          },
        ],
        errors: [],
        unavailableReason: null,
      });
    }

    return jsonResponse({
      sessionId: "abc",
      path: "/repo/.codex/skills/openai-docs/SKILL.md",
      enabled: false,
      effectiveEnabled: false,
    });
  };

  const skills = await getSessionSkills("abc");
  const toggled = await setSessionSkillEnabled("abc", {
    path: "/repo/.codex/skills/openai-docs/SKILL.md",
    enabled: false,
  });

  assert.equal(skills.skills[0]?.name, "openai-docs");
  assert.equal(toggled.effectiveEnabled, false);
  assert.deepEqual(calls, [
    "/api/sessions/abc/skills:GET",
    "/api/sessions/abc/skills/config:POST",
  ]);
});

test("api helpers throw error payload message on non-2xx responses", async () => {
  globalThis.fetch = async () => {
    return jsonResponse({ error: "bad request" }, 400);
  };

  await assert.rejects(() => listCodexModels(), /bad request/);
});

test("api helpers fall back to status message when error payload is missing", async () => {
  globalThis.fetch = async () => {
    return jsonResponse({ message: "missing error field" }, 500);
  };

  await assert.rejects(
    () => listCodexCollaborationModes(),
    /Request failed with status 500/,
  );
});

test("getCodexThreadState omits turnId query when turnId is blank", async () => {
  let capturedUrl = "";
  globalThis.fetch = async (input: RequestInfo | URL) => {
    capturedUrl = String(input);
    return jsonResponse({
      threadId: "thread",
      activeTurnId: null,
      isGenerating: false,
      requestedTurnId: null,
      requestedTurnStatus: null,
    });
  };

  await getCodexThreadState("thread#1", "   ");
  assert.equal(capturedUrl, "/api/codex/threads/thread%231/state");
});

test("getCodexThreadState coalesces duplicate in-flight requests", async () => {
  const calls: string[] = [];
  globalThis.fetch = async (input: RequestInfo | URL) => {
    calls.push(String(input));
    await flushAsyncWork();
    return jsonResponse({
      threadId: "thread-1",
      activeTurnId: null,
      isGenerating: false,
      requestedTurnId: null,
      requestedTurnStatus: null,
    });
  };

  const [first, second] = await Promise.all([
    getCodexThreadState("thread-1"),
    getCodexThreadState("thread-1"),
  ]);

  assert.equal(first.threadId, "thread-1");
  assert.equal(second.threadId, "thread-1");
  assert.deepEqual(calls, ["/api/codex/threads/thread-1/state"]);
});

test("listCodexUserInputRequests normalizes invalid payload to empty array", async () => {
  globalThis.fetch = async () => jsonResponse({ requests: "invalid" });

  const requests = await listCodexUserInputRequests("thread-1");
  assert.deepEqual(requests, []);
});
