import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Hono } from "hono";
import { FirstMessageJobs } from "../../api/plugins/first-message";
import { PluginHost, type BuiltinPlugin } from "../../api/plugins/host";
import {
  pluginSseBatch,
  registerPluginRoutes,
  watchPluginClientEvents,
} from "../../api/plugins/http-routes";
import type {
  PluginEventsResponse,
  PluginListResponse,
} from "../../api/plugins/http-types";
import { PluginLogs } from "../../api/plugins/logs";
import {
  installPluginPackage,
  parsePluginUpload,
} from "../../api/plugins/package";
import type { PluginDefinition } from "../../api/plugins/types";
import { testPluginUuid } from "./test-utils";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function builtin(
  id: string,
  definition: PluginDefinition<any>,
  overrides: Partial<BuiltinPlugin> = {},
): BuiltinPlugin {
  return {
    manifest: {
      id,
      uuid: testPluginUuid(id),
      name: id,
      version: "1.0.0",
      description: id,
    },
    definition,
    canDisable: true,
    defaultEnabled: true,
    hasClient: false,
    ...overrides,
  };
}

interface Setup {
  home: string;
  deckDir: string;
  host: PluginHost;
  app: Hono;
  call(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: any; text: string }>;
}

async function setup(
  t: test.TestContext,
  builtins: BuiltinPlugin[] = [],
  options: {
    callWaitMs?: number;
    /** Global plugins in `<home>/codex-deck/global`, and the other homes. */
    global?: { homes?: Array<{ id: string; label: string; path: string }> };
  } = {},
): Promise<Setup> {
  const home = await mkdtemp(join(tmpdir(), "plugins-http-"));
  const deckDir = join(home, "codex-deck");
  const host = new PluginHost({
    home: { id: "main", path: home, label: "Test", isMain: true },
    deckDir,
    builtins,
    ...(options.global ? { global: { deckDir: join(deckDir, "global") } } : {}),
    watch: false,
    runnerLock: false,
    logs: new PluginLogs({ console: false }),
    timing: { retryBaseMs: 10, retryMaxMs: 50 },
  });
  await host.start();
  const firstMessage = new FirstMessageJobs(host);
  t.after(async () => {
    firstMessage.dispose();
    await host.stop();
    await rm(home, { recursive: true, force: true });
  });
  const app = new Hono();
  registerPluginRoutes(app, {
    host,
    firstMessage,
    deckDir,
    homeId: "main",
    callWaitMs: options.callWaitMs,
    ...(options.global
      ? {
          homes: () => [
            { id: "main", label: "Main", path: home },
            ...(options.global?.homes ?? []),
          ],
        }
      : {}),
  });
  return {
    home,
    deckDir,
    host,
    app,
    async call(method, path, body) {
      const response = await app.request(`/api/plugins${path}`, {
        method,
        ...(body === undefined
          ? {}
          : {
              body: JSON.stringify(body),
              headers: { "content-type": "application/json" },
            }),
      });
      const text = await response.text();
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
      return { status: response.status, body: parsed, text };
    },
  };
}

