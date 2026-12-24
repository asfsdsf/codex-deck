import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import {
  composePlugins,
  mergeConfig,
  parsePluginPatch,
  type CompositionPlugin,
  type PluginPatchDocument,
} from "../../api/plugins/composition";
import { dumpPlugins } from "../../api/plugins/dump";
import { PluginHost, type BuiltinPlugin } from "../../api/plugins/host";
import { PluginPatchStore } from "../../api/plugins/patches";
import type { PluginDefinition } from "../../api/plugins/types";
import { testPluginUuid } from "./test-utils";

function plugin(
  id: string,
  options: Partial<CompositionPlugin> = {},
): CompositionPlugin {
  return {
    id,
    uuid: testPluginUuid(id),
    name: id,
    version: "1.0.0",
    scope: "home",
    source: "builtin",
    canDisable: true,
    enabled: true,
    dependencies: [],
    ...options,
  };
}

const layer = (
  plugins: PluginPatchDocument["plugins"],
  file = "patch",
  ui: PluginPatchDocument["ui"] = {},
) => ({ scope: "home" as const, file, patch: { plugins, ui } });

test("patch files take comments and trailing commas, and name what is wrong", () => {
  const patch = parsePluginPatch(`{
    // turn Git off
    "plugins": {
      "codex-deck.git": { "enabled": false, }, /* note */
      "a": { "config": { "url": "http://x/*not a comment*/", "q": "a\\",}" } },
    },
  }`);
  assert.equal(patch.plugins["codex-deck.git"].enabled, false);
  assert.deepEqual(patch.plugins.a.config, {
    url: "http://x/*not a comment*/",
    q: 'a",}',
  });
  assert.deepEqual(parsePluginPatch(" // nothing\n"), { plugins: {}, ui: {} });
  assert.throws(() => parsePluginPatch(`{"plugin": {}}`), /unknown keys/);
  assert.throws(
    () => parsePluginPatch(`{"plugins": {"a": {"enabled": "no"}}}`),
    /plugins\["a"\]\.enabled/,
  );
  assert.throws(
    () => parsePluginPatch(`{"ui": {"files": {"hidden": true}}}`),
    /does not name/,
  );
  assert.throws(() => parsePluginPatch("{"), /Not valid JSON/);
});

test("configuration patches merge, and null removes a key", () => {
  assert.deepEqual(
    mergeConfig({ a: 1, b: { c: 2, d: 3 } }, { b: { c: null, e: 4 }, f: [1] }),
    { a: 1, b: { d: 3, e: 4 }, f: [1] },
  );
  assert.deepEqual(mergeConfig(undefined, { a: null }), {});
  assert.equal(mergeConfig({ a: 1 }, undefined)?.constructor, Object);
});

test("the home's patch wins over the shared one, and both over saved choices", () => {
  const result = composePlugins(
    [
      plugin("a", { enabled: false }),
      plugin("b"),
      plugin("need", { canDisable: false }),
    ],
    [
      layer(
        { a: { enabled: true, config: { x: 1 } }, b: { enabled: false } },
        "global",
        { "pane.right:a/one": { order: 1, hidden: true } },
      ),
      layer(
        {
          b: { enabled: true },
          a: { config: { y: 2 } },
          need: { enabled: false },
          gone: { enabled: false },
        },
        "home",
        { "pane.right:a/one": { hidden: false } },
      ),
    ],
  );
  assert.equal(result.own.get("a"), true);
  assert.equal(result.own.get("b"), true);
  assert.equal(result.own.get("need"), true);
  assert.equal(result.pins.get("b")?.enabled, "home");
  assert.deepEqual(result.config.get("a"), [{ x: 1 }, { y: 2 }]);
  assert.deepEqual(result.ui["pane.right:a/one"], { order: 1, hidden: false });
  assert.match(result.problems[0].message, /required/);
  assert.match(result.problems[1].message, /not installed/);
});

