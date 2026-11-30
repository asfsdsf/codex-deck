/**
 * Shared look of the Codex Deck plugin manager: buttons, panels and badges.
 * The zinc, cyan, amber, rose, emerald and violet steps are inverted for the
 * light theme in web/index.css, so these classes serve both themes.
 */
import type { ReactNode } from "react";

export const secondaryButton =
  "inline-flex min-h-8 items-center justify-center gap-2 rounded-md border border-zinc-700 px-3 py-1 text-sm text-zinc-200 hover:bg-zinc-800 disabled:opacity-50";
export const primaryButton =
  "inline-flex min-h-8 items-center justify-center gap-2 rounded-md bg-zinc-100 px-3 py-1 text-sm font-medium text-zinc-950 hover:bg-zinc-200 disabled:opacity-50";
export const linkButton =
  "inline-flex min-h-6 items-center gap-1 rounded text-xs font-medium text-cyan-300 hover:text-cyan-200 hover:underline disabled:opacity-50";
export const panel = "rounded-lg border border-zinc-800 bg-zinc-950 p-3";
export const fieldInput =
  "min-h-9 w-full min-w-0 rounded-md border border-zinc-700 bg-zinc-950 px-3 text-sm text-zinc-100 outline-none placeholder:text-zinc-500 focus:border-cyan-500";

export type StateTone = "active" | "idle" | "busy" | "warn" | "error";

export const TONE_CLASS: Record<StateTone, string> = {
  active: "border-emerald-500/35 bg-emerald-500/10 text-emerald-300",
  idle: "border-zinc-700 bg-zinc-800/60 text-zinc-400",
  busy: "border-cyan-500/35 bg-cyan-500/10 text-cyan-300",
  warn: "border-amber-500/40 bg-amber-500/10 text-amber-300",
  error: "border-rose-500/40 bg-rose-500/10 text-rose-300",
};

/** Callout surfaces, one per tone (borders and text match TONE_CLASS). */
export const CALLOUT_CLASS: Record<StateTone, string> = {
  active: "border-emerald-500/35 bg-emerald-500/10 text-emerald-200",
  idle: "border-zinc-800 bg-zinc-950 text-zinc-300",
  busy: "border-cyan-500/30 bg-cyan-500/5 text-zinc-200",
  warn: "border-amber-500/40 bg-amber-500/10 text-amber-200",
  error: "border-rose-500/40 bg-rose-500/10 text-rose-200",
};

export function message(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

export function StateBadge({
  label,
  tone,
  title,
}: {
  label: string;
  tone: StateTone;
  title?: string;
}) {
  return (
    <span
      title={title}
      className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[10px] font-medium ${TONE_CLASS[tone]}`}
    >
      {label}
    </span>
  );
}

/** Marks a plugin shared by every Codex home. */
export function AllHomesBadge() {
  return (
    <span
      title="Installed for all Codex homes: one copy, settings and data shared by every home"
      className="inline-flex shrink-0 items-center rounded-full border border-violet-500/30 bg-violet-500/10 px-2 py-0.5 text-[10px] font-medium text-violet-300"
    >
      All homes
    </span>
  );
}

/** A version range or version, set in monospace. */
export function VersionChip({ children }: { children: ReactNode }) {
  return (
    <code className="inline-flex shrink-0 items-center rounded border border-zinc-700 bg-zinc-900 px-1.5 py-px font-mono text-[11px] text-zinc-300">
      {children}
    </code>
  );
}

/** A tinted box for prompts, warnings and errors. */
export function Callout({
  tone,
  icon,
  title,
  children,
  actions,
  role,
}: {
  tone: StateTone;
  icon?: ReactNode;
  title?: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  role?: "alert" | "status" | "note" | "group";
}) {
  return (
    <div
      role={role}
      className={`rounded-lg border p-3 text-sm ${CALLOUT_CLASS[tone]}`}
    >
      <div className="flex items-start gap-2.5">
        {icon && <span className="mt-0.5 shrink-0">{icon}</span>}
        <div className="min-w-0 flex-1 space-y-1">
          {title && <p className="break-words font-medium">{title}</p>}
          {children && (
            <div className="break-words text-[13px] leading-5 opacity-90">
              {children}
            </div>
          )}
          {actions && (
            <div className="flex flex-wrap gap-2 pt-1.5">{actions}</div>
          )}
        </div>
      </div>
    </div>
  );
}
