import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { hostDeps } from "../../api/plugins/core";
import type {
  CoreDeps,
  CoreSessionSnapshot,
  GuardedSubmitInput,
  SessionsService,
} from "../../api/plugins/core/types";
import { PluginError } from "../../api/plugins/errors";
import { createTestHarness, type TestHarness } from "../../api/plugins/testing";
import type { PluginDefinition } from "../../api/plugins/types";
import { coreBuiltin } from "../../builtin-plugins/core/server";

const CALLER = "auto.recovery";
const THREAD = "thread-1";
const ROLLOUT = "/codex-home/sessions/2026/rollout-thread-1.jsonl";

type Snapshot = CoreSessionSnapshot & { path?: string };

function failedSession(threadId = THREAD): Snapshot {
  return {
    threadId,
    cwd: "/work",
    codexHome: "/codex-home",
    path: ROLLOUT,
    interactive: true,
    activeTurnId: null,
    pendingInteraction: false,
    queuedMessages: false,
    turns: [
      {
        id: "turn-1",
        status: "completed",
        error: null,
        userText: "hello",
        assistantText: "hi",
        completedAt: 1,
      },
      {
        id: "turn-2",
        status: "failed",
        error: { message: "stream disconnected", additionalDetails: null },
        userText: "build it",
        assistantText: "",
        completedAt: 2,
      },
    ],
  };
}

interface World {
  home: string;
  sessions: Map<string, Snapshot>;
  sent: Array<{ threadId: string; text: string }>;
  compacted: string[];
  /** "lost-after": the send reaches Codex, then fails; "lost-before": fails without reaching it. */
  sendMode: "accept" | "lost-after" | "lost-before";
  /** Runs inside a send, before its final check. */
  duringSend: (() => void) | null;
  boot(options?: {
    runner?: boolean;
    agentSessions?: CoreDeps["agentSessions"];
    enabledFor?: NonNullable<CoreDeps["bridge"]>["enabledFor"];
    plugins?: Array<{ id: string; definition: PluginDefinition<any> }>;
  }): Promise<TestHarness>;
}

async function world(t: test.TestContext): Promise<World> {
  const home = await mkdtemp(join(tmpdir(), "plugins-core-sessions-"));
  const harnesses: TestHarness[] = [];
  t.after(async () => {
    for (const harness of harnesses.reverse()) {
      await harness.flush();
      await harness.dispose();
    }
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  });
  const value: World = {
    home,
    sessions: new Map([[THREAD, failedSession()]]),
    sent: [],
    compacted: [],
    sendMode: "accept",
    duringSend: null,
    async boot(options = {}) {
      const ref: { current?: TestHarness } = {};
      const platform = hostDeps(() => ref.current?.host);
      const startTurn = (threadId: string, text: string, compact: boolean) => {
        const session = value.sessions.get(threadId)!;
        const id = `turn-${session.turns.length + 1}`;
        session.turns.push({
          id,
          status: "inProgress",
          error: null,
          userText: compact ? "" : text,
          assistantText: "",
          compaction: false,
          completedAt: null,
        });
        session.activeTurnId = id;
        return id;
      };
      const send = (
        threadId: string,
        text: string,
        validate: () => void,
        compact: boolean,
      ) => {
        value.duringSend?.();
        validate();
        if (value.sendMode === "lost-before")
          return Promise.reject(new Error("connection reset"));
        if (compact) value.compacted.push(threadId);
        else value.sent.push({ threadId, text });
        const turnId = startTurn(threadId, text, compact);
        if (value.sendMode === "lost-after")
          return Promise.reject(new Error("connection reset"));
        return Promise.resolve({ turnId: compact ? null : turnId });
      };
      const deps: CoreDeps = {
        agentSessions: options.agentSessions,
        bridge: {
          codexMessages: async () => [],
          enabledFor: options.enabledFor,
        },
        readSession: async (threadId) => {
          const session = value.sessions.get(threadId);
          if (!session)
            throw new PluginError("not-found", `No thread ${threadId}.`);
          return structuredClone(session);
        },
        listSessions: async () => [
          {
            threadId: "old",
            title: "Old",
            cwd: "/work",
            createdAt: 1,
            updatedAt: 10,
          },
          {
            threadId: THREAD,
            title: "Build",
            cwd: "/work",
            createdAt: 2,
            updatedAt: 30,
          },
          {
            threadId: "elsewhere",
            title: "Other",
            cwd: "/other",
            createdAt: 3,
            updatedAt: 20,
          },
        ],
        sendMessage: (threadId, text, validate) =>
          send(threadId, text, validate, false),
        compactThread: (threadId, validate) =>
          send(threadId, "", validate, true),
        ...platform,
        homes: () => [],
        codexClientForHome: () => {
          throw new Error("Not used by these tests.");
        },
        llm: {
          providers: async () => [],
          complete: async () => ({ status: 200 }),
        },
        codexFacade: () => ({}),
      };
      const builtin = coreBuiltin(deps);
      const harness = await createTestHarness(builtin.definition!, {
        id: builtin.manifest.id,
        builtin: true,
        home: { path: home },
        runner: options.runner,
        plugins: options.plugins,
      });
      ref.current = harness;
      harnesses.push(harness);
      return harness;
    },
  };
  return value;
}

