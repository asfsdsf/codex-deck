import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { PluginError } from "../../api/plugins/errors";
import { PackageLoader, type PackageRecord } from "../../api/plugins/loader";
import {
  isValidPluginId,
  parsePluginManifest,
} from "../../api/plugins/manifest";
import { PluginRegistry } from "../../api/plugins/registry";
import type { PluginContext } from "../../api/plugins/types";
import { testPluginUuid } from "./test-utils";

async function tempDir(t: test.TestContext, prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function writeFiles(
  root: string,
  files: Record<string, string | Buffer>,
): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const target = join(root, ...path.split("/"));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  }
}

/** JSON text; a plugin manifest (it has an id) gets its id's test UUID. */
function manifestJson(manifest: Record<string, unknown>): string {
  const value =
    typeof manifest.id === "string" && manifest.description !== undefined
      ? { ...manifest, uuid: testPluginUuid(manifest.id) }
      : manifest;
  return `${JSON.stringify(value, null, 2)}\n`;
}

function errorWithCode(code: string, pattern?: RegExp) {
  return (error: unknown) => {
    assert.ok(error instanceof PluginError, `expected PluginError: ${error}`);
    assert.equal(error.code, code);
    if (pattern) assert.match(error.message, pattern);
    return true;
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

const GOOD_MANIFEST = {
  id: "my-plugin",
  uuid: testPluginUuid("my-plugin"),
  name: "My Plugin",
  version: "1.2.3",
  description: "Does useful things.",
};

/* ------------------------------------------------------------------ */
/* Manifest                                                           */
/* ------------------------------------------------------------------ */

test("parsePluginManifest accepts a complete manifest", () => {
  const manifest = parsePluginManifest({
    ...GOOD_MANIFEST,
    name: "  My Plugin  ",
    author: "Someone",
    server: "dist/server.mjs",
    client: "client.js",
  });
  assert.deepEqual(manifest, {
    ...GOOD_MANIFEST,
    author: "Someone",
    server: "dist/server.mjs",
    client: "client.js",
  });
  assert.deepEqual(parsePluginManifest(GOOD_MANIFEST), GOOD_MANIFEST);
  assert.equal(
    parsePluginManifest({ ...GOOD_MANIFEST, version: "2.0.0-beta.1+build.5" })
      .version,
    "2.0.0-beta.1+build.5",
  );
});

test("plugin ids follow the id pattern", () => {
  for (const id of ["a", "0abc", "a.b_c-d", "my.plugin", "x".repeat(64)]) {
    assert.equal(isValidPluginId(id), true, id);
    assert.equal(parsePluginManifest({ ...GOOD_MANIFEST, id }).id, id);
  }
  for (const id of [
    "",
    "A",
    "My-plugin",
    "-a",
    ".a",
    "_a",
    "a b",
    "a/b",
    "x".repeat(65),
    5,
    null,
  ]) {
    assert.equal(isValidPluginId(id), false, String(id));
    assert.throws(
      () => parsePluginManifest({ ...GOOD_MANIFEST, id }),
      errorWithCode("invalid-input", /id/),
    );
  }
});

test("the codex-deck. id prefix is reserved for built-ins", () => {
  const input = { ...GOOD_MANIFEST, id: "codex-deck.example" };
  assert.throws(
    () => parsePluginManifest(input),
    errorWithCode("invalid-input", /reserved/),
  );
  assert.equal(
    parsePluginManifest(input, { builtin: true }).id,
    "codex-deck.example",
  );
});

test("unknown manifest keys are rejected and listed", () => {
  assert.throws(
    () =>
      parsePluginManifest({
        ...GOOD_MANIFEST,
        schemaVersion: 1,
        capabilities: [],
      }),
    (error: unknown) => {
      errorWithCode("invalid-input", /schemaVersion, capabilities/)(error);
      assert.deepEqual((error as PluginError).details, {
        unknownKeys: ["schemaVersion", "capabilities"],
      });
      return true;
    },
  );
});

test("manifest fields and entry paths are validated", () => {
  for (const input of [
    null,
    [],
    "plugin",
    { ...GOOD_MANIFEST, name: "" },
    { ...GOOD_MANIFEST, name: "   " },
    { ...GOOD_MANIFEST, description: 3 },
    { ...GOOD_MANIFEST, author: null },
    { ...GOOD_MANIFEST, version: "1.0" },
    { ...GOOD_MANIFEST, version: "v1.0.0" },
    { ...GOOD_MANIFEST, version: "01.0.0" },
    { id: "a", name: "A", version: "1.0.0" },
  ]) {
    assert.throws(
      () => parsePluginManifest(input),
      errorWithCode("invalid-input"),
      JSON.stringify(input),
    );
  }
  for (const path of [
    "/server.mjs",
    "../server.mjs",
    "lib/../server.mjs",
    "./server.mjs",
    "lib//server.mjs",
    "lib\\server.mjs",
    "C:/server.mjs",
    "server.ts",
    "server.cjs",
    "node_modules/pkg/index.js",
    "",
    7,
  ]) {
    for (const field of ["server", "client"]) {
      assert.throws(
        () => parsePluginManifest({ ...GOOD_MANIFEST, [field]: path }),
        errorWithCode("invalid-input", new RegExp(field)),
        `${field}: ${String(path)}`,
      );
    }
  }
});

/* ------------------------------------------------------------------ */
/* Registry                                                           */
/* ------------------------------------------------------------------ */

test("registry reads, enables, configures and removes entries", async (t) => {
  const root = await tempDir(t, "codex-deck-plugin-registry-");
  const file = join(root, "codex-deck", "plugin-registry.json");
  const registry = new PluginRegistry(file);
  let notifications = 0;
  const unsubscribe = registry.subscribe(() => {
    notifications += 1;
  });

  assert.deepEqual(await registry.read(), {});
  assert.equal(await registry.getConfig("alpha"), undefined);

  await registry.setEnabled("alpha", false);
  assert.deepEqual(await registry.read(), { alpha: { enabled: false } });
  await registry.setConfig("alpha", { mode: "fast", limits: [1, 2] });
  assert.deepEqual(await registry.getConfig("alpha"), {
    mode: "fast",
    limits: [1, 2],
  });
  assert.deepEqual(await registry.read(), {
    alpha: { enabled: false, config: { mode: "fast", limits: [1, 2] } },
  });
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), {
    plugins: {
      alpha: { enabled: false, config: { mode: "fast", limits: [1, 2] } },
    },
  });

  await registry.setConfig("alpha", null);
  assert.deepEqual(await registry.read(), { alpha: { enabled: false } });

  await registry.setConfig("beta", 42);
  assert.equal(await registry.getConfig("beta"), 42);
  await registry.setConfig("beta", null);
  assert.deepEqual(await registry.read(), { alpha: { enabled: false } });

  await registry.remove("alpha");
  assert.deepEqual(await registry.read(), {});
  assert.equal(notifications, 6);

  // No-op writes do not notify.
  await registry.remove("alpha");
  await registry.setConfig("alpha", null);
  assert.equal(notifications, 6);

  unsubscribe();
  await registry.setEnabled("alpha", true);
  assert.equal(notifications, 6);

  await assert.rejects(
    registry.setEnabled("Bad Id", true),
    errorWithCode("invalid-input"),
  );
  assert.deepEqual((await readdir(dirname(file))).sort(), [
    "plugin-registry.json",
  ]);
});

