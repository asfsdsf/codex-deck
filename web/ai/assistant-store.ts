import { ValueStore } from "../plugin-host/store";
import {
  assistantKey,
  messageOf,
  type AiLaunch,
  type AiProposal,
} from "./assistant";

export type AiNavigationGuard = (proceed: () => void) => void;
type ReviewState =
  | { status: "applying" }
  | { status: "applied" | "failed"; message: string };

/** Ephemeral state for one plugin registry. Session bindings live on the host. */
export class AssistantStore extends ValueStore<AiLaunch | null> {
  private readonly guards = new Set<AiNavigationGuard>();
  private readonly selections = new Map<string, Promise<string | null>>();
  /** Window dimensions are a display preference for this page only. */
  readonly windowSizes: Partial<
    Record<"mobile" | "desktop", { width: number; height: number }>
  > = {};
  readonly reviews = new ValueStore<ReadonlyMap<string, ReviewState>>(
    new Map(),
  );

  constructor() {
    super(null);
  }

  toggle(launch: AiLaunch) {
    const current = this.getSnapshot();
    const same =
      current &&
      current.trigger === launch.trigger &&
      assistantKey(current) === assistantKey(launch);
    this.set(same ? null : launch);
  }

  /** Rapid changes and immediate reopens see writes in click order. No
   * destination is cached in the browser after the request completes. */
  async destination(key: string, call: () => Promise<string | null>) {
    const previous = this.selections.get(key);
    const work = previous ? previous.then(call, call) : call();
    this.selections.set(key, work);
    try {
      return await work;
    } finally {
      if (this.selections.get(key) === work) this.selections.delete(key);
    }
  }

  guardNavigation(guard: AiNavigationGuard) {
    this.guards.add(guard);
    return () => {
      this.guards.delete(guard);
    };
  }

  /** Ask the currently open dialogs, including those opened after the assistant. */
  navigate(openSession: () => void) {
    this.set(null);
    let proceed = openSession;
    for (const guard of this.guards) {
      const next = proceed;
      proceed = () => guard(next);
    }
    proceed();
  }

  /** Closing and reopening a window cannot trigger the same reviewed write twice. */
  async apply(id: string, { action, args }: AiProposal, launch: AiLaunch) {
    const current = this.reviews.getSnapshot().get(id);
    if (current && current.status !== "failed") return;
    this.remember(id, { status: "applying" });
    try {
      const message = await action.run(args, launch.context);
      this.remember(id, { status: "applied", message: message || "Applied." });
    } catch (cause) {
      this.remember(id, { status: "failed", message: messageOf(cause) });
    }
  }

  private remember(id: string, state: ReviewState) {
    const recent = new Map(this.reviews.getSnapshot());
    recent.set(id, state);
    if (recent.size > 100) {
      for (const [key, entry] of recent) {
        if (key !== id && entry.status !== "applying") {
          recent.delete(key);
          break;
        }
      }
    }
    this.reviews.set(recent);
  }
}
