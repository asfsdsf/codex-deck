/**
 * `bridge`: the sessions of every kind of home in one shape, so a plugin
 * reads a Codex thread, an agent session and a chat conversation alike, and
 * hears every turn end as `bridge/turn-ended`.
 */
import { PluginError } from "../errors";
import type { PluginCaller, PluginContext } from "../types";
import {
  bridgeMessages,
  chatMessages,
  chatTurnId,
  chatTurns,
  turnsFromMessages,
} from "./bridge-messages";
import type { CoreSessions } from "./sessions";
import type {
  BridgeHome,
  BridgeHomeKind,
  BridgeMessage,
  BridgeMessageKind,
  BridgeMessagesOptions,
  BridgeMessagesPage,
  BridgeService,
  BridgeSessionState,
  BridgeSessionSummary,
  BridgeTurn,
  CoreBridgeDeps,
  CoreDeps,
  CoreTurnEndStatus,
  TurnsOptions,
} from "./types";
import { identifier, isTurnEnd, limitFrom, record } from "./util";

/** The Agents built-in's event for a session's turn end. */
export const AGENT_TURN_ENDED_EVENT = "codex-deck.agents/turn-ended";
const KINDS: readonly BridgeMessageKind[] = [
  "user",
  "assistant",
  "reasoning",
  "tool",
  "other",
];
const TURN_END_EVENTS = {
  "turn/completed": "completed",
  "turn/failed": "failed",
  "turn/interrupted": "interrupted",
} as const satisfies Record<string, CoreTurnEndStatus>;

/** Which home a session key belongs to. */
export type BridgeTarget =
  | { kind: "codex"; session: string; threadId: string }
  | { kind: "agent"; session: string; agentId: string; home: string }
  | {
      kind: "chat";
      session: string;
      providerId: string;
      conversationId: string;
      home: string;
    };

export function bridgeTarget(session: string): BridgeTarget {
  if (session.startsWith("llm:")) {
    const [providerId, conversationId, ...rest] = session
      .slice("llm:".length)
      .split("/");
    if (!providerId || !conversationId || rest.length)
      throw new PluginError(
        "invalid-input",
        "A chat session is llm:<provider>/<conversation>.",
      );
    return {
      kind: "chat",
      session,
      providerId,
      conversationId,
      home: `llm:${providerId}`,
    };
  }
  if (session.includes("/")) {
    const parts = session.split("/");
    let agentId = "";
    try {
      agentId = parts.length === 2 ? decodeURIComponent(parts[0]) : "";
    } catch {
      agentId = "";
    }
    if (!agentId || !parts[1])
      throw new PluginError(
        "invalid-input",
        "An agent session is <agent>/<session>, each part URI-encoded.",
      );
    return { kind: "agent", session, agentId, home: `agent:${agentId}` };
  }
  return { kind: "codex", session, threadId: session };
}

export function homeKind(home: string): BridgeHomeKind {
  if (home.startsWith("agent:")) return "agent";
  if (home.startsWith("llm:")) return "chat";
  return "codex";
}

function sessionFrom(value: unknown): string {
  if (value && typeof value === "object" && !Array.isArray(value))
    return identifier((value as Record<string, unknown>).session, "session");
  return identifier(value, "session");
}

/** Browsers send one object; plugins may pass the key and options apart. */
function optionsFrom<T extends object>(first: unknown, second: unknown): T {
  const value =
    first && typeof first === "object" && !Array.isArray(first)
      ? first
      : (second ?? {});
  return (value ?? {}) as T;
}

function after<T>(
  items: readonly T[],
  id: (item: T) => string,
  afterId: unknown,
  name: string,
): number {
  if (afterId === undefined || afterId === null) return 0;
  const wanted = identifier(afterId, name);
  const index = items.findIndex((item) => id(item) === wanted);
  if (index < 0)
    throw new PluginError("not-found", `${wanted} is not in the session.`);
  return index + 1;
}

export class CoreBridge {
  constructor(
    private readonly ctx: PluginContext,
    private readonly deps: CoreDeps,
    private readonly sessions: CoreSessions,
  ) {}

  private get bridge(): CoreBridgeDeps | undefined {
    return this.deps.bridge;
  }

  private publish(
    target: BridgeTarget,
    turnId: string,
    status: CoreTurnEndStatus,
    at: number,
  ): void {
    this.deps.publish(
      "bridge/turn-ended",
      {
        session: target.session,
        home: target.kind === "codex" ? this.ctx.home.id : target.home,
        kind: target.kind,
        turnId,
        status,
        at,
      },
      { threadId: target.session, client: true },
    );
  }

