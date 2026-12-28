/**
 * Builds Codex Deck conversation messages from ACP session updates, so an
 * agent's session renders with the same blocks as a Codex session: text and
 * reasoning stream into one message each, a tool call is one assistant
 * message holding its `tool_use` and, once it ends, its `tool_result`, named
 * so Codex's renderers pick it up (`bash`, `read`, `grep`, `apply_patch`,
 * `update_plan`, ...).
 *
 * Every message carries `sequence` (its position, from 1), `messageNumber`
 * (its place among shown messages, as Codex numbers them) and `revision`
 * (raised on every change), so a browser fetches only what changed, and the
 * newest messages first, as a Codex session loads.
 */
import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import { structuredPatch } from "diff";
import {
  conversationMediaRef,
  isExternalMediaDataUrl,
} from "../../api/conversation-media-refs";
import { isVisibleConversationMessage } from "../../api/conversation-pagination";
import type { ContentBlock, ConversationMessage } from "../../api/storage";
import type {
  AcpContentBlock,
  AcpPlanEntry,
  AcpSessionUpdate,
  AcpStopReason,
  AcpToolCallContent,
  AcpToolCallFields,
} from "./acp-types";

type TextKind = "user" | "assistant" | "reasoning";

/** Messages on a conversation page; the first window starts at one. */
const MESSAGES_PER_PAGE = 100;
/** The first window's size (the newest messages), as a Codex session's. */
const FIRST_WINDOW_BYTES = 128 * 1024;
/** Each earlier window's size, as a Codex session's. */
const HISTORY_WINDOW_BYTES = 512 * 1024;
const HISTORY_WINDOW_MESSAGES = 500;
/** One watch update's size; what is left follows at once. */
const UPDATE_BYTES = 128 * 1024;
/** Match Codex's tool-result cap so one huge command output does not bloat RAM. */
const TOOL_RESULT_MAX_LENGTH = 200_000;
const RASTER_IMAGE_MIME = /^image\/(?:png|jpe?g|webp|gif|avif|bmp)$/i;

/** Backing source for a large agent image served via `/api/conversation/:id/media/:hash`. */
export type AgentMediaSource =
  | { mimeType: string; bytes: Buffer }
  | { mimeType: string; filePath: string };

/** Messages in a row of the transcript, as a browser loads them. */
export interface TranscriptWindow {
  messages: ConversationMessage[];
  /** The first message's `sequence`; 0 when the window starts the transcript. */
  historyStart: number;
}

/** A message's size as it travels (JSON text; images count as their data). */
function sizeOf(message: ConversationMessage): number {
  return JSON.stringify(message).length;
}

interface ToolState extends AcpToolCallFields {
  index: number;
  startedAt: string;
  finishedAt?: string;
  /** True after completion payloads were dropped (already written into `messages`). */
  released?: boolean;
}

/** Names Codex Deck's renderers treat specially, kept away from free titles. */
const RENDERER_NAMES = new Set([
  "apply_patch",
  "bash",
  "exec",
  "exec_command",
  "write_stdin",
  "read",
  "grep",
  "glob",
  "edit",
  "write",
  "update_plan",
  "todowrite",
  "task",
  "spawn_agent",
  "wait",
  "web_search",
  "request_user_input",
  "askuserquestion",
]);

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function commandText(raw: Record<string, unknown>): string | undefined {
  const command = raw.command ?? raw.cmd;
  if (
    Array.isArray(command) &&
    command.every((part) => typeof part === "string")
  )
    return command.join(" ");
  return str(command);
}

