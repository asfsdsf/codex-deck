import { execFile } from "node:child_process";
import { constants } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  readlink,
  realpath,
  symlink,
} from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { isPathWithinDirectory } from "./path-utils";
import {
  assertWorkingDirectory,
  CodexWorkspaceError,
} from "./codex-working-directory";

const DISABLED_HOOKS_PATH = process.platform === "win32" ? "NUL" : "/dev/null";
const INHERITED_GIT_ENV = [
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_CEILING_DIRECTORIES",
  "GIT_CONFIG",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT",
  "GIT_OBJECT_DIRECTORY",
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_GRAFT_FILE",
  "GIT_INDEX_FILE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_REPLACE_REF_BASE",
  "GIT_PREFIX",
  "GIT_SHALLOW_FILE",
  "GIT_COMMON_DIR",
];

function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of INHERITED_GIT_ENV) delete env[name];
  env.GIT_LFS_SKIP_SMUDGE = "1";
  env.GIT_TERMINAL_PROMPT = "0";
  return env;
}

export async function runGit(
  cwd: string,
  args: string[],
  options: { allowStatus1?: boolean; input?: Buffer } = {},
): Promise<Buffer> {
  return new Promise((resolvePromise, reject) => {
    const child = execFile(
      "git",
      [
        "-c",
        "safe.bareRepository=explicit",
        "-c",
        `core.hooksPath=${DISABLED_HOOKS_PATH}`,
        "-c",
        "core.fsmonitor=",
        "-c",
        "attr.tree=",
        "-c",
        "core.attributesFile=",
        ...args,
      ],
      {
        cwd,
        env: gitEnv(),
        encoding: "buffer",
        maxBuffer: 16 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (!error) return resolvePromise(stdout);
        if (options.allowStatus1 && (error as { code?: unknown }).code === 1)
          return resolvePromise(Buffer.alloc(0));
        const detail = stderr?.toString().trim() || error.message;
        reject(new Error(`git command failed: ${detail}`));
      },
    );
    // git apply reads binary patches from stdin. Its exit status reports a
    // rejected patch even when Git closes the pipe before reading it all.
    child.stdin?.on("error", (error) => {
      if ((error as NodeJS.ErrnoException).code !== "EPIPE") reject(error);
    });
    child.stdin?.end(options.input);
  });
}

export async function gitText(cwd: string, args: string[]): Promise<string> {
  return (await runGit(cwd, args)).toString("utf8").trim();
}

/** Working-tree operations disable configured clean/smudge/process filters. */
async function filterOverrides(cwd: string): Promise<string[]> {
  const output = await runGit(
    cwd,
    ["config", "--null", "--name-only", "--get-regexp", "^filter\\."],
    { allowStatus1: true },
  );
  const drivers = new Set<string>();
  for (const name of output.toString("utf8").split("\0")) {
    const match = /^filter\.(.+)\.(clean|smudge|process|required)$/.exec(name);
    if (match?.[1]) drivers.add(match[1]);
  }
  return [...drivers].flatMap((driver) => [
    "-c",
    `filter.${driver}.process=`,
    "-c",
    `filter.${driver}.clean=`,
    "-c",
    `filter.${driver}.smudge=`,
    "-c",
    `filter.${driver}.required=false`,
  ]);
}

export async function workingTreeGit(
  cwd: string,
  args: string[],
  input?: Buffer,
): Promise<Buffer> {
  return runGit(cwd, [...(await filterOverrides(cwd)), ...args], { input });
}

export async function repositoryRoot(cwd: string): Promise<string> {
  try {
    return await realpath(await gitText(cwd, ["rev-parse", "--show-toplevel"]));
  } catch {
    throw new CodexWorkspaceError(
      "Managed worktrees require a local Git repository.",
    );
  }
}

/** Fully qualified refs keep a local branch and a remote with the same name distinct. */
export interface SessionBranches {
  root: string;
  head: string | null;
  currentRef: string | null;
  branches: string[];
  hasChanges: boolean;
}

/** No checkout option means use the project directory unchanged. */
export type SessionCheckout =
  | { mode: "worktree"; ref: string; includeChanges: boolean }
  | { mode: "local"; ref: string; expectedRef: string | null };

export function parseSessionCheckout(value: unknown): SessionCheckout {
  const input = value as Partial<SessionCheckout> | null;
  if (typeof input?.ref === "string" && input.ref.length > 0) {
    if (input.mode === "worktree" && typeof input.includeChanges === "boolean")
      return {
        mode: input.mode,
        ref: input.ref,
        includeChanges: input.includeChanges,
      };
    if (
      input.mode === "local" &&
      (input.expectedRef === null || typeof input.expectedRef === "string")
    )
      return {
        mode: input.mode,
        ref: input.ref,
        expectedRef: input.expectedRef,
      };
  }
  throw new CodexWorkspaceError("Choose a project checkout and a branch.");
}

