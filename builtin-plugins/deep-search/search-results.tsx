import { useCallback, useSyncExternalStore } from "react";
import type { SessionSearchSnippet } from "@codex-deck/api";
import type { SlotProps } from "../../plugin-sdk";

/** One session's matching messages; null when they could not be read. */
type Rows = SessionSearchSnippet[] | null;

export type FetchSnippets = (
  query: string,
  includeAttached: boolean,
  ids: string[],
  signal: AbortSignal,
) => Promise<Record<string, SessionSearchSnippet[]>>;

interface Search {
  rows: Map<string, Rows>;
  /** Shown rows whose messages are not loaded yet. */
  waiting: Set<string>;
  watchers: Map<string, Set<() => void>>;
  controller: AbortController;
  timer: ReturnType<typeof setTimeout> | null;
  loading: boolean;
}

/**
 * Loads matching messages for the rows a deep search shows, eight sessions
 * per request, and only while a row is on screen. Each search (its words and
 * whether attached sessions count) keeps its own results until no row shows it.
 */
export function createSnippetLoader(fetchSnippets: FetchSnippets) {
  const searches = new Map<string, Search>();
  const keyOf = (query: string, includeAttached: boolean) =>
    JSON.stringify([query, includeAttached]);

  async function load(search: Search, query: string, includeAttached: boolean) {
    if (search.loading) return;
    search.loading = true;
    const { signal } = search.controller;
    try {
      while (!signal.aborted && search.waiting.size) {
        const batch = [...search.waiting].slice(0, 8);
        for (const id of batch) search.waiting.delete(id);
        const rows = await fetchSnippets(
          query,
          includeAttached,
          batch,
          signal,
        ).catch(() => null);
        if (signal.aborted) return;
        for (const id of batch) {
          search.rows.set(id, rows ? (rows[id] ?? []) : null);
          search.watchers.get(id)?.forEach((update) => update());
        }
      }
    } finally {
      search.loading = false;
    }
  }

  return {
    watch(
      query: string,
      includeAttached: boolean,
      id: string,
      update: () => void,
    ): () => void {
      const key = keyOf(query, includeAttached);
      let search = searches.get(key);
      if (!search) {
        search = {
          rows: new Map(),
          waiting: new Set(),
          watchers: new Map(),
          controller: new AbortController(),
          timer: null,
          loading: false,
        };
        searches.set(key, search);
      }
      const current = search;
      const group = current.watchers.get(id) ?? new Set();
      group.add(update);
      current.watchers.set(id, group);
      if (!current.rows.has(id)) {
        current.waiting.add(id);
        // Avoid loading every intermediate row during a fast scroll.
        if (current.timer) clearTimeout(current.timer);
        current.timer = setTimeout(() => {
          current.timer = null;
          void load(current, query, includeAttached);
        }, 80);
      }
      return () => {
        group.delete(update);
        if (group.size) return;
        current.watchers.delete(id);
        current.waiting.delete(id);
        if (current.watchers.size) return;
        if (current.timer) clearTimeout(current.timer);
        current.controller.abort();
        if (searches.get(key) === current) searches.delete(key);
      };
    },
    rows(query: string, includeAttached: boolean, id: string) {
      return searches.get(keyOf(query, includeAttached))?.rows.get(id);
    },
    dispose() {
      for (const search of searches.values()) {
        if (search.timer) clearTimeout(search.timer);
        search.controller.abort();
      }
      searches.clear();
    },
  };
}

export type SnippetLoader = ReturnType<typeof createSnippetLoader>;

export function SearchResults({
  loader,
  sessionId,
  query,
  includeAttached,
  open,
}: SlotProps<"session-list.search-result"> & { loader: SnippetLoader }) {
  const subscribe = useCallback(
    (update: () => void) =>
      loader.watch(query, includeAttached, sessionId, update),
    [loader, query, includeAttached, sessionId],
  );
  const rows = useSyncExternalStore(
    subscribe,
    () => loader.rows(query, includeAttached, sessionId),
    () => undefined,
  );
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
          onClick={() => open(row)}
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
