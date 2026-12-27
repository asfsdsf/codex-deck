import { randomUUID, timingSafeEqual } from "node:crypto";
import { isAbsolute } from "node:path";
import type { Context, Hono } from "hono";
import { CodexAppServerRpcError } from "../../api/codex-app-server";
import { CodexInputError } from "../../api/codex-input-error";
import type { Json, PluginContext } from "../../api/plugins/types";
import type { OfficeAgentHome } from "./agent-homes";
import { BRIDGE_PROTOCOL_VERSION } from "./types";

/**
 * The bridge: the HTTP contract the office plugin (`office-plugin/host.js`)
 * uses to run the office's Codex agents through this Codex Deck.
 *
 * Codex lets one process write a thread at a time (its thread writer lock).
 * Codex Deck's app-server holds that lock for every session the Codex pane
 * opened, so the office's own `codex exec` would be refused there. Through
 * the bridge, both apps drive the same app-server: the office's turns show up
 * live in the Codex pane, and a turn started in the pane shows up in the
 * office. Every route needs the bridge token, which only the office plugin's
 * `connection.json` (owner-only) carries.
 */

/** What the bridge needs from Codex Deck's server (create-server.ts). */
export interface CodexDriveDeps {
  createThread(input: {
    cwd: string;
    model?: string | null;
    effort?: string | null;
    approvalPolicy?: "never";
    sandbox?: "danger-full-access";
  }): Promise<string>;
  /** Start a turn, or steer the running one when `steerActiveTurn` is set. */
  sendMessage(input: {
    threadId: string;
    text: string;
    model?: string | null;
    effort?: string | null;
    steerActiveTurn?: boolean;
    expectedTurnId?: string | null;
    additionalContext?: Record<string, string>;
  }): Promise<{ turnId: string | null; steered?: boolean }>;
  interruptThread(threadId: string): Promise<void>;
  threadState(
    threadId: string,
  ): Promise<{ activeTurnId: string | null; isGenerating: boolean }>;
  sessionExists(threadId: string): Promise<boolean>;
  /** Wake the conversation streams of browsers showing the thread. */
  wakeConversation(threadId: string): void;
  /** Record that a person acted on the thread through another app. */
  manualAction(threadId: string, kind: "messages" | "interrupt"): void;
  /** Make sure Codex Deck listens to its app-server's events. */
  subscribe?(): void;
}

/** What the office learns about a turn, reduced to what an office shows. */
export type BridgeItem =
  | { type: "agentMessage"; text: string }
  | { type: "command"; command: string }
  | { type: "fileChange"; paths: string[] }
  | { type: "tool"; name: string }
  | { type: "webSearch" }
  | { type: "reasoning" }
  | { type: "plan" }
  | { type: "other"; kind: string };

export type BridgeEvent = { seq: number; at: number; threadId: string } & (
  | { type: "turn-started"; turnId: string }
  | {
      type: "turn-ended";
      turnId: string;
      outcome: "completed" | "failed" | "interrupted";
      error: string | null;
    }
  | { type: "item"; turnId: string | null; item: BridgeItem }
  | { type: "status"; status: string }
  | { type: "interaction"; kind: string; pending: boolean }
  | {
      type: "error";
      turnId: string | null;
      message: string;
      willRetry: boolean;
    }
);

type BridgeEventInput = BridgeEvent extends infer E
  ? E extends BridgeEvent
    ? Omit<E, "seq" | "at">
    : never
  : never;

const MAX_EVENTS = 2000;
const MAX_TEXT = 8000;
const MAX_WAIT_MS = 25_000;

function text(value: unknown, max = MAX_TEXT): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

/** Keep what the office shows; drop command output, diffs and the like. */
export function reduceItem(raw: Json): BridgeItem {
  const item =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, Json>)
      : {};
  const type = typeof item.type === "string" ? item.type : "";
  switch (type) {
    case "agentMessage":
      return { type: "agentMessage", text: text(item.text) };
    case "commandExecution":
      return { type: "command", command: text(item.command, 300) };
    case "fileChange": {
      const changes = Array.isArray(item.changes) ? item.changes : [];
      const paths = changes
        .map((change) =>
          change && typeof change === "object" && !Array.isArray(change)
            ? text((change as Record<string, Json>).path, 400)
            : "",
        )
        .filter(Boolean)
        .slice(0, 20);
      return { type: "fileChange", paths };
    }
    case "mcpToolCall":
    case "dynamicToolCall":
    case "collabAgentToolCall":
      return { type: "tool", name: text(item.tool, 120) || type };
    case "webSearch":
      return { type: "webSearch" };
    case "reasoning":
      return { type: "reasoning" };
    case "plan":
    case "todoList":
      return { type: "plan" };
    default:
      return { type: "other", kind: type.slice(0, 60) || "item" };
  }
}

/**
 * The events of this process's app-server, kept for the office to read with
 * a cursor (`<epoch>:<seq>`). The epoch changes on every start, so an office
 * that reads after a restart learns it missed events.
 */
