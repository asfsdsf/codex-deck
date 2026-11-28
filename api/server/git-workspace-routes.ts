import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { access } from "node:fs/promises";
import { resolve } from "node:path";
import type { Context, Hono } from "hono";
import type {
  SessionGitActionRequest,
  SessionGitChange,
  SessionGitGraphBranch,
  SessionGitGraphEntry,
  SessionGitGraphResponse,
  SessionGitLineCounts,
  SessionGitPatchResponse,
  SessionGitStatusResponse,
} from "../storage/runtime";

// Read paths and the commit graph follow dsh-better-sidebar's git.ts and
// git-graph.ts (MIT, see web/components/deepseek/LICENSE.better-sidebar).

interface GitResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  truncated: boolean;
}

interface RunGitOptions {
  timeoutMs?: number;
  maxBytes?: number;
}

const MAX_OUTPUT = 8 * 1024 * 1024;
const MAX_PATCH_BYTES = 4 * 1024 * 1024;
const MAX_GRAPH_OFFSET = 10_000;
const MAX_GRAPH_BRANCHES = 1000;
const MAX_GRAPH_TAGS = 5000;
const NETWORK_TIMEOUT_MS = 60_000;
const OID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

/** Git without prompts, optional index locks or lazy fetches. Output is
 * collected as bytes so a multi-byte character split across chunks survives. */
function runGit(
  cwd: string,
  args: string[],
  options: RunGitOptions = {},
): Promise<GitResult> {
  const maxBytes = options.maxBytes ?? MAX_OUTPUT;
  return new Promise((resolvePromise) => {
    const child = spawn(
      "git",
      [
        "--no-pager",
        "-c",
        "color.ui=false",
        "-c",
        "core.quotepath=false",
        ...args,
      ],
      {
        cwd,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          GIT_OPTIONAL_LOCKS: "0",
          GIT_TERMINAL_PROMPT: "0",
          GIT_NO_LAZY_FETCH: "1",
        },
      },
    );
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let stdoutBytes = 0;
    let truncated = false;
    let timedOut = false;
    child.stdout.on("data", (chunk: Buffer) => {
      if (truncated) return;
      if (stdoutBytes + chunk.length > maxBytes) {
        stdout.push(chunk.subarray(0, maxBytes - stdoutBytes));
        stdoutBytes = maxBytes;
        truncated = true;
        child.kill("SIGTERM");
        return;
      }
      stdout.push(chunk);
      stdoutBytes += chunk.length;
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr.push(chunk);
    });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, options.timeoutMs ?? 10_000);
    const finish = (exitCode: number | null, extraError = "") => {
      clearTimeout(timer);
      resolvePromise({
        exitCode,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: `${Buffer.concat(stderr).toString("utf8")}${extraError}`,
        timedOut,
        truncated,
      });
    };
    child.once("error", (error) => finish(-1, error.message));
    child.once("close", (exitCode) => finish(exitCode));
  });
}

function firstLine(text: string, fallback: string): string {
  return (
    text
      .split("\n")
      .map((line) => line.trim())
      .find(Boolean) ?? fallback
  );
}

function gitError(result: GitResult, fallback: string): string {
  if (result.timedOut) return `${fallback} (timed out)`;
  const message = result.stderr
    .split("\n")
    .map((line) => line.trimEnd())
    .filter(Boolean)
    .join("\n")
    .trim();
  return message || fallback;
}

interface RepoContext {
  root: string;
  prefix: string;
}

async function repoContext(projectPath: string): Promise<RepoContext | null> {
  const result = await runGit(projectPath, [
    "rev-parse",
    "--show-toplevel",
    "--show-prefix",
  ]);
  if (result.exitCode !== 0) return null;
  const [root = "", prefix = ""] = result.stdout.split("\n");
  return root ? { root, prefix } : null;
}

/** Split one porcelain record into `count` space-separated fields; the last
 * field (the path) keeps any spaces it contains. */
