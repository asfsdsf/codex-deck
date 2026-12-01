import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  sameCommit,
  type SourceCommit,
  type SourceUpdateCheck,
  type SpriteCubbySource,
} from "./types";

/**
 * Where SpriteCubby's code comes from, made ready to run.
 *
 * - A **folder** is used as it is. Codex Deck never edits it: it only builds a
 *   checkout that has not been built yet, and only when the user asks, since
 *   another office may be running from that same `dist/`.
 * - A **Git repository** is cloned into this plugin's own folder and checked
 *   out at the branch, tag or commit; Codex Deck builds it whenever the
 *   checked-out commit changes.
 */

export interface PreparedSource {
  dir: string;
  /** The checked-out commit (short), or null for a folder that is not a repository. */
  commit: string | null;
}

export interface PrepareOptions {
  source: SpriteCubbySource;
  /** This plugin's data folder; clones go under `sources/`. */
  pluginDataDir: string;
  log(line: string): void;
  phase(phase: "preparing" | "building", message: string): void;
  signal: AbortSignal;
  /** Fetch the repository again (a Git source) before checking out. */
  update?: boolean;
  /** Build even when the checkout looks built. */
  rebuild?: boolean;
}

/** Thrown for a folder that has no build yet; the UI offers Build. */
export class NeedsBuildError extends Error {
  readonly code = "needs-build";
}

const BUILD_STAMP = ".codex-deck-build.json";

export function isBuilt(dir: string): boolean {
  return (
    existsSync(join(dir, "dist", "server", "index.js")) &&
    existsSync(join(dir, "dist", "web", "index.html"))
  );
}

function assertCheckout(dir: string): void {
  let name: unknown;
  try {
    name = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).name;
  } catch {
    throw new Error(
      `${dir} has no package.json; choose a SpriteCubby checkout.`,
    );
  }
  if (name !== "spritecubby")
    throw new Error(
      `${dir} is not a SpriteCubby checkout (its package is "${String(name)}").`,
    );
}

/** Run a command, streaming its output to `log`; rejects with its last lines. */
export function run(
  command: string,
  args: string[],
  options: {
    cwd: string;
    log(line: string): void;
    signal: AbortSignal;
    env?: NodeJS.ProcessEnv;
  },
): Promise<string> {
  return new Promise((resolve, reject) => {
    if (options.signal.aborted) {
      reject(new Error("Canceled"));
      return;
    }
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      stdio: ["ignore", "pipe", "pipe"],
      shell: process.platform === "win32",
    });
    let output = "";
    let pending = "";
    const onData = (chunk: Buffer) => {
      const textChunk = chunk.toString("utf8");
      output = (output + textChunk).slice(-16_000);
      pending += textChunk;
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() ?? "";
      for (const line of lines) if (line.trim()) options.log(line);
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    const abort = () => child.kill("SIGTERM");
    options.signal.addEventListener("abort", abort, { once: true });
    child.on("error", (error) => {
      options.signal.removeEventListener("abort", abort);
      reject(new Error(`${command} could not start: ${error.message}`));
    });
    child.on("close", (code) => {
      options.signal.removeEventListener("abort", abort);
      if (pending.trim()) options.log(pending);
      if (options.signal.aborted) reject(new Error("Canceled"));
      else if (code === 0) resolve(output);
      else {
        const tail = output.trim().split(/\r?\n/).slice(-6).join("\n");
        reject(
          new Error(
            `${command} ${args[0] ?? ""} exited with ${code}${tail ? `:\n${tail}` : ""}`,
          ),
        );
      }
    });
  });
}

const npm = process.platform === "win32" ? "npm.cmd" : "npm";

