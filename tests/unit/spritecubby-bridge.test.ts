import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { CodexAppServerRpcError } from "../../api/codex-app-server";
import {
  BridgeEvents,
  reduceItem,
  registerBridgeRoutes,
  type CodexDriveDeps,
} from "../../builtin-plugins/spritecubby/bridge";
import { parseSettings } from "../../builtin-plugins/spritecubby/types";

const TOKEN = "bridge-token-for-tests";

type ProviderEvent = { type: string; [key: string]: unknown };
type Listener = (event: ProviderEvent) => void;

/** The office's built-in Codex provider, as far as the routed one uses it. */
function fakeBase() {
  const listeners = new Map<string, Set<Listener>>();
  const calls = { sent: [] as string[], resumed: [] as string[] };
  return {
    calls,
    emit(id: string, event: ProviderEvent) {
      for (const listener of listeners.get(id) ?? []) listener(event);
    },
    running: new Set<string>(),
    info: {
      id: "codex",
      name: "Codex CLI",
      description: "",
      models: [],
      capabilities: {
        steer: false,
        resume: true,
        questions: false,
        exclusiveSession: true,
        interrupt: true,
      },
    },
    async resume(id: string) {
      calls.resumed.push(id);
    },
    async send(id: string) {
      calls.sent.push(id);
    },
    on(id: string, listener: Listener) {
      const set = listeners.get(id) ?? new Set<Listener>();
      set.add(listener);
      listeners.set(id, set);
      return () => set.delete(listener);
    },
    hasRunningTurn(id: string) {
      return this.running.has(id);
    },
    async close() {},
    async shutdown() {},
  };
}

/** Codex Deck's side: real bridge routes over fake Codex sessions, on a port. */
async function deck() {
  const events = new BridgeEvents();
  const calls = {
    created: [] as unknown[],
    sent: [] as Array<Record<string, unknown>>,
    interrupted: [] as string[],
    actions: [] as string[][],
  };
  const control = { generating: false, failNext: null as Error | null };
  const deps: CodexDriveDeps = {
    createThread: async (input) => {
      calls.created.push(input);
      return "thread-1";
    },
    sendMessage: async (input) => {
      if (control.failNext) {
        const error = control.failNext;
        control.failNext = null;
        throw error;
      }
      calls.sent.push(input as Record<string, unknown>);
      return input.steerActiveTurn
        ? { turnId: input.expectedTurnId ?? null, steered: true }
        : { turnId: "turn-1" };
    },
    interruptThread: async (threadId) => {
      calls.interrupted.push(threadId);
      events.push({
        type: "turn-ended",
        threadId,
        turnId: "turn-1",
        outcome: "interrupted",
        error: null,
      });
    },
    threadState: async () => ({
      activeTurnId: control.generating ? "other-turn" : null,
      isGenerating: control.generating,
    }),
    sessionExists: async (threadId) =>
      threadId === "thread-1" || threadId === "existing",
    wakeConversation: () => undefined,
    manualAction: (threadId, kind) => calls.actions.push([threadId, kind]),
  };
  const routes = new Hono();
  registerBridgeRoutes(routes, {
    deps,
    events,
    token: async () => TOKEN,
    seen: () => undefined,
    homeId: "main",
    codexHome: "/tmp/codex-home",
  });
  const app = new Hono();
  app.route("/api/plugins/codex-deck.spritecubby/routes", routes);
  const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
    const running = serve(
      { fetch: app.fetch, port: 0, hostname: "127.0.0.1" },
      () => resolve(running),
    );
  });
  const port = (server.address() as AddressInfo).port;
  return {
    events,
    calls,
    control,
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        (
          server as unknown as { closeAllConnections?: () => void }
        ).closeAllConnections?.();
      }),
  };
}

/** The office plugin's routed provider, loaded as the office loads it. */
async function routedProvider(
  deckUrl: string,
  base: ReturnType<typeof fakeBase>,
) {
  const module = await import(
    pathToFileURL(
      join(process.cwd(), "builtin-plugins/spritecubby/office-plugin/host.js"),
    ).href
  );
  const bridge = new module.BridgeClient(() => ({
    deckUrl,
    token: TOKEN,
    bridgeCodex: true,
  }));
  return new module.RoutedCodex(base, bridge, () => undefined);
}

