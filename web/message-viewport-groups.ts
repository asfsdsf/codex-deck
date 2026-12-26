import { getAnswerRestriction } from "../api/conversation-item-metadata";
import type { ContentBlock, ConversationMessage } from "@codex-deck/api";
import { shouldShowTokenLimitNotice } from "./token-limit-notices";
import { formatDurationMs, sanitizeText } from "./utils";
import { parseGoalInternalContext } from "./goal-internal-context";
import {
  listScriptToolCalls,
  normalizeToolUse,
} from "./tool-use-normalization";
import {
  getPatchLineTotals,
  parsePatchSummaryRows,
  type PatchSummaryRow,
} from "./patch-summary";

export type ViewportMessageGroup = "default" | "important";
export type ViewportTextTone =
  | "user"
  | "assistant"
  | "tool"
  | "plan"
  | "goal"
  | "system";

export type CollapsedViewportSegmentKind =
  | "plain"
  | "label"
  | "detail"
  | "path"
  | "query"
  | "range"
  | "count-add"
  | "count-remove"
  | "punctuation"
  | "command"
  | "goal"
  | "error";

export interface CollapsedViewportSegment {
  text: string;
  kind: CollapsedViewportSegmentKind;
}

export interface CollapsedViewportLine {
  text: string;
  tone: ViewportTextTone;
  segments?: CollapsedViewportSegment[];
}

export interface CollapsedViewportContext {
  projectPath?: string | null;
  toolMapByCallId?: Map<string, string>;
  toolInputMapByCallId?: Map<string, Record<string, unknown>>;
}

const IMPORTANT_TOOL_NAMES = new Set([
  "request_user_input",
  "request_user_input_async",
  "update_plan",
  "askuserquestion",
  "todowrite",
]);

const PROPOSED_PLAN_BLOCK_REGEX =
  /^<proposed_plan>\n([\s\S]*?)\n<\/proposed_plan>([\s\S]*)$/;

function normalizeInlineText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function truncateInlineText(text: string, maxLength: number = 180): string {
  if (text.length <= maxLength) {
    return text;
  }
  return `${text.slice(0, Math.max(0, maxLength - 3)).trimEnd()}...`;
}

function plainLine(
  tone: ViewportTextTone,
  text: string,
  segments?: CollapsedViewportSegment[],
): CollapsedViewportLine {
  return { tone, text, segments };
}

function plainSegment(
  kind: CollapsedViewportSegmentKind,
  text: string,
): CollapsedViewportSegment {
  return { kind, text };
}

function detailSegment(text: string): CollapsedViewportSegment {
  return plainSegment("detail", text);
}

function pathSegment(text: string): CollapsedViewportSegment {
  return plainSegment("path", text);
}

function querySegment(text: string): CollapsedViewportSegment {
  return plainSegment("query", text);
}

function rangeSegment(text: string): CollapsedViewportSegment {
  return plainSegment("range", text);
}

function punctuationSegment(text: string): CollapsedViewportSegment {
  return plainSegment("punctuation", text);
}

function extractNonEmptyTextBlocks(content: ContentBlock[]): string[] {
  return content
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => getDisplayTextForTextBlock(block.text ?? ""))
    .filter((text) => text.length > 0);
}

function getDisplayTextForTextBlock(text: string): string {
  const sanitized = sanitizeText(text);
  const goalInternalContext = parseGoalInternalContext(sanitized);
  if (goalInternalContext) {
    return normalizeInlineText(goalInternalContext.body);
  }
  return normalizeInlineText(sanitized);
}

function getGoalContextPreview(text: string): CollapsedViewportLine | null {
  const goalInternalContext = parseGoalInternalContext(text);
  if (!goalInternalContext) {
    return null;
  }

  const normalized = truncateInlineText(
    normalizeInlineText(goalInternalContext.body),
  );
  return plainLine("goal", `Goal: ${normalized}`, [
    plainSegment("label", "Goal:"),
    detailSegment(normalized),
  ]);
}

function getThreadGoalTextModePrefix(
  goal: ConversationMessage["threadGoal"],
): string {
  if (goal?.status === "complete") {
    return "Goal Complete:";
  }
  if (goal?.status === "paused") {
    return "Goal Paused:";
  }
  if (goal?.status === "blocked") {
    return "Goal Blocked:";
  }
  if (goal?.status === "usageLimited") {
    return "Goal Usage Limited:";
  }
  if (goal?.status === "budgetLimited") {
    return "Goal Budget Limited:";
  }
  return "Goal Active:";
}

function hasImportantToolUse(content: ContentBlock[]): boolean {
  return content.some(
    (block) =>
      block.type === "tool_use" &&
      typeof block.name === "string" &&
      IMPORTANT_TOOL_NAMES.has(block.name.toLowerCase()),
  );
}

