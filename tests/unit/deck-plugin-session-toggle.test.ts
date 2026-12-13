import assert from "node:assert/strict";
import test from "node:test";
import { Bot, Puzzle, Redo2 } from "lucide-react";
import type {
  ClientModule,
  PluginSessionStatus,
  PluginSnapshot,
} from "../../plugin-sdk";
import type { SessionRowExtension } from "../../builtin-plugins/sessions/types";
import {
  buildDeckPluginSessionRowExtensions,
  describeFirstMessageWait,
  visibleSessionTips,
} from "../../web/components/deck-plugin-contributions";
import { resolvePluginIcon } from "../../web/plugins/plugin-icon";
import {
  PluginClientRegistry,
  type PluginSessionTipState,
} from "../../web/plugin-host/registry";
import { fakePluginApi } from "../helpers/builtin-clients";
import { testPluginUuid } from "./test-utils";

function packageSnapshot(id: string): PluginSnapshot {
  return {
    info: {
      id,
      uuid: testPluginUuid(id),
      name: `${id} plugin`,
      version: "1.0.0",
      description: "",
      source: "package",
      scope: "home",
      hash: "h1",
    },
    enabled: true,
    canDisable: true,
    state: { kind: "active", since: 1 },
    provides: [],
    inject: { required: [], optional: [] },
    hasClient: true,
    clientRev: "c1",
    lastError: null,
    dependencies: [],
    origin: null,
    homes: ["codex", "agent", "chat"],
    disabledHomes: [],
  };
}

const modules: Record<string, ClientModule> = {
  "auto-recovery": {
    apply(ctx) {
      ctx.session.toggle({ label: "Auto recovery", icon: "redo" });
      ctx.session.tip();
    },
  },
  plain: {
    apply(ctx) {
      ctx.session.toggle({ label: "Plain", indicator: "none" });
    },
  },
  "tip-only": {
    apply(ctx) {
      ctx.session.tip();
    },
  },
  "no-toggle": { apply() {} },
};

const retrying: PluginSessionStatus = {
  phase: "waiting_retry",
  reason: "Retrying in 30s",
  nextAt: Date.now() + 30_000,
  actions: [{ id: "retry-now", label: "Retry now" }],
};

async function setup() {
  const toggles: Array<[string, string, boolean]> = [];
  const actions: Array<[string, string, string]> = [];
  const registry = new PluginClientRegistry({
    homeId: "main",
    api: fakePluginApi({
      toggle: async (pluginId: string, threadId: string, enabled: boolean) => {
        toggles.push([pluginId, threadId, enabled]);
        return { ok: true };
      },
      statusAction: async (
        pluginId: string,
        threadId: string,
        actionId: string,
      ) => {
        actions.push([pluginId, threadId, actionId]);
        return { ok: true };
      },
    }),
    loader: {
      loadClient: async (snapshot: PluginSnapshot) =>
        modules[snapshot.info.id] ?? null,
    } as never,
    stateStorage: null,
    stateEvents: null,
  });
  await registry.reconcile({
    plugins: Object.keys(modules).map(packageSnapshot),
    sessionUi: {
      "auto-recovery": {
        toggles: ["thread-1"],
        statuses: { "thread-1": retrying },
      },
      "tip-only": {
        toggles: [],
        statuses: { "thread-2": { phase: "idle", reason: "" } },
      },
    },
  });
  return { registry, toggles, actions };
}

function rows(registry: PluginClientRegistry, threadId: string) {
  const sessionUi = registry.sessionUi.getSnapshot();
  return buildDeckPluginSessionRowExtensions(
    registry.sessionToggles.getSnapshot(),
    threadId,
    (pluginId: string, id: string) => sessionUi[pluginId]?.statuses[id],
  );
}

test("plugin icon specs resolve lucide names, components and unknown names", () => {
  assert.equal(resolvePluginIcon("redo"), Redo2);
  assert.equal(resolvePluginIcon("redo-2"), Redo2);
  assert.equal(resolvePluginIcon("bot"), Bot);
  assert.equal(resolvePluginIcon("not-an-icon"), Puzzle);
  assert.equal(resolvePluginIcon(null), Puzzle);
  assert.equal(resolvePluginIcon(Bot), Bot);
});

