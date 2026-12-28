/**
 * `sessions`: read access to user sessions plus guarded submissions, the only
 * way a plugin may act on a user session (answer a failed last turn).
 */
import { randomUUID } from "node:crypto";
import { PluginError, toPluginError } from "../errors";
import type { PluginCaller, PluginContext } from "../types";
import { bridgeTarget } from "./bridge";
import { RolloutReader } from "./rollouts";
import { readTree } from "./tree";
import type {
  CoreDeps,
  CoreTurnEndStatus,
  CoreTurnError,
  GuardedAction,
  GuardedPhase,
  GuardedSubmission,
  SessionItemsOptions,
  SessionState,
  SessionSummary,
  SessionTurn,
  SessionTurnEnd,
  SessionsService,
  TurnsOptions,
} from "./types";
import {
  KeyedLock,
  MAX_MESSAGE_LENGTH,
  attemptSend,
  canceledIfAborted,
  idFrom,
  identifier,
  isTurnEnd,
  keyPart,
  limitFrom,
  pluginCaller,
  record,
  sanitizeTurns,
  type SendOutcome,
} from "./util";

/** Events after which a decision based on an older state must not act. */
/** Manual-action kind the toggle route uses (PLUGIN_TOGGLE_ACTION in http-routes.ts). */
const PLUGIN_TOGGLE_KIND = "plugin-toggle";

const REVISION_EVENTS = [
  "session/manual-action",
  "plugin/toggle-changed",
  "thread/status-changed",
  "thread/interactions-changed",
  "thread/queue-changed",
  "codex-deck.agents/turn-started",
  "codex-deck.agents/permission-requested",
] as const;

const TURN_END_EVENTS = {
  "turn/completed": "completed",
  "turn/failed": "failed",
  "turn/interrupted": "interrupted",
} as const satisfies Record<string, CoreTurnEndStatus>;

function revisionThread(name: string, payload: unknown): string | null {
  const value = (payload ?? {}) as {
    threadId?: unknown;
    status?: unknown;
    pending?: unknown;
  };
  if (typeof value.threadId !== "string" || !value.threadId) return null;
  if (name === "thread/status-changed")
    return value.status === "active" ? value.threadId : null;
  if (name === "thread/interactions-changed")
    return value.pending === true ? value.threadId : null;
  return (REVISION_EVENTS as readonly string[]).includes(name)
    ? value.threadId
    : null;
}

/**
 * Per-thread revisions `${bootId}:${epoch}`. Listeners apply events as they
 * are delivered; every read also replays the bus ring synchronously, so an
 * event published just before a guard check is never missed.
 */
export class RevisionTracker {
  private readonly bootId = randomUUID();
  private readonly epochs = new Map<string, number>();
  private readonly applied = new Set<number>();
  private cursor: string;

  constructor(private readonly events: PluginContext["events"]) {
    this.cursor = events.recent().cursor;
  }

  /** Apply one bus event; idempotent by sequence number. */
  apply(name: string, payload: unknown, seq: number): void {
    const threadId = revisionThread(name, payload);
    if (!threadId || this.applied.has(seq)) return;
    this.applied.add(seq);
    if (this.applied.size > 8192) {
      let drop = 4096;
      for (const value of this.applied) {
        this.applied.delete(value);
        if (--drop === 0) break;
      }
    }
    this.epochs.set(threadId, (this.epochs.get(threadId) ?? 0) + 1);
  }

  revision(threadId: string): string {
    const page = this.events.recent({
      after: this.cursor,
      names: [...REVISION_EVENTS],
    });
    this.cursor = page.cursor;
    for (const event of page.events)
      this.apply(event.name, event.payload, event.seq);
    return `${this.bootId}:${this.epochs.get(threadId) ?? 0}`;
  }
}

interface StoredIntent {
  requestId: string;
  pluginId: string;
  threadId: string;
  expectedTurnId: string;
  action: GuardedAction;
  text: string | null;
  revision: string;
  expiresAt: number;
  phase: GuardedPhase;
  turnId: string | null;
  createdAt: number;
  updatedAt: number;
}

