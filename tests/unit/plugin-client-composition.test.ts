import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  ClientModule,
  DeckAppState,
  DeckTransport,
  PluginSnapshot,
} from "../../plugin-sdk";
import type { UiPatch } from "../../api/plugins/composition";
import { PluginClientRegistry } from "../../web/plugin-host/registry";
import {
  bindTransportRegistry,
  requestJson,
  subscribeConversationStream,
} from "../../web/transport";
import {
  applyBuiltinClients,
  builtinSnapshot,
  fakePluginApi,
} from "../helpers/builtin-clients";
import { testPluginUuid } from "./test-utils";

const Piece = () => null;

function packageOf(
  id: string,
  options: { replaces?: string[]; hasClient?: boolean } = {},
): PluginSnapshot {
  return {
    ...builtinSnapshot("codex-deck.files"),
    info: {
      id,
      uuid: testPluginUuid(id),
      name: id,
      version: "1.0.0",
      description: "",
      source: "package",
      scope: "home",
      hash: "h1",
      ...(options.replaces ? { replaces: options.replaces } : {}),
    } as PluginSnapshot["info"],
    hasClient: options.hasClient ?? true,
    clientRev: `${id}-1`,
  };
}

/** A registry whose packages and built-ins are given as modules. */
function registryOf(
  t: test.TestContext,
  modules: Record<string, ClientModule>,
  options: { safeMode?: boolean } = {},
) {
  const registry = new PluginClientRegistry({
    homeId: "main",
    api: fakePluginApi(),
    stateStorage: null,
    stateEvents: null,
    ...options,
  });
  // Packages come from here too, not from a server.
  const loader = (registry as unknown as { loader: { loadClient: unknown } })
    .loader;
  loader.loadClient = async (plugin: PluginSnapshot) => modules[plugin.info.id];
  t.after(() => registry.dispose());
  const builtins = Object.fromEntries(
    Object.keys(modules).map((id) => [
      id,
      async () => ({ default: modules[id] }),
    ]),
  );
  return {
    registry,
    apply: (
      plugins: PluginSnapshot[],
      ui: Record<string, UiPatch> = {},
    ): Promise<void> =>
      registry.reconcile(
        { plugins, composition: { ui, problems: [], safeMode: false } },
        builtins,
      ),
    running: () =>
      registry.plugins
        .getSnapshot()
        .filter((plugin) => plugin.status === "active")
        .map((plugin) => plugin.id),
  };
}

const filesPane = (title: string): ClientModule => ({
  apply(ctx) {
    ctx.panes.register("right", { id: "files", title, component: Piece });
    ctx.commands.register({
      id: "open",
      title: `Open ${title}`,
      description: title,
      run() {},
    });
  },
});
const replaced = (id: string, by: string): PluginSnapshot => ({
  ...builtinSnapshot(id),
  state: { kind: "replaced", by },
});

test("a pane's explicit order and user patch take precedence over its package default", async (t) => {
  const plugin = packageOf("magpie");
  let order: number | undefined;
  const { registry, apply } = registryOf(t, {
    magpie: {
      apply(ctx) {
        const pane = { id: "magpie", title: "Magpie", component: Piece };
        ctx.panes.register("right", { ...pane, order });
        ctx.panes.register("left", pane);
      },
    },
  });
  const { left, right } = registry.stores.sortedPanes;
  await apply([plugin]);
  assert.equal(right.getSnapshot()[0].order, 55);
  assert.equal(left.getSnapshot()[0].order, 0);
  order = 0;
  plugin.clientRev = "magpie-2";
  await apply([plugin]);
  assert.equal(right.getSnapshot()[0].order, 0);
  await apply([plugin], { "pane.right:magpie/magpie": { order: 15 } });
  assert.equal(right.getSnapshot()[0].order, 15);
});

