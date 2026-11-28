/**
 * Run with `node --test` after `pnpm build:server` in the Codex Deck checkout
 * (set CODEX_DECK_DIR when this folder lives outside the checkout).
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import plugin, { DEFAULT_TEXT } from "./server.mjs";

const deckDir =
  process.env.CODEX_DECK_DIR ??
  fileURLToPath(new URL("../../..", import.meta.url));
const { createTestHarness } = await import(
  pathToFileURL(join(deckDir, "plugin-sdk", "testing.mjs")).href
);

const ID = "session-context";
const EVENT = "session/before-first-message";

/** The draft Codex Deck passes to the first transform. */
const draft = (overrides = {}) => ({
  threadId: "thread-1",
  cwd: "/work",
  model: null,
  effort: null,
  mode: null,
  text: "Fix the failing test",
  originalText: "Fix the failing test",
  imageCount: 0,
  audioCount: 0,
  context: [],
  baseInstructions: null,
  ...overrides,
});

test("adds the configured context and keeps the message", async (t) => {
  const harness = await createTestHarness(plugin, {
    id: ID,
    config: { text: "Be brief." },
  });
  t.after(() => harness.dispose());

  const { value, applied } = await harness.transform(EVENT, draft());
  assert.equal(value.text, "Fix the failing test");
  assert.deepEqual(value.context, [
    "Be brief.\nThe working directory is /work.",
  ]);
  assert.equal(value.baseInstructions, null);
  assert.deepEqual(applied, [ID]);
});

test("uses the default text without a configuration", async (t) => {
  const harness = await createTestHarness(plugin, { id: ID });
  t.after(() => harness.dispose());
  const { value } = await harness.transform(EVENT, draft({ cwd: null }));
  assert.deepEqual(value.context, [DEFAULT_TEXT]);
});

test("an invalid configuration fails the plugin", async (t) => {
  const harness = await createTestHarness(plugin, {
    id: ID,
    config: { text: " " },
    // One attempt, so the state stays "failed" instead of retrying.
    timing: { maxAttempts: 1 },
  });
  t.after(() => harness.dispose());
  assert.equal(await harness.state(), "failed");
  assert.ok(
    harness
      .logs()
      .some(
        (entry) =>
          entry.level === "error" && entry.message.includes("config.text"),
      ),
  );
  // Nothing is registered, so the first message passes through unchanged.
  const { applied } = await harness.transform(EVENT, draft());
  assert.deepEqual(applied, []);
});
