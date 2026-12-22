/**
 * What client modules registered, as stores per contribution kind, plus the
 * server-backed session UI state (toggles and status tips).
 */
import type {
  AiPreset,
  CommandRunInput,
  DeckContext,
  FileViewerProps,
  IconSpec,
  LayoutProps,
  PaneSide,
  PluginSessionStatus,
  PluginSource,
  SessionTipProps,
  SessionToggleIndicator,
  SlotProps,
  UiIsolation,
  UiPiece,
  ViewProps,
} from "../../plugin-sdk";
import type { PluginListResponse } from "../../api/plugins/http-types";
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

/** Package panes are namespaced; built-in pane keys are their bare ids. */
export function paneKey(
  pluginId: string,
  source: PluginSource,
  id: string,
): string {
  return source === "builtin" ? id : `plugin:${pluginId}/${id}`;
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

  readonly sortedPanes: Record<PaneSide, Readable<readonly PluginPaneEntry[]>> =
    {
      left: derived([this.panes.left], byOrder),
      right: derived([this.panes.right], byOrder),
    };
  readonly layout: Record<PaneSide, Readable<PluginLayoutEntry | null>> = {
    left: derived([this.layouts.left], pickLayout),
    right: derived([this.layouts.right], pickLayout),
  };
  readonly sortedSettings = derived([this.settings], (entries) =>
    [...entries].sort(
      (a, b) => a.order - b.order || a.title.localeCompare(b.title),
    ),
  );
  readonly uniqueCommands = derived([this.commands], uniqueCommands);
  readonly sortedFileViewers = derived([this.fileViewers], byOrder);

  private readonly slotViews = new Map<
    string,
    Readable<readonly PluginSlotEntry[]>
  >();

  /** Entries of one slot in render order (a cached store per slot name). */
  slot(name: string): Readable<readonly PluginSlotEntry[]> {
    let view = this.slotViews.get(name);
    if (!view) {
      view = derived([this.slots], (entries) =>
        byOrder(entries.filter((entry) => entry.slot === name)),
      );
      this.slotViews.set(name, view);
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
