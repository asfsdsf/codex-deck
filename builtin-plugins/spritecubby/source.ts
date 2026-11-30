import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { SpriteCubbySource } from "./types";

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
  options: PrepareOptions,
): Promise<string> {
  return (
    await run("git", args, {
      cwd,
      log: () => undefined,
      signal: options.signal,
      env: { GIT_TERMINAL_PROMPT: "0" },
    })
  ).trim();
}

async function resolveRef(
  dir: string,
  ref: string,
  options: PrepareOptions,
): Promise<string | null> {
  const candidates = ref
    ? [`refs/remotes/origin/${ref}`, `refs/tags/${ref}`, ref]
    : ["refs/remotes/origin/HEAD"];
  for (const candidate of candidates) {
    try {
      return await git(
        ["rev-parse", "--verify", "--quiet", `${candidate}^{commit}`],
        dir,
        options,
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
  let commit = await resolveRef(dir, source.ref, options);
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
    commit = await resolveRef(dir, source.ref, options);
  }
  if (!commit)
    throw new Error(
      `The repository has no branch, tag or commit "${source.ref}".`,
    );
  const head = await git(
    ["rev-parse", "--verify", "--quiet", "HEAD"],
    dir,
    options,
  ).catch(() => "");
  if (head !== commit) {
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
      options,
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
    ? await git(["rev-parse", "--short=10", "HEAD"], dir, options).catch(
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
