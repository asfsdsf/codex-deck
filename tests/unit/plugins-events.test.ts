import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { PluginError } from "../../api/plugins/errors";
import {
  PluginEventBus,
  type PluginListenerErrorInfo,
} from "../../api/plugins/events";
import type { EventMeta } from "../../api/plugins/types";

function deferred<T = void>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function collect(
  bus: PluginEventBus,
  pluginId: string,
  pattern: string,
  options?: { threadId?: string },
): string[] {
  const seen: string[] = [];
  bus.subscribe(
    pluginId,
    pattern,
    (_payload, meta) => {
      seen.push(meta.name);
    },
    options,
  );
  return seen;
}

test("publish assigns increasing seq numbers and advances the cursor", () => {
  let clock = 1000;
  const bus = new PluginEventBus({ epoch: "e1", now: () => clock });
  assert.equal(bus.epoch, "e1");
  assert.equal(bus.cursor(), "e1:0");

  const first = bus.publish("turn/started", { turnId: "t1" });
  clock = 1005;
  const second = bus.publish(
    "plugin.a/ping",
    { ok: true },
    { threadId: "th1", to: "plugin.a", client: true },
  );

  assert.deepEqual(first, {
    name: "turn/started",
    seq: 1,
    epoch: "e1",
    at: 1000,
    payload: { turnId: "t1" },
    threadId: null,
    to: null,
    client: false,
  });
  assert.equal(second.seq, 2);
  assert.equal(second.at, 1005);
  assert.equal(second.threadId, "th1");
  assert.equal(second.to, "plugin.a");
  assert.equal(second.client, true);
  assert.equal(bus.cursor(), "e1:2");
});

test("the default epoch is a random UUID", () => {
  const a = new PluginEventBus();
  const b = new PluginEventBus();
  assert.match(a.epoch, /^[0-9a-f-]{36}$/);
  assert.notEqual(a.epoch, b.epoch);
  assert.equal(a.cursor(), `${a.epoch}:0`);
});

test("subscribe matches exact names, prefix wildcards and *", async () => {
  const bus = new PluginEventBus();
  const exact = collect(bus, "p", "turn/started");
  const prefix = collect(bus, "p", "turn/*");
  const all = collect(bus, "p", "*");

  bus.publish("turn/started", {});
  bus.publish("turn/completed", {});
  bus.publish("turnover", {});
  bus.publish("thread/status-changed", {});

  // Dispatch never runs inside publish.
  assert.deepEqual(all, []);
  await flush();

  assert.deepEqual(exact, ["turn/started"]);
  assert.deepEqual(prefix, ["turn/started", "turn/completed"]);
  assert.deepEqual(all, [
    "turn/started",
    "turn/completed",
    "turnover",
    "thread/status-changed",
  ]);
});

test("listeners receive the payload and event meta", async () => {
  const bus = new PluginEventBus({ epoch: "e", now: () => 42 });
  const calls: Array<[unknown, EventMeta]> = [];
  bus.subscribe("p", "turn/started", (payload, meta) => {
    calls.push([payload, meta]);
  });
  bus.publish("turn/started", { turnId: "t" });
  await flush();
  assert.deepEqual(calls, [
    [{ turnId: "t" }, { name: "turn/started", seq: 1, epoch: "e", at: 42 }],
  ]);
});

test("threadId subscriptions only receive events for that thread", async () => {
  const bus = new PluginEventBus();
  const seen: Array<string | null> = [];
  bus.subscribe(
    "p",
    "*",
    (payload) => {
      seen.push((payload as { id: string }).id);
    },
    { threadId: "th1" },
  );
  bus.publish("x", { id: "a" }, { threadId: "th1" });
  bus.publish("x", { id: "b" }, { threadId: "th2" });
  bus.publish("x", { id: "c" });
  bus.publish("x", { id: "d" }, { threadId: "th1" });
  await flush();
  assert.deepEqual(seen, ["a", "d"]);
});

test("owner-only events reach only the owning plugin", async () => {
  const bus = new PluginEventBus();
  const owner = collect(bus, "plugin.a", "*");
  const other = collect(bus, "plugin.b", "*");
  bus.publish("ui/status-action", {}, { to: "plugin.a" });
  bus.publish("turn/started", {});
  await flush();
  assert.deepEqual(owner, ["ui/status-action", "turn/started"]);
  assert.deepEqual(other, ["turn/started"]);
});