/** `npm install` (or `npm ci` in a clone of ours) and `npm run build`. */
async function build(
  dir: string,
  options: PrepareOptions,
  clean: boolean,
): Promise<void> {
  const quiet = ["--no-audit", "--no-fund"];
  const hasLock = existsSync(join(dir, "package-lock.json"));
  options.phase("building", "Installing SpriteCubby's dependencies…");
  options.log(`$ npm ${clean && hasLock ? "ci" : "install"}`);
  await run(npm, [clean && hasLock ? "ci" : "install", ...quiet], {
    cwd: dir,
    log: options.log,
    signal: options.signal,
  });
  options.phase("building", "Building SpriteCubby…");
  options.log("$ npm run build");
  await run(npm, ["run", "build"], {
    cwd: dir,
    log: options.log,
    signal: options.signal,
  });
}

async function git(
  args: string[],
  cwd: string,
  signal: AbortSignal,
): Promise<string> {
  return (
    await run("git", args, {
      cwd,
      log: () => undefined,
      signal,
      env: { GIT_TERMINAL_PROMPT: "0" },
    })
  ).trim();
}

async function resolveRef(
  dir: string,
  ref: string,
  signal: AbortSignal,
): Promise<string | null> {
  const candidates = ref
    ? [`refs/remotes/origin/${ref}`, `refs/tags/${ref}`, ref]
    : ["refs/remotes/origin/HEAD"];
  for (const candidate of candidates) {
    try {
      return await git(
        ["rev-parse", "--verify", "--quiet", `${candidate}^{commit}`],
        dir,
        signal,
      );
    } catch {
      // try the next spelling
    }
  }
  return null;
}

/** The folder a repository URL is cloned into. */
export function cloneDir(pluginDataDir: string, url: string): string {
  return join(
    pluginDataDir,
    "sources",
    createHash("sha256").update(url).digest("hex").slice(0, 16),
  );
}

async function prepareGit(
  source: Extract<SpriteCubbySource, { kind: "git" }>,
  options: PrepareOptions,
): Promise<PreparedSource> {
  const dir = cloneDir(options.pluginDataDir, source.url);
  let fetched = false;
  if (!existsSync(join(dir, ".git"))) {
    options.phase("preparing", `Cloning ${source.url}…`);
    options.log(`$ git clone ${source.url}`);
    const staging = `${dir}.cloning`;
    await rm(staging, { recursive: true, force: true });
    await mkdir(dirname(dir), { recursive: true });
    await run("git", ["clone", "--no-checkout", source.url, staging], {
      cwd: dirname(dir),
      log: options.log,
      signal: options.signal,
      env: { GIT_TERMINAL_PROMPT: "0" },
    });
    await rename(staging, dir);
    fetched = true;
  } else if (options.update) {
    options.phase("preparing", "Fetching the latest SpriteCubby…");
    options.log("$ git fetch --tags --prune origin");
    await run("git", ["fetch", "--tags", "--prune", "origin"], {
      cwd: dir,
      log: options.log,
      signal: options.signal,
      env: { GIT_TERMINAL_PROMPT: "0" },
    });
    fetched = true;
  }
  let commit = await resolveRef(dir, source.ref, options.signal);
  if (!commit && !fetched) {
    // A branch or tag made after the clone: fetch once and look again.
    options.phase(
      "preparing",
      `Looking for ${source.ref || "the default branch"}…`,
    );
    await run("git", ["fetch", "--tags", "origin"], {
      cwd: dir,
      log: options.log,
      signal: options.signal,
      env: { GIT_TERMINAL_PROMPT: "0" },
    });
    commit = await resolveRef(dir, source.ref, options.signal);
  }
  if (!commit)
    throw new Error(
      `The repository has no branch, tag or commit "${source.ref}".`,
    );
  const head = await git(
    ["rev-parse", "--verify", "--quiet", "HEAD"],
    dir,
    options.signal,
  ).catch(() => "");
  // A fresh `--no-checkout` clone has HEAD on its branch (often at this very
  // commit) and no files yet; checkouts made here always detach.
  const onBranch = await git(
    ["symbolic-ref", "--quiet", "HEAD"],
    dir,
    options.signal,
  ).then(
    () => true,
    () => false,
  );
  if (head !== commit || onBranch) {
    options.phase("preparing", `Checking out ${commit.slice(0, 10)}…`);
    options.log(`$ git checkout --detach ${commit.slice(0, 10)}`);
    await git(
      [
        "-c",
        "advice.detachedHead=false",
        "checkout",
        "--force",
        "--detach",
        commit,
      ],
      dir,
      options.signal,
    );
  }
  assertCheckout(dir);
  const stampFile = join(dir, BUILD_STAMP);
  const stamp = await readFile(stampFile, "utf8")
    .then((text) => JSON.parse(text) as { commit?: string })
    .catch(() => null);
  if (options.rebuild || stamp?.commit !== commit || !isBuilt(dir)) {
    await build(dir, options, true);
    await writeFile(
      stampFile,
      `${JSON.stringify({ commit, builtAt: new Date().toISOString() })}\n`,
    );
  }
  return { dir, commit: commit.slice(0, 10) };
}

