/**
 * `sessions.items`: incremental, lossless reads of a thread's rollout JSONL.
 *
 * A cursor names the file (a hash of the thread and the file identity) and a
 * byte offset at a line boundary, plus a hash of the bytes just before it so
 * an in-place rewrite is detected too. Rollout paths never leave this module:
 * errors carry no paths and cursors carry only hashes.
 */
import type { FileHandle } from "node:fs/promises";
import { open, readdir, realpath, stat } from "node:fs/promises";
import { join, relative, isAbsolute } from "node:path";
import { openRollout, resolveRolloutSource } from "../../rollout-files";
import { PluginError } from "../errors";
import type { Json } from "../types";
import type {
  CoreDeps,
  SessionItem,
  SessionItemsOptions,
  SessionItemsPage,
} from "./types";
import { sha256 } from "./util";
import { withStateDb } from "./state-db";

export const DEFAULT_ITEMS_BYTES = 1024 * 1024;
export const MAX_ITEMS_BYTES = 8 * 1024 * 1024;
/** Longer single lines are skipped rather than buffered. */
export const MAX_RECORD_BYTES = 64 * 1024 * 1024;
const MAX_TYPES = 64;
const CHECK_BYTES = 64;
const SCAN_DEPTH = 4;
const LOCATION_CACHE = 256;
const NEWLINE = 0x0a;

const ROLLOUT_DIRS = ["sessions", "archived_sessions"] as const;

function itemsOptions(options: SessionItemsOptions): {
  cursor: string | null;
  types: Set<string> | null;
  maxBytes: number;
} {
  const { cursor, types, maxBytes } = options;
  if (cursor !== undefined && cursor !== null && typeof cursor !== "string")
    throw new PluginError("invalid-input", "cursor must be a string.");
  let typeSet: Set<string> | null = null;
  if (types !== undefined && types !== null) {
    if (
      !Array.isArray(types) ||
      types.length > MAX_TYPES ||
      types.some(
        (type) => typeof type !== "string" || !type || type.length > 128,
      )
    )
      throw new PluginError(
        "invalid-input",
        `types must be a list of at most ${MAX_TYPES} record types.`,
      );
    typeSet = new Set(types);
  }
  let bytes = DEFAULT_ITEMS_BYTES;
  if (maxBytes !== undefined && maxBytes !== null) {
    if (
      typeof maxBytes !== "number" ||
      !Number.isInteger(maxBytes) ||
      maxBytes < 1
    )
      throw new PluginError(
        "invalid-input",
        "maxBytes must be a positive integer.",
      );
    bytes = Math.min(maxBytes, MAX_ITEMS_BYTES);
  }
  return { cursor: cursor || null, types: typeSet, maxBytes: bytes };
}

interface Cursor {
  file: string;
  offset: number;
  check: string;
}

function encodeCursor(cursor: Cursor): string {
  return Buffer.from(
    `${cursor.file}.${cursor.offset}.${cursor.check}`,
    "utf8",
  ).toString("base64url");
}

function decodeCursor(value: string): Cursor {
  const match = /^([0-9a-f]{24})\.(\d{1,16})\.([0-9a-f]{0,16})$/.exec(
    Buffer.from(value, "base64url").toString("utf8"),
  );
  const offset = match ? Number(match[2]) : NaN;
  if (!match || !Number.isSafeInteger(offset))
    throw new PluginError("invalid-input", "cursor is not an items cursor.");
  return { file: match[1], offset, check: match[3] };
}

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return !!rel && !rel.startsWith("..") && !isAbsolute(rel);
}

async function readAt(
  handle: FileHandle,
  position: number,
  length: number,
): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(length);
  let done = 0;
  while (done < length) {
    const { bytesRead } = await handle.read(
      buffer,
      done,
      length - done,
      position + done,
    );
    if (!bytesRead) break;
    done += bytesRead;
  }
  return buffer.subarray(0, done);
}

/** Hash of the bytes right before `offset`; detects in-place rewrites. */
async function checkAt(handle: FileHandle, offset: number): Promise<string> {
  if (offset <= 0) return "";
  const start = Math.max(0, offset - CHECK_BYTES);
  return sha256(
    (await readAt(handle, start, offset - start)).toString("latin1"),
  ).slice(0, 16);
}

function recordType(record: Record<string, unknown>): string[] {
  const payload = record.payload as Record<string, unknown> | undefined;
  return [
    typeof record.type === "string" ? record.type : "",
    payload && typeof payload.type === "string" ? payload.type : "",
  ];
}

/** Parse one line; null for blank, unparsable or non-object lines. */
function parseLine(
  line: Buffer,
  types: Set<string> | null,
): Record<string, unknown> | null {
  let text = line.toString("utf8");
  if (text.endsWith("\r")) text = text.slice(0, -1);
  if (!text.trim()) return null;
  // Cheap prefilter: a listed type must appear as a JSON string.
  if (types && ![...types].some((type) => text.includes(`"${type}"`)))
    return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (types && !recordType(record).some((type) => types.has(type))) return null;
  return record;
}