test("registry reports a corrupt file as an internal error", async (t) => {
  const root = await tempDir(t, "codex-deck-plugin-registry-");
  const file = join(root, "plugin-registry.json");
  const registry = new PluginRegistry(file);
  for (const text of [
    "{not json",
    "[]",
    '{"plugins": []}',
    '{"plugins": {"ok": {"enabled": "yes"}}}',
    '{"plugins": {"__proto__": {}}}',
  ]) {
    await writeFile(file, text);
    await assert.rejects(registry.read(), errorWithCode("internal"), text);
    await assert.rejects(
      registry.setEnabled("ok", true),
      errorWithCode("internal"),
      text,
    );
  }
});

test("two registries on the same file keep each other's writes", async (t) => {
  const root = await tempDir(t, "codex-deck-plugin-registry-");
  const file = join(root, "plugin-registry.json");
  const first = new PluginRegistry(file);
  const second = new PluginRegistry(file);
  const writes: Promise<void>[] = [];
  for (let index = 0; index < 20; index += 1) {
    const registry = index % 2 === 0 ? first : second;
    writes.push(registry.setEnabled(`plugin-${index}`, index % 3 === 0));
    writes.push(registry.setConfig(`plugin-${index}`, { index }));
  }
  await Promise.all(writes);
  const entries = await second.read();
  assert.equal(Object.keys(entries).length, 20);
  for (let index = 0; index < 20; index += 1) {
    assert.deepEqual(entries[`plugin-${index}`], {
      enabled: index % 3 === 0,
      config: { index },
    });
  }
});