async function preparePath(
  source: Extract<SpriteCubbySource, { kind: "path" }>,
  options: PrepareOptions,
): Promise<PreparedSource> {
  const dir = source.path;
  options.phase("preparing", "Checking the SpriteCubby folder…");
  if (!existsSync(dir)) throw new Error(`${dir} does not exist.`);
  assertCheckout(dir);
  if (options.rebuild) await build(dir, options, false);
  else if (!isBuilt(dir))
    throw new NeedsBuildError(
      `${dir} has not been built yet. Choose Build to run npm install and npm run build in it.`,
    );
  const commit = existsSync(join(dir, ".git"))
    ? await git(["rev-parse", "--short=10", "HEAD"], dir, options.signal).catch(
        () => null,
      )
    : null;
  return { dir, commit };
}

export function prepareSource(
  options: PrepareOptions,
): Promise<PreparedSource> {
  return options.source.kind === "git"
    ? prepareGit(options.source, options)
    : preparePath(options.source, options);
}

/*
 * Check for updates: what the office runs against what an Update (a Git
 * source) or a Build (a folder) would run, without changing anything the
 * office uses. A folder is only read. A clone fetches the tip into a ref of
 * its own (`refs/codex-deck/update-check`), never `origin/*`, so a plain
 * Restart keeps running the commit it has.
 */

export type SourceCheckResult = Omit<SourceUpdateCheck, "checkedAt" | "source">;

export interface CheckOptions {
  source: SpriteCubbySource;
  /** This plugin's data folder (where clones are). */
  pluginDataDir: string;
  /** The commit (short) the office runs, when it runs. */
  running: string | null;
  signal: AbortSignal;
}

const CHECK_REF = "refs/codex-deck/update-check";
const MAX_LISTED_COMMITS = 20;
const SHORT = 10;
const FIELD = "\u001f";

function readVersion(text: string | null): string | null {
  if (!text) return null;
  try {
    const version = (JSON.parse(text) as { version?: unknown }).version;
    return typeof version === "string" && version.trim()
      ? version.trim()
      : null;
  } catch {
    return null;
  }
}

async function commitInfo(
  dir: string,
  rev: string,
  signal: AbortSignal,
): Promise<{ hash: string; subject: string; date: string } | null> {
  const line = await git(
    [
      "log",
      "-1",
      `--abbrev=${SHORT}`,
      `--format=%h${FIELD}%s${FIELD}%cI`,
      rev,
      "--",
    ],
    dir,
    signal,
  ).catch(() => "");
  if (!line) return null;
  const [hash = "", subject = "", date = ""] = line.split(FIELD);
  return { hash, subject, date };
}