async function until(check: () => boolean, ms = 3000) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test("a new office agent's turn runs through Codex Deck and reports back to the office", async () => {
  const codexDeck = await deck();
  const base = fakeBase();
  const routed = await routedProvider(codexDeck.url, base);
  try {
    const seen: ProviderEvent[] = [];
    const pending = await routed.create({
      cwd: "/work/app",
      model: "",
      reasoningEffort: "",
      systemPrompt: "Review carefully.",
    });
    routed.on(pending, (event: ProviderEvent) => seen.push(event));
    routed.on("thread-1", (event: ProviderEvent) => seen.push(event));

    await routed.send(pending, "Check the parser");
    assert.deepEqual(codexDeck.calls.created, [
      {
        cwd: "/work/app",
        model: null,
        effort: null,
        approvalPolicy: "never",
        sandbox: "danger-full-access",
      },
    ]);
    assert.equal(codexDeck.calls.sent[0]?.text, "Check the parser");
    assert.deepEqual(codexDeck.calls.sent[0]?.additionalContext, {
      spritecubby: "Review carefully.",
    });
    assert.deepEqual(
      seen.find((event) => event.type === "session"),
      { type: "session", sessionId: "thread-1" },
    );
    assert.deepEqual(
      codexDeck.calls.actions,
      [["thread-1", "messages"]],
      "the Codex pane hears of the message",
    );
    assert.equal(routed.hasRunningTurn("thread-1"), true);
    assert.equal(
      base.calls.sent.length,
      0,
      "the office's own codex exec is not used",
    );

    codexDeck.events.push({
      type: "item",
      threadId: "thread-1",
      turnId: "turn-1",
      item: { type: "command", command: "npm test" },
    });
    codexDeck.events.push({
      type: "item",
      threadId: "thread-1",
      turnId: "turn-1",
      item: { type: "agentMessage", text: "All green." },
    });
    codexDeck.events.push({
      type: "turn-ended",
      threadId: "thread-1",
      turnId: "turn-1",
      outcome: "completed",
      error: null,
    });
    await until(() => seen.some((event) => event.type === "turn_end"));
    const types = seen.map((event) => event.type);
    assert.ok(
      seen.some(
        (event) =>
          event.type === "activity" && event.text === "Running: npm test",
      ),
    );
    assert.ok(
      seen.some(
        (event) => event.type === "message" && event.text === "All green.",
      ),
    );
    assert.ok(
      types.indexOf("process_end") < types.indexOf("turn_end"),
      "the office learns the turn is over before it ends",
    );
    // The office has read this turn's end from the transcript by then; an id
    // here would make it drop this report as a duplicate.
    assert.equal(
      seen.find((event) => event.type === "turn_end")?.turnId,
      undefined,
    );
    assert.equal(routed.hasRunningTurn("thread-1"), false);
  } finally {
    await routed.shutdown();
    await codexDeck.close();
  }
});

test("steering and stopping a routed turn go through Codex Deck", async () => {
  const codexDeck = await deck();
  const base = fakeBase();
  const routed = await routedProvider(codexDeck.url, base);
  try {
    await routed.resume("existing", {
      cwd: "/work",
      model: "gpt-5",
      reasoningEffort: "high",
      systemPrompt: "",
    });
    const seen: ProviderEvent[] = [];
    routed.on("existing", (event: ProviderEvent) => seen.push(event));
    await routed.send("existing", "Start");
    assert.equal(codexDeck.calls.sent[0]?.model, "gpt-5");
    assert.equal(codexDeck.calls.sent[0]?.effort, "high");
    assert.equal(await routed.steer("existing", "Also check docs"), true);
    assert.equal(codexDeck.calls.sent[1]?.steerActiveTurn, true);
    assert.equal(codexDeck.calls.sent[1]?.expectedTurnId, "turn-1");
    assert.equal(await routed.interrupt("existing"), true);
    assert.deepEqual(codexDeck.calls.interrupted, ["existing"]);
    assert.ok(
      seen.some(
        (event) => event.type === "status" && event.activity === "Stopped",
      ),
    );
    assert.equal(routed.hasRunningTurn("existing"), false);
  } finally {
    await routed.shutdown();
    await codexDeck.close();
  }
});

