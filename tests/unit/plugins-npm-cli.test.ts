import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { Hono } from "hono";
import {
  addPluginCli,
  initPluginCli,
  readPatchCli,
  removePluginCli,
  resolveCliSource,
  sdkPathsCli,
  setPluginEnabledCli,
  setPluginReplacementCli,
  writePatchCli,
  type CliBuiltinMeta,
  type PluginCliContext,
} from "../../api/plugins/cli";
import { dumpPlugins } from "../../api/plugins/dump";
import { FirstMessageJobs } from "../../api/plugins/first-message";
import { PluginHost } from "../../api/plugins/host";
import { registerPluginRoutes } from "../../api/plugins/http-routes";
import type {
  PluginFetchResponse,
  PluginInstallResponse,
  PluginListResponse,
} from "../../api/plugins/http-types";
import { PluginLogs } from "../../api/plugins/logs";
import {
  canResolveSource,
  dependencySource,
  describeSource,
  isValidNpmRegistryUrl,
  isValidNpmSpec,
  parsePluginManifest,
} from "../../api/plugins/manifest";
import { globalPluginDeckDir } from "../../api/plugins/paths";
import { PluginRegistry } from "../../api/plugins/registry";
import {
  fetchPluginPackage,
  parsePackageOrigin,
  parsePackageSource,
  resolvePackageSource,
} from "../../api/plugins/source";
import type { PluginDependency } from "../../api/plugins/types";
import { buildDependencyPlan } from "../../web/deck-plugin-dependency-plan";
import { testPluginUuid } from "./test-utils";

const REPO_ROOT = resolve(import.meta.dirname, "../..");

async function writeTree(root: string, files: Record<string, string>) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, rel);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, content, "utf8");
  }
}

async function packTarball(
  stagingDir: string,
  name: string,
  packageFiles: Record<string, string>,
): Promise<string> {
  const pkgRoot = join(stagingDir, `${name}-src`, "package");
  await writeTree(pkgRoot, packageFiles);
  const tgzPath = join(stagingDir, `${name}.tgz`);
  execFileSync(
    "tar",
    ["-czf", tgzPath, "-C", join(stagingDir, `${name}-src`), "package"],
    {
      stdio: "pipe",
    },
  );
  return tgzPath;
}

function makeBuiltin(
  id: string,
  options: { canDisable?: boolean; defaultEnabled?: boolean } = {},
): CliBuiltinMeta {
  return {
    manifest: {
      id,
      uuid: testPluginUuid(id),
      name: id,
      version: "1.0.0",
      description: `Builtin ${id}`,
    },
    canDisable: options.canDisable ?? true,
    defaultEnabled: options.defaultEnabled ?? true,
  };
}

