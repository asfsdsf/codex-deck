import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  CONTEXT_BASELINE_TOKENS,
  CONTEXT_HIGH_USAGE_PERCENT,
  formatTokenCount,
  summarizeContextUsage,
} from "../context-usage";

/** Ring geometry: 14px viewBox, 2px stroke. */
const RING_RADIUS = 5.5;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const PANEL_WIDTH = 256;
const VIEWPORT_GUTTER = 12;
const PANEL_OFFSET = 8;
/** Below this much room above the trigger, the details open underneath it. */
const MIN_ROOM_ABOVE = 240;
const HOVER_CLOSE_DELAY_MS = 120;

export interface ContextUsageMeterProps {
  contextLeftPercent: number | null;
  usedTokens: number | null;
  modelContextWindow: number | null;
  tokenUsage: {
    totalTokens: number;
    inputTokens: number;
    outputTokens: number;
  } | null;
  /** Static copy for toolbar width measurement: no details, not focusable. */
  measureOnly?: boolean;
}

interface PanelPosition {
  left: number;
  top: number;
  width: number;
  above: boolean;
}

function ContextUsageRing(props: { usedPercent: number | null }) {
  const used = props.usedPercent ?? 0;
  const high = used >= CONTEXT_HIGH_USAGE_PERCENT;
  return (
    <svg
      viewBox="0 0 14 14"
      aria-hidden="true"
      className="h-3.5 w-3.5 shrink-0"
      fill="none"
      strokeWidth="2"
    >
      <circle cx="7" cy="7" r={RING_RADIUS} className="stroke-zinc-700" />
      {used > 0 ? (
        <circle
          cx="7"
          cy="7"
          r={RING_RADIUS}
          strokeLinecap="round"
          strokeDasharray={`${(RING_CIRCUMFERENCE * used) / 100} ${RING_CIRCUMFERENCE}`}
          transform="rotate(-90 7 7)"
          className={high ? "stroke-amber-400" : "stroke-zinc-400"}
        />
      ) : null}
    </svg>
  );
}

function DetailRow(props: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-zinc-500">{props.label}</dt>
      <dd className="text-right tabular-nums text-zinc-200">
        {props.children}
      </dd>
    </div>
  );
}

/**
 * Composer context meter: a ring and the share of the context window used.
 * Hovering (or tapping, on touch) shows token details.
 */
