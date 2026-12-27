import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { Hono } from "hono";
import {
  blockedPlugins,
  evaluateDependencies,
  type DependencyCandidate,
} from "../../api/plugins/dependencies";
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
  isValidPluginUuid,
  parsePluginManifest,
} from "../../api/plugins/manifest";
import { resolvePackageSource } from "../../api/plugins/source";
import type { PluginDependency } from "../../api/plugins/types";
import { testPluginUuid } from "./test-utils";

const UUID = {
  base: testPluginUuid("dep-base"),
  addon: testPluginUuid("dep-addon"),
  extra: testPluginUuid("dep-extra"),
};

/* ------------------------------------------------------------------ */
/* Manifest                                                           */
/* ------------------------------------------------------------------ */

const manifest = (extra: Record<string, unknown> = {}) => ({
  id: "dep-addon",
  uuid: UUID.addon,
  name: "Addon",
  version: "1.0.0",
  description: "Needs the base plugin.",
  ...extra,
});

test("plugin.json requires a UUID and normalizes it", () => {
  const parsed = parsePluginManifest(
    manifest({ uuid: UUID.addon.toUpperCase() }),
  );
  assert.equal(parsed.uuid, UUID.addon);
  assert.throws(
    () => parsePluginManifest(manifest({ uuid: undefined })),
    /uuid must be a UUID/,
  );
  for (const uuid of ["not-a-uuid", "00000000-0000-0000-0000-000000000000"])
    assert.throws(() => parsePluginManifest(manifest({ uuid })), /uuid/);
  assert.equal(isValidPluginUuid(UUID.base), true);
});

test("plugin.json dependencies: ranges, sources and their rules", () => {
  const parsed = parsePluginManifest(
    manifest({
      dependencies: [
        {
          uuid: UUID.base.toUpperCase(),
          name: "Base",
          version: ">=1.2.1",
          git: "https://example.com/base.git",
          ref: "v1.2.1",
          directory: "./plugins//base/",
        },
        {
          uuid: UUID.extra,
          version: ">2.1 <3.0.0",
          path: "../extra",
          toggle: true,
        },
      ],
    }),
  );
  assert.deepEqual(parsed.dependencies, [
    {
      uuid: UUID.base,
      name: "Base",
      version: ">=1.2.1",
      git: "https://example.com/base.git",
      ref: "v1.2.1",
      directory: "plugins/base",
    },
    {
      uuid: UUID.extra,
      version: ">2.1 <3.0.0",
      path: "../extra",
      toggle: true,
    },
  ]);
  // `toggle: false` is the same as leaving it out.
  assert.deepEqual(
    parsePluginManifest(
      manifest({ dependencies: [{ uuid: UUID.base, toggle: false }] }),
    ).dependencies,
    [{ uuid: UUID.base }],
  );
  const bad: Array<[unknown, RegExp]> = [
    [{ uuid: "x" }, /uuid must be the UUID/],
    [{ uuid: UUID.addon }, /names the plugin itself/],
    [{ uuid: UUID.base, version: ">=banana" }, /version/],
    [{ uuid: UUID.base, git: "-upload-pack=x" }, /repository URL/],
    [{ uuid: UUID.base, git: "ext::sh -c x" }, /repository URL/],
    [
      { uuid: UUID.base, path: "/a", git: "https://x/y.git" },
      /at most one source/,
    ],
    [{ uuid: UUID.base, ref: "main" }, /needs a git repository/],
    [
      { uuid: UUID.base, git: "https://x/y.git", directory: "../up" },
      /inside the package/,
    ],
    [{ uuid: UUID.base, git: "https://x/y.git", ref: "--force" }, /ref/],
    [{ uuid: UUID.base, url: "https://x" }, /unknown keys: url/],
    [{ uuid: UUID.base, toggle: "yes" }, /toggle must be true or false/],
  ];
  for (const [dependency, pattern] of bad)
    assert.throws(
      () => parsePluginManifest(manifest({ dependencies: [dependency] })),
      pattern,
      JSON.stringify(dependency),
    );
  assert.throws(
    () =>
      parsePluginManifest(
        manifest({
          dependencies: [{ uuid: UUID.base }, { uuid: UUID.base }],
        }),
      ),
    /more than once/,
  );
});

