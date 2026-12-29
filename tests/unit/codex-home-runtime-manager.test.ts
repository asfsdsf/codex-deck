import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodexHomeRuntimeManager } from "../../api/codex-home-runtime-manager";
import type { ResolvedCodexHome } from "../../api/codex-home-registry";
import { testPluginUuid } from "./test-utils";

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function killIfAlive(pid: number | null): void {
  if (pid !== null && isProcessAlive(pid)) {
    process.kill(pid, "SIGKILL");
  }
}

async function waitForFile(path: string, timeoutMs = 10_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await readFile(path, "utf8");
    } catch (error) {
      if (Date.now() > deadline) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
}

/** A runtime fixture that answers every request with its pid. */
function pidRuntimeSource(onSigterm: string): string {
  return [
    'process.on("message", (message) => {',
    '  if (message?.type !== "codex-home-runtime-request") return;',
    "  process.send?.({",
    '    type: "codex-home-runtime-response-start",',
    "    requestId: message.requestId,",
    "    status: 200,",
    '    statusText: "OK",',
    '    headers: [["content-type", "application/json"]],',
    "    hasBody: true,",
    "  });",
    "  process.send?.({",
    '    type: "codex-home-runtime-response-chunk",',
    "    requestId: message.requestId,",
    "    chunkBase64: Buffer.from(JSON.stringify({ pid: process.pid })).toString(",
    '      "base64",',
    "    ),",
    "  });",
    "  process.send?.({",
    '    type: "codex-home-runtime-response-end",',
    "    requestId: message.requestId,",
    "  });",
    "});",
    // Stand-in for file watchers and subprocesses that keep a runtime alive.
    "setInterval(() => {}, 1000);",
    `process.on("SIGTERM", () => { ${onSigterm} });`,
    // Never outlive the test process.
    'process.on("disconnect", () => process.exit(0));',
    'process.send?.({ type: "codex-home-runtime-ready" });',
  ].join("\n");
}

function runtimeHome(root: string): ResolvedCodexHome {
  return {
    id: "work",
    label: "Work",
    path: join(root, "home"),
    isMain: false,
    available: true,
    unavailableReason: null,
  };
}

async function fetchRuntimePid(
  manager: CodexHomeRuntimeManager,
): Promise<number> {
  const response = await manager.fetch(
    "work",
    new Request("http://codex-deck.test/api/pid"),
  );
  assert.equal(response.status, 200);
  return ((await response.json()) as { pid: number }).pid;
}

