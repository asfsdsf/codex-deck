/**
 * `codexSessions`: persistent Codex threads owned by the calling plugin. A
 * plugin can only reach its own threads; this service never sends text to
 * user sessions. Turn ends are published as `codexSession/turn-ended` to the
 * owning plugin only, including ends missed while Codex Deck was down.
 */
import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { parseOutputSchemaInput } from "../../codex-output-schema";
import { PluginError, isPluginError, toPluginError } from "../errors";
import type { PluginCaller, PluginContext, PluginEventMap } from "../types";
import type {
  CodexSessionPermission,
  CodexSessionRef,
  CodexSessionRequest,
  CodexSessionState,
  CodexSessionView,
  CodexSessionsService,
  CoreCodexClient,
  CoreCodexEvent,
  CoreCodexHome,
  CoreDeps,
  CoreSessionSnapshot,
  CoreTurnEndStatus,
  GuardedPhase,
  SessionTurn,
} from "./types";
import {
  KeyedLock,
  MAX_MESSAGE_LENGTH,
  attemptSend,
  canceledIfAborted,
  identifier,
  isTurnEnd,
  keyPart,
  pluginCaller,
  record,
  sanitizeTurns,
  sha256,
} from "./util";

/** Requests and delivered turn ids kept per session (oldest dropped first). */
const MAX_REQUESTS = 200;
const MAX_DELIVERED = 200;

interface StoredRequest {
  requestId: string;
  previousTurnId: string | null;
  textHash: string;
  phase: GuardedPhase;
  turnId: string | null;
  createdAt: number;
}

const CODEX_SESSION_PERMISSIONS: readonly CodexSessionPermission[] = [
  "read-only",
  "workspace-write",
  "danger-full-access",
];

function parsePermission(value: unknown): CodexSessionPermission {
  if (value === undefined || value === null || value === "") return "read-only";
  if (
    typeof value === "string" &&
    CODEX_SESSION_PERMISSIONS.includes(value as CodexSessionPermission)
  )
    return value as CodexSessionPermission;
  throw new PluginError(
    "invalid-input",
    `permission must be one of ${CODEX_SESSION_PERMISSIONS.join(", ")}.`,
  );
}

function optionalSetting(
  value: unknown,
  name: string,
  maxLength = 256,
): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (typeof value !== "string")
    throw new PluginError("invalid-input", `${name} must be a string.`);
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLength || /[\r\n\0]/.test(trimmed))
    throw new PluginError("invalid-input", `${name} is invalid.`);
  return trimmed;
}

interface StoredSession {
  sessionId: string;
  key: string;
  owner: string;
  homeId: string;
  homePath: string;
  cwd: string;
  threadId: string;
  permission?: CodexSessionPermission;
  model?: string | null;
  effort?: string | null;
  createdAt: number;
  requests: StoredRequest[];
  /** Turn ids whose end was already published. */
  delivered: string[];
}

interface TurnEndHint {
  turnId: string;
  status: CoreTurnEndStatus;
  error: { message: string } | null;
}

const RECORD_PREFIX = "codex/";
const recordKey = (owner: string, sessionId: string) =>
  `${RECORD_PREFIX}${owner}/${sessionId}`;
const lookupKey = (owner: string, homePath: string, key: string) =>
  `codexkey/${owner}/${keyPart(homePath, key)}`;
const textHash = (text: string) => sha256(text.trim());

const reference = (session: StoredSession): CodexSessionRef => ({
  sessionId: session.sessionId,
  key: session.key,
  threadId: session.threadId,
  homeId: session.homeId,
  cwd: session.cwd,
  ...(session.permission && session.permission !== "read-only"
    ? { permission: session.permission }
    : {}),
});

const publicRequest = (request: StoredRequest): CodexSessionRequest => ({
  requestId: request.requestId,
  previousTurnId: request.previousTurnId,
  phase: request.phase,
  turnId: request.turnId,
  createdAt: request.createdAt,
});

