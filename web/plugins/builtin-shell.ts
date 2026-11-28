/**
 * App-shell callbacks that built-in client modules reach from their
 * registrations (for example a pane's `onOpen`). The app registers the
 * current callbacks while it is mounted; built-ins call them through
 * `builtinShell`, which does nothing while no app is mounted.
 *
 * Only built-ins use this: their data still lives in the shell's prop bags.
 * Package plugins load their own data through `ctx.services`.
 */
export interface BuiltinShellActions {
  /** Reload the hooks catalog of the right pane's target. */
  refreshHooks(): void;
  /** Reload the skills catalog of the right pane's target. */
  refreshSkills(): void;
  /** Reload the background terminal runs of the right pane's target. */
  refreshTerminalRuns(): void;
}

let current: Partial<BuiltinShellActions> = {};

/** Install the app's callbacks; the returned function removes them. */
export function setBuiltinShellActions(
  actions: Partial<BuiltinShellActions>,
): () => void {
  current = actions;
  return () => {
    if (current === actions) current = {};
  };
}

export const builtinShell: BuiltinShellActions = {
  refreshHooks: () => current.refreshHooks?.(),
  refreshSkills: () => current.refreshSkills?.(),
  refreshTerminalRuns: () => current.refreshTerminalRuns?.(),
};
