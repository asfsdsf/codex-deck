import assert from "node:assert/strict";
import test from "node:test";
import type {
  Session,
  TerminalSummary,
  TerminalStreamEvent,
  WorkflowDetailResponse,
  WorkflowSummary,
  DiffGuideSummary,
} from "@codex-deck/api";
import { createLocalTransport } from "../../web/transport/local";
import { createRemoteTransport } from "../../web/transport/remote";
import type { RemoteClient } from "../../web/remote-client";
import {
  DEFAULT_CONVERSATION_HOVER_SETTINGS,
  type ConversationHoverSettings,
} from "../../api/conversation-hover-settings";
import { setActiveCodexHomeId } from "../../web/codex-home-scope";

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

const diffGuide: DiffGuideSummary = {
  sessionId: "fork-one",
  parentSessionId: "parent",
  projectRoot: "/repo",
  status: "ready",
  error: null,
};

test("local diff guide events fan out through the shared stream", () => {
  const restore = installMockEventSource();
  const transport = createLocalTransport();
  const received: DiffGuideSummary[][] = [];
  const subscribe = () =>
    transport.subscribeSessionsStream({
      onSessions: () => {},
      onSessionsUpdate: () => {},
      onSessionsRemoved: () => {},
      onDiffGuides: (guides) => received.push(guides),
    });
  const stopFirst = subscribe();
  const stopSecond = subscribe();
  try {
    assert.equal(MockEventSource.instances.length, 1);
    MockEventSource.instances[0].emit("diffGuides", [diffGuide]);
    assert.deepEqual(received, [[diffGuide], [diffGuide]]);
  } finally {
    stopFirst();
    stopSecond();
    restore();
  }
});

test("remote sessions polling reports diff guides through JSON transport", async () => {
  const requested: string[] = [];
  const transport = createRemoteTransport({
    requestJson: async (path: string) => {
      requested.push(path);
      if (path === "/api/diff-guides") return [diffGuide];
      return {
        version: 1,
        isFullSnapshot: true,
        sessions: [],
        updates: [],
        removedSessionIds: [],
        skillsChangedSessionIds: [],
      };
    },
  } as unknown as RemoteClient);
  const received: DiffGuideSummary[][] = [];
  const stop = transport.subscribeSessionsStream({
    onSessions: () => {},
    onSessionsUpdate: () => {},
    onSessionsRemoved: () => {},
    onDiffGuides: (guides) => received.push(guides),
  });
  try {
    await flushAsyncWork();
    assert.deepEqual(received, [[diffGuide]]);
    assert.ok(requested.includes("/api/diff-guides"));
    assert.ok(requested.some((path) => path.startsWith("/api/sessions/delta")));
  } finally {
    stop();
  }
});

test("a guide endpoint failure does not block remote session updates", async () => {
  const transport = createRemoteTransport({
    requestJson: async (path: string) => {
      if (path === "/api/diff-guides") throw new Error("Guide unavailable");
      return {
        version: 1,
        isFullSnapshot: true,
        sessions: [],
        updates: [],
        removedSessionIds: [],
        skillsChangedSessionIds: [],
      };
    },
  } as unknown as RemoteClient);
  let sessionsUpdated = false;
  const stop = transport.subscribeSessionsStream({
    onSessions: () => {
      sessionsUpdated = true;
    },
    onSessionsUpdate: () => {},
    onSessionsRemoved: () => {},
    onDiffGuides: () => {},
  });
  try {
    await flushAsyncWork();
    assert.equal(sessionsUpdated, true);
  } finally {
    stop();
  }
});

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

  public minPendingDelay(): number | null {
    let minDelay: number | null = null;
    for (const { delay } of this.callbacks.values()) {
      if (minDelay === null || delay < minDelay) {
        minDelay = delay;
      }
    }
    return minDelay;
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

function createWorkflowSummary(
  overrides: Partial<WorkflowSummary> = {},
): WorkflowSummary {
  return {
    key: "workflow-key",
    workflowPath: "/repo/.codex-deck/workflow-key.json",
    id: "workflow-key",
    title: "Workflow Title",
    status: "running",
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
    ...overrides,
  };
}

function createWorkflowDetail(
  summary: WorkflowSummary,
  overrides: Partial<WorkflowDetailResponse> = {},
): WorkflowDetailResponse {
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
      running: summary.schedulerRunning,
      pendingTrigger: summary.schedulerPendingTrigger,
      lastRunAt: summary.schedulerLastRunAt,
      lastSessionId: summary.schedulerLastSessionId,
      threadId: summary.schedulerThreadId,
      lastTurnId: "turn-1",
      lastTurnStatus: summary.schedulerLastTurnStatus,
      lastReason: summary.schedulerLastReason,
      controllerMode: "plan",
      controller: {},
      builtInPrompt: null,
      lastComposedPrompt: null,
      controlMessages: [],
    },
    tasks: [],
    history: [],
    raw: {},
    ...overrides,
  };
}

