import assert from "node:assert/strict";
import test from "node:test";
import { createTestHarness } from "../../api/plugins/testing";
import type { PluginContext, PluginDefinition } from "../../api/plugins/types";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("a plugin waits for required services and activates once they exist", async (t) => {
  const order: string[] = [];
  const consumer: PluginDefinition = {
    inject: ["clock"],
    apply(ctx) {
      order.push("consumer");
      assert.equal((ctx.use("clock") as { now(): number }).now(), 42);
    },
  };
  const h = await createTestHarness(consumer, {
    plugins: [
      {
        id: "clock-provider",
        definition: {
          provides: ["clock"],
          apply(ctx) {
            order.push("provider");
            ctx.provide("clock", { now: () => 42 });
          },
        },
      },
    ],
    builtin: true,
  });
  t.after(() => h.dispose());
  assert.deepEqual(order, ["provider", "consumer"]);
  assert.equal(await h.state(), "active");
});

test("missing required services leave the plugin waiting with the missing names", async (t) => {
  const h = await createTestHarness({ inject: ["nothing-here"], apply() {} });
  t.after(() => h.dispose());
  const snapshot = await h.host.snapshot();
  const state = snapshot.plugins.find(
    (plugin) => plugin.info.id === h.pluginId,
  )!.state;
  assert.deepEqual(state, { kind: "waiting", missing: ["nothing-here"] });
});

test("a provider restart stops dependents first, then reactivates them with the new provider", async (t) => {
  const log: string[] = [];
  let version = 1;
  const h = await createTestHarness(
    {
      inject: ["counter"],
      apply(ctx) {
        const current = (ctx.use("counter") as { version(): number }).version();
        log.push(`consumer up ${current}`);
        ctx.effect(() => () => {
          log.push(`consumer down ${current}`);
        });
      },
    },
    {
      builtin: true,
      plugins: [
        {
          id: "counter-provider",
          definition: {
            provides: ["counter"],
            apply(ctx) {
              const mine = version;
              ctx.provide("counter", { version: () => mine });
              ctx.effect(() => () => {
                log.push(`provider down ${mine}`);
              });
            },
          },
        },
      ],
    },
  );
  t.after(() => h.dispose());
  version = 2;
  await h.host.restart("counter-provider");
  await h.host.reconcile();
  assert.deepEqual(log, [
    "consumer up 1",
    "consumer down 1",
    "provider down 1",
    "consumer up 2",
  ]);
});

test("effects dispose in reverse order and the context stops accepting registrations", async (t) => {
  const log: string[] = [];
  let saved: PluginContext | null = null;
  const h = await createTestHarness({
    apply(ctx) {
      saved = ctx;
      ctx.effect(() => () => {
        log.push("first");
      });
      ctx.effect(() => () => {
        log.push("second");
      });
      ctx.on("turn/failed", () => {});
    },
  });
  await h.host.setEnabled(h.pluginId, false);
  assert.deepEqual(log, ["second", "first"]);
  assert.equal(saved!.signal.aborted, true);
  assert.throws(() => saved!.on("turn/failed", () => {}), /no longer active/);
  await h.dispose();
  void t;
});

test("a failing apply is retried with backoff and stops after the attempt limit", async (t) => {
  let attempts = 0;
  const h = await createTestHarness(
    {
      apply() {
        attempts++;
        throw new Error("boom");
      },
    },
    { timing: { retryBaseMs: 5, retryMaxMs: 5, maxAttempts: 3 } },
  );
  t.after(() => h.dispose());
  // Wait (generously, the machine may be loaded) until retries are exhausted.
  const exhausted = async () => {
    const snapshot = await h.host.snapshot();
    const state = snapshot.plugins.find(
      (plugin) => plugin.info.id === h.pluginId,
    )!.state;
    return state.kind === "failed" && state.nextRetryAt === null;
  };
  for (let index = 0; index < 500 && !(await exhausted()); index++)
    await wait(10);
  await wait(30);
  assert.equal(attempts, 3);
  const snapshot = await h.host.snapshot();
  const state = snapshot.plugins.find(
    (plugin) => plugin.info.id === h.pluginId,
  )!.state;
  assert.equal(state.kind, "failed");
  assert.equal(state.kind === "failed" && state.nextRetryAt, null);
  assert.match(
    h.logs().find((entry) => entry.source === "apply")!.message,
    /boom/,
  );
  await h.host.restart(h.pluginId);
  assert.equal(attempts, 4);
});

