/**
 * The per-home runner lock. Several codex-deck processes may serve the same
 * Codex home, but only the holder of this lock runs plugin background work.
 * The lock is a small JSON file created exclusively ("wx"); the holder keeps
 * its mtime fresh, and a lock whose owner died (same host) or whose mtime is
 * older than `staleMs` is taken over.
 */
import { randomUUID } from "node:crypto";
import { mkdir, open, unlink, utimes } from "node:fs/promises";
import { hostname as osHostname } from "node:os";
import { dirname } from "node:path";
import { isProcessAlive, withDirectoryLock } from "./fs-lock";

export interface RunnerLockInfo {
  pid: number;
  bootId: string;
  hostname: string;
  port: number | null;
  /** When this holder created the lock file. */
  startedAt: number;
}

export interface RunnerLockOptions {
  file: string;
  port?: number | null;
  bootId?: string;
  pid?: number;
  hostname?: string;
  heartbeatMs?: number;
  staleMs?: number;
  retryMs?: number;
  now?: () => number;
  isAlive?: (pid: number) => boolean;
  onChange?: (holder: boolean) => void;
}

/** A lock file that cannot be parsed is only taken over after this long. */
const CORRUPT_GRACE_MS = 10_000;

type Observed =
  | { kind: "missing" }
  | { kind: "present"; info: RunnerLockInfo | null; mtimeMs: number };

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

function parseInfo(raw: string): RunnerLockInfo | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const info = parsed as Partial<RunnerLockInfo>;
  if (
    typeof info.pid !== "number" ||
    !Number.isSafeInteger(info.pid) ||
    info.pid <= 0 ||
    typeof info.bootId !== "string" ||
    typeof info.hostname !== "string" ||
    typeof info.startedAt !== "number" ||
    !(info.port === null || typeof info.port === "number")
  ) {
    return null;
  }
  return {
    pid: info.pid,
    bootId: info.bootId,
    hostname: info.hostname,
    port: info.port,
    startedAt: info.startedAt,
  };
}

async function unlinkIfExists(file: string): Promise<void> {
  try {
    await unlink(file);
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
  }
}

export class RunnerLock {
  private readonly file: string;
  private readonly takeoverLock: string;
  private readonly port: number | null;
  private readonly bootId: string;
  private readonly pid: number;
  private readonly hostname: string;
  private readonly heartbeatMs: number;
  private readonly staleMs: number;
  private readonly retryMs: number;
  private readonly now: () => number;
  private readonly isAlive: (pid: number) => boolean;
  private readonly onChange: ((holder: boolean) => void) | undefined;

  private holding = false;
  private running = false;
  private timer: NodeJS.Timeout | null = null;
  private ticking: Promise<void> | null = null;

  constructor(options: RunnerLockOptions) {
    this.file = options.file;
    this.takeoverLock = `${options.file}.takeover`;
    this.port = options.port ?? null;
    this.bootId = options.bootId ?? randomUUID();
    this.pid = options.pid ?? process.pid;
    this.hostname = options.hostname ?? osHostname();
    this.heartbeatMs = options.heartbeatMs ?? 10_000;
    this.staleMs = options.staleMs ?? 120_000;
    this.retryMs = options.retryMs ?? 5_000;
    this.now = options.now ?? Date.now;
    this.isAlive = options.isAlive ?? isProcessAlive;
    this.onChange = options.onChange;
  }

  isHolder(): boolean {
    return this.holding;
  }

  /** The current lock file contents (null when missing or unreadable). */
  async holder(): Promise<RunnerLockInfo | null> {
    const observed = await this.observe();
    return observed.kind === "present" ? observed.info : null;
  }

  /** Take the lock if it is free, ours, or stale. */
  async tryAcquire(): Promise<boolean> {
    const acquired = await this.acquire();
    this.setHolding(acquired);
    return acquired;
  }

