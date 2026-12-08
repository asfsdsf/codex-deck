import assert from "node:assert/strict";
import test from "node:test";
import type { ConversationMessage } from "@codex-deck/api";
import {
  buildDefaultRuns,
  formatRunElapsed,
} from "../../web/default-message-runs";
import {
  getDefaultRunActivity,
  getDefaultRunSummary,
} from "../../web/message-viewport-groups";

function toolCall(name: string, input: Record<string, unknown>) {
  return {
    type: "assistant",
    message: {
      role: "assistant",
      content: [{ type: "tool_use", id: name, name, input }],
    },
  } as ConversationMessage;
}

const exec = (cmd: string) => toolCall("exec_command", { cmd });
const reasoning = { type: "reasoning" } as ConversationMessage;

test("a run's line counts what its tool calls did, in order", () => {
  const summary = getDefaultRunSummary(
    [
      reasoning,
      exec("pnpm test"),
      exec("sed -n 1,80p /repo/web/app.tsx"),
      exec("cat /repo/web/app.tsx"),
      exec("cat /repo/README.md"),
      toolCall("apply_patch", {
        raw: "*** Begin Patch\n*** Update File: web/a.ts\n@@\n-a\n+b\n*** Add File: web/b.ts\n+x\n*** End Patch",
      }),
      exec("rg -n foo web"),
      exec("git status"),
      toolCall("web_search", { query: "acp" }),
      toolCall("mcp__docs__lookup", { q: "x" }),
    ],
    { projectPath: "/repo" },
  );
  assert.equal(
    summary.fullText,
    "Ran 2 commands, read 2 files, edited a file, created a file, searched for a pattern, searched the web, used a tool",
  );
  // The line shows four parts, then how many more (as the Claude app does).
  assert.equal(
    summary.text,
    "Ran 2 commands, read 2 files, edited a file, created a file +3",
  );
});

test("agent tool names count like Codex's", () => {
  assert.equal(
    getDefaultRunSummary([
      toolCall("bash", { command: "ls -la" }),
      toolCall("read", { file_path: "/a.ts" }),
      toolCall("read", { file_path: "/b.ts" }),
      toolCall("grep", { pattern: "x" }),
      toolCall("web_fetch", { url: "https://example.com" }),
    ]).text,
    "Listed a folder, read 2 files, searched for a pattern, fetched a page",
  );
});

test("code-mode scripts count by their calls, even ones not parsed", () => {
  const script = [
    "const cmd = `git log -1`;",
    "const r = await Promise.allSettled([",
    "  tools.exec_command({cmd,yield_time_ms:1000}),",
    '  tools.exec_command({cmd:"sed -n 1,20p web/a.ts"}),',
    '  tools.web__run({search_query:[{q:"acp"}]}),',
    "]);",
  ].join("\n");
  assert.equal(
    getDefaultRunSummary([toolCall("exec", { raw: script })]).text,
    "Ran a command, read a file, searched the web",
  );
});

test("a run with nothing to count says so plainly", () => {
  assert.equal(getDefaultRunSummary([reasoning, reasoning]).text, "Thought");
  assert.equal(
    getDefaultRunSummary([{ type: "summary" } as ConversationMessage]).text,
    "1 step",
  );
});

test("runs are consecutive default entries and keep their keys as they grow", () => {
  const entry = (key: string, group: "default" | "important") => ({
    entryKey: key,
    group,
  });
  const first = buildDefaultRuns([
    entry("u1", "important"),
    entry("t1", "default"),
    entry("t2", "default"),
    entry("a1", "important"),
    entry("t3", "default"),
  ]);
  assert.deepEqual(
    [...first.entriesByRun].map(([key, entries]) => [
      key,
      entries.map((item) => item.entryKey),
    ]),
    [
      ["run:t1", ["t1", "t2"]],
      ["run:t3", ["t3"]],
    ],
  );

  // Earlier history loads before t1 and a new call follows t3.
  const grown = buildDefaultRuns(
    [
      entry("t0", "default"),
      entry("t1", "default"),
      entry("t2", "default"),
      entry("a1", "important"),
      entry("t3", "default"),
      entry("t4", "default"),
    ],
    first.runKeyByEntry,
  );
  assert.equal(grown.runKeyByEntry.get("t0"), "run:t1");
  assert.equal(grown.runKeyByEntry.get("t4"), "run:t3");

  // An important message splitting a run gives the later part a new key.
  const split = buildDefaultRuns(
    [entry("t1", "default"), entry("x", "important"), entry("t2", "default")],
    first.runKeyByEntry,
  );
  assert.equal(split.runKeyByEntry.get("t1"), "run:t1");
  assert.equal(split.runKeyByEntry.get("t2"), "run:t2");
});

test("a running run's line says what its newest message is doing", () => {
  const activity = (message: ConversationMessage) =>
    getDefaultRunActivity(message, { projectPath: "/repo" }).text;
  assert.equal(activity(reasoning), "Thinking");
  assert.equal(activity(exec("pnpm test")), "Running pnpm test");
  assert.equal(
    activity(exec("sed -n 1,80p /repo/web/app.tsx")),
    "Reading web/app.tsx :1-80",
  );
  assert.equal(activity(exec("rg -n foo web")), 'Searching for "foo" in web');
  assert.equal(
    activity(
      toolCall("apply_patch", {
        raw: "*** Begin Patch\n*** Update File: web/a.ts\n@@\n-a\n+b\n*** End Patch",
      }),
    ),
    "Editing web/a.ts ( +1 -1 )",
  );
  const segments =
    getDefaultRunActivity(exec("pnpm test")).segments?.map(
      (segment) => segment.kind,
    ) ?? [];
  assert.deepEqual(segments, ["label", "command"]);
});

test("a running run's time reads like the Claude app's", () => {
  assert.equal(formatRunElapsed(-5), "0s");
  assert.equal(formatRunElapsed(8_400), "8s");
  assert.equal(formatRunElapsed(65_000), "1m 5s");
  assert.equal(formatRunElapsed(3_725_000), "1h 2m");
});
