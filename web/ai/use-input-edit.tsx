import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { AiInputTarget, AiReceipt, AiSessionView } from "../../plugin-sdk";
import { messageOf, type AiLaunch } from "./assistant";
import type { AssistantStore } from "./assistant-store";
import {
  editableInput,
  inputMessage,
  inputReplyError,
  inputTurn,
  type PendingEdit,
} from "./input-assistant";

interface EditResult {
  message: string;
  undo?: { before: string; after: string };
  appliedBy?: AiLaunch;
}

/** The field and its assistant can update independently. Only observe the
 * text while the user is previewing what will be shared. */
export function InputPreview({ element }: Pick<AiInputTarget, "element">) {
  const value = useSyncExternalStore(
    (notify) => {
      element.addEventListener("input", notify);
      return () => element.removeEventListener("input", notify);
    },
    () => (editableInput(element) ? element.value : null),
  );
  return value === null ? "(unavailable)" : value || "(empty)";
}

/** Pending edits live only in the sending window and destination. Loading
 * history (including re-opening the same field) never initiates a write. */
export function useInputEdit(
  assistant: AssistantStore,
  launch: AiLaunch,
  view: AiSessionView | null | undefined,
  includeText: boolean,
  docBaseUrl?: string | null,
) {
  const target = launch.input;
  const undoKey = target && (launch.trigger ?? target.element);
  const pending = useRef<(PendingEdit & { source: AiLaunch }) | null>(null);
  const [result, setResult] = useState<EditResult | null>(null);
  useEffect(() => {
    pending.current = null;
    const undo = undoKey && assistant.inputUndo.get(undoKey);
    if (
      undo &&
      undo.element === target?.element &&
      undo.element.value === undo.after
    ) {
      setResult({ message: "Draft updated", undo });
    } else {
      if (undoKey) assistant.inputUndo.delete(undoKey);
      setResult(null);
    }
  }, [assistant, target, undoKey]);

  const prepare = (request: string) => {
    if (!target) return { text: request };
    const source = assistant.getSnapshot();
    if (source?.input !== target || !editableInput(target.element))
      throw new Error("The original field is no longer editable.");
    const before = target.element.value;
    const text = inputMessage(
      launch,
      request,
      includeText ? before : undefined,
      docBaseUrl,
    );
    return {
      text,
      onAccepted(receipt: AiReceipt) {
        if (assistant.getSnapshot() !== source) return;
        if (undoKey) assistant.inputUndo.delete(undoKey);
        pending.current = { source, target, before, receipt, message: text };
        setResult(null);
      },
    };
  };

  useEffect(() => {
    const edit = pending.current;
    if (!edit || !target || edit.target !== target) return;
    if (
      !view ||
      edit.receipt.session !== view.session ||
      edit.receipt.homeId !== view.homeId
    ) {
      pending.current = null;
      return;
    }
    if (view.running || view.waiting || view.error) return;
    const turn = inputTurn(view, edit);
    if (!turn || turn.status === "inProgress") return;
    pending.current = null;
    if (
      assistant.getSnapshot() !== edit.source ||
      turn.status !== "completed" ||
      turn.error
    )
      return;
    // Textarea.value normalizes newlines. Keep the undo comparison identical.
    const after = turn.assistantText.trim().replace(/\r\n?/g, "\n");
    try {
      if (
        !editableInput(target.element) ||
        target.element.value !== edit.before
      ) {
        setResult({ message: "The draft changed. Your edits were kept." });
        return;
      }
      const error = inputReplyError(target, after);
      if (error || edit.before === after) {
        setResult({ message: error ?? "No changes to the draft." });
        return;
      }
      target.replace(after);
      setResult({
        message: "Draft updated",
        undo: { before: edit.before, after },
        appliedBy: edit.source,
      });
    } catch (error) {
      setResult({ message: messageOf(error) });
    }
  }, [assistant, target, view]);

  // Controlled inputs receive the new value during React's commit. Close
  // only the sending window, after the field actually contains the reply.
  useLayoutEffect(() => {
    if (
      !target ||
      !undoKey ||
      !result?.appliedBy ||
      !result.undo ||
      assistant.getSnapshot() !== result.appliedBy
    )
      return;
    const { element } = target;
    if (!editableInput(element) || element.value !== result.undo.after) {
      setResult({ message: "The field did not accept the reply." });
      return;
    }
    // Focus restoration uses preventScroll. Reveal the caret inside the
    // field even if the replacement extends beyond its visible area.
    const end = element.value.length;
    element.setSelectionRange(end, end);
    if (element instanceof HTMLTextAreaElement) {
      element.scrollTop = element.scrollHeight;
    } else if (element.scrollWidth > element.clientWidth) {
      element.scrollLeft =
        getComputedStyle(element).direction === "rtl"
          ? -element.scrollWidth
          : element.scrollWidth;
    }
    assistant.inputUndo.set(undoKey, { element, ...result.undo });
    assistant.set(null);
  }, [assistant, target, undoKey, result]);

  function undo() {
    if (!target || !result?.undo || assistant.getSnapshot()?.input !== target)
      return;
    if (undoKey) assistant.inputUndo.delete(undoKey);
    if (
      !editableInput(target.element) ||
      target.element.value !== result.undo.after
    ) {
      setResult({ message: "The draft changed. Your edits were kept." });
      return;
    }
    try {
      target.replace(result.undo.before);
      setResult({ message: "Original draft restored." });
    } catch (error) {
      setResult({ message: messageOf(error) });
    }
  }

  return {
    prepare,
    status: result && (
      <span role="status">
        {result.message}
        {result.undo && (
          <button type="button" onClick={undo}>
            Undo
          </button>
        )}
      </span>
    ),
  };
}
