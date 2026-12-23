import { useCallback, useEffect, useRef, useState } from "react";
import { MAIN_CODEX_HOME_ID } from "../../web/codex-home-scope";
import {
  getTransportConnection,
  subscribePluginEvents,
} from "../../web/transport";
import { loadAgentRunStatus, onAgentActivity, startAgentHome } from "./store";
import { AGENT_STATUS_CHANGED_EVENT, type AgentRunStatus } from "./types";

/** While nothing is expected to change (remote polling). */
const STEADY_POLL_MS = 3_000;
/** While the agent starts, so the button turns green soon after it is up. */
const STARTING_POLL_MS = 800;
/** Gentle fallback in local mode, where changes are pushed over SSE. */
const LOCAL_FALLBACK_POLL_MS = 30_000;

/** After this page asks for a start, before asking how it goes. */
const STARTING_NOTICE_MS = 250;

export interface AgentRunStatusView {
  /** Null until the first answer, and for no agent home. */
  state: AgentRunStatus["state"] | null;
  /** Why the last start failed, or why the last session did not open. */
  error: string | null;
  /** Start the agent's process; settles when it is up or has failed. */
  start: () => void;
}

/**
 * Whether the agent home's process is up: in local mode pushed over the
 * shared plugin event stream (with a gentle fallback poll), and in remote
 * mode polled through the relay.
 */
export function useAgentRunStatus(
  agentId: string | null,
  enabled: boolean,
): AgentRunStatusView {
  const [status, setStatus] = useState<AgentRunStatus | null>(null);
  // A start asked for here: `starting` shows at once, before the next poll.
  const [startingId, setStartingId] = useState<string | null>(null);
  const pollNow = useRef<(() => void) | null>(null);

  useEffect(() => {
    setStatus(null);
    if (!agentId || !enabled) return;
    const localPush = getTransportConnection() === "local";
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let asking = false;
    let askSoon = false;
    const nextInterval = (next: AgentRunStatus | null) =>
      localPush
        ? LOCAL_FALLBACK_POLL_MS
        : next?.state === "starting" || next?.state === "opening"
          ? STARTING_POLL_MS
          : STEADY_POLL_MS;
    const poll = async () => {
      clearTimeout(timer);
      if (asking) {
        askSoon = true;
        return;
      }
      asking = true;
      askSoon = false;
      let next: AgentRunStatus | null = null;
      try {
        next = await loadAgentRunStatus(agentId, abort.signal);
      } catch {
        // Keep the last answer while the connection recovers.
      }
      asking = false;
      if (abort.signal.aborted) return;
      if (next) setStatus(next);
      timer = setTimeout(
        poll,
        askSoon ? STARTING_NOTICE_MS : nextInterval(next),
      );
    };
    pollNow.current = () => void poll();
    void poll();
    let pluginCursor: string | undefined;
    const stopEvents = localPush
      ? subscribePluginEvents({
          homeId: MAIN_CODEX_HOME_ID,
          since: () => pluginCursor,
          onBatch: (batch) => {
            pluginCursor = batch.cursor;
            if (batch.reset) {
              void poll();
              return;
            }
            for (const event of batch.events) {
              if (
                event.name === AGENT_STATUS_CHANGED_EVENT &&
                event.payload &&
                typeof event.payload === "object"
              ) {
                const next = event.payload as unknown as AgentRunStatus;
                if (next.agentId === agentId) setStatus(next);
              }
            }
          },
        })
      : null;
    // The open workspace starts the agent and opens sessions by itself: in
    // remote mode ask again once its request reaches the server.
    const stopListening = localPush
      ? null
      : onAgentActivity((id) => {
          if (id !== agentId) return;
          if (asking) {
            askSoon = true;
            return;
          }
          clearTimeout(timer);
          timer = setTimeout(poll, STARTING_NOTICE_MS);
        });
    return () => {
      stopEvents?.();
      stopListening?.();
      abort.abort();
      clearTimeout(timer);
      pollNow.current = null;
    };
  }, [agentId, enabled]);

  const start = useCallback(() => {
    if (!agentId) return;
    setStartingId(agentId);
    startAgentHome(agentId)
      // The server keeps why a start failed; the next answer carries it.
      .catch(() => undefined)
      .finally(() => {
        setStartingId((current) => (current === agentId ? null : current));
        pollNow.current?.();
      });
  }, [agentId]);

  const current = status?.agentId === agentId ? status : null;
  const starting = !!agentId && startingId === agentId;
  return {
    state:
      starting && current?.state !== "up"
        ? "starting"
        : (current?.state ?? null),
    error: starting ? null : (current?.error ?? null),
    start,
  };
}
