import assert from "node:assert/strict";
import {
  appendFile,
  mkdir,
  mkdtemp,
  rename,
  rm,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { zstdCompressSync } from "node:zlib";
import type {
  CoreDeps,
  SessionItemsPage,
  SessionsService,
} from "../../api/plugins/core/types";
import { PluginError } from "../../api/plugins/errors";
import { createTestHarness, type TestHarness } from "../../api/plugins/testing";
import { coreBuiltin } from "../../builtin-plugins/core/server";

const THREAD = "019e0000-0000-7000-8000-000000000001";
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

interface World {
  home: string;
  harness: TestHarness;
  sessions: SessionsService;
  rollout: string;
}

async function world(
  t: test.TestContext,
  overrides: (home: string) => Partial<CoreDeps> = () => ({}),
): Promise<World> {
  const home = await mkdtemp(join(tmpdir(), "plugins-core-items-"));
  const day = join(home, "sessions", "2026", "11", "28");
  await mkdir(day, { recursive: true });
  const builtin = coreBuiltin(deps(overrides(home)));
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
    rollout: join(day, `rollout-2026-11-28T10-00-00-${THREAD}.jsonl`),
  };
}

const line = (record: object) => `${JSON.stringify(record)}\n`;

function fixture(): object[] {
  return [
    {
      timestamp: "2026-11-28T10:00:00.000Z",
      type: "session_meta",
      payload: {
        id: THREAD,
        cwd: "/work",
        source: { subagent: { thread_spawn: { parent_thread_id: "root" } } },
      },
    },
    {
      timestamp: "2026-11-28T10:00:01.000Z",
      type: "turn_context",
      payload: { turn_id: "turn-1", model: "gpt-test" },
    },
    {
      timestamp: "2026-11-28T10:00:02.000Z",
      type: "response_item",
      payload: {
        type: "function_call",
        name: "exec_command",
        call_id: "call-1",
        arguments: '{"cmd":"ls"}',
      },
    },
    {
      timestamp: "2026-11-28T10:00:03.000Z",
      type: "response_item",
      payload: {
        type: "custom_tool_call",
        name: "apply_patch",
        call_id: "call-2",
        input: "*** Begin Patch\n*** Update File: a.ts\n*** End Patch",
      },
    },
    {
      timestamp: "2026-11-28T10:00:04.000Z",
      type: "event_msg",
      payload: {
        type: "token_count",
        info: { last_token_usage: { input_tokens: 10, output_tokens: 2 } },
      },
    },
    {
      timestamp: "2026-11-28T10:00:05.000Z",
      type: "event_msg",
      payload: { type: "task_complete", turn_id: "turn-1" },
    },
  ];
}

/** Read every page from `cursor` until done. */
async function drain(
  sessions: SessionsService,
  options: { cursor?: string | null; types?: string[]; maxBytes?: number },
): Promise<{ pages: SessionItemsPage[]; records: unknown[]; cursor: string }> {
  const pages: SessionItemsPage[] = [];
  let cursor = options.cursor ?? null;
  for (let guard = 0; guard < 1000; guard++) {
    const page = await sessions.items(THREAD, { ...options, cursor });
    pages.push(page);
    cursor = page.cursor;
    if (page.done) break;
  }
  return {
    pages,
    records: pages.flatMap((page) => page.items.map((item) => item.record)),
    cursor: cursor!,
  };
}

async function rejectsWith(promise: Promise<unknown>, code: string) {
  await assert.rejects(promise, (error: unknown) => {
    assert.equal((error as { code?: string }).code, code);
    return true;
  });
}

test("items pages through the rollout losslessly with byte offsets", async (t) => {
  const w = await world(t);
  const records = fixture();
  const text = records.map(line).join("");
  await writeFile(w.rollout, text);

  const all = await w.sessions.items(THREAD);
  assert.equal(all.done, true);
  assert.equal(all.reset, false);
  assert.deepEqual(
    all.items.map((item) => item.record),
    records,
  );
  // Offsets point at each record's line.
  for (const item of all.items)
    assert.deepEqual(
      JSON.parse(text.slice(item.offset).split("\n")[0]),
      item.record,
    );

  const paged = await drain(w.sessions, { maxBytes: 200 });
  assert.ok(paged.pages.length > 2);
  assert.deepEqual(paged.records, records);
  assert.equal(
    paged.pages.slice(0, -1).every((page) => !page.done),
    true,
  );

  // Nothing new: an empty, done page with a stable cursor.
  const idle = await w.sessions.items(THREAD, { cursor: all.cursor });
  assert.deepEqual(idle.items, []);
  assert.equal(idle.done, true);
  assert.equal(idle.cursor, all.cursor);

  // Appended records arrive from the cursor.
  const next = {
    type: "event_msg",
    payload: { type: "task_started", turn_id: "turn-2" },
  };
  await appendFile(w.rollout, line(next));
  const tail = await w.sessions.items(THREAD, { cursor: all.cursor });
  assert.deepEqual(
    tail.items.map((item) => item),
    [{ offset: text.length, record: next }],
  );
});

