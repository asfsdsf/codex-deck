import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { CodexAppServerClientFacade } from "../../api/codex-app-server";
import type {
  CoreDeps,
  SessionTree,
  SessionsService,
} from "../../api/plugins/core/types";
import { PluginError } from "../../api/plugins/errors";
import { createTestHarness, type TestHarness } from "../../api/plugins/testing";
import { coreBuiltin } from "../../builtin-plugins/core/server";

const CALLER = "dsh.context";

function deps(overrides: Partial<CoreDeps> = {}): CoreDeps {
  return {
    readSession: async (threadId) => {
      throw new PluginError("not-found", `No thread ${threadId}.`);
    },
    listSessions: async () => [],
    sendMessage: async () => ({ turnId: null }),
    compactThread: async () => ({ turnId: null }),
    isRunner: () => true,
    isToggleOn: async () => false,
    veto: async () => null,
    publish: () => {},
    homes: () => [],
    codexClientForHome: () => {
      throw new Error("Not used by these tests.");
    },
    llm: {
      providers: async () => [],
      complete: async () => ({ status: 200 }),
    },
    codexFacade: () => ({}),
    ...overrides,
  };
}

async function world(
  t: test.TestContext,
  overrides: Partial<CoreDeps> = {},
): Promise<{ home: string; harness: TestHarness; sessions: SessionsService }> {
  const home = await mkdtemp(join(tmpdir(), "plugins-core-tree-"));
  const builtin = coreBuiltin(deps(overrides));
  const harness = await createTestHarness(builtin.definition!, {
    id: builtin.manifest.id,
    builtin: true,
    home: { path: home },
  });
  t.after(async () => {
    await harness.flush();
    await harness.dispose();
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  });
  return {
    home,
    harness,
    sessions: harness.service<SessionsService>("sessions", CALLER),
  };
}

type Sqlite = typeof import("node:sqlite");

interface ThreadRow {
  id: string;
  title?: string;
  name?: string | null;
  cwd?: string;
  nickname?: string | null;
  role?: string | null;
  created?: number;
  updated?: number;
}

/** A state DB with the columns dsh-context reads (and Codex's ms columns). */
function stateDb(
  sqlite: Sqlite,
  path: string,
  threads: ThreadRow[],
  edges: Array<[parent: string, child: string, status: string]>,
  options: { roles?: boolean } = {},
) {
  const db = new sqlite.DatabaseSync(path);
  const role = options.roles === false ? "" : ", agent_role TEXT";
  db.exec(`CREATE TABLE threads (
    id TEXT PRIMARY KEY, rollout_path TEXT, created_at INTEGER, updated_at INTEGER,
    cwd TEXT, title TEXT, name TEXT, agent_nickname TEXT${role}
  )`);
  db.exec(`CREATE TABLE thread_spawn_edges (
    parent_thread_id TEXT NOT NULL,
    child_thread_id TEXT NOT NULL PRIMARY KEY,
    status TEXT NOT NULL
  )`);
  const insert = db.prepare(
    options.roles === false
      ? "INSERT INTO threads (id, created_at, updated_at, cwd, title, name, agent_nickname) VALUES (?, ?, ?, ?, ?, ?, ?)"
      : "INSERT INTO threads (id, created_at, updated_at, cwd, title, name, agent_nickname, agent_role) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  for (const row of threads) {
    const values = [
      row.id,
      row.created ?? null,
      row.updated ?? null,
      row.cwd ?? "/work",
      row.title ?? `Title ${row.id}`,
      row.name ?? null,
      row.nickname ?? null,
    ];
    if (options.roles !== false) values.push(row.role ?? null);
    insert.run(...values);
  }
  const edge = db.prepare("INSERT INTO thread_spawn_edges VALUES (?, ?, ?)");
  for (const [parent, child, status] of edges) edge.run(parent, child, status);
  db.close();
}

const shape = (tree: SessionTree) =>
  tree.nodes.map((node) => [
    node.threadId,
    node.parentThreadId,
    node.depth,
    node.status,
  ]);

test("tree reads the sub-agent family from the newest state DB", async (t) => {
  const sqlite = await import("node:sqlite").catch(() => null);
  if (!sqlite) return t.skip("node:sqlite is unavailable");
  const w = await world(t);
  // An older DB with other data must be ignored.
  stateDb(sqlite, join(w.home, "state_4.sqlite"), [{ id: "stale" }], []);
  stateDb(
    sqlite,
    join(w.home, "state_5.sqlite"),
    [
      { id: "root", title: "Build it", created: 1_790_000_000 },
      {
        id: "b",
        nickname: "Socrates",
        role: "explorer",
        created: 1_790_000_200,
      },
      {
        id: "a",
        nickname: "Feynman",
        role: "worker",
        cwd: "/work/a",
        created: 1_790_000_100,
        updated: 1_790_000_900,
      },
      { id: "a1", nickname: "Meitner", created: 1_790_000_300 },
      { id: "unrelated" },
    ],
    [
      ["root", "b", "open"],
      ["root", "a", "closed"],
      ["a", "a1", "open"],
      ["other", "unrelated", "open"],
    ],
  );

  const tree = await w.sessions.tree("a1");
  assert.equal(tree.rootThreadId, "root");
  // Breadth-first, siblings in spawn order.
  assert.deepEqual(shape(tree), [
    ["root", null, 0, null],
    ["a", "root", 1, "closed"],
    ["b", "root", 1, "open"],
    ["a1", "a", 2, "open"],
  ]);
  const a = tree.nodes[1];
  assert.deepEqual(a, {
    threadId: "a",
    parentThreadId: "root",
    depth: 1,
    nickname: "Feynman",
    role: "worker",
    status: "closed",
    title: "Title a",
    cwd: "/work/a",
    createdAt: 1_790_000_100_000,
    updatedAt: 1_790_000_900_000,
  });
  assert.equal(tree.nodes[0].title, "Build it");

  // Any member yields the same family.
  assert.deepEqual(shape(await w.sessions.tree("root")), shape(tree));
  // Browsers may read it too.
  const browser = (await w.harness.callExposed("sessions", "tree", {
    threadId: "b",
  })) as SessionTree;
  assert.deepEqual(shape(browser), shape(tree));
});