/* ------------------------------------------------------------------ */
/* Evaluation                                                         */
/* ------------------------------------------------------------------ */

function candidate(
  id: string,
  version: string,
  dependencies: PluginDependency[] = [],
  enabled = true,
): DependencyCandidate {
  return {
    id,
    uuid: testPluginUuid(id),
    name: id,
    version,
    scope: "home",
    source: "package",
    enabled,
    dependencies,
  };
}

test("dependency states and blocked plugins follow versions, enablement and chains", () => {
  const needsBase = (range: string) => [
    { uuid: testPluginUuid("base"), version: range },
  ];
  const plugins = [
    candidate("base", "1.3.0"),
    candidate("ok", "1.0.0", needsBase(">=1.2.1")),
    candidate("too-new", "1.0.0", needsBase(">2.1 <3.0.0")),
    candidate("needs-missing", "1.0.0", [{ uuid: testPluginUuid("nowhere") }]),
    candidate("chained", "1.0.0", [{ uuid: testPluginUuid("needs-missing") }]),
    candidate("loop-a", "1.0.0", [{ uuid: testPluginUuid("loop-b") }]),
    candidate("loop-b", "1.0.0", [{ uuid: testPluginUuid("loop-a") }]),
  ];
  assert.deepEqual([...blockedPlugins(plugins)].sort(), [
    "chained",
    "needs-missing",
    "too-new",
  ]);
  const states = (id: string, list = plugins) =>
    evaluateDependencies(
      list.find((plugin) => plugin.id === id)!.dependencies,
      list,
    ).map((state) => state.status);
  assert.deepEqual(states("ok"), ["ok"]);
  assert.deepEqual(states("too-new"), ["incompatible"]);
  assert.deepEqual(states("needs-missing"), ["missing"]);
  assert.deepEqual(states("chained"), ["blocked"]);
  assert.deepEqual(states("loop-a"), ["ok"]);
  const baseOff = plugins.map((plugin) =>
    plugin.id === "base" ? { ...plugin, enabled: false } : plugin,
  );
  assert.deepEqual(states("ok", baseOff), ["disabled"]);
  assert.equal(blockedPlugins(baseOff).has("ok"), true);
});

/* ------------------------------------------------------------------ */
/* Host and HTTP                                                      */
/* ------------------------------------------------------------------ */

function packageFiles(
  id: string,
  version: string,
  dependencies?: unknown[],
  uuid = testPluginUuid(id),
) {
  const files: Record<string, string> = {
    "plugin.json": JSON.stringify({
      id,
      uuid,
      name: `${id} plugin`,
      version,
      description: `The ${id} test plugin.`,
      server: "server.mjs",
      ...(dependencies ? { dependencies } : {}),
    }),
    "server.mjs": `export default { apply(ctx) { ctx.logger.info("${id} ${version} started"); } };\n`,
  };
  return files;
}

const asUploads = (files: Record<string, string>) =>
  Object.entries(files).map(([path, content]) => ({
    path,
    contentBase64: Buffer.from(content).toString("base64"),
  }));

async function writeFolder(dir: string, files: Record<string, string>) {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
}

