import { createPluginApi, pluginApi } from "../../web/deck-plugins-api";
import {
  getActiveCodexHomeId,
  setActiveCodexHomeId,
} from "../../web/codex-home-scope";
import {
  getCodexThreadQueue,
  getCodexThreadSummaries,
  listCodexSideThreads,
} from "../../web/api";
import { getCodexPlugins } from "../../web/extensions-api";
import { getVoiceHistory } from "../../web/voice/voice-api";
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createLocalTransport } from "../../web/transport/local";
import { createRemoteTransport } from "../../web/transport/remote";
import type { RemoteClient } from "../../web/remote-client";
import type { CodexAppServerEvent } from "../../api/storage";

const event: CodexAppServerEvent = {
  type: "native_state_changed",
  scope: "deck-plugins",
  threadId: null,
  revision: "plugin-status-1",
};

test("plugin catalogs load while thread reads are pending and queued reads keep their home", async (t) => {
  const originalHome = getActiveCodexHomeId();
  setActiveCodexHomeId("main");
  t.after(() => setActiveCodexHomeId(originalHome));
  const urls: string[] = [];
  let release!: () => void;
  const stalled = new Promise<void>((resolve) => {
    release = resolve;
  });
  t.mock.method(globalThis, "fetch", async (input: string) => {
    urls.push(input);
    if (input === "/api/codex/threads/summaries") {
      await stalled;
      throw new Error("thread read failed");
    }
    if (input.endsWith("/side")) await stalled;
    return Response.json({ url: input });
  });

  const snapshots = Promise.allSettled([
    getCodexThreadSummaries({ threadIds: ["a"] }),
    listCodexSideThreads("a"),
    getVoiceHistory("a"),
    getCodexThreadQueue("a"),
  ]);
  const catalogs = Promise.all([
    pluginApi().client("example.panel"),
    pluginApi().list(),
    getCodexPlugins(null),
  ]);
  try {
    assert.deepEqual(urls, [
      "/api/codex/threads/summaries",
      "/api/codex/threads/a/side",
      "/api/plugins/example.panel/client?codexHome=main",
      "/api/plugins?codexHome=main",
      "/api/codex/plugins",
    ]);
    await catalogs;
    setActiveCodexHomeId("work");
  } finally {
    release();
  }
  const [summaries, side, history, queue] = await snapshots;
  assert.equal(summaries.status, "rejected");
  assert.equal(side.status, "fulfilled");
  assert.deepEqual(history, {
    status: "fulfilled",
    value: { url: "/api/codex/threads/a/realtime/history" },
  });
  assert.deepEqual(queue, {
    status: "fulfilled",
    value: { url: "/api/codex/threads/a/queue" },
  });
});

class FakeEventSource extends EventTarget {
  static sources: FakeEventSource[] = [];
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(readonly url: string) {
    super();
    FakeEventSource.sources.push(this);
  }
  close() {
    this.closed = true;
  }
  send(name: string, payload: unknown) {
    this.dispatchEvent(
      new MessageEvent(name, { data: JSON.stringify(payload) }),
    );
  }
}

test("local SSE fans plugin status changes to every subscriber and delivers reconnect snapshots", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const previous = globalThis.EventSource;
  globalThis.EventSource = FakeEventSource as unknown as typeof EventSource;
  t.after(() => {
    globalThis.EventSource = previous;
  });
  const transport = createLocalTransport();
  const seen: CodexAppServerEvent[][] = [[], []];
  let snapshots = 0;
  const subs = seen.map((events) =>
    transport.subscribeSessionsStream({
      onSessions: () => {
        snapshots++;
      },
      onSessionsUpdate: () => {},
      onSessionsRemoved: () => {},
      onCodexAppServerEvent: (value) => events.push(value),
    }),
  );
  const source = FakeEventSource.sources.at(-1)!;
  source.send("codexAppServerEvent", event);
  source.send("sessions", []);
  assert.deepEqual(seen, [[event], [event]]);
  assert.equal(snapshots, 2);
  for (const stop of subs) stop();
  t.mock.timers.tick(1_000);
  assert.equal(source.closed, true);
});

test("an agent or chat page gets the main home's plugin events on its stream", (t) => {
  const previous = globalThis.EventSource;
  globalThis.EventSource = FakeEventSource as unknown as typeof EventSource;
  const originalHome = getActiveCodexHomeId();
  t.after(() => {
    globalThis.EventSource = previous;
    setActiveCodexHomeId(originalHome);
  });
  setActiveCodexHomeId("agent:mock");
  const transport = createLocalTransport();
  const batches: unknown[] = [];
  const stop = transport.subscribePluginEvents({
    homeId: "main",
    since: () => "epoch:3",
    onBatch: (batch) => batches.push(batch),
  });
  const source = FakeEventSource.sources.at(-1)!;
  // The main home's stream (no codexHome), asking for plugin events.
  assert.match(source.url, /^\/api\/sessions\/stream\?/);
  assert.doesNotMatch(source.url, /codexHome/);
  assert.match(source.url, /pluginsSince=epoch%3A3/);
  const batch = { events: [], cursor: "epoch:4", reset: false };
  source.send("plugins", batch);
  assert.deepEqual(batches, [batch]);
  stop();
});