async function makeCliContext(
  t: test.TestContext,
  builtins: CliBuiltinMeta[] = [
    makeBuiltin("codex-deck.core", { canDisable: false }),
    makeBuiltin("codex-deck.manager", { canDisable: false }),
    makeBuiltin("codex-deck.files", { canDisable: true }),
    makeBuiltin("codex-deck.drafts", { canDisable: true }),
  ],
): Promise<{ root: string; codexDir: string; ctx: PluginCliContext }> {
  const root = await mkdtemp(join(tmpdir(), "codex-deck-cli-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const codexDir = join(root, ".codex");
  const deckDir = join(codexDir, "codex-deck");
  const globalDeckDir = globalPluginDeckDir(codexDir);
  await mkdir(deckDir, { recursive: true });
  return {
    root,
    codexDir,
    ctx: {
      deckDir,
      globalDeckDir,
      builtins,
      packageRoot: REPO_ROOT,
      homeDir: root,
    },
  };
}

/* ------------------------------------------------------------------ */
/* npm spec, manifest, source, origin & registry                      */
/* ------------------------------------------------------------------ */

test("npm spec and registry URL validation", () => {
  for (const good of [
    "my-plugin",
    "my-plugin@1.2.3",
    "@scope/my-plugin@^1.0.0",
    "npm:@scope/my-plugin@latest",
    "./dist/my-plugin-1.0.0.tgz",
    "/tmp/my-plugin.tar.gz",
    "~/downloads/plugin.tgz",
  ]) {
    assert.equal(isValidNpmSpec(good), true, `expected valid: ${good}`);
  }
  for (const bad of [
    "",
    "   ",
    "-evil-flag",
    "my plugin",
    "@scope/",
    "@scope/a/b",
    "pkg;rm -rf /",
    "pkg|cat",
  ]) {
    assert.equal(isValidNpmSpec(bad), false, `expected invalid: ${bad}`);
  }

  assert.equal(isValidNpmRegistryUrl("https://registry.npmjs.org"), true);
  assert.equal(isValidNpmRegistryUrl("http://127.0.0.1:4873/"), true);
  assert.equal(isValidNpmRegistryUrl("file:///tmp/reg"), false);
  assert.equal(isValidNpmRegistryUrl("javascript:alert(1)"), false);
});

test("plugin.json accepts npm dependencies and enforces rules", () => {
  const baseUuid = testPluginUuid("npm-base");
  const parsed = parsePluginManifest({
    id: "npm-consumer",
    uuid: testPluginUuid("npm-consumer"),
    name: "Consumer",
    version: "1.0.0",
    description: "Depends on an npm plugin.",
    server: "server.mjs",
    dependencies: [
      {
        uuid: baseUuid,
        name: "NPM Base",
        version: "^1.0.0",
        npm: "@acme/deck-base@^1.0.0",
        registry: "https://npm.example.com/",
        directory: "./plugins/base/",
      },
    ],
  });
  assert.deepEqual(parsed.dependencies, [
    {
      uuid: baseUuid,
      name: "NPM Base",
      version: "^1.0.0",
      npm: "@acme/deck-base@^1.0.0",
      registry: "https://npm.example.com/",
      directory: "plugins/base",
    },
  ]);

  const dep = parsed.dependencies![0];
  const src = dependencySource(dep);
  assert.deepEqual(src, {
    kind: "npm",
    spec: "@acme/deck-base@^1.0.0",
    registry: "https://npm.example.com/",
    directory: "plugins/base",
  });
  assert.equal(canResolveSource(src, null), true);
  assert.equal(
    canResolveSource({ kind: "path", path: "../sibling" }, src),
    false,
  );
  assert.equal(
    describeSource(src!),
    "npm:@acme/deck-base@^1.0.0 · plugins/base",
  );
  assert.equal(
    describeSource({ kind: "npm", spec: "npm:plain-plugin" }),
    "npm:plain-plugin",
  );

  const badDeps: Array<[unknown, RegExp]> = [
    [{ uuid: baseUuid, npm: "-flag" }, /valid npm package spec/],
    [{ uuid: baseUuid, registry: "https://npm.example.com" }, /needs an npm/],
    [
      { uuid: baseUuid, npm: "good-pkg", registry: "file:///tmp/reg" },
      /http:\/\/ or https:\/\//,
    ],
    [
      { uuid: baseUuid, npm: "good-pkg", git: "https://example.com/a.git" },
      /at most one source/,
    ],
    [
      { uuid: baseUuid, npm: "good-pkg", directory: "../escape" },
      /inside the package/,
    ],
    [{ uuid: baseUuid, directory: "sub" }, /needs a git or npm source/],
  ];
  for (const [entry, pattern] of badDeps) {
    assert.throws(
      () =>
        parsePluginManifest({
          id: "npm-consumer",
          uuid: testPluginUuid("npm-consumer"),
          name: "Consumer",
          version: "1.0.0",
          description: "Bad dep.",
          server: "server.mjs",
          dependencies: [entry],
        }),
      pattern,
      JSON.stringify(entry),
    );
  }
});

test("parsePackageSource, parsePackageOrigin, resolvePackageSource, and PluginRegistry handle npm", async (t) => {
  const parsed = parsePackageSource({
    kind: "npm",
    spec: "@scope/my-plugin@^2.0.0",
    registry: "https://registry.example.com",
    directory: "./sub/",
  });
  assert.deepEqual(parsed, {
    kind: "npm",
    spec: "@scope/my-plugin@^2.0.0",
    registry: "https://registry.example.com",
    directory: "sub",
  });

  const origin = parsePackageOrigin({ ...parsed, version: "2.1.4" });
  assert.deepEqual(origin, { ...parsed, version: "2.1.4" });

  assert.throws(
    () => parsePackageSource({ kind: "npm", spec: "--bad" }),
    /npm package spec/,
  );
  assert.throws(
    () =>
      parsePackageSource({
        kind: "npm",
        spec: "good-pkg",
        registry: "ftp://example.com",
      }),
    /http:\/\/ or https:\/\//,
  );
  assert.throws(
    () =>
      parsePackageSource({
        kind: "npm",
        spec: "good-pkg",
        directory: "../outside",
      }),
    /inside the package/,
  );

  // resolvePackageSource resolves tgz paths and rejects relative path deps against npm origins
  assert.deepEqual(
    resolvePackageSource(
      { kind: "npm", spec: "~/packs/a.tgz" },
      null,
      "/home/alice",
    ),
    { kind: "npm", spec: resolve("/home/alice/packs/a.tgz") },
  );
  assert.deepEqual(
    resolvePackageSource(
      { kind: "npm", spec: "./a.tgz" },
      { kind: "path", path: "/work/parent" },
    ),
    { kind: "npm", spec: resolve("/work/parent/a.tgz") },
  );
  assert.throws(
    () =>
      resolvePackageSource(
        { kind: "path", path: "../sibling" },
        { kind: "npm", spec: "@scope/a@1.0.0", version: "1.0.0" },
      ),
    /relative path/,
  );

  // Registry round-trip
  const dir = await mkdtemp(join(tmpdir(), "codex-deck-reg-npm-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const reg = new PluginRegistry(join(dir, "plugin-registry.json"));
  await reg.setOrigin("my-npm-plugin", origin);
  const loaded = await reg.read();
  assert.deepEqual(loaded["my-npm-plugin"]?.origin, origin);
});

test("buildDependencyPlan marks npm dependencies as fetchable without a parent origin", () => {
  const depUuid = testPluginUuid("npm-dep");
  const deps: PluginDependency[] = [
    {
      uuid: depUuid,
      name: "NPM Dep",
      version: ">=1.0.0",
      npm: "@acme/npm-dep@^1.0.0",
    },
  ];
  const plan = buildDependencyPlan({
    root: {
      id: "root",
      uuid: testPluginUuid("root"),
      name: "Root",
      version: "1.0.0",
      dependencies: deps,
      origin: null,
      mode: "import",
    },
    installed: [],
    decision: "ask",
    fetches: new Map(),
    keepDisabled: new Set(),
  });
  assert.deepEqual(
    plan.rows.map((r) => [r.name, r.status]),
    [["NPM Dep", "fetchable"]],
  );
  assert.deepEqual(plan.toFetch[0].source, {
    kind: "npm",
    spec: "@acme/npm-dep@^1.0.0",
  });
});

/* ------------------------------------------------------------------ */
/* Tarball fetch & HTTP /fetch + /install                             */
/* ------------------------------------------------------------------ */

test("fetchPluginPackage unpacks local .tgz packages (root and subfolder) and works over HTTP", async (t) => {
  const work = await mkdtemp(join(tmpdir(), "codex-deck-npm-tgz-"));
  t.after(() => rm(work, { recursive: true, force: true }));

  const rootUuid = testPluginUuid("tgz-root");
  const subUuid = testPluginUuid("tgz-sub");
  const tgzPath = await packTarball(work, "sample-plugin-1.4.2", {
    "package.json": JSON.stringify({
      name: "@acme/sample-plugin",
      version: "1.4.2",
      type: "module",
    }),
    "plugin.json": JSON.stringify({
      id: "tgz-root",
      uuid: rootUuid,
      name: "Tarball Root",
      version: "1.4.2",
      description: "Root plugin from tarball.",
      server: "server.mjs",
    }),
    "server.mjs": `export default { apply(ctx) { ctx.logger.info("tgz-root active"); } };\n`,
    "plugins/sub/plugin.json": JSON.stringify({
      id: "tgz-sub",
      uuid: subUuid,
      name: "Tarball Sub",
      version: "0.2.0",
      description: "Subfolder plugin from tarball.",
      client: "client.mjs",
    }),
    "plugins/sub/client.mjs": `export default { apply() {} };\n`,
  });

  // Direct fetch of package root
  const fetchedRoot = await fetchPluginPackage({ kind: "npm", spec: tgzPath });
  assert.equal(fetchedRoot.upload.manifest.id, "tgz-root");
  assert.deepEqual(fetchedRoot.origin, {
    kind: "npm",
    spec: tgzPath,
    version: "1.4.2",
  });

  // Direct fetch of nested directory inside package
  const fetchedSub = await fetchPluginPackage({
    kind: "npm",
    spec: tgzPath,
    directory: "plugins/sub",
  });
  assert.equal(fetchedSub.upload.manifest.id, "tgz-sub");
  assert.equal(fetchedSub.origin.kind, "npm");
  if (fetchedSub.origin.kind === "npm") {
    assert.equal(fetchedSub.origin.directory, "plugins/sub");
    assert.equal(fetchedSub.origin.version, "1.4.2");
  }

  // Missing tarball or missing subfolder
  await assert.rejects(
    () =>
      fetchPluginPackage({
        kind: "npm",
        spec: join(work, "missing.tgz"),
      }),
    /not a file/,
  );
  await assert.rejects(
    () =>
      fetchPluginPackage({
        kind: "npm",
        spec: tgzPath,
        directory: "plugins/does-not-exist",
      }),
    /does not exist/,
  );

  // HTTP /fetch + /install round-trip
  const home = join(work, "home");
  const deckDir = join(home, "codex-deck");
  const host = new PluginHost({
    home: { id: "main", path: home, label: "Test", isMain: true },
    deckDir,
    builtins: [],
    watch: false,
    runnerLock: false,
    logs: new PluginLogs({ console: false }),
  });
  await host.start();
  const firstMessage = new FirstMessageJobs(host);
  t.after(async () => {
    firstMessage.dispose();
    await host.stop();
  });
  const app = new Hono();
  registerPluginRoutes(app, { host, firstMessage, deckDir, homeId: "main" });

  const fetchRes = await app.request("/api/plugins/fetch", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ source: { kind: "npm", spec: tgzPath } }),
  });
  assert.equal(fetchRes.status, 200);
  const fetchedBody = (await fetchRes.json()) as PluginFetchResponse;
  assert.equal(fetchedBody.manifest.id, "tgz-root");
  assert.deepEqual(fetchedBody.origin, {
    kind: "npm",
    spec: tgzPath,
    version: "1.4.2",
  });

  const installRes = await app.request("/api/plugins/install", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      files: fetchedBody.files,
      origin: fetchedBody.origin,
    }),
  });
  assert.equal(installRes.status, 200);
  const installedBody = (await installRes.json()) as PluginInstallResponse;
  assert.equal(installedBody.plugin.state.kind, "active");
  assert.deepEqual(installedBody.plugin.origin, fetchedBody.origin);

  const listBody = (await (
    await app.request("/api/plugins")
  ).json()) as PluginListResponse;
  const entry = listBody.plugins.find((p) => p.info.id === "tgz-root");
  assert.deepEqual(entry?.origin, fetchedBody.origin);
});

