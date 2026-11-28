/**
 * Ingest: turns Codex Deck's own signals (app-server events, the session
 * watcher, manual actions in the HTTP layer, thread replacement in the send
 * route, turn ends appended to rollouts) into catalog events on the plugin bus.
 *
 * Thread, turn and session events are for plugins only (`client: false`);
 * browsers already receive those through the conversation and sessions
 * streams. Turn starts and ends are deduplicated by (threadId, turnId), so a
 * turn ends once even when several sources report it.
 */
import { open } from "node:fs/promises";
import type { CodexAppServerEvent } from "../storage/runtime";
import type { PluginHost } from "./host";
import type { Json, PluginEventMap, ThreadTurnEnd } from "./types";

/** Remembered (threadId, turnId) keys and per-thread statuses. */
export const INGEST_MEMORY_LIMIT = 4096;

export type TurnEndStatus = "completed" | "failed" | "interrupted";

export interface PluginSessionChange {
  added?: readonly string[];
  updated?: readonly string[];
  removed?: readonly string[];
}

export interface PluginIngest {
  /** Every event passed to create-server's `emitAppServerEvent`. */
  appServerEvent(event: CodexAppServerEvent): void;
  /** Session list changes: `session/added|updated|removed`. */
  sessionsChanged(change: PluginSessionChange): void;
  /**
   * Diff a full session list against the previous call and publish the
   * changes. The first call only records the baseline. Use this or
   * `sessionsChanged`, not both, for the same source.
   */
  sessionsListed<S extends { id: string }>(sessions: readonly S[]): void;
  /** A user acted on a thread by hand (send, interrupt, compact, toggle, ...). */
  manualAction(threadId: string, kind: string): void;
  /** The send route moved an empty session to a new thread. */
  threadReplaced(threadId: string, replacedThreadId: string): void;
  /** A turn end from another source (for example a rollout file); deduplicated. */
  turnEnded(
    end: Omit<ThreadTurnEnd, "at"> & { at?: number; status: TurnEndStatus },
  ): boolean;
}

export interface PluginIngestOptions {
  now?: () => number;
  memoryLimit?: number;
}

/** Insertion-ordered set that forgets its oldest keys beyond a limit. */
class BoundedKeys {
  private keys = new Set<string>();
  constructor(private limit: number) {}
  has(key: string): boolean {
    return this.keys.has(key);
  }
  /** Returns false when the key was already present. */
  add(key: string): boolean {
    if (this.keys.has(key)) return false;
    this.keys.add(key);
    if (this.keys.size > this.limit) {
      const oldest = this.keys.values().next().value;
      if (oldest !== undefined) this.keys.delete(oldest);
    }
    return true;
  }
}

const turnKey = (threadId: string, turnId: string) =>
  `${threadId}\u0000${turnId}`;

const INTERACTION_KINDS: Record<
  string,
  PluginEventMap["thread/interactions-changed"]["kind"]
> = {
  approval_requests_changed: "approval",
  user_input_requests_changed: "user-input",
  elicitation_requests_changed: "elicitation",
};

function isTurnEndStatus(value: unknown): value is TurnEndStatus {
  return value === "completed" || value === "failed" || value === "interrupted";
}

function ids(value: readonly string[] | undefined): string[] {
  return [
    ...new Set(
      (value ?? []).filter((id) => typeof id === "string" && id.length > 0),
    ),
  ];
}

