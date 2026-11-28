import type { ContentBlock, ConversationMessage } from "@codex-deck/api";
import { getAnswerRestriction } from "../api/conversation-item-metadata";
import { getSearchableToolUseText } from "./message-block-utils";
import { foldConversationSearchText } from "./conversation-search";
import { sanitizeText } from "./utils";

export interface ConversationSearchEntryInput {
  entryKey: string;
  page: number;
  messageNumber: number;
  message: ConversationMessage;
}

/**
 * One searchable part of a message, in display order: the message's primary
 * text first, then its auxiliary blocks (reasoning, tools) by block index.
 * The rendered DOM of a unit is found through `data-search-entry`,
 * `data-search-message` and `data-search-block-index`.
 */
export interface ConversationSearchUnit {
  key: string;
  entryKey: string;
  page: number;
  messageNumber: number;
  /** `null` for the primary text, otherwise the content block index. */
  blockIndex: number | null;
  /** Non-text block indexes rendered inside the primary unit's root. */
  excludedBlockIndexes: readonly number[];
  /** Approximate rendered text, used until the unit is rendered. */
  text: string;
  foldedText: string;
}

export function getConversationSearchUnitKey(
  entryKey: string,
  blockIndex: number | null,
): string {
  return blockIndex === null
    ? `${entryKey}\u0000primary`
    : `${entryKey}\u0000block:${blockIndex}`;
}

/**
 * Approximates the text a reader sees for Markdown: link targets, emphasis
 * markers, code fences and heading markers are not rendered.
 */
export function getMarkdownSearchText(markdown: string): string {
  return markdown
    .replace(/^[ \t]*(?:```|~~~).*$/gm, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, "")
    .replace(/^[ \t]{0,3}>[ \t]?/gm, "")
    .replace(/\*\*|__|~~|`/g, "");
}

function formatReasoningSearchText(text: string): string {
  return sanitizeText(text)
    .trim()
    .replace(/^\*\*(.*?)\*\*$/s, "$1")
    .trim();
}

function stringifySearchableContent(value: unknown): string {
  if (typeof value === "string") {
    return sanitizeText(value).trim();
  }

  if (
    value !== undefined &&
    (typeof value === "object" ||
      typeof value === "number" ||
      typeof value === "boolean")
  ) {
    try {
      return sanitizeText(JSON.stringify(value, null, 2) ?? "").trim();
    } catch {
      return sanitizeText(String(value)).trim();
    }
  }

  return "";
}

function getAuxiliaryBlockText(block: ContentBlock): string | null {
  switch (block.type) {
    case "thinking":
      return sanitizeText(block.thinking ?? "");
    case "reasoning":
    case "agent_reasoning":
      return getMarkdownSearchText(formatReasoningSearchText(block.text ?? ""));
    case "tool_use":
      return getSearchableToolUseText(block);
    case "tool_result":
      return stringifySearchableContent(block.content);
    default:
      return null;
  }
}

interface MessageSearchPart {
  blockIndex: number | null;
  excludedBlockIndexes: readonly number[];
  text: string;
  foldedText: string;
  /** A successful tool result that a user-input answer may replace. */
  answerToolUseId: string | null;
}

function createPart(
  blockIndex: number | null,
  text: string,
  excludedBlockIndexes: readonly number[] = [],
  answerToolUseId: string | null = null,
): MessageSearchPart {
  return {
    blockIndex,
    excludedBlockIndexes,
    text,
    foldedText: foldConversationSearchText(text),
    answerToolUseId,
  };
}

// Messages are immutable, so their searchable text is computed once even
// while a long conversation keeps streaming.
const messagePartsCache = new WeakMap<
  ConversationMessage,
  MessageSearchPart[]
>();

function getMessageSearchParts(
  message: ConversationMessage,
): MessageSearchPart[] {
  const cached = messagePartsCache.get(message);
  if (cached) {
    return cached;
  }

  const parts: MessageSearchPart[] = [];
  const content = message.message?.content;
  if (getAnswerRestriction(message.moderation)) {
    // MessageBlock shows only the restriction notice.
  } else if (typeof content === "string") {
    parts.push(createPart(null, getMarkdownSearchText(sanitizeText(content))));
  } else if (Array.isArray(content)) {
    const primaryText: string[] = [];
    const auxiliaryParts: MessageSearchPart[] = [];
    const nonTextBlockIndexes: number[] = [];
    content.forEach((block, blockIndex) => {
      if (block.type === "text") {
        const text = getMarkdownSearchText(sanitizeText(block.text ?? ""));
        if (text.length > 0) {
          primaryText.push(text);
        }
        return;
      }

      // Other blocks render in their own `data-search-block-index` root and
      // never count toward the primary text.
      nonTextBlockIndexes.push(blockIndex);
      const text = getAuxiliaryBlockText(block);
      if (text !== null) {
        auxiliaryParts.push(
          createPart(
            blockIndex,
            text,
            [],
            block.type === "tool_result" &&
              block.tool_use_id &&
              block.is_error !== true
              ? block.tool_use_id
              : null,
          ),
        );
      }
    });

    // MessageBlock renders primary text above the auxiliary blocks.
    parts.push(
      createPart(null, primaryText.join("\n"), nonTextBlockIndexes),
      ...auxiliaryParts,
    );
  }

  messagePartsCache.set(message, parts);
  return parts;
}

/** Builds the searchable units of the visible conversation, in DOM order. */
export function buildConversationSearchUnits(
  entries: readonly ConversationSearchEntryInput[],
  options: { suppressedResultIds?: ReadonlySet<string> } = {},
): ConversationSearchUnit[] {
  const suppressedResultIds = options.suppressedResultIds ?? new Set<string>();
  const units: ConversationSearchUnit[] = [];

  for (const entry of entries) {
    for (const part of getMessageSearchParts(entry.message)) {
      // Answered user-input questions render as a form, not as this result.
      if (
        part.answerToolUseId !== null &&
        suppressedResultIds.has(part.answerToolUseId)
      ) {
        continue;
      }
      units.push({
        key: getConversationSearchUnitKey(entry.entryKey, part.blockIndex),
        entryKey: entry.entryKey,
        page: entry.page,
        messageNumber: entry.messageNumber,
        blockIndex: part.blockIndex,
        excludedBlockIndexes: part.excludedBlockIndexes,
        text: part.text,
        foldedText: part.foldedText,
      });
    }
  }

  return units;
}
