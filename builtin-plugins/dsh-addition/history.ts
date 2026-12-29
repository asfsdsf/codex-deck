/**
 * DeepSeek harness (dsh) session history, read from dsh's own files.
 *
 * dsh keeps each session as an append-only event log,
 * `<DSH_HOME>/sessions/<project key>/<session id>/session.v4.jsonl.zstd`: a
 * header line, then one event per line (`{type, seq, time, data}`, `time` in
 * epoch ms), zstd-compressed in frames as it is written. Its ACP profile
 * resumes a session without sending it, so this turns the log into the
 * updates dsh's ACP bridge sends live (`@deepseek-ai/dsh-acp`,
 * `updates.ts`): thoughts and text per assistant message, a generic tool
 * call per `tool/call` and its result per `tool/result`, plus the user's
 * own prompts, which a live turn does not echo.
 *
 * Only what a person saw is kept: prompts the user wrote (not the context
 * dsh injects as user messages), the model's messages and tool calls, and
 * how each turn ended. Compaction rewrites (events whose `surfaceOp`
 * replaces earlier nodes) restate earlier events for the model and are
 * skipped. The file is read without its lock, as dsh's own readers do; a
 * last frame still being written is left out.
 */
import { spawn } from "node:child_process";
import {
  createReadStream,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Transform } from "node:stream";
import * as zlib from "node:zlib";
import type {
  AgentHistoryEntry,
  AgentHistoryReplay,
  AgentHistoryRequest,
} from "../agents/extensions";
import type { AcpSessionUpdate } from "../agents/acp-types";
import { agentPath, resolveCommand } from "../agents/executable";

/** The format this reads; dsh writes it compressed unless told not to. */
export const DSH_SESSION_FILES = [
  "session.v4.jsonl.zstd",
  "session.v4.jsonl",
] as const;
/** Older formats dsh upgrades when it next writes to the session. */
const OLDER_SESSION_FILE = /^session(\.v[0-3])?\.jsonl(\.zstd)?$/;
/** Images larger than this show as a placeholder instead. */
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
/** Larger raster images stay on disk and are served lazily by address. */
const MAX_INLINE_IMAGE_BYTES = 3 * 1024;
const RASTER_IMAGE_MIME = /^image\/(?:png|jpe?g|webp|gif|avif|bmp)$/i;
/** The event types history is made of; other lines are not parsed. */
const WANTED = new Set([
  "user/message",
  "assistant/message",
  "tool/call",
  "tool/result",
  "turn/end",
  "session/title",
]);
const TYPE_PREFIX = /^\{"type":"([^"]+)"/;

/**
 * One path segment for a session id, as dsh writes it (`encodeSegment` in
 * `@deepseek-ai/dsh-session-persistence-jsonl`): safe characters stay, every
 * other UTF-16 unit (and `~`) becomes `~XXXX`.
 */
export function encodeSegment(raw: string): string {
  if (raw === ".") return "~002E";
  if (raw === "..") return "~002E~002E";
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    const ch = String.fromCharCode(code);
    out +=
      ch !== "~" && /^[A-Za-z0-9._-]$/.test(ch)
        ? ch
        : `~${code.toString(16).toUpperCase().padStart(4, "0")}`;
  }
  return out;
}

