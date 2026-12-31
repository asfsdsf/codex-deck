/**
 * What client modules registered, as stores per contribution kind, plus the
 * server-backed session UI state (toggles and status tips).
 */
import type {
  AiPreset,
  AppControllerRegistration,
  CommandRunInput,
  DeckContext,
  FileViewerProps,
  IconSpec,
  LayoutProps,
  MenuTargetContext,
  PaneSide,
  PluginSessionStatus,
  PluginSource,
  RendererProps,
  SessionTipProps,
  SessionToggleIndicator,
  SlotProps,
  TransportRegistration,
  UiIsolation,
  UiPiece,
  ViewProps,
} from "../../plugin-sdk";
import type { PluginListResponse } from "../../api/plugins/http-types";
import { PROTECTED_PLUGINS, type UiPatch } from "../../api/plugins/composition";
import { derived, EntryStore, ValueStore, type Readable } from "./store";

export interface PluginEntryBase {
  /** Unique within its store. */
  key: string;
  pluginId: string;
  source: PluginSource;
  /** Registration order across the registry. */
  seq: number;
}

export interface PluginSlotEntry extends PluginEntryBase {
  slot: string;
  id: string;
  title: string | null;
  order: number;
  component: UiPiece<SlotProps<string>>;
  isolation: UiIsolation;
}

export interface PluginViewEntry extends PluginEntryBase {
  ai?: AiPreset;
  id: string;
  title: string;
  description: string | null;
  component: UiPiece<ViewProps>;
  isolation: UiIsolation;
}

export interface PluginPaneEntry extends PluginEntryBase {
  ai?: AiPreset;
  side: PaneSide;
  id: string;
  title: string;
  description: string | null;
  icon: IconSpec | null;
  order: number;
  component: UiPiece<ViewProps>;
  /** Left panes: the center view shown while the pane is open, or null. */
  main: UiPiece<ViewProps> | null;
  isolation: UiIsolation;
  requiresSession: boolean;
  /** Runs the plugin's `onOpen`; failures become toasts. */
  open(context: DeckContext): Promise<void>;
}

export interface PluginLayoutEntry extends PluginEntryBase {
  ai?: AiPreset;
  side: PaneSide;
  priority: number;
  component: UiPiece<LayoutProps>;
  isolation: UiIsolation;
}

export interface PluginSettingsEntry extends PluginEntryBase {
  ai?: AiPreset;
  scope?: "agent";
  id: string;
  title: string;
  description: string | null;
  icon: IconSpec | null;
  order: number;
  component: UiPiece<ViewProps>;
  isolation: UiIsolation;
}

export interface PluginCommandEntry extends PluginEntryBase {
  id: string;
  /** `"/<id>"`. */
  name: string;
  title: string;
  description: string;
  supportsInlineArgs: boolean;
  requiresSession: boolean;
  /** Runs the plugin's command; failures become toasts. */
  run(input: CommandRunInput): Promise<void>;
}

export interface PluginFileViewerEntry extends PluginEntryBase {
  id: string;
  /** Mode button label. */
  title: string;
  /** Lowercase file name endings, each starting with a dot. */
  extensions: readonly string[];
  order: number;
  component: UiPiece<FileViewerProps>;
  isolation: UiIsolation;
}

export interface PluginSessionToggleEntry extends PluginEntryBase {
  label: string;
  icon: IconSpec | null;
  indicator: SessionToggleIndicator;
}

export interface PluginSessionTipEntry extends PluginEntryBase {
  component: UiPiece<SessionTipProps> | null;
  isolation: UiIsolation;
}

/** One keyed content renderer (`ctx.renderers`). */
export interface PluginRendererEntry extends PluginEntryBase {
  kind: string;
  id: string;
  /** Normalized lowercase exact, prefix (`foo*`), or wildcard (`*`) patterns. */
  patterns: readonly string[];
  priority: number;
  component: UiPiece<RendererProps<string>>;
  isolation: UiIsolation;
}