test("local workflow summary updates wake selected workflow detail immediately", async () => {
  const timerController = new ManualTimerController();
  const restoreTimers = timerController.install();
  const restoreEventSource = installMockEventSource();
  const transport = createLocalTransport();
  const initialSummary = createWorkflowSummary();
  const updatedSummary = createWorkflowSummary({
    updatedAt: "2026-03-16T00:05:00.000Z",
    schedulerRunning: false,
    schedulerLastSessionId: "session-9",
    schedulerThreadId: "thread-9",
  });
  const detailResponses = [
    createWorkflowDetail(initialSummary),
    createWorkflowDetail(updatedSummary),
  ];
  let detailRequestIndex = 0;
  const originalFetch = globalThis.fetch;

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
        ] ?? detailResponses[detailResponses.length - 1]!;
      detailRequestIndex += 1;
      return jsonResponse(response);
    }
    throw new Error(`Unexpected local workflow request: ${url}`);
  };

  const sessionIds: Array<string | null> = [];

  try {
    const unsubscribeDetail = transport.subscribeWorkflowDetailStream(
      "workflow-key",
      {
        onWorkflowDetail: (detail) => {
          sessionIds.push(detail.scheduler.lastSessionId);
        },
      },
    );
    const unsubscribeWorkflows = transport.subscribeWorkflowsStream({
      onWorkflows: () => {},
    });

    await flushAsyncWork();
    assert.deepEqual(sessionIds, ["session-1"]);
    assert.equal(timerController.minPendingDelay(), 3000);

    const eventSource = MockEventSource.instances[0];
    assert.ok(eventSource);
    assert.equal(eventSource.url, "/api/sessions/stream?pluginsSince=");
    eventSource.emit("workflowsUpdate", [updatedSummary]);

    await flushAsyncWork();
    assert.deepEqual(sessionIds, ["session-1", "session-9"]);

    unsubscribeWorkflows();
    unsubscribeDetail();
  } finally {
    globalThis.fetch = originalFetch;
    restoreEventSource();
    restoreTimers();
  }
});

test("local transport shares one global EventSource for sessions, terminals, and workflows", async () => {
  const restoreEventSource = installMockEventSource();
  const transport = createLocalTransport();
  const seenSessions: Session[][] = [];
  const seenTerminals: TerminalSummary[][] = [];
  const seenWorkflows: WorkflowSummary[][] = [];
  const sessionsPayload = [
    {
      id: "session-1",
      timestamp: 1,
      title: "Session 1",
      project: "/repo",
      preview: "preview",
      hasUnread: false,
      dirty: false,
      archived: false,
    },
  ] as unknown as Session[];
  const terminalsPayload = [
    {
      id: "terminal-1",
      terminalId: "terminal-1",
      display: "repo",
      firstCommand: null,
      timestamp: 1,
      project: "/repo",
      projectName: "repo",
      cwd: "/repo",
      shell: "zsh",
      running: true,
      boundSessionId: null,
    },
  ] satisfies TerminalSummary[];
  const workflowsPayload = [createWorkflowSummary()];

  try {
    const unsubscribeSessions = transport.subscribeSessionsStream({
      onSessions: (sessions) => {
        seenSessions.push(sessions);
      },
      onSessionsUpdate: () => {},
      onSessionsRemoved: () => {},
    });
    const unsubscribeTerminals = transport.subscribeTerminalsStream({
      onTerminals: (terminals) => {
        seenTerminals.push(terminals);
      },
    });
    const unsubscribeWorkflows = transport.subscribeWorkflowsStream({
      onWorkflows: (workflows) => {
        seenWorkflows.push(workflows);
      },
    });

    assert.equal(MockEventSource.instances.length, 1);
    const eventSource = MockEventSource.instances[0];
    assert.ok(eventSource);
    assert.equal(eventSource.url, "/api/sessions/stream?pluginsSince=");

    eventSource.emit("sessions", sessionsPayload);
    eventSource.emit("terminals", terminalsPayload);
    eventSource.emit("workflows", workflowsPayload);

    await flushAsyncWork();

    assert.deepEqual(seenSessions, [sessionsPayload]);
    assert.deepEqual(seenTerminals, [terminalsPayload]);
    assert.deepEqual(seenWorkflows, [workflowsPayload]);

    unsubscribeWorkflows();
    unsubscribeTerminals();
    unsubscribeSessions();
  } finally {
    restoreEventSource();
  }
});

