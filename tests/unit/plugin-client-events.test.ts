import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import type { PluginEvent } from "../../plugin-sdk";
import type { PluginEventsResponse } from "../../api/plugins/http-types";
import type { PluginEventsSubscriptionOptions } from "../../web/transport/types";
import {
  PluginEventHub,
  type VisibilitySource,
} from "../../web/plugin-host/events";
import { createLocalTransport } from "../../web/transport/local";
import { createRemoteTransport } from "../../web/transport/remote";
import type { RemoteClient } from "../../web/remote-client";
import { setActiveCodexHomeId } from "../../web/codex-home-scope";

function event(
  seq: number,
  name = "turn/failed",
  extra: Partial<PluginEvent> = {},
): PluginEvent {
  return {
    name,
    seq,
    epoch: "e1",
    at: seq,
    payload: { seq },
    threadId: null,
    to: null,
    client: true,
    ...extra,
  };
}

function fakeTransport() {
  const subscriptions: PluginEventsSubscriptionOptions[] = [];
  let active: PluginEventsSubscriptionOptions | null = null;
  let stops = 0;
  return {
    subscriptions,
    get active() {
      return active;
    },
    get stops() {
      return stops;
    },
    subscribe(options: PluginEventsSubscriptionOptions) {
      subscriptions.push(options);
      active = options;
      return () => {
        stops++;
        if (active === options) active = null;
      };
    },
  };
}

function fakeVisibility(initial = true) {
  let visible = initial;
  const listeners = new Set<() => void>();
  const source: VisibilitySource = {
    isVisible: () => visible,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    source,
    set(value: boolean) {
      visible = value;
      for (const listener of listeners) listener();
    },
  };
}

test("the hub follows the cursor, skips events it already delivered and never moves back", () => {
  const transport = fakeTransport();
  const hub = new PluginEventHub({
    subscribe: transport.subscribe,
    visibility: fakeVisibility().source,
  });
  const seen: number[] = [];
  hub.on({
    pluginId: "acme.demo",
    type: "turn/*",
    listener: (value) => void seen.push(value.seq),
  });
  hub.adoptCursor("e1:3");
  hub.adoptCursor("e1:1");
  hub.start();
  const options = transport.active!;
  assert.equal(options.since(), "e1:3");

  options.onBatch({
    events: [event(4), event(5)],
    cursor: "e1:5",
    reset: false,
  });
  assert.equal(options.since(), "e1:5");
  options.onBatch({
    events: [event(5), event(6)],
    cursor: "e1:6",
    reset: false,
  });
  options.onBatch({ events: [event(3)], cursor: "e1:4", reset: false });
  assert.deepEqual(seen, [4, 5, 6]);
  assert.equal(hub.cursor, "e1:6");
  hub.dispose();
  assert.equal(transport.stops, 1);
});

test("a reset batch adopts the new cursor and calls the resync listeners and onReset", () => {
  const transport = fakeTransport();
  let resets = 0;
  const hub = new PluginEventHub({
    subscribe: transport.subscribe,
    visibility: fakeVisibility().source,
    onReset: () => void resets++,
  });
  const resyncs: string[] = [];
  hub.onResync(() => resyncs.push("a"));
  const stop = hub.onResync(() => resyncs.push("b"));
  hub.adoptCursor("e1:9");
  hub.start();
  transport.active!.onBatch({ events: [], cursor: "e2:0", reset: true });
  stop();
  transport.active!.onBatch({ events: [], cursor: "e3:0", reset: true });
  assert.deepEqual(resyncs, ["a", "b", "a"]);
  assert.equal(resets, 2);
  assert.equal(transport.active!.since(), "e3:0");

  // Events of the new epoch are delivered even with lower sequence numbers.
  const seen: number[] = [];
  hub.on({
    pluginId: null,
    type: "*",
    listener: (value) => void seen.push(value.seq),
  });
  transport.active!.onBatch({
    events: [event(1, "turn/failed", { epoch: "e3" })],
    cursor: "e3:1",
    reset: false,
  });
  assert.deepEqual(seen, [1]);
  hub.dispose();
});

