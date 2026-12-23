import type {
  CodexAppServerEvent,
  Session,
  TerminalSummary,
  TerminalStreamEvent,
  WorkflowDaemonStatusResponse,
  WorkflowDetailResponse,
  WorkflowSummary,
} from "@codex-deck/api";
import {
  createReconnectingEventSource,
  createWakeablePollingSubscription,
  requestLocalJson,
} from "./shared";
import type {
  CodexDeckUpdateOutputStreamHandlers,
  ConversationStreamHandlers,
  ConversationStreamSubscriptionOptions,
  ConversationHoverSettingsHandlers,
  PluginEventsSubscriptionOptions,
  SessionsStreamHandlers,
  TerminalsStreamHandlers,
  TerminalStreamHandlers,
  TerminalStreamSubscriptionOptions,
  WorkflowDaemonStatusStreamHandlers,
  WorkflowDetailStreamHandlers,
  WorkflowsStreamHandlers,
  WebTransport,
} from "./types";
import {
  addCodexHomeToApiUrl,
  apiCodexHomeId,
  getActiveCodexHomeId,
  isNonCodexOriginId,
} from "../codex-home-scope";

import {
  TERMINAL_ROUTES,
  WORKFLOW_ROUTES,
} from "../../builtin-plugins/panes/routes";
import { subscribeLocalConversation } from "./local-conversation";
import type { ConversationHoverSettings } from "../../api/conversation-hover-settings";
import { SESSIONS_STREAM_STALE_MS } from "../../api/sessions-stream";
import {
  PLUGIN_API_BASE,
  PLUGIN_SSE_EVENT,
  PLUGIN_SSE_SINCE_PARAM,
  type PluginEventsResponse,
} from "../../api/plugins/http-types";

interface PluginEventsSubscriber {
  homeId: string;
  options: PluginEventsSubscriptionOptions;
  /** Stream batches held while the subscriber's gap is fetched (null: none). */
  heldBatches: PluginEventsResponse[] | null;
}

/**
 * The last subscriber leaving closes the shared stream only after this grace,
 * so a view that resubscribes at once (an effect re-running) keeps the
 * connection, and the session list it may still be downloading.
 */
const SHARED_STREAM_IDLE_CLOSE_MS = 1_000;

/** Events of the shared stream that show its connection is alive. */
const SHARED_STREAM_EVENTS = [
  "heartbeat",
  "sessions",
  "sessionsUpdate",
  "sessionsRemoved",
  "skillsChanged",
  "diffGuides",
  "hoverSettings",
  "originsChanged",
  "codexAppServerEvent",
  "terminals",
  "workflows",
  "workflowsUpdate",
  "workflowsRemoved",
  PLUGIN_SSE_EVENT,
] as const;

/**
 * The earliest of several `epoch:seq` cursors, so every subscriber of one
 * stream gets its own gap replayed (each drops events it already has).
 */
function earliestPluginCursor(cursors: string[]): string | undefined {
  let earliest: { cursor: string; seq: number } | null = null;
  for (const cursor of cursors) {
    const parsed = Number(cursor.slice(cursor.lastIndexOf(":") + 1));
    const seq = Number.isFinite(parsed) ? parsed : Infinity;
    if (!earliest || seq < earliest.seq) earliest = { cursor, seq };
  }
  return earliest?.cursor;
}

function toPluginEventsBatch(value: unknown): PluginEventsResponse | null {
  const batch = value as PluginEventsResponse | null;
  if (
    !batch ||
    typeof batch !== "object" ||
    !Array.isArray(batch.events) ||
    typeof batch.cursor !== "string"
  )
    return null;
  return { ...batch, reset: batch.reset === true };
}

function parsePluginEventsBatch(data: string): PluginEventsResponse | null {
  try {
    return toPluginEventsBatch(JSON.parse(data));
  } catch {
    return null;
  }
}

const WORKFLOW_DETAIL_POLL_INTERVAL_MS = 3_000;
const WORKFLOW_DAEMON_STATUS_POLL_INTERVAL_MS = 5_000;

function registerWakeListener(
  listeners: Set<() => void>,
  wake: () => void,
): () => void {
  listeners.add(wake);
  return () => {
    listeners.delete(wake);
  };
}

