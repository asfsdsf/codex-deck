import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import {
  buildSessionSearchArgs,
  createRolloutContentMatcher,
  detectSessionSearchCommand,
  searchSessionContent,
  SessionSearchCommandUnavailableError,
} from "../../api/session-content-search";
import type { SessionContentSearchCommand } from "../../api/storage";
import { zstdFrame } from "./test-utils";

const executableName = (name: string) =>
  process.platform === "win32" ? name + ".exe" : name;

test("detectSessionSearchCommand follows rg, ag, ack, grep priority", async () => {
  const pathValue = ["/first", "/second"].join(delimiter);
  const cases: Array<{
    available: SessionContentSearchCommand[];
    expected: SessionContentSearchCommand;
  }> = [
    { available: ["rg", "ag", "ack", "grep"], expected: "rg" },
    { available: ["ag", "ack", "grep"], expected: "ag" },
    { available: ["ack", "grep"], expected: "ack" },
    { available: ["grep"], expected: "grep" },
  ];

  for (const { available, expected } of cases) {
    const command = await detectSessionSearchCommand(
      pathValue,
      async (filePath) =>
        available.some(
          (candidate) => basename(filePath) === executableName(candidate),
        ),
    );
    assert.equal(command, expected);
  }
});

test("detectSessionSearchCommand returns null when no search command exists", async () => {
  assert.equal(
    await detectSessionSearchCommand("/missing", async () => false),
    null,
  );
});

test("buildSessionSearchArgs uses fixed-string mode and a separate query argument", () => {
  const query = "$(touch /tmp/should-not-run) [literal]*";
  const fixedStringOptionByCommand: Record<
    SessionContentSearchCommand,
    string
  > = {
    rg: "--fixed-strings",
    ag: "--literal",
    ack: "--literal",
    grep: "-F",
  };

  for (const command of ["rg", "ag", "ack", "grep"] as const) {
    const args = buildSessionSearchArgs(command, query);
    assert.ok(args.includes(fixedStringOptionByCommand[command]));
    assert.equal(args[args.indexOf("--") + 1], query);
    assert.equal(args.at(-1), ".");
  }
});

test("searchSessionContent maps command paths to indexed session ids", async () => {
  const searchRoot = await mkdtemp(join(tmpdir(), "session-content-search-"));
  const nestedDir = join(searchRoot, "2026", "07", "27");
  const firstPath = join(nestedDir, "first.jsonl");
  const secondPath = join(nestedDir, "second.jsonl");
  await mkdir(nestedDir, { recursive: true });

  try {
    const executedQueries: string[] = [];
    let executedCommand: SessionContentSearchCommand | null = null;
    const result = await searchSessionContent(
      {
        query: "literal text",
        searchRoot,
        sessionFiles: [
          { sessionId: "session-1", filePath: firstPath },
          { sessionId: "session-2", filePath: secondPath },
        ],
      },
      {
        pathValue: "/tools",
        isExecutable: async (filePath) =>
          basename(filePath) === executableName("rg"),
        executeSearchProcess: async (command, args, cwd) => {
          executedCommand = command;
          assert.equal(cwd, searchRoot);
          const query = args[args.indexOf("--") + 1];
          executedQueries.push(query);
          return {
            exitCode: 0,
            stdout:
              query === "literal text"
                ? ["./2026/07/27/second.jsonl", firstPath, secondPath].join(
                    "\n",
                  )
                : firstPath,
            stderr: "",
          };
        },
      },
    );

    assert.equal(executedCommand, "rg");
    assert.deepEqual(executedQueries.sort(), ['"moderation"', "literal text"]);
    assert.deepEqual(result, {
      query: "literal text",
      command: "rg",
      sessionIds: ["session-2", "session-1"],
      moderatedSessionIds: ["session-1"],
    });
  } finally {
    await rm(searchRoot, { recursive: true, force: true });
  }
});

test("searchSessionContent handles missing command tooling", async (t) => {
  if (process.platform === "win32") {
    const searchRoot = await mkdtemp(join(tmpdir(), "deck search "));
    t.after(() => rm(searchRoot, { recursive: true, force: true }));
    const filePath = join(searchRoot, "会话.jsonl");
    await writeFile(
      filePath,
      JSON.stringify({ text: "a.文本", moderation: {} }),
    );
    const result = await searchSessionContent(
      {
        query: "A.文本",
        searchRoot,
        sessionFiles: [{ sessionId: "one", filePath }],
      },
      { pathValue: "" },
    );
    assert.deepEqual(result, {
      query: "A.文本",
      command: "built-in search",
      sessionIds: ["one"],
      moderatedSessionIds: ["one"],
    });
    return;
  }
  await assert.rejects(
    searchSessionContent(
      { query: "text", searchRoot: "/missing", sessionFiles: [] },
      { pathValue: "/missing", isExecutable: async () => false },
    ),
    SessionSearchCommandUnavailableError,
  );
});

