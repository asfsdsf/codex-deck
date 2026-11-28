import { useEffect, useRef, type ReactNode } from "react";
import CenteredConfirmDialog from "./centered-confirm-dialog";

export const DEFAULT_UNSAVED_CHANGES_MESSAGE =
  "Your changes have not been saved. If you discard them, they will be lost.";

/**
 * Asks before unsaved changes are dropped. "Keep editing" is focused by
 * default, and Escape dismisses only this prompt: the key is handled in the
 * capture phase so the dialog underneath never sees it.
 */
export default function UnsavedChangesDialog({
  message = DEFAULT_UNSAVED_CHANGES_MESSAGE,
  onKeepEditing,
  onDiscard,
}: {
  message?: ReactNode;
  onKeepEditing: () => void;
  onDiscard: () => void;
}) {
  const keepEditingRef = useRef<HTMLButtonElement>(null);
  const discardRef = useRef<HTMLButtonElement>(null);
  const onKeepEditingRef = useRef(onKeepEditing);
  onKeepEditingRef.current = onKeepEditing;

  useEffect(() => {
    const previous =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    keepEditingRef.current?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        onKeepEditingRef.current();
      } else if (event.key === "Tab") {
        // Keep focus on the two choices instead of the dialog underneath.
        event.preventDefault();
        event.stopImmediatePropagation();
        (document.activeElement === keepEditingRef.current
          ? discardRef.current
          : keepEditingRef.current
        )?.focus();
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);

  return (
    <CenteredConfirmDialog
      tone="warning"
      title="Discard unsaved changes?"
      message={message}
    >
      <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
        <button
          ref={keepEditingRef}
          type="button"
          onClick={onKeepEditing}
          className="h-9 rounded border border-zinc-700 bg-zinc-800/80 px-3 text-xs text-zinc-200 transition-colors hover:bg-zinc-700/80"
        >
          Keep editing
        </button>
        <button
          ref={discardRef}
          type="button"
          onClick={onDiscard}
          className="h-9 rounded border border-red-600/70 bg-red-700/25 px-3 text-xs text-red-100 transition-colors hover:bg-red-700/35"
        >
          Discard
        </button>
      </div>
    </CenteredConfirmDialog>
  );
}
