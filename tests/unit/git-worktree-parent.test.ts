import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import {
  clearGitWorktreeParentCache,
  resolveGitWorktreeParent,
  resolveGitWorktreeParents,
} from "../../api/git-worktree-parent";
import {
  getSessions,
  initStorage,
  invalidateHistoryCache,
  loadStorage,
} from "../../api/storage";
import {
  createTempCodexDir,
  eventMsgLine,
  sessionMetaLine,
  writeSessionFile,
} from "./test-utils";

const execFileAsync = promisify(execFile);

async function git(cwd: string, args: string[]): Promise<void> {
  await execFileAsync("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test User",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test User",
      GIT_COMMITTER_EMAIL: "test@example.com",
      GIT_TERMINAL_PROMPT: "0",
    },
  });
}

async function initCommitRepo(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  await git(dir, ["init"]);
  await writeFile(join(dir, "README.md"), "hello\n");
  await git(dir, ["add", "README.md"]);
  await git(dir, ["commit", "-m", "initial"]);
}

test("detects linked git worktrees (sibling, nested, managed layout, and subdirectories)", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "codex-deck-wt-detect-"));
  t.after(async () => {
    clearGitWorktreeParentCache();
    await rm(root, { recursive: true, force: true });
  });
  clearGitWorktreeParentCache();

  const mainRepo = join(root, "my-repo");
  await initCommitRepo(mainRepo);
  const mainRepoReal = await realpath(mainRepo);

  const siblingWt = join(root, "my-repo-feature");
  await git(mainRepo, ["worktree", "add", "-b", "feat/sibling", siblingWt]);

  const nestedWt = join(mainRepo, ".claude", "worktrees", "nested-wt");
  await mkdir(join(mainRepo, ".claude", "worktrees"), { recursive: true });
  await git(mainRepo, ["worktree", "add", "-b", "feat/nested", nestedWt]);

  const managedWt = join(root, "worktrees", "aadd", "my-repo");
  await mkdir(join(root, "worktrees", "aadd"), { recursive: true });
  await git(mainRepo, ["worktree", "add", "--detach", managedWt]);

  const wtSubdir = join(siblingWt, "packages", "web");
  await mkdir(wtSubdir, { recursive: true });

  const mainSubdir = join(mainRepo, "packages", "api");
  await mkdir(mainSubdir, { recursive: true });

  const nonGitDir = join(root, "plain-folder");
  await mkdir(nonGitDir, { recursive: true });

  assert.equal(await resolveGitWorktreeParent(mainRepo), null);
  assert.equal(await resolveGitWorktreeParent(mainSubdir), null);
  assert.equal(await resolveGitWorktreeParent(nonGitDir), null);
  assert.equal(
    await resolveGitWorktreeParent(join(root, "does-not-exist")),
    null,
  );

  assert.equal(await resolveGitWorktreeParent(siblingWt), mainRepoReal);
  assert.equal(await resolveGitWorktreeParent(wtSubdir), mainRepoReal);
  assert.equal(await resolveGitWorktreeParent(nestedWt), mainRepoReal);
  assert.equal(await resolveGitWorktreeParent(managedWt), mainRepoReal);
});

test("does not mistake a git submodule or separate-git-dir repo for a linked worktree", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "codex-deck-wt-submod-"));
  t.after(async () => {
    clearGitWorktreeParentCache();
    await rm(root, { recursive: true, force: true });
  });
  clearGitWorktreeParentCache();

  const subSource = join(root, "sub-source");
  await initCommitRepo(subSource);

  const superRepo = join(root, "super-repo");
  await initCommitRepo(superRepo);
  await git(superRepo, [
    "-c",
    "protocol.file.allow=always",
    "submodule",
    "add",
    subSource,
    "vendor/sub",
  ]);
  await git(superRepo, ["commit", "-m", "add submodule"]);

  const submoduleDir = join(superRepo, "vendor", "sub");
  const submoduleReal = await realpath(submoduleDir);
  // A submodule has a `.git` file, but no `commondir`: not a linked worktree.
  assert.equal(await resolveGitWorktreeParent(submoduleDir), null);

  // A linked worktree OF the submodule resolves to the submodule's working tree.
  const subWt = join(root, "sub-worktree");
  await git(submoduleDir, ["worktree", "add", "--detach", subWt]);
  assert.equal(await resolveGitWorktreeParent(subWt), submoduleReal);

  // A `--separate-git-dir` repository has a `.git` file, but no `commondir`.
  const separateGitDir = join(root, "separate.git");
  const separateCheckout = join(root, "separate-checkout");
  await mkdir(separateCheckout, { recursive: true });
  await git(separateCheckout, ["init", `--separate-git-dir=${separateGitDir}`]);
  assert.equal(await resolveGitWorktreeParent(separateCheckout), null);
});

