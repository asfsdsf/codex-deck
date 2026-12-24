/**
 * A part of the app that plugins implement. Built-ins register the shipped
 * version with `ctx.components.register`; the registration with the highest
 * priority renders, and can draw the one it covers with `renderNext`. A
 * package version that fails gives way to the next one, so the shipped
 * interface always comes back.
 */
import {
  createElement,
  Suspense,
  useCallback,
  useMemo,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type { UiPiece } from "../../plugin-sdk";
import type { PluginComponentEntry } from "./contributions";
import { errorMessage } from "./context";
import { PluginMount } from "./mount";
import {
  useComponentEntries,
  useDeckContext,
  usePluginClients,
  usePluginRegistry,
} from "./react";
import type { ShellComponentProps } from "./shell-components";

export interface DeckComponentProps<N extends keyof ShellComponentProps> {
  name: N;
  props: ShellComponentProps[N];
  /** Shown while a lazily loaded part arrives. */
  fallback?: ReactNode;
}

type AnyProps = Record<string, unknown>;

export function DeckComponent<N extends keyof ShellComponentProps>({
  name,
  props,
  fallback = null,
}: DeckComponentProps<N>) {
  const entries = useComponentEntries(name);
  const clients = usePluginClients();
  const homeKind = useDeckContext()?.homeKind;
  const served = useMemo(
    () =>
      entries.filter(
        (entry) =>
          entry.source === "builtin" ||
          !homeKind ||
          clients
            .find((client) => client.id === entry.pluginId)
            ?.serves.includes(homeKind),
      ),
    [entries, clients, homeKind],
  );
  return (
    <Suspense fallback={fallback}>
      <Layer entries={served} index={0} props={props as AnyProps} />
    </Suspense>
  );
}

function Layer({
  entries,
  index,
  props,
}: {
  entries: readonly PluginComponentEntry[];
  index: number;
  props: AnyProps;
}) {
  const entry = entries[index];
  if (!entry) return null;
  // The shipped version gets exactly the app's props, refs included.
  return entry.source === "builtin" ? (
    createElement(entry.component as unknown as ComponentType<AnyProps>, props)
  ) : (
    <PackageLayer key={entry.key} {...{ entry, entries, index, props }} />
  );
}

interface Target {
  key: number;
  element: HTMLElement;
  overrides: AnyProps;
}

let targetKey = 0;

function PackageLayer({
  entry,
  entries,
  index,
  props,
}: {
  entry: PluginComponentEntry;
  entries: readonly PluginComponentEntry[];
  index: number;
  props: AnyProps;
}) {
  const registry = usePluginRegistry();
  const context = useDeckContext();
  const [targets, setTargets] = useState<readonly Target[]>([]);
  const renderNext = useCallback(
    (element: HTMLElement, overrides: AnyProps = {}) => {
      const key = ++targetKey;
      setTargets((current) => [...current, { key, element, overrides }]);
      return () =>
        setTargets((current) => current.filter((target) => target.key !== key));
    },
    [],
  );
  const merged = useMemo(
    () => ({ ...props, context, renderNext }),
    [props, context, renderNext],
  );
  const next = (overrides?: AnyProps) => (
    <Layer
      entries={entries}
      index={index + 1}
      props={overrides ? { ...props, ...overrides } : props}
    />
  );
  return (
    <>
      <PluginMount<AnyProps>
        piece={entry.component as unknown as UiPiece<AnyProps>}
        props={merged}
        isolation={entry.isolation}
        pluginId={entry.pluginId}
        // The plugin's element takes no part in the app's layout itself.
        className="contents"
        fallback={null}
        errorFallback={next()}
        onError={(error) => {
          setTargets([]);
          registry?.toasts.push({
            pluginId: entry.pluginId,
            tone: "error",
            title: registry.pluginName(entry.pluginId),
            message: `Its ${entry.name} failed, so the next one is shown: ${errorMessage(error)}`,
          });
        }}
      />
      {targets.map(({ key, element, overrides }) =>
        createPortal(next(overrides), element, String(key)),
      )}
    </>
  );
}