test("createRolloutContentMatcher matches literals case-insensitively", () => {
  const matches = (query: string, text: string) =>
    createRolloutContentMatcher(query)(Buffer.from(text));

  assert.equal(matches("Needle", '{"text":"a NEEDLE here"}'), true);
  assert.equal(matches("needle", '{"text":"a needl here"}'), false);
  assert.equal(matches("a.b*(c)", "xx A.B*(C) yy"), true);
  assert.equal(matches("a.b*(c)", "xx aXb*(c) yy"), false);
  assert.equal(matches("needle 中文", "say NEEDLE 中文 now"), true);
  assert.equal(matches("ÉCOLE", "the école path"), true);
  // ASCII queries must not match through non-ASCII case folding.
  assert.equal(matches("k", "\u212a"), false);
});

test("searchSessionContent scans compressed and out-of-root rollouts in-process", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "session-content-search-"));
  const searchRoot = join(rootDir, "sessions");
  const archivedRoot = join(rootDir, "archived_sessions");
  const dayDir = join(searchRoot, "2026", "07", "27");
  await mkdir(dayDir, { recursive: true });
  await mkdir(archivedRoot, { recursive: true });
  const line = (text: string, extra: Record<string, unknown> = {}) =>
    JSON.stringify({ type: "response_item", payload: { text, ...extra } }) +
    "\n";

  const plainPath = join(dayDir, "plain.jsonl");
  const nativePath = join(dayDir, "native.jsonl.zst");
  const rawFramePath = join(dayDir, "raw-frame.jsonl.zst");
  const compressedSinceIndexPath = join(dayDir, "since-index.jsonl");
  const moderatedPath = join(dayDir, "moderated.jsonl.zst");
  const archivedPath = join(archivedRoot, "archived.jsonl");
  const corruptPath = join(dayDir, "corrupt.jsonl.zst");
  const missingPath = join(dayDir, "missing.jsonl.zst");

  try {
    await writeFile(plainPath, line("plain Needle"));
    await writeFile(nativePath, zstdCompressSync(line("native NEEDLE")));
    await writeFile(rawFramePath, zstdFrame(line("raw frame needle")));
    await writeFile(
      `${compressedSinceIndexPath}.zst`,
      zstdCompressSync(line("needle compressed after indexing")),
    );
    await writeFile(
      moderatedPath,
      zstdCompressSync(
        line("needle hidden", { moderation: { moderated: true } }),
      ),
    );
    await writeFile(archivedPath, line("archived needle"));
    await writeFile(corruptPath, Buffer.from("not zstd needle"));
    await writeFile(join(dayDir, "unrelated.jsonl.zst"), zstdCompressSync(""));

    const result = await searchSessionContent(
      {
        query: "needle",
        searchRoot,
        sessionFiles: [
          { sessionId: "plain", filePath: plainPath },
          { sessionId: "native", filePath: nativePath },
          { sessionId: "raw-frame", filePath: rawFramePath },
          { sessionId: "since-index", filePath: compressedSinceIndexPath },
          { sessionId: "moderated", filePath: moderatedPath },
          { sessionId: "archived", filePath: archivedPath },
          { sessionId: "corrupt", filePath: corruptPath },
          { sessionId: "missing", filePath: missingPath },
        ],
      },
      {
        pathValue: "/tools",
        isExecutable: async (filePath) =>
          basename(filePath) === executableName("rg"),
        // Stand in for rg: report plain files under the root that match.
        executeSearchProcess: async (_command, args) => {
          const query = args[args.indexOf("--") + 1];
          return {
            exitCode: 0,
            stdout: query === "needle" ? "./2026/07/27/plain.jsonl\n" : "",
            stderr: "",
          };
        },
      },
    );

    assert.deepEqual(result.sessionIds, [
      "plain",
      "native",
      "raw-frame",
      "since-index",
      "moderated",
      "archived",
    ]);
    assert.deepEqual(result.moderatedSessionIds, ["moderated"]);
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});

test("searchSessionContent stops when the request is aborted", async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    searchSessionContent(
      {
        query: "needle",
        searchRoot: "/missing",
        sessionFiles: [{ sessionId: "a", filePath: "/missing/a.jsonl.zst" }],
        signal: controller.signal,
      },
      { pathValue: "/tools", isExecutable: async () => true },
    ),
  );
});
