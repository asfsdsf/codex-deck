import assert from "node:assert/strict";
import test from "node:test";
import type {
  PluginDependency,
  PluginDependencyState,
  PluginManifest,
  PluginSnapshot,
} from "../../api/plugins/types";
import {
  buildDependencyPlan,
  type FetchState,
  type ImportDecision,
  type PlanPackage,
  type PlanRoot,
} from "../../web/deck-plugin-dependency-plan";
import { testPluginUuid } from "./test-utils";

const uuid = testPluginUuid;

function installed(
  id: string,
  version: string,
  options: {
    scope?: "home" | "global";
    enabled?: boolean;
    globalEnabled?: boolean;
    homeEnabled?: boolean;
    blocked?: boolean;
    dependencies?: PluginDependencyState[];
  } = {},
): PluginSnapshot {
  const scope = options.scope ?? "home";
  const enabled = options.enabled ?? true;
  return {
    info: {
      id,
      uuid: uuid(id),
      name: `${id} name`,
      version,
      description: "",
      source: "package",
      scope,
      hash: "h",
    },
    enabled,
    ...(scope === "global"
      ? {
          globalEnabled: options.globalEnabled ?? enabled,
          homeEnabled: options.homeEnabled ?? enabled,
        }
      : {}),
    canDisable: true,
    state: !enabled
      ? { kind: "disabled" }
      : options.blocked
        ? { kind: "blocked" }
        : { kind: "active", since: 1 },
    provides: [],
    inject: { required: [], optional: [] },
    hasClient: false,
    clientRev: null,
    lastError: null,
    dependencies: options.dependencies ?? [],
    origin: null,
    homes: ["codex", "agent", "chat"],
    disabledHomes: [],
  };
}

function pkg(
  id: string,
  version: string,
  dependencies: PluginDependency[] = [],
  origin: PlanPackage["origin"] = { kind: "path", path: `/src/${id}` },
): PlanPackage {
  const manifest: PluginManifest = {
    id,
    uuid: uuid(id),
    name: `${id} name`,
    version,
    description: "",
    server: "server.mjs",
    ...(dependencies.length ? { dependencies } : {}),
  };
  return { manifest, files: [], totalBytes: 0, origin };
}

function root(
  dependencies: PluginDependency[],
  origin: PlanRoot["origin"] = null,
): PlanRoot {
  return {
    id: "root",
    uuid: uuid("root"),
    name: "Root",
    version: "1.0.0",
    dependencies,
    origin,
    mode: "import",
  };
}

function plan(
  planRoot: PlanRoot,
  plugins: PluginSnapshot[],
  decision: ImportDecision = "ask",
  fetches: Array<[string, FetchState]> = [],
  keepDisabled: string[] = [],
) {
  return buildDependencyPlan({
    root: planRoot,
    installed: plugins,
    decision,
    fetches: new Map(fetches),
    keepDisabled: new Set(keepDisabled),
  });
}

test("installed, disabled and incompatible dependencies", () => {
  const result = plan(
    root([
      { uuid: uuid("a"), version: ">=1.2.1" },
      { uuid: uuid("b") },
      { uuid: uuid("c"), version: ">2.1 <3.0.0" },
    ]),
    [
      installed("a", "1.3.0"),
      installed("b", "1.0.0", { enabled: false }),
      installed("c", "2.1.0"),
    ],
  );
  assert.deepEqual(
    result.rows.map((row) => [row.name, row.status]),
    [
      ["a name", "ok"],
      ["b name", "disabled"],
      ["c name", "incompatible"],
    ],
  );
  assert.deepEqual(result.toEnable, ["b"]);
  assert.equal(result.blocking.length, 1);
  assert.match(
    result.blocking[0],
    /c name 2\.1\.0 is installed, but >2\.1 <3\.0\.0/,
  );
  assert.deepEqual(
    result.unmet.map((state) => state.status),
    ["incompatible"],
  );
});

test("a disabled dependency the user keeps disabled leaves the plugin unmet", () => {
  const result = plan(
    root([{ uuid: uuid("b") }]),
    [installed("b", "1.0.0", { enabled: false })],
    "ask",
    [],
    [uuid("b")],
  );
  assert.deepEqual(result.toEnable, []);
  assert.deepEqual(
    result.unmet.map((state) => state.status),
    ["disabled"],
  );
});

test("missing dependencies: without a source, with an unresolvable relative path, and fetchable", () => {
  const dependencies = [
    { uuid: uuid("none"), name: "No source" },
    { uuid: uuid("rel"), name: "Relative", path: "../rel" },
    { uuid: uuid("git"), name: "Git", git: "https://x/git.git" },
  ];
  const folder = plan(root(dependencies), []);
  assert.deepEqual(
    folder.rows.map((row) => [row.name, row.status, row.unresolvable]),
    [
      ["No source", "missing", false],
      ["Relative", "missing", true],
      ["Git", "fetchable", false],
    ],
  );
  assert.deepEqual(
    folder.toFetch.map((row) => row.name),
    ["Git"],
  );
  // Imported from a folder path, the relative path can be followed.
  const fromPath = plan(
    root(dependencies, { kind: "path", path: "/src/root" }),
    [],
  );
  assert.deepEqual(
    fromPath.toFetch.map((row) => [row.name, row.relativeTo]),
    [
      ["Relative", { kind: "path", path: "/src/root" }],
      ["Git", { kind: "path", path: "/src/root" }],
    ],
  );
  assert.equal(fromPath.unmet.length, 3);
});

