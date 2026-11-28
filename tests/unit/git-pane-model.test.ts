import test from "node:test";
import assert from "node:assert/strict";
import {
  edgePath,
  laneX,
  layoutGraph,
  messageBodyOf,
  refPills,
  relativeTime,
  remoteRefNames,
  windowedRange,
} from "../../builtin-plugins/git/graph-layout";
import {
  buildChangeTree,
  filePathsOf,
  splitChanges,
  statusOfXY,
  sumLineCounts,
} from "../../builtin-plugins/git/change-tree";
import { parseUnifiedDiff } from "../../builtin-plugins/git/diff-parse";
import { projectPathOf } from "../../builtin-plugins/git/git-lens";

const hash = (name: string) => name.padEnd(40, "0");

test("commit graph keeps a linear history on one lane and colour", () => {
  const rows = layoutGraph([
    { hashFull: hash("c"), parents: [hash("b")] },
    { hashFull: hash("b"), parents: [hash("a")] },
    { hashFull: hash("a"), parents: [] },
  ]);
  assert.deepEqual(
    rows.map((row) => [row.lane, row.colorIndex, row.laneCount]),
    [
      [0, 0, 1],
      [0, 0, 1],
      [0, 0, 1],
    ],
  );
  // The root commit draws only its incoming rail and no outgoing edge.
  assert.deepEqual(
    rows[2]!.segments.map((segment) => [segment.fromY, segment.toY]),
    [[0, 0.5]],
  );
});

test("commit graph opens a lane for a merge parent and joins it at the fork", () => {
  // m merges b (first parent) and f; topo order lists f before b, and both
  // continue from the root a.
  const rows = layoutGraph([
    { hashFull: hash("m"), parents: [hash("b"), hash("f")] },
    { hashFull: hash("f"), parents: [hash("a")] },
    { hashFull: hash("b"), parents: [hash("a")] },
    { hashFull: hash("a"), parents: [] },
  ]);
  assert.deepEqual(
    rows.map((row) => [row.lane, row.colorIndex]),
    [
      [0, 0],
      [1, 1],
      [0, 0],
      [1, 1],
    ],
  );
  // The merge opens lane 1 for its second parent in that parent's colour.
  const opening = rows[0]!.segments.find((segment) => segment.toLane === 1)!;
  assert.deepEqual(
    [opening.fromY, opening.toY, opening.join, opening.colorIndex],
    [0.5, 1, false, 1],
  );
  // b reaches the root, already reserved on lane 1, by joining that line in
  // b's own colour.
  const join = rows[2]!.segments.find(
    (segment) => segment.targetHash === hash("a") && segment.fromY === 0.5,
  )!;
  assert.deepEqual(
    [join.fromLane, join.toLane, join.join, join.colorIndex],
    [0, 1, true, 0],
  );
  // An opening edge leaves the node horizontally; a join runs down its own
  // lane before turning along the row's bottom edge.
  assert.match(edgePath(opening, laneX, 28), /^M 10 14 L 18 14 Q 22 14 22 18/);
  assert.match(edgePath(join, laneX, 28), /^M 10 14 L 10 23.25 Q 10 27.25/);
});

test("ref pills fold HEAD into the current branch and keep tags neutral", () => {
  const remotes = remoteRefNames([
    { ref: "refs/heads/main", name: "main" },
    { ref: "refs/remotes/origin/main", name: "origin/main" },
  ]);
  assert.deepEqual(
    refPills(["HEAD", "main", "origin/main", "tag: v1"], remotes),
    [
      { name: "main", tone: "head", current: true },
      { name: "origin/main", tone: "remote", current: false },
      { name: "tag: v1", tone: "tag", current: false },
    ],
  );
  assert.deepEqual(refPills(["HEAD", "tag: v1"], remotes)[0], {
    name: "HEAD",
    tone: "head",
    current: true,
  });
});

test("commit details drop the repeated subject line from the message body", () => {
  assert.equal(
    messageBodyOf({ subject: "Fix it", message: "Fix it\n\nMore detail\n" }),
    "More detail",
  );
  assert.equal(
    messageBodyOf({ subject: "Other", message: "Hand written\nbody" }),
    "Hand written\nbody",
  );
  assert.equal(
    relativeTime(
      "2026-11-28 10:00:00 +0800",
      Date.parse("2026-11-28T02:30:00Z"),
    ),
    "30 min ago",
  );
});

test("graph windowing mounts only the rows near the viewport", () => {
  assert.deepEqual(
    windowedRange({
      count: 1000,
      rowHeight: 28,
      scrollTop: 2800,
      viewportHeight: 280,
      overscan: 2,
    }),
    { start: 98, end: 112, top: 2744, bottom: 24864 },
  );
  assert.deepEqual(
    windowedRange({ count: 0, rowHeight: 28, scrollTop: 0, viewportHeight: 0 }),
    { start: 0, end: 0, top: 0, bottom: 0 },
  );
});

