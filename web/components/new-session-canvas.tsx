import { useId, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Check,
  ChevronDown,
  GitBranch,
  GitFork,
  Monitor,
  RefreshCw,
  Search,
} from "lucide-react";
import type { SessionBranches } from "@codex-deck/api";
import {
  anchorBelow,
  FloatingPanel,
  type PopoverAnchor,
} from "../../builtin-plugins/sessions/popover";
import { NewSessionPopover } from "../shell-parts";
import {
  branchName,
  newSessionDraft,
  type NewSessionDraft,
} from "../new-session-checkout";
import type { useNewSessionCheckout } from "../hooks/use-new-session-checkout";

function BranchPicker({
  repo,
  draft,
  onChange,
  disabled,
}: {
  repo: SessionBranches;
  draft: NewSessionDraft;
  onChange: (draft: NewSessionDraft) => void;
  disabled: boolean;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const [anchor, setAnchor] = useState<PopoverAnchor | null>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const current = repo.currentRef ?? "HEAD";
  const value = draft.ref ?? current;
  const title = draft.mode === "worktree" ? "Starting branch" : "Local branch";
  const label = (ref: string) =>
    ref === "HEAD" ? `Detached at ${repo.head?.slice(0, 7)}` : branchName(ref);
  const choices = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return [
      current,
      ...repo.branches.filter(
        (ref) =>
          ref !== current &&
          (draft.mode === "worktree" || ref.startsWith("refs/heads/")),
      ),
    ].filter((ref) => branchName(ref).toLowerCase().includes(needle));
  }, [current, repo.branches, draft.mode, query]);
  const choose = (ref: string) => {
    onChange({ ...draft, ref: ref === current ? null : ref });
    setAnchor(null);
    trigger.current?.focus({ preventScroll: true });
  };
  const activeIndex = Math.min(active, choices.length - 1);
  return (
    <>
      <button
        type="button"
        ref={trigger}
        disabled={disabled}
        className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-lg px-3 text-left text-sm hover:bg-[var(--app-border-subtle)] focus-visible:outline-2 focus-visible:outline-[var(--deck-accent)]"
        aria-label={`${title}: ${label(value)}`}
        aria-expanded={!!anchor}
        aria-haspopup="dialog"
        onClick={() => {
          setQuery("");
          setActive(0);
          setAnchor(anchor ? null : anchorBelow(trigger.current!));
        }}
      >
        <GitBranch className="size-4 shrink-0 text-zinc-400" />
        <span
          className="min-w-0 flex-1 truncate font-mono text-[13px]"
          title={label(value)}
        >
          {label(value)}
        </span>
        {value === current && (
          <span className="text-xs text-zinc-400">Current</span>
        )}
        <ChevronDown className="size-4 shrink-0 text-zinc-400" />
      </button>
      {anchor && (
        <FloatingPanel
          anchor={anchor}
          role="dialog"
          label={title}
          triggerRef={trigger}
          onClose={() => setAnchor(null)}
          className="w-[22rem] p-1.5"
        >
          <div className="flex items-center gap-2 border-b border-[var(--deck-border)] px-2">
            <Search className="size-4 shrink-0 text-zinc-400" />
            <input
              type="text"
              role="combobox"
              aria-controls={listId}
              aria-expanded
              aria-autocomplete="list"
              aria-activedescendant={
                activeIndex < 0 ? undefined : `${listId}-${activeIndex}`
              }
              aria-label="Search branches"
              placeholder="Search branches"
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="off"
              className="h-10 min-w-0 flex-1 bg-transparent text-sm text-zinc-100 outline-none pointer-coarse:text-base"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActive(0);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || !choices.length) return;
                if (event.key === "Enter") {
                  event.preventDefault();
                  choose(choices[activeIndex]);
                  return;
                }
                if (event.key !== "ArrowUp" && event.key !== "ArrowDown")
                  return;
                event.preventDefault();
                const next =
                  (activeIndex +
                    (event.key === "ArrowUp" ? -1 : 1) +
                    choices.length) %
                  choices.length;
                setActive(next);
                document
                  .getElementById(`${listId}-${next}`)
                  ?.scrollIntoView({ block: "nearest" });
              }}
            />
          </div>
          <div
            role="listbox"
            id={listId}
            aria-label={title}
            className="mt-1 max-h-[min(17rem,40dvh)] space-y-0.5 overflow-y-auto"
          >
            {choices.map((ref, index) => (
              <button
                type="button"
                key={ref}
                role="option"
                id={`${listId}-${index}`}
                aria-selected={ref === value}
                onMouseMove={() => setActive(index)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(ref)}
                className={`flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] pointer-coarse:min-h-11 ${index === activeIndex ? "bg-[var(--app-border-subtle)]" : ""}`}
              >
                <span
                  className="min-w-0 flex-1 truncate font-mono text-zinc-100"
                  title={label(ref)}
                >
                  {label(ref)}
                </span>
                <span className="text-xs text-zinc-400">
                  {ref === current
                    ? "Current"
                    : ref.startsWith("refs/remotes/")
                      ? "Remote"
                      : "Local"}
                </span>
                {ref === value && (
                  <Check className="size-4 text-[var(--deck-accent)]" />
                )}
              </button>
            ))}
            {!choices.length && (
              <p className="p-3 text-sm text-zinc-400">No matching branches</p>
            )}
          </div>
        </FloatingPanel>
      )}
    </>
  );
}