test("each listener sees events in order without waiting for others", async () => {
  const bus = new PluginEventBus();
  const gate = deferred();
  const slow: string[] = [];
  const fast: number[] = [];
  bus.subscribe("slow", "*", async (_payload, meta) => {
    slow.push(`start:${meta.seq}`);
    if (meta.seq === 1) await gate.promise;
    await flush();
    slow.push(`end:${meta.seq}`);
  });
  bus.subscribe("fast", "*", (_payload, meta) => {
    fast.push(meta.seq);
  });

  bus.publish("a", 1);
  bus.publish("b", 2);
  bus.publish("c", 3);
  await flush();

  assert.deepEqual(slow, ["start:1"]);
  assert.deepEqual(fast, [1, 2, 3]);

  bus.publish("d", 4);
  gate.resolve();
  for (let i = 0; i < 10; i += 1) await flush();

  assert.deepEqual(slow, [
    "start:1",
    "end:1",
    "start:2",
    "end:2",
    "start:3",
    "end:3",
    "start:4",
    "end:4",
  ]);
  assert.deepEqual(fast, [1, 2, 3, 4]);
});

test("listener failures are contained and reported", async () => {
  const errors: PluginListenerErrorInfo[] = [];
  const bus = new PluginEventBus({
    onListenerError: (info) => {
      errors.push(info);
      throw new Error("the error handler failing is contained too");
    },
  });
  const broken: number[] = [];
  bus.subscribe("broken", "*", async (_payload, meta) => {
    broken.push(meta.seq);
    if (meta.seq === 1) throw new Error("sync boom");
    if (meta.seq === 2) await Promise.reject(new Error("async boom"));
  });
  const healthy = collect(bus, "healthy", "*");

  assert.doesNotThrow(() => {
    bus.publish("a", null);
    bus.publish("b", null);
    bus.publish("c", null);
  });
  await flush();

  assert.deepEqual(healthy, ["a", "b", "c"]);
  assert.deepEqual(broken, [1, 2, 3]);
  assert.equal(errors.length, 2);
  assert.deepEqual(
    errors.map(({ pluginId, name, mode }) => ({ pluginId, name, mode })),
    [
      { pluginId: "broken", name: "a", mode: "observe" },
      { pluginId: "broken", name: "b", mode: "observe" },
    ],
  );
  assert.equal((errors[0].error as Error).message, "sync boom");
  assert.equal((errors[1].error as Error).message, "async boom");
});

test("a full queue drops the oldest event and reports an overflow", async () => {
  const errors: PluginListenerErrorInfo[] = [];
  const bus = new PluginEventBus({
    queueLimit: 2,
    onListenerError: (info) => errors.push(info),
  });
  const seen: number[] = [];
  bus.subscribe("p", "*", (_payload, meta) => {
    seen.push(meta.seq);
  });
  const roomy = collect(bus, "q", "*");
  for (let i = 1; i <= 5; i += 1) bus.publish(`e${i}`, i);
  await flush();

  assert.deepEqual(seen, [4, 5]);
  assert.equal(errors.length, 6);
  for (const info of errors) {
    assert.equal(info.mode, "observe");
    assert.match((info.error as Error).message, /^event queue overflow/);
  }
  assert.deepEqual(
    errors.filter((info) => info.pluginId === "p").map((info) => info.name),
    ["e1", "e2", "e3"],
  );
  // Every subscription has its own queue with the same limit.
  assert.deepEqual(roomy, ["e4", "e5"]);
});

test("disposing a subscription drops queued events", async () => {
  const bus = new PluginEventBus();
  const gate = deferred();
  const seen: number[] = [];
  const dispose = bus.subscribe("p", "*", async (_payload, meta) => {
    seen.push(meta.seq);
    if (meta.seq === 1) await gate.promise;
  });
  bus.publish("a", null);
  bus.publish("b", null);
  bus.publish("c", null);
  await flush();
  assert.deepEqual(seen, [1]);

  await dispose();
  gate.resolve();
  bus.publish("d", null);
  await flush();
  assert.deepEqual(seen, [1]);
});

