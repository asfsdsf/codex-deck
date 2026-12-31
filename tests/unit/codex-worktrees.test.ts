import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { Hono } from "hono";
import {
  resolveWorktreeRoot,
  WorktreeManager,
  WorktreeService,
} from "../../api/codex-worktrees";
import { registerWorkspaceRoutes } from "../../api/server/workspace-routes";
import type { CodexThreadSummary } from "../../api/storage";
import {
  copyWorkingChanges,
  parseSessionCheckout,
  readSessionBranches,
  switchLocalBranch,
  type SessionBranches,
} from "../../api/codex-worktree-git";
import { __TEST_ONLY__ } from "../../api/codex-app-server";
import {
  newSessionDraft,
  resolveSessionCheckout,
} from "../../web/new-session-checkout";

function git(cwd: string, ...args: string[]) {
  execFileSync(
    "git",
    ["-c", "user.email=t@example.com", "-c", "user.name=T", ...args],
    { cwd, stdio: "ignore" },
  );
}

async function repository(t: { after: (fn: () => Promise<void>) => void }) {
  const base = await realpath(await mkdtemp(join(tmpdir(), "deck-wt-")));
  t.after(() => rm(base, { recursive: true, force: true }));
  const repo = join(base, "project");
  await mkdir(join(repo, "pkg"), { recursive: true });
  await writeFile(join(repo, "pkg", "file.txt"), "hello\n");
  git(repo, "init", "-q");
  git(repo, "config", "core.autocrlf", "false");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "init");
  return { base, repo, pool: join(base, "codex-home", "worktrees") };
}

function summary(
  threadId: string,
  cwd: string,
  status: CodexThreadSummary["status"] = "idle",
): CodexThreadSummary {
  return {
    threadId,
    name: threadId === "owner" ? "Owner thread" : null,
    preview: "",
    cwd,
    agentNickname: null,
    agentRole: null,
    parentThreadId: null,
    canAcceptDirectInput: null,
    agentPath: null,
    source: null,
    status,
    updatedAt: 1,
  };
}

test("worktree root follows desktop.git-worktree-root", () => {
  assert.equal(resolveWorktreeRoot("/h", null), join("/h", "worktrees"));
  assert.equal(
    resolveWorktreeRoot("/h", { "git-worktree-root": " " }),
    join("/h", "worktrees"),
  );
  assert.equal(
    resolveWorktreeRoot("/h", { "git-worktree-root": "/pool" }),
    resolve("/pool"),
  );
  assert.throws(() =>
    resolveWorktreeRoot("/h", { "git-worktree-root": "rel" }),
  );
});

test("managed worktrees are created, listed with owners, and removed", async (t) => {
  const { repo, pool } = await repository(t);
  const manager = new WorktreeManager(pool);
  const checkout = await manager.create(join(repo, "pkg"));
  assert.match(checkout.root, /worktrees[\\/][0-9a-f]{4}[\\/]project$/);
  assert.equal(checkout.cwd, join(checkout.root, "pkg"));
  assert.equal(
    await readFile(join(checkout.cwd, "file.txt"), "utf8"),
    "hello\n",
  );
  const listed = await manager.list(repo);
  assert.deepEqual(
    listed.map((entry) => entry.root),
    [checkout.root],
  );
  assert.equal(listed[0].cwd, checkout.root);
  assert.equal(await manager.owner(checkout.root), null);
  await manager.bindThread(checkout.root, "thread-1");
  await manager.bindThread(checkout.root, "thread-1");
  await assert.rejects(
    manager.bindThread(checkout.root, "thread-2"),
    /already belongs/,
  );
  assert.equal(await manager.owner(checkout.root), "thread-1");
  await assert.rejects(
    manager.remove(checkout.cwd, checkout.root),
    /switch to another checkout/,
  );
  await manager.remove(repo, checkout.root);
  assert.equal(existsSync(checkout.root), false);
  assert.deepEqual(await manager.list(repo), []);
});

