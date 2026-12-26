import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type {
  ClientModule,
  PluginEvent,
  PluginSnapshot,
} from "../../plugin-sdk";
import type {
  PluginEventsResponse,
  PluginListResponse,
} from "../../api/plugins/http-types";
import type { PluginEventsSubscriptionOptions } from "../../web/transport/types";
import {
  PluginClientRegistry,
  type PluginRegistryApi,
} from "../../web/plugin-host/registry";
import { fileViewerFor } from "../../web/plugin-host/contributions";
import {
  createPluginModuleCache,
  PluginModuleLoader,
  type BuiltinClientModules,
} from "../../web/plugin-host/loader";
import type { VisibilitySource } from "../../web/plugin-host/events";
import { testPluginUuid } from "./test-utils";

function snapshot(
  id: string,
  options: {
    source?: "builtin" | "package";
    enabled?: boolean;
    clientRev?: string | null;
    hash?: string;
    hasClient?: boolean;
  } = {},
): PluginSnapshot {
  const source = options.source ?? "builtin";
  return {
    info: {
      id,
      uuid: testPluginUuid(id),
      name: `${id} name`,
      version: "1.0.0",
      description: "",
      source,
      scope: "home",
      hash: options.hash ?? (source === "builtin" ? "builtin" : "h1"),
    },
    enabled: options.enabled ?? true,
    canDisable: true,
    state: { kind: "active", since: 1 },
    provides: [],
    inject: { required: [], optional: [] },
    hasClient: options.hasClient ?? true,
    clientRev: options.clientRev === undefined ? null : options.clientRev,
    lastError: null,
    dependencies: [],
    origin: null,
    homes: ["codex", "agent", "chat"],
    disabledHomes: [],
  };
}

function fakeApi(
  overrides: Partial<PluginRegistryApi> = {},
): PluginRegistryApi {
  return {
    list: async () => ({
      homeId: "main",
      cursor: "e1:0",
      plugins: [],
      packageErrors: [],
      runner: { holder: true, pid: 1 },
      sessionUi: {},
    }),
    toggle: async () => ({ ok: true }),
    statusAction: async () => ({ ok: true }),
    client: async (id) => {
      throw new Error(`no client for ${id}`);
    },
    asset: async (id) => {
      throw new Error(`no assets for ${id}`);
    },
    startServiceCall: async () => ({ done: true, result: null }),
    readJob: async () => ({ done: false }),
    cancelJob: async () => ({ ok: true }),
    ...overrides,
  };
}

const Piece = () => null;

function builtinsOf(
  modules: Record<string, ClientModule>,
): BuiltinClientModules {
  return Object.fromEntries(
    Object.entries(modules).map(([id, module]) => [
      id,
      async () => ({ default: module }),
    ]),
  );
}

const alwaysVisible: VisibilitySource = {
  isVisible: () => true,
  subscribe: () => () => {},
};

test("plugin lists reuse unchanged clients and preserve earlier home settings", async (t) => {
  const registry = new PluginClientRegistry({ homeId: "main", api: fakeApi() });
  t.after(() => registry.dispose());
  const first = snapshot("example.notes");
  const second = snapshot("example.files");
  const modules = builtinsOf({
    "example.notes": { apply() {} },
    "example.files": { apply() {} },
  });
  await registry.reconcile({ plugins: [first] }, modules);
  const original = registry.plugins.getSnapshot()[0];
  await registry.reconcile({ plugins: [first, second] }, modules);
  const both = registry.plugins.getSnapshot();
  assert.equal(both[0], original);
  const changed: PluginSnapshot = {
    ...first,
    info: { ...first.info, name: "Updated notes" },
    disabledHomes: ["chat"],
  };
  await registry.reconcile({ plugins: [changed, second] }, modules);
  const next = registry.plugins.getSnapshot();
  assert.equal(next[1], both[1]);
  assert.notEqual(next[0], original);
  assert.equal(next[0].name, "Updated notes");
  assert.deepEqual(next[0].serves, ["codex", "agent"]);
  assert.deepEqual(original.serves, ["codex", "agent", "chat"]);
  assert.equal(original.status, "active");
});