function patchLines(
  diff: Extract<AcpToolCallContent, { type: "diff" }>,
): string[] {
  const oldText = diff.oldText ?? "";
  const patch = structuredPatch(
    diff.path,
    diff.path,
    oldText,
    diff.newText,
    "",
    "",
    {
      context: 3,
    },
  );
  const lines: string[] = [];
  for (const hunk of patch.hunks) {
    lines.push(
      `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
    );
    for (const line of hunk.lines) if (!line.startsWith("\\")) lines.push(line);
  }
  return lines;
}

/** Codex's patch format, which its patch card renders with line numbers. */
export function diffsToPatch(
  diffs: Extract<AcpToolCallContent, { type: "diff" }>[],
  kind?: string | null,
): string {
  const lines = ["*** Begin Patch"];
  for (const diff of diffs) {
    if (diff.oldText === null || diff.oldText === undefined) {
      lines.push(`*** Add File: ${diff.path}`);
      for (const line of diff.newText.split("\n")) lines.push("+" + line);
      if (diff.newText.endsWith("\n")) lines.pop();
    } else if (kind === "delete" && diff.newText === "") {
      lines.push(`*** Delete File: ${diff.path}`);
    } else {
      lines.push(`*** Update File: ${diff.path}`);
      lines.push(...patchLines(diff));
    }
  }
  lines.push("*** End Patch");
  return lines.join("\n");
}

/** The Codex tool name and input that show an ACP tool call best. */
export function toolNameAndInput(tool: AcpToolCallFields): {
  name: string;
  input: Record<string, unknown>;
} {
  const raw = record(tool.rawInput) ?? {};
  const title = tool.title?.trim() ?? "";
  const location = tool.locations?.[0];
  const path =
    location?.path ??
    str(raw.file_path) ??
    str(raw.filePath) ??
    str(raw.path) ??
    str(raw.abs_path);
  const diffs = (tool.content ?? []).filter(
    (item): item is Extract<AcpToolCallContent, { type: "diff" }> =>
      item.type === "diff",
  );
  if (diffs.length)
    return {
      name: "apply_patch",
      input: { raw: diffsToPatch(diffs, tool.kind) },
    };
  switch (tool.kind) {
    case "execute": {
      const command = commandText(raw) ?? title;
      if (command)
        return {
          name: "bash",
          input: {
            command,
            ...(title && title !== command ? { description: title } : {}),
          },
        };
      break;
    }
    case "read":
      if (path)
        return {
          name: "read",
          input: {
            file_path: path,
            ...(typeof location?.line === "number"
              ? { offset: location.line }
              : {}),
          },
        };
      break;
    case "search": {
      const pattern =
        str(raw.pattern) ?? str(raw.query) ?? str(raw.regex) ?? str(raw.glob);
      if (pattern)
        return { name: "grep", input: { pattern, ...(path ? { path } : {}) } };
      break;
    }
    case "fetch": {
      const url = str(raw.url) ?? str(raw.uri);
      return {
        name: "web_fetch",
        input: url
          ? { url, ...(title && title !== url ? { title } : {}) }
          : { title },
      };
    }
  }
  const base = title.slice(0, 80) || tool.kind || "tool";
  const name = RENDERER_NAMES.has(base.toLowerCase())
    ? `${tool.kind ?? "tool"}: ${base}`
    : base;
  const input: Record<string, unknown> =
    Object.keys(raw).length > 0
      ? raw
      : tool.rawInput !== undefined && tool.rawInput !== null
        ? { input: tool.rawInput }
        : path
          ? { path }
          : {};
  return { name, input };
}

function contentText(content: AcpToolCallContent[] | null | undefined): string {
  const parts: string[] = [];
  for (const item of content ?? []) {
    if (item.type !== "content") continue;
    const block = item.content;
    if (block.type === "text") parts.push(block.text);
    else if (block.type === "resource_link") parts.push(block.uri);
    else if (block.type === "resource" && block.resource.text)
      parts.push(block.resource.text);
  }
  return parts.join("\n");
}

function truncateToolResult(value: string): string {
  if (value.length <= TOOL_RESULT_MAX_LENGTH) return value;
  const omitted = value.length - TOOL_RESULT_MAX_LENGTH;
  return `${value.slice(0, TOOL_RESULT_MAX_LENGTH)}\n... [truncated ${omitted} chars]`;
}

function resultContent(tool: ToolState, name: string): string {
  const failed = tool.status === "failed";
  let output = contentText(tool.content);
  if (!output && tool.rawOutput !== undefined && tool.rawOutput !== null)
    output =
      typeof tool.rawOutput === "string"
        ? tool.rawOutput
        : JSON.stringify(tool.rawOutput, null, 2);
  output = truncateToolResult(output);
  if (name === "apply_patch") {
    const files = (tool.content ?? [])
      .filter((item) => item.type === "diff")
      .map((item) => `M ${(item as { path: string }).path}`)
      .join("\n");
    return JSON.stringify({
      output:
        output ||
        (failed
          ? "The edit failed."
          : `Success. Updated the following files:\n${files}`),
      metadata: { exit_code: failed ? 1 : 0 },
    });
  }
  return output || (failed ? "Failed." : "Done.");
}

/** One session's messages, rebuilt from scratch whenever it is reloaded. */
export class AcpTranscript {
  readonly messages: ConversationMessage[] = [];
  revision = 0;
  /** Messages a conversation shows (each one's `messageNumber`). */
  visibleCount = 0;
  private open: {
    kind: TextKind;
    index: number;
    messageId: string | null;
  } | null = null;
  private readonly tools = new Map<string, ToolState>();
  private readonly mediaItems = new Map<string, AgentMediaSource>();
  /** Cached serialized size per message index, avoiding repeated JSON.stringify. */
  private readonly sizes: number[] = [];
  private planIndex: number | null = null;
  private planCount = 0;

  constructor(
    private readonly sessionId: string,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  /** Resolve a large image previously emitted by address for this transcript. */
  media(sequence: number, hash: string): AgentMediaSource | null {
    return this.mediaItems.get(`${sequence}:${hash}`) ?? null;
  }

  private imageBlock(
    sequence: number,
    block: { data: string; mimeType: string; filePath?: string },
  ): ContentBlock {
    if (
      block.filePath &&
      isAbsolute(block.filePath) &&
      RASTER_IMAGE_MIME.test(block.mimeType)
    ) {
      const hash = createHash("sha256")
        .update(block.filePath)
        .update("\0")
        .update(block.mimeType)
        .digest("hex")
        .slice(0, 32);
      this.mediaItems.set(`${sequence}:${hash}`, {
        mimeType: block.mimeType,
        filePath: block.filePath,
      });
      return {
        type: "image",
        image_url: conversationMediaRef(this.sessionId, hash, sequence),
      };
    }
    const dataUrl = `data:${block.mimeType};base64,${block.data}`;
    if (isExternalMediaDataUrl(dataUrl)) {
      const hash = createHash("sha256")
        .update(dataUrl)
        .digest("hex")
        .slice(0, 32);
      this.mediaItems.set(`${sequence}:${hash}`, {
        mimeType: block.mimeType,
        bytes: Buffer.from(block.data, "base64"),
      });
      return {
        type: "image",
        image_url: conversationMediaRef(this.sessionId, hash, sequence),
      };
    }
    return { type: "image", image_url: dataUrl };
  }

  private audioBlock(
    sequence: number,
    block: { data: string; mimeType: string },
  ): ContentBlock {
    const dataUrl = `data:${block.mimeType};base64,${block.data}`;
    if (isExternalMediaDataUrl(dataUrl)) {
      const hash = createHash("sha256")
        .update(dataUrl)
        .digest("hex")
        .slice(0, 32);
      this.mediaItems.set(`${sequence}:${hash}`, {
        mimeType: block.mimeType,
        bytes: Buffer.from(block.data, "base64"),
      });
      return {
        type: "audio",
        audio_url: conversationMediaRef(this.sessionId, hash, sequence),
      };
    }
    return { type: "audio", audio_url: dataUrl };
  }

  private messageSize(message: ConversationMessage): number {
    const index = (message.sequence ?? 0) - 1;
    return index >= 0 && this.sizes[index] !== undefined
      ? this.sizes[index]!
      : sizeOf(message);
  }

  /** Everything the agent has said about a tool call so far. */
  tool(toolCallId: string): AcpToolCallFields | undefined {
    return this.tools.get(toolCallId);
  }

  /** The text of the first user message, for a session the agent leaves untitled. */
  firstUserText(): string | null {
    for (const message of this.messages) {
      if (message?.type !== "user") continue;
      const content = message.message?.content;
      const text =
        typeof content === "string"
          ? content
          : (content ?? [])
              .map((block) =>
                block.type === "text" && typeof block.text === "string"
                  ? block.text
                  : "",
              )
              .join(" ");
      const line = text.replace(/\s+/g, " ").trim();
      // Context an agent or client put first (instructions, reminders in
      // XML-style tags) is not what the user asked.
      if (line && !line.startsWith("<")) return line;
    }
    return null;
  }

  /** Messages that changed after `revision`, in order. */
  changedSince(revision: number): ConversationMessage[] {
    return this.messages.filter(
      (message) => (message.revision ?? 0) > revision,
    );
  }

  /**
   * Messages that changed after `revision`, the earliest changes first, up to
   * one update's size (at least one message), in order. `revision` is the
   * last change sent: the transcript's own once nothing is left.
   */
  changesSince(revision: number): {
    messages: ConversationMessage[];
    revision: number;
  } {
    const changed = this.changedSince(revision).sort(
      (a, b) => (a.revision ?? 0) - (b.revision ?? 0),
    );
    let bytes = 0;
    let end = 0;
    while (end < changed.length) {
      const size = this.messageSize(changed[end]!);
      if (end > 0 && bytes + size > UPDATE_BYTES) break;
      bytes += size;
      end += 1;
    }
    const sent = changed.slice(0, end);
    return {
      messages: sent.sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0)),
      revision:
        end === changed.length
          ? this.revision
          : (changed[end - 1]!.revision ?? this.revision),
    };
  }

  /**
   * The newest messages, as a Codex session opens: from the start of the
   * last conversation page, up to the first window's size (at least one).
   */
  latestWindow(): TranscriptWindow {
    const firstNumber =
      Math.floor(Math.max(0, this.visibleCount - 1) / MESSAGES_PER_PAGE) *
        MESSAGES_PER_PAGE +
      1;
    let start = this.messages.findIndex(
      (message) => (message?.messageNumber ?? 0) >= firstNumber,
    );
    if (start < 0) start = 0;
    while (start > 0 && this.messages[start - 1]?.messageNumber === undefined)
      start -= 1;
    return this.windowOf(start, this.messages.length, FIRST_WINDOW_BYTES);
  }

  /** The messages just before `sequence`: one earlier window. */
  windowBefore(sequence: number): TranscriptWindow {
    const end = Math.max(
      0,
      Math.min(this.messages.length, Math.floor(sequence) - 1),
    );
    return this.windowOf(
      Math.max(0, end - HISTORY_WINDOW_MESSAGES),
      end,
      HISTORY_WINDOW_BYTES,
    );
  }

  /** `start`..`end`, cut from the front to `budget` (at least one message). */
  private windowOf(
    start: number,
    end: number,
    budget: number,
  ): TranscriptWindow {
    let bytes = 0;
    let first = end;
    while (first > start) {
      const size = this.sizes[first - 1] ?? sizeOf(this.messages[first - 1]!);
      if (first < end && bytes + size > budget) break;
      bytes += size;
      first -= 1;
    }
    return {
      messages: this.messages.slice(first, end),
      historyStart: first === 0 ? 0 : first + 1,
    };
  }

  /** Apply one `session/update`; false when it carries no message content. */
  apply(
    update: AcpSessionUpdate,
    options: { ignoreUserEcho?: boolean } = {},
  ): boolean {
    switch (update.sessionUpdate) {
      case "user_message_chunk":
        if (options.ignoreUserEcho) return false;
        return this.appendChunk(
          "user",
          update as { content: AcpContentBlock; messageId?: string | null },
        );
      case "agent_message_chunk":
        return this.appendChunk(
          "assistant",
          update as { content: AcpContentBlock; messageId?: string | null },
        );
      case "agent_thought_chunk":
        return this.appendChunk(
          "reasoning",
          update as { content: AcpContentBlock; messageId?: string | null },
        );
      case "tool_call":
      case "tool_call_update":
        return this.applyTool(update as unknown as AcpToolCallFields);
      case "plan":
        return this.applyPlan(
          (update as { entries: AcpPlanEntry[] }).entries ?? [],
        );
      default:
        return false;
    }
  }

  /** The prompt Codex Deck sent; agents do not echo it while a turn runs. */
  addUserPrompt(
    text: string,
    images: { data: string; mimeType: string; filePath?: string }[] = [],
    audio: { data: string; mimeType: string }[] = [],
  ): void {
    this.closeText();
    const sequence = this.messages.length + 1;
    const content: ContentBlock[] = [];
    if (text) content.push({ type: "text", text });
    for (const image of images) content.push(this.imageBlock(sequence, image));
    for (const clip of audio) content.push(this.audioBlock(sequence, clip));
    this.put(null, {
      type: "user",
      timestamp: this.now(),
      message: { role: "user", content },
    });
  }

  /** A red card in the conversation (an error, a refused turn). */
  addNotice(title: string, text: string): void {
    this.closeText();
    this.put(null, {
      type: "system_error",
      summary: title,
      timestamp: this.now(),
      message: { role: "assistant", content: text },
    });
  }

  /** Close the turn: streaming text ends, and an unusual stop gets a card. */
  endTurn(stopReason: AcpStopReason | null): void {
    this.closeText();
    const now = this.now();
    for (const tool of this.tools.values())
      if (tool.status === "pending" || tool.status === "in_progress") {
        if (stopReason !== "cancelled") continue;
        tool.status = "failed";
        tool.finishedAt = now;
        this.putTool(tool);
      }
    if (stopReason === "cancelled")
      this.put(null, {
        type: "turn_aborted",
        timestamp: now,
        message: { role: "assistant", content: "The turn was stopped." },
      });
    else if (stopReason === "max_tokens")
      this.addNotice("Stopped", "The agent reached its output token limit.");
    else if (stopReason === "max_turn_requests")
      this.addNotice(
        "Stopped",
        "The agent reached its request limit for this turn.",
      );
    else if (stopReason === "refusal")
      this.addNotice("Refused", "The agent refused to continue this turn.");
  }

  private put(index: number | null, message: ConversationMessage): number {
    const position = index ?? this.messages.length;
    this.revision += 1;
    const messageNumber =
      this.messages[position]?.messageNumber ??
      (isVisibleConversationMessage(message) ? ++this.visibleCount : undefined);
    const stored: ConversationMessage = {
      ...message,
      sessionId: this.sessionId,
      uuid: `acp:${position + 1}`,
      sequence: position + 1,
      revision: this.revision,
      messageNumber,
    };
    this.messages[position] = stored;
    this.sizes[position] = sizeOf(stored);
    return position;
  }

  private closeText(): void {
    const open = this.open;
    this.open = null;
    if (!open) return;
    const message = this.messages[open.index];
    if (message?.streaming)
      this.put(open.index, { ...message, streaming: false });
  }

  private appendChunk(
    kind: TextKind,
    update: { content: AcpContentBlock; messageId?: string | null },
  ): boolean {
    const block = update.content;
    if (!block) return false;
    const messageId = update.messageId ?? null;
    const open = this.open;
    if (
      !open ||
      open.kind !== kind ||
      (messageId !== null &&
        open.messageId !== null &&
        open.messageId !== messageId)
    ) {
      this.closeText();
      const index = this.put(null, this.emptyMessage(kind));
      this.open = { kind, index, messageId };
    } else if (messageId !== null && open.messageId === null) {
      open.messageId = messageId;
    }
    const index = this.open!.index;
    const message = this.messages[index]!;
    const content = [...((message.message?.content as ContentBlock[]) ?? [])];
    const textType = kind === "reasoning" ? "reasoning" : "text";
    let addition: string | null = null;
    if (block.type === "text") addition = block.text;
    else if (block.type === "resource_link")
      addition = `[${block.title || block.name}](${block.uri})`;
    else if (block.type === "resource")
      addition = block.resource.text ?? block.resource.uri;
    if (addition !== null) {
      const last = content.at(-1);
      if (last && last.type === textType)
        content[content.length - 1] = {
          ...last,
          text: (last.text ?? "") + addition,
        };
      else content.push({ type: textType, text: addition });
    } else if (block.type === "image" && kind !== "reasoning") {
      content.push(this.imageBlock(index + 1, block));
    } else {
      return false;
    }
    this.put(index, {
      ...message,
      message: { ...message.message!, content },
    });
    return true;
  }

  private emptyMessage(kind: TextKind): ConversationMessage {
    const timestamp = this.now();
    if (kind === "user")
      return {
        type: "user",
        timestamp,
        message: { role: "user", content: [] },
      };
    return {
      type: kind,
      timestamp,
      streaming: true,
      message: { role: "assistant", content: [] },
    };
  }

  private applyTool(update: AcpToolCallFields): boolean {
    if (!update.toolCallId) return false;
    this.closeText();
    const existing = this.tools.get(update.toolCallId);
    const tool: ToolState = existing ?? {
      toolCallId: update.toolCallId,
      index: -1,
      startedAt: this.now(),
    };
    for (const key of [
      "title",
      "kind",
      "status",
      "content",
      "locations",
      "rawInput",
      "rawOutput",
    ] as const)
      if (update[key] !== undefined && update[key] !== null)
        (tool as unknown as Record<string, unknown>)[key] = update[key];
    if (
      (tool.status === "completed" || tool.status === "failed") &&
      !tool.finishedAt
    )
      tool.finishedAt = this.now();
    this.tools.set(tool.toolCallId, tool);
    this.putTool(tool);
    return true;
  }

  private putTool(tool: ToolState): void {
    const previousBlocks =
      tool.released && tool.index >= 0
        ? ((this.messages[tool.index]?.message?.content as
            | ContentBlock[]
            | undefined) ?? [])
        : [];
    const previousUse = previousBlocks.find(
      (block) => block.type === "tool_use",
    );
    const previousResult = previousBlocks.find(
      (block) => block.type === "tool_result",
    );
    const hasNewInput =
      !tool.released ||
      tool.rawInput !== undefined ||
      tool.content !== undefined ||
      tool.locations !== undefined;
    const { name, input } =
      hasNewInput || !previousUse || !previousUse.name
        ? toolNameAndInput(tool)
        : {
            name: previousUse.name,
            input: (previousUse.input as Record<string, unknown>) ?? {},
          };
    const done = tool.status === "completed" || tool.status === "failed";
    const content: ContentBlock[] = [
      {
        type: "tool_use",
        id: tool.toolCallId,
        name,
        input,
        timestamp: tool.startedAt,
      },
    ];
    if (done) {
      const hasNewOutput =
        !tool.released ||
        tool.content !== undefined ||
        tool.rawOutput !== undefined;
      content.push({
        type: "tool_result",
        tool_use_id: tool.toolCallId,
        name,
        content:
          hasNewOutput || typeof previousResult?.content !== "string"
            ? resultContent(tool, name)
            : previousResult.content,
        is_error: tool.status === "failed",
        timestamp: tool.finishedAt,
      });
    }
    tool.index = this.put(tool.index >= 0 ? tool.index : null, {
      type: "assistant",
      timestamp: tool.startedAt,
      message: { role: "assistant", content },
    });
    if (done) {
      // Completed payloads are already stored in `messages[tool.index]`; drop
      // the duplicate references from `tools` so long sessions do not double RAM.
      tool.content = undefined;
      tool.rawInput = undefined;
      tool.rawOutput = undefined;
      tool.released = true;
    }
  }

  private applyPlan(entries: AcpPlanEntry[]): boolean {
    this.closeText();
    const replaceLast =
      this.planIndex !== null && this.planIndex === this.messages.length - 1;
    if (!replaceLast) this.planCount += 1;
    const message: ConversationMessage = {
      type: "assistant",
      timestamp: this.now(),
      message: {
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id: `plan-${this.planCount}`,
            name: "update_plan",
            input: {
              plan: entries.map((entry) => ({
                step: entry.content,
                status: entry.status,
              })),
            },
          },
        ],
      },
    };
    this.planIndex = this.put(replaceLast ? this.planIndex : null, message);
    return true;
  }
}
