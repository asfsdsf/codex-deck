import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { mock } from "node:test";
import type { ConversationMessage } from "../../api/storage";
import { bridgeMessages } from "../../api/plugins/core/bridge-messages";
import type {
  BridgeMessage,
  BridgeMessageKind,
  CoreDeps,
  SessionItemsPage,
} from "../../api/plugins/core/types";
import { PluginError } from "../../api/plugins/errors";
import { createTestHarness } from "../../api/plugins/testing";
import { coreBuiltin } from "../../builtin-plugins/core/server";
import {
  applyHunks,
  displayPathOf,
  parseApplyPatch,
  TurnChangesIndex,
} from "../../builtin-plugins/turn-changes/extract";
import {
  bridgeRecords,
  fileChangeOf,
  turnChangesServer,
} from "../../builtin-plugins/turn-changes/server";
import { createTurnChangesStore } from "../../builtin-plugins/turn-changes/store";
import type {
  TurnChangesDiff,
  TurnChangesSummary,
} from "../../builtin-plugins/turn-changes/types";
import { parseUnifiedDiff } from "../../builtin-plugins/git/diff-parse";
import { getTurnEndAnchors } from "../../web/turn-end-anchors";

const THREAD = "019e0000-0000-7000-8000-0000000000aa";
const PLUGIN_ID = "codex-deck.turn-changes";

const at = (second: number) =>
  `2026-11-28T10:00:${String(second).padStart(2, "0")}.000Z`;

const meta = (cwd = "/work") => ({
  timestamp: at(0),
  type: "session_meta",
  payload: { id: THREAD, cwd },
});
const started = (turnId: string, second = 1) => ({
  timestamp: at(second),
  type: "event_msg",
  payload: { type: "task_started", turn_id: turnId },
});
const prompt = (text: string, second = 1) => ({
  timestamp: at(second),
  type: "event_msg",
  payload: { type: "user_message", message: text },
});
const completed = (turnId: string, second = 9) => ({
  timestamp: at(second),
  type: "event_msg",
  payload: { type: "task_complete", turn_id: turnId },
});
const fileChange = (
  turnId: string,
  changes: Record<string, object>,
  second = 2,
  status = "completed",
) => ({
  timestamp: at(second),
  type: "event_msg",
  payload: {
    type: "item_completed",
    thread_id: THREAD,
    turn_id: turnId,
    item: { type: "FileChange", id: `fc-${second}`, changes, status },
  },
});

function indexOf(records: object[]): TurnChangesIndex {
  const index = new TurnChangesIndex();
  for (const record of records) index.ingest(record);
  return index;
}

test("groups FileChange items by turn with paths relative to the cwd", () => {
  const index = indexOf([
    meta(),
    started("t1"),
    prompt("Update   the README\nplease"),
    fileChange("t1", {
      "/work/README.md": {
        type: "update",
        unified_diff: "@@ -1,2 +1,3 @@\n # Title\n-old\n+new\n+more\n",
        move_path: null,
      },
      "/work/docs/a.md": { type: "add", content: "one\ntwo\n" },
      "/elsewhere/x.txt": { type: "delete", content: "gone\n" },
    }),
    completed("t1"),
    started("t2", 10),
    completed("t2", 11),
  ]);

  const t1 = index.summary("t1");
  assert.equal(t1.prompt, "Update the README please");
  assert.equal(t1.ended, true);
  assert.deepEqual(
    t1.files.map((file) => [
      file.displayPath,
      file.kind,
      file.additions,
      file.deletions,
    ]),
    [
      ["/elsewhere/x.txt", "delete", 0, 1],
      ["docs/a.md", "add", 2, 0],
      ["README.md", "update", 2, 1],
    ],
  );
  assert.equal(t1.additions, 4);
  assert.equal(t1.deletions, 2);
  assert.deepEqual(index.summary("t2").files, []);
  assert.equal(index.summary("t2").ended, true);
  assert.equal(index.summary("missing").ended, false);
  assert.deepEqual(
    index.summaries().map((turn) => turn.turnId),
    ["t1"],
  );

  const diff = index.diff("t1") as TurnChangesDiff;
  assert.equal(diff.cwd, "/work");
  assert.equal(diff.approximateLines, false);
  assert.equal(index.diff("t2"), null);
  const parsed = parseUnifiedDiff(
    diff.files.map((file) => file.diff).join("\n"),
  );
  assert.deepEqual(
    parsed.map((file) => [file.path, file.tag, file.additions, file.deletions]),
    [
      ["/elsewhere/x.txt", "deleted", 0, 1],
      ["docs/a.md", "new", 2, 0],
      ["README.md", null, 2, 1],
    ],
  );
});