test("floating tip preferences reuse the shared stream and survive home switches", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const restoreEventSource = installMockEventSource();
  const transport = createLocalTransport();
  const seen: ConversationHoverSettings[] = [];
  const lateSeen: ConversationHoverSettings[] = [];
  let unsubscribeSettings = () => {};
  let unsubscribeSessions = () => {};
  let unsubscribeLateSettings = () => {};
  try {
    unsubscribeSettings = transport.subscribeConversationHoverSettings({
      onSettings: (settings) => seen.push(settings),
    });
    unsubscribeSessions = transport.subscribeSessionsStream({
      onSessions: () => {},
      onSessionsUpdate: () => {},
      onSessionsRemoved: () => {},
    });
    assert.equal(MockEventSource.instances.length, 1);
    const source = MockEventSource.instances[0]!;
    assert.equal(source.url, "/api/sessions/stream?pluginsSince=");
    source.emit("hoverSettings", DEFAULT_CONVERSATION_HOVER_SETTINGS);
    unsubscribeLateSettings = transport.subscribeConversationHoverSettings({
      onSettings: (settings) => lateSeen.push(settings),
    });
    assert.deepEqual(lateSeen, [DEFAULT_CONVERSATION_HOVER_SETTINGS]);
    unsubscribeSessions();
    assert.equal(source.closed, false);

    setActiveCodexHomeId("work");
    unsubscribeSessions = transport.subscribeSessionsStream({
      onSessions: () => {},
      onSessionsUpdate: () => {},
      onSessionsRemoved: () => {},
    });
    assert.equal(source.closed, true);
    assert.equal(MockEventSource.instances.length, 2);
    const workSource = MockEventSource.instances[1]!;
    assert.equal(
      workSource.url,
      "/api/sessions/stream?codexHome=work&pluginsSince=",
    );
    const changed = {
      ...DEFAULT_CONVERSATION_HOVER_SETTINGS,
      timestamp: false,
    };
    workSource.emit("hoverSettings", changed);
    assert.deepEqual(seen, [DEFAULT_CONVERSATION_HOVER_SETTINGS, changed]);
    assert.deepEqual(lateSeen, seen);
    unsubscribeSessions();
    unsubscribeLateSettings();
    assert.equal(workSource.closed, false);
    unsubscribeSettings();
    assert.equal(workSource.closed, false);
    t.mock.timers.tick(1_000);
    assert.equal(workSource.closed, true);
  } finally {
    unsubscribeSessions();
    unsubscribeLateSettings();
    unsubscribeSettings();
    setActiveCodexHomeId("main");
    restoreEventSource();
  }
});

test("local terminal stream opens a terminal-only EventSource", async () => {
  const restoreEventSource = installMockEventSource();
  const transport = createLocalTransport();

  try {
    const unsubscribe = transport.subscribeTerminalStream(
      {
        onEvent: () => {},
      },
      {
        terminalId: "terminal-1",
      },
    );

    const eventSource = MockEventSource.instances[0];
    assert.ok(eventSource);
    assert.equal(
      eventSource.url,
      "/api/plugins/codex-deck.terminal/routes/terminals/terminal-1/stream?fromSeq=0",
    );

    unsubscribe();
  } finally {
    restoreEventSource();
  }
});

test("local terminal stream keeps bootstrap events when seq matches fromSeq", async () => {
  const restoreEventSource = installMockEventSource();
  const transport = createLocalTransport();
  const seenEvents: TerminalStreamEvent[] = [];

  try {
    const unsubscribe = transport.subscribeTerminalStream(
      {
        onEvent: (event) => {
          seenEvents.push(event);
        },
      },
      {
        terminalId: "terminal-1",
        bootstrap: true,
      },
    );

    const eventSource = MockEventSource.instances[0];
    assert.ok(eventSource);
    eventSource.emit("terminal", {
      terminalId: "terminal-1",
      seq: 0,
      type: "bootstrap",
      snapshot: {
        id: "terminal-1",
        terminalId: "terminal-1",
        running: false,
        cwd: "/repo",
        shell: "zsh",
        output: "",
        seq: 0,
        writeOwnerId: null,
      },
      artifacts: null,
    } satisfies TerminalStreamEvent);
    eventSource.emit("terminal", {
      terminalId: "terminal-1",
      seq: 1,
      type: "output",
      chunk: "hello\n",
    } satisfies TerminalStreamEvent);
    eventSource.emit("terminal", {
      terminalId: "terminal-1",
      seq: 1,
      type: "output",
      chunk: "duplicate\n",
    } satisfies TerminalStreamEvent);

    await flushAsyncWork();

    assert.deepEqual(
      seenEvents.map((event) => ({ type: event.type, seq: event.seq })),
      [
        { type: "bootstrap", seq: 0 },
        { type: "output", seq: 1 },
      ],
    );

    unsubscribe();
  } finally {
    restoreEventSource();
  }
});