test("sessions Codex Deck does not have, and an unreachable Codex Deck, stay with the office's own Codex", async () => {
  const codexDeck = await deck();
  const base = fakeBase();
  const routed = await routedProvider(codexDeck.url, base);
  const offline = await routedProvider("http://127.0.0.1:9", fakeBase());
  try {
    await routed.resume("from-another-home", {
      cwd: "/w",
      model: "",
      reasoningEffort: "",
      systemPrompt: "",
    });
    await routed.send("from-another-home", "Hi");
    assert.deepEqual(base.calls.sent, ["from-another-home"]);
    assert.equal(codexDeck.calls.sent.length, 0);

    await offline.resume("existing", {
      cwd: "/w",
      model: "",
      reasoningEffort: "",
      systemPrompt: "",
    });
    await offline.send("existing", "Hi");
    assert.deepEqual(offline.base.calls.sent, ["existing"]);
  } finally {
    await routed.shutdown();
    await offline.shutdown();
    await codexDeck.close();
  }
});

test("a refused send keeps the office's message; a send that may have arrived is never repeated", async () => {
  const codexDeck = await deck();
  const routed = await routedProvider(codexDeck.url, fakeBase());
  try {
    await routed.resume("existing", {
      cwd: "/w",
      model: "",
      reasoningEffort: "",
      systemPrompt: "",
    });
    codexDeck.control.failNext = new CodexAppServerRpcError(
      -32600,
      "turn/start refused",
    );
    await assert.rejects(
      () => routed.send("existing", "One"),
      (error: { deliveryKind?: string }) => error.deliveryKind === "failed",
    );
    codexDeck.control.failNext = new Error("socket hang up");
    await assert.rejects(
      () => routed.send("existing", "Two"),
      (error: { deliveryKind?: string }) => error.deliveryKind === "uncertain",
    );
    codexDeck.control.generating = true;
    await assert.rejects(
      () => routed.send("existing", "Three"),
      /running a turn/,
    );
    assert.equal(routed.hasRunningTurn("existing"), false);
  } finally {
    await routed.shutdown();
    await codexDeck.close();
  }
});

test("the bridge needs its token", async () => {
  const codexDeck = await deck();
  try {
    const base = `${codexDeck.url}/api/plugins/codex-deck.spritecubby/routes/bridge`;
    assert.equal((await fetch(`${base}/hello`)).status, 401);
    assert.equal(
      (
        await fetch(`${base}/hello`, {
          headers: { authorization: "Bearer wrong" },
        })
      ).status,
      401,
    );
    const hello = await fetch(`${base}/hello`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    assert.equal(hello.status, 200);
    assert.equal(((await hello.json()) as { version: number }).version, 1);
  } finally {
    await codexDeck.close();
  }
});

test("bridge events replay from a cursor and tell a reader from another start to reset", () => {
  const events = new BridgeEvents();
  const start = events.since(null);
  assert.equal(start.reset, false);
  events.push({ type: "turn-started", threadId: "t", turnId: "u" });
  const page = events.since(start.cursor);
  assert.equal(page.events.length, 1);
  assert.equal(events.since(page.cursor).events.length, 0);
  assert.equal(events.since("other-epoch:3").reset, true);
});

test("items are reduced to what the office shows", () => {
  assert.deepEqual(
    reduceItem({
      type: "commandExecution",
      command: "ls",
      aggregatedOutput: "x".repeat(10_000),
    }),
    { type: "command", command: "ls" },
  );
  assert.deepEqual(
    reduceItem({
      type: "fileChange",
      changes: [{ path: "/a/b.ts", diff: "…" }],
    }),
    { type: "fileChange", paths: ["/a/b.ts"] },
  );
  assert.deepEqual(reduceItem(null), { type: "other", kind: "item" });
});

test("settings are validated before they are stored", () => {
  assert.deepEqual(
    parseSettings({
      source: { kind: "git", url: "https://example.com/sc.git", ref: "feat/x" },
    }).source,
    {
      kind: "git",
      url: "https://example.com/sc.git",
      ref: "feat/x",
    },
  );
  assert.throws(
    () => parseSettings({ source: { kind: "path", path: "relative/dir" } }),
    /absolute/,
  );
  assert.throws(
    () => parseSettings({ source: { kind: "git", url: "not a url" } }),
    /Git repository URL/,
  );
  assert.throws(
    () =>
      parseSettings({
        source: {
          kind: "git",
          url: "https://x/y.git",
          ref: "--upload-pack=evil",
        },
      }),
    /Git does not allow/,
  );
  assert.throws(() => parseSettings({ port: 70000 }), /port/);
  assert.equal(parseSettings(undefined).bridgeCodex, true);
});