/** Read-only, including on a fresh Git repository with an unborn branch. */
export async function readSessionBranches(
  cwd: string,
): Promise<SessionBranches | null> {
  await assertWorkingDirectory(cwd);
  const root = await repositoryRoot(cwd).catch(() => null);
  if (!root) return null;
  const [refs, current, head, changes] = await Promise.all([
    gitText(root, [
      "for-each-ref",
      "--sort=-committerdate",
      "--format=%(refname)%00%(symref)",
      "refs/heads/",
      "refs/remotes/",
    ]),
    runGit(root, ["symbolic-ref", "--quiet", "HEAD"], { allowStatus1: true }),
    runGit(root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], {
      allowStatus1: true,
    }),
    workingTreeGit(root, [
      "--no-optional-locks",
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=normal",
    ]),
  ]);
  const branches = refs
    .split("\n")
    .filter((line) => line.endsWith("\0"))
    .map((line) => line.slice(0, -1));
  return {
    root,
    currentRef: current.toString().trim() || null,
    head: head.toString().trim() || null,
    branches,
    hasChanges: changes.length > 0,
  };
}

/** Never switch the original checkout to create a worktree. Only explicit
 * Local branch changes reach this function, and only on a clean checkout. */
export async function switchLocalBranch(
  cwd: string,
  choice: Extract<SessionCheckout, { mode: "local" }>,
): Promise<void> {
  const state = await readSessionBranches(cwd);
  if (
    !state ||
    !choice.ref.startsWith("refs/heads/") ||
    !state.branches.includes(choice.ref)
  )
    throw new CodexWorkspaceError("Choose an existing local branch.");
  if (state.currentRef === choice.ref) return;
  if (state.currentRef !== choice.expectedRef)
    throw new CodexWorkspaceError(
      "The project branch changed. Refresh the branches and try again.",
      409,
    );
  if (state.hasChanges || !state.head)
    throw new CodexWorkspaceError(
      "Save your local changes or choose Worktree to keep this checkout intact.",
      409,
    );
  const prefix = relative(state.root, await realpath(cwd));
  if (
    prefix &&
    !(
      await runGit(state.root, [
        "--literal-pathspecs",
        "ls-tree",
        "-d",
        "-z",
        choice.ref,
        "--",
        prefix,
      ])
    ).length
  )
    throw new CodexWorkspaceError(
      "This project folder is missing from the selected branch.",
    );
  try {
    await workingTreeGit(state.root, [
      "switch",
      "--no-guess",
      "--no-overwrite-ignore",
      "--no-recurse-submodules",
      "--",
      choice.ref.slice("refs/heads/".length),
    ]);
  } catch (error) {
    throw new CodexWorkspaceError(
      error instanceof Error ? error.message : String(error),
      409,
    );
  }
}

/** Check each parent before creating the next one. A recursive mkdir can
 * otherwise follow a symlink out of the checkout before we inspect it. */
async function prepareUntrackedParents(
  root: string,
  name: string,
  prepared: Set<string>,
) {
  let dir = root;
  for (const part of name.split("/").slice(0, -1)) {
    dir = join(dir, part);
    if (prepared.has(dir)) continue;
    try {
      await mkdir(dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (!(await lstat(dir)).isDirectory())
        throw new CodexWorkspaceError(
          "An untracked file would be copied through a link.",
        );
    }
    prepared.add(dir);
  }
}

/** Replay staged and unstaged edits separately in a brand-new, detached
 * checkout. The source index and worktree are never modified or stashed. */
export async function copyWorkingChanges(
  source: string,
  checkout: string,
  head: string,
) {
  const flags = [
    "--binary",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--src-prefix=a/",
    "--dst-prefix=b/",
  ];
  for (const staged of [true, false]) {
    const patch = await workingTreeGit(source, [
      "--no-optional-locks",
      "diff",
      ...flags,
      ...(staged ? ["--cached", head] : []),
      "--",
    ]);
    if (patch.length)
      await workingTreeGit(
        checkout,
        ["apply", "--whitespace=nowarn", ...(staged ? ["--index"] : []), "-"],
        patch,
      );
  }
  const files = await runGit(source, [
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
  ]);
  const prepared = new Set<string>();
  for (const name of files.toString("utf8").split("\0")) {
    if (!name || name.endsWith("/")) continue;
    const from = join(source, name);
    const to = join(checkout, name);
    if (
      !isPathWithinDirectory(from, source) ||
      !isPathWithinDirectory(to, checkout)
    )
      throw new CodexWorkspaceError(
        "An untracked file is outside the project.",
      );
    const metadata = await lstat(from);
    // Do not descend into nested repositories, copy devices, follow links
    // into other directories, or overwrite files in the new checkout.
    if (!metadata.isFile() && !metadata.isSymbolicLink()) continue;
    if (!isPathWithinDirectory(await realpath(dirname(from)), source))
      throw new CodexWorkspaceError(
        "An untracked file is outside the project.",
      );
    await prepareUntrackedParents(checkout, name, prepared);
    if (metadata.isSymbolicLink()) await symlink(await readlink(from), to);
    else await copyFile(from, to, constants.COPYFILE_EXCL);
  }
}
