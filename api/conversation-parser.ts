import {
  getAnswerRestriction,
  readConversationItemMetadata,
  retainConversationItemMetadata,
  withConversationItemMetadata,
  type ConversationItemMetadata,
} from "./conversation-item-metadata";
import { SIDE_CONVERSATION_BOUNDARY_PROMPT } from "./session-origins";
import { parseMcpAppToolCall } from "./codex-mcp-apps";
import { isVisibleConversationMessage } from "./conversation-pagination";
import {
  isGeneratedImageRunning,
  mergeGeneratedImage,
  parseGeneratedImage,
} from "./generated-images";
import {
  attachTokenUsageToModelOutputs,
  parseConversationModelMetadata,
  type ConversationModelMetadata,
  isModelOutputMessage,
  withModelOutputTokenUsage,
} from "./conversation-token-usage";
import type {
  CodexCollabAgentState,
  CodexCollabAgentStatus,
  CodexCollabAgentTool,
  CodexCollabAgentToolCallStatus,
  CodexThreadGoal,
  CodexSubAgentActivityKind,
  ContentBlock,
  ConversationMessage,
  TokenUsage,
} from "./storage";
import {
  collectEditableMessagePairs,
  getEditableResponseItem,
  getEditableEventRecord,
} from "./conversation-edit-records";
import {
  CODEX_DECK_TOOL_NAMESPACE,
  CODEX_TUI_MCP_NAMESPACE,
  qualifyCodexDeckToolName,
} from "./codex-dynamic-tool-names";

interface LineWithOffset {
  line: string;
  offset: number;
}

interface PendingToolUse {
  callId: string;
  name: string;
  input: Record<string, unknown>;
  timestamp?: string;
  lineOffset: number;
}

export interface ConversationTextParseResult {
  messages: ConversationMessage[];
  consumedBytes: number;
  toolNames: Map<string, string>;
}

const parserStates = new WeakMap<
  ConversationMessage[],
  ConversationParserState
>();

/** Append-only parser state. Array writes capture both additions and replacements. */
export class ConversationParserState {
  readonly messages: ConversationMessage[];
  readonly toolNames = new Map<string, string>();
  readonly pendingToolCalls = new Map<string, PendingToolUse>();
  readonly pendingToolMessageIndexes = new Map<string, number>();
  version = 0;
  currentTurnId: string | undefined;
  modelMetadata: ConversationModelMetadata = {};
  sourceItemId: string | undefined;
  private sourceStreaming = false;
  // Older Codex logs omit item IDs. Their per-turn, per-kind ordinal links
  // persisted completions to slots already reserved by app-server notifications.
  private readonly slots = new Map<string, number>();
  private readonly itemSlots = new Map<string, number>();
  private readonly persistedCounts = new Map<string, number>();
  private readonly streamingCounts = new Map<string, number>();
  private readonly completedItems = new Set<string>();
  private readonly startedItems = new Map<string, ConversationItemMetadata>();
  private readonly assistantCompletionsAwaitingRaw = new Map<
    string,
    string[]
  >();
  private readonly rawAssistantIndexes = new Set<number>();
  private readonly restrictedAssistantRawItems = new Map<string, string>();

  private readonly pendingTokenUsageIndexes = new Set<number>();
  readonly changedIndexes = new Set<number>();
  readonly pendingEditableLines = new Map<string, LineWithOffset[]>();
  readonly responseMessageIndexes = new Map<number, number>();
  visibleCount = 0;
  sourceOffset = 0;

  constructor() {
    this.messages = new Proxy<ConversationMessage[]>([], {
      set: (target, property, value) => {
        if (typeof property === "string" && /^\d+$/.test(property)) {
          const index = Number(property);
          const previous = target[index];
          const input = value as ConversationMessage;
          if (
            input.type === "assistant" &&
            /^\d+:message:/.test(input.uuid ?? "")
          )
            this.rawAssistantIndexes.add(index);
          const parsed = {
            ...input,
            turnId: input.turnId ?? this.currentTurnId,
            itemId: input.itemId ?? this.sourceItemId,
          };
          const message = previous
            ? retainConversationItemMetadata(previous, parsed)
            : withConversationItemMetadata(parsed, {});

          target[index] = {
            ...message,
            uuid: previous?.uuid ?? message.uuid,
            sequence: index + 1,
            revision: ++this.version,
            messageNumber:
              previous?.messageNumber ??
              (isVisibleConversationMessage(message)
                ? ++this.visibleCount
                : undefined),
          };
          if (!previous && !this.sourceStreaming) this.registerPersisted(index);
          if (message.itemId && message.turnId)
            this.itemSlots.set(
              this.itemKey(message.turnId, message.itemId, message.type),
              index,
            );
          this.changedIndexes.add(index);
          const offset = target[index].uuid?.match(/^(\d+):message:/)?.[1];
          if (offset) this.responseMessageIndexes.set(Number(offset), index);
          return true;
        }
        return Reflect.set(target, property, value);
      },
    });
    parserStates.set(this.messages, this);
  }

  private kindKey(turnId: string, type: string): string {
    return JSON.stringify([turnId, type]);
  }
  private itemKey(turnId: string, itemId: string, type: string): string {
    return JSON.stringify([turnId, itemId, type]);
  }
  private hasCompatibleItemId(index: number, itemId?: string): boolean {
    const previousItemId = this.messages[index].itemId;
    return !itemId || !previousItemId || previousItemId === itemId;
  }
  private findStreamSlot(kind: string, itemId: string) {
    let ordinal = this.streamingCounts.get(kind) ?? 0;
    let index = this.slots.get(`${kind}:${ordinal}`);
    // A subscription may start midway through a turn. Known item IDs must
    // never alias earlier persisted items merely because their ordinals match.
    while (index !== undefined && !this.hasCompatibleItemId(index, itemId)) {
      ordinal += 1;
      index = this.slots.get(`${kind}:${ordinal}`);
    }
    return { ordinal, index };
  }
  private isTextMessage(message: ConversationMessage): boolean {
    return (
      message.type === "reasoning" ||
      message.type === "agent_reasoning" ||
      (message.type === "assistant" &&
        Array.isArray(message.message?.content) &&
        message.message.content.every((block) => block.type === "text"))
    );
  }
  private registerPersisted(index: number): void {
    const message = this.messages[index];
    if (message.type === "user" || message.type === "task_started") {
      this.pendingTokenUsageIndexes.clear();
    }
    if (isModelOutputMessage(message)) this.pendingTokenUsageIndexes.add(index);
    if (!message.turnId || !this.isTextMessage(message)) return;
    const key = this.kindKey(message.turnId, message.type);
    const ordinal = this.persistedCounts.get(key) ?? 0;
    this.persistedCounts.set(key, ordinal + 1);
    this.slots.set(`${key}:${ordinal}`, index);
  }

  reconcilePersisted(message: ConversationMessage): boolean {
    const image =
      Array.isArray(message.message?.content) &&
      message.message.content.find((b) => b.type === "image_generation");
    if (image && image.id) {
      const index = this.messages.findIndex(
        (m) =>
          Array.isArray(m.message?.content) &&
          m.message.content.some(
            (b) => b.type === "image_generation" && b.id === image.id,
          ),
      );
      if (index >= 0) {
        const previous = this.messages[index];
        const content = previous.message!.content as ContentBlock[];
        const merged = mergeGeneratedImage(
          content.find(
            (b) => b.type === "image_generation" && b.id === image.id,
          )!,
          image,
        );
        this.messages[index] = {
          ...message,
          turnId: message.turnId ?? previous.turnId,
          itemId: image.id,
          message: { ...message.message!, content: [merged] },
          streaming: isGeneratedImageRunning(merged),
        };
        return true;
      }
    }
    const turnId = message.turnId ?? this.currentTurnId;
    if (!turnId || !this.isTextMessage(message)) return false;
    const key = this.kindKey(turnId, message.type);
    const ordinal = this.persistedCounts.get(key) ?? 0;
    const itemId = message.itemId ?? this.sourceItemId;
    const ordinalIndex = this.slots.get(`${key}:${ordinal}`);
    const index =
      (itemId
        ? this.itemSlots.get(this.itemKey(turnId, itemId, message.type))
        : undefined) ??
      (ordinalIndex !== undefined &&
      this.hasCompatibleItemId(ordinalIndex, itemId)
        ? ordinalIndex
        : undefined);
    if (index === undefined) return false;
    const previous = this.messages[index];
    this.persistedCounts.set(key, ordinal + 1);
    this.slots.set(`${key}:${ordinal}`, index);
    this.messages[index] = {
      ...message,
      turnId,
      itemId: itemId ?? previous.itemId,
      ...(message.message && previous.message?.phase && !message.message.phase
        ? { message: { ...message.message, phase: previous.message.phase } }
        : {}),
      streaming: false,
    };
    this.pendingTokenUsageIndexes.add(index);
    if (message.type === "assistant")
      this.responseMessageIndexes.set(this.sourceOffset, index);
    return true;
  }

