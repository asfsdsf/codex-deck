import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  __TEST_ONLY__,
  setCodexAppServerClientForTests,
  type CodexAppServerClientFacade,
  type CodexPluginSession,
} from "../../api/codex-app-server";
import {
  PLUGIN_SSE_EVENT,
  PLUGIN_SSE_SINCE_PARAM,
  type PluginEventsResponse,
  type PluginListResponse,
} from "../../api/plugins/http-types";
import { createServer } from "../../api/server";
import { testPluginUuid } from "./test-utils";

const PLUGIN = "example.recovery";
const THREAD = "s";

/** A package plugin that drives the core services the way automation does. */
const pluginSource = `
export default {
  inject: ["sessions"],
  provides: ["${PLUGIN}"],
  apply(ctx) {
    const sessions = () => ctx.use("sessions");
    ctx.provide(
      "${PLUGIN}",
      {
        state: (params) => sessions().state(params.threadId),
        submit: (params) => sessions().submitGuarded(params),
      },
      { expose: ["state", "submit"] },
    );
    ctx.transform(
      "session/before-first-message",
      (draft) => ({ ...draft, context: [...draft.context, "Follow rule A."] }),
      { label: "Rules" },
    );
    ctx.transform("session/before-message", (plan) =>
      plan.text.includes("[long]")
        ? { ...plan, compactFirst: true, reason: "Long session" }
        : undefined,
    );
  },
};
`;

function failedSession(): CodexPluginSession {
  return {
    threadId: THREAD,
    cwd: "/work",
    path: null,
    interactive: true,
    activeTurnId: null,
    pendingInteraction: false,
    queuedMessages: false,
    turns: [
      {
        id: "failed",
        status: "failed",
        userText: "work",
        error: { message: "temporary", additionalDetails: null },
        completedAt: Date.now(),
      },
    ],
  };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until<T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
  label: string,
): Promise<T> {
  let value = await read();
  for (let tries = 0; tries < 200 && !done(value); tries++) {
    await wait(20);
    value = await read();
  }
  assert.ok(done(value), `Timed out waiting for ${label}`);
  return value;
}

interface Boot {
  root: string;
  server: ReturnType<typeof createServer>;
  client: InstanceType<typeof __TEST_ONLY__.CodexAppServerClient>;
  /** Model and effort of every turn/start, and its additional context. */
  submitted: Array<{
    model: string;
    effort: string;
    context: unknown;
    input: unknown;
  }>;
  /** Every app-server method called, in order. */
  methods: string[];
  /** The thread's shared queue. */
  queue: Array<Record<string, unknown>>;
  settings: { model: string; effort: string };
  /** The working directory the app-server reports for the thread. */
  thread: { cwd: string };
  call(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: any }>;
}

