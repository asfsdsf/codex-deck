import test from "node:test";
import assert from "node:assert/strict";
import client from "./client.mjs";

// Exercise the shell integration without a browser. No send action is provided.
function shell() {
  const context = {
    origin: "main",
    homeKind: "codex",
    threadId: "old",
    cwd: "/project",
  };
  const defaults = { model: "vendor/one", effort: "medium" };
  let push, composer, create, command, pane;
  const calls = [];
  const ctx = {
    signal: new AbortController().signal,
    context: { get: () => context },
    app: {
      state: {
        get: () => ({
          ...context,
          centerView: "session",
          selectedSessionId: context.threadId,
          sessions: [{ id: "old" }],
        }),
      },
      register({ actions }) {
        create = actions({
          async createSession(input) {
            calls.push(input);
            return true;
          },
        }).createSession;
      },
    },
    events: {
      onPush(topic, fn) {
        assert.equal(topic, "changed");
        push = fn;
      },
    },
    server: {
      async call(method, { origin, cwd }) {
        assert.equal(method, "prepareSession");
        assert.equal(origin, "main");
        assert.equal(cwd, "/project");
        return defaults;
      },
    },
    components: {
      register(name, { component }) {
        assert.equal(name, "conversation.composer-card");
        composer = component;
      },
    },
    panes: {
      register(side, entry) {
        assert.equal(side, "right");
        pane = entry;
      },
    },
    commands: {
      register(entry) {
        command = entry;
      },
    },
    navigate: {
      pane(side, id) {
        assert.equal(side, "right");
        assert.equal(id, pane.id);
        calls.push(id);
      },
    },
  };
  client.apply(ctx);
  const props = {
    context,
    sessionId: "old",
    selectedModelId: "",
    selectedEffort: "",
    renderNext: () => () => {},
    onModel(value) {
      props.selectedModelId = value;
    },
    onEffort(value) {
      props.selectedEffort = value;
    },
  };
  const { update } = composer.mount({}, props);
  function display(id) {
    context.threadId = id;
    props.context = { ...context };
    props.sessionId = id;
    update({ ...props });
  }
  return {
    calls,
    command,
    create,
    display,
    props,
    defaults,
    changed: () => push({ origin: "main", defaultsChanged: true }),
  };
}

test("/magpie opens the pane and ordinary creation passes through before a home change", async () => {
  const { command, create, calls } = shell();
  assert.equal(command.id, "magpie");
  command.run();
  await create({ cwd: "/project" });
  assert.deepEqual(calls, ["magpie", { cwd: "/project" }]);
});

test("the new thread and its composer agree without changing the previous session", async () => {
  const { changed, create, calls, display, props, defaults } = shell();
  changed();
  await create({ cwd: "/project" });
  assert.deepEqual(calls, [{ cwd: "/project", ...defaults }]);
  assert.equal(props.selectedModelId, "");
  display("new");
  assert.equal(props.selectedModelId, defaults.model);
  assert.equal(props.selectedEffort, defaults.effort);
  display("old");
  assert.equal(props.selectedModelId, "");
  assert.equal(props.selectedEffort, "");
  display("new");
  assert.equal(props.selectedModelId, defaults.model);
  props.onModel("manual");
  display("new");
  display("old");
  display("new");
  assert.equal(props.selectedModelId, "manual");
});

test("an explicit choice or unselected creation keeps Deck's own behavior", async () => {
  const { changed, create, calls, display, props } = shell();
  changed();
  await create({ model: "explicit" });
  await create({ select: false });
  props.onModel("manual");
  display("old");
  await create({ cwd: "/project" });
  assert.deepEqual(calls, [
    { model: "explicit" },
    { select: false },
    { cwd: "/project" },
  ]);
});

test("a new draft takes the updated default and retains it through thread creation", async () => {
  const { changed, create, display, props, defaults, calls } = shell();
  changed();
  await create({ draft: true, cwd: "/project" });
  assert.deepEqual(calls, [{ draft: true, cwd: "/project", ...defaults }]);
  display(null);
  assert.equal(props.selectedModelId, defaults.model);
  assert.equal(props.selectedEffort, defaults.effort);
  display("created-on-send");
  assert.equal(props.selectedModelId, defaults.model);
  display("old");
  assert.equal(props.selectedModelId, "");
  display("created-on-send");
  assert.equal(props.selectedModelId, defaults.model);
});

test("leaving a draft does not apply its choice to a previous session", async () => {
  const { changed, create, display, props } = shell();
  changed();
  await create({ draft: true, cwd: "/project" });
  display(null);
  display("old");
  assert.equal(props.selectedModelId, "");
  assert.equal(props.selectedEffort, "");
});