test("source control groups split staged, unstaged and conflicted files", () => {
  const changes = [
    {
      path: "src/a.ts",
      indexStatus: "M",
      worktreeStatus: "M",
      untracked: false,
      stagedCounts: { additions: 2, deletions: 1 },
      unstagedCounts: { additions: 1, deletions: 0 },
    },
    {
      path: "src/deep/b.ts",
      indexStatus: "A",
      worktreeStatus: " ",
      untracked: false,
      stagedCounts: { additions: 5, deletions: 0 },
    },
    { path: "new.md", indexStatus: "?", worktreeStatus: "?", untracked: true },
    {
      path: "conflict.txt",
      indexStatus: "U",
      worktreeStatus: "U",
      untracked: false,
    },
  ];
  const groups = splitChanges(changes);
  assert.deepEqual(
    groups.merge.map((change) => change.path),
    ["conflict.txt"],
  );
  assert.deepEqual(
    groups.staged.map((change) => change.path),
    ["src/a.ts", "src/deep/b.ts"],
  );
  assert.deepEqual(
    groups.unstaged.map((change) => change.path),
    ["src/a.ts", "new.md"],
  );
  const staged = buildChangeTree(groups.staged, "staged");
  assert.equal(staged[0]?.kind, "dir");
  assert.equal(staged[0]?.name, "src");
  assert.deepEqual(filePathsOf(staged[0]!), ["src/deep/b.ts", "src/a.ts"]);
  assert.deepEqual(sumLineCounts(staged), {
    additions: 7,
    deletions: 1,
    files: 2,
  });
  const unstaged = buildChangeTree(groups.unstaged, "unstaged");
  const untracked = unstaged.find((node) => node.name === "new.md");
  assert.equal(untracked?.kind === "file" && untracked.status.letter, "U");
  assert.deepEqual(statusOfXY("MM"), {
    letter: "M",
    tone: "modified",
    staged: true,
    unstaged: true,
  });
  assert.equal(statusOfXY("AA")?.tone, "conflict");
  assert.equal(statusOfXY("  "), undefined);
});

test("single-child directories compress into one row", () => {
  const tree = buildChangeTree(
    [
      {
        path: "a/b/c/file.ts",
        indexStatus: " ",
        worktreeStatus: "M",
        untracked: false,
      },
    ],
    "unstaged",
  );
  assert.equal(tree.length, 1);
  assert.equal(tree[0]?.kind === "dir" && tree[0].name, "a/b/c");
});

test("repository paths map into the project directory only below its prefix", () => {
  assert.equal(projectPathOf("app/src/a.ts", "app/"), "src/a.ts");
  assert.equal(projectPathOf("lib/b.ts", "app/"), null);
  assert.equal(projectPathOf("lib/b.ts", ""), "lib/b.ts");
});

test("unified diffs split into numbered rows per file", () => {
  const files = parseUnifiedDiff(
    [
      "diff --git a/src/a.ts b/src/a.ts",
      "index 1111111..2222222 100644",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -10,3 +10,3 @@ function a() {",
      " keep",
      "-old",
      "+new",
      " tail",
      "\\ No newline at end of file",
      "diff --git a/new file.txt b/new file.txt",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/new file.txt",
      "@@ -0,0 +1 @@",
      "+--- not a header",
      "diff --git a/old.txt b/moved.txt",
      "similarity index 100%",
      "rename from old.txt",
      "rename to moved.txt",
      "diff --git a/logo.png b/logo.png",
      "Binary files a/logo.png and b/logo.png differ",
      "",
    ].join("\n"),
  );
  assert.deepEqual(
    files.map((file) => [file.path, file.tag, file.additions, file.deletions]),
    [
      ["src/a.ts", null, 1, 1],
      ["new file.txt", "new", 1, 0],
      ["moved.txt", "renamed", 0, 0],
      ["logo.png", null, 0, 0],
    ],
  );
  assert.deepEqual(
    files[0]!.rows.map((row) => [row.kind, row.oldLine, row.newLine]),
    [
      ["hunk", undefined, undefined],
      ["context", 10, 10],
      ["del", 11, undefined],
      ["add", undefined, 11],
      ["context", 12, 12],
      ["meta", undefined, undefined],
    ],
  );
  assert.equal(files[1]!.rows[1]?.text, "--- not a header");
  assert.equal(files[2]!.oldPath, "old.txt");
  assert.equal(files[3]!.binary, true);
});

test("quoted Git paths decode to their UTF-8 names", () => {
  const [file] = parseUnifiedDiff(
    [
      'diff --git "a/caf\\303\\251.txt" "b/caf\\303\\251.txt"',
      '--- "a/caf\\303\\251.txt"',
      '+++ "b/caf\\303\\251.txt"',
      "@@ -1 +1 @@",
      "-a",
      "+b",
    ].join("\n"),
  );
  assert.equal(file?.path, "café.txt");
});