export function createPluginIngest(
  host: PluginHost | (() => PluginHost),
  options: PluginIngestOptions = {},
): PluginIngest {
  let resolveHost: () => PluginHost;
  if (typeof host === "function") resolveHost = host;
  else {
    const value = host;
    resolveHost = () => value;
  }
  const now = options.now ?? Date.now;
  const limit = options.memoryLimit ?? INGEST_MEMORY_LIMIT;
  const started = new BoundedKeys(limit);
  const ended = new BoundedKeys(limit);
  const statuses = new Map<string, string>();
  let knownSessions: Map<string, string> | null = null;

  const publish = <N extends keyof PluginEventMap>(
    name: N,
    payload: PluginEventMap[N],
    threadId: string | null,
  ) => {
    resolveHost().bus.publish(name, payload, { threadId, client: false });
  };

  const setStatus = (threadId: string, status: string) => {
    if (statuses.get(threadId) === status) return;
    statuses.delete(threadId);
    statuses.set(threadId, status);
    if (statuses.size > limit) {
      const oldest = statuses.keys().next().value;
      if (oldest !== undefined) statuses.delete(oldest);
    }
    publish("thread/status-changed", { threadId, status }, threadId);
  };

  const turnStarted = (threadId: string, turnId: string) => {
    const key = turnKey(threadId, turnId);
    if (ended.has(key) || !started.add(key)) return;
    publish("turn/started", { threadId, turnId }, threadId);
  };

  const turnEnded: PluginIngest["turnEnded"] = (end) => {
    if (!end.threadId || !end.turnId || !isTurnEndStatus(end.status))
      return false;
    const key = turnKey(end.threadId, end.turnId);
    if (!ended.add(key)) return false;
    started.add(key);
    const payload: ThreadTurnEnd = {
      threadId: end.threadId,
      turnId: end.turnId,
      at: end.at ?? now(),
      error: end.error
        ? {
            message: String(end.error.message ?? ""),
            additionalDetails: end.error.additionalDetails ?? null,
          }
        : null,
    };
    publish(`turn/${end.status}`, payload, end.threadId);
    return true;
  };

  const sessionsChanged: PluginIngest["sessionsChanged"] = (change) => {
    const groups = [
      ["session/added", ids(change.added)],
      ["session/updated", ids(change.updated)],
      ["session/removed", ids(change.removed)],
    ] as const;
    for (const [name, threadIds] of groups)
      if (threadIds.length)
        publish(
          name,
          { threadIds },
          threadIds.length === 1 ? threadIds[0] : null,
        );
  };

  return {
    appServerEvent(event) {
      if (!event || typeof event !== "object") return;
      switch (event.type) {
        case "thread_status": {
          if (!event.threadId) return;
          if (event.turnId && isTurnEndStatus(event.terminalStatus))
            turnEnded({
              threadId: event.threadId,
              turnId: event.turnId,
              status: event.terminalStatus,
              error: event.error ?? null,
              ...(typeof event.timestamp === "number"
                ? { at: event.timestamp }
                : {}),
            });
          else if (
            event.turnId &&
            event.status === "active" &&
            !event.terminalStatus
          )
            turnStarted(event.threadId, event.turnId);
          if (typeof event.status === "string")
            setStatus(event.threadId, event.status);
          return;
        }
        case "approval_requests_changed":
        case "user_input_requests_changed":
        case "elicitation_requests_changed":
          if (!event.threadId) return;
          publish(
            "thread/interactions-changed",
            {
              threadId: event.threadId,
              kind: INTERACTION_KINDS[event.type],
              pending: event.pending === true,
            },
            event.threadId,
          );
          return;
        case "native_state_changed":
          if (event.scope === "queue" && event.threadId)
            publish(
              "thread/queue-changed",
              { threadId: event.threadId },
              event.threadId,
            );
          return;
        case "item_completed":
          if (!event.threadId) return;
          publish(
            "item/completed",
            {
              threadId: event.threadId,
              turnId: event.turnId || null,
              itemId: event.itemId || null,
              item: (event.item ?? null) as Json,
            },
            event.threadId,
          );
          return;
        case "error":
          if (!event.threadId) return;
          publish(
            "turn/error",
            {
              threadId: event.threadId,
              turnId: event.turnId || null,
              willRetry: event.willRetry === true,
              message: event.error?.message || "Codex reported an error.",
            },
            event.threadId,
          );
          return;
        case "subagent_activity":
          if (!event.threadId) return;
          publish(
            "subagent/activity",
            {
              threadId: event.threadId,
              agentThreadId: event.agentThreadId || null,
              kind: event.kind,
            },
            event.threadId,
          );
          return;
        case "workspace_files_changed":
          if (!event.projectPath) return;
          publish(
            "workspace/files-changed",
            { cwd: event.projectPath },
            event.threadId || null,
          );
          return;
        case "hook_run":
          publish(
            "hooks/run",
            { threadId: event.threadId || null, event: event.run.eventName },
            event.threadId || null,
          );
          return;
        default:
          return;
      }
    },

    sessionsChanged,

    sessionsListed(sessions) {
      const next = new Map<string, string>();
      for (const session of sessions)
        if (session && typeof session.id === "string" && session.id)
          next.set(session.id, JSON.stringify(session));
      const previous = knownSessions;
      knownSessions = next;
      if (!previous) return;
      const added: string[] = [];
      const updated: string[] = [];
      for (const [id, value] of next) {
        const before = previous.get(id);
        if (before === undefined) added.push(id);
        else if (before !== value) updated.push(id);
      }
      const removed = [...previous.keys()].filter((id) => !next.has(id));
      sessionsChanged({ added, updated, removed });
    },

    manualAction(threadId, kind) {
      if (typeof threadId !== "string" || !threadId) return;
      publish(
        "session/manual-action",
        { threadId, kind: String(kind || "action") },
        threadId,
      );
    },

    threadReplaced(threadId, replacedThreadId) {
      if (!threadId || !replacedThreadId || threadId === replacedThreadId)
        return;
      statuses.delete(replacedThreadId);
      // Listeners that follow the replaced (empty) thread receive it.
      publish(
        "thread/replaced",
        { threadId, replacedThreadId },
        replacedThreadId,
      );
    },

    turnEnded,
  };
}

