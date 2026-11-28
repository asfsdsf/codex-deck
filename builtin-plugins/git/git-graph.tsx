// The Git page's commit graph, adapted from dsh-better-sidebar's
// GitGraphSection.tsx (MIT, see web/components/deepseek/LICENSE.better-sidebar):
// read-only history in pages, one 28px line per commit, never checking out.
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { Check, GitBranch, Globe } from "lucide-react";
import type {
  SessionGitGraphEntry,
  SessionGitGraphResponse,
} from "@codex-deck/api";
import { getGitGraph, type GitProjectScope } from "../../web/api";
import {
  GRAPH_ROW_HEIGHT,
  colorSlot,
  edgePath,
  laneX,
  layoutGraph,
  refPills,
  relativeTime,
  remoteRefNames,
  windowedRange,
  type RefPill as RefPillModel,
} from "./graph-layout";
import { Notice, errorText } from "./git-ui";

export interface SelectedCommit {
  entry: SessionGitGraphEntry;
  remotes: ReadonlySet<string>;
  slot: number;
}

/** One ref pill in the commit's lane colour; tags stay neutral. Shared by
 * rows, the hover card and the details card so a ref reads the same. */
export function RefPill({ pill, slot }: { pill: RefPillModel; slot: number }) {
  const tag = pill.tone === "tag";
  return (
    <span
      className="right-pane-git__ref"
      data-tone={pill.tone}
      data-color={tag ? undefined : slot}
      title={pill.name}
    >
      {pill.current ? <Check aria-hidden="true" /> : null}
      {tag ? null : pill.tone === "remote" ? (
        <Globe aria-hidden="true" />
      ) : (
        <GitBranch aria-hidden="true" />
      )}
      <span className="right-pane-git__ref-name">{pill.name}</span>
    </span>
  );
}

const STALE = /changed; refresh/i;