interface StoredTurnEnd {
  threadId: string;
  turnId: string;
  status: CoreTurnEndStatus;
  at: number;
  error: CoreTurnError | null;
}

interface StoredManualAction {
  threadId: string;
  kind: string;
  at: number;
}

const intentKey = (pluginId: string, requestId: string) =>
  `intent/${keyPart(pluginId, requestId)}`;
const failedTurnKey = (threadId: string, turnId: string) =>
  `failed/${keyPart(threadId, turnId)}`;
const manualKey = (threadId: string) => `manual/${keyPart(threadId)}`;
const endKey = (threadId: string) => `end/${keyPart(threadId)}`;

/**
 * Whether history shows the intent as the turn right after its failed turn.
 * A compaction turn has no user text (its contextCompaction item appears only
 * once it succeeds); a manual turn always has some.
 */
function submittedBy(intent: StoredIntent, turn: SessionTurn | undefined) {
  return (
    !!turn &&
    (intent.action === "compact"
      ? turn.compaction || !turn.userText.trim()
      : turn.userText.trim() === (intent.text ?? "continue").trim())
  );
}

function publicIntent(intent: StoredIntent): GuardedSubmission {
  return {
    requestId: intent.requestId,
    threadId: intent.threadId,
    expectedTurnId: intent.expectedTurnId,
    action: intent.action,
    text: intent.text,
    phase: intent.phase,
    turnId: intent.turnId,
    createdAt: intent.createdAt,
    updatedAt: intent.updatedAt,
  };
}

const optionalString = (value: unknown) =>
  typeof value === "string" && value ? value : null;

export class CoreSessions {
  readonly revisions: RevisionTracker;
  private readonly lock = new KeyedLock();
  private readonly rollouts: RolloutReader;

  constructor(
    private readonly ctx: PluginContext,
    private readonly deps: CoreDeps,
  ) {
    this.revisions = new RevisionTracker(ctx.events);
    this.rollouts = new RolloutReader(() => ctx.home.path, deps);
  }

  /** Subscribe to the events that drive revisions and turn-end records. */
  listen(): void {
    const { ctx, deps } = this;
    for (const name of REVISION_EVENTS)
      ctx.on(name, async (payload, meta) => {
        this.revisions.apply(name, payload, meta.seq);
        const value = payload as {
          threadId?: unknown;
          kind?: unknown;
          enabled?: unknown;
        };
        if (typeof value?.threadId !== "string") return;
        // A plugin toggle invalidates pending submissions (revision) but is not
        // user work on the thread, so it must not hide an earlier failure.
        if (
          name === "session/manual-action" &&
          value.kind !== PLUGIN_TOGGLE_KIND
        )
          await ctx.storage.set<StoredManualAction>(manualKey(value.threadId), {
            threadId: value.threadId,
            kind: typeof value.kind === "string" ? value.kind : "unknown",
            at: meta.at,
          });
        if (
          name === "plugin/toggle-changed" &&
          value.enabled === true &&
          !value.threadId.includes("/")
        )
          await deps.watchSession?.(value.threadId);
      });
    for (const [name, status] of Object.entries(TURN_END_EVENTS))
      ctx.on(name, async (payload, meta) => {
        const value = payload as {
          threadId?: unknown;
          turnId?: unknown;
          at?: unknown;
          error?: CoreTurnError | null;
        };
        if (
          typeof value?.threadId !== "string" ||
          typeof value.turnId !== "string"
        )
          return;
        const threadId = value.threadId;
        const turnId = value.turnId;
        const at = typeof value.at === "number" ? value.at : meta.at;
        await ctx.storage.update<StoredTurnEnd>(
          endKey(threadId),
          (current) => ({
            threadId,
            turnId,
            status,
            // The first report of a turn's end keeps its timestamp.
            at: current?.turnId === turnId ? current.at : at,
            error: value.error ?? null,
          }),
        );
      });
  }