  /** Relay every kind of home's turn ends as `bridge/turn-ended`. */
  async listen(): Promise<void> {
    const { ctx } = this;
    for (const [name, status] of Object.entries(TURN_END_EVENTS))
      ctx.on(name, (payload, meta) => {
        const value = payload as {
          threadId?: unknown;
          turnId?: unknown;
          at?: unknown;
        };
        if (
          typeof value?.threadId !== "string" ||
          typeof value.turnId !== "string"
        )
          return;
        this.publish(
          { kind: "codex", session: value.threadId, threadId: value.threadId },
          value.turnId,
          status,
          typeof value.at === "number" ? value.at : meta.at,
        );
      });
    ctx.on(AGENT_TURN_ENDED_EVENT, async (payload, meta) => {
      const value = payload as {
        key?: unknown;
        status?: unknown;
        at?: unknown;
      };
      if (typeof value?.key !== "string" || !isTurnEnd(value.status)) return;
      let target: BridgeTarget;
      try {
        target = bridgeTarget(value.key);
      } catch {
        return;
      }
      if (target.kind !== "agent") return;
      // Agent sessions do not name their turns: the last one is the turn.
      const messages = await this.bridge?.agent?.messages(value.key);
      const turnId = messages ? lastTurnId(bridgeMessages(messages)) : null;
      if (!turnId) return;
      this.publish(
        target,
        turnId,
        value.status,
        typeof value.at === "number" ? value.at : meta.at,
      );
    });
    const chat = this.bridge?.chat;
    if (chat)
      await ctx.effect(() =>
        chat.onTurnEnded((event) =>
          this.publish(
            bridgeTarget(`llm:${event.providerId}/${event.conversationId}`),
            chatTurnId(event.turn),
            event.status,
            event.at,
          ),
        ),
      );
  }

  forCaller(caller: PluginCaller): BridgeService {
    const allow = (kind: BridgeHomeKind) => {
      const pluginId = caller.pluginId;
      if (
        pluginId &&
        this.bridge?.enabledFor &&
        !this.bridge.enabledFor(pluginId, kind)
      )
        throw new PluginError(
          "not-permitted",
          `This plugin is not enabled for ${kind === "chat" ? "chat providers" : `${kind} homes`}.`,
        );
    };
    const target = (value: unknown) => {
      const resolved = bridgeTarget(sessionFrom(value));
      allow(resolved.kind);
      return resolved;
    };
    return {
      homes: async () =>
        (await this.homes()).filter((home) => {
          const pluginId = caller.pluginId;
          return (
            !pluginId ||
            !this.bridge?.enabledFor ||
            this.bridge.enabledFor(pluginId, home.kind)
          );
        }),
      list: async (options) => {
        const input =
          options === undefined || options === null
            ? {}
            : record(options, "options");
        const home =
          input.home === undefined || input.home === null
            ? this.ctx.home.id
            : identifier(input.home, "home");
        allow(homeKind(home));
        return this.list(home, limitFrom(input.limit));
      },
      state: async (session) => this.state(target(session)),
      turns: async (session, options) =>
        this.turns(
          target(session),
          optionsFrom<TurnsOptions>(session, options),
        ),
      messages: async (session, options) =>
        this.messages(
          target(session),
          optionsFrom<BridgeMessagesOptions>(session, options),
        ),
    };
  }

  async homes(): Promise<BridgeHome[]> {
    const own: BridgeHome = {
      id: this.ctx.home.id,
      kind: "codex",
      label: this.ctx.home.label,
    };
    let others: BridgeHome[] = [];
    try {
      others = (await this.bridge?.origins?.()) ?? [];
    } catch {
      others = [];
    }
    return [own, ...others];
  }

  async list(home: string, limit: number): Promise<BridgeSessionSummary[]> {
    const kind = homeKind(home);
    if (kind === "codex") {
      if (home !== this.ctx.home.id)
        throw new PluginError(
          "not-found",
          "Only this Codex home's sessions can be listed here.",
        );
      return (await this.sessions.list({ limit })).map((session) => ({
        session: session.threadId,
        home,
        kind,
        title: session.title,
        cwd: session.cwd,
        updatedAt: session.updatedAt,
      }));
    }
    if (kind === "agent") {
      const agent = this.bridge?.agent;
      if (!agent) throw unavailable("Agent homes");
      return (await agent.sessions(home.slice("agent:".length))).slice(
        0,
        limit,
      );
    }
    const chat = this.bridge?.chat;
    if (!chat) throw unavailable("Chat providers");
    const providerId = home.slice("llm:".length);
    return (await chat.conversations(providerId))
      .slice(0, limit)
      .map((conversation) => ({
        session: `llm:${providerId}/${conversation.id}`,
        home,
        kind,
        title: conversation.title,
        cwd: null,
        updatedAt: conversation.updatedAt,
      }));
  }

