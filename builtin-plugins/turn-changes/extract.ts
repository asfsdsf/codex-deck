/**
 * Builds the files each turn changed from a session's rollout records.
 *
 * Codex records every applied patch as an `item_completed` event whose item is
 * a `FileChange` (per file: `add` with its content, `delete` with the old
 * content, `update` with a unified diff and an optional `move_path`). Older
 * rollouts have only the `apply_patch` tool calls, whose hunks carry no line
 * numbers; they are used for a turn without `FileChange` items.
 *
 * Several changes to one file in a turn are folded into one entry: an added
 * file that is edited again stays an added file with the final content, a
 * file deleted and created again becomes an update, a file created and
 * deleted again disappears. Edits to an existing file are listed hunk after
 * hunk, since the content before the turn is not recorded.
 */
import { structuredPatch } from "diff";
import type {
  TurnChangesDiff,
  TurnChangesSummary,
  TurnFileDiff,
  TurnFileKind,
  TurnFileSummary,
} from "./types";

/** Record types the index reads (`type` or `payload.type`). */
export const TURN_CHANGES_RECORD_TYPES = [
  "session_meta",
  "turn_context",
  "task_started",
  "task_complete",
  "turn_aborted",
  "user_message",
  "item_completed",
  "custom_tool_call",
  "custom_tool_call_output",
  "function_call",
  "function_call_output",
];

/** Kept content of an added or deleted file; longer content is cut. */
const MAX_CONTENT_CHARS = 1_000_000;
/** One file's diff in a response; longer diffs are cut at a line. */
const MAX_FILE_DIFF_CHARS = 512 * 1024;
/** All diffs of one response; later files come without a diff. */
const MAX_RESPONSE_DIFF_CHARS = 4 * 1024 * 1024;
const PROMPT_CHARS = 160;

type FileChange =
  | { type: "add"; path: string; content: string }
  | { type: "delete"; path: string; content: string }
  | { type: "update"; path: string; movePath: string | null; diff: string };

interface TextBody {
  /** Possibly cut at MAX_CONTENT_CHARS. */
  text: string;
  lines: number;
  cut: boolean;
}

type FileState =
  | { kind: "add"; content: TextBody; extraHunks: string[] }
  | { kind: "delete"; content: TextBody }
  | { kind: "update"; hunks: string[] };

interface FileEntry {
  path: string;
  /** The path before the turn renamed the file. */
  oldPath: string | null;
  state: FileState;
}

