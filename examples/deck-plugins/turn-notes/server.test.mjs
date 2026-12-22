/**
 * The plugin inside a real Codex Deck plugin host (the SDK test kit), next to
 * a fake `sessions` service. Build the test kit once in the Codex Deck
 * checkout (`pnpm build:server`), then run
 *   CODEX_DECK_DIR=/path/to/codex-deck node --test server.test.mjs
 * Inside the checkout, CODEX_DECK_DIR defaults to the checkout itself.
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import plugin, { ID } from "./server.mjs";

const deckDir =
  process.env.CODEX_DECK_DIR ??
  fileURLToPath(new URL("../../..", import.meta.url));
const { createTestHarness } = await import(
  pathToFileURL(join(deckDir, "plugin-sdk", "testing.mjs")).href
);

/** A fake `sessions` service whose sessions all have these turns. */
function fakeSessions(turnIds = ["t1", "t2", "t3"]) {
  const turns = turnIds.map((id) => ({
    id,
    status: "completed",
    error: null,
    userText: `Question ${id}`,
    assistantText: `Answer ${id}.`,
    compaction: false,
    completedAt: 1,
  }));
  return {
    async state(thread) {
      const threadId = typeof thread === "string" ? thread : thread.threadId;
      return {
        threadId,
        cwd: "/work",
        codexHome: null,
        interactive: true,
        activeTurnId: null,
        pendingInteraction: false,
        queuedMessages: false,
        revision: "r1",
        manualActionAt: 0,
        turns,
      };
    },
  };
}

const ended = (threadId, turnId) => ({ threadId, turnId, at: 1, error: null });

/** The plugin runs as "turn-notes" so it may provide the "turn-notes" service. */
const start = (options = {}) =>
  createTestHarness(plugin, {
    id: ID,
    services: { sessions: fakeSessions() },
    ...options,
  });

test("records ended turns only in sessions whose toggle is on", async (t) => {
  const harness = await start();
  t.after(() => harness.dispose());
  assert.equal(await harness.state(), "active");

  await harness.toggle("on", true);
  harness.publish("turn/completed", ended("off", "t1"));
  harness.publish("turn/completed", ended("on", "t1"));
  await harness.flush();

  assert.deepEqual(
    await harness.callExposed(ID, "list", { threadId: "off" }),
    [],
  );
  const notes = await harness.callExposed(ID, "list", { threadId: "on" });
  assert.deepEqual(
    notes.map(({ turnId, status, text }) => ({ turnId, status, text })),
    [{ turnId: "t1", status: "completed", text: "Answer t1." }],
  );
  assert.deepEqual(harness.pushes(), [
    { pluginId: ID, topic: "notes", payload: { threadId: "on" } },
  ]);
  assert.equal((await harness.statuses()).on.phase, "Noted");
  assert.ok(harness.events.some((event) => event.name === `${ID}/noted`));
});

test("keeps at most the configured number of notes", async (t) => {
  const harness = await start();
  t.after(() => harness.dispose());
  await assert.rejects(harness.callExposed(ID, "saveSettings", { limit: 0 }), {
    code: "invalid-input",
  });
  assert.deepEqual(
    await harness.callExposed(ID, "saveSettings", { limit: 2 }),
    { limit: 2, summaryHomeId: null },
  );

  await harness.toggle("s", true);
  for (const turnId of ["t1", "t2", "t3"])
    harness.publish("turn/completed", ended("s", turnId));
  await harness.flush();

  const notes = await harness.callExposed(ID, "list", { threadId: "s" });
  assert.deepEqual(
    notes.map((note) => note.turnId),
    ["t2", "t3"],
  );
});

test("the tip action clears the session's notes", async (t) => {
  const harness = await start();
  t.after(() => harness.dispose());
  await harness.toggle("s", true);
  harness.publish("turn/failed", {
    ...ended("s", "t1"),
    error: { message: "stream disconnected", additionalDetails: null },
  });
  await harness.flush();
  assert.equal((await harness.statuses()).s.phase, "Turn failed");

  harness.publish(
    "ui/status-action",
    { threadId: "s", actionId: "clear" },
    { to: ID },
  );
  await harness.flush();
  assert.deepEqual(
    await harness.callExposed(ID, "list", { threadId: "s" }),
    [],
  );
  assert.equal((await harness.statuses()).s, undefined);
});

test("summaries require both opt-ins, use the selected home and fall back to excerpts", async (t) => {
  const requests = [];
  const ai = {
    homes: async () => [{ id: "agent:work", available: true }],
    async complete(input, { signal }) {
      assert.equal(signal.aborted, false);
      requests.push(input);
      if (input.requestId === "t3") throw new Error("Offline");
      return { text: "A short note." };
    },
  };
  const h = await start({ services: { sessions: fakeSessions(), ai } });
  t.after(() => h.dispose());
  const save = (params) => h.callExposed(ID, "saveSettings", params);
  const record = async (threadId, turnId) => {
    h.publish("turn/completed", ended(threadId, turnId));
    await h.flush();
  };
  await h.toggle("s", true);
  await record("s", "t1");
  await assert.rejects(save({ limit: 5, summaryHomeId: "missing" }), {
    code: "invalid-input",
  });
  await save({ limit: 5, summaryHomeId: "agent:work" });
  await save({ limit: 4 });
  await record("another", "t1");
  assert.equal(requests.length, 0);
  await record("s", "t2");
  await record("s", "t3");
  assert.deepEqual(
    requests.map(({ key, homeId, requestId }) => [key, homeId, requestId]),
    [
      ["summary/s", "agent:work", "t2"],
      ["summary/s", "agent:work", "t3"],
    ],
  );
  assert.equal(requests[0].text, JSON.stringify("Answer t2."));
  const notes = await h.callExposed(ID, "list", { threadId: "s" });
  assert.deepEqual(
    notes.map((note) => note.text),
    ["Answer t1.", "A short note.", "Answer t3."],
  );
  await save({ limit: 4, summaryHomeId: null });
  await record("s", "t3");
  assert.equal(requests.length, 2);
});

test("a process without the runner lease serves notes but records none", async (t) => {
  const harness = await start({ runner: false });
  t.after(() => harness.dispose());
  assert.equal(await harness.state(), "active");

  await harness.toggle("s", true);
  harness.publish("turn/completed", ended("s", "t1"));
  await harness.flush();
  assert.deepEqual(
    await harness.callExposed(ID, "list", { threadId: "s" }),
    [],
  );
});
