import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PluginHost, type BuiltinPlugin } from "../../api/plugins/host";
import { PluginLogs } from "../../api/plugins/logs";
import { DECK_BUILTIN_PLUGINS } from "../../builtin-plugins/catalog";
import {
  builtinDependencyProblems,
  dependencyLoop,
} from "../../builtin-plugins/dependency-graph";
import type { BuiltinPluginMeta } from "../../builtin-plugins/types";
import { testPluginUuid } from "./test-utils";

const byId = new Map(
  DECK_BUILTIN_PLUGINS.map((plugin) => [plugin.manifest.id, plugin]),
);

test("the built-ins form a sound dependency graph without loops", () => {
  assert.deepEqual(builtinDependencyProblems(DECK_BUILTIN_PLUGINS), []);
  assert.equal(dependencyLoop(DECK_BUILTIN_PLUGINS), null);
  const edges = Object.fromEntries(
    DECK_BUILTIN_PLUGINS.filter((plugin) => plugin.dependsOn?.length).map(
      (plugin) => [plugin.manifest.id, plugin.dependsOn],
    ),
  );
  assert.deepEqual(edges, {
    "codex-deck.deep-search": ["codex-deck.sessions"],
    "codex-deck.workspaces": ["codex-deck.sessions"],
    "codex-deck.workflow-notifications": [
      "codex-deck.notifications",
      "codex-deck.workflow",
    ],
    "codex-deck.html-preview": ["codex-deck.files"],
    "codex-deck.dsh-addition": ["codex-deck.agents"],
    "codex-deck.agent-config": ["codex-deck.agents"],
  });
  // The catalog writes them into the manifests by UUID, as packages declare theirs.
  for (const plugin of DECK_BUILTIN_PLUGINS)
    assert.deepEqual(
      plugin.manifest.dependencies ?? [],
      (plugin.dependsOn ?? []).map((id) => ({
        uuid: byId.get(id)!.manifest.uuid,
        name: byId.get(id)!.manifest.name,
      })),
      plugin.manifest.id,
    );
  const split = Object.fromEntries(
    DECK_BUILTIN_PLUGINS.filter((plugin) => plugin.splitFrom).map((plugin) => [
      plugin.manifest.id,
      plugin.splitFrom,
    ]),
  );
  assert.deepEqual(split, {
    "codex-deck.drafts": "codex-deck.sessions",
    "codex-deck.deep-search": "codex-deck.sessions",
    "codex-deck.workspaces": "codex-deck.sessions",
    "codex-deck.warnings": "codex-deck.diagnostics",
    "codex-deck.performance": "codex-deck.diagnostics",
    "codex-deck.workflow-notifications": "codex-deck.notifications",
  });
  const uuids = DECK_BUILTIN_PLUGINS.map((plugin) => plugin.manifest.uuid);
  assert.equal(new Set(uuids).size, uuids.length, "every UUID is unique");
});

function meta(
  id: string,
  extra: Partial<BuiltinPluginMeta> & {
    homes?: BuiltinPluginMeta["manifest"]["homes"];
  } = {},
): BuiltinPluginMeta {
  const { homes, ...rest } = extra;
  return {
    manifest: {
      id,
      uuid: testPluginUuid(id),
      name: id,
      version: "1.0.0",
      description: `Test plugin ${id}.`,
      ...(homes ? { homes } : {}),
    },
    canDisable: true,
    defaultEnabled: true,
    hasClient: true,
    ...rest,
  };
}

test("the graph check refuses loops and dependencies that could block or misplace a built-in", () => {
  const loop = [
    meta("a", { dependsOn: ["b"] }),
    meta("b", { dependsOn: ["c"] }),
    meta("c", { dependsOn: ["a"] }),
    meta("d", { dependsOn: ["a"] }),
  ];
  assert.deepEqual(dependencyLoop(loop), ["a", "b", "c", "a"]);
  assert.deepEqual(builtinDependencyProblems(loop), [
    "dependency loop: a → b → c → a",
  ]);
  assert.deepEqual(
    builtinDependencyProblems([
      meta("self", { dependsOn: ["self"] }),
      meta("lost", { dependsOn: ["nowhere"], splitFrom: "gone" }),
      meta("core", { canDisable: false, dependsOn: ["optional"] }),
      meta("optional"),
      meta("everywhere", { dependsOn: ["codex-only"] }),
      meta("codex-only", { homes: ["codex"] }),
    ]),
    [
      "self depends on itself",
      "lost is split from unknown built-in gone",
      "lost depends on unknown built-in nowhere",
      "required core depends on optional, which can be disabled",
      "everywhere serves agent, chat homes, which codex-only does not",
      "dependency loop: self → self",
    ],
  );
});

