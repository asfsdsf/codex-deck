import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PluginHost, type BuiltinPlugin } from "../../api/plugins/host";
import { PluginLogs } from "../../api/plugins/logs";
import type { PluginContext, PluginDefinition } from "../../api/plugins/types";
import { testPluginUuid } from "./test-utils";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check: () => boolean | Promise<boolean>, label: string) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (await check()) return;
    await wait(10);
  }
  assert.fail(`Timed out waiting for ${label}`);
}

/** A package plugin whose server records its scope, dataDir and storage. */
async function writePackage(pluginsDir: string, id: string, marker: string) {
  const dir = join(pluginsDir, id);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "plugin.json"),
    JSON.stringify({
      id,
      uuid: testPluginUuid(id),
      name: id,
      version: "1.0.0",
      description: `${id} fixture`,
      server: "server.mjs",
    }),
  );
  await writeFile(
    join(dir, "server.mjs"),
    `export default {
  provides: ["${id}"],
  apply(ctx) {
    ctx.provide("${id}", {
      marker: () => "${marker}",
      scope: () => ctx.plugin.scope,
      dataDir: () => ctx.dataDir,
      home: () => ctx.home.id,
      read: async () => (await ctx.storage.get("shared"))?.value ?? null,
      write: async (value) => { await ctx.storage.set("shared", value); },
    }, { expose: ["marker", "scope", "dataDir", "home", "read", "write"] });
  },
};
`,
  );
}

interface Homes {
  root: string;
  globalDir: string;
  main: { path: string; deckDir: string };
  other: { path: string; deckDir: string };
}

