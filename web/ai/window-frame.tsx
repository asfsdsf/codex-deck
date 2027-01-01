import {
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import type { AiLaunch } from "./assistant";
import type { AssistantStore } from "./assistant-store";

const edges = ["n", "ne", "e", "se", "s", "sw", "w", "nw"] as const;
type Edge = (typeof edges)[number];
type Rect = Pick<DOMRect, "left" | "top" | "width" | "height">;

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), max);

function bounds() {
  const viewport = window.visualViewport;
  const width = viewport?.width ?? window.innerWidth;
  const height = viewport?.height ?? window.innerHeight;
  const mobile = window.innerWidth <= 560;
  const gap = mobile ? 8 : 12;
  const left = (viewport?.offsetLeft ?? 0) + gap;
  const top = (viewport?.offsetTop ?? 0) + gap;
  const right = left + Math.max(1, width - 2 * gap);
  const bottom = top + Math.max(1, height - 2 * gap);
  return {
    left,
    top,
    right,
    bottom,
    mobile,
    minWidth: Math.min(350, right - left),
    minHeight: Math.min(360, bottom - top),
  };
}

/** Keep the opposite edge stationary, including at the size limits. */
function resize(rect: Rect, edge: Edge, dx: number, dy: number) {
  const b = bounds();
  const right = rect.left + rect.width;
  const bottom = rect.top + rect.height;
  const left = edge.includes("w")
    ? clamp(rect.left + dx, b.left, right - b.minWidth)
    : rect.left;
  const top = edge.includes("n")
    ? clamp(rect.top + dy, b.top, bottom - b.minHeight)
    : rect.top;
  return {
    left,
    top,
    width: edge.includes("e")
      ? clamp(rect.width + dx, b.minWidth, b.right - left)
      : right - left,
    height: edge.includes("s")
      ? clamp(rect.height + dy, b.minHeight, b.bottom - top)
      : bottom - top,
  };
}

function place(element: HTMLElement, rect: Rect) {
  const b = bounds();
  const width = b.mobile
    ? b.right - b.left
    : clamp(rect.width, b.minWidth, b.right - b.left);
  const height = clamp(rect.height, b.minHeight, b.bottom - b.top);
  const left = clamp(rect.left, b.left, b.right - width);
  const top = clamp(rect.top, b.top, b.bottom - height);
  Object.assign(element.style, {
    left: left + "px",
    top: top + "px",
    width: width + "px",
    height: height + "px",
  });
  return { width, height };
}

function initialRect(
  sizes: AssistantStore["windowSizes"],
  trigger?: HTMLElement,
): Rect {
  const anchor = trigger?.getBoundingClientRect();
  const b = bounds();
  const preferred = sizes[b.mobile ? "mobile" : "desktop"];
  const width = b.mobile
    ? b.right - b.left
    : Math.min(preferred?.width ?? 520, b.right - b.left);
  const height = Math.min(
    preferred?.height ?? (b.mobile ? 610 : 670),
    b.bottom - b.top,
  );
  const left = b.right - width;
  if (!anchor)
    return { left, top: b.mobile ? b.bottom - height : 64, width, height };

  // Leave the icon reachable for a second click, even for a button near the
  // bottom of a narrow viewport. Prefer the side that fits the full window.
  const rightSpace = b.right - anchor.right - 12;
  const leftSpace = anchor.left - b.left - 12;
  const below = b.bottom - anchor.bottom - 12;
  const above = anchor.top - b.top - 12;
  const side = Math.max(leftSpace, rightSpace);
  if (
    !b.mobile &&
    (side >= width || (side >= b.minWidth && Math.max(above, below) < height))
  ) {
    const sideWidth = Math.min(side, width);
    return {
      left:
        rightSpace >= sideWidth
          ? anchor.right + 12
          : anchor.left - 12 - sideWidth,
      top: anchor.top,
      width: sideWidth,
      height,
    };
  }

  const belowAnchor = below >= height || below >= above;
  const availableHeight = Math.min(
    height,
    Math.max(b.minHeight, belowAnchor ? below : above),
  );
  const top = belowAnchor
    ? b.mobile
      ? b.bottom - availableHeight
      : anchor.bottom + 12
    : anchor.top - 12 - availableHeight;
  return { left, top, width, height: availableHeight };
}