  forCaller(caller: PluginCaller): SessionsService {
    const threadId = (thread: unknown, codexOnly = false) => {
      const id = idFrom(thread, "threadId");
      if (this.agentSessions(id, caller.pluginId) && codexOnly)
        throw new PluginError(
          "invalid-input",
          "This operation requires a Codex thread.",
        );
      return id;
    };
    return {
      list: async (options) => this.list(options),
      state: async (thread) => this.state(threadId(thread)),
      turns: async (thread, options) => {
        const input = (
          thread && typeof thread === "object" ? thread : (options ?? {})
        ) as TurnsOptions;
        return this.turns(threadId(thread), input);
      },
      lastTurnEnd: async (thread) => this.lastTurnEnd(threadId(thread)),
      items: async (thread, options) => {
        // Browsers send one object; their second argument is call metadata.
        const input = (
          thread && typeof thread === "object" ? thread : (options ?? {})
        ) as SessionItemsOptions;
        return this.rollouts.items(threadId(thread, true), input);
      },
      tree: async (thread) =>
        readTree(this.ctx.home.path, threadId(thread, true), () =>
          this.deps.codexFacade(),
        ),
      submitGuarded: async (input) =>
        this.submitGuarded(pluginCaller(caller), input),
      submission: async (request) =>
        this.submission(pluginCaller(caller), idFrom(request, "requestId")),
      abandon: async (request) =>
        this.abandon(pluginCaller(caller), idFrom(request, "requestId")),
    };
  }

  /* ---------------------------------------------------------------- */
  /* Reads                                                            */
  /* ---------------------------------------------------------------- */

  /** Agent keys belong to the main home and must never reach Codex. */
  private agentSessions(threadId: string, pluginId?: string | null) {
    const { kind } = bridgeTarget(threadId);
    if (kind === "codex") return;
    if (kind !== "agent")
      throw new PluginError(
        "invalid-input",
        "Chat sessions use the bridge service.",
      );
    if (
      pluginId &&
      this.deps.bridge?.enabledFor &&
      !this.deps.bridge.enabledFor(pluginId, kind)
    )
      throw new PluginError(
        "not-permitted",
        "This plugin is not enabled for agent homes.",
      );
    if (!this.deps.agentSessions)
      throw new PluginError(
        "service-unavailable",
        "Agent sessions run in the main home.",
      );
    return this.deps.agentSessions;
  }

  private readSession(threadId: string) {
    const agent = this.agentSessions(threadId);
    return agent
      ? agent.readPluginSession(threadId)
      : this.deps.readSession(threadId);
  }

  async list(options: unknown = {}): Promise<SessionSummary[]> {
    const input =
      options === undefined || options === null
        ? {}
        : record(options, "options");
    const updatedSince = input.updatedSince;
    if (
      updatedSince !== undefined &&
      (typeof updatedSince !== "number" || !Number.isFinite(updatedSince))
    )
      throw new PluginError("invalid-input", "updatedSince must be a number.");
    const cwd = input.cwd;
    if (cwd !== undefined && typeof cwd !== "string")
      throw new PluginError("invalid-input", "cwd must be a string.");
    const limit = limitFrom(input.limit);
    const sessions = await this.deps.listSessions({
      ...(updatedSince === undefined ? {} : { updatedSince }),
      ...(cwd === undefined ? {} : { cwd }),
      limit,
    });
    return sessions
      .filter(
        (session) =>
          (updatedSince === undefined || session.updatedAt >= updatedSince) &&
          (cwd === undefined || session.cwd === cwd),
      )
      .sort((left, right) => right.updatedAt - left.updatedAt)
      .slice(0, limit)
      .map((session) => ({
        threadId: session.threadId,
        title: session.title,
        cwd: session.cwd,
        createdAt: session.createdAt ?? null,
        updatedAt: session.updatedAt,
      }));
  }

