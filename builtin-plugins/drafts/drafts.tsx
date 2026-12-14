import { createContext, useContext, useSyncExternalStore } from "react";
import type { SessionListKind } from "../../web/session-list-model";

/** Browser drafts belong to one connection, machine and selected home. */
export const DraftScope = createContext("");

export function useDraftKey(kind: SessionListKind, id: string) {
  const scope = useContext(DraftScope);
  return id ? "codex-deck.draft.v1:" + JSON.stringify([scope, kind, id]) : "";
}

// Storage may be unavailable, or a large paste may exceed the quota. Keep
// edits available for the life of the page even in that case.
const temporary = new Map<string, string>();
const listeners = new Map<string, Set<() => void>>();

// Drafts are kept only while the Drafts built-in runs: it calls `keepDrafts`.
// Otherwise composers start empty and nothing is written.
let keepers = 0;
const keptListeners = new Set<() => void>();

function keptChanged() {
  keptListeners.forEach((update) => update());
  listeners.forEach((group) => group.forEach((update) => update()));
}

/** Keep drafts until the returned function is called. */
export function keepDrafts(): () => void {
  keepers++;
  keptChanged();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    keepers--;
    if (!keepers) temporary.clear();
    keptChanged();
  };
}

function subscribeKept(update: () => void) {
  keptListeners.add(update);
  return () => {
    keptListeners.delete(update);
  };
}

/** Whether drafts are kept now (the Drafts built-in runs). */
export function useDraftsKept(): boolean {
  return useSyncExternalStore(
    subscribeKept,
    () => keepers > 0,
    () => false,
  );
}

export function readDraft(key: string): string {
  if (!key || !keepers) return "";
  if (temporary.has(key)) return temporary.get(key)!;
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

export function saveDraft(key: string, text: string): void {
  if (!key || !keepers) return;
  try {
    if (text) localStorage.setItem(key, text);
    else localStorage.removeItem(key);
    temporary.delete(key);
  } catch {
    temporary.set(key, text);
  }
  listeners.get(key)?.forEach((update) => update());
}

/** A late send from this or another tab must never delete a newer edit. */
export function clearSubmittedDraft(key: string, submitted: string): void {
  if (submitted && readDraft(key) === submitted) saveDraft(key, "");
}

function onStorage(event: StorageEvent) {
  if (event.key === null) {
    listeners.forEach((group) => group.forEach((update) => update()));
  } else listeners.get(event.key)?.forEach((update) => update());
}

function subscribe(key: string, update: () => void) {
  if (!listeners.size) window.addEventListener("storage", onStorage);
  const group = listeners.get(key) ?? new Set();
  group.add(update);
  listeners.set(key, group);
  return () => {
    group.delete(update);
    if (!group.size) listeners.delete(key);
    if (!listeners.size) window.removeEventListener("storage", onStorage);
  };
}

export function DraftMark({ kind, id }: { kind: SessionListKind; id: string }) {
  const key = useDraftKey(kind, id);
  const hasDraft = useSyncExternalStore(
    (notify) => subscribe(key, notify),
    () => Boolean(readDraft(key).trim()),
    () => false,
  );
  return hasDraft ? (
    <span
      className="mr-1.5 text-[11px] font-medium text-[var(--deck-accent)]"
      title="Unsent message"
    >
      Draft
    </span>
  ) : null;
}