/* ------------------------------------------------------------------ */
/* Package loader                                                     */
/* ------------------------------------------------------------------ */

const SERVER_SOURCE = `import { run } from "./engine.mjs";
import { tag } from "dep";
export default {
  provides: ["demo.service"],
  inject: { optional: ["other.service"] },
  apply(ctx) {
    ctx.out.push(run() + ":" + tag);
  },
};
`;

function engineSource(version: string): string {
  return `export function run() { return "${version}"; }\n`;
}

const CLIENT_SOURCE = `export default function client() { return "héllo"; }\n`;
const ICON = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, 255]);

async function createWorkspace(t: test.TestContext) {
  const root = await tempDir(t, "codex-deck-plugin-loader-");
  const pluginsDir = join(root, "codex-deck", "plugins");
  const cacheDir = join(root, "codex-deck", "plugin-cache");
  const outside = join(root, "outside.txt");
  await writeFile(outside, "secret");
  const demo = join(pluginsDir, "demo");
  await writeFiles(demo, {
    "plugin.json": manifestJson({
      id: "demo",
      name: "Demo",
      version: "1.0.0",
      description: "Demo plugin.",
      server: "server.mjs",
      client: "client.js",
    }),
    "server.mjs": SERVER_SOURCE,
    "engine.mjs": engineSource("v1"),
    "client.js": CLIENT_SOURCE,
    "assets/icon.png": ICON,
    ".DS_Store": "junk",
    ".git/HEAD": "ref: refs/heads/main\n",
    "node_modules/dep/package.json": manifestJson({
      name: "dep",
      version: "1.0.0",
      type: "module",
      exports: "./index.js",
    }),
    "node_modules/dep/index.js": `export const tag = "dep";\n`,
  });
  // Directory junctions work without Developer Mode or admin rights on Windows.
  if (process.platform === "win32") {
    const external = join(root, "external");
    await mkdir(external);
    await writeFile(join(external, "outside.txt"), "secret");
    await symlink(external, join(demo, "escape.txt"), "junction");
    await symlink(
      join(root, "missing-target"),
      join(demo, "broken.txt"),
      "junction",
    );
  } else {
    await symlink(outside, join(demo, "escape.txt"));
    await symlink(join(root, "missing-target"), join(demo, "broken.txt"));
  }
  await symlink(demo, join(demo, "assets", "loop"), "junction");
  await writeFiles(join(pluginsDir, "mismatch"), {
    "plugin.json": manifestJson({ ...GOOD_MANIFEST, id: "other" }),
  });
  await writeFiles(join(pluginsDir, "missing-entry"), {
    "plugin.json": manifestJson({
      ...GOOD_MANIFEST,
      id: "missing-entry",
      server: "server.mjs",
    }),
  });
  await writeFiles(join(pluginsDir, "broken-json"), {
    "plugin.json": "{",
  });
  await writeFiles(join(pluginsDir, "not-a-plugin"), { "README.md": "hi" });
  await writeFiles(pluginsDir, { "README.md": "top-level file" });
  const loader = new PackageLoader({ pluginsDir, cacheDir });
  return { root, pluginsDir, cacheDir, demo, loader };
}