function sessionState(
  snapshot: CoreSessionSnapshot,
  turns: SessionTurn[],
): CodexSessionState {
  return {
    threadId: snapshot.threadId,
    cwd: typeof snapshot.cwd === "string" ? snapshot.cwd : null,
    interactive: snapshot.interactive === true,
    activeTurnId:
      typeof snapshot.activeTurnId === "string" && snapshot.activeTurnId
        ? snapshot.activeTurnId
        : null,
    pendingInteraction: snapshot.pendingInteraction !== false,
    queuedMessages: snapshot.queuedMessages !== false,
    turns,
  };
}

const pending = (request: StoredRequest) =>
  request.phase === "intent" || request.phase === "ambiguous";

/** Mark a pending request accepted when the turn after its previous turn carries its text. */
function reconcileRequest(request: StoredRequest, turns: SessionTurn[]) {
  if (!pending(request)) return false;
  const index =
    request.previousTurnId === null
      ? -1
      : turns.findIndex((turn) => turn.id === request.previousTurnId);
  const next =
    request.previousTurnId === null || index >= 0
      ? turns[index + 1]
      : undefined;
  if (!next || textHash(next.userText) !== request.textHash) return false;
  request.phase = "accepted";
  request.turnId = next.id;
  return true;
}

function isMissingThread(error: unknown): boolean {
  return isPluginError(error) && error.code === "not-found";
}

export class CodexSessions {
  private readonly lock = new KeyedLock();
  private readonly clients = new Map<
    string,
    { client: CoreCodexClient; unsubscribe: (() => void) | null }
  >();
  /** `${homePath}\0${threadId}` -> owning session, for routing app-server events. */
  private readonly threads = new Map<
    string,
    { owner: string; sessionId: string }
  >();
  private stopped = false;

  constructor(
    private readonly ctx: PluginContext,
    private readonly deps: CoreDeps,
  ) {}

  forCaller(caller: PluginCaller): CodexSessionsService {
    const owner = () => pluginCaller(caller);
    return {
      homes: async () => this.homes(),
      ensure: async (input) => this.ensure(owner(), input),
      submit: async (input) => this.submit(owner(), input),
      get: async (input) => this.get(owner(), input),
      interrupt: async (input) => this.interrupt(owner(), input),
      abandon: async (input) => this.abandon(owner(), input),
      list: async () => this.list(owner()),
      remove: async (input) => this.remove(owner(), input),
    };
  }

  /* ---------------------------------------------------------------- */
  /* Lifecycle                                                        */
  /* ---------------------------------------------------------------- */