  attachTokenUsage(usage: TokenUsage): void {
    // Live notifications can reserve later slots ahead of persisted records.
    // Only outputs encountered in the log belong to this usage event.
    for (const index of this.pendingTokenUsageIndexes) {
      const updated = withModelOutputTokenUsage(this.messages[index], usage);
      if (updated) this.messages[index] = updated;
    }
    this.pendingTokenUsageIndexes.clear();
  }

  applyStreamText(
    turnId: string,
    itemId: string,
    type: "assistant" | "reasoning" | "agent_reasoning",
    delta: string,
  ): void {
    const itemKey = this.itemKey(turnId, itemId, type);
    if (this.completedItems.has(JSON.stringify([turnId, itemId]))) return;
    let index = this.itemSlots.get(itemKey);
    if (index === undefined) {
      const kind = this.kindKey(turnId, type);
      const slot = this.findStreamSlot(kind, itemId);
      const ordinal = slot.ordinal;
      this.streamingCounts.set(kind, ordinal + 1);
      index = slot.index;
      if (index !== undefined && !this.messages[index].streaming) {
        this.itemSlots.set(itemKey, index);
        return;
      }
      if (index === undefined) {
        index = this.messages.length;
        this.sourceStreaming = true;
        this.messages.push({
          type,
          turnId,
          itemId,
          ...this.startedItems.get(JSON.stringify([turnId, itemId])),
          streaming: true,
          uuid: `stream:${turnId}:${itemId}:${type}`,
          timestamp: new Date().toISOString(),
          message: {
            role: "assistant",
            ...this.modelMetadata,
            content: [{ type: type === "assistant" ? "text" : type, text: "" }],
          },
        });
        this.sourceStreaming = false;
        this.slots.set(`${kind}:${ordinal}`, index);
      }
      this.itemSlots.set(itemKey, index);
    }
    const previous = this.messages[index];
    if (!previous.streaming) return;
    const content = previous.message!.content as ContentBlock[];
    this.messages[index] = {
      ...previous,
      message: {
        ...previous.message!,
        content: content.map((block) => ({
          ...block,
          text: (block.text ?? "") + delta,
        })),
      },
    };
  }

  noteItemStart(
    turnId: string,
    itemId: string,
    metadata: ConversationItemMetadata,
  ): void {
    if (metadata.startedAtMs === undefined) return;
    const key = JSON.stringify([turnId, itemId]);
    if (this.completedItems.has(key)) return;
    this.startedItems.set(key, metadata);
    for (const type of ["assistant", "reasoning", "agent_reasoning"]) {
      const index = this.itemSlots.get(this.itemKey(turnId, itemId, type));
      if (index !== undefined)
        this.messages[index] = withConversationItemMetadata(
          this.messages[index],
          metadata,
        );
    }
  }

  matchCompletedAssistantToRaw(
    turnId: string | undefined,
    itemId: string | undefined,
    text: string,
  ): string | undefined {
    if (!turnId) return itemId;
    const rawKey = JSON.stringify([turnId, text]);
    const previousRestriction = this.restrictedAssistantRawItems.get(rawKey);
    const pending = this.assistantCompletionsAwaitingRaw.get(turnId);
    const candidate = itemId ?? previousRestriction;
    const pendingIndex = candidate ? (pending?.indexOf(candidate) ?? -1) : 0;
    const matched = pending?.[pendingIndex] ?? candidate;
    if (pending?.[pendingIndex]) {
      pending.splice(pendingIndex, 1);
      if (!pending.length) this.assistantCompletionsAwaitingRaw.delete(turnId);
    }
    if (matched) {
      const index = this.itemSlots.get(
        this.itemKey(turnId, matched, "assistant"),
      );
      if (
        index !== undefined &&
        getAnswerRestriction(this.messages[index].moderation)
      ) {
        this.restrictedAssistantRawItems.set(rawKey, matched);
      }
    }
    return matched;
  }

  completeStreamItem(
    turnId: string,
    itemId: string,
    item?: Record<string, unknown>,
    metadata: ConversationItemMetadata = item
      ? readConversationItemMetadata(item)
      : {},
    rollout?: { timestamp?: string },
  ): void {
    const completedKey = JSON.stringify([turnId, itemId]);
    metadata = { ...this.startedItems.get(completedKey), ...metadata };
    this.startedItems.delete(completedKey);
    if (item && parseGeneratedImage(item)) {
      this.applyStreamImage(turnId, itemId, item, true, metadata);
      return;
    }
    this.completedItems.add(completedKey);
    const imageIndex = this.messages.findIndex(
      (m) =>
        m.turnId === turnId &&
        m.itemId === itemId &&
        Array.isArray(m.message?.content) &&
        m.message.content.some((b) => b.type === "image_generation"),
    );
    if (imageIndex >= 0) {
      const previous = this.messages[imageIndex];
      const content = previous.message!.content as ContentBlock[];
      this.messages[imageIndex] = {
        ...previous,
        streaming: false,
        message: {
          ...previous.message!,
          content: content.map((block) =>
            isGeneratedImageRunning(block)
              ? {
                  ...block,
                  generatedImage: {
                    ...block.generatedImage!,
                    status: "incomplete",
                  },
                }
              : block,
          ),
        },
      };
      return;
    }
    const itemType =
      typeof item?.type === "string"
        ? item.type.toLowerCase().replace(/_/g, "")
        : "";
    const assistantText = readAgentItemText(item);
    const isRecordedAssistant =
      itemType === "agentmessage" && Object.keys(metadata).length > 0;
    const assistantKey = this.itemKey(turnId, itemId, "assistant");

    if (
      isRecordedAssistant &&
      rollout &&
      !this.itemSlots.has(assistantKey) &&
      assistantText
    ) {
      // Some older journals wrote the ID-less response before its completed item.
      for (let index = this.messages.length - 1; index >= 0; index -= 1) {
        const candidate = this.messages[index];
        if (candidate.turnId !== turnId || candidate.type === "user") break;
        if (candidate.type !== "assistant") continue;
        const content = candidate.message?.content;
        if (
          !candidate.itemId &&
          Array.isArray(content) &&
          content
            .map((block) => block.text ?? "")
            .join("")
            .trim() === assistantText.trim()
        ) {
          this.itemSlots.set(assistantKey, index);
          if (getAnswerRestriction(metadata.moderation)) {
            this.restrictedAssistantRawItems.set(
              JSON.stringify([turnId, assistantText.trim()]),
              itemId,
            );
          }
        }
        break;
      }
    }
    const kinds =
      itemType === "agentmessage" || itemType === "plan"
        ? ["assistant"]
        : itemType === "reasoning"
          ? ["reasoning", "agent_reasoning"]
          : [];
    for (const type of kinds) {
      const key = this.itemKey(turnId, itemId, type);
      if (this.itemSlots.has(key)) continue;
      const kind = this.kindKey(turnId, type);
      const { ordinal, index } = this.findStreamSlot(kind, itemId);
      if (index !== undefined && !(rollout && isRecordedAssistant)) {
        this.itemSlots.set(key, index);
        this.streamingCounts.set(kind, ordinal + 1);
      }
    }
    let assistantIndex = this.itemSlots.get(assistantKey);
    if (
      isRecordedAssistant &&
      assistantIndex === undefined &&
      (assistantText || getAnswerRestriction(metadata.moderation))
    ) {
      assistantIndex = this.messages.length;
      const kind = this.kindKey(turnId, "assistant");
      const { ordinal } = this.findStreamSlot(kind, itemId);
      this.streamingCounts.set(kind, ordinal + 1);
      this.slots.set(`${kind}:${ordinal}`, assistantIndex);
      this.sourceStreaming = true;
      this.messages.push(
        withConversationItemMetadata(
          {
            type: "assistant",
            turnId,
            itemId,
            uuid: `stream:${turnId}:${itemId}:assistant`,
            timestamp: rollout?.timestamp,
            message: { role: "assistant", ...this.modelMetadata, content: [] },
          },
          metadata,
        ),
      );
      this.sourceStreaming = false;
    }
    if (rollout && isRecordedAssistant && assistantIndex !== undefined) {
      const pending = this.assistantCompletionsAwaitingRaw.get(turnId) ?? [];
      if (
        !pending.includes(itemId) &&
        !this.rawAssistantIndexes.has(assistantIndex)
      ) {
        pending.push(itemId);
        this.assistantCompletionsAwaitingRaw.set(turnId, pending);
      }
      this.pendingTokenUsageIndexes.add(assistantIndex);
    }
    for (const type of ["assistant", "reasoning", "agent_reasoning"] as const) {
      const index = this.itemSlots.get(this.itemKey(turnId, itemId, type));
      if (index === undefined || (!item && !this.messages[index].streaming))
        continue;
      const previous = this.messages[index];
      const phase =
        type === "assistant" &&
        (item?.phase === "commentary" || item?.phase === "final_answer")
          ? item.phase
          : undefined;
      const finalText =
        type === "assistant" && item
          ? [assistantText, getAsyncQuestionText(item.questions)]
              .filter(Boolean)
              .join("\n\n") || undefined
          : type === "reasoning" && Array.isArray(item?.summary)
            ? item.summary.filter((part) => typeof part === "string").join("\n")
            : undefined;
      this.messages[index] = withConversationItemMetadata(
        {
          ...previous,
          itemId,
          streaming: false,
          ...(finalText || phase
            ? {
                message: {
                  ...previous.message!,
                  ...(phase ? { phase } : {}),
                  ...(finalText
                    ? {
                        content: [
                          {
                            type: type === "assistant" ? "text" : type,
                            text: finalText,
                          },
                        ],
                      }
                    : {}),
                },
              }
            : {}),
        },
        metadata,
      );
    }
  }