async function rejectsWith(promise: Promise<unknown>, code: string) {
  await assert.rejects(promise, (error: unknown) => {
    assert.equal((error as { code?: string }).code, code);
    return true;
  });
}

/** Turn the caller's toggle on and read a fresh revision. */
async function ready(h: TestHarness, threadId = THREAD) {
  await h.toggle(threadId, true, CALLER);
  await h.flush();
  const sessions = h.service<SessionsService>("sessions", CALLER);
  const state = await sessions.state(threadId);
  const request = (
    overrides: Partial<GuardedSubmitInput> = {},
  ): GuardedSubmitInput => ({
    threadId,
    action: "message",
    text: "continue",
    requestId: "request-1",
    expectedTurnId: "turn-2",
    revision: state.revision,
    expiresAt: Date.now() + 60_000,
    ...overrides,
  });
  return { sessions, state, request };
}

test("agent keys use the main home's guarded dispatcher and respect Works in", async (t) => {
  const w = await world(t);
  const key = "agent-a/session%2F1";
  const agent = failedSession(key);
  agent.codexHome = null;
  const sent: string[] = [];
  let enabled = true;
  let refuse = false;
  const h = await w.boot({
    enabledFor: (id, kind) => id === CALLER && kind === "agent" && enabled,
    agentSessions: {
      readPluginSession: (id) => {
        assert.equal(id, key);
        return structuredClone(agent);
      },
      submitPluginMessage: (id, text, expected) => {
        assert.equal(id, key);
        assert.equal(expected, "turn-2");
        if (refuse) throw new PluginError("conflict", "Session changed.");
        sent.push(text);
        return { turnId: "agent-retry" };
      },
    },
  });
  const { sessions, state, request } = await ready(h, key);
  assert.equal(state.codexHome, null);
  assert.equal((await sessions.lastTurnEnd(key))?.status, "failed");
  await rejectsWith(sessions.items(key), "invalid-input");
  await rejectsWith(sessions.tree(key), "invalid-input");
  await rejectsWith(
    sessions.submitGuarded(request({ action: "compact" })),
    "invalid-input",
  );
  await rejectsWith(sessions.state("llm:chat/conversation"), "invalid-input");
  enabled = false;
  await rejectsWith(sessions.state(key), "not-permitted");
  await rejectsWith(sessions.turns(key), "not-permitted");
  await rejectsWith(sessions.submitGuarded(request()), "not-permitted");
  enabled = true;
  agent.pendingInteraction = true;
  await rejectsWith(sessions.submitGuarded(request()), "busy");
  agent.pendingInteraction = false;
  agent.queuedMessages = true;
  await rejectsWith(sessions.submitGuarded(request()), "busy");
  agent.queuedMessages = false;
  refuse = true;
  await rejectsWith(sessions.submitGuarded(request()), "conflict");
  assert.equal(await sessions.submission("request-1"), null);
  refuse = false;
  const [first, duplicate] = await Promise.all([
    sessions.submitGuarded(request({ text: "try again" })),
    sessions.submitGuarded(request({ requestId: "duplicate" })),
  ]);
  assert.equal(first.phase, "accepted");
  assert.equal(first.turnId, "agent-retry");
  assert.deepEqual(duplicate, first);
  assert.deepEqual(sent, ["try again"]);
  assert.deepEqual(w.sent, []);
  assert.deepEqual(w.compacted, []);
});

