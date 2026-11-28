import assert from "node:assert/strict";
import {
  access,
  mkdtemp,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { RunnerLock, type RunnerLockInfo } from "../../api/plugins/lock";

async function lockFile(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "codex-deck-plugins-lock-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, "home", "runner.lock");
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 5_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error("Timed out waiting.");
    await new Promise((done) => setTimeout(done, 5));
  }
}

function foreignInfo(overrides: Partial<RunnerLockInfo> = {}): string {
  const info: RunnerLockInfo = {
    pid: process.pid,
    bootId: "someone-else",
    hostname: hostname(),
    port: null,
    startedAt: Date.now(),
    ...overrides,
  };
  return JSON.stringify(info);
}

function ago(ms: number): Date {
  return new Date(Date.now() - ms);
}

test("runner lock acquires and releases", async (t) => {
  const file = await lockFile(t);
  const events: boolean[] = [];
  const lock = new RunnerLock({
    file,
    port: 12001,
    onChange: (holder) => events.push(holder),
  });

  assert.equal(lock.isHolder(), false);
  assert.equal(await lock.holder(), null);
  assert.equal(await lock.tryAcquire(), true);
  assert.equal(lock.isHolder(), true);
  // Acquiring a lock we already hold is a no-op.
  assert.equal(await lock.tryAcquire(), true);
  assert.deepEqual(events, [true]);

  const info = await lock.holder();
  assert.ok(info);
  assert.equal(info.pid, process.pid);
  assert.equal(info.hostname, hostname());
  assert.equal(info.port, 12001);
  assert.equal(typeof info.bootId, "string");
  assert.ok(Math.abs(info.startedAt - Date.now()) < 5_000);

  await lock.stop();
  assert.equal(lock.isHolder(), false);
  assert.deepEqual(events, [true, false]);
  assert.equal(await lock.holder(), null);
  assert.equal(await exists(file), false);
  // Stopping again changes nothing.
  await lock.stop();
  assert.deepEqual(events, [true, false]);
});

test("a second instance cannot acquire while the first holds", async (t) => {
  const file = await lockFile(t);
  const first = new RunnerLock({ file, bootId: "first" });
  const second = new RunnerLock({ file, bootId: "second" });

  assert.equal(await first.tryAcquire(), true);
  assert.equal(await second.tryAcquire(), false);
  assert.equal(second.isHolder(), false);
  assert.equal((await second.holder())?.bootId, "first");

  await first.stop();
  assert.equal(await second.tryAcquire(), true);
  assert.equal((await first.holder())?.bootId, "second");
  await second.stop();
});

test("runner lock takes over when the holder pid is dead", async (t) => {
  const file = await lockFile(t);
  const dead = new RunnerLock({ file, pid: 4242, bootId: "dead" });
  assert.equal(await dead.tryAcquire(), true);

  const next = new RunnerLock({
    file,
    bootId: "next",
    isAlive: (pid) => pid !== 4242,
  });
  assert.equal(await next.tryAcquire(), true);
  assert.equal((await next.holder())?.bootId, "next");

  // A dead-looking pid on another host is not ours to judge.
  const remoteFile = `${file}.remote`;
  const remote = new RunnerLock({
    file: remoteFile,
    pid: 4242,
    hostname: "elsewhere.example",
  });
  assert.equal(await remote.tryAcquire(), true);
  const local = new RunnerLock({ file: remoteFile, isAlive: () => false });
  assert.equal(await local.tryAcquire(), false);
});

test("runner lock takes over when the lock mtime is stale", async (t) => {
  const file = await lockFile(t);
  const first = new RunnerLock({ file, bootId: "first" });
  const second = new RunnerLock({ file, bootId: "second" });
  assert.equal(await first.tryAcquire(), true);
  assert.equal(await second.tryAcquire(), false);

  await utimes(file, ago(121_000), ago(121_000));
  assert.equal(await second.tryAcquire(), true);
  assert.equal((await second.holder())?.bootId, "second");

  // A clock far ahead sees the fresh lock as stale too.
  const third = new RunnerLock({
    file,
    bootId: "third",
    staleMs: 1_000,
    now: () => Date.now() + 5_000,
  });
  assert.equal(await third.tryAcquire(), true);
  assert.equal((await third.holder())?.bootId, "third");
});