export default function GitGraph(props: {
  scope: GitProjectScope;
  /** Identifies the project; a change resets the branch filter and pages. */
  scopeKey: string;
  visible: boolean;
  refreshTick: number;
  selectedHash: string | null;
  onSelect: (commit: SelectedCommit) => void;
  onSelectionGone: () => void;
  onContextMenu: (
    event: ReactMouseEvent<HTMLButtonElement>,
    commit: SelectedCommit,
  ) => void;
}) {
  const { scope, scopeKey, visible, refreshTick } = props;
  const [branch, setBranch] = useState("");
  const [page, setPage] = useState<SessionGitGraphResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [retry, setRetry] = useState(0);
  const pageRef = useRef<SessionGitGraphResponse | null>(null);
  const generation = useRef(0);
  const appending = useRef(false);
  const failedAppend = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const selectionGone = useRef(props.onSelectionGone);
  selectionGone.current = props.onSelectionGone;
  const selectedRef = useRef(props.selectedHash);
  selectedRef.current = props.selectedHash;
  const [view, setView] = useState({ scrollTop: 0, height: 0 });
  const frame = useRef<number | null>(null);
  const syncWindow = useCallback(() => {
    const node = scrollRef.current;
    if (!node) return;
    const next = { scrollTop: node.scrollTop, height: node.clientHeight };
    setView((current) =>
      current.scrollTop === next.scrollTop && current.height === next.height
        ? current
        : next,
    );
  }, []);
  useLayoutEffect(syncWindow, [syncWindow, page?.entries.length, visible]);
  useEffect(() => {
    const node = scrollRef.current;
    if (!visible || !node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(syncWindow);
    observer.observe(node);
    return () => observer.disconnect();
  }, [syncWindow, visible]);
  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    },
    [],
  );

  // Row hover preview: opens after a short dwell so scrolling past rows never
  // flashes cards; leaving the row closes it.
  const hoverTimer = useRef<number | null>(null);
  const [hover, setHover] = useState<{
    entry: SessionGitGraphEntry;
    slot: number;
    rect: DOMRect;
  } | null>(null);
  const cancelHover = useCallback(() => {
    if (hoverTimer.current !== null) window.clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
    setHover(null);
  }, []);
  useEffect(() => cancelHover, [cancelHover]);

  const request = useCallback(
    async (append: boolean) => {
      if (append && appending.current) return;
      if (append) appending.current = true;
      const gen = ++generation.current;
      const previous = pageRef.current;
      setLoading(true);
      setError(null);
      setStale(false);
      try {
        const result = await getGitGraph(scope, {
          branch: branch || undefined,
          count: 50,
          cursor: append ? previous?.nextCursor : undefined,
        });
        if (gen !== generation.current) return;
        const next =
          append && previous
            ? {
                ...result,
                entries: [
                  ...previous.entries,
                  ...result.entries.filter(
                    (entry) =>
                      !previous.entries.some(
                        (old) => old.hashFull === entry.hashFull,
                      ),
                  ),
                ],
              }
            : result;
        pageRef.current = next;
        setPage(next);
        const selected = selectedRef.current;
        if (
          !append &&
          selected &&
          !next.entries.some((entry) => entry.hashFull === selected)
        )
          selectionGone.current();
      } catch (reason) {
        if (gen !== generation.current) return;
        const message = errorText(reason);
        failedAppend.current = append;
        setStale(STALE.test(message));
        setError(message);
      } finally {
        if (gen === generation.current) {
          setLoading(false);
          appending.current = false;
        }
      }
    },
    [scope, branch],
  );
  const requestRef = useRef(request);
  requestRef.current = request;

  useEffect(() => {
    pageRef.current = null;
    setPage(null);
    setBranch("");
  }, [scopeKey]);
  useEffect(() => {
    if (!visible) return;
    void requestRef.current(false);
    return () => {
      generation.current += 1;
      appending.current = false;
    };
  }, [visible, scopeKey, branch, refreshTick, retry]);

  // Infinite scroll: the next page loads once the end sentinel nears view.
  // The Load more button stays as the fallback path.
  useEffect(() => {
    const node = sentinelRef.current;
    if (!node || !visible || !page?.hasMore || stale) return;
    if (typeof IntersectionObserver !== "function") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting))
          void requestRef.current(true);
      },
      { root: scrollRef.current ?? undefined, rootMargin: "200px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [visible, page?.hasMore, page?.entries.length, page?.nextCursor, stale]);

  const entries = page?.entries ?? [];
  const rows = useMemo(() => layoutGraph(page?.entries ?? []), [page?.entries]);
  const width = Math.max(28, ...rows.map((row) => laneX(row.laneCount) + 2));
  const range = windowedRange({
    count: entries.length,
    rowHeight: GRAPH_ROW_HEIGHT,
    scrollTop: view.scrollTop,
    viewportHeight: view.height,
  });
  const remotes = useMemo(
    () => remoteRefNames(page?.branches ?? []),
    [page?.branches],
  );
  const linear = page?.linear === true;
  const branches = page?.branches ?? [];
  const commitOf = (index: number): SelectedCommit => ({
    entry: entries[index]!,
    remotes,
    slot: colorSlot(rows[index]?.colorIndex ?? 0),
  });

  return (
    <section
      className="right-pane-git__graph"
      aria-label="Graph"
      data-git-graph=""
      data-graph-count={entries.length}
    >
      <div className="right-pane-git__graph-toolbar">
        {linear ? (
          <div role="status" className="right-pane-git__hint">
            Too many branches; showing a linear history list (not branch
            topology)
          </div>
        ) : (
          <select
            className="right-pane-git__select"
            aria-label="Branch filter"
            value={branch}
            onChange={(event) => {
              props.onSelectionGone();
              cancelHover();
              generation.current += 1;
              pageRef.current = null;
              setPage(null);
              setBranch(event.target.value);
            }}
          >
            <option value="">All branches</option>
            {branches.map((item) => (
              <option key={item.ref} value={item.ref}>
                {item.name}
              </option>
            ))}
            {branch && !branches.some((item) => item.ref === branch) ? (
              <option value={branch}>{branch}</option>
            ) : null}
          </select>
        )}
      </div>
      <div
        ref={scrollRef}
        className="right-pane-git__graph-scroll"
        aria-busy={loading}
        data-graph-scroll=""
        onScroll={() => {
          if (hover !== null || hoverTimer.current !== null) cancelHover();
          if (frame.current === null)
            frame.current = requestAnimationFrame(() => {
              frame.current = null;
              syncWindow();
            });
        }}
      >
        {error !== null ? (
          <div className="right-pane-git__graph-notice" role="alert">
            <Notice kind="warn">
              {stale
                ? "History has changed. Refresh to continue."
                : `Failed to load commit history: ${error}`}
            </Notice>
            <button
              type="button"
              className="right-pane-git__text-button"
              onClick={() => {
                if (stale || !failedAppend.current)
                  setRetry((value) => value + 1);
                else void request(true);
              }}
            >
              Retry
            </button>
          </div>
        ) : null}
        {loading && entries.length === 0 ? (
          <div className="right-pane-git__graph-notice" role="status">
            Loading…
          </div>
        ) : null}
        {!loading && error === null && page !== null && entries.length === 0 ? (
          <div className="right-pane-git__graph-notice">
            {page.isRepo
              ? "No commits"
              : "This directory is not a git repository"}
          </div>
        ) : null}
        {range.top > 0 ? (
          <div aria-hidden="true" style={{ height: range.top }} />
        ) : null}
        {entries.slice(range.start, range.end).map((entry, offset) => {
          const index = range.start + offset;
          const row = rows[index]!;
          const slot = colorSlot(row.colorIndex);
          return (
            <button
              key={entry.hashFull}
              type="button"
              className="right-pane-git__graph-row"
              data-graph-commit={entry.hashFull}
              aria-pressed={props.selectedHash === entry.hashFull}
              title={`${entry.hash} ${entry.subject}`}
              onMouseEnter={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                if (hoverTimer.current !== null)
                  window.clearTimeout(hoverTimer.current);
                hoverTimer.current = window.setTimeout(() => {
                  hoverTimer.current = null;
                  setHover({ entry, slot, rect });
                }, 350);
              }}
              onMouseLeave={cancelHover}
              onClick={() => {
                cancelHover();
                props.onSelect(commitOf(index));
              }}
              onContextMenu={(event) => {
                cancelHover();
                props.onContextMenu(event, commitOf(index));
              }}
            >
              {linear ? null : (
                <svg
                  width={width}
                  height={GRAPH_ROW_HEIGHT}
                  viewBox={`0 0 ${width} ${GRAPH_ROW_HEIGHT}`}
                  preserveAspectRatio="none"
                  className="right-pane-git__graph-svg"
                  aria-hidden="true"
                >
                  {row.segments.map((segment, segmentIndex) => (
                    <path
                      key={segmentIndex}
                      data-color={colorSlot(segment.colorIndex)}
                      d={edgePath(segment, laneX, GRAPH_ROW_HEIGHT)}
                    />
                  ))}
                  <circle
                    cx={laneX(row.lane)}
                    cy={GRAPH_ROW_HEIGHT / 2}
                    r={3}
                    data-color={slot}
                  />
                </svg>
              )}
              {entry.refs.length > 0 ? (
                <span className="right-pane-git__refs">
                  {refPills(entry.refs, remotes).map((pill) => (
                    <RefPill key={pill.name} pill={pill} slot={slot} />
                  ))}
                </span>
              ) : null}
              <span className="right-pane-git__subject">{entry.subject}</span>
            </button>
          );
        })}
        {range.bottom > 0 ? (
          <div aria-hidden="true" style={{ height: range.bottom }} />
        ) : null}
        {page?.hasMore && !stale ? (
          <div
            ref={sentinelRef}
            className="right-pane-git__graph-notice"
            data-graph-sentinel=""
          >
            <button
              type="button"
              className="right-pane-git__text-button"
              disabled={loading}
              onClick={() => void request(true)}
            >
              Load more
            </button>
          </div>
        ) : null}
      </div>
      {hover ? (
        <div
          className="right-pane-git__hover-card"
          role="tooltip"
          style={{
            top: Math.min(hover.rect.bottom + 4, window.innerHeight - 140),
            left: Math.max(
              8,
              Math.min(hover.rect.left + 24, window.innerWidth - 288),
            ),
          }}
        >
          <div className="right-pane-git__hover-subject">
            {hover.entry.subject}
          </div>
          {hover.entry.refs.length > 0 ? (
            <div className="right-pane-git__detail-refs">
              {refPills(hover.entry.refs, remotes).map((pill) => (
                <RefPill key={pill.name} pill={pill} slot={hover.slot} />
              ))}
            </div>
          ) : null}
          <div className="right-pane-git__hover-meta">
            {hover.entry.author} · {relativeTime(hover.entry.date)}
          </div>
          <div className="right-pane-git__hover-meta">
            <code className="right-pane-git__hash-chip">
              {hover.entry.hash}
            </code>{" "}
            {hover.entry.date}
          </div>
        </div>
      ) : null}
    </section>
  );
}