function parsePlanSummary(text: string): string | null {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  const match = normalized.match(PROPOSED_PLAN_BLOCK_REGEX);
  if (!match) {
    return null;
  }

  const planBody = match[1].trim();
  if (!planBody) {
    return null;
  }

  const firstLine = planBody
    .split("\n")
    .map((line) => normalizeInlineText(line))
    .find((line) => line.length > 0);
  return firstLine ?? "Plan proposal";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function getFirstString(
  input: Record<string, unknown>,
  keys: string[],
): string | null {
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "string") {
      const normalized = normalizeInlineText(value);
      if (normalized.length > 0) {
        return normalized;
      }
    }
  }

  return null;
}

function getToolInputHint(input: unknown): string | null {
  if (!isRecord(input)) {
    return null;
  }

  return getFirstString(input, [
    "command",
    "cmd",
    "path",
    "file_path",
    "query",
    "url",
    "message",
  ]);
}

function toDisplayPath(
  filePath: string,
  projectPath: string | null | undefined,
): string {
  const normalizedPath = filePath.trim().replace(/\\/g, "/");
  if (!normalizedPath) {
    return filePath;
  }

  const normalizedProject = projectPath?.trim().replace(/\\/g, "/") ?? "";
  if (
    normalizedProject &&
    (normalizedPath === normalizedProject ||
      normalizedPath.startsWith(`${normalizedProject}/`))
  ) {
    return normalizedPath.slice(normalizedProject.length).replace(/^\/+/, "");
  }

  return normalizedPath;
}

function stringifyCompactJson(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function parseJsonValue(content: string): { parsed: boolean; value: unknown } {
  const trimmed = content.trim();
  if (!trimmed) {
    return { parsed: false, value: null };
  }

  const startsLikeJson =
    trimmed.startsWith("{") ||
    trimmed.startsWith("[") ||
    trimmed.startsWith('"') ||
    trimmed === "null" ||
    trimmed === "true" ||
    trimmed === "false" ||
    /^-?\d/.test(trimmed);

  if (!startsLikeJson) {
    return { parsed: false, value: null };
  }

  try {
    return { parsed: true, value: JSON.parse(trimmed) };
  } catch {
    return { parsed: false, value: null };
  }
}

function getFirstNonEmptyLine(value: string): string | null {
  return (
    value
      .split("\n")
      .map((line) => normalizeInlineText(line))
      .find((line) => line.length > 0) ?? null
  );
}

function buildPatchLine(
  row: PatchSummaryRow,
  projectPath: string | null | undefined,
): CollapsedViewportLine {
  const prefix =
    row.operation === "add"
      ? "Added"
      : row.operation === "delete"
        ? "Deleted"
        : "Edited";
  const sourcePath = toDisplayPath(row.path, projectPath);
  const path = row.movePath
    ? `${sourcePath} → ${toDisplayPath(row.movePath, projectPath)}`
    : sourcePath;
  const text = `${prefix} ${path} (+${row.added} -${row.removed})`;
  return plainLine("tool", text, [
    plainSegment("label", prefix),
    pathSegment(path),
    punctuationSegment("("),
    plainSegment("count-add", `+${row.added}`),
    plainSegment("count-remove", `-${row.removed}`),
    punctuationSegment(")"),
  ]);
}

function summarizePatch(
  raw: string,
  projectPath: string | null | undefined,
): CollapsedViewportLine | null {
  const rows = parsePatchSummaryRows(raw);
  if (rows.length === 0) {
    return null;
  }

  if (rows.length === 1) {
    return buildPatchLine(rows[0], projectPath);
  }

  const { added, removed } = getPatchLineTotals(rows);
  return plainLine(
    "tool",
    `Edited ${rows.length} files (+${added} -${removed})`,
    [
      plainSegment("label", "Edited"),
      pathSegment(`${rows.length} files`),
      punctuationSegment("("),
      plainSegment("count-add", `+${added}`),
      plainSegment("count-remove", `-${removed}`),
      punctuationSegment(")"),
    ],
  );
}

function getCommandText(input: Record<string, unknown>): string | null {
  return getFirstString(input, ["command", "cmd", "chars"]);
}

function shellLikeTokenize(command: string): string[] {
  const tokens = command.match(/"[^"]*"|'[^']*'|[^\s]+/g) ?? [];
  return tokens.map((token) => {
    if (
      (token.startsWith('"') && token.endsWith('"')) ||
      (token.startsWith("'") && token.endsWith("'"))
    ) {
      return token.slice(1, -1);
    }
    return token;
  });
}

function unwrapShellCommand(command: string): string {
  const tokens = shellLikeTokenize(command.trim());
  if (
    tokens.length >= 3 &&
    (tokens[0] === "bash" || tokens[0] === "sh" || tokens[0] === "zsh") &&
    (tokens[1] === "-lc" || tokens[1] === "-c")
  ) {
    return tokens.slice(2).join(" ").trim();
  }
  return command.trim();
}

function parseSedPrintRange(
  script: string,
): { start: number; end: number } | null {
  const singleLine = script.match(/^(\d+)p$/);
  if (singleLine) {
    const line = Number.parseInt(singleLine[1] ?? "", 10);
    return Number.isFinite(line) ? { start: line, end: line } : null;
  }

  const range = script.match(/^(\d+),(\d+)p$/);
  if (!range) {
    return null;
  }

  const start = Number.parseInt(range[1] ?? "", 10);
  const end = Number.parseInt(range[2] ?? "", 10);
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    return null;
  }

  return { start, end };
}