function statusFields(record: string, count: number): string[] | null {
  const fields: string[] = [];
  let rest = record;
  for (let index = 0; index < count - 1; index += 1) {
    const space = rest.indexOf(" ");
    if (space < 0) return null;
    fields.push(rest.slice(0, space));
    rest = rest.slice(space + 1);
  }
  fields.push(rest);
  return fields;
}

interface ParsedStatus {
  head: string | null;
  branch: string;
  detached: boolean;
  upstream: string | null;
  ahead: number;
  behind: number;
  changes: SessionGitChange[];
}

/** `git status --porcelain=v2 -z --branch`: branch headers, then one record
 * per change. Renames carry their source path as the next NUL field. */
export function parseStatusV2(output: string): ParsedStatus {
  const parsed: ParsedStatus = {
    head: null,
    branch: "",
    detached: false,
    upstream: null,
    ahead: 0,
    behind: 0,
    changes: [],
  };
  const parts = output.split("\0");
  const letter = (value: string | undefined) =>
    !value || value === "." ? " " : value;
  for (let index = 0; index < parts.length; index += 1) {
    const record = parts[index] ?? "";
    if (!record) continue;
    if (record.startsWith("# ")) {
      const header = statusFields(record, 3);
      const key = header?.[1];
      const value = header?.[2] ?? "";
      if (key === "branch.oid")
        parsed.head = value === "(initial)" ? null : value;
      else if (key === "branch.head") {
        parsed.detached = value === "(detached)";
        parsed.branch = parsed.detached ? "" : value;
      } else if (key === "branch.upstream") parsed.upstream = value;
      else if (key === "branch.ab") {
        const match = /^\+(\d+) -(\d+)$/.exec(value);
        if (match) {
          parsed.ahead = Number(match[1]);
          parsed.behind = Number(match[2]);
        }
      }
      continue;
    }
    if (record.startsWith("? ")) {
      parsed.changes.push({
        path: record.slice(2),
        indexStatus: "?",
        worktreeStatus: "?",
        untracked: true,
      });
      continue;
    }
    const type = record[0];
    const fields =
      type === "1"
        ? statusFields(record, 9)
        : type === "2"
          ? statusFields(record, 10)
          : type === "u"
            ? statusFields(record, 11)
            : null;
    const xy = fields?.[1] ?? "";
    const path = fields?.at(-1) ?? "";
    if (!fields || !path) continue;
    const change: SessionGitChange = {
      path,
      indexStatus: letter(xy[0]),
      worktreeStatus: letter(xy[1]),
      untracked: false,
    };
    if (type === "2") {
      index += 1;
      if (parts[index]) change.originalPath = parts[index];
    }
    parsed.changes.push(change);
  }
  return parsed;
}

/** `git diff --numstat -z`: `a\td\tpath\0`, or `a\td\t\0old\0new\0` for a
 * rename. Binary rows report `-` for both counts. */
