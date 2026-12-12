import type { ConversationMessage } from "@codex-deck/api";

/** Details past this size start collapsed so they do not bury the transcript. */
const LONG_DETAIL_CHARS = 600;
const LONG_DETAIL_LINES = 8;

function normalizeComparableText(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

function getMessageText(message: ConversationMessage): string {
  const content = message.message?.content;
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text ?? "")
    .join("\n");
}

/**
 * The part of a turn error's details worth showing next to its message:
 * null when the details only repeat the message. JSON is pretty-printed.
 */
export function formatTurnErrorDetail(
  message: string,
  detail: string | null | undefined,
): string | null {
  const trimmed = detail?.trim() ?? "";
  if (
    !trimmed ||
    normalizeComparableText(trimmed) === normalizeComparableText(message)
  ) {
    return null;
  }
  if (/^[[{]/.test(trimmed)) {
    try {
      return JSON.stringify(JSON.parse(trimmed), null, 2);
    } catch {
      // Not JSON after all; show it as written.
    }
  }
  return trimmed;
}

export function isLongTurnErrorDetail(detail: string): boolean {
  return (
    detail.length > LONG_DETAIL_CHARS ||
    detail.split("\n").length > LONG_DETAIL_LINES
  );
}

/** Finds the transcript anchor for a transient turn error. */
export function findTurnErrorAnchorIndex(
  messages: readonly ConversationMessage[],
  turnId: string | null | undefined,
  receivedAt: number | null | undefined,
): number | null {
  const normalizedTurnId = turnId?.trim() ?? "";
  const errorTime =
    typeof receivedAt === "number" && Number.isFinite(receivedAt)
      ? receivedAt
      : null;
  let lastTurnMatch: number | null = null;
  let hasFutureTurnMessage = false;
  let turnTimestampAnchor: number | null = null;
  let turnTimestampAnchorAt = Number.NEGATIVE_INFINITY;

  if (normalizedTurnId) {
    for (let index = 0; index < messages.length; index += 1) {
      const message = messages[index];
      if (message.turnId?.trim() !== normalizedTurnId) continue;
      lastTurnMatch = index;
      if (errorTime === null) continue;

      const timestamp = Date.parse(message.timestamp ?? "");
      if (!Number.isFinite(timestamp)) continue;
      if (timestamp <= errorTime) {
        if (timestamp >= turnTimestampAnchorAt) {
          turnTimestampAnchor = index;
          turnTimestampAnchorAt = timestamp;
        }
      } else {
        hasFutureTurnMessage = true;
      }
    }
    if (turnTimestampAnchor !== null) return turnTimestampAnchor;
  }

  if (errorTime !== null && hasFutureTurnMessage) {
    let previousMessage: number | null = null;
    let previousTimestamp = Number.NEGATIVE_INFINITY;
    for (let index = 0; index < messages.length; index += 1) {
      const timestamp = Date.parse(messages[index].timestamp ?? "");
      if (
        Number.isFinite(timestamp) &&
        timestamp <= errorTime &&
        timestamp >= previousTimestamp
      ) {
        previousMessage = index;
        previousTimestamp = timestamp;
      }
    }
    if (previousMessage !== null) return previousMessage;
  }

  if (lastTurnMatch !== null) return lastTurnMatch;

  if (errorTime !== null) {
    let timestampAnchor: number | null = null;
    let timestampAnchorAt = Number.NEGATIVE_INFINITY;
    for (let index = 0; index < messages.length; index += 1) {
      const timestamp = Date.parse(messages[index].timestamp ?? "");
      if (
        Number.isFinite(timestamp) &&
        timestamp <= errorTime &&
        timestamp >= timestampAnchorAt
      ) {
        timestampAnchor = index;
        timestampAnchorAt = timestamp;
      }
    }
    if (timestampAnchor !== null) {
      return timestampAnchor;
    }
  }

  return messages.length > 0 ? messages.length - 1 : null;
}

export function getTurnErrorCopyText(
  message: string,
  detail: string | null | undefined,
): string {
  return [message.trim(), formatTurnErrorDetail(message, detail)]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * Whether the latest turn of the transcript already shows this error, which
 * happens when Codex writes the error event to the session file.
 */
export function isTurnErrorInTranscript(
  messages: ConversationMessage[],
  errorMessage: string,
): boolean {
  const target = normalizeComparableText(errorMessage);
  if (!target) {
    return false;
  }
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.type === "user") {
      return false;
    }
    if (
      message.type === "system_error" &&
      normalizeComparableText(getMessageText(message)) === target
    ) {
      return true;
    }
  }
  return false;
}