test("worktree service forks into a new checkout and binds ownership", async (t) => {
  const { base, repo } = await repository(t);
  const forks: unknown[] = [];
  let notified = 0;
  const service = new WorktreeService({
    codexHome: () => join(base, "codex-home"),
    readDesktopConfig: async () => null,
    getThreadSummary: async (id) =>
      id === "busy" ? summary(id, repo, "active") : summary(id, repo),
    forkThread: async (id, options) => {
      forks.push([id, options]);
      return summary("forked", options?.cwd ?? "");
    },
    createThread: async (cwd) => summary("fresh", cwd),
    notify: () => {
      notified++;
    },
  });
  await assert.rejects(service.start("busy", "fork"), /idle primary session/);
  const result = await service.start("source", "fork");
  assert.equal(result.thread.threadId, "forked");
  assert.deepEqual(forks, [["source", { cwd: result.checkout.cwd }]]);
  const fresh = await service.start("source", "new");
  assert.equal(fresh.thread.threadId, "fresh");
  assert.ok(notified >= 2);

  const listing = await service.list("source");
  assert.equal(listing.entries.length, 2);
  const owners = listing.entries.map((entry) => entry.ownerThreadId).sort();
  assert.deepEqual(owners, ["forked", "fresh"]);
  assert.ok(
    listing.entries.every((entry) => entry.owner.status === "resumable"),
  );
  const removed = await service.remove("source", result.checkout.root);
  assert.match(removed.message, /Thread history was kept/);
});

test("worktree routes validate the requested mode", async () => {
  const app = new Hono();
  registerWorkspaceRoutes(app, { getClient: () => ({}) });
  const response = await app.request("/api/codex/threads/t/worktrees", {
    method: "POST",
    body: JSON.stringify({ mode: "elsewhere" }),
  });
  assert.equal(response.status, 400);
});