async function setup(t: test.TestContext) {
  const home = await mkdtemp(join(tmpdir(), "plugins-deps-"));
  const deckDir = join(home, "codex-deck");
  const host = new PluginHost({
    home: { id: "main", path: home, label: "Test", isMain: true },
    deckDir,
    builtins: [],
    watch: false,
    runnerLock: false,
    logs: new PluginLogs({ console: false }),
    timing: { retryBaseMs: 10, retryMaxMs: 50 },
  });
  await host.start();
  const firstMessage = new FirstMessageJobs(host);
  t.after(async () => {
    firstMessage.dispose();
    await host.stop();
    await rm(home, { recursive: true, force: true });
  });
  const app = new Hono();
  registerPluginRoutes(app, { host, firstMessage, deckDir, homeId: "main" });
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await app.request(`/api/plugins${path}`, {
      method,
      ...(body === undefined
        ? {}
        : {
            body: JSON.stringify(body),
            headers: { "content-type": "application/json" },
          }),
    });
    const text = await response.text();
    return { status: response.status, body: JSON.parse(text), text };
  };
  const plugin = async (id: string) =>
    ((await call("GET", "")).body as PluginListResponse).plugins.find(
      (item) => item.info.id === id,
    );
  return { home, deckDir, host, call, plugin };
}

const needsBase = (version = ">=1.2.1", extra: Record<string, string> = {}) => [
  { uuid: testPluginUuid("dep-base"), name: "Base", version, ...extra },
];

test("a plugin with a missing dependency installs disabled and cannot be enabled until it is there", async (t) => {
  const s = await setup(t);
  const installed = await s.call("POST", "/install", {
    files: asUploads(packageFiles("dep-addon", "1.0.0", needsBase())),
  });
  assert.equal(installed.status, 200, installed.text);
  const body = installed.body as PluginInstallResponse;
  assert.equal(body.plugin.enabled, false);
  assert.equal(body.plugin.info.uuid, testPluginUuid("dep-addon"));
  assert.deepEqual(
    body.unmet.map((state) => [state.name, state.status]),
    [["Base", "missing"]],
  );
  assert.deepEqual(
    body.plugin.dependencies.map((state) => state.status),
    ["missing"],
  );

  const refused = await s.call("POST", "/dep-addon/enabled", {
    enabled: true,
  });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.code, "conflict");
  assert.match(refused.body.error, /Base >=1\.2\.1 is not installed/);

  // The base arrives (disabled): enabling both together works.
  await s.call("POST", "/install", {
    files: asUploads(packageFiles("dep-base", "1.3.0")),
  });
  await s.call("POST", "/dep-base/enabled", { enabled: false });
  assert.equal(
    (await s.call("POST", "/dep-addon/enabled", { enabled: true })).status,
    409,
  );
  const both = await s.call("POST", "/dep-addon/enabled", {
    enabled: true,
    alsoEnable: ["dep-base"],
  });
  assert.equal(both.status, 200, both.text);
  const addon = await s.plugin("dep-addon");
  assert.equal(addon?.enabled, true);
  assert.equal(addon?.state.kind, "active");
  assert.deepEqual(
    addon?.dependencies.map((state) => [state.status, state.installed?.id]),
    [["ok", "dep-base"]],
  );
});

test("disabling or removing a dependency blocks its dependents; restoring it runs them again", async (t) => {
  const s = await setup(t);
  await s.call("POST", "/install", {
    files: asUploads(packageFiles("dep-base", "1.3.0")),
  });
  await s.call("POST", "/install", {
    files: asUploads(packageFiles("dep-addon", "1.0.0", needsBase())),
  });
  assert.equal((await s.plugin("dep-addon"))?.state.kind, "active");

  await s.call("POST", "/dep-base/enabled", { enabled: false });
  let addon = await s.plugin("dep-addon");
  assert.equal(addon?.enabled, true);
  assert.equal(addon?.state.kind, "blocked");
  assert.deepEqual(
    addon?.dependencies.map((state) => state.status),
    ["disabled"],
  );

  await s.call("POST", "/dep-base/enabled", { enabled: true });
  assert.equal((await s.plugin("dep-addon"))?.state.kind, "active");

  assert.equal((await s.call("DELETE", "/dep-base")).status, 200);
  addon = await s.plugin("dep-addon");
  assert.equal(addon?.state.kind, "blocked");
  assert.deepEqual(
    addon?.dependencies.map((state) => state.status),
    ["missing"],
  );
});

