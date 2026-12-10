import { useId, useMemo, useRef, useState } from "react";
import { SlidersHorizontal } from "lucide-react";
import {
  SESSION_LIST_KINDS,
  SESSION_LIST_SHOW_LABELS,
  getDefaultSessionListViewOptions,
  type SessionListKind,
  type SessionListSortBy,
  type SessionListViewOptions,
} from "../../web/session-list-model";
import { anchorBelow, FloatingPanel, type PopoverAnchor } from "./popover";

export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (value: T) => void;
}) {
  return (
    <div className="space-y-1">
      <p className="px-0.5 text-[11px] font-medium text-zinc-500">{label}</p>
      <div
        role="radiogroup"
        aria-label={label}
        className="grid gap-0.5 rounded-md bg-zinc-800/60 p-0.5"
        style={{
          gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))`,
        }}
      >
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={value === option.value}
            onClick={() => onChange(option.value)}
            className={`min-h-7 truncate rounded px-1.5 text-[12px] transition-colors pointer-coarse:min-h-9 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60 ${
              value === option.value
                ? "bg-zinc-700/80 font-medium text-zinc-50"
                : "text-zinc-400 hover:text-zinc-100"
            }`}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

const SORT_LABELS: Record<SessionListSortBy, string> = {
  activity: "Last activity",
  created: "Created",
};

const KIND_NOUNS: Record<SessionListKind, string> = {
  session: "Session",
  conversation: "Conversation",
  terminal: "Terminal",
  workflow: "Workflow",
};

function projectLabel(project: string): string {
  return (
    project
      .split(/[\\/]+/)
      .filter(Boolean)
      .at(-1) || project
  );
}

export function SessionListViewOptionsButton({
  options,
  onChange,
  projectOptions,
  projectFilter,
  onProjectFilterChange,
  showSideChatOption,
  kind = "session",
}: {
  kind?: SessionListKind;
  options: SessionListViewOptions;
  onChange: (options: SessionListViewOptions) => void;
  projectOptions?: readonly string[];
  projectFilter?: string | null;
  onProjectFilterChange?: (project: string | null) => void;
  showSideChatOption: boolean;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<PopoverAnchor | null>(null);
  const selectId = useId();
  const sideChatId = useId();
  const sortedProjects = useMemo(
    () =>
      [...(projectOptions ?? [])].sort((a, b) =>
        projectLabel(a).localeCompare(projectLabel(b)),
      ),
    [projectOptions],
  );
  const spec = SESSION_LIST_KINDS[kind];
  const defaults = getDefaultSessionListViewOptions(kind);
  const customized =
    options.groupBy !== defaults.groupBy ||
    options.sortBy !== defaults.sortBy ||
    options.show !== "all" ||
    Boolean(projectFilter);
  const update = (patch: Partial<SessionListViewOptions>) =>
    onChange({ ...options, ...patch });

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label="View options"
        title="View options"
        aria-haspopup="dialog"
        aria-expanded={Boolean(anchor)}
        onClick={() =>
          setAnchor((current) =>
            current ? null : anchorBelow(triggerRef.current!, "end"),
          )
        }
        className={`relative inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-zinc-800/70 hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60 pointer-coarse:h-9 pointer-coarse:w-9 ${anchor ? "bg-zinc-800/70 text-zinc-100" : "text-zinc-400"}`}
      >
        <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
        {customized ? (
          <span
            aria-hidden="true"
            className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-cyan-400"
          />
        ) : null}
      </button>
      {anchor ? (
        <FloatingPanel
          anchor={anchor}
          role="dialog"
          label={`${KIND_NOUNS[kind]} list view options`}
          triggerRef={triggerRef}
          onClose={() => setAnchor(null)}
          className="w-[272px] space-y-3 p-2.5"
        >
          <Segmented
            label="Group by"
            value={options.groupBy}
            options={[
              { value: "project", label: "Project" },
              { value: "date", label: "Date" },
              { value: "none", label: "None" },
            ]}
            onChange={(groupBy) => update({ groupBy })}
          />
          {spec.sortBy.length > 1 ? (
            <Segmented
              label="Sort by"
              value={options.sortBy}
              options={spec.sortBy.map((value) => ({
                value,
                label: SORT_LABELS[value],
              }))}
              onChange={(sortBy) => update({ sortBy })}
            />
          ) : null}
          {spec.show.length > 1 ? (
            <Segmented
              label="Show"
              value={options.show}
              options={spec.show.map((value) => ({
                value,
                label: SESSION_LIST_SHOW_LABELS[value],
              }))}
              onChange={(show) => update({ show })}
            />
          ) : null}
          <Segmented
            label="Density"
            value={options.density}
            options={[
              { value: "compact", label: "Compact" },
              { value: "comfortable", label: "Comfortable" },
            ]}
            onChange={(density) => update({ density })}
          />
          {onProjectFilterChange ? (
            <div className="space-y-1">
              <label
                htmlFor={selectId}
                className="block px-0.5 text-[11px] font-medium text-zinc-500"
              >
                Project
              </label>
              <select
                id={selectId}
                value={projectFilter ?? ""}
                onChange={(event) =>
                  onProjectFilterChange(event.target.value || null)
                }
                className="h-8 w-full rounded-md border border-zinc-700 bg-zinc-900 px-2 text-[12px] text-zinc-200 focus:border-zinc-500 focus:outline-none pointer-coarse:h-10 pointer-coarse:text-base"
              >
                <option value="">All projects</option>
                {sortedProjects.map((project) => (
                  <option key={project} value={project} title={project}>
                    {projectLabel(project)} — {project}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          {showSideChatOption ? (
            <label
              htmlFor={sideChatId}
              className="flex min-h-7 cursor-pointer items-center gap-2 px-0.5 text-[12px] text-zinc-300"
            >
              <input
                id={sideChatId}
                type="checkbox"
                checked={options.includeSideChats}
                onChange={(event) =>
                  update({ includeSideChats: event.target.checked })
                }
                className="h-3.5 w-3.5 accent-cyan-500"
              />
              Show side chats inside conversations
            </label>
          ) : null}
        </FloatingPanel>
      ) : null}
    </>
  );
}
