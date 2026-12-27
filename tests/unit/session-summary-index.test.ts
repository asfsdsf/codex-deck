import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { hasSqlite, sqliteFixture } from "./sqlite-fixture";
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, toNamespacedPath } from "node:path";
import { readSessionSummaryIndex } from "../../api/session-summary-index";
import {
  readRolloutPrefix,
  readRolloutText,
  statRolloutSource,
} from "../../api/rollout-files";
import {
  getConversationMessageWindow,
  getSessionSearchFileEntries,
  getSessions,
  initStorage,
  loadStorage,
  syncSessionFileIndex,
} from "../../api/storage";
import {
  createTempCodexDir,
  responseItemMessageLine,
  sessionMetaLine,
  zstdFrame,
} from "./test-utils";

const id = (i: number) =>
  `aaaaaaaa-aaaa-aaaa-aaaa-${String(i).padStart(12, "0")}`;
const sqlString = (value: string) => "'" + value.replace(/'/g, "''") + "'";

test(
  "reverted threads select SQLite's current rollout rather than an old immutable file",
  { skip: !hasSqlite },
  async () => {
    const { rootDir, sessionsDir, cleanup } =
      await createTempCodexDir("revert-current");
    const thread = id(10);
    const currentPath = join(sessionsDir, `000-${id(11)}.jsonl`);
    const oldPath = join(sessionsDir, `zzz-${thread}.jsonl`);
    const db = join(rootDir, "state_5.sqlite");
    try {
      for (const [path, text] of [
        [currentPath, "Selected reverted history"],
        [oldPath, "Obsolete old history"],
      ]) {
        await writeFile(
          path,
          sessionMetaLine(thread, "/repo", Date.now()) +
            "\n" +
            responseItemMessageLine("user", text) +
            "\n",
        );
      }
      sqliteFixture(
        db,
        `CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT); INSERT INTO threads VALUES (${sqlString(thread)}, ${sqlString(currentPath)}, '/repo');`,
      );
      initStorage(rootDir);
      await loadStorage();
      const assertSelected = async () => {
        const messages = JSON.stringify(
          (await getConversationMessageWindow(thread)).messages,
        );
        assert.match(messages, /Selected reverted history/);
        assert.doesNotMatch(messages, /Obsolete old history/);
        assert.deepEqual(
          (await getSessions()).map((s) => s.id),
          [thread],
        );
      };
      await assertSelected();
      // Compression of an older immutable source must not switch the active thread.
      await syncSessionFileIndex(thread, oldPath);
      await assertSelected();
      sqliteFixture(
        db,
        `ALTER TABLE threads ADD COLUMN history_mode TEXT; UPDATE threads SET history_mode = 'paginated', rollout_path = ${sqlString(join(sessionsDir, "missing.jsonl"))};`,
      );
      await loadStorage();
      assert.deepEqual(
        (await getConversationMessageWindow(thread)).messages,
        [],
      );
      // Native archive moves the current file; older immutable files may remain.
      sqliteFixture(
        db,
        `ALTER TABLE threads ADD COLUMN archived INTEGER; UPDATE threads SET archived = 1, rollout_path = ${sqlString(join(rootDir, "archived_sessions", "current.jsonl"))};`,
      );
      await loadStorage();
      assert.deepEqual(await getSessions(), []);
    } finally {
      await cleanup();
    }
  },
);

test(
  "a Codex home reached through a symlink still matches the state DB's rollout paths",
  { skip: !hasSqlite },
  async () => {
    const { rootDir, sessionsDir, cleanup } =
      await createTempCodexDir("symlinked-home");
    const linkParent = await mkdtemp(join(tmpdir(), "symlinked-home-link-"));
    const linkedHome = join(linkParent, "codex-home");
    const realHome = await realpath(rootDir);
    const db = join(rootDir, "state_5.sqlite");
    const thread = id(20);
    const archived = id(21);
    const rolloutName = (sessionId: string) =>
      join(
        "2026",
        "11",
        "28",
        `rollout-2026-11-28T00-00-00-${sessionId}.jsonl`,
      );
    const rollout = (home: string, sessionId: string) =>
      join(home, "sessions", rolloutName(sessionId));
    try {
      await symlink(realHome, linkedHome, "junction");
      await mkdir(join(sessionsDir, "2026", "11", "28"), { recursive: true });
      for (const [sessionId, text] of [
        [thread, "Prompt through a symlinked home"],
        [archived, "Archived through a symlinked home"],
      ]) {
        await writeFile(
          join(sessionsDir, rolloutName(sessionId)),
          sessionMetaLine(sessionId, "/repo", Date.now()) +
            "\n" +
            responseItemMessageLine("user", text) +
            "\n",
        );
      }

      // Codex canonicalizes CODEX_HOME, so its state DB can name rollouts by
      // the resolved path while codex-deck scans through the link, or the
      // other way round when codex-deck is given the resolved path.
      for (const [deckHome, dbHome] of [
        [linkedHome, realHome],
        [realHome, linkedHome],
      ]) {
        const label = `codex-deck ${deckHome}, state DB ${dbHome}`;
        const dbRollout = (sessionId: string) => {
          const path = rollout(dbHome, sessionId);
          // Codex can report the extended Windows path with different casing.
          return process.platform === "win32"
            ? toNamespacedPath(path).toUpperCase()
            : path;
        };
        await rm(db, { force: true });
        sqliteFixture(
          db,
          [
            "CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, archived INTEGER, archived_at INTEGER, history_mode TEXT);",
            `INSERT INTO threads VALUES (${sqlString(thread)}, ${sqlString(dbRollout(thread))}, '/repo', 0, NULL, 'paginated');`,
            `INSERT INTO threads VALUES (${sqlString(archived)}, ${sqlString(dbRollout(archived))}, '/repo', 1, 1700000000, 'paginated');`,
          ].join("\n"),
        );
        initStorage(deckHome);
        await loadStorage();
        const assertIndexed = async () => {
          assert.match(
            JSON.stringify(
              (await getConversationMessageWindow(thread)).messages,
            ),
            /Prompt through a symlinked home/,
            label,
          );
          // The archive flag only lives in the DB, so it must survive the alias too.
          assert.deepEqual(
            (await getSessions()).map((s) => s.id),
            [thread],
            label,
          );
          assert.equal(
            getSessionSearchFileEntries().find(
              (entry) => entry.sessionId === thread,
            )?.filePath,
            rollout(deckHome, thread),
            label,
          );
        };
        await assertIndexed();
        // A change event naming the same file through the other alias is not a
        // different (reverted or ancestor) rollout of the thread.
        for (const home of [deckHome, dbHome]) {
          assert.equal(
            await syncSessionFileIndex(thread, rollout(home, thread)),
            "updated",
            label,
          );
          await assertIndexed();
        }
      }
    } finally {
      await rm(linkParent, { recursive: true, force: true });
      await cleanup();
    }
  },
);

test("compressed discovery and fallback summaries never hydrate transcript bodies", async () => {
  const { rootDir, sessionsDir, cleanup } =
    await createTempCodexDir("bounded-summary");
  try {
    for (let i = 0; i < 40; i++) {
      const head =
        sessionMetaLine(id(i), "/repo", 1700000000000) +
        "\n" +
        responseItemMessageLine("user", `Prompt ${i}`) +
        "\n";
      const padding = " ".repeat(131000 - Buffer.byteLength(head));
      await writeFile(
        join(sessionsDir, id(i) + ".jsonl.zst"),
        Buffer.concat([
          zstdFrame(head + padding),
          zstdFrame(" ".repeat(131000)),
          zstdFrame(" ".repeat(131000)),
          Buffer.from("invalid unread transcript tail"),
        ]),
      );
    }
    initStorage(rootDir);
    await loadStorage();
    const [first, second] = await Promise.all([getSessions(), getSessions()]);
    assert.equal(first.length, 40);
    assert.deepEqual(first, second);
    assert.ok(
      first.every(
        (s) => s.project === "/repo" && s.display.startsWith("Prompt "),
      ),
    );
    const path = join(sessionsDir, id(0) + ".jsonl.zst");
    assert.equal((await readRolloutPrefix(path, 64)).length, 64);
    assert.ok((await statRolloutSource(path)).size > 256 * 1024);
    // A full reader would reach this invalid tail; listing must never do that.
    await assert.rejects(readRolloutText(path));
  } finally {
    await cleanup();
  }
});

test("discovery reuses compressed metadata until its source changes", async (t) => {
  const { rootDir, sessionsDir, cleanup } = await createTempCodexDir(
    "cached-rollout-metadata",
  );
  const path = join(sessionsDir, id(0) + ".jsonl.zst");
  let restore = () => {};
  try {
    await writeFile(
      path,
      zstdFrame(sessionMetaLine(id(0), "/repo/original", 1700000000000)),
    );
    initStorage(rootDir);
    await loadStorage();

    const reads = t.mock.method(fs, "createReadStream");
    syncBuiltinESMExports();
    restore = () => {
      reads.mock.restore();
      syncBuiltinESMExports();
    };
    await loadStorage();
    assert.equal(reads.mock.calls.length, 0);

    await writeFile(
      path,
      zstdFrame(sessionMetaLine(id(0), "/repo/updated-project", 1700000000000)),
    );
    await loadStorage();
    assert.equal(reads.mock.calls.length, 1);
    assert.equal((await getSessions())[0].project, "/repo/updated-project");
  } finally {
    restore();
    await cleanup();
  }
});

test(
  "session lists use indexed summaries across compressed cache eviction and plain transitions",
  { skip: !hasSqlite },
  async () => {
    const { rootDir, sessionsDir, cleanup } =
      await createTempCodexDir("indexed-summary");
    const db = join(rootDir, "state_5.sqlite");
    try {
      const statements = [
        "CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, created_at INTEGER, recency_at_ms INTEGER, first_user_message TEXT, archived INTEGER);",
      ];
      for (let i = 0; i < 40; i++) {
        const path = join(sessionsDir, id(i) + ".jsonl");
        await writeFile(
          path + ".zst",
          "not a transcript: listing uses the native summary index",
        );
        statements.push(
          `INSERT INTO threads VALUES (${sqlString(id(i))}, ${sqlString(path)}, '/indexed-repo', 1700000000, ${1700000000000 + i}, 'Indexed prompt ${i}', 0);`,
        );
      }
      statements.push(
        `INSERT INTO threads VALUES ('missing-rollout', '/missing/rollout.jsonl', '/not-listed', 1700000000, 1700000000000, 'Stale missing rollout', 0);`,
      );
      sqliteFixture(db, statements.join("\n"));
      initStorage(rootDir);
      await loadStorage();
      const sessions = await getSessions();
      assert.equal(sessions.length, 40);
      assert.equal(sessions[0].id, id(39));
      assert.equal(sessions[0].lastUserMessageAt, 1700000000039);
      assert.ok(
        sessions.every(
          (s) =>
            s.display.startsWith("Indexed prompt ") &&
            s.project === "/indexed-repo",
        ),
      );
      await assert.rejects(getConversationMessageWindow(id(0)));
      // A writable plain sibling must take precedence over immutable indexed history.
      await writeFile(
        join(sessionsDir, id(0) + ".jsonl"),
        sessionMetaLine(id(0), "/indexed-repo", 1700000000000) +
          "\n" +
          responseItemMessageLine(
            "user",
            "Fresh plain prompt",
            "2027-01-01T00:00:00Z",
          ) +
          "\n",
      );
      await loadStorage();
      const updated = await getSessions();
      assert.equal(updated[0].id, id(0));
      assert.equal(updated[0].display, "Fresh plain prompt");
    } finally {
      await cleanup();
    }
  },
);

test(
  "optional summary indexes tolerate old schemas, missing sqlite and corrupt databases",
  { skip: !hasSqlite },
  async () => {
    const { rootDir, cleanup } = await createTempCodexDir(
      "summary-compatibility",
    );
    const db = join(rootDir, "state.sqlite");
    try {
      sqliteFixture(
        db,
        "CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, created_at INTEGER, updated_at INTEGER, title TEXT); INSERT INTO threads VALUES ('old','/old.jsonl','/repo',1700000000,1700000001,'Old prompt');",
      );
      const summaries = await readSessionSummaryIndex(db);
      assert.equal(summaries.get("/old.jsonl")?.recencyAt, 1700000001000);
      assert.equal(summaries.get("/old.jsonl")?.display, "Old prompt");
      const original = process.env.PATH;
      try {
        process.env.PATH = rootDir;
        // Windows uses Node SQLite even when PATH contains no sqlite3.exe.
        assert.equal(
          (await readSessionSummaryIndex(db)).size,
          process.platform === "win32" ? 1 : 0,
        );
      } finally {
        process.env.PATH = original;
      }
      const corrupt = join(rootDir, "corrupt.sqlite");
      await writeFile(corrupt, "not a database");
      assert.equal((await readSessionSummaryIndex(corrupt)).size, 0);
    } finally {
      await cleanup();
    }
  },
);
