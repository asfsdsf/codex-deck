import { useCallback, useEffect, useRef, useState } from "react";
import type {
  SessionSearchStatus,
  SessionViewHandle,
} from "../components/session-view";

const emptyStatus: SessionSearchStatus = {
  totalMatches: 0,
  activeMatchIndex: null,
};

/** Own the find bar state, focus and navigation for the selected session. */
export function useConversationSearch(sessionId: string | null) {
  const input = useRef<HTMLInputElement>(null);
  const view = useRef<SessionViewHandle>(null);
  const [search, setSearch] = useState<{
    sessionId: string | null;
    open: boolean;
    query: string;
  }>({ sessionId, open: false, query: "" });
  const [status, setStatus] = useState(emptyStatus);
  const open = search.sessionId === sessionId && search.open;
  useEffect(() => {
    setStatus(emptyStatus);
    setSearch((current) =>
      current.sessionId === sessionId
        ? current
        : { sessionId, open: false, query: "" },
    );
  }, [sessionId]);
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [open, sessionId]);
  const navigate = useCallback((direction: "previous" | "next") => {
    view.current?.navigateConversationSearchMatch(direction);
  }, []);
  return {
    open,
    input,
    view,
    navigate,
    status,
    setStatus,
    query: search.query,
    change: (query: string) => setSearch({ sessionId, query, open: true }),
    toggle: () =>
      setSearch((current) => ({
        sessionId,
        query: current.query,
        open: !current.open,
      })),
    close: () =>
      setSearch((current) => ({ ...current, open: false })),
  };
}
