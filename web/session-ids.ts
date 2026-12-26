interface SessionIdLike {
  id: string;
}

export interface StableSessionIdsResult {
  sessionIds: string[];
  sessionIdsKey: string;
}

export function getStableSessionIds(
  sessions: readonly SessionIdLike[],
  previous?: StableSessionIdsResult,
): StableSessionIdsResult {
  const ids = new Set<string>();
  for (const session of sessions) ids.add(session.id);
  // Most live updates only change the order or metadata of existing rows.
  if (
    previous &&
    ids.size === previous.sessionIds.length &&
    previous.sessionIds.every((id) => ids.has(id))
  )
    return previous;
  const sessionIds = [...ids].sort();
  return {
    sessionIds,
    sessionIdsKey: sessionIds.join(","),
  };
}
