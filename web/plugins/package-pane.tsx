import { useCallback, useMemo, useRef, type PointerEvent } from "react";
import { PanelLeftClose, PanelLeftOpen, PanelRightClose } from "lucide-react";
import type { DeckContext } from "../../plugin-sdk";
import type { PluginLayoutEntry } from "../plugin-host/contributions";
import { PluginMount } from "../plugin-host/mount";
import PaneMore from "./pane-more";
import { AiButton, pluginPreset } from "../ai/ai-button";

/**
 * A side of the app replaced by a package plugin's layout. The shell keeps
 * the collapse toggle, title, More menu and resize handle; the plugin fills
 * the rest and receives `{ context, side, active, close }`.
 */
export default function PackagePane({
  side,
  layout,
  title,
  context,
  collapsed,
  width,
  onToggle,
  onBrowse,
  onCreate,
  onResize,
}: {
  side: "left" | "right";
  layout: PluginLayoutEntry;
  title: string;
  context: DeckContext;
  collapsed: boolean;
  width: number;
  onToggle: () => void;
  onBrowse: () => void;
  onCreate: () => void;
  onResize: (event: PointerEvent<HTMLDivElement>) => void;
}) {
  const onToggleRef = useRef(onToggle);
  onToggleRef.current = onToggle;
  const close = useCallback(() => onToggleRef.current(), []);
  const mountProps = useMemo(
    () => ({ context, side, active: true, close }),
    [context, side, close],
  );
  if (side === "right" && collapsed) return null;
  const Icon =
    side === "right"
      ? PanelRightClose
      : collapsed
        ? PanelLeftOpen
        : PanelLeftClose;
  const toggle = `${collapsed ? "Expand" : "Collapse"} ${side} pane`;
  return (
    <aside
      data-ai-surface=""
      aria-label={title}
      className={`pane-${side} relative flex min-h-0 shrink-0 flex-col bg-[var(--deck-bg)] text-[var(--deck-fg)] ${side === "left" ? "border-r" : "border-l"} border-[var(--deck-border)]`}
      style={{ width }}
    >
      <div
        className={`flex shrink-0 items-center gap-1 p-1 ${collapsed ? "flex-col" : ""}`}
      >
        <button
          type="button"
          className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-[var(--deck-radius)] text-[var(--deck-fg-muted)] hover:bg-[var(--deck-surface-subtle)] hover:text-[var(--deck-fg)]"
          title={toggle}
          aria-label={toggle}
          onClick={onToggle}
        >
          <Icon size={16} />
        </button>
        {!collapsed && (
          <span className="min-w-0 flex-1 truncate text-sm">{title}</span>
        )}
        {!collapsed && (
          <AiButton
            id={"layout/" + side}
            title={title}
            pluginId={layout.pluginId}
            source={layout.source}
            docPath={
              layout.ai?.docPath ??
              (layout.pluginId
                ? `/doc/plugins/${encodeURIComponent(layout.pluginId)}`
                : `/doc/panes/${side}`)
            }
            context={context}
            {...(layout.ai ?? pluginPreset(title))}
          />
        )}
        <PaneMore side={side} compact onBrowse={onBrowse} onCreate={onCreate} />
      </div>
      {!collapsed && (
        <>
          <PluginMount
            key={layout.key}
            piece={layout.component}
            props={mountProps}
            isolation={layout.isolation}
            pluginId={layout.pluginId}
            className="min-h-0 flex-1 overflow-auto"
          />
          <div
            role="separator"
            aria-label={`Resize ${side} pane`}
            aria-orientation="vertical"
            className={`absolute inset-y-0 z-10 w-2 cursor-col-resize touch-none ${side === "left" ? "right-0" : "left-0"}`}
            onPointerDown={onResize}
          />
        </>
      )}
    </aside>
  );
}
