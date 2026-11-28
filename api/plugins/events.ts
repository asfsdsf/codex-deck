/**
 * In-process event bus for the plugin platform.
 *
 * - Observe events are stored in a bounded ring (for cursor replay) and
 *   dispatched asynchronously through one FIFO queue per subscription, so a
 *   listener sees events in seq order and a slow or failing listener never
 *   affects other listeners or the publisher.
 * - Transform chains run sequentially (waterfall); a failing or timed-out
 *   listener is skipped.
 * - Veto chains run sequentially; the first veto wins and a failing listener
 *   fails closed.
 */
import { randomUUID } from "node:crypto";
import { PluginError, toPluginError } from "./errors";
import type {
  ChainOptions,
  Disposer,
  EventCursorPage,
  EventMeta,
  ListenOptions,
  ObserveListener,
  PluginEvent,
  TransformListener,
  TransformMeta,
  VetoListener,
} from "./types";

export const DEFAULT_EVENT_CAPACITY = 2000;
export const DEFAULT_EVENT_MAX_AGE_MS = 15 * 60 * 1000;
export const DEFAULT_EVENT_QUEUE_LIMIT = 1000;
export const DEFAULT_TRANSFORM_TIMEOUT_MS = 120_000;

export type PluginListenerMode = "observe" | "transform" | "veto";

export interface PluginListenerErrorInfo {
  pluginId: string;
  name: string;
  mode: PluginListenerMode;
  error: unknown;
}

export interface PluginEventBusOptions {
  /** Defaults to a random UUID; cursors from another epoch reset. */
  epoch?: string;
  /** Maximum events kept for replay. */
  capacity?: number;
  /** Events older than this are dropped from the replay ring. */
  maxAgeMs?: number;
  /** Maximum queued events per subscription; the oldest is dropped beyond it. */
  queueLimit?: number;
  /** Per transform listener. */
  transformTimeoutMs?: number;
  now?: () => number;
  onListenerError?: (info: PluginListenerErrorInfo) => void;
}

export interface PublishOptions {
  threadId?: string | null;
  /** Owner-only events are delivered to this plugin id only. */
  to?: string | null;
  /** Whether browsers may receive it through the push stream. */
  client?: boolean;
}

export interface TransformStepInfo {
  pluginId: string;
  label: string | null;
}

export interface TransformProgressInfo extends TransformStepInfo {
  detail: string;
}

export interface TransformRunOptions {
  signal?: AbortSignal;
  onProgress?: (info: TransformProgressInfo) => void;
  /** Called before each listener runs. */
  onStep?: (info: TransformStepInfo) => void;
}

export interface TransformResult<V> {
  value: V;
  /** Plugin ids whose listener returned a replacement value, in run order. */
  applied: string[];
}

export interface VetoDecision {
  veto: string;
  pluginId: string;
}

export interface ChainEntry {
  pluginId: string;
  label: string | null;
  order: number;
}

export interface RecentEventsOptions {
  after?: string;
  /** Event name patterns (exact, `"prefix/*"`, or `"*"`); omitted = all. */
  names?: string[];
  /** Owner-only events addressed to this plugin are included. */
  forPlugin?: string | null;
  clientOnly?: boolean;
  threadId?: string;
}

interface Subscription {
  pluginId: string;
  pattern: string;
  threadId: string | undefined;
  listener: ObserveListener<unknown>;
  queue: PluginEvent[];
  draining: boolean;
  active: boolean;
}

interface ChainListener<L> {
  pluginId: string;
  name: string;
  listener: L;
  order: number;
  label: string | null;
  index: number;
  active: boolean;
}

type StepOutcome =
  | { kind: "ok"; value: unknown }
  | { kind: "error"; error: unknown }
  | { kind: "canceled" };

/** `"*"` matches everything, `"turn/*"` matches names starting with `"turn/"`. */
export function matchesEventPattern(pattern: string, name: string): boolean {
  if (pattern.endsWith("*")) return name.startsWith(pattern.slice(0, -1));
  return pattern === name;
}

/** Parse an `"<epoch>:<seq>"` cursor; returns null when malformed. */
export function parseEventCursor(
  cursor: string,
): { epoch: string; seq: number } | null {
  const split = cursor.lastIndexOf(":");
  if (split < 0) return null;
  const digits = cursor.slice(split + 1);
  if (!/^\d+$/.test(digits)) return null;
  const seq = Number(digits);
  if (!Number.isSafeInteger(seq)) return null;
  return { epoch: cursor.slice(0, split), seq };
}