/** An open rollout with the identity its cursors are bound to. */
interface OpenRollout {
  handle: FileHandle;
  size: number;
  /** Hash of thread and file identity. */
  file: string;
}

export class RolloutReader {
  private readonly locations = new Map<string, string>();

  constructor(
    private readonly home: () => string,
    private readonly deps: Pick<CoreDeps, "rolloutPath">,
  ) {}

  /* ---------------------------------------------------------------- */
  /* Location                                                         */
  /* ---------------------------------------------------------------- */

  /** Whether `path` is a rollout inside this home's session directories. */
  private async allowed(path: string): Promise<boolean> {
    if (!/\.jsonl(?:\.zst)?$/i.test(path)) return false;
    try {
      const source = await realpath(await resolveRolloutSource(path));
      const home = await realpath(this.home()).catch(() => this.home());
      for (const directory of ROLLOUT_DIRS) {
        const root = await realpath(join(home, directory)).catch(() => null);
        if (root && inside(root, source)) return true;
      }
    } catch {
      /* Missing or unreadable. */
    }
    return false;
  }

  private async fromStateDb(threadId: string): Promise<string | null> {
    return withStateDb(this.home(), (db) => {
      const row = db
        .prepare("SELECT rollout_path FROM threads WHERE id = ?")
        .get(threadId) as { rollout_path?: unknown } | undefined;
      return typeof row?.rollout_path === "string" && row.rollout_path
        ? row.rollout_path
        : null;
    });
  }

  /** Newest `rollout-*-<threadId>.jsonl[.zst]` under the session directories. */
  private async fromDirectories(threadId: string): Promise<string | null> {
    const names = [`-${threadId}.jsonl`, `-${threadId}.jsonl.zst`];
    const search = async (
      directory: string,
      depth: number,
    ): Promise<string | null> => {
      const entries = (
        await readdir(directory, { withFileTypes: true }).catch(() => [])
      ).sort((left, right) => right.name.localeCompare(left.name));
      for (const entry of entries)
        if (entry.isFile() && names.some((name) => entry.name.endsWith(name)))
          return join(directory, entry.name);
      if (depth >= SCAN_DEPTH) return null;
      for (const entry of entries)
        if (entry.isDirectory()) {
          const found = await search(join(directory, entry.name), depth + 1);
          if (found) return found;
        }
      return null;
    };
    for (const directory of ROLLOUT_DIRS) {
      const found = await search(join(this.home(), directory), 1);
      if (found) return found;
    }
    return null;
  }

  /**
   * The thread's rollout path (internal), or a `not-found` PluginError. The
   * server's live index wins (a revert points it at a new file); the state
   * DB and directory scan cover archived and unindexed threads and are cached.
   */
  async locate(threadId: string, fresh = false): Promise<string> {
    const indexed = await Promise.resolve(this.deps.rolloutPath?.(threadId))
      .then((path) => path ?? null)
      .catch(() => null);
    if (indexed && (await this.allowed(indexed))) return indexed;
    const cached = fresh ? undefined : this.locations.get(threadId);
    if (cached) return cached;
    for (const source of [
      () => this.fromStateDb(threadId),
      () => this.fromDirectories(threadId),
    ]) {
      const path = await source().catch(() => null);
      if (path && (await this.allowed(path))) {
        this.remember(threadId, path);
        return path;
      }
    }
    this.locations.delete(threadId);
    throw new PluginError(
      "not-found",
      `Session ${threadId} has no rollout in this Codex home.`,
    );
  }

  private remember(threadId: string, path: string): void {
    this.locations.delete(threadId);
    this.locations.set(threadId, path);
    if (this.locations.size > LOCATION_CACHE) {
      const oldest = this.locations.keys().next().value;
      if (oldest !== undefined) this.locations.delete(oldest);
    }
  }

  private async open(threadId: string, path: string): Promise<OpenRollout> {
    const source = await resolveRolloutSource(path);
    if (/\.zst$/i.test(source)) {
      // Compressed rollouts are immutable; offsets index the decoded text.
      const info = await stat(source);
      const handle = await openRollout(source);
      try {
        const size = (await handle.stat()).size;
        const identity = `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:zst`;
        return {
          handle,
          size,
          file: sha256(`${threadId}\0${identity}`).slice(0, 24),
        };
      } catch (error) {
        await handle.close();
        throw error;
      }
    }
    const handle = await open(source, "r");
    try {
      const info = await handle.stat();
      return {
        handle,
        size: info.size,
        file: sha256(`${threadId}\0${info.dev}:${info.ino}`).slice(0, 24),
      };
    } catch (error) {
      await handle.close();
      throw error;
    }
  }

