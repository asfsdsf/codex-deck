import assert from "node:assert/strict";
import test from "node:test";
import { createPluginIngest } from "../../api/plugins/ingest";
import { createTestHarness, type TestHarness } from "../../api/plugins/testing";
import type { PluginEvent } from "../../api/plugins/types";
import type { CodexAppServerEvent } from "../../api/storage/runtime";

async function harness(t: test.TestContext) {
  const h = await createTestHarness({ apply() {} });
  t.after(() => h.dispose());
  const ingest = createPluginIngest(h.host, { now: () => 1234 });
  const mark = h.events.length;
  const since = () =>
    h.events
      .slice(mark)
      .filter((event) => !event.name.startsWith("plugin/"))
      .map(({ name, payload, threadId, client }) => ({
        name,
        payload,
        threadId,
        client,
      }));
  return { h, ingest, since };
}

const status = (
  fields: Partial<Extract<CodexAppServerEvent, { type: "thread_status" }>>,
): CodexAppServerEvent => ({
  type: "thread_status",
  threadId: "thread-1",
  status: "active",
  turnId: null,
  ...fields,
});

test("turn starts and ends are published once per (thread, turn)", async (t) => {
  const { ingest, since } = await harness(t);
  // sendMessage and the turn/started notification both report the start.
  ingest.appServerEvent(status({ turnId: "turn-1" }));
  ingest.appServerEvent(status({ turnId: "turn-1" }));
  ingest.appServerEvent(
    status({
      status: "idle",
      turnId: "turn-1",
      terminalStatus: "completed",
      timestamp: 99,
    }),
  );
  // A repeated completion and a rollout-sourced end are duplicates.
  ingest.appServerEvent(
    status({ status: "idle", turnId: "turn-1", terminalStatus: "completed" }),
  );
  assert.equal(
    ingest.turnEnded({
      threadId: "thread-1",
      turnId: "turn-1",
      status: "failed",
      error: null,
    }),
    false,
  );
  // A late start report after the end is ignored.
  ingest.appServerEvent(status({ turnId: "turn-1" }));

  assert.deepEqual(since(), [
    {
      name: "turn/started",
      payload: { threadId: "thread-1", turnId: "turn-1" },
      threadId: "thread-1",
      client: false,
    },
    {
      name: "thread/status-changed",
      payload: { threadId: "thread-1", status: "active" },
      threadId: "thread-1",
      client: false,
    },
    {
      name: "turn/completed",
      payload: { threadId: "thread-1", turnId: "turn-1", at: 99, error: null },
      threadId: "thread-1",
      client: false,
    },
    {
      name: "thread/status-changed",
      payload: { threadId: "thread-1", status: "idle" },
      threadId: "thread-1",
      client: false,
    },
    {
      name: "thread/status-changed",
      payload: { threadId: "thread-1", status: "active" },
      threadId: "thread-1",
      client: false,
    },
  ]);
});

test("failed and interrupted turns carry their error; rollout ends are accepted once", async (t) => {
  const { ingest, since } = await harness(t);
  ingest.appServerEvent(
    status({
      threadId: "thread-2",
      status: "idle",
      turnId: "turn-a",
      terminalStatus: "failed",
      error: { message: "Rate limited", additionalDetails: "429" },
    }),
  );
  ingest.appServerEvent(
    status({
      threadId: "thread-2",
      status: "idle",
      turnId: "turn-b",
      terminalStatus: "interrupted",
    }),
  );
  ingest.appServerEvent(
    status({
      threadId: "thread-2",
      status: "idle",
      turnId: "turn-c",
      terminalStatus: "inProgress",
    }),
  );
  assert.equal(
    ingest.turnEnded({
      threadId: "thread-2",
      turnId: "turn-d",
      status: "completed",
      error: null,
    }),
    true,
  );
  const ends = since().filter((event) => event.name.startsWith("turn/"));
  assert.deepEqual(ends, [
    {
      name: "turn/failed",
      payload: {
        threadId: "thread-2",
        turnId: "turn-a",
        at: 1234,
        error: { message: "Rate limited", additionalDetails: "429" },
      },
      threadId: "thread-2",
      client: false,
    },
    {
      name: "turn/interrupted",
      payload: {
        threadId: "thread-2",
        turnId: "turn-b",
        at: 1234,
        error: null,
      },
      threadId: "thread-2",
      client: false,
    },
    {
      name: "turn/completed",
      payload: {
        threadId: "thread-2",
        turnId: "turn-d",
        at: 1234,
        error: null,
      },
      threadId: "thread-2",
      client: false,
    },
  ]);
});

