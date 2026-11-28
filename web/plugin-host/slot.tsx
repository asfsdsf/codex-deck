import { Fragment, useMemo, type ReactNode } from "react";
import type { DeckContext, DeckSlotName } from "../../plugin-sdk";
import type { PluginSlotEntry } from "./contributions";
import { PluginMount } from "./mount";
import { useSlotEntries } from "./react";

export interface DeckSlotProps {
  name: DeckSlotName;
  context: DeckContext;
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
  context,
  props,
  wrap,
  fallback = null,
  className,
}: DeckSlotProps) {
  const entries = useSlotEntries(name);
  const pieceProps = useMemo(
    () => ({ ...props, context, slot: name }),
    [props, context, name],
  );
  if (entries.length === 0) return <>{fallback}</>;
  return (
    <>
      {entries.map((entry) => {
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