test("additional Codex home runtime proxies requests to an isolated child", async () => {
  const root = await mkdtemp(join(tmpdir(), "codex-deck-runtime-"));
  const entryPath = join(root, "runtime.mjs");
  await writeFile(
    entryPath,
    [
      "const pendingStreams = new Map();",
      'process.on("message", (message) => {',
      '  if (message?.type === "codex-home-runtime-abort") {',
      "    const finish = pendingStreams.get(message.requestId);",
      "    finish?.();",
      "    return;",
      "  }",
      '  if (message?.type !== "codex-home-runtime-request") return;',
      "  const url = new URL(message.url);",
      '  if (url.pathname === "/stream") {',
      "    process.send?.({",
      '      type: "codex-home-runtime-response-start",',
      "      requestId: message.requestId,",
      "      status: 200,",
      '      statusText: "OK",',
      '      headers: [["content-type", "text/plain"]],',
      "      hasBody: true,",
      "    });",
      "    process.send?.({",
      '      type: "codex-home-runtime-response-chunk",',
      "      requestId: message.requestId,",
      '      chunkBase64: Buffer.from("first").toString("base64"),',
      "    });",
      "    setTimeout(() => {",
      "      process.send?.({",
      '        type: "codex-home-runtime-response-chunk",',
      "        requestId: message.requestId,",
      '        chunkBase64: Buffer.from("-second").toString("base64"),',
      "      });",
      "      process.send?.({",
      '        type: "codex-home-runtime-response-end",',
      "        requestId: message.requestId,",
      "      });",
      "    }, 5);",
      "    return;",
      "  }",
      '  if (url.pathname === "/stream-until-abort") {',
      "    process.send?.({",
      '      type: "codex-home-runtime-response-start",',
      "      requestId: message.requestId,",
      "      status: 200,",
      '      statusText: "OK",',
      '      headers: [["content-type", "text/plain"]],',
      "      hasBody: true,",
      "    });",
      "    process.send?.({",
      '      type: "codex-home-runtime-response-chunk",',
      "      requestId: message.requestId,",
      '      chunkBase64: Buffer.from("ready").toString("base64"),',
      "    });",
      "    pendingStreams.set(message.requestId, () => {",
      "      pendingStreams.delete(message.requestId);",
      "      process.send?.({",
      '        type: "codex-home-runtime-response-end",',
      "        requestId: message.requestId,",
      "      });",
      "    });",
      "    return;",
      "  }",
      "  const responseBody = JSON.stringify({",
      "      url: `${url.pathname}${url.search}`,",
      "      method: message.method,",
      "      body: message.bodyBase64",
      '        ? Buffer.from(message.bodyBase64, "base64").toString("utf8")',
      '        : "",',
      "      codexHome: process.env.CODEX_HOME,",
      "      mainCodexHome: process.env.CODEXDECK_RUNTIME_MAIN_CODEX_HOME,",
      "      pid: process.pid,",
      '      transport: "ipc",',
      "  });",
      "  process.send?.({",
      '    type: "codex-home-runtime-response-start",',
      "    requestId: message.requestId,",
      "    status: 200,",
      '    statusText: "OK",',
      '    headers: [["content-type", "application/json"]],',
      "    hasBody: true,",
      "  });",
      "  process.send?.({",
      '    type: "codex-home-runtime-response-chunk",',
      "    requestId: message.requestId,",
      '    chunkBase64: Buffer.from(responseBody).toString("base64"),',
      "  });",
      "  process.send?.({",
      '    type: "codex-home-runtime-response-end",',
      "    requestId: message.requestId,",
      "  });",
      "});",
      'process.send?.({ type: "codex-home-runtime-ready" });',
      'process.on("SIGTERM", () => process.exit(0));',
    ].join("\n"),
  );

  const home: ResolvedCodexHome = {
    id: "work",
    label: "Work",
    path: join(root, "home"),
    isMain: false,
    available: true,
    unavailableReason: null,
  };
  const mainCodexHome = join(root, "main-home");
  const manager = new CodexHomeRuntimeManager([home], entryPath, mainCodexHome);

  try {
    const response = await manager.fetch(
      "work",
      new Request("http://codex-deck.test/api/echo?foo=1&codexHome=work", {
        method: "POST",
        body: "payload",
      }),
    );
    assert.equal(response.status, 200);
    const initial = await response.json();
    assert.deepEqual(initial, {
      url: "/api/echo?foo=1",
      method: "POST",
      body: "payload",
      codexHome: home.path,
      mainCodexHome,
      pid: initial.pid,
      transport: "ipc",
    });

    // A relabelled home keeps its runtime; the runtime reads its proxy from
    // the config files, so proxy edits never restart it either.
    await manager.updateHomes([{ ...home, label: "Renamed" }]);
    const kept = await (
      await manager.fetch(
        "work",
        new Request("http://codex-deck.test/api/echo?codexHome=work"),
      )
    ).json();
    assert.equal(kept.pid, initial.pid);

    const streamResponse = await manager.fetch(
      "work",
      new Request("http://codex-deck.test/stream?codexHome=work"),
    );
    assert.equal(await streamResponse.text(), "first-second");

    const abortController = new AbortController();
    const abortResponse = await manager.fetch(
      "work",
      new Request("http://codex-deck.test/stream-until-abort", {
        signal: abortController.signal,
      }),
    );
    const reader = abortResponse.body?.getReader();
    assert.ok(reader);
    const firstChunk = await reader.read();
    assert.equal(new TextDecoder().decode(firstChunk.value), "ready");
    abortController.abort();
    assert.equal((await reader.read()).done, true);
  } finally {
    await manager.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test("home activity follows live children and forgets a replaced runtime", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "codex-deck-activity-"));
  const entryPath = join(root, "runtime.mjs");
  const home = runtimeHome(root);
  const activity = {
    open: 1,
    idle: 0,
    running: ["turn"],
    waiting: [],
    state: "up",
  };
  await writeFile(
    entryPath,
    [
      pidRuntimeSource("process.exit(0)"),
      'process.send({ type: "codex-home-activity", activity: ' +
        JSON.stringify(activity) +
        " });",
      'process.on("message", (message) => {',
      '  if (message.type === "codex-home-activity-changed") process.exit(1);',
      "});",
    ].join("\n"),
  );
  const manager = new CodexHomeRuntimeManager([home], entryPath);
  t.after(async () => {
    await manager.stop();
    await rm(root, { recursive: true, force: true });
  });
  const states: (string | undefined)[] = [];
  const stop = manager.onActivityChanged(() =>
    states.push(manager.activitySnapshot().work?.state),
  );
  assert.deepEqual(manager.activitySnapshot(), {});
  await fetchRuntimePid(manager);
  assert.deepEqual(manager.activitySnapshot(), { work: activity });
  assert.deepEqual(states, ["starting", "up"]);
  await manager.updateHomes([{ ...home, label: "New label" }]);
  assert.deepEqual(manager.activitySnapshot(), { work: activity });
  await manager.updateHomes([{ ...home, path: join(root, "replacement") }]);
  assert.deepEqual(manager.activitySnapshot(), {});
  await fetchRuntimePid(manager);
  // The fixture simulates an unexpected exit upon the parent broadcast.
  const exited = new Promise<void>((resolve) => {
    const unsubscribe = manager.onActivityChanged(() => {
      if (manager.activitySnapshot().work?.state === "failed") {
        unsubscribe();
        resolve();
      }
    });
  });
  manager.broadcastActivityChange();
  await exited;
  assert.equal(manager.activitySnapshot().work.open, 0);
  assert.equal(states.at(-1), "failed");
  stop();
});