function positive(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : fallback;
}

function isVetoResult(value: unknown): value is { veto: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { veto?: unknown }).veto === "string"
  );
}

function noop(): void {}

function clearChains(chains: Map<string, ChainListener<unknown>[]>): void {
  for (const list of chains.values()) {
    for (const entry of list) entry.active = false;
  }
  chains.clear();
}

export class PluginEventBus {
  readonly epoch: string;
  private readonly capacity: number;
  private readonly maxAgeMs: number;
  private readonly queueLimit: number;
  private readonly transformTimeoutMs: number;
  private readonly now: () => number;
  private readonly onListenerError: (info: PluginListenerErrorInfo) => void;
  private lastSeq = 0;
  private ring: PluginEvent[] = [];
  private readonly subscriptions = new Set<Subscription>();
  private readonly transforms = new Map<
    string,
    ChainListener<TransformListener<unknown>>[]
  >();
  private readonly vetoes = new Map<
    string,
    ChainListener<VetoListener<unknown>>[]
  >();
  private registrations = 0;
  private readonly drains = new Set<Promise<void>>();
  private disposed = false;

  constructor(options: PluginEventBusOptions = {}) {
    this.epoch = options.epoch ?? randomUUID();
    this.capacity = Math.floor(
      positive(options.capacity, DEFAULT_EVENT_CAPACITY),
    );
    this.maxAgeMs = positive(options.maxAgeMs, DEFAULT_EVENT_MAX_AGE_MS);
    this.queueLimit = Math.floor(
      positive(options.queueLimit, DEFAULT_EVENT_QUEUE_LIMIT),
    );
    this.transformTimeoutMs = positive(
      options.transformTimeoutMs,
      DEFAULT_TRANSFORM_TIMEOUT_MS,
    );
    this.now = options.now ?? Date.now;
    this.onListenerError = options.onListenerError ?? noop;
  }

  cursor(): string {
    return `${this.epoch}:${this.lastSeq}`;
  }

  /* ---------------------------------------------------------------- */
  /* Observe events                                                   */
  /* ---------------------------------------------------------------- */

  publish(
    name: string,
    payload: unknown,
    options: PublishOptions = {},
  ): PluginEvent {
    const event: PluginEvent = {
      name,
      // After dispose nothing is stored, so the sequence does not advance.
      seq: this.lastSeq + 1,
      epoch: this.epoch,
      at: this.now(),
      payload,
      threadId: options.threadId ?? null,
      to: options.to ?? null,
      client: options.client === true,
    };
    if (this.disposed) return event;

    this.lastSeq = event.seq;
    this.ring.push(event);
    if (this.ring.length > this.capacity) {
      this.ring.splice(0, this.ring.length - this.capacity);
    }
    this.pruneExpired();

    for (const subscription of [...this.subscriptions]) {
      if (this.delivers(subscription, event)) {
        this.enqueue(subscription, event);
      }
    }
    return event;
  }

  subscribe(
    pluginId: string,
    pattern: string,
    listener: ObserveListener<unknown>,
    options: ListenOptions = {},
  ): Disposer {
    if (this.disposed) return noop;
    const subscription: Subscription = {
      pluginId,
      pattern,
      threadId: options.threadId,
      listener,
      queue: [],
      draining: false,
      active: true,
    };
    this.subscriptions.add(subscription);
    return () => {
      subscription.active = false;
      subscription.queue.length = 0;
      this.subscriptions.delete(subscription);
    };
  }

  /** Replay retained events after a cursor. */
  recent(options: RecentEventsOptions = {}): EventCursorPage {
    const cursor = this.cursor();
    if (options.after === undefined) {
      return { events: [], cursor, reset: false };
    }
    this.pruneExpired();
    const parsed = parseEventCursor(options.after);
    const oldestSeq =
      this.ring.length > 0 ? this.ring[0].seq : this.lastSeq + 1;
    if (
      !parsed ||
      parsed.epoch !== this.epoch ||
      parsed.seq < oldestSeq - 1 ||
      parsed.seq > this.lastSeq
    ) {
      return { events: [], cursor, reset: true };
    }

    const { names, clientOnly, threadId } = options;
    const forPlugin = options.forPlugin ?? null;
    const events = this.ring.filter(
      (event) =>
        event.seq > parsed.seq &&
        (names === undefined ||
          names.some((pattern) => matchesEventPattern(pattern, event.name))) &&
        (event.to === null || event.to === forPlugin) &&
        (clientOnly !== true || event.client) &&
        (threadId === undefined || event.threadId === threadId),
    );
    return { events, cursor, reset: false };
  }

