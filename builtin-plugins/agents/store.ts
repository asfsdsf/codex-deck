import type {
  CodexWorktreeList,
  ConversationMessage,
  SessionCheckout,
} from "../../api/storage";
import { MAIN_CODEX_HOME_ID } from "../../web/codex-home-scope";
import type { AgentDraftSelection } from "../../plugin-sdk";
import { applyDraftSelection } from "./controls";
import { createPluginApi } from "../../web/deck-plugins-api";
import {
  getTransportConnection,
  subscribePluginEvents,
} from "../../web/transport";
import {
  AGENTS_PLUGIN_ID,
  AGENT_SESSION_CHANGED_EVENT,
  AGENT_SESSIONS_CHANGED_EVENT,
  sessionKey,
  type AgentConnectionInfo,
  type AgentDescriptor,
  type AgentHistoryResult,
  type AgentSessionChangedEvent,
  type AgentSessionsChangedEvent,
  type AgentSessionList,
  type AgentSessionResult,
  type AgentSessionSummary,
  type AgentSessionView,
  type AgentSessionsWatch,
  type AgentWatchResult,
  type AgentWorktreeStartResponse,
  type AgentWorktreeStartResult,
  type AgentsSettings,
  type AgentsState,
} from "./types";

const WATCH_WAIT_MS = 15_000;
const LOCAL_FALLBACK_SYNC_MS = 30_000;
// Pages of the agent's session list loaded on their own, so the list holds
// every session as Codex's does (100 sessions a page for most agents).
const MAX_LIST_PAGES = 20;
const RETRY_MS = 2_000;
/** Between earlier windows, so the page paints the newest messages first. */
const HISTORY_PAUSE_MS = 16;
const UNREVIEWED_KEY = "codex-deck.agents.unreviewed:";

function readUnreviewed(agentId: string): ReadonlySet<string> {
  try {
    const value = JSON.parse(
      localStorage.getItem(UNREVIEWED_KEY + agentId) ?? "[]",
    );
    return new Set(
      Array.isArray(value)
        ? value.filter((item) => typeof item === "string")
        : [],
    );
  } catch {
    return new Set();
  }
}

function writeUnreviewed(agentId: string, keys: ReadonlySet<string>): void {
  try {
    localStorage.setItem(UNREVIEWED_KEY + agentId, JSON.stringify([...keys]));
  } catch {
    // Private mode: unread marks last until the page closes.
  }
}

/** The Agents service of the main home, where agents run. */
const api = createPluginApi(MAIN_CODEX_HOME_ID);

export function callAgents<T>(
  method: string,
  params?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  return api.callService<T>(AGENTS_PLUGIN_ID, method, params, {
    pluginId: AGENTS_PLUGIN_ID,
    signal,
  });
}

export function loadAgentsState(): Promise<AgentsState> {
  return callAgents<AgentsState>("state");
}

export function saveAgentsSettings(
  settings: AgentsSettings,
): Promise<AgentsState> {
  return callAgents<AgentsState>("saveSettings", { settings });
}

const agentStartedListeners = new Set<(agentId: string) => void>();
const agentActivityListeners = new Set<(agentId: string) => void>();

/**
 * Hear when this page asks an agent home to start or to open a session: its
 * run status is about to change.
 */
export function onAgentActivity(
  listener: (agentId: string) => void,
): () => void {
  agentActivityListeners.add(listener);
  return () => agentActivityListeners.delete(listener);
}

/** `connect`: start the agent home's process if it is not up. */
function connectAgent(
  agentId: string,
  signal?: AbortSignal,
): Promise<AgentConnectionInfo> {
  const connecting = callAgents<AgentConnectionInfo>(
    "connect",
    { agentId },
    signal,
  );
  noteAgentActivity(agentId);
  return connecting;
}

function noteAgentActivity(agentId: string): void {
  for (const listener of [...agentActivityListeners]) listener(agentId);
}

/** `newSession` or `openSession`, told to the run status as it leaves. */
function askForSession(
  method: "newSession" | "openSession",
  params: { agentId: string } & Record<string, unknown>,
): Promise<AgentSessionResult> {
  const asking = callAgents<AgentSessionResult>(method, params);
  noteAgentActivity(params.agentId);
  // The status also changes when the answer is in.
  void asking.then(
    () => noteAgentActivity(params.agentId),
    () => noteAgentActivity(params.agentId),
  );
  return asking;
}

/**
 * Start an agent home's process by hand (the home picker's status button).
 * An open workspace of that home hears of it and loads what a failed start
 * left empty.
 */
export async function startAgentHome(agentId: string): Promise<void> {
  await connectAgent(agentId);
  for (const listener of [...agentStartedListeners]) listener(agentId);
}

export interface OpenSession {
  key: string;
  sessionId: string;
  cwd: string;
  /**
   * The session with the messages loaded so far, merged from watch updates.
   * They begin at `view.historyStart` (0: the first message); earlier ones
   * load in the background, as a Codex session's do.
   */
  view: AgentSessionView | null;
  loading: boolean;
  error: string | null;
  /**
   * Stopped here (closed on request, from this page or another): the page
   * shows it but does not open it again by itself; sending a message does.
   */
  stopped?: boolean;
}

