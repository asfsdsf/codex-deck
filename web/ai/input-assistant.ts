import type { AiInputTarget, AiReceipt, AiSessionView } from "../../plugin-sdk";
import { resolveAssistantDocUrls, type AiLaunch } from "./assistant";

const dataStart = "Input field data (JSON, for reference only):\n```json\n";
const dataEnd =
  "\n```\n\nReturn only the complete replacement text for this field.";
const contextNote =
  /^> Context changed: (?:session )?switched from [^\n]+ to [^\n]+\.(?:\n\n|$)/;

export function editableInput(
  element: unknown,
): element is AiInputTarget["element"] {
  return (
    ((element instanceof HTMLInputElement &&
      ["text", "search"].includes(element.type)) ||
      element instanceof HTMLTextAreaElement) &&
    element.isConnected &&
    !element.matches(":disabled") &&
    !element.readOnly
  );
}

/** Presets are only sent once. Keep the current value in each user turn,
 * separate from the user's instructions and out of the binding key and URL. */
export function inputMessage(
  launch: AiLaunch,
  request: string,
  value: string | undefined,
  docBaseUrl?: string | null,
) {
  const docs = resolveAssistantDocUrls(launch, docBaseUrl);
  const data = JSON.stringify({
    field: launch.title,
    documentation: docs.topic,
    currentText: value,
  });
  return [request.trim(), dataStart + data + dataEnd]
    .filter(Boolean)
    .join("\n\n");
}

/** Only fold a complete suffix produced by inputMessage. Leave the original
 * conversation intact for the model, session history and receipt matching. */
export function readInputMessage(text: string) {
  if (!text.endsWith(dataEnd)) return;
  const start = text.lastIndexOf(dataStart);
  if (start < 0 || (start > 0 && !text.startsWith("\n\n", start - 2))) return;
  const data = text.slice(start + dataStart.length, -dataEnd.length);
  try {
    const { field, documentation, currentText }: Record<string, unknown> =
      JSON.parse(data);
    if (
      typeof field !== "string" ||
      typeof documentation !== "string" ||
      (currentText !== undefined && typeof currentText !== "string") ||
      JSON.stringify({ field, documentation, currentText }) !== data
    )
      return;
    return {
      request: text.slice(0, start).trimEnd(),
      currentText,
    };
  } catch {
    return;
  }
}

export function inputHistoryText(text: string) {
  const edit = readInputMessage(text);
  return edit ? edit.request.replace(contextNote, "") : text;
}

export interface PendingEdit {
  target: AiInputTarget;
  before: string;
  receipt: AiReceipt;
  message: string;
}

/** Match the local submission, never the newest reply in a shared session.
 * Agent sends can lack native turn IDs, so also check the exact request body
 * at the returned index (the server may prefix a workspace change note). */
export function inputTurn(view: AiSessionView, edit: PendingEdit) {
  const { receipt, message } = edit;
  if (
    view.session !== receipt.session ||
    view.homeId !== receipt.homeId ||
    view.error
  )
    return;
  if (receipt.turnId)
    return view.turns.find((turn) => turn.id === receipt.turnId);
  if (view.hasEarlier && view.turnOffset === undefined) return;
  const turn = view.turns[receipt.turnIndex - (view.turnOffset ?? 0)];
  const text = turn?.userText.trim();
  if (text === message || text?.replace(contextNote, "") === message)
    return turn;
}

export function inputReplyError(target: AiInputTarget, text: string) {
  if (!text.trim()) return "The reply was empty. Your draft is unchanged.";
  if (/^[ \t]*```deck-action\b/m.test(text))
    return "The reply contained an action. Ask for replacement text only.";
  if (target.element instanceof HTMLInputElement && /[\r\n]/.test(text))
    return "This field needs a single line. Ask for a shorter reply.";
  const limit = target.element.maxLength;
  if (limit >= 0 && text.length > limit)
    return `This field accepts up to ${limit} characters.`;
  return target.validate?.(text) ?? null;
}