test("a dependency declared with toggle follows the dependent's session toggle", async (t) => {
  const s = await setup(t);
  const events: Array<{ name: string; payload: unknown }> = [];
  const publish = s.host.bus.publish.bind(s.host.bus);
  s.host.bus.publish = ((name: string, payload: unknown, meta: unknown) => {
    events.push({ name, payload });
    return publish(name as never, payload as never, meta as never);
  }) as typeof s.host.bus.publish;
  await s.call("POST", "/install", {
    files: asUploads(packageFiles("dep-base", "1.3.0")),
  });
  await s.call("POST", "/install", {
    files: asUploads(
      packageFiles("dep-addon", "1.0.0", [
        { uuid: testPluginUuid("dep-base"), name: "Base", toggle: true },
      ]),
    ),
  });
  const list = async () => (await s.call("GET", "")).body as PluginListResponse;
  assert.deepEqual((await list()).sessionUi["dep-base"].followers, [
    "dep-addon",
  ]);
  assert.deepEqual((await list()).sessionUi["dep-addon"].followers, []);
  const isOn = (threadId: string) => s.host.ui.isOn("dep-base", threadId);
  const toggle = (id: string, threadId: string, enabled: boolean) =>
    s.call("POST", `/${id}/toggle`, { threadId, enabled });
  const toggleEvents = () =>
    events
      .filter((event) => event.name === "plugin/toggle-changed")
      .map((event) => event.payload);

  // Turning the addon on for a session turns the base on there too.
  events.length = 0;
  await toggle("dep-addon", "t1", true);
  assert.equal(await isOn("t1"), true);
  assert.equal(await isOn("t2"), false);
  assert.deepEqual(toggleEvents(), [
    { pluginId: "dep-addon", threadId: "t1", enabled: true },
    { pluginId: "dep-base", threadId: "t1", enabled: true, via: "dep-addon" },
  ]);
  assert.deepEqual(await s.host.ui.listEffective("dep-base"), ["t1"]);
  // The base made no choice of its own: the snapshot lists none.
  assert.deepEqual((await list()).sessionUi["dep-base"].toggles, []);

  // Turning the addon off again turns the base off and clears its tip.
  await s.host.ui.setStatus("dep-base", "t1", {
    phase: "waiting",
    reason: "A",
  });
  events.length = 0;
  await toggle("dep-addon", "t1", false);
  assert.equal(await isOn("t1"), false);
  assert.deepEqual(await s.host.ui.statuses("dep-base"), {});
  assert.deepEqual(toggleEvents().at(-1), {
    pluginId: "dep-base",
    threadId: "t1",
    enabled: false,
    via: "dep-addon",
  });

  // The session's own choice for the base wins, both ways.
  await toggle("dep-base", "t3", false);
  events.length = 0;
  await toggle("dep-addon", "t3", true);
  assert.equal(await isOn("t3"), false);
  assert.deepEqual(toggleEvents(), [
    { pluginId: "dep-addon", threadId: "t3", enabled: true },
  ]);
  await toggle("dep-base", "t4", true);
  await toggle("dep-addon", "t4", false);
  assert.equal(await isOn("t4"), true);
  assert.deepEqual((await s.host.ui.listEffective("dep-base")).sort(), ["t4"]);

  // The addon's default reaches sessions without a choice for either plugin.
  await s.host.ui.setToggleDefault("dep-addon", true);
  assert.equal(await isOn("untouched"), true);
  assert.equal(await isOn("t3"), false);
  await s.host.ui.setStatus("dep-base", "untouched", {
    phase: "waiting",
    reason: "B",
  });
  await s.host.ui.setStatus("dep-base", "t4", {
    phase: "waiting",
    reason: "C",
  });
  await s.host.ui.setToggleDefault("dep-addon", false);
  assert.equal(await isOn("untouched"), false);
  assert.deepEqual(Object.keys(await s.host.ui.statuses("dep-base")), ["t4"]);

  // A disabled addon no longer turns the base on.
  await toggle("dep-addon", "t5", true);
  assert.equal(await isOn("t5"), true);
  await s.call("POST", "/dep-addon/enabled", { enabled: false });
  assert.equal(await isOn("t5"), false);
  assert.deepEqual((await list()).sessionUi["dep-base"].followers, []);
});