export interface AgentsSnapshot {
  agent: AgentDescriptor | null;
  agentError: string | null;
  connection: AgentConnectionInfo | null;
  connecting: boolean;
  /** The agent refused until the user signs in. */
  needsSignIn: boolean;
  signingIn: boolean;
  list: AgentSessionList | null;
  listLoading: boolean;
  listError: string | null;
  open: OpenSession | null;
  /** The last action the agent did not take (send, stop, an option). */
  actionError: string | null;
  /**
   * Sessions whose turn ended while another one was shown: unread, as
   * Codex marks them, until opened (kept in this browser).
   */
  unreviewed: ReadonlySet<string>;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The index of the message with `sequence` in a list in order, or -1. */
function indexOfSequence(
  messages: readonly ConversationMessage[],
  sequence: number,
): number {
  let low = 0;
  let high = messages.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const found = messages[middle]!.sequence ?? 0;
    if (found === sequence) return middle;
    if (found < sequence) low = middle + 1;
    else high = middle - 1;
  }
  return -1;
}

function isStrictlySortedPositive(
  messages: readonly ConversationMessage[],
): boolean {
  let prev = 0;
  for (let i = 0; i < messages.length; i += 1) {
    const seq = messages[i]!.sequence ?? 0;
    if (seq <= prev) return false;
    prev = seq;
  }
  return true;
}

/**
 * Merge messages into a list in `sequence` order. A list may start past the
 * first message or miss some (earlier windows still loading); each message
 * keeps its latest `revision`.
 */
export function mergeMessages(
  current: readonly ConversationMessage[],
  incoming: readonly ConversationMessage[],
): ConversationMessage[] {
  if (incoming.length === 0) return current as ConversationMessage[];
  if (isStrictlySortedPositive(incoming)) {
    if (current.length === 0) return [...incoming];
    const firstIncoming = incoming[0]!.sequence!;
    const lastIncoming = incoming[incoming.length - 1]!.sequence!;
    const firstCurrent = current[0]!.sequence ?? 0;
    const lastCurrent = current[current.length - 1]!.sequence ?? 0;
    if (firstCurrent > 0 && lastIncoming < firstCurrent)
      return [...incoming, ...current];
    if (lastCurrent > 0 && firstIncoming > lastCurrent)
      return [...current, ...incoming];
  }
  const next = [...current];
  const added = new Map<number, ConversationMessage>();
  for (const item of incoming) {
    const sequence = item.sequence ?? 0;
    if (sequence <= 0) continue;
    const index = indexOfSequence(next, sequence);
    const known = index >= 0 ? next[index] : added.get(sequence);
    if (known && (known.revision ?? 0) > (item.revision ?? 0)) continue;
    if (index >= 0) next[index] = item;
    else added.set(sequence, item);
  }
  if (added.size === 0) return next;
  return [...next, ...added.values()].sort(
    (a, b) => (a.sequence ?? 0) - (b.sequence ?? 0),
  );
}

/**
 * A view from `watch` or an action, applied to the one a page holds. A new
 * transcript (`epoch`) starts over from its newest messages. Otherwise the
 * messages merge, and the page keeps where its messages begin: an action's
 * view (`reset` in the same epoch) carries only the newest messages, so
 * the page also keeps its place among message changes (`revision`).
 */
export function mergeView(
  current: AgentSessionView | null,
  update: AgentSessionView,
): AgentSessionView {
  if (!current || current.epoch !== update.epoch) return update;
  return {
    ...update,
    messages: mergeMessages(current.messages, update.messages),
    revision: update.reset ? current.revision : update.revision,
    historyStart: current.historyStart,
    totalMessages: Math.max(current.totalMessages, update.totalMessages),
  };
}

/**
 * One agent and home, as its workspace shows it. Agents run in the main
 * home's Codex Deck process, so every call goes there. An open session is
 * followed with long polls (`watch`), which work the same locally and
 * through the remote relay; every page watching it sees the same state.
 */
export class AgentsStore {
  private snapshot: AgentsSnapshot = {
    agent: null,
    agentError: null,
    connection: null,
    connecting: false,
    needsSignIn: false,
    signingIn: false,
    list: null,
    listLoading: false,
    listError: null,
    open: null,
    actionError: null,
    unreviewed: new Set(),
  };
  private readonly listeners = new Set<() => void>();
  private watchToken = 0;
  private watchAbort: AbortController | null = null;
  private sessionSyncInFlight = false;
  private sessionSyncQueued = false;
  private sessionSyncReopened = false;
  private sessionRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private historyToken = 0;
  private historyAbort: AbortController | null = null;
  private listWatchToken = 0;
  private listToken = 0;
  private listAbort: AbortController | null = null;
  private listWatchAbort: AbortController | null = null;
  private listWatchRevision: number | null = null;
  private listSyncInFlight = false;
  private listSyncQueued = false;
  private pluginCursor: string | undefined;
  private unsubscribePluginEvents: (() => void) | null = null;
  private fallbackSyncTimer: ReturnType<typeof setInterval> | null = null;
  /** Sessions the last session-list watch reported open. */
  private liveKeys = new Set<string>();
  private reopening: Promise<boolean> | null = null;
  private hiddenAt: number | null = null;
  private visible = true;
  /** Between `start` and `stop`; a stopped store keeps its state. */
  private active = false;
  private readonly startedByHand = (agentId: string): void => {
    if (agentId !== this.agentId) return;
    const { connection, listError, listLoading } = this.snapshot;
    if (!listLoading && (!connection || listError)) void this.refreshList();
  };

