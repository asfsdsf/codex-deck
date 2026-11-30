import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Folder, Plus } from "lucide-react";
import {
  formatPathPlaceholder,
  searchProjectPaths,
} from "../../web/project-path-search";
import { abbreviateHomePath } from "../../web/session-list-model";
import { anchorBelow, FloatingPanel, type PopoverAnchor } from "./popover";

const RECENT_PROJECT_LIMIT = 6;
const MATCHING_PROJECT_LIMIT = 8;

function projectName(project: string): string {
  return (
    project
      .split(/[\\/]+/)
      .filter(Boolean)
      .at(-1) || project
  );
}

/**
 * Toolbar button that opens a small form for the new session's project path.
 * The most recently active projects are one press away, and typing narrows
 * every known project with a fuzzy match.
 */
export function NewSessionPopover({
  cwd,
  placeholder,
  onCwdChange,
  onCreate,
  creating,
  projects,
  openRequested = false,
  onOpenRequestHandled,
}: {
  cwd: string;
  placeholder: string;
  onCwdChange: (value: string) => void;
  onCreate: (cwdOverride?: string) => Promise<boolean>;
  creating: boolean;
  /** Every known project, most recently active first. */
  projects: readonly string[];
  /** Open as soon as shown (asked for elsewhere, e.g. the collapsed rail). */
  openRequested?: boolean;
  onOpenRequestHandled?: () => void;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<PopoverAnchor | null>(null);
  const [highlighted, setHighlighted] = useState(-1);
  useEffect(() => {
    if (!openRequested || !triggerRef.current) return;
    setAnchor(anchorBelow(triggerRef.current, "end"));
    onOpenRequestHandled?.();
  }, [openRequested, onOpenRequestHandled]);
  useEffect(() => {
    if (!anchor) setHighlighted(-1);
  }, [anchor]);
  const inputId = useId();
  const listId = `${inputId}-projects`;
  const query = cwd.trim();
  const shownProjects = useMemo(
    () =>
      query
        ? searchProjectPaths(projects, query, MATCHING_PROJECT_LIMIT)
        : projects.slice(0, RECENT_PROJECT_LIMIT),
    [projects, query],
  );
  const activeIndex = highlighted < shownProjects.length ? highlighted : -1;
  const create = (cwdOverride?: string) => {
    void onCreate(cwdOverride).then((created) => {
      if (created) setAnchor(null);
    });
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={Boolean(anchor)}
        title="New session"
        aria-label="New session"
        disabled={creating}
        onClick={() =>
          setAnchor((current) =>
            current ? null : anchorBelow(triggerRef.current!, "end"),
          )
        }
        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-zinc-100 px-2 text-[12px] font-medium text-zinc-950 transition-colors hover:bg-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60 disabled:cursor-wait disabled:opacity-60 pointer-coarse:h-9"
      >
        <Plus className="h-3.5 w-3.5" strokeWidth={2.25} aria-hidden="true" />
        <span className="@max-[15rem]:hidden">New</span>
      </button>
      {anchor ? (
        <FloatingPanel
          anchor={anchor}
          role="dialog"
          label="New session"
          triggerRef={triggerRef}
          onClose={() => setAnchor(null)}
          className="w-[300px] p-2.5"
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              create(activeIndex >= 0 ? shownProjects[activeIndex] : undefined);
            }}
            className="space-y-2"
          >
            <label
              htmlFor={inputId}
              className="block px-0.5 text-[11px] font-medium text-zinc-500"
            >
              Project path
            </label>
            <input
              id={inputId}
              type="text"
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={shownProjects.length > 0}
              aria-controls={listId}
              aria-activedescendant={
                activeIndex >= 0 ? `${listId}-${activeIndex}` : undefined
              }
              value={cwd}
              placeholder={formatPathPlaceholder(placeholder)}
              onChange={(event) => {
                setHighlighted(-1);
                onCwdChange(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key !== "ArrowDown" && event.key !== "ArrowUp")
                  return;
                if (!shownProjects.length) return;
                event.preventDefault();
                setHighlighted((current) => {
                  const index = current < shownProjects.length ? current : -1;
                  return event.key === "ArrowDown"
                    ? Math.min(index + 1, shownProjects.length - 1)
                    : Math.max(index - 1, -1);
                });
              }}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              autoComplete="off"
              className="project-path-placeholder-tail h-8 w-full rounded-md border border-zinc-700 bg-zinc-900 px-2 font-mono text-[12px] text-zinc-200 placeholder:text-zinc-500 focus:border-zinc-500 focus:outline-none pointer-coarse:h-10 pointer-coarse:text-base"
            />
            <button
              type="submit"
              disabled={creating}
              className="h-8 w-full rounded-md bg-zinc-100 text-[12px] font-medium text-zinc-950 transition-colors hover:bg-zinc-200 disabled:cursor-wait disabled:opacity-60 pointer-coarse:h-10"
            >
              {creating ? "Creating..." : "Create session"}
            </button>
          </form>
          {projects.length ? (
            <div className="mt-2 border-t border-[var(--app-border-subtle)] pt-2">
              <p
                id={`${listId}-label`}
                className="px-0.5 pb-1 text-[11px] font-medium text-zinc-500"
              >
                {query ? "Matching projects" : "Recent projects"}
              </p>
              {shownProjects.length ? (
                <ul
                  id={listId}
                  role="listbox"
                  aria-labelledby={`${listId}-label`}
                  className="max-h-[min(19rem,45vh)] space-y-0.5 overflow-y-auto"
                >
                  {shownProjects.map((project, index) => (
                    <li
                      key={project}
                      id={`${listId}-${index}`}
                      role="option"
                      aria-selected={index === activeIndex}
                      aria-disabled={creating || undefined}
                      title={`New session in ${project}`}
                      // Keep focus in the path field so typing carries on.
                      onMouseDown={(event) => event.preventDefault()}
                      onMouseEnter={() => setHighlighted(index)}
                      onClick={() => {
                        if (!creating) create(project);
                      }}
                      className={`flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left transition-colors hover:bg-[var(--app-border-subtle)] aria-disabled:cursor-wait aria-disabled:opacity-60 pointer-coarse:min-h-10 ${
                        index === activeIndex
                          ? "bg-[var(--app-border-subtle)]"
                          : ""
                      }`}
                    >
                      <Folder
                        className="h-3.5 w-3.5 shrink-0 text-zinc-500"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[12px] text-zinc-200">
                          {projectName(project)}
                        </span>
                        <span className="block truncate font-mono text-[10px] text-zinc-500">
                          {abbreviateHomePath(project)}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="px-0.5 pb-0.5 text-[11px] text-zinc-500">
                  No known project matches. Create session uses the path as
                  typed.
                </p>
              )}
            </div>
          ) : null}
        </FloatingPanel>
      ) : null}
    </>
  );
}