  /** Try now, retry every `retryMs` while not holder, heartbeat while holder. */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.runTick();
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    await this.ticking;
    if (!this.holding) return;
    try {
      // Under the takeover lock, so a concurrent takeover cannot slip between
      // the identity check and the unlink.
      await withDirectoryLock(this.takeoverLock, async () => {
        const observed = await this.observe();
        if (
          observed.kind === "present" &&
          observed.info &&
          this.isOurs(observed.info)
        ) {
          await unlinkIfExists(this.file);
        }
      });
    } finally {
      this.setHolding(false);
    }
  }

  private isOurs(info: RunnerLockInfo): boolean {
    return info.bootId === this.bootId && info.pid === this.pid;
  }

  private isStale(observed: Observed & { kind: "present" }): boolean {
    const age = this.now() - observed.mtimeMs;
    if (observed.info === null) return age > CORRUPT_GRACE_MS;
    if (
      observed.info.hostname === this.hostname &&
      !this.isAlive(observed.info.pid)
    ) {
      return true;
    }
    return age > this.staleMs;
  }

  private async observe(): Promise<Observed> {
    let handle;
    try {
      handle = await open(this.file, "r");
    } catch (error) {
      if (errorCode(error) === "ENOENT") return { kind: "missing" };
      throw error;
    }
    try {
      // Read contents and mtime from the same open file.
      const stats = await handle.stat();
      const raw = await handle.readFile("utf8");
      return { kind: "present", info: parseInfo(raw), mtimeMs: stats.mtimeMs };
    } finally {
      await handle.close();
    }
  }

  /** Create the lock file exclusively; false when it already exists. */
  private async create(): Promise<boolean> {
    await mkdir(dirname(this.file), { recursive: true });
    let handle;
    try {
      handle = await open(this.file, "wx");
    } catch (error) {
      if (errorCode(error) === "EEXIST") return false;
      throw error;
    }
    const startedAt = this.now();
    const info: RunnerLockInfo = {
      pid: this.pid,
      bootId: this.bootId,
      hostname: this.hostname,
      port: this.port,
      startedAt,
    };
    try {
      await handle.writeFile(`${JSON.stringify(info)}\n`);
      const at = new Date(startedAt);
      await handle.utimes(at, at);
    } catch (error) {
      await handle.close().catch(() => undefined);
      await unlinkIfExists(this.file).catch(() => undefined);
      throw error;
    }
    await handle.close();
    return true;
  }

  private async acquire(): Promise<boolean> {
    if (await this.create()) return true;
    const observed = await this.observe();
    if (observed.kind === "missing") return this.create();
    if (observed.info && this.isOurs(observed.info)) return true;
    if (!this.isStale(observed)) return false;
    // Takeovers are serialized so two contenders cannot both unlink and
    // recreate; plain creates stay safe because "wx" is exclusive.
    return withDirectoryLock(this.takeoverLock, async () => {
      const current = await this.observe();
      if (current.kind === "missing") return this.create();
      if (current.info && this.isOurs(current.info)) return true;
      if (!this.isStale(current)) return false;
      await unlinkIfExists(this.file);
      return this.create();
    });
  }

  /** Refresh our mtime, or notice that the lock now belongs to someone else. */
  private async heartbeat(): Promise<void> {
    const observed = await this.observe();
    if (
      observed.kind !== "present" ||
      observed.info === null ||
      !this.isOurs(observed.info)
    ) {
      this.setHolding(false);
      return;
    }
    const at = new Date(this.now());
    try {
      await utimes(this.file, at, at);
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
      this.setHolding(false);
    }
  }

  private setHolding(holding: boolean): void {
    if (this.holding === holding) return;
    this.holding = holding;
    try {
      this.onChange?.(holding);
    } catch {
      // A failing listener must not break the lock loop.
    }
  }

  private runTick(): void {
    this.ticking = this.tick().finally(() => {
      this.ticking = null;
      this.schedule();
    });
  }

  private schedule(): void {
    if (!this.running) return;
    this.timer = setTimeout(
      () => {
        this.timer = null;
        this.runTick();
      },
      this.holding ? this.heartbeatMs : this.retryMs,
    );
    this.timer.unref();
  }

  private async tick(): Promise<void> {
    if (!this.running) return;
    try {
      if (this.holding) await this.heartbeat();
      else await this.tryAcquire();
    } catch {
      // Transient filesystem errors: try again on the next tick.
    }
  }
}
