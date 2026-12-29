import assert from "node:assert/strict";
import { fork, spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { renameReplacing } from "../../api/atomic-file";
import { PluginError } from "../../api/plugins/errors";
import { withDirectoryLock, writeFileAtomic } from "../../api/plugins/fs-lock";
import { createPluginSecrets } from "../../api/plugins/secrets";
import { createPluginStorage } from "../../api/plugins/storage";

const projectRoot = fileURLToPath(new URL("../..", import.meta.url));
const counterWorker = fileURLToPath(
  new URL("./fixtures/plugins-storage/counter-worker.ts", import.meta.url),
);
const posix = process.platform !== "win32";

async function tempDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "codex-deck-plugins-storage-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function rejectsWith(
  promise: Promise<unknown>,
  code: string,
  details?: unknown,
): Promise<PluginError> {
  let caught: unknown = null;
  await assert.rejects(promise, (error: unknown) => {
    caught = error;
    return true;
  });
  assert.ok(caught instanceof PluginError, String(caught));
  assert.equal(caught.code, code, caught.message);
  if (details !== undefined) assert.deepEqual(caught.details, details);
  return caught;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Storage                                                            */
/* ------------------------------------------------------------------ */

test("storage get/set round-trips values and increments revisions", async (t) => {
  const dir = join(await tempDir(t), "store");
  const storage = createPluginStorage(dir);

  assert.equal(await storage.get("config"), null);
  assert.deepEqual(await storage.list(), []);
  assert.equal(await exists(dir), false);

  assert.equal(await storage.set("config", { a: 1, nested: [true] }), 1);
  assert.deepEqual(await storage.get("config"), {
    value: { a: 1, nested: [true] },
    rev: 1,
  });
  assert.equal(await storage.set("config", [1, "two", null]), 2);
  assert.deepEqual(await storage.get("config"), {
    value: [1, "two", null],
    rev: 2,
  });

  const raw = JSON.parse(await readFile(join(dir, "config.json"), "utf8"));
  assert.equal(raw.rev, 2);
  assert.deepEqual(raw.value, [1, "two", null]);
  // The lock directory is gone once writes finish.
  assert.deepEqual(await readdir(dir), ["config.json"]);
  if (posix) {
    assert.equal((await stat(dir)).mode & 0o777, 0o700);
    assert.equal((await stat(join(dir, "config.json"))).mode & 0o777, 0o600);
  }
});

test("storage set with ifRev compares revisions", async (t) => {
  const storage = createPluginStorage(await tempDir(t));

  assert.equal(await storage.set("k", "a", { ifRev: null }), 1);
  await rejectsWith(storage.set("k", "b", { ifRev: null }), "conflict", {
    rev: 1,
  });
  assert.equal(await storage.set("k", "b", { ifRev: 1 }), 2);
  await rejectsWith(storage.set("k", "c", { ifRev: 1 }), "conflict", {
    rev: 2,
  });
  await rejectsWith(storage.set("other", "x", { ifRev: 3 }), "conflict", {
    rev: null,
  });
  await rejectsWith(storage.set("k", "x", { ifRev: -1 }), "invalid-input");
  await rejectsWith(storage.set("k", "x", { ifRev: 1.5 }), "invalid-input");

  assert.deepEqual(await storage.get("k"), { value: "b", rev: 2 });
  assert.equal(await storage.get("other"), null);
  // Unconditional writes always win.
  assert.equal(await storage.set("k", "d"), 3);
});

test("storage update creates, modifies and deletes", async (t) => {
  const storage = createPluginStorage(await tempDir(t));
  const seen: Array<number | undefined> = [];

  assert.deepEqual(
    await storage.update<number>("n", (current) => {
      seen.push(current);
      return 1;
    }),
    { value: 1, rev: 1 },
  );
  assert.deepEqual(
    await storage.update<number>("n", async (current) => {
      seen.push(current);
      return (current ?? 0) + 1;
    }),
    { value: 2, rev: 2 },
  );
  assert.deepEqual(seen, [undefined, 1]);

  assert.equal(await storage.update("n", () => undefined), null);
  assert.equal(await storage.get("n"), null);
  assert.equal(await storage.update("never", () => undefined), null);
  assert.deepEqual(await storage.list(), []);

  await assert.rejects(
    storage.update("n", () => {
      throw new Error("boom");
    }),
    /boom/,
  );
});

test("storage update retries when another writer wins", async (t) => {
  const dir = await tempDir(t);
  const storage = createPluginStorage(dir);
  // A second instance has its own in-process queue, like another process.
  const other = createPluginStorage(dir);

  await storage.set("n", 1);
  const inputs: Array<number | undefined> = [];
  const result = await storage.update<number>("n", async (current) => {
    inputs.push(current);
    if (inputs.length === 1) await other.set("n", 10);
    return (current ?? 0) + 1;
  });
  assert.deepEqual(inputs, [1, 10]);
  assert.deepEqual(result, { value: 11, rev: 3 });

  // A delete that loses the race also retries against the new value.
  const deleteInputs: Array<number | undefined> = [];
  assert.equal(
    await storage.update<number>("n", async (current) => {
      deleteInputs.push(current);
      if (deleteInputs.length === 1) await other.set("n", 20);
      return current === 20 ? undefined : current;
    }),
    null,
  );
  assert.deepEqual(deleteInputs, [11, 20]);
  assert.equal(await storage.get("n"), null);
});

test("storage update gives up after repeated conflicts", async (t) => {
  const dir = await tempDir(t);
  const storage = createPluginStorage(dir);
  const other = createPluginStorage(dir);
  let calls = 0;

  await rejectsWith(
    storage.update<number>("n", async (current) => {
      calls += 1;
      await other.set("n", calls);
      return (current ?? 0) + 100;
    }),
    "conflict",
  );
  assert.equal(calls, 20);
  assert.deepEqual(await storage.get("n"), { value: 20, rev: 20 });
});

test("storage serializes concurrent updates within a process", async (t) => {
  const dir = await tempDir(t);
  const first = createPluginStorage(dir);
  const second = createPluginStorage(dir);
  const increment = (current: number | undefined) => (current ?? 0) + 1;

  await Promise.all([
    ...Array.from({ length: 60 }, () => first.update("n", increment)),
    ...Array.from({ length: 30 }, () => second.update("n", increment)),
    ...Array.from({ length: 20 }, (_, index) =>
      first.set(`other/${index}`, index),
    ),
  ]);
  assert.deepEqual(await first.get("n"), { value: 90, rev: 90 });
  assert.equal((await first.list("other/")).length, 20);
});

test("storage list filters by prefix and decodes keys", async (t) => {
  const dir = await tempDir(t);
  const storage = createPluginStorage(dir);
  const keys = [
    "a/1",
    "a/2",
    "b c",
    "Ünïcode ✓",
    "Foo",
    "foo",
    "*star*",
    ".hidden",
    "x".repeat(200),
    "/".repeat(200),
    "日本語".repeat(60),
  ];
  for (const [index, key] of keys.entries()) {
    assert.equal(await storage.set(key, index), 1);
  }
  for (const [index, key] of keys.entries()) {
    assert.deepEqual(await storage.get(key), { value: index, rev: 1 });
  }

  // Files are named by an encoded key; case differences stay distinct.
  const files = await readdir(dir);
  assert.ok(files.includes("a%2F1.json"));
  assert.ok(files.includes("foo.json"));
  assert.ok(files.includes("%46oo.json"));
  assert.ok(files.every((name) => Buffer.byteLength(name) < 255));

  // Temp files, the lock directory and foreign files are ignored.
  await writeFile(join(dir, ".a%2F1.json.0123456789ab.tmp"), "{}");
  await writeFile(join(dir, "notes.txt"), "hi");
  await writeFile(join(dir, "%ZZ.json"), "{}");
  await writeFile(join(dir, "Bar.json"), '{"rev":1,"value":1}');
  await writeFile(join(dir, "#deadbeef.json"), "garbage");
  await mkdir(join(dir, ".lock"));

  assert.deepEqual(await storage.list(), [...keys].sort());
  assert.deepEqual(await storage.list("a/"), ["a/1", "a/2"]);
  assert.deepEqual(await storage.list("zzz"), []);
  await rejectsWith(storage.list(5 as never), "invalid-input");
});

test("storage rejects invalid keys", async (t) => {
  const storage = createPluginStorage(await tempDir(t));
  const invalid = [
    "",
    "x".repeat(201),
    "a\u0000b",
    "line\nbreak",
    "del\u007f",
    "c1\u0085",
    "\ud800",
    7 as unknown as string,
  ];
  for (const key of invalid) {
    await rejectsWith(storage.get(key), "invalid-input");
    await rejectsWith(storage.set(key, 1), "invalid-input");
    await rejectsWith(
      storage.update(key, () => 1),
      "invalid-input",
    );
    await rejectsWith(storage.delete(key), "invalid-input");
  }
  assert.equal(await storage.set("x".repeat(200), 1), 1);
});

test("storage enforces the value size limit and JSON values", async (t) => {
  const storage = createPluginStorage(await tempDir(t), { maxValueBytes: 16 });
  const circular: Record<string, unknown> = {};
  circular.self = circular;

  await rejectsWith(storage.set("k", "x".repeat(20)), "invalid-input");
  // Multi-byte characters count as bytes: 2 quotes + 8 * 2 bytes = 18.
  await rejectsWith(storage.set("k", "é".repeat(8)), "invalid-input");
  assert.equal(await storage.set("k", "small"), 1);
  await rejectsWith(
    storage.update("k", () => "x".repeat(40)),
    "invalid-input",
  );
  assert.deepEqual(await storage.get("k"), { value: "small", rev: 1 });

  for (const value of [undefined, () => 1, Symbol("s"), 1n, circular]) {
    await rejectsWith(storage.set("k", value as never), "invalid-input");
  }
  assert.deepEqual(await storage.get("k"), { value: "small", rev: 1 });
});

test("storage reports corrupt files", async (t) => {
  const dir = await tempDir(t);
  const storage = createPluginStorage(dir);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "broken.json"), "{not json");
  await writeFile(join(dir, "zero.json"), '{"rev":0,"value":1}');

  const error = await rejectsWith(storage.get("broken"), "internal");
  assert.match(error.message, /broken/);
  assert.deepEqual(error.details, { key: "broken" });
  await rejectsWith(storage.get("zero"), "internal");
  await rejectsWith(
    storage.update("broken", () => 1),
    "internal",
  );
  await rejectsWith(storage.set("broken", 1, { ifRev: 1 }), "internal");
  await rejectsWith(storage.delete("broken", { ifRev: 1 }), "internal");

  // Unconditional writes and deletes recover a corrupt key.
  assert.equal(await storage.delete("broken"), true);
  assert.equal(await storage.get("broken"), null);
  assert.equal(await storage.set("zero", "fixed"), 1);
  assert.deepEqual(await storage.get("zero"), { value: "fixed", rev: 1 });
});

