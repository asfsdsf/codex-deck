import assert from "node:assert/strict";
import test from "node:test";
import { derived, ValueStore } from "../../web/plugin-host/store";
import {
  createPluginState,
  pluginStatePrefix,
  type StateEventSource,
  type StateStorage,
} from "../../web/plugin-host/state";

test("derived snapshots update when any input changes and preserve prior values", () => {
  const first = new ValueStore(1);
  const second = new ValueStore("before");
  const last = new ValueStore(false);
  const view = derived([first, second, last], (a, b, c) => [a, b, c]);
  const initial = view.getSnapshot();
  assert.equal(view.getSnapshot(), initial);
  last.set(true);
  assert.deepEqual(view.getSnapshot(), [1, "before", true]);
  second.set("after");
  last.set(false);
  assert.deepEqual(view.getSnapshot(), [1, "after", false]);
  first.set(2);
  assert.deepEqual(view.getSnapshot(), [2, "after", false]);
  assert.deepEqual(initial, [1, "before", false]);
});

function memoryStorage(): StateStorage & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
  };
}

function fakeStorageEvents() {
  const listeners = new Set<(event: { key: string | null }) => void>();
  const source: StateEventSource = {
    addEventListener: (_type, listener) => void listeners.add(listener),
    removeEventListener: (_type, listener) => void listeners.delete(listener),
  };
  return {
    source,
    listeners,
    emit(key: string | null) {
      for (const listener of [...listeners]) listener({ key });
    },
  };
}

test("state is scoped per Codex home and plugin and round-trips JSON", () => {
  const storage = memoryStorage();
  const main = createPluginState({
    homeId: "main",
    pluginId: "acme.demo",
    storage,
    events: null,
  });
  const work = createPluginState({
    homeId: "work",
    pluginId: "acme.demo",
    storage,
    events: null,
  });
  const other = createPluginState({
    homeId: "main",
    pluginId: "acme.other",
    storage,
    events: null,
  });

  main.set("filters", { status: ["failed"], limit: 20 });
  work.set("filters", { status: [], limit: 5 });
  assert.deepEqual(main.get("filters"), { status: ["failed"], limit: 20 });
  assert.deepEqual(work.get("filters"), { status: [], limit: 5 });
  assert.equal(other.get("filters"), undefined);
  assert.deepEqual([...storage.values.keys()].sort(), [
    "codex-deck.plugin-state/main/acme.demo/filters",
    "codex-deck.plugin-state/work/acme.demo/filters",
  ]);

  main.set("filters", undefined);
  assert.equal(main.get("filters"), undefined);
  assert.equal(
    pluginStatePrefix("llm:a/b", "acme.demo"),
    "codex-deck.plugin-state/llm%3Aa%2Fb/acme.demo/",
  );
});

test("subscribers hear local writes and other tabs' writes to their own keys only", () => {
  const storage = memoryStorage();
  const events = fakeStorageEvents();
  const state = createPluginState({
    homeId: "main",
    pluginId: "acme.demo",
    storage,
    events: events.source,
  });
  const changed: string[] = [];
  const stop = state.subscribe((key) => changed.push(key));

  state.set("open", true);
  events.emit(`${pluginStatePrefix("main", "acme.demo")}width`);
  events.emit(`${pluginStatePrefix("main", "acme.other")}width`);
  events.emit(null);
  assert.deepEqual(changed, ["open", "width", ""]);

  stop();
  state.set("open", false);
  assert.deepEqual(changed, ["open", "width", ""]);

  state.dispose();
  assert.equal(events.listeners.size, 0);
  state.set("open", true);
  assert.equal(state.get("open"), false);
});

test("unavailable or corrupt storage never throws into the plugin", (t) => {
  t.mock.method(console, "error", () => {});
  const broken: StateStorage = {
    getItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("quota");
    },
    removeItem: () => {
      throw new Error("denied");
    },
  };
  const state = createPluginState({
    homeId: "main",
    pluginId: "acme.demo",
    storage: broken,
    events: null,
  });
  const changed: string[] = [];
  state.subscribe((key) => changed.push(key));
  assert.doesNotThrow(() => state.set("a", 1));
  assert.equal(state.get("a"), undefined);
  assert.deepEqual(changed, []);

  const storage = memoryStorage();
  storage.values.set(`${pluginStatePrefix("main", "acme.demo")}a`, "{not json");
  const corrupt = createPluginState({
    homeId: "main",
    pluginId: "acme.demo",
    storage,
    events: null,
  });
  assert.equal(corrupt.get("a"), undefined);
});