test("AI calls follow their destination for both submission and polling, other services stay in the plugin home", async (t) => {
  const calls: string[] = [];
  const apiForHome = (home: string) =>
    fakeApi({
      async startServiceCall(service, method, { pluginId }) {
        calls.push([home, pluginId, service, method].join("/"));
        return { done: false, jobId: "job" };
      },
      async readJob(id) {
        calls.push([home, id].join("/"));
        return { done: true, result: null };
      },
    });
  const registry = new PluginClientRegistry({
    homeId: "work",
    api: apiForHome("work"),
    apiForHome,
  });
  t.after(() => registry.dispose());
  const id = "codex-deck.demo";
  await registry.reconcile(
    { plugins: [snapshot(id)] },
    builtinsOf({ [id]: { apply() {} } }),
  );
  const ctx = registry.contextOf(id)!;
  await ctx.services.call("ai", "get", { key: "book" });
  await ctx.services.call("ai", "get", { key: "book", homeId: "llm:p" });
  await ctx.services.call("ai", "get", { key: "book", homeId: "agent:a" });
  await ctx.services.call("ai", "get", { key: "book", homeId: "extra" });
  await ctx.services.call("ai", "destination", {
    key: "book",
    homeId: "extra",
  });
  await ctx.server.call("save", { homeId: "extra" });
  assert.deepEqual(calls, [
    "work/codex-deck.demo/ai/get",
    "work/job",
    "main/codex-deck.demo/ai/get",
    "main/job",
    "main/codex-deck.demo/ai/get",
    "main/job",
    "extra/codex-deck.demo/ai/get",
    "extra/job",
    "main/codex-deck.demo/ai/destination",
    "main/job",
    "work/codex-deck.demo/codex-deck.demo/save",
    "work/job",
  ]);
});

test("plugin service calls detach both abort listeners when settled", async (t) => {
  const registry = new PluginClientRegistry({
    homeId: "main",
    api: fakeApi({
      async startServiceCall(_service, method) {
        if (method === "fail") throw new Error("offline");
        if (method === "wait") return new Promise<never>(() => {});
        return { done: true, result: "ok" };
      },
    }),
  });
  t.after(() => registry.dispose());
  const id = "codex-deck.demo";
  await registry.reconcile(
    { plugins: [snapshot(id)] },
    builtinsOf({ [id]: { apply() {} } }),
  );
  const ctx = registry.contextOf(id)!;
  const caller = new AbortController();
  const call = (method: string) =>
    ctx.server.call(method, {}, { signal: caller.signal });
  const listeners = () =>
    [ctx.signal, caller.signal].map(
      (signal) => getEventListeners(signal, "abort").length,
    );
  const before = listeners();
  assert.equal(await call("read"), "ok");
  await assert.rejects(call("fail"), /offline/);
  assert.deepEqual(listeners(), before);
  const pending = call("wait");
  caller.abort(new Error("cancelled"));
  await assert.rejects(pending, /cancelled/);
  assert.deepEqual(listeners(), before);

  const other = new AbortController();
  const onUnload = assert.rejects(
    ctx.server.call("wait", {}, { signal: other.signal }),
    { name: "AbortError" },
  );
  await registry.dispose();
  await onUnload;
  assert.equal(getEventListeners(other.signal, "abort").length, 0);
});

test("a stylesheet arriving after plugin unload never touches the document", async () => {
  let finish!: () => void;
  const registry = new PluginClientRegistry({
    homeId: "main",
    api: fakeApi({
      asset: () =>
        new Promise((resolve) => {
          finish = () => resolve({ mime: "text/css", base64: "" });
        }),
    }),
  });
  const id = "codex-deck.late-css";
  await registry.reconcile(
    { plugins: [snapshot(id)] },
    builtinsOf({ [id]: { apply() {} } }),
  );
  const style = registry.contextOf(id)!.assets.style("theme.css");
  await registry.dispose();
  finish();
  const dispose = await style;
  dispose();
});

