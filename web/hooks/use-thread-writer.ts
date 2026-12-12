import { useCallback, useEffect, useRef, useState } from "react";
import { getCodexThreadWriter, retryCodexThreadWriter } from "../api";
import { subscribeCodexRuntimeEvents } from "../codex-runtime-events";

export interface ThreadWriterState {
  /**
   * Another app has the session open: a send or Start here was refused. The
   * page then takes no input for it until a retry opens it here.
   */
  heldElsewhere: boolean;
  retrying: boolean;
  /** Why the last retry did not open it, until the next try. */
  retryError: string | null;
  /** Codex CLI's R: open the session here again. True when it opened. */
  retry(): Promise<boolean>;
  /** Ask the server again; resolves to `heldElsewhere`. */
  refresh(): Promise<boolean>;
}

const STILL_OPEN = "It is still open in the other app.";

/**
 * Whether another app has a Codex session open, as the server found when a
 * send or Start was refused. Asking never opens the session; the server
 * announces changes (`native_state_changed`, scope `writer`) to every page.
 */
export function useThreadWriter(
  threadId: string | null,
  enabled: boolean,
): ThreadWriterState {
  const target = enabled && threadId ? threadId : null;
  const [state, setState] = useState<{
    threadId: string | null;
    heldElsewhere: boolean;
  }>({ threadId: null, heldElsewhere: false });
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  const targetRef = useRef(target);
  targetRef.current = target;

  const refresh = useCallback(async (): Promise<boolean> => {
    const id = targetRef.current;
    if (!id) return false;
    try {
      const writer = await getCodexThreadWriter(id);
      if (targetRef.current === id)
        setState({ threadId: id, heldElsewhere: writer.heldElsewhere });
      return writer.heldElsewhere;
    } catch {
      return false;
    }
  }, []);

  useEffect(() => {
    setRetryError(null);
    setRetrying(false);
    if (target) void refresh();
  }, [target, refresh]);

  useEffect(() => {
    if (!target) return;
    const stop = subscribeCodexRuntimeEvents((event) => {
      if (
        !event ||
        (event.type === "native_state_changed" &&
          event.scope === "writer" &&
          (!event.threadId || event.threadId === target))
      )
        void refresh();
    });
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [target, refresh]);

  const retryingRef = useRef(false);
  const retry = useCallback(async (): Promise<boolean> => {
    const id = targetRef.current;
    if (!id || retryingRef.current) return false;
    retryingRef.current = true;
    setRetrying(true);
    setRetryError(null);
    try {
      const writer = await retryCodexThreadWriter(id);
      if (targetRef.current === id)
        setState({ threadId: id, heldElsewhere: writer.heldElsewhere });
      return !writer.heldElsewhere;
    } catch (error) {
      const still = await refresh();
      if (targetRef.current === id)
        setRetryError(
          still
            ? STILL_OPEN
            : error instanceof Error
              ? error.message
              : String(error),
        );
      return false;
    } finally {
      retryingRef.current = false;
      setRetrying(false);
    }
  }, [refresh]);

  return {
    heldElsewhere:
      target !== null && state.threadId === target && state.heldElsewhere,
    retrying,
    retryError,
    retry,
    refresh,
  };
}