/** The composer below this canvas is the regular Codex composer. Only the
 * first send needs the project and checkout selection. */
export default function NewSessionCanvas({
  draft,
  onChange,
  projects,
  workspace,
  busy,
  defaultProjectHint,
  children,
}: {
  draft: NewSessionDraft;
  onChange: (draft: NewSessionDraft) => void;
  projects: readonly string[];
  workspace: ReturnType<typeof useNewSessionCheckout>;
  busy: boolean;
  defaultProjectHint?: string;
  children?: ReactNode;
}) {
  const [path, setPath] = useState("");
  const { repository: repo, loading, refresh, error, loadError } = workspace;
  const worktree = draft.mode === "worktree";
  const current = !draft.ref || draft.ref === (repo?.currentRef ?? "HEAD");
  const unavailable = !draft.cwd
    ? (defaultProjectHint ?? "Select a project to choose a branch.")
    : loadError
      ? loadError
      : !repo?.head && loading
        ? "Checking project…"
        : !repo
          ? "Worktrees are available in Git repositories."
          : !repo.head
            ? "Make the first commit to enable worktrees."
            : null;
  return (
    <div className="flex h-full w-full overflow-y-auto overscroll-contain px-4 py-6 text-[var(--deck-fg)] sm:px-6">
      <section
        aria-label="New session setup"
        className="m-auto w-full min-w-0 max-w-[26rem]"
      >
        <h1 className="mb-6 text-center text-[23px] font-semibold tracking-tight">
          New session
        </h1>
        <div className="mb-4 rounded-xl border border-[var(--deck-border)] bg-[var(--deck-surface)]">
          <NewSessionPopover
            projectPicker
            projects={projects}
            cwd={path}
            placeholder={draft.cwd}
            onCwdChange={setPath}
            creating={busy}
            onCreate={async (project) => {
              const next = (project ?? path).trim() || draft.cwd;
              if (!next) return false;
              if (next !== draft.cwd)
                onChange(newSessionDraft(next, draft.composerKey));
              setPath("");
              return true;
            }}
          />
        </div>
        <div
          role="group"
          aria-label="Checkout"
          className="grid grid-cols-2 gap-2 rounded-xl bg-[var(--app-border-subtle)] p-1"
        >
          {(["local", "worktree"] as const).map((mode) => {
            const Icon = mode === "local" ? Monitor : GitFork;
            const selected = mode === draft.mode;
            return (
              <button
                type="button"
                key={mode}
                aria-pressed={selected}
                disabled={busy || (mode === "worktree" && !repo?.head)}
                className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border text-sm font-medium focus-visible:outline-2 focus-visible:outline-[var(--deck-accent)] disabled:cursor-not-allowed disabled:opacity-50 ${selected ? "border-[var(--deck-border)] bg-[var(--app-surface-composer)] text-zinc-100 shadow-sm" : "border-transparent text-zinc-400 enabled:hover:text-zinc-100"}`}
                onClick={() =>
                  onChange({
                    ...draft,
                    mode,
                    ref:
                      mode === "local" && draft.ref?.startsWith("refs/remotes/")
                        ? null
                        : draft.ref,
                  })
                }
              >
                <Icon
                  className={`size-4 ${selected ? "text-[var(--deck-accent)]" : ""}`}
                />
                {mode === "local" ? "Local" : "Worktree"}
              </button>
            );
          })}
        </div>
        <div className="mt-4 mb-1.5 flex items-center justify-between gap-3 px-1">
          <span className="text-xs font-medium text-zinc-400">
            {repo?.head
              ? worktree
                ? "Starting branch"
                : "Local branch"
              : "Git"}
          </span>
          {draft.cwd && (
            <button
              type="button"
              title="Refresh branches"
              aria-label="Refresh branches"
              disabled={loading || busy}
              onClick={refresh}
              className="-my-1.5 flex size-7 items-center justify-center rounded-md text-zinc-400 hover:bg-[var(--app-border-subtle)] hover:text-zinc-100"
            >
              <RefreshCw
                className={`size-3.5 ${loading ? "animate-spin" : ""}`}
              />
            </button>
          )}
        </div>
        {repo?.head && (
          <div className="flex rounded-xl border border-[var(--deck-border)] bg-[var(--deck-surface)]">
            <BranchPicker
              repo={repo}
              draft={draft}
              onChange={onChange}
              disabled={busy}
            />
          </div>
        )}
        <div
          aria-live="polite"
          className="mt-2 min-h-10 px-1 text-xs leading-5 text-zinc-400"
        >
          <p
            className={
              loadError || (error && !unavailable)
                ? "break-words text-[var(--deck-danger)]"
                : ""
            }
          >
            {unavailable ||
              error ||
              (worktree
                ? "Your first message creates a separate checkout. Your project folder stays on its current branch."
                : current
                  ? "Work directly in this project folder."
                  : "Sending your first message will switch this folder’s branch for everyone using it.")}
          </p>
          {worktree && current && repo?.hasChanges && (
            <label className="mt-2 flex min-h-8 cursor-pointer items-center gap-2 text-[13px] text-zinc-200">
              <input
                type="checkbox"
                className="size-4 accent-[var(--deck-accent)]"
                checked={draft.includeChanges}
                disabled={busy}
                onChange={(event) =>
                  onChange({ ...draft, includeChanges: event.target.checked })
                }
              />
              Include uncommitted changes
            </label>
          )}
        </div>
        {children}
      </section>
    </div>
  );
}
