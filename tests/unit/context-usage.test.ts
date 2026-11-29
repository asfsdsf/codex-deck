import assert from "node:assert/strict";
import test from "node:test";
import {
  formatTokenCount,
  summarizeContextUsage,
} from "../../web/context-usage";

test("context usage reads the used share from Codex's percent left", () => {
  assert.deepEqual(
    summarizeContextUsage({ contextLeftPercent: 91, usedTokens: 20000 }),
    {
      usedPercent: 9,
      leftPercent: 91,
      label: "9%",
      description: "9% of context used",
    },
  );
  assert.equal(
    summarizeContextUsage({ contextLeftPercent: 120.4, usedTokens: null })
      .usedPercent,
    0,
  );
  assert.equal(
    summarizeContextUsage({ contextLeftPercent: -3, usedTokens: null })
      .usedPercent,
    100,
  );
});

test("context usage falls back to a token count without a window", () => {
  assert.deepEqual(
    summarizeContextUsage({ contextLeftPercent: null, usedTokens: 45678 }),
    {
      usedPercent: null,
      leftPercent: null,
      label: "45.7K",
      description: "45.7K tokens in context",
    },
  );
});

test("context usage starts empty before any token count", () => {
  const summary = summarizeContextUsage({
    contextLeftPercent: null,
    usedTokens: null,
  });
  assert.equal(summary.usedPercent, 0);
  assert.equal(summary.label, "0%");
  assert.equal(formatTokenCount(-5), "0");
  assert.equal(formatTokenCount(258400), "258.4K");
});