test("runner lock takes over a corrupt file only after a grace period", async (t) => {
  const file = await lockFile(t);
  const lock = new RunnerLock({ file });
  assert.equal(await lock.tryAcquire(), true);
  await lock.stop();

  await writeFile(file, "not json");
  assert.equal(await lock.holder(), null);
  assert.equal(await lock.tryAcquire(), false);
  await utimes(file, ago(11_000), ago(11_000));
  assert.equal(await lock.tryAcquire(), true);
  await lock.stop();
});

test("heartbeat refreshes the lock and notices a replaced file", async (t) => {
  const file = await lockFile(t);
  const events: boolean[] = [];
  const lock = new RunnerLock({
    file,
    heartbeatMs: 20,
    retryMs: 20,
    onChange: (holder) => events.push(holder),
  });
  t.after(() => lock.stop());

  lock.start();
  await waitFor(() => events.length === 1);
  assert.deepEqual(events, [true]);

  await utimes(file, ago(60_000), ago(60_000));
  await waitFor(async () => (await stat(file)).mtimeMs > Date.now() - 5_000);
  assert.equal(lock.isHolder(), true);

  const other = foreignInfo();
  await writeFile(file, other);
  await waitFor(() => events.length === 2);
  assert.deepEqual(events, [true, false]);
  assert.equal(lock.isHolder(), false);

  // While someone else holds a fresh lock, retries do not take it back.
  await new Promise((done) => setTimeout(done, 80));
  await lock.stop();
  assert.deepEqual(events, [true, false]);
  assert.equal(await readFile(file, "utf8"), other);
});

test("stop() only removes a lock file that is still ours", async (t) => {
  const file = await lockFile(t);
  const events: boolean[] = [];
  const lock = new RunnerLock({ file, onChange: (h) => events.push(h) });
  assert.equal(await lock.tryAcquire(), true);

  const other = foreignInfo();
  await writeFile(file, other);
  await lock.stop();
  assert.deepEqual(events, [true, false]);
  assert.equal(await readFile(file, "utf8"), other);
});

test("start() keeps retrying until the lock frees up", async (t) => {
  const file = await lockFile(t);
  const holder = new RunnerLock({ file, bootId: "holder" });
  assert.equal(await holder.tryAcquire(), true);

  const events: boolean[] = [];
  const waiter = new RunnerLock({
    file,
    bootId: "waiter",
    retryMs: 20,
    heartbeatMs: 20,
    onChange: (h) => events.push(h),
  });
  t.after(() => waiter.stop());
  waiter.start();
  await new Promise((done) => setTimeout(done, 80));
  assert.equal(waiter.isHolder(), false);
  assert.deepEqual(events, []);

  await holder.stop();
  await waitFor(() => waiter.isHolder());
  assert.deepEqual(events, [true]);
  assert.equal((await waiter.holder())?.bootId, "waiter");

  await waiter.stop();
  assert.deepEqual(events, [true, false]);
  assert.equal(await exists(file), false);
});

test("racing instances yield exactly one holder", async (t) => {
  const file = await lockFile(t);

  for (let round = 0; round < 5; round += 1) {
    const locks = Array.from(
      { length: 8 },
      (_, index) => new RunnerLock({ file, bootId: `fresh-${round}-${index}` }),
    );
    const results = await Promise.all(locks.map((lock) => lock.tryAcquire()));
    assert.equal(results.filter(Boolean).length, 1, `round ${round}`);
    const winner = locks[results.indexOf(true)];
    assert.equal(
      (await winner.holder())?.bootId,
      `fresh-${round}-${results.indexOf(true)}`,
    );
    await winner.stop();
  }

  // Racing takeovers of a dead holder also produce exactly one holder.
  for (let round = 0; round < 5; round += 1) {
    await writeFile(file, foreignInfo({ pid: 4242, bootId: "dead" }));
    const locks = Array.from(
      { length: 8 },
      (_, index) =>
        new RunnerLock({
          file,
          bootId: `takeover-${round}-${index}`,
          isAlive: (pid) => pid !== 4242,
        }),
    );
    const results = await Promise.all(locks.map((lock) => lock.tryAcquire()));
    assert.equal(results.filter(Boolean).length, 1, `takeover round ${round}`);
    const index = results.indexOf(true);
    assert.equal(
      (await locks[index].holder())?.bootId,
      `takeover-${round}-${index}`,
    );
    await locks[index].stop();
  }
});