async function host(t: test.TestContext, registry?: object) {
  const home = await mkdtemp(join(tmpdir(), "builtin-deps-"));
  const deckDir = join(home, "codex-deck");
  await mkdir(deckDir, { recursive: true });
  if (registry)
    await writeFile(
      join(deckDir, "plugin-registry.json"),
      JSON.stringify({ plugins: registry }),
    );
  const builtins: BuiltinPlugin[] = DECK_BUILTIN_PLUGINS.map((plugin) => ({
    ...plugin,
    definition: null,
  }));
  const start = async () => {
    const instance = new PluginHost({
      home: { id: "main", path: home, label: "Test", isMain: true },
      deckDir,
      builtins,
      watch: false,
      runnerLock: false,
      packages: false,
      logs: new PluginLogs({ console: false }),
    });
    await instance.start();
    return instance;
  };
  let current = await start();
  t.after(async () => {
    await current.stop();
    await rm(home, { recursive: true, force: true });
  });
  const state = async (id: string) =>
    (await current.snapshot()).plugins.find((plugin) => plugin.info.id === id);
  const stored = async () =>
    JSON.parse(await readFile(join(deckDir, "plugin-registry.json"), "utf8"))
      .plugins as Record<string, { enabled?: boolean }>;
  return {
    get host() {
      return current;
    },
    state,
    stored,
    async restart() {
      await current.stop();
      current = await start();
    },
  };
}

test("turning a built-in off blocks the built-ins that depend on it", async (t) => {
  const h = await host(t);
  assert.equal(
    (await h.state("codex-deck.html-preview"))?.state.kind,
    "active",
  );
  await h.host.setEnabled("codex-deck.files", false);
  const preview = (await h.state("codex-deck.html-preview"))!;
  assert.equal(preview.enabled, true);
  assert.equal(preview.state.kind, "blocked");
  assert.deepEqual(
    preview.dependencies.map((dependency) => [
      dependency.name,
      dependency.status,
    ]),
    [["Files", "disabled"]],
  );
  await h.host.setEnabled("codex-deck.files", true);
  assert.equal(
    (await h.state("codex-deck.html-preview"))?.state.kind,
    "active",
  );
});

test("a split-out built-in starts off where its origin was off, and is independent afterwards", async (t) => {
  const h = await host(t, { "codex-deck.diagnostics": { enabled: false } });
  assert.equal((await h.state("codex-deck.performance"))?.enabled, false);
  assert.equal((await h.state("codex-deck.warnings"))?.enabled, false);
  // Not inherited from an origin the user never turned off.
  assert.equal(
    (await h.state("codex-deck.workflow-notifications"))?.enabled,
    true,
  );

  await h.host.setEnabled("codex-deck.performance", true);
  await h.host.setEnabled("codex-deck.diagnostics", true);
  await h.host.setEnabled("codex-deck.diagnostics", false);
  await h.restart();
  assert.equal((await h.state("codex-deck.performance"))?.enabled, true);
  assert.equal((await h.state("codex-deck.warnings"))?.enabled, false);
});

test("turning off the origin of split-out built-ins leaves them running", async (t) => {
  const h = await host(t);
  await h.host.setEnabled("codex-deck.workflow", true);
  await h.host.setEnabled("codex-deck.notifications", false);
  // Workflow notifications depends on Notifications, so it is blocked, but it
  // stays enabled and runs again with Notifications.
  assert.equal(
    (await h.state("codex-deck.workflow-notifications"))?.state.kind,
    "blocked",
  );
  assert.equal(
    (await h.stored())["codex-deck.workflow-notifications"]?.enabled,
    true,
  );
  await h.restart();
  assert.equal(
    (await h.state("codex-deck.workflow-notifications"))?.enabled,
    true,
  );
  await h.host.setEnabled("codex-deck.notifications", true);
  assert.equal(
    (await h.state("codex-deck.workflow-notifications"))?.state.kind,
    "active",
  );
});

test("browsers hear when a built-in without a server half is turned off or on", async (t) => {
  const h = await host(t);
  const cursor = h.host.bus.cursor();
  await h.host.setEnabled("codex-deck.drafts", false);
  await h.host.setEnabled("codex-deck.drafts", true);
  const changes = h.host.bus
    .recent({ after: cursor })
    .events.filter((event) => event.name === "plugin/state-changed")
    .map((event) => event.payload);
  assert.deepEqual(changes, [
    { pluginId: "codex-deck.drafts", state: "disabled" },
    { pluginId: "codex-deck.drafts", state: "active" },
  ]);
});