/* ------------------------------------------------------------------ */
/* Turn ends recorded in rollouts                                     */
/* ------------------------------------------------------------------ */

/** Bytes read per change at most; a larger append keeps only its end. */
export const ROLLOUT_TAIL_BYTES = 4 * 1024 * 1024;

export interface RolloutTurnEnds {
  /**
   * The session watcher saw the thread's rollout change: publish the turn
   * ends appended since the previous call (deduplicated by `turnEnded`). The
   * first call for a file only records its end; history is never replayed.
   * Resolves to the number of turn ends published.
   */
  changed(threadId: string, path: string): Promise<number>;
  /** Drop the remembered offset of a removed rollout. */
  forget(path: string): void;
}

export interface RolloutTurnEndsOptions {
  maxBytes?: number;
  memoryLimit?: number;
}

interface TailState {
  dev: number;
  ino: number;
  offset: number;
}

type TurnEndInput = Parameters<PluginIngest["turnEnded"]>[0];

const TURN_END_MARKERS = ["task_complete", "turn_complete", "turn_aborted"];

const epochMs = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value > 0
    ? value < 1e12
      ? value * 1000
      : value
    : null;

/** A rollout `event_msg` that ends a turn, as a `turnEnded` input. */
export function rolloutTurnEnd(
  threadId: string,
  record: unknown,
): TurnEndInput | null {
  const value = record as {
    type?: unknown;
    timestamp?: unknown;
    payload?: Record<string, unknown>;
  } | null;
  const payload = value?.payload;
  if (value?.type !== "event_msg" || !payload) return null;
  const turnId =
    typeof payload.turn_id === "string" ? payload.turn_id.trim() : "";
  if (!turnId) return null;
  let status: TurnEndStatus;
  let error: ThreadTurnEnd["error"] = null;
  if (payload.type === "turn_aborted") status = "interrupted";
  else if (
    payload.type === "task_complete" ||
    payload.type === "turn_complete"
  ) {
    // Codex records a failed turn as a completion that carries its error.
    const failure = payload.error as
      | string
      | { message?: unknown; additional_details?: unknown }
      | null
      | undefined;
    if (failure) {
      status = "failed";
      const message =
        typeof failure === "string"
          ? failure
          : typeof failure.message === "string"
            ? failure.message
            : "";
      error = {
        message: message || "Codex reported an error.",
        additionalDetails:
          typeof failure === "object" &&
          typeof failure.additional_details === "string"
            ? failure.additional_details
            : null,
      };
    } else status = "completed";
  } else return null;
  const at =
    epochMs(payload.completed_at) ??
    (typeof value.timestamp === "string" ? Date.parse(value.timestamp) : NaN);
  return {
    threadId,
    turnId,
    status,
    error,
    ...(Number.isFinite(at) ? { at } : {}),
  };
}