/** One structured menu item (`ctx.menus`). */
export interface PluginMenuItemEntry extends PluginEntryBase {
  target: string;
  id: string;
  label: string;
  detail: string | null;
  icon: IconSpec | null;
  order: number;
  danger: boolean;
  checked?: boolean | ((target: MenuTargetContext<string>) => boolean);
  when?(target: MenuTargetContext<string>): boolean;
  run(target: MenuTargetContext<string>): Promise<void>;
}

/** Specificity of a renderer pattern against a normalized lowercase key. */
function patternScore(pattern: string, key: string): [number, number] {
  if (pattern === key) return [3, pattern.length];
  if (pattern === "*") return [1, 0];
  if (pattern.endsWith("*")) {
    const prefix = pattern.slice(0, -1);
    if (prefix && key.startsWith(prefix)) return [2, prefix.length];
  }
  return [0, 0];
}

/**
 * Matching renderers for `rawKey`, ordered from most specific / highest
 * priority first so callers can render index 0 and cascade through `renderDefault`.
 */
export function matchRendererEntries(
  entries: readonly PluginRendererEntry[],
  rawKey: string,
): readonly PluginRendererEntry[] {
  const key = rawKey.trim().toLowerCase();
  const matched: Array<{
    entry: PluginRendererEntry;
    tier: number;
    prefixLen: number;
  }> = [];
  for (const entry of entries) {
    let bestTier = 0;
    let bestPrefix = 0;
    for (const pattern of entry.patterns) {
      const [tier, prefixLen] = patternScore(pattern, key);
      if (tier > bestTier || (tier === bestTier && prefixLen > bestPrefix)) {
        bestTier = tier;
        bestPrefix = prefixLen;
      }
    }
    if (bestTier > 0) {
      matched.push({ entry, tier: bestTier, prefixLen: bestPrefix });
    }
  }
  matched.sort(
    (a, b) =>
      b.tier - a.tier ||
      b.prefixLen - a.prefixLen ||
      b.entry.priority - a.entry.priority ||
      Number(a.entry.source === "builtin") -
        Number(b.entry.source === "builtin") ||
      b.entry.seq - a.entry.seq,
  );
  return matched.map((item) => item.entry);
}

/** One implementation of a part of the app (`ctx.components`). */
export interface PluginComponentEntry extends PluginEntryBase {
  name: string;
  priority: number;
  component: UiPiece<never>;
  isolation: UiIsolation;
}

/** One transport / live-connection layer (`ctx.transport`). */
export interface PluginTransportEntry extends PluginEntryBase {
  id: string;
  priority: number;
  create: TransportRegistration["create"];
}

/** One app state / actions controller layer (`ctx.app`). */
export interface PluginAppControllerEntry extends PluginEntryBase {
  id: string;
  priority: number;
  actions?: AppControllerRegistration["actions"];
  transformState?: AppControllerRegistration["transformState"];
}

/** Shell views whose data the app passes only to the built-in itself. */
const OWN_PANE_KEYS: ReadonlySet<string> = new Set(["terminal", "workflow"]);

/**
 * Package panes are namespaced; built-in pane keys are their bare ids. A
 * package that replaces a built-in takes over the key of the pane it
 * registers under the same id, so file links and saved layouts still open it.
 */
export function paneKey(
  pluginId: string,
  source: PluginSource,
  id: string,
  replaces: readonly string[] = [],
): string {
  return source === "builtin" ||
    (!OWN_PANE_KEYS.has(id) && replaces.includes(`codex-deck.${id}`))
    ? id
    : `plugin:${pluginId}/${id}`;
}

export type UiPatches = Readonly<Record<string, UiPatch>>;

/** How patch files name a contribution. */
export function uiAddress(kind: string, pluginId: string, id: string): string {
  return `${kind}:${pluginId}/${id}`;
}

type Patchable = PluginEntryBase & {
  id?: string;
  title?: string | null;
  label?: string;
  order?: number;
  priority?: number;
};

