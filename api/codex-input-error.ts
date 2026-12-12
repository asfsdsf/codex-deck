/** A caller-supplied value was rejected before reaching codex app-server. */
export class CodexInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CodexInputError";
  }
}

/**
 * Codex refused to open a session in this process: another program (Codex
 * CLI, the Codex app) has it open and holds its writer lock.
 */
export class CodexThreadHeldElsewhereError extends CodexInputError {
  readonly threadId: string | null;
  constructor(threadId: string | null) {
    super(
      "This conversation is open in another app. Close it there to continue here.",
    );
    this.name = "CodexThreadHeldElsewhereError";
    this.threadId = threadId;
  }
}