  /** `agentId` is the agent home. */
  constructor(readonly agentId: string) {
    this.snapshot.unreviewed = readUnreviewed(agentId);
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): AgentsSnapshot => this.snapshot;

  private set(patch: Partial<AgentsSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }

  private patchOpen(key: string, patch: Partial<OpenSession>): void {
    const open = this.snapshot.open;
    if (open?.key === key) this.set({ open: { ...open, ...patch } });
  }

  /** Follow the open session only while the page is visible. */
  setVisible(visible: boolean): void {
    if (visible === this.visible) return;
    this.visible = visible;
    if (visible) {
      this.startRealtime();
      this.startHistory();
      // Sessions started elsewhere (the agent's own CLI) show after a while
      // away, as a fresh list.
      if (this.hiddenAt !== null && Date.now() - this.hiddenAt > 30_000)
        void this.refreshList();
      this.hiddenAt = null;
    } else {
      this.hiddenAt = Date.now();
      this.stopRealtime();
      this.stopHistory();
    }
  }

  /**
   * Load the agent's details, start it and list its sessions; resume
   * following the open session. `stop` undoes only the following, so a
   * component that mounts twice (React's development mode) can start again.
   */
  async start(): Promise<void> {
    this.active = true;
    agentStartedListeners.add(this.startedByHand);
    this.startRealtime();
    this.startHistory();
    try {
      const state = await loadAgentsState();
      if (!this.active) return;
      const agent =
        state.agents.find((item) => item.id === this.agentId) ?? null;
      this.set({
        agent,
        agentError: agent ? null : "This agent home was removed.",
      });
      if (agent) await this.refreshList();
    } catch (error) {
      if (!this.active) return;
      this.set({ agentError: message(error) });
    }
  }

  /**
   * The agent's sessions: the first page, then the following ones on their
   * own (up to `MAX_LIST_PAGES`); `more` loads one page past that.
   */
  async refreshList(more = false): Promise<void> {
    this.listAbort?.abort();
    const abort = new AbortController();
    this.listAbort = abort;
    const token = ++this.listToken;
    await this.loadListPage(more, token, abort.signal);
    for (
      let pages = 1;
      pages < MAX_LIST_PAGES &&
      this.active &&
      token === this.listToken &&
      this.snapshot.list?.nextCursor &&
      !this.snapshot.listError;
      pages++
    )
      await this.loadListPage(true, token, abort.signal);
  }

  private async loadListPage(
    more: boolean,
    token: number,
    signal: AbortSignal,
  ): Promise<void> {
    const { agent } = this.snapshot;
    // The latest listing owns the spinner (an earlier one it replaced stops
    // quietly), so one that cannot run clears it.
    if (!agent) {
      this.set({ listLoading: false });
      return;
    }
    if (!agent.available) {
      this.set({ listLoading: false, listError: agent.unavailableReason });
      return;
    }
    const cursor = more ? this.snapshot.list?.nextCursor : null;
    this.set({ listLoading: true, listError: null });
    try {
      if (!this.snapshot.connection) {
        this.set({ connecting: true });
        const connection = await connectAgent(this.agentId, signal);
        if (!this.active || token !== this.listToken) return;
        this.set({ connection, connecting: false });
      }
      const page = await callAgents<AgentSessionList>(
        "listSessions",
        {
          agentId: this.agentId,
          ...(cursor ? { cursor } : {}),
        },
        signal,
      );
      if (!this.active || token !== this.listToken) return;
      if (page.needsSignIn) {
        this.set({
          listLoading: false,
          needsSignIn: true,
          listError: page.error ?? null,
        });
        return;
      }
      const current = this.snapshot.list?.sessions ?? [];
      const known = new Set(current.map((item) => item.key));
      const sessions =
        more && this.snapshot.list
          ? [
              ...current,
              ...page.sessions.filter((item) => !known.has(item.key)),
            ]
          : page.sessions;
      this.set({
        list: { ...page, sessions },
        listLoading: false,
        needsSignIn: false,
      });
    } catch (error) {
      if (signal.aborted || !this.active || token !== this.listToken) {
        this.set({ connecting: false });
        return;
      }
      this.set({
        listLoading: false,
        connecting: false,
        listError: message(error),
      });
    }
  }

  async signIn(methodId: string): Promise<void> {
    this.set({ signingIn: true, listError: null });
    try {
      const connection = await callAgents<AgentConnectionInfo>("authenticate", {
        agentId: this.agentId,
        methodId,
      });
      this.set({ connection, signingIn: false, needsSignIn: false });
      await this.refreshList();
    } catch (error) {
      this.set({ signingIn: false, listError: message(error) });
    }
  }

  private show(view: AgentSessionView): void {
    this.markUnreviewed([view.key], false);
    this.set({
      open: {
        key: view.key,
        sessionId: view.sessionId,
        cwd: view.cwd,
        view,
        loading: false,
        error: null,
      },
      actionError: null,
    });
    this.syncListEntry(view);
    this.startWatch(view.hasMore === true);
    this.startHistory();
  }