/* ------------------------------------------------------------------ */
/* CLI helpers: resolveCliSource, init, add, link, remove, toggle,    */
/* replace, patch, sdkPaths                                           */
/* ------------------------------------------------------------------ */

test("resolveCliSource auto-detects npm, git, and local paths", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "codex-deck-resolve-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const subDir = join(dir, "existing-folder");
  await mkdir(subDir);

  assert.deepEqual(await resolveCliSource("npm:@acme/plugin@^1.0.0"), {
    kind: "npm",
    spec: "npm:@acme/plugin@^1.0.0",
  });
  assert.deepEqual(
    await resolveCliSource("@acme/plugin@1.0.0", {
      registry: "https://reg.example.com",
      directory: "packages/a",
    }),
    {
      kind: "npm",
      spec: "@acme/plugin@1.0.0",
      registry: "https://reg.example.com",
      directory: "packages/a",
    },
  );
  assert.deepEqual(
    await resolveCliSource("~/pack.tgz", { homeDir: "/home/bob" }),
    { kind: "npm", spec: resolve("/home/bob/pack.tgz") },
  );
  assert.deepEqual(
    await resolveCliSource("https://github.com/u/r.git", {
      ref: "v1.0.0",
      directory: "plugins/foo",
    }),
    {
      kind: "git",
      url: "https://github.com/u/r.git",
      ref: "v1.0.0",
      directory: "plugins/foo",
    },
  );
  assert.deepEqual(await resolveCliSource(subDir), {
    kind: "path",
    path: subDir,
  });
  assert.deepEqual(
    await resolveCliSource("~/local-plugin", { homeDir: "/home/bob" }),
    { kind: "path", path: resolve("/home/bob/local-plugin") },
  );
  assert.deepEqual(await resolveCliSource("plain-npm-name", { from: "npm" }), {
    kind: "npm",
    spec: "plain-npm-name",
  });
  await assert.rejects(
    () => resolveCliSource("not-a-git-url", { from: "git" }),
    /not a valid Git repository URL/,
  );
});