function summarizeFrequentCommand(
  command: string,
  projectPath: string | null | undefined,
): CollapsedViewportLine | null {
  const unwrapped = unwrapShellCommand(command);
  const tokens = shellLikeTokenize(unwrapped);
  if (tokens.length === 0) {
    return null;
  }

  if (tokens[0] === "sed" && tokens[1] === "-n" && tokens.length >= 4) {
    const lineRange = parseSedPrintRange(tokens[2] ?? "");
    const filePath = tokens[3] ?? "";
    if (lineRange && filePath) {
      const displayPath = toDisplayPath(filePath, projectPath);
      const rangeText =
        lineRange.start === lineRange.end
          ? `${lineRange.start}`
          : `${lineRange.start}-${lineRange.end}`;
      return plainLine("tool", `Read ${displayPath} :${rangeText}`, [
        plainSegment("label", "Read"),
        pathSegment(displayPath),
        rangeSegment(`:${rangeText}`),
      ]);
    }
  }

  if (tokens[0] === "cat" && tokens.length >= 2) {
    const redirectIndex = tokens.findIndex(
      (token) => token === ">" || token === ">>",
    );
    const filePath =
      redirectIndex >= 0
        ? (tokens[redirectIndex + 1] ?? "")
        : (tokens[tokens.length - 1] ?? "");
    if (filePath) {
      const displayPath = toDisplayPath(filePath, projectPath);
      if (redirectIndex >= 0) {
        const action = tokens[redirectIndex] === ">>" ? "Append" : "Write";
        return plainLine("tool", `${action} ${displayPath}`, [
          plainSegment("label", action),
          pathSegment(displayPath),
        ]);
      }

      return plainLine("tool", `Read ${displayPath}`, [
        plainSegment("label", "Read"),
        pathSegment(displayPath),
      ]);
    }
  }

  if (tokens[0] === "ls") {
    const target =
      tokens.find((token, index) => index > 0 && !token.startsWith("-")) ?? ".";
    const displayPath = toDisplayPath(target, projectPath);
    return plainLine("tool", `List ${displayPath}`, [
      plainSegment("label", "List"),
      pathSegment(displayPath),
    ]);
  }

  if (tokens[0] === "rg" && tokens.length >= 2) {
    const pattern = tokens.find(
      (token, index) => index > 0 && !token.startsWith("-"),
    );
    if (pattern) {
      const searchRoots = tokens.filter(
        (token, index) =>
          index > tokens.indexOf(pattern) &&
          token.length > 0 &&
          token !== "--" &&
          !token.startsWith("-"),
      );
      const location = searchRoots[0] ?? ".";
      const displayPath = toDisplayPath(location, projectPath);
      return plainLine("tool", `Search "${pattern}" in ${displayPath}`, [
        plainSegment("label", "Search"),
        querySegment(`"${pattern}"`),
        detailSegment("in"),
        pathSegment(displayPath),
      ]);
    }
  }

  if (tokens[0] === "git" && tokens[1] === "diff") {
    const target =
      tokens.find((token, index) => index > 1 && !token.startsWith("-")) ??
      "working tree";
    const displayTarget =
      target === "working tree" ? target : toDisplayPath(target, projectPath);
    return plainLine("tool", `Diff ${displayTarget}`, [
      plainSegment("label", "Diff"),
      target === "working tree"
        ? detailSegment(displayTarget)
        : pathSegment(displayTarget),
    ]);
  }

  return null;
}