test("batch resolution aligns worktree parents with symlinked main repo paths", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "codex-deck-wt-symlink-"));
  t.after(async () => {
    clearGitWorktreeParentCache();
    await rm(root, { recursive: true, force: true });
  });
  clearGitWorktreeParentCache();

  const mainRepo = join(root, "real-repo");
  await initCommitRepo(mainRepo);
  const symlinkedMain = join(root, "link-repo");
  await symlink(
    mainRepo,
    symlinkedMain,
    process.platform === "win32" ? "junction" : "dir",
  );

  const wt = join(root, "wt-1");
  await git(mainRepo, ["worktree", "add", "--detach", wt]);

  const parents = await resolveGitWorktreeParents([symlinkedMain, wt]);
  assert.equal(parents.get(wt), symlinkedMain);
  assert.equal(parents.has(symlinkedMain), false);
});

test("detects linked worktrees of a bare repository", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "codex-deck-wt-bare-"));
  t.after(async () => {
    clearGitWorktreeParentCache();
    await rm(root, { recursive: true, force: true });
  });
  clearGitWorktreeParentCache();

  const source = join(root, "source");
  await initCommitRepo(source);

  const bareDir = join(root, "project.git");
  await git(root, ["clone", "--bare", source, bareDir]);
  const bareReal = await realpath(bareDir);

  const wt = join(root, "bare-wt");
  await git(bareDir, ["worktree", "add", "--detach", wt]);

  assert.equal(await resolveGitWorktreeParent(bareDir), null);
  assert.equal(await resolveGitWorktreeParent(wt), bareReal);
});

test("getSessions attaches worktreeParent to sessions inside linked git worktrees", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "codex-deck-wt-sessions-"));
  const { rootDir, sessionsDir, cleanup } = await createTempCodexDir(
    "storage-wt-sessions",
  );
  t.after(async () => {
    clearGitWorktreeParentCache();
    await cleanup();
    await rm(root, { recursive: true, force: true });
  });

  const mainRepo = join(root, "deck-repo");
  await initCommitRepo(mainRepo);
  const wtRepo = join(root, "deck-repo-wt");
  await git(mainRepo, ["worktree", "add", "-b", "feat/wt", wtRepo]);

  const now = Date.now();
  await writeSessionFile(
    sessionsDir,
    "11111111-1111-1111-1111-111111111111.jsonl",
    [
      sessionMetaLine(
        "11111111-1111-1111-1111-111111111111",
        mainRepo,
        now - 1000,
      ),
      eventMsgLine(
        { type: "user_message", message: "Main repo task" },
        now - 1000,
      ),
    ],
  );
  await writeSessionFile(
    sessionsDir,
    "22222222-2222-2222-2222-222222222222.jsonl",
    [
      sessionMetaLine("22222222-2222-2222-2222-222222222222", wtRepo, now),
      eventMsgLine({ type: "user_message", message: "Worktree task" }, now),
    ],
  );

  initStorage(rootDir);
  invalidateHistoryCache();
  await loadStorage();
  const listed = await getSessions();

  const mainSession = listed.find(
    (item) => item.id === "11111111-1111-1111-1111-111111111111",
  );
  const wtSession = listed.find(
    (item) => item.id === "22222222-2222-2222-2222-222222222222",
  );

  assert.ok(mainSession);
  assert.ok(wtSession);
  assert.equal(mainSession.worktreeParent, undefined);
  assert.equal(wtSession.worktreeParent, mainRepo);
});