test("agent sessions never fall back to Codex in an additional home", async (t) => {
  const w = await world(t);
  const key = "agent/one";
  w.sessions.set(key, failedSession(key));
  const h = await w.boot();
  const sessions = h.service<SessionsService>("sessions", CALLER);
  await rejectsWith(sessions.state(key), "service-unavailable");
});

test("state copies only documented fields, never the rollout path", async (t) => {
  const w = await world(t);
  const h = await w.boot();
  const sessions = h.service<SessionsService>("sessions", CALLER);
  const state = await sessions.state(THREAD);
  assert.equal(JSON.stringify(state).includes(ROLLOUT), false);
  assert.equal("path" in state, false);
  assert.deepEqual(Object.keys(state).sort(), [
    "activeTurnId",
    "codexHome",
    "cwd",
    "interactive",
    "manualActionAt",
    "pendingInteraction",
    "queuedMessages",
    "revision",
    "threadId",
    "turns",
  ]);
  assert.equal(state.cwd, "/work");
  assert.equal(state.manualActionAt, 0);
  assert.equal(state.turns[1].error?.message, "stream disconnected");
  const browser = (await h.callExposed("sessions", "state", {
    threadId: THREAD,
  })) as Record<string, unknown>;
  assert.equal(JSON.stringify(browser).includes(ROLLOUT), false);
  assert.equal(browser.threadId, THREAD);
});

test("manual actions change the revision and record manualActionAt", async (t) => {
  const w = await world(t);
  const h = await w.boot();
  const sessions = h.service<SessionsService>("sessions", CALLER);
  const before = await sessions.state(THREAD);
  h.publish("session/manual-action", { threadId: THREAD, kind: "send" });
  await h.flush();
  const after = await sessions.state(THREAD);
  assert.notEqual(after.revision, before.revision);
  assert.ok(after.manualActionAt > 0);
  // Other threads keep their revision.
  w.sessions.set("thread-2", failedSession("thread-2"));
  const other = await sessions.state("thread-2");
  h.publish("session/manual-action", { threadId: THREAD, kind: "send" });
  assert.equal((await sessions.state("thread-2")).revision, other.revision);
});

test("a plugin toggle changes the revision but is not recorded as a manual action", async (t) => {
  const w = await world(t);
  const h = await w.boot();
  const sessions = h.service<SessionsService>("sessions", CALLER);
  const before = await sessions.state(THREAD);
  h.publish("session/manual-action", {
    threadId: THREAD,
    kind: "plugin-toggle",
  });
  await h.flush();
  const after = await sessions.state(THREAD);
  assert.notEqual(after.revision, before.revision);
  assert.equal(after.manualActionAt, 0);
});

