import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { Check } from "lucide-react";
import type { SessionRowIcon } from "./types";

/** Viewport point a floating panel opens from. */
export interface PopoverAnchor {
  x: number;
  y: number;
  /** Top edge to open above when the panel does not fit below `y`. */
  flipY?: number;
  /** Align the panel's right edge with `x`. */
  alignEnd?: boolean;
}

export function anchorBelow(
  element: HTMLElement,
  align: "start" | "end" = "start",
): PopoverAnchor {
  const rect = element.getBoundingClientRect();
  return {
    x: align === "end" ? rect.right : rect.left,
    y: rect.bottom + 4,
    flipY: rect.top - 4,
    alignEnd: align === "end",
  };
}

const EDGE = 4;

const FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * A portaled panel that stays inside the viewport and closes on Escape, an
 * outside press or focus leaving it; menus also close on a wheel or touch
 * scroll outside them.
 */
export function FloatingPanel({
  anchor,
  role,
  label,
  onClose,
  triggerRef,
  className = "",
  children,
}: {
  anchor: PopoverAnchor;
  role: "menu" | "dialog";
  label: string;
  onClose: (reason: "escape" | "dismiss") => void;
  triggerRef?: RefObject<HTMLElement | null>;
  className?: string;
  children: ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number }>({
    left: -9999,
    top: -9999,
  });
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const place = () => {
      const { width, height } = panel.getBoundingClientRect();
      const maxLeft = Math.max(EDGE, window.innerWidth - width - EDGE);
      const left = Math.min(
        maxLeft,
        Math.max(EDGE, anchor.alignEnd ? anchor.x - width : anchor.x),
      );
      const fitsBelow = anchor.y + height <= window.innerHeight - EDGE;
      const top = fitsBelow
        ? anchor.y
        : Math.max(
            EDGE,
            Math.min(
              (anchor.flipY ?? anchor.y) - height,
              window.innerHeight - height - EDGE,
            ),
          );
      setPosition({ left, top });
    };
    place();
    // A different home's read receipt and plugin entries can arrive after open.
    const observer = new ResizeObserver(place);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [anchor]);

  useEffect(() => {
    const panel = panelRef.current;
    const first = panel?.querySelector<HTMLElement>(
      role === "menu" ? '[role^="menuitem"]:not([disabled])' : FOCUSABLE,
    );
    // A process menu can contain only a disabled Stop while a request is
    // pending. Keep Escape and focus restoration working in that state.
    (first ?? (role === "menu" ? panel : null))?.focus({ preventScroll: true });
  }, [role]);

  useEffect(() => {
    const inside = (target: EventTarget | null) =>
      target instanceof Node &&
      (panelRef.current?.contains(target) ||
        triggerRef?.current?.contains(target));
    const dismiss = (event: Event) => {
      if (!inside(event.target)) onCloseRef.current("dismiss");
    };
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("focusin", dismiss);
    // A menu is anchored to a list row, so it closes when the user scrolls
    // the page away from it. Live list updates that scroll programmatically,
    // and viewport resizes from an on-screen keyboard, leave panels open.
    const gesture = (event: Event) => {
      if (
        !(event.target instanceof Node) ||
        !panelRef.current?.contains(event.target)
      )
        onCloseRef.current("dismiss");
    };
    if (role === "menu") {
      window.addEventListener("wheel", gesture, {
        capture: true,
        passive: true,
      });
      window.addEventListener("touchmove", gesture, {
        capture: true,
        passive: true,
      });
    }
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("focusin", dismiss);
      window.removeEventListener("wheel", gesture, true);
      window.removeEventListener("touchmove", gesture, true);
    };
  }, [role, triggerRef]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current("escape");
      triggerRef?.current?.focus({ preventScroll: true });
      return;
    }
    if (
      role !== "menu" ||
      !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)
    )
      return;
    event.preventDefault();
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>(
        '[role^="menuitem"]:not([disabled])',
      ),
    );
    if (!items.length) return;
    const index = items.indexOf(document.activeElement as HTMLElement);
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? items.length - 1
          : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) %
            items.length;
    items[next]?.focus();
  };

  return createPortal(
    <div
      ref={panelRef}
      role={role}
      tabIndex={role === "menu" ? -1 : undefined}
      aria-label={label}
      className={`session-list-popover fixed z-[1000] max-w-[calc(100vw-8px)] rounded-lg border border-[var(--app-border-composer)] bg-[var(--app-surface-composer)] p-1 text-zinc-300 shadow-lg shadow-black/20 ${role === "menu" ? "max-h-[calc(100dvh-8px)] overflow-y-auto overscroll-contain" : ""} ${className}`}
      style={position}
      onKeyDown={handleKeyDown}
      onContextMenu={(event) => event.preventDefault()}
    >
      {children}
    </div>,
    document.body,
  );
}

export function MenuItem({
  icon: Icon,
  label,
  onSelect,
  danger,
  checked,
  disabled,
}: {
  icon?: SessionRowIcon;
  label: string;
  onSelect: () => void;
  danger?: boolean;
  /** Renders a checkbox item when defined. */
  checked?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role={checked === undefined ? "menuitem" : "menuitemcheckbox"}
      aria-checked={checked}
      disabled={disabled}
      onClick={onSelect}
      className={`flex min-h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[13px] transition-colors pointer-coarse:min-h-10 focus:outline-none disabled:cursor-wait disabled:opacity-50 ${
        danger
          ? "text-red-400 hover:bg-red-500/10 focus-visible:bg-red-500/10"
          : "text-zinc-300 hover:bg-[var(--app-border-subtle)] focus-visible:bg-[var(--app-border-subtle)]"
      }`}
    >
      {Icon ? (
        <Icon
          className="h-4 w-4 shrink-0 opacity-80"
          strokeWidth={1.75}
          aria-hidden="true"
        />
      ) : null}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {checked !== undefined ? (
        <Check
          className={`h-4 w-4 shrink-0 text-cyan-400 ${checked ? "" : "invisible"}`}
          strokeWidth={2}
          aria-hidden="true"
        />
      ) : null}
    </button>
  );
}

export function MenuSeparator() {
  return (
    <div
      role="separator"
      className="mx-1 my-1 h-px bg-[var(--app-border-subtle)]"
    />
  );
}