async function scanOne(
  loader: PackageLoader,
  id: string,
): Promise<PackageRecord> {
  const { records } = await loader.scan();
  const record = records.find((entry) => entry.id === id);
  assert.ok(record, `expected a record for ${id}`);
  return record;
}

function fakeContext(): PluginContext & { out: string[] } {
  return { out: [] } as unknown as PluginContext & { out: string[] };
}

test("scan lists valid packages and reports broken ones", async (t) => {
  const { demo, pluginsDir, loader } = await createWorkspace(t);
  const { records, errors } = await loader.scan();

  assert.deepEqual(
    records.map((record) => record.id),
    ["demo"],
  );
  const [record] = records;
  assert.equal(record.dir, demo);
  assert.equal(record.manifest.server, "server.mjs");
  assert.deepEqual(record.files, [
    "assets/icon.png",
    "client.js",
    "engine.mjs",
    "plugin.json",
    "server.mjs",
  ]);
  assert.match(record.hash, /^[0-9a-f]{64}$/);
  assert.equal(
    record.clientRev,
    createHash("sha256").update(CLIENT_SOURCE).digest("hex"),
  );

  const byId = new Map(errors.map((error) => [error.id, error]));
  assert.deepEqual([...byId.keys()].sort(), [
    "broken-json",
    "mismatch",
    "missing-entry",
  ]);
  assert.match(byId.get("mismatch")!.error, /directory name/);
  assert.equal(byId.get("mismatch")!.dir, join(pluginsDir, "mismatch"));
  assert.match(byId.get("missing-entry")!.error, /server entry.*missing/);
  assert.match(byId.get("broken-json")!.error, /valid JSON/);

  // Hashing is stable and covers file contents.
  assert.equal((await scanOne(loader, "demo")).hash, record.hash);
  await writeFile(join(demo, "assets", "icon.png"), Buffer.from([1]));
  assert.notEqual((await scanOne(loader, "demo")).hash, record.hash);
  // Ignored names do not change the hash.
  const changed = (await scanOne(loader, "demo")).hash;
  await writeFile(join(demo, ".DS_Store"), "more junk");
  await writeFile(join(demo, "node_modules", "extra.js"), "x");
  assert.equal((await scanOne(loader, "demo")).hash, changed);

  const empty = new PackageLoader({
    pluginsDir: join(pluginsDir, "does-not-exist"),
    cacheDir: join(pluginsDir, "cache"),
  });
  assert.deepEqual(await empty.scan(), { records: [], errors: [] });
});

test("scan enforces file count and size limits", async (t) => {
  const { pluginsDir, cacheDir } = await createWorkspace(t);
  const fewFiles = new PackageLoader({ pluginsDir, cacheDir, maxFiles: 3 });
  const few = await fewFiles.scan();
  assert.match(
    few.errors.find((error) => error.id === "demo")!.error,
    /at most 3 files/,
  );
  const fewBytes = new PackageLoader({ pluginsDir, cacheDir, maxBytes: 100 });
  const small = await fewBytes.scan();
  assert.match(
    small.errors.find((error) => error.id === "demo")!.error,
    /at most 100 bytes/,
  );
});