function parseNumstat(output: string): Map<string, SessionGitLineCounts> {
  const counts = new Map<string, SessionGitLineCounts>();
  const parts = output.split("\0");
  for (let index = 0; index < parts.length; index += 1) {
    const record = parts[index] ?? "";
    const match = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(record);
    if (!match) continue;
    let path = match[3] ?? "";
    if (!path) {
      index += 2;
      path = parts[index] ?? "";
    }
    if (!path) continue;
    counts.set(
      path,
      match[1] === "-" || match[2] === "-"
        ? { binary: true }
        : {
            additions: Number.parseInt(match[1]!, 10),
            deletions: Number.parseInt(match[2]!, 10),
          },
    );
  }
  return counts;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export async function getGitStatus(
  sessionId: string,
  projectPath: string | null | undefined,
  graphMode: "all" | "current" | "none" = "all",
): Promise<SessionGitStatusResponse> {
  const empty: SessionGitStatusResponse = {
    sessionId,
    projectPath: projectPath ?? null,
    root: null,
    prefix: "",
    branch: "",
    head: null,
    detached: false,
    operation: null,
    branches: [],
    upstream: null,
    ahead: 0,
    behind: 0,
    changes: [],
    graph: [],
    unavailableReason: null,
  };
  if (!projectPath) {
    return { ...empty, unavailableReason: "Project directory is unavailable." };
  }

  // One wave of Git processes: every command here accepts the project
  // directory as its cwd, and status and diff paths are repository-relative.
  const [location, status, stagedNumstat, unstagedNumstat, branchList, graph] =
    await Promise.all([
      runGit(projectPath, [
        "rev-parse",
        "--show-toplevel",
        "--show-prefix",
        "--git-path",
        "MERGE_HEAD",
        "--git-path",
        "rebase-merge",
        "--git-path",
        "rebase-apply",
      ]),
      runGit(projectPath, [
        "status",
        "--porcelain=v2",
        "-z",
        "--branch",
        "--untracked-files=all",
      ]),
      runGit(projectPath, [
        "diff",
        "--cached",
        "--numstat",
        "-z",
        "-M",
        "--no-ext-diff",
      ]),
      runGit(projectPath, ["diff", "--numstat", "-z", "--no-ext-diff"]),
      runGit(projectPath, [
        "for-each-ref",
        "--count=500",
        "--sort=-committerdate",
        "--format=%(refname:short)",
        "refs/heads/",
      ]),
      graphMode === "none"
        ? Promise.resolve(null)
        : runGit(projectPath, [
            "log",
            "--graph",
            "--oneline",
            "--decorate",
            ...(graphMode === "current" ? [] : ["--all"]),
            "-14",
          ]),
    ]);
  const [root = "", prefix = "", mergeHead, rebaseMerge, rebaseApply] =
    location.exitCode === 0 ? location.stdout.split("\n") : [];
  if (!root) {
    return {
      ...empty,
      unavailableReason: "This directory is not a Git repository.",
    };
  }
  if (status.exitCode !== 0) {
    return {
      ...empty,
      root,
      prefix,
      unavailableReason: firstLine(
        status.stderr,
        "Git status is unavailable for this project.",
      ),
    };
  }
  const parsed = parseStatusV2(status.stdout);
  const exists = (path: string | undefined) =>
    path ? pathExists(resolve(projectPath, path)) : Promise.resolve(false);
  const [merging, rebasingMerge, rebasingApply] = await Promise.all([
    exists(mergeHead),
    exists(rebaseMerge),
    exists(rebaseApply),
  ]);
  const staged = parseNumstat(stagedNumstat.stdout);
  const unstaged = parseNumstat(unstagedNumstat.stdout);
  const names =
    branchList.exitCode === 0
      ? branchList.stdout.split("\n").filter(Boolean)
      : [];
  const { branch } = parsed;
  return {
    ...empty,
    root,
    prefix,
    branch,
    head: parsed.head,
    detached: parsed.detached,
    operation: merging
      ? "merge"
      : rebasingMerge || rebasingApply
        ? "rebase"
        : null,
    branches: branch
      ? [branch, ...names.filter((name) => name !== branch)]
      : names,
    upstream: parsed.detached ? null : parsed.upstream,
    ahead: parsed.ahead,
    behind: parsed.behind,
    changes: parsed.changes.map((change) => {
      const stagedCounts = staged.get(change.path);
      const unstagedCounts = unstaged.get(change.path);
      return {
        ...change,
        ...(stagedCounts ? { stagedCounts } : {}),
        ...(unstagedCounts ? { unstagedCounts } : {}),
      };
    }),
    graph:
      graph?.exitCode === 0
        ? graph.stdout.trimEnd().split("\n").filter(Boolean)
        : [],
  };
}

export class GitRouteError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 | 500,
  ) {
    super(message);
  }
}

const STALE_GRAPH = "Graph changed; refresh to continue.";

function encodeCursor(fingerprint: string, offset: number): string {
  return Buffer.from(
    JSON.stringify({ version: 1, fingerprint, offset }),
  ).toString("base64url");
}