function summarizeCommandToolUse(
  toolName: string,
  input: Record<string, unknown>,
  context: CollapsedViewportContext,
): CollapsedViewportLine | null {
  const command = getCommandText(input);
  if (toolName === "write_stdin") {
    const sessionText =
      typeof input.session_id === "number" ? `session ${input.session_id}` : "";
    if (
      typeof input.chars === "string" &&
      input.chars.length === 0 &&
      sessionText
    ) {
      const waitMs =
        typeof input.yield_time_ms === "number" &&
        Number.isFinite(input.yield_time_ms)
          ? input.yield_time_ms
          : null;
      if (waitMs !== null) {
        const waitDetail = `up to ${formatDurationMs(waitMs)}`;
        return plainLine("tool", `Waiting for ${sessionText} · ${waitDetail}`, [
          plainSegment("label", "Waiting for"),
          detailSegment(sessionText),
          punctuationSegment("·"),
          detailSegment(waitDetail),
        ]);
      }
      return plainLine("tool", `Waiting for ${sessionText}`, [
        plainSegment("label", "Waiting for"),
        detailSegment(sessionText),
      ]);
    }
    if (command && sessionText) {
      return plainLine(`tool`, `Wrote to ${sessionText} · ${command}`, [
        plainSegment("label", "Wrote to"),
        detailSegment(sessionText),
        punctuationSegment("·"),
        plainSegment("command", command),
      ]);
    }
    if (sessionText) {
      return plainLine("tool", `Wrote to ${sessionText}`, [
        plainSegment("label", "Wrote to"),
        detailSegment(sessionText),
      ]);
    }
  }

  if (!command) {
    return null;
  }

  const customized = summarizeFrequentCommand(command, context.projectPath);
  if (customized) {
    return customized;
  }

  const truncated = truncateInlineText(command, 120);
  return plainLine("tool", truncated, [plainSegment("command", truncated)]);
}

function summarizeCommandToolResult(
  _toolName: string,
  _content: string,
  _isError: boolean,
): CollapsedViewportLine | null {
  return null;
}

function summarizeToolCall(
  toolName: string,
  input: Record<string, unknown>,
  context: CollapsedViewportContext,
): CollapsedViewportLine | null {
  if (IMPORTANT_TOOL_NAMES.has(toolName)) {
    return null;
  }

  if (toolName === "apply_patch" && typeof input.raw === "string") {
    return summarizePatch(input.raw, context.projectPath);
  }

  if (
    toolName === "exec_command" ||
    toolName === "bash" ||
    toolName === "write_stdin"
  ) {
    return summarizeCommandToolUse(toolName, input, context);
  }

  if (toolName === "wait") {
    const cellId = getFirstString(input, ["cell_id"]);
    if (cellId) {
      const waitMs =
        typeof input.yield_time_ms === "number" &&
        Number.isFinite(input.yield_time_ms)
          ? input.yield_time_ms
          : null;
      const processDetail = `process ${cellId}`;
      if (waitMs !== null) {
        const waitDetail = `up to ${formatDurationMs(waitMs)}`;
        return plainLine(
          "tool",
          `Waiting for ${processDetail} · ${waitDetail}`,
          [
            plainSegment("label", "Waiting for"),
            detailSegment(processDetail),
            punctuationSegment("·"),
            detailSegment(waitDetail),
          ],
        );
      }
      return plainLine("tool", `Waiting for ${processDetail}`, [
        plainSegment("label", "Waiting for"),
        detailSegment(processDetail),
      ]);
    }

    if (Array.isArray(input.ids)) {
      const detail = `${input.ids.length} agent(s)`;
      return plainLine("tool", `Waiting for ${detail}`, [
        plainSegment("label", "Waiting for"),
        detailSegment(detail),
      ]);
    }
  }

  if (toolName.includes("web_search")) {
    const query = getFirstString(input, ["query", "q", "url"]);
    return plainLine(
      "tool",
      query ? `Searching ${query}` : "Searching the web",
      [plainSegment("label", "Searching"), detailSegment(query ?? "the web")],
    );
  }

  if (toolName === "read") {
    const filePath = getFirstString(input, ["file_path", "path"]);
    const displayPath = filePath
      ? toDisplayPath(filePath, context.projectPath)
      : "file";
    return plainLine("tool", `Reading ${displayPath}`, [
      plainSegment("label", "Reading"),
      pathSegment(displayPath),
    ]);
  }

  if (toolName === "view_image") {
    const filePath = getFirstString(input, ["path"]);
    const displayPath = filePath
      ? toDisplayPath(filePath, context.projectPath)
      : "image";
    return plainLine("tool", `Viewing ${displayPath}`, [
      plainSegment("label", "Viewing"),
      pathSegment(displayPath),
    ]);
  }

  if (toolName === "spawn_agent" || toolName === "task") {
    const summary =
      getFirstString(input, ["description", "message", "prompt"]) ??
      "Task request";
    const truncated = truncateInlineText(summary, 120);
    return plainLine("tool", `Starting ${truncated}`, [
      plainSegment("label", "Starting"),
      detailSegment(truncated),
    ]);
  }

  const hint = getToolInputHint(input);
  if (hint) {
    const truncated = truncateInlineText(hint, 120);
    return plainLine("tool", `Calling ${toolName}(${truncated})`, [
      plainSegment("label", "Calling"),
      detailSegment(toolName),
      punctuationSegment("("),
      detailSegment(truncated),
      punctuationSegment(")"),
    ]);
  }

  const serialized = truncateInlineText(stringifyCompactJson(input), 120);
  return plainLine("tool", `Calling ${toolName}(${serialized})`, [
    plainSegment("label", "Calling"),
    detailSegment(toolName),
    punctuationSegment("("),
    detailSegment(serialized),
    punctuationSegment(")"),
  ]);
}

