/**
 * React bindings of the plugin registry. Every hook works without a
 * provider (it then returns empty results). Each hook also takes an explicit
 * registry, for the component that owns the registry and renders the
 * provider itself.
 */
import {
  createContext,
  createElement,
  useContext,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type {
  ClientContext,
  DeckAppState,
  DeckContext,
  PaneSide,
} from "../../plugin-sdk";
import type {
  PluginAppControllerEntry,
  PluginCommandEntry,
  PluginComponentEntry,
  PluginFileViewerEntry,
  PluginLayoutEntry,
  PluginMenuItemEntry,
  PluginPaneEntry,
  PluginRendererEntry,
  PluginSettingsEntry,
  PluginSlotEntry,
  PluginTransportEntry,
  PluginViewEntry,
} from "./contributions";
import type {
  PluginClientRegistry,
  PluginClientState,
  PluginSessionTipState,
  PluginSessionToggleState,
} from "./registry";
import type { DeckToast, Readable } from "./store";

const PluginRegistryContext = createContext<PluginClientRegistry | null>(null);
const PluginCtxContext = createContext<ClientContext | null>(null);

/** An embedded session has its own UI context without changing the page's
 * registry, its live selection, or the source context of assistant actions. */
export const EmbeddedDeckContext = createContext<DeckContext | null>(null);

/** An explicit registry (null included) instead of the provider's. */
export type RegistryOverride = PluginClientRegistry | null | undefined;

export function PluginRegistryProvider({
  registry,
  children,
}: {
  registry: PluginClientRegistry | null;
  children?: ReactNode;
}) {
  return createElement(
    PluginRegistryContext.Provider,
    { value: registry },
    children,
  );
}

/** Gives plugin UI the `ctx` of the plugin it belongs to. */
export function PluginCtxProvider({
  ctx,
  children,
}: {
  ctx: ClientContext | null;
  children?: ReactNode;
}) {
  return createElement(PluginCtxContext.Provider, { value: ctx }, children);
}

function constant<T>(value: T): Readable<T> {
  return { subscribe: () => () => {}, getSnapshot: () => value };
}

const NONE = constant<readonly never[]>([]);
const NO_VALUE = constant<null>(null);

/** Read a registry store (or any Readable) as React state. */
export function useReadable<T>(store: Readable<T>): T {
  return useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
}

export function usePluginRegistry(): PluginClientRegistry | null {
  return useContext(PluginRegistryContext);
}

function useRegistry(override: RegistryOverride): PluginClientRegistry | null {
  const provided = usePluginRegistry();
  return override === undefined ? provided : override;
}

/** The `ctx` of the plugin whose UI is rendering (inside PluginMount). */
export function usePluginCtx(): ClientContext | null {
  return useContext(PluginCtxContext);
}

export function useSlotEntries(
  name: string,
  override?: RegistryOverride,
): readonly PluginSlotEntry[] {
  const registry = useRegistry(override);
  return useReadable<readonly PluginSlotEntry[]>(
    registry ? registry.stores.slot(name) : NONE,
  );
}

/** Implementations of a part of the app, the one to render first. */
export function useComponentEntries(
  name: string,
  override?: RegistryOverride,
): readonly PluginComponentEntry[] {
  const registry = useRegistry(override);
  return useReadable<readonly PluginComponentEntry[]>(
    registry ? registry.stores.component(name) : NONE,
  );
}

/** Keyed content renderers registered for a renderer kind. */
export function useRendererEntries(
  kind: string,
  override?: RegistryOverride,
): readonly PluginRendererEntry[] {
  const registry = useRegistry(override);
  return useReadable<readonly PluginRendererEntry[]>(
    registry ? registry.stores.renderer(kind) : NONE,
  );
}

/** Menu items registered for a menu target, in render order. */
export function useMenuEntries(
  target: string,
  override?: RegistryOverride,
): readonly PluginMenuItemEntry[] {
  const registry = useRegistry(override);
  return useReadable<readonly PluginMenuItemEntry[]>(
    registry ? registry.stores.menu(target) : NONE,
  );
}

/** Filter plugin entries to those that serve the active home kind. */
export function filterEntriesForHomeKind<
  E extends { pluginId: string; source: string },
>(
  entries: readonly E[],
  clients: readonly PluginClientState[],
  homeKind: DeckContext["homeKind"] | undefined,
): readonly E[] {
  if (!homeKind || entries.every((entry) => entry.source === "builtin"))
    return entries;
  return entries.filter((entry) => {
    if (entry.source === "builtin") return true;
    const client = clients.find((item) => item.id === entry.pluginId);
    return !client || client.serves.includes(homeKind);
  });
}

export function usePaneEntries(
  side: PaneSide,
  override?: RegistryOverride,
): readonly PluginPaneEntry[] {
  const registry = useRegistry(override);
  return useReadable<readonly PluginPaneEntry[]>(
    registry ? registry.stores.sortedPanes[side] : NONE,
  );
}

export function useLayout(
  side: PaneSide,
  override?: RegistryOverride,
): PluginLayoutEntry | null {
  const registry = useRegistry(override);
  return useReadable<PluginLayoutEntry | null>(
    registry ? registry.stores.layout[side] : NO_VALUE,
  );
}

/** Slash commands; the first registration of a name wins. */
export function useCommands(
  override?: RegistryOverride,
): readonly PluginCommandEntry[] {
  const registry = useRegistry(override);
  return useReadable<readonly PluginCommandEntry[]>(
    registry ? registry.stores.uniqueCommands : NONE,
  );
}

/** File viewers in `order`; pick one with `fileViewerFor`. */
export function useFileViewers(
  override?: RegistryOverride,
): readonly PluginFileViewerEntry[] {
  const registry = useRegistry(override);
  return useReadable<readonly PluginFileViewerEntry[]>(
    registry ? registry.stores.sortedFileViewers : NONE,
  );
}

export function useSessionToggles(
  override?: RegistryOverride,
): readonly PluginSessionToggleState[] {
  const registry = useRegistry(override);
  return useReadable<readonly PluginSessionToggleState[]>(
    registry ? registry.sessionToggles : NONE,
  );
}

export function useSessionTips(
  override?: RegistryOverride,
): readonly PluginSessionTipState[] {
  const registry = useRegistry(override);
  return useReadable<readonly PluginSessionTipState[]>(
    registry ? registry.sessionTips : NONE,
  );
}

export function useSettingsPages(
  override?: RegistryOverride,
): readonly PluginSettingsEntry[] {
  const registry = useRegistry(override);
  return useReadable<readonly PluginSettingsEntry[]>(
    registry ? registry.stores.sortedSettings : NONE,
  );
}

export function useViews(
  override?: RegistryOverride,
): readonly PluginViewEntry[] {
  const registry = useRegistry(override);
  return useReadable<readonly PluginViewEntry[]>(
    registry ? registry.stores.patchedViews : NONE,
  );
}

/** Load state of every client module (for the plugin manager). */
export function usePluginClients(
  override?: RegistryOverride,
): readonly PluginClientState[] {
  const registry = useRegistry(override);
  return useReadable<readonly PluginClientState[]>(
    registry ? registry.plugins : NONE,
  );
}

export function useDeckContext(
  override?: RegistryOverride,
): DeckContext | null {
  const registry = useRegistry(override);
  const embedded = useContext(EmbeddedDeckContext);
  const local = override === undefined ? embedded : null;
  const active = useReadable<DeckContext | null>(
    registry && !local ? registry.context : NO_VALUE,
  );
  return local ?? active;
}

export function usePluginToasts(
  override?: RegistryOverride,
): readonly DeckToast[] {
  const registry = useRegistry(override);
  return useReadable<readonly DeckToast[]>(registry ? registry.toasts : NONE);
}

export function useAppState(override?: RegistryOverride): DeckAppState | null {
  const registry = useRegistry(override);
  return useReadable<DeckAppState | null>(
    registry ? registry.appState : NO_VALUE,
  );
}

export function useAppControllers(
  override?: RegistryOverride,
): readonly PluginAppControllerEntry[] {
  const registry = useRegistry(override);
  return useReadable<readonly PluginAppControllerEntry[]>(
    registry ? registry.stores.sortedAppControllers : NONE,
  );
}

export function useTransportEntries(
  override?: RegistryOverride,
): readonly PluginTransportEntry[] {
  const registry = useRegistry(override);
  return useReadable<readonly PluginTransportEntry[]>(
    registry ? registry.stores.sortedTransports : NONE,
  );
}