test("folds several changes to one file within a turn", () => {
  const index = indexOf([
    meta(),
    started("t1"),
    fileChange(
      "t1",
      { "/work/new.ts": { type: "add", content: "a\nb\nc\n" } },
      2,
    ),
    fileChange(
      "t1",
      {
        "/work/new.ts": {
          type: "update",
          unified_diff: "@@ -2,2 +2,2 @@\n b\n-c\n+C\n",
        },
      },
      3,
    ),
    fileChange("t1", { "/work/tmp.ts": { type: "add", content: "x\n" } }, 4),
    fileChange("t1", { "/work/tmp.ts": { type: "delete", content: "x\n" } }, 5),
    fileChange(
      "t1",
      { "/work/re.ts": { type: "delete", content: "1\n2\n" } },
      6,
    ),
    fileChange("t1", { "/work/re.ts": { type: "add", content: "1\n3\n" } }, 7),
    fileChange(
      "t1",
      {
        "/work/old.ts": {
          type: "update",
          unified_diff: "@@ -1 +1 @@\n-x\n+y\n",
          move_path: "/work/moved.ts",
        },
      },
      8,
    ),
    fileChange(
      "t1",
      { "/work/ignored.ts": { type: "add", content: "no\n" } },
      9,
      "failed",
    ),
  ]);
  const diff = index.diff("t1") as TurnChangesDiff;
  const byPath = new Map(diff.files.map((file) => [file.displayPath, file]));
  assert.deepEqual([...byPath.keys()], ["moved.ts", "new.ts", "re.ts"]);
  const added = byPath.get("new.ts")!;
  assert.equal(added.kind, "add");
  assert.equal(added.additions, 3);
  assert.match(added.diff, /\n\+a\n\+b\n\+C$/);
  const recreated = byPath.get("re.ts")!;
  assert.equal(recreated.kind, "update");
  assert.deepEqual([recreated.additions, recreated.deletions], [1, 1]);
  const moved = byPath.get("moved.ts")!;
  assert.equal(moved.oldDisplayPath, "old.ts");
  const [parsedMove] = parseUnifiedDiff(moved.diff);
  assert.equal(parsedMove!.tag, "renamed");
  assert.equal(parsedMove!.oldPath, "old.ts");
});

test("uses apply_patch calls only for turns without FileChange items", () => {
  const patch = [
    "*** Begin Patch",
    "*** Add File: src/new.txt",
    "+hello",
    "*** Update File: src/app.ts",
    "@@ function main",
    "-old",
    "+new",
    "*** Delete File: src/dead.ts",
    "*** End Patch",
  ].join("\n");
  const call = (callId: string, input: string) => ({
    timestamp: at(2),
    type: "response_item",
    payload: {
      type: "custom_tool_call",
      call_id: callId,
      name: "apply_patch",
      input,
    },
  });
  const output = (callId: string, exitCode: number) => ({
    timestamp: at(3),
    type: "response_item",
    payload: {
      type: "custom_tool_call_output",
      call_id: callId,
      output: JSON.stringify({
        output: "…",
        metadata: { exit_code: exitCode },
      }),
    },
  });
  const index = indexOf([
    meta(),
    {
      timestamp: at(1),
      type: "turn_context",
      payload: { turn_id: "legacy", cwd: "/work" },
    },
    call("c1", patch),
    output("c1", 0),
    call("c2", "*** Begin Patch\n*** Add File: failed.txt\n+x\n*** End Patch"),
    output("c2", 1),
    completed("legacy"),
    started("modern", 10),
    call("c3", "*** Begin Patch\n*** Add File: dup.txt\n+x\n*** End Patch"),
    output("c3", 0),
    fileChange(
      "modern",
      { "/work/dup.txt": { type: "add", content: "x\n" } },
      11,
    ),
    completed("modern", 12),
  ]);

  const legacy = index.diff("legacy") as TurnChangesDiff;
  assert.equal(legacy.approximateLines, true);
  assert.deepEqual(
    legacy.files.map((file) => [
      file.displayPath,
      file.kind,
      file.additions,
      file.deletions,
    ]),
    [
      ["src/app.ts", "update", 1, 1],
      ["src/dead.ts", "delete", 0, 0],
      ["src/new.txt", "add", 1, 0],
    ],
  );
  assert.match(
    legacy.files[0]!.diff,
    /@@ -1 \+1 @@ function main\n-old\n\+new/,
  );
  const modern = index.diff("modern") as TurnChangesDiff;
  assert.equal(modern.approximateLines, false);
  assert.deepEqual(
    modern.files.map((file) => file.displayPath),
    ["dup.txt"],
  );
});