test("items filters on record.type or payload.type", async (t) => {
  const w = await world(t);
  await writeFile(w.rollout, fixture().map(line).join(""));
  const page = await w.sessions.items(THREAD, {
    types: [
      "session_meta",
      "turn_context",
      "function_call",
      "custom_tool_call",
    ],
  });
  assert.deepEqual(
    page.items.map((item) => {
      const record = item.record as {
        type: string;
        payload: { type?: string };
      };
      return [record.type, record.payload.type ?? null];
    }),
    [
      ["session_meta", null],
      ["turn_context", null],
      ["response_item", "function_call"],
      ["response_item", "custom_tool_call"],
    ],
  );
  // The filter does not change where the cursor lands.
  assert.equal(page.done, true);
  const all = await w.sessions.items(THREAD);
  assert.equal(page.cursor, all.cursor);

  await rejectsWith(
    w.sessions.items(THREAD, { types: "function_call" as never }),
    "invalid-input",
  );
  await rejectsWith(
    w.sessions.items(THREAD, { types: Array(65).fill("x") }),
    "invalid-input",
  );
});

test("a partial last line is not consumed until it is complete", async (t) => {
  const w = await world(t);
  const records = fixture();
  const head = records.slice(0, 2).map(line).join("");
  const last = line(records[2]);
  await writeFile(w.rollout, head + last.slice(0, 20));

  const first = await w.sessions.items(THREAD);
  assert.equal(first.items.length, 2);
  assert.equal(first.done, true);

  await appendFile(w.rollout, last.slice(20, -1));
  // Complete JSON without the newline yet counts as a finished record.
  const second = await w.sessions.items(THREAD, { cursor: first.cursor });
  assert.deepEqual(
    second.items.map((item) => item.record),
    [records[2]],
  );
  assert.equal(second.items[0].offset, head.length);

  await appendFile(w.rollout, "\n" + line(records[3]));
  const third = await w.sessions.items(THREAD, { cursor: second.cursor });
  assert.deepEqual(
    third.items.map((item) => item.record),
    [records[3]],
  );

  // Unparsable complete lines are skipped, never returned.
  await appendFile(w.rollout, "{not json}\n" + line(records[4]));
  const fourth = await w.sessions.items(THREAD, { cursor: third.cursor });
  assert.deepEqual(
    fourth.items.map((item) => item.record),
    [records[4]],
  );
});

test("a replaced, truncated or rewritten rollout resets the cursor", async (t) => {
  const w = await world(t);
  const records = fixture();
  await writeFile(w.rollout, records.map(line).join(""));
  const { cursor } = await w.sessions.items(THREAD);

  // Replaced by another file (new inode).
  const replacement = [records[0], records[5]];
  await writeFile(`${w.rollout}.tmp`, replacement.map(line).join(""));
  await rename(`${w.rollout}.tmp`, w.rollout);
  const replaced = await w.sessions.items(THREAD, { cursor });
  assert.equal(replaced.reset, true);
  assert.deepEqual(
    replaced.items.map((item) => item.record),
    replacement,
  );

  // Truncated below the cursor.
  await truncate(w.rollout, line(records[0]).length);
  const truncated = await w.sessions.items(THREAD, {
    cursor: replaced.cursor,
  });
  assert.equal(truncated.reset, true);
  assert.deepEqual(
    truncated.items.map((item) => item.record),
    [records[0]],
  );

  // Rewritten in place (same inode): an earlier edit that shifts the bytes,
  // and a same-length edit right before the cursor.
  const original = records.slice(0, 3).map(line).join("");
  await writeFile(w.rollout, original);
  const before = await w.sessions.items(THREAD);
  for (const edited of [
    original.replace('"model":"gpt-test"', '"model":"gpt-test-longer"'),
    original.replace("call-1", "call-9"),
  ]) {
    assert.notEqual(edited, original);
    await writeFile(w.rollout, edited);
    const rewritten = await w.sessions.items(THREAD, {
      cursor: before.cursor,
    });
    assert.equal(rewritten.reset, true);
    assert.equal(rewritten.items.length, 3);
  }

  // A cursor of another thread's file is a reset too, garbage is an error.
  await rejectsWith(
    w.sessions.items(THREAD, { cursor: "not-a-cursor" }),
    "invalid-input",
  );
});

