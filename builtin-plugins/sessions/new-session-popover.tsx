import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ChevronDown, Folder, Plus } from "lucide-react";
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

/** A required name asked for before the project path, such as a workflow ID. */
export interface NewItemNameField {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  hint?: string;
  /** Why the value cannot be used, or null when it can. */
  validate: (value: string) => string | null;
}

/**
 * Toolbar button that opens a small form for the new session's (or
 * terminal's, or workflow's) project path. The most recently active projects
 * are one press away, and typing narrows every known project with a fuzzy
 * match.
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
  noun = "session",
  nameField,
  projectPicker,
  onBeginDraft,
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
  /** What the button creates: "session", "terminal" or "workflow". */
  noun?: string;
  nameField?: NewItemNameField;
  /** Project selector on the blank session canvas. */
  projectPicker?: boolean;
  /** Session toolbar shortcut. Terminal and workflow keep the path form. */
  onBeginDraft?: () => void;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const [anchor, setAnchor] = useState<PopoverAnchor | null>(null);
  const [highlighted, setHighlighted] = useState(-1);
  const [nameError, setNameError] = useState<string | null>(null);
  useEffect(() => {
    if (!openRequested || !triggerRef.current) return;
    setAnchor(anchorBelow(triggerRef.current, "end"));
    onOpenRequestHandled?.();
  }, [openRequested, onOpenRequestHandled]);
  useEffect(() => {
    if (anchor) return;
    setHighlighted(-1);
    setNameError(null);
  }, [anchor]);
  const inputId = useId();
  const nameId = `${inputId}-name`;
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
    const problem = nameField?.validate(nameField.value) ?? null;
    if (problem) {
      setNameError(problem);
      nameInputRef.current?.focus();
      return;
    }
    void onCreate(cwdOverride).then((created) => {
      if (created) setAnchor(null);
    });
  };
  const title = projectPicker ? "Choose project" : `New ${noun}`;
  const submitLabel = projectPicker ? "Use project" : `Create ${noun}`;

  return (
    <>
      {projectPicker ? (
        <button
          ref={triggerRef}
          type="button"
          title={placeholder || title}
          aria-label={title}
          aria-haspopup="dialog"
          aria-expanded={Boolean(anchor)}
          disabled={creating}
          onClick={() =>
            setAnchor((current) =>
              current ? null : anchorBelow(triggerRef.current!),
            )
          }
          className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-[var(--app-border-subtle)] focus-visible:outline-2 focus-visible:outline-[var(--deck-accent)]"
        >
          <Folder className="size-4 shrink-0 text-zinc-400" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-zinc-100">
              {placeholder ? projectName(placeholder) : title}
            </span>
            <span
              dir="rtl"
              className="mt-0.5 block truncate text-left text-xs text-zinc-400"
            >
              <bdi>
                {placeholder
                  ? abbreviateHomePath(placeholder)
                  : "Enter a path or choose a recent project"}
              </bdi>
            </span>
          </span>
          <ChevronDown className="size-4 shrink-0 text-zinc-400" />
        </button>
      ) : (
        <button
          ref={triggerRef}
          type="button"
          aria-haspopup={onBeginDraft ? undefined : "dialog"}
          aria-expanded={onBeginDraft ? undefined : Boolean(anchor)}
          title={title}
          aria-label={title}
          disabled={creating}
          onClick={
            onBeginDraft ??
            (() =>
              setAnchor((current) =>
                current ? null : anchorBelow(triggerRef.current!, "end"),
              ))
          }
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-zinc-100 px-2 text-[12px] font-medium text-zinc-950 transition-colors hover:bg-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60 disabled:cursor-wait disabled:opacity-60 pointer-coarse:h-9"
        >
          <Plus className="h-3.5 w-3.5" strokeWidth={2.25} aria-hidden="true" />
          <span className="@max-[15rem]:hidden">New</span>
        </button>
      )}
      {anchor ? (
        <FloatingPanel
          anchor={anchor}
          role="dialog"
          label={title}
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
            {nameField ? (
              <>
                <label
                  htmlFor={nameId}
                  className="block px-0.5 text-[11px] font-medium text-zinc-500"
                >
                  {nameField.label}
                </label>
                <input
                  ref={nameInputRef}
                  id={nameId}
                  type="text"
                  value={nameField.value}
                  placeholder={nameField.placeholder}
                  aria-invalid={nameError ? true : undefined}
                  aria-describedby={`${nameId}-hint`}
                  onChange={(event) => {
                    setNameError(null);
                    nameField.onChange(event.target.value);
                  }}
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                  autoComplete="off"
                  className={`h-8 w-full rounded-md border bg-zinc-900 px-2 font-mono text-[12px] text-zinc-200 placeholder:text-zinc-500 focus:outline-none pointer-coarse:h-10 pointer-coarse:text-base ${nameError ? "border-red-500/70 focus:border-red-400" : "border-zinc-700 focus:border-zinc-500"}`}
                />
                {nameError || nameField.hint ? (
                  <p
                    id={`${nameId}-hint`}
                    role={nameError ? "alert" : undefined}
                    className={`px-0.5 text-[11px] ${nameError ? "text-red-400" : "text-zinc-500"}`}
                  >
                    {nameError ?? nameField.hint}
                  </p>
                ) : null}
              </>
            ) : null}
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
              placeholder={formatPathPlaceholder(placeholder || "Project path")}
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
              {creating ? "Creating..." : submitLabel}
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
                      title={`New ${noun} in ${project}`}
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
                  No known project matches. {submitLabel} uses the path as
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
