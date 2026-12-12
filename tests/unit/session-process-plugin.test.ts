import assert from "node:assert/strict";
import test from "node:test";
import {
  __TEST_ONLY__,
  CodexAppServerRpcError,
  type CodexHeldThread,
} from "../../api/codex-app-server";
import { CodexInputError } from "../../api/codex-input-error";
import { createTestHarness } from "../../api/plugins/testing";
import {
  sessionProcessServer,
  type SessionProcessDeps,
} from "../../builtin-plugins/session-process/server";
import { createHeldSessionsStore } from "../../builtin-plugins/session-process/store";
import { markView } from "../../builtin-plugins/session-process/mark-view";
import {
  HELD_SESSIONS_CHANGED,
  SESSION_PROCESS_PLUGIN_ID,
  type HeldSessionList,
} from "../../builtin-plugins/session-process/types";

type Rpc = (method: string, params: Record<string, unknown>) => unknown;

/** A client with a stand-in app-server process answering through `rpc`. */
function standaloneClient(rpc: Rpc) {
  const client = new __TEST_ONLY__.CodexAppServerClient();
  const internals = client as unknown as {
    process: unknown;
    ensureConnected(): Promise<void>;
    ensureInitialized(): Promise<void>;
    requestRaw(method: string, params: unknown): Promise<unknown>;
    handleStdoutMessage(message: Record<string, unknown>): void;
  };
  internals.process = { killed: false };
  internals.ensureConnected = async () => {};
  internals.ensureInitialized = async () => {};
  internals.requestRaw = async (method, params) =>
    // Resuming reads the home's settings first.
    method === "config/read"
      ? { config: {} }
      : rpc(method, (params ?? {}) as Record<string, unknown>);
  const notify = (method: string, params: Record<string, unknown>) =>
    internals.handleStdoutMessage({ method, params });
  const detach = () => {
    internals.process = null;
  };
  return { client, notify, detach };
}

const resumed = (id: string, status = "idle") => ({
  thread: { id, status: { type: status } },
});

test("the app-server client tracks the sessions it holds", async () => {
  const calls: string[] = [];
  const { client, notify, detach } = standaloneClient((method, params) => {
    calls.push(method);
    if (method === "thread/resume") return resumed(String(params.threadId));
    if (method === "thread/loaded/list") return { data: ["t1", "t2"] };
    throw new Error(`unexpected ${method}`);
  });
  let changes = 0;
  client.onHeldThreadsChanged(() => {
    changes += 1;
  });
  try {
    await client.holdThread("t1");
    assert.deepEqual(client.heldThreadSnapshot(), [
      { threadId: "t1", status: "idle" },
    ]);
    assert.equal(changes, 1);

    notify("thread/status/changed", {
      threadId: "t1",
      status: { type: "active", activeFlags: [] },
    });
    assert.deepEqual(client.heldThreadSnapshot(), [
      { threadId: "t1", status: "active" },
    ]);

    // Sessions loaded some other way (a sub-agent) are found by asking.
    const listed = await client.listHeldThreads();
    assert.deepEqual(
      listed.map((item: CodexHeldThread) => item.threadId).sort(),
      ["t1", "t2"],
    );

    notify("thread/closed", { threadId: "t2" });
    assert.deepEqual(
      client.heldThreadSnapshot().map((item) => item.threadId),
      ["t1"],
    );
    notify("thread/status/changed", {
      threadId: "t1",
      status: { type: "notLoaded" },
    });
    assert.deepEqual(client.heldThreadSnapshot(), []);
  } finally {
    detach();
    await client.close();
  }
});

test("Start reports another program's hold as a conflict", async () => {
  const { client, detach } = standaloneClient((method) => {
    if (method === "thread/resume")
      throw new CodexAppServerRpcError(
        -32600,
        "thread t1 already has an active writer",
      );
    throw new Error(`unexpected ${method}`);
  });
  try {
    await assert.rejects(client.holdThread("t1"), (error: unknown) => {
      assert.ok(error instanceof CodexInputError);
      assert.match(error.message, /Another program has this session open/);
      return true;
    });
    assert.deepEqual(client.heldThreadSnapshot(), []);
  } finally {
    detach();
    await client.close();
  }
});