test("list, turns and lastTurnEnd read history without plugin-only access", async (t) => {
  const w = await world(t);
  const h = await w.boot();
  const sessions = h.service<SessionsService>("sessions", CALLER);
  assert.deepEqual(
    (await sessions.turns(THREAD, { latest: true, limit: 1 })).map(
      (turn) => turn.id,
    ),
    ["turn-2"],
  );
  assert.deepEqual(
    (await sessions.list({ cwd: "/work" })).map((item) => item.threadId),
    [THREAD, "old"],
  );
  assert.deepEqual(
    (await sessions.list({ updatedSince: 15, limit: 1 })).map(
      (item) => item.threadId,
    ),
    [THREAD],
  );
  assert.deepEqual(
    (await sessions.turns(THREAD, { afterTurnId: "turn-1" })).map(
      (turn) => turn.id,
    ),
    ["turn-2"],
  );
  assert.deepEqual(
    (
      (await h.callExposed("sessions", "turns", {
        threadId: THREAD,
        limit: 1,
      })) as Array<{ id: string }>
    ).map((turn) => turn.id),
    ["turn-1"],
  );
  await rejectsWith(
    sessions.turns(THREAD, { afterTurnId: "missing" }),
    "not-found",
  );
  assert.deepEqual(await sessions.lastTurnEnd(THREAD), {
    threadId: THREAD,
    turnId: "turn-2",
    status: "failed",
    at: 2,
    error: { message: "stream disconnected", additionalDetails: null },
  });
  // A live end event fills in a turn whose history has not caught up.
  const session = w.sessions.get(THREAD)!;
  session.turns.push({
    id: "turn-3",
    status: "inProgress",
    error: null,
    userText: "again",
    completedAt: null,
  });
  h.publish("turn/interrupted", {
    threadId: THREAD,
    turnId: "turn-3",
    at: 99,
    error: null,
  });
  await h.flush();
  assert.equal((await sessions.lastTurnEnd(THREAD))?.status, "interrupted");
  await rejectsWith(
    h.callExposed("sessions", "submitGuarded", {}),
    "not-permitted",
  );
});

test("guarded submissions require the caller's session toggle", async (t) => {
  const w = await world(t);
  const h = await w.boot();
  const { sessions, request } = await ready(h);
  await h.toggle(THREAD, false, CALLER);
  await h.flush();
  const state = await sessions.state(THREAD);
  await rejectsWith(
    sessions.submitGuarded(request({ revision: state.revision })),
    "not-permitted",
  );
  // Another plugin's toggle does not count.
  await h.toggle(THREAD, true, "other.plugin");
  await h.flush();
  const latest = await sessions.state(THREAD);
  await rejectsWith(
    sessions.submitGuarded(request({ revision: latest.revision })),
    "not-permitted",
  );
  assert.deepEqual(w.sent, []);
});

test("guarded submissions require the runner lease", async (t) => {
  const w = await world(t);
  const h = await w.boot({ runner: false });
  const { sessions, request } = await ready(h);
  await rejectsWith(sessions.submitGuarded(request()), "not-runner");
  assert.deepEqual(w.sent, []);
});

test("guarded submissions answer only the failed last turn", async (t) => {
  const w = await world(t);
  const h = await w.boot();
  const { sessions, request } = await ready(h);
  await rejectsWith(
    sessions.submitGuarded(request({ expectedTurnId: "turn-1" })),
    "conflict",
  );
  w.sessions.get(THREAD)!.turns[1].status = "completed";
  await rejectsWith(sessions.submitGuarded(request()), "conflict");
  assert.deepEqual(w.sent, []);
});

test("guarded submissions refuse busy sessions", async (t) => {
  const w = await world(t);
  const h = await w.boot();
  const { sessions, request } = await ready(h);
  const busy: Array<Partial<Snapshot>> = [
    { activeTurnId: "turn-3" },
    { pendingInteraction: true },
    { queuedMessages: true },
    { interactive: false },
  ];
  for (const change of busy) {
    w.sessions.set(THREAD, { ...failedSession(), ...change });
    await rejectsWith(sessions.submitGuarded(request()), "busy");
  }
  assert.deepEqual(w.sent, []);
});

test("a manual action, toggle change or turn start invalidates the revision", async (t) => {
  const w = await world(t);
  const h = await w.boot();
  const { sessions, request } = await ready(h);
  const events: Array<[string, object]> = [
    ["session/manual-action", { threadId: THREAD, kind: "send" }],
    [
      "plugin/toggle-changed",
      { pluginId: "other.plugin", threadId: THREAD, enabled: true },
    ],
    ["thread/status-changed", { threadId: THREAD, status: "active" }],
  ];
  for (const [name, payload] of events) {
    const { revision } = await sessions.state(THREAD);
    // No flush: the guard replays events that listeners have not seen yet.
    h.publish(name, payload);
    await rejectsWith(
      sessions.submitGuarded(request({ revision, requestId: name })),
      "conflict",
    );
  }
  // An idle status change does not.
  const { revision } = await sessions.state(THREAD);
  h.publish("thread/status-changed", { threadId: THREAD, status: "idle" });
  assert.equal(
    (await sessions.submitGuarded(request({ revision }))).phase,
    "accepted",
  );
  assert.equal(w.sent.length, 1);
});

