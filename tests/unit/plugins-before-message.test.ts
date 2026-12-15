import assert from "node:assert/strict";
import test from "node:test";
import {
  hasBeforeMessageListeners,
  planMessageSend,
} from "../../api/plugins/before-message";
import { createTestHarness } from "../../api/plugins/testing";
import type {
  MessageSendPlan,
  PluginDefinition,
} from "../../api/plugins/types";

const message = { threadId: "thread-1", text: "go on", imageCount: 1 };

function planner(
  fn: (plan: MessageSendPlan) => unknown,
  options: { order?: number } = {},
): PluginDefinition {
  return {
    apply(ctx) {
      ctx.transform(
        "session/before-message",
        fn as (plan: MessageSendPlan) => MessageSendPlan | void,
        options,
      );
    },
  };
}

test("without listeners the message is sent as it is", async (t) => {
  const h = await createTestHarness({ apply() {} });
  t.after(() => h.dispose());
  assert.equal(hasBeforeMessageListeners(h.host), false);
  assert.equal(await planMessageSend(h.host, message), null);
});

test("a listener may ask to compact first, with a reason", async (t) => {
  const seen: MessageSendPlan[] = [];
  const h = await createTestHarness(
    planner((plan) => {
      seen.push(plan);
      return { ...plan, compactFirst: true, reason: "  Long session  " };
    }),
  );
  t.after(() => h.dispose());
  assert.equal(hasBeforeMessageListeners(h.host), true);
  assert.deepEqual(await planMessageSend(h.host, message), {
    reason: "Long session",
    pluginIds: [h.pluginId],
  });
  assert.deepEqual(seen, [{ ...message, compactFirst: false, reason: null }]);
});

test("declining, throwing and malformed answers send the message normally", async (t) => {
  for (const fn of [
    () => undefined,
    () => {
      throw new Error("broken");
    },
    () => ({ compactFirst: "yes" }),
    () => "compact",
  ]) {
    const h = await createTestHarness(planner(fn));
    t.after(() => h.dispose());
    assert.equal(await planMessageSend(h.host, message), null);
  }
});

test("a later listener can withdraw an earlier one's request", async (t) => {
  const h = await createTestHarness({
    apply(ctx) {
      ctx.transform(
        "session/before-message",
        (plan) => ({ ...plan, compactFirst: true, reason: "A" }),
        { order: 1 },
      );
      ctx.transform(
        "session/before-message",
        (plan) => ({ ...plan, compactFirst: false, reason: null }),
        { order: 2 },
      );
    },
  });
  t.after(() => h.dispose());
  assert.equal(await planMessageSend(h.host, message), null);
});

test("a chain that does not answer in time sends the message normally", async (t) => {
  const h = await createTestHarness(planner(() => new Promise(() => {})));
  t.after(() => h.dispose());
  const started = Date.now();
  assert.equal(await planMessageSend(h.host, message, { timeoutMs: 50 }), null);
  assert.ok(Date.now() - started < 2_000);
});

test("long reasons are cut", async (t) => {
  const h = await createTestHarness(
    planner((plan) => ({
      ...plan,
      compactFirst: true,
      reason: "x".repeat(2_000),
    })),
  );
  t.after(() => h.dispose());
  const decision = await planMessageSend(h.host, message);
  assert.equal(decision?.reason?.length, 500);
});
