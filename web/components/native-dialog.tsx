import { useEffect, useRef, type ReactNode } from "react";
import { useAssistantNavigationGuard } from "../ai/ai-button";
import {
  UnsavedChangesScope,
  useUnsavedChangesGuard,
} from "../hooks/use-unsaved-changes";

export default function NativeDialog({
  title,
  onClose,
  headerAction,
  children,
}: {
  title: string;
  onClose: () => void;
  headerAction?: ReactNode;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  // Content that reports unsaved changes (plugin settings views, ...) makes
  // every close path ask before discarding them.
  const unsaved = useUnsavedChangesGuard();
  const requestClose = () => unsaved.requestLeave(onClose);
  const requestCloseRef = useRef(requestClose);
  requestCloseRef.current = requestClose;
  useAssistantNavigationGuard(true, (proceed) =>
    unsaved.requestLeave(() => {
      onClose();
      proceed();
    }),
  );
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const initial = panel.current?.querySelector<HTMLElement>(
      "[data-dialog-initial-focus]:not(:disabled)",
    );
    (initial ?? panel.current)?.focus({ preventScroll: true });
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") requestCloseRef.current();
      if (event.key !== "Tab") return;
      const nodes = [
        ...(panel.current?.querySelectorAll<HTMLElement>(
          'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]',
        ) ?? []),
      ].filter((node) => node.getClientRects().length);
      const first = nodes[0],
        last = nodes.at(-1);
      if (
        event.shiftKey &&
        (document.activeElement === first ||
          document.activeElement === panel.current)
      ) {
        event.preventDefault();
        last?.focus();
      } else if (
        !event.shiftKey &&
        (document.activeElement === last ||
          document.activeElement === panel.current)
      ) {
        event.preventDefault();
        first?.focus();
      }
    };
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("keydown", key);
      previous?.focus();
    };
  }, []);
  return (
    <div
      className="fixed inset-0 z-[90] flex items-end justify-center bg-black/55 p-3 sm:items-center"
      onClick={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
    >
      <div
        ref={panel}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="max-h-[90dvh] w-full max-w-3xl overflow-auto rounded-xl border border-zinc-700 bg-zinc-900 p-4 text-zinc-100 shadow-2xl outline-none"
      >
        <header
          className="mb-4 flex items-center justify-between gap-3"
          data-ai-surface=""
        >
          <h2 className="flex-1 font-semibold">{title}</h2>
          {headerAction}
          <button
            type="button"
            onClick={requestClose}
            className="rounded border border-zinc-700 px-3 py-1 text-sm"
          >
            Close
          </button>
        </header>
        <UnsavedChangesScope scope={unsaved.scope}>
          {children}
        </UnsavedChangesScope>
      </div>
      {unsaved.dialog}
    </div>
  );
}
