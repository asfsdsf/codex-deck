import test from "node:test";
import assert from "node:assert/strict";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  createUnsavedChangesRegistry,
  decideUnsavedChangesRequest,
  hasChangedValues,
} from "../../web/unsaved-changes";
import UnsavedChangesDialog from "../../web/components/unsaved-changes-dialog";
import {
  reduceEditor,
  type EditorState,
} from "../../web/hooks/use-codex-deck-config-editor";
import {
  createEmptyCodexDeckConfig,
  readCodexDeckConfigForm,
} from "../../web/codex-deck-config";

(globalThis as { React?: typeof React }).React = React;

test("leave requests proceed when clean, confirm when dirty, and wait while busy", () => {
  assert.equal(
    decideUnsavedChangesRequest({ hasUnsavedChanges: false }),
    "proceed",
  );
  assert.equal(
    decideUnsavedChangesRequest({ hasUnsavedChanges: true }),
    "confirm",
  );
  assert.equal(
    decideUnsavedChangesRequest({ hasUnsavedChanges: true, busy: true }),
    "blocked",
  );
  assert.equal(
    decideUnsavedChangesRequest({ hasUnsavedChanges: false, busy: true }),
    "blocked",
  );
});

test("the registry is dirty while any nested editor reports unsaved changes", () => {
  const registry = createUnsavedChangesRegistry();
  let notifications = 0;
  const unsubscribe = registry.subscribe(() => {
    notifications += 1;
  });

  assert.equal(registry.hasUnsavedChanges(), false);
  registry.report("provider-form", true);
  registry.report("plugin-view", true);
  assert.equal(registry.hasUnsavedChanges(), true);
  assert.equal(notifications, 2);

  // Repeating the same state does not notify again.
  registry.report("provider-form", true);
  assert.equal(notifications, 2);

  registry.report("provider-form", false);
  assert.equal(registry.hasUnsavedChanges(), true);
  registry.remove("plugin-view");
  assert.equal(registry.hasUnsavedChanges(), false);
  assert.equal(notifications, 4);

  // Removing a clean editor is a no-op.
  registry.remove("never-reported");
  assert.equal(notifications, 4);

  unsubscribe();
  registry.report("provider-form", true);
  assert.equal(notifications, 4);
  assert.equal(registry.hasUnsavedChanges(), true);
});

test("changed values compare each draft value with its saved value", () => {
  assert.equal(hasChangedValues({}, { beta: true }), false);
  assert.equal(hasChangedValues({ beta: true }, { beta: true }), false);
  assert.equal(hasChangedValues({ beta: false }, { beta: true }), true);
  assert.equal(hasChangedValues({ unknown: true }, { beta: true }), true);
  assert.equal(
    hasChangedValues(
      { label: "Local", model: "", apiKey: "" },
      { label: "Local", model: "", apiKey: "" },
    ),
    false,
  );
  assert.equal(
    hasChangedValues({ label: "Local", apiKey: "secret" }, { label: "Local" }),
    true,
  );
});

test("discarding the settings draft restores the saved file without reloading", () => {
  const file = {
    path: "/home/codex-deck/config.toml",
    content: "port = 13000\n",
    revision: "revision-1",
  };
  const request = { addHome: false, refresh: false };
  let state: EditorState = {
    file: null,
    config: createEmptyCodexDeckConfig(),
    content: "",
    request: null,
    saving: false,
    error: null,
    result: null,
    homeToFocus: null,
  };
  state = reduceEditor(state, { type: "load", request });
  state = reduceEditor(state, { type: "loaded", request, file });
  state = reduceEditor(state, {
    type: "edit-form",
    config: { ...state.config, port: "14000" },
  });
  assert.notEqual(state.content, file.content);

  state = reduceEditor(state, { type: "discard" });
  assert.equal(state.content, file.content);
  assert.deepEqual(state.config, readCodexDeckConfigForm(file));
  assert.equal(state.file, file);

  // With the draft gone, reopening fetches the saved file again.
  const reopen = { addHome: false, refresh: false };
  state = reduceEditor(state, {
    type: "load",
    request: reopen,
    preserveDraft: true,
  });
  assert.equal(state.request, reopen);
});

test("the settings draft cannot be discarded while it is being applied", () => {
  const file = {
    path: "/home/codex-deck/config.toml",
    content: "port = 13000\n",
    revision: "revision-1",
  };
  const saving: EditorState = {
    file,
    config: readCodexDeckConfigForm(file),
    content: "port = 14000\n",
    request: null,
    saving: true,
    error: null,
    result: null,
    homeToFocus: null,
  };
  assert.equal(reduceEditor(saving, { type: "discard" }), saving);
});

test("the unsaved-changes prompt offers Keep editing before Discard", () => {
  const html = renderToStaticMarkup(
    createElement(UnsavedChangesDialog, {
      onKeepEditing: () => {},
      onDiscard: () => {},
    }),
  );

  assert.match(html, /Discard unsaved changes\?/);
  assert.match(html, /border-amber-700\/60/);
  assert.match(html, /aria-labelledby="[^"]+"/);
  const keepEditing = html.indexOf(">Keep editing</button>");
  const discard = html.indexOf(">Discard</button>");
  assert.ok(keepEditing > 0 && discard > keepEditing);
});