export class BridgeEvents {
  readonly epoch = randomUUID().slice(0, 8);
  private events: BridgeEvent[] = [];
  private seq = 0;
  private waiters = new Set<() => void>();

  push(event: BridgeEventInput): void {
    this.events.push({
      ...event,
      seq: ++this.seq,
      at: Date.now(),
    } as BridgeEvent);
    if (this.events.length > MAX_EVENTS)
      this.events.splice(0, this.events.length - MAX_EVENTS);
    for (const wake of [...this.waiters]) wake();
  }

  cursor(): string {
    return `${this.epoch}:${this.seq}`;
  }

  /** Events after `cursor`; `reset` when the cursor is from another start or too old. */
  since(cursor: string | null): {
    cursor: string;
    events: BridgeEvent[];
    reset: boolean;
  } {
    const [epoch, raw] = (cursor ?? "").split(":");
    const after = Number(raw);
    const first = this.events[0]?.seq ?? this.seq + 1;
    if (
      !cursor ||
      epoch !== this.epoch ||
      !Number.isInteger(after) ||
      after > this.seq ||
      after < first - 1
    )
      return { cursor: this.cursor(), events: [], reset: Boolean(cursor) };
    return {
      cursor: this.cursor(),
      events: this.events.filter((event) => event.seq > after),
      reset: false,
    };
  }

  /** Resolve when an event arrives, the time is up, or `signal` aborts. */
  wait(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.waiters.delete(done);
        signal?.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.waiters.add(done);
      signal?.addEventListener("abort", done, { once: true });
    });
  }

  /** Feed the buffer from the plugin bus (the listeners stop with the plugin). */
  listen(ctx: PluginContext): Array<() => void> {
    const ended =
      (outcome: "completed" | "failed" | "interrupted") =>
      (payload: {
        threadId: string;
        turnId: string;
        error: { message: string } | null;
      }) =>
        this.push({
          type: "turn-ended",
          threadId: payload.threadId,
          turnId: payload.turnId,
          outcome,
          error: payload.error?.message ?? null,
        });
    return [
      ctx.on("turn/started", ({ threadId, turnId }) =>
        this.push({ type: "turn-started", threadId, turnId }),
      ),
      ctx.on("turn/completed", ended("completed")),
      ctx.on("turn/failed", ended("failed")),
      ctx.on("turn/interrupted", ended("interrupted")),
      ctx.on("item/completed", ({ threadId, turnId, item }) =>
        this.push({ type: "item", threadId, turnId, item: reduceItem(item) }),
      ),
      ctx.on("thread/status-changed", ({ threadId, status }) =>
        this.push({ type: "status", threadId, status: text(status, 60) }),
      ),
      ctx.on("thread/interactions-changed", ({ threadId, kind, pending }) =>
        this.push({ type: "interaction", threadId, kind, pending }),
      ),
      ctx.on("turn/error", ({ threadId, turnId, message, willRetry }) =>
        this.push({
          type: "error",
          threadId,
          turnId,
          message: text(message, 2000),
          willRetry,
        }),
      ),
    ];
  }
}

function sameSecret(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

const THREAD_ID = /^[\w-]{1,128}$/;
const EFFORT = /^[a-z]{1,20}$/;
const MAX_MESSAGE = 512 * 1024;
const MAX_CONTEXT = 64 * 1024;

function optionalString(value: unknown, pattern?: RegExp): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const trimmed = value.trim();
  if (pattern && !pattern.test(trimmed)) throw new Error("invalid value");
  return trimmed;
}

/**
 * The status tells the office what a failure means: 4xx, nothing reached
 * Codex (the office keeps the message); 5xx, the turn may have started (the
 * office never sends it again).
 */
function failureStatus(error: unknown): number {
  if (error instanceof CodexInputError) return 400;
  if (error instanceof CodexAppServerRpcError) return 409;
  const message = error instanceof Error ? error.message : String(error);
  if (/invalid|required|too long/i.test(message)) return 400;
  if (/not found|unknown thread|no rollout/i.test(message)) return 404;
  return 502;
}

/** One of Codex Deck's Codex homes, as the office's bridge plugin learns it. */
export interface BridgeHome {
  id: string;
  label: string;
  path: string;
}

export interface BridgeRouteOptions {
  deps: CodexDriveDeps;
  events: BridgeEvents;
  /** The current bridge token; requests must send `Authorization: Bearer <token>`. */
  token(): Promise<string | null>;
  /** The office called; `sessions` are the threads it routes through us. */
  seen(sessions: number | null): void;
  homeId: string;
  codexHome: string;
  /**
   * Every Codex home this Codex Deck runs. An office agent whose CODEX_HOME
   * is one of them is routed there with `?codexHome=<id>`.
   */
  homes?: () => BridgeHome[];
  /**
   * The agent home that keeps each office provider's sessions (`dsh`,
   * `antigravity`, …), so the office offers to open those agents' sessions
   * in Codex Deck too.
   */
  agentHomes?: () => Promise<ReadonlyMap<string, OfficeAgentHome>>;
}