test("Stop ends the running turn, unsubscribes and waits for the unload", async () => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const { client, notify, detach } = standaloneClient((method, params) => {
    calls.push({ method, params });
    if (method === "thread/resume") return resumed(String(params.threadId));
    if (method === "turn/interrupt") return {};
    if (method === "thread/unsubscribe") return { status: "unsubscribed" };
    throw new Error(`unexpected ${method}`);
  });
  try {
    await client.holdThread("t1");
    notify("turn/started", {
      threadId: "t1",
      turn: { id: "turn-1", status: "inProgress", items: [] },
    });
    const stopping = client.releaseThread("t1");
    // Stopping shows until Codex says the session is unloaded.
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(client.heldThreadSnapshot(), [
      { threadId: "t1", status: "stopping" },
    ]);
    notify("thread/status/changed", {
      threadId: "t1",
      status: { type: "notLoaded" },
    });
    await stopping;
    assert.deepEqual(client.heldThreadSnapshot(), []);
    assert.deepEqual(
      calls.map((call) => call.method),
      ["thread/resume", "turn/interrupt", "thread/unsubscribe"],
    );
    assert.deepEqual(calls[1]?.params, { threadId: "t1", turnId: "turn-1" });
    assert.deepEqual(calls[2]?.params, { threadId: "t1" });
  } finally {
    detach();
    await client.close();
  }
});

test("Stop refuses a session Codex keeps open for another session", async () => {
  const { client, detach } = standaloneClient((method, params) => {
    if (method === "thread/resume") return resumed(String(params.threadId));
    if (method === "thread/unsubscribe") return { status: "notSubscribed" };
    throw new Error(`unexpected ${method}`);
  });
  try {
    await client.holdThread("t1");
    await assert.rejects(client.releaseThread("t1"), CodexInputError);
    assert.deepEqual(client.heldThreadSnapshot(), [
      { threadId: "t1", status: "idle" },
    ]);
  } finally {
    detach();
    await client.close();
  }
});

test("background terminals of an unloaded session do not load it", async () => {
  const calls: string[] = [];
  const { client, detach } = standaloneClient((method) => {
    calls.push(method);
    if (method === "thread/backgroundTerminals/list")
      throw new CodexAppServerRpcError(-32600, "thread not loaded: t1");
    throw new Error(`unexpected ${method}`);
  });
  try {
    assert.deepEqual(await client.listBackgroundTerminals("t1"), []);
    assert.ok(!calls.includes("thread/resume"));
    assert.deepEqual(client.heldThreadSnapshot(), []);
  } finally {
    detach();
    await client.close();
  }
});

test("the app-server is launched to unload sessions as soon as they are let go", () => {
  const spec = __TEST_ONLY__.createCodexAppServerSpawnSpec(
    "/usr/local/bin/codex",
    "darwin",
  );
  assert.deepEqual(spec.args, [
    "app-server",
    "-c",
    "thread_unload_delay_secs=0",
  ]);
});

function fakeDeps(initial: CodexHeldThread[] = []) {
  let held = [...initial];
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of listeners) listener();
  };
  const deps: SessionProcessDeps = {
    list: async () => held,
    snapshot: () => held,
    start: async (threadId) => {
      if (threadId === "busy")
        throw new CodexInputError("Another program has this session open.");
      held = [...held, { threadId, status: "idle" }];
      changed();
    },
    stop: async (threadId) => {
      held = held.filter((item) => item.threadId !== threadId);
      changed();
    },
    onChange: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return { deps, listeners };
}

async function harnessFor(
  t: test.TestContext,
  deps: SessionProcessDeps | undefined,
) {
  const harness = await createTestHarness(sessionProcessServer(deps), {
    id: SESSION_PROCESS_PLUGIN_ID,
    builtin: true,
  });
  t.after(() => harness.dispose());
  return harness;
}

