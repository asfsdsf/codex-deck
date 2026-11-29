import { useEffect, useId, useRef, useState } from "react";
import { Folder, Plus } from "lucide-react";
import { abbreviateHomePath } from "../../web/session-list-model";
import { anchorBelow, FloatingPanel, type PopoverAnchor } from "./popover";

function projectName(project: string): string {
  return (
    project
      .split(/[\\/]+/)
      .filter(Boolean)
      .at(-1) || project
  );
}

/**
 * Toolbar button that opens a small form for the new session's project path,
 * with the most recently active projects one press away.
 */
export function NewSessionPopover({
  cwd,
  placeholder,
  onCwdChange,
  onCreate,
  creating,
  recentProjects,
  openRequested = false,
  onOpenRequestHandled,
}: {
  cwd: string;
  placeholder: string;
  onCwdChange: (value: string) => void;
  onCreate: (cwdOverride?: string) => Promise<boolean>;
  creating: boolean;
  recentProjects: readonly string[];
  /** Open as soon as shown (asked for elsewhere, e.g. the collapsed rail). */
  openRequested?: boolean;
  onOpenRequestHandled?: () => void;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<PopoverAnchor | null>(null);
  useEffect(() => {
    if (!openRequested || !triggerRef.current) return;
    setAnchor(anchorBelow(triggerRef.current, "end"));
    onOpenRequestHandled?.();
  }, [openRequested, onOpenRequestHandled]);
  const inputId = useId();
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
              create();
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
              value={cwd}
              placeholder={placeholder}
              onChange={(event) => onCwdChange(event.target.value)}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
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
          {recentProjects.length ? (
            <div className="mt-2 border-t border-[var(--app-border-subtle)] pt-2">
              <p className="px-0.5 pb-1 text-[11px] font-medium text-zinc-500">
                Recent projects
              </p>
              <ul className="space-y-0.5">
                {recentProjects.map((project) => (
                  <li key={project}>
                    <button
                      type="button"
                      disabled={creating}
                      onClick={() => create(project)}
                      title={`New session in ${project}`}
                      className="flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-left transition-colors hover:bg-[var(--app-border-subtle)] focus-visible:bg-[var(--app-border-subtle)] focus-visible:outline-none disabled:cursor-wait disabled:opacity-60 pointer-coarse:min-h-10"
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
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </FloatingPanel>
      ) : null}
    </>
  );
}