test("initPluginCli scaffolds home, global, custom, client-only, and replaces plugins", async (t) => {
  const { root, ctx } = await makeCliContext(t);

  const created = await initPluginCli(ctx, {
    id: "hello-cli",
    name: "Hello CLI",
    replaces: ["codex-deck.files"],
  });
  assert.equal(created.scope, "home");
  assert.deepEqual(created.files.sort(), [
    "client.mjs",
    "package.json",
    "plugin.json",
    "server.mjs",
  ]);
  const manifest = JSON.parse(
    await readFile(join(created.dir, "plugin.json"), "utf8"),
  );
  assert.equal(manifest.id, "hello-cli");
  assert.deepEqual(manifest.replaces, ["codex-deck.files"]);

  // Duplicate directory fails
  await assert.rejects(
    () => initPluginCli(ctx, { id: "hello-cli" }),
    /already exists/,
  );

  // Reserved and builtin prefixes fail
  await assert.rejects(
    () => initPluginCli(ctx, { id: "codex-deck.custom" }),
    /reserved for built-in/,
  );
  await assert.rejects(
    () => initPluginCli(ctx, { id: "install" }),
    /reserved by Codex Deck/,
  );

  // Custom outDir + client-only
  const customDir = join(root, "workspace-plugin");
  const clientOnly = await initPluginCli(ctx, {
    id: "client-only",
    kind: "client",
    outDir: customDir,
  });
  assert.equal(clientOnly.scope, "custom");
  assert.deepEqual(clientOnly.files.sort(), [
    "client.mjs",
    "package.json",
    "plugin.json",
  ]);
});

