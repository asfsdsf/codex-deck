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
});