test("apply that never finishes times out and its registrations are disposed", async (t) => {
  let disposed = false;
  const h = await createTestHarness(
    {
      async apply(ctx) {
        ctx.effect(() => () => {
          disposed = true;
        });
        await new Promise(() => {});
      },
    },
    { timing: { activationMs: 30, maxAttempts: 1 } },
  );
  t.after(() => h.dispose());
  assert.equal(disposed, true);
  assert.equal(await h.state(), "failed");
});

test("listener errors are contained and logged; other listeners still run", async (t) => {
  const seen: string[] = [];
  const h = await createTestHarness({
    apply(ctx) {
      ctx.on("turn/failed", () => {
        throw new Error("listener broke");
      });
      ctx.on("turn/failed", (payload) => {
        seen.push(payload.threadId);
      });
    },
  });
  t.after(() => h.dispose());
  h.publish("turn/failed", {
    threadId: "t1",
    turnId: "u1",
    at: 1,
    error: null,
  });
  await h.flush();
  assert.deepEqual(seen, ["t1"]);
  assert.ok(h.logs().some((entry) => /listener broke/.test(entry.message)));
});

test("package plugins may only emit and provide under their own id", async (t) => {
  const errors: string[] = [];
  const h = await createTestHarness({
    provides: ["test-plugin", "sessions"],
    apply(ctx) {
      for (const work of [
        () => ctx.emit("turn/failed", null),
        () => ctx.provide("sessions", {}),
        () => ctx.provide("undeclared", {}),
        () => ctx.get("not-injected"),
      ])
        try {
          work();
        } catch (error) {
          errors.push((error as Error).message);
        }
      ctx.provide("test-plugin", { ping: () => "pong" });
      ctx.emit("test-plugin/ready", { ok: true });
    },
  });
  t.after(() => h.dispose());
  assert.equal(errors.length, 4);
  assert.equal(
    await h.service<{ ping(): Promise<string> }>("test-plugin").ping(),
    "pong",
  );
  assert.ok(h.events.some((event) => event.name === "test-plugin/ready"));
});

test("routes are served while active and return 503 after the plugin stops", async (t) => {
  const h = await createTestHarness({
    apply(ctx) {
      ctx.routes.get("/hello", (c) => c.json({ hello: ctx.plugin.id }));
      ctx.routes.get("/broken", () => {
        throw new Error("route failure");
      });
    },
  });
  t.after(() => h.dispose());
  const ok = await h.request("GET", "/hello");
  assert.deepEqual(await ok.json(), { hello: "test-plugin" });
  const broken = await h.request("GET", "/broken");
  assert.equal(broken.status, 500);
  assert.equal((await broken.json()).code, "internal");
  await h.host.setEnabled(h.pluginId, false);
  assert.equal((await h.request("GET", "/hello")).status, 503);
});

test("only exposed service methods are callable from browsers", async (t) => {
  const h = await createTestHarness({
    provides: ["test-plugin"],
    apply(ctx) {
      ctx.provide(
        "test-plugin",
        (caller) => ({
          whoami: () => caller,
          secret: () => "hidden",
        }),
        { expose: ["whoami"] },
      );
    },
  });
  t.after(() => h.dispose());
  assert.deepEqual(await h.callExposed("test-plugin", "whoami"), {
    kind: "browser",
    pluginId: "test-plugin",
  });
  await assert.rejects(
    h.callExposed("test-plugin", "secret"),
    /does not expose/,
  );
});

