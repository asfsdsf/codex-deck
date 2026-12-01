import {
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Loader2, type LucideIcon } from "lucide-react";
import type { IconProps } from "../../plugin-sdk";
import type { FrameSnapshot } from "./office-frame";
import type { SpriteCubbyStore, StoreSnapshot } from "./store";
import type { OfficeAgent, OfficePhase } from "./types";

/** Small shared pieces of the SpriteCubby views. */

export function useStore(store: SpriteCubbyStore): StoreSnapshot {
  return useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
}

export function useFrame(store: SpriteCubbyStore): FrameSnapshot {
  return useSyncExternalStore(
    store.frame.subscribe,
    store.frame.getSnapshot,
    store.frame.getSnapshot,
  );
}

export const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** A pixel-art sprite head: the SpriteCubby mark, drawn on a 16-unit grid. */
export function SpriteIcon({
  size = 16,
  className,
}: IconProps & { className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="currentColor"
      shapeRendering="crispEdges"
      aria-hidden
      focusable={false}
      className={className}
    >
      <path d="M4 2h8v1h1v1h1v7h-1v1h-1v1H4v-1H3v-1H2V4h1V3h1V2Zm1 2v1H4v5h1v1h6v-1h1V5h-1V4H5Z" />
      <path d="M5 6h2v2H5zM9 6h2v2H9zM6 9h4v1H6z" />
      <path d="M4 13h2v1H4zM10 13h2v1h-2z" />
    </svg>
  );
}

export const PHASE_LABEL: Record<OfficePhase, string> = {
  unconfigured: "Not set up",
  stopped: "Stopped",
  preparing: "Preparing",
  building: "Building",
  starting: "Starting",
  running: "Running",
  failed: "Needs attention",
};

const PHASE_DOT: Record<OfficePhase, string> = {
  unconfigured: "bg-zinc-500",
  stopped: "bg-zinc-500",
  preparing: "bg-amber-400 animate-pulse",
  building: "bg-amber-400 animate-pulse",
  starting: "bg-amber-400 animate-pulse",
  running: "bg-emerald-400",
  failed: "bg-rose-400",
};

export function PhaseDot({ phase }: { phase: OfficePhase }) {
  return (
    <span
      className={`inline-block size-2 shrink-0 rounded-full ${PHASE_DOT[phase]}`}
      aria-hidden
    />
  );
}

const AGENT_DOT: Record<OfficeAgent["status"], string> = {
  starting: "bg-amber-400 animate-pulse",
  idle: "bg-zinc-500",
  busy: "bg-emerald-400 animate-pulse",
  waiting: "bg-amber-400",
  error: "bg-rose-400",
};

export const AGENT_STATUS_LABEL: Record<OfficeAgent["status"], string> = {
  starting: "Starting",
  idle: "Idle",
  busy: "Working",
  waiting: "Waiting for you",
  error: "Error",
};

export function AgentDot({ status }: { status: OfficeAgent["status"] }) {
  return (
    <span
      className={`inline-block size-2 shrink-0 rounded-full ${AGENT_DOT[status] ?? AGENT_DOT.idle}`}
      title={AGENT_STATUS_LABEL[status]}
      aria-label={AGENT_STATUS_LABEL[status]}
    />
  );
}

const BUTTON_BASE =
  "inline-flex min-h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-8 sm:px-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60";
const BUTTON_VARIANT = {
  primary:
    "border-cyan-600/60 bg-cyan-500/10 text-cyan-200 hover:bg-cyan-500/15",
  secondary:
    "border-zinc-700 bg-zinc-900 text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100",
  quiet:
    "border-transparent bg-transparent text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-100",
  danger:
    "border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300",
};

export function Button({
  children,
  onClick,
  busy = false,
  disabled = false,
  variant = "secondary",
  icon: Icon,
  title,
  type = "button",
}: {
  children?: ReactNode;
  onClick?: () => void;
  busy?: boolean;
  disabled?: boolean;
  variant?: keyof typeof BUTTON_VARIANT;
  icon?: LucideIcon;
  title?: string;
  type?: "button" | "submit";
}) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled || busy}
      title={title}
      aria-label={children ? undefined : title}
      className={`${BUTTON_BASE} ${BUTTON_VARIANT[variant]} ${children ? "" : "!px-0 w-9 sm:w-8"}`}
    >
      {busy ? (
        <Loader2 className="size-3.5 animate-spin" aria-hidden />
      ) : Icon ? (
        <Icon className="size-3.5" aria-hidden />
      ) : null}
      {children}
    </button>
  );
}

/**
 * Command output: a quiet monospace block that scrolls, kept on its newest
 * line unless the reader scrolled up.
 */
export function LogBlock({
  lines,
  className = "",
}: {
  lines: string[];
  className?: string;
}) {
  const ref = useRef<HTMLPreElement | null>(null);
  const follow = useRef(true);
  const last = lines.at(-1);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element && follow.current) element.scrollTop = element.scrollHeight;
  }, [lines.length, last]);
  if (lines.length === 0) return null;
  return (
    <pre
      ref={ref}
      onScroll={(event) => {
        const element = event.currentTarget;
        follow.current =
          element.scrollHeight - element.scrollTop - element.clientHeight < 24;
      }}
      className={`max-h-56 min-w-0 overflow-auto whitespace-pre-wrap rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-2 font-mono text-[11px] leading-[1.55] text-zinc-400 [overflow-wrap:anywhere] ${className}`}
    >
      {lines.join("\n")}
    </pre>
  );
}

export const fieldClass =
  "h-9 w-full min-w-0 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-cyan-500/60 focus:outline-none focus:ring-2 focus:ring-cyan-400/30";

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <label className="block min-w-0">
      <span className="mb-1 block text-xs font-medium text-zinc-300">
        {label}
      </span>
      {children}
      {hint ? (
        <span className="mt-1 block text-[11px] leading-4 text-zinc-500 [overflow-wrap:anywhere]">
          {hint}
        </span>
      ) : null}
    </label>
  );
}