function summarizeToolResult(
  toolName: string,
  block: ContentBlock,
  context: CollapsedViewportContext,
): CollapsedViewportLine | null {
  const content =
    typeof block.content === "string"
      ? sanitizeText(block.content)
      : typeof block.content === "object"
        ? JSON.stringify(block.content, null, 2)
        : String(block.content ?? "");
  const isError = block.is_error === true;

  if (toolName === "apply_patch") {
    const input =
      block.tool_use_id && context.toolInputMapByCallId
        ? context.toolInputMapByCallId.get(block.tool_use_id)
        : undefined;
    if (input && typeof input.raw === "string") {
      return summarizePatch(input.raw, context.projectPath);
    }
  }

  if (
    toolName === "exec_command" ||
    toolName === "bash" ||
    toolName === "write_stdin"
  ) {
    return summarizeCommandToolResult(toolName, content, isError);
  }

  if (toolName === "wait") {
    const input =
      block.tool_use_id && context.toolInputMapByCallId
        ? context.toolInputMapByCallId.get(block.tool_use_id)
        : undefined;
    if (input && getFirstString(input, ["cell_id"])) {
      return null;
    }
    const parsed = parseJsonValue(content);
    if (parsed.parsed && isRecord(parsed.value)) {
      if (parsed.value.timed_out === true) {
        return plainLine("system", "Wait timed out", [
          plainSegment("error", "Wait timed out"),
        ]);
      }
      if (isRecord(parsed.value.status)) {
        const detail = `${Object.keys(parsed.value.status).length} wait result(s)`;
        return plainLine("tool", `Received ${detail}`, [
          plainSegment("label", "Received"),
          detailSegment(detail),
        ]);
      }
    }
  }

  if (toolName === "view_image") {
    const parsed = parseJsonValue(content);
    if (parsed.parsed && Array.isArray(parsed.value)) {
      const imageCount = parsed.value.filter(
        (item) => isRecord(item) && item.type === "input_image",
      ).length;
      if (imageCount > 0) {
        const detail = `${imageCount} image${imageCount > 1 ? "s" : ""}`;
        return plainLine("tool", detail, [detailSegment(detail)]);
      }
    }
  }

  const firstLine = getFirstNonEmptyLine(content);
  if (firstLine) {
    const truncated = truncateInlineText(firstLine, 120);
    if (isError) {
      return plainLine("system", `Error ${toolName} · ${truncated}`, [
        plainSegment("error", "Error"),
        detailSegment(toolName),
        punctuationSegment("·"),
        plainSegment("error", truncated),
      ]);
    }
    return plainLine("tool", `Called ${toolName} · ${truncated}`, [
      plainSegment("label", "Called"),
      detailSegment(toolName),
      punctuationSegment("·"),
      detailSegment(truncated),
    ]);
  }

  if (isError) {
    return plainLine("system", `${toolName} failed`, [
      plainSegment("error", `${toolName} failed`),
    ]);
  }

  return plainLine("tool", `Called ${toolName}`, [
    plainSegment("label", "Called"),
    detailSegment(toolName),
  ]);
}

