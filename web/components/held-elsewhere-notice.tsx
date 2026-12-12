import { useEffect, useRef } from "react";
import { Loader2, Lock, RotateCcw } from "lucide-react";

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT"
  );
}

/**
 * Codex CLI's "open in another app" card: shown over the composer once a
 * send or Start was refused because another app has the session open. R (or
 * the button) tries to open it here again.
 */
export function HeldElsewhereNotice({
  retrying,
  retryError,
  onRetry,
}: {
  retrying: boolean;
  retryError: string | null;
  onRetry: () => void;
}) {
  const onRetryRef = useRef(onRetry);
  onRetryRef.current = onRetry;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        (event.key !== "r" && event.key !== "R") ||
        isEditable(event.target) ||
        // A dialog has the keyboard.
        document.querySelector('[aria-modal="true"]')
      )
        return;
      event.preventDefault();
      onRetryRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div
      role="status"
      aria-live="polite"
      data-held-elsewhere
      className="mx-3 mt-2 flex min-w-0 items-start gap-2.5 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2"
    >
      <Lock
        className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400"
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium text-zinc-100">
          This conversation is open in another app
        </div>
        <div className="mt-0.5 text-xs text-zinc-400">
          <span className="pointer-coarse:hidden">
            Close it there and press R to continue here.
          </span>
          <span className="hidden pointer-coarse:inline">
            Close it there and tap Retry to continue here.
          </span>{" "}
          (The Codex server may take about a minute to release it.)
        </div>
        {retryError ? (
          <div className="mt-1 text-xs text-amber-300">{retryError}</div>
        ) : null}
      </div>
      <button
        type="button"
        onClick={onRetry}
        disabled={retrying}
        aria-keyshortcuts="R"
        className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/15 px-2.5 text-xs font-medium text-amber-100 transition-colors hover:bg-amber-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/50 disabled:cursor-wait disabled:opacity-70 pointer-coarse:h-9"
      >
        {retrying ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
        ) : (
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
        )}
        <span>{retrying ? "Retrying…" : "Retry"}</span>
        <kbd className="rounded border border-amber-500/40 px-1 font-sans text-[10px] leading-4 text-amber-200/80 pointer-coarse:hidden">
          R
        </kbd>
      </button>
    </div>
  );
}