function gitOutput(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

test("blank projects expose branches without allocating a thread or a checkout", async (t) => {
  const { repo, base, pool } = await repository(t);
  const app = new Hono();
  registerWorkspaceRoutes(app, { getClient: () => ({}) });
  const request = (cwd: string) =>
    app.request("/api/codex/worktrees/branches?cwd=" + encodeURIComponent(cwd));
  assert.equal((await request("")).status, 400);
  assert.equal((await request(join(base, "missing"))).status, 400);
  assert.deepEqual(await (await request(base)).json(), { repository: null });
  const empty = join(base, "new-project");
  await mkdir(empty);
  git(empty, "init", "-q", "-b", "main");
  assert.deepEqual(await readSessionBranches(empty), {
    root: empty,
    head: null,
    currentRef: "refs/heads/main",
    branches: [],
    hasChanges: false,
  });
  git(repo, "branch", "feature/one");
  git(repo, "update-ref", "refs/remotes/origin/feature/one", "HEAD");
  git(
    repo,
    "symbolic-ref",
    "refs/remotes/origin/HEAD",
    "refs/remotes/origin/feature/one",
  );
  const ref = gitOutput(repo, "symbolic-ref", "HEAD");
  const res = await request(join(repo, "pkg"));
  assert.equal(res.status, 200);
  const { repository: info } = (await res.json()) as {
    repository: SessionBranches;
  };
  assert.equal(info.root, repo);
  assert.equal(info.currentRef, ref);
  assert.equal(info.head, gitOutput(repo, "rev-parse", "HEAD"));
  assert.deepEqual(
    info.branches.sort(),
    [ref, "refs/heads/feature/one", "refs/remotes/origin/feature/one"].sort(),
  );
  assert.equal(info.hasChanges, false);
  git(repo, "switch", "--detach");
  assert.equal((await readSessionBranches(repo))?.currentRef, null);
  assert.equal(existsSync(pool), false);
});

test("a first send starts the selected revision, preserves the subfolder, and binds the new owner", async (t) => {
  const { base, repo, pool } = await repository(t);
  git(repo, "branch", "feature/isolate");
  git(repo, "update-ref", "refs/remotes/upstream/topic", "HEAD");
  await writeFile(join(repo, "pkg/file.txt"), "new version\n");
  git(repo, "commit", "-am", "second");
  const main = gitOutput(repo, "branch", "--show-current");
  const settings: unknown[] = [];
  const service = new WorktreeService({
    codexHome: () => join(base, "codex-home"),
    readDesktopConfig: async () => null,
    getThreadSummary: async () => {
      throw new Error("No source thread for a draft");
    },
    forkThread: async () => {
      throw new Error("No source thread for a draft");
    },
    createThread: async (cwd, input) => {
      settings.push(input);
      return summary("owner-" + settings.length, cwd);
    },
    notify: () => {},
  });
  const manager = new WorktreeManager(pool);
  for (const ref of [
    "refs/heads/feature/isolate",
    "refs/remotes/upstream/topic",
  ]) {
    const result = await service.createSession({
      cwd: join(repo, "pkg"),
      model: "chosen-model",
      effort: "high",
      checkout: { mode: "worktree", ref, includeChanges: false },
    });
    const cwd = result.cwd!;
    assert.equal(await readFile(join(cwd, "file.txt"), "utf8"), "hello\n");
    assert.equal(gitOutput(cwd, "branch", "--show-current"), "");
    assert.equal(await manager.owner(join(cwd, "..")), result.threadId);
    assert.deepEqual(settings.at(-1), {
      model: "chosen-model",
      effort: "high",
    });
  }
  assert.equal(gitOutput(repo, "branch", "--show-current"), main);
  assert.equal(
    await readFile(join(repo, "pkg/file.txt"), "utf8"),
    "new version\n",
  );
});

test("only the canvas with local changes selected copies the index, edits, and non-ignored files", async (t) => {
  const { repo, pool } = await repository(t);
  git(repo, "branch", "alternate");
  await writeFile(join(repo, "pkg/file.txt"), "staged\n");
  git(repo, "add", "pkg/file.txt");
  await writeFile(join(repo, "pkg/file.txt"), "unstaged\n");
  await writeFile(join(repo, ".gitignore"), "secret.txt\n");
  await writeFile(join(repo, "secret.txt"), "ignored\n");
  await mkdir(join(repo, "untracked"));
  await writeFile(
    join(repo, "untracked/photo.bin"),
    Buffer.from([0, 1, 2, 255]),
  );
  const state = await readSessionBranches(repo);
  assert.equal(state?.hasChanges, true);
  const manager = new WorktreeManager(pool);
  const cli = await manager.create(repo);
  assert.equal(gitOutput(cli.cwd, "status", "--porcelain"), "");
  const options = {
    mode: "worktree",
    ref: state!.currentRef!,
    includeChanges: true,
  } as const;
  const withEdits = await manager.create(repo, options);
  for (const cwd of [repo, withEdits.cwd]) {
    assert.equal(gitOutput(cwd, "show", ":pkg/file.txt"), "staged");
    assert.equal(
      await readFile(join(cwd, "pkg/file.txt"), "utf8"),
      "unstaged\n",
    );
    assert.deepEqual(
      await readFile(join(cwd, "untracked/photo.bin")),
      Buffer.from([0, 1, 2, 255]),
    );
  }
  assert.equal(existsSync(join(withEdits.cwd, "secret.txt")), false);
  await assert.rejects(
    manager.create(repo, { ...options, ref: "refs/heads/alternate" }),
    /current branch/,
  );
  await assert.rejects(
    manager.remove(repo, withEdits.root),
    /modified or untracked|changes/,
  );
});

test("branch selection refuses revision expressions, missing branches, stale local state and dirty local switches", async (t) => {
  const { repo, pool } = await repository(t);
  const manager = new WorktreeManager(pool);
  for (const ref of [
    "HEAD~1",
    "refs/heads/removed",
    "--all",
    "main",
    "refs/tags/v1",
  ]) {
    await assert.rejects(
      manager.create(repo, { mode: "worktree", ref, includeChanges: false }),
      /branch/,
    );
  }
  assert.equal(existsSync(pool), false);
  const initial = gitOutput(repo, "symbolic-ref", "HEAD");
  const choice = {
    mode: "local",
    ref: "refs/heads/feature/topic",
    expectedRef: initial,
  } as const;
  git(repo, "branch", "feature/topic");
  await assert.rejects(
    switchLocalBranch(repo, { ...choice, expectedRef: null }),
    /branch changed/,
  );
  await switchLocalBranch(join(repo, "pkg"), choice);
  assert.equal(gitOutput(repo, "symbolic-ref", "HEAD"), choice.ref);
  await writeFile(join(repo, "pkg/file.txt"), "local edits");
  await assert.rejects(
    switchLocalBranch(repo, {
      mode: "local",
      ref: initial,
      expectedRef: choice.ref,
    }),
    /local changes/,
  );
  assert.equal(gitOutput(repo, "symbolic-ref", "HEAD"), choice.ref);
  assert.equal(
    await readFile(join(repo, "pkg/file.txt"), "utf8"),
    "local edits",
  );
});

function serviceFor(
  base: string,
  repo: string,
  overrides: Partial<ConstructorParameters<typeof WorktreeService>[0]> = {},
) {
  return new WorktreeService({
    codexHome: () => join(base, "codex-home"),
    readDesktopConfig: async () => null,
    getThreadSummary: async (id) => summary(id, repo),
    createThread: async (cwd) => summary("owner", cwd),
    forkThread: async (_id, options) => summary("forked", options!.cwd!),
    notify: () => {},
    ...overrides,
  });
}

test("/worktree blocks busy sessions, running agents, queued messages, and untrusted projects before allocating", async (t) => {
  const { base, repo, pool } = await repository(t);
  const blocked = serviceFor(base, repo, {
    getThreadSummary: async (id) => ({
      ...summary(id, repo),
      attachedToThreadId: id === "side" ? "parent" : undefined,
      canAcceptDirectInput: id !== "child",
    }),
    hasQueuedInput: async (id) => id === "queued",
    listAgents: async (id) => [
      summary("agent-" + id, repo, id === "running" ? "active" : "idle"),
    ],
    hasBackgroundTerminals: async (id) => id === "agent-busy",
    readProjects: async () => ({ [repo]: { trust_level: "untrusted" } }),
  });
  for (const id of ["side", "child", "queued"])
    await assert.rejects(blocked.start(id, "fork"), /idle primary session/);
  await assert.rejects(blocked.start("running", "new"), /agent is running/);
  await assert.rejects(blocked.start("busy", "new"), /background terminals/);
  await assert.rejects(blocked.start("idle", "new"), /explicitly untrusted/);
  await assert.rejects(
    blocked.createSession({
      cwd: join(repo, "pkg"),
      checkout: { mode: "worktree", ref: "HEAD", includeChanges: false },
    }),
    /explicitly untrusted/,
  );
  assert.equal(existsSync(pool), false);
});

test("/worktree locks a source during creation and rechecks for activity before forking", async (t) => {
  const { base, repo, pool } = await repository(t);
  let reads = 0;
  let forks = 0;
  const service = serviceFor(base, repo, {
    getThreadSummary: async (id) =>
      summary(id, repo, ++reads === 1 ? "idle" : "active"),
    forkThread: async () => {
      forks++;
      throw new Error("must not fork");
    },
  });
  const pending = service.start("source", "fork");
  await assert.rejects(service.start("source", "new"), /already being created/);
  await assert.rejects(pending, /idle primary session.*checkout was retained/);
  assert.equal(forks, 0);
  const [checkout] = await new WorktreeManager(pool).list(repo);
  assert.ok(checkout);
  assert.equal(await new WorktreeManager(pool).owner(checkout.root), null);
});

test("an empty thread starts fresh and archived owners are labeled and cannot be resumed", async (t) => {
  const { base, repo } = await repository(t);
  const service = serviceFor(base, repo, {
    isEmptyThread: () => true,
    readOwner: async (id) => ({
      ...summary(id, repo),
      name: "Saved work",
      archived: true,
    }),
  });
  const result = await service.start("unwritten", "fork");
  assert.equal(result.mode, "new");
  const list = await service.list(null, repo);
  assert.deepEqual(list.entries[0].owner, {
    status: "archived",
    title: "Saved work",
    updatedAt: 1,
  });
  const current = await service.list(null, result.checkout.cwd);
  assert.equal(current.entries[0].isCurrent, true);
  await assert.rejects(
    service.remove(null, result.checkout.root, result.checkout.cwd),
    /current worktree/,
  );
  await service.remove(null, result.checkout.root, repo);
  assert.equal((await service.list(null, repo)).entries.length, 0);
});

test("a plugin's replacement thread owns its worktree after setting first-message instructions", async (t) => {
  const { base, repo, pool } = await repository(t);
  const client = new __TEST_ONLY__.CodexAppServerClient({
    env: { CODEX_HOME: join(base, "codex-home") },
  });
  t.after(() => client.close());
  let count = 0;
  const permissions: unknown[] = [];
  const rpc = client as unknown as {
    requestNativeThread: (
      method: string,
      params: Record<string, unknown>,
    ) => Promise<unknown>;
    request: (
      method: string,
      params: Record<string, unknown>,
    ) => Promise<unknown>;
  };
  rpc.requestNativeThread = async (method, params) => {
    if (method === "thread/resume")
      return {
        approvalPolicy: "on-request",
        sandbox: { type: "workspaceWrite" },
      };
    if (method === "configRequirements/read" || method === "config/read")
      return {};
    if (method === "permissionProfile/list")
      return { data: [{ id: ":read-only" }] };
    if (method === "thread/settings/update") {
      permissions.push([params.threadId, params.permissions]);
      return {};
    }
    throw new Error(`Unexpected ${method}`);
  };
  rpc.request = async (method, params) => {
    if (method === "config/read") return { config: {} };
    if (method === "thread/start")
      return { thread: { id: `t-${++count}`, cwd: params.cwd } };
    if (method === "thread/read")
      return { thread: { id: params.threadId, turns: [] } };
    throw new Error(`Unexpected ${method}`);
  };
  const created = await client.createWorkspaceThread({
    cwd: join(repo, "pkg"),
    checkout: { mode: "worktree", ref: "HEAD", includeChanges: false },
  });
  const manager = new WorktreeManager(pool);
  const root = join(created.cwd!, "..");
  assert.equal(await manager.owner(root), created.threadId);
  await client.applyPermissions(created.threadId, { profileId: ":read-only" });
  await assert.rejects(
    client.replaceEmptyThread(created.threadId, {
      cwd: repo,
      baseInstructions: "Task",
    }),
    /stay in its managed worktree/,
  );
  const replacement = await client.replaceEmptyThread(created.threadId, {
    cwd: created.cwd!,
    baseInstructions: "Task",
  });
  assert.notEqual(replacement, created.threadId);
  assert.deepEqual(permissions, [
    [created.threadId, ":read-only"],
    [replacement, ":read-only"],
  ]);
  assert.equal(await manager.owner(root), replacement);
  await assert.rejects(
    manager.replaceOwner(root, created.threadId, "someone-else"),
    /owner changed/,
  );
  assert.equal(await manager.owner(root), replacement);
});

test("local branch switching is serialized across homes using the same checkout", async (t) => {
  const { base, repo } = await repository(t);
  git(repo, "branch", "feature-one");
  git(repo, "branch", "feature-two");
  const expectedRef = gitOutput(repo, "symbolic-ref", "HEAD");
  let finish!: () => void, started!: () => void;
  const startedThread = new Promise<void>((resolve) => {
    started = resolve;
  });
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const service = serviceFor(base, repo, {
    createThread: async (cwd) => {
      started();
      await pending;
      return summary("one", cwd);
    },
  });
  const first = service.createSession({
    cwd: repo,
    checkout: { mode: "local", ref: "refs/heads/feature-one", expectedRef },
  });
  await startedThread;
  try {
    const other = serviceFor(base, repo);
    await assert.rejects(
      other.createSession({
        cwd: join(repo, "pkg"),
        checkout: {
          mode: "local",
          ref: "refs/heads/feature-two",
          expectedRef: "refs/heads/feature-one",
        },
      }),
      /Another session/,
    );
  } finally {
    finish();
  }
  assert.equal((await first).threadId, "one");
  assert.equal(
    gitOutput(repo, "symbolic-ref", "HEAD"),
    "refs/heads/feature-one",
  );
});

test("project selection only sends checkout options when the user chooses a Git operation", () => {
  const initial = newSessionDraft("/repo");
  const clean: SessionBranches = {
    root: "/repo",
    head: "abc",
    currentRef: "refs/heads/main",
    branches: ["refs/heads/main", "refs/heads/fix", "refs/remotes/team/topic"],
    hasChanges: false,
  };
  const dirty = { ...clean, hasChanges: true };
  assert.deepEqual(resolveSessionCheckout(initial, null), {});
  assert.deepEqual(resolveSessionCheckout(initial, dirty), {});
  const local = { ...initial, ref: "refs/heads/fix" };
  assert.deepEqual(resolveSessionCheckout(local, clean), {
    checkout: { mode: "local", ref: local.ref, expectedRef: clean.currentRef },
  });
  assert.match(resolveSessionCheckout(local, dirty).error!, /local changes/);
  assert.match(
    resolveSessionCheckout({ ...local, ref: "refs/remotes/team/topic" }, clean)
      .error!,
    /local branch/,
  );
  const tree = { ...initial, mode: "worktree" } as const;
  assert.deepEqual(resolveSessionCheckout(tree, dirty), {
    checkout: { mode: "worktree", ref: clean.currentRef, includeChanges: true },
  });
  assert.deepEqual(
    resolveSessionCheckout({ ...tree, includeChanges: false }, dirty),
    {
      checkout: {
        mode: "worktree",
        ref: clean.currentRef,
        includeChanges: false,
      },
    },
  );
  assert.deepEqual(
    resolveSessionCheckout(tree, { ...dirty, currentRef: null }),
    { checkout: { mode: "worktree", ref: "HEAD", includeChanges: true } },
  );
  assert.deepEqual(
    resolveSessionCheckout({ ...tree, ref: "refs/remotes/team/topic" }, dirty),
    {
      checkout: {
        mode: "worktree",
        ref: "refs/remotes/team/topic",
        includeChanges: false,
      },
    },
  );
  assert.match(
    resolveSessionCheckout({ ...tree, ref: "refs/heads/missing" }, dirty)
      .error!,
    /no longer available/,
  );
  for (const invalid of [
    null,
    "new",
    {},
    { mode: "local", ref: "refs/heads/topic" },
    { mode: "fork", ref: "HEAD", includeChanges: true },
    { mode: "worktree", ref: "HEAD", includeChanges: "false" },
  ]) {
    assert.throws(() => parseSessionCheckout(invalid), /checkout/);
  }
});

test("a missing project subdirectory on the selected branch does not leave a checkout or switch the project", async (t) => {
  const { pool, repo } = await repository(t);
  const ref = gitOutput(repo, "symbolic-ref", "HEAD");
  git(repo, "switch", "-c", "without-pkg");
  git(repo, "rm", "-r", "pkg");
  await writeFile(join(repo, "other"), "root\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "no pkg");
  git(repo, "switch", ref.slice("refs/heads/".length));
  const manager = new WorktreeManager(pool);
  const cwd = join(repo, "pkg");
  const missing = "refs/heads/without-pkg";
  await assert.rejects(
    manager.create(cwd, {
      mode: "worktree",
      ref: missing,
      includeChanges: false,
    }),
    /safe working directory/,
  );
  assert.equal((await manager.list(repo)).length, 0);
  await assert.rejects(
    switchLocalBranch(cwd, { mode: "local", ref: missing, expectedRef: ref }),
    /folder is missing/,
  );
  assert.equal(gitOutput(repo, "symbolic-ref", "HEAD"), ref);
});

test("copying local changes refuses a linked destination parent before creating subdirectories", async (t) => {
  const { base, repo, pool } = await repository(t);
  const tree = await new WorktreeManager(pool).create(repo);
  const outside = join(base, "outside");
  await mkdir(outside);
  await symlink(outside, join(tree.root, "other"), "junction");
  await mkdir(join(repo, "other/child"), { recursive: true });
  await writeFile(join(repo, "other/child/example"), "local");
  await assert.rejects(
    copyWorkingChanges(repo, tree.root, tree.headSha),
    /through a link/,
  );
  assert.equal(existsSync(join(outside, "child")), false);
});

test("branches endpoint reads git state without touching the Codex app-server client", async (t) => {
  const { repo } = await repository(t);
  let subscribed = 0;
  let clientRequested = 0;
  const app = new Hono();
  registerWorkspaceRoutes(app, {
    subscribe: () => {
      subscribed += 1;
    },
    getClient: () => {
      clientRequested += 1;
      throw new Error("Codex app-server should not be invoked for branches");
    },
  });
  const res = await app.request(
    `/api/codex/worktrees/branches?cwd=${encodeURIComponent(repo)}`,
  );
  assert.equal(res.status, 200);
  const body = (await res.json()) as { repository: SessionBranches | null };
  assert.equal(body.repository?.root, repo);
  assert.equal(subscribed, 0);
  assert.equal(clientRequested, 0);
});

test("worktree manager supports custom owner filenames for agent homes", async (t) => {
  const { repo, base } = await repository(t);
  const agentPool = join(base, "agents", "claude", "worktrees");
  const agentManager = new WorktreeManager(agentPool, "agent-session.json");
  const codexManager = new WorktreeManager(agentPool);
  const checkout = await agentManager.create(repo);
  await agentManager.bindThread(checkout.root, "agent-session-1");
  assert.equal(await agentManager.owner(checkout.root), "agent-session-1");
  // Default codex-thread.json record is separate from agent-session.json.
  assert.equal(await codexManager.owner(checkout.root), null);
});
