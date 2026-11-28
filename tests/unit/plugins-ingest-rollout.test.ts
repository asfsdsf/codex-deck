import assert from "node:assert/strict";
import { appendFile, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createPluginIngest,
  createRolloutTurnEnds,
  rolloutTurnEnd,
} from "../../api/plugins/ingest";
import { createTestHarness } from "../../api/plugins/testing";

const THREAD = "thread-1";

async function world(t: test.TestContext, options: { maxBytes?: number } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "plugins-ingest-rollout-"));
  const h = await createTestHarness({ apply() {} });
  t.after(async () => {
    await h.dispose();
    await rm(directory, { recursive: true, force: true });
  });
  const ingest = createPluginIngest(h.host, { now: () => 1234 });
  const tails = createRolloutTurnEnds(ingest, options);
  const mark = h.events.length;
  const ends = () =>
    h.events
      .slice(mark)
      .filter((event) => event.name.startsWith("turn/"))
      .map(({ name, payload, threadId, client }) => ({
        name,
        payload,
        threadId,
        client,
      }));
  return {
    h,
    ingest,
    tails,
    ends,
    path: join(directory, `rollout-2026-11-28T10-00-00-${THREAD}.jsonl`),
  };
}

const line = (record: object) => `${JSON.stringify(record)}\n`;

const complete = (turnId: string, extra: object = {}) =>
  line({
    timestamp: "2026-11-28T10:00:05.000Z",
    type: "event_msg",
    payload: {
      type: "task_complete",
      turn_id: turnId,
      last_agent_message: "done",
      completed_at: 1_795_000_000,
      ...extra,
    },
  });

const aborted = (turnId: string) =>
  line({
    timestamp: "2026-11-28T10:00:06.500Z",
    type: "event_msg",
    payload: { type: "turn_aborted", turn_id: turnId, reason: "interrupted" },
  });

const message = (text: string) =>
  line({
    type: "response_item",
    payload: { type: "message", role: "assistant", content: [{ text }] },
  });

test("first sight records the end of the rollout without replaying it", async (t) => {
  const w = await world(t);
  await writeFile(w.path, message("hi") + complete("turn-1"));
  assert.equal(await w.tails.changed(THREAD, w.path), 0);
  assert.deepEqual(w.ends(), []);

  await appendFile(w.path, message("more") + complete("turn-2"));
  assert.equal(await w.tails.changed(THREAD, w.path), 1);
  assert.deepEqual(w.ends(), [
    {
      name: "turn/completed",
      payload: {
        threadId: THREAD,
        turnId: "turn-2",
        at: 1_795_000_000_000,
        error: null,
      },
      threadId: THREAD,
      client: false,
    },
  ]);
  // Nothing new: nothing published, nothing read twice.
  assert.equal(await w.tails.changed(THREAD, w.path), 0);
  assert.equal(w.ends().length, 1);
});

test("failed and interrupted turns map to turn/failed and turn/interrupted", async (t) => {
  const w = await world(t);
  await writeFile(w.path, message("start"));
  await w.tails.changed(THREAD, w.path);
  await appendFile(
    w.path,
    complete("turn-1", {
      error: {
        message: "You've hit your usage limit.",
        codex_error_info: "usage_limit_exceeded",
      },
    }) + aborted("turn-2"),
  );
  assert.equal(await w.tails.changed(THREAD, w.path), 2);
  assert.deepEqual(
    w.ends().map(({ name, payload }) => ({ name, payload })),
    [
      {
        name: "turn/failed",
        payload: {
          threadId: THREAD,
          turnId: "turn-1",
          at: 1_795_000_000_000,
          error: {
            message: "You've hit your usage limit.",
            additionalDetails: null,
          },
        },
      },
      {
        name: "turn/interrupted",
        payload: {
          threadId: THREAD,
          turnId: "turn-2",
          at: Date.parse("2026-11-28T10:00:06.500Z"),
          error: null,
        },
      },
    ],
  );
});

