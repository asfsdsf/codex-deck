import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  setCodexAppServerClientForTests,
  type CodexAppServerClientFacade,
} from "../../api/codex-app-server";
import type { CodexHookRun } from "../../api/hook-runs";
import {
  setLocalTerminalManagerForTests,
  type LocalTerminalManager,
} from "../../api/local-terminal";
import type { PluginListResponse } from "../../api/plugins/http-types";
import { createServer } from "../../api/server";
import type {
  CodexAppServerEvent,
  TerminalSnapshotResponse,
  TerminalStreamEvent,
  TerminalSummary,
} from "../../api/storage";
import {
  FILES_ROUTES,
  GIT_ROUTES,
  HOOKS_ROUTES,
  TERMINAL_ROUTES,
  WORKFLOW_ROUTES,
} from "../../builtin-plugins/panes/routes";
import {
  createTempCodexDir,
  responseItemMessageLine,
  sessionMetaLine,
  testPluginUuid,
  writeSessionFile,
} from "./test-utils";

const SESSION = "pane-session";
const RECORDER = "test.recorder";
const PANE_EVENTS = [
  "workspace/files-changed",
  "terminal/changed",
  "workflow/changed",
  "hooks/run",
];

/** Records the pane built-ins' events and calls `files` as a plugin. */
const recorderSource = `
export default {
  inject: { optional: ["files"] },
  provides: ["${RECORDER}"],
  apply(ctx) {
    const seen = [];
    for (const name of ${JSON.stringify(PANE_EVENTS)})
      ctx.on(name, (payload, meta) => { seen.push({ name: meta.name, payload }); });
    ctx.provide(
      "${RECORDER}",
      {
        seen: () => seen,
        read: (params) => ctx.use("files").read(params),
      },
      { expose: ["seen", "read"] },
    );
  },
};
`;

interface FakeTerminal {
  snapshot: TerminalSnapshotResponse;
  events: TerminalStreamEvent[];
  listeners: Set<(event: TerminalStreamEvent) => void>;
}

/** An in-memory terminal manager with the real ownership and replay rules. */
function fakeTerminals(): LocalTerminalManager {
  const terminals = new Map<string, FakeTerminal>();
  const summaryListeners = new Set<(summaries: TerminalSummary[]) => void>();
  const list = (): TerminalSummary[] =>
    [...terminals.values()].map(({ snapshot }) => ({
      id: snapshot.id,
      terminalId: snapshot.terminalId,
      display: "repo",
      firstCommand: null,
      timestamp: 1,
      project: snapshot.cwd,
      projectName: "repo",
      cwd: snapshot.cwd,
      shell: snapshot.shell,
      running: snapshot.running,
    }));
  const notify = () => {
    for (const listener of summaryListeners) listener(list());
  };
  const push = (
    terminal: FakeTerminal,
    event:
      | { type: "output"; chunk: string }
      | { type: "ownership"; writeOwnerId: string | null },
  ) => {
    terminal.snapshot.seq += 1;
    const full = {
      ...event,
      terminalId: terminal.snapshot.terminalId,
      seq: terminal.snapshot.seq,
    } as TerminalStreamEvent;
    terminal.events.push(full);
    for (const listener of terminal.listeners) listener(full);
  };
  return {
    listTerminals: list,
    createTerminal: (cwd = "/") => {
      const terminalId = `terminal-${terminals.size + 1}`;
      const snapshot: TerminalSnapshotResponse = {
        id: terminalId,
        terminalId,
        running: true,
        cwd,
        shell: "zsh",
        output: "",
        seq: 0,
        writeOwnerId: null,
      };
      terminals.set(terminalId, { snapshot, events: [], listeners: new Set() });
      notify();
      return { ...snapshot };
    },
    closeTerminal: async (terminalId) => {
      const removed = terminals.delete(terminalId);
      if (removed) notify();
      return removed;
    },
    getSnapshot: (terminalId) => {
      const terminal = terminals.get(terminalId);
      return terminal ? { ...terminal.snapshot } : null;
    },
    restart: (terminalId) => {
      const terminal = terminals.get(terminalId);
      return terminal ? { ...terminal.snapshot } : null;
    },
    writeInput: (terminalId, input) => {
      const terminal = terminals.get(terminalId);
      if (!terminal) return;
      terminal.snapshot.output += input;
      push(terminal, { type: "output", chunk: input });
    },
    resize: () => undefined,
    interrupt: () => undefined,
    getEventsSince: (terminalId, fromSeq) => {
      const terminal = terminals.get(terminalId);
      if (!terminal) return null;
      return {
        events: terminal.events.filter((event) => event.seq > fromSeq),
        requiresReset: false,
      };
    },
    subscribeTerminal: (terminalId, listener) => {
      const terminal = terminals.get(terminalId);
      terminal?.listeners.add(listener);
      return () => {
        terminal?.listeners.delete(listener);
      };
    },
    subscribeTerminals: (listener) => {
      summaryListeners.add(listener);
      return () => {
        summaryListeners.delete(listener);
      };
    },
    dispose: async () => undefined,
    getWriteOwnerId: (terminalId) =>
      terminals.get(terminalId)?.snapshot.writeOwnerId ?? null,
    claimWrite: (terminalId, clientId) => {
      const terminal = terminals.get(terminalId);
      if (!terminal) return;
      terminal.snapshot.writeOwnerId = clientId;
      push(terminal, { type: "ownership", writeOwnerId: clientId });
    },
    releaseWrite: (terminalId, clientId) => {
      const terminal = terminals.get(terminalId);
      if (!terminal || terminal.snapshot.writeOwnerId !== clientId) return;
      terminal.snapshot.writeOwnerId = null;
      push(terminal, { type: "ownership", writeOwnerId: null });
    },
    isWriteOwner: (terminalId, clientId) =>
      terminals.get(terminalId)?.snapshot.writeOwnerId === clientId,
    publishArtifacts: () => undefined,
    consumeFrozenBlock: async () => null,
  };
}

