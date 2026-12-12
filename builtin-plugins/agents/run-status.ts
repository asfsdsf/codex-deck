import { useCallback, useEffect, useRef, useState } from "react";
import { loadAgentRunStatus, onAgentActivity, startAgentHome } from "./store";
import type { AgentRunStatus } from "./types";

/** While nothing is expected to change. */
const STEADY_POLL_MS = 3_000;
/** While the agent starts, so the button turns green soon after it is up. */
const STARTING_POLL_MS = 800;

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
 * Whether the agent home's process is up, asked again every few seconds:
 * the process also starts when a page lists its sessions and stops after
 * sitting idle, from any page or Codex Deck process.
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
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let asking = false;
    let askSoon = false;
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
        askSoon
          ? STARTING_NOTICE_MS
          : next?.state === "starting" || next?.state === "opening"
            ? STARTING_POLL_MS
            : STEADY_POLL_MS,
      );
    };
    pollNow.current = () => void poll();
    void poll();
    // The open workspace starts the agent and opens sessions by itself: ask
    // again once its request has reached the server, instead of at the next
    // steady poll.
    const stopListening = onAgentActivity((id) => {
      if (id !== agentId) return;
      if (asking) {
        askSoon = true;
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(poll, STARTING_NOTICE_MS);
    });
    return () => {
      stopListening();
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
