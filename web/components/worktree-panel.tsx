import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import type {
  CodexWorktreeEntry,
  CodexWorktreeList,
  CodexWorktreeMode,
  CodexWorktreeStartResult,
} from "@codex-deck/api";
import {
  getCodexWorktrees,
  removeCodexWorktree,
  startCodexWorktree,
} from "../api";
import { copyTextToClipboard } from "../clipboard";
import { useNativeSnapshot } from "../hooks/use-native-snapshot";

function updatedAgo(updatedAt: number | null): string {
  if (!updatedAt) return "unknown";
  const seconds = Math.max(
    0,
    Math.floor(Date.now() / 1000) -
      (updatedAt > 1e12 ? Math.floor(updatedAt / 1000) : updatedAt),
  );
  if (seconds < 60) return "just now";
  if (seconds < 3_600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3_600)}h ago`;
  return `${Math.floor(seconds / 86_400)}d ago`;
}

const MENU: Array<{
  mode: CodexWorktreeMode | "browse";
  label: string;
  description: string;
}> = [
  {
    mode: "fork",
    label: "Continue current conversation",
    description: "Preserve this conversation in the new checkout",
  },
  {
    mode: "new",
    label: "Start new conversation",
    description: "Open a fresh conversation in the new checkout",
  },
  {
    mode: "browse",
    label: "Browse worktrees",
    description: "Resume an owner thread or copy a working directory",
  },
];

const itemClass =
  "block w-full rounded-lg border border-[var(--deck-border)] bg-[var(--deck-surface)] p-3 text-left hover:border-zinc-500 focus-visible:outline-2 focus-visible:outline-[var(--deck-accent)] disabled:cursor-not-allowed disabled:opacity-60";

/** The CLI focuses the first available choice on entry, including Cancel on
 * the confirmation screen. Escape backs out one level at a time. */
function usePicker(view: string, back?: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const previous = useRef<string | null>(null);
  useLayoutEffect(() => {
    // NativeDialog handles initial focus and restores the composer on close.
    // On each subsequent step the old button is gone, so focus immediately.
    const opening = previous.current === null && view === "menu";
    previous.current = view;
    const root = ref.current;
    if (opening || !root) return;
    const target =
      root.querySelector<HTMLElement>("[data-choice]:not(:disabled)") ??
      root.querySelector("button");
    target?.focus({ preventScroll: true });
  }, [view]);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (
      event.nativeEvent.isComposing ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey
    )
      return;
    if (event.key === "Escape" && back) {
      event.stopPropagation();
      event.preventDefault();
      back();
      return;
    }
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>(
        "[data-choice]:not(:disabled)",
      ),
    );
    if (!buttons.length) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const index = buttons.indexOf(
        document.activeElement as HTMLButtonElement,
      );
      const down = event.key === "ArrowDown";
      const next =
        index < 0
          ? down
            ? 0
            : buttons.length - 1
          : (index + (down ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    } else if (view === "menu" && /^[1-3]$/.test(event.key)) {
      event.preventDefault();
      buttons[Number(event.key) - 1]?.click();
    }
  };
  return { ref, onKeyDown };
}

function WorktreeBrowser({
  threadId,
  cwd,
  loadWorktrees,
  removeWorktree,
  onResume,
  onBack,
}: {
  threadId: string | null;
  cwd: string | null;
  loadWorktrees?: () => Promise<CodexWorktreeList>;
  removeWorktree?: (root: string) => Promise<{ message: string }>;
  onResume: (threadId: string, cwd: string) => void;
  onBack: () => void;
}) {
  const load = useCallback(
    () => (loadWorktrees ? loadWorktrees() : getCodexWorktrees(threadId, cwd)),
    [loadWorktrees, threadId, cwd],
  );
  const { data, loading, error, refresh } = useNativeSnapshot(
    "worktrees",
    null,
    load,
  );
  const [selectedRoot, setSelectedRoot] = useState<string | null>(null);
  const selected = data?.entries.find((entry) => entry.root === selectedRoot);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [query, setQuery] = useState("");
  const back = () => {
    if (busy) return;
    if (confirmDelete) setConfirmDelete(false);
    else if (selected) {
      setSelectedRoot(null);
      setMessage("");
    } else onBack();
  };
  const picker = usePicker(
    selected
      ? confirmDelete
        ? "confirm"
        : "actions"
      : data
        ? "list"
        : "loading",
    back,
  );
  const title = (entry: CodexWorktreeEntry) => entry.owner.title || entry.cwd;
  const describe = (entry: CodexWorktreeEntry) =>
    entry.owner.status === "resumable" || entry.owner.status === "archived"
      ? `${entry.owner.status === "archived" ? "Archived · " : ""}updated ${updatedAgo(entry.owner.updatedAt)} · ${entry.cwd}`
      : `${entry.owner.status === "none" ? "No attached thread" : "Owner thread unavailable"} · ${entry.cwd}`;
  const copy = async (entry: CodexWorktreeEntry) => {
    try {
      await copyTextToClipboard(entry.cwd);
      setMessage("Copied worktree working directory.");
    } catch {
      setMessage(
        "Copy failed. Select the path shown above to copy it manually.",
      );
    }
  };
  const remove = async (entry: CodexWorktreeEntry) => {
    if (busy) return;
    setBusy(true);
    try {
      const result = removeWorktree
        ? await removeWorktree(entry.root)
        : await removeCodexWorktree(threadId, entry.root, cwd);
      setMessage(result.message);
      setSelectedRoot(null);
      refresh();
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
      setConfirmDelete(false);
    }
  };

  if (selected) {
    return (
      <div {...picker} className="space-y-3 text-sm">
        <div>
          <h3 className="break-words font-semibold text-zinc-100">
            {selected.owner.title
              ? `Worktree: ${selected.owner.title}`
              : "Worktree"}
          </h3>
          <p className="select-all break-all text-xs text-zinc-400">
            {selected.cwd}
          </p>
          <p className="mt-1 break-all text-[11px] text-zinc-500">
            {selected.branch ? `${selected.branch} · ` : ""}
            {selected.headSha.slice(0, 12)}
          </p>
        </div>
        {confirmDelete ? (
          <section
            role="alertdialog"
            aria-label="Delete this worktree?"
            className="space-y-2 rounded-lg border border-red-500/50 bg-red-500/10 p-3"
          >
            <h4 className="font-semibold text-zinc-100">
              Delete this worktree?
            </h4>
            <p className="break-all text-xs text-zinc-400">{selected.root}</p>
            <div className="flex flex-wrap gap-2">
              <button
                data-choice
                type="button"
                disabled={busy}
                onClick={back}
                className="min-h-9 rounded border border-zinc-700 px-3 py-1"
              >
                Cancel
              </button>
              <button
                data-choice
                type="button"
                disabled={busy}
                onClick={() => void remove(selected)}
                title="Keeps thread history and may disrupt other sessions"
                className="min-h-9 rounded bg-red-600 px-3 py-1 text-white disabled:opacity-50"
              >
                {busy ? "Deleting…" : "Delete worktree"}
              </button>
            </div>
            <p className="text-xs text-zinc-400">
              Keeps thread history and may disrupt other sessions
            </p>
          </section>
        ) : (
          <div className="space-y-2">
            {selected.owner.status === "resumable" &&
              selected.ownerThreadId && (
                <button
                  data-choice
                  type="button"
                  className={itemClass}
                  onClick={() =>
                    onResume(selected.ownerThreadId!, selected.cwd)
                  }
                >
                  Resume owner thread
                </button>
              )}
            <button
              data-choice
              type="button"
              className={itemClass}
              onClick={() => void copy(selected)}
            >
              Copy working directory
            </button>
            <button
              data-choice
              type="button"
              className={itemClass}
              disabled={selected.isCurrent}
              onClick={() => setConfirmDelete(true)}
            >
              Delete worktree
              {selected.isCurrent && (
                <span className="mt-1 block text-xs text-amber-300">
                  Switch to another checkout before deleting this one
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={back}
              className="min-h-9 rounded border border-zinc-700 px-3 py-1"
            >
              Back to worktrees
            </button>
          </div>
        )}
        {message && (
          <p role="status" className="break-words text-amber-300">
            {message}
          </p>
        )}
      </div>
    );
  }

  const needle = query.trim().toLowerCase();
  const entries = (data?.entries ?? []).filter(
    (entry) =>
      !needle || `${title(entry)} ${entry.cwd}`.toLowerCase().includes(needle),
  );
  return (
    <div {...picker} className="space-y-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-zinc-100">Managed worktrees</h3>
        <button
          type="button"
          onClick={onBack}
          className="min-h-9 rounded border border-zinc-700 px-3 py-1"
        >
          Back
        </button>
      </div>
      {loading && !data && <p role="status">Loading worktrees…</p>}
      {error && (
        <p role="alert" className="break-words text-red-400">
          Cannot list managed worktrees: {error}
        </p>
      )}
      {data && (
        <p className="text-zinc-400">
          {data.entries.length
            ? "Select a worktree to resume, copy its path, or delete it"
            : "No worktrees in this repository's configured pool"}
        </p>
      )}
      {data && data.entries.length > 0 && (
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.nativeEvent.isComposing &&
              entries.length
            ) {
              event.preventDefault();
              setMessage("");
              setConfirmDelete(false);
              setSelectedRoot(entries[0].root);
            }
          }}
          placeholder="Search worktrees"
          aria-label="Search worktrees"
          className="min-h-9 w-full rounded border border-zinc-700 bg-[var(--app-surface-composer)] px-2 text-zinc-100"
        />
      )}
      {needle && !entries.length && (
        <p role="status" className="text-zinc-400">
          No matching worktrees
        </p>
      )}
      <ul className="space-y-2">
        {entries.map((entry) => (
          <li key={entry.root}>
            <button
              data-choice
              type="button"
              className={itemClass}
              onClick={() => {
                setSelectedRoot(entry.root);
                setConfirmDelete(false);
                setMessage("");
              }}
            >
              <span className="flex flex-wrap items-center gap-2 break-all font-semibold text-zinc-100">
                {title(entry)}
                {entry.isCurrent && (
                  <span className="rounded bg-[var(--app-border-subtle)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--deck-accent)]">
                    Current
                  </span>
                )}
              </span>
              <span className="mt-1 block break-all text-xs text-zinc-400">
                {describe(entry)}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {data && (
        <p className="break-all text-[11px] text-zinc-500">Pool: {data.root}</p>
      )}
      {message && (
        <p role="status" className="break-words text-amber-300">
          {message}
        </p>
      )}
    </div>
  );
}

/** Upstream `/worktree` menu for the bound conversation. */
export default function WorktreePanel({
  threadId,
  cwd,
  allowFork = true,
  loadWorktrees,
  startWorktree,
  removeWorktree,
  onStarted,
  onStartEmpty,
  onResume,
}: {
  threadId: string | null;
  cwd: string | null;
  allowFork?: boolean;
  loadWorktrees?: () => Promise<CodexWorktreeList>;
  startWorktree?: (mode: CodexWorktreeMode) => Promise<void>;
  removeWorktree?: (root: string) => Promise<{ message: string }>;
  onStartEmpty: () => Promise<void>;
  onStarted?: (result: CodexWorktreeStartResult) => void;
  onResume: (threadId: string, cwd: string) => void;
}) {
  const [view, setView] = useState<"menu" | "browse">("menu");
  const [creating, setCreating] = useState<CodexWorktreeMode | null>(null);
  const [error, setError] = useState("");
  const picker = usePicker(view);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const menu = allowFork ? MENU : MENU.filter((item) => item.mode !== "fork");
  const start = async (mode: CodexWorktreeMode) => {
    if (creating) return;
    setCreating(mode);
    setError("");
    try {
      if (threadId) {
        if (startWorktree) {
          await startWorktree(mode);
        } else {
          const result = await startCodexWorktree(threadId, mode, cwd);
          if (mounted.current) onStarted?.(result);
        }
      } else await onStartEmpty();
    } catch (reason) {
      if (mounted.current)
        setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (mounted.current) setCreating(null);
    }
  };
  if (view === "browse")
    return (
      <WorktreeBrowser
        threadId={threadId}
        cwd={cwd}
        loadWorktrees={loadWorktrees}
        removeWorktree={removeWorktree}
        onResume={onResume}
        onBack={() => setView("menu")}
      />
    );
  return (
    <div {...picker} className="space-y-3 text-sm">
      <p className="text-zinc-400">
        A new worktree starts at the current commit. Uncommitted changes stay in
        this folder.
      </p>
      {menu.map((item, index) => (
        <button
          data-choice
          data-dialog-initial-focus={index === 0 || undefined}
          aria-keyshortcuts={String(index + 1)}
          aria-label={item.label}
          key={item.mode}
          type="button"
          disabled={!!creating}
          className={itemClass}
          onClick={() =>
            item.mode === "browse" ? setView("browse") : void start(item.mode)
          }
        >
          <span className="block font-semibold text-zinc-100">
            <span aria-hidden className="mr-2 font-mono text-zinc-400">
              {index + 1}.
            </span>
            {item.label}
          </span>
          <span className="mt-1 block text-xs text-zinc-400">
            {creating === item.mode ? "Creating worktree…" : item.description}
          </span>
        </button>
      ))}
      {error && (
        <p
          role="alert"
          className="whitespace-pre-wrap break-words text-red-400"
        >
          {error}
        </p>
      )}
    </div>
  );
}