test("addPluginCli installs from folder, .tgz, --link, --global, --replace and removePluginCli cleans up safely", async (t) => {
  const { root, ctx } = await makeCliContext(t);

  // 1. Scaffold in external workspace and install via --link
  const linkedSource = join(root, "dev-plugin");
  await initPluginCli(ctx, { id: "dev-plugin", outDir: linkedSource });
  const linked = await addPluginCli(ctx, {
    source: linkedSource,
    link: true,
    replace: "codex-deck.files",
  });
  assert.equal(linked.linked, true);
  assert.equal(linked.replacedTarget, "codex-deck.files");
  assert.equal((await lstat(linked.dir)).isSymbolicLink(), true);

  // Removing a linked plugin unlinks it without deleting the source folder
  await removePluginCli(ctx, "dev-plugin");
  assert.equal(existsSync(linked.dir), false);
  assert.equal((await stat(linkedSource)).isDirectory(), true);
  // Replacement reference should also be cleared
  const regAfterRemove = await new PluginRegistry(
    join(ctx.deckDir, "plugin-registry.json"),
  ).read();
  assert.equal(regAfterRemove["codex-deck.files"]?.replacedBy, undefined);

  // 2. Install from .tgz npm tarball into global scope
  const tgzPath = await packTarball(root, "global-npm-1.0.0", {
    "package.json": JSON.stringify({
      name: "@acme/global-npm",
      version: "1.0.0",
    }),
    "plugin.json": JSON.stringify({
      id: "global-npm",
      uuid: testPluginUuid("global-npm"),
      name: "Global NPM",
      version: "1.0.0",
      description: "Global npm plugin.",
      server: "server.mjs",
    }),
    "server.mjs": `export default { apply() {} };\n`,
  });
  const globalAdded = await addPluginCli(ctx, {
    source: tgzPath,
    scope: "global",
  });
  assert.equal(globalAdded.scope, "global");
  assert.equal(globalAdded.origin.kind, "npm");
  if (globalAdded.origin.kind === "npm") {
    assert.equal(globalAdded.origin.version, "1.0.0");
  }

  // Installing same plugin into home scope fails with cross-scope conflict
  await assert.rejects(
    () => addPluginCli(ctx, { source: tgzPath, scope: "home" }),
    /already installed in all homes/,
  );

  // Updating in same scope succeeds
  const updated = await addPluginCli(ctx, {
    source: tgzPath,
    scope: "global",
  });
  assert.equal(updated.replacedExisting, true);

  // 3. Unmet dependency installs disabled and refuses --replace
  const depDir = join(root, "needs-missing");
  await writeTree(depDir, {
    "plugin.json": JSON.stringify({
      id: "needs-missing",
      uuid: testPluginUuid("needs-missing"),
      name: "Needs Missing",
      version: "1.0.0",
      description: "Has an unmet dependency.",
      client: "client.mjs",
      dependencies: [{ uuid: testPluginUuid("nonexistent"), name: "Ghost" }],
    }),
    "client.mjs": `export default { apply() {} };\n`,
  });
  await assert.rejects(
    () =>
      addPluginCli(ctx, {
        source: depDir,
        replace: "codex-deck.drafts",
      }),
    /disabled due to unmet dependencies/,
  );
  const depInstalled = await addPluginCli(ctx, { source: depDir });
  assert.equal(depInstalled.enabled, false);
  assert.equal(depInstalled.unmetDependencies.length, 1);
});