  /**
   * Apply a view of the open session (`mergeView`); a new transcript loads
   * its earlier messages again.
   */
  private applyView(
    key: string,
    update: AgentSessionView,
    patch: Partial<OpenSession> = {},
  ): void {
    const open = this.snapshot.open;
    if (open?.key !== key) return;
    const current = open.view;
    const patchChanged =
      (patch.error !== undefined && patch.error !== open.error) ||
      (patch.stopped !== undefined && patch.stopped !== open.stopped) ||
      (patch.loading !== undefined && patch.loading !== open.loading);
    if (
      current &&
      !patchChanged &&
      !update.reset &&
      update.messages.length === 0 &&
      update.epoch === current.epoch &&
      update.version === current.version &&
      update.revision === current.revision &&
      update.status === current.status &&
      update.error === current.error
    ) {
      return;
    }
    const view = mergeView(current, update);
    this.set({ open: { ...open, ...patch, view } });
    if (view.epoch !== current?.epoch) this.startHistory();
  }

  private stopHistory(): void {
    this.historyToken += 1;
    this.historyAbort?.abort();
    this.historyAbort = null;
  }

  /** Load the open session's earlier messages, a window at a time. */
  private startHistory(): void {
    this.stopHistory();
    if (!this.visible || !this.active) return;
    const view = this.snapshot.open?.view;
    if (!view || view.historyStart <= 0) return;
    const token = this.historyToken;
    const abort = new AbortController();
    this.historyAbort = abort;
    void this.historyLoop(token, abort.signal);
  }

  private async historyLoop(token: number, signal: AbortSignal): Promise<void> {
    while (token === this.historyToken && this.active && this.visible) {
      const open = this.snapshot.open;
      const view = open?.view;
      if (!open || !view || view.historyStart <= 0) return;
      try {
        const window = await callAgents<AgentHistoryResult>(
          "history",
          {
            key: open.key,
            before: view.historyStart,
          },
          signal,
        );
        if (token !== this.historyToken || signal.aborted) return;
        const latest = this.snapshot.open;
        // Not open any more, or a new transcript: `watch` starts over.
        if (
          "missing" in window ||
          latest?.key !== open.key ||
          !latest.view ||
          latest.view.epoch !== window.epoch
        )
          return;
        const before = latest.view.historyStart;
        if (window.historyStart !== 0 && window.historyStart >= before) return;
        this.patchOpen(open.key, {
          view: {
            ...latest.view,
            messages: mergeMessages(latest.view.messages, window.messages),
            historyStart: window.historyStart,
            totalMessages: Math.max(
              latest.view.totalMessages,
              window.totalMessages,
            ),
          },
        });
      } catch {
        if (token !== this.historyToken || signal.aborted) return;
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
        continue;
      }
      await new Promise((resolve) => setTimeout(resolve, HISTORY_PAUSE_MS));
    }
  }

  /**
   * The agent wants a sign-in: show its methods (they come with the
   * connection) instead of an error.
   */
  private async askSignIn(error: string): Promise<void> {
    this.set({ needsSignIn: true, listError: error, actionError: null });
    if (this.snapshot.connection?.authMethods.length) return;
    try {
      const connection = await connectAgent(this.agentId);
      this.set({ connection });
    } catch {
      // The sign-in note already says what is wrong.
    }
  }

  /** Start a session in a project folder; null with `actionError` set. */
  async newSession(
    cwd: string,
    checkout?: SessionCheckout,
    beforeShow?: (view: AgentSessionView) => void,
  ): Promise<AgentSessionView | null> {
    try {
      const result = await askForSession("newSession", {
        agentId: this.agentId,
        cwd,
        ...(checkout ? { checkout } : {}),
      });
      if ("needsSignIn" in result) {
        await this.askSignIn(result.error);
        return null;
      }
      // The external store can render immediately. Let the composer adopt
      // the draft before the first render with the new session key.
      beforeShow?.(result);
      this.show(result);
      return result;
    } catch (error) {
      this.set({ actionError: message(error) });
      return null;
    }
  }

  /** Keep the new session and the user's message if ACP rejects an override. */
  async configureDraft(
    created: AgentSessionView,
    selection: AgentDraftSelection,
  ): Promise<boolean> {
    const current = () =>
      this.active &&
      this.snapshot.open?.key === created.key &&
      this.snapshot.open.view?.epoch === created.epoch &&
      !this.snapshot.open.stopped;
    try {
      await applyDraftSelection(created, selection, async (method, params) => {
        if (!current()) throw new Error("The open session changed.");
        const updated = await callAgents<AgentSessionView>(method, {
          key: created.key,
          ...params,
        });
        if (
          !current() ||
          updated.key !== created.key ||
          updated.epoch !== created.epoch
        )
          throw new Error("The open session changed.");
        this.applyView(created.key, updated);
        return updated;
      });
      return current();
    } catch (error) {
      if (current())
        this.reportError(
          message(error) +
            " Your message was not sent. Check the session controls and send again.",
        );
      return false;
    }
  }

  async listWorktrees(
    sessionId: string | null,
    cwd: string | null,
  ): Promise<CodexWorktreeList> {
    return callAgents<CodexWorktreeList>("listWorktrees", {
      agentId: this.agentId,
      ...(sessionId ? { sessionId } : {}),
      ...(cwd ? { cwd } : {}),
    });
  }

