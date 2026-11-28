/**
 * Read services of the pane built-ins. Type-only: the Files, Git, Terminal,
 * Workflow and Hooks built-ins provide them while they are active, and
 * browsers may call every method listed here (none of them writes).
 */
import type {
  CodexHookRun,
  SessionGitGraphResponse,
  SessionGitPatchResponse,
  SessionGitStatusResponse,
  SessionHooksResponse,
  TerminalSnapshotResponse,
  TerminalStreamEvent,
  TerminalSummary,
  WorkflowDetailResponse,
  WorkflowSummary,
} from "../../api/storage";

/* ------------------------------------------------------------------ */
/* files (codex-deck.files)                                           */
/* ------------------------------------------------------------------ */

export interface WorkspaceEntry {
  name: string;
  /** Relative to the session cwd, with "/" separators ("" is the cwd). */
  path: string;
  /** `list` reports symbolic links as such; `stat` describes their target. */
  type: "file" | "directory" | "symlink" | "other";
  size: number;
  modifiedAt: number;
}

export interface WorkspaceListing {
  path: string;
  entries: WorkspaceEntry[];
  /** More entries exist than `list` returns at once. */
  truncated: boolean;
}

export interface WorkspaceFileContent {
  path: string;
  size: number;
  /** UTF-8 text, or base64 for files that are not text. */
  content: string;
  encoding: "utf8" | "base64";
  truncated: boolean;
}

/**
 * Files of a session's cwd. Paths are relative to it; anything that resolves
 * outside it (including through symbolic links) and Git metadata are refused.
 */
export interface FilesService {
  /** A directory's entries by name, at most 1000 (`truncated` beyond that). */
  list(input: { threadId: string; path?: string }): Promise<WorkspaceListing>;
  stat(input: { threadId: string; path: string }): Promise<WorkspaceEntry>;
  /** The first `maxBytes` bytes (default 256 KiB, at most 2 MiB). */
  read(input: {
    threadId: string;
    path: string;
    maxBytes?: number;
  }): Promise<WorkspaceFileContent>;
}

/* ------------------------------------------------------------------ */
/* git (codex-deck.git)                                               */
/* ------------------------------------------------------------------ */

/** Git state of a session's cwd. */
export interface GitService {
  /** Branch, upstream and changed files (no graph). */
  status(input: { threadId: string }): Promise<SessionGitStatusResponse>;
  /** One changed file's patch (staged or not), or a commit's patch. */
  diff(
    input:
      | { threadId: string; path: string; staged?: boolean }
      | { threadId: string; commit: string },
  ): Promise<SessionGitPatchResponse>;
  /** A page of the commit graph; pass `nextCursor` to continue. */
  log(input: {
    threadId: string;
    branch?: string;
    cursor?: string;
    count?: number;
  }): Promise<SessionGitGraphResponse>;
}

/* ------------------------------------------------------------------ */
/* terminal (codex-deck.terminal)                                     */
/* ------------------------------------------------------------------ */

export interface TerminalRead {
  terminalId: string;
  events: TerminalStreamEvent[];
  /** `fromSeq` is older than the buffer; `snapshot` holds the full state. */
  requiresReset: boolean;
  snapshot: TerminalSnapshotResponse | null;
}

/** Codex Deck's terminals, read-only. Writing keeps the claim-write rule of the routes. */
export interface TerminalService {
  list(): Promise<TerminalSummary[]>;
  read(input: { terminalId: string; fromSeq?: number }): Promise<TerminalRead>;
}

/* ------------------------------------------------------------------ */
/* workflow (codex-deck.workflow)                                     */
/* ------------------------------------------------------------------ */

export interface WorkflowService {
  list(input?: { project?: string }): Promise<WorkflowSummary[]>;
  get(input: { key: string }): Promise<WorkflowDetailResponse>;
}

/* ------------------------------------------------------------------ */
/* hooks (codex-deck.hooks)                                           */
/* ------------------------------------------------------------------ */

export interface HooksService {
  /** Hooks that apply to a session's cwd. */
  list(input: { threadId: string }): Promise<SessionHooksResponse>;
  /** Hook runs of the session seen by this daemon. */
  runs(input: { threadId: string }): Promise<CodexHookRun[]>;
}

declare module "../../api/plugins/types" {
  interface PluginServiceMap {
    files: FilesService;
    git: GitService;
    terminal: TerminalService;
    workflow: WorkflowService;
    hooks: HooksService;
  }
}
