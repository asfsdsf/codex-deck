import type { HeldSession, HeldSessionList } from "./types";

/** The plugin's server, as the store asks it. */
export interface HeldSessionsSource {
  list(): Promise<HeldSessionList>;
  start(sessionId: string): Promise<HeldSessionList>;
  stop(sessionId: string): Promise<HeldSessionList>;
}

export type ProcessAction = "start" | "stop";

export interface HeldSessionsState {
  /** Null until the server first answers. */
  list: HeldSessionList | null;
  /** Sessions with a Start or Stop on its way from this page. */
  pending: ReadonlyMap<string, ProcessAction>;
}

export interface HeldSessionsStore {
  get(): HeldSessionsState;
  /** The first subscriber asks the server for the list. */
  subscribe(listener: () => void): () => void;
  /** A list the server pushed. */
  apply(list: HeldSessionList): void;
  /** Ask the server again (events were missed, the page came back). */
  refresh(): void;
  run(action: ProcessAction, sessionId: string): Promise<void>;
  held(sessionId: string): HeldSession | null;
}

/**
 * Which sessions this page's Codex home holds. Pushes and Start/Stop answers
 * replace the list; an asked-for list that arrives after either is dropped,
 * as it may be older.
 */
export function createHeldSessionsStore(
  source: HeldSessionsSource,
): HeldSessionsStore {
  let state: HeldSessionsState = { list: null, pending: new Map() };
  const listeners = new Set<() => void>();
  let version = 0;
  let asking = false;
  let askAgain = false;

  const set = (next: HeldSessionsState) => {
    state = next;
    for (const listener of [...listeners]) listener();
  };

  const apply = (list: HeldSessionList) => {
    version += 1;
    set({ ...state, list });
  };

  const refresh = () => {
    if (asking) {
      askAgain = true;
      return;
    }
    asking = true;
    const asked = version;
    source
      .list()
      .then(
        (list) => {
          if (version === asked) apply(list);
        },
        () => undefined,
      )
      .finally(() => {
        asking = false;
        if (askAgain && listeners.size > 0) {
          askAgain = false;
          refresh();
        }
      });
  };

  const setPending = (sessionId: string, action: ProcessAction | null) => {
    const pending = new Map(state.pending);
    if (action) pending.set(sessionId, action);
    else pending.delete(sessionId);
    set({ ...state, pending });
  };

  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1 && state.list === null) refresh();
      return () => {
        listeners.delete(listener);
      };
    },
    apply,
    refresh() {
      if (listeners.size > 0) refresh();
    },
    async run(action, sessionId) {
      setPending(sessionId, action);
      try {
        const list = await source[action](sessionId);
        apply(list);
      } finally {
        setPending(sessionId, null);
      }
    },
    held(sessionId) {
      return (
        state.list?.sessions.find((item) => item.sessionId === sessionId) ??
        null
      );
    },
  };
}