test("a custom assistant stays open across origin changes and closes on connection change or plugin unload", async (t) => {
  const registry = new PluginClientRegistry({ homeId: "main", api: fakeApi() });
  t.after(() => registry.dispose());
  const id = "codex-deck.demo";
  const spec = { id: "book", title: "Book", preset: "Help with books." };
  const modules = builtinsOf({
    [id]: {
      apply(ctx) {
        ctx.layouts.register("left", { component: Piece, ai: spec });
        ctx.panes.register("right", {
          id: "book",
          title: "Book",
          component: Piece,
          ai: spec,
        });
      },
    },
  });
  await registry.reconcile({ plugins: [snapshot(id)] }, modules);
  const ctx = registry.contextOf(id)!;
  assert.equal(
    registry.stores.layouts.left.getSnapshot()[0].ai?.preset,
    spec.preset,
  );
  assert.equal(
    registry.stores.panes.right.getSnapshot()[0].ai?.preset,
    spec.preset,
  );
  registry.setContext({ origin: "agent:a", threadId: "a/1", cwd: "/path" });
  assert.throws(
    () => ctx.ai.toggle(spec, {} as HTMLElement),
    /assistant button/,
  );
  const trigger = { getBoundingClientRect: () => ({}) } as HTMLElement;
  ctx.ai.toggle(spec, trigger);
  assert.equal(registry.assistant.getSnapshot()?.trigger, trigger);
  ctx.ai.toggle(spec, trigger);
  assert.equal(registry.assistant.getSnapshot(), null);
  ctx.ai.open(spec);
  registry.setContext({ threadId: "a/2", cwd: "/elsewhere" });
  assert.equal(registry.assistant.getSnapshot()?.context.threadId, "a/1");
  assert.equal(registry.assistant.getSnapshot()?.context.cwd, "/path");
  assert.equal(
    registry.assistant.getSnapshot()?.openedDeckContext?.threadId,
    "a/1",
  );
  // Global assistants stay open when switching origins, and close on connection change.
  registry.setContext({ origin: "agent:b" });
  assert.notEqual(registry.assistant.getSnapshot(), null);
  registry.setContext({ connection: "remote" });
  assert.equal(registry.assistant.getSnapshot(), null);
  ctx.ai.open({ ...spec, scope: "home" });
  assert.equal(registry.assistant.getSnapshot()?.context.threadId, "a/2");
  assert.equal(registry.assistant.getSnapshot()?.context.cwd, "/elsewhere");
  await registry.reconcile(
    { plugins: [snapshot(id, { enabled: false })] },
    modules,
  );
  assert.equal(registry.assistant.getSnapshot(), null);
  ctx.ai.open(spec);
  assert.equal(registry.assistant.getSnapshot(), null);
});

test("apply registers contributions and dispose aborts the ctx and runs disposers LIFO", async () => {
  const log: string[] = [];
  const builtins = builtinsOf({
    "codex-deck.files": {
      async apply(ctx) {
        ctx.panes.register("left", {
          id: "files",
          title: "Files",
          component: Piece,
        });
        ctx.commands.register({
          id: "files",
          title: "Files",
          description: "Open files",
          run: () => {},
        });
        await ctx.effect(() => {
          log.push("effect 1 setup");
          return () => log.push("effect 1 dispose");
        });
        await ctx.effect(() => () => log.push("effect 2 dispose"));
        ctx.signal.addEventListener("abort", () => log.push("abort"));
      },
    },
  });
  const registry = new PluginClientRegistry({
    homeId: "main",
    api: fakeApi(),
  });
  await registry.reconcile(
    { plugins: [snapshot("codex-deck.files")] },
    builtins,
  );

  assert.deepEqual(
    registry.plugins.getSnapshot().map(({ id, status }) => ({ id, status })),
    [{ id: "codex-deck.files", status: "active" }],
  );
  assert.deepEqual(
    registry.stores.sortedPanes.left.getSnapshot().map((entry) => entry.key),
    ["files"],
  );
  assert.deepEqual(
    registry.stores.uniqueCommands.getSnapshot().map((entry) => entry.name),
    ["/files"],
  );
  assert.ok(registry.contextOf("codex-deck.files"));

  registry.stores.commands.subscribe(() => log.push("commands removed"));
  registry.stores.panes.left.subscribe(() => log.push("pane removed"));
  await registry.reconcile(
    { plugins: [snapshot("codex-deck.files", { enabled: false })] },
    builtins,
  );

  assert.deepEqual(log, [
    "effect 1 setup",
    "abort",
    "effect 2 dispose",
    "effect 1 dispose",
    "commands removed",
    "pane removed",
  ]);
  assert.deepEqual(registry.stores.sortedPanes.left.getSnapshot(), []);
  assert.deepEqual(registry.plugins.getSnapshot(), []);
  assert.equal(registry.contextOf("codex-deck.files"), null);
});

