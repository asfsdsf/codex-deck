/**
 * `ctx.state`: small browser-local values per Codex home and plugin, kept in
 * localStorage (or memory when storage is unavailable) and synced across
 * tabs through `storage` events.
 */
import type { ClientState, Json } from "../../plugin-sdk";

export interface StateStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Where cross-tab `storage` events come from (normally `window`). */
export interface StateEventSource {
  addEventListener(
    type: "storage",
    listener: (event: { key: string | null }) => void,
  ): void;
  removeEventListener(
    type: "storage",
    listener: (event: { key: string | null }) => void,
  ): void;
}

export interface PluginStateOptions {
  homeId: string;
  pluginId: string;
  /** Defaults to localStorage, or memory when it cannot be used. */
  storage?: StateStorage | null;
  /** Defaults to `window` in browsers. */
  events?: StateEventSource | null;
}

export interface PluginStateHandle extends ClientState {
  dispose(): void;
}

const PREFIX = "codex-deck.plugin-state";

export function pluginStatePrefix(homeId: string, pluginId: string): string {
  return `${PREFIX}/${encodeURIComponent(homeId)}/${encodeURIComponent(pluginId)}/`;
}

function memoryStorage(): StateStorage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
}

let fallbackStorage: StateStorage | null = null;

/** localStorage when it works, else one shared in-memory store. */
export function defaultStateStorage(): StateStorage {
  try {
    const storage = globalThis.localStorage;
    if (storage) {
      const probe = `${PREFIX}/probe`;
      storage.setItem(probe, "1");
      storage.removeItem(probe);
      return storage;
    }
  } catch {
    // Private mode, disabled storage or a non-browser runtime.
  }
  fallbackStorage ??= memoryStorage();
  return fallbackStorage;
}

function defaultEvents(): StateEventSource | null {
  return typeof window !== "undefined" &&
    typeof window.addEventListener === "function"
    ? (window as unknown as StateEventSource)
    : null;
}

export function createPluginState(
  options: PluginStateOptions,
): PluginStateHandle {
  const storage = options.storage ?? defaultStateStorage();
  const events =
    options.events === undefined ? defaultEvents() : options.events;
  const prefix = pluginStatePrefix(options.homeId, options.pluginId);
  const listeners = new Set<(key: string) => void>();
  let disposed = false;

  const notify = (key: string) => {
    for (const listener of [...listeners]) {
      try {
        listener(key);
      } catch (error) {
        console.error(
          `Plugin state listener of ${options.pluginId} failed:`,
          error,
        );
      }
    }
  };

  const onStorage = (event: { key: string | null }) => {
    if (event.key === null) {
      notify("");
      return;
    }
    if (event.key.startsWith(prefix)) notify(event.key.slice(prefix.length));
  };
  events?.addEventListener("storage", onStorage);

  return {
    get<T = Json>(key: string): T | undefined {
      let raw: string | null = null;
      try {
        raw = storage.getItem(prefix + key);
      } catch {
        return undefined;
      }
      if (raw === null) return undefined;
      try {
        return JSON.parse(raw) as T;
      } catch {
        return undefined;
      }
    },
    set<T = Json>(key: string, value: T | undefined): void {
      if (disposed) return;
      try {
        if (value === undefined) storage.removeItem(prefix + key);
        else storage.setItem(prefix + key, JSON.stringify(value));
      } catch (error) {
        console.error(`Plugin state of ${options.pluginId} not saved:`, error);
        return;
      }
      notify(key);
    },
    subscribe(listener: (key: string) => void) {
      if (disposed) return () => {};
      const entry = (key: string) => listener(key);
      listeners.add(entry);
      return () => {
        listeners.delete(entry);
      };
    },
    dispose() {
      disposed = true;
      listeners.clear();
      events?.removeEventListener("storage", onStorage);
    },
  };
}
