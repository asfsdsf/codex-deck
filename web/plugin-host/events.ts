/**
 * Browser side of the plugin event stream. One hub per Codex home follows
 * the `epoch:seq` cursor through the transport, drops events it has already
 * delivered, and fans them out to host and plugin listeners.
 *
 * Per the background-tab rules, the hub unsubscribes while the page is
 * hidden and resumes from its last cursor when the page is shown again. When
 * the server cannot replay the gap (daemon restart, cursor too old) it
 * answers `reset`: the hub then calls the resync listeners and `onReset`
 * (so does the first batch of a hub that started without a cursor).
 */
import type { PluginEvent } from "../../plugin-sdk";
import type { PluginEventsResponse } from "../../api/plugins/http-types";
import type { PluginEventsSubscriptionOptions } from "../transport/types";

export type PluginEventsSubscribe = (
  options: PluginEventsSubscriptionOptions,
) => () => void;

export interface VisibilitySource {
  isVisible(): boolean;
  /** Called whenever visibility may have changed. */
  subscribe(listener: () => void): () => void;
}

/** Page visibility from `document`; always visible outside browsers. */
export function documentVisibility(): VisibilitySource {
  return {
    isVisible: () =>
      typeof document === "undefined" || document.visibilityState !== "hidden",
    subscribe(listener) {
      if (typeof document === "undefined" || typeof window === "undefined")
        return () => {};
      document.addEventListener("visibilitychange", listener);
      window.addEventListener("pageshow", listener);
      return () => {
        document.removeEventListener("visibilitychange", listener);
        window.removeEventListener("pageshow", listener);
      };
    },
  };
}

export interface HubListener {
  /** Plugin listeners skip owner-only events of other plugins; null = host. */
  pluginId: string | null;
  /** Exact name, `"prefix/*"` or `"*"`. */
  type: string;
  listener(event: PluginEvent): void;
}

export interface PluginEventHubOptions {
  subscribe: PluginEventsSubscribe;
  homeId?: string;
  visibility?: VisibilitySource;
  /** The gap could not be replayed: refetch the plugin snapshot. */
  onReset?: () => void;
  onError?: (error: unknown) => void;
  /** Listener failures (logged by default). */
  onListenerError?: (error: unknown, listener: HubListener) => void;
}

export function matchesPluginEventType(type: string, name: string): boolean {
  if (type.endsWith("*")) return name.startsWith(type.slice(0, -1));
  return type === name;
}

export function parsePluginCursor(
  cursor: string | undefined,
): { epoch: string; seq: number } | null {
  if (!cursor) return null;
  const split = cursor.lastIndexOf(":");
  if (split < 0) return null;
  const digits = cursor.slice(split + 1);
  if (!/^\d+$/.test(digits)) return null;
  return { epoch: cursor.slice(0, split), seq: Number(digits) };
}

export class PluginEventHub {
  private cursorValue: string | undefined;
  private position: { epoch: string; seq: number } | null = null;
  private readonly listeners = new Set<HubListener>();
  private readonly resyncListeners = new Set<() => void>();
  private readonly visibility: VisibilitySource;
  private stopVisibility: (() => void) | null = null;
  private unsubscribe: (() => void) | null = null;
  private started = false;
  private disposed = false;

  constructor(private readonly options: PluginEventHubOptions) {
    this.visibility = options.visibility ?? documentVisibility();
  }

  /** The last cursor received (what a resubscription resumes from). */
  get cursor(): string | undefined {
    return this.cursorValue;
  }

  /** Whether the hub currently holds a transport subscription. */
  get connected(): boolean {
    return this.unsubscribe !== null;
  }

  /** Take a snapshot's cursor unless the hub already follows one. */
  adoptCursor(cursor: string | undefined): void {
    if (this.cursorValue !== undefined || !cursor) return;
    this.setCursor(cursor);
  }

  start(): void {
    if (this.started || this.disposed) return;
    this.started = true;
    this.stopVisibility = this.visibility.subscribe(() => this.sync());
    this.sync();
  }

  stop(): void {
    this.started = false;
    this.stopVisibility?.();
    this.stopVisibility = null;
    this.disconnect();
  }

  dispose(): void {
    this.stop();
    this.disposed = true;
    this.listeners.clear();
    this.resyncListeners.clear();
  }

  on(listener: HubListener): () => void {
    if (this.disposed) return () => {};
    const entry = { ...listener };
    this.listeners.add(entry);
    return () => {
      this.listeners.delete(entry);
    };
  }

  onResync(listener: () => void): () => void {
    if (this.disposed) return () => {};
    const entry = () => listener();
    this.resyncListeners.add(entry);
    return () => {
      this.resyncListeners.delete(entry);
    };
  }

  /** Apply one batch from the transport. */
  receive(batch: PluginEventsResponse): void {
    if (this.disposed) return;
    // Without a cursor the hub cannot know what it missed: resync as well.
    if (batch.reset || this.cursorValue === undefined) {
      this.setCursor(batch.cursor);
      this.resync();
      return;
    }
    for (const event of batch.events ?? []) {
      if (this.seen(event)) continue;
      this.position = { epoch: event.epoch, seq: event.seq };
      this.cursorValue = `${event.epoch}:${event.seq}`;
      this.deliver(event);
    }
    const next = parsePluginCursor(batch.cursor);
    // Overlapping requests may answer out of order; never move backwards.
    if (
      next &&
      (!this.position ||
        next.epoch !== this.position.epoch ||
        next.seq >= this.position.seq)
    )
      this.setCursor(batch.cursor);
  }

  private resync(): void {
    for (const listener of [...this.resyncListeners]) {
      try {
        listener();
      } catch (error) {
        console.error("Plugin resync listener failed:", error);
      }
    }
    this.options.onReset?.();
  }

  private setCursor(cursor: string): void {
    this.cursorValue = cursor;
    this.position = parsePluginCursor(cursor);
  }

  private seen(event: PluginEvent): boolean {
    return (
      this.position !== null &&
      event.epoch === this.position.epoch &&
      event.seq <= this.position.seq
    );
  }

  private deliver(event: PluginEvent): void {
    for (const entry of [...this.listeners]) {
      if (!this.listeners.has(entry)) continue;
      if (
        entry.pluginId !== null &&
        event.to !== null &&
        event.to !== entry.pluginId
      )
        continue;
      if (!matchesPluginEventType(entry.type, event.name)) continue;
      try {
        entry.listener(event);
      } catch (error) {
        if (this.options.onListenerError)
          this.options.onListenerError(error, entry);
        else
          console.error(
            `Plugin event listener${entry.pluginId ? ` of ${entry.pluginId}` : ""} failed on ${event.name}:`,
            error,
          );
      }
    }
  }

  private sync(): void {
    if (this.started && !this.disposed && this.visibility.isVisible())
      this.connect();
    else this.disconnect();
  }

  private connect(): void {
    if (this.unsubscribe) return;
    let active = true;
    const stop = this.options.subscribe({
      homeId: this.options.homeId,
      since: () => this.cursorValue,
      onBatch: (batch) => {
        if (active) this.receive(batch);
      },
      onError: (error) => {
        if (active) this.options.onError?.(error);
      },
    });
    this.unsubscribe = () => {
      active = false;
      stop();
    };
  }

  private disconnect(): void {
    const stop = this.unsubscribe;
    this.unsubscribe = null;
    stop?.();
  }
}