  async startWorktree(
    sessionId: string,
    currentCwd: string | null,
  ): Promise<AgentWorktreeStartResult> {
    const asking = callAgents<AgentWorktreeStartResponse>("startWorktree", {
      agentId: this.agentId,
      sessionId,
      ...(currentCwd ? { currentCwd } : {}),
    });
    noteAgentActivity(this.agentId);
    void asking.then(
      () => noteAgentActivity(this.agentId),
      () => noteAgentActivity(this.agentId),
    );
    const result = await asking;
    if ("needsSignIn" in result) {
      await this.askSignIn(result.error);
      throw new Error(result.error);
    }
    this.show(result.session);
    return result;
  }

  async removeWorktree(
    sessionId: string | null,
    root: string,
    currentCwd: string | null,
  ): Promise<{ message: string }> {
    return callAgents<{ message: string }>("removeWorktree", {
      agentId: this.agentId,
      ...(sessionId ? { sessionId } : {}),
      root,
      ...(currentCwd ? { currentCwd } : {}),
    });
  }

  clearError(): void {
    if (this.snapshot.actionError) this.set({ actionError: null });
  }

  async openSession(
    target: Pick<AgentSessionSummary, "sessionId" | "cwd">,
  ): Promise<void> {
    const key = sessionKey(this.agentId, target.sessionId);
    this.stopWatch();
    this.stopHistory();
    this.set({
      open: {
        key,
        sessionId: target.sessionId,
        cwd: target.cwd,
        view: null,
        loading: true,
        error: null,
      },
      actionError: null,
    });
    try {
      const result = await askForSession("openSession", {
        agentId: this.agentId,
        sessionId: target.sessionId,
        cwd: target.cwd,
      });
      if ("needsSignIn" in result) {
        this.patchOpen(key, { loading: false, error: result.error });
        await this.askSignIn(result.error);
        return;
      }
      if (this.snapshot.open?.key === key) this.show(result);
    } catch (error) {
      this.patchOpen(key, { loading: false, error: message(error) });
    }
  }

  /**
   * Open the shown session again if it was stopped (sending a message to it,
   * or it was started from elsewhere). False when it could not be opened.
   */
  private reopenStopped(): Promise<boolean> {
    if (!this.snapshot.open?.stopped) return Promise.resolve(true);
    this.reopening ??= this.reopenNow().finally(() => {
      this.reopening = null;
    });
    return this.reopening;
  }

  private async reopenNow(): Promise<boolean> {
    const open = this.snapshot.open;
    if (!open?.stopped) return true;
    try {
      const result = await askForSession("openSession", {
        agentId: this.agentId,
        sessionId: open.sessionId,
        cwd: open.cwd,
      });
      if ("needsSignIn" in result) {
        this.patchOpen(open.key, { error: result.error });
        await this.askSignIn(result.error);
        return false;
      }
      if (this.snapshot.open?.key !== open.key) return false;
      this.applyView(open.key, result, { stopped: false, error: null });
      this.startWatch();
      return true;
    } catch (error) {
      this.set({ actionError: message(error) });
      return false;
    }
  }

  /** Back to the empty workspace (a new session's form). */
  closeView(): void {
    this.stopWatch();
    this.stopHistory();
    this.set({ open: null, actionError: null });
  }

  private usesLocalPush(): boolean {
    return getTransportConnection() === "local";
  }

  /**
   * Follow session and open-list changes: in local mode subscribe to push
   * events over the shared SSE stream (zero extra HTTP/1.1 slots), and in
   * remote mode use the existing 15s long-poll loops through the relay.
   */
  private startRealtime(): void {
    if (!this.visible || !this.active) return;
    if (!this.usesLocalPush()) {
      this.stopLocalPush();
      this.startWatch();
      this.startListWatch();
      return;
    }
    this.stopRemoteLoops();
    if (!this.unsubscribePluginEvents) {
      this.unsubscribePluginEvents = subscribePluginEvents({
        homeId: MAIN_CODEX_HOME_ID,
        since: () => this.pluginCursor,
        onBatch: (batch) => {
          const initial = this.pluginCursor === undefined;
          this.pluginCursor = batch.cursor;
          if (initial || batch.reset) {
            this.triggerListSync();
            if (this.snapshot.open?.view) this.triggerSessionSync();
            return;
          }
          let syncSession = false;
          let syncList = false;
          const open = this.snapshot.open;
          for (const event of batch.events) {
            if (
              event.name === AGENT_SESSION_CHANGED_EVENT &&
              open?.view &&
              event.payload &&
              typeof event.payload === "object"
            ) {
              const payload =
                event.payload as unknown as AgentSessionChangedEvent;
              if (
                payload.key === open.key &&
                (payload.closed ||
                  payload.epoch !== open.view.epoch ||
                  payload.version > open.view.version ||
                  payload.revision > open.view.revision)
              ) {
                syncSession = true;
              }
            } else if (
              event.name === AGENT_SESSIONS_CHANGED_EVENT &&
              event.payload &&
              typeof event.payload === "object"
            ) {
              const payload =
                event.payload as unknown as AgentSessionsChangedEvent;
              if (
                payload.agentId === this.agentId &&
                payload.revision !== this.listWatchRevision
              ) {
                syncList = true;
              }
            }
          }
          if (syncList) this.triggerListSync();
          if (syncSession) this.triggerSessionSync();
        },
      });
    }
    if (!this.fallbackSyncTimer) {
      this.fallbackSyncTimer = setInterval(() => {
        if (!this.active || !this.visible) return;
        this.triggerListSync();
        if (this.snapshot.open?.view && !this.snapshot.open.stopped)
          this.triggerSessionSync();
      }, LOCAL_FALLBACK_SYNC_MS);
    }
    this.triggerListSync();
    if (this.snapshot.open?.view) this.triggerSessionSync();
  }

