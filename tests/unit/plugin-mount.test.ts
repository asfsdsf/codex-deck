import assert from "node:assert/strict";
import test from "node:test";
import { shallowEqualProps } from "../../web/plugin-host/mount";

test("shallowEqualProps treats fresh objects with identical entries as equal", () => {
  const context = { theme: "dark", visible: true };
  const close = () => {};
  const setDirty = () => {};

  assert.equal(
    shallowEqualProps(
      { context, active: true, close, setDirty },
      { context, active: true, close, setDirty },
    ),
    true,
  );
  assert.equal(
    shallowEqualProps({ value: Number.NaN }, { value: Number.NaN }),
    true,
  );
});

test("shallowEqualProps detects changed values, key differences, and primitives", () => {
  const contextA = { theme: "dark", visible: true };
  const contextB = { theme: "light", visible: true };
  const close = () => {};

  assert.equal(
    shallowEqualProps(
      { context: contextA, active: true, close },
      { context: contextB, active: true, close },
    ),
    false,
  );
  assert.equal(
    shallowEqualProps(
      { context: contextA, active: true, close },
      { context: contextA, active: false, close },
    ),
    false,
  );
  assert.equal(
    shallowEqualProps(
      { context: contextA, active: true },
      { context: contextA, active: true, args: "settings" },
    ),
    false,
  );
  assert.equal(shallowEqualProps(null, {}), false);
  assert.equal(shallowEqualProps(null, null), true);
});
