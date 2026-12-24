/** The bars above the center while it shows no conversation. */
import type { TerminalSummary, WorkflowSummary } from "@codex-deck/api";
import {
  FullscreenToggleButton,
  ThemeToggleButton,
} from "../../web/shell-parts";
import { getPathBaseName } from "../../web/path-utils";

interface HeaderProps {
  resolvedTheme: "light" | "dark";
  onToggleTheme(): void;
}

export function TerminalHeader({
  terminal,
  resolvedTheme,
  onToggleTheme,
  onCopyProjectPath,
}: HeaderProps & {
  terminal: TerminalSummary | null;
  onCopyProjectPath(path: string): void;
}) {
  return (
    <>
      <div className="min-w-0 flex-1 text-sm text-zinc-300">
        {terminal?.cwd?.trim() ? (
          <button
            type="button"
            onClick={() => onCopyProjectPath(terminal.cwd)}
            className="max-w-full truncate text-left text-sm text-zinc-300 transition-colors hover:text-zinc-100"
            title={`Copy project path: ${terminal.cwd}`}
            aria-label="Copy project path"
          >
            {terminal.display || "Terminal"}
          </button>
        ) : (
          terminal?.display || "Terminal"
        )}
      </div>
      <ThemeToggleButton
        resolvedTheme={resolvedTheme}
        onToggleTheme={onToggleTheme}
      />
      <FullscreenToggleButton />
    </>
  );
}

export function WorkflowHeader({
  workflow,
  projectPath,
  daemonState,
  resolvedTheme,
  onToggleTheme,
  onCopyProjectPath,
}: HeaderProps & {
  workflow: WorkflowSummary | null;
  projectPath: string | null;
  daemonState: string | null;
  onCopyProjectPath(path: string): void;
}) {
  return (
    <>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm text-zinc-100">
          {workflow?.title || "Workflow"}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-zinc-500">
          {projectPath ? (
            <button
              type="button"
              onClick={() => onCopyProjectPath(projectPath)}
              className="max-w-[18rem] truncate text-left transition-colors hover:text-zinc-300"
              title={`Copy project path: ${projectPath}`}
              aria-label="Copy project path"
            >
              {workflow?.projectName || getPathBaseName(projectPath)}
            </button>
          ) : (
            <span>{workflow?.projectName || "No workflow selected"}</span>
          )}
          {workflow ? <span>{workflow.status}</span> : null}
          {daemonState ? <span>{`daemon ${daemonState}`}</span> : null}
        </div>
      </div>
      <ThemeToggleButton
        resolvedTheme={resolvedTheme}
        onToggleTheme={onToggleTheme}
      />
      <FullscreenToggleButton />
    </>
  );
}

export function EmptyHeader({ resolvedTheme, onToggleTheme }: HeaderProps) {
  return (
    <>
      <div className="flex-1" />
      <ThemeToggleButton
        resolvedTheme={resolvedTheme}
        onToggleTheme={onToggleTheme}
      />
      <FullscreenToggleButton />
    </>
  );
}
