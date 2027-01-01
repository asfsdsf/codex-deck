import assert from "node:assert/strict";
import test from "node:test";
import {
  setCodexAppServerClientForTests,
  type CodexAppServerClientFacade,
} from "../../api/codex-app-server";
import { CodexInputError } from "../../api/codex-input-error";
import {
  emptyHomeActivity,
  HOME_ACTIVITY_PATH,
  RESTART_CODEX_PATH,
  STOP_IDLE_PATH,
} from "../../api/home-activity";
import { createServer } from "../../api/server";
import type { CodexHomeDescriptor, HomeActivity } from "../../api/storage";
import { homeActivityView } from "../../web/home-activity";
import {
  getActiveCodexHomeId,
  pinCodexHomeToApiUrl,
  setActiveCodexHomeId,
} from "../../web/codex-home-scope";
import { RemoteClient } from "../../web/remote-client";
import { createRemoteTransport } from "../../web/transport/remote";
import { createTempCodexDir } from "./test-utils";

const home: CodexHomeDescriptor = {
  id: "main",
  label: "Main",
  isMain: true,
  available: true,
  unavailableReason: null,
};

test("home indicators distinguish no sessions, idle, running, waiting and failed", () => {
  const view = (patch: Partial<HomeActivity>) =>
    homeActivityView(home, {
      main: { ...emptyHomeActivity("up"), ...patch },
    });
  assert.equal(view({}).look, "free");
  assert.equal(view({ state: "starting" }).look, "starting");
  assert.equal(view({ state: "failed" }).look, "error");
  assert.equal(view({ open: 1, idle: 1 }).look, "idle");
  assert.equal(view({ open: 2, idle: 1, running: ["a"] }).look, "running");
  const both = view({ open: 3, idle: 1, waiting: ["a"], running: ["b"] });
  assert.equal(both.look, "waiting");
  assert.equal(both.note, "1 waiting · 1 running");
  const error = view({
    state: "failing",
    error: "Cannot open session",
    open: 1,
    waiting: ["a"],
  });
  assert.equal(error.look, "waiting");
  assert.equal(error.detail, "Cannot open session");
  assert.match(error.description, /1 waiting/);
});

test("unvisited homes, unavailability and a missing snapshot are distinct", () => {
  assert.equal(
    homeActivityView({ ...home, id: "constructor" }, {}).look,
    "free",
  );
  const agent = homeActivityView({ ...home, kind: "agent" }, {});
  assert.equal(agent.summary.state, "down");
  assert.equal(agent.description, "Agent stopped");
  assert.equal(
    homeActivityView({ ...home, kind: "llm" }, {}).description,
    "No active replies",
  );
  assert.equal(homeActivityView(home, undefined).look, "unknown");
  assert.equal(
    homeActivityView(home, null).description,
    "Activity unavailable",
  );
  const unavailable = homeActivityView(
    { ...home, available: false, unavailableReason: "No directory" },
    null,
  );
  assert.equal(unavailable.look, "error");
  assert.equal(unavailable.note, "No directory");
});

test("the remote transport keeps the snapshot global and pins management actions to their intended homes", async (t) => {
  const original = getActiveCodexHomeId();
  t.after(() => setActiveCodexHomeId(original));
  setActiveCodexHomeId("work");
  const client = new RemoteClient();
  const requests: unknown[] = [];
  t.mock.method(client, "callRemote", async (method: string, body: unknown) => {
    assert.equal(method, "http");
    requests.push(body);
    return { status: 200, body: {} };
  });
  const transport = createRemoteTransport(client);
  await transport.requestJson(HOME_ACTIVITY_PATH);
  await transport.requestJson(HOME_ACTIVITY_PATH + "?details=running");
  await transport.requestJson(HOME_ACTIVITY_PATH + "?details=open");
  const post = { method: "POST", body: "{}" };
  await transport.requestJson(
    pinCodexHomeToApiUrl(STOP_IDLE_PATH, "work"),
    post,
  );
  await transport.requestJson(
    pinCodexHomeToApiUrl(RESTART_CODEX_PATH, "main"),
    post,
  );
  assert.deepEqual(requests, [
    { method: "GET", path: "/api/codex-homes/activity", body: undefined },
    {
      method: "GET",
      path: "/api/codex-homes/activity?details=running",
      body: undefined,
    },
    {
      method: "GET",
      path: "/api/codex-homes/activity?details=open",
      body: undefined,
    },
    {
      method: "POST",
      path: "/api/codex/home/stop-idle?codexHome=work",
      body: {},
    },
    {
      method: "POST",
      path: "/api/codex/home/restart?codexHome=main",
      body: {},
    },
  ]);
});

test("the global snapshot is read-only and management routes use the selected home's guarded operations", async (t) => {
  const { rootDir, cleanup } = await createTempCodexDir("codex-deck-activity");
  const calls: string[] = [];
  const main = {
    ...emptyHomeActivity("up"),
    idle: 1,
    open: 3,
    running: ["a"],
    waiting: ["b"],
  };
  const openDetails = [
    {
      id: "a",
      status: "running",
      title: "Build",
      cwd: "/app",
      createdAt: 100,
      lastUserMessageAt: 110,
    },
    { id: "b", status: "waiting", title: "Review" },
    { id: "c", status: "idle", title: "Done" },
  ];
  const stopped = { stopped: 1, skipped: 0, failed: 0 };
  setCodexAppServerClientForTests({
    homeActivity: (includeOpen: boolean) =>
      includeOpen ? { ...main, openDetails } : main,
    stopIdleSessions: async () => {
      calls.push("stop");
      return stopped;
    },
    restartIfIdle: async () => {
      calls.push("restart");
      throw new CodexInputError("Session is busy");
    },
  } as unknown as CodexAppServerClientFacade);
  const server = createServer({ port: 0, codexDir: rootDir, open: false });
  t.after(async () => {
    await server.stop();
    setCodexAppServerClientForTests(null);
    await cleanup();
  });
  await server.initialize();
  const read = await server.app.request(
    "/api/codex-homes/activity?codexHome=missing",
  );
  assert.equal(read.headers.get("cache-control"), "no-store");
  assert.deepEqual(await read.json(), { activity: { main } });
  for (const [details, expected] of [
    ["open", { ...main, openDetails }],
    [
      "running",
      { ...main, runningDetails: [{ id: "a", title: "Build", cwd: "/app" }] },
    ],
    ["unknown", main],
  ] as const) {
    const response = await server.app.request(
      HOME_ACTIVITY_PATH + "?details=" + details,
    );
    assert.deepEqual(await response.json(), { activity: { main: expected } });
  }
  const post = (action: string, id = "main", type = "application/json") =>
    server.app.request("/api/codex/home/" + action + "?codexHome=" + id, {
      method: "POST",
      headers: { "Content-Type": type },
      body: "{}",
    });
  assert.equal((await post("stop-idle", "missing")).status, 404);
  assert.equal((await post("restart", "agent:demo")).status, 404);
  assert.equal((await post("restart", "main", "text/plain")).status, 415);
  assert.deepEqual(calls, []);
  assert.deepEqual(await (await post("stop-idle")).json(), stopped);
  const conflict = await post("restart");
  assert.equal(conflict.status, 409);
  assert.deepEqual(await conflict.json(), { error: "Session is busy" });
  assert.deepEqual(calls, ["stop", "restart"]);
});