function sessionNamed(id: string, lastUserMessageAt: number): Session {
  return {
    id,
    display: id,
    timestamp: lastUserMessageAt,
    lastUserMessageAt,
    project: "/repo",
  } as unknown as Session;
}

test("a sessions subscriber that joins an open shared stream gets its list", () => {
  const restoreEventSource = installMockEventSource();
  const transport = createLocalTransport();
  const unsubscribes: Array<() => void> = [];
  try {
    // Another view (here the floating tips) keeps the stream open, as on an
    // agent home, whose pages use the main home's stream.
    unsubscribes.push(
      transport.subscribeConversationHoverSettings({ onSettings: () => {} }),
    );
    const source = MockEventSource.instances[0]!;
    source.emit("sessions", [sessionNamed("a", 1), sessionNamed("b", 2)]);
    source.emit("sessionsUpdate", [sessionNamed("c", 3)]);
    source.emit("sessionsRemoved", { sessionIds: ["a"] });

    const seen: Array<[string[], unknown]> = [];
    unsubscribes.push(
      transport.subscribeSessionsStream({
        onSessions: (sessions, info) =>
          seen.push([sessions.map((session) => session.id), info]),
        onSessionsUpdate: () => {},
        onSessionsRemoved: () => {},
      }),
    );
    assert.equal(MockEventSource.instances.length, 1);
    assert.deepEqual(seen, [[["b", "c"], { replay: true }]]);

    // The server's own list on a reconnect still reaches it as usual.
    source.emit("sessions", [sessionNamed("d", 4)]);
    assert.deepEqual(seen.at(-1), [["d"], undefined]);
  } finally {
    for (const unsubscribe of unsubscribes) unsubscribe();
    restoreEventSource();
  }
});

test("after a home switch, lists another subscriber's connection received reach late subscribers", async () => {
  const restoreEventSource = installMockEventSource();
  const originalFetch = globalThis.fetch;
  const fetched: string[] = [];
  globalThis.fetch = async (input: RequestInfo | URL) => {
    fetched.push(String(input));
    return jsonResponse({ workflows: [createWorkflowSummary()] });
  };
  const transport = createLocalTransport();
  const unsubscribes: Array<() => void> = [];
  try {
    const stale: string[][] = [];
    unsubscribes.push(
      transport.subscribeSessionsStream({
        onSessions: (sessions) =>
          stale.push(sessions.map((session) => session.id)),
        onSessionsUpdate: () => {},
        onSessionsRemoved: () => {},
      }),
    );
    // The switch: a terminal view resubscribes first and moves the stream
    // to the new home, whose lists arrive before the session list's own
    // subscription is renewed.
    setActiveCodexHomeId("work");
    unsubscribes.push(
      transport.subscribeTerminalsStream({ onTerminals: () => {} }),
    );
    assert.equal(MockEventSource.instances.length, 2);
    const work = MockEventSource.instances[1]!;
    assert.equal(work.url, "/api/sessions/stream?codexHome=work&pluginsSince=");
    work.emit("sessions", [sessionNamed("w", 1)]);
    work.emit("terminals", []);
    assert.deepEqual(stale, [["w"]]);

    const sessions: string[][] = [];
    unsubscribes.push(
      transport.subscribeSessionsStream({
        onSessions: (list) => sessions.push(list.map((session) => session.id)),
        onSessionsUpdate: () => {},
        onSessionsRemoved: () => {},
      }),
    );
    const terminals: TerminalSummary[][] = [];
    unsubscribes.push(
      transport.subscribeTerminalsStream({
        onTerminals: (list) => terminals.push(list),
      }),
    );
    const workflows: WorkflowSummary[][] = [];
    unsubscribes.push(
      transport.subscribeWorkflowsStream({
        onWorkflows: (list) => workflows.push(list),
      }),
    );
    await flushAsyncWork();
    assert.equal(MockEventSource.instances.length, 2);
    assert.deepEqual(sessions, [["w"]]);
    assert.deepEqual(terminals, [[]]);
    assert.equal(workflows.length, 1);
    assert.ok(fetched.some((url) => url.includes("/workflows")));
  } finally {
    for (const unsubscribe of unsubscribes) unsubscribe();
    globalThis.fetch = originalFetch;
    setActiveCodexHomeId("main");
    restoreEventSource();
  }
});

