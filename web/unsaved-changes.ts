/**
 * Shared, framework-free logic for warning before an editor's unsaved
 * changes are dropped (closing a dialog, switching a settings section, ...).
 * React bindings live in `hooks/use-unsaved-changes.tsx`.
 */

export type UnsavedChangesDecision = "proceed" | "confirm" | "blocked";

/**
 * Decide what a close/leave request does. Busy surfaces (an in-flight save
 * the caller already blocks closing for) ignore the request, surfaces with
 * unsaved changes ask first, and clean surfaces leave immediately.
 */
export function decideUnsavedChangesRequest({
  hasUnsavedChanges,
  busy = false,
}: {
  hasUnsavedChanges: boolean;
  busy?: boolean;
}): UnsavedChangesDecision {
  if (busy) return "blocked";
  return hasUnsavedChanges ? "confirm" : "proceed";
}

/**
 * Collects the dirty state reported by nested editors so the surface that
 * hosts them can tell whether leaving would drop anything.
 */
export interface UnsavedChangesRegistry {
  report(key: string, hasUnsavedChanges: boolean): void;
  remove(key: string): void;
  hasUnsavedChanges(): boolean;
  subscribe(listener: () => void): () => void;
}

export function createUnsavedChangesRegistry(): UnsavedChangesRegistry {
  const dirtyKeys = new Set<string>();
  const listeners = new Set<() => void>();
  const report = (key: string, hasUnsavedChanges: boolean) => {
    if (hasUnsavedChanges === dirtyKeys.has(key)) return;
    if (hasUnsavedChanges) dirtyKeys.add(key);
    else dirtyKeys.delete(key);
    for (const listener of [...listeners]) listener();
  };
  return {
    report,
    remove: (key) => report(key, false),
    hasUnsavedChanges: () => dirtyKeys.size > 0,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** True when any value in `current` differs from the saved value of the same key. */
export function hasChangedValues(
  current: Record<string, unknown>,
  saved: Record<string, unknown>,
): boolean {
  return Object.keys(current).some(
    (key) => !Object.is(current[key], saved[key]),
  );
}