function getAssistantInlinePreview(
  content: string | ContentBlock[] | undefined,
  context: CollapsedViewportContext,
): CollapsedViewportLine | null {
  if (typeof content === "string") {
    const sanitizedBlockText = sanitizeText(content).trim();
    if (!sanitizedBlockText) {
      return null;
    }

    const goalContextPreview = getGoalContextPreview(sanitizedBlockText);
    if (goalContextPreview) {
      return goalContextPreview;
    }

    const planSummary = parsePlanSummary(sanitizedBlockText);
    if (planSummary) {
      return plainLine("plan", `Plan: ${planSummary}`, [
        plainSegment("label", "Plan:"),
        detailSegment(planSummary),
      ]);
    }

    const normalized = truncateInlineText(
      normalizeInlineText(sanitizedBlockText),
    );
    return plainLine("assistant", normalized, [detailSegment(normalized)]);
  }

  if (!Array.isArray(content)) {
    return null;
  }

  for (const block of content) {
    if (block.type === "text" && typeof block.text === "string") {
      const sanitizedBlockText = sanitizeText(block.text).trim();
      if (!sanitizedBlockText) {
        continue;
      }

      const goalContextPreview = getGoalContextPreview(sanitizedBlockText);
      if (goalContextPreview) {
        return goalContextPreview;
      }

      const planSummary = parsePlanSummary(sanitizedBlockText);
      if (planSummary) {
        return plainLine("plan", `Plan: ${planSummary}`, [
          plainSegment("label", "Plan:"),
          detailSegment(planSummary),
        ]);
      }

      const normalized = truncateInlineText(
        normalizeInlineText(sanitizedBlockText),
      );
      return plainLine("assistant", normalized, [detailSegment(normalized)]);
    }

    if (block.type === "tool_use" && typeof block.name === "string") {
      if (!isRecord(block.input)) {
        continue;
      }
      const normalized = normalizeToolUse(block.name, block.input);
      if (normalized.calls) {
        const summaries = normalized.calls.map((call) =>
          summarizeToolCall(call.name.toLowerCase(), call.input, context),
        );
        if (summaries.every((summary) => summary !== null)) {
          return plainLine(
            "tool",
            summaries.map((summary) => summary.text).join(" · "),
            summaries.flatMap((summary, index) => [
              ...(index > 0 ? [punctuationSegment("·")] : []),
              ...(summary.segments ?? [detailSegment(summary.text)]),
            ]),
          );
        }
        // A partial summary would hide calls that cannot be summarized.
        return plainLine("tool", `Called ${normalized.name}`, [
          plainSegment("label", "Called"),
          detailSegment(normalized.name),
        ]);
      }
      const toolName = normalizeInlineText(normalized.name).toLowerCase();
      if (!toolName) {
        continue;
      }
      const summary = summarizeToolCall(toolName, normalized.input, context);
      if (summary) {
        return summary;
      }
      continue;
    }

    if (block.type === "tool_result") {
      const toolName = normalizeInlineText(
        block.name ||
          (block.tool_use_id && context.toolMapByCallId
            ? context.toolMapByCallId.get(block.tool_use_id) || ""
            : ""),
      ).toLowerCase();
      if (!toolName || IMPORTANT_TOOL_NAMES.has(toolName)) {
        continue;
      }
      const summary = summarizeToolResult(toolName, block, context);
      if (summary) {
        return summary;
      }
      continue;
    }

    if (
      block.type === "image" &&
      typeof block.image_url === "string" &&
      block.image_url.trim().length > 0
    ) {
      return plainLine("assistant", "Image attachment", [
        detailSegment("Image attachment"),
      ]);
    }
  }

  return null;
}

function hasAssistantPrimaryText(
  content: string | ContentBlock[] | undefined,
): boolean {
  if (typeof content === "string") {
    return sanitizeText(content).length > 0;
  }

  if (!Array.isArray(content)) {
    return false;
  }

  // Grouping only needs the first visible block. Leave whitespace folding
  // and preview strings to the rows that actually show a preview.
  return content.some((block) => {
    if (block.type !== "text" || typeof block.text !== "string") return false;
    const text = sanitizeText(block.text);
    return (parseGoalInternalContext(text)?.body ?? text).length > 0;
  });
}

export function getViewportMessageGroup(
  message: ConversationMessage,
): ViewportMessageGroup {
  if (message.type === "token_limit_notice") {
    return shouldShowTokenLimitNotice(message) ? "important" : "default";
  }

  if (
    message.type === "user" ||
    message.type === "system_error" ||
    message.type === "turn_aborted"
  ) {
    return "important";
  }

  if (message.type !== "assistant") {
    return "default";
  }

  if (getAnswerRestriction(message.moderation)) return "important";

  const content = message.message?.content;
  if (hasAssistantPrimaryText(content)) {
    return "important";
  }

  if (Array.isArray(content) && hasImportantToolUse(content)) {
    return "important";
  }

  return "default";
}

export function getCollapsedViewportLine(
  message: ConversationMessage,
  context: CollapsedViewportContext = {},
): CollapsedViewportLine | null {
  if (message.type === "reasoning" || message.type === "agent_reasoning") {
    return null;
  }

  const content = message.message?.content;

  if (message.type === "assistant") {
    const restriction = getAnswerRestriction(message.moderation);
    if (restriction)
      return plainLine("assistant", restriction, [detailSegment(restriction)]);
    return getAssistantInlinePreview(content, context);
  }

  if (message.type === "user") {
    const userText =
      typeof content === "string"
        ? normalizeInlineText(sanitizeText(content))
        : Array.isArray(content)
          ? (extractNonEmptyTextBlocks(content)[0] ?? "")
          : "";
    if (!userText) {
      return null;
    }
    const truncated = truncateInlineText(userText);
    return plainLine("user", truncated, [detailSegment(truncated)]);
  }

  if (message.type === "system_error" || message.type === "turn_aborted") {
    const fallback = normalizeInlineText(sanitizeText(message.summary ?? ""));
    const details =
      typeof content === "string"
        ? normalizeInlineText(sanitizeText(content))
        : Array.isArray(content)
          ? (extractNonEmptyTextBlocks(content)[0] ?? "")
          : "";
    const text = truncateInlineText(details || fallback || "System message");
    return plainLine("system", text, [plainSegment("error", text)]);
  }

  if (message.type === "thread_goal") {
    const objective = normalizeInlineText(
      sanitizeText(
        message.threadGoal?.objective ??
          (typeof content === "string" ? content : ""),
      ),
    );
    const detail = truncateInlineText(objective || "Thread goal updated");
    const prefix = getThreadGoalTextModePrefix(message.threadGoal);
    const text = `${prefix} ${detail}`;
    return plainLine("goal", text, [
      plainSegment("goal", prefix),
      detailSegment(detail),
    ]);
  }

  if (message.type === "token_limit_notice") {
    if (!shouldShowTokenLimitNotice(message)) {
      return null;
    }

    const fallback = normalizeInlineText(sanitizeText(message.summary ?? ""));
    const details =
      typeof content === "string"
        ? normalizeInlineText(sanitizeText(content))
        : Array.isArray(content)
          ? (extractNonEmptyTextBlocks(content)[0] ?? "")
          : "";
    const text = truncateInlineText(details || fallback || "System message");
    return plainLine("system", text, [plainSegment("error", text)]);
  }

  return null;
}

