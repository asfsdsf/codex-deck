import { useEffect, useMemo, useReducer } from "react";
import type { SessionSearchSnippet } from "@codex-deck/api";
import { requestJson } from "../../web/transport";

export type OpenSearchResult = (
  sessionId: string,
  query: string,
  target?: SessionSearchSnippet,
) => void;

type Batch = Record<string, SessionSearchSnippet[]>;

export function useSearchSnippets(
  query: string,
  includeAttached: boolean,
  visibleIds: string,
) {
  const cache = useMemo(
    () => new Map<string, SessionSearchSnippet[] | null>(),
    [query, includeAttached],
  );
  const [, refresh] = useReducer((n) => n + 1, 0);
  useEffect(() => {
    if (!query || !visibleIds) return;
    const ids = visibleIds.split("\n").filter((id) => !cache.has(id));
    if (!ids.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      while (!signal.aborted && ids.length) {
        const batch = ids.splice(0, 8);
        const rows = await requestJson<Batch>(
          "/api/plugins/codex-deck.sessions/routes/snippets",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ query, ids: batch, includeAttached }),
            signal,
          },
        ).catch(() => null);
        if (signal.aborted) return;
        for (const id of batch) cache.set(id, rows ? (rows[id] ?? []) : null);
        refresh();
      }
    }
    // Avoid loading every intermediate row during a fast scroll.
    const timer = setTimeout(() => void load(), 80);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [cache, query, includeAttached, visibleIds]);
  return cache;
}

export function SearchResults({
  sessionId,
  query,
  rows,
  open,
}: {
  sessionId: string;
  query: string;
  rows: SessionSearchSnippet[] | null | undefined;
  open: OpenSearchResult;
}) {
  if (!rows?.length) {
    return (
      <div className="px-3 pb-2 text-[11px] text-zinc-500">
        {rows === undefined
          ? "Finding messages…"
          : rows === null
            ? "Preview unavailable"
            : "Match in session data"}
      </div>
    );
  }
  return (
    <div className="mb-1 ml-3 space-y-0.5 border-l border-zinc-800 pl-1">
      {rows.map((row) => (
        <button
          key={row.messageNumber}
          type="button"
          aria-label={`Open message ${row.messageNumber} matching ${query}`}
          onClick={() => open(sessionId, query, row)}
          className="flex w-full items-baseline gap-1.5 rounded px-1.5 py-1 text-left text-xs leading-4 text-zinc-400 hover:bg-zinc-800/60 focus-visible:ring-1 focus-visible:ring-cyan-400"
        >
          <span className="shrink-0 text-[10px] tabular-nums text-zinc-500">
            #{row.messageNumber}
          </span>
          <span className="line-clamp-3 min-w-0 break-words">
            {row.before}
            <mark className="rounded-sm bg-amber-400/25 text-inherit">
              {row.match}
            </mark>
            {row.after}
          </span>
        </button>
      ))}
    </div>
  );
}