  /** Index stored sessions, then deliver missed turn ends in the background. */
  async start(): Promise<void> {
    const sessions: StoredSession[] = [];
    for (const key of await this.ctx.storage.list(RECORD_PREFIX)) {
      const session = (await this.ctx.storage.get<StoredSession>(key))?.value;
      if (!session) continue;
      this.index(session);
      sessions.push(session);
    }
    this.ctx.setTimeout(() => this.catchUp(sessions), 0);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const entry of this.clients.values()) entry.unsubscribe?.();
    await this.lock.settle();
    const clients = [...this.clients.values()];
    this.clients.clear();
    await Promise.allSettled(clients.map((entry) => entry.client.close?.()));
  }

  private async catchUp(sessions: StoredSession[]): Promise<void> {
    for (const session of sessions) {
      if (this.stopped) return;
      const waiting = session.requests.some(
        (request) =>
          pending(request) ||
          (request.phase === "accepted" &&
            !!request.turnId &&
            !session.delivered.includes(request.turnId)),
      );
      if (!waiting) continue;
      await this.deliver(session.owner, session.sessionId).catch((error) => {
        if (!this.stopped)
          this.ctx.logger.warn(
            `Could not check Codex session ${session.sessionId} for missed turn ends.`,
            toPluginError(error).message,
          );
      });
    }
    if (!this.stopped) this.ctx.logger.info("Codex session catch-up finished.");
  }

  /* ---------------------------------------------------------------- */
  /* Helpers                                                          */
  /* ---------------------------------------------------------------- */

  private validate = () => {
    canceledIfAborted(this.ctx.signal);
    if (this.stopped)
      throw new PluginError("canceled", "Plugin Codex sessions are stopped.");
  };

  private homes(): CoreCodexHome[] {
    return this.deps
      .homes()
      .map(({ id, label, path, available, unavailableReason }) => ({
        id,
        label,
        path,
        available,
        unavailableReason: unavailableReason ?? null,
      }));
  }

  private home(id: string, path?: string): CoreCodexHome {
    const home = this.deps.homes().find((candidate) => candidate.id === id);
    if (!home) throw new PluginError("not-found", `Unknown Codex home ${id}.`);
    if ((path && home.path !== path) || !home.available)
      throw new PluginError(
        "service-unavailable",
        "The selected Codex home is unavailable or its path changed. Choose an available home in settings.",
      );
    return home;
  }

  private client(home: CoreCodexHome, readOnly = true): CoreCodexClient {
    this.validate();
    const cacheKey = readOnly
      ? JSON.stringify(home)
      : JSON.stringify([home, false]);
    let entry = this.clients.get(cacheKey);
    if (!entry) {
      const client = readOnly
        ? this.deps.codexClientForHome(home)
        : this.deps.codexClientForHome(home, { readOnly: false });
      entry = {
        client,
        unsubscribe:
          client.subscribeAppServerEvents?.((event) =>
            this.onEvent(home.path, event),
          ) ?? null,
      };
      this.clients.set(cacheKey, entry);
    }
    return entry.client;
  }

  private index(session: StoredSession): void {
    this.threads.set(`${session.homePath}\0${session.threadId}`, {
      owner: session.owner,
      sessionId: session.sessionId,
    });
  }

  private unindex(session: StoredSession): void {
    const key = `${session.homePath}\0${session.threadId}`;
    if (this.threads.get(key)?.sessionId === session.sessionId)
      this.threads.delete(key);
  }

  private async load(
    owner: string,
    sessionId: string,
  ): Promise<StoredSession | null> {
    const session = (
      await this.ctx.storage.get<StoredSession>(recordKey(owner, sessionId))
    )?.value;
    return session && session.owner === owner ? session : null;
  }

  private async owned(owner: string, sessionId: string) {
    const session = await this.load(owner, sessionId);
    if (!session)
      throw new PluginError(
        "not-found",
        "Plugin-owned Codex session was not found.",
      );
    return session;
  }

  private async save(session: StoredSession): Promise<void> {
    session.requests = session.requests.slice(-MAX_REQUESTS);
    session.delivered = session.delivered.slice(-MAX_DELIVERED);
    await this.ctx.storage.set(
      recordKey(session.owner, session.sessionId),
      session,
    );
  }

  private read(session: StoredSession) {
    const readOnly = (session.permission ?? "read-only") === "read-only";
    const client = this.client(
      this.home(session.homeId, session.homePath),
      readOnly,
    );
    return client.readPluginSession(session.threadId).then((snapshot) => ({
      client,
      snapshot,
      turns: sanitizeTurns(snapshot.turns),
    }));
  }

  private sessionLock = (owner: string, sessionId: string) =>
    `session:${owner}\0${sessionId}`;

  /* ---------------------------------------------------------------- */
  /* Methods                                                          */
  /* ---------------------------------------------------------------- */

  async ensure(owner: string, input: unknown): Promise<CodexSessionRef> {
    const params = record(input, "input");
    const key = identifier(params.key, "key");
    const home = this.home(identifier(params.homeId, "homeId"));
    const cwd = identifier(params.cwd, "cwd");
    const permission = parsePermission(params.permission);
    const model = optionalSetting(params.model, "model");
    const effort = optionalSetting(params.effort, "effort", 64);
    const readOnly = permission === "read-only";
    if (!isAbsolute(cwd))
      throw new PluginError(
        "invalid-input",
        "The session working directory must be absolute.",
      );
    const createThreadInput = () => ({
      cwd,
      readOnly,
      ...(readOnly
        ? {}
        : { approvalPolicy: "never" as const, sandbox: permission }),
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
    });
    return this.lock.run(`ensure:${owner}\0${home.path}\0${key}`, async () => {
      this.validate();
      const lookup = await this.ctx.storage.get<{ sessionId: string }>(
        lookupKey(owner, home.path, key),
      );
      const existing = lookup
        ? await this.load(owner, lookup.value.sessionId)
        : null;
      if (existing)
        return this.lock.run(
          this.sessionLock(owner, existing.sessionId),
          async () => {
            const session = await this.owned(owner, existing.sessionId);
            const currentPermission = session.permission ?? "read-only";
            if (currentPermission !== permission)
              throw new PluginError(
                "conflict",
                `This Codex session was created with permission "${currentPermission}", not "${permission}".`,
              );
            // Codex does not persist an unused thread until its first message.
            // Recreate only when no submission was ever recorded; an uncertain
            // or accepted send must always reconcile against its own thread.
            if (session.requests.length === 0) {
              const client = this.client(home, readOnly);
              try {
                await client.readPluginSession(session.threadId);
              } catch (error) {
                if (!isMissingThread(error)) throw error;
                this.validate();
                this.unindex(session);
                session.threadId =
                  await client.createThread(createThreadInput());
                this.validate();
                await this.save(session);
                this.index(session);
              }
            }
            return reference(session);
          },
        );
      const threadId = await this.client(home, readOnly).createThread(
        createThreadInput(),
      );
      this.validate();
      const session: StoredSession = {
        sessionId: randomUUID(),
        key,
        owner,
        homeId: home.id,
        homePath: home.path,
        cwd,
        threadId,
        ...(readOnly ? {} : { permission }),
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        createdAt: Date.now(),
        requests: [],
        delivered: [],
      };
      await this.save(session);
      await this.ctx.storage.set(lookupKey(owner, home.path, key), {
        sessionId: session.sessionId,
      });
      this.index(session);
      return reference(session);
    });
  }

  async submit(
    owner: string,
    input: unknown,
    preset?: string,
  ): Promise<CodexSessionRequest> {
    const params = record(input, "input");
    const sessionId = identifier(params.sessionId, "sessionId");
    const requestId = identifier(params.requestId, "requestId");
    const text = params.text;
    if (
      typeof text !== "string" ||
      !text.trim() ||
      text.length > MAX_MESSAGE_LENGTH
    )
      throw new PluginError(
        "invalid-input",
        `text must be a nonempty message of at most ${MAX_MESSAGE_LENGTH} characters.`,
      );
    const schema = parseOutputSchemaInput(params.outputSchema);
    if (!schema.ok) throw new PluginError("invalid-input", schema.error);
    const inputModel = optionalSetting(params.model, "model");
    const inputEffort = optionalSetting(params.effort, "effort", 64);
    return this.lock.run(this.sessionLock(owner, sessionId), async () => {
      this.validate();
      const session = await this.owned(owner, sessionId);
      const { client, snapshot, turns } = await this.read(session);
      let changed = false;
      for (const request of session.requests)
        changed = reconcileRequest(request, turns) || changed;
      const existing = session.requests.find(
        (request) => request.requestId === requestId,
      );
      if (existing) {
        if (existing.textHash !== textHash(text))
          throw new PluginError(
            "conflict",
            "This request ID already belongs to a different message.",
          );
        if (changed) await this.save(session);
        return publicRequest(existing);
      }
      if (changed) await this.save(session);
      if (session.requests.some(pending))
        throw new PluginError(
          "conflict",
          "A previous submission is ambiguous; check it with get() or abandon it first.",
        );
      const state = sessionState(snapshot, turns);
      if (
        !state.interactive ||
        state.activeTurnId ||
        state.pendingInteraction ||
        state.queuedMessages
      )
        throw new PluginError(
          "busy",
          "The plugin Codex session is busy or needs user interaction.",
        );
      const request: StoredRequest = {
        requestId,
        previousTurnId: turns.at(-1)?.id ?? null,
        textHash: textHash(text),
        phase: "intent",
        turnId: null,
        createdAt: Date.now(),
      };
      session.requests.push(request);
      this.validate();
      await this.save(session);
      this.index(session);
      const permission = session.permission ?? "read-only";
      const readOnly = permission === "read-only";
      const model =
        inputModel !== undefined ? inputModel : (session.model ?? undefined);
      const effort =
        inputEffort !== undefined ? inputEffort : (session.effort ?? undefined);
      const outcome = await attemptSend(this.validate, (check) =>
        client.sendMessage({
          threadId: session.threadId,
          text,
          ...(preset
            ? { additionalContext: { "deck-assistant": preset } }
            : {}),
          outputSchema: schema.value,
          readOnly,
          ...(readOnly
            ? {}
            : {
                approvalPolicy: "never" as const,
                sandbox: permission,
                ...(!model && !effort ? { inheritModelSettings: true } : {}),
              }),
          ...(model ? { model } : {}),
          ...(effort ? { effort } : {}),
          beforeSubmit: check,
        }),
      );
      if (outcome.sent) {
        request.turnId = outcome.value?.turnId ?? null;
        request.phase = request.turnId ? "accepted" : "ambiguous";
      } else if (outcome.refused) {
        session.requests = session.requests.filter(
          (value) => value !== request,
        );
        await this.save(session);
        throw toPluginError(outcome.error);
      } else request.phase = "ambiguous";
      await this.save(session);
      return publicRequest(request);
    });
  }

  async get(owner: string, input: unknown): Promise<CodexSessionView> {
    const params = record(input, "input");
    const sessionId = identifier(params.sessionId, "sessionId");
    const requestId =
      params.requestId === undefined || params.requestId === null
        ? null
        : identifier(params.requestId, "requestId");
    return this.lock.run(this.sessionLock(owner, sessionId), async () => {
      const session = await this.owned(owner, sessionId);
      const { snapshot, turns } = await this.read(session);
      const request = requestId
        ? (session.requests.find((value) => value.requestId === requestId) ??
          null)
        : null;
      if (request && reconcileRequest(request, turns)) await this.save(session);
      return {
        ...reference(session),
        session: sessionState(snapshot, turns),
        submission: request ? publicRequest(request) : null,
      };
    });
  }

  async interrupt(
    owner: string,
    input: unknown,
  ): Promise<{ interrupted: boolean }> {
    const params = record(input, "input");
    identifier(params.requestId, "requestId");
    const view = await this.get(owner, params);
    const turnId = view.submission?.turnId;
    if (!turnId || view.session.activeTurnId !== turnId)
      return { interrupted: false };
    const session = await this.owned(owner, view.sessionId);
    const readOnly = (session.permission ?? "read-only") === "read-only";
    await this.client(
      this.home(session.homeId, session.homePath),
      readOnly,
    ).interruptThread(session.threadId, turnId);
    return { interrupted: true };
  }

  async abandon(owner: string, input: unknown): Promise<CodexSessionRequest> {
    const params = record(input, "input");
    const sessionId = identifier(params.sessionId, "sessionId");
    const requestId = identifier(params.requestId, "requestId");
    return this.lock.run(this.sessionLock(owner, sessionId), async () => {
      const session = await this.owned(owner, sessionId);
      const request = session.requests.find(
        (value) => value.requestId === requestId,
      );
      if (!request)
        throw new PluginError("not-found", `No request ${requestId}.`);
      if (!pending(request)) return publicRequest(request);
      const { snapshot, turns } = await this.read(session);
      if (reconcileRequest(request, turns)) {
        await this.save(session);
        return publicRequest(request);
      }
      const state = sessionState(snapshot, turns);
      if (
        state.activeTurnId ||
        (turns.at(-1)?.id ?? null) !== request.previousTurnId
      )
        throw new PluginError(
          "conflict",
          "The thread moved on since the request; it may still have landed.",
        );
      request.phase = "abandoned";
      await this.save(session);
      return publicRequest(request);
    });
  }

  async list(owner: string): Promise<CodexSessionRef[]> {
    const sessions: StoredSession[] = [];
    for (const key of await this.ctx.storage.list(
      `${RECORD_PREFIX}${owner}/`,
    )) {
      const session = (await this.ctx.storage.get<StoredSession>(key))?.value;
      if (session?.owner === owner) sessions.push(session);
    }
    return sessions
      .sort((left, right) => left.createdAt - right.createdAt)
      .map(reference);
  }

  async remove(owner: string, input: unknown): Promise<{ removed: boolean }> {
    const params = record(input, "input");
    const sessionId = identifier(params.sessionId, "sessionId");
    return this.lock.run(this.sessionLock(owner, sessionId), async () => {
      const session = await this.load(owner, sessionId);
      if (!session) return { removed: false };
      const lookup = lookupKey(owner, session.homePath, session.key);
      if (
        (await this.ctx.storage.get<{ sessionId: string }>(lookup))?.value
          .sessionId === sessionId
      )
        await this.ctx.storage.delete(lookup);
      await this.ctx.storage.delete(recordKey(owner, sessionId));
      this.unindex(session);
      return { removed: true };
    });
  }

  /* ---------------------------------------------------------------- */
  /* Turn-end events                                                  */
  /* ---------------------------------------------------------------- */

  private onEvent(homePath: string, event: CoreCodexEvent): void {
    if (this.stopped) return;
    if (
      typeof event?.threadId !== "string" ||
      typeof event.turnId !== "string" ||
      !isTurnEnd(event.terminalStatus)
    )
      return;
    const target = this.threads.get(`${homePath}\0${event.threadId}`);
    if (!target) return;
    const error = event.error as { message?: unknown } | null | undefined;
    const hint: TurnEndHint = {
      turnId: event.turnId,
      status: event.terminalStatus,
      error:
        error && typeof error.message === "string"
          ? { message: error.message }
          : null,
    };
    void this.deliver(target.owner, target.sessionId, hint).catch((failure) =>
      this.ctx.logger.warn(
        `Could not publish the turn end of Codex session ${target.sessionId}.`,
        toPluginError(failure).message,
      ),
    );
  }

  /**
   * Publish every ended, undelivered turn of the session's requests (or the
   * hinted turn) to its owner, once.
   */
  private deliver(
    owner: string,
    sessionId: string,
    hint?: TurnEndHint,
  ): Promise<void> {
    return this.lock.run(this.sessionLock(owner, sessionId), async () => {
      if (this.stopped) return;
      const session = await this.load(owner, sessionId);
      if (!session) return;
      const { turns } = await this.read(session);
      let changed = false;
      for (const request of session.requests)
        changed = reconcileRequest(request, turns) || changed;
      const targets = hint
        ? [hint.turnId]
        : session.requests.flatMap((request) =>
            request.phase === "accepted" && request.turnId
              ? [request.turnId]
              : [],
          );
      for (const turnId of targets) {
        if (session.delivered.includes(turnId)) continue;
        const turn = turns.find((value) => value.id === turnId);
        const status = isTurnEnd(turn?.status)
          ? (turn!.status as CoreTurnEndStatus)
          : hint?.turnId === turnId
            ? hint.status
            : null;
        if (!status) continue;
        const error = turn?.error
          ? { message: turn.error.message }
          : hint?.turnId === turnId
            ? hint.error
            : null;
        const payload: PluginEventMap["codexSession/turn-ended"] = {
          sessionId: session.sessionId,
          key: session.key,
          threadId: session.threadId,
          turnId,
          requestId:
            session.requests.find((request) => request.turnId === turnId)
              ?.requestId ?? null,
          status,
          error: status === "completed" ? null : error,
          finalText: turn?.assistantText ?? "",
        };
        this.deps.publish("codexSession/turn-ended", payload, {
          to: owner,
          threadId: session.threadId,
        });
        session.delivered.push(turnId);
        changed = true;
      }
      if (changed) await this.save(session);
    });
  }
}
