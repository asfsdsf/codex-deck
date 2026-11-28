/**
 * Small filesystem primitives shared by plugin storage, secrets and the
 * runner lock: a cross-process directory mutex and atomic file replacement.
 */
import { randomBytes, randomUUID } from "node:crypto";
import {
  chmod,
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { hostname } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { PluginError } from "./errors";

export interface DirectoryLockOptions {
  /** A lock whose owner file (or directory) is older than this is broken. */
  staleMs?: number;
  /** Give up with a `timeout` PluginError after this long. */
  timeoutMs?: number;
  /** Base delay between attempts while the lock is held elsewhere. */
  retryMs?: number;
}

interface LockOwner {
  pid: number;
  at: number;
  hostname: string;
  token: string;
}

interface ObservedLock {
  /** Raw owner file contents, or null when the owner file is missing. */
  raw: string | null;
  owner: Partial<LockOwner> | null;
  mtimeMs: number;
}

const OWNER_FILE = "owner";

/**
 * Callers in this process queue here first, so they wait on a promise instead
 * of polling the directory; only cross-process contention polls.
 */
const localQueues = new Map<string, Promise<void>>();

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, Math.max(0, ms)));
}

/** Whether `pid` names a running process on this host (EPERM counts as alive). */
export function isProcessAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === "EPERM";
  }
}

function timeoutError(lockDir: string, timeoutMs: number): PluginError {
  return new PluginError(
    "timeout",
    `Timed out after ${timeoutMs} ms waiting for lock ${lockDir}.`,
    { lockDir },
  );
}

async function waitForLocalTurn(
  previous: Promise<void>,
  deadline: number,
  lockDir: string,
  timeoutMs: number,
): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(timeoutError(lockDir, timeoutMs)),
      Math.max(0, deadline - Date.now()),
    );
  });
  try {
    await Promise.race([previous, expired]);
  } finally {
    clearTimeout(timer);
  }
}

async function observe(lockDir: string): Promise<ObservedLock | null> {
  const ownerPath = join(lockDir, OWNER_FILE);
  try {
    const [raw, stats] = await Promise.all([
      readFile(ownerPath, "utf8"),
      stat(ownerPath),
    ]);
    let owner: Partial<LockOwner> | null = null;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        owner = parsed as Partial<LockOwner>;
      }
    } catch {
      owner = null;
    }
    return { raw, owner, mtimeMs: stats.mtimeMs };
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
  }
  // No owner file yet: the holder may be between mkdir and writing it.
  try {
    const stats = await stat(lockDir);
    return { raw: null, owner: null, mtimeMs: stats.mtimeMs };
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
}

function isStale(observed: ObservedLock, staleMs: number): boolean {
  const owner = observed.owner;
  if (
    owner &&
    typeof owner.pid === "number" &&
    (owner.hostname === undefined || owner.hostname === hostname()) &&
    !isProcessAlive(owner.pid)
  ) {
    return true;
  }
  return Date.now() - observed.mtimeMs > staleMs;
}

/**
 * Break a stale lock. The directory is first renamed aside so that two
 * waiters breaking the same stale lock cannot delete a lock that one of them
 * re-acquired in between: if the moved directory is not the one we judged
 * stale, it is put back.
 */
async function breakStaleLock(
  lockDir: string,
  observed: ObservedLock,
): Promise<void> {
  const aside = `${lockDir}.stale-${randomUUID()}`;
  try {
    await rename(lockDir, aside);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return;
    throw error;
  }
  let movedRaw: string | null = null;
  try {
    movedRaw = await readFile(join(aside, OWNER_FILE), "utf8");
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
  }
  if (movedRaw !== observed.raw) {
    try {
      await rename(aside, lockDir);
      return;
    } catch {
      // Someone created a new lock meanwhile; the moved one cannot go back.
    }
  }
  await rm(aside, { recursive: true, force: true });
}