function decodeCursor(
  value: string | undefined,
): { fingerprint: string; offset: number } | undefined {
  if (value === undefined || value === "") return undefined;
  if (value.length > 512 || !/^[A-Za-z0-9_-]+$/.test(value))
    throw new GitRouteError("Invalid graph cursor.", 400);
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (
      parsed?.version === 1 &&
      /^[a-f0-9]{64}$/.test(parsed.fingerprint) &&
      Number.isSafeInteger(parsed.offset) &&
      parsed.offset >= 1 &&
      parsed.offset <= MAX_GRAPH_OFFSET
    )
      return { fingerprint: parsed.fingerprint, offset: parsed.offset };
  } catch {
    // Reported below.
  }
  throw new GitRouteError("Invalid graph cursor.", 400);
}

async function readOrThrow(
  root: string,
  args: string[],
  allowMissing = false,
): Promise<string> {
  const result = await runGit(root, args);
  if (result.exitCode === 0) return result.stdout;
  if (allowMissing && result.exitCode === 1 && !result.stderr.trim()) return "";
  throw new GitRouteError(gitError(result, "Git history is unavailable."), 409);
}

/** Branch inventory, tags and HEAD: the fingerprint that ties pages together
 * and the decorations each commit row shows. */
async function graphSnapshot(cwd: string, branch: string | undefined) {
  const [raw, headOutput, tagsResult] = await Promise.all([
    readOrThrow(cwd, [
      "for-each-ref",
      "--sort=refname",
      "--format=%(refname)%00%(objectname)%00%(symref)",
      "refs/heads/",
      "refs/remotes/",
    ]),
    readOrThrow(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"], true),
    runGit(cwd, [
      "for-each-ref",
      "--sort=refname",
      `--count=${MAX_GRAPH_TAGS}`,
      "--format=%(refname)%00%(objectname)%00%(objecttype)%00%(*objectname)%00%(*objecttype)",
      "refs/tags/",
    ]),
  ]);
  const branches: SessionGitGraphBranch[] = [];
  for (const line of raw.split("\n")) {
    if (!line) continue;
    const [ref = "", hashFull = "", symref = ""] = line.split("\0");
    // `origin/HEAD` only aliases another remote branch.
    if (symref || !OID.test(hashFull)) continue;
    branches.push({
      ref,
      name: ref.replace(/^refs\/(heads|remotes)\//, ""),
      hashFull,
    });
  }
  const head = headOutput.trim();
  const rawTags =
    tagsResult.exitCode === 0 || tagsResult.truncated
      ? tagsResult.stdout.slice(0, tagsResult.stdout.lastIndexOf("\n") + 1)
      : "";
  const tags = rawTags.split("\n").flatMap((line) => {
    const [ref = "", object = "", type = "", peeled = "", peeledType = ""] =
      line.split("\0");
    const hashFull = peeled || object;
    // Annotated tags decorate the commit they peel to; tags of trees or
    // blobs have no row to decorate.
    if ((peeled ? peeledType : type) !== "commit" || !OID.test(hashFull))
      return [];
    return [{ name: `tag: ${ref.slice("refs/tags/".length)}`, hashFull }];
  });
  const fingerprint = createHash("sha256")
    .update(JSON.stringify({ cwd, branch, branches, rawTags, head }))
    .digest("hex");
  const selected =
    branch === undefined
      ? undefined
      : branches.find((item) => item.ref === branch);
  const tips =
    branch === undefined
      ? [
          ...new Set([
            ...branches.map((item) => item.hashFull),
            ...(head ? [head] : []),
          ]),
        ].sort()
      : selected
        ? [selected.hashFull]
        : [];
  const decorations = new Map<string, string[]>();
  for (const item of [...branches, ...tags]) {
    decorations.set(item.hashFull, [
      ...(decorations.get(item.hashFull) ?? []),
      item.name,
    ]);
  }
  if (head) decorations.set(head, ["HEAD", ...(decorations.get(head) ?? [])]);
  return { branches, fingerprint, tips, decorations, selected, head };
}

const LOG_FORMAT = "--format=%H%x00%P%x00%an%x00%ai%x00%s%x00%B%x00";

/** Git separates records with LF; only the next OID is trimmed, never a
 * message field. NUL framing keeps multiline messages intact. */
function parseLogEntries(
  output: string,
  decorations: Map<string, string[]>,
): SessionGitGraphEntry[] {
  const fields = output.split("\0");
  const entries: SessionGitGraphEntry[] = [];
  for (let index = 0; index + 5 < fields.length; index += 6) {
    const hashFull = fields[index]!.trim();
    const parents = fields[index + 1]!.split(" ").filter(Boolean);
    if (!OID.test(hashFull) || parents.some((parent) => !OID.test(parent)))
      throw new GitRouteError("Git returned unexpected history output.", 500);
    entries.push({
      hash: hashFull.slice(0, 7),
      hashFull,
      parents,
      author: fields[index + 2]!,
      date: fields[index + 3]!,
      subject: fields[index + 4]!,
      message: fields[index + 5]!,
      refs: decorations.get(hashFull) ?? [],
    });
  }
  return entries;
}

/** One page of the commit graph. The fingerprint is checked before and after
 * the read and stored in the cursor, so pages from two different histories are
 * never joined. Nothing is checked out or fetched. */
export async function getGitGraph(
  sessionId: string,
  projectPath: string | null | undefined,
  options: { branch?: string; cursor?: string; count?: number },
): Promise<SessionGitGraphResponse> {
  const empty: SessionGitGraphResponse = {
    sessionId,
    projectPath: projectPath ?? null,
    isRepo: false,
    root: null,
    entries: [],
    branches: [],
    hasMore: false,
    nextCursor: null,
    linear: false,
  };
  const branch = options.branch || undefined;
  if (
    branch !== undefined &&
    (branch.length > 1024 || !/^refs\/(heads|remotes)\/.+/.test(branch))
  )
    throw new GitRouteError("Expected a full local or remote branch ref.", 400);
  const count = options.count ?? 50;
  if (!Number.isSafeInteger(count) || count < 1)
    throw new GitRouteError("Invalid graph count.", 400);
  const limit = Math.min(count, 200);
  const cursor = decodeCursor(options.cursor);
  if (!projectPath) return empty;
  // Locate the repository while its refs are read; both work from the
  // project directory, which saves one sequential Git start.
  const [context, snapshot] = await Promise.all([
    repoContext(projectPath),
    graphSnapshot(projectPath, branch).catch((error: unknown) => error),
  ]);
  if (!context) {
    if (cursor) throw new GitRouteError(STALE_GRAPH, 409);
    return empty;
  }
  if (snapshot instanceof Error) throw snapshot;
  const before = snapshot as Awaited<ReturnType<typeof graphSnapshot>>;
  const { root } = context;
  if (cursor && cursor.fingerprint !== before.fingerprint)
    throw new GitRouteError(STALE_GRAPH, 409);
  if (branch !== undefined && !before.selected)
    throw new GitRouteError("Unknown graph branch.", 400);
  const linear =
    branch === undefined && before.branches.length > MAX_GRAPH_BRANCHES;
  const offset = cursor?.offset ?? 0;
  const tips = linear ? ["--branches", "--remotes", "HEAD"] : before.tips;
  let entries: SessionGitGraphEntry[] = [];
  if (tips.length && (linear ? before.head : true)) {
    const output = await readOrThrow(projectPath, [
      "log",
      "--topo-order",
      "--no-decorate",
      "--no-show-signature",
      "--encoding=UTF-8",
      `--max-count=${limit + 1}`,
      `--skip=${offset}`,
      LOG_FORMAT,
      ...tips,
      "--",
    ]);
    entries = parseLogEntries(
      output,
      linear ? new Map<string, string[]>() : before.decorations,
    );
  }
  const after = await graphSnapshot(projectPath, branch);
  if (after.fingerprint !== before.fingerprint)
    throw new GitRouteError(STALE_GRAPH, 409);
  const hasMore = entries.length > limit;
  if (hasMore && offset + limit > MAX_GRAPH_OFFSET)
    throw new GitRouteError("Graph history limit reached (10000).", 409);
  return {
    ...empty,
    isRepo: true,
    root,
    entries: entries.slice(0, limit),
    branches: linear ? [] : before.branches,
    hasMore,
    nextCursor: hasMore
      ? encodeCursor(before.fingerprint, offset + limit)
      : null,
    linear,
  };
}

async function requireCommit(root: string, hash: string): Promise<void> {
  if (!OID.test(hash))
    throw new GitRouteError("Expected a full commit hash.", 400);
  const type = await runGit(root, ["cat-file", "-t", hash]);
  if (type.exitCode !== 0 || type.stdout.trim() !== "commit")
    throw new GitRouteError("Commit not found in this repository.", 404);
}

const MISSING_COMMIT =
  /bad revision|unknown revision|not a valid object|expected commit/i;

/** Full patch of one commit; merges show their first-parent diff so a history
 * click always has content. */
export async function getCommitPatch(
  sessionId: string,
  projectPath: string,
  hash: string,
): Promise<SessionGitPatchResponse> {
  if (!OID.test(hash))
    throw new GitRouteError("Expected a full commit hash.", 400);
  // `^{commit}` makes Git refuse trees, blobs and tags in one start.
  const result = await runGit(
    projectPath,
    [
      "show",
      "--no-ext-diff",
      "--no-color",
      "--format=",
      "-m",
      "--first-parent",
      "--find-renames",
      `${hash}^{commit}`,
      "--",
    ],
    { maxBytes: MAX_PATCH_BYTES, timeoutMs: 30_000 },
  );
  if (result.exitCode !== 0 && !result.truncated) {
    if (MISSING_COMMIT.test(result.stderr))
      throw new GitRouteError("Commit not found in this repository.", 404);
    throw new GitRouteError(gitError(result, "Commit diff failed."), 409);
  }
  return {
    sessionId,
    diff: result.stdout,
    truncated: result.truncated,
  };
}

/** One changed file's patch on one side: the index against HEAD (staged), the
 * worktree against the index, or an untracked file as a full addition. Only
 * paths Git currently lists as changed are read. */
export async function getFilePatch(
  sessionId: string,
  projectPath: string,
  path: string,
  staged: boolean,
): Promise<SessionGitPatchResponse> {
  const status = await getGitStatus(sessionId, projectPath, "none");
  if (status.unavailableReason || !status.root)
    throw new GitRouteError(
      status.unavailableReason ?? "Git status is unavailable.",
      409,
    );
  const change = status.changes.find((entry) => entry.path === path);
  if (!change)
    throw new GitRouteError(
      "This file is no longer changed in this project.",
      409,
    );
  const args = change.untracked
    ? [
        "diff",
        "--no-index",
        "--no-ext-diff",
        "--no-color",
        "--",
        "/dev/null",
        path,
      ]
    : [
        "diff",
        "--no-ext-diff",
        "--no-color",
        "-U3",
        "--find-renames",
        ...(staged ? ["--cached"] : []),
        "--",
        ...(change.originalPath && staged ? [change.originalPath] : []),
        path,
      ];
  const result = await runGit(status.root, args, {
    maxBytes: MAX_PATCH_BYTES,
    timeoutMs: 30_000,
  });
  // `diff --no-index` exits 1 when the files differ, which they always do.
  const ok =
    result.exitCode === 0 ||
    (change.untracked && result.exitCode === 1) ||
    result.truncated;
  if (!ok) throw new GitRouteError(gitError(result, "Git diff failed."), 409);
  return { sessionId, diff: result.stdout, truncated: result.truncated };
}

async function headExists(root: string): Promise<boolean> {
  const result = await runGit(root, [
    "rev-parse",
    "--verify",
    "--quiet",
    "HEAD",
  ]);
  return result.exitCode === 0;
}

/** Run one Git action. Paths and branches must come from the current status;
 * commit hashes must name a commit. Destructive actions are confirmed by the
 * web app before they are sent. */
async function applyGitAction(
  sessionId: string,
  projectPath: string,
  request: SessionGitActionRequest,
): Promise<void> {
  const status = await getGitStatus(sessionId, projectPath, "none");
  if (status.unavailableReason || !status.root)
    throw new GitRouteError(
      status.unavailableReason ?? "Git status is unavailable.",
      409,
    );
  const root = status.root;
  const run = async (
    args: string[],
    fallback: string,
    timeoutMs?: number,
  ): Promise<void> => {
    const result = await runGit(root, args, { timeoutMs });
    if (result.exitCode !== 0)
      throw new GitRouteError(gitError(result, fallback), 409);
  };
  switch (request.action) {
    case "commit": {
      const message = request.message?.trim() ?? "";
      if (!message) throw new GitRouteError("Commit message is required.", 400);
      return run(["commit", "-m", message], "Git commit failed.");
    }
    case "pull":
      return run(["pull", "--ff-only"], "Pull failed.", NETWORK_TIMEOUT_MS);
    case "push":
      return run(["push"], "Push failed.", NETWORK_TIMEOUT_MS);
    case "checkout": {
      const branch = request.branch?.trim() ?? "";
      if (!branch || !status.branches?.includes(branch))
        throw new GitRouteError("Choose an existing local branch.", 400);
      if (branch === status.branch) return;
      return run(["checkout", branch, "--"], "Branch switch failed.");
    }
    case "revert":
    case "cherry-pick": {
      const hash = request.hash?.trim() ?? "";
      await requireCommit(root, hash);
      return request.action === "revert"
        ? run(["revert", "--no-edit", hash], "Revert failed.")
        : run(["cherry-pick", hash], "Cherry-pick failed.");
    }
    case "stage":
    case "unstage":
    case "discard": {
      const paths = [
        ...new Set(
          (request.paths ?? [])
            .filter((path) => typeof path === "string" && path.trim())
            .map((path) => path.trim()),
        ),
      ];
      if (paths.length === 0)
        throw new GitRouteError("Select at least one changed file.", 400);
      const changes = new Map(
        status.changes.map((change) => [change.path, change]),
      );
      if (paths.some((path) => !changes.has(path)))
        throw new GitRouteError(
          "A selected file is no longer changed in this project.",
          409,
        );
      if (request.action === "stage")
        return run(["add", "-A", "--", ...paths], "Git action failed.");
      if (request.action === "unstage")
        return (await headExists(root))
          ? run(["reset", "-q", "--", ...paths], "Git action failed.")
          : run(
              ["rm", "--cached", "-q", "-r", "--", ...paths],
              "Git action failed.",
            );
      if (paths.some((path) => changes.get(path)?.untracked))
        throw new GitRouteError(
          "Untracked files have nothing to discard.",
          400,
        );
      return run(["checkout", "--", ...paths], "Discard failed.");
    }
    default:
      throw new GitRouteError("Unknown Git action.", 400);
  }
}

function fail(c: Context, message: string, status: 400 | 404 | 409 | 500) {
  return c.json({ error: message }, status);
}

export function registerGitWorkspaceRoutes(
  app: Hono,
  options: {
    resolveSessionProjectPath: (
      sessionId: string,
    ) => Promise<string | null | undefined>;
    resolveWorkflowProjectPath: (
      workflowKey: string,
    ) => Promise<string | null | undefined>;
    workflowRouteUnavailable: (headers: Headers) => boolean;
    onChanged?: (
      projectPath: string,
      key: string,
      scope: "sessions" | "workflow-project",
    ) => void;
  },
): void {
  const registerScope = (
    scope: "sessions" | "workflow-project",
    resolvePath: (key: string) => Promise<string | null | undefined>,
    param: "id" | "key",
  ) => {
    const base = `/${scope}/:${param}/git` as const;
    /** Resolve the scope's project, or answer the request with the reason. */
    const target = async (
      c: Context,
    ): Promise<
      | { ok: true; key: string; projectPath: string | null }
      | { ok: false; response: Response }
    > => {
      if (
        scope === "workflow-project" &&
        options.workflowRouteUnavailable(c.req.raw.headers)
      ) {
        return {
          ok: false,
          response: fail(
            c,
            "Workflow pane is unavailable in remote mode.",
            409,
          ),
        };
      }
      const key = c.req.param(param)?.trim() ?? "";
      if (!key)
        return {
          ok: false,
          response: fail(c, "Project identifier is required.", 400),
        };
      const projectPath = await resolvePath(key);
      if (projectPath === undefined)
        return { ok: false, response: fail(c, "Session not found.", 404) };
      return { ok: true, key, projectPath };
    };
    const handle = async (
      c: Context,
      work: (key: string, projectPath: string | null) => Promise<Response>,
    ): Promise<Response> => {
      const resolved = await target(c);
      if (!resolved.ok) return resolved.response;
      try {
        return await work(resolved.key, resolved.projectPath);
      } catch (error) {
        if (error instanceof GitRouteError)
          return fail(c, error.message, error.status);
        throw error;
      }
    };
    const requireProject = (projectPath: string | null): string => {
      if (!projectPath)
        throw new GitRouteError("Project directory is unavailable.", 409);
      return projectPath;
    };

    app.get(`${base}/status`, (c) =>
      handle(c, async (key, projectPath) => {
        const graph = c.req.query("graph");
        return c.json(
          await getGitStatus(
            key,
            projectPath,
            graph === "current" ? "current" : graph === "none" ? "none" : "all",
          ),
        );
      }),
    );
    app.get(`${base}/graph`, (c) =>
      handle(c, async (key, projectPath) => {
        const count = c.req.query("count");
        return c.json(
          await getGitGraph(key, projectPath, {
            branch: c.req.query("branch") || undefined,
            cursor: c.req.query("cursor") || undefined,
            count: count ? Number(count) : undefined,
          }),
        );
      }),
    );
    app.get(`${base}/commit`, (c) =>
      handle(c, async (key, projectPath) =>
        c.json(
          await getCommitPatch(
            key,
            requireProject(projectPath),
            c.req.query("hash")?.trim() ?? "",
          ),
        ),
      ),
    );
    app.get(`${base}/file-diff`, (c) =>
      handle(c, async (key, projectPath) => {
        const path = c.req.query("path")?.trim() ?? "";
        if (!path) throw new GitRouteError("A changed file is required.", 400);
        return c.json(
          await getFilePatch(
            key,
            requireProject(projectPath),
            path,
            c.req.query("staged") === "1",
          ),
        );
      }),
    );
    app.post(`${base}/action`, (c) =>
      handle(c, async (key, projectPath) => {
        const project = requireProject(projectPath);
        let request: SessionGitActionRequest;
        try {
          request = await c.req.json<SessionGitActionRequest>();
        } catch {
          throw new GitRouteError("Invalid Git action.", 400);
        }
        if (!request || typeof request.action !== "string")
          throw new GitRouteError("Invalid Git action.", 400);
        try {
          await applyGitAction(key, project, request);
          options.onChanged?.(project, key, scope);
        } catch (error) {
          // A failed pull, revert or cherry-pick can still leave the checkout
          // changed (conflicts), so every client refreshes after Git ran.
          if (error instanceof GitRouteError && error.status === 409)
            options.onChanged?.(project, key, scope);
          throw error;
        }
        return c.json({
          ok: true,
          status: await getGitStatus(key, project, "none"),
        });
      }),
    );
  };

  registerScope("sessions", options.resolveSessionProjectPath, "id");
  registerScope("workflow-project", options.resolveWorkflowProjectPath, "key");
}