  /** Open the thread's rollout, re-locating once when the file moved. */
  private async openThread(threadId: string): Promise<OpenRollout> {
    for (let attempt = 0; ; attempt++) {
      const path = await this.locate(threadId, attempt > 0);
      try {
        return await this.open(threadId, path);
      } catch (error) {
        this.locations.delete(threadId);
        if (attempt === 0 && (error as NodeJS.ErrnoException).code === "ENOENT")
          continue;
        // fs messages name the file; keep them out of plugin-visible errors.
        throw (error as NodeJS.ErrnoException).code === "ENOENT"
          ? new PluginError(
              "not-found",
              `Session ${threadId} has no rollout in this Codex home.`,
            )
          : new PluginError(
              "internal",
              `The rollout of session ${threadId} could not be read.`,
            );
      }
    }
  }

  /* ---------------------------------------------------------------- */
  /* Records                                                          */
  /* ---------------------------------------------------------------- */

  async items(
    threadId: string,
    options: SessionItemsOptions,
  ): Promise<SessionItemsPage> {
    const { cursor, types, maxBytes } = itemsOptions(options);
    const previous = cursor ? decodeCursor(cursor) : null;
    const rollout = await this.openThread(threadId);
    try {
      return await this.read(rollout, previous, types, maxBytes);
    } catch (error) {
      if (error instanceof PluginError) throw error;
      throw new PluginError(
        "internal",
        `The rollout of session ${threadId} could not be read.`,
      );
    } finally {
      await rollout.handle.close();
    }
  }

  private async read(
    rollout: OpenRollout,
    previous: Cursor | null,
    types: Set<string> | null,
    maxBytes: number,
  ): Promise<SessionItemsPage> {
    const { handle, size } = rollout;
    let start = 0;
    let reset = false;
    if (previous) {
      if (
        previous.file === rollout.file &&
        previous.offset <= size &&
        (await checkAt(handle, previous.offset)) === previous.check
      )
        start = previous.offset;
      else reset = true;
    }

    const items: SessionItem[] = [];
    const take = (line: Buffer, offset: number) => {
      const record = parseLine(line, types);
      if (record) items.push({ offset, record: record as Json });
    };
    let next = start;
    let done = true;
    if (start < size) {
      const chunk = await readAt(
        handle,
        start,
        Math.min(maxBytes, size - start),
      );
      // Past the chunk's last newline there is at most one unfinished line.
      const atEnd = start + chunk.length >= size;
      const last = chunk.lastIndexOf(NEWLINE);
      if (last >= 0) {
        let lineStart = 0;
        for (
          let index = chunk.indexOf(NEWLINE);
          index >= 0 && index <= last;
          index = chunk.indexOf(NEWLINE, index + 1)
        ) {
          take(chunk.subarray(lineStart, index), start + lineStart);
          lineStart = index + 1;
        }
        next = start + last + 1;
        if (atEnd && next < size)
          next = this.tail(chunk.subarray(last + 1), next, take);
        done = atEnd;
      } else if (atEnd) {
        next = this.tail(chunk, start, take);
      } else {
        // One line longer than maxBytes: return it whole (or skip it if huge).
        ({ next, done } = await this.longLine(handle, start, size, take));
      }
    }
    return {
      items,
      cursor: encodeCursor({
        file: rollout.file,
        offset: next,
        check: await checkAt(handle, next),
      }),
      reset,
      done,
    };
  }

  /**
   * The last line has no newline. A complete JSON object there is a finished
   * record (imported sessions end that way); anything else is a line still
   * being written, so the cursor stays before it.
   */
  private tail(
    rest: Buffer,
    offset: number,
    take: (line: Buffer, offset: number) => void,
  ): number {
    try {
      const value = JSON.parse(rest.toString("utf8"));
      if (!value || typeof value !== "object" || Array.isArray(value))
        return offset;
    } catch {
      return offset;
    }
    take(rest, offset);
    return offset + rest.length;
  }

  /** Read one line that starts at `start` and is longer than the page. */
  private async longLine(
    handle: FileHandle,
    start: number,
    size: number,
    take: (line: Buffer, offset: number) => void,
  ): Promise<{ next: number; done: boolean }> {
    const parts: Buffer[] = [];
    let length = 0;
    let position = start;
    const step = 4 * 1024 * 1024;
    while (position < size) {
      const chunk = await readAt(
        handle,
        position,
        Math.min(step, size - position),
      );
      if (!chunk.length) break;
      const newline = chunk.indexOf(NEWLINE);
      const piece = newline >= 0 ? chunk.subarray(0, newline) : chunk;
      if (length + piece.length <= MAX_RECORD_BYTES) parts.push(piece);
      length += piece.length;
      if (newline >= 0) {
        if (length <= MAX_RECORD_BYTES) take(Buffer.concat(parts), start);
        const next = start + length + 1;
        return { next, done: next >= size };
      }
      position += chunk.length;
    }
    // No newline before EOF: the line may still be being written.
    return {
      next:
        length <= MAX_RECORD_BYTES
          ? this.tail(Buffer.concat(parts), start, take)
          : start,
      done: true,
    };
  }
}