// What a run of default messages did, for the line above it (Claude app
// style: "Ran 3 commands, read 2 files, edited a file").
type DefaultRunAction =
  | "command"
  | "read"
  | "list"
  | "search"
  | "create"
  | "edit"
  | "delete"
  | "web"
  | "fetch"
  | "image"
  | "agent"
  | "wait"
  | "tool"
  | "goal";

const DEFAULT_RUN_PHRASES: Record<
  DefaultRunAction,
  readonly [one: string, many: (count: number) => string]
> = {
  command: ["ran a command", (n) => `ran ${n} commands`],
  read: ["read a file", (n) => `read ${n} files`],
  list: ["listed a folder", (n) => `listed ${n} folders`],
  search: ["searched for a pattern", (n) => `searched for ${n} patterns`],
  create: ["created a file", (n) => `created ${n} files`],
  edit: ["edited a file", (n) => `edited ${n} files`],
  delete: ["deleted a file", (n) => `deleted ${n} files`],
  web: ["searched the web", (n) => `searched the web ${n} times`],
  fetch: ["fetched a page", (n) => `fetched ${n} pages`],
  image: ["viewed an image", (n) => `viewed ${n} images`],
  agent: ["started an agent", (n) => `started ${n} agents`],
  wait: ["waited", (n) => `waited ${n} times`],
  tool: ["used a tool", (n) => `used ${n} tools`],
  goal: ["updated the goal", (n) => `updated the goal ${n} times`],
};

type AddDefaultRunAction = (action: DefaultRunAction, key?: string) => void;

function classifyDefaultRunToolCall(
  toolName: string,
  input: Record<string, unknown>,
  context: CollapsedViewportContext,
  add: AddDefaultRunAction,
): void {
  const tool = toolName.toLowerCase();
  if (IMPORTANT_TOOL_NAMES.has(tool)) return;
  const path = getFirstString(input, ["file_path", "filePath", "path"]);
  const fileKey = path ? toDisplayPath(path, context.projectPath) : undefined;

  if (tool === "apply_patch") {
    const rows =
      typeof input.raw === "string" ? parsePatchSummaryRows(input.raw) : [];
    if (rows.length === 0) add("edit");
    for (const row of rows)
      add(
        row.operation === "add"
          ? "create"
          : row.operation === "delete"
            ? "delete"
            : "edit",
        toDisplayPath(row.movePath ?? row.path, context.projectPath),
      );
    return;
  }

  if (
    tool === "exec_command" ||
    tool === "bash" ||
    tool === "shell" ||
    tool === "write_stdin"
  ) {
    // The text-mode line already tells a file read from a command.
    const line = summarizeCommandToolUse(tool, input, context);
    const segments = line?.segments ?? [];
    const label = segments[0]?.kind === "label" ? segments[0].text : null;
    const linePath = segments.find((segment) => segment.kind === "path")?.text;
    switch (label) {
      case "Read":
        return add("read", linePath);
      case "Write":
      case "Append":
        return add("edit", linePath);
      case "List":
        return add("list", linePath);
      case "Search":
        return add("search");
      case "Waiting for":
        return add("wait");
      default:
        return add("command");
    }
  }

  if (tool === "wait") return add("wait");
  // Codex's web tool (`web__run`) searches and opens pages alike.
  if (
    tool.includes("web_search") ||
    tool === "websearch" ||
    tool.startsWith("web__")
  )
    return add("web");
  if (tool === "web_fetch" || tool === "webfetch" || tool === "fetch")
    return add("fetch");
  if (tool === "read" || tool === "read_file" || tool === "view")
    return add("read", fileKey);
  if (tool === "view_image") return add("image", fileKey);
  if (
    tool === "grep" ||
    tool === "glob" ||
    tool === "search" ||
    tool === "find"
  )
    return add("search");
  if (
    tool === "edit" ||
    tool === "multiedit" ||
    tool === "write" ||
    tool === "str_replace_based_edit_tool"
  )
    return add("edit", fileKey);
  if (tool === "spawn_agent" || tool === "task") return add("agent");
  add("tool");
}