  applyStreamImage(
    turnId: string,
    itemId: string,
    item: Record<string, unknown>,
    completed: boolean,
    metadata: ConversationItemMetadata = {},
  ): void {
    let block = parseGeneratedImage(item);
    if (!block) return;
    if (!completed && this.completedItems.has(JSON.stringify([turnId, itemId])))
      return;
    const index = this.messages.findIndex(
      (m) =>
        Array.isArray(m.message?.content) &&
        m.message.content.some(
          (b) => b.type === "image_generation" && b.id === itemId,
        ),
    );
    if (index >= 0) {
      const previous = (
        this.messages[index].message!.content as ContentBlock[]
      ).find((b) => b.type === "image_generation" && b.id === itemId)!;
      block = mergeGeneratedImage(previous, block);
    }
    const message: ConversationMessage = {
      ...metadata,
      type: "assistant",
      turnId,
      itemId,
      streaming: !completed && isGeneratedImageRunning(block),
      uuid: `stream:${turnId}:${itemId}:image`,
      timestamp: new Date().toISOString(),
      message: { role: "assistant", content: [{ ...block, id: itemId }] },
    };
    this.sourceStreaming = true;
    if (index >= 0) this.messages[index] = message;
    else this.messages.push(message);
    this.sourceStreaming = false;
    if (completed) this.completedItems.add(JSON.stringify([turnId, itemId]));
  }

  completeStreamTurn(turnId: string): void {
    for (const message of this.messages) {
      if (message.turnId === turnId && message.streaming && message.itemId)
        this.completeStreamItem(turnId, message.itemId);
    }
  }
}

const TOOL_RESULT_MAX_LENGTH = 200_000;
const TURN_ABORTED_DEFAULT_TEXT =
  "The user interrupted the previous turn on purpose. Any running unified exec processes may still be running in the background. If any tools/commands were aborted, they may have partially executed; verify current state before retrying.";
const TURN_ABORTED_DEFAULT_TEXT_VARIANTS = [
  TURN_ABORTED_DEFAULT_TEXT,
  "The user interrupted the previous turn on purpose. Any running unified exec processes were terminated. If any tools/commands were aborted, they may have partially executed; verify current state before retrying.",
  "This turn was interrupted before the assistant finished responding.",
];
const TURN_ABORTED_TAG_REGEX =
  /<turn_aborted>([\s\S]*?)<\/turn_aborted>|<turn_aborted\s*\/>/i;
const TOKEN_LIMIT_NOTICE_TITLE = "Rate Limit Reached";
const TOKEN_LIMIT_NOTICE_REPEAT_MAX = 6;
const TOKEN_LIMIT_NOTICE_TEXT =
  "Token count updates hit the Codex rate limit. Codex is waiting and retrying automatically.";

function safeJsonParse(input: string): unknown {
  try {
    return JSON.parse(input);
  } catch {
    return null;
  }
}

// Native async questions are attached to assistant messages rather than tool calls.
// Keep them readable in history after their live input request has been resolved.
function getAsyncQuestionText(value: unknown): string {
  if (!Array.isArray(value)) return "";
  return value
    .flatMap((entry) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry))
        return [];
      const question = entry as Record<string, unknown>;
      if (typeof question.title !== "string" || !question.title.trim())
        return [];
      const options = Array.isArray(question.options)
        ? question.options.filter(
            (option): option is string =>
              typeof option === "string" && !!option.trim(),
          )
        : [];
      return [
        [question.title, ...options.map((option) => `- ${option}`)].join("\n"),
      ];
    })
    .join("\n\n");
}

function getUtf8ByteLength(value: string): number {
  if (typeof Buffer !== "undefined") {
    return Buffer.byteLength(value, "utf-8");
  }
  return new TextEncoder().encode(value).length;
}

function truncateToolResult(content: string): string {
  if (content.length <= TOOL_RESULT_MAX_LENGTH) {
    return content;
  }

  const omitted = content.length - TOOL_RESULT_MAX_LENGTH;
  return `${content.slice(0, TOOL_RESULT_MAX_LENGTH)}\n... [truncated ${omitted} chars]`;
}

function toToolInput(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value === "string") {
    const parsed = safeJsonParse(value);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return { raw: value };
  }
  if (value === undefined) {
    return {};
  }
  return { value };
}

function toToolOutputValue(value: unknown): unknown {
  if (typeof value === "string") {
    return truncateToolResult(value);
  }
  if (value === undefined || value === null) {
    return "";
  }

  return value;
}

function createChatMessage(
  role: "user" | "assistant",
  content: ContentBlock[],
  uuid: string,
  timestamp?: string,
  edit?: { editId: string; text: string },
  usage?: TokenUsage,
  modelMetadata?: ConversationModelMetadata,
): ConversationMessage {
  return {
    type: role,
    uuid,
    timestamp,
    message: {
      role,
      content,
      ...(role === "assistant" ? modelMetadata : {}),
      ...(usage ? { usage } : {}),
    },
    ...(edit
      ? {
          editable: true,
          editId: edit.editId,
          editText: edit.text,
        }
      : {}),
  };
}

function createReasoningMessage(
  type: "reasoning" | "agent_reasoning",
  text: string,
  uuid: string,
  timestamp?: string,
  usage?: TokenUsage,
  modelMetadata?: ConversationModelMetadata,
): ConversationMessage {
  return {
    type,
    uuid,
    timestamp,
    message: {
      role: "assistant",
      ...modelMetadata,
      content: [
        {
          type,
          text,
          ...(usage ? { token_usage: usage } : {}),
        },
      ],
    },
  };
}

function createTurnAbortedMessage(
  text: string,
  uuid: string,
  timestamp?: string,
  turnId?: string,
): ConversationMessage {
  return {
    type: "turn_aborted",
    uuid,
    turnId,
    timestamp,
    message: {
      role: "assistant",
      content: text,
    },
  };
}