test("a registration's own Dispose removes it early and only once", async () => {
  let dispose!: () => void;
  const registry = new PluginClientRegistry({ homeId: "main", api: fakeApi() });
  await registry.reconcile(
    { plugins: [snapshot("codex-deck.slot")] },
    builtinsOf({
      "codex-deck.slot": {
        apply(ctx) {
          dispose = ctx.slots.register("session.toolbar", {
            id: "badge",
            component: Piece,
          });
          ctx.slots.register("session.toolbar", {
            id: "first",
            order: -1,
            component: Piece,
          });
        },
      },
    }),
  );
  assert.deepEqual(
    registry.stores
      .slot("session.toolbar")
      .getSnapshot()
      .map((entry) => entry.id),
    ["first", "badge"],
  );
  dispose();
  dispose();
  assert.deepEqual(
    registry.stores
      .slot("session.toolbar")
      .getSnapshot()
      .map((entry) => entry.id),
    ["first"],
  );
  await registry.dispose();
  assert.deepEqual(registry.stores.slot("session.toolbar").getSnapshot(), []);
});

test("file viewers match by file name ending in order and validate their extensions", async (t) => {
  const errors: string[] = [];
  t.mock.method(console, "error", (...args: unknown[]) =>
    errors.push(args.map(String).join(" ")),
  );
  const registry = new PluginClientRegistry({ homeId: "main", api: fakeApi() });
  const failures: string[] = [];
  await registry.reconcile(
    { plugins: [snapshot("codex-deck.viewers")] },
    builtinsOf({
      "codex-deck.viewers": {
        apply(ctx) {
          ctx.fileViewers.register({
            id: "web",
            extensions: [".HTML", ".htm", ".html"],
            component: Piece,
          });
          ctx.fileViewers.register({
            id: "first",
            title: "Render",
            order: -1,
            extensions: [".html"],
            component: Piece,
          });
          for (const extensions of [[], ["html"], [".a b"], "html"])
            try {
              ctx.fileViewers.register({
                id: `bad-${failures.length}`,
                extensions: extensions as string[],
                component: Piece,
              });
            } catch (error) {
              failures.push((error as Error).message);
            }
        },
      },
    }),
  );
  const viewers = registry.stores.sortedFileViewers.getSnapshot();
  assert.deepEqual(
    viewers.map(({ id, title, extensions }) => ({ id, title, extensions })),
    [
      { id: "first", title: "Render", extensions: [".html"] },
      { id: "web", title: "Preview", extensions: [".html", ".htm"] },
    ],
  );
  assert.equal(failures.length, 4);
  assert.equal(fileViewerFor(viewers, "site/Index.HTML")?.id, "first");
  assert.equal(fileViewerFor(viewers, "a.htm")?.id, "web");
  assert.equal(fileViewerFor(viewers, ".htm"), null);
  assert.equal(fileViewerFor(viewers, "notes.txt"), null);
  assert.equal(fileViewerFor(viewers, null), null);
  await registry.dispose();
  assert.deepEqual(registry.stores.sortedFileViewers.getSnapshot(), []);
  assert.deepEqual(errors, []);
});

test("a throwing apply marks only that plugin errored and drops its partial registrations", async (t) => {
  t.mock.method(console, "error", () => {});
  const registry = new PluginClientRegistry({
    homeId: "main",
    api: fakeApi(),
    applyTimeoutMs: 30,
  });
  await registry.reconcile(
    {
      plugins: [
        snapshot("codex-deck.good"),
        snapshot("codex-deck.bad"),
        snapshot("codex-deck.missing"),
        snapshot("codex-deck.slow"),
        snapshot("acme.package", { source: "package", clientRev: "r1" }),
      ],
    },
    {
      ...builtinsOf({
        "codex-deck.good": {
          apply(ctx) {
            ctx.panes.register("right", {
              id: "good",
              title: "Good",
              component: Piece,
            });
          },
        },
        "codex-deck.bad": {
          apply(ctx) {
            ctx.panes.register("right", {
              id: "bad",
              title: "Bad",
              component: Piece,
            });
            throw new Error("boom");
          },
        },
        "codex-deck.slow": {
          apply: () => new Promise<void>(() => {}),
        },
      }),
      "codex-deck.missing": async () => {
        throw new Error("chunk failed");
      },
    },
  );

  const states = Object.fromEntries(
    registry.plugins
      .getSnapshot()
      .map((state) => [state.id, [state.status, state.error]]),
  );
  assert.deepEqual(states, {
    "codex-deck.good": ["active", null],
    "codex-deck.bad": ["error", "boom"],
    "codex-deck.missing": ["error", "chunk failed"],
    "codex-deck.slow": ["error", "apply() did not finish within 30 ms."],
    "acme.package": ["error", "no client for acme.package"],
  });
  assert.deepEqual(
    registry.stores.sortedPanes.right.getSnapshot().map((entry) => entry.id),
    ["good"],
  );

  // The same revision is not retried on every snapshot.
  await registry.reconcile({
    plugins: [snapshot("codex-deck.good"), snapshot("codex-deck.bad")],
  });
  assert.equal(
    registry.plugins
      .getSnapshot()
      .find((state) => state.id === "codex-deck.bad")?.status,
    "error",
  );
});