test("importing fails when an installed dependency's version is outside the range", async (t) => {
  const s = await setup(t);
  await s.call("POST", "/install", {
    files: asUploads(packageFiles("dep-base", "2.1.0")),
  });
  const refused = await s.call("POST", "/install", {
    files: asUploads(
      packageFiles("dep-addon", "1.0.0", needsBase(">2.1 <3.0.0")),
    ),
  });
  assert.equal(refused.status, 409);
  assert.match(
    refused.body.error,
    /needs dep-base plugin >2\.1 <3\.0\.0, but 2\.1\.0 is installed/,
  );
  assert.equal(await s.plugin("dep-addon"), undefined);

  await s.call("POST", "/install", {
    files: asUploads(packageFiles("dep-base", "2.1.1")),
  });
  const accepted = await s.call("POST", "/install", {
    files: asUploads(
      packageFiles("dep-addon", "1.0.0", needsBase(">2.1 <3.0.0")),
    ),
  });
  assert.equal(accepted.status, 200, accepted.text);
  assert.equal((accepted.body as PluginInstallResponse).plugin.enabled, true);
});

test("a UUID belongs to one plugin, and a different plugin never replaces another", async (t) => {
  const s = await setup(t);
  await s.call("POST", "/install", {
    files: asUploads(packageFiles("dep-base", "1.0.0")),
  });
  const sameUuid = await s.call("POST", "/install", {
    files: asUploads(
      packageFiles("dep-copy", "1.0.0", undefined, testPluginUuid("dep-base")),
    ),
  });
  assert.equal(sameUuid.status, 409);
  assert.match(sameUuid.body.error, /dep-base already uses the UUID/);
  const otherPlugin = await s.call("POST", "/install", {
    files: asUploads(
      packageFiles("dep-base", "2.0.0", undefined, testPluginUuid("other")),
    ),
  });
  assert.equal(otherPlugin.status, 409);
  assert.match(
    otherPlugin.body.error,
    /A different plugin with the id dep-base/,
  );

  // Placed on disk anyway: the second package is reported, not loaded.
  await writeFolder(
    join(s.deckDir, "plugins", "dep-copy"),
    packageFiles("dep-copy", "1.0.0", undefined, testPluginUuid("dep-base")),
  );
  await s.host.rescanPackages();
  const list = (await s.call("GET", "")).body as PluginListResponse;
  assert.equal(
    list.plugins.some((plugin) => plugin.info.id === "dep-copy"),
    false,
  );
  assert.match(
    list.packageErrors.find((item) => item.id === "dep-copy")?.error ?? "",
    /already uses the UUID/,
  );
});