test("guarded submissions refuse a passed deadline", async (t) => {
  const w = await world(t);
  const h = await w.boot();
  const { sessions, request } = await ready(h);
  await rejectsWith(
    sessions.submitGuarded(request({ expiresAt: Date.now() - 1 })),
    "timeout",
  );
  assert.deepEqual(w.sent, []);
});

test("a veto listener stops a guarded submission", async (t) => {
  const w = await world(t);
  const seen: unknown[] = [];
  const h = await w.boot({
    plugins: [
      {
        id: "guard.plugin",
        definition: {
          apply(ctx) {
            ctx.veto("session/before-guarded-submit", (payload) => {
              seen.push(payload);
              return { veto: "Quiet hours." };
            });
          },
        },
      },
    ],
  });
  const { sessions, request } = await ready(h);
  await assert.rejects(sessions.submitGuarded(request()), (error: unknown) => {
    assert.equal((error as PluginError).code, "not-permitted");
    assert.match((error as Error).message, /guard\.plugin.*Quiet hours/);
    return true;
  });
  assert.deepEqual(seen, [
    {
      callerPluginId: CALLER,
      threadId: THREAD,
      action: "message",
      text: "continue",
    },
  ]);
  assert.deepEqual(w.sent, []);
});

test("one intent per failed turn: repeated and new request ids return the first intent", async (t) => {
  const w = await world(t);
  const h = await w.boot();
  const { sessions, request } = await ready(h);
  const first = await sessions.submitGuarded(request());
  assert.equal(first.phase, "accepted");
  assert.equal(first.turnId, "turn-3");
  assert.deepEqual(await sessions.submitGuarded(request()), first);
  assert.deepEqual(
    await sessions.submitGuarded(
      request({ requestId: "request-2", text: "try again" }),
    ),
    first,
  );
  await rejectsWith(
    sessions.submitGuarded(request({ expectedTurnId: "turn-1" })),
    "conflict",
  );
  // Another plugin cannot answer the same failed turn.
  await h.toggle(THREAD, true, "other.plugin");
  await rejectsWith(
    h
      .service<SessionsService>("sessions", "other.plugin")
      .submitGuarded(request({ requestId: "request-3" })),
    "conflict",
  );
  assert.equal(w.sent.length, 1);
  assert.deepEqual(await sessions.submission("request-1"), first);
  assert.equal(await sessions.submission("request-2"), null);
});

test("an ambiguous message reconciles as accepted only when history shows its text", async (t) => {
  const w = await world(t);
  const h = await w.boot();
  const { sessions, request } = await ready(h);
  w.sendMode = "lost-after";
  const intent = await sessions.submitGuarded(
    request({ text: "  please retry  " }),
  );
  assert.equal(intent.phase, "ambiguous");
  const settled = await sessions.submission({ requestId: "request-1" });
  assert.equal(settled?.phase, "accepted");
  assert.equal(settled?.turnId, "turn-3");

  w.sessions.set("thread-2", failedSession("thread-2"));
  const other = await ready(h, "thread-2");
  w.sendMode = "lost-before";
  assert.equal(
    (await other.sessions.submitGuarded(other.request({ requestId: "b" })))
      .phase,
    "ambiguous",
  );
  // The user typed something else: the intent did not land.
  w.sessions.get("thread-2")!.turns.push({
    id: "turn-3",
    status: "completed",
    error: null,
    userText: "something else",
    completedAt: 3,
  });
  assert.equal((await other.sessions.submission("b"))?.phase, "ambiguous");
});