test("apply_patch parsing and hunk application handle edge cases", () => {
  assert.deepEqual(
    parseApplyPatch(
      "*** Begin Patch\n*** Update File: a.ts\n*** Move to: b.ts\n context\n-x\n+y\n*** End of File\n*** End Patch",
    ),
    [
      {
        type: "update",
        path: "a.ts",
        movePath: "b.ts",
        diff: "@@ -1 +1 @@\n context\n-x\n+y",
      },
    ],
  );
  assert.equal(applyHunks("a\nb\n", "@@ -1,2 +1,2 @@\n a\n-b\n+c"), "a\nc\n");
  assert.equal(applyHunks("a\nb\n", "@@ -1,2 +1,2 @@\n a\n-z\n+c"), null);
  assert.equal(applyHunks("", "@@ -0,0 +1 @@\n+x"), "x\n");
});

test("the server reads rollouts incrementally and restarts after a reset", async (t) => {
  let records: object[] = [];
  let resetNext = false;
  const reads: Array<string | null> = [];
  const items = async (input: {
    threadId: string;
    cursor?: string | null;
    types?: string[];
  }): Promise<SessionItemsPage> => {
    if (input.threadId !== THREAD)
      throw new PluginError("not-found", "No such thread.");
    reads.push(input.cursor ?? null);
    assert.ok(input.types?.includes("item_completed"));
    const start = resetNext ? 0 : Number(input.cursor ?? 0);
    const reset = resetNext;
    resetNext = false;
    const end = Math.min(records.length, start + 2);
    return {
      items: records.slice(start, end).map((record, offset) => ({
        offset: start + offset,
        record: record as never,
      })),
      cursor: String(end),
      reset,
      done: end >= records.length,
    };
  };
  const harness = await createTestHarness(turnChangesServer(), {
    id: PLUGIN_ID,
    builtin: true,
    services: { sessions: { items }, bridge: {} },
  });
  t.after(() => harness.dispose());
  const call = (method: string, params: object) =>
    harness.callExposed(PLUGIN_ID, method, params);

  records = [
    meta(),
    started("t1"),
    fileChange("t1", { "/work/a.ts": { type: "add", content: "1\n" } }),
  ];
  let result = (await call("turns", { threadId: THREAD, turnIds: ["t1"] })) as {
    turns: TurnChangesSummary[];
  };
  assert.equal(result.turns[0]!.files.length, 1);
  assert.equal(result.turns[0]!.ended, false);
  assert.deepEqual(reads, [null, "2"]);

  records.push(completed("t1"));
  result = (await call("turns", { threadId: THREAD, turnIds: ["t1"] })) as {
    turns: TurnChangesSummary[];
  };
  assert.equal(result.turns[0]!.ended, true);
  assert.deepEqual(reads, [null, "2", "3"]);

  records = [
    meta(),
    started("t9"),
    fileChange("t9", { "/work/b.ts": { type: "add", content: "" } }),
  ];
  resetNext = true;
  result = (await call("turns", { threadId: THREAD })) as {
    turns: TurnChangesSummary[];
  };
  assert.deepEqual(
    result.turns.map((turn) => turn.turnId),
    ["t9"],
  );
  const diff = (await call("diff", {
    threadId: THREAD,
    turnId: "t9",
  })) as TurnChangesDiff;
  assert.equal(diff.files[0]!.displayPath, "b.ts");
  assert.equal(await call("diff", { threadId: THREAD, turnId: "t1" }), null);

  await assert.rejects(call("turns", { threadId: "" }), /threadId/);
  await assert.rejects(
    call("turns", { threadId: THREAD, turnIds: [1] }),
    /turnIds/,
  );
  await assert.rejects(
    call("turns", { threadId: "missing" }),
    /No such thread/,
  );
});