/** The commits `tip` has that `base` lacks (and the other way), when both are here. */
async function compareCommits(
  dir: string,
  base: string,
  tip: string,
  signal: AbortSignal,
): Promise<Pick<SourceCheckResult, "commits" | "behind" | "ahead">> {
  const unknown = { commits: [], behind: null, ahead: null };
  // Fails (unknown) when `base` is not in this repository.
  const counts = await git(
    ["rev-list", "--left-right", "--count", `${tip}...${base}`, "--"],
    dir,
    signal,
  ).catch(() => "");
  const [behind, ahead] = counts.split(/\s+/).map(Number);
  if (!Number.isInteger(behind) || !Number.isInteger(ahead)) return unknown;
  const log = behind
    ? await git(
        [
          "log",
          `--max-count=${MAX_LISTED_COMMITS}`,
          `--abbrev=${SHORT}`,
          `--format=%h${FIELD}%s${FIELD}%cI`,
          `${base}..${tip}`,
          "--",
        ],
        dir,
        signal,
      )
    : "";
  const commits: SourceCommit[] = log
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [hash = "", subject = "", date = ""] = line.split(FIELD);
      return { hash, subject, date };
    });
  return { commits, behind: behind!, ahead: ahead! };
}

async function checkPath(
  source: Extract<SpriteCubbySource, { kind: "path" }>,
  options: CheckOptions,
): Promise<SourceCheckResult> {
  const dir = source.path;
  if (!existsSync(dir)) throw new Error(`${dir} does not exist.`);
  assertCheckout(dir);
  const version = readVersion(
    await readFile(join(dir, "package.json"), "utf8").catch(() => null),
  );
  const base: SourceCheckResult = {
    current: options.running,
    currentKind: options.running ? "running" : null,
    latest: { commit: null, version, subject: null, date: null },
    commits: [],
    behind: null,
    ahead: null,
    updateAvailable: null,
    pinned: false,
    dirty: false,
    note: null,
  };
  // Only this folder's own repository counts, not one it sits inside.
  if (!existsSync(join(dir, ".git")))
    return {
      ...base,
      note: "This folder is not a Git checkout, so there are no commits to compare. Build and restart runs the code as it is now.",
    };
  const head = await git(
    ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
    dir,
    options.signal,
  ).catch(() => "");
  if (!head)
    return { ...base, note: "This checkout has no commits to compare yet." };
  const info = await commitInfo(dir, head, options.signal);
  // `--no-optional-locks`: look without refreshing the folder's index.
  const changes = await git(
    ["--no-optional-locks", "status", "--porcelain", "--untracked-files=no"],
    dir,
    options.signal,
  ).catch(() => "");
  const compared = options.running
    ? await compareCommits(dir, options.running, head, options.signal)
    : { commits: [], behind: null, ahead: null };
  return {
    ...base,
    latest: {
      commit: info?.hash ?? head.slice(0, SHORT),
      version,
      subject: info?.subject ?? null,
      date: info?.date ?? null,
    },
    ...compared,
    updateAvailable: options.running
      ? !sameCommit(options.running, head)
      : null,
    dirty: changes.length > 0,
    note: options.running
      ? null
      : "The office is not running, so there is nothing to compare the folder with.",
  };
}

/** What Update would check out: the tip of the branch or tag, read from the remote. */
async function remoteTip(
  source: Extract<SpriteCubbySource, { kind: "git" }>,
  remote: string,
  cwd: string,
  signal: AbortSignal,
): Promise<{ ref: string | null; tip: string | null; pinned: boolean }> {
  if (!source.ref) {
    const out = await git(
      ["ls-remote", "--symref", remote, "HEAD"],
      cwd,
      signal,
    );
    let ref: string | null = null;
    let tip: string | null = null;
    for (const line of out.split("\n")) {
      const [left = "", name = ""] = line.split("\t");
      if (name.trim() !== "HEAD") continue;
      if (left.startsWith("ref: ")) ref = left.slice(5).trim();
      else tip = left.trim();
    }
    if (!tip) throw new Error("The repository has no default branch.");
    return { ref: ref ?? "HEAD", tip, pinned: false };
  }
  const head = `refs/heads/${source.ref}`;
  const tag = `refs/tags/${source.ref}`;
  const out = await git(
    ["ls-remote", remote, head, tag, `${tag}^{}`],
    cwd,
    signal,
  );
  const refs = new Map<string, string>();
  for (const line of out.split("\n")) {
    const [sha = "", name = ""] = line.split("\t");
    if (sha && name) refs.set(name.trim(), sha.trim());
  }
  // The same order as a checkout: a branch, then a tag, then a commit.
  if (refs.has(head)) return { ref: head, tip: refs.get(head)!, pinned: false };
  if (refs.has(tag))
    return {
      ref: tag,
      tip: refs.get(`${tag}^{}`) ?? refs.get(tag)!,
      pinned: false,
    };
  if (/^[0-9a-f]{4,40}$/i.test(source.ref))
    return { ref: null, tip: source.ref, pinned: true };
  throw new Error(
    `The repository has no branch or tag "${source.ref}". Check the branch, tag or commit in SpriteCubby's settings.`,
  );
}