test("enable, disable, replace, restore, and patch CLI operations enforce safety rules", async (t) => {
  const { ctx } = await makeCliContext(t);
  await initPluginCli(ctx, { id: "alt-files", kind: "client" });

  // Cannot disable required built-in
  await assert.rejects(
    () => setPluginEnabledCli(ctx, "codex-deck.core", false),
    /required and cannot be disabled/,
  );

  // Cannot replace protected built-in
  await assert.rejects(
    () => setPluginReplacementCli(ctx, "codex-deck.core", "alt-files"),
    /protected and cannot be replaced/,
  );
  await assert.rejects(
    () => setPluginReplacementCli(ctx, "codex-deck.manager", "alt-files"),
    /protected and cannot be replaced/,
  );

  // Normal disable / enable / replace / restore
  const disabled = await setPluginEnabledCli(ctx, "codex-deck.drafts", false);
  assert.equal(disabled.enabled, false);
  const enabled = await setPluginEnabledCli(ctx, "codex-deck.drafts", true);
  assert.equal(enabled.enabled, true);

  const replaced = await setPluginReplacementCli(
    ctx,
    "codex-deck.files",
    "alt-files",
  );
  assert.equal(replaced.replacedBy, "alt-files");
  const restored = await setPluginReplacementCli(ctx, "codex-deck.files", null);
  assert.equal(restored.replacedBy, null);

  // Patch write, read, pinnedBy warning, invalid rejection, clear
  const initialPatch = await readPatchCli(ctx, "home");
  assert.equal(initialPatch.exists, false);

  const validJsonc = `// Pin drafts off\n{\n  "plugins": {\n    "codex-deck.drafts": { "enabled": false }\n  }\n}\n`;
  const saved = await writePatchCli(ctx, validJsonc, "home");
  assert.equal(saved.exists, true);
  assert.equal(saved.error, null);

  const toggleWhilePinned = await setPluginEnabledCli(
    ctx,
    "codex-deck.drafts",
    true,
  );
  assert.ok(toggleWhilePinned.pinnedBy);

  await assert.rejects(() => writePatchCli(ctx, "{ not valid jsonc", "home"));
  // Previous good patch remains intact
  assert.equal((await readPatchCli(ctx, "home")).text, validJsonc);

  const cleared = await writePatchCli(ctx, "", "home");
  assert.equal(cleared.exists, false);
});