async function homes(t: test.TestContext): Promise<Homes> {
  const root = await mkdtemp(join(tmpdir(), "plugins-global-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const main = join(root, "main");
  const other = join(root, "other");
  return {
    root,
    globalDir: join(main, "codex-deck", "global"),
    main: { path: main, deckDir: join(main, "codex-deck") },
    other: { path: other, deckDir: join(other, "codex-deck") },
  };
}

async function startHost(
  t: test.TestContext,
  options: {
    id: string;
    home: { path: string; deckDir: string };
    globalDir: string;
    globalRunner?: boolean;
    builtins?: BuiltinPlugin[];
  },
): Promise<PluginHost> {
  const host = new PluginHost({
    home: {
      id: options.id,
      path: options.home.path,
      label: options.id,
      isMain: options.id === "main",
    },
    deckDir: options.home.deckDir,
    builtins: options.builtins ?? [],
    global: { deckDir: options.globalDir, runner: options.globalRunner },
    watch: false,
    runnerLock: false,
    logs: new PluginLogs({ console: false }),
    timing: { retryBaseMs: 10, retryMaxMs: 50 },
  });
  await host.start();
  t.after(() => host.stop());
  return host;
}

const call = (host: PluginHost, id: string, method: string, params?: unknown) =>
  host.services.callExposed(id, method, params, {
    kind: "browser",
    pluginId: null,
  });

test("a global package runs in every home with one shared storage and dataDir", async (t) => {
  const h = await homes(t);
  await writePackage(join(h.globalDir, "plugins"), "shared-demo", "g1");
  const main = await startHost(t, {
    id: "main",
    home: h.main,
    globalDir: h.globalDir,
  });
  const other = await startHost(t, {
    id: "other",
    home: h.other,
    globalDir: h.globalDir,
  });

  for (const host of [main, other]) {
    const plugin = (await host.snapshot()).plugins.find(
      (item) => item.info.id === "shared-demo",
    );
    assert.equal(plugin?.info.scope, "global");
    assert.equal(plugin?.state.kind, "active");
    assert.equal(await call(host, "shared-demo", "scope"), "global");
    assert.equal(
      await call(host, "shared-demo", "dataDir"),
      join(h.globalDir, "plugin-data", "shared-demo", "files"),
    );
  }
  // Each home runs its own unit, against its own home.
  assert.equal(await call(main, "shared-demo", "home"), "main");
  assert.equal(await call(other, "shared-demo", "home"), "other");

  await call(main, "shared-demo", "write", "from main");
  assert.equal(await call(other, "shared-demo", "read"), "from main");

  // Configuration is shared too: it lives in the global registry.
  await other.setConfig("shared-demo", { color: "blue" });
  assert.deepEqual(await main.getConfig("shared-demo"), { color: "blue" });
  const globalRegistry = JSON.parse(
    await readFile(join(h.globalDir, "plugin-registry.json"), "utf8"),
  );
  assert.deepEqual(globalRegistry.plugins["shared-demo"].config, {
    color: "blue",
  });
});

test("a home can disable a global plugin for itself only", async (t) => {
  const h = await homes(t);
  await writePackage(join(h.globalDir, "plugins"), "shared-demo", "g1");
  const main = await startHost(t, {
    id: "main",
    home: h.main,
    globalDir: h.globalDir,
  });
  const other = await startHost(t, {
    id: "other",
    home: h.other,
    globalDir: h.globalDir,
  });

  await other.setEnabled("shared-demo", false);
  const state = async (host: PluginHost) =>
    (await host.snapshot()).plugins.find(
      (item) => item.info.id === "shared-demo",
    );
  assert.equal((await state(other))?.enabled, false);
  assert.equal(other.services.has("shared-demo"), false);
  await main.reconcile();
  assert.equal((await state(main))?.enabled, true);
  assert.equal(main.services.has("shared-demo"), true);

  // The choice is the home's: stored in its own registry, not the global one.
  const otherRegistry = JSON.parse(
    await readFile(join(h.other.deckDir, "plugin-registry.json"), "utf8"),
  );
  assert.deepEqual(otherRegistry.plugins["shared-demo"], { enabled: false });
  await assert.rejects(
    readFile(join(h.globalDir, "plugin-registry.json"), "utf8"),
  );

  await other.setEnabled("shared-demo", true);
  assert.equal(await call(other, "shared-demo", "marker"), "g1");
});

test("a home package with the id of a global package is reported, the global one runs", async (t) => {
  const h = await homes(t);
  await writePackage(join(h.globalDir, "plugins"), "same-id", "global");
  await writePackage(join(h.other.deckDir, "plugins"), "same-id", "home");
  await writePackage(join(h.other.deckDir, "plugins"), "home-only", "home");
  const other = await startHost(t, {
    id: "other",
    home: h.other,
    globalDir: h.globalDir,
  });
  const snapshot = await other.snapshot();
  assert.equal(await call(other, "same-id", "marker"), "global");
  assert.equal(
    snapshot.plugins.find((item) => item.info.id === "same-id")?.info.scope,
    "global",
  );
  assert.equal(
    snapshot.plugins.find((item) => item.info.id === "home-only")?.info.scope,
    "home",
  );
  assert.deepEqual(
    snapshot.packageErrors.map(({ id, error }) => ({ id, error })),
    [
      {
        id: "same-id",
        error: "A plugin installed for all Codex homes already uses this id.",
      },
    ],
  );
  assert.equal(
    await call(other, "home-only", "dataDir"),
    join(h.other.deckDir, "plugin-data", "home-only", "files"),
  );
});

test("globalLease exists only in the global runner; a global built-in keeps its data in the global folder", async (t) => {
  const h = await homes(t);
  const started: string[] = [];
  const dataDirs: string[] = [];
  const definition = (home: string): PluginDefinition => ({
    apply(ctx: PluginContext) {
      dataDirs.push(ctx.dataDir);
      ctx.child({
        inject: ["globalLease"],
        apply() {
          started.push(home);
        },
      });
    },
  });
  const builtin = (home: string): BuiltinPlugin => ({
    manifest: {
      id: "codex-deck.office",
      uuid: testPluginUuid("codex-deck.office"),
      name: "Office",
      version: "1.0.0",
      description: "Office fixture",
    },
    definition: definition(home),
    canDisable: true,
    defaultEnabled: true,
    hasClient: false,
    scope: "global",
  });
  const main = await startHost(t, {
    id: "main",
    home: h.main,
    globalDir: h.globalDir,
    globalRunner: true,
    builtins: [builtin("main")],
  });
  const other = await startHost(t, {
    id: "other",
    home: h.other,
    globalDir: h.globalDir,
    builtins: [builtin("other")],
  });
  await until(() => started.includes("main"), "the global runner");
  await other.reconcile();
  assert.deepEqual(started, ["main"]);
  assert.equal(main.isGlobalRunner, true);
  assert.equal(other.isGlobalRunner, false);
  assert.equal(main.services.has("globalLease"), true);
  assert.equal(other.services.has("globalLease"), false);
  assert.deepEqual(dataDirs, [
    join(h.globalDir, "plugin-data", "codex-deck.office", "files"),
    join(h.globalDir, "plugin-data", "codex-deck.office", "files"),
  ]);
  assert.equal((await other.snapshot()).plugins[0]?.info.scope, "global");
});

test("without global plugins configured, a global built-in is the home's", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "plugins-global-none-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let dataDir = "";
  const host = new PluginHost({
    home: { id: "main", path: root, label: "Main", isMain: true },
    deckDir: join(root, "codex-deck"),
    builtins: [
      {
        manifest: {
          id: "codex-deck.office",
          uuid: testPluginUuid("codex-deck.office"),
          name: "Office",
          version: "1.0.0",
          description: "Office fixture",
        },
        definition: {
          apply(ctx) {
            dataDir = ctx.dataDir;
          },
        },
        canDisable: true,
        defaultEnabled: true,
        hasClient: false,
        scope: "global",
      },
    ],
    watch: false,
    runnerLock: false,
    logs: new PluginLogs({ console: false }),
  });
  await host.start();
  t.after(() => host.stop());
  assert.equal(
    dataDir,
    join(root, "codex-deck", "plugin-data", "codex-deck.office", "files"),
  );
  assert.equal((await host.snapshot()).plugins[0]?.info.scope, "home");
  await assert.rejects(
    host.setEnabled("codex-deck.office", false, [], "global"),
    /cannot manage plugins for all Codex homes/,
  );
});

test("a global plugin can be disabled globally while preserving and recording per-home choices", async (t) => {
  const h = await homes(t);
  await writePackage(join(h.globalDir, "plugins"), "shared-demo", "g1");
  await writePackage(join(h.main.deckDir, "plugins"), "home-only", "h1");
  const main = await startHost(t, {
    id: "main",
    home: h.main,
    globalDir: h.globalDir,
  });
  const other = await startHost(t, {
    id: "other",
    home: h.other,
    globalDir: h.globalDir,
  });
  const state = async (host: PluginHost, id = "shared-demo") =>
    (await host.snapshot()).plugins.find((item) => item.info.id === id)!;

  // Reject global toggle on a home-only plugin.
  await assert.rejects(
    main.setEnabled("home-only", false, [], "global"),
    /not a global plugin/,
  );

  // Record home-wise disable in `other`, keep `main` enabled.
  await other.setEnabled("shared-demo", false);
  assert.equal((await state(other)).enabled, false);
  assert.equal((await state(other)).globalEnabled, true);
  assert.equal((await state(other)).homeEnabled, false);
  assert.equal((await state(main)).enabled, true);
  assert.equal((await state(main)).globalEnabled, true);
  assert.equal((await state(main)).homeEnabled, true);

  // Disable globally: stops `main`, keeps `other`'s recorded home choice intact.
  const otherEvents: string[] = [];
  other.bus.subscribe("test", "plugin/state-changed", (payload) => {
    otherEvents.push(`${payload.pluginId}:${payload.state}`);
  });
  await main.setEnabled("shared-demo", false, [], "global");
  await other.reconcile();
  await other.bus.idle();

  assert.equal((await state(main)).enabled, false);
  assert.equal((await state(main)).globalEnabled, false);
  assert.equal((await state(main)).homeEnabled, true);
  assert.equal(main.services.has("shared-demo"), false);

  assert.equal((await state(other)).enabled, false);
  assert.equal((await state(other)).globalEnabled, false);
  assert.equal((await state(other)).homeEnabled, false);
  assert.ok(otherEvents.includes("shared-demo:disabled"));

  const globalReg = JSON.parse(
    await readFile(join(h.globalDir, "plugin-registry.json"), "utf8"),
  );
  assert.equal(globalReg.plugins["shared-demo"].enabled, false);
  const otherReg = JSON.parse(
    await readFile(join(h.other.deckDir, "plugin-registry.json"), "utf8"),
  );
  assert.equal(otherReg.plugins["shared-demo"].enabled, false);

  // Re-enable globally: `main` runs again, while `other` stays disabled.
  await main.setEnabled("shared-demo", true, [], "global");
  await other.reconcile();

  assert.equal((await state(main)).enabled, true);
  assert.equal((await state(main)).globalEnabled, true);
  assert.equal((await state(main)).homeEnabled, true);
  assert.equal(main.services.has("shared-demo"), true);

  assert.equal((await state(other)).enabled, false);
  assert.equal((await state(other)).globalEnabled, true);
  assert.equal((await state(other)).homeEnabled, false);
  assert.equal(other.services.has("shared-demo"), false);

  // Disable globally again, then flip per-home choices while globally disabled.
  await main.setEnabled("shared-demo", false, [], "global");
  await other.reconcile();

  const mainEvents: string[] = [];
  main.bus.subscribe("test", "plugin/state-changed", (payload) => {
    mainEvents.push(`${payload.pluginId}:${payload.state}`);
  });
  await main.setEnabled("shared-demo", false);
  await other.setEnabled("shared-demo", true);
  await main.bus.idle();

  assert.ok(mainEvents.includes("shared-demo:disabled"));
  assert.equal((await state(main)).enabled, false);
  assert.equal((await state(main)).globalEnabled, false);
  assert.equal((await state(main)).homeEnabled, false);
  // `other` recorded homeEnabled=true, but stays off while globally disabled.
  assert.equal((await state(other)).enabled, false);
  assert.equal((await state(other)).globalEnabled, false);
  assert.equal((await state(other)).homeEnabled, true);
  assert.equal(other.services.has("shared-demo"), false);

  // Re-enable globally: new per-home choices take effect (`other` runs, `main` stays off).
  await other.setEnabled("shared-demo", true, [], "global");
  await main.reconcile();

  assert.equal((await state(main)).enabled, false);
  assert.equal((await state(main)).globalEnabled, true);
  assert.equal((await state(main)).homeEnabled, false);
  assert.equal(main.services.has("shared-demo"), false);

  assert.equal((await state(other)).enabled, true);
  assert.equal((await state(other)).globalEnabled, true);
  assert.equal((await state(other)).homeEnabled, true);
  assert.equal(other.services.has("shared-demo"), true);
});

test("globally disabling a dependency blocks dependents and reports global disable", async (t) => {
  const h = await homes(t);
  const base: BuiltinPlugin = {
    manifest: {
      id: "codex-deck.base-global",
      uuid: testPluginUuid("codex-deck.base-global"),
      name: "Base Global",
      version: "1.0.0",
      description: "Base",
    },
    definition: { apply() {} },
    canDisable: true,
    defaultEnabled: true,
    hasClient: false,
    scope: "global",
  };
  const child: BuiltinPlugin = {
    manifest: {
      id: "codex-deck.child-global",
      uuid: testPluginUuid("codex-deck.child-global"),
      name: "Child Global",
      version: "1.0.0",
      description: "Child",
      dependencies: [{ uuid: base.manifest.uuid, name: "Base Global" }],
    },
    definition: { apply() {} },
    canDisable: true,
    defaultEnabled: true,
    hasClient: false,
    scope: "global",
  };
  const host = await startHost(t, {
    id: "main",
    home: h.main,
    globalDir: h.globalDir,
    builtins: [base, child],
  });
  const snap = async (id: string) =>
    (await host.snapshot()).plugins.find((item) => item.info.id === id)!;

  await host.setEnabled("codex-deck.base-global", false, [], "global");
  const blockedChild = await snap("codex-deck.child-global");
  assert.equal(blockedChild.state.kind, "blocked");
  assert.equal(blockedChild.dependencies[0]?.status, "disabled");
  assert.equal(blockedChild.dependencies[0]?.installed?.globalEnabled, false);

  // Disabling child in this home and trying to re-enable it in this home
  // fails with a clear global-disable error (even with home-scope alsoEnable).
  await host.setEnabled("codex-deck.child-global", false);
  await assert.rejects(
    host.setEnabled("codex-deck.child-global", true, [
      "codex-deck.base-global",
    ]),
    /Base Global is disabled globally/,
  );

  // Re-enabling base globally lets child enable and run again.
  await host.setEnabled("codex-deck.base-global", true, [], "global");
  await host.setEnabled("codex-deck.child-global", true);
  assert.equal((await snap("codex-deck.child-global")).state.kind, "active");

  // Patch files still pin global enablement too.
  const [globalPatch] = await host.readPatches();
  await host.writePatch(
    "global",
    `{ "plugins": { "codex-deck.base-global": { "enabled": false } } }`,
    globalPatch.rev,
  );
  await assert.rejects(
    host.setEnabled("codex-deck.base-global", true, [], "global"),
    /plugins\.patch\.jsonc/,
  );
});