test("a shared stream that stalls after its first heartbeat is reopened without an error", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const restoreEventSource = installMockEventSource();
  const transport = createLocalTransport();
  let errors = 0;
  const lists: string[][] = [];
  const unsubscribe = transport.subscribeSessionsStream({
    onSessions: (sessions) => lists.push(sessions.map((session) => session.id)),
    onSessionsUpdate: () => {},
    onSessionsRemoved: () => {},
    onError: () => {
      errors++;
    },
  });
  try {
    const first = MockEventSource.instances[0]!;
    // Not watched before its first heartbeat: an older server sends the
    // whole list first, which may take long on a slow connection.
    t.mock.timers.tick(120_000);
    assert.equal(MockEventSource.instances.length, 1);

    first.emit("heartbeat", { timestamp: 0 });
    first.emit("sessions", [sessionNamed("a", 1)]);
    // Pages and heartbeats keep it open.
    t.mock.timers.tick(40_000);
    first.emit("sessionsUpdate", [sessionNamed("b", 2)]);
    t.mock.timers.tick(40_000);
    first.emit("heartbeat", { timestamp: 1 });
    t.mock.timers.tick(44_000);
    assert.equal(MockEventSource.instances.length, 1);
    assert.equal(first.closed, false);

    // Silent for the stale period: a fresh connection, not an error.
    t.mock.timers.tick(1_000);
    assert.equal(first.closed, true);
    assert.equal(MockEventSource.instances.length, 2);
    assert.equal(errors, 0);
    const second = MockEventSource.instances[1]!;
    assert.equal(second.url, "/api/sessions/stream?pluginsSince=");
    second.emit("sessions", [sessionNamed("a", 3)]);
    assert.deepEqual(lists, [["a"], ["a"]]);
  } finally {
    unsubscribe();
    t.mock.timers.tick(1_000);
    restoreEventSource();
  }
});

test("non-Codex origins share one lightweight sessions=0 stream for plugins, hover settings, and origin changes", async () => {
  const restoreEventSource = installMockEventSource();
  const transport = createLocalTransport();
  const unsubscribes: (() => void)[] = [];
  let originChanges = 0;
  let hoverUpdates = 0;

  try {
    setActiveCodexHomeId("agent:dsh");
    unsubscribes.push(
      transport.subscribePluginEvents({
        homeId: "main",
        since: () => undefined,
        onBatch: () => {},
      }),
    );
    unsubscribes.push(
      transport.subscribeConversationHoverSettings({
        onSettings: () => {
          hoverUpdates += 1;
        },
      }),
    );
    unsubscribes.push(
      transport.subscribeOriginsChanged(() => {
        originChanges += 1;
      }),
    );

    assert.equal(MockEventSource.instances.length, 1);
    const lite = MockEventSource.instances[0]!;
    assert.equal(lite.url, "/api/sessions/stream?pluginsSince=&sessions=0");

    lite.emit("originsChanged", {});
    lite.emit("hoverSettings", {
      enabled: true,
      timestamp: true,
      model: false,
      input_tokens: true,
      output_tokens: true,
      total_tokens: true,
      cached_input_tokens: false,
    });
    assert.equal(originChanges, 1);
    assert.equal(hoverUpdates, 1);

    // Switching back to a Codex home upgrades to the full sessions stream.
    setActiveCodexHomeId("main");
    const stopSessions = transport.subscribeSessionsStream({
      onSessions: () => {},
      onSessionsUpdate: () => {},
      onSessionsRemoved: () => {},
    });
    assert.equal(MockEventSource.instances.length, 2);
    const full = MockEventSource.instances[1]!;
    assert.equal(full.url, "/api/sessions/stream?pluginsSince=");
    assert.equal(lite.closed, true);

    // Switching back to an agent origin and leaving sessions downgrades back to sessions=0.
    setActiveCodexHomeId("agent:dsh");
    stopSessions();
    assert.equal(MockEventSource.instances.length, 3);
    assert.equal(
      MockEventSource.instances[2]!.url,
      "/api/sessions/stream?pluginsSince=&sessions=0",
    );
    assert.equal(full.closed, true);
  } finally {
    for (const unsubscribe of unsubscribes) unsubscribe();
    setActiveCodexHomeId("main");
    restoreEventSource();
  }
});