test("turn changes use the project-relative path for Windows rollouts", () => {
  assert.equal(
    displayPathOf("C:\\User Space\\项目\\src\\Demo.ts", "c:/user space/项目"),
    "src/Demo.ts",
  );
  assert.equal(
    displayPathOf("D:/another/src/Demo.ts", "C:/project"),
    "D:/another/src/Demo.ts",
  );
});

test("the server reads real rollouts through the core sessions service", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "turn-changes-"));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5 }));
  const day = join(home, "sessions", "2026", "11", "28");
  await mkdir(day, { recursive: true });
  const rollout = join(day, `rollout-2026-11-28T10-00-00-${THREAD}.jsonl`);
  const lines = (records: object[]) =>
    records.map((record) => `${JSON.stringify(record)}\n`).join("");
  await writeFile(
    rollout,
    lines([
      meta(home),
      started("t1"),
      prompt("Make a file"),
      {
        timestamp: at(2),
        type: "response_item",
        payload: { type: "message", role: "assistant", content: [] },
      },
      fileChange("t1", {
        [join(home, "made.txt")]: { type: "add", content: "x\ny\n" },
      }),
      completed("t1"),
    ]),
  );
  const deps: CoreDeps = {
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
      throw new Error("Not used.");
    },
    llm: { providers: async () => [], complete: async () => ({ status: 200 }) },
    codexFacade: () => ({}),
  };
  const core = coreBuiltin(deps);
  const harness = await createTestHarness(turnChangesServer(), {
    id: PLUGIN_ID,
    builtin: true,
    home: { path: home },
    plugins: [{ id: core.manifest.id, definition: core.definition! }],
  });
  t.after(() => harness.dispose());
  const turns = async () =>
    (
      (await harness.callExposed(PLUGIN_ID, "turns", { threadId: THREAD })) as {
        turns: TurnChangesSummary[];
      }
    ).turns;

  const [first] = await turns();
  assert.equal(first!.prompt, "Make a file");
  assert.deepEqual(
    first!.files.map((file) => [file.displayPath, file.additions]),
    [["made.txt", 2]],
  );

  await appendFile(
    rollout,
    lines([
      started("t2", 20),
      fileChange(
        "t2",
        {
          [join(home, "made.txt")]: {
            type: "update",
            unified_diff: "@@ -2 +2 @@\n-y\n+z\n",
          },
        },
        21,
      ),
      completed("t2", 22),
    ]),
  );
  assert.deepEqual(
    (await turns()).map((turn) => [
      turn.turnId,
      turn.additions,
      turn.deletions,
    ]),
    [
      ["t1", 2, 0],
      ["t2", 1, 1],
    ],
  );
});