test("CLI enable/disable --global and dumpPlugins preserve per-home choices", async (t) => {
  const { root, ctx } = await makeCliContext(t, [
    makeBuiltin("codex-deck.core", { canDisable: false }),
    makeBuiltin("codex-deck.drafts", { canDisable: true }),
    {
      ...makeBuiltin("codex-deck.global-demo", { canDisable: true }),
      scope: "global",
    },
  ]);

  // Refuses --global on a home-scoped plugin
  await assert.rejects(
    () => setPluginEnabledCli(ctx, "codex-deck.drafts", false, "global"),
    /not a global plugin/,
  );

  // Disable globally: globalEnabled=false, homeEnabled=true, state=disabled
  const globalOff = await setPluginEnabledCli(
    ctx,
    "codex-deck.global-demo",
    false,
    "global",
  );
  assert.equal(globalOff.scope, "global");
  assert.equal(globalOff.enabled, false);
  let dump = await dumpPlugins({
    deckDir: ctx.deckDir,
    globalDeckDir: ctx.globalDeckDir,
    builtins: ctx.builtins,
  });
  let entry = dump.plugins.find((p) => p.id === "codex-deck.global-demo")!;
  assert.equal(entry.state, "disabled");
  assert.equal(entry.globalEnabled, false);
  assert.equal(entry.homeEnabled, true);

  // Adding a plugin that depends on the globally disabled plugin installs it disabled
  const consumerDir = join(root, "needs-global");
  await writeTree(consumerDir, {
    "plugin.json": JSON.stringify({
      id: "needs-global",
      uuid: testPluginUuid("needs-global"),
      name: "Needs Global",
      version: "1.0.0",
      description: "Depends on global-demo.",
      client: "client.mjs",
      dependencies: [
        { uuid: testPluginUuid("codex-deck.global-demo"), name: "Global Demo" },
      ],
    }),
    "client.mjs": `export default { apply() {} };\n`,
  });
  const added = await addPluginCli(ctx, { source: consumerDir });
  assert.equal(added.enabled, false);
  assert.equal(added.unmetDependencies[0]?.status, "disabled");

  // Record home disable while globally disabled, then re-enable globally:
  // home disable stays in effect.
  await setPluginEnabledCli(ctx, "codex-deck.global-demo", false, "home");
  await setPluginEnabledCli(ctx, "codex-deck.global-demo", true, "global");
  dump = await dumpPlugins({
    deckDir: ctx.deckDir,
    globalDeckDir: ctx.globalDeckDir,
    builtins: ctx.builtins,
  });
  entry = dump.plugins.find((p) => p.id === "codex-deck.global-demo")!;
  assert.equal(entry.state, "disabled");
  assert.equal(entry.globalEnabled, true);
  assert.equal(entry.homeEnabled, false);

  // Re-enable in home -> runs again.
  await setPluginEnabledCli(ctx, "codex-deck.global-demo", true, "home");
  dump = await dumpPlugins({
    deckDir: ctx.deckDir,
    globalDeckDir: ctx.globalDeckDir,
    builtins: ctx.builtins,
  });
  entry = dump.plugins.find((p) => p.id === "codex-deck.global-demo")!;
  assert.equal(entry.state, "runs");
  assert.equal(entry.globalEnabled, true);
  assert.equal(entry.homeEnabled, true);
});