export function WindowFrame({
  launch,
  close,
  sizes,
  children,
}: {
  launch: AiLaunch;
  close(): void;
  sizes: AssistantStore["windowSizes"];
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const geometry = useRef<Rect | null>(null);
  const set = (rect: Rect, rememberSize = false) => {
    geometry.current = rect;
    const size = place(panel.current!, rect);
    if (rememberSize) sizes[bounds().mobile ? "mobile" : "desktop"] = size;
  };
  const reset = () => {
    delete sizes[bounds().mobile ? "mobile" : "desktop"];
    set(initialRect(sizes, launch.trigger));
  };
  useLayoutEffect(() => {
    const element = panel.current!;
    const trigger =
      launch.input?.element ?? launch.trigger ?? document.activeElement;
    set(initialRect(sizes, launch.trigger));
    // The server lookup can take a while. Escape works from the first frame.
    element.focus({ preventScroll: true });
    // A touch resize is not a fling. Keep the browser from swallowing the
    // next tap as a scroll stop, without blocking the transcript's scrolling.
    const grips = element.querySelectorAll<HTMLElement>("[data-ai-resize]");
    const preventFling = (event: TouchEvent) => {
      if (event.cancelable && event.touches.length === 1)
        event.preventDefault();
    };
    grips.forEach((grip) =>
      grip.addEventListener("touchstart", preventFling, { passive: false }),
    );
    const fit = () => place(element, geometry.current!);
    window.addEventListener("resize", fit);
    window.visualViewport?.addEventListener("resize", fit);
    window.visualViewport?.addEventListener("scroll", fit);
    return () => {
      grips.forEach((grip) =>
        grip.removeEventListener("touchstart", preventFling),
      );
      window.removeEventListener("resize", fit);
      window.visualViewport?.removeEventListener("resize", fit);
      window.visualViewport?.removeEventListener("scroll", fit);
      if (
        trigger instanceof HTMLElement &&
        trigger.isConnected &&
        (element.contains(document.activeElement) ||
          document.activeElement === document.body)
      )
        trigger.focus({ preventScroll: true });
    };
  }, [launch, sizes]);

  const start = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !event.isPrimary) return;
    const target = event.target as Element;
    const grip = target.closest<HTMLElement>("[data-ai-resize]");
    const edge = grip?.dataset.aiResize as Edge | undefined;
    if (
      !edge &&
      (bounds().mobile ||
        !target.closest(".deck-ai-heading") ||
        target.closest("button, label, select"))
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    const { currentTarget: element, pointerId, clientX, clientY } = event;
    const rect = element.getBoundingClientRect();
    (grip ?? element).setPointerCapture(pointerId);
    element.onpointermove = (move) => {
      if (move.pointerId !== pointerId) return;
      const dx = move.clientX - clientX;
      const dy = move.clientY - clientY;
      if (edge) set(resize(rect, edge, dx, dy), true);
      else
        set({
          left: rect.left + dx,
          top: rect.top + dy,
          width: rect.width,
          height: rect.height,
        });
    };
    element.onlostpointercapture = () => {
      element.onpointermove = null;
      element.onlostpointercapture = null;
    };
  };

  const resizeByKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const { left, top, width, height } = panel.current!.getBoundingClientRect();
    const step = event.shiftKey ? 64 : 16;
    const delta: Record<string, [number, number]> = {
      ArrowRight: [step, 0],
      ArrowLeft: [-step, 0],
      ArrowDown: [0, step],
      ArrowUp: [0, -step],
    };
    if (event.key === "Enter" || event.key === " ") reset();
    else if (Object.prototype.hasOwnProperty.call(delta, event.key)) {
      const [dx, dy] = delta[event.key];
      set({ left, top, width: width + dx, height: height + dy }, true);
    } else return;
    event.preventDefault();
  };

  return (
    <div
      ref={panel}
      tabIndex={-1}
      className="deck-ai-window outline-none"
      data-picker-boundary=""
      role="dialog"
      aria-label={launch.title + " assistant"}
      onPointerDown={start}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (
          event.key === "Escape" &&
          !event.defaultPrevented &&
          !event.nativeEvent.isComposing
        ) {
          event.preventDefault();
          close();
        }
      }}
    >
      {children}
      {edges.map((edge) => (
        <div
          key={edge}
          className="deck-ai-resize"
          data-ai-resize={edge}
          onDoubleClick={reset}
          title="Drag to resize assistant. Double-click to reset."
          {...(edge === "se"
            ? {
                tabIndex: 0,
                role: "button",
                "aria-label": "Resize assistant",
                "aria-description":
                  "Arrow keys resize the window. Enter resets its size.",
                onKeyDown: resizeByKey,
              }
            : {})}
        />
      ))}
    </div>
  );
}