test("disposing the bus stops delivery and clears chains", async () => {
  const bus = new PluginEventBus({ epoch: "e" });
  const seen = collect(bus, "p", "*");
  bus.registerTransform("p", "t", () => "changed");
  bus.registerVeto("p", "v", () => ({ veto: "no" }));
  bus.publish("queued", null);
  bus.dispose();

  const event = bus.publish("after", { x: 1 });
  assert.equal(event.name, "after");
  assert.equal(event.epoch, "e");
  assert.deepEqual(event.payload, { x: 1 });
  assert.equal(bus.cursor(), "e:1");
  await flush();

  assert.deepEqual(seen, []);
  assert.deepEqual(bus.chain("t", "transform"), []);
  assert.deepEqual(bus.chain("v", "veto"), []);
  assert.deepEqual(await bus.transform("t", "same"), {
    value: "same",
    applied: [],
  });
  assert.equal(await bus.veto("v", {}), null);
});

test("transform runs by order, ties in registration order", async () => {
  const bus = new PluginEventBus();
  const append = (id: string) => (value: unknown) => [
    ...(value as string[]),
    id,
  ];
  bus.registerTransform("late", "draft", append("late"), { order: 10 });
  bus.registerTransform("a", "draft", append("a"));
  bus.registerTransform("keep", "draft", () => undefined);
  bus.registerTransform("b", "draft", async (value) => {
    await flush();
    return append("b")(value);
  });
  bus.registerTransform("early", "draft", append("early"), {
    order: -5,
    label: "Early",
  });
  bus.registerTransform("other", "elsewhere", append("other"));

  const result = await bus.transform<string[]>("draft", []);
  assert.deepEqual(result, {
    value: ["early", "a", "b", "late"],
    applied: ["early", "a", "b", "late"],
  });
  assert.deepEqual(await bus.transform("none", "x"), {
    value: "x",
    applied: [],
  });
});

test("a failing transform is reported and skipped", async () => {
  const errors: PluginListenerErrorInfo[] = [];
  const bus = new PluginEventBus({
    onListenerError: (info) => errors.push(info),
  });
  bus.registerTransform("one", "n", (value) => (value as number) + 1);
  bus.registerTransform("sync", "n", () => {
    throw new Error("sync fail");
  });
  bus.registerTransform("async", "n", async () => {
    throw new Error("async fail");
  });
  bus.registerTransform("ten", "n", (value) => (value as number) * 10);

  const result = await bus.transform("n", 1);
  assert.deepEqual(result, { value: 20, applied: ["one", "ten"] });
  assert.deepEqual(
    errors.map((info) => [
      info.pluginId,
      info.name,
      info.mode,
      (info.error as Error).message,
    ]),
    [
      ["sync", "n", "transform", "sync fail"],
      ["async", "n", "transform", "async fail"],
    ],
  );
});

test("a transform that times out is aborted, reported and skipped", async () => {
  const errors: PluginListenerErrorInfo[] = [];
  const bus = new PluginEventBus({
    transformTimeoutMs: 20,
    onListenerError: (info) => errors.push(info),
  });
  let listenerSignal: AbortSignal | null = null;
  bus.registerTransform("hang", "t", (_value, meta) => {
    listenerSignal = meta.signal;
    // Resolves late with a value that must be ignored.
    return new Promise((resolve) => {
      meta.signal.addEventListener("abort", () => resolve("late"));
    });
  });
  bus.registerTransform("next", "t", (value) => `${value as string}+next`);

  const result = await bus.transform("t", "start");
  assert.deepEqual(result, { value: "start+next", applied: ["next"] });
  assert.equal(errors.length, 1);
  assert.equal(errors[0].pluginId, "hang");
  assert.equal(errors[0].mode, "transform");
  assert.ok(errors[0].error instanceof PluginError);
  assert.equal((errors[0].error as PluginError).code, "timeout");
  const signal = listenerSignal as AbortSignal | null;
  assert.equal(signal?.aborted, true);
  assert.equal((signal?.reason as PluginError).code, "timeout");
});

test("aborting the outer signal cancels the transform", async () => {
  const bus = new PluginEventBus();
  const controller = new AbortController();
  const started = deferred();
  let listenerSignal: AbortSignal | null = null;
  let laterRan = false;
  bus.registerTransform("wait", "t", (_value, meta) => {
    listenerSignal = meta.signal;
    started.resolve();
    return new Promise(() => {});
  });
  bus.registerTransform("later", "t", () => {
    laterRan = true;
  });

  const running = bus.transform("t", "v", { signal: controller.signal });
  await started.promise;
  controller.abort();
  await assert.rejects(running, (error: unknown) => {
    assert.ok(error instanceof PluginError);
    assert.equal(error.code, "canceled");
    return true;
  });
  assert.equal((listenerSignal as AbortSignal | null)?.aborted, true);
  assert.equal(laterRan, false);

  let ran = false;
  bus.registerTransform("pre", "pre", () => {
    ran = true;
  });
  await assert.rejects(
    bus.transform("pre", "v", { signal: AbortSignal.abort() }),
    (error: unknown) => (error as PluginError).code === "canceled",
  );
  assert.equal(ran, false);
});