test("storage delete honours ifRev", async (t) => {
  const dir = join(await tempDir(t), "store");
  const storage = createPluginStorage(dir);

  assert.equal(await storage.delete("k"), false);
  assert.equal(await exists(dir), false);
  assert.equal(await storage.set("k", 1), 1);
  await rejectsWith(storage.delete("k", { ifRev: 2 }), "conflict", { rev: 1 });
  assert.equal(await storage.delete("k", { ifRev: 1 }), true);
  assert.equal(await storage.get("k"), null);
  assert.equal(await storage.delete("k"), false);
  assert.equal(await storage.delete("k", { ifRev: 1 }), false);
  // Revisions restart once a key is gone.
  assert.equal(await storage.set("k", 2), 1);
});

test("storage update stays consistent across processes", async (t) => {
  const dir = await tempDir(t);
  const workers = 3;
  const perWorker = 50;

  const children: ChildProcess[] = Array.from({ length: workers }, () =>
    fork(counterWorker, [dir, String(perWorker)], {
      cwd: projectRoot,
      execArgv: ["--import", "tsx"],
      stdio: ["ignore", "inherit", "inherit", "ipc"],
    }),
  );
  t.after(() => {
    for (const child of children) child.kill();
  });

  const exits = children.map(
    (child) => once(child, "exit") as Promise<[number | null, string | null]>,
  );
  const nextMessage = (child: ChildProcess) =>
    new Promise<{ ready?: boolean; ok?: boolean; error?: string }>(
      (resolve, reject) => {
        child.once("message", resolve as (message: unknown) => void);
        child.once("exit", (code) =>
          setTimeout(
            () => reject(new Error(`worker exited (${code}) before replying`)),
            100,
          ),
        );
      },
    );

  await Promise.all(children.map(nextMessage));
  const results = children.map(nextMessage);
  for (const child of children) child.send("go");
  for (const result of await Promise.all(results)) {
    assert.equal(result.ok, true, result.error);
  }
  for (const [code] of await Promise.all(exits)) assert.equal(code, 0);

  const total = workers * perWorker;
  assert.deepEqual(await createPluginStorage(dir).get("counter"), {
    value: total,
    rev: total,
  });
});