test("a hub started without a cursor resyncs on its first batch", () => {
  const transport = fakeTransport();
  let resets = 0;
  const hub = new PluginEventHub({
    subscribe: transport.subscribe,
    visibility: fakeVisibility().source,
    onReset: () => void resets++,
  });
  const seen: number[] = [];
  hub.on({
    pluginId: null,
    type: "*",
    listener: (value) => void seen.push(value.seq),
  });
  hub.start();
  assert.equal(transport.active!.since(), undefined);
  transport.active!.onBatch({ events: [], cursor: "e1:5", reset: false });
  assert.equal(resets, 1);
  assert.equal(hub.cursor, "e1:5");
  // A snapshot cursor no longer overrides the followed one.
  hub.adoptCursor("e1:2");
  transport.active!.onBatch({
    events: [event(6)],
    cursor: "e1:6",
    reset: false,
  });
  assert.deepEqual(seen, [6]);
  assert.equal(resets, 1);
  hub.dispose();
});

test("owner-only events reach only their plugin, while the host sees everything", (t) => {
  t.mock.method(console, "error", () => {});
  const transport = fakeTransport();
  const hub = new PluginEventHub({
    subscribe: transport.subscribe,
    visibility: fakeVisibility().source,
  });
  const seen: string[] = [];
  hub.on({
    pluginId: "acme.a",
    type: "ui/status-action",
    listener: (value) => void seen.push(`a:${value.seq}`),
  });
  hub.on({
    pluginId: "acme.b",
    type: "ui/status-action",
    listener: () => {
      throw new Error("listener bug");
    },
  });
  hub.on({
    pluginId: "acme.b",
    type: "*",
    listener: (value) => void seen.push(`b:${value.seq}`),
  });
  hub.on({
    pluginId: null,
    type: "ui/status-action",
    listener: (value) => void seen.push(`host:${value.seq}`),
  });
  hub.adoptCursor("e1:0");
  hub.start();
  transport.active!.onBatch({
    events: [
      event(1, "ui/status-action", { to: "acme.a" }),
      event(2, "ui/status-action"),
      event(3, "turn/started"),
    ],
    cursor: "e1:3",
    reset: false,
  });
  assert.deepEqual(seen, ["a:1", "host:1", "a:2", "b:2", "host:2", "b:3"]);
  hub.dispose();
});