test("an agent session's changes come from its bridge messages", async (t) => {
  const AGENT = "mock-a/session-1";
  const patch = [
    "*** Begin Patch",
    "*** Update File: notes.md",
    "@@ -1,2 +1,2 @@",
    " keep",
    "-old",
    "+new",
    "*** Add File: added.md",
    "+hello",
    "*** End Patch",
  ].join("\n");
  const messages: ConversationMessage[] = [
    {
      type: "user",
      uuid: "1:u",
      timestamp: at(1),
      message: {
        role: "user",
        content: [{ type: "text", text: "edit notes" }],
      },
    },
    {
      type: "assistant",
      uuid: "1:a",
      timestamp: at(2),
      message: {
        role: "assistant",
        content: [
          { type: "text", text: "Editing." },
          {
            type: "tool_use",
            id: "call-1",
            name: "apply_patch",
            input: { raw: patch },
          },
        ],
      },
    },
    {
      type: "assistant",
      uuid: "1:r",
      timestamp: at(3),
      message: {
        role: "assistant",
        content: [
          {
            type: "tool_result",
            tool_use_id: "call-1",
            content: JSON.stringify({
              output: "Success.",
              metadata: { exit_code: 0 },
            }),
          },
        ],
      },
    },
    {
      type: "user",
      uuid: "2:u",
      timestamp: at(4),
      message: { role: "user", content: [{ type: "text", text: "try again" }] },
    },
    {
      type: "assistant",
      uuid: "2:a",
      timestamp: at(5),
      message: {
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id: "call-2",
            name: "apply_patch",
            input: {
              raw: "*** Begin Patch\n*** Add File: x.md\n+x\n*** End Patch",
            },
          },
        ],
      },
    },
  ];
  const all = bridgeMessages(messages);
  let running = true;
  const reads: string[] = [];
  const bridge = {
    async state(input: { session: string }) {
      assert.equal(input.session, AGENT);
      return {
        session: AGENT,
        home: "agent:mock-a",
        kind: "agent",
        cwd: "/work",
        running,
        activeTurnId: running ? (all.at(-1)?.turnId ?? null) : null,
      };
    },
    async messages(input: {
      session: string;
      kinds?: BridgeMessageKind[];
      afterId?: string;
      limit?: number;
    }) {
      reads.push(input.afterId ?? "start");
      const kinds = new Set(input.kinds);
      const wanted = all.filter((message) => kinds.has(message.kind));
      const from = input.afterId
        ? wanted.findIndex((message) => message.id === input.afterId) + 1
        : 0;
      const page: BridgeMessage[] = wanted.slice(from, from + 2);
      const last = from + page.length >= wanted.length;
      return { messages: page, next: last ? null : page.at(-1)!.id };
    },
  };
  const harness = await createTestHarness(turnChangesServer(), {
    id: PLUGIN_ID,
    builtin: true,
    services: {
      sessions: {
        items: async () => {
          throw new Error("An agent session has no rollout.");
        },
      },
      bridge,
    },
  });
  t.after(() => harness.dispose());
  const call = (method: string, params: object) =>
    harness.callExposed(PLUGIN_ID, method, params);

  let result = (await call("turns", { threadId: AGENT })) as {
    turns: TurnChangesSummary[];
  };
  // The second turn's patch has no result yet: it changed nothing so far.
  assert.equal(result.turns.length, 1);
  const [first] = result.turns;
  assert.equal(first!.prompt, "edit notes");
  assert.equal(first!.ended, true);
  assert.deepEqual(
    first!.files.map((file) => [file.displayPath, file.kind]),
    [
      ["added.md", "add"],
      ["notes.md", "update"],
    ],
  );
  assert.ok(reads.length > 1, "every page is read");
  const diff = (await call("diff", {
    threadId: AGENT,
    turnId: first!.turnId,
  })) as TurnChangesDiff;
  // Agents report line numbers: the diff keeps them, with no "older Codex" note.
  assert.equal(diff.approximateLines, false);
  const notes = diff.files.find((file) => file.displayPath === "notes.md");
  assert.match(notes!.diff, /^@@ -1,2 \+1,2 @@$/m);
  assert.match(notes!.diff, /^-old$/m);
  assert.match(notes!.diff, /^\+new$/m);
  const added = diff.files.find((file) => file.displayPath === "added.md");
  assert.match(added!.diff, /^\+hello$/m);

  running = false;
  result = (await call("turns", {
    threadId: AGENT,
    turnIds: [all.at(-1)!.turnId!],
  })) as { turns: TurnChangesSummary[] };
  assert.equal(result.turns[0]!.ended, true);
  assert.equal(result.turns[0]!.files.length, 0);
});

