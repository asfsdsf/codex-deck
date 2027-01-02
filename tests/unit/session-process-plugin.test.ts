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

test("home activity counts each session once, prioritizes approvals and never starts Codex", async () => {
  const client = new __TEST_ONLY__.CodexAppServerClient();
  const rpc = client as unknown as {
    handleStdoutMessage(message: Record<string, unknown>): void;
    handleProcessExit(reason: string): void;
  };
  try {
    assert.deepEqual(client.homeActivity(), {
      state: "down",
      open: 0,
      idle: 0,
      running: [],
      waiting: [],
    });
    for (const [threadId, type] of [
      ["a", "active"],
      ["b", "active"],
      ["c", "idle"],
      ["d", "systemError"],
    ]) {
      rpc.handleStdoutMessage({
        method: "thread/status/changed",
        params: { threadId, status: { type } },
      });
    }
    for (const id of [1, 2])
      rpc.handleStdoutMessage({
        id,
        method: "item/commandExecution/requestApproval",
        params: {
          threadId: "a",
          turnId: "turn",
          itemId: "item" + id,
          command: "echo test",
        },
      });
    assert.deepEqual(client.homeActivity(), {
      state: "down",
      open: 4,
      idle: 1,
      running: ["b"],
      waiting: ["a"],
    });
    assert.deepEqual(
      client
        .homeActivity(true)
        .openDetails?.map(({ id, status }) => [id, status]),
      [
        ["a", "waiting"],
        ["b", "running"],
        ["c", "idle"],
        ["d", "error"],
      ],
    );
    rpc.handleStdoutMessage({
      method: "serverRequest/resolved",
      params: { requestId: 1 },
    });
    assert.deepEqual(client.homeActivity().waiting, ["a"]);
    rpc.handleStdoutMessage({
      method: "serverRequest/resolved",
      params: { requestId: 2 },
    });
    assert.deepEqual(client.homeActivity().running, ["a", "b"]);
    rpc.handleProcessExit("lost connection");
    assert.deepEqual(client.homeActivity(), {
      state: "failed",
      open: 0,
      idle: 0,
      running: [],
      waiting: [],
    });
  } finally {
    await client.close();
  }
});

test("Running sees a held thread's new name without fetching a transcript or retaining it after close", async () => {
  const { client, notify, detach } = standaloneClient((method) => {
    assert.equal(method, "thread/name/set");
    return {};
  });
  const open = () =>
    notify("thread/status/changed", {
      threadId: "rename-me",
      status: { type: "active" },
    });
  const title = () => client.homeActivity(true).openDetails?.[0]?.title;
  try {
    open();
    await client.setThreadName("rename-me", "New name");
    assert.equal(title(), "New name");
    notify("thread/name/updated", {
      threadId: "rename-me",
      threadName: "Newer name",
    });
    assert.equal(title(), "Newer name");
    notify("thread/closed", { threadId: "rename-me" });
    open();
    assert.equal(title(), undefined);
  } finally {
    detach();
    await client.close();
  }
});

test("Stop idle sessions rechecks each thread, never interrupts, and reports partial failures", async () => {
  const reads: string[] = [];
  const released: string[] = [];
  const { client, notify, detach } = standaloneClient((method, params) => {
    const id = String(params.threadId);
    if (method === "thread/read") {
      reads.push(id);
      if (id === "racing")
        notify("turn/started", { threadId: id, turn: { id: "new" } });
      return resumed(id, id === "stale" ? "active" : "idle");
    }
    if (method === "thread/unsubscribe") {
      released.push(id);
      if (id === "parent") return { status: "notSubscribed" };
      notify("thread/closed", { threadId: id });
      return { status: "unsubscribed" };
    }
    throw new Error("Unexpected method " + method);
  });
  try {
    for (const threadId of [
      "idle",
      "stale",
      "racing",
      "parent",
      "active",
      "error",
    ]) {
      notify("thread/status/changed", {
        threadId,
        status: {
          type:
            threadId === "active"
              ? "active"
              : threadId === "error"
                ? "systemError"
                : "idle",
        },
      });
    }
    assert.deepEqual(await client.stopIdleSessions(), {
      stopped: 1,
      skipped: 2,
      failed: 1,
    });
    assert.deepEqual(reads.sort(), ["idle", "parent", "racing", "stale"]);
    assert.deepEqual(released.sort(), ["idle", "parent"]);
    assert.deepEqual(client.homeActivity().running.sort(), [
      "active",
      "racing",
    ]);
    assert.equal(client.homeActivity().open, 5);
  } finally {
    detach();
    await client.close();
  }
});