test("interaction, queue, item, error and subagent events map to the catalog", async (t) => {
  const { ingest, since } = await harness(t);
  const events: CodexAppServerEvent[] = [
    {
      type: "approval_requests_changed",
      threadId: "t",
      requestId: "r1",
      pending: true,
    },
    {
      type: "user_input_requests_changed",
      threadId: "t",
      requestId: "r2",
      pending: false,
    },
    {
      type: "elicitation_requests_changed",
      threadId: "t",
      requestId: "r3",
      pending: true,
    },
    {
      type: "native_state_changed",
      scope: "queue",
      threadId: "t",
      revision: "1",
    },
    {
      type: "native_state_changed",
      scope: "usage",
      threadId: "t",
      revision: "2",
    },
    {
      type: "native_state_changed",
      scope: "queue",
      threadId: null,
      revision: "3",
    },
    {
      type: "item_completed",
      threadId: "t",
      turnId: "turn",
      itemId: "item",
      item: { type: "agentMessage", text: "hi" },
    },
    {
      type: "item_started",
      threadId: "t",
      turnId: "turn",
      itemId: "item",
      item: {},
    },
    {
      type: "error",
      threadId: "t",
      turnId: "turn",
      willRetry: true,
      error: { message: "Reconnecting", additionalDetails: null },
    },
    {
      type: "subagent_activity",
      threadId: "t",
      turnId: null,
      itemId: "i",
      agentThreadId: "child",
      agentPath: "/a",
      kind: "started",
    },
    {
      type: "assistant_delta",
      threadId: "t",
      turnId: "turn",
      itemId: "item",
      delta: "x",
    },
  ];
  for (const event of events) ingest.appServerEvent(event);
  assert.deepEqual(
    since().map(({ name, payload }) => ({ name, payload })),
    [
      {
        name: "thread/interactions-changed",
        payload: { threadId: "t", kind: "approval", pending: true },
      },
      {
        name: "thread/interactions-changed",
        payload: { threadId: "t", kind: "user-input", pending: false },
      },
      {
        name: "thread/interactions-changed",
        payload: { threadId: "t", kind: "elicitation", pending: true },
      },
      { name: "thread/queue-changed", payload: { threadId: "t" } },
      {
        name: "item/completed",
        payload: {
          threadId: "t",
          turnId: "turn",
          itemId: "item",
          item: { type: "agentMessage", text: "hi" },
        },
      },
      {
        name: "turn/error",
        payload: {
          threadId: "t",
          turnId: "turn",
          willRetry: true,
          message: "Reconnecting",
        },
      },
      {
        name: "subagent/activity",
        payload: { threadId: "t", agentThreadId: "child", kind: "started" },
      },
    ],
  );
  assert.ok(since().every((event) => event.client === false));
});

test("session changes, manual actions and thread replacement", async (t) => {
  const { ingest, since } = await harness(t);
  ingest.sessionsChanged({ added: ["a"], updated: ["b", "c", "b"] });
  ingest.sessionsChanged({});
  ingest.sessionsListed([{ id: "a" }, { id: "b", title: "B" }]);
  ingest.sessionsListed([{ id: "a" }, { id: "b", title: "B2" }, { id: "d" }]);
  ingest.manualAction("a", "interrupt");
  ingest.threadReplaced("new-thread", "empty-thread");
  ingest.threadReplaced("same", "same");
  assert.deepEqual(since(), [
    {
      name: "session/added",
      payload: { threadIds: ["a"] },
      threadId: "a",
      client: false,
    },
    {
      name: "session/updated",
      payload: { threadIds: ["b", "c"] },
      threadId: null,
      client: false,
    },
    {
      name: "session/added",
      payload: { threadIds: ["d"] },
      threadId: "d",
      client: false,
    },
    {
      name: "session/updated",
      payload: { threadIds: ["b"] },
      threadId: "b",
      client: false,
    },
    {
      name: "session/manual-action",
      payload: { threadId: "a", kind: "interrupt" },
      threadId: "a",
      client: false,
    },
    {
      name: "thread/replaced",
      payload: { threadId: "new-thread", replacedThreadId: "empty-thread" },
      threadId: "empty-thread",
      client: false,
    },
  ]);
  ingest.sessionsListed([{ id: "a" }]);
  assert.deepEqual(since().at(-1), {
    name: "session/removed",
    payload: { threadIds: ["b", "d"] },
    threadId: null,
    client: false,
  });
});

test("plugins receive ingested turn events filtered by thread", async (t) => {
  const received: string[] = [];
  let h: TestHarness | null = null;
  h = await createTestHarness({
    apply(ctx) {
      ctx.on(
        "turn/*",
        (_payload, meta) => {
          received.push(meta.name);
        },
        { threadId: "mine" },
      );
    },
  });
  t.after(() => h!.dispose());
  const ingest = createPluginIngest(() => h!.host);
  ingest.appServerEvent(status({ threadId: "other", turnId: "x" }));
  ingest.appServerEvent(status({ threadId: "mine", turnId: "y" }));
  ingest.appServerEvent(
    status({
      threadId: "mine",
      status: "idle",
      turnId: "y",
      terminalStatus: "failed",
    }),
  );
  await h.flush();
  assert.deepEqual(received, ["turn/started", "turn/failed"]);
  const events: PluginEvent[] = h.events.filter((event) =>
    event.name.startsWith("turn/"),
  );
  assert.equal(events.length, 3);
});