/* ------------------------------------------------------------------ */
/* Secrets                                                            */
/* ------------------------------------------------------------------ */

test("secrets set, get, list and delete names", async (t) => {
  const file = join(await tempDir(t), "secrets", "plugin.json");
  const secrets = createPluginSecrets(file);

  assert.equal(await secrets.get("token"), undefined);
  assert.deepEqual(await secrets.names(), []);

  await secrets.set("token", "abc");
  await secrets.set("API_KEY.v-2", "x");
  await secrets.set("__proto__", "p");
  assert.equal(await secrets.get("token"), "abc");
  assert.equal(await secrets.get("__proto__"), "p");
  assert.equal(await secrets.get("constructor"), undefined);
  assert.deepEqual(await secrets.names(), [
    "API_KEY.v-2",
    "__proto__",
    "token",
  ]);
  assert.deepEqual(Object.entries(JSON.parse(await readFile(file, "utf8"))), [
    ["API_KEY.v-2", "x"],
    ["__proto__", "p"],
    ["token", "abc"],
  ]);
  if (posix) {
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.equal((await stat(dirname(file))).mode & 0o777, 0o700);
  }

  await secrets.set("token", "rotated");
  assert.equal(await secrets.get("token"), "rotated");
  await secrets.set("token", null);
  assert.equal(await secrets.get("token"), undefined);
  await secrets.set("missing", null);
  assert.deepEqual(await secrets.names(), ["API_KEY.v-2", "__proto__"]);
  // Only the secrets file remains next to it (no lock or temp files).
  assert.deepEqual(await readdir(dirname(file)), ["plugin.json"]);
  if (posix) assert.equal((await stat(file)).mode & 0o777, 0o600);
});