  private stopRealtime(): void {
    this.stopLocalPush();
    this.stopRemoteLoops();
  }

  private stopLocalPush(): void {
    this.unsubscribePluginEvents?.();
    this.unsubscribePluginEvents = null;
    if (this.fallbackSyncTimer) {
      clearInterval(this.fallbackSyncTimer);
      this.fallbackSyncTimer = null;
    }
  }

  private stopRemoteLoops(): void {
    this.stopWatch();
    this.stopListWatch();
  }

  private stopWatch(): void {
    this.watchToken += 1;
    this.sessionSyncInFlight = false;
    this.sessionSyncQueued = false;
    this.sessionSyncReopened = false;
    if (this.sessionRetryTimer) {
      clearTimeout(this.sessionRetryTimer);
      this.sessionRetryTimer = null;
    }
    this.watchAbort?.abort();
    this.watchAbort = null;
  }

  private startWatch(syncNow = true): void {
    this.stopWatch();
    const open = this.snapshot.open;
    if (!open?.view || !this.visible || !this.active) return;
    if (this.usesLocalPush()) {
      if (!this.unsubscribePluginEvents) {
        this.startRealtime();
      } else if (syncNow) {
        this.triggerSessionSync();
      }
      return;
    }
    const token = this.watchToken;
    const abort = new AbortController();
    this.watchAbort = abort;
    void this.watchLoop(open.key, token, abort.signal);
  }

  private triggerSessionSync(): void {
    if (!this.active || !this.visible || !this.usesLocalPush()) return;
    const open = this.snapshot.open;
    if (!open?.view) return;
    if (this.sessionSyncInFlight) {
      this.sessionSyncQueued = true;
      return;
    }
    if (this.sessionRetryTimer) {
      clearTimeout(this.sessionRetryTimer);
      this.sessionRetryTimer = null;
    }
    const token = this.watchToken;
    const key = open.key;
    const abort = new AbortController();
    this.watchAbort = abort;
    this.sessionSyncInFlight = true;
    this.sessionSyncQueued = false;
    void this.syncOpenSessionLoop(key, token, abort.signal);
  }

