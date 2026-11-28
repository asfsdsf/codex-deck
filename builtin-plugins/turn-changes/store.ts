import type { TurnChangesSummary } from "./types";

export type TurnEntry =
  | { status: "loading" }
  | { status: "ready"; summary: TurnChangesSummary }
  | { status: "error" };

export interface TurnChangesStore {
  get(threadId: string, turnId: string): TurnEntry | undefined;
  /** Load the turn's summary unless it is loaded or loading. */
  ensure(threadId: string, turnId: string): void;
  subscribe(listener: () => void): () => void;
  /** Forget everything (after missed events); mounted cards reload. */
  clear(): void;
  dispose(): void;
}

/** Wait for cards of one render to ask together. */
const BATCH_DELAY_MS = 25;
/**
 * A turn whose end the rollout does not show yet (Codex writes it shortly
 * after the browser hears of it) is asked again after these delays.
 */
const RETRY_DELAYS_MS = [1_500, 3_000, 6_000, 12_000];

const keyOf = (threadId: string, turnId: string) => `${threadId}\n${turnId}`;

/**
 * Turn summaries for the conversation cards. Turns that ended never change,
 * so a summary is fetched once per turn; the turns of one render are fetched
 * in one service call per session.
 */
export function createTurnChangesStore(
  fetchTurns: (
    threadId: string,
    turnIds: string[],
  ) => Promise<TurnChangesSummary[]>,
): TurnChangesStore {
  let entries = new Map<string, TurnEntry>();
  const attempts = new Map<string, number>();
  const pending = new Map<string, Set<string>>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const listeners = new Set<() => void>();
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let generation = 0;

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const later = (fn: () => void, ms: number) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      fn();
    }, ms);
    timers.add(timer);
    return timer;
  };

  const retry = (threadId: string, turnId: string) => {
    const key = keyOf(threadId, turnId);
    const attempt = attempts.get(key) ?? 0;
    const delay = RETRY_DELAYS_MS[attempt];
    if (delay === undefined) return;
    attempts.set(key, attempt + 1);
    later(() => request(threadId, turnId), delay);
  };

  const flush = () => {
    flushTimer = null;
    const batch = [...pending.entries()];
    pending.clear();
    const current = generation;
    for (const [threadId, ids] of batch) {
      const turnIds = [...ids];
      fetchTurns(threadId, turnIds).then(
        (summaries) => {
          if (current !== generation) return;
          const byId = new Map(
            summaries.map((summary) => [summary.turnId, summary]),
          );
          for (const turnId of turnIds) {
            const summary = byId.get(turnId);
            entries.set(
              keyOf(threadId, turnId),
              summary ? { status: "ready", summary } : { status: "error" },
            );
            if (summary && !summary.ended) retry(threadId, turnId);
          }
          notify();
        },
        () => {
          if (current !== generation) return;
          for (const turnId of turnIds) {
            const key = keyOf(threadId, turnId);
            // Keep a summary from an earlier answer when a retry fails.
            if (entries.get(key)?.status !== "ready")
              entries.set(key, { status: "error" });
          }
          notify();
        },
      );
    }
  };

  const request = (threadId: string, turnId: string) => {
    let ids = pending.get(threadId);
    if (!ids) pending.set(threadId, (ids = new Set()));
    ids.add(turnId);
    flushTimer ??= later(flush, BATCH_DELAY_MS);
  };

  const stopTimers = () => {
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    flushTimer = null;
  };

  return {
    get: (threadId, turnId) => entries.get(keyOf(threadId, turnId)),
    ensure(threadId, turnId) {
      const key = keyOf(threadId, turnId);
      if (entries.has(key)) return;
      entries.set(key, { status: "loading" });
      request(threadId, turnId);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    clear() {
      generation += 1;
      stopTimers();
      pending.clear();
      attempts.clear();
      entries = new Map();
      notify();
    },
    dispose() {
      generation += 1;
      stopTimers();
      pending.clear();
      listeners.clear();
    },
  };
}

export interface TurnChangesSelection {
  threadId: string;
  /** null: the latest turn that changed files. */
  turnId: string | null;
  /** The file to show first; null shows the turn from the top. */
  path: string | null;
  /** Changes on every click, so clicking the same file scrolls again. */
  nonce: number;
}

export interface SelectionStore {
  get(): TurnChangesSelection | null;
  set(selection: Omit<TurnChangesSelection, "nonce">): void;
  subscribe(listener: () => void): () => void;
}

/** What the conversation card asked the right pane to show. */
export function createSelectionStore(): SelectionStore {
  let value: TurnChangesSelection | null = null;
  let nonce = 0;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(selection) {
      value = { ...selection, nonce: ++nonce };
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
