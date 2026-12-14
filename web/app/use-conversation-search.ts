import { useCallback, useEffect, useRef, useState } from "react";
import type { SessionSearchTarget } from "../../builtin-plugins/sessions/types";
import type {
  SessionSearchStatus,
  SessionViewHandle,
} from "../components/session-view";

const emptyStatus: SessionSearchStatus = {
  totalMatches: 0,
  activeMatchIndex: null,
};

/** A sidebar result can select a different session and open its search together. */
export function useConversationSearch(sessionId: string | null) {
  const input = useRef<HTMLInputElement>(null);
  const view = useRef<SessionViewHandle>(null);
  const [search, setSearch] = useState<{
    sessionId: string | null;
    open: boolean;
    query: string;
    target?: SessionSearchTarget;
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
    if (!open || search.target) return;
    const frame = requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [open, sessionId, search.target]);
  const navigate = useCallback((direction: "previous" | "next") => {
    view.current?.navigateConversationSearchMatch(direction);
  }, []);
  const openResult = useCallback(
    (id: string, query: string, target?: SessionSearchTarget) => {
      setSearch({
        sessionId: id,
        query,
        open: true,
        target: target && { ...target },
      });
    },
    [],
  );
  return {
    open,
    input,
    view,
    navigate,
    status,
    setStatus,
    openResult,
    query: search.query,
    target: open ? search.target : undefined,
    change: (query: string) => setSearch({ sessionId, query, open: true }),
    toggle: () =>
      setSearch((current) => ({
        sessionId,
        query: current.query,
        open: !current.open,
      })),
    close: () =>
      setSearch((current) => ({ ...current, open: false, target: undefined })),
  };
}