/** Entries as the patch files want them; unpatched ones keep their identity. */
export function patchEntries<E extends PluginEntryBase>(
  entries: readonly E[],
  patches: UiPatches,
  addressOf: (entry: E) => string,
): readonly E[] {
  return entries.flatMap((entry) => {
    const patch = patches[addressOf(entry)];
    // The Plugins window is how a bad patch gets undone.
    if (!patch || PROTECTED_PLUGINS.has(entry.pluginId)) return [entry];
    if (patch.hidden) return [];
    const target = entry as Patchable;
    return [
      {
        ...entry,
        ...(patch.title === undefined
          ? {}
          : target.label === undefined
            ? { title: patch.title }
            : { label: patch.title }),
        ...(patch.order === undefined || target.order === undefined
          ? {}
          : { order: patch.order }),
        ...(patch.priority === undefined || target.priority === undefined
          ? {}
          : { priority: patch.priority }),
      },
    ];
  });
}

/** Highest priority first; ties prefer packages over built-ins, then newest. */
function byPriority<E extends PluginEntryBase & { priority: number }>(
  entries: readonly E[],
): readonly E[] {
  return [...entries].sort(
    (a, b) =>
      b.priority - a.priority ||
      Number(a.source === "builtin") - Number(b.source === "builtin") ||
      b.seq - a.seq,
  );
}

export function viewKey(pluginId: string, id: string): string {
  return `${pluginId}/${id}`;
}

function byOrder<E extends PluginEntryBase & { order: number; id: string }>(
  entries: readonly E[],
): readonly E[] {
  return [...entries].sort(
    (a, b) =>
      a.order - b.order ||
      a.pluginId.localeCompare(b.pluginId) ||
      a.id.localeCompare(b.id),
  );
}

/** Highest priority wins; ties prefer packages, then the newest. */
function pickLayout(
  entries: readonly PluginLayoutEntry[],
): PluginLayoutEntry | null {
  let best: PluginLayoutEntry | null = null;
  for (const entry of entries) {
    if (
      !best ||
      entry.priority > best.priority ||
      (entry.priority === best.priority &&
        (entry.source !== best.source
          ? entry.source === "package"
          : entry.seq > best.seq))
    )
      best = entry;
  }
  return best;
}

/** The first viewer (in `order`) whose extension ends the file name. */
export function fileViewerFor(
  viewers: readonly PluginFileViewerEntry[],
  path: string | null | undefined,
): PluginFileViewerEntry | null {
  const name = (path ?? "").split(/[\\/]/).at(-1)?.toLowerCase() ?? "";
  if (!name) return null;
  return (
    viewers.find((viewer) =>
      viewer.extensions.some(
        (extension) =>
          name.length > extension.length && name.endsWith(extension),
      ),
    ) ?? null
  );
}

/** The first registration of a command name wins. */
function uniqueCommands(
  entries: readonly PluginCommandEntry[],
): readonly PluginCommandEntry[] {
  const seen = new Set<string>();
  return [...entries]
    .sort((a, b) => a.seq - b.seq)
    .filter((entry) => {
      if (seen.has(entry.name)) return false;
      seen.add(entry.name);
      return true;
    });
}

export class ContributionStores {
  readonly slots = new EntryStore<PluginSlotEntry>();
  readonly views = new EntryStore<PluginViewEntry>();
  readonly panes: Record<PaneSide, EntryStore<PluginPaneEntry>> = {
    left: new EntryStore(),
    right: new EntryStore(),
  };
  readonly layouts: Record<PaneSide, EntryStore<PluginLayoutEntry>> = {
    left: new EntryStore(),
    right: new EntryStore(),
  };
  readonly settings = new EntryStore<PluginSettingsEntry>();
  readonly commands = new EntryStore<PluginCommandEntry>();
  readonly fileViewers = new EntryStore<PluginFileViewerEntry>();
  readonly toggles = new EntryStore<PluginSessionToggleEntry>();
  readonly tips = new EntryStore<PluginSessionTipEntry>();

  readonly components = new EntryStore<PluginComponentEntry>();
  readonly renderers = new EntryStore<PluginRendererEntry>();
  readonly menus = new EntryStore<PluginMenuItemEntry>();
  readonly transports = new EntryStore<PluginTransportEntry>();
  readonly appControllers = new EntryStore<PluginAppControllerEntry>();
  /** Changes from the patch files, by contribution address. */
  readonly patches = new ValueStore<UiPatches>({});