  /* ---------------------------------------------------------------- */
  /* Transform and veto chains                                        */
  /* ---------------------------------------------------------------- */

  registerTransform(
    pluginId: string,
    name: string,
    listener: TransformListener<unknown>,
    options?: ChainOptions,
  ): Disposer {
    return this.register(this.transforms, pluginId, name, listener, options);
  }

  registerVeto(
    pluginId: string,
    name: string,
    listener: VetoListener<unknown>,
    options?: ChainOptions,
  ): Disposer {
    return this.register(this.vetoes, pluginId, name, listener, options);
  }

  /** The registered chain in run order. */
  chain(name: string, mode: "transform" | "veto"): ChainEntry[] {
    const entries: ChainListener<unknown>[] =
      mode === "transform"
        ? this.ordered(this.transforms, name)
        : this.ordered(this.vetoes, name);
    return entries.map((entry) => ({
      pluginId: entry.pluginId,
      label: entry.label,
      order: entry.order,
    }));
  }

  async transform<V>(
    name: string,
    value: V,
    options: TransformRunOptions = {},
  ): Promise<TransformResult<V>> {
    const { signal } = options;
    if (signal?.aborted) throw canceled(name);
    let current = value;
    const applied: string[] = [];
    for (const entry of this.ordered(this.transforms, name)) {
      if (signal?.aborted) throw canceled(name);
      if (!entry.active) continue;
      const step: TransformStepInfo = {
        pluginId: entry.pluginId,
        label: entry.label,
      };
      this.callSafely(() => options.onStep?.(step));
      const outcome = await this.runTransformStep(entry, current, options);
      if (outcome.kind === "canceled") throw canceled(name);
      if (outcome.kind === "error") {
        this.report({
          pluginId: entry.pluginId,
          name,
          mode: "transform",
          error: outcome.error,
        });
        continue;
      }
      if (outcome.value !== undefined) {
        current = outcome.value as V;
        applied.push(entry.pluginId);
      }
    }
    return { value: current, applied };
  }

  async veto(name: string, payload: unknown): Promise<VetoDecision | null> {
    for (const entry of this.ordered(this.vetoes, name)) {
      if (!entry.active) continue;
      let result: unknown;
      try {
        result = await entry.listener(payload);
      } catch (error) {
        this.report({ pluginId: entry.pluginId, name, mode: "veto", error });
        return {
          veto: `${entry.pluginId} veto check failed: ${toPluginError(error).message}`,
          pluginId: entry.pluginId,
        };
      }
      if (isVetoResult(result)) {
        return { veto: result.veto, pluginId: entry.pluginId };
      }
    }
    return null;
  }

  /** Stop all queues and drop every subscription and chain listener. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const subscription of this.subscriptions) {
      subscription.active = false;
      subscription.queue.length = 0;
    }
    this.subscriptions.clear();
    clearChains(this.transforms);
    clearChains(this.vetoes);
  }

  /* ---------------------------------------------------------------- */
  /* Internals                                                        */
  /* ---------------------------------------------------------------- */

  private pruneExpired(): void {
    const cutoff = this.now() - this.maxAgeMs;
    let drop = 0;
    while (drop < this.ring.length && this.ring[drop].at < cutoff) drop += 1;
    if (drop > 0) this.ring.splice(0, drop);
  }

  private delivers(subscription: Subscription, event: PluginEvent): boolean {
    if (!subscription.active) return false;
    if (event.to !== null && event.to !== subscription.pluginId) return false;
    if (
      subscription.threadId !== undefined &&
      event.threadId !== subscription.threadId
    ) {
      return false;
    }
    return matchesEventPattern(subscription.pattern, event.name);
  }

