/**
 * The `codex-deck.turn-changes` service: the files each turn of a session
 * changed, read from the session's rollout. Type-only and browser-safe.
 */

export const TURN_CHANGES_PLUGIN_ID = "codex-deck.turn-changes";

export type TurnFileKind = "add" | "delete" | "update";

export interface TurnFileSummary {
  /** The path Codex reported (usually absolute). */
  path: string;
  /** `path` relative to the session's working directory when inside it. */
  displayPath: string;
  kind: TurnFileKind;
  /** The display path the file had before the turn renamed it. */
  oldDisplayPath: string | null;
  additions: number;
  deletions: number;
}

export interface TurnChangesSummary {
  turnId: string;
  /** The turn's user message, shortened; null when the rollout has none. */
  prompt: string | null;
  /** ISO time of the turn's last file change. */
  changedAt: string | null;
  /** Whether the rollout records the end of the turn yet. */
  ended: boolean;
  files: TurnFileSummary[];
  additions: number;
  deletions: number;
}

export interface TurnFileDiff extends TurnFileSummary {
  /** A Git-style unified diff of this file (headers included). */
  diff: string;
  /** The diff was cut off at the size limit. */
  truncated: boolean;
}

export interface TurnChangesDiff {
  turnId: string;
  cwd: string | null;
  /**
   * The turn's changes come from `apply_patch` calls of an older rollout,
   * whose hunks carry no line numbers.
   */
  approximateLines: boolean;
  files: TurnFileDiff[];
}

export interface TurnChangesService {
  /**
   * Summaries of the given turns (an unknown turn or one without changes
   * comes back with no files), or of every turn that changed files, oldest
   * first, when `turnIds` is omitted.
   */
  turns(input: {
    threadId: string;
    turnIds?: string[];
  }): Promise<{ turns: TurnChangesSummary[] }>;
  /** The diffs of one turn; null when the turn changed no files. */
  diff(input: {
    threadId: string;
    turnId: string;
  }): Promise<TurnChangesDiff | null>;
}

declare module "../../api/plugins/types" {
  interface PluginServiceMap {
    "codex-deck.turn-changes": TurnChangesService;
  }
}
