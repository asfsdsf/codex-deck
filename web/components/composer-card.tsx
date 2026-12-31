import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  CODEX_VALUE_PICKER_MEASURE_CLASS,
  type CodexValuePickerHandle,
} from "./codex-value-picker";
import { Circle, CircleDot } from "lucide-react";
import {
  ContextUsageMeter,
  type ContextUsageMeterProps,
} from "./context-usage-meter";
import {
  COMPOSER_TOOLBAR_TOGGLE_WIDTH,
  resolveComposerToolbarLayout,
} from "../composer-toolbar-layout";
import { useDeckContext } from "../plugin-host/react";
import { DeckSlot } from "../plugin-host/slot";

/** A picker in the row after Plan (model, reasoning effort, other options). */
export interface ToolbarControl {
  key: string;
  /** What the picker shows, to measure whether the row fits. */
  label: string;
  /** `ref` lets `/model` and the like open the picker. */
  render: (ref: (handle: CodexValuePickerHandle | null) => void) => ReactNode;
}

export interface ComposerCardHandle {
  /** Open a toolbar picker by key; false when there is none. */
  openControl(key: string): boolean;
}

export interface PlanToggle {
  available: boolean;
  /** The agent is in its plan mode. */
  plan: boolean;
  /** The agent is in a mode other than its plan and default ones. */
  custom: boolean;
  title: string;
  onToggle: () => void;
}

export interface ComposerLayoutProps {
  overflowActionsTarget: HTMLElement | null;
  onActionsFullWidthChange: (width: number) => void;
}

// Keep focus on the composer textarea so Enter still sends the message.
function keepComposerFocus(event: ReactPointerEvent<HTMLButtonElement>) {
  if (event.pointerType === "mouse") event.preventDefault();
}

/**
 * Codex's composer card: the composer, then the toolbar with the Plan pill,
 * the pickers and the context meter. On narrow screens the pickers (and the
 * composer's extra buttons) move behind "Show controls", as in Codex.
 */
export const ComposerCard = forwardRef<
  ComposerCardHandle,
  {
    renderComposer: (layout: ComposerLayoutProps) => ReactNode;
    /** Show the extra row immediately when the window is too narrow for one row. */
    defaultExpanded?: boolean;
    /** Reset expansion when switching to a different session. */
    sessionId?: string | null;
    disabledReason?: string | null;
    plan: PlanToggle;
    controls: ToolbarControl[];
    /** Null while the agent has not reported its context use. */
    meter: Omit<ContextUsageMeterProps, "measureOnly"> | null;
  }