test("the plugin lists, starts and stops sessions and pushes changes", async (t) => {
  const { deps, listeners } = fakeDeps([{ threadId: "a", status: "active" }]);
  const harness = await harnessFor(t, deps);
  const call = (method: string, params?: unknown) =>
    harness.callExposed(SESSION_PROCESS_PLUGIN_ID, method, params);

  assert.deepEqual(await call("list"), {
    supported: true,
    sessions: [{ sessionId: "a", status: "active" }],
  });
  assert.deepEqual(await call("start", { sessionId: "b" }), {
    supported: true,
    sessions: [
      { sessionId: "a", status: "active" },
      { sessionId: "b", status: "idle" },
    ],
  });
  await new Promise((resolve) => setTimeout(resolve, 80));
  await harness.flush();
  const pushes = harness.pushes() as unknown as Array<{
    topic: string;
    payload: HeldSessionList;
  }>;
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0]?.topic, HELD_SESSIONS_CHANGED);
  assert.deepEqual(
    pushes[0]?.payload.sessions.map((item) => item.sessionId),
    ["a", "b"],
  );

  await assert.rejects(call("start", { sessionId: "busy" }), {
    code: "conflict",
  });
  await assert.rejects(call("stop", {}), { code: "invalid-input" });
  assert.deepEqual(await call("stop", { sessionId: "a" }), {
    supported: true,
    sessions: [{ sessionId: "b", status: "idle" }],
  });

  await harness.dispose();
  assert.equal(listeners.size, 0);
});

test("without an app-server the plugin reports it cannot tell", async (t) => {
  const harness = await harnessFor(t, undefined);
  assert.deepEqual(
    await harness.callExposed(SESSION_PROCESS_PLUGIN_ID, "list"),
    { supported: false, sessions: [] },
  );
  await assert.rejects(
    harness.callExposed(SESSION_PROCESS_PLUGIN_ID, "start", {
      sessionId: "a",
    }),
    { code: "service-unavailable" },
  );
});

test("the page's store keeps pushed lists over older answers", async () => {
  let answer: (list: HeldSessionList) => void = () => {};
  let asked = 0;
  const store = createHeldSessionsStore({
    list: () => {
      asked += 1;
      return new Promise((resolve) => {
        answer = resolve;
      });
    },
    start: async (sessionId) => ({
      supported: true,
      sessions: [{ sessionId, status: "idle" }],
    }),
    stop: async () => ({ supported: true, sessions: [] }),
  });
  assert.equal(asked, 0);
  const unsubscribe = store.subscribe(() => {});
  assert.equal(asked, 1);

  store.apply({
    supported: true,
    sessions: [{ sessionId: "pushed", status: "idle" }],
  });
  answer({ supported: true, sessions: [] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(store.held("pushed"), {
    sessionId: "pushed",
    status: "idle",
  });

  const starting = store.run("start", "x");
  assert.equal(store.get().pending.get("x"), "start");
  await starting;
  assert.equal(store.get().pending.size, 0);
  assert.deepEqual(store.held("x"), { sessionId: "x", status: "idle" });
  unsubscribe();
});

test("the mark is grey, green or spinning by whether Codex Deck holds the session", () => {
  const base = { pending: null, stateLabel: null } as const;
  assert.equal(markView({ ...base, held: false, state: "idle" }).look, "free");
  // Another program's running turn: no spinner.
  assert.equal(
    markView({ ...base, held: false, state: "running" }).look,
    "free",
  );
  assert.equal(
    markView({ ...base, held: true, heldStatus: "idle", state: "idle" }).look,
    "held",
  );
  assert.equal(
    markView({ ...base, held: true, heldStatus: "active", state: "idle" }).look,
    "running",
  );
  assert.equal(
    markView({ ...base, held: true, state: "waiting" }).look,
    "waiting",
  );
  assert.deepEqual(
    markView({ ...base, held: true, heldStatus: "stopping", state: "idle" }),
    { look: "busy", held: true, running: false, text: "Stopping…" },
  );
  assert.equal(
    markView({ ...base, held: false, pending: "start", state: "idle" }).text,
    "Starting…",
  );
});