test("idle actions protect a turn before its first lifecycle event", async () => {
  let finish!: () => void;
  const started = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const calls: string[] = [];
  const { client, notify, detach } = standaloneClient((method) => {
    calls.push(method);
    if (method === "thread/compact/start") return started;
    if (method === "thread/read") return resumed("one");
    throw new Error("Unexpected method " + method);
  });
  try {
    notify("thread/status/changed", {
      threadId: "one",
      status: { type: "idle" },
    });
    const compact = client.compactThread("one");
    const queued = client.mutateThreadQueue("one", async () => {});
    await queued;
    assert.deepEqual(client.homeActivity().running, ["one"]);
    assert.equal(client.homeActivity().idle, 0);
    await assert.rejects(client.restartIfIdle(), CodexInputError);
    assert.deepEqual(await client.stopIdleSessions(), {
      stopped: 0,
      skipped: 0,
      failed: 0,
    });
    assert.deepEqual(calls, ["thread/compact/start"]);
    finish();
    await compact;
    assert.equal(client.homeActivity().idle, 1);
  } finally {
    finish();
    detach();
    await client.close();
  }
});

test("a running session on a later page also blocks manual restart", async () => {
  const { client, detach } = standaloneClient((method, params) => {
    if (method === "thread/loaded/list")
      return params.cursor
        ? { data: ["busy"] }
        : { data: ["idle"], nextCursor: "more" };
    if (method === "thread/read")
      return resumed(
        String(params.threadId),
        params.threadId === "idle" ? "idle" : "active",
      );
    throw new Error("Unexpected method " + method);
  });
  client.restartAppServer = async () =>
    assert.fail("Cannot restart a busy home");
  try {
    assert.deepEqual(await client.listLoadedThreadIds(), ["idle", "busy"]);
    await assert.rejects(client.restartIfIdle(), CodexInputError);
  } finally {
    detach();
    await client.close();
  }
});

test("manual Codex restart refuses busy, unknown and newly active sessions", async () => {
  let mode = "active";
  const { client, notify, detach } = standaloneClient((method) => {
    if (method === "thread/loaded/list") return { data: ["t1"] };
    if (method === "thread/read") {
      if (mode === "race")
        notify("turn/started", { threadId: "t1", turn: { id: "new" } });
      if (mode === "failure") throw new Error("Unavailable");
      return resumed("t1", mode === "race" ? "idle" : mode);
    }
    throw new Error("Unexpected method " + method);
  });
  let restarts = 0;
  client.restartAppServer = async () => {
    restarts++;
    return true;
  };
  try {
    for (mode of ["active", "unknown", "failure", "race"])
      await assert.rejects(client.restartIfIdle(), CodexInputError);
    mode = "idle";
    await assert.rejects(client.restartIfIdle(), CodexInputError);
    assert.equal(restarts, 0);
    notify("thread/status/changed", {
      threadId: "t1",
      status: { type: "idle" },
    });
    await client.restartIfIdle();
    assert.equal(restarts, 1);
  } finally {
    detach();
    await client.close();
  }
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
      assert.match(error.message, /open in another app/);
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
      ["thread/read", "thread/resume", "turn/interrupt", "thread/unsubscribe"],
    );
    assert.deepEqual(calls[2]?.params, { threadId: "t1", turnId: "turn-1" });
    assert.deepEqual(calls[3]?.params, { threadId: "t1" });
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
