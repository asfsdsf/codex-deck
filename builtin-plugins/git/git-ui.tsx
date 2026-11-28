// Small Git page primitives modelled on dsh-better-sidebar's kit (MIT, see
// web/components/deepseek/LICENSE.better-sidebar).
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import type { SessionGitLineCounts } from "@codex-deck/api";
import type { ChangeTone } from "./change-tree";

export function IconButton(props: {
  label: string;
  icon: ReactNode;
  onClick?: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  disabled?: boolean;
  className?: string;
  active?: boolean;
  danger?: boolean;
  expanded?: boolean;
  hasPopup?: boolean;
}) {
  return (
    <button
      type="button"
      className={`right-pane-git__icon-button ${props.className ?? ""}`}
      aria-label={props.label}
      title={props.label}
      disabled={props.disabled}
      data-active={props.active || undefined}
      data-danger={props.danger || undefined}
      aria-expanded={props.expanded}
      aria-haspopup={props.hasPopup ? "menu" : undefined}
      onClick={props.onClick}
    >
      {props.icon}
    </button>
  );
}

export function StatusBadge(props: {
  tone: ChangeTone | "neutral";
  title?: string;
  children: ReactNode;
}) {
  return (
    <span
      className="right-pane-git__badge"
      data-tone={props.tone}
      title={props.title}
    >
      {props.children}
    </span>
  );
}

/** `+N −M` with a zero side omitted, shared by rows and group headers. */
export function PlusMinus(props: { additions: number; deletions: number }) {
  return (
    <span className="right-pane-git__line-counts">
      {props.additions > 0 ? (
        <span className="right-pane-git__stat-add">+{props.additions}</span>
      ) : null}
      {props.deletions > 0 ? (
        <span className="right-pane-git__stat-del">−{props.deletions}</span>
      ) : null}
    </span>
  );
}

/** A row's counts; untracked files and failed reads show nothing rather than
 * an invented `+0 −0`. */
export function LineCounts(props: { counts?: SessionGitLineCounts }) {
  const { counts } = props;
  if (!counts) return null;
  if (!("additions" in counts))
    return <span className="right-pane-git__line-note">Binary</span>;
  return (
    <PlusMinus additions={counts.additions} deletions={counts.deletions} />
  );
}

export function Notice(props: {
  kind?: "empty" | "error" | "warn" | "loading";
  page?: boolean;
  children: ReactNode;
  role?: "alert" | "status";
}) {
  return (
    <div
      className="right-pane-git__notice"
      data-kind={props.kind ?? "empty"}
      data-page={props.page || undefined}
      role={props.role ?? (props.kind === "error" ? "alert" : undefined)}
    >
      {props.children}
    </div>
  );
}

export interface MenuItem {
  id: string;
  label: string;
  icon?: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  separator?: boolean;
  selected?: boolean;
}

/** A menu opened at a point (right-click) or under an anchor rectangle. It
 * closes on Escape, an outside press, the user scrolling or a resize. */
export function PopupMenu(props: {
  at: { x: number; y: number; above?: boolean } | null;
  items: MenuItem[];
  label: string;
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number }>();
  const { at, onClose } = props;
  useLayoutEffect(() => {
    if (!at || !menu.current) return;
    const rect = menu.current.getBoundingClientRect();
    const margin = 6;
    const left = Math.max(
      margin,
      Math.min(at.x, window.innerWidth - rect.width - margin),
    );
    const top = at.above
      ? Math.max(margin, at.y - rect.height - 4)
      : at.y + rect.height + margin > window.innerHeight
        ? Math.max(margin, at.y - rect.height)
        : at.y;
    setPosition({ left, top });
    menu.current
      .querySelector<HTMLButtonElement>("button:not(:disabled)")
      ?.focus({ preventScroll: true });
  }, [at]);
  useEffect(() => {
    if (!at) return;
    const close = (event: Event) => {
      if (
        event.type === "pointerdown" &&
        menu.current?.contains(event.target as Node)
      )
        return;
      onClose();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    // Only the user's own scrolling closes the menu: layout changes and
    // status refreshes also fire `scroll`, and must leave it open.
    const userScroll = (event: Event) => {
      if (!menu.current?.contains(event.target as Node)) onClose();
    };
    window.addEventListener("pointerdown", close, true);
    window.addEventListener("resize", close);
    window.addEventListener("wheel", userScroll, {
      capture: true,
      passive: true,
    });
    window.addEventListener("touchmove", userScroll, {
      capture: true,
      passive: true,
    });
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("pointerdown", close, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("wheel", userScroll, true);
      window.removeEventListener("touchmove", userScroll, true);
      window.removeEventListener("keydown", key, true);
    };
  }, [at, onClose]);
  if (!at) return null;
  return (
    <div
      ref={menu}
      role="menu"
      aria-label={props.label}
      className="right-pane-git__menu"
      style={{
        left: position?.left ?? at.x,
        top: position?.top ?? at.y,
        visibility: position ? "visible" : "hidden",
      }}
      onKeyDown={(event) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        const buttons = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>(
            "button:not(:disabled)",
          ),
        );
        const index = buttons.indexOf(
          document.activeElement as HTMLButtonElement,
        );
        buttons[
          (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) %
            buttons.length
        ]?.focus();
      }}
    >
      {props.items.map((item) =>
        item.separator ? (
          <hr key={item.id} />
        ) : (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            disabled={item.disabled}
            data-danger={item.danger || undefined}
            aria-current={item.selected || undefined}
            onClick={() => {
              onClose();
              props.onSelect(item.id);
            }}
          >
            {item.icon ?? <span className="right-pane-git__menu-gap" />}
            <span>{item.label}</span>
          </button>
        ),
      )}
    </div>
  );
}

export interface ConfirmState {
  title: string;
  description: string;
  confirmLabel: string;
  onConfirm: () => void;
}

export function ConfirmDialog(props: {
  state: ConfirmState | null;
  onClose: () => void;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  const { state, onClose } = props;
  useEffect(() => {
    if (!state) return;
    cancel.current?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [state, onClose]);
  if (!state) return null;
  return (
    <div
      className="right-pane-git__dialog-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        className="right-pane-git__dialog"
      >
        <h2 id={titleId}>{state.title}</h2>
        <p id={descriptionId}>{state.description}</p>
        <div className="right-pane-git__dialog-actions">
          <button ref={cancel} type="button" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            data-danger="true"
            onClick={() => {
              onClose();
              state.onConfirm();
            }}
          >
            {state.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Best-effort copy; plain-HTTP pages (another device on the LAN) have no
 * Clipboard API, so fall back to a hidden textarea. */
export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    // Fall through.
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  try {
    document.execCommand("copy");
  } finally {
    area.remove();
  }
}

export function errorText(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}