async function acquireDirectory(
  lockDir: string,
  deadline: number,
  staleMs: number,
  retryMs: number,
  timeoutMs: number,
): Promise<string> {
  const token = randomUUID();
  for (;;) {
    let created = false;
    try {
      await mkdir(lockDir);
      created = true;
    } catch (error) {
      const code = errorCode(error);
      if (code === "ENOENT") {
        await mkdir(dirname(lockDir), { recursive: true, mode: 0o700 });
        continue;
      }
      if (code !== "EEXIST") throw error;
    }

    if (created) {
      const owner: LockOwner = {
        pid: process.pid,
        at: Date.now(),
        hostname: hostname(),
        token,
      };
      try {
        await writeFile(join(lockDir, OWNER_FILE), JSON.stringify(owner), {
          flag: "wx",
        });
        return token;
      } catch (error) {
        // A waiter broke our brand-new lock before its owner file existed
        // (ENOENT), or the directory now belongs to someone else (EEXIST).
        const code = errorCode(error);
        if (code === "ENOENT" || code === "EEXIST") continue;
        await rm(lockDir, { recursive: true, force: true });
        throw error;
      }
    }

    const observed = await observe(lockDir);
    if (observed === null) continue;
    if (isStale(observed, staleMs)) {
      await breakStaleLock(lockDir, observed);
      continue;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw timeoutError(lockDir, timeoutMs);
    await sleep(Math.min(remaining, retryMs * (0.5 + Math.random())));
  }
}

async function releaseDirectory(lockDir: string, token: string): Promise<void> {
  const observed = await observe(lockDir).catch(() => null);
  if (observed === null) return;
  // A lock that outlived staleMs may have been broken and re-acquired.
  if (observed.owner?.token !== token) return;
  await rm(lockDir, { recursive: true, force: true });
}

/**
 * Run `work` while holding a cross-process mutex implemented as `mkdir`
 * (EEXIST means held). Stale locks (old owner file, or a dead owner pid on
 * this host) are broken; waiting longer than `timeoutMs` throws a `timeout`
 * PluginError. The lock directory is always removed afterwards.
 */
export async function withDirectoryLock<T>(
  lockDir: string,
  work: () => Promise<T>,
  options: DirectoryLockOptions = {},
): Promise<T> {
  const staleMs = options.staleMs ?? 10_000;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const retryMs = options.retryMs ?? 25;
  const deadline = Date.now() + timeoutMs;
  const queueKey = resolve(lockDir);

  const previous = localQueues.get(queueKey) ?? Promise.resolve();
  let releaseTurn!: () => void;
  const turn = new Promise<void>((done) => {
    releaseTurn = done;
  });
  const tail = previous.then(() => turn);
  localQueues.set(queueKey, tail);

  try {
    await waitForLocalTurn(previous, deadline, lockDir, timeoutMs);
    const token = await acquireDirectory(
      lockDir,
      deadline,
      staleMs,
      retryMs,
      timeoutMs,
    );
    try {
      return await work();
    } finally {
      await releaseDirectory(lockDir, token);
    }
  } finally {
    releaseTurn();
    void tail.then(() => {
      if (localQueues.get(queueKey) === tail) localQueues.delete(queueKey);
    });
  }
}

const RENAME_RETRY_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);

async function renameReplacing(from: string, to: string): Promise<void> {
  // Windows refuses to replace a file that another process has open; retry.
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const retry =
        process.platform === "win32" &&
        attempt < 10 &&
        RENAME_RETRY_CODES.has(errorCode(error) ?? "");
      if (!retry) throw error;
      await sleep(10 * (attempt + 1));
    }
  }
}

/**
 * Replace `path` with `data` atomically: readers see the old or the new
 * contents, never a partial file. `mode` (when given) applies to the new file.
 */
export async function writeFileAtomic(
  path: string,
  data: string,
  mode?: number,
): Promise<void> {
  const temp = join(
    dirname(path),
    `.${basename(path)}.${randomBytes(6).toString("hex")}.tmp`,
  );
  try {
    await writeFile(temp, data, { flag: "wx", mode: mode ?? 0o666 });
    if (mode !== undefined) await chmod(temp, mode);
    await renameReplacing(temp, path);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}