test("a replacement serves its target's dependents and gives way when it cannot run", () => {
  const files = plugin("files", { enabled: false });
  const user = plugin("user", { dependencies: [{ uuid: files.uuid }] });
  const mine = plugin("mine", { source: "package" });
  const patch = [layer({ files: { replaceWith: "mine" } })];
  const ok = composePlugins([files, user, mine], patch);
  assert.equal(ok.replaced.get("files"), "mine");
  assert.equal(ok.blocked.has("user"), false);

  for (const broken of [
    plugin("mine", { enabled: false }),
    plugin("mine", { broken: "boom" }),
    plugin("mine", { dependencies: [{ uuid: testPluginUuid("absent") }] }),
  ]) {
    const result = composePlugins([files, user, broken], patch);
    assert.equal(result.replaced.size, 0);
    // The target is back to its own choice, which was off.
    assert.equal(result.blocked.has("user"), true);
    assert.equal(result.problems.length, 1);
  }
});

test("core, self, chained and loop replacements are refused", () => {
  const all = [
    plugin("codex-deck.core"),
    plugin("a"),
    plugin("b"),
    plugin("c"),
  ];
  const result = composePlugins(all, [
    layer({
      "codex-deck.core": { replaceWith: "c" },
      a: { replaceWith: "b" },
      b: { replaceWith: "a" },
    }),
  ]);
  assert.equal(result.replaced.size, 0);
  assert.equal(result.problems.length, 3);
});

const builtin = (
  id: string,
  definition: PluginDefinition<any>,
  extra: Partial<BuiltinPlugin> = {},
): BuiltinPlugin => ({
  manifest: {
    id,
    uuid: testPluginUuid(id),
    name: id,
    version: "1.0.0",
    description: id,
  },
  definition,
  canDisable: true,
  defaultEnabled: true,
  hasClient: false,
  ...extra,
});

async function deck(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "deck-composition-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function start(
  t: TestContext,
  deckDir: string,
  builtins: BuiltinPlugin[],
  options: { safeMode?: boolean } = {},
) {
  const host = new PluginHost({
    home: { id: "main", path: deckDir, label: "Main", isMain: true },
    deckDir,
    builtins,
    packages: false,
    watch: false,
    runnerLock: false,
    timing: { retryBaseMs: 1, retryMaxMs: 1, maxAttempts: 2 },
    ...options,
  });
  t.after(() => host.stop());
  await host.start();
  const state = async (id: string) =>
    (await host.snapshot()).plugins.find((item) => item.info.id === id)!;
  return { host, state };
}

const provider = (label: string, emits?: string): PluginDefinition => ({
  provides: ["files"],
  apply(ctx) {
    ctx.routes.get("/who", (c) => c.text(label));
    if (label !== "original" && !ctx.plugin.replaces?.length) return;
    ctx.provide("files", { who: () => label });
    if (emits) ctx.emit(emits, {});
  },
});

function pair(definition = provider("mine", "files-original/changed")) {
  const mine = builtin("mine", definition, { source: "package" });
  mine.manifest.replaces = ["files-original"];
  return [builtin("files-original", provider("original")), mine];
}

test("a package takes over a built-in's services, events and routes, and hands them back", async (t) => {
  const { host, state } = await start(t, await deck(t), pair());
  const who = async () => {
    const service = host.services.resolve("files", { kind: "host" } as never)!;
    const response = await host.fetchRoute(
      "files-original",
      new Request("http://x/who"),
    );
    return [(service.who as () => string)(), await response.text()];
  };
  assert.deepEqual(await who(), ["original", "original"]);
  await assert.rejects(
    host.setReplacement("mine", "files-original"),
    /does not say/,
  );

  await host.setReplacement("files-original", "mine");
  assert.deepEqual(await who(), ["mine", "mine"]);
  assert.deepEqual((await state("files-original")).state, {
    kind: "replaced",
    by: "mine",
  });
  assert.deepEqual((await state("mine")).info.replaces, ["files-original"]);

  await host.setEnabled("mine", false);
  assert.deepEqual(await who(), ["original", "original"]);
  await host.setEnabled("mine", true);
  assert.deepEqual(await who(), ["mine", "mine"]);
  await host.setReplacement("files-original", null);
  assert.deepEqual(await who(), ["original", "original"]);
});