test("maxBytes defaults to 1 MiB, caps at 8 MiB and never splits a record", async (t) => {
  const w = await world(t);
  const filler = "x".repeat(100 * 1024);
  const records = Array.from({ length: 100 }, (_, index) => ({
    type: "response_item",
    payload: { type: "message", index, text: filler },
  }));
  await writeFile(w.rollout, records.map(line).join(""));
  const size = records.map(line).join("").length;
  assert.ok(size > 9 * 1024 * 1024);

  const scanned = (page: SessionItemsPage) => {
    const last = page.items.at(-1)!;
    return last.offset + line(last.record as object).length;
  };
  const byDefault = await w.sessions.items(THREAD);
  assert.equal(byDefault.done, false);
  assert.ok(scanned(byDefault) <= 1024 * 1024);
  assert.ok(byDefault.items.length >= 9);

  const capped = await w.sessions.items(THREAD, { maxBytes: 64 * 1024 * 1024 });
  assert.equal(capped.done, false);
  assert.ok(scanned(capped) <= 8 * 1024 * 1024);
  assert.ok(capped.items.length >= 80);

  // A record longer than maxBytes is returned whole, one per page.
  const tiny = await w.sessions.items(THREAD, { maxBytes: 1024 });
  assert.deepEqual(
    tiny.items.map((item) => item.record),
    [records[0]],
  );
  const again = await w.sessions.items(THREAD, {
    cursor: tiny.cursor,
    maxBytes: 1024,
  });
  assert.deepEqual(
    again.items.map((item) => item.record),
    [records[1]],
  );

  for (const maxBytes of [0, -1, 1.5, "1" as never])
    await rejectsWith(w.sessions.items(THREAD, { maxBytes }), "invalid-input");
});

test("items never exposes rollout paths, also to browsers", async (t) => {
  const w = await world(t);
  await writeFile(w.rollout, fixture().map(line).join(""));
  const page = await w.sessions.items(THREAD);
  const serialized = JSON.stringify(page);
  assert.equal(serialized.includes(w.home), false);
  assert.equal(serialized.includes("rollout-2026"), false);
  assert.equal(
    Buffer.from(page.cursor, "base64url").toString("utf8").includes("/"),
    false,
  );

  const browser = (await w.harness.callExposed("sessions", "items", {
    threadId: THREAD,
    types: ["task_complete"],
  })) as SessionItemsPage;
  assert.equal(browser.items.length, 1);
  assert.equal(JSON.stringify(browser).includes(w.home), false);

  await assert.rejects(w.sessions.items("missing-thread"), (error: unknown) => {
    assert.equal((error as PluginError).code, "not-found");
    assert.equal((error as Error).message.includes(w.home), false);
    return true;
  });
});

test("items reads archived and compressed rollouts and confines indexed paths", async (t) => {
  const outside = await mkdtemp(join(tmpdir(), "plugins-core-items-outside-"));
  t.after(() => rm(outside, { recursive: true, force: true }));
  const foreign = join(outside, `rollout-2026-11-28T10-00-00-${THREAD}.jsonl`);
  const w = await world(t, () => ({
    // The server index may only point inside the home's session directories.
    rolloutPath: async (threadId) => (threadId === THREAD ? foreign : null),
  }));
  const records = fixture();
  await writeFile(foreign, records.map(line).join(""));
  const archived = join(w.home, "archived_sessions");
  await mkdir(archived, { recursive: true });
  const compressed = join(
    archived,
    `rollout-2026-11-28T10-00-00-${THREAD}.jsonl.zst`,
  );
  await writeFile(
    compressed,
    zstdCompressSync(Buffer.from(records.map(line).join(""))),
  );

  const page = await w.sessions.items(THREAD, { maxBytes: 300 });
  assert.equal(page.reset, false);
  assert.deepEqual(page.items[0].record, records[0]);
  const rest = await drain(w.sessions, { cursor: page.cursor });
  assert.deepEqual(
    [...page.items.map((item) => item.record), ...rest.records],
    records,
  );
});

test("items follows the state DB's rollout pointer; cursors are per thread", async (t) => {
  const sqlite = await import("node:sqlite").catch(() => null);
  if (!sqlite) return t.skip("node:sqlite is unavailable");
  const w = await world(t);
  const records = fixture();
  await writeFile(w.rollout, records.map(line).join(""));
  // A reverted thread: its rollout file carries a different UUID.
  const other = "019e0000-0000-7000-8000-0000000000aa";
  const archived = join(w.home, "archived_sessions");
  await mkdir(archived, { recursive: true });
  const reverted = join(
    archived,
    "rollout-2026-11-28T11-00-00-019e0000-0000-7000-8000-0000000000ff.jsonl",
  );
  await writeFile(reverted, line(records[0]));
  const db = new sqlite.DatabaseSync(join(w.home, "state_5.sqlite"));
  db.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT)");
  db.prepare("INSERT INTO threads VALUES (?, ?)").run(other, reverted);
  db.close();

  const page = await w.sessions.items(other);
  assert.deepEqual(
    page.items.map((item) => item.record),
    [records[0]],
  );
  // Another thread's cursor restarts this thread's read.
  const mine = await w.sessions.items(THREAD, { cursor: page.cursor });
  assert.equal(mine.reset, true);
  assert.equal(mine.items.length, records.length);
});