test("agent edits without line numbers fall back to patches", () => {
  const tool = (raw: string, id: string, output: string | null) => ({
    id,
    kind: "tool" as const,
    turnId: "turn-1",
    at: null,
    text: "apply_patch",
    images: 0,
    type: null,
    tool: {
      name: "apply_patch",
      callId: id,
      input: null,
      output,
      isError: false,
      changes: bridgeMessages([
        {
          type: "assistant",
          message: {
            role: "assistant",
            content: [
              { type: "tool_use", id, name: "apply_patch", input: raw },
            ],
          },
        },
      ])[0]!.tool!.changes,
    },
  });
  const records = bridgeRecords(
    [
      {
        id: "u",
        kind: "user",
        turnId: "turn-1",
        at: null,
        text: "go",
        images: 0,
        type: null,
        tool: null,
      },
      tool(
        "*** Begin Patch\n*** Update File: a.ts\n@@\n-x\n+y\n*** End Patch",
        "c1",
        "Done",
      ),
      tool(
        "*** Begin Patch\n*** Update File: b.ts\n*** Move to: c.ts\n*** End Patch",
        "c2",
        null,
      ),
    ],
    "/work",
    null,
  ) as Array<{ type: string; payload: { type: string; item?: unknown } }>;
  assert.deepEqual(
    records.map((record) => record.payload.type),
    [
      undefined,
      "task_started",
      "user_message",
      "custom_tool_call",
      "custom_tool_call_output",
      "task_complete",
    ],
  );
  // A rename the agent has not finished yet is not recorded.
  assert.equal(
    records.some((record) => record.payload.type === "item_completed"),
    false,
  );
  assert.deepEqual(fileChangeOf("*** Update File: b.ts\n*** Move to: c.ts"), {
    path: "b.ts",
    kind: { type: "update", move_path: "c.ts" },
    diff: "",
  });
  assert.equal(fileChangeOf("*** Update File: a.ts\n@@\n-x\n+y"), null);
});

test("turn-end anchors mark the last visible message of each ended turn", () => {
  const message = (
    type: string,
    turnId?: string,
    extra: Partial<ConversationMessage> = {},
  ) =>
    ({
      type,
      turnId,
      uuid: `${type}-${Math.random()}`,
      ...extra,
    }) as ConversationMessage;
  const user1 = message("user", "t1");
  const answer1 = message("assistant", "t1");
  const done1 = message("task_complete", "t1");
  const user2 = message("user", "t2");
  const reasoning2 = message("reasoning", "t2");
  const aborted2 = message("turn_aborted", "t2");
  const user3 = message("user", "t3");
  const running3 = message("assistant", "t3");
  const anchors = getTurnEndAnchors([
    user1,
    message("task_started", "t1"),
    answer1,
    message("token_count", "t1"),
    done1,
    user2,
    reasoning2,
    aborted2,
    user3,
    running3,
  ]);
  assert.deepEqual(
    [...anchors.entries()].map(([anchor, turn]) => [
      anchor,
      turn.turnId,
      turn.status,
    ]),
    [
      [answer1, "t1", "completed"],
      [aborted2, "t2", "interrupted"],
    ],
  );
});

test("the browser store batches turns and asks again until a turn has ended", async (t) => {
  mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => mock.timers.reset());
  const calls: Array<[string, string[]]> = [];
  let endedAfter = 2;
  const store = createTurnChangesStore(async (threadId, turnIds) => {
    calls.push([threadId, turnIds]);
    endedAfter -= 1;
    return turnIds.map((turnId) => ({
      turnId,
      prompt: null,
      changedAt: null,
      ended: turnId === "a" || endedAfter <= 0,
      files: [],
      additions: 0,
      deletions: 0,
    }));
  });
  let notified = 0;
  store.subscribe(() => {
    notified += 1;
  });
  store.ensure(THREAD, "a");
  store.ensure(THREAD, "b");
  store.ensure(THREAD, "a");
  assert.equal(store.get(THREAD, "a")?.status, "loading");
  mock.timers.tick(25);
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(calls, [[THREAD, ["a", "b"]]]);
  assert.equal(store.get(THREAD, "b")?.status, "ready");
  assert.equal(notified, 1);

  mock.timers.tick(1_500);
  mock.timers.tick(25);
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(calls[1], [THREAD, ["b"]]);
  const b = store.get(THREAD, "b");
  assert.ok(b?.status === "ready" && b.summary.ended);

  mock.timers.tick(60_000);
  await Promise.resolve();
  assert.equal(calls.length, 2);
  store.clear();
  assert.equal(store.get(THREAD, "a"), undefined);
  store.dispose();
});