/** Parts the line shows before "+N" (as the Claude app does). */
const DEFAULT_RUN_SHOWN_PARTS = 4;

export interface DefaultRunSummary {
  /** The line: the first parts, then "+N" for the rest. */
  text: string;
  /** Every part, for the line's tooltip. */
  fullText: string;
}

/**
 * One line for a run of default messages: what its tool calls did, in the
 * order they first happened. Files count once however often they were read
 * or edited; reasoning shows only when the run did nothing else.
 */
export function getDefaultRunSummary(
  messages: readonly ConversationMessage[],
  context: CollapsedViewportContext = {},
): DefaultRunSummary {
  const order: DefaultRunAction[] = [];
  const keys = new Map<DefaultRunAction, Set<string>>();
  const unkeyed = new Map<DefaultRunAction, number>();
  let thought = false;
  const add: AddDefaultRunAction = (action, key) => {
    if (!keys.has(action)) {
      keys.set(action, new Set());
      order.push(action);
    }
    if (key) keys.get(action)!.add(key);
    else unkeyed.set(action, (unkeyed.get(action) ?? 0) + 1);
  };

  for (const message of messages) {
    if (message.type === "reasoning" || message.type === "agent_reasoning") {
      thought = true;
      continue;
    }
    if (message.type === "thread_goal") {
      add("goal");
      continue;
    }
    const content = message.message?.content;
    if (message.type !== "assistant" || !Array.isArray(content)) continue;
    for (const block of content) {
      if (block.type !== "tool_use" || typeof block.name !== "string") continue;
      const normalized = normalizeToolUse(
        block.name,
        isRecord(block.input) ? block.input : {},
      );
      // A script `normalizeToolUse` keeps whole still counts by its calls.
      const scriptCalls =
        !normalized.calls &&
        normalized.name.toLowerCase() === "exec" &&
        typeof normalized.input.raw === "string"
          ? listScriptToolCalls(normalized.input.raw)
          : null;
      const calls =
        normalized.calls ??
        (scriptCalls && scriptCalls.length > 0 ? scriptCalls : [normalized]);
      for (const call of calls)
        classifyDefaultRunToolCall(call.name, call.input, context, add);
    }
  }

  const parts = order.map((action) => {
    const count = (keys.get(action)?.size ?? 0) + (unkeyed.get(action) ?? 0);
    const [one, many] = DEFAULT_RUN_PHRASES[action];
    return count === 1 ? one : many(count);
  });
  if (parts.length === 0) {
    const text = thought
      ? "Thought"
      : messages.length === 1
        ? "1 step"
        : `${messages.length} steps`;
    return { text, fullText: text };
  }
  const sentence = (list: string[]) => {
    const joined = list.join(", ");
    return joined.charAt(0).toUpperCase() + joined.slice(1);
  };
  const hidden = parts.length - DEFAULT_RUN_SHOWN_PARTS;
  return {
    text:
      hidden > 0
        ? `${sentence(parts.slice(0, DEFAULT_RUN_SHOWN_PARTS))} +${hidden}`
        : sentence(parts),
    fullText: sentence(parts),
  };
}

// The text-mode line's past-tense labels as what a running step is doing.
const PRESENT_TENSE_LABELS: Record<string, string> = {
  Read: "Reading",
  Write: "Writing",
  Append: "Appending to",
  List: "Listing",
  Search: "Searching for",
  Diff: "Comparing",
  Edited: "Editing",
  Added: "Creating",
  Deleted: "Deleting",
  Called: "Calling",
  "Wrote to": "Writing to",
};

/**
 * What the newest message of a running run is doing, for its line while the
 * turn runs ("Reading web/app.tsx", "Running pnpm test", "Thinking"): the
 * message's text-mode line with its verb in the present tense.
 */
export function getDefaultRunActivity(
  message: ConversationMessage,
  context: CollapsedViewportContext = {},
): CollapsedViewportLine {
  if (message.type === "reasoning" || message.type === "agent_reasoning")
    return plainLine("tool", "Thinking", [plainSegment("label", "Thinking")]);
  const line = getCollapsedViewportLine(message, context);
  if (!line?.segments?.length)
    return plainLine("tool", "Working", [plainSegment("label", "Working")]);
  const segments = line.segments.map((segment) =>
    segment.kind === "label"
      ? { ...segment, text: PRESENT_TENSE_LABELS[segment.text] ?? segment.text }
      : segment,
  );
  // A plain command line names only the command.
  if (segments[0].kind === "command")
    segments.unshift(plainSegment("label", "Running"));
  return {
    ...line,
    text: segments.map((segment) => segment.text).join(" "),
    segments,
  };
}