async function boot(
  t: test.TestContext,
  options: { packagePlugin?: boolean } = {},
): Promise<Boot> {
  const root = await mkdtemp(join(tmpdir(), "plugins-server-wiring-"));
  if (options.packagePlugin !== false) {
    const dir = join(root, "codex-deck", "plugins", PLUGIN);
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "plugin.json"),
      JSON.stringify({
        id: PLUGIN,
        uuid: testPluginUuid(PLUGIN),
        name: "Recovery fixture",
        version: "1.0.0",
        description: "Exercises guarded submissions",
        server: "server.mjs",
      }),
    );
    await writeFile(join(dir, "server.mjs"), pluginSource);
  }

  const client = new __TEST_ONLY__.CodexAppServerClient();
  const settings = { model: "gpt-6.2-astra", effort: "xhigh" };
  const submitted: Boot["submitted"] = [];
  const methods: string[] = [];
  const queue: Boot["queue"] = [];
  const thread = { cwd: "/work" };
  client.readPluginSession = async () => failedSession();
  const rpc = client as unknown as {
    request(method: string, params: Record<string, unknown>): Promise<unknown>;
  };
  rpc.request = async (method, params) => {
    methods.push(method);
    if (method === "thread/start")
      return { thread: { id: THREAD, cwd: params.cwd } };
    if (method === "thread/queue/list") return { data: [...queue] };
    if (method === "thread/queue/add") {
      const item = {
        id: `queued-${queue.length + 1}`,
        input: params.input,
        clientUserMessageId: params.clientUserMessageId,
      };
      queue.push(item);
      return { queuedSubmission: item };
    }
    if (method === "config/read")
      return {
        config: {
          model: "gpt-6.1-sol",
          model_reasoning_effort: "low",
          model_provider: "provider",
        },
      };
    if (method === "thread/read")
      return { thread: { id: THREAD, model: settings.model, cwd: thread.cwd } };
    if (method === "thread/resume") {
      // A resume that names the provider resets the thread to the defaults.
      if (params.modelProvider) {
        settings.model = "gpt-6.1-sol";
        settings.effort = "low";
      }
      if (typeof params.model === "string") settings.model = params.model;
      const config = params.config as Record<string, unknown> | undefined;
      if (typeof config?.model_reasoning_effort === "string")
        settings.effort = config.model_reasoning_effort;
      return { thread: { id: THREAD } };
    }
    if (method === "thread/settings/update" || method === "turn/start") {
      if (typeof params.model === "string") settings.model = params.model;
      if (typeof params.effort === "string") settings.effort = params.effort;
      if (method === "thread/settings/update") return {};
      submitted.push({
        ...settings,
        context: params.additionalContext,
        input: params.input,
      });
      return { turn: { id: `turn-${submitted.length}` } };
    }
    return {};
  };
  setCodexAppServerClientForTests(
    client as unknown as CodexAppServerClientFacade,
  );

  const server = createServer({ port: 0, codexDir: root, open: false });
  t.after(async () => {
    await server.stop();
    setCodexAppServerClientForTests(null);
    await client.close().catch(() => {});
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  await server.initialize();

  const call: Boot["call"] = async (method, path, body) => {
    const response = await server.app.request(path, {
      method,
      ...(body === undefined
        ? {}
        : {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  return {
    root,
    server,
    client,
    submitted,
    methods,
    queue,
    settings,
    thread,
    call,
  };
}

async function plugins(boot: Boot): Promise<PluginListResponse> {
  const { status, body } = await boot.call("GET", "/api/plugins");
  assert.equal(status, 200);
  return body as PluginListResponse;
}

async function waitForRunnerAndPlugin(boot: Boot) {
  await until(
    () => plugins(boot),
    (list) =>
      list.runner.holder &&
      list.plugins.find((plugin) => plugin.info.id === PLUGIN)?.state.kind ===
        "active",
    "the package plugin and the runner lease",
  );
}

/** Read the session state until its revision stops changing. */
async function settledState(boot: Boot) {
  const read = async () =>
    (
      await boot.call("POST", `/api/plugins/services/${PLUGIN}/state`, {
        params: { threadId: THREAD },
      })
    ).body.result as { revision: string };
  let previous = await read();
  for (let tries = 0; tries < 50; tries++) {
    await wait(30);
    const next = await read();
    if (next.revision === previous.revision) return next;
    previous = next;
  }
  assert.fail("The session revision did not settle.");
}

test("the server runs built-in and package plugins in one host", async (t) => {
  const h = await boot(t);
  await waitForRunnerAndPlugin(h);
  const list = await plugins(h);
  assert.equal(list.homeId, "main");
  const ids = list.plugins.map((plugin) => plugin.info.id);
  for (const id of [
    "codex-deck.core",
    "codex-deck.diagnostics",
    "codex-deck.translation",
    "codex-deck.sessions",
    PLUGIN,
  ])
    assert.ok(ids.includes(id), `${id} is listed`);
  const recap = list.plugins.find((p) => p.info.id === "codex-deck.recap")!;
  assert.deepEqual(recap.inject.required, ["codex"]);
  assert.equal(recap.info.source, "builtin");
});

test("an interactive AI session supplies the preset to the native Codex thread exactly once", async (t) => {
  const h = await boot(t, { packagePlugin: false });
  const call = (method: string, params: object) =>
    h.call("POST", "/api/plugins/services/ai/" + method, {
      params,
      pluginId: "codex-deck.files",
    });
  const key = "files";
  assert.equal((await call("get", { key })).body.result, null);
  assert.ok(!h.methods.includes("thread/start"));
  const send = (requestId: string, expectedSession: string | null) =>
    call("send", {
      key,
      cwd: h.root,
      requestId,
      expectedSession,
      text: "Please help.",
      preset: "Assist with Files.",
      composer: {
        model: "selected-model",
        effort: "medium",
        attachments: [
          "data:image/png;base64,AA==",
          "data:audio/wav;base64,AQ==",
        ],
      },
    });
  const first = await send("one", null);
  assert.equal(first.body.result?.session, THREAD, JSON.stringify(first.body));
  assert.equal(first.body.result?.turnId, "turn-1");
  assert.equal(h.submitted[0].model, "selected-model");
  assert.equal(h.submitted[0].effort, "medium");
  assert.deepEqual(h.submitted[0].input, [
    { type: "text", text: "Please help." },
    { type: "image", url: "data:image/png;base64,AA==" },
    { type: "audio", url: "data:audio/wav;base64,AQ==" },
  ]);
  assert.deepEqual(h.submitted[0].context, {
    "deck-assistant": { value: "Assist with Files.", kind: "application" },
  });
  const second = await send("two", THREAD);
  assert.equal(
    second.body.result?.turnId,
    "turn-2",
    JSON.stringify(second.body),
  );
  assert.equal(h.submitted[1].context, undefined);
  assert.equal(
    h.methods.filter((method) => method === "thread/start").length,
    1,
  );
});

test("guarded submissions through the server preserve the target model and effort", async (t) => {
  const h = await boot(t);
  await waitForRunnerAndPlugin(h);
  assert.equal(
    (
      await h.call("POST", `/api/plugins/${PLUGIN}/toggle`, {
        threadId: THREAD,
        enabled: true,
      })
    ).status,
    200,
  );
  const state = await settledState(h);
  const result = await h.call(
    "POST",
    `/api/plugins/services/${PLUGIN}/submit`,
    {
      params: {
        threadId: THREAD,
        action: "message",
        text: "continue",
        expectedTurnId: "failed",
        expiresAt: Date.now() + 60_000,
        revision: state.revision,
        requestId: "retry",
      },
    },
  );
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.result.phase, "accepted");
  assert.deepEqual(
    h.submitted.map(({ model, effort }) => ({ model, effort })),
    [{ model: "gpt-6.2-astra", effort: "xhigh" }],
  );
});

test("manual mutations change the session revision before plugins can act", async (t) => {
  const h = await boot(t);
  await waitForRunnerAndPlugin(h);
  const before = await settledState(h);
  await h.call("POST", `/api/codex/threads/${THREAD}/interrupt`, {});
  const after = await settledState(h);
  assert.notEqual(after.revision, before.revision);
});

test("the send route claims first-message context once, for its thread", async (t) => {
  const h = await boot(t);
  await waitForRunnerAndPlugin(h);
  const start = await h.call("POST", "/api/plugins/first-message", {
    threadId: THREAD,
    text: "Build feature X",
  });
  assert.equal(start.status, 200);
  assert.deepEqual(start.body.chain, [{ pluginId: PLUGIN, label: "Rules" }]);
  const jobId = start.body.jobId as string;
  const job = await until(
    async () =>
      (await h.call("GET", `/api/plugins/first-message/${jobId}`)).body,
    (value) => value.state !== "running",
    "the first-message job",
  );
  assert.equal(job.state, "done");
  assert.deepEqual(job.result.context, ["Follow rule A."]);

  const send = () =>
    h.call("POST", `/api/codex/threads/${THREAD}/messages`, {
      text: job.result.text,
      beforeFirstMessageHookJobId: jobId,
    });
  assert.equal((await send()).status, 200);
  assert.deepEqual(h.submitted[0].context, {
    "plugin-context": { value: "Follow rule A.", kind: "application" },
  });
  // The job is spent: a second send carries no new context.
  assert.equal((await send()).status, 200);
  assert.equal(h.submitted.length, 2);
  assert.equal(h.submitted[1].context, undefined);
});

test("built-in routes are served under /api/plugins/<id>/routes while enabled", async (t) => {
  const h = await boot(t, { packagePlugin: false });
  let reads = 0;
  (
    h.client as unknown as { listRetainedWarnings: () => unknown[] }
  ).listRetainedWarnings = () => {
    reads++;
    return [];
  };
  const path = "/api/plugins/codex-deck.warnings/routes/warnings";
  const ready = await until(
    () => h.call("GET", path),
    (response) => response.status === 200,
    "the retained warnings routes",
  );
  assert.deepEqual(ready.body, { warnings: [] });

  assert.equal(
    (
      await h.call("POST", "/api/plugins/codex-deck.warnings/enabled", {
        enabled: false,
      })
    ).status,
    200,
  );
  const readsWhileEnabled = reads;
  assert.notEqual((await h.call("GET", path)).status, 200);
  assert.equal(reads, readsWhileEnabled, "a disabled built-in serves nothing");
  await h.call("POST", "/api/plugins/codex-deck.warnings/enabled", {
    enabled: true,
  });
  assert.equal((await h.call("GET", path)).status, 200);
});

test("the sessions stream carries plugin event batches from the page's cursor", async (t) => {
  const h = await boot(t, { packagePlugin: false });
  const response = await h.server.app.request(
    `/api/sessions/stream?${PLUGIN_SSE_SINCE_PARAM}=`,
  );
  const reader = response.body!.getReader();
  t.after(() => reader.cancel().catch(() => {}));
  const decoder = new TextDecoder();
  let buffer = "";
  const nextBatch = async (
    done: (batch: PluginEventsResponse) => boolean,
  ): Promise<PluginEventsResponse> => {
    for (;;) {
      let end = buffer.indexOf("\n\n");
      while (end >= 0) {
        const message = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const event = /^event: (.*)$/m.exec(message)?.[1];
        const data = /^data: (.*)$/m.exec(message)?.[1];
        if (event === PLUGIN_SSE_EVENT && data) {
          const batch = JSON.parse(data) as PluginEventsResponse;
          if (done(batch)) return batch;
        }
        end = buffer.indexOf("\n\n");
      }
      const chunk = await reader.read();
      assert.equal(chunk.done, false, "the stream ended");
      buffer += decoder.decode(chunk.value, { stream: true });
    }
  };

  // Without a cursor the first batch only tells the page where to start.
  const first = await nextBatch(() => true);
  assert.deepEqual(first.events, []);
  assert.match(first.cursor, /:\d+$/);

  await h.call("POST", "/api/plugins/codex-deck.recap/toggle", {
    threadId: THREAD,
    enabled: true,
  });
  const batch = await nextBatch((value) =>
    value.events.some((event) => event.name === "plugin/toggle-changed"),
  );
  const toggled = batch.events.find(
    (event) => event.name === "plugin/toggle-changed",
  )!;
  assert.deepEqual(toggled.payload, {
    pluginId: "codex-deck.recap",
    threadId: THREAD,
    enabled: true,
  });
  // Plugin-only events (the toggle's manual action) never reach browsers.
  assert.ok(batch.events.every((event) => event.client));
});

test("a plugin can have the session compacted before a composer message", async (t) => {
  const h = await boot(t);
  await waitForRunnerAndPlugin(h);
  h.methods.length = 0;
  const send = await h.call("POST", `/api/codex/threads/${THREAD}/messages`, {
    text: "[long] go on",
    effort: "high",
    allowCompactFirst: true,
  });
  assert.equal(send.status, 200, JSON.stringify(send.body));
  assert.equal(send.body.turnId, null);
  assert.equal(send.body.queuedAfterCompaction.reason, "Long session");
  assert.equal(send.body.queuedAfterCompaction.item.text, "[long] go on");
  // Compacted first; the message waits in the queue with the sender's settings.
  const order = ["thread/compact/start", "thread/settings/update"].map(
    (method) => h.methods.indexOf(method),
  );
  assert.ok(order[0] >= 0 && order[1] > order[0], h.methods.join(", "));
  assert.ok(h.methods.indexOf("thread/queue/add") > order[1]);
  assert.equal(h.methods.includes("turn/start"), false);
  assert.equal(h.settings.effort, "high");
  assert.equal(h.queue.length, 1);
});

test("other sends ignore before-message plans", async (t) => {
  const h = await boot(t);
  await waitForRunnerAndPlugin(h);
  const sends = [
    // The caller waits on a turn id.
    { text: "[long] go on" },
    // The plugin declines.
    { text: "go on", allowCompactFirst: true },
    // Steering a running turn.
    { text: "[long] go on", allowCompactFirst: true, steerActiveTurn: true },
    // A working directory other than the session's.
    { text: "[long] go on", allowCompactFirst: true, cwd: "/elsewhere" },
  ];
  for (const body of sends) {
    const send = await h.call(
      "POST",
      `/api/codex/threads/${THREAD}/messages`,
      body,
    );
    assert.equal(send.status, 200, JSON.stringify(send.body));
    assert.equal(send.body.queuedAfterCompaction, undefined);
  }
  assert.equal(h.methods.includes("thread/compact/start"), false);
  assert.equal(
    h.methods.filter((m) => m === "turn/start" || m === "turn/steer").length,
    sends.length,
  );
});

test("a session with queued messages or stored context is not compacted first", async (t) => {
  const h = await boot(t);
  await waitForRunnerAndPlugin(h);
  const longSend = () =>
    h.call("POST", `/api/codex/threads/${THREAD}/messages`, {
      text: "[long] go on",
      allowCompactFirst: true,
    });

  h.queue.push({ id: "older", input: [{ type: "text", text: "older" }] });
  let send = await longSend();
  assert.equal(send.status, 200, JSON.stringify(send.body));
  assert.equal(send.body.queuedAfterCompaction, undefined);
  h.queue.length = 0;

  // First-message context lives in the thread; only a turn Codex Deck
  // starts can attach it again after a compaction.
  const start = await h.call("POST", "/api/plugins/first-message", {
    threadId: THREAD,
    text: "Build feature X",
  });
  const jobId = start.body.jobId as string;
  await until(
    async () =>
      (await h.call("GET", `/api/plugins/first-message/${jobId}`)).body,
    (value) => value.state !== "running",
    "the first-message job",
  );
  await h.call("POST", `/api/codex/threads/${THREAD}/messages`, {
    text: "Build feature X",
    beforeFirstMessageHookJobId: jobId,
  });
  send = await longSend();
  assert.equal(send.status, 200, JSON.stringify(send.body));
  assert.equal(send.body.queuedAfterCompaction, undefined);
  assert.equal(h.methods.includes("thread/compact/start"), false);
  assert.equal(h.submitted.length, 3);
});

test("the session's directory matches through symbolic links", async (t) => {
  const h = await boot(t);
  await waitForRunnerAndPlugin(h);
  // Codex reports resolved paths (/private/var for /var on macOS).
  const real = join(h.root, "real-work");
  const link = join(h.root, "linked-work");
  await mkdir(real);
  await symlink(real, link, "junction");
  h.thread.cwd = real;
  const send = await h.call("POST", `/api/codex/threads/${THREAD}/messages`, {
    text: "[long] go on",
    allowCompactFirst: true,
    cwd: link,
  });
  assert.equal(send.status, 200, JSON.stringify(send.body));
  assert.equal(send.body.queuedAfterCompaction?.reason, "Long session");
});
