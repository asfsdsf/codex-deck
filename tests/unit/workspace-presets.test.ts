import assert from "node:assert/strict";
import test from "node:test";
import { readPresets } from "../../builtin-plugins/workspaces/workspaces";

test("presets ignore malformed storage and discard unavailable list filters", () => {
  const valid = {
    name: "Review",
    view: "session",
    left: 300,
    right: 500,
    composer: 70,
    leftHidden: false,
    rightHidden: true,
    project: null,
    item: "thread",
    tool: "files",
    secondary: null,
    fraction: 0.9,
    list: { show: "draft", density: "comfortable" },
  };
  const result = readPresets([null, { ...valid, left: "large" }, valid]);
  assert.equal(result.length, 1);
  assert.equal(result[0].list.density, "comfortable");
  assert.equal(result[0].list.show, "all");
  assert.equal(result[0].fraction, 0.8);
});