function packageFiles(version: string, marker: string) {
  const files: Record<string, string> = {
    "plugin.json": JSON.stringify({
      id: "pkg-demo",
      uuid: testPluginUuid("pkg-demo"),
      name: "Package demo",
      version,
      description: "A package plugin used in tests.",
      server: "server.mjs",
      client: "client.mjs",
    }),
    "server.mjs": `export default {
  provides: ["pkg-demo"],
  apply(ctx) {
    ctx.logger.info("started ${marker}");
    ctx.provide("pkg-demo", { version: () => "${marker}" }, { expose: ["version"] });
    ctx.routes.get("/info", (c) => c.json({ marker: "${marker}" }));
  },
};
`,
    "client.mjs": `export default { apply() {} }; // client ${marker}\n`,
    "assets/logo.svg": `<svg xmlns="http://www.w3.org/2000/svg"><!-- ${marker} --></svg>`,
  };
  return Object.entries(files).map(([path, content]) => ({
    path,
    contentBase64: Buffer.from(content).toString("base64"),
  }));
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

test("GET / lists plugins with state, runner, cursor and session UI", async (t) => {
  const s = await setup(t, [
    builtin("alpha.test", { apply() {} }),
    builtin("beta.test", null as never, { definition: null, hasClient: true }),
  ]);
  await s.host.ui.setToggle("alpha.test", "thread-1", true);
  await s.host.ui.setToggle("alpha.test", "thread-2", false);
  await s.host.ui.setToggleDefault("alpha.test", true);
  await s.host.ui.setStatus("alpha.test", "thread-1", {
    phase: "waiting",
    reason: "Retrying soon",
  });
  const { status, body } = await s.call("GET", "");
  assert.equal(status, 200);
  const list = body as PluginListResponse;
  assert.equal(list.homeId, "main");
  assert.match(list.cursor, /:\d+$/);
  assert.deepEqual(
    list.plugins.map((plugin) => [plugin.info.id, plugin.state.kind]),
    [
      ["alpha.test", "active"],
      ["beta.test", "active"],
    ],
  );
  assert.equal(list.runner.holder, true);
  assert.deepEqual(list.packageErrors, []);
  assert.deepEqual(Object.keys(list.sessionUi).sort(), [
    "alpha.test",
    "beta.test",
  ]);
  assert.deepEqual(list.sessionUi["alpha.test"].toggles, ["thread-1"]);
  assert.deepEqual(list.sessionUi["alpha.test"].off, ["thread-2"]);
  assert.equal(list.sessionUi["alpha.test"].defaultOn, true);
  assert.equal(
    list.sessionUi["alpha.test"].statuses["thread-1"].reason,
    "Retrying soon",
  );
  assert.deepEqual(list.sessionUi["beta.test"], {
    toggles: [],
    off: [],
    defaultOn: false,
    followers: [],
    statuses: {},
  });
});

test("installing a package activates it; reinstalling reloads; uninstalling removes everything", async (t) => {
  const s = await setup(t);
  const installed = await s.call("POST", "/install", {
    files: packageFiles("1.0.0", "v1"),
  });
  assert.equal(installed.status, 200, installed.text);
  assert.equal(installed.body.plugin.info.id, "pkg-demo");
  assert.equal(installed.body.plugin.info.source, "package");
  assert.equal(installed.body.plugin.state.kind, "active");
  assert.equal(installed.body.plugin.hasClient, true);

  const client = await s.call("GET", "/pkg-demo/client");
  assert.equal(client.status, 200);
  assert.match(client.body.code, /client v1/);
  assert.equal(client.body.rev, installed.body.plugin.clientRev);
  const version = await s.call("POST", "/services/pkg-demo/version", {});
  assert.deepEqual(version.body, { done: true, result: "v1" });
  const asset = await s.call("GET", "/pkg-demo/assets/assets/logo.svg");
  assert.equal(asset.body.mime, "image/svg+xml");
  assert.match(Buffer.from(asset.body.base64, "base64").toString(), /v1/);
  const route = await s.call("GET", "/pkg-demo/routes/info");
  assert.deepEqual(route.body, { marker: "v1" });

  const reinstalled = await s.call("POST", "/install", {
    files: packageFiles("1.1.0", "v2"),
  });
  assert.equal(reinstalled.status, 200, reinstalled.text);
  assert.equal(reinstalled.body.plugin.info.version, "1.1.0");
  assert.equal(reinstalled.body.plugin.state.kind, "active");
  assert.notEqual(reinstalled.body.plugin.clientRev, client.body.rev);
  assert.match((await s.call("GET", "/pkg-demo/client")).body.code, /v2/);
  assert.deepEqual(
    (await s.call("POST", "/services/pkg-demo/version", {})).body,
    { done: true, result: "v2" },
  );

  await s.call("PUT", "/pkg-demo/config", { config: { keep: true } });
  await s.call("PUT", "/pkg-demo/secrets", { secrets: { token: "x" } });
  const dataDir = join(s.deckDir, "plugin-data", "pkg-demo");
  assert.ok(await exists(dataDir));
  const removed = await s.call("DELETE", "/pkg-demo");
  assert.deepEqual(removed.body, { ok: true });
  assert.equal(await exists(join(s.deckDir, "plugins", "pkg-demo")), false);
  assert.equal(await exists(dataDir), false);
  assert.equal(
    await exists(join(s.deckDir, "plugin-cache", "pkg-demo")),
    false,
  );
  assert.equal((await s.host.registry.read())["pkg-demo"], undefined);
  const list = (await s.call("GET", "")).body as PluginListResponse;
  assert.equal(
    list.plugins.some((plugin) => plugin.info.id === "pkg-demo"),
    false,
  );
  assert.equal(
    (await s.call("POST", "/services/pkg-demo/version", {})).status,
    503,
  );
  assert.equal((await s.call("DELETE", "/pkg-demo")).status, 404);
});

test("a large binary plugin asset round-trips without exhausting the regexp stack", () => {
  const files = packageFiles("1.0.0", "v1");
  const bytes = Buffer.alloc(7 * 1024 * 1024, 0xff);
  const asset = {
    path: "assets/model.bin",
    contentBase64: bytes.toString("base64"),
  };
  const upload = parsePluginUpload([...files, asset]);
  assert.ok(upload.files.at(-1)?.bytes.equals(bytes));
  for (const contentBase64 of [
    "ab",
    "ab=",
    "a===",
    "aa=a",
    "aa==aaaa",
    "ab c",
  ]) {
    assert.throws(
      () => parsePluginUpload([...files, { ...asset, contentBase64 }]),
      /valid base64/,
    );
  }
});

test(
  "Windows plugin updates survive another process briefly holding the folder open",
  {
    skip: process.platform !== "win32",
  },
  async (t) => {
    const s = await setup(t);
    const install = (version: string) =>
      installPluginPackage(
        s.deckDir,
        parsePluginUpload(packageFiles(version, version)),
      );
    const { dir } = await install("1.0.0");
    const reader = spawn(
      process.execPath,
      ["-e", "process.stdin.resume(); console.log('ready')"],
      {
        cwd: dir,
        windowsHide: true,
      },
    );
    const closed = once(reader, "close");
    try {
      await once(reader.stdout, "data");
      const release = setTimeout(() => reader.stdin.end(), 100);
      try {
        const updated = await install("1.0.1");
        assert.equal(updated.replaced, true);
        assert.match(
          await readFile(join(dir, "server.mjs"), "utf8"),
          /started 1\.0\.1/,
        );
      } finally {
        clearTimeout(release);
      }
    } finally {
      reader.stdin.end();
      await closed;
    }
  },
);

test("install rejects invalid packages and reserved ids", async (t) => {
  const s = await setup(t, [builtin("codex-deck.core", { apply() {} })]);
  const traversal = await s.call("POST", "/install", {
    files: [
      ...packageFiles("1.0.0", "v1"),
      { path: "../escape.txt", contentBase64: "" },
    ],
  });
  assert.equal(traversal.status, 400);
  assert.equal(traversal.body.code, "invalid-input");

  const withManifest = (manifest: Record<string, unknown>) => ({
    files: [
      {
        path: "plugin.json",
        contentBase64: Buffer.from(
          JSON.stringify({
            uuid: testPluginUuid(String(manifest.id)),
            name: "X",
            version: "1.0.0",
            description: "X",
            ...manifest,
          }),
        ).toString("base64"),
      },
    ],
  });
  assert.equal(
    (await s.call("POST", "/install", withManifest({ id: "codex-deck.core" })))
      .status,
    400,
  );
  assert.equal(
    (await s.call("POST", "/install", withManifest({ id: "events" }))).status,
    400,
  );
  assert.equal(
    (
      await s.call(
        "POST",
        "/install",
        withManifest({ id: "ok-id", server: "missing.mjs" }),
      )
    ).status,
    400,
  );
  assert.equal(
    (await s.call("POST", "/install", { files: [] })).body.code,
    "invalid-input",
  );
  assert.equal((await s.call("DELETE", "/codex-deck.core")).status, 403);
});

test("enabled and restart drive the plugin lifecycle", async (t) => {
  let applies = 0;
  const s = await setup(t, [
    builtin("life.test", {
      apply() {
        applies += 1;
      },
    }),
    builtin("required.test", { apply() {} }, { canDisable: false }),
  ]);
  assert.equal(applies, 1);
  const state = async () =>
    ((await s.call("GET", "")).body as PluginListResponse).plugins.find(
      (plugin) => plugin.info.id === "life.test",
    )!;

  assert.deepEqual(
    (await s.call("POST", "/life.test/enabled", { enabled: false })).body,
    { ok: true },
  );
  assert.equal((await state()).state.kind, "disabled");
  assert.equal((await state()).enabled, false);
  await s.call("POST", "/life.test/enabled", { enabled: true });
  assert.equal((await state()).state.kind, "active");
  assert.equal(applies, 2);

  assert.deepEqual((await s.call("POST", "/life.test/restart")).body, {
    ok: true,
  });
  assert.equal(applies, 3);
  assert.equal((await state()).state.kind, "active");

  const required = await s.call("POST", "/required.test/enabled", {
    enabled: false,
  });
  assert.equal(required.status, 403);
  assert.equal(required.body.code, "not-permitted");
  assert.equal(
    (await s.call("POST", "/life.test/enabled", { enabled: "no" })).status,
    400,
  );
  assert.equal((await s.call("POST", "/nope/restart")).status, 404);
});

test("logs are listed after a cursor", async (t) => {
  const s = await setup(t, [
    builtin("log.test", {
      apply(ctx) {
        ctx.logger.info("hello from apply");
      },
    }),
  ]);
  const first = await s.call("GET", "/log.test/logs");
  assert.equal(first.status, 200);
  assert.ok(
    first.body.entries.some(
      (entry: { message: string }) => entry.message === "hello from apply",
    ),
  );
  assert.equal(typeof first.body.cursor, "number");
  const after = await s.call(
    "GET",
    `/log.test/logs?after=${first.body.cursor}`,
  );
  assert.deepEqual(after.body.entries, []);
  assert.equal(after.body.cursor, first.body.cursor);
});

test("source lists package files and serves text files inside the package only", async (t) => {
  const s = await setup(t, [builtin("core.test", { apply() {} })]);
  await s.call("POST", "/install", { files: packageFiles("1.0.0", "v1") });
  const listing = await s.call("GET", "/pkg-demo/source");
  assert.equal(listing.status, 200);
  assert.equal(listing.body.manifest.id, "pkg-demo");
  const paths = listing.body.files.map((file: { path: string }) => file.path);
  assert.deepEqual(paths, [
    "assets/logo.svg",
    "client.mjs",
    "plugin.json",
    "server.mjs",
  ]);
  const server = listing.body.files.find(
    (file: { path: string }) => file.path === "server.mjs",
  );
  assert.ok(server.size > 0);

  const file = await s.call("GET", "/pkg-demo/source?path=server.mjs");
  assert.equal(file.status, 200);
  assert.equal(file.body.path, "server.mjs");
  assert.match(file.body.text, /ctx\.provide/);

  for (const path of [
    "../../plugin-registry.json",
    "/etc/passwd",
    "assets/../plugin.json",
    "missing.txt",
  ]) {
    const response = await s.call(
      "GET",
      `/pkg-demo/source?path=${encodeURIComponent(path)}`,
    );
    assert.equal(response.status, 404, path);
  }
  assert.equal((await s.call("GET", "/core.test/source")).status, 404);
  assert.equal((await s.call("GET", "/core.test/client")).status, 404);
});

test("config round-trips and restarts the plugin with the new value", async (t) => {
  const seen: unknown[] = [];
  const s = await setup(t, [
    builtin("config.test", {
      apply(_ctx, config) {
        seen.push(config ?? null);
      },
    }),
  ]);
  assert.deepEqual((await s.call("GET", "/config.test/config")).body, {
    config: null,
  });
  const put = await s.call("PUT", "/config.test/config", {
    config: { mode: "fast", level: 2 },
  });
  assert.deepEqual(put.body, { config: { mode: "fast", level: 2 } });
  assert.deepEqual((await s.call("GET", "/config.test/config")).body, {
    config: { mode: "fast", level: 2 },
  });
  assert.deepEqual(seen, [null, { mode: "fast", level: 2 }]);
  await s.call("PUT", "/config.test/config", { config: null });
  assert.deepEqual(seen, [null, { mode: "fast", level: 2 }, null]);
  assert.equal((await s.call("GET", "/missing/config")).status, 404);
});

test("secrets are write-only over HTTP", async (t) => {
  let read: string | undefined;
  const s = await setup(t, [
    builtin("secret.test", {
      provides: ["secret-probe"],
      apply(ctx) {
        ctx.provide(
          "secret-probe",
          {
            read: async () => {
              read = await ctx.secrets.get("apiKey");
              return true;
            },
          },
          { expose: ["read"] },
        );
      },
    }),
  ]);
  const put = await s.call("PUT", "/secret.test/secrets", {
    secrets: { apiKey: "sk-very-secret", other: "value-2" },
  });
  assert.deepEqual(put.body, { names: ["apiKey", "other"] });
  const get = await s.call("GET", "/secret.test/secrets");
  assert.deepEqual(get.body, { names: ["apiKey", "other"] });
  assert.equal(get.text.includes("sk-very-secret"), false);
  await s.call("POST", "/services/secret-probe/read", {});
  assert.equal(read, "sk-very-secret");

  const cleared = await s.call("PUT", "/secret.test/secrets", {
    secrets: { other: null },
  });
  assert.deepEqual(cleared.body, { names: ["apiKey"] });
  assert.equal(
    (
      await s.call("PUT", "/secret.test/secrets", {
        secrets: { "bad name!": "x" },
      })
    ).status,
    400,
  );
  assert.equal(
    (await s.call("PUT", "/secret.test/secrets", { secrets: { a: 1 } })).status,
    400,
  );
  assert.equal((await s.call("GET", "/nope/secrets")).status, 404);
});

test("toggle records the manual action and status actions reach only the owner", async (t) => {
  const received: Array<{ plugin: string; payload: unknown }> = [];
  const listener = (plugin: string): PluginDefinition =>
    ({
      apply(ctx) {
        ctx.on("ui/status-action", (payload) => {
          received.push({ plugin, payload });
        });
      },
    }) as PluginDefinition;
  const s = await setup(t, [
    builtin("owner.test", listener("owner.test")),
    builtin("other.test", listener("other.test")),
  ]);
  const cursor = s.host.bus.cursor();
  const toggled = await s.call("POST", "/owner.test/toggle", {
    threadId: "thread-9",
    enabled: true,
  });
  assert.deepEqual(toggled.body, { ok: true });
  assert.equal(await s.host.ui.isOn("owner.test", "thread-9"), true);
  const events = s.host.bus.recent({ after: cursor }).events;
  const names = events.map((event) => event.name);
  assert.deepEqual(names, ["session/manual-action", "plugin/toggle-changed"]);
  assert.deepEqual(events[0].payload, {
    threadId: "thread-9",
    kind: "plugin-toggle",
  });
  assert.equal(events[0].client, false);
  assert.equal(events[1].client, true);
  const list = (await s.call("GET", "")).body as PluginListResponse;
  assert.deepEqual(list.sessionUi["owner.test"].toggles, ["thread-9"]);

  const action = await s.call("POST", "/owner.test/status-action", {
    threadId: "thread-9",
    actionId: "retry-now",
  });
  assert.deepEqual(action.body, { ok: true });
  await s.host.bus.idle();
  assert.deepEqual(received, [
    {
      plugin: "owner.test",
      payload: { threadId: "thread-9", actionId: "retry-now" },
    },
  ]);
  assert.equal(
    (
      await s.call("POST", "/ghost.test/status-action", {
        threadId: "t",
        actionId: "a",
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await s.call("POST", "/ghost.test/toggle", {
        threadId: "t",
        enabled: true,
      })
    ).status,
    404,
  );
  assert.equal(
    (await s.call("POST", "/owner.test/toggle", { enabled: true })).status,
    400,
  );
});

test("service calls reach exposed methods only, as a browser caller", async (t) => {
  const s = await setup(t, [
    builtin("svc.test", {
      provides: ["echo"],
      apply(ctx) {
        ctx.provide(
          "echo",
          (caller) => ({
            ping: (params: unknown) => ({ params, caller }),
            hidden: () => "nope",
            fail: () => {
              throw Object.assign(new Error("Bad things."), {
                code: "conflict",
              });
            },
          }),
          { expose: ["ping", "fail"] },
        );
      },
    }),
  ]);
  const ping = await s.call("POST", "/services/echo/ping", {
    params: { a: 1 },
    pluginId: "some.plugin",
  });
  assert.equal(ping.status, 200);
  assert.deepEqual(ping.body, {
    done: true,
    result: {
      params: { a: 1 },
      caller: { kind: "browser", pluginId: "some.plugin" },
    },
  });
  const hidden = await s.call("POST", "/services/echo/hidden", {});
  assert.equal(hidden.status, 403);
  assert.equal(hidden.body.code, "not-permitted");
  const fail = await s.call("POST", "/services/echo/fail", {});
  assert.equal(fail.status, 409);
  assert.deepEqual(fail.body, { error: "Bad things.", code: "conflict" });
  const missing = await s.call("POST", "/services/nothing/ping", {});
  assert.equal(missing.status, 503);
});

test("a slow call becomes a job; jobs long-poll and cancel aborts the call", async (t) => {
  let release: (value: string) => void = () => {};
  const observed: { signal: AbortSignal | null } = { signal: null };
  const s = await setup(
    t,
    [
      builtin("slow.test", {
        provides: ["slow"],
        apply(ctx) {
          ctx.provide(
            "slow",
            {
              later: () =>
                new Promise<string>((resolve) => {
                  release = resolve;
                }),
              forever: (_params: unknown, options: { signal: AbortSignal }) =>
                new Promise((_resolve, reject) => {
                  observed.signal = options.signal;
                  options.signal.addEventListener("abort", () =>
                    reject(options.signal.reason),
                  );
                }),
            },
            { expose: ["later", "forever"] },
          );
        },
      }),
    ],
    { callWaitMs: 30 },
  );
  // A caller may ask for a shorter wait (a relay with a short timeout), not a
  // longer one: the call becomes a job either way.
  const asked = await s.call("POST", "/services/slow/forever?waitMs=0", {});
  assert.equal(asked.status, 202);
  await s.call("DELETE", `/jobs/${asked.body.jobId}`);
  const capped = Date.now();
  const longer = await s.call(
    "POST",
    "/services/slow/forever?waitMs=20000",
    {},
  );
  assert.equal(longer.status, 202);
  assert.ok(Date.now() - capped < 2_000);
  await s.call("DELETE", `/jobs/${longer.body.jobId}`);
  const started = await s.call("POST", "/services/slow/later", {});
  assert.equal(started.status, 202);
  assert.equal(started.body.done, false);
  const jobId = started.body.jobId as string;
  assert.deepEqual((await s.call("GET", `/jobs/${jobId}`)).body, {
    done: false,
  });
  setTimeout(() => release("finally"), 30);
  const polled = await s.call("GET", `/jobs/${jobId}?waitMs=5000`);
  assert.deepEqual(polled.body, { done: true, result: "finally" });

  const forever = await s.call("POST", "/services/slow/forever", {});
  assert.equal(forever.status, 202);
  assert.ok(observed.signal);
  assert.equal(observed.signal!.aborted, false);
  const canceled = await s.call("DELETE", `/jobs/${forever.body.jobId}`);
  assert.deepEqual(canceled.body, { ok: true });
  assert.equal(observed.signal!.aborted, true);
  const after = await s.call("GET", `/jobs/${forever.body.jobId}`);
  assert.equal(after.body.done, true);
  assert.equal(after.body.code, "canceled");
  assert.equal((await s.call("GET", "/jobs/unknown-job")).status, 404);
  assert.equal((await s.call("DELETE", "/jobs/unknown-job")).status, 404);
});

test("events long-poll returns client events only and resets foreign cursors", async (t) => {
  const s = await setup(t, [builtin("ev.test", { apply() {} })]);
  const start = ((await s.call("GET", "")).body as PluginListResponse).cursor;
  s.host.bus.publish("turn/completed", { threadId: "t" }, { client: false });
  s.host.ui.toast("ev.test", { level: "info", title: "Hello" });
  const immediate = (await s.call("GET", `/events?since=${start}`))
    .body as PluginEventsResponse;
  assert.deepEqual(
    immediate.events.map((event) => event.name),
    ["ui/toast"],
  );
  assert.equal(immediate.reset, false);
  assert.equal(immediate.cursor, s.host.bus.cursor());

  const pending = s.call(
    "GET",
    `/events?since=${encodeURIComponent(immediate.cursor)}&waitMs=3000`,
  );
  await wait(20);
  s.host.bus.publish("thread/status-changed", { threadId: "t", status: "x" });
  await wait(20);
  s.host.ui.push("ev.test", "topic", { n: 1 });
  const waited = (await pending).body as PluginEventsResponse;
  assert.deepEqual(
    waited.events.map((event) => event.name),
    ["ui/push"],
  );

  const quiet = Date.now();
  const timeout = (
    await s.call("GET", `/events?since=${waited.cursor}&waitMs=50`)
  ).body as PluginEventsResponse;
  assert.ok(Date.now() - quiet >= 40);
  assert.deepEqual(timeout.events, []);
  assert.equal(timeout.reset, false);

  const foreign = (await s.call("GET", "/events?since=other-epoch:3"))
    .body as PluginEventsResponse;
  assert.equal(foreign.reset, true);
  assert.deepEqual(foreign.events, []);
  assert.equal(foreign.cursor, s.host.bus.cursor());

  // The SSE helpers share the same filter.
  assert.deepEqual(pluginSseBatch(s.host, undefined).events, []);
  const batches: PluginEventsResponse[] = [];
  const stop = watchPluginClientEvents(s.host, s.host.bus.cursor(), (batch) =>
    batches.push(batch),
  );
  s.host.bus.publish("item/completed", { threadId: "t" });
  s.host.ui.toast("ev.test", { level: "success", title: "Done" });
  await s.host.bus.idle();
  stop();
  assert.deepEqual(
    batches.flatMap((batch) => batch.events.map((event) => event.name)),
    ["ui/toast"],
  );
});

test("plugin routes strip the prefix and answer 503 while the plugin is inactive", async (t) => {
  const s = await setup(t, [
    builtin("web.test", {
      apply(ctx) {
        ctx.routes.get("/", (c) => c.json({ root: true }));
        ctx.routes.get("/hello/:name", (c) =>
          c.json({
            path: c.req.path,
            name: c.req.param("name"),
            q: c.req.query("q"),
            header: c.req.header("x-test"),
          }),
        );
        ctx.routes.post("/echo", async (c) => c.json(await c.req.json()));
      },
    }),
    builtin("quiet.test", { apply() {} }),
  ]);
  const hello = await s.app.request(
    "/api/plugins/web.test/routes/hello/ada?q=1",
    { headers: { "x-test": "yes" } },
  );
  assert.equal(hello.status, 200);
  assert.deepEqual(await hello.json(), {
    path: "/hello/ada",
    name: "ada",
    q: "1",
    header: "yes",
  });
  const root = await s.app.request("/api/plugins/web.test/routes");
  assert.deepEqual(await root.json(), { root: true });
  const echo = await s.call("POST", "/web.test/routes/echo", { value: 42 });
  assert.deepEqual(echo.body, { value: 42 });
  assert.equal((await s.call("GET", "/quiet.test/routes/x")).status, 503);
  assert.equal((await s.call("GET", "/ghost.test/routes/x")).status, 404);

  await s.call("POST", "/web.test/enabled", { enabled: false });
  const disabled = await s.call("GET", "/web.test/routes/hello/ada");
  assert.equal(disabled.status, 503);
  assert.equal(disabled.body.code, "service-unavailable");
});

test("first-message endpoints start, read and cancel jobs", async (t) => {
  let release: () => void = () => {};
  const s = await setup(t, [
    builtin("fm.test", {
      apply(ctx) {
        ctx.transform(
          "session/before-first-message",
          async (draft, meta) => {
            meta.progress("thinking");
            await new Promise<void>((resolve) => {
              release = resolve;
              meta.signal.addEventListener("abort", () => resolve());
            });
            return { ...draft, text: `${draft.text}!` };
          },
          { label: "Preparing" },
        );
      },
    }),
  ]);
  const request = {
    threadId: "thread-1",
    cwd: null,
    model: null,
    effort: null,
    mode: null,
    text: "hello",
    imageCount: 0,
    audioCount: 0,
  };
  const started = await s.call("POST", "/first-message", request);
  assert.equal(started.status, 200);
  assert.deepEqual(started.body.chain, [
    { pluginId: "fm.test", label: "Preparing" },
  ]);
  const jobId = started.body.jobId as string;
  await wait(10);
  const running = await s.call("GET", `/first-message/${jobId}`);
  assert.equal(running.body.state, "running");
  assert.equal(running.body.progress, "thinking");
  release();
  await wait(10);
  const done = await s.call("GET", `/first-message/${jobId}`);
  assert.equal(done.body.state, "done");
  assert.equal(done.body.result.text, "hello!");

  const second = await s.call("POST", "/first-message", request);
  const canceled = await s.call(
    "POST",
    `/first-message/${second.body.jobId}/cancel`,
  );
  assert.equal(canceled.body.state, "canceled");
  assert.equal((await s.call("GET", "/first-message/nope")).status, 404);
  assert.equal(
    (await s.call("POST", "/first-message", { ...request, text: "" })).status,
    400,
  );
});

test("install reads the registry file written by the host", async (t) => {
  const s = await setup(t);
  await s.call("POST", "/install", { files: packageFiles("1.0.0", "v1") });
  await s.call("POST", "/pkg-demo/enabled", { enabled: false });
  const registry = JSON.parse(
    await readFile(join(s.deckDir, "plugin-registry.json"), "utf8"),
  );
  assert.equal(registry.plugins["pkg-demo"].enabled, false);
  const list = (await s.call("GET", "")).body as PluginListResponse;
  const plugin = list.plugins.find((item) => item.info.id === "pkg-demo")!;
  assert.equal(plugin.state.kind, "disabled");
  // A disabled package keeps its files and serves its client module.
  assert.equal((await s.call("GET", "/pkg-demo/client")).status, 200);
});

test("install for all homes uses the global folder; ids may not be shared across scopes", async (t) => {
  const otherHome = await mkdtemp(join(tmpdir(), "plugins-http-other-"));
  t.after(() => rm(otherHome, { recursive: true, force: true }));
  const s = await setup(t, [], {
    global: { homes: [{ id: "other", label: "Other", path: otherHome }] },
  });
  const globalDir = join(s.deckDir, "global");

  const installed = await s.call("POST", "/install", {
    files: packageFiles("1.0.0", "g1"),
    scope: "global",
  });
  assert.equal(installed.status, 200, installed.text);
  assert.equal(installed.body.plugin.info.scope, "global");
  assert.equal(installed.body.plugin.state.kind, "active");
  assert.ok(
    await exists(join(globalDir, "plugins", "pkg-demo", "plugin.json")),
  );
  assert.equal(await exists(join(s.deckDir, "plugins", "pkg-demo")), false);
  assert.match((await s.call("GET", "/pkg-demo/client")).body.code, /g1/);

  // The same id for this home only conflicts with the global plugin.
  const home = await s.call("POST", "/install", {
    files: packageFiles("1.1.0", "h1"),
  });
  assert.equal(home.status, 409, home.text);
  assert.match(home.body.error, /already installed for all Codex homes/);
  assert.equal(await exists(join(s.deckDir, "plugins", "pkg-demo")), false);

  // Importing it for all homes again replaces it there.
  const replaced = await s.call("POST", "/install", {
    files: packageFiles("1.1.0", "g2"),
    scope: "global",
  });
  assert.equal(replaced.status, 200, replaced.text);
  assert.equal(replaced.body.plugin.info.version, "1.1.0");

  // Secrets and data of a global plugin are global.
  await s.call("PUT", "/pkg-demo/secrets", { secrets: { token: "x" } });
  assert.ok(
    await exists(join(globalDir, "plugin-data", "pkg-demo", "secrets.json")),
  );

  // A home's choice to disable it goes when the plugin is uninstalled.
  await s.call("POST", "/pkg-demo/enabled", { enabled: false });
  await mkdir(join(otherHome, "codex-deck"), { recursive: true });
  await writeFile(
    join(otherHome, "codex-deck", "plugin-registry.json"),
    JSON.stringify({ plugins: { "pkg-demo": { enabled: false } } }),
  );
  const removed = await s.call("DELETE", "/pkg-demo");
  assert.deepEqual(removed.body, { ok: true });
  assert.equal(await exists(join(globalDir, "plugins", "pkg-demo")), false);
  assert.equal(await exists(join(globalDir, "plugin-data", "pkg-demo")), false);
  assert.equal((await s.host.registry.read())["pkg-demo"], undefined);
  assert.deepEqual(
    JSON.parse(
      await readFile(
        join(otherHome, "codex-deck", "plugin-registry.json"),
        "utf8",
      ),
    ).plugins,
    {},
  );

  // A home plugin of the id, here or in another home, blocks a global import.
  await mkdir(join(otherHome, "codex-deck", "plugins", "pkg-demo"), {
    recursive: true,
  });
  await writeFile(
    join(otherHome, "codex-deck", "plugins", "pkg-demo", "plugin.json"),
    "{}",
  );
  const blocked = await s.call("POST", "/install", {
    files: packageFiles("1.0.0", "g3"),
    scope: "global",
  });
  assert.equal(blocked.status, 409, blocked.text);
  assert.match(blocked.body.error, /the Codex home Other/);
  assert.equal(await exists(join(globalDir, "plugins", "pkg-demo")), false);

  const local = await s.call("POST", "/install", {
    files: packageFiles("1.0.0", "h2"),
  });
  assert.equal(local.status, 200, local.text);
  assert.equal(local.body.plugin.info.scope, "home");
  const both = await s.call("POST", "/install", {
    files: packageFiles("1.0.0", "g4"),
    scope: "global",
  });
  assert.equal(both.status, 409);
  assert.match(both.body.error, /the Codex homes Main, Other/);
  assert.equal(
    (
      await s.call("POST", "/install", {
        files: packageFiles("1", "x"),
        scope: "all",
      })
    ).status,
    400,
  );
});

test("install for all homes is refused without global plugins", async (t) => {
  const s = await setup(t);
  const refused = await s.call("POST", "/install", {
    files: packageFiles("1.0.0", "g1"),
    scope: "global",
  });
  assert.equal(refused.status, 403, refused.text);
});

test("patch files are read and saved over HTTP, and a stale save is a conflict", async (t) => {
  const s = await setup(t, [builtin("demo", { apply() {} })], { global: {} });
  const read = await s.call("GET", "/patches");
  assert.equal(read.status, 200);
  assert.deepEqual(
    read.body.files.map((file: any) => [file.scope, file.exists]),
    [
      ["global", false],
      ["home", false],
    ],
  );
  const rev = read.body.files[1].rev;
  const text = `{ "plugins": { "demo": { "enabled": false } } }`;
  const saved = await s.call("PUT", "/patches", { scope: "home", text, rev });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.files[1].text, text);
  const list = (await s.call("GET", "")).body as PluginListResponse;
  assert.equal(list.plugins[0].enabled, false);
  assert.ok(list.plugins[0].pins?.enabled?.endsWith("plugins.patch.jsonc"));

  const stale = await s.call("PUT", "/patches", { scope: "home", text, rev });
  assert.equal(stale.status, 409);
  const wrong = await s.call("PUT", "/patches", {
    scope: "home",
    text: "{",
    rev: saved.body.files[1].rev,
  });
  assert.equal(wrong.status, 400);
  const pinned = await s.call("POST", "/demo/enabled", { enabled: true });
  assert.equal(pinned.status, 409);
});

test("a replacement is picked over HTTP and must say it can replace the plugin", async (t) => {
  const s = await setup(t, [
    builtin("demo", { apply() {} }),
    builtin("other", { apply() {} }),
  ]);
  const files = packageFiles("1.0.0", "one");
  const manifest = JSON.parse(
    Buffer.from(files[0].contentBase64, "base64").toString(),
  );
  files[0].contentBase64 = Buffer.from(
    JSON.stringify({ ...manifest, replaces: ["demo"] }),
  ).toString("base64");
  assert.equal((await s.call("POST", "/install", { files })).status, 200);
  const state = async (id: string) =>
    ((await s.call("GET", "")).body as PluginListResponse).plugins.find(
      (plugin) => plugin.info.id === id,
    )!.state;

  const refused = await s.call("POST", "/other/replacement", {
    with: "pkg-demo",
  });
  assert.ok(refused.status >= 400);
  assert.equal(
    (await s.call("POST", "/demo/replacement", { with: "pkg-demo" })).status,
    200,
  );
  assert.deepEqual(await state("demo"), { kind: "replaced", by: "pkg-demo" });
  // Uninstalling the replacement brings the original back.
  assert.equal((await s.call("DELETE", "/pkg-demo")).status, 200);
  assert.equal((await state("demo")).kind, "active");
});

test("POST /:id/enabled supports scope: global while preserving per-home choices", async (t) => {
  const s = await setup(
    t,
    [
      builtin("home.demo", { apply() {} }),
      builtin("global.demo", { apply() {} }, { scope: "global" }),
    ],
    { global: {} },
  );
  const read = async (id: string) =>
    ((await s.call("GET", "")).body as PluginListResponse).plugins.find(
      (plugin) => plugin.info.id === id,
    )!;

  // Reject global toggle on a home plugin and invalid scope values.
  assert.equal(
    (
      await s.call("POST", "/home.demo/enabled", {
        enabled: false,
        scope: "global",
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await s.call("POST", "/global.demo/enabled", {
        enabled: false,
        scope: "all",
      })
    ).status,
    400,
  );

  // Initial snapshot for global plugin exposes globalEnabled and homeEnabled.
  let plugin = await read("global.demo");
  assert.equal(plugin.enabled, true);
  assert.equal(plugin.globalEnabled, true);
  assert.equal(plugin.homeEnabled, true);
  assert.equal((await read("home.demo")).globalEnabled, undefined);

  // Disable globally: homeEnabled stays true while effective enabled is false.
  assert.equal(
    (
      await s.call("POST", "/global.demo/enabled", {
        enabled: false,
        scope: "global",
      })
    ).status,
    200,
  );
  plugin = await read("global.demo");
  assert.equal(plugin.enabled, false);
  assert.equal(plugin.globalEnabled, false);
  assert.equal(plugin.homeEnabled, true);
  assert.equal(plugin.state.kind, "disabled");

  // Record home disable while globally disabled.
  assert.equal(
    (await s.call("POST", "/global.demo/enabled", { enabled: false })).status,
    200,
  );
  plugin = await read("global.demo");
  assert.equal(plugin.enabled, false);
  assert.equal(plugin.globalEnabled, false);
  assert.equal(plugin.homeEnabled, false);

  // Re-enable globally: recorded home disable stays in effect.
  assert.equal(
    (
      await s.call("POST", "/global.demo/enabled", {
        enabled: true,
        scope: "global",
      })
    ).status,
    200,
  );
  plugin = await read("global.demo");
  assert.equal(plugin.enabled, false);
  assert.equal(plugin.globalEnabled, true);
  assert.equal(plugin.homeEnabled, false);

  // Enable in this home: now active.
  assert.equal(
    (await s.call("POST", "/global.demo/enabled", { enabled: true })).status,
    200,
  );
  plugin = await read("global.demo");
  assert.equal(plugin.enabled, true);
  assert.equal(plugin.globalEnabled, true);
  assert.equal(plugin.homeEnabled, true);
  assert.equal(plugin.state.kind, "active");
});