test("load imports fresh snapshots after any package file changes", async (t) => {
  const { demo, cacheDir, loader } = await createWorkspace(t);

  const first = await scanOne(loader, "demo");
  const loadedFirst = await loader.load(first);
  assert.equal(loadedFirst.snapshotDir, join(cacheDir, "demo", first.hash));
  assert.ok(loadedFirst.definition);
  assert.deepEqual(loadedFirst.definition.provides, ["demo.service"]);
  const ctx = fakeContext();
  await loadedFirst.definition.apply(ctx, undefined);
  assert.deepEqual(ctx.out, ["v1:dep"]);
  assert.ok(
    (
      await lstat(join(loadedFirst.snapshotDir, "node_modules"))
    ).isSymbolicLink(),
  );
  assert.equal(
    await readFile(join(loadedFirst.snapshotDir, "engine.mjs"), "utf8"),
    engineSource("v1"),
  );

  // Loading the same record again reuses the snapshot.
  const again = await loader.load(first);
  assert.equal(again.snapshotDir, loadedFirst.snapshotDir);

  // Change only the relatively imported module.
  await writeFile(join(demo, "engine.mjs"), engineSource("v2"));
  const second = await scanOne(loader, "demo");
  assert.notEqual(second.hash, first.hash);
  await sleep(20);
  const loadedSecond = await loader.load(second);
  assert.notEqual(loadedSecond.snapshotDir, loadedFirst.snapshotDir);
  const ctx2 = fakeContext();
  await loadedSecond.definition!.apply(ctx2, undefined);
  assert.deepEqual(ctx2.out, ["v2:dep"]);

  // A third version prunes the oldest snapshot, keeping two.
  await writeFile(join(demo, "engine.mjs"), engineSource("v3"));
  const third = await scanOne(loader, "demo");
  await sleep(20);
  const loadedThird = await loader.load(third);
  const ctx3 = fakeContext();
  await loadedThird.definition!.apply(ctx3, undefined);
  assert.deepEqual(ctx3.out, ["v3:dep"]);
  assert.deepEqual(
    (await readdir(join(cacheDir, "demo"))).sort(),
    [second.hash, third.hash].sort(),
  );
  // Pruning removed the snapshot's node_modules link, not the package's.
  assert.ok(
    (await stat(join(demo, "node_modules", "dep", "index.js"))).isFile(),
  );

  // Reloading an older version keeps it and the just-loaded one.
  await sleep(20);
  await loader.load(second);
  await writeFile(join(demo, "engine.mjs"), engineSource("v4"));
  const fourth = await scanOne(loader, "demo");
  await sleep(20);
  await loader.load(fourth);
  assert.deepEqual(
    (await readdir(join(cacheDir, "demo"))).sort(),
    [second.hash, fourth.hash].sort(),
  );

  await loader.removeSnapshots("demo");
  await assert.rejects(stat(join(cacheDir, "demo")), { code: "ENOENT" });
  assert.ok((await stat(join(demo, "node_modules"))).isDirectory());
});

test("load rejects packages that changed after the scan", async (t) => {
  const { demo, cacheDir, loader } = await createWorkspace(t);
  const record = await scanOne(loader, "demo");
  await writeFile(join(demo, "engine.mjs"), engineSource("changed"));
  await assert.rejects(loader.load(record), errorWithCode("conflict"));
  const left = await readdir(join(cacheDir, "demo")).catch(() => []);
  assert.deepEqual(left, []);
});

test("load validates the server module's definition", async (t) => {
  const root = await tempDir(t, "codex-deck-plugin-loader-");
  const pluginsDir = join(root, "plugins");
  const loader = new PackageLoader({
    pluginsDir,
    cacheDir: join(root, "cache"),
  });
  const cases: Record<string, { source: string; error?: RegExp }> = {
    "no-apply": { source: "export default { apply: 1 };", error: /apply/ },
    "no-default": { source: "export const x = 1;", error: /apply/ },
    "bad-inject": {
      source: 'export default { inject: "x", apply() {} };',
      error: /inject/,
    },
    "bad-inject-shape": {
      source: "export default { inject: { needed: [] }, apply() {} };",
      error: /inject/,
    },
    "bad-provides": {
      source: "export default { provides: [1], apply() {} };",
      error: /provides/,
    },
    "bad-config": {
      source: "export default { config: {}, apply() {} };",
      error: /config/,
    },
    "namespace-apply": {
      source: 'export const inject = ["a"]; export function apply() {}',
    },
    "inject-object": {
      source:
        'export default { inject: { required: ["a"], optional: [] }, config: { parse: (v) => v }, apply() {} };',
    },
  };
  for (const [id, { source }] of Object.entries(cases)) {
    await writeFiles(join(pluginsDir, id), {
      "plugin.json": manifestJson({
        ...GOOD_MANIFEST,
        id,
        server: "lib/server.js",
      }),
      "package.json": manifestJson({ type: "module" }),
      "lib/server.js": source,
    });
  }
  await writeFiles(join(pluginsDir, "client-only"), {
    "plugin.json": manifestJson({
      ...GOOD_MANIFEST,
      id: "client-only",
      client: "client.mjs",
    }),
    "client.mjs": "export default 1;",
  });
  const { records, errors } = await loader.scan();
  assert.deepEqual(errors, []);
  const byId = new Map(records.map((record) => [record.id, record]));
  for (const [id, { error }] of Object.entries(cases)) {
    const record = byId.get(id)!;
    if (error) {
      await assert.rejects(
        loader.load(record),
        errorWithCode("invalid-input", error),
        id,
      );
    } else {
      const { definition } = await loader.load(record);
      assert.equal(typeof definition?.apply, "function", id);
    }
  }
  const clientOnly = await loader.load(byId.get("client-only")!);
  assert.equal(clientOnly.definition, null);
  assert.ok((await stat(clientOnly.snapshotDir)).isDirectory());
});