test("a stopped provider's facade rejects with service-unavailable", async (t) => {
  let facade: { value(): Promise<number> } | null = null;
  const h = await createTestHarness(
    {
      inject: { optional: ["value-source"] },
      apply(ctx) {
        facade = (ctx.get("value-source") as typeof facade) ?? facade;
      },
    },
    {
      builtin: true,
      plugins: [
        {
          id: "value-provider",
          definition: {
            provides: ["value-source"],
            apply(ctx) {
              ctx.provide("value-source", { value: () => 7 });
            },
          },
        },
      ],
    },
  );
  t.after(() => h.dispose());
  const first = facade!;
  assert.equal(await first.value(), 7);
  await h.host.setEnabled("value-provider", false);
  await assert.rejects(
    first.value(),
    (error: { code?: string }) => error.code === "service-unavailable",
  );
});

test("child plugins activate when their own injects exist and stop with the parent", async (t) => {
  const log: string[] = [];
  const h = await createTestHarness({
    apply(ctx) {
      log.push("parent");
      ctx.child({
        inject: ["lease"],
        apply(child) {
          log.push("child up");
          child.effect(() => () => {
            log.push("child down");
          });
        },
      });
    },
  });
  t.after(() => h.dispose());
  await h.host.reconcile();
  assert.deepEqual(log, ["parent", "child up"]);
  await h.host.setEnabled(h.pluginId, false);
  assert.deepEqual(log, ["parent", "child up", "child down"]);
});

test("without the runner lease, automation that injects lease never starts", async (t) => {
  let started = false;
  const h = await createTestHarness(
    {
      inject: ["lease"],
      apply() {
        started = true;
      },
    },
    { runner: false },
  );
  t.after(() => h.dispose());
  assert.equal(started, false);
  assert.equal(await h.state(), "waiting");
});

test("config is parsed on activation and a config change restarts the plugin", async (t) => {
  const seen: unknown[] = [];
  const h = await createTestHarness(
    {
      config: {
        parse(input) {
          const value = (input ?? { mode: "default" }) as { mode: string };
          if (typeof value.mode !== "string")
            throw new Error("mode must be a string");
          return value;
        },
      },
      apply(_ctx, config) {
        seen.push(config);
      },
    },
    { config: { mode: "first" } },
  );
  t.after(() => h.dispose());
  await h.host.setConfig(h.pluginId, { mode: "second" });
  assert.deepEqual(seen, [{ mode: "first" }, { mode: "second" }]);
  // Reviewed changes cannot replace a newer value or break a running plugin.
  await assert.rejects(
    h.host.setConfig(h.pluginId, { mode: "stale" }, { mode: "first" }),
    { code: "conflict" },
  );
  await assert.rejects(
    h.host.setConfig(h.pluginId, { mode: 3 }, { mode: "second" }),
    { code: "invalid-input" },
  );
  assert.deepEqual(await h.host.getConfig(h.pluginId), { mode: "second" });
  assert.equal(await h.state(), "active");
  assert.equal(seen.length, 2);
  await h.host.setConfig(h.pluginId, { mode: 3 });
  assert.equal(await h.state(), "failed");
});

test("toggles, statuses, toasts and pushes are recorded per plugin", async (t) => {
  let ctxRef: PluginContext | null = null;
  const h = await createTestHarness({
    apply(ctx) {
      ctxRef = ctx;
    },
  });
  t.after(() => h.dispose());
  const ctx = ctxRef!;
  await h.toggle("thread-1", true);
  assert.equal(await ctx.ui.toggles.isOn("thread-1"), true);
  assert.deepEqual(await ctx.ui.toggles.list(), ["thread-1"]);
  await ctx.ui.status.set("thread-1", { phase: "waiting", reason: "Soon" });
  assert.equal((await h.statuses())["thread-1"].phase, "waiting");
  ctx.ui.toast({ level: "info", title: "Hello" });
  ctx.ui.push("progress", { done: 1 });
  assert.equal(h.toasts().length, 1);
  assert.deepEqual(h.pushes(), [
    { pluginId: "test-plugin", topic: "progress", payload: { done: 1 } },
  ]);
  await h.toggle("thread-1", false);
  assert.deepEqual(await h.statuses(), {});
  await assert.rejects(
    ctx.ui.status.set("thread-2", { phase: "", reason: "" }),
    /phase/,
  );
});