function createSystemErrorMessage(
  title: string,
  text: string,
  uuid: string,
  timestamp?: string,
): ConversationMessage {
  return {
    type: "system_error",
    uuid,
    timestamp,
    summary: title,
    message: {
      role: "assistant",
      content: text,
    },
  };
}

function createTokenLimitNoticeMessage(
  uuid: string,
  timestamp?: string,
  rateLimitId?: string | null,
  repeatCount: number = 1,
): ConversationMessage {
  return {
    type: "token_limit_notice",
    uuid,
    timestamp,
    summary: TOKEN_LIMIT_NOTICE_TITLE,
    repeatCount,
    repeatCountMax: TOKEN_LIMIT_NOTICE_REPEAT_MAX,
    rateLimitId: rateLimitId ?? null,
    message: {
      role: "assistant",
      content: TOKEN_LIMIT_NOTICE_TEXT,
    },
  };
}

function createThreadGoalMessage(
  goal: CodexThreadGoal,
  uuid: string,
  timestamp?: string,
  turnId?: string,
): ConversationMessage {
  return {
    type: "thread_goal",
    uuid,
    timestamp,
    turnId,
    summary: goalStatusLabel(goal.status),
    threadGoal: goal,
    message: {
      role: "assistant",
      content: goal.objective,
    },
  };
}

function createToolMessage(
  toolUse: PendingToolUse,
  uuid: string,
  result?: { content: unknown; isError?: boolean; timestamp?: string },
): ConversationMessage {
  const content: ContentBlock[] = [
    {
      type: "tool_use",
      id: toolUse.callId,
      name: toolUse.name,
      input: toolUse.input,
      timestamp: toolUse.timestamp,
    },
  ];

  if (result) {
    content.push({
      type: "tool_result",
      tool_use_id: toolUse.callId,
      name: toolUse.name,
      content: result.content,
      is_error: result.isError,
      timestamp: result.timestamp,
    });
  }

  return {
    type: "assistant",
    uuid,
    timestamp: toolUse.timestamp ?? result?.timestamp,
    message: {
      role: "assistant",
      content,
    },
  };
}

function createToolResultOnlyMessage(
  callId: string,
  content: unknown,
  uuid: string,
  timestamp?: string,
  isError?: boolean,
  name?: string,
): ConversationMessage {
  return {
    type: "assistant",
    uuid,
    timestamp,
    message: {
      role: "assistant",
      content: [
        {
          type: "tool_result",
          tool_use_id: callId,
          name,
          content,
          is_error: isError,
          timestamp,
        },
      ],
    },
  };
}

function extractContentBlocksFromPayloadContent(
  content: unknown,
): ContentBlock[] {
  if (typeof content === "string") {
    return content.trim()
      ? [
          {
            type: "text",
            text: content,
          },
        ]
      : [];
  }

  if (!Array.isArray(content)) {
    return [];
  }

  const blocks: ContentBlock[] = [];
  const imageTagOnlyTextRegex = /^<\/?image\b[^>]*>$/i;

  for (const item of content) {
    if (!item || typeof item !== "object") {
      continue;
    }

    const block = item as {
      type?: unknown;
      text?: unknown;
      image_url?: unknown;
      imageUrl?: unknown;
      audio_url?: unknown;
      audioUrl?: unknown;
    };

    if (
      (block.type === "input_text" || block.type === "output_text") &&
      typeof block.text === "string" &&
      block.text.trim().length > 0
    ) {
      if (imageTagOnlyTextRegex.test(block.text.trim())) {
        continue;
      }
      blocks.push({
        type: "text",
        text: block.text,
      });
      continue;
    }

    if (block.type === "input_image") {
      const imageUrl =
        typeof block.image_url === "string"
          ? block.image_url
          : typeof block.imageUrl === "string"
            ? block.imageUrl
            : "";
      if (imageUrl.trim().length > 0) {
        blocks.push({
          type: "image",
          image_url: imageUrl,
        });
      }
    }

    if (block.type === "input_audio") {
      const audioUrl =
        typeof block.audio_url === "string"
          ? block.audio_url
          : typeof block.audioUrl === "string"
            ? block.audioUrl
            : "";
      if (audioUrl.trim().length > 0) {
        blocks.push({
          type: "audio",
          audio_url: audioUrl,
        });
      }
    }
  }

  return blocks;
}

function extractTextFromReasoningParts(value: unknown): string {
  if (typeof value === "string") {
    return value.trim();
  }

  if (Array.isArray(value)) {
    const parts = value
      .map((item) => extractTextFromReasoningParts(item))
      .filter(Boolean);
    return parts.join("\n\n").trim();
  }

  if (!value || typeof value !== "object") {
    return "";
  }

  const record = value as {
    text?: unknown;
    summary?: unknown;
    content?: unknown;
  };

  if (typeof record.text === "string") {
    return record.text.trim();
  }

  if (record.summary !== undefined) {
    const summaryText = extractTextFromReasoningParts(record.summary);
    if (summaryText) {
      return summaryText;
    }
  }

  if (record.content !== undefined) {
    return extractTextFromReasoningParts(record.content);
  }

  return "";
}

function extractReasoningText(payload: Record<string, unknown>): string {
  const summaryText = extractTextFromReasoningParts(payload.summary);
  if (summaryText) {
    return summaryText;
  }

  return extractTextFromReasoningParts(payload.content);
}

function normalizeReasoningText(text: string): string {
  const trimmed = text.trim();
  const unwrapped = trimmed.replace(/^\*\*(.*?)\*\*$/s, "$1");
  return unwrapped.replace(/\s+/g, " ").trim().toLowerCase();
}

function normalizeComparableText(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

function isDefaultTurnAbortedText(text: string): boolean {
  const normalized = normalizeComparableText(text);
  return TURN_ABORTED_DEFAULT_TEXT_VARIANTS.some(
    (variant) => normalizeComparableText(variant) === normalized,
  );
}

function extractTurnAbortedText(text: string): string | null {
  const normalized = text.replace(/\r\n/g, "\n");
  const match = normalized.match(TURN_ABORTED_TAG_REGEX);
  if (!match) {
    return null;
  }

  const content = match[1].trim();
  return content || TURN_ABORTED_DEFAULT_TEXT;
}

function getReasoningTextFromMessage(
  message: ConversationMessage,
): string | null {
  if (message.type !== "reasoning" && message.type !== "agent_reasoning") {
    return null;
  }

  const content = message.message?.content;
  if (!Array.isArray(content)) {
    return null;
  }

  const block = content.find(
    (item) => item.type === "reasoning" || item.type === "agent_reasoning",
  );

  return typeof block?.text === "string" ? block.text : null;
}

function getTurnAbortedTextFromMessage(
  message: ConversationMessage,
): string | null {
  if (message.type !== "turn_aborted") {
    return null;
  }

  const content = message.message?.content;
  if (typeof content === "string") {
    const trimmed = content.trim();
    return trimmed || null;
  }

  if (Array.isArray(content)) {
    const textBlock = content.find(
      (item) => item.type === "text" && typeof item.text === "string",
    );
    const text =
      typeof textBlock?.text === "string" ? textBlock.text.trim() : "";
    return text || null;
  }

  return null;
}

function getSystemErrorComparableText(
  message: ConversationMessage,
): string | null {
  if (message.type !== "system_error") {
    return null;
  }

  const title =
    typeof message.summary === "string" ? message.summary.trim() : "";
  const content = message.message?.content;
  const text =
    typeof content === "string"
      ? content.trim()
      : Array.isArray(content)
        ? content
            .filter(
              (item) => item.type === "text" && typeof item.text === "string",
            )
            .map((item) => item.text?.trim() ?? "")
            .filter(Boolean)
            .join("\n")
        : "";
  const combined = [title, text].filter(Boolean).join("\n").trim();
  return combined || null;
}

function getTokenLimitNoticeComparableKey(
  message: ConversationMessage,
): string | null {
  if (message.type !== "token_limit_notice") {
    return null;
  }

  const rateLimitId =
    typeof message.rateLimitId === "string" ? message.rateLimitId.trim() : "";
  return rateLimitId || "token-limit-notice";
}

function getMostRecentVisibleMessageIndex(
  messages: ConversationMessage[],
): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const candidate = messages[index];
    if (
      candidate.type === "task_started" ||
      candidate.type === "task_complete"
    ) {
      continue;
    }
    return index;
  }

  return -1;
}