test("a patch hides, renames and reorders what plugins add, and undoing it restores them", async (t) => {
  const { registry, apply } = registryOf(t, {
    "codex-deck.files": filesPane("Files"),
    "codex-deck.git": {
      apply(ctx) {
        ctx.panes.register("right", {
          id: "git",
          title: "Git",
          component: Piece,
          order: 50,
        });
      },
    },
  });
  const plugins = [
    builtinSnapshot("codex-deck.files"),
    builtinSnapshot("codex-deck.git"),
  ];
  const titles = () =>
    registry.stores.sortedPanes.right.getSnapshot().map((entry) => entry.title);
  await apply(plugins);
  const before = titles();
  await apply(plugins, {
    "pane.right:codex-deck.git/git": { order: -1000, title: "Changes" },
    "pane.right:codex-deck.files/files": { hidden: true },
  });
  assert.deepEqual(titles(), ["Changes"]);
  await apply(plugins);
  assert.deepEqual(titles(), before);
});

test("a package that replaces a built-in takes its pane; the built-in returns when the package fails", async (t) => {
  let broken = false;
  const { registry, apply, running } = registryOf(t, {
    "codex-deck.files": filesPane("Files"),
    "my-files": {
      apply(ctx) {
        if (broken) throw new Error("boom");
        return filesPane("My files").apply(ctx);
      },
    },
  });
  const pane = () =>
    registry.stores.sortedPanes.right
      .getSnapshot()
      .map((entry) => [entry.key, entry.title]);
  const mine = packageOf("my-files", { replaces: ["codex-deck.files"] });
  await apply([replaced("codex-deck.files", "my-files"), mine]);
  assert.deepEqual(running(), ["my-files"]);
  assert.deepEqual(pane(), [["files", "My files"]]);

  broken = true;
  mine.clientRev = "my-files-2";
  await apply([replaced("codex-deck.files", "my-files"), mine]);
  for (let turn = 0; turn < 50 && !running().length; turn++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(running(), ["codex-deck.files"]);
  assert.deepEqual(pane(), [["files", "Files"]]);
});

test("a replacement without a client keeps the original's, and safe mode runs only built-ins", async (t) => {
  const modules = {
    "codex-deck.files": filesPane("Files"),
    "my-files": filesPane("My files"),
  };
  const half = registryOf(t, modules);
  await half.apply([
    replaced("codex-deck.files", "my-files"),
    packageOf("my-files", { hasClient: false }),
  ]);
  assert.deepEqual(half.running(), ["codex-deck.files"]);

  const safe = registryOf(t, modules, { safeMode: true });
  await safe.apply(
    [replaced("codex-deck.files", "my-files"), packageOf("my-files")],
    { "pane.right:codex-deck.files/files": { hidden: true } },
  );
  assert.deepEqual(safe.running(), ["codex-deck.files"]);
  assert.equal(safe.registry.stores.sortedPanes.right.getSnapshot().length, 1);
});

test("the highest priority draws a part; packages win ties and the shipped one stays last", async (t) => {
  const name = "conversation.header";
  const part = (priority?: number): ClientModule => ({
    apply(ctx) {
      ctx.components.register(name, { component: Piece, priority });
    },
  });
  const { registry, apply } = registryOf(t, {
    "codex-deck.conversation": part(),
    "a-tie": part(),
    "b-high": part(5),
  });
  await apply([
    builtinSnapshot("codex-deck.conversation"),
    packageOf("a-tie"),
    packageOf("b-high"),
  ]);
  const order = () =>
    registry.stores
      .component(name)
      .getSnapshot()
      .map((entry) => entry.pluginId);
  assert.deepEqual(order(), ["b-high", "a-tie", "codex-deck.conversation"]);
  await apply(
    [
      builtinSnapshot("codex-deck.conversation"),
      packageOf("a-tie"),
      packageOf("b-high"),
    ],
    { [`component:b-high/${name}`]: { hidden: true } },
  );
  assert.deepEqual(order(), ["a-tie", "codex-deck.conversation"]);
});

test("every part the app draws has a shipped version, which renders with the app's props", async (t) => {
  const registry = await applyBuiltinClients();
  t.after(() => registry.dispose());
  const { readFile } = await import("node:fs/promises");
  const contract = await readFile(
    "web/plugin-host/shell-components.ts",
    "utf8",
  );
  const names = [...contract.matchAll(/^ {2}"([a-z.-]+)": /gm)].map(
    (match) => match[1],
  );
  assert.ok(names.length >= 50);
  for (const name of names)
    assert.equal(
      registry.stores.component(name).getSnapshot().length,
      1,
      `${name} has no shipped version`,
    );

  // By path: the type-checked test program has no JSX support.
  const load = (path: string) => import(path) as Promise<any>;
  const { PluginRegistryProvider } = await load("../../web/plugin-host/react");
  const { DeckComponent } = await load("../../web/plugin-host/component");
  const html = renderToStaticMarkup(
    React.createElement(
      PluginRegistryProvider,
      { registry },
      React.createElement(DeckComponent, {
        name: "conversation.empty",
        props: {},
      }),
    ),
  );
  assert.match(html, /^<div class="flex h-full[^>]*>.*Select a session/);
});

test("replacing a built-in made of parts keeps the parts the package does not draw", async (t) => {
  const parts = (...names: string[]): ClientModule => ({
    apply(ctx) {
      for (const name of names)
        ctx.components.register(name, { component: Piece });
    },
  });
  const { registry, apply } = registryOf(t, {
    "codex-deck.dialogs": parts("dialog.review", "dialog.permissions"),
    "my-review": parts("dialog.review"),
  });
  await apply([
    replaced("codex-deck.dialogs", "my-review"),
    packageOf("my-review", { replaces: ["codex-deck.dialogs"] }),
  ]);
  const drawn = (name: string) =>
    registry.stores.component(name).getSnapshot()[0]?.pluginId;
  assert.equal(drawn("dialog.review"), "my-review");
  assert.equal(drawn("dialog.permissions"), "codex-deck.dialogs");
});

function fakeTransport(
  overrides: Partial<DeckTransport> = {},
): DeckTransport & { calls: string[] } {
  const calls: string[] = [];
  const noopSub = (name: string) => () => {
    calls.push(`sub:${name}`);
    return () => calls.push(`unsub:${name}`);
  };
  return {
    calls,
    requestJson: async <T>(url: string) => {
      calls.push(`req:${url}`);
      return { base: url } as T;
    },
    requestCodexSnapshot: async <T>(url: string) => {
      calls.push(`snap:${url}`);
      return { snap: url } as T;
    },
    subscribeConversationHoverSettings: noopSub("hover"),
    subscribeCodexDeckUpdateOutput: noopSub("update"),
    subscribeSessionsStream: noopSub("sessions"),
    subscribeTerminalsStream: noopSub("terminals"),
    subscribeWorkflowsStream: noopSub("workflows"),
    subscribeWorkflowDaemonStatusStream: noopSub("workflow-daemon"),
    subscribeWorkflowDetailStream: noopSub("workflow-detail"),
    subscribeConversationStream: (sessionId) => {
      calls.push(`sub:conv:${sessionId}`);
      return () => calls.push(`unsub:conv:${sessionId}`);
    },
    subscribeTerminalStream: noopSub("terminal"),
    subscribePluginEvents: noopSub("plugins"),
    subscribeOriginsChanged: noopSub("origins"),
    notifyConversationMutation: (sessionId) =>
      calls.push(`notify:conv:${sessionId}`),
    notifyWorkflowMutation: (key) => calls.push(`notify:wf:${key ?? ""}`),
    ...overrides,
  };
}

test("built-in transport and state plugins register shipped defaults", async (t) => {
  const registry = await applyBuiltinClients([
    "codex-deck.transport",
    "codex-deck.state",
  ]);
  t.after(() => registry.dispose());
  assert.deepEqual(
    registry.stores.sortedTransports
      .getSnapshot()
      .map((entry) => entry.pluginId),
    ["codex-deck.transport"],
  );
  assert.deepEqual(
    registry.stores.sortedAppControllers
      .getSnapshot()
      .map((entry) => entry.pluginId),
    ["codex-deck.state"],
  );
});

test("ctx.transport wraps requests and streams in priority order, respects patches, and recovers on failure", async (t) => {
  const trace: string[] = [];
  const { registry, apply } = registryOf(t, {
    "codex-deck.transport": {
      apply(ctx) {
        ctx.transport.register({ id: "transport", create: () => ({}) });
      },
    },
    "low-net": {
      apply(ctx) {
        ctx.transport.register({
          id: "net",
          priority: 1,
          create: (next) => ({
            async requestJson<T>(url: string, init?: RequestInit) {
              trace.push(`low:${url}`);
              const result = await next.requestJson<Record<string, unknown>>(
                url,
                init,
              );
              return { ...result, low: true } as T;
            },
            subscribeSessionsStream(handlers) {
              trace.push("low:sub");
              return next.subscribeSessionsStream(handlers);
            },
          }),
        });
      },
    },
    "high-net": {
      apply(ctx) {
        ctx.transport.register({
          id: "net",
          priority: 5,
          create: (next) => ({
            async requestJson<T>(url: string, init?: RequestInit) {
              trace.push(`high:${url}`);
              if (url === "/api/plugins") throw new Error("broke plugins");
              if (url === "/api/custom-fail")
                throw new Error("intentional block");
              const result = await next.requestJson<Record<string, unknown>>(
                url,
                init,
              );
              return { ...result, high: true } as T;
            },
          }),
        });
      },
    },
    "broken-net": {
      apply(ctx) {
        ctx.transport.register({
          id: "broken",
          priority: 10,
          create: () => {
            throw new Error("cannot initialize transport");
          },
        });
      },
    },
  });

  const plugins = [
    replaced("codex-deck.transport", "high-net"),
    packageOf("low-net"),
    packageOf("high-net", { replaces: ["codex-deck.transport"] }),
    packageOf("broken-net"),
  ];
  await apply(plugins);

  const base = fakeTransport();
  const composed = registry.composeTransportFor(base, {
    connection: "local",
    homeId: "main",
  });
  const res = await composed.requestJson<Record<string, unknown>>("/api/ping");
  assert.deepEqual(res, { base: "/api/ping", low: true, high: true });
  assert.deepEqual(trace, ["high:/api/ping", "low:/api/ping"]);

  // Snapshot reads also flow through overridden requestJson.
  const snap =
    await composed.requestCodexSnapshot!<Record<string, unknown>>("/api/snap");
  assert.deepEqual(snap, { base: "/api/snap", low: true, high: true });

  // Omitted subscribeSessionsStream delegates through high-net -> low-net -> base.
  const unsub = composed.subscribeSessionsStream({
    onSessions() {},
    onSessionsUpdate() {},
    onSessionsRemoved() {},
  });
  unsub();
  assert.ok(trace.includes("low:sub"));
  assert.ok(base.calls.includes("sub:sessions"));
  assert.ok(base.calls.includes("unsub:sessions"));

  // Recovery routes (/api/plugins) fall back cleanly when a package fails.
  const recovered =
    await composed.requestJson<Record<string, unknown>>("/api/plugins");
  assert.deepEqual(recovered, { base: "/api/plugins", low: true });

  // Non-recovery routes propagate intentional rejections from the plugin.
  await assert.rejects(
    composed.requestJson("/api/custom-fail"),
    /intentional block/,
  );

  // Patching `transport:high-net/net` hidden drops high-net immediately.
  trace.length = 0;
  await apply(plugins, { "transport:high-net/net": { hidden: true } });
  const afterHide = registry.composeTransportFor(base, {
    connection: "local",
    homeId: "main",
  });
  assert.deepEqual(await afterHide.requestJson("/api/ping"), {
    base: "/api/ping",
    low: true,
  });
  assert.deepEqual(trace, ["low:/api/ping"]);
});

test("bindTransportRegistry rebinds live streams when package transports change and resets conversations", async (t) => {
  let activeSub = 0;
  let resets = 0;
  const seen: string[] = [];
  const { registry, apply } = registryOf(t, {
    "codex-deck.transport": {
      apply(ctx) {
        ctx.transport.register({ id: "transport", create: () => ({}) });
      },
    },
    "custom-stream": {
      apply(ctx) {
        ctx.transport.register({
          id: "stream",
          create: () => ({
            requestJson: async <T>(url: string) => {
              seen.push(`custom:${url}`);
              return { ok: true, url } as T;
            },
            subscribeConversationStream(sessionId, handlers) {
              activeSub += 1;
              seen.push(`sub:${sessionId}`);
              handlers.onMessages([]);
              return () => {
                activeSub -= 1;
                seen.push(`unsub:${sessionId}`);
              };
            },
          }),
        });
      },
    },
  });

  const unbind = bindTransportRegistry(registry);
  t.after(unbind);

  // Built-in only: activating it keeps the base transport with zero rebinds.
  await apply([builtinSnapshot("codex-deck.transport")]);

  // Installing a package transport makes requestJson and live streams switch over.
  await apply([
    builtinSnapshot("codex-deck.transport"),
    packageOf("custom-stream"),
  ]);
  assert.deepEqual(await requestJson("/api/check"), {
    ok: true,
    url: "/api/check",
  });

  const unsub = subscribeConversationStream("s1", {
    onMessages() {},
    onReset() {
      resets += 1;
    },
  });
  t.after(unsub);
  assert.equal(activeSub, 1);
  assert.equal(resets, 0);

  // Updating priority triggers clean rebind (dispose old, reset, subscribe new).
  await apply(
    [builtinSnapshot("codex-deck.transport"), packageOf("custom-stream")],
    { "transport:custom-stream/stream": { priority: 20 } },
  );
  assert.equal(activeSub, 1);
  assert.equal(resets, 1);
  assert.deepEqual(seen, ["custom:/api/check", "sub:s1", "unsub:s1", "sub:s1"]);
});

test("ctx.app observes and transforms state, wraps actions, and isolates errors", async (t) => {
  const log: string[] = [];
  let observedCount = 0;
  let capturedActions:
    | Parameters<ClientModule["apply"]>[0]["app"]["actions"]
    | null = null;

  const { registry, apply } = registryOf(t, {
    "codex-deck.state": {
      apply(ctx) {
        ctx.app.register({ id: "controller", actions: () => ({}) });
      },
    },
    "state-mod": {
      apply(ctx) {
        capturedActions = ctx.app.actions;
        ctx.app.state.subscribe(() => {
          observedCount += 1;
        });
        ctx.app.register({
          id: "mod",
          priority: 2,
          transformState: (state) => ({
            ...state,
            sessions: state.sessions.map((session) => ({
              ...session,
              display: `[mod] ${session.display}`,
            })),
          }),
          actions: (next, api) => ({
            async sendMessage(input) {
              log.push(`mod:send:${input.text}`);
              if (input.text === "block") return false;
              if (input.text === "boom") throw new Error("guard crashed");
              return next.sendMessage({
                ...input,
                text: `${input.text} (sessions=${api.getState().sessions.length})`,
              });
            },
            selectSession(sessionId) {
              log.push(`mod:select:${sessionId}`);
              next.selectSession(sessionId);
            },
            navigate: {
              view(id, args) {
                log.push(`mod:view:${id}`);
                next.navigate.view(id, args);
              },
            },
          }),
        });
      },
    },
    "broken-state": {
      apply(ctx) {
        ctx.app.register({
          id: "bad",
          priority: 10,
          transformState: () => {
            throw new Error("bad transform");
          },
          actions: () => ({
            selectSession() {
              throw new Error("bad select");
            },
          }),
        });
      },
    },
  });

  registry.setBaseAppActions({
    selectSession: (id) => log.push(`base:select:${id}`),
    sendMessage: async (input) => {
      log.push(`base:send:${input.text}`);
      return true;
    },
    navigate: {
      session: (id) => log.push(`base:nav-session:${id}`),
      pane: () => true,
      view: (id) => log.push(`base:nav-view:${id}`),
      settings: (id) => log.push(`base:nav-settings:${id ?? ""}`),
    },
  });

  const baseState: DeckAppState = {
    ...registry.baseAppState.getSnapshot(),
    sessions: [
      {
        id: "s-1",
        display: "Hello",
        project: "/tmp/p",
        timestamp: 1,
      },
    ],
  };
  registry.setAppState(baseState);

  const plugins = [
    replaced("codex-deck.state", "state-mod"),
    packageOf("state-mod", { replaces: ["codex-deck.state"] }),
    packageOf("broken-state"),
  ];
  await apply(plugins);

  // Broken transform is isolated; state-mod transform still applies.
  assert.equal(
    registry.appState.getSnapshot().sessions[0]?.display,
    "[mod] Hello",
  );
  assert.ok(observedCount >= 1);

  // selectSession falls back past broken-state into state-mod -> base.
  capturedActions!.selectSession("s-1");
  assert.deepEqual(log, ["mod:select:s-1", "base:select:s-1"]);

  // sendMessage wraps, blocks cleanly, and fails closed on throw.
  log.length = 0;
  assert.equal(await capturedActions!.sendMessage({ text: "hi" }), true);
  assert.deepEqual(log, ["mod:send:hi", "base:send:hi (sessions=1)"]);

  log.length = 0;
  assert.equal(await capturedActions!.sendMessage({ text: "block" }), false);
  assert.deepEqual(log, ["mod:send:block"]);

  log.length = 0;
  assert.equal(await capturedActions!.sendMessage({ text: "boom" }), false);
  assert.deepEqual(log, ["mod:send:boom"]);

  // navigate passes through app controller wrappers (both ctx.app.actions and registry.navigator()).
  log.length = 0;
  registry.navigator().view("custom/v1");
  assert.deepEqual(log, ["mod:view:custom/v1", "base:nav-view:custom/v1"]);

  // Patching `app:state-mod/mod` hidden removes its transform and action wrapper.
  await apply(plugins, {
    "app:state-mod/mod": { hidden: true },
    "app:broken-state/bad": { hidden: true },
  });
  assert.equal(registry.appState.getSnapshot().sessions[0]?.display, "Hello");
  log.length = 0;
  assert.equal(await capturedActions!.sendMessage({ text: "plain" }), true);
  assert.deepEqual(log, ["base:send:plain"]);
});

test("safe mode skips package transport and app controller registrations", async (t) => {
  const { registry, apply } = registryOf(
    t,
    {
      "codex-deck.transport": {
        apply(ctx) {
          ctx.transport.register({ id: "transport", create: () => ({}) });
        },
      },
      "codex-deck.state": {
        apply(ctx) {
          ctx.app.register({ id: "controller", actions: () => ({}) });
        },
      },
      "pkg-core": {
        apply(ctx) {
          ctx.transport.register({ id: "t", create: () => ({}) });
          ctx.app.register({
            id: "s",
            transformState: (state) => ({ ...state, sessions: [] }),
          });
        },
      },
    },
    { safeMode: true },
  );
  await apply([
    replaced("codex-deck.transport", "pkg-core"),
    replaced("codex-deck.state", "pkg-core"),
    packageOf("pkg-core", {
      replaces: ["codex-deck.transport", "codex-deck.state"],
    }),
  ]);
  assert.deepEqual(
    registry.stores.sortedTransports
      .getSnapshot()
      .map((entry) => entry.pluginId),
    ["codex-deck.transport"],
  );
  assert.deepEqual(
    registry.stores.sortedAppControllers
      .getSnapshot()
      .map((entry) => entry.pluginId),
    ["codex-deck.state"],
  );
});
