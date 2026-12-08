import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, type LucideIcon } from "lucide-react";

export const INPUT_CLASS =
  "h-9 w-full rounded border border-zinc-700 bg-zinc-950 px-3 text-sm text-zinc-100 outline-none transition-colors placeholder:text-zinc-500 focus:border-cyan-500 disabled:cursor-not-allowed disabled:opacity-60";
export const SETTINGS_CARD = "rounded-md border bg-zinc-900/45 p-3";
/** The "+ Add …" button in a settings section header. */
export const ADD_BUTTON_CLASS =
  "inline-flex h-8 shrink-0 items-center gap-1.5 rounded border border-cyan-600/60 bg-cyan-500/10 px-2.5 text-xs font-medium text-cyan-200 transition-colors hover:bg-cyan-500/15 disabled:cursor-not-allowed disabled:opacity-50";
/** Save and Cancel in a settings item's form. */
export const SETTINGS_BUTTON =
  "h-8 rounded border border-zinc-700 bg-zinc-900 px-3 text-xs text-zinc-300 hover:bg-zinc-800 disabled:opacity-50";
export const REMOVE_BUTTON =
  "h-9 w-8 shrink-0 rounded text-zinc-500 transition-colors hover:bg-red-500/10 hover:text-red-300 disabled:cursor-not-allowed disabled:opacity-50";

export function EmptySettingsList({
  icon: Icon,
  children,
}: {
  icon: LucideIcon;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-40 flex-col items-center justify-center border-y border-dashed border-zinc-800 text-zinc-500">
      <Icon className="h-6 w-6" />
      <div className="mt-2 text-xs">{children}</div>
    </div>
  );
}

export function Field({
  label,
  badge,
  error,
  children,
}: {
  label: string;
  badge?: ReactNode;
  error?: string | null;
  children: ReactNode;
}) {
  return (
    <label className="block min-w-0">
      <span className="mb-1.5 flex items-center gap-2 text-xs font-medium text-zinc-300">
        <span>{label}</span>
        {badge}
      </span>
      {children}
      {error ? (
        <span className="mt-1.5 block text-[11px] text-red-300" role="alert">
          {error}
        </span>
      ) : null}
    </label>
  );
}

export function StatusBadge({
  children,
  tone,
}: {
  children: ReactNode;
  tone: "live" | "restart";
}) {
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded border px-1.5 py-0.5 text-[10px] font-medium ${
        tone === "live"
          ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-300"
          : "border-amber-500/35 bg-amber-500/10 text-amber-300"
      }`}
    >
      {children}
    </span>
  );
}

/**
 * A yellow warning icon whose message shows on hover or keyboard focus, and
 * on a tap or click, which pins it until the next tap elsewhere.
 */
export function WarningHint({ message }: { message: string }) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [pinned, setPinned] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);
  const tooltipId = useId();
  const open = hovered || focused || pinned;

  useEffect(() => {
    if (!pinned) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        rootRef.current?.contains(event.target)
      ) {
        return;
      }
      setPinned(false);
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () =>
      document.removeEventListener("pointerdown", handlePointerDown, true);
  }, [pinned]);

  return (
    <span
      ref={rootRef}
      className="relative inline-flex shrink-0"
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") setHovered(true);
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse") setHovered(false);
      }}
    >
      <button
        type="button"
        aria-label="Warning"
        aria-describedby={tooltipId}
        aria-expanded={open}
        onClick={() => setPinned((current) => !current)}
        onFocus={(event) => {
          if (event.currentTarget.matches(":focus-visible")) setFocused(true);
        }}
        onBlur={() => setFocused(false)}
        onKeyDown={(event) => {
          // Escape closes the message before it closes Settings.
          if (event.key === "Escape" && open) {
            event.stopPropagation();
            setFocused(false);
            setPinned(false);
            setHovered(false);
          }
        }}
        className="flex h-6 w-6 items-center justify-center rounded text-amber-400 transition-colors hover:bg-amber-500/10 hover:text-amber-300"
      >
        <AlertTriangle className="h-4 w-4" />
      </button>
      <span
        id={tooltipId}
        role="tooltip"
        hidden={!open}
        className="absolute left-0 top-full z-30 mt-1.5 w-72 max-w-[calc(100vw-4rem)] rounded-md border border-amber-500/35 bg-zinc-900 px-3 py-2 text-xs font-normal leading-5 text-zinc-300 shadow-xl"
      >
        {message}
      </span>
    </span>
  );
}

/**
 * How a section relates to the other settings tab: in Main settings, the
 * selected Codex home sets its own value; in Current home settings, the home
 * sets nothing, so Main settings apply. Every section uses the same text.
 */
export type SettingScopeWarning = "overridden" | "not-set";

export const SETTING_SCOPE_WARNINGS: Record<SettingScopeWarning, string> = {
  overridden:
    "Current home settings override this for the selected Codex home, so changes here do not apply there.",
  "not-set": "Not set for this Codex home, so Main settings apply.",
};

export function SectionHeader({
  title,
  badge,
  action,
  scopeWarning,
}: {
  title: string;
  badge?: ReactNode;
  action?: ReactNode;
  /** Shows a yellow warning icon next to the title. */
  scopeWarning?: SettingScopeWarning | null;
}) {
  return (
    <div className="flex min-h-9 items-center justify-between gap-3 border-b border-zinc-800 pb-3">
      <div className="flex min-w-0 items-center gap-2">
        <h2 className="truncate text-sm font-semibold text-zinc-100">
          {title}
        </h2>
        {scopeWarning ? (
          <WarningHint message={SETTING_SCOPE_WARNINGS[scopeWarning]} />
        ) : null}
        {badge}
      </div>
      {action}
    </div>
  );
}
