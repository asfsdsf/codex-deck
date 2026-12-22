/**
 * The session bridge's conversions: what a home records (the conversation
 * view's messages of a Codex or agent session, a chat provider's turns) into
 * bridge messages and turns, the one shape plugins read.
 */
import type { LlmTurn } from "../../llm-types";
import type { ContentBlock, ConversationMessage } from "../../storage";
import type { Json } from "../types";
import type {
  BridgeFileChange,
  BridgeMessage,
  BridgeMessageKind,
  BridgeToolCall,
  BridgeTurn,
  CoreTurnStatus,
} from "./types";

/** A tool's result and each string in its input are cut to this many characters. */
const MAX_TOOL_TEXT = 16_000;
/** A tool message's line: its name and the first line of what it was given. */
const MAX_TOOL_LINE = 200;

/** Messages that mark turns or snapshots, not something said. */
const SKIPPED = new Set<ConversationMessage["type"]>([
  "file-history-snapshot",
  "task_started",
  "task_complete",
]);

function clip(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) + "\n[…]" : text;
}

function at(timestamp: string | undefined): number | null {
  if (!timestamp) return null;
  const value = Date.parse(timestamp);
  return Number.isFinite(value) ? value : null;
}

function blocks(message: ConversationMessage): ContentBlock[] {
  const content = message.message?.content;
  if (typeof content === "string")
    return content ? [{ type: "text", text: content }] : [];
  return Array.isArray(content) ? content : [];
}

function plainText(message: ConversationMessage): string {
  return blocks(message)
    .map((block) =>
      block.type === "text" ||
      block.type === "reasoning" ||
      block.type === "agent_reasoning"
        ? (block.text ?? "")
        : block.type === "thinking"
          ? (block.thinking ?? block.text ?? "")
          : "",
    )
    .filter(Boolean)
    .join("\n");
}