  private async syncOpenSessionLoop(
    key: string,
    token: number,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      for (;;) {
        if (token !== this.watchToken || !this.active || !this.visible) return;
        const current = this.snapshot.open;
        if (!current || current.key !== key || !current.view) return;
        this.sessionSyncQueued = false;
        const update = await callAgents<AgentWatchResult>(
          "watch",
          {
            key,
            epoch: current.view.epoch,
            revision: current.view.revision,
            version: current.view.version,
            waitMs: 0,
          },
          signal,
        );
        if (token !== this.watchToken || signal.aborted) return;
        if ("missing" in update && update.stopped) {
          this.patchOpen(key, { stopped: true, error: null });
          return;
        }
        if ("missing" in update) {
          if (this.sessionSyncReopened) {
            this.patchOpen(key, {
              error: "This session is no longer open here.",
            });
            return;
          }
          this.sessionSyncReopened = true;
          const result = await askForSession("openSession", {
            agentId: this.agentId,
            sessionId: current.sessionId,
            cwd: current.cwd,
          });
          if (token !== this.watchToken || signal.aborted) return;
          if ("needsSignIn" in result) {
            this.patchOpen(key, { error: result.error });
            await this.askSignIn(result.error);
            return;
          }
          this.applyView(key, result, { error: null });
          if (result.hasMore || this.sessionSyncQueued) continue;
          return;
        }
        const latest = this.snapshot.open;
        if (!latest || latest.key !== key || !latest.view) return;
        this.applyView(key, update, { error: null });
        this.syncListEntry(update);
        this.sessionSyncReopened = false;
        if (update.hasMore || this.sessionSyncQueued) continue;
        return;
      }
    } catch (error) {
      if (token !== this.watchToken || signal.aborted) return;
      this.patchOpen(key, { error: message(error) });
      this.sessionRetryTimer = setTimeout(() => {
        this.sessionRetryTimer = null;
        if (token === this.watchToken && this.active && this.visible)
          this.triggerSessionSync();
      }, RETRY_MS);
    } finally {
      if (token === this.watchToken) {
        this.sessionSyncInFlight = false;
        if (this.watchAbort?.signal === signal) this.watchAbort = null;
      }
    }
  }

  private async watchLoop(
    key: string,
    token: number,
    signal: AbortSignal,
  ): Promise<void> {
    let reopened = false;
    while (token === this.watchToken && this.active) {
      const current = this.snapshot.open;
      if (!current || current.key !== key || !current.view) return;
      try {
        const update = await callAgents<AgentWatchResult>(
          "watch",
          {
            key,
            epoch: current.view.epoch,
            revision: current.view.revision,
            version: current.view.version,
            waitMs: WATCH_WAIT_MS,
          },
          signal,
        );
        if (token !== this.watchToken) return;
        if ("missing" in update && update.stopped) {
          // Stopped on request: leave it closed until the user sends again.
          this.patchOpen(key, { stopped: true, error: null });
          return;
        }
        if ("missing" in update) {
          // The agent stopped while idle (or Codex Deck restarted): open the
          // session again, once; the agent sends its history again.
          if (reopened) {
            this.patchOpen(key, {
              error: "This session is no longer open here.",
            });
            return;
          }
          reopened = true;
          const result = await askForSession("openSession", {
            agentId: this.agentId,
            sessionId: current.sessionId,
            cwd: current.cwd,
          });
          if (token !== this.watchToken) return;
          if ("needsSignIn" in result) {
            this.patchOpen(key, { error: result.error });
            await this.askSignIn(result.error);
            return;
          }
          this.applyView(key, result, { error: null });
          continue;
        }
        const latest = this.snapshot.open;
        if (!latest || latest.key !== key || !latest.view) return;
        this.applyView(key, update, { error: null });
        this.syncListEntry(update);
        reopened = false;
      } catch (error) {
        if (token !== this.watchToken || signal.aborted) return;
        this.patchOpen(key, { error: message(error) });
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      }
    }
  }

  /** Keep the open session's row (title, working dot) in step with it. */
  private syncListEntry(view: AgentSessionView): void {
    const list = this.snapshot.list;
    if (!list) return;
    const running = view.status === "running";
    const index = list.sessions.findIndex((item) => item.key === view.key);
    if (index < 0) {
      this.set({
        list: {
          ...list,
          sessions: [
            {
              key: view.key,
              sessionId: view.sessionId,
              cwd: view.cwd,
              ...(view.worktreeParent
                ? { worktreeParent: view.worktreeParent }
                : {}),
              title: view.title,
              updatedAt: new Date().toISOString(),
              open: true,
              running,
            },
            ...list.sessions,
          ],
        },
      });
      return;
    }
    const entry = list.sessions[index]!;
    if (
      entry.title === (view.title ?? entry.title) &&
      entry.running === running
    )
      return;
    const sessions = [...list.sessions];
    sessions[index] = {
      ...entry,
      title: view.title ?? entry.title,
      running,
      ...(entry.running && !running
        ? { updatedAt: new Date().toISOString() }
        : {}),
    };
    this.set({ list: { ...list, sessions } });
  }

  private async act<T>(
    method: string,
    params: Record<string, unknown>,
  ): Promise<T | null> {
    const open = this.snapshot.open;
    if (!open) return null;
    try {
      const result = await callAgents<T>(method, { key: open.key, ...params });
      this.set({ actionError: null });
      if (result && typeof result === "object" && "epoch" in result) {
        const latest = this.snapshot.open;
        if (latest?.key === open.key && latest.view)
          this.applyView(open.key, result as unknown as AgentSessionView);
      }
      return result;
    } catch (error) {
      this.set({ actionError: message(error) });
      return null;
    }
  }

  /**
   * Send a message; while a turn runs the agent's session queues it. Null
   * when it failed, else the queued message's id (null id: it started now).
   */
  async prompt(
    text: string,
    images: { data: string; mimeType: string }[] = [],
  ): Promise<{ queued: string | null } | null> {
    if (!(await this.reopenStopped())) return null;
    const result = await this.act<{ ok: true; queued?: string | null }>(
      "prompt",
      { text, images },
    );
    return result ? { queued: result.queued ?? null } : null;
  }

  /** Show a failure of the page's own (such as copying) where action errors show. */
  reportError(text: string): void {
    this.set({ actionError: text });
  }

  /**
   * Codex's Steer: into the running turn now (the agent may keep it for
   * right after the turn); idle, a plain send. Null when it failed.
   */
  async steer(
    text: string,
    images: { data: string; mimeType: string }[] = [],
  ): Promise<{ queued: string | null; steered: string | null } | null> {
    if (!(await this.reopenStopped())) return null;
    const result = await this.act<{
      ok: true;
      queued?: string | null;
      steered?: string | null;
    }>("steer", { text, images });
    return result
      ? { queued: result.queued ?? null, steered: result.steered ?? null }
      : null;
  }

  cancel(): Promise<unknown> {
    return this.act("cancel", {});
  }

  cancelQueued(id: string): Promise<unknown> {
    return this.act("cancelQueued", { id });
  }

  async editQueued(id: string, text: string): Promise<boolean> {
    return (await this.act("editQueued", { id, text })) !== null;
  }

  moveQueued(id: string, direction: "up" | "down"): Promise<unknown> {
    return this.act("moveQueued", { id, direction });
  }

  sendQueuedNow(id: string): Promise<unknown> {
    return this.act("sendQueuedNow", { id });
  }

  respondPermission(requestId: string, optionId: string): Promise<unknown> {
    return this.act("respondPermission", { requestId, optionId });
  }

  setMode(modeId: string): Promise<unknown> {
    return this.act("setMode", { modeId });
  }

  setModel(modelId: string): Promise<unknown> {
    return this.act("setModel", { modelId });
  }

  setConfigOption(configId: string, value: string | boolean): Promise<unknown> {
    return this.act("setConfigOption", { configId, value });
  }

  /** Let Codex Deck approve every permission request of this session. */
  setAutoApprove(on: boolean): Promise<unknown> {
    return this.act("setAutoApprove", { on });
  }

  /** Stop following the open session (the workspace closed). */
  stop(): void {
    this.active = false;
    agentStartedListeners.delete(this.startedByHand);
    this.listAbort?.abort();
    this.listAbort = null;
    this.stopRealtime();
    this.stopHistory();
  }

  private stopListWatch(): void {
    this.listWatchToken += 1;
    this.listSyncInFlight = false;
    this.listSyncQueued = false;
    this.listWatchAbort?.abort();
    this.listWatchAbort = null;
  }

  /** Follow the agent home's open sessions (running, titles, approvals). */
  private startListWatch(): void {
    this.stopListWatch();
    if (!this.visible || !this.active) return;
    if (this.usesLocalPush()) {
      this.triggerListSync();
      return;
    }
    const token = this.listWatchToken;
    const abort = new AbortController();
    this.listWatchAbort = abort;
    void this.listWatchLoop(token, abort.signal);
  }

  private triggerListSync(): void {
    if (!this.active || !this.visible || !this.usesLocalPush()) return;
    if (this.listSyncInFlight) {
      this.listSyncQueued = true;
      return;
    }
    const token = this.listWatchToken;
    const abort = new AbortController();
    this.listWatchAbort = abort;
    this.listSyncInFlight = true;
    this.listSyncQueued = false;
    void this.syncSessionsLoop(token, abort.signal);
  }

  private async syncSessionsLoop(
    token: number,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      for (;;) {
        if (token !== this.listWatchToken || !this.active || !this.visible)
          return;
        this.listSyncQueued = false;
        const update: AgentSessionsWatch = await callAgents<AgentSessionsWatch>(
          "watchSessions",
          {
            agentId: this.agentId,
            revision: this.listWatchRevision,
            waitMs: 0,
          },
          signal,
        );
        if (token !== this.listWatchToken || signal.aborted) return;
        this.listWatchRevision = update.revision;
        this.applyLiveSessions(update.sessions);
        if (!this.listSyncQueued) return;
      }
    } catch {
      // The next push event or fallback sync retries quietly.
    } finally {
      if (token === this.listWatchToken) {
        this.listSyncInFlight = false;
        if (this.listWatchAbort?.signal === signal) this.listWatchAbort = null;
      }
    }
  }

  private async listWatchLoop(
    token: number,
    signal: AbortSignal,
  ): Promise<void> {
    let revision: number | null = null;
    while (token === this.listWatchToken && this.active) {
      try {
        const update: AgentSessionsWatch = await callAgents<AgentSessionsWatch>(
          "watchSessions",
          { agentId: this.agentId, revision, waitMs: WATCH_WAIT_MS },
          signal,
        );
        if (token !== this.listWatchToken) return;
        revision = update.revision;
        this.applyLiveSessions(update.sessions);
      } catch {
        if (token !== this.listWatchToken || signal.aborted) return;
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      }
    }
  }

  /** Merge the open sessions' rows into the list; new ones go on top. */
  private applyLiveSessions(sessions: readonly AgentSessionSummary[]): void {
    const list = this.snapshot.list;
    const live = new Map(sessions.map((item) => [item.key, item]));
    const finished: string[] = [];
    let changed = false;
    const rows = (list?.sessions ?? []).map((entry) => {
      const current = live.get(entry.key);
      if (current) {
        live.delete(entry.key);
        if (entry.running && !current.running) finished.push(entry.key);
        const next: AgentSessionSummary = {
          ...entry,
          ...(current.worktreeParent
            ? { worktreeParent: current.worktreeParent }
            : {}),
          title: current.title ?? entry.title,
          updatedAt: current.updatedAt ?? entry.updatedAt,
          open: true,
          running: current.running,
          waiting: current.waiting ?? 0,
        };
        if (
          next.title !== entry.title ||
          next.updatedAt !== entry.updatedAt ||
          next.worktreeParent !== entry.worktreeParent ||
          next.running !== entry.running ||
          (next.waiting ?? 0) !== (entry.waiting ?? 0) ||
          !entry.open
        )
          changed = true;
        return next;
      }
      if (
        entry.open ||
        (this.liveKeys.has(entry.key) && (entry.running || entry.waiting))
      ) {
        // Closed here (Stop, or the agent stopped): no longer open or working.
        changed = true;
        if (entry.running) finished.push(entry.key);
        return { ...entry, open: false, running: false, waiting: 0 };
      }
      return entry;
    });
    // The shown session was stopped and is open again (started elsewhere).
    const shownOpen = this.snapshot.open;
    if (
      shownOpen?.stopped &&
      sessions.some((item) => item.key === shownOpen.key)
    )
      void this.reopenStopped();
    const added = [...live.values()];
    this.liveKeys = new Set(sessions.map((item) => item.key));
    const shown = this.snapshot.open?.key;
    const unread = finished.filter((key) => key !== shown || !this.visible);
    if (unread.length) this.markUnreviewed(unread, true);
    if (list && (changed || added.length))
      this.set({ list: { ...list, sessions: [...added, ...rows] } });
  }

  /** Mark sessions unread (as a finished turn does) or read. */
  markUnreviewed(keys: readonly string[], unread: boolean): void {
    const next = new Set(this.snapshot.unreviewed);
    for (const key of keys) {
      if (unread) next.add(key);
      else next.delete(key);
    }
    if (next.size === this.snapshot.unreviewed.size) {
      let same = true;
      for (const key of next)
        if (!this.snapshot.unreviewed.has(key)) same = false;
      if (same) return;
    }
    writeUnreviewed(this.agentId, next);
    this.set({ unreviewed: next });
  }
}