>(function ComposerCard(
  {
    renderComposer,
    plan,
    controls,
    meter,
    sessionId,
    disabledReason,
    defaultExpanded = false,
  },
  ref,
) {
  const [toolbarCompact, setToolbarCompact] = useState(false);
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [actionsCompact, setActionsCompact] = useState(false);
  const [overflowTarget, setOverflowTarget] = useState<HTMLDivElement | null>(
    null,
  );
  const actionsFullWidth = useRef(0);
  const widthRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const pickers = useRef(new Map<string, CodexValuePickerHandle>());
  const pickerRef =
    (key: string) => (handle: CodexValuePickerHandle | null) => {
      if (handle) pickers.current.set(key, handle);
      else pickers.current.delete(key);
    };

  useImperativeHandle(
    ref,
    () => ({
      openControl(key) {
        if (!controls.some((control) => control.key === key)) return false;
        if (toolbarCompact && !expanded) {
          // The pickers mount once the hidden controls show.
          setExpanded(true);
          requestAnimationFrame(() =>
            requestAnimationFrame(() => pickers.current.get(key)?.open()),
          );
          return true;
        }
        pickers.current.get(key)?.open();
        return true;
      },
    }),
    [controls, toolbarCompact, expanded],
  );

  const hasMeter = !!meter;
  useEffect(() => setExpanded(defaultExpanded), [sessionId, defaultExpanded]);
  const update = useCallback(() => {
    const widthElement = widthRef.current;
    const measureElement = measureRef.current;
    if (!widthElement || !measureElement) return;
    const children = Array.from(measureElement.children).filter(
      (child): child is HTMLElement => child instanceof HTMLElement,
    );
    if (children.length === 0) return;
    const style = window.getComputedStyle(measureElement);
    const gap =
      Number.parseFloat(
        style.columnGap && style.columnGap !== "normal" ? style.columnGap : "0",
      ) || 0;
    const widthOf = (element: HTMLElement) =>
      element.getBoundingClientRect().width;
    const fullRowWidth =
      children.reduce((sum, child) => sum + widthOf(child), 0) +
      gap * Math.max(0, children.length - 1);
    // Compact: the toggle, Plan and (when shown) the context meter.
    const compactRowWidth =
      COMPOSER_TOOLBAR_TOGGLE_WIDTH +
      gap +
      widthOf(children[0]!) +
      (hasMeter && children.length > 1 ? gap + widthOf(children.at(-1)!) : 0);
    const cornerWidth = Number.parseFloat(
      widthElement
        .closest<HTMLElement>(".composer-card")
        ?.style.getPropertyValue("--composer-actions-width") ?? "",
    );
    const movedActionsWidth = Number.isFinite(cornerWidth)
      ? Math.max(0, actionsFullWidth.current - cornerWidth)
      : 0;
    const measurements = {
      availableWidth: widthElement.clientWidth - movedActionsWidth,
      fullRowWidth,
      compactRowWidth,
    };
    const { toolbarCompact: compact } = resolveComposerToolbarLayout(
      measurements,
      { actionsCompact: false },
    );
    setToolbarCompact(compact);
    setActionsCompact(
      (current) =>
        resolveComposerToolbarLayout(measurements, { actionsCompact: current })
          .actionsCompact,
    );
    if (!compact) setExpanded(defaultExpanded);
  }, [hasMeter, defaultExpanded]);

  const onActionsFullWidthChange = useCallback(
    (width: number) => {
      if (Math.abs(actionsFullWidth.current - width) < 0.5) return;
      actionsFullWidth.current = width;
      update();
    },
    [update],
  );

  useEffect(() => {
    const frame = window.requestAnimationFrame(update);
    if (typeof ResizeObserver === "undefined")
      return () => window.cancelAnimationFrame(frame);
    const observer = new ResizeObserver(update);
    if (widthRef.current) observer.observe(widthRef.current);
    if (measureRef.current) observer.observe(measureRef.current);
    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [update]);

  const planClass = plan.plan
    ? "border-blue-500/50 bg-blue-500/20 text-blue-200 hover:bg-blue-500/25"
    : plan.custom
      ? "border-amber-500/50 bg-amber-500/20 text-amber-200 hover:bg-amber-500/25"
      : "border-transparent text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100";
  const planLabel = (
    <span className="inline-flex items-center gap-1.5">
      {plan.plan || plan.custom ? (
        <CircleDot className="h-3.5 w-3.5" />
      ) : (
        <Circle className="h-3.5 w-3.5" />
      )}
      Plan
    </span>
  );
  const planButton = (
    <button
      type="button"
      onPointerDown={keepComposerFocus}
      onClick={plan.onToggle}
      disabled={!plan.available}
      className={`h-7 px-2.5 text-xs rounded-full border transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${planClass}`}
      title={plan.title}
    >
      {planLabel}
    </button>
  );
  const deckContext = useDeckContext();
  const toolbarSlotProps = useMemo(
    () => ({
      sessionId: deckContext?.threadId ?? null,
      disabled: Boolean(disabledReason),
      compact: toolbarCompact,
    }),
    [deckContext?.threadId, disabledReason, toolbarCompact],
  );
  const meterSlot = meter && (
    <div className="ml-auto flex items-center gap-1">
      <DeckSlot
        name="composer.toolbar.right"
        props={toolbarSlotProps}
        className="contents"
      />
      <ContextUsageMeter {...meter} />
    </div>
  );
  const rightToolbarOnly = !meter && (
    <div className="ml-auto flex items-center gap-1 empty:hidden">
      <DeckSlot
        name="composer.toolbar.right"
        props={toolbarSlotProps}
        className="contents"
      />
    </div>
  );

  return (
    <>
      {disabledReason ? (
        <div className="px-4 pt-3 pb-1 text-xs text-amber-200">
          {disabledReason}
        </div>
      ) : (
        renderComposer({
          overflowActionsTarget:
            toolbarCompact && actionsCompact ? overflowTarget : null,
          onActionsFullWidthChange,
        })
      )}
      <div
        className={`composer-toolbar px-2 pb-2 pt-1 ${disabledReason ? "" : "pr-[calc(var(--composer-actions-width,6.5rem)+1rem)]"}`}
      >
        <div ref={widthRef} className="relative">
          {/* Measure the full row without widening a narrow conversation. */}
          <div
            aria-hidden="true"
            className="pointer-events-none invisible absolute inset-x-0 top-0 h-0 overflow-hidden"
          >
            <div
              ref={measureRef}
              inert
              className="flex w-max items-center gap-1 whitespace-nowrap"
            >
              <button
                type="button"
                disabled
                tabIndex={-1}
                className={`h-7 px-2.5 text-xs rounded-full border transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${planClass}`}
              >
                {planLabel}
              </button>
              {controls.map((control) => (
                <span
                  key={control.key}
                  className={CODEX_VALUE_PICKER_MEASURE_CLASS}
                >
                  {control.label}
                </span>
              ))}
              {meter && <ContextUsageMeter {...meter} measureOnly />}
            </div>
          </div>

          {toolbarCompact ? (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setExpanded((current) => !current)}
                className="inline-flex h-7 w-7 items-center justify-center rounded-full text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
                aria-label={expanded ? "Hide controls" : "Show controls"}
                aria-expanded={expanded}
              >
                <svg
                  viewBox="0 0 20 20"
                  aria-hidden="true"
                  className={`h-3.5 w-3.5 transition-transform ${
                    expanded ? "rotate-180" : ""
                  }`}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M4 12l6-6 6 6" />
                </svg>
              </button>
              {planButton}
              {meterSlot}
              {rightToolbarOnly}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-1">
              {planButton}
              {controls.map((control) => (
                <div key={control.key} className="contents">
                  {control.render(pickerRef(control.key))}
                </div>
              ))}
              <DeckSlot
                name="composer.toolbar.left"
                props={toolbarSlotProps}
                className="contents"
              />
              {meterSlot}
              {rightToolbarOnly}
            </div>
          )}
        </div>

        {toolbarCompact && (
          // Stays mounted while closed: the composer's buttons render in the
          // target below and keep their state.
          <div
            className={
              expanded ? "mt-1 flex flex-wrap items-center gap-1" : "hidden"
            }
          >
            {expanded &&
              controls.map((control) => (
                <div key={control.key} className="contents">
                  {control.render(pickerRef(control.key))}
                </div>
              ))}
            {expanded && (
              <DeckSlot
                name="composer.toolbar.left"
                props={toolbarSlotProps}
                className="contents"
              />
            )}
            <div
              ref={setOverflowTarget}
              className="ml-auto flex items-center"
            />
          </div>
        )}
      </div>
    </>
  );
});