test("rollout ends and app-server ends of one turn are published once", async (t) => {
  const w = await world(t);
  await writeFile(w.path, message("start"));
  await w.tails.changed(THREAD, w.path);

  // The app-server reported the end first (a turn this daemon ran).
  w.ingest.appServerEvent({
    type: "thread_status",
    threadId: THREAD,
    status: "idle",
    turnId: "turn-1",
    terminalStatus: "completed",
    timestamp: 99,
  });
  await appendFile(w.path, complete("turn-1"));
  assert.equal(await w.tails.changed(THREAD, w.path), 0);

  // The rollout reported the end first (a turn run in a terminal).
  await appendFile(w.path, complete("turn-2"));
  assert.equal(await w.tails.changed(THREAD, w.path), 1);
  w.ingest.appServerEvent({
    type: "thread_status",
    threadId: THREAD,
    status: "idle",
    turnId: "turn-2",
    terminalStatus: "completed",
  });

  assert.deepEqual(
    w
      .ends()
      .map(({ name, payload }) => [
        name,
        (payload as { turnId: string }).turnId,
        (payload as { at: number }).at,
      ]),
    [
      ["turn/completed", "turn-1", 99],
      ["turn/completed", "turn-2", 1_795_000_000_000],
    ],
  );
});

test("partial lines wait for their newline; queued changes read once", async (t) => {
  const w = await world(t);
  await writeFile(w.path, message("start"));
  await w.tails.changed(THREAD, w.path);
  const end = complete("turn-1");
  await appendFile(w.path, end.slice(0, 30));
  assert.equal(await w.tails.changed(THREAD, w.path), 0);
  await appendFile(w.path, end.slice(30));
  // Two watcher events for the same append publish once.
  const counts = await Promise.all([
    w.tails.changed(THREAD, w.path),
    w.tails.changed(THREAD, w.path),
  ]);
  assert.deepEqual(counts, [1, 0]);
  assert.equal(w.ends().length, 1);
});

test("replaced files restart at their end; large appends keep their end", async (t) => {
  const w = await world(t, { maxBytes: 4096 });
  await writeFile(w.path, message("start"));
  await w.tails.changed(THREAD, w.path);

  // A rewrite (new inode) is a first sight again: no backfill.
  await writeFile(`${w.path}.tmp`, message("start") + complete("old-turn"));
  await rename(`${w.path}.tmp`, w.path);
  assert.equal(await w.tails.changed(THREAD, w.path), 0);

  // More than maxBytes appended: only the end is read, its turn end counts.
  await appendFile(
    w.path,
    complete("skipped") + message("x".repeat(8192)) + complete("kept"),
  );
  assert.equal(await w.tails.changed(THREAD, w.path), 1);
  assert.deepEqual(
    w.ends().map(({ payload }) => (payload as { turnId: string }).turnId),
    ["kept"],
  );

  // Compressed rollouts are never tailed; removed files are forgotten.
  assert.equal(await w.tails.changed(THREAD, `${w.path}.zst`), 0);
  w.tails.forget(w.path);
  await appendFile(w.path, complete("after-forget"));
  assert.equal(await w.tails.changed(THREAD, w.path), 0);
  await rm(w.path);
  assert.equal(await w.tails.changed(THREAD, w.path), 0);
});

test("rolloutTurnEnd reads only turn-ending event messages", () => {
  assert.equal(
    rolloutTurnEnd(THREAD, { type: "event_msg", payload: { type: "x" } }),
    null,
  );
  assert.equal(
    rolloutTurnEnd(THREAD, {
      type: "response_item",
      payload: { type: "task_complete", turn_id: "t" },
    }),
    null,
  );
  assert.equal(
    rolloutTurnEnd(THREAD, {
      type: "event_msg",
      payload: { type: "task_complete" },
    }),
    null,
  );
  assert.deepEqual(
    rolloutTurnEnd(THREAD, {
      type: "event_msg",
      payload: {
        type: "task_complete",
        turn_id: "t",
        error: { message: "", additional_details: "retry later" },
      },
    }),
    {
      threadId: THREAD,
      turnId: "t",
      status: "failed",
      error: {
        message: "Codex reported an error.",
        additionalDetails: "retry later",
      },
    },
  );
});