test("readClient and readAsset serve listed package files only", async (t) => {
  const { demo, loader } = await createWorkspace(t);
  const record = await scanOne(loader, "demo");

  // Before any snapshot exists, files come from the package directory.
  assert.deepEqual(await loader.readClient(record), {
    rev: record.clientRev,
    code: CLIENT_SOURCE,
  });
  assert.deepEqual(await loader.readAsset(record, "assets/icon.png"), {
    mime: "image/png",
    base64: ICON.toString("base64"),
  });
  assert.deepEqual(await loader.readAsset(record, "plugin.json"), {
    mime: "application/json",
    base64: (await readFile(join(demo, "plugin.json"))).toString("base64"),
  });

  // Once loaded, the snapshot keeps serving this version's bytes.
  await loader.load(record);
  await writeFile(join(demo, "client.js"), "export default 2;\n");
  assert.deepEqual(await loader.readClient(record), {
    rev: record.clientRev,
    code: CLIENT_SOURCE,
  });

  for (const path of [
    "../mismatch/plugin.json",
    "assets/../plugin.json",
    "/etc/passwd",
    "./client.js",
    "escape.txt",
    "escape.txt/outside.txt",
    "broken.txt",
    ".git/HEAD",
    "node_modules/dep/index.js",
    "assets",
    "",
  ]) {
    await assert.rejects(
      loader.readAsset(record, path),
      errorWithCode("not-found"),
      path,
    );
  }

  const noClient: PackageRecord = {
    ...record,
    manifest: { ...record.manifest, client: undefined },
    clientRev: null,
  };
  assert.equal(await loader.readClient(noClient), null);
});

test("watch reports the plugin directories that changed", async (t) => {
  const { demo, pluginsDir, loader } = await createWorkspace(t);
  const batches: string[][] = [];
  let ready!: () => void;
  const watching = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const dispose = loader.watch((ids) => batches.push(ids), {
    debounceMs: 100,
    onReady: () => ready(),
  });
  t.after(dispose);
  const waitFor = async (id: string) => {
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline) {
      if (batches.some((ids) => ids.includes(id))) return;
      await sleep(25);
    }
    assert.fail(`watch did not report ${id}: ${JSON.stringify(batches)}`);
  };
  // Wait for the initial scan, then drop late events from the workspace setup.
  await watching;
  await sleep(250);
  batches.length = 0;

  await writeFile(join(demo, "engine.mjs"), engineSource("watched"));
  await waitFor("demo");
  assert.ok(batches.every((ids) => ids.every((id) => id === "demo")));

  batches.length = 0;
  await writeFiles(join(pluginsDir, "fresh"), {
    "plugin.json": manifestJson({ ...GOOD_MANIFEST, id: "fresh" }),
  });
  await waitFor("fresh");

  batches.length = 0;
  await rm(join(pluginsDir, "mismatch"), { recursive: true, force: true });
  await waitFor("mismatch");

  // Changes inside node_modules and .git are ignored.
  await sleep(300);
  batches.length = 0;
  await writeFile(join(demo, "node_modules", "dep", "index.js"), "// x\n");
  await writeFile(join(demo, ".git", "HEAD"), "ref: refs/heads/other\n");
  await sleep(400);
  assert.deepEqual(batches, []);
});