test("secrets validate names and values", async (t) => {
  const secrets = createPluginSecrets(join(await tempDir(t), "secrets.json"));
  for (const name of ["", "a/b", "a b", "x".repeat(101), "é", "a\n"]) {
    await rejectsWith(secrets.get(name), "invalid-input");
    await rejectsWith(secrets.set(name, "v"), "invalid-input");
  }
  await rejectsWith(secrets.set("ok", 5 as never), "invalid-input");
  await secrets.set("x".repeat(100), "v");
  assert.deepEqual(await secrets.names(), ["x".repeat(100)]);
});

test("secrets keep every concurrent write", async (t) => {
  const file = join(await tempDir(t), "secrets.json");
  const first = createPluginSecrets(file);
  const second = createPluginSecrets(file);

  await Promise.all(
    Array.from({ length: 20 }, (_, index) =>
      (index % 2 ? first : second).set(`name-${index}`, String(index)),
    ),
  );
  const names = await first.names();
  assert.equal(names.length, 20);
  assert.equal(await second.get("name-7"), "7");
});

test("secrets report a corrupt file", async (t) => {
  const file = join(await tempDir(t), "secrets.json");
  await writeFile(file, '{"a": 1}');
  const secrets = createPluginSecrets(file);
  await rejectsWith(secrets.get("a"), "internal");
  await rejectsWith(secrets.set("a", "b"), "internal");
});

/* ------------------------------------------------------------------ */
/* Filesystem primitives                                              */
/* ------------------------------------------------------------------ */