test("transform reports steps before each listener and forwards progress", async () => {
  const bus = new PluginEventBus();
  const log: string[] = [];
  let lateProgress: ((detail: string) => void) | null = null;
  bus.registerTransform(
    "a",
    "t",
    (value, meta) => {
      log.push("run:a");
      meta.progress("halfway");
      lateProgress = meta.progress;
      return value;
    },
    { label: "Checking A" },
  );
  bus.registerTransform("b", "t", () => {
    log.push("run:b");
  });

  await bus.transform("t", 0, {
    onStep: ({ pluginId, label }) => log.push(`step:${pluginId}:${label}`),
    onProgress: ({ pluginId, label, detail }) =>
      log.push(`progress:${pluginId}:${label}:${detail}`),
  });
  // Progress after the step settled is ignored.
  (lateProgress as ((detail: string) => void) | null)?.("too late");

  assert.deepEqual(log, [
    "step:a:Checking A",
    "run:a",
    "progress:a:Checking A:halfway",
    "step:b:null",
    "run:b",
  ]);
});

test("veto: the first veto wins in chain order", async () => {
  const bus = new PluginEventBus();
  const calls: string[] = [];
  bus.registerVeto(
    "never",
    "submit",
    () => {
      calls.push("never");
      return { veto: "never" };
    },
    { order: 2 },
  );
  bus.registerVeto(
    "no",
    "submit",
    async (payload) => {
      calls.push("no");
      return { veto: `no: ${(payload as { text: string }).text}` };
    },
    { order: 1 },
  );
  bus.registerVeto("allow", "submit", () => {
    calls.push("allow");
  });
  const disposed = bus.registerVeto("gone", "submit", () => ({
    veto: "gone",
  }));
  await disposed();

  assert.deepEqual(await bus.veto("submit", { text: "hi" }), {
    veto: "no: hi",
    pluginId: "no",
  });
  assert.deepEqual(calls, ["allow", "no"]);
  assert.equal(await bus.veto("unregistered", {}), null);
});

test("veto: a failing listener fails closed", async () => {
  const errors: PluginListenerErrorInfo[] = [];
  const bus = new PluginEventBus({
    onListenerError: (info) => errors.push(info),
  });
  let laterRan = false;
  bus.registerVeto("guard", "submit", async () => {
    throw new Error("boom");
  });
  bus.registerVeto(
    "later",
    "submit",
    () => {
      laterRan = true;
    },
    { order: 1 },
  );

  assert.deepEqual(await bus.veto("submit", {}), {
    veto: "guard veto check failed: boom",
    pluginId: "guard",
  });
  assert.equal(laterRan, false);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].pluginId, "guard");
  assert.equal(errors[0].name, "submit");
  assert.equal(errors[0].mode, "veto");
});

test("chain lists registered listeners in run order", async () => {
  const bus = new PluginEventBus();
  bus.registerTransform("b", "t", () => undefined, { label: "B" });
  const disposeC = bus.registerTransform("c", "t", () => undefined, {
    order: 5,
  });
  bus.registerTransform("a", "t", () => undefined, { order: -1, label: "A" });
  bus.registerVeto("v", "t", () => undefined, { label: "Veto" });

  assert.deepEqual(bus.chain("t", "transform"), [
    { pluginId: "a", label: "A", order: -1 },
    { pluginId: "b", label: "B", order: 0 },
    { pluginId: "c", label: null, order: 5 },
  ]);
  assert.deepEqual(bus.chain("t", "veto"), [
    { pluginId: "v", label: "Veto", order: 0 },
  ]);

  await disposeC();
  assert.deepEqual(
    bus.chain("t", "transform").map((entry) => entry.pluginId),
    ["a", "b"],
  );
  assert.deepEqual(bus.chain("missing", "transform"), []);
});