  private enqueue(subscription: Subscription, event: PluginEvent): void {
    subscription.queue.push(event);
    if (subscription.queue.length > this.queueLimit) {
      const dropped = subscription.queue.shift() as PluginEvent;
      const info: PluginListenerErrorInfo = {
        pluginId: subscription.pluginId,
        name: dropped.name,
        mode: "observe",
        error: new PluginError(
          "busy",
          `event queue overflow: dropped ${dropped.name} #${dropped.seq}`,
          { seq: dropped.seq, queueLimit: this.queueLimit },
        ),
      };
      // Reported outside publish so error handlers cannot re-enter it.
      queueMicrotask(() => this.report(info));
    }
    if (!subscription.draining) {
      subscription.draining = true;
      const drained = new Promise<void>((resolve) =>
        queueMicrotask(() => void this.drain(subscription).finally(resolve)),
      );
      this.drains.add(drained);
      void drained.finally(() => this.drains.delete(drained));
    }
  }

  /** Resolve once every queued observe event has been delivered. */
  async idle(): Promise<void> {
    while (this.drains.size) await Promise.all([...this.drains]);
  }

  private async drain(subscription: Subscription): Promise<void> {
    try {
      while (subscription.active && subscription.queue.length > 0) {
        const event = subscription.queue.shift() as PluginEvent;
        const meta: EventMeta = {
          name: event.name,
          seq: event.seq,
          epoch: event.epoch,
          at: event.at,
        };
        try {
          await subscription.listener(event.payload, meta);
        } catch (error) {
          this.report({
            pluginId: subscription.pluginId,
            name: event.name,
            mode: "observe",
            error,
          });
        }
      }
    } finally {
      subscription.draining = false;
    }
  }

  private register<L>(
    chains: Map<string, ChainListener<L>[]>,
    pluginId: string,
    name: string,
    listener: L,
    options: ChainOptions = {},
  ): Disposer {
    if (this.disposed) return noop;
    const entry: ChainListener<L> = {
      pluginId,
      name,
      listener,
      order:
        typeof options.order === "number" && Number.isFinite(options.order)
          ? options.order
          : 0,
      label: options.label ?? null,
      index: this.registrations++,
      active: true,
    };
    const list = chains.get(name) ?? [];
    list.push(entry);
    chains.set(name, list);
    return () => {
      if (!entry.active) return;
      entry.active = false;
      const remaining = (chains.get(name) ?? []).filter(
        (item) => item !== entry,
      );
      if (remaining.length > 0) chains.set(name, remaining);
      else chains.delete(name);
    };
  }

  private ordered<L>(
    chains: Map<string, ChainListener<L>[]>,
    name: string,
  ): ChainListener<L>[] {
    return [...(chains.get(name) ?? [])].sort(
      (a, b) => a.order - b.order || a.index - b.index,
    );
  }

  private runTransformStep(
    entry: ChainListener<TransformListener<unknown>>,
    value: unknown,
    options: TransformRunOptions,
  ): Promise<StepOutcome> {
    const outer = options.signal;
    const controller = new AbortController();
    return new Promise<StepOutcome>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const onAbort = () => {
        controller.abort(outer?.reason);
        finish({ kind: "canceled" });
      };
      const finish = (outcome: StepOutcome) => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        outer?.removeEventListener("abort", onAbort);
        resolve(outcome);
      };
      timer = setTimeout(() => {
        const error = new PluginError(
          "timeout",
          `${entry.pluginId} transform for ${entry.name} timed out after ${this.transformTimeoutMs}ms`,
        );
        controller.abort(error);
        finish({ kind: "error", error });
      }, this.transformTimeoutMs);
      outer?.addEventListener("abort", onAbort, { once: true });

      const meta: TransformMeta = {
        signal: controller.signal,
        progress: (detail: string) => {
          if (settled) return;
          this.callSafely(() =>
            options.onProgress?.({
              pluginId: entry.pluginId,
              label: entry.label,
              detail: String(detail),
            }),
          );
        },
      };
      let result: unknown;
      try {
        result = entry.listener(value, meta);
      } catch (error) {
        finish({ kind: "error", error });
        return;
      }
      Promise.resolve(result).then(
        (next) => finish({ kind: "ok", value: next }),
        (error: unknown) => finish({ kind: "error", error }),
      );
    });
  }

  private report(info: PluginListenerErrorInfo): void {
    this.callSafely(() => this.onListenerError(info));
  }

  private callSafely(fn: () => void): void {
    try {
      fn();
    } catch {
      // Callbacks must never break dispatch or the caller.
    }
  }
}

function canceled(name: string): PluginError {
  return new PluginError("canceled", `${name} transform was canceled`);
}