function normalizeThreadGoalComparableKey(
  message: ConversationMessage,
): string | null {
  if (message.type !== "thread_goal" || !message.threadGoal) {
    return null;
  }
  const goal = message.threadGoal;
  return [
    goal.threadId,
    goal.objective.trim(),
    goal.status,
    goal.tokenBudget ?? "",
    goal.tokensUsed,
    goal.timeUsedSeconds,
  ].join("\u0000");
}

function pushConversationMessage(
  messages: ConversationMessage[],
  message: ConversationMessage,
): void {
  if (parserStates.get(messages)?.reconcilePersisted(message)) return;
  if (message.type === "reasoning" || message.type === "agent_reasoning") {
    const text = getReasoningTextFromMessage(message);
    const lastMessage = messages[messages.length - 1];
    const lastText = lastMessage
      ? getReasoningTextFromMessage(lastMessage)
      : null;

    if (
      text &&
      lastText &&
      normalizeReasoningText(text) === normalizeReasoningText(lastText)
    ) {
      return;
    }
  }

  if (message.type === "turn_aborted") {
    const text = getTurnAbortedTextFromMessage(message);
    const lastVisibleMessageIndex = getMostRecentVisibleMessageIndex(messages);
    const lastMessage =
      lastVisibleMessageIndex >= 0
        ? messages[lastVisibleMessageIndex]
        : undefined;
    const lastText = lastMessage
      ? getTurnAbortedTextFromMessage(lastMessage)
      : null;

    if (lastMessage?.type === "turn_aborted") {
      if (!text || !lastText) {
        return;
      }

      if (normalizeComparableText(text) === normalizeComparableText(lastText)) {
        return;
      }

      if (isDefaultTurnAbortedText(text)) {
        return;
      }

      if (isDefaultTurnAbortedText(lastText)) {
        messages[lastVisibleMessageIndex] = message;
        return;
      }

      return;
    }
  }

  if (message.type === "system_error") {
    const text = getSystemErrorComparableText(message);
    const lastMessage = messages[messages.length - 1];
    const lastText = lastMessage
      ? getSystemErrorComparableText(lastMessage)
      : null;

    if (
      text &&
      lastText &&
      normalizeComparableText(text) === normalizeComparableText(lastText)
    ) {
      return;
    }
  }

  if (message.type === "token_limit_notice") {
    const lastMessage = messages[messages.length - 1];
    const lastKey = lastMessage
      ? getTokenLimitNoticeComparableKey(lastMessage)
      : null;
    const nextKey = getTokenLimitNoticeComparableKey(message);

    if (
      lastMessage?.type === "token_limit_notice" &&
      nextKey &&
      lastKey === nextKey
    ) {
      messages[messages.length - 1] = {
        ...lastMessage,
        ...message,
        uuid: message.uuid ?? lastMessage.uuid,
        timestamp: message.timestamp ?? lastMessage.timestamp,
        repeatCount:
          (lastMessage.repeatCount ?? 1) + (message.repeatCount ?? 1),
        repeatCountMax: message.repeatCountMax ?? lastMessage.repeatCountMax,
        rateLimitId: message.rateLimitId ?? lastMessage.rateLimitId ?? null,
      };
      return;
    }
  }

  if (message.type === "thread_goal") {
    const lastMessage = messages[messages.length - 1];
    const lastKey = lastMessage
      ? normalizeThreadGoalComparableKey(lastMessage)
      : null;
    const nextKey = normalizeThreadGoalComparableKey(message);
    if (lastMessage?.type === "thread_goal" && nextKey && nextKey === lastKey) {
      messages[messages.length - 1] = {
        ...lastMessage,
        ...message,
        uuid: message.uuid ?? lastMessage.uuid,
        timestamp: message.timestamp ?? lastMessage.timestamp,
      };
      return;
    }
  }

  messages.push(message);
}

function asTrimmedString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function asFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function asNullableFiniteNumber(value: unknown): number | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  return asFiniteNumber(value);
}

function parseLastTokenUsage(value: unknown): TokenUsage | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }

  const record = value as Record<string, unknown>;
  const inputTokens = asFiniteNumber(record.input_tokens);
  const outputTokens = asFiniteNumber(record.output_tokens);
  if (inputTokens === null || outputTokens === null) {
    return undefined;
  }

  const totalTokens = asFiniteNumber(record.total_tokens);
  const reasoningOutputTokens = asFiniteNumber(record.reasoning_output_tokens);
  const cacheCreationInputTokens =
    asFiniteNumber(record.cache_creation_input_tokens) ??
    asFiniteNumber(record.cache_write_input_tokens);
  const cacheReadInputTokens =
    asFiniteNumber(record.cache_read_input_tokens) ??
    asFiniteNumber(record.cached_input_tokens);

  return {
    input_tokens: Math.max(0, Math.round(inputTokens)),
    output_tokens: Math.max(0, Math.round(outputTokens)),
    ...(totalTokens !== null
      ? { total_tokens: Math.max(0, Math.round(totalTokens)) }
      : {}),
    ...(reasoningOutputTokens !== null
      ? {
          reasoning_output_tokens: Math.max(
            0,
            Math.round(reasoningOutputTokens),
          ),
        }
      : {}),
    ...(cacheCreationInputTokens !== null
      ? {
          cache_creation_input_tokens: Math.max(
            0,
            Math.round(cacheCreationInputTokens),
          ),
        }
      : {}),
    ...(cacheReadInputTokens !== null
      ? {
          cache_read_input_tokens: Math.max(
            0,
            Math.round(cacheReadInputTokens),
          ),
        }
      : {}),
  };
}

function goalStatusLabel(status: CodexThreadGoal["status"]): string {
  if (status === "usageLimited") {
    return "Usage Limited";
  }
  if (status === "budgetLimited") {
    return "Budget Limited";
  }
  return status.slice(0, 1).toUpperCase() + status.slice(1);
}

function parseThreadGoalFromPayload(
  payload: Record<string, unknown>,
): CodexThreadGoal | null {
  const goalValue = payload.goal;
  if (!goalValue || typeof goalValue !== "object" || Array.isArray(goalValue)) {
    return null;
  }

  const goal = goalValue as Record<string, unknown>;
  const threadId = asTrimmedString(goal.threadId ?? goal.thread_id);
  const objective = asTrimmedString(goal.objective);
  const status = asTrimmedString(goal.status);
  const tokensUsed = asFiniteNumber(goal.tokensUsed ?? goal.tokens_used);
  const timeUsedSeconds = asFiniteNumber(
    goal.timeUsedSeconds ?? goal.time_used_seconds,
  );
  const createdAt = asFiniteNumber(goal.createdAt ?? goal.created_at);
  const updatedAt = asFiniteNumber(goal.updatedAt ?? goal.updated_at);
  if (
    !threadId ||
    !objective ||
    (status !== "active" &&
      status !== "paused" &&
      status !== "blocked" &&
      status !== "usageLimited" &&
      status !== "budgetLimited" &&
      status !== "complete") ||
    tokensUsed === null ||
    timeUsedSeconds === null ||
    createdAt === null ||
    updatedAt === null
  ) {
    return null;
  }

  const tokenBudget = asNullableFiniteNumber(
    goal.tokenBudget ?? goal.token_budget,
  );
  return {
    threadId,
    objective,
    status,
    ...(tokenBudget !== undefined ? { tokenBudget } : {}),
    tokensUsed,
    timeUsedSeconds,
    createdAt,
    updatedAt,
  };
}

function parseCollabAgentTool(value: unknown): CodexCollabAgentTool | null {
  const normalized = asTrimmedString(value)
    ?.replace(/[\s_-]/g, "")
    .toLowerCase();
  switch (normalized) {
    case "spawnagent":
      return "spawnAgent";
    case "sendinput":
    case "sendmessage":
      return "sendInput";
    case "resumeagent":
    case "followuptask":
      return "resumeAgent";
    case "wait":
    case "waitagent":
      return "wait";
    case "closeagent":
    case "interruptagent":
      return "closeAgent";
    default:
      return null;
  }
}

