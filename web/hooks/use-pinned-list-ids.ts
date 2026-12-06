import { useCallback, useEffect, useState } from "react";
import {
  getSessionPinsStorageKey,
  persistPinnedSessionIds,
  readPinnedSessionIds,
  togglePinnedSessionId,
  type SessionListKind,
} from "../session-list-model";

/**
 * Pinned rows of one left-pane list in one Codex home. Pins follow the home,
 * and pins changed in another tab show up here.
 */
export function usePinnedListIds(
  kind: SessionListKind,
  homeId: string,
): [string[], (id: string) => void] {
  const [state, setState] = useState(() => ({
    homeId,
    ids: readPinnedSessionIds(undefined, homeId, kind),
  }));
  // Read the new home's pins in the same render that switches homes.
  let current = state;
  if (state.homeId !== homeId) {
    current = { homeId, ids: readPinnedSessionIds(undefined, homeId, kind) };
    setState(current);
  }

  const toggle = useCallback(
    (id: string) => {
      setState((previous) => {
        const ids = togglePinnedSessionId(previous.ids, id);
        persistPinnedSessionIds(ids, undefined, previous.homeId, kind);
        return { homeId: previous.homeId, ids };
      });
    },
    [kind],
  );

  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      if (
        event.key !== null &&
        event.key !== getSessionPinsStorageKey(homeId, kind)
      )
        return;
      setState({ homeId, ids: readPinnedSessionIds(undefined, homeId, kind) });
    };
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, [homeId, kind]);

  return [current.ids, toggle];
}