export function ContextUsageMeter(props: ContextUsageMeterProps) {
  const { modelContextWindow, tokenUsage, usedTokens, measureOnly } = props;
  const summary = summarizeContextUsage(props);
  const [hoverOpen, setHoverOpen] = useState(false);
  const [pinnedOpen, setPinnedOpen] = useState(false);
  const [position, setPosition] = useState<PanelPosition | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const panelId = useId();
  const open = !measureOnly && (hoverOpen || pinnedOpen);

  const cancelHoverClose = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const scheduleHoverClose = useCallback(() => {
    cancelHoverClose();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setHoverOpen(false);
    }, HOVER_CLOSE_DELAY_MS);
  }, [cancelHoverClose]);

  const close = useCallback(() => {
    cancelHoverClose();
    setHoverOpen(false);
    setPinnedOpen(false);
  }, [cancelHoverClose]);

  useEffect(() => cancelHoverClose, [cancelHoverClose]);

  useLayoutEffect(() => {
    if (!open) {
      setPosition(null);
      return;
    }
    const update = () => {
      const trigger = triggerRef.current;
      if (!trigger) {
        return;
      }
      const rect = trigger.getBoundingClientRect();
      const viewportWidth = document.documentElement.clientWidth;
      const width = Math.min(PANEL_WIDTH, viewportWidth - VIEWPORT_GUTTER * 2);
      const left = Math.max(
        VIEWPORT_GUTTER,
        Math.min(rect.right - width, viewportWidth - width - VIEWPORT_GUTTER),
      );
      const above = rect.top >= MIN_ROOM_ABOVE;
      setPosition({
        left,
        width,
        above,
        top: above ? rect.top - PANEL_OFFSET : rect.bottom + PANEL_OFFSET,
      });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (
        target instanceof Node &&
        (triggerRef.current?.contains(target) ||
          panelRef.current?.contains(target))
      ) {
        return;
      }
      close();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        close();
      }
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [close, open]);

  const triggerContent = (
    <>
      <ContextUsageRing usedPercent={summary.usedPercent} />
      <span>{summary.label}</span>
    </>
  );
  const triggerClassName =
    "inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 text-xs tabular-nums text-zinc-500";

  if (measureOnly) {
    return <span className={triggerClassName}>{triggerContent}</span>;
  }

  const hasTokenUsage = tokenUsage !== null;
  const usedPercent = summary.usedPercent;
  const high = (usedPercent ?? 0) >= CONTEXT_HIGH_USAGE_PERCENT;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={summary.description}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onPointerEnter={(event) => {
          if (event.pointerType !== "mouse") {
            return;
          }
          cancelHoverClose();
          setHoverOpen(true);
        }}
        onPointerLeave={(event) => {
          if (event.pointerType === "mouse") {
            scheduleHoverClose();
          }
        }}
        onFocus={(event) => {
          if (event.currentTarget.matches(":focus-visible")) {
            setHoverOpen(true);
          }
        }}
        onBlur={() => setHoverOpen(false)}
        onClick={() => setPinnedOpen((current) => !current)}
        className={`${triggerClassName} transition-colors hover:bg-zinc-800 hover:text-zinc-300 aria-expanded:bg-zinc-800 aria-expanded:text-zinc-300`}
      >
        {triggerContent}
      </button>
      {open && position
        ? createPortal(
            <div
              ref={panelRef}
              id={panelId}
              role="tooltip"
              onPointerEnter={(event) => {
                if (event.pointerType === "mouse") {
                  cancelHoverClose();
                }
              }}
              onPointerLeave={(event) => {
                if (event.pointerType === "mouse") {
                  scheduleHoverClose();
                }
              }}
              style={{
                left: position.left,
                top: position.top,
                width: position.width,
                transform: position.above ? "translateY(-100%)" : undefined,
              }}
              className="fixed z-[1000] rounded-xl border border-zinc-700/70 bg-zinc-900 p-3 text-xs text-zinc-300 shadow-2xl"
            >
              <div className="flex items-baseline justify-between gap-3">
                <span className="font-medium text-zinc-200">
                  Context window
                </span>
                <span className="tabular-nums text-zinc-400">
                  {usedPercent !== null ? (
                    <>
                      <span
                        className={`font-medium ${high ? "text-amber-400" : "text-zinc-100"}`}
                      >
                        {usedPercent}%
                      </span>{" "}
                      used
                    </>
                  ) : (
                    "Size unknown"
                  )}
                </span>
              </div>
              {usedPercent !== null ? (
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-zinc-800">
                  <div
                    className={`h-full rounded-full ${high ? "bg-amber-400" : "bg-zinc-400"}`}
                    style={{ width: `${usedPercent}%` }}
                  />
                </div>
              ) : null}
              <dl className="mt-3 space-y-1">
                {summary.leftPercent !== null ? (
                  <DetailRow label="Left">{summary.leftPercent}%</DetailRow>
                ) : null}
                <DetailRow label="In context">
                  {typeof usedTokens === "number"
                    ? `${formatTokenCount(usedTokens)} tokens`
                    : "Not reported yet"}
                </DetailRow>
                <DetailRow label="Window size">
                  {typeof modelContextWindow === "number"
                    ? `${formatTokenCount(modelContextWindow)} tokens`
                    : "Unknown"}
                </DetailRow>
              </dl>
              {hasTokenUsage ? (
                <dl className="mt-2.5 space-y-1 border-t border-zinc-800 pt-2.5">
                  <DetailRow label="Session tokens">
                    {formatTokenCount(tokenUsage.totalTokens)}
                  </DetailRow>
                  <DetailRow label="Input">
                    {formatTokenCount(tokenUsage.inputTokens)}
                  </DetailRow>
                  <DetailRow label="Output">
                    {formatTokenCount(tokenUsage.outputTokens)}
                  </DetailRow>
                </dl>
              ) : null}
              {typeof modelContextWindow === "number" &&
              usedPercent !== null ? (
                <p className="mt-2.5 border-t border-zinc-800 pt-2 text-[11px] leading-4 text-zinc-500">
                  Like Codex CLI, the percentage leaves out a{" "}
                  {formatTokenCount(CONTEXT_BASELINE_TOKENS)}-token baseline for
                  prompts and tools.
                </p>
              ) : null}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