  async state(threadId: string): Promise<SessionState> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const revision = this.revisions.revision(threadId);
      const raw = await this.readSession(threadId);
      if (this.revisions.revision(threadId) !== revision) continue;
      const [manual, end] = await Promise.all([
        this.ctx.storage.get<StoredManualAction>(manualKey(threadId)),
        this.ctx.storage.get<StoredTurnEnd>(endKey(threadId)),
      ]);
      const turns = sanitizeTurns(raw?.turns);
      const latest = turns.at(-1);
      if (
        latest &&
        end &&
        end.value.turnId === latest.id &&
        end.value.status === latest.status
      ) {
        latest.completedAt ??= end.value.at;
        latest.error ??= end.value.error;
      }
      // Fields are copied one by one: the snapshot's rollout path stays here.
      return {
        threadId,
        cwd: optionalString(raw?.cwd),
        codexHome: optionalString(raw?.codexHome),
        interactive: raw?.interactive === true,
        activeTurnId: optionalString(raw?.activeTurnId),
        pendingInteraction: raw?.pendingInteraction !== false,
        queuedMessages: raw?.queuedMessages !== false,
        revision,
        manualActionAt: manual?.value.at ?? 0,
        turns,
      };
    }
    throw new PluginError(
      "conflict",
      "The session kept changing while its state was read; try again.",
    );
  }

  async turns(threadId: string, options: TurnsOptions): Promise<SessionTurn[]> {
    const limit = limitFrom(options.limit);
    const { turns } = await this.state(threadId);
    let start = 0;
    if (options.afterTurnId !== undefined && options.afterTurnId !== null) {
      const afterTurnId = identifier(options.afterTurnId, "afterTurnId");
      const index = turns.findIndex((turn) => turn.id === afterTurnId);
      if (index < 0)
        throw new PluginError(
          "not-found",
          `Turn ${afterTurnId} is not in the session history.`,
        );
      start = index + 1;
    }
    if (options.latest === true) start = Math.max(start, turns.length - limit);
    return turns.slice(start, start + limit);
  }

  async lastTurnEnd(threadId: string): Promise<SessionTurnEnd | null> {
    const [{ turns }, stored] = await Promise.all([
      this.state(threadId),
      this.ctx.storage.get<StoredTurnEnd>(endKey(threadId)),
    ]);
    const latest = turns.at(-1);
    const end = stored?.value;
    // A live end event can arrive before history shows the turn as ended.
    if (end && latest?.id === end.turnId && !isTurnEnd(latest.status))
      return {
        threadId,
        turnId: end.turnId,
        status: end.status,
        at: end.at,
        error: end.error,
      };
    const ended = [...turns].reverse().find((turn) => isTurnEnd(turn.status));
    if (!ended) return null;
    return {
      threadId,
      turnId: ended.id,
      status: ended.status as CoreTurnEndStatus,
      at: ended.completedAt,
      error: ended.error,
    };
  }

  /* ---------------------------------------------------------------- */
  /* Guarded submissions                                              */
  /* ---------------------------------------------------------------- */

  private async loadIntent(
    pluginId: string,
    requestId: string,
  ): Promise<StoredIntent | null> {
    return (
      (await this.ctx.storage.get<StoredIntent>(intentKey(pluginId, requestId)))
        ?.value ?? null
    );
  }

  private async saveIntent(intent: StoredIntent): Promise<void> {
    intent.updatedAt = Date.now();
    await this.ctx.storage.set(
      intentKey(intent.pluginId, intent.requestId),
      intent,
    );
  }

  /** Settle an unconfirmed intent (or a missing turn id) from history. */
  private async reconcile(intent: StoredIntent): Promise<StoredIntent> {
    if (intent.phase === "abandoned") return intent;
    if (intent.phase === "accepted" && intent.turnId) return intent;
    const turns = sanitizeTurns(
      (await this.readSession(intent.threadId))?.turns,
    );
    const index = turns.findIndex((turn) => turn.id === intent.expectedTurnId);
    const next = index >= 0 ? turns[index + 1] : undefined;
    if (!next || !submittedBy(intent, next)) return intent;
    intent.phase = "accepted";
    intent.turnId = next.id;
    await this.saveIntent(intent);
    return intent;
  }

  /**
   * Whether the last turn is a completed compaction that the caller's own
   * guarded compaction of the failed turn just before it started: the caller
   * may follow it with one message (compact, then continue).
   */
  private async ownCompaction(
    pluginId: string,
    threadId: string,
    turns: SessionTurn[],
  ): Promise<boolean> {
    const last = turns.at(-1);
    const failed = turns.at(-2);
    if (last?.status !== "completed" || failed?.status !== "failed")
      return false;
    const index = await this.ctx.storage.get<{
      pluginId: string;
      requestId: string;
    }>(failedTurnKey(threadId, failed.id));
    if (index?.value.pluginId !== pluginId) return false;
    const intent = await this.loadIntent(pluginId, index.value.requestId);
    if (intent?.action !== "compact") return false;
    const settled = await this.reconcile(intent);
    return settled.phase === "accepted" && settled.turnId === last.id;
  }

  async submitGuarded(
    pluginId: string,
    input: unknown,
  ): Promise<GuardedSubmission> {
    const params = record(input, "input");
    const threadId = identifier(params.threadId, "threadId");
    const requestId = identifier(params.requestId, "requestId");
    const expectedTurnId = identifier(params.expectedTurnId, "expectedTurnId");
    const action = params.action ?? "message";
    const agent = this.agentSessions(threadId, pluginId);
    if (agent && action === "compact")
      throw new PluginError(
        "invalid-input",
        "Agent sessions do not support guarded compaction.",
      );
    if (action !== "message" && action !== "compact")
      throw new PluginError(
        "invalid-input",
        'action must be "message" or "compact".',
      );
    let text: string | null = null;
    if (action === "message") {
      const value = params.text ?? "continue";
      if (
        typeof value !== "string" ||
        !value.trim() ||
        value.length > MAX_MESSAGE_LENGTH
      )
        throw new PluginError(
          "invalid-input",
          `text must be a nonempty message of at most ${MAX_MESSAGE_LENGTH} characters.`,
        );
      text = value;
    }
    if (typeof params.revision !== "string")
      throw new PluginError("invalid-input", "revision must be a string.");
    const revision = params.revision;
    const expiresAt = params.expiresAt;
    if (typeof expiresAt !== "number" || !Number.isFinite(expiresAt))
      throw new PluginError("invalid-input", "expiresAt must be a timestamp.");

    return this.lock.run(`thread:${threadId}`, async () => {
      const existing = await this.loadIntent(pluginId, requestId);
      if (existing) {
        if (
          existing.threadId !== threadId ||
          existing.expectedTurnId !== expectedTurnId ||
          existing.action !== action
        )
          throw new PluginError(
            "conflict",
            "This request ID already belongs to a different submission.",
          );
        return publicIntent(await this.reconcile(existing));
      }
      // One intent per failed turn, whatever its request ID.
      const index = await this.ctx.storage.get<{
        pluginId: string;
        requestId: string;
      }>(failedTurnKey(threadId, expectedTurnId));
      const first = index
        ? await this.loadIntent(index.value.pluginId, index.value.requestId)
        : null;
      if (first) {
        if (first.pluginId !== pluginId)
          throw new PluginError(
            "conflict",
            "Another plugin already answered this failed turn.",
            { pluginId: first.pluginId },
          );
        return publicIntent(await this.reconcile(first));
      }

      if (!(await this.deps.isToggleOn(pluginId, threadId)))
        throw new PluginError(
          "not-permitted",
          "The plugin is not turned on for this session.",
        );
      if (!this.deps.isRunner())
        throw new PluginError(
          "not-runner",
          "Another Codex Deck process runs automation for this home.",
        );
      const state = await this.state(threadId);
      if (
        !state.interactive ||
        state.activeTurnId ||
        state.pendingInteraction ||
        state.queuedMessages
      )
        throw new PluginError(
          "busy",
          "The session is running, waiting for the user or has queued messages.",
        );
      const last = state.turns.at(-1);
      const answerable =
        last?.id === expectedTurnId &&
        (last.status === "failed" ||
          (action === "message" &&
            (await this.ownCompaction(pluginId, threadId, state.turns))));
      if (!answerable)
        throw new PluginError(
          "conflict",
          "The expected turn is no longer the last turn, or it is neither failed nor the caller's own finished compaction.",
        );
      if (revision !== state.revision)
        throw new PluginError(
          "conflict",
          "A newer action superseded this submission.",
        );
      if (expiresAt <= Date.now())
        throw new PluginError("timeout", "The submission deadline has passed.");
      const decision = await this.deps.veto("session/before-guarded-submit", {
        callerPluginId: pluginId,
        threadId,
        action,
        text,
      });
      if (decision)
        throw new PluginError(
          "not-permitted",
          `${decision.pluginId} vetoed the submission: ${decision.veto}`,
          decision,
        );

      const validate = () => {
        canceledIfAborted(this.ctx.signal);
        if (agent) this.agentSessions(threadId, pluginId);
        if (Date.now() >= expiresAt)
          throw new PluginError(
            "timeout",
            "The submission deadline has passed.",
          );
        if (!this.deps.isRunner())
          throw new PluginError(
            "not-runner",
            "This process no longer holds the runner lease.",
          );
        if (this.revisions.revision(threadId) !== state.revision)
          throw new PluginError(
            "conflict",
            "A newer action superseded this submission.",
          );
      };
      validate();
      const now = Date.now();
      const intent: StoredIntent = {
        requestId,
        pluginId,
        threadId,
        expectedTurnId,
        action,
        text,
        revision: state.revision,
        expiresAt,
        phase: "intent",
        turnId: null,
        createdAt: now,
        updatedAt: now,
      };
      await this.saveIntent(intent);
      await this.ctx.storage.set(failedTurnKey(threadId, expectedTurnId), {
        pluginId,
        requestId,
      });
      let outcome: SendOutcome<{ turnId: string | null }>;
      if (agent) {
        // ACP dispatch is synchronous here. A refusal means the runtime
        // never started a prompt. Later ACP errors are new failed turns.
        try {
          validate();
          const value = agent.submitPluginMessage(
            threadId,
            text!,
            expectedTurnId,
          );
          outcome = { sent: true, value };
        } catch (error) {
          outcome = { sent: false, refused: true, error };
        }
      } else {
        outcome = await attemptSend(validate, (check) =>
          action === "compact"
            ? this.deps.compactThread(threadId, check)
            : this.deps.sendMessage(threadId, text!, check),
        );
      }
      if (outcome.sent) {
        intent.phase = "accepted";
        intent.turnId = outcome.value?.turnId ?? null;
      } else if (outcome.refused) {
        // The final check refused before anything reached the session.
        await this.ctx.storage.delete(intentKey(pluginId, requestId));
        await this.ctx.storage.delete(failedTurnKey(threadId, expectedTurnId));
        throw toPluginError(outcome.error);
      } else {
        // Unknown acceptance survives restarts; no new request can bypass it.
        intent.phase = "ambiguous";
        this.ctx.logger.warn(
          `Guarded ${action} for ${threadId} is ambiguous.`,
          toPluginError(outcome.error).message,
        );
      }
      await this.saveIntent(intent);
      return publicIntent(intent);
    });
  }

  async submission(
    pluginId: string,
    requestId: string,
  ): Promise<GuardedSubmission | null> {
    const found = await this.loadIntent(pluginId, requestId);
    if (!found) return null;
    return this.lock.run(`thread:${found.threadId}`, async () => {
      const intent = await this.loadIntent(pluginId, requestId);
      return intent ? publicIntent(await this.reconcile(intent)) : null;
    });
  }

  async abandon(
    pluginId: string,
    requestId: string,
  ): Promise<GuardedSubmission> {
    const found = await this.loadIntent(pluginId, requestId);
    if (!found)
      throw new PluginError("not-found", `No submission ${requestId}.`);
    return this.lock.run(`thread:${found.threadId}`, async () => {
      const intent = await this.loadIntent(pluginId, requestId);
      if (!intent)
        throw new PluginError("not-found", `No submission ${requestId}.`);
      const settled = await this.reconcile(intent);
      if (settled.phase === "accepted" || settled.phase === "abandoned")
        return publicIntent(settled);
      if (this.revisions.revision(settled.threadId) === settled.revision)
        throw new PluginError(
          "conflict",
          "The submission may still land; abandon it after the session revision changes.",
        );
      settled.phase = "abandoned";
      await this.saveIntent(settled);
      return publicIntent(settled);
    });
  }
}