test("a new revision re-applies a plugin while an unchanged one is kept", async () => {
  const applied: string[] = [];
  const disposed: string[] = [];
  const blobs = new Map<string, Blob>();
  let fetches = 0;
  const loader = new PluginModuleLoader({
    homeId: "main",
    cache: createPluginModuleCache(),
    source: {
      client: async () => {
        fetches++;
        return { rev: `r${fetches}`, code: `version ${fetches}` };
      },
      asset: async () => ({ mime: "text/plain", base64: "" }),
    },
    createObjectUrl: (blob) => {
      const url = `blob:test/${blobs.size}`;
      blobs.set(url, blob);
      return url;
    },
    revokeObjectUrl: () => {},
    importModule: async (url) => {
      const version = (await blobs.get(url)!.text()).split("\n")[0];
      return {
        default: {
          apply(ctx) {
            applied.push(version);
            ctx.signal.addEventListener("abort", () => disposed.push(version));
          },
        } satisfies ClientModule,
      };
    },
  });
  const registry = new PluginClientRegistry({
    homeId: "main",
    api: fakeApi(),
    loader,
  });
  const plugin = (clientRev: string, hash = "h1") =>
    snapshot("acme.demo", { source: "package", clientRev, hash });

  await registry.reconcile({ plugins: [plugin("r1")] });
  await registry.reconcile({ plugins: [plugin("r1")] });
  assert.deepEqual(applied, ["version 1"]);
  assert.equal(fetches, 1);

  await registry.reconcile({ plugins: [plugin("r2")] });
  assert.deepEqual(applied, ["version 1", "version 2"]);
  assert.deepEqual(disposed, ["version 1"]);

  // A package change outside client.mjs (lazy assets) re-applies too.
  await registry.reconcile({ plugins: [plugin("r2", "h2")] });
  assert.deepEqual(disposed, ["version 1", "version 2"]);
  assert.equal(applied.length, 3);
  assert.equal(registry.plugins.getSnapshot()[0].status, "active");
});

test("switching homes releases applied plugins even during a pending import or apply", async () => {
  for (const phase of ["import", "apply"]) {
    const registry = new PluginClientRegistry({
      homeId: "main",
      api: fakeApi(),
    });
    const log: string[] = [];
    const active = snapshot("example.active");
    const slow = snapshot("example.slow");
    const modules = builtinsOf({
      "example.active": {
        apply(ctx) {
          ctx.signal.addEventListener("abort", () => log.push("aborted"));
        },
      },
    });
    await registry.reconcile({ plugins: [active] }, modules);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started!: () => void;
    const loading = new Promise<void>((resolve) => {
      started = resolve;
    });
    const pending = registry.reconcile(
      { plugins: [active, slow] },
      {
        ...modules,
        "example.slow": async () => {
          if (phase === "import") {
            started();
            await gate;
          }
          return {
            default: {
              async apply(ctx) {
                log.push("apply");
                await ctx.effect(() => () => {
                  log.push("disposed");
                });
                started();
                await gate;
                ctx.panes.register("right", {
                  id: "late",
                  title: "Late",
                  component: Piece,
                });
              },
            },
          };
        },
      },
    );
    await loading;
    const closed = registry.dispose();
    try {
      // Unload must not wait on a module that may itself be waiting on ctx.signal.
      await delay(0);
      assert.deepEqual(
        log,
        phase === "apply" ? ["apply", "disposed", "aborted"] : ["aborted"],
      );
      assert.deepEqual(registry.plugins.getSnapshot(), []);
    } finally {
      release();
      await Promise.all([closed, pending]);
    }
    assert.deepEqual(registry.stores.panes.right.getSnapshot(), []);
  }
});