function parseCollabAgentToolCallStatus(
  value: unknown,
): CodexCollabAgentToolCallStatus | null {
  const normalized = asTrimmedString(value)
    ?.replace(/[\s_-]/g, "")
    .toLowerCase();
  switch (normalized) {
    case "inprogress":
      return "inProgress";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    default:
      return null;
  }
}

function parseSubAgentActivityKind(
  value: unknown,
): CodexSubAgentActivityKind | null {
  const normalized = asTrimmedString(value)?.toLowerCase();
  if (
    normalized === "started" ||
    normalized === "interacted" ||
    normalized === "interrupted"
  ) {
    return normalized;
  }
  return null;
}

function parseCollabAgentStatus(value: unknown): CodexCollabAgentStatus | null {
  const normalized = asTrimmedString(value)
    ?.replace(/[\s_-]/g, "")
    .toLowerCase();
  switch (normalized) {
    case "pendinginit":
      return "pendingInit";
    case "running":
      return "running";
    case "interrupted":
      return "interrupted";
    case "completed":
      return "completed";
    case "errored":
      return "errored";
    case "shutdown":
      return "shutdown";
    case "notfound":
      return "notFound";
    default:
      return null;
  }
}

function parseCollabAgentStates(
  value: unknown,
): Record<string, CodexCollabAgentState> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }

  const states: Record<string, CodexCollabAgentState> = {};
  for (const [threadId, rawState] of Object.entries(
    value as Record<string, unknown>,
  )) {
    if (!rawState || typeof rawState !== "object" || Array.isArray(rawState)) {
      continue;
    }
    const state = rawState as Record<string, unknown>;
    const status = parseCollabAgentStatus(state.status);
    if (!status) {
      continue;
    }
    states[threadId] = {
      status,
      message: typeof state.message === "string" ? state.message : null,
    };
  }
  return states;
}

function parsePersistedCollaborationItem(value: unknown): ContentBlock | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  const item = value as Record<string, unknown>;
  const itemType = asTrimmedString(item.type)
    ?.replace(/[\s_-]/g, "")
    .toLowerCase();
  const id = asTrimmedString(item.id);
  if (!id) {
    return null;
  }

  if (itemType === "subagentactivity") {
    const agentThreadId = asTrimmedString(
      item.agent_thread_id ?? item.agentThreadId,
    );
    const agentPath = asTrimmedString(item.agent_path ?? item.agentPath);
    const kind = parseSubAgentActivityKind(item.kind);
    if (!agentThreadId || !agentPath || !kind) {
      return null;
    }
    return {
      type: "subagent_activity",
      id,
      agentThreadId,
      agentPath,
      kind,
    };
  }

  if (itemType !== "collabagenttoolcall") {
    return null;
  }

  const tool = parseCollabAgentTool(item.tool);
  const status = parseCollabAgentToolCallStatus(item.status);
  const senderThreadId = asTrimmedString(
    item.sender_thread_id ?? item.senderThreadId,
  );
  if (!tool || !status || !senderThreadId) {
    return null;
  }

  const rawReceiverThreadIds =
    item.receiver_thread_ids ?? item.receiverThreadIds;
  const receiverThreadIds = Array.isArray(rawReceiverThreadIds)
    ? rawReceiverThreadIds
        .map((threadId) => asTrimmedString(threadId))
        .filter((threadId): threadId is string => threadId !== null)
    : [];
  const reasoningEffort = asTrimmedString(
    item.reasoning_effort ?? item.reasoningEffort,
  );

  return {
    type: "collab_agent_tool_call",
    id,
    tool,
    status,
    senderThreadId,
    receiverThreadIds,
    prompt: typeof item.prompt === "string" ? item.prompt : null,
    model: asTrimmedString(item.model),
    reasoningEffort,
    agentsStates: parseCollabAgentStates(
      item.agents_states ?? item.agentsStates,
    ),
  };
}

function createPersistedCollaborationMessage(
  block: ContentBlock,
  uuid: string,
  timestamp?: string,
  turnId?: string,
): ConversationMessage {
  return {
    type: "assistant",
    uuid,
    timestamp,
    turnId,
    message: {
      role: "assistant",
      content: [{ ...block, timestamp }],
    },
  };
}

function parseToolUseFromPayload(
  payload: Record<string, unknown>,
  timestamp: string | undefined,
  offset: number,
): PendingToolUse {
  const payloadType = typeof payload.type === "string" ? payload.type : "";

  let input: Record<string, unknown> = {};
  if (payloadType === "function_call") {
    input = toToolInput(payload.arguments);
  } else if (payloadType === "custom_tool_call") {
    input = toToolInput(payload.input);
  } else if (payloadType === "web_search_call") {
    input = toToolInput(payload.action);
  }

  const baseName =
    payloadType === "web_search_call"
      ? "web_search"
      : typeof payload.name === "string"
        ? payload.name
        : "unknown_tool";
  // Deck-hosted dynamic tools keep their namespace so the UI can render them
  // distinctly (e.g. "codex_deck.read_thread"); other namespaces are unchanged.
  const name =
    payloadType === "function_call" &&
    (payload.namespace === CODEX_DECK_TOOL_NAMESPACE ||
      payload.namespace === CODEX_TUI_MCP_NAMESPACE)
      ? qualifyCodexDeckToolName(baseName)
      : baseName;

  const callId =
    typeof payload.call_id === "string" && payload.call_id
      ? payload.call_id
      : `${name}-${offset}`;

  return {
    callId,
    name,
    input,
    timestamp,
    lineOffset: offset,
  };
}

function parseToolResultFromPayload(payload: Record<string, unknown>): {
  callId: string;
  content: unknown;
  isError?: boolean;
} {
  const callId =
    typeof payload.call_id === "string" && payload.call_id
      ? payload.call_id
      : `unknown-call-${Date.now()}`;

  const isError =
    typeof payload.is_error === "boolean"
      ? payload.is_error
      : typeof payload.error === "boolean"
        ? payload.error
        : undefined;

  return {
    callId,
    content: toToolOutputValue(payload.output),
    isError,
  };
}

function readAgentItemText(item: Record<string, unknown> | undefined): string {
  if (typeof item?.text === "string") return item.text;
  if (!Array.isArray(item?.content)) return "";
  return item.content
    .map((block) => (typeof block?.text === "string" ? block.text : ""))
    .join("");
}

