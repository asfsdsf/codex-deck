export const SESSION_PROCESS_PLUGIN_ID = "codex-deck.session-process";

/** The session-list slot this plugin draws its icon in. */
export const SESSION_STATUS_SLOT = "session-list.status";

/** Push topic: the held sessions of the home changed (a `HeldSessionList`). */
export const HELD_SESSIONS_CHANGED = "changed";

/**
 * A session Codex Deck's Codex app-server holds in this home: loaded there,
 * so it has Codex's writer lock and no other program can open the session.
 */
export interface HeldSession {
  sessionId: string;
  /**
   * "active": a turn runs; "stopping": stopped here and not unloaded yet;
   * "error": Codex reported a system error for it.
   */
  status: "idle" | "active" | "error" | "stopping";
}

export interface HeldSessionList {
  /** False when this Codex Deck process cannot tell (no app-server). */
  supported: boolean;
  sessions: HeldSession[];
}

/** The `codex-deck.session-process` service of a Codex home. */
export interface SessionProcessService {
  /** The held sessions; never starts the app-server. */
  list(): Promise<HeldSessionList>;
  /** Open the session in the app-server (Codex refuses if another program has it). */
  start(params: { sessionId: string }): Promise<HeldSessionList>;
  /** End its running turn and unload it; other sessions keep running. */
  stop(params: { sessionId: string }): Promise<HeldSessionList>;
}