function gitIn(cwd: string, args: string[]) {
  execFileSync("git", args, { cwd, stdio: "pipe" });
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until<T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
  label: string,
): Promise<T> {
  let value = await read();
  for (let tries = 0; tries < 200 && !done(value); tries++) {
    await wait(20);
    value = await read();
  }
  assert.ok(done(value), `Timed out waiting for ${label}`);
  return value;
}

interface Boot {
  repo: string;
  outside: string;
  hookWrites: unknown[];
  hookRuns: CodexHookRun[];
  emit(event: CodexAppServerEvent): void;
  request(path: string): Promise<Response>;
  call(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: any }>;
  /** POST /api/plugins/services/:service/:method */
  service(
    name: string,
    method: string,
    params?: unknown,
  ): Promise<{ status: number; body: any }>;
  seen(): Promise<Array<{ name: string; payload: any }>>;
}

async function boot(t: test.TestContext): Promise<Boot> {
  const { rootDir, sessionsDir, cleanup } = await createTempCodexDir(
    "plugins-pane-builtins",
  );
  const repo = join(rootDir, "repo");
  const outside = await mkdtemp(join(tmpdir(), "plugins-pane-outside-"));
  await mkdir(repo, { recursive: true });
  gitIn(repo, ["init", "-b", "main"]);
  gitIn(repo, ["config", "user.name", "Test User"]);
  gitIn(repo, ["config", "user.email", "test@example.com"]);
  await writeFile(join(repo, "README.md"), "base\n");
  gitIn(repo, ["add", "README.md"]);
  gitIn(repo, ["commit", "-m", "base"]);
  await writeFile(join(repo, "README.md"), "base\nchanged\n");
  await writeFile(join(repo, "notes.md"), "# Notes\n");
  await writeFile(join(repo, "binary.dat"), Buffer.from([0, 1, 2, 3]));
  await writeFile(join(outside, "secret.txt"), "private");
  await symlink(outside, join(repo, "escape-dir"), "junction");
  if (process.platform === "win32") {
    await symlink(outside, join(repo, "escape.txt"), "junction");
    await mkdir(join(repo, "inside"));
    await writeFile(join(repo, "inside", "notes.md"), "# Notes\n");
    await symlink(join(repo, "inside"), join(repo, "inner-link"), "junction");
  } else {
    await symlink(join(outside, "secret.txt"), join(repo, "escape.txt"));
    await symlink(join(repo, "notes.md"), join(repo, "inner-link.md"));
  }
  await writeSessionFile(sessionsDir, `${SESSION}.jsonl`, [
    sessionMetaLine(SESSION, repo, Date.now()),
    responseItemMessageLine("user", "pane built-ins"),
  ]);
  const pluginDir = join(rootDir, "codex-deck", "plugins", RECORDER);
  await mkdir(pluginDir, { recursive: true });
  await writeFile(
    join(pluginDir, "plugin.json"),
    JSON.stringify({
      id: RECORDER,
      uuid: testPluginUuid(RECORDER),
      name: "Pane event recorder",
      version: "1.0.0",
      description: "Records pane built-in events",
      server: "server.mjs",
    }),
  );
  await writeFile(join(pluginDir, "server.mjs"), recorderSource);

  const appServerListeners = new Set<(event: CodexAppServerEvent) => void>();
  const hookWrites: unknown[] = [];
  const hookRuns: CodexHookRun[] = [];
  const client = {
    listHooks: async ({ cwd }: { cwd: string }) => [
      {
        cwd,
        hooks: [{ key: "pre-tool", eventName: "PreToolUse", enabled: true }],
        warnings: [],
        errors: [],
      },
    ],
    writeHookState: async (updates: unknown) => {
      hookWrites.push(updates);
    },
    listHookRuns: (threadId: string) =>
      hookRuns.filter((run) => run.threadId === threadId),
    subscribeAppServerEvents: (
      listener: (event: CodexAppServerEvent) => void,
    ) => {
      appServerListeners.add(listener);
      return () => appServerListeners.delete(listener);
    },
    getRecap: () => null,
  } as unknown as CodexAppServerClientFacade;
  setCodexAppServerClientForTests(client);
  setLocalTerminalManagerForTests(fakeTerminals());

  const server = createServer({
    port: 0,
    hostname: "127.0.0.1",
    codexDir: rootDir,
    open: false,
  });
  t.after(async () => {
    await server.stop();
    setCodexAppServerClientForTests(null);
    setLocalTerminalManagerForTests(null);
    await rm(outside, { recursive: true, force: true });
    await cleanup();
  });
  // A real HTTP server: @hono/node-server swaps the global Response, which
  // the plugin route forwarding must survive.
  const address = (await server.start()).address();
  const origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  const request = (path: string, init?: RequestInit) =>
    fetch(`${origin}${path}`, init);

  const call: Boot["call"] = async (method, path, body) => {
    const response = await request(path, {
      method,
      ...(body === undefined
        ? {}
        : {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  const service: Boot["service"] = (name, method, params) =>
    call("POST", `/api/plugins/services/${name}/${method}`, { params });
  await until(
    () => call("GET", "/api/plugins"),
    ({ body }) =>
      (body as PluginListResponse).plugins.find(
        (plugin) => plugin.info.id === RECORDER,
      )?.state.kind === "active",
    "the recorder plugin",
  );
  return {
    repo,
    outside,
    hookWrites,
    hookRuns,
    emit: (event) => {
      for (const listener of appServerListeners) listener(event);
    },
    request: (path) => request(path),
    call,
    service,
    seen: async () => (await service(RECORDER, "seen")).body.result,
  };
}

/** One request per pane built-in that only answers while it is enabled. */
const PROBES: Record<string, (h: Boot) => Promise<{ status: number }>> = {
  "codex-deck.terminal": (h) => h.call("GET", `${TERMINAL_ROUTES}/terminals`),
  "codex-deck.workflow": (h) => h.call("GET", `${WORKFLOW_ROUTES}/workflows`),
  "codex-deck.git": (h) =>
    h.call("GET", `${GIT_ROUTES}/sessions/${SESSION}/git/status?graph=none`),
  "codex-deck.files": (h) =>
    h.call("PUT", `${FILES_ROUTES}/sessions/${SESSION}/file-content`, {
      path: "notes.md",
      content: "# Notes\n",
      expectedContent: "# Notes\n",
    }),
  "codex-deck.hooks": (h) =>
    h.call("GET", `${HOOKS_ROUTES}/threads/${SESSION}/hook-runs`),
};

const SERVICES: Record<string, [string, string, unknown]> = {
  "codex-deck.terminal": ["terminal", "list", {}],
  "codex-deck.workflow": ["workflow", "list", {}],
  "codex-deck.git": ["git", "status", { threadId: SESSION }],
  "codex-deck.files": ["files", "list", { threadId: SESSION }],
  "codex-deck.hooks": ["hooks", "runs", { threadId: SESSION }],
};

test("Workflow and SpriteCubby start disabled and can be enabled per home", async (t) => {
  const h = await boot(t);
  const ids = ["codex-deck.workflow", "codex-deck.spritecubby"];
  const before = (await h.call("GET", "/api/plugins"))
    .body as PluginListResponse;
  for (const id of ids) {
    const plugin = before.plugins.find((entry) => entry.info.id === id)!;
    assert.equal(plugin.enabled, false, id);
    assert.equal(plugin.state.kind, "disabled", id);
    assert.equal(
      (await h.call("POST", `/api/plugins/${id}/enabled`, { enabled: true }))
        .status,
      200,
    );
  }
  const after = (await h.call("GET", "/api/plugins"))
    .body as PluginListResponse;
  for (const id of ids) {
    const plugin = after.plugins.find((entry) => entry.info.id === id)!;
    assert.equal(plugin.enabled, true, id);
    assert.equal(plugin.state.kind, "active", id);
  }
});

test("pane built-ins serve their routes and services through the host, and disabling one removes them", async (t) => {
  const h = await boot(t);
  await h.call("POST", "/api/plugins/codex-deck.workflow/enabled", {
    enabled: true,
  });
  const list = (await h.call("GET", "/api/plugins")).body as PluginListResponse;
  for (const id of Object.keys(PROBES)) {
    const plugin = list.plugins.find((entry) => entry.info.id === id)!;
    assert.equal(plugin.state.kind, "active", `${id} is active`);
    assert.equal(plugin.canDisable, true);
  }

  for (const [id, probe] of Object.entries(PROBES)) {
    const [name, method, params] = SERVICES[id];
    assert.equal((await probe(h)).status, 200, `${id} answers`);
    assert.equal((await h.service(name, method, params)).status, 200);

    assert.equal(
      (await h.call("POST", `/api/plugins/${id}/enabled`, { enabled: false }))
        .status,
      200,
    );
    const disabled = await probe(h);
    assert.equal(disabled.status, 503, `${id} routes are gone`);
    assert.equal(
      (await h.service(name, method, params)).status,
      503,
      `${name} service is gone`,
    );
    // The rest of the app keeps answering.
    assert.equal((await h.call("GET", "/api/sessions")).status, 200);

    assert.equal(
      (await h.call("POST", `/api/plugins/${id}/enabled`, { enabled: true }))
        .status,
      200,
    );
    assert.equal((await probe(h)).status, 200, `${id} answers again`);
    assert.equal((await h.service(name, method, params)).status, 200);
  }
});

test("terminal routes keep claim-write ownership, fromSeq replay and SSE through the built-in", async (t) => {
  const h = await boot(t);
  const created = await h.call("POST", `${TERMINAL_ROUTES}/terminals`, {
    cwd: h.repo,
  });
  assert.equal(created.status, 200);
  const terminalId = created.body.terminalId as string;
  await until(
    h.seen,
    (seen) =>
      seen.some(
        (event) =>
          event.name === "terminal/changed" &&
          event.payload.terminalId === terminalId,
      ),
    "terminal/changed",
  );

  const base = `${TERMINAL_ROUTES}/terminals/${terminalId}`;
  assert.equal(
    (await h.call("POST", `${base}/claim-write`, { clientId: "a" })).status,
    200,
  );
  assert.equal(
    (await h.call("POST", `${base}/input?clientId=b`, { input: "nope" }))
      .status,
    403,
  );
  assert.equal(
    (await h.call("POST", `${base}/input?clientId=a`, { input: "echo hi" }))
      .status,
    200,
  );

  const replay = await h.call("GET", `${base}/events?fromSeq=1`);
  assert.equal(replay.status, 200);
  assert.deepEqual(
    replay.body.events.map((event: TerminalStreamEvent) => event.type),
    ["output"],
  );

  const read = await h.service("terminal", "read", { terminalId, fromSeq: 0 });
  assert.equal(read.status, 200);
  assert.equal(read.body.result.terminalId, terminalId);
  assert.equal(read.body.result.events.length, 2);
  assert.equal(
    (await h.service("terminal", "read", { terminalId: "missing" })).status,
    404,
  );
  const listed = await h.service("terminal", "list");
  assert.deepEqual(
    listed.body.result.map((terminal: TerminalSummary) => terminal.terminalId),
    [terminalId],
  );
  // The service has no way to write.
  assert.equal(
    (await h.service("terminal", "writeInput", { terminalId })).status,
    403,
  );

  const streamed = await readStream(h, `${base}/stream?fromSeq=0&clientId=a`);
  assert.match(streamed, /event: terminal/);
  assert.match(streamed, /echo hi/);

  // Disabling the built-in ends streams that are still open.
  const open = await h.request(`${base}/stream?fromSeq=0`);
  const reader = open.body!.getReader();
  await reader.read();
  await h.call("POST", "/api/plugins/codex-deck.terminal/enabled", {
    enabled: false,
  });
  const ended = await Promise.race([
    (async () => {
      for (;;) if ((await reader.read()).done) return true;
    })(),
    wait(2000).then(() => false),
  ]);
  assert.equal(ended, true, "the stream ends when the plugin stops");
});

/** Read the first SSE chunks of a stream route, then disconnect. */
async function readStream(h: Boot, path: string): Promise<string> {
  const response = await h.request(path);
  assert.equal(response.status, 200);
  assert.match(
    response.headers.get("content-type") ?? "",
    /text\/event-stream/,
  );
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let text = "";
  const deadline = Date.now() + 2000;
  while (!text.includes("echo hi") && Date.now() < deadline) {
    const chunk = await reader.read();
    if (chunk.done) break;
    text += decoder.decode(chunk.value, { stream: true });
  }
  await reader.cancel();
  return text;
}

test("files service reads inside the session cwd and refuses escapes", async (t) => {
  const h = await boot(t);
  const read = (path: string, extra: Record<string, unknown> = {}) =>
    h.service("files", "read", { threadId: SESSION, path, ...extra });

  const listing = await h.service("files", "list", { threadId: SESSION });
  assert.equal(listing.status, 200);
  const names = listing.body.result.entries.map(
    (entry: { name: string }) => entry.name,
  );
  assert.ok(names.includes("README.md"));
  assert.ok(!names.includes(".git"), "Git metadata is not listed");
  assert.equal(
    listing.body.result.entries.find(
      (entry: { name: string }) => entry.name === "escape.txt",
    ).type,
    "symlink",
  );

  const readme = await read("README.md");
  assert.equal(readme.status, 200);
  assert.deepEqual(readme.body.result, {
    path: "README.md",
    size: 13,
    content: "base\nchanged\n",
    encoding: "utf8",
    truncated: false,
  });
  const partial = await read("README.md", { maxBytes: 4 });
  assert.equal(partial.body.result.content, "base");
  assert.equal(partial.body.result.truncated, true);
  const binary = await read("binary.dat");
  assert.equal(binary.body.result.encoding, "base64");
  assert.equal(binary.body.result.content, "AAECAw==");
  // A link that stays inside resolves to its target.
  const inner = await read(
    process.platform === "win32" ? "inner-link/notes.md" : "inner-link.md",
  );
  assert.equal(inner.body.result.content, "# Notes\n");
  assert.equal(
    inner.body.result.path,
    process.platform === "win32" ? "inside/notes.md" : "notes.md",
  );
  const stat = await h.service("files", "stat", {
    threadId: SESSION,
    path: "notes.md",
  });
  assert.equal(stat.body.result.type, "file");
  assert.equal(stat.body.result.size, 8);

  for (const [path, status] of [
    ["../outside.txt", 403],
    [join(h.outside, "secret.txt"), 400],
    ["escape.txt", 403],
    ["escape-dir/secret.txt", 403],
    [".git/config", 403],
    ["missing.md", 404],
  ] as const)
    assert.equal((await read(path)).status, status, path);
  assert.equal(
    (
      await h.service("files", "list", {
        threadId: SESSION,
        path: "escape-dir",
      })
    ).status,
    403,
  );
  assert.equal(
    (await h.service("files", "read", { threadId: "unknown", path: "a" }))
      .status,
    404,
  );
  assert.equal(
    await readFile(join(h.outside, "secret.txt"), "utf8"),
    "private",
  );

  // Plugins call the same service.
  const viaPlugin = await h.service(RECORDER, "read", {
    threadId: SESSION,
    path: "escape.txt",
  });
  assert.equal(viaPlugin.status, 403);
});

test("git and files writes publish workspace/files-changed; git service reads status, diffs and log", async (t) => {
  const h = await boot(t);
  const saved = await h.call(
    "PUT",
    `${FILES_ROUTES}/sessions/${SESSION}/file-content`,
    { path: "notes.md", content: "# Saved\n", expectedContent: "# Notes\n" },
  );
  assert.equal(saved.status, 200);
  await until(
    h.seen,
    (seen) =>
      seen.some(
        (event) =>
          event.name === "workspace/files-changed" &&
          event.payload.cwd === h.repo,
      ),
    "workspace/files-changed",
  );

  const status = await h.service("git", "status", { threadId: SESSION });
  assert.equal(status.status, 200);
  const changed = status.body.result.changes.map(
    (change: { path: string }) => change.path,
  );
  assert.ok(changed.includes("README.md"));
  const diff = await h.service("git", "diff", {
    threadId: SESSION,
    path: "README.md",
  });
  assert.match(diff.body.result.diff, /\+changed/);
  const log = await h.service("git", "log", { threadId: SESSION });
  assert.equal(log.body.result.entries.length, 1);
  const commit = log.body.result.entries[0].hashFull as string;
  const patch = await h.service("git", "diff", { threadId: SESSION, commit });
  assert.match(patch.body.result.diff, /\+base/);
  assert.equal(
    (await h.service("git", "diff", { threadId: SESSION, commit: "--x" }))
      .status,
    400,
  );
  assert.equal(
    (await h.service("git", "status", { threadId: "unknown" })).status,
    404,
  );
});

test("workflow and hooks built-ins serve their routes, services and events", async (t) => {
  const h = await boot(t);
  await h.call("POST", "/api/plugins/codex-deck.workflow/enabled", {
    enabled: true,
  });
  const workflows = await h.call("GET", `${WORKFLOW_ROUTES}/workflows`);
  assert.deepEqual(workflows.body, { workflows: [] });
  assert.equal(
    (await h.call("GET", `${WORKFLOW_ROUTES}/workflows/daemon-status`)).status,
    200,
  );
  assert.deepEqual(
    (await h.service("workflow", "list", { project: h.repo })).body.result,
    [],
  );
  assert.equal(
    (await h.service("workflow", "get", { key: "missing" })).status,
    404,
  );

  const hooks = await h.call(
    "GET",
    `${HOOKS_ROUTES}/sessions/${SESSION}/hooks`,
  );
  assert.equal(hooks.status, 200);
  assert.equal(hooks.body.hooks[0].key, "pre-tool");
  const listed = await h.service("hooks", "list", { threadId: SESSION });
  assert.equal(listed.body.result.cwd, h.repo);
  const write = await h.call(
    "POST",
    `${HOOKS_ROUTES}/sessions/${SESSION}/hooks/config`,
    { updates: [{ key: "pre-tool", enabled: false }] },
  );
  assert.equal(write.status, 200);
  assert.deepEqual(h.hookWrites, [[{ key: "pre-tool", enabled: false }]]);

  const run: CodexHookRun = {
    threadId: SESSION,
    turnId: "turn-1",
    run: {
      id: "run-1",
      eventName: "PreToolUse",
      handlerType: "command",
      executionMode: "sync",
      scope: "project",
      sourcePath: join(h.repo, ".codex", "hooks.json"),
      source: "project",
      displayOrder: 0,
      status: "completed",
      statusMessage: null,
      startedAt: 1,
      completedAt: 2,
      durationMs: 1,
      entries: [],
    },
  };
  h.hookRuns.push(run);
  assert.deepEqual(
    (await h.call("GET", `${HOOKS_ROUTES}/threads/${SESSION}/hook-runs`)).body,
    { runs: [run] },
  );
  assert.deepEqual(
    (await h.service("hooks", "runs", { threadId: SESSION })).body.result,
    [run],
  );
  // A route that subscribes the server to app-server events.
  await h.call(
    "GET",
    `/api/plugins/codex-deck.recap/routes/threads/${SESSION}/recap`,
  );
  h.emit({ type: "hook_run", ...run });
  await until(
    h.seen,
    (seen) =>
      seen.some(
        (event) =>
          event.name === "hooks/run" &&
          event.payload.threadId === SESSION &&
          event.payload.event === "PreToolUse",
      ),
    "hooks/run",
  );
});