test("reconcile calls are serialized and coalesce to the newest snapshot", async () => {
  const applied: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const registry = new PluginClientRegistry({ homeId: "main", api: fakeApi() });
  const builtins: BuiltinClientModules = {
    "codex-deck.a": async () => {
      await gate;
      return { default: { apply: () => void applied.push("a") } };
    },
    "codex-deck.b": async () => ({
      default: { apply: () => void applied.push("b") },
    }),
  };
  const first = registry.reconcile(
    { plugins: [snapshot("codex-deck.a")] },
    builtins,
  );
  void registry.reconcile(
    { plugins: [snapshot("codex-deck.a", { enabled: false })] },
    builtins,
  );
  const last = registry.reconcile(
    { plugins: [snapshot("codex-deck.b")] },
    builtins,
  );
  release();
  await Promise.all([first, last]);
  assert.deepEqual(applied, ["a", "b"]);
  assert.deepEqual(
    registry.plugins.getSnapshot().map((state) => state.id),
    ["codex-deck.b"],
  );
});

test("session toggles, tips and toasts follow the snapshot and live events; a reset refetches", async () => {
  let subscription: PluginEventsSubscriptionOptions | null = null;
  let lists = 0;
  const toggles: Array<[string, string, boolean]> = [];
  const list = (cursor: string): PluginListResponse => ({
    homeId: "main",
    cursor,
    plugins: [
      snapshot("acme.recovery", { source: "package", clientRev: "r1" }),
    ],
    packageErrors: [],
    runner: { holder: true, pid: 1 },
    sessionUi: {
      "acme.recovery": {
        toggles: ["t1"],
        followers: ["acme.compact"],
        statuses: { t1: { phase: "waiting", reason: "Turn failed" } },
      },
      "acme.compact": { toggles: ["c1"], off: ["c2"], statuses: {} },
    },
  });
  const registry = new PluginClientRegistry({
    homeId: "main",
    visibility: alwaysVisible,
    refreshDelayMs: 0,
    api: fakeApi({
      list: async () => list(`e1:${++lists * 10}`),
      toggle: async (pluginId, threadId, enabled) => {
        toggles.push([pluginId, threadId, enabled]);
        if (threadId === "refused") throw new Error("not permitted");
        return { ok: true };
      },
    }),
    loader: new PluginModuleLoader({
      homeId: "main",
      cache: createPluginModuleCache(),
      source: {
        client: async () => ({ rev: "r1", code: "" }),
        asset: async () => ({ mime: "", base64: "" }),
      },
      createObjectUrl: () => "blob:x",
      revokeObjectUrl: () => {},
      importModule: async () => ({
        default: {
          apply(ctx) {
            ctx.session.toggle({ label: "Auto recovery", icon: "bot" });
            ctx.session.tip();
          },
        } satisfies ClientModule,
      }),
    }),
    subscribeEvents: (options) => {
      subscription = options;
      return () => {
        subscription = null;
      };
    },
  });
  await registry.start();
  assert.ok(subscription);
  const events = subscription as PluginEventsSubscriptionOptions;
  assert.equal(events.since(), "e1:10");

  const [toggle] = registry.sessionToggles.getSnapshot();
  assert.equal(toggle.label, "Auto recovery");
  assert.equal(toggle.isOn("t1"), true);
  assert.deepEqual(
    registry.sessionTips.getSnapshot()[0].statuses.t1.reason,
    "Turn failed",
  );

  const event = (seq: number, name: string, payload: unknown): PluginEvent => ({
    name,
    seq,
    epoch: "e1",
    at: seq,
    payload,
    threadId: null,
    to: null,
    client: true,
  });
  const batch: PluginEventsResponse = {
    cursor: "e1:13",
    reset: false,
    events: [
      event(11, "plugin/toggle-changed", {
        pluginId: "acme.recovery",
        threadId: "t2",
        enabled: true,
      }),
      event(12, "ui/status-changed", {
        pluginId: "acme.recovery",
        threadId: "t1",
        status: null,
      }),
      event(13, "ui/toast", {
        pluginId: "acme.recovery",
        level: "warning",
        title: "Recovery paused",
        body: null,
        threadId: null,
      }),
    ],
  };
  events.onBatch(batch);
  assert.equal(registry.sessionToggles.getSnapshot()[0].isOn("t2"), true);
  assert.deepEqual(registry.sessionTips.getSnapshot()[0].statuses, {});
  assert.deepEqual(
    registry.toasts
      .getSnapshot()
      .map(({ tone, title, message }) => ({ tone, title, message })),
    [{ tone: "warning", title: null, message: "Recovery paused" }],
  );
  assert.equal(events.since(), "e1:13");

  // Optimistic toggle, reverted with a toast when the server refuses.
  await registry.sessionToggles.getSnapshot()[0].set("t3", true);
  assert.equal(registry.sessionUi.isOn("acme.recovery", "t3"), true);
  await assert.rejects(
    registry.sessionToggles.getSnapshot()[0].set("refused", true),
    /not permitted/,
  );
  assert.equal(registry.sessionUi.isOn("acme.recovery", "refused"), false);
  assert.equal(registry.toasts.getSnapshot().at(-1)?.tone, "error");
  assert.deepEqual(toggles, [
    ["acme.recovery", "t3", true],
    ["acme.recovery", "refused", true],
  ]);

  // A default covers threads without a choice; a thread's choice wins.
  events.onBatch({
    cursor: "e1:14",
    reset: false,
    events: [
      event(14, "plugin/toggle-default-changed", {
        pluginId: "acme.recovery",
        enabled: true,
      }),
    ],
  });
  const [withDefault] = registry.sessionToggles.getSnapshot();
  assert.equal(withDefault.defaultOn, true);
  assert.equal(withDefault.isOn("never-touched"), true);
  await withDefault.set("t4", false);
  assert.equal(registry.sessionUi.isOn("acme.recovery", "t4"), false);
  // A refused switch goes back to following the default.
  await assert.rejects(withDefault.set("refused", false), /not permitted/);
  assert.equal(registry.sessionUi.choice("acme.recovery", "refused"), null);
  assert.equal(registry.sessionUi.isOn("acme.recovery", "refused"), true);

  // A follower's toggle turns this one on where the thread has no choice.
  const [followed] = registry.sessionToggles.getSnapshot();
  assert.equal(followed.isOn("c1"), true);
  assert.equal(followed.isOn("c2"), true); // On by its own default.
  events.onBatch({
    cursor: "e1:16",
    reset: false,
    events: [
      // Reported for the follower too, with `via`: not a choice of its own.
      event(15, "plugin/toggle-changed", {
        pluginId: "acme.recovery",
        threadId: "c3",
        enabled: true,
        via: "acme.compact",
      }),
      event(16, "plugin/toggle-default-changed", {
        pluginId: "acme.recovery",
        enabled: false,
      }),
    ],
  });
  assert.equal(registry.sessionUi.choice("acme.recovery", "c3"), null);
  assert.equal(registry.sessionUi.isOn("acme.recovery", "c3"), false);
  assert.equal(registry.sessionUi.isOn("acme.recovery", "c2"), false);
  events.onBatch({
    cursor: "e1:17",
    reset: false,
    events: [
      event(17, "plugin/toggle-changed", {
        pluginId: "acme.compact",
        threadId: "c3",
        enabled: true,
      }),
    ],
  });
  assert.equal(registry.sessionUi.isOn("acme.recovery", "c3"), true);
  // The thread's own choice wins over the follower.
  await registry.sessionToggles.getSnapshot()[0].set("c1", false);
  assert.equal(registry.sessionUi.isOn("acme.recovery", "c1"), false);
  assert.equal(registry.sessionUi.isOn("acme.compact", "c1"), true);

  events.onBatch({ events: [], cursor: "e2:0", reset: true });
  await delay(10);
  assert.equal(lists, 2);
  assert.equal(events.since(), "e2:0");
  // The refetched snapshot replaced the session UI state.
  assert.equal(registry.sessionUi.isOn("acme.recovery", "t2"), false);
  await registry.dispose();
  assert.equal(subscription, null);
});