function parseCodexConversation(
  lines: LineWithOffset[],
  knownToolNames?: Map<string, string>,
  state?: ConversationParserState,
): ConversationMessage[] {
  const messages = state?.messages ?? [];
  const pendingToolCalls =
    state?.pendingToolCalls ?? new Map<string, PendingToolUse>();
  const pendingToolMessageIndexes =
    state?.pendingToolMessageIndexes ?? new Map<string, number>();
  const toolNames =
    state?.toolNames ?? knownToolNames ?? new Map<string, string>();
  const editableMessagePairs = collectEditableMessagePairs(lines);
  let modelMetadata: ConversationModelMetadata = state?.modelMetadata ?? {};

  for (const { line, offset } of lines) {
    if (state) state.sourceOffset = offset;
    const parsed = safeJsonParse(line);
    if (!parsed || typeof parsed !== "object") {
      continue;
    }

    const record = parsed as {
      type?: unknown;
      timestamp?: unknown;
      payload?: unknown;
    };
    const timestamp =
      typeof record.timestamp === "string" ? record.timestamp : undefined;

    if (!record.payload || typeof record.payload !== "object") {
      continue;
    }

    const payload = record.payload as Record<string, unknown>;
    const payloadType = typeof payload.type === "string" ? payload.type : "";
    const normalizedPayloadType = payloadType
      .replace(/[\s_-]/g, "")
      .toLowerCase();
    if (state) {
      const turnId = asTrimmedString(payload.turn_id ?? payload.turnId);
      if (turnId) state.currentTurnId = turnId;
      state.sourceItemId =
        record.type === "response_item"
          ? (asTrimmedString(payload.id) ?? undefined)
          : undefined;
    }

    if (record.type === "turn_context") {
      modelMetadata = parseConversationModelMetadata(payload);
      if (state) state.modelMetadata = modelMetadata;
      continue;
    }

    const generatedImage = parseGeneratedImage(
      record.type === "event_msg" &&
        ["itemcompleted", "itemstarted"].includes(normalizedPayloadType)
        ? payload.item
        : payload,
    );
    if (generatedImage) {
      const imageMessage = createChatMessage(
        "assistant",
        [generatedImage],
        `${offset}:image-generation`,
        timestamp,
      );
      Object.assign(
        imageMessage,
        readConversationItemMetadata(
          payload,
          (payload.item ?? payload) as Record<string, unknown>,
        ),
      );
      imageMessage.itemId = generatedImage.id;
      imageMessage.streaming = isGeneratedImageRunning(generatedImage);
      pushConversationMessage(messages, imageMessage);
      continue;
    }

    if (record.type === "event_msg") {
      const mcpApp = parseMcpAppToolCall(payload);
      if (mcpApp) {
        const turnId = asTrimmedString(payload.turn_id ?? payload.turnId);
        pushConversationMessage(
          messages,
          createPersistedCollaborationMessage(
            { type: "mcp_app", id: mcpApp.callId, mcpApp },
            `${offset}:mcp-app:${messages.length}`,
            timestamp,
            turnId ?? undefined,
          ),
        );
        continue;
      }
      if (
        state &&
        (normalizedPayloadType === "itemstarted" ||
          normalizedPayloadType === "itemcompleted") &&
        payload.item &&
        typeof payload.item === "object"
      ) {
        const item = payload.item as Record<string, unknown>;
        const turnId = asTrimmedString(payload.turn_id ?? payload.turnId);
        const itemId = asTrimmedString(item.id);
        const type = String(item.type).replace(/_/g, "").toLowerCase();
        if (
          turnId &&
          itemId &&
          ["agentmessage", "reasoning", "plan"].includes(type)
        ) {
          const metadata = readConversationItemMetadata(payload, item);
          if (normalizedPayloadType === "itemstarted")
            state.noteItemStart(turnId, itemId, metadata);
          else if (Object.keys(metadata).length)
            state.completeStreamItem(turnId, itemId, item, metadata, {
              timestamp,
            });
        }
      }
      if (normalizedPayloadType === "itemcompleted") {
        const collaborationBlock = parsePersistedCollaborationItem(
          payload.item,
        );
        if (!collaborationBlock) {
          continue;
        }
        const turnId = asTrimmedString(payload.turn_id ?? payload.turnId);
        pushConversationMessage(
          messages,
          createPersistedCollaborationMessage(
            collaborationBlock,
            `${offset}:collaboration:${messages.length}`,
            timestamp,
            turnId ?? undefined,
          ),
        );
        continue;
      }

      if (payloadType === "thread_goal_updated") {
        const goal = parseThreadGoalFromPayload(payload);
        if (!goal) {
          continue;
        }
        const turnId = asTrimmedString(payload.turn_id ?? payload.turnId) ?? "";
        pushConversationMessage(
          messages,
          createThreadGoalMessage(
            goal,
            `${offset}:thread-goal:${messages.length}`,
            timestamp,
            turnId || undefined,
          ),
        );
        continue;
      }

      if (payloadType === "turn_aborted") {
        const reason =
          typeof payload.reason === "string" ? payload.reason.trim() : "";
        const turnId = asTrimmedString(payload.turn_id ?? payload.turnId) ?? "";
        const text =
          reason === "interrupted" || !reason
            ? TURN_ABORTED_DEFAULT_TEXT
            : `Turn aborted (${reason}). ${TURN_ABORTED_DEFAULT_TEXT}`;

        pushConversationMessage(
          messages,
          createTurnAbortedMessage(
            text,
            `${offset}:turn-aborted-event:${messages.length}`,
            timestamp,
            turnId || undefined,
          ),
        );
        continue;
      }

      if (payloadType === "error") {
        const text =
          typeof payload.message === "string" ? payload.message.trim() : "";
        if (!text) {
          continue;
        }

        pushConversationMessage(
          messages,
          createSystemErrorMessage(
            "Error",
            text,
            `${offset}:system-error:${messages.length}`,
            timestamp,
          ),
        );
        continue;
      }

      if (
        payloadType === "token_count" &&
        payload.info &&
        typeof payload.info === "object"
      ) {
        const info = payload.info as Record<string, unknown>;
        const usage = parseLastTokenUsage(info.last_token_usage);
        const contextWindow = asFiniteNumber(info.model_context_window);
        if (usage && contextWindow != null && contextWindow > 0) {
          usage.model_context_window = Math.round(contextWindow);
        }
        if (usage) {
          if (state) state.attachTokenUsage(usage);
          else attachTokenUsageToModelOutputs(messages, usage);
        }
        continue;
      }

      if (
        payloadType === "token_count" &&
        payload.info == null &&
        payload.rate_limits &&
        typeof payload.rate_limits === "object"
      ) {
        const rateLimitId =
          typeof (payload.rate_limits as Record<string, unknown>).limit_id ===
          "string"
            ? (
                (payload.rate_limits as Record<string, unknown>)
                  .limit_id as string
              ).trim()
            : null;

        pushConversationMessage(
          messages,
          createTokenLimitNoticeMessage(
            `${offset}:token-limit-notice:${messages.length}`,
            timestamp,
            rateLimitId,
          ),
        );
        continue;
      }

      if (
        payloadType === "context_compacted" ||
        payloadType === "contextCompacted"
      ) {
        pushConversationMessage(
          messages,
          createChatMessage(
            "assistant",
            [
              {
                type: "text",
                text: "Context compacted",
              },
            ],
            `${offset}:context-compacted:${messages.length}`,
            timestamp,
          ),
        );
        continue;
      }

      if (payloadType === "task_started") {
        const turnId = asTrimmedString(payload.turn_id ?? payload.turnId) ?? "";
        pushConversationMessage(messages, {
          type: "task_started",
          uuid: `${offset}:task-started:${messages.length}`,
          turnId: turnId || undefined,
          timestamp,
        });
        continue;
      }

      if (payloadType === "task_complete") {
        const turnId = asTrimmedString(payload.turn_id ?? payload.turnId) ?? "";
        pushConversationMessage(messages, {
          type: "task_complete",
          uuid: `${offset}:task-complete:${messages.length}`,
          turnId: turnId || undefined,
          timestamp,
        });
        continue;
      }

      if (payloadType !== "agent_reasoning") {
        continue;
      }

      const text = typeof payload.text === "string" ? payload.text.trim() : "";
      if (!text) {
        continue;
      }

      pushConversationMessage(
        messages,
        createReasoningMessage(
          "agent_reasoning",
          text,
          `${offset}:agent-reasoning:${messages.length}`,
          timestamp,
          undefined,
          modelMetadata,
        ),
      );
      continue;
    }

    if (record.type !== "response_item") {
      continue;
    }

    if (payloadType === "message") {
      const role = payload.role;
      if (role !== "user" && role !== "assistant") {
        continue;
      }

      const content = extractContentBlocksFromPayloadContent(payload.content);
      const questionText =
        role === "assistant" ? getAsyncQuestionText(payload.questions) : "";
      if (questionText) content.push({ type: "text", text: questionText });
      if (content.length === 0) {
        continue;
      }

      const text = content
        .filter(
          (block) => block.type === "text" && typeof block.text === "string",
        )
        .map((block) => block.text ?? "")
        .join("\n\n")
        .trim();
      if (role === "user" && text === SIDE_CONVERSATION_BOUNDARY_PROMPT) {
        continue;
      }
      const turnAbortedText =
        role === "user" ? extractTurnAbortedText(text) : null;
      if (turnAbortedText) {
        pushConversationMessage(
          messages,
          createTurnAbortedMessage(
            turnAbortedText,
            `${offset}:turn-aborted-message:${messages.length}`,
            timestamp,
          ),
        );
        continue;
      }

      const editableRecord = getEditableResponseItem(
        record as Record<string, unknown>,
        offset,
      );
      const message = createChatMessage(
        role,
        content,
        `${offset}:message:${messages.length}`,
        timestamp,
        editableRecord && editableMessagePairs.has(offset)
          ? { editId: editableRecord.editId, text: editableRecord.text }
          : undefined,
        parseLastTokenUsage(payload.last_token_usage ?? payload.usage),
        { ...modelMetadata, ...parseConversationModelMetadata(payload) },
      );
      if (role === "assistant") {
        const phase = payload.phase;
        if (
          message.message &&
          (phase === "commentary" || phase === "final_answer")
        )
          message.message.phase = phase;
        message.itemId = state?.matchCompletedAssistantToRaw(
          state.currentTurnId,
          state.sourceItemId,
          text,
        );
      }
      pushConversationMessage(
        messages,
        withConversationItemMetadata(
          message,
          readConversationItemMetadata(payload),
        ),
      );
      continue;
    }

    if (payloadType === "reasoning") {
      let text = extractReasoningText(payload);
      if (!text) {
        const hasEncryptedContent =
          typeof payload.encrypted_content === "string" &&
          payload.encrypted_content.trim().length > 0;
        if (!hasEncryptedContent) {
          continue;
        }
        text = "Encrypted reasoning captured in the session log";
      }

      pushConversationMessage(
        messages,
        createReasoningMessage(
          "reasoning",
          text,
          `${offset}:reasoning:${messages.length}`,
          timestamp,
          parseLastTokenUsage(payload.last_token_usage),
          { ...modelMetadata, ...parseConversationModelMetadata(payload) },
        ),
      );
      continue;
    }

    if (
      payloadType === "function_call" ||
      payloadType === "custom_tool_call" ||
      payloadType === "web_search_call"
    ) {
      const toolUse = parseToolUseFromPayload(payload, timestamp, offset);
      pendingToolCalls.set(toolUse.callId, toolUse);
      toolNames.set(toolUse.callId, toolUse.name);
      pushConversationMessage(
        messages,
        createToolMessage(toolUse, `${offset}:tool:${messages.length}`),
      );
      pendingToolMessageIndexes.set(toolUse.callId, messages.length - 1);

      if (payloadType === "web_search_call" && payload.status !== undefined) {
        const messageIndex = pendingToolMessageIndexes.get(toolUse.callId);
        const messageUuid =
          typeof messageIndex === "number" &&
          messageIndex >= 0 &&
          messageIndex < messages.length
            ? (messages[messageIndex]?.uuid ??
              `${offset}:tool:${messages.length}`)
            : `${offset}:tool:${messages.length}`;
        const completedMessage = createToolMessage(toolUse, messageUuid, {
          content: toToolOutputValue(payload.status),
        });
        if (
          typeof messageIndex === "number" &&
          messageIndex >= 0 &&
          messageIndex < messages.length
        ) {
          messages[messageIndex] = completedMessage;
        } else {
          pushConversationMessage(messages, completedMessage);
        }
        pendingToolCalls.delete(toolUse.callId);
        pendingToolMessageIndexes.delete(toolUse.callId);
      }
      continue;
    }

    if (
      payloadType === "function_call_output" ||
      payloadType === "custom_tool_call_output"
    ) {
      const result = parseToolResultFromPayload(payload);
      const pairedToolUse = pendingToolCalls.get(result.callId);
      const toolName = pairedToolUse?.name ?? toolNames.get(result.callId);

      if (pairedToolUse) {
        const messageIndex = pendingToolMessageIndexes.get(result.callId);
        const messageUuid =
          typeof messageIndex === "number" &&
          messageIndex >= 0 &&
          messageIndex < messages.length
            ? (messages[messageIndex]?.uuid ??
              `${offset}:tool-pair:${messages.length}`)
            : `${offset}:tool-pair:${messages.length}`;
        const completedMessage = createToolMessage(pairedToolUse, messageUuid, {
          content: result.content,
          isError: result.isError,
          timestamp,
        });
        if (
          typeof messageIndex === "number" &&
          messageIndex >= 0 &&
          messageIndex < messages.length
        ) {
          messages[messageIndex] = completedMessage;
        } else {
          pushConversationMessage(messages, completedMessage);
        }
        pendingToolCalls.delete(result.callId);
        pendingToolMessageIndexes.delete(result.callId);
      } else {
        pushConversationMessage(
          messages,
          createToolResultOnlyMessage(
            result.callId,
            result.content,
            `${offset}:tool-result:${messages.length}`,
            timestamp,
            result.isError,
            toolName,
          ),
        );
      }
      continue;
    }
  }

  return messages;
}

