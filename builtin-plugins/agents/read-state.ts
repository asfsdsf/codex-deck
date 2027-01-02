import { useReadable } from "../../web/plugin-host/react";
import { createStoredLists } from "../../web/stored-lists";

const storageKey = (agentId: string) =>
  "codex-deck.agents.unreviewed:" + agentId;

function readUnreviewed(agentId: string): ReadonlySet<string> {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey(agentId)) ?? "[]");
    return new Set(
      Array.isArray(value)
        ? value.filter((item) => typeof item === "string")
        : [],
    );
  } catch {
    return new Set();
  }
}

function writeUnreviewed(keys: ReadonlySet<string>, agentId: string): void {
  try {
    localStorage.setItem(storageKey(agentId), JSON.stringify([...keys]));
  } catch {
    // Private mode: unread marks last until the page closes.
  }
}

// Agent read marks live in this browser. Both lists need the same snapshot
// even when the agent workspace is closed (opening it would resume a session).
const unreadByAgent = createStoredLists(
  storageKey,
  readUnreviewed,
  writeUnreviewed,
);

export function useAgentReadState() {
  return useReadable(unreadByAgent);
}

export function markAgentUnreviewed(
  agentId: string,
  keys: readonly string[],
  unread: boolean,
) {
  const previous = unreadByAgent.get(agentId);
  const next = new Set(previous);
  for (const key of keys) {
    if (unread) next.add(key);
    else next.delete(key);
  }
  if (next.size !== previous.size) unreadByAgent.set(next, agentId);
}