  async state(target: BridgeTarget): Promise<BridgeSessionState> {
    if (target.kind === "codex") {
      const state = await this.sessions.state(target.threadId);
      return {
        session: target.session,
        home: this.ctx.home.id,
        kind: "codex",
        cwd: state.cwd,
        running: state.activeTurnId !== null,
        activeTurnId: state.activeTurnId,
      };
    }
    if (target.kind === "agent") {
      const agent = this.bridge?.agent;
      if (!agent) throw unavailable("Agent homes");
      const state = await agent.state(target.session);
      if (!state)
        throw new PluginError(
          "not-found",
          "Codex Deck does not know that agent session.",
        );
      let activeTurnId: string | null = null;
      if (state.running) {
        const messages = await agent.messages(target.session);
        activeTurnId = messages ? lastTurnId(bridgeMessages(messages)) : null;
      }
      return {
        session: target.session,
        home: target.home,
        kind: "agent",
        cwd: state.cwd,
        running: state.running,
        activeTurnId,
      };
    }
    const turns = await this.chatTurns(target);
    const active = [...turns]
      .reverse()
      .find((turn) => turn.status === "inProgress");
    return {
      session: target.session,
      home: target.home,
      kind: "chat",
      cwd: null,
      running: !!active,
      activeTurnId: active?.id ?? null,
    };
  }

  async turns(
    target: BridgeTarget,
    options: TurnsOptions,
  ): Promise<BridgeTurn[]> {
    const limit = limitFrom(options.limit);
    if (target.kind === "codex")
      return (
        await this.sessions.turns(target.threadId, {
          ...(options.afterTurnId === undefined
            ? {}
            : { afterTurnId: options.afterTurnId }),
          latest: options.latest === true,
          limit,
        })
      ).map((turn) => ({ ...turn, startedAt: null }));
    let turns: BridgeTurn[];
    if (target.kind === "agent") {
      const agent = this.bridge?.agent;
      if (!agent) throw unavailable("Agent homes");
      const [messages, state] = await Promise.all([
        this.agentMessages(target),
        agent.state(target.session),
      ]);
      turns = turnsFromMessages(messages, state?.running === true);
    } else {
      turns = await this.chatTurns(target);
    }
    const start = after(
      turns,
      (turn) => turn.id,
      options.afterTurnId,
      "afterTurnId",
    );
    return options.latest === true
      ? turns.slice(Math.max(start, turns.length - limit))
      : turns.slice(start, start + limit);
  }

  async messages(
    target: BridgeTarget,
    options: BridgeMessagesOptions,
  ): Promise<BridgeMessagesPage> {
    const limit = limitFrom(options.limit, 200);
    const kinds = options.kinds;
    if (
      kinds !== undefined &&
      (!Array.isArray(kinds) || kinds.some((kind) => !KINDS.includes(kind)))
    )
      throw new PluginError(
        "invalid-input",
        `kinds must list some of ${KINDS.join(", ")}.`,
      );
    const turnId =
      options.turnId === undefined || options.turnId === null
        ? null
        : identifier(options.turnId, "turnId");
    let messages: BridgeMessage[];
    if (target.kind === "codex") {
      if (!this.bridge) throw unavailable("Session messages");
      messages = bridgeMessages(
        await this.bridge.codexMessages(target.threadId),
      );
    } else if (target.kind === "agent") {
      messages = await this.agentMessages(target);
    } else {
      messages = chatMessages((await this.chatRead(target)).turns);
    }
    const start = after(
      messages,
      (message) => message.id,
      options.afterId,
      "afterId",
    );
    const matching: BridgeMessage[] = [];
    let next: string | null = null;
    for (let index = start; index < messages.length; index++) {
      const message = messages[index];
      if (matching.length === limit) {
        next = messages[index - 1].id;
        break;
      }
      if (turnId !== null && message.turnId !== turnId) continue;
      if (kinds && !kinds.includes(message.kind)) continue;
      matching.push(message);
    }
    return { messages: matching, next };
  }

  private async agentMessages(
    target: Extract<BridgeTarget, { kind: "agent" }>,
  ): Promise<BridgeMessage[]> {
    const agent = this.bridge?.agent;
    if (!agent) throw unavailable("Agent homes");
    const messages = await agent.messages(target.session);
    if (!messages)
      throw new PluginError(
        "not-found",
        "That agent session is not open in Codex Deck; open it to read it.",
      );
    return bridgeMessages(messages);
  }

  private async chatRead(target: Extract<BridgeTarget, { kind: "chat" }>) {
    const chat = this.bridge?.chat;
    if (!chat) throw unavailable("Chat providers");
    return chat.read(target.providerId, target.conversationId);
  }

  private async chatTurns(
    target: Extract<BridgeTarget, { kind: "chat" }>,
  ): Promise<BridgeTurn[]> {
    return chatTurns((await this.chatRead(target)).turns);
  }
}

function lastTurnId(messages: readonly BridgeMessage[]): string | null {
  for (let index = messages.length - 1; index >= 0; index--) {
    const turnId = messages[index].turnId;
    if (turnId) return turnId;
  }
  return null;
}

function unavailable(what: string): PluginError {
  return new PluginError(
    "service-unavailable",
    `${what} are bridged in the main Codex home's process only.`,
  );
}
