// Codex Deck bridge — the office half.
//
// Codex Deck installs this plugin into a SpriteCubby office it runs (or
// attaches to) and writes `connection.json` beside it. While the connection
// says so, the office's Codex agents run their turns through Codex Deck's own
// Codex app-server instead of `codex exec`:
//
// - Codex lets one process write a thread at a time. Codex Deck's app-server
//   holds that lock for every session its Codex pane opened, so the office's
//   own `codex exec resume` would be refused there. Through Codex Deck both
//   apps drive one app-server, and either can start a turn.
// - A turn the office starts appears live in Codex Deck's Codex pane; a turn
//   started in the pane appears in the office through its transcript monitor.
// - Steering works (the app-server can steer a running turn), and an approval
//   a turn waits for is answered in Codex Deck.
//
// When Codex Deck cannot be reached, a session it does not know, or a turn
// the built-in provider is already running, goes to the built-in provider
// unchanged. Plain JavaScript, no dependencies: the office imports it as is.

import { readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

const HERE = dirname(fileURLToPath(import.meta.url));
const CONNECTION_FILE = join(HERE, "connection.json");
const BRIDGE_VERSION = 1;
const HELLO_TTL_MS = 10_000;
const POLL_WAIT_MS = 20_000;
/** A routed turn whose end was not seen is checked against Codex Deck this often. */
const WATCHDOG_MS = 15_000;
/** How long Codex Deck may be unreachable before a routed turn is given up. */
const LOST_AFTER_MS = 90_000;
const STOP_WAIT_MS = 15_000;
const HEARTBEAT_MS = 20_000;

/** connection.json, re-read whenever it changes (Codex Deck rewrites it on start). */
function connectionReader() {
  let cached = null;
  let mtime = -1;
  return () => {
    try {
      const stat = statSync(CONNECTION_FILE);
      if (stat.mtimeMs !== mtime) {
        mtime = stat.mtimeMs;
        const value = JSON.parse(readFileSync(CONNECTION_FILE, "utf8"));
        cached =
          value &&
          typeof value.deckUrl === "string" &&
          typeof value.token === "string"
            ? value
            : null;
      }
    } catch {
      cached = null;
      mtime = -1;
    }
    return cached;
  };
}

/** An error the office reads as a delivery outcome (`deliveryKind`). */
function deliveryError(kind, message) {
  return Object.assign(new Error(message), { deliveryKind: kind });
}

class BridgeClient {
  constructor(readConnection) {
    this.readConnection = readConnection;
    this.helloAt = 0;
    this.helloUrl = "";
    this.helloCursor = null;
    this.unreachableSince = null;
  }

  connection() {
    return this.readConnection();
  }

  async request(path, init = {}) {
    const connection = this.connection();
    if (!connection) throw new Error("Codex Deck is not connected");
    const response = await fetch(
      `${connection.deckUrl}/api/plugins/codex-deck.spritecubby/routes/bridge${path}`,
      {
        method: init.method ?? "GET",
        headers: {
          authorization: `Bearer ${connection.token}`,
          ...(init.body === undefined
            ? {}
            : { "content-type": "application/json" }),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        signal: init.signal ?? AbortSignal.timeout(init.timeoutMs ?? 15_000),
      },
    );
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      const error = new Error(
        payload?.error ?? `Codex Deck answered ${response.status}`,
      );
      error.status = response.status;
      throw error;
    }
    return payload;
  }

  /** True when Codex Deck answers the bridge; cached for a few seconds. */
  async ready() {
    const connection = this.connection();
    if (!connection || connection.bridgeCodex === false) return false;
    if (
      this.helloUrl === connection.deckUrl &&
      Date.now() - this.helloAt < HELLO_TTL_MS
    )
      return true;
    try {
      const hello = await this.request("/hello", { timeoutMs: 3000 });
      if (hello?.version !== BRIDGE_VERSION) return false;
      this.helloCursor = typeof hello.cursor === "string" ? hello.cursor : null;
      this.helloAt = Date.now();
      this.helloUrl = connection.deckUrl;
      this.unreachableSince = null;
      return true;
    } catch {
      this.helloAt = 0;
      return false;
    }
  }
}

function activityFor(item) {
  switch (item?.type) {
    case "agentMessage": {
      const text = (item.text ?? "").trim();
      return text
        ? text.length > 70
          ? `${text.slice(0, 67)}…`
          : text
        : "Replying";
    }
    case "command":
      return item.command
        ? `Running: ${item.command.slice(0, 90)}`
        : "Running a command";
    case "fileChange": {
      const name = item.paths?.[0]?.split("/").pop();
      return name ? `Editing ${name}` : "Editing files";
    }
    case "tool":
      return `Using ${item.name || "a tool"}`;
    case "webSearch":
      return "Searching the web";
    case "reasoning":
      return "Thinking";
    case "plan":
      return "Updating the plan";
    default:
      return null;
  }
}

/**
 * The office's `codex` provider while this plugin runs: new turns go through
 * Codex Deck; everything else (and every turn while Codex Deck is away) goes
 * to the built-in provider, which stays registered underneath.
 */
class RoutedCodex {
  constructor(base, bridge, log) {
    this.base = base;
    this.bridge = bridge;
    this.log = log;
    /** sessionId → SessionOptions, for every session the office registered. */
    this.options = new Map();
    /** sessionId → the routed turn running now. */
    this.turns = new Map();
    /** sessionId → listeners added through `on`. */
    this.listeners = new Map();
    this.cursor = null;
    this.polling = false;
    this.closed = false;
    /** Aborts the long poll in flight when the provider shuts down. */
    this.pollAbort = new AbortController();
    this.watchdog = setInterval(() => void this.checkTurns(), WATCHDOG_MS);
    this.watchdog.unref?.();
    // A heartbeat, so Codex Deck can show that the office is connected.
    this.heartbeat = setInterval(() => void this.bridge.ready(), HEARTBEAT_MS);
    this.heartbeat.unref?.();
    void this.bridge.ready();
    // The built-in provider's optional readers keep working as they were.
    for (const name of [
      "sessionIdentity",
      "readSession",
      "readSessionMessages",
    ]) {
      if (typeof base[name] === "function")
        this[name] = (...args) => base[name](...args);
    }
  }

  get info() {
    const base = this.base.info;
    const connected =
      this.bridge.connection()?.bridgeCodex !== false &&
      this.bridge.connection() !== null;
    if (!connected) return base;
    return {
      ...base,
      name: `${base.name} · Codex Deck`,
      description:
        "Codex CLI. Turns run through Codex Deck's Codex app-server, so this agent's session is shared with Codex Deck's Codex pane.",
      // The app-server can steer a running turn. A turn Codex Deck's pane
      // runs is waited for, never probed with a second writer.
      capabilities: {
        ...base.capabilities,
        steer: true,
        exclusiveSession: false,
      },
    };
  }

  refreshInfo() {
    return this.base.refreshInfo
      ? this.base.refreshInfo().then(() => this.info)
      : Promise.resolve(this.info);
  }

  async create(options) {
    const sessionId = `pending-${randomUUID()}`;
    this.options.set(sessionId, options);
    await this.base.resume(sessionId, options);
    return sessionId;
  }

  async resume(sessionId, options) {
    this.options.set(sessionId, options);
    await this.base.resume(sessionId, options);
  }

  on(sessionId, listener) {
    let set = this.listeners.get(sessionId);
    if (!set) {
      set = new Set();
      this.listeners.set(sessionId, set);
    }
    set.add(listener);
    const offBase = this.base.on(sessionId, listener);
    return () => {
      offBase();
      const current = this.listeners.get(sessionId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) this.listeners.delete(sessionId);
    };
  }

  emit(sessionId, event) {
    for (const listener of [...(this.listeners.get(sessionId) ?? [])]) {
      try {
        listener(event);
      } catch {
        // a listener failure never breaks the provider
      }
    }
  }

  hasRunningTurn(sessionId) {
    return this.turns.has(sessionId) || this.base.hasRunningTurn(sessionId);
  }

  async send(sessionId, text) {
    if (this.base.hasRunningTurn(sessionId))
      throw new Error("Codex session already has a running turn");
    if (this.turns.has(sessionId))
      throw new Error("Codex session already has a running turn");
    if (!(await this.bridge.ready())) return this.base.send(sessionId, text);
    const options = this.options.get(sessionId) ?? {
      cwd: "",
      model: "",
      reasoningEffort: "",
      systemPrompt: "",
    };

    let threadId = sessionId;
    if (sessionId.startsWith("pending-")) {
      // A new agent: Codex Deck starts its thread, so the pane lists it at once.
      let created;
      try {
        created = await this.bridge.request("/threads", {
          method: "POST",
          body: {
            cwd: options.cwd,
            model: options.model || null,
            effort: options.reasoningEffort || null,
          },
        });
      } catch (error) {
        throw deliveryError(
          "failed",
          `Codex Deck could not start a session: ${error.message}`,
        );
      }
      threadId = created.threadId;
      await this.adopt(sessionId, threadId, options);
    } else {
      const state = await this.bridge
        .request(`/threads/${encodeURIComponent(threadId)}`)
        .catch(() => null);
      // A session this Codex Deck's home does not have stays with the built-in provider.
      if (!state || !state.exists) return this.base.send(sessionId, text);
      if (state.isGenerating) {
        // The Codex pane runs a turn here; the office waits and sends after it.
        throw deliveryError(
          "failed",
          "Codex Deck is running a turn in this session; the message waits until it ends.",
        );
      }
    }

    // Events older than this request belong to earlier turns of the session.
    const turn = {
      threadId,
      turnId: null,
      requestedAt: Date.now(),
      stopping: false,
      ended: false,
      stopWaiters: [],
      lastEventAt: Date.now(),
      errored: false,
    };
    this.cursor ??= this.bridge.helloCursor;
    this.turns.set(threadId, turn);
    this.emit(threadId, {
      type: "status",
      status: "busy",
      activity: "Thinking",
    });
    this.ensurePolling();
    let result;
    try {
      result = await this.bridge.request(
        `/threads/${encodeURIComponent(threadId)}/turns`,
        {
          method: "POST",
          body: {
            text,
            model: options.model || null,
            effort: options.reasoningEffort || null,
            context: options.systemPrompt?.trim() || null,
          },
          timeoutMs: 60_000,
        },
      );
    } catch (error) {
      this.turns.delete(threadId);
      // Codex Deck refused, or was not even reached: nothing reached Codex, so the office keeps the message.
      const refused =
        typeof error.status === "number"
          ? error.status < 500
          : error?.cause?.code === "ECONNREFUSED";
      if (refused) {
        this.emit(threadId, {
          type: "status",
          status: "idle",
          activity: "Idle",
        });
        throw deliveryError("failed", error.message);
      }
      // A lost answer may still have started the turn: never send it twice.
      throw deliveryError(
        "uncertain",
        `Codex Deck did not confirm the message: ${error.message}`,
      );
    }
    if (turn.ended) return;
    turn.turnId = result?.turnId ?? turn.turnId;
    turn.lastEventAt = Date.now();
  }

  /** Move a pending session onto the thread Codex Deck started for it. */
  async adopt(pendingId, threadId, options) {
    this.options.delete(pendingId);
    this.options.set(threadId, options);
    await this.base.resume(threadId, options).catch(() => undefined);
    // The office re-subscribes on the real id when it hears this.
    this.emit(pendingId, { type: "session", sessionId: threadId });
  }

  async steer(sessionId, text) {
    const turn = this.turns.get(sessionId);
    if (!turn || turn.ended || turn.stopping || !turn.turnId) return false;
    const options = this.options.get(sessionId);
    try {
      const result = await this.bridge.request(
        `/threads/${encodeURIComponent(sessionId)}/turns`,
        {
          method: "POST",
          body: {
            text,
            steer: true,
            expectedTurnId: turn.turnId,
            context: options?.systemPrompt?.trim() || null,
          },
        },
      );
      return result?.steered === true;
    } catch {
      return false;
    }
  }

  async interrupt(sessionId) {
    if (
      this.base.hasRunningTurn(sessionId) &&
      typeof this.base.interrupt === "function"
    )
      return this.base.interrupt(sessionId);
    const turn = this.turns.get(sessionId);
    if (!turn || turn.ended) return false;
    turn.stopping = true;
    const ended = new Promise((resolve) => turn.stopWaiters.push(resolve));
    try {
      await this.bridge.request(
        `/threads/${encodeURIComponent(sessionId)}/interrupt`,
        { method: "POST" },
      );
    } catch (error) {
      this.log(`interrupt through Codex Deck failed: ${error.message}`);
    }
    const timer = new Promise((resolve) => setTimeout(resolve, STOP_WAIT_MS));
    await Promise.race([ended, timer]);
    // Codex Deck never reported the end: the stop decides it.
    if (!turn.ended) this.endTurn(turn, "interrupted", null);
    return true;
  }

  async close(sessionId) {
    if (this.turns.has(sessionId))
      await this.interrupt(sessionId).catch(() => undefined);
    this.options.delete(sessionId);
    await this.base.close(sessionId);
  }

  async shutdown() {
    // The built-in provider belongs to the office, and Codex Deck's turns to
    // Codex Deck: only this provider's own bookkeeping stops here.
    this.closed = true;
    this.pollAbort.abort();
    clearInterval(this.watchdog);
    clearInterval(this.heartbeat);
    this.turns.clear();
  }

  endTurn(turn, outcome, error) {
    if (turn.ended) return;
    turn.ended = true;
    if (this.turns.get(turn.threadId) === turn)
      this.turns.delete(turn.threadId);
    const id = turn.threadId;
    this.emit(id, { type: "process_end", accepted: true });
    if (outcome === "interrupted") {
      if (!turn.errored) {
        const activity = turn.stopping ? "Stopped" : "Stopped in Codex Deck";
        this.emit(id, { type: "activity", text: activity });
        this.emit(id, { type: "status", status: "idle", activity });
      }
    } else if (outcome === "failed") {
      this.emit(id, {
        type: "error",
        message: error || "The Codex turn failed",
      });
    } else {
      this.emit(id, { type: "activity", text: "Done" });
      this.emit(id, { type: "status", status: "idle", activity: "Idle" });
    }
    // No turn id, as the built-in provider does: the office has already read
    // this turn's end from the transcript (on process_end) under that id, and
    // would take a second report of it for a duplicate and keep the turn open.
    this.emit(id, { type: "turn_end" });
    for (const resolve of turn.stopWaiters.splice(0)) resolve();
  }

  turnFor(event) {
    const turn = this.turns.get(event.threadId);
    if (!turn || turn.ended || event.at < turn.requestedAt) return null;
    if (event.turnId && turn.turnId && event.turnId !== turn.turnId)
      return null;
    // Before Codex Deck answered with the turn id, the first one seen is it.
    if (event.turnId && !turn.turnId) turn.turnId = event.turnId;
    return turn;
  }

  handle(event) {
    const turn = this.turnFor(event);
    if (event.type === "turn-started") return;
    if (!turn) return;
    turn.lastEventAt = Date.now();
    const id = turn.threadId;
    if (event.type === "item") {
      if (event.item.type === "agentMessage" && event.item.text.trim())
        this.emit(id, { type: "message", text: event.item.text.trim() });
      const activity = activityFor(event.item);
      if (activity && !turn.stopping)
        this.emit(id, { type: "activity", text: activity });
    } else if (event.type === "interaction") {
      if (turn.stopping) return;
      if (event.pending) {
        const what = event.kind === "approval" ? "approval" : "an answer";
        this.emit(id, {
          type: "status",
          status: "waiting",
          activity: `Waiting for ${what} in Codex Deck`,
        });
      } else {
        this.emit(id, { type: "status", status: "busy", activity: "Thinking" });
      }
    } else if (event.type === "error") {
      if (!event.willRetry) {
        turn.errored = true;
        this.emit(id, { type: "error", message: event.message });
      }
    } else if (event.type === "turn-ended") {
      this.endTurn(turn, event.outcome, event.error);
    }
  }

  ensurePolling() {
    if (this.polling || this.closed) return;
    this.polling = true;
    void this.poll().finally(() => {
      this.polling = false;
      if (this.turns.size > 0 && !this.closed)
        setTimeout(() => this.ensurePolling(), 1000).unref?.();
    });
  }

  /** Follow Codex Deck's events while a routed turn runs. */
  async poll() {
    let delay = 500;
    while (!this.closed && this.turns.size > 0) {
      try {
        const query = new URLSearchParams({
          waitMs: String(POLL_WAIT_MS),
          sessions: String(this.turns.size),
        });
        if (this.cursor) query.set("since", this.cursor);
        const page = await this.bridge.request(`/events?${query}`, {
          signal: AbortSignal.any([
            this.pollAbort.signal,
            AbortSignal.timeout(POLL_WAIT_MS + 10_000),
          ]),
        });
        this.bridge.unreachableSince = null;
        delay = 500;
        if (page.reset) await this.checkTurns(true);
        this.cursor = page.cursor;
        for (const event of page.events ?? []) this.handle(event);
      } catch (error) {
        if (this.closed) return;
        this.bridge.unreachableSince ??= Date.now();
        if (Date.now() - this.bridge.unreachableSince > LOST_AFTER_MS) {
          for (const turn of [...this.turns.values()]) {
            turn.errored = true;
            this.endTurn(
              turn,
              "failed",
              `Lost Codex Deck while the turn was running (${error.message}).`,
            );
          }
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, delay));
        delay = Math.min(5000, delay * 2);
      }
    }
  }

  /**
   * Ask Codex Deck about routed turns whose end may have been missed (a
   * restart of Codex Deck, a long sleep). A turn Codex Deck no longer runs
   * ends here.
   */
  async checkTurns(force = false) {
    for (const turn of [...this.turns.values()]) {
      if (turn.ended || !turn.turnId) continue;
      if (!force && Date.now() - turn.lastEventAt < WATCHDOG_MS) continue;
      try {
        const state = await this.bridge.request(
          `/threads/${encodeURIComponent(turn.threadId)}`,
          { timeoutMs: 5000 },
        );
        if (
          !state.isGenerating ||
          (state.activeTurnId && state.activeTurnId !== turn.turnId)
        ) {
          this.endTurn(turn, "completed", null);
        } else {
          turn.lastEventAt = Date.now();
        }
      } catch {
        // unreachable: the poll loop decides when to give up
      }
    }
  }
}

// Named exports for Codex Deck's tests; the office uses the default export.
export { BridgeClient, RoutedCodex };

export default {
  async apply(ctx) {
    const readConnection = connectionReader();
    const connection = readConnection();
    if (!connection) {
      ctx.log(
        "connection.json is missing; Codex agents run as usual. Codex Deck writes it when it starts the office.",
      );
      return;
    }
    if (connection.bridgeCodex === false) {
      ctx.log(
        "Codex Deck asked for Codex agents to run on their own; nothing is routed.",
      );
      return;
    }
    if (!ctx.providers?.override) {
      ctx.log(
        "This office cannot override providers; Codex agents run as usual.",
      );
      return;
    }
    const bridge = new BridgeClient(readConnection);
    await ctx.providers.override(
      "codex",
      (base) => new RoutedCodex(base, bridge, (message) => ctx.log(message)),
    );
    ctx.log(`Codex agents run through Codex Deck at ${connection.deckUrl}.`);
  },
};
