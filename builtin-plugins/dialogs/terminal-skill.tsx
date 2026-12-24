import type { TerminalSkillInstallChoice } from "../../api/terminal-skill-install";
export interface TerminalSkillDialogProps {
  resolveTerminalSkillInstallPrompt: (
    choice: TerminalSkillInstallChoice,
  ) => void;
  terminalSkillInstallPrompt: { projectRoot: string };
}

export default function TerminalSkillDialog({
  resolveTerminalSkillInstallPrompt,
  terminalSkillInstallPrompt,
}: TerminalSkillDialogProps) {
  return (
    <div
      className="fixed inset-0 z-40 flex items-end justify-center bg-black/55 p-4 sm:items-center"
      onClick={(event) => {
        if (event.target !== event.currentTarget) {
          return;
        }
        resolveTerminalSkillInstallPrompt("cancel");
      }}
    >
      <div className="w-full max-w-md rounded-xl border border-zinc-700 bg-zinc-900/95 shadow-2xl backdrop-blur">
        <div className="border-b border-zinc-800 px-4 py-3">
          <div className="text-sm font-semibold text-zinc-100">
            Install codex-deck-terminal skill?
          </div>
          <div className="mt-1 text-xs text-zinc-400">
            Terminal chat init needs the `codex-deck-terminal` skill before
            sending the first bound-session message.
          </div>
        </div>
        <div className="space-y-3 p-4">
          <label className="space-y-1 text-xs text-zinc-400">
            <span>Project Path</span>
            <textarea
              value={terminalSkillInstallPrompt.projectRoot}
              readOnly
              rows={1}
              wrap="off"
              className="w-full resize-none overflow-x-auto overflow-y-hidden rounded border border-dashed border-zinc-800/70 bg-zinc-950/40 px-3 py-1.5 text-xs text-zinc-400 focus:outline-none font-mono cursor-default caret-transparent"
            />
          </label>
          <div className="text-xs leading-relaxed text-zinc-300">
            Choose where to install the skill before sending the terminal
            bootstrap message.
          </div>
        </div>
        <div className="flex flex-wrap justify-end gap-2 border-t border-zinc-800 px-4 py-3">
          <button
            type="button"
            onClick={() => resolveTerminalSkillInstallPrompt("cancel")}
            className="h-8 rounded border border-zinc-700 bg-zinc-800/80 px-3 text-xs text-zinc-200 transition-colors hover:bg-zinc-700/80"
          >
            Cancel init
          </button>
          <button
            type="button"
            onClick={() => resolveTerminalSkillInstallPrompt("global")}
            className="h-8 rounded border border-amber-600/70 bg-amber-600/15 px-3 text-xs text-amber-100 transition-colors hover:bg-amber-600/25"
          >
            Install globally
          </button>
          <button
            type="button"
            onClick={() => resolveTerminalSkillInstallPrompt("local")}
            className="h-8 rounded border border-cyan-600/70 bg-cyan-600/20 px-3 text-xs text-cyan-100 transition-colors hover:bg-cyan-600/30"
          >
            Install locally
          </button>
        </div>
      </div>
    </div>
  );
}