test("fetch reads a package from a folder and from a Git repository, and install keeps its origin", async (t) => {
  const s = await setup(t);
  const workspace = await mkdtemp(join(tmpdir(), "plugins-deps-src-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const repo = join(workspace, "repo");
  await writeFolder(join(repo, "plugins", "base"), {
    ...packageFiles("dep-base", "1.2.4"),
    "node_modules/ignored.js": "ignored",
  });
  await writeFolder(
    join(repo, "plugins", "addon"),
    packageFiles(
      "dep-addon",
      "1.0.0",
      needsBase(">=1.2.1", { path: "../base" }),
    ),
  );
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, stdio: "pipe" }).toString().trim();
  git("init", "-q", "-b", "main");
  git("-c", "user.email=t@example.com", "-c", "user.name=t", "add", ".");
  git(
    "-c",
    "user.email=t@example.com",
    "-c",
    "user.name=t",
    "commit",
    "-q",
    "-m",
    "plugins",
  );
  git("tag", "v1.2.4");
  const commit = git("rev-parse", "HEAD");

  // A folder.
  const folder = await s.call("POST", "/fetch", {
    source: { kind: "path", path: join(repo, "plugins", "base") },
  });
  assert.equal(folder.status, 200, folder.text);
  const fromFolder = folder.body as PluginFetchResponse;
  assert.equal(fromFolder.manifest.uuid, testPluginUuid("dep-base"));
  assert.deepEqual(fromFolder.files.map((file) => file.path).sort(), [
    "plugin.json",
    "server.mjs",
  ]);
  assert.deepEqual(fromFolder.origin, {
    kind: "path",
    path: join(repo, "plugins", "base"),
  });

  // A Git repository at a tag and folder.
  const url = `file://${repo}`;
  const fetched = await s.call("POST", "/fetch", {
    source: { kind: "git", url, ref: "v1.2.4", directory: "plugins/addon" },
  });
  assert.equal(fetched.status, 200, fetched.text);
  const addon = fetched.body as PluginFetchResponse;
  assert.equal(addon.manifest.id, "dep-addon");
  assert.deepEqual(addon.origin, {
    kind: "git",
    url,
    ref: "v1.2.4",
    directory: "plugins/addon",
    commit,
  });

  // Its dependency's relative path resolves in the same repository and commit.
  const dependency = await s.call("POST", "/fetch", {
    source: { kind: "path", path: "../base" },
    relativeTo: addon.origin,
  });
  assert.equal(dependency.status, 200, dependency.text);
  const base = dependency.body as PluginFetchResponse;
  assert.equal(base.manifest.version, "1.2.4");
  assert.deepEqual(base.origin, {
    kind: "git",
    url,
    ref: commit,
    directory: "plugins/base",
    commit,
  });

  // Install both with their origins.
  for (const pkg of [base, addon]) {
    const installed = await s.call("POST", "/install", {
      files: pkg.files,
      origin: pkg.origin,
    });
    assert.equal(installed.status, 200, installed.text);
  }
  const installed = await s.plugin("dep-addon");
  assert.equal(installed?.state.kind, "active");
  assert.deepEqual(installed?.origin, addon.origin);
  const registry = JSON.parse(
    await readFile(join(s.deckDir, "plugin-registry.json"), "utf8"),
  );
  assert.equal(registry.plugins["dep-addon"].origin.commit, commit);

  // Errors are reported, not thrown.
  const missing = await s.call("POST", "/fetch", {
    source: { kind: "git", url, directory: "plugins/none" },
  });
  assert.equal(missing.status, 404);
  assert.match(missing.body.error, /plugins\/none of .* does not exist/);
  const badRef = await s.call("POST", "/fetch", {
    source: { kind: "git", url, ref: "no-such-tag" },
  });
  assert.equal(badRef.status, 502);
  assert.match(badRef.body.error, /Could not fetch/);
  const relative = await s.call("POST", "/fetch", {
    source: { kind: "path", path: "../base" },
  });
  assert.equal(relative.status, 400);
  assert.match(relative.body.error, /relative path/);
});

test("relative dependency paths resolve against folders and repositories", () => {
  assert.deepEqual(
    resolvePackageSource(
      { kind: "path", path: "../b" },
      { kind: "path", path: "/plugins/a" },
    ),
    { kind: "path", path: resolve("/plugins/b") },
  );
  assert.deepEqual(
    resolvePackageSource({ kind: "path", path: "~/x" }, null, "/home/me"),
    { kind: "path", path: resolve("/home/me/x") },
  );
  assert.deepEqual(
    resolvePackageSource(
      { kind: "path", path: "../b" },
      { kind: "git", url: "https://x/r.git", ref: "main", directory: "p/a" },
    ),
    { kind: "git", url: "https://x/r.git", ref: "main", directory: "p/b" },
  );
  assert.throws(
    () =>
      resolvePackageSource(
        { kind: "path", path: "../../b" },
        { kind: "git", url: "https://x/r.git", directory: "a" },
      ),
    /leaves the Git repository/,
  );
});