test("additional Codex home runtime reports unknown and unavailable homes", async () => {
  const manager = new CodexHomeRuntimeManager(
    [
      {
        id: "missing",
        label: "Missing",
        path: "/missing",
        isMain: false,
        available: false,
        unavailableReason: "Directory does not exist",
      },
    ],
    "/unused/runtime.mjs",
  );

  assert.equal(
    (await manager.fetch("unknown", new Request("http://test/api"))).status,
    404,
  );
  const unavailable = await manager.fetch(
    "missing",
    new Request("http://test/api"),
  );
  assert.equal(unavailable.status, 409);
  assert.deepEqual(await unavailable.json(), {
    error: "Directory does not exist",
  });
});

test("package plugins start their Codex home without a browser request", async (t) => {
  const { mkdir, readFile } = await import("node:fs/promises");
  const { existsSync } = await import("node:fs");
  const root = await mkdtemp(join(tmpdir(), "codex-deck-background-home-"));
  const entryPath = join(root, "runtime.mjs");
  const marker = join(root, "started.txt");
  await writeFile(
    entryPath,
    `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)},process.env.CODEX_HOME);\nprocess.on('message',()=>{});\nprocess.send({type:'codex-home-runtime-ready'});\nprocess.on('disconnect',()=>process.exit(0));`,
  );
  const home: ResolvedCodexHome = {
    id: "background",
    label: "Background",
    path: join(root, "home"),
    isMain: false,
    available: true,
    unavailableReason: null,
  };
  const manager = new CodexHomeRuntimeManager([home], entryPath);
  t.after(async () => {
    await manager.stop();
    await rm(root, { recursive: true, force: true });
  });
  // A home without package plugins stays asleep until a browser opens it.
  const pluginsDir = join(home.path, "codex-deck", "plugins");
  await mkdir(join(pluginsDir, "not-a-plugin"), { recursive: true });
  await manager.startBackgroundHomes();
  assert.equal(existsSync(marker), false);

  const pluginDir = join(pluginsDir, "example.background");
  await mkdir(pluginDir, { recursive: true });
  await writeFile(
    join(pluginDir, "plugin.json"),
    JSON.stringify({
      id: "example.background",
      uuid: testPluginUuid("example.background"),
      name: "Background",
      version: "1.0.0",
      description: "Background fixture",
      server: "server.mjs",
    }),
  );
  await writeFile(
    join(pluginDir, "server.mjs"),
    "export default { apply() {} };",
  );
  await manager.startBackgroundHomes();
  assert.equal(await readFile(marker, "utf8"), home.path);
});

