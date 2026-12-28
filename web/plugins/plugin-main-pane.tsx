import { useCallback, useMemo, useRef, type ReactNode } from "react";
import type { DeckContext } from "../../plugin-sdk";
import type { PluginPaneEntry } from "../plugin-host/contributions";
import { PluginMount } from "../plugin-host/mount";
import { PluginIcon } from "./plugin-icon";
import { PaneAiButton } from "../ai/ai-button";

/**
 * The center view of a left pane that has one (`PaneRegistration.main`),
 * laid over the conversation inside the app's main area. The shell keeps the
 * header (title, theme and right-pane controls); the plugin fills the rest.
 * A view stays mounted once shown, hidden while another view is in front, so
 * an embedded app keeps its state and connection.
 */
export default function PluginMainPane({
  entry,
  context,
  shown,
  onClose,
  controls,
}: {
  entry: PluginPaneEntry;
  context: DeckContext;
  shown: boolean;
  onClose: () => void;
  controls: ReactNode;
}) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const close = useCallback(() => onCloseRef.current(), []);
  const mountProps = useMemo(
    () => ({ context, active: shown, close }),
    [context, shown, close],
  );

  if (!entry.main) return null;
  return (
    <section
      aria-label={entry.title}
      aria-hidden={!shown || undefined}
      data-ai-surface=""
      className={`plugin-main-view absolute inset-0 z-30 min-w-0 flex-col overflow-hidden bg-zinc-950 ${shown ? "flex" : "hidden"}`}
    >
      <div className="pane-header-center border-b border-zinc-800/60 px-4 py-2">
        <div className="flex min-h-[34px] items-center gap-3">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-zinc-800/60 text-zinc-300">
            <PluginIcon icon={entry.icon} size={15} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm text-zinc-100">{entry.title}</div>
            {entry.description && (
              <div className="truncate text-[11px] text-zinc-500">
                {entry.description}
              </div>
            )}
          </div>
          <PaneAiButton entry={entry} context={context} />
          {controls}
        </div>
      </div>
      <PluginMount
        piece={entry.main}
        props={mountProps}
        isolation={entry.isolation}
        pluginId={entry.pluginId}
        className="min-h-0 flex-1 overflow-hidden"
      />
    </section>
  );
}