function registerKeyedWakeListener(
  listenersByKey: Map<string, Set<() => void>>,
  key: string,
  wake: () => void,
): () => void {
  const listeners = listenersByKey.get(key) ?? new Set<() => void>();
  listeners.add(wake);
  listenersByKey.set(key, listeners);
  return () => {
    const current = listenersByKey.get(key);
    if (!current) {
      return;
    }
    current.delete(wake);
    if (current.size === 0) {
      listenersByKey.delete(key);
    }
  };
}

function parseTerminalEvent(data: string): TerminalStreamEvent | null {
  try {
    const parsed = JSON.parse(data) as TerminalStreamEvent;
    if (!parsed || typeof parsed !== "object" || !Number.isFinite(parsed.seq)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function sortWorkflows(workflows: WorkflowSummary[]): WorkflowSummary[] {
  return [...workflows].sort((left, right) => {
    const runningDelta =
      Number(right.schedulerRunning) - Number(left.schedulerRunning);
    if (runningDelta !== 0) {
      return runningDelta;
    }
    const leftUpdated = Date.parse(left.updatedAt || "") || 0;
    const rightUpdated = Date.parse(right.updatedAt || "") || 0;
    return rightUpdated - leftUpdated;
  });
}

function collectChangedWorkflowKeys(
  previousWorkflows: WorkflowSummary[],
  nextWorkflows: WorkflowSummary[],
): string[] {
  const previousByKey = new Map(
    previousWorkflows.map((workflow) => [
      workflow.key,
      JSON.stringify(workflow),
    ]),
  );
  const nextByKey = new Map(
    nextWorkflows.map((workflow) => [workflow.key, JSON.stringify(workflow)]),
  );
  const changedKeys = new Set<string>();

  for (const [key, payload] of nextByKey) {
    if (previousByKey.get(key) !== payload) {
      changedKeys.add(key);
    }
  }
  for (const key of previousByKey.keys()) {
    if (!nextByKey.has(key)) {
      changedKeys.add(key);
    }
  }

  return Array.from(changedKeys);
}

export function createLocalTransport(): WebTransport {
  const workflowWakeListeners = new Set<() => void>();
  const workflowDaemonStatusWakeListeners = new Set<() => void>();
  const workflowDetailWakeListeners = new Map<string, Set<() => void>>();
  const sessionsStreamSubscribers = new Set<SessionsStreamHandlers>();
  const hoverSettingsSubscribers = new Set<ConversationHoverSettingsHandlers>();
  const originsChangedSubscribers = new Set<() => void>();
  let lastHoverSettings: ConversationHoverSettings | null = null;
  const terminalsStreamSubscribers = new Set<TerminalsStreamHandlers>();
  const conversationAppServerSubscribers = new Map<
    string,
    Set<(event: CodexAppServerEvent) => void>
  >();
  const workflowsStreamSubscribers = new Set<{
    onWorkflows: (workflows: WorkflowSummary[]) => void;
    onWorkflowsUpdate: (workflows: WorkflowSummary[]) => void;
    onWorkflowsRemoved: (workflowKeys: string[]) => void;
    onError?: () => void;
  }>();
  const pluginEventsSubscribers = new Set<PluginEventsSubscriber>();
  let unsubscribeSharedRealtimeStream: (() => void) | null = null;
  let sharedRealtimeUrl: string | null = null;
  let sharedRealtimeHomeId: string | null = null;
  let sharedRealtimeLite = false;
  // Where the current connection's plugin events are: the cursor it opened
  // with ("" for the server's position), then the cursor of its latest batch.
  let sharedRealtimePluginSince: string | null = null;
  // The lists the open connection has sent, kept current. The server sends
  // each list once when a connection opens, so a subscriber that joins an
  // open connection (switching homes while another view keeps it open)
  // starts from these instead of waiting for a list that never comes.
  let sessionsSnapshot: Map<string, Session> | null = null;
  let terminalsSnapshot: TerminalSummary[] | null = null;
  let idleCloseTimer: ReturnType<typeof setTimeout> | null = null;

  const pluginSinceFor = (homeId: string): string => {
    const cursors: string[] = [];
    for (const subscriber of pluginEventsSubscribers) {
      if (subscriber.homeId !== homeId) continue;
      const since = subscriber.options.since();
      if (since) cursors.push(since);
    }
    // An empty cursor still asks for plugin events (from the server's
    // position), so a plugin subscriber that joins later need not reconnect.
    return earliestPluginCursor(cursors) ?? "";
  };

  const hasSharedRealtimeSubscribers = () =>
    sessionsStreamSubscribers.size > 0 ||
    hoverSettingsSubscribers.size > 0 ||
    originsChangedSubscribers.size > 0 ||
    terminalsStreamSubscribers.size > 0 ||
    conversationAppServerSubscribers.size > 0 ||
    workflowsStreamSubscribers.size > 0 ||
    pluginEventsSubscribers.size > 0;

  /**
   * Non-Codex origins (agents and chat providers) only need heartbeats,
   * plugin events, hover settings and origin changes — skipping the full
   * Codex session list avoids streaming and retaining thousands of sessions.
   */
  const wantsLiteSharedStream = () =>
    isNonCodexOriginId(getActiveCodexHomeId()) &&
    sessionsStreamSubscribers.size === 0 &&
    terminalsStreamSubscribers.size === 0 &&
    workflowsStreamSubscribers.size === 0 &&
    conversationAppServerSubscribers.size === 0;

  const cancelIdleClose = () => {
    if (idleCloseTimer === null) return;
    clearTimeout(idleCloseTimer);
    idleCloseTimer = null;
  };

  const stopSharedRealtimeStreamIfIdle = () => {
    if (
      !unsubscribeSharedRealtimeStream ||
      idleCloseTimer !== null ||
      hasSharedRealtimeSubscribers()
    ) {
      return;
    }

    idleCloseTimer = setTimeout(() => {
      idleCloseTimer = null;
      if (!unsubscribeSharedRealtimeStream || hasSharedRealtimeSubscribers())
        return;
      unsubscribeSharedRealtimeStream();
      unsubscribeSharedRealtimeStream = null;
      sharedRealtimeUrl = null;
      sharedRealtimeHomeId = null;
      sharedRealtimeLite = false;
      sharedRealtimePluginSince = null;
      sessionsSnapshot = null;
      terminalsSnapshot = null;
    }, SHARED_STREAM_IDLE_CLOSE_MS);
  };

  /** Open (or keep) the stream of the active home; true when kept. */
  const ensureSharedRealtimeStream = (reconnect = false): boolean => {
    cancelIdleClose();
    const url = addCodexHomeToApiUrl("/api/sessions/stream");
    const lite = wantsLiteSharedStream();
    if (
      unsubscribeSharedRealtimeStream &&
      sharedRealtimeUrl === url &&
      sharedRealtimeLite === lite &&
      !reconnect
    ) {
      return true;
    }
    unsubscribeSharedRealtimeStream?.();
    sharedRealtimeUrl = url;
    sharedRealtimeLite = lite;
    sessionsSnapshot = null;
    terminalsSnapshot = null;
    // The home the stream's URL serves: agent and chat pages get the main
    // home's stream, so the main home's plugin events.
    const homeId = apiCodexHomeId();
    sharedRealtimeHomeId = homeId;
    let disconnected = false;

    // Keep a single local EventSource for global realtime state so two visible
    // pages do not exhaust the browser's per-origin connection budget.
    unsubscribeSharedRealtimeStream = createReconnectingEventSource({
      liveness: {
        armEvent: "heartbeat",
        events: SHARED_STREAM_EVENTS,
        staleAfterMs: SESSIONS_STREAM_STALE_MS,
      },
      // Plugin events resume from the subscribers' cursor on every reconnect.
      createUrl: () => {
        const since = pluginSinceFor(homeId);
        sharedRealtimePluginSince = since;
        const parsed = new URL(url, "http://codex-deck.local");
        parsed.searchParams.set(PLUGIN_SSE_SINCE_PARAM, since);
        if (lite) parsed.searchParams.set("sessions", "0");
        return `${parsed.pathname}${parsed.search}`;
      },
      onOpen: () => {
        if (!disconnected) return;
        disconnected = false;
        for (const subscriber of [...originsChangedSubscribers]) {
          subscriber();
        }
      },
      configure: (eventSource) => {
        eventSource.addEventListener("originsChanged", () => {
          for (const subscriber of [...originsChangedSubscribers]) {
            subscriber();
          }
        });
        eventSource.addEventListener(PLUGIN_SSE_EVENT, (event) => {
          const batch = parsePluginEventsBatch(event.data);
          if (!batch) return;
          sharedRealtimePluginSince = batch.cursor;
          for (const subscriber of [...pluginEventsSubscribers]) {
            if (subscriber.homeId !== homeId) continue;
            if (subscriber.heldBatches) subscriber.heldBatches.push(batch);
            else subscriber.options.onBatch(batch);
          }
        });
        eventSource.addEventListener("sessions", (event) => {
          const sessions = JSON.parse(event.data) as Session[];
          sessionsSnapshot = new Map(
            sessions.map((session) => [session.id, session]),
          );
          for (const subscriber of sessionsStreamSubscribers) {
            subscriber.onSessions(sessions);
          }
        });
        eventSource.addEventListener("hoverSettings", (event) => {
          lastHoverSettings = JSON.parse(
            event.data,
          ) as ConversationHoverSettings;
          for (const subscriber of hoverSettingsSubscribers) {
            subscriber.onSettings(lastHoverSettings);
          }
        });
        eventSource.addEventListener("sessionsUpdate", (event) => {
          const sessions = JSON.parse(event.data) as Session[];
          for (const session of sessions)
            sessionsSnapshot?.set(session.id, session);
          for (const subscriber of sessionsStreamSubscribers) {
            subscriber.onSessionsUpdate(sessions);
          }
        });
        eventSource.addEventListener("sessionsRemoved", (event) => {
          const payload = JSON.parse(event.data) as { sessionIds?: string[] };
          const sessionIds = Array.isArray(payload.sessionIds)
            ? payload.sessionIds
            : [];
          for (const sessionId of sessionIds)
            sessionsSnapshot?.delete(sessionId);
          for (const subscriber of sessionsStreamSubscribers) {
            subscriber.onSessionsRemoved(sessionIds);
          }
        });
        eventSource.addEventListener("skillsChanged", (event) => {
          const payload = JSON.parse(event.data) as { sessionId?: unknown };
          if (typeof payload.sessionId !== "string") {
            return;
          }
          for (const subscriber of sessionsStreamSubscribers) {
            subscriber.onSkillsChanged?.({ sessionId: payload.sessionId });
          }
        });
        eventSource.addEventListener("diffGuides", (event) => {
          const guides = JSON.parse(event.data);
          for (const subscriber of sessionsStreamSubscribers)
            subscriber.onDiffGuides?.(guides);
        });
        eventSource.addEventListener("codexAppServerEvent", (event) => {
          const payload = JSON.parse(event.data) as CodexAppServerEvent;
          for (const subscriber of sessionsStreamSubscribers) {
            subscriber.onCodexAppServerEvent?.(payload);
          }
          if (!payload.threadId) return;
          for (const subscriber of conversationAppServerSubscribers.get(
            payload.threadId,
          ) ?? []) {
            subscriber(payload);
          }
        });
        eventSource.addEventListener("terminals", (event) => {
          const terminals = JSON.parse(event.data) as TerminalSummary[];
          terminalsSnapshot = terminals;
          for (const subscriber of terminalsStreamSubscribers) {
            subscriber.onTerminals(terminals);
          }
        });
        eventSource.addEventListener("workflows", (event) => {
          const workflows = JSON.parse(event.data) as WorkflowSummary[];
          for (const subscriber of workflowsStreamSubscribers) {
            subscriber.onWorkflows(workflows);
          }
        });
        eventSource.addEventListener("workflowsUpdate", (event) => {
          const workflows = JSON.parse(event.data) as WorkflowSummary[];
          for (const subscriber of workflowsStreamSubscribers) {
            subscriber.onWorkflowsUpdate(workflows);
          }
        });
        eventSource.addEventListener("workflowsRemoved", (event) => {
          const payload = JSON.parse(event.data) as {
            workflowKeys?: string[];
          };
          const workflowKeys = Array.isArray(payload.workflowKeys)
            ? payload.workflowKeys
            : [];
          for (const subscriber of workflowsStreamSubscribers) {
            subscriber.onWorkflowsRemoved(workflowKeys);
          }
        });
      },
      onDisconnect: () => {
        disconnected = true;
        for (const subscriber of sessionsStreamSubscribers) {
          subscriber.onError?.();
        }
        for (const subscriber of hoverSettingsSubscribers) {
          subscriber.onError?.();
        }
        for (const subscriber of terminalsStreamSubscribers) {
          subscriber.onError?.();
        }
        for (const subscriber of workflowsStreamSubscribers) {
          subscriber.onError?.();
        }
        for (const subscriber of pluginEventsSubscribers) {
          if (subscriber.homeId === homeId)
            subscriber.options.onError?.(
              new Error("The realtime stream disconnected."),
            );
        }
      },
    });
    return false;
  };

  /**
   * Deliver what a subscriber missed before it joined the open stream: the
   * events after its cursor, then the stream batches held meanwhile (the hub
   * drops the ones it already has). If the fetch fails, reconnect so the
   * server replays from the subscribers' earliest cursor.
   */
  const catchUpPluginSubscriber = (subscriber: PluginEventsSubscriber) => {
    const held: PluginEventsResponse[] = [];
    subscriber.heldBatches = held;
    const current = () =>
      pluginEventsSubscribers.has(subscriber) &&
      subscriber.heldBatches === held;
    const params = new URLSearchParams({
      since: subscriber.options.since() ?? "",
      waitMs: "0",
    });
    void requestLocalJson<unknown>(
      `${PLUGIN_API_BASE}/events?${params.toString()}`,
      undefined,
      subscriber.homeId,
    )
      .then(toPluginEventsBatch, () => null)
      .then((batch) => {
        if (!current()) return;
        subscriber.heldBatches = null;
        if (!batch) {
          if (sharedRealtimeHomeId === subscriber.homeId)
            ensureSharedRealtimeStream(true);
          return;
        }
        subscriber.options.onBatch(batch);
        for (const next of held) {
          if (!pluginEventsSubscribers.has(subscriber)) return;
          subscriber.options.onBatch(next);
        }
      });
  };

  return {
    requestJson: requestLocalJson,
    subscribeConversationHoverSettings: (handlers) => {
      hoverSettingsSubscribers.add(handlers);
      if (lastHoverSettings) handlers.onSettings(lastHoverSettings);
      ensureSharedRealtimeStream();
      return () => {
        hoverSettingsSubscribers.delete(handlers);
        stopSharedRealtimeStreamIfIdle();
      };
    },
    subscribeOriginsChanged: (onChange) => {
      originsChangedSubscribers.add(onChange);
      ensureSharedRealtimeStream();
      return () => {
        originsChangedSubscribers.delete(onChange);
        stopSharedRealtimeStreamIfIdle();
      };
    },
    notifyConversationMutation: () => {},
    notifyWorkflowMutation: (workflowKey?: string | null) => {
      for (const wake of workflowWakeListeners) {
        wake();
      }
      for (const wake of workflowDaemonStatusWakeListeners) {
        wake();
      }
      if (workflowKey) {
        for (const wake of workflowDetailWakeListeners.get(workflowKey) ?? []) {
          wake();
        }
        return;
      }
      for (const listeners of workflowDetailWakeListeners.values()) {
        for (const wake of listeners) {
          wake();
        }
      }
    },

    subscribeSessionsStream(handlers: SessionsStreamHandlers): () => void {
      sessionsStreamSubscribers.add(handlers);
      ensureSharedRealtimeStream();
      if (sessionsSnapshot)
        handlers.onSessions([...sessionsSnapshot.values()], { replay: true });

      return () => {
        sessionsStreamSubscribers.delete(handlers);
        if (
          unsubscribeSharedRealtimeStream &&
          hasSharedRealtimeSubscribers() &&
          sharedRealtimeLite !== wantsLiteSharedStream()
        ) {
          ensureSharedRealtimeStream();
          return;
        }
        stopSharedRealtimeStreamIfIdle();
      };
    },

    subscribePluginEvents(options: PluginEventsSubscriptionOptions) {
      const subscriber: PluginEventsSubscriber = {
        homeId: apiCodexHomeId(options.homeId ?? getActiveCodexHomeId()),
        options,
        heldBatches: null,
      };
      pluginEventsSubscribers.add(subscriber);
      // A new connection replays from this subscriber's cursor. For an open
      // one at another position, fetch the gap once instead of reconnecting,
      // which would send the whole session list again (and throw away one
      // that may still be downloading).
      if (
        ensureSharedRealtimeStream() &&
        sharedRealtimeHomeId === subscriber.homeId &&
        sharedRealtimePluginSince !== (options.since() ?? "")
      )
        catchUpPluginSubscriber(subscriber);

      return () => {
        pluginEventsSubscribers.delete(subscriber);
        subscriber.heldBatches = null;
        stopSharedRealtimeStreamIfIdle();
      };
    },

    subscribeTerminalsStream(handlers: TerminalsStreamHandlers): () => void {
      terminalsStreamSubscribers.add(handlers);
      ensureSharedRealtimeStream();
      if (terminalsSnapshot) handlers.onTerminals(terminalsSnapshot);

      return () => {
        terminalsStreamSubscribers.delete(handlers);
        stopSharedRealtimeStreamIfIdle();
      };
    },

    subscribeWorkflowsStream(handlers: WorkflowsStreamHandlers): () => void {
      let workflows: WorkflowSummary[] = [];
      let previousPayload = "";

      const wakeWorkflowDetails = (workflowKeys: string[]) => {
        for (const workflowKey of workflowKeys) {
          for (const wake of workflowDetailWakeListeners.get(workflowKey) ??
            []) {
            wake();
          }
        }
      };

      const publishWorkflows = (nextWorkflows: WorkflowSummary[]) => {
        const sortedWorkflows = sortWorkflows(nextWorkflows);
        const nextPayload = JSON.stringify(sortedWorkflows);
        if (nextPayload === previousPayload) {
          return;
        }
        const changedWorkflowKeys = collectChangedWorkflowKeys(
          workflows,
          sortedWorkflows,
        );
        previousPayload = nextPayload;
        workflows = sortedWorkflows;
        handlers.onWorkflows(workflows);
        wakeWorkflowDetails(changedWorkflowKeys);
      };

      const applyWorkflowUpdates = (updates: WorkflowSummary[]) => {
        const workflowMap = new Map(
          workflows.map((workflow) => [workflow.key, workflow]),
        );
        for (const update of updates) {
          workflowMap.set(update.key, update);
        }
        publishWorkflows(Array.from(workflowMap.values()));
      };

      const applyWorkflowRemovals = (workflowKeys: string[]) => {
        if (workflowKeys.length === 0) {
          return;
        }
        const removedKeys = new Set(workflowKeys);
        publishWorkflows(
          workflows.filter((workflow) => !removedKeys.has(workflow.key)),
        );
      };

      const refreshWorkflows = async () => {
        try {
          const response = await requestLocalJson<{
            workflows: WorkflowSummary[];
          }>(`${WORKFLOW_ROUTES}/workflows`);
          const nextWorkflows = Array.isArray(response.workflows)
            ? response.workflows
            : [];
          publishWorkflows(nextWorkflows);
        } catch (error) {
          console.error(error);
          handlers.onError?.();
        }
      };

      const unregisterWake = registerWakeListener(workflowWakeListeners, () => {
        void refreshWorkflows();
      });
      const workflowSubscriber = {
        onWorkflows: publishWorkflows,
        onWorkflowsUpdate: applyWorkflowUpdates,
        onWorkflowsRemoved: applyWorkflowRemovals,
        onError: handlers.onError,
      };
      workflowsStreamSubscribers.add(workflowSubscriber);
      // An open connection sent its workflow list before this subscriber
      // joined; read it instead.
      if (ensureSharedRealtimeStream()) void refreshWorkflows();

      return () => {
        unregisterWake();
        workflowsStreamSubscribers.delete(workflowSubscriber);
        stopSharedRealtimeStreamIfIdle();
      };
    },

    subscribeCodexDeckUpdateOutput(
      handlers: CodexDeckUpdateOutputStreamHandlers,
    ): () => void {
      return createReconnectingEventSource({
        createUrl: () => "/api/codex-deck/update/stream",
        configure: (eventSource) => {
          eventSource.addEventListener("updateOutput", (event) => {
            handlers.onOutput(JSON.parse(event.data));
          });
        },
        onDisconnect: handlers.onError,
      });
    },

    subscribeWorkflowDaemonStatusStream(
      handlers: WorkflowDaemonStatusStreamHandlers,
    ): () => void {
      let previousPayload = "";
      const subscription = createWakeablePollingSubscription(async () => {
        try {
          const response = await requestLocalJson<WorkflowDaemonStatusResponse>(
            `${WORKFLOW_ROUTES}/workflows/daemon-status`,
          );
          const nextPayload = JSON.stringify(response);
          if (nextPayload === previousPayload) {
            return;
          }
          previousPayload = nextPayload;
          handlers.onDaemonStatus(response);
        } catch (error) {
          console.error(error);
          handlers.onError?.();
        }
      }, WORKFLOW_DAEMON_STATUS_POLL_INTERVAL_MS);
      const unregisterWake = registerWakeListener(
        workflowDaemonStatusWakeListeners,
        subscription.wake,
      );
      return () => {
        unregisterWake();
        subscription.unsubscribe();
      };
    },

    subscribeWorkflowDetailStream(
      workflowKey: string,
      handlers: WorkflowDetailStreamHandlers,
    ): () => void {
      let previousPayload = "";
      const subscription = createWakeablePollingSubscription(async () => {
        try {
          const response = await requestLocalJson<WorkflowDetailResponse>(
            `${WORKFLOW_ROUTES}/workflows/${encodeURIComponent(workflowKey)}`,
          );
          const nextPayload = JSON.stringify(response);
          if (nextPayload === previousPayload) {
            return;
          }
          previousPayload = nextPayload;
          handlers.onWorkflowDetail(response);
        } catch (error) {
          console.error(error);
          handlers.onError?.();
        }
      }, WORKFLOW_DETAIL_POLL_INTERVAL_MS);
      const unregisterWake = registerKeyedWakeListener(
        workflowDetailWakeListeners,
        workflowKey,
        subscription.wake,
      );
      return () => {
        unregisterWake();
        subscription.unsubscribe();
      };
    },

    subscribeConversationStream(
      sessionId: string,
      handlers: ConversationStreamHandlers,
      options: ConversationStreamSubscriptionOptions = {},
    ): () => void {
      let unregisterAppServerListener: (() => void) | null = null;

      if (options.onCodexAppServerEvent) {
        const listeners =
          conversationAppServerSubscribers.get(sessionId) ??
          new Set<(event: CodexAppServerEvent) => void>();
        listeners.add(options.onCodexAppServerEvent);
        conversationAppServerSubscribers.set(sessionId, listeners);
        ensureSharedRealtimeStream();
        unregisterAppServerListener = () => {
          listeners.delete(options.onCodexAppServerEvent!);
          if (listeners.size === 0) {
            conversationAppServerSubscribers.delete(sessionId);
          }
        };
      }

      const unsubscribeConversationStream = subscribeLocalConversation(
        sessionId,
        handlers,
        options,
      );

      return () => {
        unregisterAppServerListener?.();
        unsubscribeConversationStream();
        stopSharedRealtimeStreamIfIdle();
      };
    },

    subscribeTerminalStream(
      handlers: TerminalStreamHandlers,
      options: TerminalStreamSubscriptionOptions,
    ): () => void {
      let fromSeq = 0;
      return createReconnectingEventSource({
        createUrl: () => {
          const params = new URLSearchParams({
            fromSeq: String(fromSeq),
          });
          if (options.bootstrap) {
            params.set("bootstrap", "1");
          }
          if (options.clientId?.trim()) {
            params.set("clientId", options.clientId.trim());
          }
          return addCodexHomeToApiUrl(
            `${TERMINAL_ROUTES}/terminals/${encodeURIComponent(options.terminalId)}/stream?${params.toString()}`,
          );
        },
        configure: (eventSource) => {
          eventSource.addEventListener("terminal", (message) => {
            const event = parseTerminalEvent(message.data);
            // Bootstrap and reset are authoritative snapshots (their seq may
            // be lower after a backend restart). Ownership is idempotent and
            // shares its seq with the reset it follows.
            if (
              !event ||
              (event.type !== "bootstrap" &&
                event.type !== "reset" &&
                (event.type === "ownership"
                  ? event.seq < fromSeq
                  : event.seq <= fromSeq))
            ) {
              return;
            }
            fromSeq = event.seq;
            handlers.onEvent(event);
          });
        },
        onDisconnect: handlers.onError,
      });
    },
  };
}
