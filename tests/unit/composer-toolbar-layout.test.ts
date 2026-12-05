import assert from "node:assert/strict";
import test from "node:test";
import { resolveComposerToolbarLayout } from "../../web/composer-toolbar-layout";

test("a wide composer keeps every control in its row", () => {
  assert.deepEqual(
    resolveComposerToolbarLayout(
      { availableWidth: 600, fullRowWidth: 450, compactRowWidth: 180 },
      { actionsCompact: false },
    ),
    { toolbarCompact: false, actionsCompact: false },
  );
});

test("a medium composer hides model and effort but keeps the corner buttons", () => {
  assert.deepEqual(
    resolveComposerToolbarLayout(
      { availableWidth: 300, fullRowWidth: 450, compactRowWidth: 180 },
      { actionsCompact: false },
    ),
    { toolbarCompact: true, actionsCompact: false },
  );
});

test("a phone-width composer also moves the corner buttons behind the toggle", () => {
  assert.deepEqual(
    resolveComposerToolbarLayout(
      { availableWidth: 150, fullRowWidth: 450, compactRowWidth: 180 },
      { actionsCompact: false },
    ),
    { toolbarCompact: true, actionsCompact: true },
  );
});

test("moved corner buttons come back only with a little spare room", () => {
  const measurements = {
    availableWidth: 181,
    fullRowWidth: 450,
    compactRowWidth: 180,
  };
  assert.equal(
    resolveComposerToolbarLayout(measurements, { actionsCompact: false })
      .actionsCompact,
    false,
  );
  assert.equal(
    resolveComposerToolbarLayout(measurements, { actionsCompact: true })
      .actionsCompact,
    true,
  );
  assert.equal(
    resolveComposerToolbarLayout(
      { ...measurements, availableWidth: 183 },
      { actionsCompact: true },
    ).actionsCompact,
    false,
  );
});

test("leaving the compact toolbar always brings the corner buttons back", () => {
  assert.deepEqual(
    resolveComposerToolbarLayout(
      { availableWidth: 600, fullRowWidth: 450, compactRowWidth: 180 },
      { actionsCompact: true },
    ),
    { toolbarCompact: false, actionsCompact: false },
  );
});