test("tree tolerates cycles, older schemas and long titles", async (t) => {
  const sqlite = await import("node:sqlite").catch(() => null);
  if (!sqlite) return t.skip("node:sqlite is unavailable");
  const w = await world(t);
  stateDb(
    sqlite,
    join(w.home, "state_5.sqlite"),
    [
      { id: "x", title: "y".repeat(500) },
      { id: "y", nickname: "Loop" },
    ],
    [
      ["x", "y", "open"],
      ["y", "x", "open"],
    ],
    { roles: false },
  );
  const tree = await w.sessions.tree("x");
  assert.deepEqual(tree.nodes.map((node) => node.threadId).sort(), ["x", "y"]);
  assert.equal(tree.nodes[0].depth, 0);
  assert.equal(
    tree.nodes.every((node) => node.role === null),
    true,
  );
  const x = tree.nodes.find((node) => node.threadId === "x")!;
  assert.equal(x.title?.length, 200);
});

function summary(
  threadId: string,
  parentThreadId: string | null,
  fields: Partial<{
    agentNickname: string;
    agentRole: string;
    name: string;
    updatedAt: number;
  }> = {},
) {
  return {
    threadId,
    name: fields.name ?? null,
    preview: `Preview ${threadId}`,
    cwd: "/work",
    agentNickname: fields.agentNickname ?? null,
    agentRole: fields.agentRole ?? null,
    parentThreadId,
    canAcceptDirectInput: null,
    agentPath: null,
    source: null,
    status: "idle" as const,
    updatedAt: fields.updatedAt ?? null,
  };
}

test("without a state DB the tree comes from thread summaries", async (t) => {
  const summaries = new Map([
    ["root", summary("root", null, { name: "Main" })],
    [
      "child",
      summary("child", "root", {
        agentNickname: "Feynman",
        agentRole: "explorer",
        updatedAt: 1_790_000_000,
      }),
    ],
    ["grandchild", summary("grandchild", "child")],
    ["sibling", summary("sibling", "root")],
  ]);
  const listed: string[] = [];
  const facade: Partial<CodexAppServerClientFacade> = {
    getThreadSummary: async (threadId) => {
      const value = summaries.get(threadId);
      if (!value) throw new Error(`unknown thread ${threadId}`);
      return value;
    },
    listAgentThreads: async (ancestor) => {
      listed.push(ancestor);
      return [...summaries.values()].filter(
        (value) => value.threadId !== ancestor,
      );
    },
  };
  const w = await world(t, { codexFacade: () => facade });
  const tree = await w.sessions.tree("grandchild");
  assert.equal(tree.rootThreadId, "root");
  assert.deepEqual(listed, ["root"]);
  assert.deepEqual(shape(tree), [
    ["root", null, 0, null],
    ["child", "root", 1, null],
    ["sibling", "root", 1, null],
    ["grandchild", "child", 2, null],
  ]);
  const child = tree.nodes[1];
  assert.equal(child.nickname, "Feynman");
  assert.equal(child.role, "explorer");
  assert.equal(child.title, "Preview child");
  assert.equal(child.updatedAt, 1_790_000_000_000);
  assert.equal(tree.nodes[0].title, "Main");

  // Without descendant listing the walk-up chain still forms the tree.
  delete facade.listAgentThreads;
  const chain = await w.sessions.tree("grandchild");
  assert.deepEqual(shape(chain), [
    ["root", null, 0, null],
    ["child", "root", 1, null],
    ["grandchild", "child", 2, null],
  ]);
});

test("a thread nobody knows is a tree of one", async (t) => {
  const sqlite = await import("node:sqlite").catch(() => null);
  const w = await world(t);
  // A DB without the thread falls through to the (empty) summaries.
  if (sqlite) stateDb(sqlite, join(w.home, "state_5.sqlite"), [], []);
  const tree = await w.sessions.tree("lonely");
  assert.deepEqual(tree, {
    rootThreadId: "lonely",
    nodes: [
      {
        threadId: "lonely",
        parentThreadId: null,
        depth: 0,
        nickname: null,
        role: null,
        status: null,
        title: null,
        cwd: null,
        createdAt: null,
        updatedAt: null,
      },
    ],
  });
  await assert.rejects(w.sessions.tree(""), (error: unknown) => {
    assert.equal((error as PluginError).code, "invalid-input");
    return true;
  });
});