/**
 * Turns run by other processes (for example the Codex CLI in a terminal)
 * never reach this daemon's app-server events; their ends are read from the
 * rollouts. Only bytes appended since the last change of a file are read,
 * and only plain `.jsonl` rollouts (compressed ones are not appended to).
 */
export function createRolloutTurnEnds(
  ingest: Pick<PluginIngest, "turnEnded">,
  options: RolloutTurnEndsOptions = {},
): RolloutTurnEnds {
  const maxBytes = options.maxBytes ?? ROLLOUT_TAIL_BYTES;
  const limit = options.memoryLimit ?? INGEST_MEMORY_LIMIT;
  const files = new Map<string, TailState>();
  const queues = new Map<string, Promise<number>>();

  const remember = (path: string, state: TailState) => {
    files.delete(path);
    files.set(path, state);
    if (files.size > limit) {
      const oldest = files.keys().next().value;
      if (oldest !== undefined) files.delete(oldest);
    }
  };

  const tail = async (threadId: string, path: string): Promise<number> => {
    let handle;
    try {
      handle = await open(path, "r");
    } catch {
      files.delete(path);
      return 0;
    }
    try {
      const info = await handle.stat();
      const known = files.get(path);
      if (
        !known ||
        known.dev !== info.dev ||
        known.ino !== info.ino ||
        info.size < known.offset
      ) {
        // First sight, a replaced file or a rewrite: start at the end.
        remember(path, { dev: info.dev, ino: info.ino, offset: info.size });
        return 0;
      }
      if (info.size === known.offset) return 0;
      let start = known.offset;
      let skipFirst = false;
      if (info.size - start > maxBytes) {
        start = info.size - maxBytes;
        skipFirst = true;
      }
      const buffer = Buffer.allocUnsafe(info.size - start);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await handle.read(
          buffer,
          length,
          buffer.length - length,
          start + length,
        );
        if (!bytesRead) break;
        length += bytesRead;
      }
      const chunk = buffer.subarray(0, length);
      const last = chunk.lastIndexOf(0x0a);
      if (last < 0) {
        // Still one unfinished line (or the middle of a skipped one).
        if (skipFirst) remember(path, { ...known, offset: start });
        return 0;
      }
      let published = 0;
      let lineStart = 0;
      for (
        let index = chunk.indexOf(0x0a);
        index >= 0 && index <= last;
        index = chunk.indexOf(0x0a, index + 1)
      ) {
        const line = chunk.subarray(lineStart, index);
        const first = lineStart === 0;
        lineStart = index + 1;
        if (first && skipFirst) continue;
        if (!TURN_END_MARKERS.some((marker) => line.includes(marker))) continue;
        let record: unknown;
        try {
          record = JSON.parse(line.toString("utf8"));
        } catch {
          continue;
        }
        const end = rolloutTurnEnd(threadId, record);
        if (end && ingest.turnEnded(end)) published++;
      }
      remember(path, { ...known, offset: start + last + 1 });
      return published;
    } finally {
      await handle.close();
    }
  };

  return {
    changed(threadId, path) {
      if (!threadId || !path || !/\.jsonl$/i.test(path))
        return Promise.resolve(0);
      // One read per file at a time; changes arriving meanwhile queue behind.
      const next = (queues.get(path) ?? Promise.resolve(0))
        .catch(() => 0)
        .then(() => tail(threadId, path));
      queues.set(path, next);
      void next
        .finally(() => {
          if (queues.get(path) === next) queues.delete(path);
        })
        .catch(() => {});
      return next;
    },
    forget(path) {
      files.delete(path);
    },
  };
}
