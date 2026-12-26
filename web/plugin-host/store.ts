/**
 * Small external stores for `useSyncExternalStore`: snapshots keep their
 * identity until something changes, and `subscribe`/`getSnapshot` are bound.
 */
import type { ToastInput, ToastTone } from "../../plugin-sdk";

export type Listener = () => void;

export interface Readable<T> {
  subscribe(listener: Listener): () => void;
  getSnapshot(): T;
}

export class ValueStore<T> implements Readable<T> {
  private value: T;
  private readonly listeners = new Set<Listener>();

  constructor(initial: T) {
    this.value = initial;
  }

  readonly getSnapshot = (): T => this.value;

  readonly subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  set(next: T): void {
    if (Object.is(next, this.value)) return;
    this.value = next;
    for (const listener of [...this.listeners]) listener();
  }

  update(fn: (current: T) => T): void {
    this.set(fn(this.value));
  }
}

/** A list of registrations; each `add` returns its own idempotent removal. */
export class EntryStore<E extends { key: string }> extends ValueStore<
  readonly E[]
> {
  constructor() {
    super([]);
  }

  has(key: string): boolean {
    return this.getSnapshot().some((entry) => entry.key === key);
  }

  add(entry: E): () => void {
    if (this.has(entry.key))
      throw new Error(`"${entry.key}" is already registered.`);
    this.update((entries) => [...entries, entry]);
    let removed = false;
    return () => {
      if (removed) return;
      removed = true;
      this.update((entries) => entries.filter((item) => item !== entry));
    };
  }
}

type Snapshots<S extends readonly Readable<unknown>[]> = {
  [K in keyof S]: S[K] extends Readable<infer T> ? T : never;
};

/** A cached projection of other stores; recomputed when an input changes. */
export function derived<S extends readonly Readable<unknown>[], T>(
  sources: [...S],
  compute: (...values: Snapshots<S>) => T,
): Readable<T> {
  let inputs: unknown[] | null = null;
  let value!: T;
  return {
    subscribe(listener) {
      const stops = sources.map((source) => source.subscribe(listener));
      return () => {
        for (const stop of stops) stop();
      };
    },
    getSnapshot() {
      // A store can be read by every row of the conversation several times
      // per render. Allocate a new tuple only when a source has changed.
      let next = inputs ?? [];
      for (let i = 0; i < sources.length; i++) {
        const item = sources[i].getSnapshot();
        if (inputs && next === inputs && !Object.is(item, inputs[i])) {
          next = inputs.slice(0, i);
        }
        if (next !== inputs) next.push(item);
      }
      if (next !== inputs) {
        value = compute(...(next as Snapshots<S>));
        inputs = next;
      }
      return value;
    },
  };
}

export interface DeckToast {
  id: string;
  /** The plugin that raised it; null for the host. */
  pluginId: string | null;
  tone: ToastTone;
  title: string | null;
  message: string;
  /** 0 keeps the toast until it is dismissed. */
  durationMs: number;
  createdAt: number;
}

const TOAST_LIMIT = 5;
const DEFAULT_TOAST_MS = 5_000;
const DEFAULT_ERROR_TOAST_MS = 8_000;

/** Pure toast list; the toast host component runs the dismiss timers. */
export class ToastStore extends ValueStore<readonly DeckToast[]> {
  private nextId = 0;

  constructor(private readonly now: () => number = Date.now) {
    super([]);
  }

  push(input: ToastInput & { pluginId?: string | null }): string {
    const tone: ToastTone = input.tone ?? "info";
    const toast: DeckToast = {
      id: `toast-${++this.nextId}`,
      pluginId: input.pluginId ?? null,
      tone,
      title: input.title?.trim() ? input.title : null,
      message: String(input.message ?? ""),
      durationMs:
        typeof input.durationMs === "number" && input.durationMs >= 0
          ? input.durationMs
          : tone === "error"
            ? DEFAULT_ERROR_TOAST_MS
            : DEFAULT_TOAST_MS,
      createdAt: this.now(),
    };
    this.update((toasts) => [...toasts, toast].slice(-TOAST_LIMIT));
    return toast.id;
  }

  dismiss(id: string): void {
    if (!this.getSnapshot().some((toast) => toast.id === id)) return;
    this.update((toasts) => toasts.filter((toast) => toast.id !== id));
  }
}
