import type { Session, ConversationMessage } from "@codex-deck/api";
import {
  addCodexHomeToApiUrl,
  pinCodexHomeToApiUrl,
} from "../codex-home-scope";

export function conversationUrl(
  sessionId: string,
  suffix: string,
  homeId?: string,
) {
  const path = `/api/conversation/${encodeURIComponent(sessionId)}/${suffix}`;
  return pinCodexHomeToApiUrl(path, homeId);
}

interface ApiErrorPayload {
  error?: string;
}

interface ReconnectingEventSourceOptions {
  createUrl: () => string;
  configure: (eventSource: EventSource) => void;
  onOpen?: () => void;
  onDisconnect?: () => void;
  baseDelayMs?: number;
  maxDelayMs?: number;
  /**
   * Reopen a connection that delivered none of `events` for `staleAfterMs`:
   * on a lossy network a connection can stall or die without an error. The
   * watch starts at the connection's first `armEvent`, so a server that
   * never sends it early is not cut off in the middle of a long first event.
   */
  liveness?: {
    armEvent: string;
    events: readonly string[];
    staleAfterMs: number;
  };
}

export interface WakeablePollingSubscription {
  unsubscribe: () => void;
  wake: () => void;
}

export async function requestLocalJson<T>(
  url: string,
  init?: RequestInit,
  homeId?: string,
): Promise<T> {
  const response = await fetch(addCodexHomeToApiUrl(url, homeId), init);
  const text = await response.text();
  let payload: (T | ApiErrorPayload) | null = null;
  // Track parse failures explicitly. Valid JSON objects may legitimately
  // carry a `text` field (for example plugin hook job results).
  let nonJsonText: string | null = null;

  if (text.length > 0) {
    try {
      payload = JSON.parse(text) as T | ApiErrorPayload;
    } catch {
      nonJsonText = text;
    }
  }

  if (!response.ok) {
    const errorMessage =
      payload &&
      typeof payload === "object" &&
      !Array.isArray(payload) &&
      typeof (payload as ApiErrorPayload).error === "string"
        ? (payload as ApiErrorPayload).error
        : nonJsonText !== null
          ? `Request failed with status ${response.status} (${response.headers.get("content-type") || "unknown"}): ${nonJsonText.replace(/\s+/g, " ").trim().slice(0, 200)}`
          : `Request failed with status ${response.status}`;
    throw new Error(errorMessage);
  }

  if (nonJsonText !== null) {
    throw new Error(
      `Endpoint returned a non-JSON response (${response.headers.get("content-type") || "unknown"}): ${nonJsonText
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

export function sessionsEqual(left: Session, right: Session): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function createPollingSubscription(
  poll: () => Promise<void>,
  intervalMs: number,
): () => void {
  return createWakeablePollingSubscription(poll, intervalMs).unsubscribe;
}

export function createWakeablePollingSubscription(
  poll: () => Promise<void>,
  intervalMs: number,
): WakeablePollingSubscription {
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight = false;
  let rerunRequested = false;

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const schedule = () => {
    if (cancelled) {
      return;
    }
    clearTimer();
    timer = setTimeout(() => {
      timer = null;
      void run();
    }, intervalMs);
  };

  const run = async () => {
    if (cancelled) {
      return;
    }
    if (inFlight) {
      rerunRequested = true;
      return;
    }
    inFlight = true;
    try {
      await poll();
    } finally {
      inFlight = false;
      if (cancelled) {
        return;
      }
      if (rerunRequested) {
        rerunRequested = false;
        void run();
        return;
      }
      schedule();
    }
  };

  void run();

  return {
    unsubscribe: () => {
      cancelled = true;
      clearTimer();
    },
    wake: () => {
      if (cancelled) {
        return;
      }
      clearTimer();
      if (inFlight) {
        rerunRequested = true;
        return;
      }
      void run();
    },
  };
}

export function getConversationMessageKey(
  message: ConversationMessage,
): string {
  return message.uuid || `${message.timestamp}-${message.type}`;
}

export function createReconnectingEventSource(
  options: ReconnectingEventSourceOptions,
): () => void {
  const baseDelayMs = options.baseDelayMs ?? 1000;
  const maxDelayMs = options.maxDelayMs ?? 30000;

  let cancelled = false;
  let retryCount = 0;
  let eventSource: EventSource | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  // The open connection's liveness, watched once it sent `armEvent`.
  let lastActivityAt = 0;
  let staleTimer: ReturnType<typeof setTimeout> | null = null;

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const closeEventSource = () => {
    if (staleTimer !== null) {
      clearTimeout(staleTimer);
      staleTimer = null;
    }
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
  };

  const scheduleReconnect = () => {
    if (cancelled) {
      return;
    }
    const delay = Math.min(baseDelayMs * Math.pow(2, retryCount), maxDelayMs);
    retryCount += 1;
    timer = setTimeout(() => {
      connect();
    }, delay);
  };

  /** Reopen the connection unless it delivers an event within `ms`. */
  const watchForStall = (ms: number, staleAfterMs: number) => {
    staleTimer = setTimeout(() => {
      staleTimer = null;
      if (cancelled || !eventSource) return;
      const idleMs = Date.now() - lastActivityAt;
      if (idleMs < staleAfterMs) {
        watchForStall(staleAfterMs - idleMs, staleAfterMs);
        return;
      }
      // A fresh connection, not an error: the subscribers keep what they
      // have and the server sends its lists again.
      retryCount = 0;
      connect();
    }, ms);
  };

  const connect = () => {
    if (cancelled) {
      return;
    }

    clearTimer();
    closeEventSource();

    const current = new EventSource(options.createUrl());
    eventSource = current;
    lastActivityAt = Date.now();
    current.onopen = () => {
      retryCount = 0;
      lastActivityAt = Date.now();
      options.onOpen?.();
    };
    const liveness = options.liveness;
    if (liveness) {
      const markAlive = () => {
        if (eventSource !== current) return;
        lastActivityAt = Date.now();
      };
      current.addEventListener(liveness.armEvent, () => {
        if (eventSource === current && staleTimer === null)
          watchForStall(liveness.staleAfterMs, liveness.staleAfterMs);
      });
      for (const name of new Set([liveness.armEvent, ...liveness.events]))
        current.addEventListener(name, markAlive);
    }
    options.configure(current);
    current.onerror = () => {
      if (cancelled) {
        return;
      }
      closeEventSource();
      options.onDisconnect?.();
      scheduleReconnect();
    };
  };

  connect();

  return () => {
    cancelled = true;
    clearTimer();
    closeEventSource();
  };
}