test("the hub unsubscribes while hidden and resumes from its last cursor", () => {
  const transport = fakeTransport();
  const visibility = fakeVisibility(false);
  const hub = new PluginEventHub({
    subscribe: transport.subscribe,
    visibility: visibility.source,
  });
  const seen: number[] = [];
  hub.on({
    pluginId: null,
    type: "*",
    listener: (value) => void seen.push(value.seq),
  });
  hub.adoptCursor("e1:0");
  hub.start();
  assert.equal(transport.subscriptions.length, 0);

  visibility.set(true);
  const first = transport.active!;
  first.onBatch({ events: [event(1)], cursor: "e1:1", reset: false });

  visibility.set(false);
  assert.equal(transport.active, null);
  assert.equal(hub.connected, false);
  // A late batch of the closed subscription is ignored.
  first.onBatch({ events: [event(2)], cursor: "e1:2", reset: false });
  assert.deepEqual(seen, [1]);

  visibility.set(true);
  visibility.set(true);
  assert.equal(transport.subscriptions.length, 2);
  assert.equal(transport.active!.since(), "e1:1");
  transport.active!.onBatch({
    events: [event(2), event(3)],
    cursor: "e1:3",
    reset: false,
  });
  assert.deepEqual(seen, [1, 2, 3]);
  hub.dispose();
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

test("local mode carries plugin batches on the shared realtime stream and resumes from the cursor", (t) => {
  const previous = globalThis.EventSource;
  globalThis.EventSource = FakeEventSource as unknown as typeof EventSource;
  FakeEventSource.sources = [];
  setActiveCodexHomeId("main");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => {
    globalThis.EventSource = previous;
  });
  const transport = createLocalTransport();
  const stopSessions = transport.subscribeSessionsStream({
    onSessions: () => {},
    onSessionsUpdate: () => {},
    onSessionsRemoved: () => {},
  });
  assert.equal(FakeEventSource.sources.length, 1);
  assert.equal(FakeEventSource.sources[0].url, "/api/sessions/stream");

  let cursor = "e1:4";
  const batches: PluginEventsResponse[] = [];
  const errors: unknown[] = [];
  const stopPlugins = transport.subscribePluginEvents({
    since: () => cursor,
    onBatch: (batch) => {
      batches.push(batch);
      cursor = batch.cursor;
    },
    onError: (error) => errors.push(error),
  });
  // The open stream lacked the cursor, so it reconnects with it.
  assert.equal(FakeEventSource.sources.length, 2);
  assert.equal(FakeEventSource.sources[0].closed, true);
  const source = FakeEventSource.sources[1];
  assert.equal(source.url, "/api/sessions/stream?pluginsSince=e1%3A4");

  const batch = { events: [event(5)], cursor: "e1:5", reset: false };
  source.send("plugins", batch);
  assert.deepEqual(batches, [batch]);

  // A resubscription at the stream's position does not reconnect.
  stopPlugins();
  const stopAgain = transport.subscribePluginEvents({
    since: () => cursor,
    onBatch: (value) => batches.push(value),
  });
  assert.equal(FakeEventSource.sources.length, 2);

  source.onerror?.();
  assert.equal(errors.length, 0);
  t.mock.timers.tick(1_000);
  assert.equal(FakeEventSource.sources.length, 3);
  assert.equal(
    FakeEventSource.sources[2].url,
    "/api/sessions/stream?pluginsSince=e1%3A5",
  );

  stopAgain();
  stopSessions();
  assert.equal(FakeEventSource.sources[2].closed, true);
});

test("local plugin batches go only to subscribers of the stream's Codex home", (t) => {
  const previous = globalThis.EventSource;
  globalThis.EventSource = FakeEventSource as unknown as typeof EventSource;
  FakeEventSource.sources = [];
  setActiveCodexHomeId("work");
  t.after(() => {
    globalThis.EventSource = previous;
    setActiveCodexHomeId("main");
  });
  const transport = createLocalTransport();
  const received: string[] = [];
  const stopWork = transport.subscribePluginEvents({
    since: () => "e1:0",
    onBatch: () => void received.push("work"),
  });
  const stopMain = transport.subscribePluginEvents({
    homeId: "main",
    since: () => "e9:0",
    onBatch: () => void received.push("main"),
  });
  const source = FakeEventSource.sources.at(-1)!;
  assert.equal(
    source.url,
    "/api/sessions/stream?codexHome=work&pluginsSince=e1%3A0",
  );
  source.send("plugins", { events: [], cursor: "e1:1", reset: false });
  assert.deepEqual(received, ["work"]);
  stopMain();
  stopWork();
  assert.equal(source.closed, true);
});

test("remote mode long-polls plugin events with the cursor, home and a 25 s wait", async (t) => {
  t.mock.method(console, "error", () => {});
  const paths: string[] = [];
  let calls = 0;
  const client = {
    requestJson: async (path: string) => {
      paths.push(path);
      calls++;
      if (calls === 2) throw new Error("relay timeout");
      return {
        events: [event(calls + 4)],
        cursor: `e1:${calls + 4}`,
        reset: false,
      } satisfies PluginEventsResponse;
    },
  } as unknown as RemoteClient;
  const transport = createRemoteTransport(client);
  let cursor: string | undefined = "e1:4";
  const batches: PluginEventsResponse[] = [];
  const errors: unknown[] = [];
  const stop = transport.subscribePluginEvents({
    homeId: "work",
    since: () => cursor,
    onBatch: (batch) => {
      batches.push(batch);
      cursor = batch.cursor;
    },
    onError: (error) => errors.push(error),
  });
  await setImmediate();
  assert.deepEqual(paths, [
    "/api/plugins/events?since=e1%3A4&waitMs=25000&codexHome=work",
  ]);
  assert.equal(batches.length, 1);
  assert.equal(cursor, "e1:5");

  // The next poll fails: the error is reported and the poll backs off.
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(paths.length, 2);
  assert.equal(
    paths[1],
    "/api/plugins/events?since=e1%3A5&waitMs=25000&codexHome=work",
  );
  assert.deepEqual(
    errors.map((error) => (error as Error).message),
    ["relay timeout"],
  );
  // Stopping ends the backoff wait; no further polls happen.
  stop();
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(paths.length, 2);
});