test("storage, secrets and dataDir are private per plugin", async (t) => {
  let ctxRef: PluginContext | null = null;
  const h = await createTestHarness({
    apply(ctx) {
      ctxRef = ctx;
    },
  });
  t.after(() => h.dispose());
  const ctx = ctxRef!;
  const rev = await ctx.storage.set("settings", { a: 1 });
  await assert.rejects(
    ctx.storage.set("settings", { a: 2 }, { ifRev: rev - 1 }),
    /./,
  );
  assert.deepEqual((await ctx.storage.get("settings"))?.value, { a: 1 });
  await ctx.secrets.set("token", "s3cret");
  assert.deepEqual(await ctx.secrets.names(), ["token"]);
  assert.match(ctx.dataDir, /plugin-data[\\/]test-plugin[\\/]files$/);
});

test("timers stop when the plugin stops and intervals never overlap", async (t) => {
  let ticks = 0;
  let concurrent = 0;
  let maxConcurrent = 0;
  const h = await createTestHarness({
    apply(ctx) {
      ctx.setInterval(async () => {
        concurrent++;
        maxConcurrent = Math.max(maxConcurrent, concurrent);
        ticks++;
        await wait(25);
        concurrent--;
      }, 5);
    },
  });
  t.after(() => h.dispose());
  await wait(80);
  await h.host.setEnabled(h.pluginId, false);
  const after = ticks;
  await wait(40);
  assert.equal(ticks, after);
  assert.equal(maxConcurrent, 1);
});

test("a plugin's toggle default covers sessions without a choice of their own", async (t) => {
  let ctxRef: PluginContext | null = null;
  const h = await createTestHarness({
    apply(ctx) {
      ctxRef = ctx;
    },
  });
  t.after(() => h.dispose());
  const ctx = ctxRef!;
  assert.equal(await ctx.ui.toggles.defaultOn(), false);
  await h.toggle("chosen-on", true);
  await h.toggle("chosen-off", false);

  const before = h.events.length;
  await ctx.ui.toggles.setDefault(true);
  assert.equal(await ctx.ui.toggles.defaultOn(), true);
  assert.equal(await ctx.ui.toggles.isOn("any-session"), true);
  // A session's own choice wins.
  assert.equal(await ctx.ui.toggles.isOn("chosen-off"), false);
  assert.equal(await ctx.ui.toggles.isOn("chosen-on"), true);
  assert.deepEqual(await ctx.ui.toggles.list(), ["chosen-on"]);
  const changed = h.events.slice(before);
  assert.deepEqual(
    changed.map((event) => [event.name, event.payload, event.client]),
    [
      [
        "plugin/toggle-default-changed",
        { pluginId: "test-plugin", enabled: true },
        true,
      ],
    ],
  );
  // Setting the same default again publishes nothing.
  await ctx.ui.toggles.setDefault(true);
  assert.equal(h.events.length, before + 1);

  // Turning the default off clears the status of sessions now off only.
  await ctx.ui.status.set("any-session", { phase: "waiting", reason: "A" });
  await ctx.ui.status.set("chosen-on", { phase: "waiting", reason: "B" });
  await ctx.ui.toggles.setDefault(false);
  assert.equal(await ctx.ui.toggles.isOn("any-session"), false);
  assert.equal(await ctx.ui.toggles.isOn("chosen-on"), true);
  assert.deepEqual(Object.keys(await h.statuses()), ["chosen-on"]);
  await assert.rejects(
    ctx.ui.toggles.setDefault("yes" as unknown as boolean),
    /true or false/,
  );
});
