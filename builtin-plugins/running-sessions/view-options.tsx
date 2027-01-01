import { useId, useRef, useState } from "react";
import { SlidersHorizontal } from "lucide-react";
import type { CodexHomeDescriptor } from "@codex-deck/api";
import {
  anchorBelow,
  FloatingPanel,
  type PopoverAnchor,
} from "../sessions/popover";
import { Segmented } from "../sessions/view-options";
import { defaultView, sources, type SessionView, type Show } from "./sessions";

const showOptions: { value: Show; label: string }[] = [
  { value: "running", label: "Running" },
  { value: "open", label: "All open" },
  { value: "waiting", label: "Waiting for you" },
  { value: "idle", label: "Idle" },
];

const selectClass =
  "h-8 w-full min-w-0 rounded-md border border-zinc-700 bg-zinc-900 px-2 text-xs text-zinc-200 focus:outline-2 focus:outline-cyan-400/60 disabled:opacity-60 pointer-coarse:h-10 pointer-coarse:text-base";

export default function ViewOptions({
  view,
  update,
  counts,
  homes,
  projects,
}: {
  view: SessionView;
  update(patch: Partial<SessionView>): void;
  counts: Record<Show, number>;
  homes: readonly CodexHomeDescriptor[];
  projects: ReadonlyMap<string, string>;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const runningRef = useRef<HTMLInputElement>(null);
  const [anchor, setAnchor] = useState<PopoverAnchor | null>(null);
  const showId = useId();
  const customized =
    view.show !== "running" ||
    view.source !== "all" ||
    view.homeId ||
    view.project ||
    view.groupBy !== "home" ||
    view.density !== defaultView.density ||
    view.collapsed.size > 0;
  const choices = homes.filter(
    (home) => view.source === "all" || (home.kind ?? "codex") === view.source,
  );
  const selected = choices.find((home) => home.id === view.homeId);
  const chatOnly = view.source === "llm" || selected?.kind === "llm";
  // Chat never waits for approval or holds an idle conversation. Broaden
  // an incompatible status when switching to a provider.
  const changeScope = (source: SessionView["source"], homeId: string) => {
    const chat =
      source === "llm" ||
      homes.find((home) => home.id === homeId)?.kind === "llm";
    update({
      source,
      homeId,
      project: "",
      show:
        chat && (view.show === "waiting" || view.show === "idle")
          ? "open"
          : view.show,
    });
  };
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
        className="relative inline-flex size-7 shrink-0 items-center justify-center rounded-md text-[var(--deck-fg-muted)] transition-colors hover:bg-zinc-800/70 hover:text-zinc-100 aria-expanded:bg-zinc-800/70 aria-expanded:text-zinc-100 focus-visible:outline-2 focus-visible:outline-cyan-400/60 pointer-coarse:size-9"
      >
        <SlidersHorizontal size={16} aria-hidden="true" />
        {customized && (
          <span
            aria-hidden="true"
            className="absolute top-1 right-1 size-1.5 rounded-full bg-cyan-400"
          />
        )}
      </button>
      {anchor && (
        <FloatingPanel
          anchor={anchor}
          role="dialog"
          label="Running sessions view options"
          triggerRef={triggerRef}
          onClose={() => setAnchor(null)}
          className="max-h-[calc(100dvh-8px)] w-[304px] space-y-3 overflow-y-auto overscroll-contain p-2.5"
        >
          <fieldset className="min-w-0 space-y-1">
            <legend className="px-0.5 text-[11px] font-medium text-[var(--deck-fg-muted)]">
              Show
              {chatOnly && (
                <span className="ml-2 font-normal text-zinc-400">
                  Chat only holds active replies
                </span>
              )}
            </legend>
            <div className="grid grid-cols-2 gap-0.5 rounded-md bg-zinc-800/60 p-0.5">
              {showOptions.map(({ value, label }) => (
                <label
                  key={value}
                  className="relative flex min-h-7 cursor-pointer items-center justify-between gap-1 rounded px-2 text-xs text-zinc-400 hover:text-zinc-100 has-checked:bg-zinc-700/80 has-checked:font-medium has-checked:text-zinc-50 has-disabled:cursor-default has-disabled:opacity-50 has-focus-visible:ring-2 has-focus-visible:ring-cyan-400/60 pointer-coarse:min-h-9"
                >
                  <input
                    ref={value === "running" ? runningRef : undefined}
                    type="radio"
                    name={showId}
                    aria-label={label}
                    checked={view.show === value}
                    disabled={
                      chatOnly && (value === "waiting" || value === "idle")
                    }
                    onChange={() => update({ show: value })}
                    className="absolute inset-0 size-full cursor-pointer opacity-0 disabled:cursor-default"
                  />
                  {label}
                  <span className="text-[11px] tabular-nums">
                    {counts[value]}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <Segmented<SessionView["source"]>
            label="Source"
            value={view.source}
            options={[
              { value: "all", label: "All" },
              { value: "codex", label: sources.codex },
              { value: "agent", label: sources.agent },
              { value: "llm", label: sources.llm },
            ]}
            onChange={(source) => {
              if (source !== view.source) changeScope(source, "");
            }}
          />
          <label className="block space-y-1 text-[11px] font-medium text-[var(--deck-fg-muted)]">
            Home
            <select
              className={selectClass}
              value={view.homeId}
              onChange={(event) => changeScope(view.source, event.target.value)}
            >
              <option value="">All homes</option>
              {view.homeId && !selected && (
                <option value={view.homeId}>{view.homeId} (unavailable)</option>
              )}
              {choices.map((home) => (
                <option key={home.id} value={home.id}>
                  {home.label} · {sources[home.kind ?? "codex"]}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1 text-[11px] font-medium text-[var(--deck-fg-muted)]">
            Project
            <select
              className={selectClass}
              value={view.project}
              disabled={!projects.size}
              onChange={(event) => update({ project: event.target.value })}
            >
              <option value="">
                {chatOnly ? "No projects for chat" : "All projects"}
              </option>
              {Array.from(projects, ([path, label]) => (
                <option key={path} value={path} title={path}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <Segmented<SessionView["groupBy"]>
            label="Group by"
            value={view.groupBy}
            options={[
              { value: "home", label: "Home" },
              { value: "status", label: "Status" },
              { value: "project", label: "Project" },
            ]}
            onChange={(groupBy) => update({ groupBy })}
          />
          <Segmented<SessionView["density"]>
            label="Density"
            value={view.density}
            options={[
              { value: "compact", label: "Compact" },
              { value: "comfortable", label: "Comfortable" },
            ]}
            onChange={(density) => update({ density })}
          />
          <div className="flex items-center justify-between border-t border-zinc-700 pt-2 text-xs">
            <button
              type="button"
              className="rounded px-2 py-1.5 text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
              disabled={!customized && !view.query}
              onClick={() => {
                update(defaultView);
                // Reset disables this button. Keep keyboard focus in the dialog.
                runningRef.current?.focus();
              }}
            >
              Reset view
            </button>
            <button
              type="button"
              className="rounded px-2 py-1.5 font-medium text-cyan-400 hover:bg-zinc-800"
              onClick={() => {
                setAnchor(null);
                triggerRef.current?.focus();
              }}
            >
              Done
            </button>
          </div>
        </FloatingPanel>
      )}
    </>
  );
}
