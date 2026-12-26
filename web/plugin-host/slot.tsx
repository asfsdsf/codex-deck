import { Fragment, useMemo, type ReactNode } from "react";
import type { DeckContext, DeckSlotName } from "../../plugin-sdk";
import type { PluginSlotEntry } from "./contributions";
import { PluginMount } from "./mount";
import {
  filterEntriesForHomeKind,
  useDeckContext,
  usePluginClients,
  useSlotEntries,
} from "./react";

export interface DeckSlotProps {
  name: DeckSlotName;
  /** Optional explicit context; defaults to the active registry's DeckContext. */
  context?: DeckContext | null;
  /** Extra props every piece of this slot receives. */
  props?: Record<string, unknown>;
  /** Wrap each rendered piece (for example in a list item). */
  wrap?(entry: PluginSlotEntry, node: ReactNode): ReactNode;
  /** Rendered when no plugin fills the slot. */
  fallback?: ReactNode;
  className?: string;
}

/** Renders every piece registered for a slot, ordered by `order`. */
export function DeckSlot({
  name,
  context: contextOverride,
  props,
  wrap,
  fallback = null,
  className,
}: DeckSlotProps) {
  const entries = useSlotEntries(name);
  const inheritedContext = useDeckContext(
    entries.length && contextOverride === undefined ? undefined : null,
  );
  const context =
    contextOverride === undefined ? inheritedContext : contextOverride;
  const clients = usePluginClients(entries.length ? undefined : null);
  const served = useMemo(
    () => filterEntriesForHomeKind(entries, clients, context?.homeKind),
    [entries, clients, context?.homeKind],
  );
  const pieceProps = useMemo(
    () => (context && served.length ? { ...props, context, slot: name } : null),
    [props, context, name, served.length],
  );
  if (!context || !pieceProps || served.length === 0) return <>{fallback}</>;
  return (
    <>
      {served.map((entry) => {
        const node = (
          <PluginMount
            key={entry.key}
            piece={entry.component}
            props={pieceProps}
            isolation={entry.isolation}
            pluginId={entry.pluginId}
            className={className}
          />
        );
        return wrap ? (
          <Fragment key={entry.key}>{wrap(entry, node)}</Fragment>
        ) : (
          node
        );
      })}
    </>
  );
}