test("sdkPathsCli points at bundled SDK declarations, test kit, docs, and examples", () => {
  const paths = sdkPathsCli(REPO_ROOT);
  assert.equal(paths.packageRoot, REPO_ROOT);
  assert.ok(existsSync(paths.docs.plugins));
  assert.ok(existsSync(paths.docs.architecture));
  assert.ok(existsSync(paths.docs.agents));
  assert.ok(existsSync(paths.examples));
});

/* ------------------------------------------------------------------ */
/* End-to-end built CLI & bundled SDK declaration hygiene             */
/* ------------------------------------------------------------------ */

test("built SDK declarations have no relative internal imports and `codex-deck plugin` runs end-to-end", async (t) => {
  const cliEntry = join(REPO_ROOT, "dist", "index.js");
  const bundledSdkDts = join(REPO_ROOT, "dist", "plugin-sdk", "index.d.ts");
  const bundledTestingDts = join(REPO_ROOT, "dist", "plugin-testing.d.ts");

  if (!existsSync(cliEntry) || !existsSync(bundledSdkDts)) {
    t.skip("Run `pnpm build` first to exercise the built CLI and SDK bundle.");
    return;
  }

  for (const dtsPath of [bundledSdkDts, bundledTestingDts]) {
    const dts = await readFile(dtsPath, "utf8");
    const relativeImports = [
      ...dts.matchAll(/from\s+["'](\.\.?\/[^"']+)["']/g),
    ];
    assert.deepEqual(
      relativeImports.map((m) => m[1]),
      [],
      `${dtsPath} must not contain relative imports`,
    );
    assert.equal(
      /from\s+["']react["']/.test(dts),
      false,
      `${dtsPath} must not require @types/react`,
    );
  }

  const work = await mkdtemp(join(tmpdir(), "codex-deck-e2e-cli-"));
  t.after(() => rm(work, { recursive: true, force: true }));
  const codexDir = join(work, "codex-home");
  await mkdir(codexDir, { recursive: true });

  const runCli = (...args: string[]) =>
    execFileSync(process.execPath, [cliEntry, ...args], {
      cwd: work,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });

  // sdk-path --json
  const sdkJson = JSON.parse(runCli("plugin", "sdk-path", "--json"));
  assert.equal(sdkJson.sdkTypes, bundledSdkDts);
  assert.equal(sdkJson.testingTypes, bundledTestingDts);

  // init -> list -> replace -> restore -> patch -> remove
  const initJson = JSON.parse(
    runCli("plugin", "init", "e2e-demo", "--dir", codexDir, "--json"),
  );
  assert.equal(initJson.id, "e2e-demo");

  const listJson = JSON.parse(
    runCli("plugin", "list", "--dir", codexDir, "--json"),
  );
  assert.ok(
    listJson.plugins.some((p: { id: string }) => p.id === "e2e-demo"),
    "e2e-demo should appear in plugin list",
  );

  const replaceJson = JSON.parse(
    runCli(
      "plugin",
      "replace",
      "codex-deck.files",
      "e2e-demo",
      "--dir",
      codexDir,
      "--json",
    ),
  );
  assert.equal(replaceJson.replacedBy, "e2e-demo");

  const restoreJson = JSON.parse(
    runCli(
      "plugin",
      "restore",
      "codex-deck.files",
      "--dir",
      codexDir,
      "--json",
    ),
  );
  assert.equal(restoreJson.replacedBy, null);

  const patchJson = JSON.parse(
    runCli(
      "plugin",
      "patch",
      "set",
      '{"plugins":{"codex-deck.drafts":{"enabled":false}}}',
      "--dir",
      codexDir,
      "--json",
    ),
  );
  assert.equal(patchJson.exists, true);

  const clearedJson = JSON.parse(
    runCli("plugin", "patch", "clear", "--dir", codexDir, "--json"),
  );
  assert.equal(clearedJson.exists, false);

  const removedJson = JSON.parse(
    runCli("plugin", "remove", "e2e-demo", "--dir", codexDir, "--json"),
  );
  assert.equal(removedJson.id, "e2e-demo");
});