/** dsh's folder name for a project (`projectKey` in the same package). */
export function projectKey(cwd: string): string {
  let readable = "";
  let separatorRun = false;
  for (let i = 0; i < cwd.length; i++) {
    const code = cwd.charCodeAt(i);
    const ch = String.fromCharCode(code);
    if (ch === "/" || ch === "\\" || ch === ":") {
      if (!separatorRun) readable += "-";
      separatorRun = true;
    } else {
      readable +=
        ch !== "~" && /^[A-Za-z0-9._-]$/.test(ch)
          ? ch
          : `~${code.toString(16).toUpperCase().padStart(4, "0")}`;
      separatorRun = false;
    }
  }
  const slug = readable.replace(/^-+/, "") || "root";
  return `--${slug.slice(0, 251)}--`;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * The session's log: under its project's folder (as given, then with links
 * resolved, as dsh records it), else under any project's folder.
 */
export function findSessionFile(
  home: string,
  sessionId: string,
  cwd: string,
): { path: string | null; olderOnly: boolean } {
  const root = join(home, "sessions");
  const segment = encodeSegment(sessionId);
  const folders: string[] = [];
  const add = (folder: string) => {
    const path = join(root, folder, segment);
    if (!folders.includes(path)) folders.push(path);
  };
  if (cwd) add(projectKey(cwd));
  try {
    const real = realpathSync(cwd);
    if (real !== cwd) add(projectKey(real));
  } catch {
    // A folder that is gone still names its sessions' folder.
  }
  const inFolder = (folder: string) => {
    for (const name of DSH_SESSION_FILES) {
      const path = join(folder, name);
      if (isFile(path)) return path;
    }
    return null;
  };
  for (const folder of folders) {
    const path = inFolder(folder);
    if (path) return { path, olderOnly: false };
  }
  try {
    for (const entry of readdirSync(root, { withFileTypes: true }))
      if (entry.isDirectory()) add(entry.name);
  } catch {
    return { path: null, olderOnly: false };
  }
  let olderOnly = false;
  for (const folder of folders) {
    const path = inFolder(folder);
    if (path) return { path, olderOnly: false };
    if (!olderOnly)
      try {
        olderOnly = readdirSync(folder).some((name) =>
          OLDER_SESSION_FILE.test(name),
        );
      } catch {
        // No such session here.
      }
  }
  return { path: null, olderOnly };
}

async function isFileAsync(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/**
 * Async counterpart to `findSessionFile` for request paths so listing or
 * opening sessions never blocks Node's event loop. Callers describing many
 * sessions at once can pass a shared `projectDirs` loader to scan
 * `<home>/sessions` at most once.
 */
export async function findSessionFileAsync(
  home: string,
  sessionId: string,
  cwd: string,
  projectDirs?: () => Promise<string[]>,
): Promise<{ path: string | null; olderOnly: boolean }> {
  const root = join(home, "sessions");
  const segment = encodeSegment(sessionId);
  const folders: string[] = [];
  const add = (folder: string) => {
    const path = join(root, folder, segment);
    if (!folders.includes(path)) folders.push(path);
  };
  if (cwd) add(projectKey(cwd));
  if (cwd) {
    try {
      const real = await realpath(cwd);
      if (real !== cwd) add(projectKey(real));
    } catch {
      // A folder that is gone still names its sessions' folder.
    }
  }
  const inFolder = async (folder: string) => {
    for (const name of DSH_SESSION_FILES) {
      const path = join(folder, name);
      if (await isFileAsync(path)) return path;
    }
    return null;
  };
  const checkedCount = folders.length;
  for (const folder of folders) {
    const path = await inFolder(folder);
    if (path) return { path, olderOnly: false };
  }
  let dirs: string[];
  try {
    dirs = projectDirs
      ? await projectDirs()
      : (await readdir(root, { withFileTypes: true }))
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name);
  } catch {
    return { path: null, olderOnly: false };
  }
  for (const name of dirs) add(name);
  let olderOnly = false;
  for (let index = 0; index < folders.length; index += 1) {
    const folder = folders[index]!;
    if (index >= checkedCount) {
      const path = await inFolder(folder);
      if (path) return { path, olderOnly: false };
    }
    if (!olderOnly) {
      try {
        olderOnly = (await readdir(folder)).some((name) =>
          OLDER_SESSION_FILE.test(name),
        );
      } catch {
        // No such session here.
      }
    }
  }
  return { path: null, olderOnly };
}

/** The decompressed log as a stream: Node's zstd, else the `zstd` command. */
export function openDshLogStream(path: string, signal: AbortSignal): Readable {
  const create = (zlib as { createZstdDecompress?: () => Transform })
    .createZstdDecompress;
  const compressed = path.endsWith(".zstd");
  if (!compressed) {
    const input = createReadStream(path);
    const stop = () => input.destroy();
    signal.addEventListener("abort", stop, { once: true });
    input.on("close", () => signal.removeEventListener("abort", stop));
    return input;
  }
  if (typeof create === "function") {
    const input = createReadStream(path);
    const output = create();
    const stop = () => {
      input.destroy();
      output.destroy();
    };
    signal.addEventListener("abort", stop, { once: true });
    input.on("error", (error) => output.destroy(error));
    // A cut frame fails the decoder; the file is closed with it.
    output.on("close", () => {
      input.destroy();
      signal.removeEventListener("abort", stop);
    });
    return input.pipe(output);
  }
  const command = resolveCommand("zstd", agentPath());
  if (!command)
    throw new Error(
      "reading DeepSeek harness sessions needs Node.js 22.15 or later, or the zstd command",
    );
  const child = spawn(command, ["-dc", "--", path], {
    stdio: ["ignore", "pipe", "ignore"],
    signal,
  });
  child.on("error", (error) => child.stdout.destroy(error));
  child.on("close", (code) => {
    if (code) child.stdout.destroy(new Error(`zstd exited with ${code}`));
  });
  child.stdout.on("close", () => child.kill());
  return child.stdout;
}

interface DshBlock {
  type?: string;
  text?: string;
  attachment?: {
    attachmentId?: string;
    mediaType?: string;
    bytes?: number;
    name?: string;
  };
}

interface DshEvent {
  type?: string;
  time?: number;
  surfaceOp?: unknown;
  data?: Record<string, unknown>;
}

/** Turns dsh's events, in order, into history entries. */
export class DshHistoryBuilder {
  readonly entries: AgentHistoryEntry[] = [];
  /** Tool calls with no result yet. */
  private readonly open = new Set<string>();
  /** Tool calls already answered: a later result restates one. */
  private readonly answered = new Set<string>();

  constructor(private readonly home: string | null) {}

  add(event: DshEvent): void {
    const type = event.type;
    const data = event.data;
    if (!type || !data || typeof data !== "object") return;
    // Compaction and other rewrites restate earlier events for the model.
    if (event.surfaceOp && typeof event.surfaceOp === "object") return;
    const at = typeof event.time === "number" ? event.time : null;
    const push = (update: AcpSessionUpdate) =>
      this.entries.push({ update, at });
    switch (type) {
      case "user/message": {
        const source = data.source as { kind?: unknown } | undefined;
        // Injected context (instructions, times, skills, goals) is not a prompt.
        if (source?.kind !== "user") return;
        const messageId = typeof data.id === "string" ? data.id : null;
        for (const content of this.blocks(data.content, false))
          push({
            sessionUpdate: "user_message_chunk",
            content,
            messageId,
          } as AcpSessionUpdate);
        return;
      }
      case "assistant/message": {
        const message = data.message as
          | { id?: unknown; content?: unknown }
          | undefined;
        const messageId = typeof message?.id === "string" ? message.id : null;
        for (const block of (Array.isArray(message?.content)
          ? message.content
          : []) as DshBlock[]) {
          if (block?.type === "reasoning") {
            if (block.text)
              push({
                sessionUpdate: "agent_thought_chunk",
                content: { type: "text", text: block.text },
                messageId,
              } as AcpSessionUpdate);
            continue;
          }
          for (const content of this.blocks([block], true))
            push({
              sessionUpdate: "agent_message_chunk",
              content,
              messageId,
            } as AcpSessionUpdate);
        }
        return;
      }
      case "tool/call": {
        const callId = data.callId;
        if (typeof callId !== "string") return;
        this.open.add(callId);
        push({
          sessionUpdate: "tool_call",
          toolCallId: callId,
          title: typeof data.name === "string" ? data.name : "tool",
          kind: "other",
          status: "in_progress",
          rawInput: parseArguments(data.arguments),
        } as AcpSessionUpdate);
        return;
      }
      case "tool/result": {
        const message = data.message as
          | { toolCallId?: unknown; isError?: unknown; content?: unknown }
          | undefined;
        const callId = message?.toolCallId;
        if (typeof callId !== "string" || this.answered.has(callId)) return;
        this.answered.add(callId);
        this.open.delete(callId);
        push({
          sessionUpdate: "tool_call_update",
          toolCallId: callId,
          status: message?.isError === true ? "failed" : "completed",
          content: this.blocks(message?.content, true, false).map(
            (content) => ({
              type: "content",
              content,
            }),
          ),
        } as AcpSessionUpdate);
        return;
      }
      case "turn/end": {
        const reason = (data.reason ?? {}) as {
          kind?: unknown;
          error?: { message?: unknown; code?: unknown };
        };
        // A call the turn never answered ends with it.
        for (const callId of this.open)
          push({
            sessionUpdate: "tool_call_update",
            toolCallId: callId,
            status: "failed",
          } as AcpSessionUpdate);
        this.open.clear();
        if (reason.kind === "aborted" || reason.kind === "interrupted")
          this.entries.push({ turnEnd: "cancelled", at });
        else if (reason.kind === "max-tokens")
          this.entries.push({ turnEnd: "max_tokens", at });
        else {
          if (reason.kind === "error") {
            const text =
              typeof reason.error?.message === "string" && reason.error.message
                ? reason.error.message
                : "The turn failed.";
            this.entries.push({ notice: { title: "Error", text }, at });
          }
          this.entries.push({ turnEnd: "end_turn", at });
        }
        return;
      }
      case "session/title": {
        if (typeof data.title === "string" && data.title.trim())
          push({
            sessionUpdate: "session_info_update",
            title: data.title.trim(),
          } as AcpSessionUpdate);
        return;
      }
    }
  }

  /** dsh content blocks as ACP content: text, images, files by name. */
  private blocks(value: unknown, skipEmpty: boolean, includeImages = true) {
    const out: (
      | { type: "text"; text: string }
      | { type: "image"; data: string; mimeType: string; filePath?: string }
    )[] = [];
    for (const block of (Array.isArray(value) ? value : []) as DshBlock[]) {
      if (block?.type === "text" && typeof block.text === "string") {
        if (skipEmpty && !block.text) continue;
        out.push({ type: "text", text: block.text });
      } else if (block?.type === "image") {
        const image = includeImages ? this.image(block) : null;
        out.push(image ?? { type: "text", text: "[Image]" });
      } else if (block?.type === "file") {
        const name = block.attachment?.name;
        out.push({ type: "text", text: name ? `[File: ${name}]` : "[File]" });
      }
    }
    return out;
  }

  /**
   * An image from dsh's attachment store, when it is there and not huge.
   * Large raster images stay on disk (`filePath`) and are served lazily by
   * address instead of reading megabytes of base64 into memory during replay.
   */
  private image(block: DshBlock): {
    type: "image";
    data: string;
    mimeType: string;
    filePath?: string;
  } | null {
    const ref = block.attachment;
    const match = /^sha256:([a-f0-9]{64})$/.exec(String(ref?.attachmentId));
    if (!this.home || !match || typeof ref?.mediaType !== "string") return null;
    if (typeof ref.bytes === "number" && ref.bytes > MAX_IMAGE_BYTES)
      return null;
    const sha = match[1]!;
    const filePath = join(
      this.home,
      "attachments",
      "v1",
      "objects",
      sha.slice(0, 2),
      sha,
    );
    try {
      const info = statSync(filePath);
      if (!info.isFile() || info.size > MAX_IMAGE_BYTES) return null;
      if (
        info.size >= MAX_INLINE_IMAGE_BYTES &&
        RASTER_IMAGE_MIME.test(ref.mediaType)
      ) {
        return {
          type: "image",
          data: "",
          mimeType: ref.mediaType,
          filePath,
        };
      }
      const data = readFileSync(filePath);
      if (data.byteLength > MAX_IMAGE_BYTES) return null;
      return {
        type: "image",
        data: data.toString("base64"),
        mimeType: ref.mediaType,
      };
    } catch {
      return null;
    }
  }
}

/** Arguments as the model wrote them: JSON when they parse, else the text. */
function parseArguments(value: unknown): unknown {
  if (typeof value !== "string") return value ?? null;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

/** The file is not a dsh session log at all (not a cut-short one). */
class NotASessionLog extends Error {}

/** Reads one session log into history entries. */
export async function readDshLog(
  path: string,
  home: string | null,
  signal: AbortSignal,
): Promise<{ entries: AgentHistoryEntry[]; torn: boolean }> {
  const builder = new DshHistoryBuilder(home);
  const stream = openDshLogStream(path, signal);
  let torn = false;
  let first = true;
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (first) {
        first = false;
        let header: { type?: unknown } | null = null;
        try {
          header = JSON.parse(line) as { type?: unknown };
        } catch {
          // Checked below.
        }
        if (header?.type !== "session")
          throw new NotASessionLog("it is not a DeepSeek harness session log");
        continue;
      }
      const type = TYPE_PREFIX.exec(line)?.[1];
      if (type && !WANTED.has(type)) continue;
      let event: DshEvent;
      try {
        event = JSON.parse(line) as DshEvent;
      } catch {
        // Only the last line can be cut short (still being written).
        torn = true;
        continue;
      }
      builder.add(event);
    }
  } catch (error) {
    signal.throwIfAborted();
    // A frame still being written ends the stream early: keep what came.
    if (first || error instanceof NotASessionLog) throw error;
    torn = true;
  } finally {
    lines.close();
    stream.destroy();
  }
  signal.throwIfAborted();
  return { entries: builder.entries, torn };
}

/**
 * The history of a dsh session, for the Agents built-in. Null when the agent
 * home has no folder Codex Deck knows of.
 */
export async function readDshHistory(
  request: AgentHistoryRequest,
  options: { signal: AbortSignal },
): Promise<AgentHistoryReplay | null> {
  const home = request.homePath;
  if (!home) return null;
  const { path, olderOnly } = await findSessionFileAsync(
    home,
    request.sessionId,
    request.cwd,
  );
  if (!path)
    throw new Error(
      olderOnly
        ? "DeepSeek harness keeps it in an older format, which it upgrades the next time it writes to the session; send a message and open it again"
        : `there is no session file for it in ${join(home, "sessions")}`,
    );
  const { entries, torn } = await readDshLog(path, home, options.signal);
  return {
    entries,
    note: torn
      ? "The end of this session's file was still being written, so its last events may be missing here."
      : null,
  };
}