test("fetched dependencies are imported dependencies-first, and their own dependencies follow", () => {
  const r = root([
    { uuid: uuid("a"), version: ">=1.0.0", git: "https://x/a.git" },
  ]);
  const a = pkg("a", "1.1.0", [
    { uuid: uuid("b"), path: "../b" },
    { uuid: uuid("c") },
  ]);
  const b = pkg("b", "2.0.0");
  // Before deciding, nothing is fetched.
  assert.equal(plan(r, []).toFetch.length, 1);
  // a fetched: b (relative to a's origin) becomes fetchable; c is installed.
  const step = plan(r, [installed("c", "1.0.0")], "import", [
    [uuid("a"), { status: "fetched", pkg: a }],
  ]);
  assert.deepEqual(
    step.rows.map((row) => [row.name, row.status, row.depth]),
    [
      ["a name", "fetched", 0],
      // No name hint in a's plugin.json: the UUID stands in until fetched.
      [uuid("b"), "fetchable", 1],
      ["c name", "ok", 1],
    ],
  );
  assert.deepEqual(step.toFetch[0].relativeTo, a.origin);
  const done = plan(r, [installed("c", "1.0.0")], "import", [
    [uuid("a"), { status: "fetched", pkg: a }],
    [uuid("b"), { status: "fetched", pkg: b }],
  ]);
  assert.deepEqual(
    done.toInstall.map((item) => item.manifest.id),
    ["b", "a"],
  );
  assert.deepEqual(done.unmet, []);
  assert.deepEqual(done.blocking, []);
});

test("a fetched package at the wrong version blocks; a failed or foreign fetch leaves it missing", () => {
  const r = root([
    { uuid: uuid("a"), version: "^2.0.0", git: "https://x/a.git" },
    { uuid: uuid("b"), git: "https://x/b.git" },
  ]);
  const result = plan(r, [], "import", [
    [uuid("a"), { status: "fetched", pkg: pkg("a", "1.9.0") }],
    [uuid("b"), { status: "fetched", pkg: pkg("other", "1.0.0") }],
  ]);
  assert.deepEqual(
    result.rows.map((row) => row.status),
    ["wrong-version", "failed"],
  );
  assert.match(
    result.blocking[0],
    /has version 1\.9\.0, but \^2\.0\.0 is required/,
  );
  assert.match(result.rows[1].error ?? "", /another plugin/);
  const skipped = plan(r, [], "skip");
  assert.deepEqual(skipped.blocking, []);
  assert.deepEqual(
    skipped.rows.map((row) => row.status),
    ["fetchable", "fetchable"],
  );
  assert.equal(skipped.unmet.length, 2);
});

test("a disabled dependency with its own missing dependency is planned through", () => {
  const missingForB: PluginDependencyState = {
    uuid: uuid("c"),
    name: "c name",
    version: null,
    source: { kind: "git", url: "https://x/c.git" },
    status: "missing",
    installed: null,
  };
  const plugins = [
    installed("b", "1.0.0", { enabled: false, dependencies: [missingForB] }),
  ];
  const r = root([{ uuid: uuid("b") }]);
  const before = plan(r, plugins);
  assert.deepEqual(
    before.rows.map((row) => [row.name, row.status]),
    [
      ["b name", "disabled"],
      ["c name", "fetchable"],
    ],
  );
  // b cannot be enabled while c is missing.
  assert.deepEqual(before.toEnable, []);
  const after = plan(r, plugins, "import", [
    [uuid("c"), { status: "fetched", pkg: pkg("c", "1.0.0") }],
  ]);
  assert.deepEqual(after.toEnable, ["b"]);
  assert.deepEqual(after.unmet, []);
});

test("globally disabled global dependencies split cleanly into toEnableGlobal and toEnable", () => {
  // 1. Disabled globally, enabled in this home -> only toEnableGlobal.
  const globalOnly = plan(root([{ uuid: uuid("g") }]), [
    installed("g", "1.0.0", {
      scope: "global",
      enabled: false,
      globalEnabled: false,
      homeEnabled: true,
    }),
  ]);
  assert.deepEqual(globalOnly.toEnableGlobal, ["g"]);
  assert.deepEqual(globalOnly.toEnable, []);
  assert.deepEqual(globalOnly.unmet, []);

  // 2. Disabled both globally and in this home -> both toEnableGlobal and toEnable.
  const both = plan(root([{ uuid: uuid("g") }]), [
    installed("g", "1.0.0", {
      scope: "global",
      enabled: false,
      globalEnabled: false,
      homeEnabled: false,
    }),
  ]);
  assert.deepEqual(both.toEnableGlobal, ["g"]);
  assert.deepEqual(both.toEnable, ["g"]);
  assert.deepEqual(both.unmet, []);

  // 3. Enabled globally, disabled in this home -> only toEnable.
  const homeOnly = plan(root([{ uuid: uuid("g") }]), [
    installed("g", "1.0.0", {
      scope: "global",
      enabled: false,
      globalEnabled: true,
      homeEnabled: false,
    }),
  ]);
  assert.deepEqual(homeOnly.toEnableGlobal, []);
  assert.deepEqual(homeOnly.toEnable, ["g"]);
  assert.deepEqual(homeOnly.unmet, []);

  // 4. Kept disabled -> neither enabled, unmet reports globalEnabled: false.
  const keptOff = plan(
    root([{ uuid: uuid("g") }]),
    [
      installed("g", "1.0.0", {
        scope: "global",
        enabled: false,
        globalEnabled: false,
        homeEnabled: true,
      }),
    ],
    "ask",
    [],
    [uuid("g")],
  );
  assert.deepEqual(keptOff.toEnableGlobal, []);
  assert.deepEqual(keptOff.toEnable, []);
  assert.equal(keptOff.unmet[0]?.status, "disabled");
  assert.equal(keptOff.unmet[0]?.installed?.globalEnabled, false);
});