test("the original returns when its replacement keeps failing", async (t) => {
  const { host, state } = await start(
    t,
    await deck(t),
    pair({
      apply() {
        throw new Error("boom");
      },
    }),
  );
  await host.setReplacement("files-original", "mine");
  for (let round = 0; round < 200; round++) {
    if ((await state("files-original")).state.kind === "active") break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal((await state("files-original")).state.kind, "active");
  assert.equal(host.services.providerOf("files"), "files-original");
  assert.match((await host.snapshot()).composition.problems[0].message, /boom/);
});

test("patch files apply live, pin the window's switches and survive a bad edit", async (t) => {
  const deckDir = await deck(t);
  const seen: unknown[] = [];
  const { host, state } = await start(t, deckDir, [
    builtin("a", {
      apply(_ctx, config) {
        seen.push(config);
      },
    }),
    builtin("b", { apply() {} }),
  ]);
  await host.setConfig("a", { keep: 1, over: 1 });
  let changes = 0;
  host.bus.subscribe("test", "plugin/composition-changed", () => {
    changes++;
  });
  const [file] = await host.readPatches();
  assert.equal(file.exists, false);
  await host.writePatch(
    "home",
    `{ "plugins": { "a": { "config": { "over": 2 } }, "b": { "enabled": false } },
       "ui": { "pane.right:a/x": { "hidden": true } } }`,
    file.rev,
  );
  assert.deepEqual(seen.at(-1), { keep: 1, over: 2 });
  assert.deepEqual(await host.getConfig("a"), { keep: 1, over: 1 });
  assert.equal((await state("b")).state.kind, "disabled");
  await assert.rejects(host.setEnabled("b", true), /plugins\.patch\.jsonc/);
  await assert.rejects(
    host.writePatch("home", "{}", file.rev),
    /changed since/,
  );
  await host.bus.idle();
  assert.equal(changes, 1);

  await writeFile(file.file, "{ broken");
  await host.reconcile();
  assert.equal((await state("b")).state.kind, "disabled");
  const snapshot = await host.snapshot();
  assert.match(snapshot.composition.problems[0].message, /not used as it is/);
  assert.deepEqual(snapshot.composition.ui, {
    "pane.right:a/x": { hidden: true },
  });

  const safe = await start(t, deckDir, [builtin("b", { apply() {} })], {
    safeMode: true,
  });
  assert.equal((await safe.state("b")).state.kind, "active");
});

test("saving an empty patch removes the file", async (t) => {
  const store = new PluginPatchStore("home", await deck(t));
  await store.write("{}", (await store.read()).rev);
  assert.equal(await readFile(store.file, "utf8"), "{}");
  await assert.rejects(
    async () => store.write("{ nope", (await store.read()).rev),
    /Not valid JSON/,
  );
  await store.write(" ", (await store.read()).rev);
  assert.equal((await store.read()).exists, false);
});

test("the dump explains each plugin without running package code", async (t) => {
  const deckDir = await deck(t);
  const globalDeckDir = join(deckDir, "global");
  const folder = join(deckDir, "plugins", "mine");
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, "plugin.json"),
    JSON.stringify({
      id: "mine",
      uuid: testPluginUuid("mine"),
      name: "Mine",
      version: "1.0.0",
      description: "Mine",
      server: "server.mjs",
      replaces: ["a"],
    }),
  );
  await writeFile(join(folder, "server.mjs"), "process.exit(9);");
  await writeFile(
    join(deckDir, "plugins.patch.jsonc"),
    `{ "plugins": { "a": { "replaceWith": "mine" } } }`,
  );
  const dump = await dumpPlugins({
    deckDir,
    globalDeckDir,
    builtins: [builtin("a", { apply() {} })],
  });
  const [a, mine] = dump.plugins;
  assert.equal(a.state, "replaced");
  assert.equal(a.replacedBy, "mine");
  assert.match(a.setBy!.replaceWith!, /plugins\.patch\.jsonc$/);
  assert.equal(mine.state, "runs");
  assert.deepEqual(dump.problems, []);
});
