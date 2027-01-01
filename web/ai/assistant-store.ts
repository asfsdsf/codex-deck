import type { SendCodexMessageResponse } from "@codex-deck/api";
import type { AiInputTarget, AiSessionView } from "../../plugin-sdk";
import { parseAsyncQuestionReply } from "../async-question-reply";
import type { PendingUserMessage } from "../pending-user-messages";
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

type Destination = Pick<AiSessionView, "homeId" | "session">;
type PendingAnswer = PendingUserMessage & Destination;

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
  readonly pendingAnswers = new ValueStore<readonly PendingAnswer[]>([]);
  /** Keep Undo local to the field across automatic close. Built-in buttons
   * remount when a reused textarea starts editing a different record. */
  readonly inputUndo = new WeakMap<
    HTMLElement,
    { element: AiInputTarget["element"]; before: string; after: string }
  >();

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

  /** A steer is acknowledged before it appears in the conversation. Keep it
   * across assistant refreshes and reopens, even if the stream wins the race. */
  async sendAnswer(
    { homeId, session }: Destination,
    text: string,
    send: () => Promise<SendCodexMessageResponse>,
  ) {
    // One submission contains all the answers for a single tool call.
    const pendingId = parseAsyncQuestionReply(text)?.[0].questionItemId;
    if (!pendingId) throw new Error("Missing question ID.");
    const answers = this.pendingAnswers;
    if (
      answers
        .getSnapshot()
        .some(
          (entry) =>
            entry.homeId === homeId &&
            entry.session === session &&
            entry.pendingId === pendingId,
        )
    )
      return;
    const pending: PendingAnswer = {
      homeId,
      session,
      pendingId,
      text,
      images: [],
      status: "sending",
    };
    answers.update((entries) => [...entries, pending]);
    try {
      const { steered, turnId } = await send();
      answers.update((entries) =>
        entries.map((entry) =>
          entry === pending
            ? {
                ...entry,
                status: "awaiting_confirmation",
                steered,
                turnId: steered ? null : turnId,
              }
            : entry,
        ),
      );
    } catch (error) {
      answers.update((entries) => entries.filter((entry) => entry !== pending));
      throw error;
    }
  }

  confirmAnswers({ homeId, session }: Destination, history: string[]) {
    const confirmed = new Set(
      history.flatMap(
        (text) =>
          parseAsyncQuestionReply(text)?.map((reply) => reply.questionItemId) ??
          [],
      ),
    );
    this.pendingAnswers.update((entries) => {
      const remaining = entries.filter(
        (entry) =>
          entry.homeId !== homeId ||
          entry.session !== session ||
          !confirmed.has(entry.pendingId),
      );
      return remaining.length === entries.length ? entries : remaining;
    });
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