test("remote polling preserves plugin status and terminal failure details in encrypted delta delivery", async (t) => {
  const failure: CodexAppServerEvent = {
    type: "thread_status",
    threadId: "s",
    turnId: "failed",
    status: "idle",
    terminalStatus: "failed",
    error: { message: "Provider timeout", additionalDetails: "HTTP 503" },
    timestamp: Date.now(),
  };
  const client = {
    requestJson: async (path: string) => {
      assert.match(path, /^\/api\/sessions\/delta\?/);
      return {
        version: 2,
        isFullSnapshot: true,
        sessions: [],
        updates: [],
        removedSessionIds: [],
        skillsChangedSessionIds: [],
        codexAppServerEvents: [event, failure],
      };
    },
  } as unknown as RemoteClient;
  const transport = createRemoteTransport(client);
  const seen: CodexAppServerEvent[] = [];
  let snapshots = 0;
  const stop = transport.subscribeSessionsStream({
    onSessions: () => {
      snapshots++;
    },
    onSessionsUpdate: () => {},
    onSessionsRemoved: () => {},
    onCodexAppServerEvent: (value) => seen.push(value),
  });
  t.after(stop);
  await setImmediate();
  assert.equal(snapshots, 1);
  assert.deepEqual(seen, [event, failure]);
});

test("long service calls poll their job and stay on the original Codex home during a switch", async (t) => {
  const previous = globalThis.fetch;
  const calls: string[] = [];
  setActiveCodexHomeId("main");
  t.after(() => {
    globalThis.fetch = previous;
    setActiveCodexHomeId("main");
  });
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    calls.push(url);
    assert.match(url, /codexHome=main$/);
    if (init?.method === "POST") {
      setActiveCodexHomeId("work");
      return Response.json({ done: false, jobId: "job" });
    }
    return Response.json({ done: true, result: { connected: true } });
  };
  assert.deepEqual(
    await pluginApi().callService("example.worker", "settingsTest", {}),
    { connected: true },
  );
  assert.equal(calls.length, 2);
  assert.match(
    calls[0],
    /^\/api\/plugins\/services\/example\.worker\/settingsTest\?/,
  );
  assert.match(calls[1], /^\/api\/plugins\/jobs\/job\?/);
});

test("first-message jobs start, read and cancel on their Codex home", async (t) => {
  const previous = globalThis.fetch;
  const calls: Array<[string, string]> = [];
  t.after(() => {
    globalThis.fetch = previous;
  });
  globalThis.fetch = async (input, init) => {
    calls.push([init?.method ?? "GET", String(input)]);
    if (String(input).startsWith("/api/plugins/first-message?"))
      return Response.json({
        jobId: "job-1",
        chain: [{ pluginId: "prompt-allocator", label: null }],
      });
    return Response.json({
      state: "running",
      step: { pluginId: "prompt-allocator", label: null },
      progress: null,
      result: null,
      error: null,
    });
  };
  const api = createPluginApi("work");
  assert.deepEqual(
    await api.startFirstMessage({
      threadId: "thread-1",
      cwd: null,
      model: null,
      effort: null,
      mode: null,
      text: "Hello",
      imageCount: 0,
      audioCount: 0,
    }),
    {
      jobId: "job-1",
      chain: [{ pluginId: "prompt-allocator", label: null }],
    },
  );
  assert.equal((await api.readFirstMessage("job-1")).state, "running");
  await api.cancelFirstMessage("job-1");
  assert.deepEqual(calls, [
    ["POST", "/api/plugins/first-message?codexHome=work"],
    ["GET", "/api/plugins/first-message/job-1?codexHome=work"],
    ["POST", "/api/plugins/first-message/job-1/cancel?codexHome=work"],
  ]);
});

test("plugin registry operations stay scoped to their owning Codex home", async (t) => {
  const previous = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = async (input) => {
    urls.push(String(input));
    return Response.json({ plugins: [], files: [] });
  };
  t.after(() => {
    globalThis.fetch = previous;
  });

  const api = createPluginApi("work");
  await api.list();
  await api.install({ files: [] });
  await api.setEnabled("example.plugin", false);
  await api.restart("example.plugin");
  await api.logs("example.plugin");
  await api.uninstall("example.plugin");
  await api.source("example.plugin");
  await api.sourceFile("example.plugin", "client.mjs");

  assert.deepEqual(
    urls.map((value) => new URL(value, "http://codex-deck.local").pathname),
    [
      "/api/plugins",
      "/api/plugins/install",
      "/api/plugins/example.plugin/enabled",
      "/api/plugins/example.plugin/restart",
      "/api/plugins/example.plugin/logs",
      "/api/plugins/example.plugin",
      "/api/plugins/example.plugin/source",
      "/api/plugins/example.plugin/source",
    ],
  );
  for (const value of urls)
    assert.equal(
      new URL(value, "http://codex-deck.local").searchParams.get("codexHome"),
      "work",
    );
});

test("pluginApi.setEnabled forwards scope: global only when requested", async (t) => {
  const previous = globalThis.fetch;
  const bodies: unknown[] = [];
  globalThis.fetch = async (_input, init) => {
    bodies.push(init?.body ? JSON.parse(String(init.body)) : null);
    return Response.json({ ok: true });
  };
  t.after(() => {
    globalThis.fetch = previous;
  });

  const api = createPluginApi("main");
  await api.setEnabled("example.plugin", false);
  await api.setEnabled("example.plugin", false, [], "global");
  await api.setEnabled("example.plugin", true, ["dep.one"], "global");

  assert.deepEqual(bodies, [
    { enabled: false },
    { enabled: false, scope: "global" },
    { enabled: true, scope: "global", alsoEnable: ["dep.one"] },
  ]);
});