/** Mount the bridge under `/bridge` on the plugin's routes. */
export function registerBridgeRoutes(
  routes: Hono,
  options: BridgeRouteOptions,
): void {
  const { deps, events } = options;
  const fail = (c: Context, status: number, error: string) =>
    c.json({ error }, status as 400);
  const authorized = async (c: Context) => {
    const token = await options.token();
    const header = c.req.header("authorization") ?? "";
    const offered = header.startsWith("Bearer ") ? header.slice(7) : "";
    return Boolean(token && offered && sameSecret(offered, token));
  };
  const threadId = (c: Context) => {
    const id = c.req.param("id") ?? "";
    if (!THREAD_ID.test(id)) throw new Error("invalid thread id");
    return id;
  };
  const guard =
    (work: (c: Context) => Promise<Response>) => async (c: Context) => {
      if (!(await authorized(c)))
        return fail(c, 401, "The bridge token is missing or wrong.");
      try {
        return await work(c);
      } catch (error) {
        return fail(
          c,
          failureStatus(error),
          error instanceof Error ? error.message : String(error),
        );
      }
    };

  routes.get(
    "/bridge/hello",
    guard(async (c) => {
      options.seen(null);
      deps.subscribe?.();
      // Never a reason to refuse the hello: Codex turns depend on it.
      const agentHomes = await options.agentHomes?.().catch(() => null);
      return c.json({
        ok: true,
        version: BRIDGE_PROTOCOL_VERSION,
        homeId: options.homeId,
        codexHome: options.codexHome,
        homes: options.homes?.() ?? [],
        agentHomes: Object.fromEntries(
          [...(agentHomes ?? [])].map(([provider, home]) => [
            provider,
            { homeId: home.homeId, label: home.label },
          ]),
        ),
        cursor: events.cursor(),
      });
    }),
  );

  routes.post(
    "/bridge/threads",
    guard(async (c) => {
      const body = (await c.req.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;
      const cwd = optionalString(body.cwd);
      if (!cwd || !isAbsolute(cwd)) throw new Error("cwd is required");
      deps.subscribe?.();
      const id = await deps.createThread({
        cwd,
        model: optionalString(body.model),
        effort: optionalString(body.effort, EFFORT),
        // An office agent runs unattended, as the office's own Codex runs do.
        approvalPolicy: "never",
        sandbox: "danger-full-access",
      });
      return c.json({ threadId: id });
    }),
  );

  routes.get(
    "/bridge/threads/:id",
    guard(async (c) => {
      const id = threadId(c);
      const exists = await deps.sessionExists(id);
      if (!exists)
        return c.json({
          exists: false,
          activeTurnId: null,
          isGenerating: false,
        });
      const state = await deps.threadState(id).catch(() => null);
      return c.json({
        exists: true,
        activeTurnId: state?.activeTurnId ?? null,
        isGenerating: state?.isGenerating ?? false,
      });
    }),
  );

  routes.post(
    "/bridge/threads/:id/turns",
    guard(async (c) => {
      const id = threadId(c);
      const body = (await c.req.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;
      const message = typeof body.text === "string" ? body.text : "";
      if (!message.trim()) throw new Error("text is required");
      if (message.length > MAX_MESSAGE) throw new Error("text is too long");
      const context = optionalString(body.context);
      if (context && context.length > MAX_CONTEXT)
        throw new Error("context is too long");
      const steer = body.steer === true;
      deps.subscribe?.();
      const result = await deps.sendMessage({
        threadId: id,
        text: message,
        model: optionalString(body.model),
        effort: optionalString(body.effort, EFFORT),
        ...(steer
          ? {
              steerActiveTurn: true,
              expectedTurnId: optionalString(body.expectedTurnId, THREAD_ID),
            }
          : {}),
        ...(context ? { additionalContext: { spritecubby: context } } : {}),
      });
      deps.manualAction(id, "messages");
      deps.wakeConversation(id);
      return c.json({
        turnId: result.turnId,
        steered: result.steered === true,
      });
    }),
  );

  routes.post(
    "/bridge/threads/:id/interrupt",
    guard(async (c) => {
      const id = threadId(c);
      await deps.interruptThread(id);
      deps.manualAction(id, "interrupt");
      return c.json({ ok: true });
    }),
  );

  routes.get(
    "/bridge/events",
    guard(async (c) => {
      const sessions = Number(c.req.query("sessions"));
      options.seen(
        Number.isInteger(sessions) && sessions >= 0 ? sessions : null,
      );
      const cursor = c.req.query("since") ?? null;
      const waitMs = Math.min(
        MAX_WAIT_MS,
        Math.max(0, Number(c.req.query("waitMs")) || 0),
      );
      let page = events.since(cursor);
      // A reader without a cursor only learns where "now" is; it never waits.
      if (cursor && !page.reset && page.events.length === 0 && waitMs > 0) {
        await events.wait(waitMs, c.req.raw.signal);
        page = events.since(cursor);
      }
      return c.json(page);
    }),
  );
}