test("a send refused by its final check leaves no intent behind", async (t) => {
  const w = await world(t);
  const h = await w.boot();
  const { sessions, request } = await ready(h);
  w.duringSend = () =>
    h.publish("session/manual-action", { threadId: THREAD, kind: "send" });
  await rejectsWith(sessions.submitGuarded(request()), "conflict");
  assert.equal(await sessions.submission("request-1"), null);
  w.duringSend = null;
  const { revision } = await sessions.state(THREAD);
  assert.equal(
    (await sessions.submitGuarded(request({ requestId: "retry", revision })))
      .phase,
    "accepted",
  );
  assert.equal(w.sent.length, 1);
});

test("guarded compaction reconciles against a compaction turn", async (t) => {
  const w = await world(t);
  const h = await w.boot();
  const { sessions, request } = await ready(h);
  const intent = await sessions.submitGuarded(
    request({ action: "compact", text: "ignored" }),
  );
  assert.equal(intent.phase, "accepted");
  assert.equal(intent.text, null);
  assert.equal(intent.turnId, null);
  assert.deepEqual(w.compacted, [THREAD]);
  // Compaction turns have no user text; the turn id is filled from history.
  assert.equal((await sessions.submission("request-1"))?.turnId, "turn-3");

  w.sessions.set("thread-2", failedSession("thread-2"));
  const other = await ready(h, "thread-2");
  w.sendMode = "lost-after";
  assert.equal(
    (
      await other.sessions.submitGuarded(
        other.request({ action: "compact", requestId: "c" }),
      )
    ).phase,
    "ambiguous",
  );
  w.sessions.get("thread-2")!.turns.at(-1)!.compaction = true;
  assert.equal((await other.sessions.submission("c"))?.phase, "accepted");
});

test("a caller may continue after its own finished compaction, once", async (t) => {
  const w = await world(t);
  const h = await w.boot();
  const { sessions, request } = await ready(h);
  await sessions.submitGuarded(
    request({ action: "compact", requestId: "compact-1" }),
  );
  const session = w.sessions.get(THREAD)!;
  const fresh = async () => (await sessions.state(THREAD)).revision;
  const follow = async (overrides: Partial<GuardedSubmitInput> = {}) =>
    sessions.submitGuarded(
      request({
        requestId: "continue-1",
        expectedTurnId: "turn-3",
        revision: await fresh(),
        ...overrides,
      }),
    );

  // While the compaction runs, the session is busy.
  await rejectsWith(follow(), "busy");
  session.activeTurnId = null;
  session.turns[2].status = "completed";
  session.turns[2].compaction = true;
  // A compaction cannot answer a compaction.
  await rejectsWith(follow({ action: "compact" }), "conflict");
  // Another plugin cannot continue this plugin's compaction.
  await h.toggle(THREAD, true, "other.plugin");
  await h.flush();
  const other = h.service<SessionsService>("sessions", "other.plugin");
  await rejectsWith(
    other.submitGuarded(
      request({
        requestId: "other-1",
        expectedTurnId: "turn-3",
        revision: await fresh(),
      }),
    ),
    "conflict",
  );

  const intent = await follow();
  assert.equal(intent.phase, "accepted");
  assert.equal(intent.turnId, "turn-4");
  assert.deepEqual(w.sent, [{ threadId: THREAD, text: "continue" }]);
  // One intent per compaction turn, whatever the request id.
  assert.equal(
    (await follow({ requestId: "continue-2" })).requestId,
    "continue-1",
  );
  assert.equal(w.sent.length, 1);
});

test("a compaction the caller did not submit cannot be continued", async (t) => {
  const w = await world(t);
  const h = await w.boot();
  const { sessions, request } = await ready(h);
  const session = w.sessions.get(THREAD)!;
  // The user compacted the failed session by hand.
  session.turns.push({
    id: "turn-3",
    status: "completed",
    error: null,
    userText: "",
    assistantText: "",
    compaction: true,
    completedAt: 3,
  });
  const state = await sessions.state(THREAD);
  await rejectsWith(
    sessions.submitGuarded(
      request({ expectedTurnId: "turn-3", revision: state.revision }),
    ),
    "conflict",
  );
  // A failed compaction is answered as an ordinary failed turn, not as a follow-up.
  session.turns[2].status = "failed";
  const latest = await sessions.state(THREAD);
  assert.equal(
    (
      await sessions.submitGuarded(
        request({ expectedTurnId: "turn-3", revision: latest.revision }),
      )
    ).phase,
    "accepted",
  );
  assert.deepEqual(w.sent, [{ threadId: THREAD, text: "continue" }]);
});

