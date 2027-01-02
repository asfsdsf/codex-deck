/**
 * Cached browser lists shared by multiple panes. A storage event only reaches
 * other tabs, so also notify this page's subscribers on writes. Callers can
 * subscribe to one list or to all of them (a mixed list of agent homes).
 */
export function createStoredLists<Scope extends unknown[], List>(
  storageKey: (...scope: Scope) => string,
  read: (...scope: Scope) => List,
  write: (list: List, ...scope: Scope) => void,
) {
  const cache = new Map<string, List>();
  const listeners = new Set<() => void>();
  let snapshot = { get };

  function get(...scope: Scope): List {
    const key = storageKey(...scope);
    if (!cache.has(key)) cache.set(key, read(...scope));
    return cache.get(key)!;
  }

  function changed() {
    snapshot = { get };
    for (const notify of listeners) notify();
  }

  function onStorage(event: StorageEvent) {
    if (event.key === null) cache.clear();
    else if (!cache.delete(event.key)) return;
    changed();
  }

  return {
    get,
    set(list: List, ...scope: Scope) {
      cache.set(storageKey(...scope), list);
      write(list, ...scope);
      changed();
    },
    getSnapshot: () => snapshot,
    subscribe(notify: () => void) {
      if (!listeners.size) window.addEventListener("storage", onStorage);
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
        if (!listeners.size) {
          window.removeEventListener("storage", onStorage);
          cache.clear();
        }
      };
    },
  };
}