test("stop waits for runtimes to exit after SIGTERM", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "codex-deck-runtime-stop-"));
  const entryPath = join(root, "runtime.mjs");
  // Exit a little after SIGTERM, like a runtime closing its own server.
  await writeFile(
    entryPath,
    pidRuntimeSource("setTimeout(() => process.exit(0), 150);"),
  );
  const manager = new CodexHomeRuntimeManager([runtimeHome(root)], entryPath);
  let pid: number | null = null;
  t.after(async () => {
    killIfAlive(pid);
    await rm(root, { recursive: true, force: true });
  });

  pid = await fetchRuntimePid(manager);
  assert.equal(isProcessAlive(pid), true);
  await manager.stop();
  assert.equal(isProcessAlive(pid), false);

  // A stopped manager does not fork new runtimes.
  const late = await manager.fetch(
    "work",
    new Request("http://codex-deck.test/api/pid"),
  );
  assert.equal(late.status, 502);
});

test("stop SIGKILLs a runtime that ignores SIGTERM", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "codex-deck-runtime-kill-"));
  const entryPath = join(root, "runtime.mjs");
  await writeFile(entryPath, pidRuntimeSource("/* ignored */"));
  const manager = new CodexHomeRuntimeManager(
    [runtimeHome(root)],
    entryPath,
    undefined,
    { stopTimeoutMs: 200 },
  );
  let pid: number | null = null;
  t.after(async () => {
    killIfAlive(pid);
    await rm(root, { recursive: true, force: true });
  });

  pid = await fetchRuntimePid(manager);
  const startedAt = Date.now();
  await manager.stop();
  // Windows terminates the process immediately on SIGTERM.
  if (process.platform !== "win32")
    assert.ok(
      Date.now() - startedAt >= 150,
      "SIGTERM grace period was skipped",
    );
  assert.equal(isProcessAlive(pid), false);
});

test("updateHomes SIGKILLs a replaced runtime that ignores SIGTERM", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "codex-deck-runtime-replace-"));
  const entryPath = join(root, "runtime.mjs");
  await writeFile(entryPath, pidRuntimeSource("/* ignored */"));
  const home = runtimeHome(root);
  const manager = new CodexHomeRuntimeManager([home], entryPath, undefined, {
    stopTimeoutMs: 200,
  });
  const pids: number[] = [];
  t.after(async () => {
    await manager.stop();
    for (const pid of pids) {
      killIfAlive(pid);
    }
    await rm(root, { recursive: true, force: true });
  });

  pids.push(await fetchRuntimePid(manager));
  await manager.updateHomes([{ ...home, available: false }]);
  await manager.updateHomes([home]);
  assert.equal(isProcessAlive(pids[0]!), false);
  pids.push(await fetchRuntimePid(manager));
  assert.notEqual(pids[1], pids[0]);
});

test("stop terminates a runtime that is still starting", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "codex-deck-runtime-starting-"));
  const entryPath = join(root, "runtime.mjs");
  const pidPath = join(root, "pid.txt");
  // Never reports ready, like a runtime still building its session index.
  await writeFile(
    entryPath,
    [
      'import { writeFileSync } from "node:fs";',
      `writeFileSync(${JSON.stringify(pidPath)}, String(process.pid));`,
      'process.on("message", () => {});',
      "setInterval(() => {}, 1000);",
      'process.on("disconnect", () => process.exit(0));',
    ].join("\n"),
  );
  const manager = new CodexHomeRuntimeManager([runtimeHome(root)], entryPath);
  let pid: number | null = null;
  t.after(async () => {
    killIfAlive(pid);
    await rm(root, { recursive: true, force: true });
  });

  const pending = manager.fetch(
    "work",
    new Request("http://codex-deck.test/api/pid"),
  );
  pid = Number(await waitForFile(pidPath));
  await manager.stop();
  assert.equal(isProcessAlive(pid), false);
  const response = await pending;
  assert.equal(response.status, 502);
});

