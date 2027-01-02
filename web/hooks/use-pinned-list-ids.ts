import { useCallback, useSyncExternalStore } from "react";
import {
  getSessionPinsStorageKey,
  persistPinnedSessionIds,
  readPinnedSessionIds,
  togglePinnedSessionId,
  type PinnedListKind,
} from "../session-list-model";
import { createStoredLists } from "../stored-lists";

const pins = createStoredLists(
  (homeId: string, kind: PinnedListKind) =>
    getSessionPinsStorageKey(homeId, kind),
  (homeId, kind) => readPinnedSessionIds(undefined, homeId, kind),
  (ids, homeId, kind) => persistPinnedSessionIds(ids, undefined, homeId, kind),
);

export function usePinnedListIds(
  kind: PinnedListKind,
  homeId: string,
): [string[], (id: string) => void] {
  const get = () => pins.get(homeId, kind);
  const ids = useSyncExternalStore(pins.subscribe, get, get);
  const toggleId = useCallback(
    (id: string) =>
      pins.set(togglePinnedSessionId(pins.get(homeId, kind), id), homeId, kind),
    [kind, homeId],
  );
  return [ids, toggleId];
}