/** Plain JSON with long strings cut (a tool's input may hold a whole file). */
function json(value: unknown, depth = 0): Json {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return clip(value, MAX_TOOL_TEXT);
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value;
  if (depth > 8) return null;
  if (Array.isArray(value)) return value.map((item) => json(item, depth + 1));
  if (typeof value === "object") {
    const result: Record<string, Json> = {};
    for (const [key, item] of Object.entries(value))
      if (item !== undefined) result[key] = json(item, depth + 1);
    return result;
  }
  return null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function string(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

/** A tool result's text: Codex wraps some as `{ output, metadata }` JSON. */
function resultText(content: unknown): { text: string; failed: boolean } {
  if (typeof content === "string") {
    if (content.startsWith("{") && content.includes('"output"')) {
      try {
        const parsed = record(JSON.parse(content));
        if (parsed && typeof parsed.output === "string") {
          const code = record(parsed.metadata)?.exit_code;
          return {
            text: parsed.output,
            failed: typeof code === "number" && code !== 0,
          };
        }
      } catch {
        // Not the wrapper: the text as it is.
      }
    }
    return { text: content, failed: false };
  }
  if (Array.isArray(content))
    return {
      text: content
        .map((part) =>
          typeof part === "string"
            ? part
            : (string(record(part)?.text) ??
              string(record(part)?.output) ??
              ""),
        )
        .filter(Boolean)
        .join("\n"),
      failed: false,
    };
  if (content === null || content === undefined)
    return { text: "", failed: false };
  return { text: JSON.stringify(content), failed: false };
}

/** The files a Codex-format patch (`*** Begin Patch`) changes. */
export function patchChanges(patch: string): BridgeFileChange[] {
  const changes: BridgeFileChange[] = [];
  let current: { change: BridgeFileChange; lines: string[] } | null = null;
  const flush = () => {
    if (!current) return;
    current.change.diff = current.lines.join("\n").trimEnd();
    changes.push(current.change);
    current = null;
  };
  const headers: Array<[string, BridgeFileChange["kind"]]> = [
    ["*** Add File: ", "add"],
    ["*** Delete File: ", "delete"],
    ["*** Update File: ", "update"],
  ];
  for (const line of patch.replace(/\r\n/g, "\n").split("\n")) {
    const header = headers.find(([prefix]) => line.startsWith(prefix));
    if (header) {
      flush();
      current = {
        change: {
          path: line.slice(header[0].length).trim(),
          kind: header[1],
          diff: null,
        },
        lines: [line],
      };
    } else if (line.startsWith("*** End Patch")) {
      flush();
    } else if (current) {
      const moved = line.startsWith("*** Move to: ")
        ? line.slice("*** Move to: ".length).trim()
        : null;
      if (moved) current.change.path = moved;
      current.lines.push(line);
    }
  }
  flush();
  return changes.filter((change) => change.path);
}

/** Files a tool call changed, from its name and input. */
export function toolChanges(name: string, input: unknown): BridgeFileChange[] {
  const lower = name.toLowerCase();
  const fields = record(input);
  if (lower === "apply_patch" || lower.endsWith(".apply_patch")) {
    const patch =
      typeof input === "string"
        ? input
        : (string(fields?.raw) ??
          string(fields?.input) ??
          string(fields?.patch) ??
          "");
    return patchChanges(patch);
  }
  const path =
    string(fields?.file_path) ??
    string(fields?.filePath) ??
    string(fields?.path);
  if (!path) return [];
  if (lower === "write" || lower === "create")
    return [{ path, kind: "update", diff: null }];
  if (
    lower === "edit" ||
    lower === "multiedit" ||
    lower === "str_replace" ||
    lower === "str_replace_based_edit_tool"
  )
    return [{ path, kind: "update", diff: null }];
  return [];
}

function toolLine(name: string, input: unknown): string {
  const fields = record(input);
  const detail =
    typeof input === "string"
      ? input
      : (string(fields?.command) ??
        string(fields?.cmd) ??
        string(fields?.file_path) ??
        string(fields?.path) ??
        string(fields?.pattern) ??
        string(fields?.query) ??
        string(fields?.url) ??
        string(fields?.description) ??
        string(fields?.raw) ??
        "");
  const first = detail.split("\n").find((line) => line.trim()) ?? "";
  return clip(first ? `${name}: ${first.trim()}` : name, MAX_TOOL_LINE);
}

/** What other blocks of an assistant message say, in one line. */
function blockNotice(block: ContentBlock): string {
  switch (block.type) {
    case "image":
      return "[image]";
    case "audio":
      return "[audio]";
    case "image_generation":
      return block.generatedImage?.prompt
        ? `Generated an image: ${block.generatedImage.prompt}`
        : "Generated an image";
    case "subagent_activity":
      return block.text ?? `Subagent ${block.kind ?? "activity"}`;
    case "collab_agent_tool_call":
      return block.prompt ?? `Agent ${block.tool ?? "call"}`;
    case "mcp_app":
      return block.mcpApp
        ? `MCP app ${block.mcpApp.server}/${block.mcpApp.tool}`
        : "MCP app";
    default:
      return block.text ?? block.type;
  }
}

/**
 * Convert a session's messages (oldest first). Turns come from each
 * message's `turnId`; a session that records none starts a turn at every
 * user message (`turn-<n>`, n counting from 1).
 */
export function bridgeMessages(
  messages: readonly ConversationMessage[],
  turnIds = assignTurns(messages),
): BridgeMessage[] {
  const result: BridgeMessage[] = [];
  const toolsByCall = new Map<string, BridgeMessage>();
  messages.forEach((message, index) => {
    if (SKIPPED.has(message.type)) return;
    if (message.type === "token_limit_notice" && (message.repeatCount ?? 1) < 2)
      return;
    const base =
      message.uuid ??
      (message.sequence !== undefined
        ? `seq:${message.sequence}`
        : `i:${index}`);
    const turnId = turnIds[index];
    const time = at(message.timestamp);
    let part = 0;
    const push = (
      kind: BridgeMessageKind,
      text: string,
      extra: Partial<BridgeMessage> = {},
    ): BridgeMessage => {
      const entry: BridgeMessage = {
        id: part === 0 ? base : `${base}#${part}`,
        kind,
        turnId,
        at: time,
        text,
        images: 0,
        tool: null,
        type: null,
        ...extra,
      };
      part++;
      result.push(entry);
      return entry;
    };

    if (message.type === "user") {
      const content = blocks(message);
      const text = content
        .filter((block) => block.type === "text")
        .map((block) => block.text ?? "")
        .join("\n");
      const images = content.filter((block) => block.type === "image").length;
      if (text.trim() || images) push("user", text, { images });
      return;
    }
    if (message.type === "reasoning" || message.type === "agent_reasoning") {
      const text = plainText(message);
      if (text.trim()) push("reasoning", text);
      return;
    }
    if (message.type !== "assistant") {
      const body = plainText(message);
      const text =
        message.summary && body && message.summary !== body
          ? `${message.summary}: ${body}`
          : message.summary || body;
      push("other", text, { type: message.type });
      return;
    }

    let reply = "";
    const flushReply = () => {
      if (reply.trim()) push("assistant", reply);
      reply = "";
    };
    for (const block of blocks(message)) {
      if (block.type === "text") {
        reply += (reply ? "\n" : "") + (block.text ?? "");
        continue;
      }
      if (
        block.type === "thinking" ||
        block.type === "reasoning" ||
        block.type === "agent_reasoning"
      ) {
        flushReply();
        const text = block.thinking ?? block.text ?? "";
        if (text.trim()) push("reasoning", text);
        continue;
      }
      if (block.type === "tool_use") {
        flushReply();
        const name = block.name || "tool";
        const tool: BridgeToolCall = {
          name,
          callId: block.id ?? null,
          input: json(block.input),
          output: null,
          isError: false,
          changes: toolChanges(name, block.input),
        };
        const entry = push("tool", toolLine(name, block.input), { tool });
        if (tool.callId) toolsByCall.set(tool.callId, entry);
        continue;
      }
      if (block.type === "tool_result") {
        flushReply();
        const { text, failed } = resultText(block.content);
        const callId = block.tool_use_id ?? null;
        const owner = callId ? toolsByCall.get(callId) : undefined;
        if (owner?.tool) {
          owner.tool.output = clip(text, MAX_TOOL_TEXT);
          owner.tool.isError = block.is_error === true || failed;
          continue;
        }
        const name = block.name || "tool";
        push("tool", name, {
          tool: {
            name,
            callId,
            input: null,
            output: clip(text, MAX_TOOL_TEXT),
            isError: block.is_error === true || failed,
            changes: [],
          },
        });
        continue;
      }
      flushReply();
      push("other", blockNotice(block), { type: block.type });
    }
    flushReply();
  });
  return result;
}

/** Each message's turn: its own `turnId`, else the turn its user message began. */
export function assignTurns(
  messages: readonly ConversationMessage[],
): Array<string | null> {
  const turns: Array<string | null> = [];
  let current: string | null = null;
  let users = 0;
  messages.forEach((message, index) => {
    if (message.turnId) {
      current = message.turnId;
    } else if (message.type === "user") {
      users++;
      // A user message without an id belongs to the turn its replies name.
      let named: string | null = null;
      for (let next = index + 1; next < messages.length; next++) {
        const candidate = messages[next];
        if (candidate.type === "user") break;
        if (candidate.turnId) {
          named = candidate.turnId;
          break;
        }
      }
      current = named ?? `turn-${users}`;
    }
    turns.push(current);
  });
  return turns;
}

/**
 * Turns from bridge messages, for homes that do not report turns themselves
 * (agent sessions). `running` marks the last turn in progress.
 */
export function turnsFromMessages(
  messages: readonly BridgeMessage[],
  running: boolean,
): BridgeTurn[] {
  const turns: Array<BridgeTurn & { replies: string[]; failed: boolean }> = [];
  const byId = new Map<string, (typeof turns)[number]>();
  for (const message of messages) {
    if (!message.turnId) continue;
    let turn = byId.get(message.turnId);
    if (!turn) {
      turn = {
        id: message.turnId,
        status: "completed",
        error: null,
        userText: "",
        assistantText: "",
        compaction: false,
        completedAt: null,
        startedAt: message.at,
        replies: [],
        failed: false,
      };
      byId.set(message.turnId, turn);
      turns.push(turn);
    }
    if (message.at !== null) turn.completedAt = message.at;
    if (message.kind === "user")
      turn.userText += (turn.userText ? "\n" : "") + message.text;
    else if (message.kind === "assistant") turn.replies.push(message.text);
    else if (message.type === "turn_aborted") turn.status = "interrupted";
    else if (message.type === "system_error") {
      turn.failed = true;
      turn.error = { message: message.text, additionalDetails: null };
    } else if (message.type === "summary" || message.type === "compaction")
      turn.compaction = true;
  }
  return turns.map(({ replies, failed, ...turn }, index) => {
    const last = index === turns.length - 1;
    let status: CoreTurnStatus = turn.status ?? "completed";
    if (last && running) status = "inProgress";
    else if (status === "completed" && failed && !replies.length)
      status = "failed";
    return {
      ...turn,
      status,
      assistantText: replies.join("\n\n"),
      completedAt: status === "inProgress" ? null : turn.completedAt,
    };
  });
}

/** A chat conversation's turn id: its file's position, from 1. */
export function chatTurnId(index: number): string {
  return `turn-${index + 1}`;
}

function chatTurnStatus(turn: LlmTurn): CoreTurnStatus {
  if (turn.error) return "failed";
  return turn.assistant ? "completed" : "inProgress";
}

/** A chat conversation's turns: each file is one turn. */
export function chatTurns(turns: readonly LlmTurn[]): BridgeTurn[] {
  return turns.map((turn, index) => {
    const status = chatTurnStatus(turn);
    return {
      id: chatTurnId(index),
      status,
      error: turn.error
        ? { message: turn.error, additionalDetails: null }
        : null,
      userText: turn.user,
      assistantText: turn.assistant ?? "",
      compaction: false,
      // Chat turns record when they started only.
      completedAt: null,
      startedAt: turn.startedAt,
    };
  });
}

/** A chat conversation's messages: the user's, any thinking, the reply or error. */
export function chatMessages(turns: readonly LlmTurn[]): BridgeMessage[] {
  const result: BridgeMessage[] = [];
  turns.forEach((turn, index) => {
    const turnId = chatTurnId(index);
    const message = (
      suffix: string,
      kind: BridgeMessageKind,
      text: string,
      type: string | null = null,
    ): BridgeMessage => ({
      id: `${turnId}:${suffix}`,
      kind,
      turnId,
      at: turn.startedAt,
      text,
      images: 0,
      tool: null,
      type,
    });
    result.push(message("user", "user", turn.user));
    if (turn.thinking?.trim())
      result.push(message("reasoning", "reasoning", turn.thinking));
    if (turn.assistant)
      result.push(message("assistant", "assistant", turn.assistant));
    if (turn.error)
      result.push(message("error", "other", turn.error, "system_error"));
  });
  return result;
}