test("global package plugins start every home that has not disabled them", async (t) => {
  const { mkdir, readFile } = await import("node:fs/promises");
  const { existsSync } = await import("node:fs");
  const root = await mkdtemp(join(tmpdir(), "codex-deck-global-home-"));
  const entryPath = join(root, "runtime.mjs");
  const marker = join(root, "started.txt");
  await writeFile(
    entryPath,
    `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)},process.env.CODEX_HOME);\nprocess.on('message',()=>{});\nprocess.send({type:'codex-home-runtime-ready'});\nprocess.on('disconnect',()=>process.exit(0));`,
  );
  const mainHome = join(root, "main");
  const home: ResolvedCodexHome = {
    id: "other",
    label: "Other",
    path: join(root, "other"),
    isMain: false,
    available: true,
    unavailableReason: null,
  };
  const manager = new CodexHomeRuntimeManager([home], entryPath, mainHome);
  t.after(async () => {
    await manager.stop();
    await rm(root, { recursive: true, force: true });
  });
  const pluginDir = join(mainHome, "codex-deck", "global", "plugins", "shared");
  await mkdir(pluginDir, { recursive: true });
  await writeFile(
    join(pluginDir, "plugin.json"),
    JSON.stringify({
      id: "shared",
      uuid: testPluginUuid("shared"),
      name: "Shared",
      version: "1.0.0",
      description: "Global fixture",
      server: "server.mjs",
    }),
  );
  // Disabled in this home: nothing to run there.
  await mkdir(join(home.path, "codex-deck"), { recursive: true });
  const registry = join(home.path, "codex-deck", "plugin-registry.json");
  await writeFile(
    registry,
    JSON.stringify({ plugins: { shared: { enabled: false } } }),
  );
  await manager.startBackgroundHomes();
  assert.equal(existsSync(marker), false);

  await writeFile(registry, JSON.stringify({ plugins: {} }));
  await manager.startBackgroundHomes();
  assert.equal(await readFile(marker, "utf8"), home.path);
});

test("globally disabled global package plugins do not start background homes until enabled globally", async (t) => {
  const { mkdir, readFile } = await import("node:fs/promises");
  const { existsSync } = await import("node:fs");
  const root = await mkdtemp(join(tmpdir(), "codex-deck-global-off-"));
  const entryPath = join(root, "runtime.mjs");
  const marker = join(root, "started.txt");
  await writeFile(
    entryPath,
    `import { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(marker)},process.env.CODEX_HOME + '\\n');\nprocess.on('message',()=>{});\nprocess.send({type:'codex-home-runtime-ready'});\nprocess.on('disconnect',()=>process.exit(0));`,
  );
  const mainHome = join(root, "main");
  const enabledHome: ResolvedCodexHome = {
    id: "enabled-home",
    label: "Enabled",
    path: join(root, "enabled-home"),
    isMain: false,
    available: true,
    unavailableReason: null,
  };
  const disabledHome: ResolvedCodexHome = {
    id: "disabled-home",
    label: "Disabled",
    path: join(root, "disabled-home"),
    isMain: false,
    available: true,
    unavailableReason: null,
  };
  const manager = new CodexHomeRuntimeManager(
    [enabledHome, disabledHome],
    entryPath,
    mainHome,
  );
  t.after(async () => {
    await manager.stop();
    await rm(root, { recursive: true, force: true });
  });

  const globalDir = join(mainHome, "codex-deck", "global");
  const pluginDir = join(globalDir, "plugins", "shared");
  await mkdir(pluginDir, { recursive: true });
  await writeFile(
    join(pluginDir, "plugin.json"),
    JSON.stringify({
      id: "shared",
      uuid: testPluginUuid("shared"),
      name: "Shared",
      version: "1.0.0",
      description: "Global fixture",
      server: "server.mjs",
    }),
  );
  // `disabledHome` disables it locally, AND it is disabled globally.
  await mkdir(join(disabledHome.path, "codex-deck"), { recursive: true });
  await writeFile(
    join(disabledHome.path, "codex-deck", "plugin-registry.json"),
    JSON.stringify({ plugins: { shared: { enabled: false } } }),
  );
  const globalRegistry = join(globalDir, "plugin-registry.json");
  await writeFile(
    globalRegistry,
    JSON.stringify({ plugins: { shared: { enabled: false } } }),
  );

  // Neither home should start while globally disabled.
  await manager.startBackgroundHomes();
  assert.equal(existsSync(marker), false);

  // Re-enabling globally starts only `enabledHome`, respecting `disabledHome`'s choice.
  await writeFile(
    globalRegistry,
    JSON.stringify({ plugins: { shared: { enabled: true } } }),
  );
  await manager.startBackgroundHomes();
  assert.equal((await readFile(marker, "utf8")).trim(), enabledHome.path);
});