test("abandon needs a newer revision and never reopens the failed turn", async (t) => {
  const w = await world(t);
  const h = await w.boot();
  const { sessions, request } = await ready(h);
  await rejectsWith(sessions.abandon("unknown"), "not-found");
  w.sendMode = "lost-before";
  assert.equal((await sessions.submitGuarded(request())).phase, "ambiguous");
  await rejectsWith(sessions.abandon("request-1"), "conflict");
  h.publish("session/manual-action", { threadId: THREAD, kind: "send" });
  const abandoned = await sessions.abandon("request-1");
  assert.equal(abandoned.phase, "abandoned");
  w.sendMode = "accept";
  const { revision } = await sessions.state(THREAD);
  assert.equal(
    (await sessions.submitGuarded(request({ requestId: "again", revision })))
      .phase,
    "abandoned",
  );
  assert.deepEqual(w.sent, []);

  // An intent that did land is reported as accepted instead.
  w.sessions.set("thread-2", failedSession("thread-2"));
  const other = await ready(h, "thread-2");
  w.sendMode = "lost-after";
  await other.sessions.submitGuarded(other.request({ requestId: "landed" }));
  h.publish("session/manual-action", { threadId: "thread-2", kind: "send" });
  assert.equal((await other.sessions.abandon("landed")).phase, "accepted");
});

test("intents survive a host restart and are not sent twice", async (t) => {
  const w = await world(t);
  const first = await w.boot();
  const { request } = await ready(first);
  w.sendMode = "lost-after";
  const intent = await first
    .service<SessionsService>("sessions", CALLER)
    .submitGuarded(request());
  assert.equal(intent.phase, "ambiguous");
  await first.dispose();

  w.sendMode = "accept";
  const second = await w.boot();
  const sessions = second.service<SessionsService>("sessions", CALLER);
  const state = await sessions.state(THREAD);
  // The toggle is stored on disk; the revision changed with the restart.
  assert.notEqual(state.revision, request().revision);
  const answer = await sessions.submitGuarded(
    request({ requestId: "after-restart", revision: state.revision }),
  );
  assert.equal(answer.requestId, "request-1");
  assert.equal(answer.phase, "accepted");
  assert.equal(answer.turnId, "turn-3");
  assert.equal(w.sent.length, 1);
});

test("a caller's toggle default lets guarded submissions through, unless the session is switched off", async (t) => {
  const w = await world(t);
  const h = await w.boot();
  const sessions = h.service<SessionsService>("sessions", CALLER);
  const request = (revision: string): GuardedSubmitInput => ({
    threadId: THREAD,
    action: "message",
    text: "continue",
    requestId: "request-1",
    expectedTurnId: "turn-2",
    revision,
    expiresAt: Date.now() + 60_000,
  });
  // No choice for the session: it follows the caller's default.
  await h.toggleDefault(true, CALLER);
  await h.flush();
  const accepted = await sessions.submitGuarded(
    request((await sessions.state(THREAD)).revision),
  );
  assert.equal(accepted.phase, "accepted");

  // The session's own choice (off) wins over the default.
  const w2 = await world(t);
  const h2 = await w2.boot();
  const sessions2 = h2.service<SessionsService>("sessions", CALLER);
  await h2.toggleDefault(true, CALLER);
  await h2.toggle(THREAD, false, CALLER);
  await h2.flush();
  await rejectsWith(
    sessions2.submitGuarded(request((await sessions2.state(THREAD)).revision)),
    "not-permitted",
  );
  assert.deepEqual(w2.sent, []);
});