test("ctx.navigate resolves own ids to registry keys and command failures become toasts", async (t) => {
  t.mock.method(console, "error", () => {});
  const opened: string[] = [];
  let ctxRef: Parameters<ClientModule["apply"]>[0] | null = null;
  const loader = new PluginModuleLoader({
    homeId: "main",
    cache: createPluginModuleCache(),
    source: {
      client: async () => ({ rev: "r1", code: "" }),
      asset: async () => ({ mime: "", base64: "" }),
    },
    createObjectUrl: () => "blob:x",
    revokeObjectUrl: () => {},
    importModule: async () => ({
      default: {
        apply(ctx) {
          ctxRef = ctx;
          ctx.panes.register("right", {
            id: "board",
            title: "Board",
            component: Piece,
          });
          ctx.views.register({
            id: "editor",
            title: "Editor",
            component: Piece,
          });
          ctx.commands.register({
            id: "demo",
            title: "Demo",
            description: "Fails",
            run: () => {
              throw new Error("command failed");
            },
          });
        },
      } satisfies ClientModule,
    }),
  });
  const registry = new PluginClientRegistry({
    homeId: "main",
    api: fakeApi(),
    loader,
  });
  registry.setNavigator({
    pane: (side, key) => {
      opened.push(`${side}:${key}`);
      return true;
    },
    view: (key, args) => void opened.push(`view:${key}:${args ?? ""}`),
    settings: (id) => void opened.push(`settings:${id}`),
  });
  await registry.reconcile({
    plugins: [snapshot("acme.demo", { source: "package", clientRev: "r1" })],
  });
  const ctx = ctxRef!;
  assert.equal(ctx.navigate.pane("right", "board"), true);
  assert.equal(ctx.navigate.pane("left", "board"), false);
  ctx.navigate.view("editor", "--fast");
  ctx.navigate.settings();
  assert.deepEqual(opened, [
    "right:plugin:acme.demo/board",
    "view:acme.demo/editor:--fast",
    "settings:acme.demo",
  ]);

  const [command] = registry.stores.uniqueCommands.getSnapshot();
  await command.run({ args: "", context: registry.context.getSnapshot() });
  assert.deepEqual(
    registry.toasts
      .getSnapshot()
      .map(({ tone, title, message }) => ({ tone, title, message })),
    [{ tone: "error", title: "acme.demo name", message: "command failed" }],
  );
  await registry.dispose();
});

