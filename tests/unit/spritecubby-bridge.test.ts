import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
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
import { agentHomeId } from "../../builtin-plugins/spritecubby/server";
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

/** One Codex Deck home's fake Codex sessions and the bridge events of its process. */
function fakeHome() {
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
  return { events, calls, control, deps };
}

/** Serve `app` on a free port. */
async function listen(app: Hono) {
  const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
    const running = serve(
      { fetch: app.fetch, port: 0, hostname: "127.0.0.1" },
      () => resolve(running),
    );
  });
  const port = (server.address() as AddressInfo).port;
  return {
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

/** Codex Deck's side: real bridge routes over fake Codex sessions, on a port. */
async function deck() {
  const home = fakeHome();
  const routes = new Hono();
  registerBridgeRoutes(routes, {
    deps: home.deps,
    events: home.events,
    token: async () => TOKEN,
    seen: () => undefined,
    homeId: "main",
    codexHome: "/tmp/codex-home",
  });
  const app = new Hono();
  app.route("/api/plugins/codex-deck.spritecubby/routes", routes);
  return { ...home, ...(await listen(app)) };
}

/**
 * A Codex Deck with two Codex homes, each served by its own process: a
 * request with `?codexHome=work` reaches the work home's routes, as Codex
 * Deck's own forwarding does.
 */
async function twoHomeDeck(paths: { main: string; work: string }) {
  const homes = [
    { id: "main", label: "Main", path: paths.main },
    { id: "work", label: "Work", path: paths.work },
  ];
  const main = fakeHome();
  const work = fakeHome();
  const control = {
    /** `disabled`: SpriteCubby is off in the work home, as Codex Deck answers then. */
    workState: "active" as "active" | "disabled",
    /** Requests the work home answers while its process still loads plugins. */
    workStarting: 0,
  };
  const mount = (
    home: ReturnType<typeof fakeHome>,
    id: string,
    path: string,
  ) => {
    const routes = new Hono();
    registerBridgeRoutes(routes, {
      deps: home.deps,
      events: home.events,
      token: async () => TOKEN,
      seen: () => undefined,
      homeId: id,
      codexHome: path,
      homes: () => homes,
    });
    const app = new Hono();
    app.route("/api/plugins/codex-deck.spritecubby/routes", routes);
    return app;
  };
  const mainApp = mount(main, "main", paths.main);
  const workApp = mount(work, "work", paths.work);
  const app = new Hono();
  app.all("*", async (c) => {
    const url = new URL(c.req.url);
    const home = url.searchParams.get("codexHome");
    if (home && home !== "work")
      return c.json({ error: "Unknown Codex home" }, 404);
    // Codex Deck's answers for a plugin without active routes.
    if (home && control.workStarting > 0) {
      control.workStarting -= 1;
      return c.json({ error: "No active routes.", state: "loading" }, 503);
    }
    if (home && control.workState === "disabled")
      return c.json({ error: "No active routes.", state: "disabled" }, 503);
    url.searchParams.delete("codexHome");
    const method = c.req.method;
    const request = new Request(url, {
      method,
      headers: c.req.raw.headers,
      ...(method === "GET" || method === "HEAD"
        ? {}
        : { body: await c.req.arrayBuffer() }),
    });
    return (home ? workApp : mainApp).fetch(request);
  });
  return { main, work, control, ...(await listen(app)) };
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

/** Two Codex home folders, the work one also reachable through a symlink. */
function homeFolders() {
  const root = mkdtempSync(join(tmpdir(), "cd-bridge-homes-"));
  const main = join(root, "main");
  const work = join(root, "work");
  mkdirSync(main);
  mkdirSync(work);
  symlinkSync(work, join(root, "work-link"), "junction");
  return {
    root,
    main,
    work,
    link: join(root, "work-link"),
    other: join(root, "other"),
    remove: () => rmSync(root, { recursive: true, force: true }),
  };
}

const options = (env?: Record<string, string | undefined>) => ({
  cwd: "/work/app",
  model: "",
  reasoningEffort: "",
  systemPrompt: "",
  ...(env ? { env } : {}),
});

test("an agent in another of Codex Deck's homes runs its turns through that home", async () => {
  const folders = homeFolders();
  const codexDeck = await twoHomeDeck(folders);
  const base = fakeBase();
  const routed = await routedProvider(codexDeck.url, base);
  try {
    const seen: ProviderEvent[] = [];
    // Through a symlink, the folder is still the work home.
    const pending = await routed.create(options({ CODEX_HOME: folders.link }));
    routed.on("thread-1", (event: ProviderEvent) => seen.push(event));
    await routed.send(pending, "Check the parser");
    assert.equal(
      codexDeck.work.calls.created.length,
      1,
      "the work home starts the thread",
    );
    assert.equal(codexDeck.main.calls.created.length, 0);
    assert.equal(codexDeck.work.calls.sent[0]?.text, "Check the parser");
    assert.deepEqual(codexDeck.work.calls.actions, [["thread-1", "messages"]]);
    assert.equal(base.calls.sent.length, 0);

    // The main home's process knows nothing of this turn.
    codexDeck.main.events.push({
      type: "turn-ended",
      threadId: "thread-1",
      turnId: "turn-1",
      outcome: "completed",
      error: null,
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(routed.hasRunningTurn("thread-1"), true);

    codexDeck.work.events.push({
      type: "item",
      threadId: "thread-1",
      turnId: "turn-1",
      item: { type: "agentMessage", text: "From the work home." },
    });
    codexDeck.work.events.push({
      type: "turn-ended",
      threadId: "thread-1",
      turnId: "turn-1",
      outcome: "completed",
      error: null,
    });
    await until(() => seen.some((event) => event.type === "turn_end"));
    assert.ok(
      seen.some(
        (event) =>
          event.type === "message" && event.text === "From the work home.",
      ),
    );

    assert.equal(await routed.interrupt("thread-1"), false, "the turn is over");
    await routed.send("thread-1", "Again");
    assert.equal(await routed.interrupt("thread-1"), true);
    assert.deepEqual(codexDeck.work.calls.interrupted, ["thread-1"]);
    assert.deepEqual(codexDeck.main.calls.interrupted, []);
  } finally {
    await routed.shutdown();
    await codexDeck.close();
    folders.remove();
  }
});

test("the office's own home, a home Codex Deck lacks and a home without SpriteCubby", async () => {
  const folders = homeFolders();
  const codexDeck = await twoHomeDeck(folders);
  const base = fakeBase();
  const routed = await routedProvider(codexDeck.url, base);
  try {
    const own = await routed.create(
      options({ CODEX_HOME: `${folders.main}/` }),
    );
    await routed.send(own, "Main");
    assert.equal(
      codexDeck.main.calls.created.length,
      1,
      "the connection's own home",
    );
    await routed.interrupt("thread-1");

    const elsewhere = await routed.create(
      options({ CODEX_HOME: folders.other }),
    );
    await routed.send(elsewhere, "Other");
    assert.deepEqual(
      base.calls.sent,
      [elsewhere],
      "the office's own Codex runs it",
    );

    codexDeck.control.workState = "disabled";
    const disabled = await routed.create(options({ CODEX_HOME: folders.work }));
    await routed.send(disabled, "Work");
    assert.deepEqual(base.calls.sent, [elsewhere, disabled]);
    assert.equal(codexDeck.work.calls.created.length, 0);
  } finally {
    await routed.shutdown();
    await codexDeck.close();
    folders.remove();
  }
});

test("a home whose process is still starting is waited for", async () => {
  const folders = homeFolders();
  const codexDeck = await twoHomeDeck(folders);
  const base = fakeBase();
  const routed = await routedProvider(codexDeck.url, base);
  try {
    codexDeck.control.workStarting = 2;
    const pending = await routed.create(options({ CODEX_HOME: folders.work }));
    await routed.send(pending, "Wake up");
    assert.equal(codexDeck.work.calls.created.length, 1);
    assert.equal(base.calls.sent.length, 0, "never the office's own Codex");
  } finally {
    await routed.shutdown();
    await codexDeck.close();
    folders.remove();
  }
});

test("a session the office's own Codex named keeps the agent's home", async () => {
  const folders = homeFolders();
  const codexDeck = await twoHomeDeck(folders);
  const base = fakeBase();
  const routed = await routedProvider(codexDeck.url, base);
  try {
    const pending = await routed.create(options({ CODEX_HOME: folders.work }));
    // A first turn the built-in provider ran names the session itself.
    base.emit(pending, { type: "session", sessionId: "existing" });
    await routed.send("existing", "Next turn");
    assert.equal(codexDeck.work.calls.sent[0]?.text, "Next turn");
    assert.equal(codexDeck.main.calls.sent.length, 0);
    assert.equal(base.calls.sent.length, 0);
  } finally {
    await routed.shutdown();
    await codexDeck.close();
    folders.remove();
  }
});

test("an office agent's Codex Deck home follows its Codex home setting", () => {
  const folders = homeFolders();
  try {
    const homes = [
      { id: "main", path: folders.main },
      { id: "work", path: folders.work },
    ];
    const agent = (pluginData?: unknown, provider = "codex") => ({
      provider,
      ...(pluginData ? { pluginData } : {}),
    });
    assert.equal(agentHomeId(agent(), "main", homes), "main");
    assert.equal(
      agentHomeId(
        agent({ "office-codex-home": { path: folders.link } }),
        "main",
        homes,
      ),
      "work",
    );
    assert.equal(
      agentHomeId(
        agent({ "office-codex-home": { path: folders.other } }),
        "main",
        homes,
      ),
      null,
      "a home Codex Deck does not have",
    );
    assert.equal(
      agentHomeId(
        agent({ "office-codex-home": { path: folders.work } }, "claude"),
        "main",
        homes,
      ),
      null,
    );
  } finally {
    folders.remove();
  }
});

test("another office agent's Codex Deck home is the agent home of its provider", () => {
  const agentHomes = new Map([
    ["dsh", { homeId: "agent:ds", agentId: "ds", label: "DeepSeek" }],
  ]);
  assert.equal(
    agentHomeId({ provider: "dsh" }, "main", [], agentHomes),
    "agent:ds",
  );
  assert.equal(
    agentHomeId({ provider: "antigravity" }, "main", [], agentHomes),
    null,
    "no agent home keeps its sessions",
  );
  assert.equal(agentHomeId({ provider: "dsh" }, "main", []), null);
  assert.equal(
    agentHomeId({ provider: "codex" }, "main", [], agentHomes),
    "main",
  );
});

test("the office half learns from the hello which agent homes keep its other agents' sessions", async () => {
  const home = fakeHome();
  const routes = new Hono();
  let failing = false;
  registerBridgeRoutes(routes, {
    deps: home.deps,
    events: home.events,
    token: async () => TOKEN,
    seen: () => undefined,
    homeId: "main",
    codexHome: "/tmp/codex-home",
    agentHomes: async () => {
      if (failing) throw new Error("Agents is restarting");
      return new Map([
        ["dsh", { homeId: "agent:ds", agentId: "ds", label: "DeepSeek" }],
      ]);
    },
  });
  const app = new Hono();
  app.route("/api/plugins/codex-deck.spritecubby/routes", routes);
  const server = await listen(app);
  try {
    const module = await import(
      pathToFileURL(
        join(
          process.cwd(),
          "builtin-plugins/spritecubby/office-plugin/host.js",
        ),
      ).href
    );
    const bridge = new module.BridgeClient(() => ({
      deckUrl: server.url,
      token: TOKEN,
      bridgeCodex: true,
    }));
    assert.equal(await bridge.ready(), true);
    assert.deepEqual(bridge.agentHomes, {
      dsh: { homeId: "agent:ds", label: "DeepSeek" },
    });
    // A failing lookup never costs the hello (Codex turns depend on it).
    failing = true;
    const fresh = new module.BridgeClient(() => ({
      deckUrl: server.url,
      token: TOKEN,
      bridgeCodex: true,
    }));
    assert.equal(await fresh.ready(), true);
    assert.deepEqual(fresh.agentHomes, {});
  } finally {
    await server.close();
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
