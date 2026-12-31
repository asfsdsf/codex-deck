import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { Hono } from "hono";
import { WebSocket, WebSocketServer } from "ws";
import { __TEST_ONLY__ } from "../../api/codex-app-server";
import { registerExtensionRoutes } from "../../api/server/extension-routes";

test(
  "a large plugin catalog does not disconnect other users of the shared app-server",
  { skip: process.platform === "win32", timeout: 10_000 },
  async (t) => {
    const directory = mkdtempSync("/tmp/deck-plugins-sock-");
    const socketPath = join(directory, "control.sock");
    const server = createServer();
    const sockets = new WebSocketServer({ server });
    let connections = 0;
    let catalogReads = 0;
    let disconnects = 0;
    let installs = 0;
    sockets.on("connection", (socket) => {
      connections++;
      socket.on("message", (data) => {
        const { id, method } = JSON.parse(data.toString());
        if (id === undefined) return;
        let result: unknown = {};
        if (method === "experimentalFeature/list") result = { data: [] };
        if (method === "plugin/install") {
          installs++;
          socket.terminate();
          return;
        }
        if (method === "plugin/list") {
          catalogReads++;
          if (disconnects > 0) {
            disconnects--;
            socket.terminate();
            return;
          }
          result = {
            marketplaces: [
              {
                name: "catalog",
                path: "/marketplace.json",
                plugins: [
                  {
                    id: "demo@catalog",
                    name: "demo",
                    interface: {
                      shortDescription: "Demo",
                      // Codex returns the whole catalog, including fields Deck
                      // doesn't display, in a single message.
                      longDescription:
                        catalogReads === 1
                          ? "x".repeat(16 * 1024 * 1024)
                          : null,
                    },
                  },
                ],
              },
            ],
          };
        }
        if (method === "thread/loaded/list") result = { data: ["thread"] };
        socket.send(JSON.stringify({ id, result }));
      });
    });
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    const client = new __TEST_ONLY__.CodexAppServerClient({
      sharedSocketPath: socketPath,
      env: { CODEX_HOME: directory },
      clientVersion: "0.180.0",
    });
    t.after(async () => {
      await client.close();
      for (const socket of sockets.clients) socket.terminate();
      await new Promise<void>((resolve) => sockets.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(directory, { recursive: true, force: true });
    });
    const app = new Hono();
    registerExtensionRoutes(app, {
      getExtensions: () => client.getExtensions(),
    });
    const responses = await Promise.all([
      app.request("/api/codex/plugins"),
      app.request("/api/codex/plugins"),
    ]);
    for (const response of responses) {
      const snapshot = await response.json();
      assert.equal(response.status, 200, snapshot.error);
      assert.equal(snapshot.marketplaces[0].plugins[0].description, "Demo");
    }
    assert.equal(catalogReads, 1);
    assert.deepEqual(await client.listLoadedThreadIds(), ["thread"]);
    assert.equal(connections, 1);

    disconnects = 1;
    const refresh = () => app.request("/api/codex/plugins?refresh=1");
    assert.equal((await refresh()).status, 200);
    assert.equal(catalogReads, 3, "retry a dropped catalog read once");
    assert.equal(connections, 2);

    disconnects = 2;
    assert.equal((await refresh()).status, 503);
    assert.equal(catalogReads, 5, "a persistent disconnect remains visible");

    const install = await app.request("/api/codex/plugins/install", {
      method: "POST",
      body: JSON.stringify({
        pluginId: "demo@catalog",
        marketplaceName: "catalog",
      }),
    });
    assert.equal(install.status, 503);
    assert.equal(installs, 1, "a dropped install must never be replayed");
  },
);

test(
  "shared daemon handles follow-up messages, events, and client responses without another writer",
  { skip: process.platform === "win32" },
  async (t) => {
    const directory = mkdtempSync("/tmp/deck-sock-");
    mkdirSync(join(directory, "app-server-control"));
    const socketPath = join(
      directory,
      "app-server-control",
      "app-server-control.sock",
    );
    const server = createServer();
    const sockets = new WebSocketServer({ server });
    const methods: string[] = [];
    let connections = 0;
    let turns = 0;
    let response: unknown;
    let receiveResponse!: () => void;
    const responseReceived = new Promise<void>((resolve) => {
      receiveResponse = resolve;
    });
    sockets.on("connection", (socket) => {
      connections += 1;
      let initialized = false;
      let subscribed = false;
      socket.on("message", (data) => {
        const message = JSON.parse(data.toString());
        if (message.result) {
          response = message;
          receiveResponse();
          return;
        }
        methods.push(message.method);
        if (message.method === "initialized") {
          initialized = true;
          return;
        }
        if (message.method !== "initialize") assert.equal(initialized, true);
        if (message.method === "initialize") {
          assert.equal(message.params.clientInfo.name, "codex-tui");
          assert.equal(message.params.clientInfo.version, "0.180.0");
          assert.equal(
            message.params.capabilities.mcpServerOpenaiFormElicitation,
            true,
          );
          assert.deepEqual(message.params.capabilities.extensions, {
            "openai/form": {},
            "openai/elicitation": { form: {} },
          });
        }
        let result: unknown = {};
        if (message.method === "config/read") result = { config: {} };
        if (message.method === "thread/resume") subscribed = true;
        if (message.method === "thread/read") {
          result = {
            thread: {
              id: "locked-thread",
              status: { type: "idle" },
              turns: [],
            },
          };
        }
        if (message.method === "turn/start") {
          assert.equal(
            subscribed,
            true,
            "subscribe before sending to a thread already loaded by another client",
          );
          result = { turn: { id: `turn-${++turns}` } };
          if (message.params.input[0].text === "disconnect") {
            socket.terminate();
            return;
          }
          socket.send(
            JSON.stringify({
              method: "turn/started",
              params: {
                threadId: "locked-thread",
                turn: { id: `turn-${turns}`, status: "inProgress" },
              },
            }),
          );
        }
        socket.send(JSON.stringify({ id: message.id, result }));
      });
    });
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    const client = new __TEST_ONLY__.CodexAppServerClient({
      env: { CODEX_HOME: directory },
      clientVersion: "0.180.0",
    });
    t.after(async () => {
      await client.close();
      for (const socket of sockets.clients) socket.terminate();
      await new Promise<void>((resolve) => sockets.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(directory, { recursive: true, force: true });
    });
    const firstEvents: unknown[] = [];
    const secondEvents: unknown[] = [];
    client.subscribeAppServerEvents((event) => firstEvents.push(event));
    client.subscribeAppServerEvents((event) => secondEvents.push(event));
    // Concurrent pages must share a single connection and initialize it once.
    await Promise.all([
      client.getThreadSummary("locked-thread"),
      client.getThreadState("locked-thread"),
    ]);
    assert.equal(connections, 1);
    assert.equal(methods.filter((method) => method === "initialize").length, 1);
    assert.deepEqual(
      await client.sendMessage({
        threadId: "locked-thread",
        text: "first question",
      }),
      { turnId: "turn-1" },
    );
    assert.deepEqual(
      await client.sendMessage({
        threadId: "locked-thread",
        text: "follow-up question",
      }),
      { turnId: "turn-2" },
    );
    assert.equal(turns, 2);
    assert.equal(methods.includes("thread/start"), false);
    assert.deepEqual(firstEvents, secondEvents);
    assert.equal(firstEvents.length, 2);
    assert.equal(client.homeActivity().shared, true);
    assert.deepEqual(client.homeActivity().running, ["locked-thread"]);
    await assert.rejects(client.restartIfIdle(), /Wait for all sessions/);
    assert.equal(connections, 1);
    await (
      client as unknown as {
        respondToServerRequest: (id: number, value: unknown) => Promise<void>;
      }
    ).respondToServerRequest(100, { decision: "accept" });
    await responseReceived;
    assert.deepEqual(response, {
      jsonrpc: "2.0",
      id: 100,
      result: { decision: "accept" },
    });

    // Restarting Deck only reconnects its client; the daemon and thread survive.
    assert.equal(await client.restartAppServer(), true);
    assert.equal(connections, 2);
    assert.equal(client.homeActivity().open, 0);
    await client.restartIfIdle();
    assert.equal(connections, 3);
    assert.equal(client.homeActivity().shared, true);
    assert.deepEqual(
      await client.sendMessage({
        threadId: "locked-thread",
        text: "after reconnect",
      }),
      { turnId: "turn-3" },
    );
    await assert.rejects(
      client.sendMessage({ threadId: "locked-thread", text: "disconnect" }),
      /shared app-server connection closed/,
    );
    assert.equal(turns, 4, "an ambiguous failed send must never be replayed");
    await client.getThreadSummary("locked-thread");
    assert.equal(connections, 4);
    assert.equal(turns, 4);
  },
);

for (const [description, options] of [
  ["discovery disabled", { sharedSocketPath: null }],
  [
    "a stale daemon socket",
    { sharedSocketPath: "/tmp/codex-deck-missing-daemon.sock" },
  ],
  [
    "an isolated Codex home",
    { env: { CODEX_HOME: "/tmp/codex-deck-missing-home" } },
  ],
] as const) {
  test(`standalone app-server remains available with ${description}`, async () => {
    const client = new __TEST_ONLY__.CodexAppServerClient(options);
    let starts = 0;
    const internals = client as unknown as {
      ensureStarted: () => void;
      ensureInitialized: () => Promise<void>;
      requestRaw: () => Promise<unknown>;
    };
    internals.ensureStarted = () => {
      starts += 1;
    };
    internals.ensureInitialized = async () => {};
    internals.requestRaw = async () => ({ thread: { id: "thread-1" } });
    try {
      const summary = await client.getThreadSummary("thread-1");
      assert.equal(summary.threadId, "thread-1");
      assert.equal(starts, 1);
    } finally {
      await client.close();
    }
  });
}

for (const proxyKey of [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
]) {
  test(`${proxyKey} uses a dedicated Codex app-server`, async () => {
    const env = {
      CODEX_HOME: "/tmp/codex-deck-proxy-home",
      [proxyKey]: "http://127.0.0.1:7890",
    };
    const client = new __TEST_ONLY__.CodexAppServerClient({
      sharedSocketPath: "/tmp/codex-deck-shared-app-server.sock",
      env,
    });
    delete env[proxyKey]; // Changing the caller's object cannot change a running client.
    let sharedConnections = 0;
    let starts = 0;
    const internals = client as unknown as {
      connectSharedAppServer: () => Promise<void>;
      ensureStarted: () => void;
      ensureInitialized: () => Promise<void>;
      requestRaw: () => Promise<unknown>;
    };
    internals.connectSharedAppServer = async () => {
      sharedConnections += 1;
    };
    internals.ensureStarted = () => {
      starts += 1;
    };
    internals.ensureInitialized = async () => {};
    internals.requestRaw = async () => ({ thread: { id: "thread-1" } });

    try {
      await client.getThreadSummary("thread-1");
      assert.equal(sharedConnections, 0);
      assert.equal(starts, 1);
    } finally {
      await client.close();
    }
  });
}

test(
  "inline review on a paginated thread broadcasts shared events before and after reconnect",
  { skip: process.platform === "win32", timeout: 10000 },
  async (t) => {
    const directory = mkdtempSync("/tmp/deck-review-sock-");
    const socketPath = join(directory, "control.sock");
    const server = createServer();
    const sockets = new WebSocketServer({ server });
    let subscriptions = 0;
    let reviews = 0;
    sockets.on("connection", (socket) => {
      let subscribed = false;
      socket.on("message", (data) => {
        const message = JSON.parse(data.toString());
        if (message.method === "initialized") return;
        let result: unknown = {};
        if (message.method === "config/read") result = { config: {} };
        assert.notEqual(
          message.method,
          "thread/start",
          "review stays in the current thread",
        );
        assert.notEqual(
          message.method,
          "thread/fork",
          "review must not fork the current thread",
        );
        if (message.method === "thread/resume") {
          assert.equal(message.params.threadId, "shared-thread");
          subscribed = true;
          subscriptions++;
          result = {
            thread: { id: "shared-thread", historyMode: "paginated" },
          };
        }
        if (message.method === "review/start") {
          assert.equal(message.params.delivery, "inline");
          assert.equal(message.params.threadId, "shared-thread");
          assert.equal(
            subscribed,
            true,
            "subscribe even when review/start would succeed without it",
          );
          reviews++;
          const threadId = message.params.threadId;
          result = {
            reviewThreadId: threadId,
            turn: { id: `review-${reviews}` },
          };
          socket.send(
            JSON.stringify({
              method: "turn/started",
              params: {
                threadId,
                turn: { id: `review-${reviews}`, status: "inProgress" },
              },
            }),
          );
          socket.send(
            JSON.stringify({
              method: "hook/started",
              params: {
                threadId,
                turnId: `review-${reviews}`,
                run: {
                  id: `hook-${reviews}`,
                  status: "running",
                  eventName: "preModelRequest",
                },
              },
            }),
          );
          socket.send(
            JSON.stringify({
              method: "turn/completed",
              params: {
                threadId,
                turn: { id: `review-${reviews}`, status: "completed" },
              },
            }),
          );
        }
        socket.send(JSON.stringify({ id: message.id, result }));
      });
    });
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    const client = new __TEST_ONLY__.CodexAppServerClient({
      sharedSocketPath: socketPath,
      env: { CODEX_HOME: directory },
    });
    t.after(async () => {
      await client.close();
      for (const socket of sockets.clients) socket.terminate();
      await new Promise<void>((resolve) => sockets.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(directory, { recursive: true, force: true });
    });
    const first: unknown[] = [],
      second: unknown[] = [];
    client.subscribeAppServerEvents((event) => first.push(event));
    client.subscribeAppServerEvents((event) => second.push(event));
    assert.deepEqual(
      await client.startReview("shared-thread", { type: "uncommittedChanges" }),
      { threadId: "shared-thread", turnId: "review-1" },
    );
    assert.deepEqual(
      await client.startReview("shared-thread", {
        type: "baseBranch",
        branch: "main",
      }),
      { threadId: "shared-thread", turnId: "review-2" },
    );
    assert.equal(
      subscriptions,
      1,
      "reuse the current connection's subscription",
    );
    assert.deepEqual(first, second);
    assert.equal(
      first.length,
      6,
      "both browsers receive lifecycle and hook events",
    );
    await client.close();
    assert.deepEqual(
      await client.startReview("shared-thread", { type: "uncommittedChanges" }),
      { threadId: "shared-thread", turnId: "review-3" },
    );
    assert.equal(subscriptions, 2, "subscribe again after reconnecting");
    assert.deepEqual(first, second);
    assert.equal(first.length, 9);
  },
);

test("a proxy set later moves the client off the shared daemon once idle", async () => {
  let proxy: { httpProxy?: string } | undefined;
  const client = new __TEST_ONLY__.CodexAppServerClient({
    sharedSocketPath: "/tmp/codex-deck-shared-app-server.sock",
    env: { CODEX_HOME: "/tmp/codex-deck-proxy-home" },
    proxy: () => proxy,
  });
  let sharedConnections = 0;
  let starts = 0;
  const methods: string[] = [];
  const internals = client as unknown as {
    sharedSocket: unknown;
    process: unknown;
    heldThreads: Map<string, string>;
    connectSharedAppServer: () => Promise<void>;
    ensureStarted: () => void;
    ensureInitialized: () => Promise<void>;
    requestRaw: (method: string) => Promise<unknown>;
    reloadProxyIfChanged: () => Promise<void>;
  };
  internals.connectSharedAppServer = async () => {
    sharedConnections += 1;
    internals.sharedSocket = { readyState: WebSocket.OPEN, close() {} };
  };
  internals.ensureStarted = () => {
    starts += 1;
    internals.process = { kill() {} };
  };
  internals.ensureInitialized = async () => {};
  internals.requestRaw = async (method) => {
    methods.push(method);
    if (method === "thread/read")
      return { thread: { id: "thread-1", status: { type: "idle" } } };
    return {};
  };

  try {
    await client.getThreadSummary("thread-1");
    assert.equal(sharedConnections, 1);
    internals.heldThreads.set("thread-1", "idle");

    proxy = { httpProxy: "http://127.0.0.1:7890" };
    methods.length = 0;
    await internals.reloadProxyIfChanged();
    // Only this client's sessions count, and it lets go of them.
    assert.deepEqual(methods, ["thread/read", "thread/unsubscribe"]);
    assert.equal(internals.sharedSocket, null);

    await client.getThreadSummary("thread-1");
    assert.equal(sharedConnections, 1);
    assert.equal(starts, 1);
  } finally {
    await client.close();
  }
});

test(
  "shared daemon with stale auth is replaced by a dedicated app-server",
  { skip: process.platform === "win32" },
  async (t) => {
    const directory = mkdtempSync("/tmp/deck-shared-auth-");
    const codexHome = join(directory, "home");
    mkdirSync(codexHome);
    writeFileSync(
      join(codexHome, "auth.json"),
      JSON.stringify({
        auth_mode: "chatgpt",
        OPENAI_API_KEY: null,
        tokens: { access_token: "new-chatgpt-token" },
      }),
    );
    const socketPath = join(directory, "control.sock");
    const server = createServer();
    const sockets = new WebSocketServer({ server });
    const sharedMethods: string[] = [];
    let sharedConnections = 0;
    sockets.on("connection", (socket) => {
      sharedConnections += 1;
      socket.on("message", (data) => {
        const message = JSON.parse(data.toString());
        if (message.id === undefined) return;
        sharedMethods.push(message.method);
        let result: unknown = {};
        if (message.method === "getAuthStatus") {
          result = {
            authMethod: "apikey",
            authToken: "old-api-key",
            requiresOpenaiAuth: true,
          };
        }
        socket.send(JSON.stringify({ id: message.id, result }));
      });
    });
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    const client = new __TEST_ONLY__.CodexAppServerClient({
      sharedSocketPath: socketPath,
      env: { CODEX_HOME: codexHome },
    });
    t.after(async () => {
      await client.close();
      for (const socket of sockets.clients) socket.terminate();
      await new Promise<void>((resolve) => sockets.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(directory, { recursive: true, force: true });
    });

    let starts = 0;
    const standaloneMethods: string[] = [];
    const internals = client as unknown as {
      sharedSocket: unknown;
      process: unknown;
      initialized: boolean;
      ensureStarted: () => void;
      ensureInitialized: () => Promise<void>;
      requestRaw: (
        method: string,
        params: unknown,
        timeoutMs: number,
      ) => Promise<unknown>;
    };
    const requestRaw = internals.requestRaw.bind(client);
    internals.ensureInitialized = async () => {
      internals.initialized = true;
    };
    internals.ensureStarted = () => {
      starts += 1;
      internals.process = {
        stdin: {
          write: (_data: string, callback?: () => void) => callback?.(),
        },
        kill() {},
      };
    };
    internals.requestRaw = async (method, params, timeoutMs) => {
      if (!internals.sharedSocket) {
        standaloneMethods.push(method);
        return { data: ["dedicated-thread"] };
      }
      return requestRaw(method, params, timeoutMs);
    };

    assert.deepEqual(await client.listLoadedThreadIds(), ["dedicated-thread"]);
    assert.equal(sharedConnections, 1);
    assert.equal(starts, 1);
    assert.deepEqual(sharedMethods, ["getAuthStatus"]);
    assert.deepEqual(standaloneMethods, ["thread/loaded/list"]);
    assert.equal(internals.sharedSocket, null);

    assert.deepEqual(await client.listLoadedThreadIds(), ["dedicated-thread"]);
    assert.equal(sharedConnections, 1);
    assert.equal(starts, 1);
  },
);

test(
  "shared daemon initialized by another client is replaced by a dedicated app-server",
  { skip: process.platform === "win32" },
  async (t) => {
    const directory = mkdtempSync("/tmp/deck-shared-identity-");
    const socketPath = join(directory, "control.sock");
    const server = createServer();
    const sockets = new WebSocketServer({ server });
    let sharedConnections = 0;
    sockets.on("connection", (socket) => {
      sharedConnections += 1;
      socket.on("message", (data) => {
        const message = JSON.parse(data.toString());
        if (message.id === undefined) return;
        const result =
          message.method === "initialize"
            ? {
                userAgent:
                  "codex-deck/0.180.0 (Mac OS 27.0.0; arm64) xterm-256color (codex-tui; 0.180.0)",
                codexHome: directory,
              }
            : {};
        socket.send(JSON.stringify({ id: message.id, result }));
      });
    });
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    const client = new __TEST_ONLY__.CodexAppServerClient({
      sharedSocketPath: socketPath,
      env: { CODEX_HOME: directory },
      clientVersion: "0.180.0",
    });
    t.after(async () => {
      await client.close();
      for (const socket of sockets.clients) socket.terminate();
      await new Promise<void>((resolve) => sockets.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(directory, { recursive: true, force: true });
    });

    let starts = 0;
    const internals = client as unknown as {
      sharedSocket: unknown;
      process: unknown;
      ensureStarted: () => void;
      requestRaw: (
        method: string,
        params: unknown,
        timeoutMs: number,
      ) => Promise<unknown>;
    };
    const requestRaw = internals.requestRaw.bind(client);
    internals.ensureStarted = () => {
      starts += 1;
      internals.process = {
        stdin: {
          write: (_data: string, callback?: () => void) => callback?.(),
        },
        kill() {},
      };
    };
    internals.requestRaw = async (method, params, timeoutMs) => {
      if (!internals.sharedSocket) {
        if (method === "initialize") {
          return {
            userAgent:
              "codex-tui/0.180.0 (Mac OS 27.0.0; arm64) xterm-256color (codex-tui; 0.180.0)",
            codexHome: directory,
          };
        }
        if (method === "thread/loaded/list") {
          return { data: ["dedicated-thread"] };
        }
        return {};
      }
      return requestRaw(method, params, timeoutMs);
    };

    assert.deepEqual(await client.listLoadedThreadIds(), ["dedicated-thread"]);
    assert.equal(sharedConnections, 1);
    assert.equal(starts, 1);
    assert.equal(internals.sharedSocket, null);
  },
);

test(
  "an auth change on the shared daemon moves the client to a dedicated app-server",
  { skip: process.platform === "win32" },
  async (t) => {
    const directory = mkdtempSync("/tmp/deck-shared-auth-change-");
    const codexHome = join(directory, "home");
    mkdirSync(codexHome);
    const authPath = join(codexHome, "auth.json");
    writeFileSync(
      authPath,
      JSON.stringify({
        auth_mode: "chatgpt",
        OPENAI_API_KEY: null,
        tokens: { access_token: "token-a" },
      }),
    );
    const socketPath = join(directory, "control.sock");
    const server = createServer();
    const sockets = new WebSocketServer({ server });
    let sharedConnections = 0;
    sockets.on("connection", (socket) => {
      sharedConnections += 1;
      socket.on("message", (data) => {
        const message = JSON.parse(data.toString());
        if (message.id === undefined) return;
        let result: unknown = {};
        if (message.method === "getAuthStatus") {
          result = {
            authMethod: "chatgpt",
            authToken: "token-a",
            requiresOpenaiAuth: true,
          };
        } else if (message.method === "thread/loaded/list") {
          result = { data: ["shared-thread"] };
        }
        socket.send(JSON.stringify({ id: message.id, result }));
      });
    });
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    const client = new __TEST_ONLY__.CodexAppServerClient({
      sharedSocketPath: socketPath,
      env: { CODEX_HOME: codexHome },
    });
    t.after(async () => {
      await client.close();
      for (const socket of sockets.clients) socket.terminate();
      await new Promise<void>((resolve) => sockets.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(directory, { recursive: true, force: true });
    });

    let starts = 0;
    const internals = client as unknown as {
      sharedSocket: unknown;
      process: unknown;
      initialized: boolean;
      ensureStarted: () => void;
      ensureInitialized: () => Promise<void>;
      requestRaw: (
        method: string,
        params: unknown,
        timeoutMs: number,
      ) => Promise<unknown>;
      reloadAuthIfChanged: () => Promise<void>;
    };
    const requestRaw = internals.requestRaw.bind(client);
    internals.ensureInitialized = async () => {
      internals.initialized = true;
    };
    internals.ensureStarted = () => {
      starts += 1;
      internals.process = {
        stdin: {
          write: (_data: string, callback?: () => void) => callback?.(),
        },
        kill() {},
      };
    };
    internals.requestRaw = async (method, params, timeoutMs) => {
      if (!internals.sharedSocket) {
        if (method === "account/read") {
          return {
            account: { type: "chatgpt", email: "a@b.c", planType: "plus" },
            requiresOpenaiAuth: true,
          };
        }
        if (method === "account/gatewayOAuth/read") {
          return {
            providerId: "openai",
            providerName: "OpenAI",
            required: false,
          };
        }
        if (method === "config/read") return { config: {} };
        if (method === "experimentalFeature/list") {
          return { data: [] };
        }
        if (method === "thread/loaded/list") {
          return { data: ["dedicated-thread"] };
        }
        return {};
      }
      return requestRaw(method, params, timeoutMs);
    };

    assert.deepEqual(await client.listLoadedThreadIds(), ["shared-thread"]);
    assert.equal(sharedConnections, 1);
    assert.equal(starts, 0);

    writeFileSync(
      authPath,
      JSON.stringify({
        auth_mode: "chatgpt",
        OPENAI_API_KEY: null,
        tokens: { access_token: "token-b" },
      }),
    );
    await internals.reloadAuthIfChanged();
    assert.equal(internals.sharedSocket, null);
    assert.equal(starts, 0);

    assert.deepEqual(await client.listLoadedThreadIds(), ["dedicated-thread"]);
    assert.equal(sharedConnections, 1);
    assert.equal(starts, 1);
  },
);

test(
  "account read re-checks shared daemon auth before reusing its credentials",
  { skip: process.platform === "win32" },
  async (t) => {
    const directory = mkdtempSync("/tmp/deck-shared-account-");
    const codexHome = join(directory, "home");
    mkdirSync(codexHome);
    const authPath = join(codexHome, "auth.json");
    writeFileSync(
      authPath,
      JSON.stringify({
        auth_mode: "chatgpt",
        OPENAI_API_KEY: null,
        tokens: { access_token: "token-a" },
      }),
    );
    const socketPath = join(directory, "control.sock");
    const server = createServer();
    const sockets = new WebSocketServer({ server });
    let sharedConnections = 0;
    sockets.on("connection", (socket) => {
      sharedConnections += 1;
      socket.on("message", (data) => {
        const message = JSON.parse(data.toString());
        if (message.id === undefined) return;
        const result =
          message.method === "getAuthStatus"
            ? {
                authMethod: "chatgpt",
                authToken: "token-a",
                requiresOpenaiAuth: true,
              }
            : message.method === "thread/loaded/list"
              ? { data: [] }
              : {};
        socket.send(JSON.stringify({ id: message.id, result }));
      });
    });
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    const client = new __TEST_ONLY__.CodexAppServerClient({
      sharedSocketPath: socketPath,
      env: { CODEX_HOME: codexHome },
    });
    t.after(async () => {
      await client.close();
      for (const socket of sockets.clients) socket.terminate();
      await new Promise<void>((resolve) => sockets.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(directory, { recursive: true, force: true });
    });
    let starts = 0;
    const internals = client as unknown as {
      sharedSocket: unknown;
      process: unknown;
      initialized: boolean;
      ensureStarted: () => void;
      ensureInitialized: () => Promise<void>;
      requestRaw: (
        method: string,
        params: unknown,
        timeoutMs: number,
      ) => Promise<unknown>;
    };
    const requestRaw = internals.requestRaw.bind(client);
    internals.ensureInitialized = async () => {
      internals.initialized = true;
    };
    internals.ensureStarted = () => {
      starts += 1;
      internals.process = {
        stdin: {
          write: (_data: string, callback?: () => void) => callback?.(),
        },
        kill() {},
      };
    };
    internals.requestRaw = async (method, params, timeoutMs) => {
      if (!internals.sharedSocket) {
        if (method === "account/read") {
          return {
            account: { type: "chatgpt", email: "a@b.c", planType: "plus" },
            requiresOpenaiAuth: true,
          };
        }
        if (method === "account/gatewayOAuth/read") {
          return {
            providerId: "openai",
            providerName: "OpenAI",
            required: false,
          };
        }
        if (method === "config/read") return { config: {} };
        if (method === "experimentalFeature/list") return { data: [] };
        return {};
      }
      return requestRaw(method, params, timeoutMs);
    };

    assert.deepEqual(await client.listLoadedThreadIds(), []);
    assert.equal(sharedConnections, 1);
    assert.equal(starts, 0);

    writeFileSync(
      authPath,
      JSON.stringify({
        auth_mode: "chatgpt",
        OPENAI_API_KEY: null,
        tokens: { access_token: "token-b" },
      }),
    );
    const snapshot = await client.getExtensions().account.read();
    assert.equal(snapshot.account?.type, "chatgpt");
    assert.equal(sharedConnections, 1);
    assert.equal(starts, 1);
  },
);