function collectCompleteConversationLines(
  text: string,
  startOffset: number,
): { lines: LineWithOffset[]; consumedBytes: number } {
  const lines: LineWithOffset[] = [];
  let consumedBytes = 0;
  let currentOffset = startOffset;
  let cursor = 0;

  while (cursor < text.length) {
    const newlineIndex = text.indexOf("\n", cursor);
    const hasNewline = newlineIndex !== -1;
    const lineEnd = hasNewline ? newlineIndex : text.length;
    const line = text.slice(cursor, lineEnd);
    const lineBytes = getUtf8ByteLength(line) + (hasNewline ? 1 : 0);

    if (line.trim()) {
      const parsed = safeJsonParse(line);
      if (parsed === null) {
        if (!hasNewline) {
          // Incomplete tail line still being written; retry on the next read.
          break;
        }
        // A newline-terminated line that fails to parse is permanently
        // malformed; skip it so the stream offset can advance past it.
        consumedBytes += lineBytes;
        currentOffset += lineBytes;
        cursor = newlineIndex + 1;
        continue;
      }

      lines.push({
        line,
        offset: currentOffset,
      });
    }

    consumedBytes += lineBytes;
    currentOffset += lineBytes;

    if (!hasNewline) {
      break;
    }

    cursor = newlineIndex + 1;
  }

  return {
    lines,
    consumedBytes,
  };
}

export function parseConversationTextChunk(
  text: string,
  startOffset: number = 0,
  knownToolNames?: Map<string, string>,
  state?: ConversationParserState,
): ConversationTextParseResult {
  const { lines, consumedBytes } = collectCompleteConversationLines(
    text,
    startOffset,
  );
  const toolNames =
    state?.toolNames ?? knownToolNames ?? new Map<string, string>();
  state?.changedIndexes.clear();
  const messages = parseCodexConversation(lines, toolNames, state);
  if (state) {
    // Pair edit records across appended chunks, indexed by role and exact text.
    for (const entry of lines) {
      const record = safeJsonParse(entry.line) as Record<string, unknown>;
      const editable =
        getEditableResponseItem(record, entry.offset) ??
        getEditableEventRecord(record, entry.offset);
      if (!editable) continue;
      const key = JSON.stringify([editable.role, editable.text]);
      const candidates = state.pendingEditableLines.get(key) ?? [];
      candidates.push(entry);
      const pairs = collectEditableMessagePairs(candidates);
      const matched = new Set<number>();
      for (const [responseOffset, eventOffset] of pairs) {
        matched.add(responseOffset);
        matched.add(eventOffset);
        const index = state.responseMessageIndexes.get(responseOffset);
        if (
          index === undefined ||
          getAnswerRestriction(state.messages[index].moderation)
        )
          continue;
        const response = candidates.find(
          (line) => line.offset === responseOffset,
        )!;
        const metadata = getEditableResponseItem(
          JSON.parse(response.line),
          responseOffset,
        )!;
        state.sourceOffset = Math.max(responseOffset, eventOffset);
        state.messages[index] = {
          ...state.messages[index],
          editable: true,
          editId: metadata.editId,
          editText: metadata.text,
        };
        state.responseMessageIndexes.delete(responseOffset);
      }
      const remaining = candidates.filter((line) => !matched.has(line.offset));
      if (remaining.length) state.pendingEditableLines.set(key, remaining);
      else state.pendingEditableLines.delete(key);
    }
  }

  return {
    messages: state
      ? [...state.changedIndexes]
          .sort((a, b) => a - b)
          .map((index) => messages[index])
      : messages,
    consumedBytes,
    toolNames,
  };
}