test("registered session toggles become row extensions", async () => {
  const { registry, toggles } = await setup();
  const extensions = rows(registry, "thread-1");
  assert.deepEqual(
    extensions.map(
      ({
        id,
        label,
        icon,
        indicator,
        active,
        detail,
      }: SessionRowExtension) => ({
        id,
        label,
        icon,
        indicator,
        active,
        detail,
      }),
    ),
    [
      {
        id: "auto-recovery",
        label: "Auto recovery",
        icon: Redo2,
        indicator: "trailing",
        active: true,
        detail: "waiting retry: Retrying in 30s",
      },
      {
        id: "plain",
        label: "Plain",
        icon: Puzzle,
        indicator: "none",
        active: false,
        detail: undefined,
      },
    ],
  );
  await extensions[0].onToggle?.();
  await extensions[1].onToggle?.();
  assert.deepEqual(toggles, [
    ["auto-recovery", "thread-1", false],
    ["plain", "thread-1", true],
  ]);
  // The switch is optimistic: the rows already show the new state.
  assert.deepEqual(
    rows(registry, "thread-1").map((row: SessionRowExtension) => row.active),
    [false, true],
  );
});

test("a refused toggle reverts and is reported as a toast", async () => {
  const registry = new PluginClientRegistry({
    homeId: "main",
    api: fakePluginApi({
      toggle: async () => {
        throw new Error("Auto recovery needs a failed turn.");
      },
    }),
    loader: {
      loadClient: async (snapshot: PluginSnapshot) =>
        modules[snapshot.info.id] ?? null,
    } as never,
    stateStorage: null,
    stateEvents: null,
  });
  await registry.reconcile({ plugins: [packageSnapshot("plain")] });
  await rows(registry, "thread-1")[0].onToggle?.();
  assert.equal(rows(registry, "thread-1")[0].active, false);
  assert.deepEqual(
    registry.toasts.getSnapshot().map((toast) => toast.message),
    ["Auto recovery needs a failed turn."],
  );
});

test("tips show for threads with a status while the plugin's toggle is on", async () => {
  const { registry, actions } = await setup();
  const tips = registry.sessionTips.getSnapshot();
  const toggles = registry.sessionToggles.getSnapshot();
  assert.deepEqual(
    visibleSessionTips(tips, toggles, "thread-1").map(
      (tip: PluginSessionTipState) => tip.pluginId,
    ),
    ["auto-recovery"],
  );
  assert.deepEqual(
    visibleSessionTips(tips, toggles, "thread-2").map(
      (tip: PluginSessionTipState) => tip.pluginId,
    ),
    ["tip-only"],
  );
  assert.deepEqual(visibleSessionTips(tips, toggles, null), []);
  await registry.setSessionToggle("auto-recovery", "thread-1", false);
  assert.deepEqual(
    visibleSessionTips(
      registry.sessionTips.getSnapshot(),
      registry.sessionToggles.getSnapshot(),
      "thread-1",
    ),
    [],
  );
  await tips[0].runAction("thread-1", "retry-now");
  assert.deepEqual(actions, [["auto-recovery", "thread-1", "retry-now"]]);
});

test("first-message waits describe the running step of the transform chain", () => {
  const names: Record<string, string> = {
    "prompt-allocator": "Prompt Allocator",
    "session-memory": "Session memory",
  };
  const wait = {
    jobId: "job-1",
    homeId: "main",
    startedAt: 10,
    chain: [
      { pluginId: "prompt-allocator", label: "Allocating prompts…" },
      { pluginId: "session-memory", label: null },
    ],
    step: { pluginId: "session-memory", label: null },
    progress: "Reading 3 memories",
  };
  const pluginName = (id: string) => names[id] ?? id;
  assert.deepEqual(describeFirstMessageWait(wait, pluginName), {
    pluginName: "Session memory",
    waitingLabel: "Waiting for Session memory…",
    detail: "Reading 3 memories",
    startedAt: 10,
    plugins: [
      {
        id: "prompt-allocator",
        name: "Prompt Allocator",
        waitingLabel: "Allocating prompts…",
      },
      {
        id: "session-memory",
        name: "Session memory",
        waitingLabel: "Waiting for Session memory…",
      },
    ],
    completedCount: 1,
  });
  const first = describeFirstMessageWait(
    { ...wait, step: null, progress: null },
    pluginName,
  );
  assert.equal(first.pluginName, "Prompt Allocator");
  assert.equal(first.waitingLabel, "Allocating prompts…");
  assert.equal(first.detail, undefined);
  assert.equal(first.completedCount, 0);
});