test("recent without a cursor returns the current cursor only", () => {
  const bus = new PluginEventBus({ epoch: "e" });
  bus.publish("a", null);
  assert.deepEqual(bus.recent(), { events: [], cursor: "e:1", reset: false });
});

test("recent replays events after a cursor", () => {
  const bus = new PluginEventBus({ epoch: "e" });
  const start = bus.cursor();
  bus.publish("a", 1);
  const middle = bus.cursor();
  bus.publish("b", 2);
  bus.publish("c", 3);

  const all = bus.recent({ after: start });
  assert.equal(all.reset, false);
  assert.equal(all.cursor, "e:3");
  assert.deepEqual(
    all.events.map((event) => [event.name, event.seq]),
    [
      ["a", 1],
      ["b", 2],
      ["c", 3],
    ],
  );
  assert.deepEqual(
    bus.recent({ after: middle }).events.map((event) => event.name),
    ["b", "c"],
  );
  assert.deepEqual(bus.recent({ after: "e:3" }), {
    events: [],
    cursor: "e:3",
    reset: false,
  });
});

test("recent filters by names, owner, client and thread", () => {
  const bus = new PluginEventBus({ epoch: "e" });
  bus.publish("turn/started", null, { threadId: "th1", client: true });
  bus.publish("turn/completed", null, { threadId: "th2" });
  bus.publish("session/added", null, { client: true });
  bus.publish("ui/status-action", null, { to: "plugin.a", threadId: "th1" });
  bus.publish("thread/status-changed", null, { threadId: "th1" });

  const names = (options: Parameters<PluginEventBus["recent"]>[0]) =>
    bus.recent({ after: "e:0", ...options }).events.map((event) => event.name);

  assert.deepEqual(names({ names: ["turn/*", "session/added"] }), [
    "turn/started",
    "turn/completed",
    "session/added",
  ]);
  assert.deepEqual(names({ names: ["*"] }), [
    "turn/started",
    "turn/completed",
    "session/added",
    "thread/status-changed",
  ]);
  assert.deepEqual(names({ forPlugin: "plugin.a", names: ["ui/*"] }), [
    "ui/status-action",
  ]);
  assert.deepEqual(names({ forPlugin: "plugin.b", names: ["ui/*"] }), []);
  assert.deepEqual(names({ forPlugin: null, names: ["ui/*"] }), []);
  assert.deepEqual(names({ clientOnly: true }), [
    "turn/started",
    "session/added",
  ]);
  assert.deepEqual(names({ threadId: "th1" }), [
    "turn/started",
    "thread/status-changed",
  ]);
  assert.deepEqual(names({ threadId: "th1", forPlugin: "plugin.a" }), [
    "turn/started",
    "ui/status-action",
    "thread/status-changed",
  ]);
});

test("recent resets on another epoch or a malformed cursor", () => {
  const bus = new PluginEventBus({ epoch: "e" });
  bus.publish("a", null);
  for (const after of ["other:0", "e", "e:x", "", "e:-1", "e:5"]) {
    assert.deepEqual(
      bus.recent({ after }),
      { events: [], cursor: "e:1", reset: true },
      after,
    );
  }
});

test("recent resets when the cursor fell out of the ring capacity", () => {
  const bus = new PluginEventBus({ epoch: "e", capacity: 3 });
  for (let i = 1; i <= 5; i += 1) bus.publish(`e${i}`, i);

  const kept = bus.recent({ after: "e:2" });
  assert.equal(kept.reset, false);
  assert.deepEqual(
    kept.events.map((event) => event.seq),
    [3, 4, 5],
  );
  assert.deepEqual(bus.recent({ after: "e:1" }), {
    events: [],
    cursor: "e:5",
    reset: true,
  });
});

test("recent resets when the cursor's events expired by age", () => {
  let clock = 0;
  const bus = new PluginEventBus({
    epoch: "e",
    maxAgeMs: 500,
    now: () => clock,
  });
  bus.publish("old", null);
  clock = 600;
  bus.publish("new", null);
  clock = 800;

  assert.equal(bus.recent({ after: "e:0" }).reset, true);
  assert.deepEqual(
    bus.recent({ after: "e:1" }).events.map((event) => event.name),
    ["new"],
  );

  clock = 5000;
  assert.equal(bus.recent({ after: "e:1" }).reset, true);
  assert.deepEqual(bus.recent({ after: "e:2" }), {
    events: [],
    cursor: "e:2",
    reset: false,
  });
});
