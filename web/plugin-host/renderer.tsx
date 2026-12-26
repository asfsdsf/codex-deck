/**
 * Keyed content renderer host (`ctx.renderers.register`).
 *
 * Unlike whole-surface `DeckComponent` overrides, `DeckRenderer` sits inside
 * hot loops (messages, tool calls/results, Markdown code fences). When no
 * plugin registers a renderer for `kind`, it invokes `renderDefault()` directly
 * with zero wrapper elements or extra React state.
 *
 * Matching renderers cascade from highest specificity/priority down to the
 * shipped default via `renderDefault(el, overrides?)`, and any throwing plugin
 * renderer falls back automatically to the next layer.
 */
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type {
  DeckRendererKind,
  DeckRendererPropsMap,
  UiPiece,
} from "../../plugin-sdk";
import {
  matchRendererEntries,
  type PluginRendererEntry,
} from "./contributions";
import { errorMessage } from "./context";
import { PluginMount } from "./mount";
import {
  filterEntriesForHomeKind,
  useDeckContext,
  usePluginClients,
  usePluginRegistry,
  useRendererEntries,
} from "./react";

type AnyProps = Record<string, unknown>;

export interface DeckRendererProps<K extends DeckRendererKind> {
  kind: K;
  /** Key matched against each registration's `match` patterns (case-insensitive). */
  matchKey: string;
  /** Payload passed to matching renderers (and to `renderDefault` on overrides). */
  props: K extends keyof DeckRendererPropsMap
    ? DeckRendererPropsMap[K]
    : AnyProps;
  /** Shipped fallback implementation; may receive partial prop overrides from a wrapper. */
  renderDefault: (overrides?: Partial<AnyProps>) => ReactNode;
}

export function DeckRenderer<K extends DeckRendererKind>({
  kind,
  matchKey,
  props,
  renderDefault,
}: DeckRendererProps<K>) {
  const entries = useRendererEntries(kind);
  const clients = usePluginClients(entries.length ? undefined : null);
  const context = useDeckContext(entries.length ? undefined : null);
  const matched = useMemo(() => {
    if (entries.length === 0) return [];
    const served = filterEntriesForHomeKind(
      entries,
      clients,
      context?.homeKind,
    );
    return matchRendererEntries(served, matchKey);
  }, [entries, clients, context?.homeKind, matchKey]);

  // Fast path: zero wrapper elements when no plugin handles this item.
  if (matched.length === 0) {
    return <>{renderDefault()}</>;
  }

  return (
    <RendererLayer
      entries={matched}
      index={0}
      matchKey={matchKey.trim().toLowerCase()}
      props={props as AnyProps}
      renderDefault={renderDefault}
    />
  );
}

interface Target {
  key: number;
  element: HTMLElement;
  overrides: AnyProps;
}

let rendererTargetKey = 0;

function RendererLayer({
  entries,
  index,
  matchKey,
  props,
  overrides,
  renderDefault: fallbackRender,
}: {
  entries: readonly PluginRendererEntry[];
  index: number;
  matchKey: string;
  props: AnyProps;
  overrides?: Partial<AnyProps>;
  renderDefault: (overrides?: Partial<AnyProps>) => ReactNode;
}) {
  const entry = entries[index];
  if (!entry) return <>{fallbackRender(overrides)}</>;
  return (
    <RendererPackageLayer
      key={entry.key}
      entry={entry}
      entries={entries}
      index={index}
      matchKey={matchKey}
      props={props}
      overrides={overrides}
      fallbackRender={fallbackRender}
    />
  );
}

function RendererPackageLayer({
  entry,
  entries,
  index,
  matchKey,
  props,
  overrides: inheritedOverrides,
  fallbackRender,
}: {
  entry: PluginRendererEntry;
  entries: readonly PluginRendererEntry[];
  index: number;
  matchKey: string;
  props: AnyProps;
  overrides?: Partial<AnyProps>;
  fallbackRender: (overrides?: Partial<AnyProps>) => ReactNode;
}) {
  const registry = usePluginRegistry();
  const context = useDeckContext();
  const [targets, setTargets] = useState<readonly Target[]>([]);

  const renderDefault = useCallback(
    (element: HTMLElement, overrides: AnyProps = {}) => {
      const key = ++rendererTargetKey;
      setTargets((current) => [...current, { key, element, overrides }]);
      return () =>
        setTargets((current) => current.filter((target) => target.key !== key));
    },
    [],
  );

  const merged = useMemo(
    () => ({ ...props, context, matchKey, renderDefault }),
    [props, context, matchKey, renderDefault],
  );

  const next = (layerOverrides?: AnyProps) => {
    const nextOverrides = layerOverrides
      ? { ...inheritedOverrides, ...layerOverrides }
      : inheritedOverrides;
    const nextProps = layerOverrides ? { ...props, ...layerOverrides } : props;
    if (index + 1 >= entries.length) {
      return <>{fallbackRender(nextOverrides)}</>;
    }
    return (
      <RendererLayer
        entries={entries}
        index={index + 1}
        matchKey={matchKey}
        props={nextProps}
        overrides={nextOverrides}
        renderDefault={fallbackRender}
      />
    );
  };

  return (
    <>
      <PluginMount<AnyProps>
        piece={entry.component as unknown as UiPiece<AnyProps>}
        props={merged}
        isolation={entry.isolation}
        pluginId={entry.pluginId}
        className="contents"
        fallback={null}
        errorFallback={next()}
        onError={(error) => {
          setTargets([]);
          registry?.toasts.push({
            pluginId: entry.pluginId,
            tone: "error",
            title: registry.pluginName(entry.pluginId),
            message: `Its ${entry.kind} renderer (${entry.id}) failed, so the default is shown: ${errorMessage(error)}`,
          });
        }}
      />
      {targets.map(({ key, element, overrides }) =>
        createPortal(next(overrides), element, String(key)),
      )}
    </>
  );
}
