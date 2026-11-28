/**
 * Toasts raised by plugins (`ctx.notify.toast`, server `ctx.ui.toast`) and
 * by the host for plugin failures. The store is in store.ts; this host
 * renders it and runs the dismiss timers (paused while hovered or focused).
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from "lucide-react";
import type { ToastTone } from "../../plugin-sdk";
import { usePluginRegistry } from "./react";
import type { DeckToast, ToastStore } from "./store";

export { ToastStore, type DeckToast } from "./store";

const TONE: Record<
  ToastTone,
  { icon: typeof Info; accent: string; iconColor: string }
> = {
  info: { icon: Info, accent: "border-l-cyan-500", iconColor: "text-cyan-400" },
  success: {
    icon: CircleCheck,
    accent: "border-l-emerald-500",
    iconColor: "text-emerald-400",
  },
  warning: {
    icon: TriangleAlert,
    accent: "border-l-amber-500",
    iconColor: "text-amber-400",
  },
  error: {
    icon: CircleAlert,
    accent: "border-l-rose-500",
    iconColor: "text-rose-400",
  },
};

const NO_TOASTS: readonly DeckToast[] = [];
const noSubscribe = () => () => {};

/** Renders the toasts of `store` (default: the registry's). */
export function PluginToastHost({ store }: { store?: ToastStore }) {
  const registry = usePluginRegistry();
  const source = store ?? registry?.toasts ?? null;
  const toasts = useSyncExternalStore(
    source?.subscribe ?? noSubscribe,
    source?.getSnapshot ?? (() => NO_TOASTS),
    source?.getSnapshot ?? (() => NO_TOASTS),
  );
  if (!source || toasts.length === 0) return null;
  return (
    <div
      aria-label="Plugin notifications"
      className="pointer-events-none fixed inset-x-4 bottom-[max(1rem,env(safe-area-inset-bottom))] z-[70] flex flex-col gap-2 sm:left-auto sm:right-4 sm:w-96"
    >
      {toasts.map((toast) => (
        <ToastCard
          key={toast.id}
          toast={toast}
          onDismiss={() => source.dismiss(toast.id)}
        />
      ))}
    </div>
  );
}

function ToastCard({
  toast,
  onDismiss,
}: {
  toast: DeckToast;
  onDismiss: () => void;
}) {
  const [paused, setPaused] = useState(false);
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;
  const { icon: Icon, accent, iconColor } = TONE[toast.tone] ?? TONE.info;

  useEffect(() => {
    if (paused || toast.durationMs <= 0) return;
    const timer = setTimeout(() => dismissRef.current(), toast.durationMs);
    return () => clearTimeout(timer);
  }, [paused, toast.durationMs]);

  return (
    <div
      role={toast.tone === "error" ? "alert" : "status"}
      className={`pointer-events-auto flex items-start gap-2.5 rounded-lg border border-l-4 border-[var(--deck-border)] bg-[var(--deck-surface)] px-3 py-2.5 text-sm text-[var(--deck-fg)] shadow-lg shadow-black/15 ${accent}`}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <Icon size={16} className={`mt-0.5 shrink-0 ${iconColor}`} aria-hidden />
      <div className="min-w-0 flex-1">
        {toast.title && (
          <p className="break-words font-medium text-[var(--deck-fg)]">
            {toast.title}
          </p>
        )}
        <p className="whitespace-pre-wrap break-words text-[var(--deck-fg-muted)]">
          {toast.message}
        </p>
      </div>
      <button
        type="button"
        aria-label="Dismiss notification"
        title="Dismiss"
        className="-mr-1 -mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded text-[var(--deck-fg-muted)] hover:bg-[var(--deck-surface-subtle)] hover:text-[var(--deck-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--deck-accent)]"
        onClick={onDismiss}
      >
        <X size={14} aria-hidden />
      </button>
    </div>
  );
}
