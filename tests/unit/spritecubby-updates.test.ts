import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import {
  checkSource,
  cloneDir,
  type CheckOptions,
} from "../../builtin-plugins/spritecubby/source";
import {
  checkMatchesSource,
  sameCommit,
  type SourceUpdateCheck,
} from "../../builtin-plugins/spritecubby/types";

/*
 * Check for updates: a folder is only read, a clone fetches the tip into a
 * ref of its own, and neither changes what the office runs.
 */

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  }).trim();
}

function tempDir(t: { after(fn: () => void): void }): string {
  const dir = mkdtempSync(join(tmpdir(), "spritecubby-updates-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A SpriteCubby-shaped repository with one commit per version. */
function repository(dir: string): {
  commit(version: string, subject: string): string;
} {
  git(dir, "init", "-q", "-b", "main");
  return {
    commit(version, subject) {
      writeFileSync(
        join(dir, "package.json"),
        `${JSON.stringify({ name: "spritecubby", version }, null, 2)}\n`,
      );
      git(dir, "add", "package.json");
      git(dir, "commit", "-q", "-m", subject);
      return git(dir, "rev-parse", "HEAD");
    },
  };
}

// Generous: every Git call is a process, and some machines start them slowly.
const check = (options: Omit<CheckOptions, "signal">) =>
  checkSource({ ...options, signal: AbortSignal.timeout(10 * 60_000) });

test("a folder is compared with the commit the office runs, without changing it", async (t) => {
  const dir = tempDir(t);
  const repo = repository(dir);
  const first = repo.commit("0.1.0", "first");
  repo.commit("0.1.1", "second");
  const head = repo.commit("0.2.0", "third: the newest");
  const indexBefore = git(dir, "rev-parse", "HEAD");

  const behind = await check({
    source: { kind: "path", path: dir },
    pluginDataDir: join(dir, "unused"),
    running: first.slice(0, 10),
  });
  assert.equal(behind.updateAvailable, true);
  assert.equal(behind.behind, 2);
  assert.equal(behind.ahead, 0);
  assert.equal(behind.currentKind, "running");
  assert.equal(behind.latest.commit, head.slice(0, 10));
  assert.equal(behind.latest.version, "0.2.0");
  assert.equal(behind.latest.subject, "third: the newest");
  assert.deepEqual(
    behind.commits.map((commit) => commit.subject),
    ["third: the newest", "second"],
  );
  assert.equal(behind.dirty, false);
  assert.equal(git(dir, "rev-parse", "HEAD"), indexBefore);

  const current = await check({
    source: { kind: "path", path: dir },
    pluginDataDir: join(dir, "unused"),
    running: head.slice(0, 10),
  });
  assert.equal(current.updateAvailable, false);
  assert.equal(current.behind, 0);
  assert.deepEqual(current.commits, []);

  writeFileSync(join(dir, "package.json"), '{"name":"spritecubby"}\n');
  const dirty = await check({
    source: { kind: "path", path: dir },
    pluginDataDir: join(dir, "unused"),
    running: head.slice(0, 10),
  });
  assert.equal(dirty.dirty, true);
  assert.equal(dirty.updateAvailable, false);

  const stopped = await check({
    source: { kind: "path", path: dir },
    pluginDataDir: join(dir, "unused"),
    running: null,
  });
  assert.equal(stopped.updateAvailable, null);
  assert.equal(stopped.currentKind, null);
  assert.equal(stopped.latest.commit, head.slice(0, 10));
  assert.match(stopped.note ?? "", /not running/);
});

test("a folder that is not a Git checkout has nothing to compare", async (t) => {
  const dir = tempDir(t);
  writeFileSync(
    join(dir, "package.json"),
    '{"name":"spritecubby","version":"1.2.3"}\n',
  );
  const result = await check({
    source: { kind: "path", path: dir },
    pluginDataDir: join(dir, "unused"),
    running: "0123456789",
  });
  assert.equal(result.updateAvailable, null);
  assert.equal(result.latest.version, "1.2.3");
  assert.match(result.note ?? "", /not a Git checkout/);

  writeFileSync(join(dir, "package.json"), '{"name":"something-else"}\n');
  await assert.rejects(
    check({
      source: { kind: "path", path: dir },
      pluginDataDir: join(dir, "unused"),
      running: null,
    }),
    /not a SpriteCubby checkout/,
  );
});

test("a clone fetches the branch's tip into its own ref and leaves origin alone", async (t) => {
  const root = tempDir(t);
  const work = join(root, "work");
  execFileSync("mkdir", ["-p", work]);
  const repo = repository(work);
  const first = repo.commit("1.0.0", "release one");
  git(work, "tag", "-a", "v1", "-m", "v1");
  const remote = join(root, "remote.git");
  git(root, "clone", "-q", "--bare", work, remote);
  const url = pathToFileURL(remote).href;
  const pluginDataDir = join(root, "plugin");

  // Not cloned yet: the tip comes from the remote, with nothing to compare.
  const fresh = await check({
    source: { kind: "git", url, ref: "main" },
    pluginDataDir,
    running: null,
  });
  assert.equal(fresh.latest.commit, first.slice(0, 10));
  assert.equal(fresh.updateAvailable, null);
  assert.match(fresh.note ?? "", /not cloned/);

  // Clone it the way the runner does, checked out at the first commit.
  const clone = cloneDir(pluginDataDir, url);
  execFileSync("mkdir", ["-p", join(pluginDataDir, "sources")]);
  git(root, "clone", "-q", "--no-checkout", url, clone);
  git(clone, "checkout", "-q", "--detach", first);

  git(work, "remote", "add", "origin", remote);
  repo.commit("1.1.0", "feature two");
  const tip = repo.commit("2.0.0", "release two");
  git(work, "push", "-q", "origin", "main");

  const stopped = await check({
    source: { kind: "git", url, ref: "main" },
    pluginDataDir,
    running: null,
  });
  assert.equal(stopped.currentKind, "checkout");
  assert.equal(stopped.current, first.slice(0, 10));
  assert.equal(stopped.updateAvailable, true);
  assert.equal(stopped.behind, 2);
  assert.equal(stopped.latest.version, "2.0.0");
  assert.deepEqual(
    stopped.commits.map((commit) => commit.subject),
    ["release two", "feature two"],
  );
  // Restart resolves origin/main: the check must not have moved it.
  assert.equal(git(clone, "rev-parse", "refs/remotes/origin/main"), first);
  assert.equal(git(clone, "rev-parse", "HEAD"), first);

  const running = await check({
    source: { kind: "git", url, ref: "" },
    pluginDataDir,
    running: tip.slice(0, 10),
  });
  assert.equal(running.currentKind, "running");
  assert.equal(running.updateAvailable, false);
  assert.equal(running.latest.commit, tip.slice(0, 10));

  const tagged = await check({
    source: { kind: "git", url, ref: "v1" },
    pluginDataDir,
    running: tip.slice(0, 10),
  });
  assert.equal(tagged.latest.commit, first.slice(0, 10));
  assert.equal(tagged.updateAvailable, true);
  assert.equal(tagged.behind, 0);
  assert.equal(tagged.ahead, 2);

  const pinned = await check({
    source: { kind: "git", url, ref: first.slice(0, 12) },
    pluginDataDir,
    running: first.slice(0, 10),
  });
  assert.equal(pinned.pinned, true);
  assert.equal(pinned.updateAvailable, false);

  await assert.rejects(
    check({
      source: { kind: "git", url, ref: "no-such-branch" },
      pluginDataDir,
      running: null,
    }),
    /no branch or tag "no-such-branch"/,
  );
});

test("commits match across spellings, and a check belongs to its source", () => {
  assert.equal(sameCommit("0123456789", "0123456789abcdef"), true);
  assert.equal(sameCommit("0123456789", "0123456780abcdef"), false);
  assert.equal(sameCommit("012345", "012345"), false);
  assert.equal(sameCommit(null, "0123456789"), false);

  const source = { kind: "path" as const, path: "/code/spritecubby" };
  const stored = { source: JSON.stringify(source) } as SourceUpdateCheck;
  assert.equal(checkMatchesSource(stored, source), true);
  assert.equal(
    checkMatchesSource(stored, { kind: "path", path: "/elsewhere" }),
    false,
  );
  assert.equal(checkMatchesSource(null, source), false);
});