  readonly sortedPanes: Record<PaneSide, Readable<readonly PluginPaneEntry[]>> =
    {
      left: this.patched(this.panes.left, "pane.left", byOrder),
      right: this.patched(this.panes.right, "pane.right", byOrder),
    };
  readonly layout: Record<PaneSide, Readable<PluginLayoutEntry | null>> = {
    left: this.patched(this.layouts.left, "layout.left", pickLayout),
    right: this.patched(this.layouts.right, "layout.right", pickLayout),
  };
  readonly sortedSettings = this.patched(this.settings, "settings", (entries) =>
    [...entries].sort(
      (a, b) => a.order - b.order || a.title.localeCompare(b.title),
    ),
  );
  readonly patchedViews = this.patched(
    this.views,
    "view",
    (entries) => entries,
  );
  readonly uniqueCommands = this.patched(
    this.commands,
    "command",
    uniqueCommands,
  );
  readonly sortedFileViewers = this.patched(
    this.fileViewers,
    "file-viewer",
    byOrder,
  );
  readonly patchedToggles = this.patched(
    this.toggles,
    "toggle",
    (entries) => entries,
  );
  readonly patchedTips = this.patched(this.tips, "tip", (entries) => entries);
  readonly sortedTransports = this.patched(
    this.transports,
    "transport",
    byPriority,
  );
  readonly sortedAppControllers = this.patched(
    this.appControllers,
    "app",
    byPriority,
  );

  private readonly slotViews = new Map<
    string,
    Readable<readonly PluginSlotEntry[]>
  >();
  private readonly componentViews = new Map<
    string,
    Readable<readonly PluginComponentEntry[]>
  >();
  private readonly rendererViews = new Map<
    string,
    Readable<readonly PluginRendererEntry[]>
  >();
  private readonly menuViews = new Map<
    string,
    Readable<readonly PluginMenuItemEntry[]>
  >();

  private patched<E extends PluginEntryBase, R>(
    store: Readable<readonly E[]>,
    kind: string,
    select: (entries: readonly E[]) => R,
  ): Readable<R> {
    return derived([store, this.patches], (entries, patches) =>
      select(
        patchEntries(entries, patches, (entry) =>
          uiAddress(
            kind,
            entry.pluginId,
            (entry as { id?: string }).id ?? kind.split(".")[0],
          ),
        ),
      ),
    );
  }

  /** Entries of one slot in render order (a cached store per slot name). */
  slot(name: string): Readable<readonly PluginSlotEntry[]> {
    let view = this.slotViews.get(name);
    if (!view) {
      view = this.patched(this.slots, `slot.${name}`, (entries) =>
        byOrder(entries.filter((entry) => entry.slot === name)),
      );
      this.slotViews.set(name, view);
    }
    return view;
  }

  /** Implementations of one part of the app, the one to render first. */
  component(name: string): Readable<readonly PluginComponentEntry[]> {
    let view = this.componentViews.get(name);
    if (!view) {
      view = derived([this.components, this.patches], (entries, patches) =>
        byPriority(
          patchEntries(
            entries.filter((entry) => entry.name === name),
            patches,
            (entry) => uiAddress("component", entry.pluginId, name),
          ),
        ),
      );
      this.componentViews.set(name, view);
    }
    return view;
  }

  /** Keyed content renderers of one kind (patched; match filtering happens per key). */
  renderer(kind: string): Readable<readonly PluginRendererEntry[]> {
    let view = this.rendererViews.get(kind);
    if (!view) {
      view = this.patched(this.renderers, `renderer.${kind}`, (entries) =>
        byPriority(entries.filter((entry) => entry.kind === kind)),
      );
      this.rendererViews.set(kind, view);
    }
    return view;
  }

  /** Menu items of one target in render order. */
  menu(target: string): Readable<readonly PluginMenuItemEntry[]> {
    let view = this.menuViews.get(target);
    if (!view) {
      view = this.patched(this.menus, `menu.${target}`, (entries) =>
        byOrder(entries.filter((entry) => entry.target === target)),
      );
      this.menuViews.set(target, view);
    }
    return view;
  }
}

