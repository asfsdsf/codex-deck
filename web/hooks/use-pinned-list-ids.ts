import { useCallback, useSyncExternalStore } from "react";
import {
  getSessionPinsStorageKey,
  persistPinnedSessionIds,
  readPinnedSessionIds,
  togglePinnedSessionId,
  type SessionListKind,
} from "../session-list-model";

// Running and the source list may be on screen at the same time. Storage
// events only reach other tabs, so publish local changes here too.
const pins = new Map<string, string[]>();
const listeners = new Set<() => void>();
let snapshot = { idsFor, toggle };
const getSnapshot = () => snapshot;

function changed() {
  snapshot = { idsFor, toggle };
  for (const notify of listeners) notify();
}

function onStorage(event: StorageEvent) {
  if (event.key === null) pins.clear();
  else if (!pins.delete(event.key)) return;
  changed();
}

function subscribe(notify: () => void) {
  if (!listeners.size) window.addEventListener("storage", onStorage);
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
    if (!listeners.size) {
      window.removeEventListener("storage", onStorage);
      pins.clear();
    }
  };
}

function idsFor(kind: SessionListKind, homeId: string) {
  const key = getSessionPinsStorageKey(homeId, kind);
  let ids = pins.get(key);
  if (!ids) {
    ids = readPinnedSessionIds(undefined, homeId, kind);
    pins.set(key, ids);
  }
  return ids;
}

function toggle(kind: SessionListKind, homeId: string, id: string) {
  const ids = togglePinnedSessionId(idsFor(kind, homeId), id);
  pins.set(getSessionPinsStorageKey(homeId, kind), ids);
  persistPinnedSessionIds(ids, undefined, homeId, kind);
  changed();
}

/** One subscription covers every home represented in a mixed list. */
export function usePinnedLists() {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function usePinnedListIds(
  kind: SessionListKind,
  homeId: string,
): [string[], (id: string) => void] {
  const get = () => idsFor(kind, homeId);
  const ids = useSyncExternalStore(subscribe, get, get);
  const toggleId = useCallback(
    (id: string) => toggle(kind, homeId, id),
    [kind, homeId],
  );
  return [ids, toggleId];
}