test("ctx.state, ctx.context and ctx.assets are scoped to the home and released on unload", async () => {
  const values = new Map<string, string>();
  const revoked: string[] = [];
  let created = 0;
  const contexts: Array<string | null> = [];
  const serviceCalls: Array<[string, string, string | null | undefined]> = [];
  let ctxRef: Parameters<ClientModule["apply"]>[0] | null = null;
  const registry = new PluginClientRegistry({
    homeId: "work",
    api: fakeApi({
      startServiceCall: async (service, method, request) => {
        serviceCalls.push([service, method, request.pluginId]);
        return { done: true, result: "pong" };
      },
    }),
    stateStorage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => void values.set(key, value),
      removeItem: (key) => void values.delete(key),
    },
    stateEvents: null,
    loader: new PluginModuleLoader({
      homeId: "work",
      cache: createPluginModuleCache(),
      source: {
        client: async () => ({ rev: "r1", code: "" }),
        asset: async () => ({
          mime: "image/svg+xml",
          base64: Buffer.from("<svg/>").toString("base64"),
        }),
      },
      createObjectUrl: () => `blob:asset/${++created}`,
      revokeObjectUrl: (url) => void revoked.push(url),
      importModule: async () => ({
        default: {
          apply(ctx) {
            ctxRef = ctx;
            ctx.context.subscribe((context) => contexts.push(context.threadId));
          },
        } satisfies ClientModule,
      }),
    }),
  });
  await registry.reconcile({
    plugins: [snapshot("acme.demo", { source: "package", clientRev: "r1" })],
  });
  const ctx = ctxRef!;
  ctx.state.set("width", 320);
  assert.deepEqual(
    [...values.keys()],
    ["codex-deck.plugin-state/work/acme.demo/width"],
  );
  assert.equal(await ctx.server.call("ping"), "pong");
  assert.deepEqual(serviceCalls, [["acme.demo", "ping", "acme.demo"]]);

  // The client module's own import URL is already revoked.
  const revokedBefore = revoked.length;
  const url = await ctx.assets.url("icon.svg");
  assert.equal(await ctx.assets.url("icon.svg"), url);
  registry.setContext({ threadId: "t1" });
  registry.setContext({ threadId: "t1" });
  assert.deepEqual(contexts, ["t1"]);
  assert.equal(ctx.context.get().homeId, "work");
  assert.equal(revoked.length, revokedBefore);

  await registry.reconcile({ plugins: [] });
  assert.equal(ctx.signal.aborted, true);
  assert.deepEqual(revoked.slice(revokedBefore), [url]);
  registry.setContext({ threadId: "t2" });
  assert.deepEqual(contexts, ["t1"]);
  // Registrations after unload are ignored.
  ctx.panes.register("left", { id: "late", title: "Late", component: Piece });
  assert.deepEqual(registry.stores.sortedPanes.left.getSnapshot(), []);
  await registry.dispose();
});