async function checkGit(
  source: Extract<SpriteCubbySource, { kind: "git" }>,
  options: CheckOptions,
): Promise<SourceCheckResult> {
  const { signal } = options;
  const dir = cloneDir(options.pluginDataDir, source.url);
  const cloned = existsSync(join(dir, ".git"));
  await mkdir(options.pluginDataDir, { recursive: true });
  const remote = await remoteTip(
    source,
    cloned ? "origin" : source.url,
    cloned ? dir : options.pluginDataDir,
    signal,
  );
  const checkout = cloned
    ? await git(
        ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
        dir,
        signal,
      ).catch(() => "")
    : "";
  const current =
    options.running ?? (checkout ? checkout.slice(0, SHORT) : null);
  const result: SourceCheckResult = {
    current,
    currentKind: options.running ? "running" : checkout ? "checkout" : null,
    latest: {
      commit: remote.tip ? remote.tip.slice(0, SHORT) : null,
      version: null,
      subject: null,
      date: null,
    },
    commits: [],
    behind: null,
    ahead: null,
    updateAvailable:
      current && remote.tip ? !sameCommit(current, remote.tip) : null,
    pinned: remote.pinned,
    dirty: false,
    note: cloned
      ? null
      : "Codex Deck has not cloned this repository yet; Start clones and builds it.",
  };
  if (!cloned || !remote.tip) return result;

  const present = (rev: string) =>
    git(["cat-file", "-e", `${rev}^{commit}`], dir, signal).then(
      () => true,
      () => false,
    );
  let tip = remote.tip;
  if (remote.pinned) {
    tip =
      (await git(
        ["rev-parse", "--verify", "--quiet", `${remote.tip}^{commit}`],
        dir,
        signal,
      ).catch(() => "")) || remote.tip;
    if (!(await present(tip))) return result;
  } else if (!(await present(tip))) {
    if (!remote.ref) return result;
    // `--refmap=`: fetch into our own ref and leave `origin/*` as it is.
    await git(
      [
        "fetch",
        "--quiet",
        "--no-tags",
        "--refmap=",
        "origin",
        `+${remote.ref}:${CHECK_REF}`,
      ],
      dir,
      signal,
    );
  }
  const info = await commitInfo(dir, tip, signal);
  const version = readVersion(
    await git(["show", `${tip}:package.json`], dir, signal).catch(() => null),
  );
  const compared = current
    ? await compareCommits(dir, current, tip, signal)
    : { commits: [], behind: null, ahead: null };
  return {
    ...result,
    latest: {
      commit: info?.hash ?? result.latest.commit,
      version,
      subject: info?.subject ?? null,
      date: info?.date ?? null,
    },
    ...compared,
    updateAvailable: current ? !sameCommit(current, tip) : null,
  };
}

/**
 * Compare the code the office runs with what an update would run. Network
 * and Git failures throw with Git's own message.
 */
export async function checkSource(
  options: CheckOptions,
): Promise<SourceCheckResult> {
  const tooLong = () =>
    new Error(
      "Checking for updates took too long. Check the network and try again.",
    );
  let result: SourceCheckResult;
  try {
    result =
      options.source.kind === "git"
        ? await checkGit(options.source, options)
        : await checkPath(options.source, options);
  } catch (error) {
    if (options.signal.aborted) throw tooLong();
    throw error;
  }
  // Some steps read "unknown" from a failed Git call; a timeout is not that.
  if (options.signal.aborted) throw tooLong();
  return result;
}
