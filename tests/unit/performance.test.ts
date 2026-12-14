import assert from "node:assert/strict";
import test from "node:test";
import { PerformanceSamples } from "../../builtin-plugins/diagnostics/performance";

test("performance samples are bounded, pause cleanly, and report percentiles without identifiers", () => {
  const samples = new PerformanceSamples();
  for (let ms = 1; ms <= 130; ms++) samples.add("render", ms);
  samples.failure();
  samples.paused = true;
  samples.add("render", 999);
  samples.failure();
  assert.deepEqual(samples.snapshot(), {
    metrics: [
      { metric: "render", count: 120, latest: 130, median: 70, p95: 124 },
    ],
    errors: 1,
    paused: true,
  });
  samples.reset();
  assert.deepEqual(samples.snapshot(), {
    metrics: [],
    errors: 0,
    paused: true,
  });
});