test("withDirectoryLock runs one holder at a time and cleans up", async (t) => {
  const lockDir = join(await tempDir(t), "nested", "work.lock");
  let active = 0;
  let maxActive = 0;
  const order: number[] = [];

  const results = await Promise.all(
    Array.from({ length: 10 }, (_, index) =>
      withDirectoryLock(lockDir, async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((done) => setTimeout(done, 2));
        order.push(index);
        active -= 1;
        return index;
      }),
    ),
  );
  assert.deepEqual(results, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(maxActive, 1);
  assert.equal(order.length, 10);
  assert.equal(await exists(lockDir), false);

  await assert.rejects(
    withDirectoryLock(lockDir, async () => {
      throw new Error("work failed");
    }),
    /work failed/,
  );
  assert.equal(await exists(lockDir), false);
});

test("withDirectoryLock breaks stale and dead-owner locks", async (t) => {
  const dir = await tempDir(t);

  const oldLock = join(dir, "old.lock");
  await mkdir(oldLock);
  const owner = join(oldLock, "owner");
  await writeFile(owner, JSON.stringify({ pid: process.pid, at: 0 }));
  const past = new Date(Date.now() - 60_000);
  await utimes(owner, past, past);
  const started = Date.now();
  assert.equal(await withDirectoryLock(oldLock, async () => "old"), "old");
  assert.ok(Date.now() - started < 2_000);

  const deadPid = spawnSync(process.execPath, ["-e", ""]).pid;
  assert.ok(typeof deadPid === "number" && deadPid > 0);
  const deadLock = join(dir, "dead.lock");
  await mkdir(deadLock);
  await writeFile(
    join(deadLock, "owner"),
    JSON.stringify({ pid: deadPid, at: Date.now(), hostname: hostname() }),
  );
  assert.equal(await withDirectoryLock(deadLock, async () => "dead"), "dead");

  const emptyLock = join(dir, "empty.lock");
  await mkdir(emptyLock);
  await utimes(emptyLock, past, past);
  assert.equal(
    await withDirectoryLock(emptyLock, async () => "empty"),
    "empty",
  );

  assert.deepEqual(await readdir(dir), []);
});

test("withDirectoryLock times out while a live owner holds the lock", async (t) => {
  const lockDir = join(await tempDir(t), "held.lock");
  await mkdir(lockDir);
  const owner = JSON.stringify({
    pid: process.pid,
    at: Date.now(),
    hostname: hostname(),
    token: "someone-else",
  });
  await writeFile(join(lockDir, "owner"), owner);

  let ran = false;
  await rejectsWith(
    withDirectoryLock(
      lockDir,
      async () => {
        ran = true;
      },
      { timeoutMs: 150, retryMs: 10 },
    ),
    "timeout",
  );
  assert.equal(ran, false);
  // Someone else's lock is left alone.
  assert.equal(await readFile(join(lockDir, "owner"), "utf8"), owner);
});

test("writeFileAtomic replaces files without leaving temp files", async (t) => {
  const dir = await tempDir(t);
  const file = join(dir, "data.json");
  await writeFileAtomic(file, "first");
  await writeFileAtomic(file, "second", 0o600);
  assert.equal(await readFile(file, "utf8"), "second");
  if (posix) assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.deepEqual(await readdir(dir), ["data.json"]);
  await assert.rejects(writeFileAtomic(join(dir, "missing", "x"), "x"));
  assert.deepEqual(await readdir(dir), ["data.json"]);
});

test("an atomic replacement can be cancelled when its destination changes", async (t) => {
  const dir = await tempDir(t);
  const file = join(dir, "data.json");
  const draft = join(dir, "draft");
  await writeFile(file, "original");
  await writeFile(draft, "replacement");
  let checks = 0;
  // Windows rejects the first rename against a read-only file. A competing
  // editor updates it before the retry, which must repeat the comparison.
  if (!posix) await chmod(file, 0o444);
  const result = await renameReplacing(draft, file, async () => {
    checks++;
    if (posix || checks === 2) {
      if (!posix) await chmod(file, 0o600);
      await writeFile(file, "changed");
    }
    return (await readFile(file, "utf8")) === "original";
  });
  assert.equal(result, false);
  assert.equal(checks, posix ? 1 : 2);
  assert.equal(await readFile(file, "utf8"), "changed");
  assert.equal(await readFile(draft, "utf8"), "replacement");
});