export interface PluginSessionUiState {
  /** Threads the user turned on. */
  toggles: ReadonlySet<string>;
  /** Threads the user turned off. */
  off: ReadonlySet<string>;
  /** Whether threads without a choice are on. */
  defaultOn: boolean;
  /** Plugins whose toggle also turns this one's on for threads without a choice. */
  followers: readonly string[];
  statuses: Readonly<Record<string, PluginSessionStatus>>;
}

export type SessionUiSnapshot = Readonly<Record<string, PluginSessionUiState>>;

const EMPTY_UI: PluginSessionUiState = {
  toggles: new Set(),
  off: new Set(),
  defaultOn: false,
  followers: [],
  statuses: {},
};

/**
 * A thread's own choice wins; else the toggle is on by the plugin's default
 * or where a plugin that follows it is on (as the server decides).
 */
export function sessionToggleIsOn(
  ui: SessionUiSnapshot,
  pluginId: string,
  threadId: string,
  seen: ReadonlySet<string> = new Set(),
): boolean {
  const state = ui[pluginId];
  if (!state) return false;
  if (state.toggles.has(threadId)) return true;
  if (state.off.has(threadId)) return false;
  if (state.defaultOn) return true;
  const path = new Set(seen).add(pluginId);
  return state.followers.some(
    (follower) =>
      !path.has(follower) && sessionToggleIsOn(ui, follower, threadId, path),
  );
}

/** Toggles and status tips per plugin: the snapshot, then live events. */
export class SessionUiStore extends ValueStore<SessionUiSnapshot> {
  constructor() {
    super({});
  }

  of(pluginId: string): PluginSessionUiState {
    return this.getSnapshot()[pluginId] ?? EMPTY_UI;
  }

  isOn(pluginId: string, threadId: string): boolean {
    return sessionToggleIsOn(this.getSnapshot(), pluginId, threadId);
  }

  replace(sessionUi: PluginListResponse["sessionUi"] | undefined): void {
    const next: Record<string, PluginSessionUiState> = {};
    for (const [pluginId, value] of Object.entries(sessionUi ?? {}))
      next[pluginId] = {
        toggles: new Set(value.toggles ?? []),
        off: new Set(value.off ?? []),
        defaultOn: value.defaultOn === true,
        followers: [...(value.followers ?? [])],
        statuses: { ...(value.statuses ?? {}) },
      };
    this.set(next);
  }

  /** Record the user's choice for a thread. */
  setToggle(pluginId: string, threadId: string, enabled: boolean): void {
    this.setChoice(pluginId, threadId, enabled);
  }

  /** The user's choice for a thread, or null when it follows the default. */
  choice(pluginId: string, threadId: string): boolean | null {
    const current = this.of(pluginId);
    if (current.toggles.has(threadId)) return true;
    if (current.off.has(threadId)) return false;
    return null;
  }

  setChoice(pluginId: string, threadId: string, choice: boolean | null): void {
    if (this.choice(pluginId, threadId) === choice) return;
    const current = this.of(pluginId);
    const toggles = new Set(current.toggles);
    const off = new Set(current.off);
    toggles.delete(threadId);
    off.delete(threadId);
    if (choice === true) toggles.add(threadId);
    if (choice === false) off.add(threadId);
    this.set({
      ...this.getSnapshot(),
      [pluginId]: { ...current, toggles, off },
    });
  }

  setDefault(pluginId: string, enabled: boolean): void {
    const current = this.of(pluginId);
    if (current.defaultOn === enabled) return;
    this.set({
      ...this.getSnapshot(),
      [pluginId]: { ...current, defaultOn: enabled },
    });
  }

  setStatus(
    pluginId: string,
    threadId: string,
    status: PluginSessionStatus | null,
  ): void {
    const current = this.of(pluginId);
    if (!status && !(threadId in current.statuses)) return;
    const statuses = { ...current.statuses };
    if (status) statuses[threadId] = status;
    else delete statuses[threadId];
    this.set({ ...this.getSnapshot(), [pluginId]: { ...current, statuses } });
  }
}