interface TurnRecord {
  turnId: string;
  order: number;
  prompt: string | null;
  cwd: string | null;
  changedAt: string | null;
  ended: boolean;
  source: "items" | "patches" | null;
  files: Map<string, FileEntry>;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function splitLines(text: string): string[] {
  if (!text) return [];
  return (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");
}

function textBody(text: string): TextBody {
  const normalized = text.replace(/\r\n/g, "\n");
  const lines = splitLines(normalized).length;
  return normalized.length > MAX_CONTENT_CHARS
    ? { text: normalized.slice(0, MAX_CONTENT_CHARS), lines, cut: true }
    : { text: normalized, lines, cut: false };
}

/** `+`/`-` lines of hunk bodies; anything before the first `@@` is header. */
export function countHunkLines(diff: string): {
  additions: number;
  deletions: number;
} {
  let additions = 0;
  let deletions = 0;
  let inHunk = false;
  for (const line of diff.split("\n")) {
    if (line.startsWith("@@")) inHunk = true;
    else if (!inHunk) continue;
    else if (line.startsWith("+")) additions += 1;
    else if (line.startsWith("-")) deletions += 1;
  }
  return { additions, deletions };
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/;

/**
 * Applies unified-diff hunks to `content`; null when they do not fit (the
 * content was cut, or the hunks have no line numbers).
 */
export function applyHunks(content: string, diff: string): string | null {
  const lines = splitLines(content);
  const trailingNewline = content === "" || content.endsWith("\n");
  const output: string[] = [];
  let position = 0;
  let inHunk = false;
  for (const line of diff
    .replace(/\r\n/g, "\n")
    .replace(/\n$/, "")
    .split("\n")) {
    const header = HUNK_HEADER.exec(line);
    if (header) {
      const oldStart = Number(header[1]);
      const oldCount = header[2] === undefined ? 1 : Number(header[2]);
      const start = oldCount === 0 ? oldStart : oldStart - 1;
      if (start < position || start > lines.length) return null;
      output.push(...lines.slice(position, start));
      position = start;
      inHunk = true;
      continue;
    }
    if (line.startsWith("@@")) return null;
    if (!inHunk || line.startsWith("\\")) continue;
    const sign = line[0];
    const text = line.slice(1);
    if (sign === "+") output.push(text);
    else if (sign === "-" || sign === " " || line === "") {
      if (lines[position] !== text) return null;
      if (sign !== "-") output.push(text);
      position += 1;
    } else return null;
  }
  if (!inHunk) return null;
  output.push(...lines.slice(position));
  return output.length === 0
    ? ""
    : output.join("\n") + (trailingNewline ? "\n" : "");
}

/** Hunks (no file headers) turning `before` into `after`; "" when equal. */
function hunksBetween(before: string, after: string): string {
  const patch = structuredPatch("a", "b", before, after, "", "", {
    context: 3,
  });
  return patch.hunks
    .map(
      (hunk) =>
        `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@\n` +
        hunk.lines.join("\n"),
    )
    .join("\n");
}

function applyChange(files: Map<string, FileEntry>, change: FileChange) {
  const existing = files.get(change.path);
  if (change.type === "add") {
    if (existing?.state.kind === "delete" && !existing.state.content.cut) {
      // Deleted and created again: what changed is the content.
      const hunks = hunksBetween(existing.state.content.text, change.content);
      if (!hunks && !existing.oldPath) files.delete(change.path);
      else existing.state = { kind: "update", hunks: hunks ? [hunks] : [] };
      return;
    }
    files.set(change.path, {
      path: change.path,
      oldPath: null,
      state: { kind: "add", content: textBody(change.content), extraHunks: [] },
    });
    return;
  }
  if (change.type === "delete") {
    if (existing?.state.kind === "add") {
      files.delete(change.path);
      return;
    }
    files.set(change.path, {
      path: change.path,
      oldPath: existing?.oldPath ?? null,
      state: { kind: "delete", content: textBody(change.content) },
    });
    return;
  }
  const entry: FileEntry = existing ?? {
    path: change.path,
    oldPath: null,
    state: { kind: "update", hunks: [] },
  };
  const state = entry.state;
  if (state.kind === "add") {
    const applied =
      state.extraHunks.length === 0 && !state.content.cut
        ? applyHunks(state.content.text, change.diff)
        : null;
    if (applied !== null) state.content = textBody(applied);
    else if (change.diff.trim()) state.extraHunks.push(change.diff);
  } else if (state.kind === "delete") {
    entry.state = { kind: "update", hunks: [change.diff] };
  } else if (change.diff.trim()) {
    state.hunks.push(change.diff);
  }
  const target = change.movePath?.trim();
  if (target && target !== change.path) {
    files.delete(change.path);
    if (entry.state.kind !== "add") entry.oldPath ??= change.path;
    entry.path = target;
    files.set(target, entry);
  } else {
    files.set(change.path, entry);
  }
}

/** The changes of a `FileChange` item (rollout map or app-server list form). */
function fileChangesOfItem(item: Record<string, unknown>): FileChange[] {
  const changes: FileChange[] = [];
  const push = (path: string, kind: string, body: string, move: unknown) => {
    if (!path.trim()) return;
    if (kind === "add") changes.push({ type: "add", path, content: body });
    else if (kind === "delete")
      changes.push({ type: "delete", path, content: body });
    else if (kind === "update")
      changes.push({
        type: "update",
        path,
        movePath: typeof move === "string" ? move : null,
        diff: body,
      });
  };
  const value = item.changes;
  if (Array.isArray(value)) {
    for (const entry of value) {
      const change = asRecord(entry);
      const kind = asRecord(change?.kind);
      if (!change || typeof change.path !== "string") continue;
      push(
        change.path,
        String(kind?.type ?? change.kind ?? ""),
        typeof change.diff === "string" ? change.diff : "",
        kind?.move_path ?? kind?.movePath,
      );
    }
    return changes;
  }
  for (const [path, entry] of Object.entries(asRecord(value) ?? {})) {
    const change = asRecord(entry);
    if (!change) continue;
    const kind = String(change.type ?? "");
    const body =
      kind === "update"
        ? (change.unified_diff ?? change.unifiedDiff)
        : change.content;
    push(
      path,
      kind,
      typeof body === "string" ? body : "",
      change.move_path ?? change.movePath,
    );
  }
  return changes;
}

/**
 * The changes of an `apply_patch` call. Update hunks get a placeholder
 * `@@ -1 +1 @@` header, since the patch format has no line numbers.
 */
export function parseApplyPatch(patch: string): FileChange[] {
  const changes: FileChange[] = [];
  let current:
    | { type: "add"; path: string; lines: string[] }
    | { type: "delete"; path: string }
    | {
        type: "update";
        path: string;
        movePath: string | null;
        lines: string[];
        inHunk: boolean;
      }
    | null = null;
  const flush = () => {
    if (!current) return;
    if (current.type === "add")
      changes.push({
        type: "add",
        path: current.path,
        content: current.lines.length ? `${current.lines.join("\n")}\n` : "",
      });
    else if (current.type === "delete")
      changes.push({ type: "delete", path: current.path, content: "" });
    else
      changes.push({
        type: "update",
        path: current.path,
        movePath: current.movePath,
        diff: current.lines.join("\n"),
      });
    current = null;
  };
  for (const line of patch.replace(/\r\n/g, "\n").split("\n")) {
    const header = /^\*\*\* (Add|Delete|Update) File: (.+)$/.exec(line);
    if (header) {
      flush();
      const path = header[2]!.trim();
      current =
        header[1] === "Add"
          ? { type: "add", path, lines: [] }
          : header[1] === "Delete"
            ? { type: "delete", path }
            : {
                type: "update",
                path,
                movePath: null,
                lines: [],
                inHunk: false,
              };
      continue;
    }
    if (line.startsWith("*** End Patch")) {
      flush();
      continue;
    }
    if (!current || line.startsWith("*** Begin Patch")) continue;
    if (current.type === "add") {
      if (line.startsWith("+")) current.lines.push(line.slice(1));
    } else if (current.type === "update") {
      const move = /^\*\*\* Move to: (.+)$/.exec(line);
      if (move) current.movePath = move[1]!.trim();
      else if (line.startsWith("@@")) {
        current.lines.push(`@@ -1 +1 @@${line.slice(2).trimEnd()}`);
        current.inHunk = true;
      } else if (line.startsWith("***")) continue;
      else if (/^[ +-]/.test(line) || line === "") {
        if (!current.inHunk) {
          current.lines.push("@@ -1 +1 @@");
          current.inHunk = true;
        }
        current.lines.push(line);
      }
    }
  }
  flush();
  return changes;
}

/** Whether an `apply_patch` call's output reports success. */
function patchSucceeded(output: unknown): boolean {
  const record = asRecord(output);
  if (record && typeof record.success === "boolean") return record.success;
  const text =
    typeof output === "string"
      ? output
      : typeof record?.content === "string"
        ? record.content
        : "";
  try {
    const parsed = asRecord(JSON.parse(text));
    const exitCode = asRecord(parsed?.metadata)?.exit_code;
    if (typeof exitCode === "number") return exitCode === 0;
    if (typeof parsed?.output === "string")
      return /^\s*Success\b/.test(parsed.output);
  } catch {
    // Plain text output.
  }
  return /^\s*Success\b/.test(text);
}

function shortPrompt(text: string): string | null {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (!collapsed) return null;
  return collapsed.length > PROMPT_CHARS
    ? `${collapsed.slice(0, PROMPT_CHARS - 1)}…`
    : collapsed;
}

/** `path` relative to `cwd` when it lies inside it. */
export function displayPathOf(path: string, cwd: string | null): string {
  if (!cwd) return path;
  const base = cwd.replace(/\/+$/, "");
  if (base && path.startsWith(`${base}/`)) return path.slice(base.length + 1);
  return path;
}

function prefixed(lines: string[], sign: string): string {
  return lines.map((line) => `${sign}${line}`).join("\n");
}

function renderFile(
  entry: FileEntry,
  cwd: string | null,
): { summary: TurnFileSummary; diff: string; cut: boolean } {
  const path = displayPathOf(entry.path, cwd);
  const oldPath = entry.oldPath ? displayPathOf(entry.oldPath, cwd) : null;
  const state = entry.state;
  let kind: TurnFileKind = state.kind;
  let header: string[];
  let body: string;
  let additions = 0;
  let deletions = 0;
  let cut = false;
  if (state.kind === "add") {
    const lines = splitLines(state.content.text);
    header = [
      `diff --git a/${path} b/${path}`,
      "new file mode 100644",
      "--- /dev/null",
      `+++ b/${path}`,
    ];
    const extra = state.extraHunks.join("\n");
    const counted = countHunkLines(extra);
    body = [
      lines.length
        ? `@@ -0,0 +1,${lines.length} @@\n${prefixed(lines, "+")}`
        : "",
      extra,
    ]
      .filter(Boolean)
      .join("\n");
    additions = state.content.lines + counted.additions;
    deletions = counted.deletions;
    cut = state.content.cut;
  } else if (state.kind === "delete") {
    const lines = splitLines(state.content.text);
    header = [
      `diff --git a/${path} b/${path}`,
      "deleted file mode 100644",
      `--- a/${path}`,
      "+++ /dev/null",
    ];
    body = lines.length
      ? `@@ -1,${lines.length} +0,0 @@\n${prefixed(lines, "-")}`
      : "";
    deletions = state.content.lines;
    cut = state.content.cut;
  } else {
    const from = oldPath ?? path;
    header = [
      `diff --git a/${from} b/${path}`,
      ...(oldPath ? [`rename from ${oldPath}`, `rename to ${path}`] : []),
      `--- a/${from}`,
      `+++ b/${path}`,
    ];
    body = state.hunks.map((hunk) => hunk.replace(/\n+$/, "")).join("\n");
    ({ additions, deletions } = countHunkLines(body));
    kind = "update";
  }
  return {
    summary: {
      path: entry.path,
      displayPath: path,
      kind,
      oldDisplayPath: oldPath,
      additions,
      deletions,
    },
    diff: body ? `${header.join("\n")}\n${body}` : header.join("\n"),
    cut,
  };
}

function cutAtLine(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const end = text.lastIndexOf("\n", limit);
  return text.slice(0, end > 0 ? end : limit);
}

/** The per-turn file changes of one session, fed record by record. */
export class TurnChangesIndex {
  private sessionCwd: string | null = null;
  private turns = new Map<string, TurnRecord>();
  private currentTurnId: string | null = null;
  private pendingPatches = new Map<string, { turnId: string; patch: string }>();
  private nextOrder = 0;

  reset(): void {
    this.sessionCwd = null;
    this.turns.clear();
    this.currentTurnId = null;
    this.pendingPatches.clear();
    this.nextOrder = 0;
  }

  ingest(value: unknown): void {
    const record = asRecord(value);
    if (!record) return;
    const payload = asRecord(record.payload) ?? {};
    const timestamp =
      typeof record.timestamp === "string" ? record.timestamp : null;
    if (record.type === "session_meta") {
      this.sessionCwd = asText(payload.cwd) ?? this.sessionCwd;
      return;
    }
    if (record.type === "turn_context") {
      const turn = this.begin(payload.turn_id);
      if (turn) turn.cwd = asText(payload.cwd) ?? turn.cwd;
      return;
    }
    if (record.type === "event_msg") {
      switch (payload.type) {
        case "task_started":
          this.begin(payload.turn_id);
          return;
        case "user_message": {
          const turn = this.current();
          if (turn && !turn.prompt && typeof payload.message === "string")
            turn.prompt = shortPrompt(payload.message);
          return;
        }
        case "task_complete":
        case "turn_aborted": {
          const turn = this.turnFor(payload.turn_id);
          if (turn) turn.ended = true;
          return;
        }
        case "item_completed": {
          const item = asRecord(payload.item);
          if (item?.type === "FileChange")
            this.addItem(this.turnFor(payload.turn_id), item, timestamp);
          return;
        }
      }
      return;
    }
    if (record.type !== "response_item") return;
    const callId = asText(payload.call_id);
    if (!callId) return;
    if (payload.name === "apply_patch") {
      const turnId = this.currentTurnId;
      let patch: string | null = null;
      if (payload.type === "custom_tool_call") patch = asText(payload.input);
      else if (payload.type === "function_call") {
        try {
          const args = asRecord(JSON.parse(String(payload.arguments ?? "")));
          patch = asText(args?.input) ?? asText(args?.patch);
        } catch {
          patch = null;
        }
      }
      if (turnId && patch) this.pendingPatches.set(callId, { turnId, patch });
      return;
    }
    if (
      payload.type === "custom_tool_call_output" ||
      payload.type === "function_call_output"
    ) {
      const pending = this.pendingPatches.get(callId);
      if (!pending) return;
      this.pendingPatches.delete(callId);
      const turn = this.turns.get(pending.turnId);
      if (!turn || turn.source === "items" || !patchSucceeded(payload.output))
        return;
      turn.source = "patches";
      for (const change of parseApplyPatch(pending.patch))
        applyChange(turn.files, change);
      turn.changedAt = timestamp ?? turn.changedAt;
    }
  }

  /** One turn's summary; empty for a turn without changes. */
  summary(turnId: string): TurnChangesSummary {
    const turn = this.turns.get(turnId);
    if (!turn)
      return {
        turnId,
        prompt: null,
        changedAt: null,
        ended: false,
        files: [],
        additions: 0,
        deletions: 0,
      };
    const files = this.rendered(turn).map((file) => file.summary);
    return {
      turnId,
      prompt: turn.prompt,
      changedAt: turn.changedAt,
      ended: turn.ended,
      files,
      additions: files.reduce((sum, file) => sum + file.additions, 0),
      deletions: files.reduce((sum, file) => sum + file.deletions, 0),
    };
  }

  /** Summaries of the turns that changed files, oldest first. */
  summaries(): TurnChangesSummary[] {
    return [...this.turns.values()]
      .filter((turn) => turn.files.size > 0)
      .sort((left, right) => left.order - right.order)
      .map((turn) => this.summary(turn.turnId));
  }

  diff(turnId: string): TurnChangesDiff | null {
    const turn = this.turns.get(turnId);
    if (!turn || turn.files.size === 0) return null;
    let budget = MAX_RESPONSE_DIFF_CHARS;
    const files: TurnFileDiff[] = this.rendered(turn).map((file) => {
      const limit = Math.min(MAX_FILE_DIFF_CHARS, Math.max(0, budget));
      const diff = cutAtLine(file.diff, limit);
      budget -= diff.length;
      return {
        ...file.summary,
        diff,
        truncated: file.cut || diff.length < file.diff.length,
      };
    });
    return {
      turnId,
      cwd: this.cwdOf(turn),
      approximateLines: turn.source === "patches",
      files,
    };
  }

  private cwdOf(turn: TurnRecord): string | null {
    return turn.cwd ?? this.sessionCwd;
  }

  private rendered(turn: TurnRecord) {
    const cwd = this.cwdOf(turn);
    return [...turn.files.values()]
      .map((entry) => renderFile(entry, cwd))
      .sort((left, right) =>
        left.summary.displayPath.localeCompare(right.summary.displayPath),
      );
  }

  private begin(value: unknown): TurnRecord | null {
    const turnId = asText(value);
    if (!turnId) return null;
    if (turnId !== this.currentTurnId) this.pendingPatches.clear();
    this.currentTurnId = turnId;
    let turn = this.turns.get(turnId);
    if (!turn) {
      turn = {
        turnId,
        order: this.nextOrder++,
        prompt: null,
        cwd: null,
        changedAt: null,
        ended: false,
        source: null,
        files: new Map(),
      };
      this.turns.set(turnId, turn);
    }
    return turn;
  }

  private current(): TurnRecord | null {
    return this.currentTurnId
      ? (this.turns.get(this.currentTurnId) ?? null)
      : null;
  }

  /** The named turn (created when new), or the current one. */
  private turnFor(value: unknown): TurnRecord | null {
    const turnId = asText(value);
    if (!turnId) return this.current();
    return this.turns.get(turnId) ?? this.begin(turnId);
  }

  private addItem(
    turn: TurnRecord | null,
    item: Record<string, unknown>,
    timestamp: string | null,
  ) {
    if (!turn) return;
    const status = asText(item.status);
    if (status && status !== "completed") return;
    if (turn.source !== "items") {
      // FileChange items describe every applied patch; drop the fallback.
      turn.files.clear();
      turn.source = "items";
    }
    for (const change of fileChangesOfItem(item))
      applyChange(turn.files, change);
    turn.changedAt = timestamp ?? turn.changedAt;
  }
}
