import { SPRITECUBBY_BASE_PATH } from "./types";
import { spawn, type ChildProcess } from "node:child_process";
import { openSync, closeSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

/**
 * The office as a process: start it, find one already running on the data
 * directory, ask it things over HTTP, and stop it.
 *
 * The office is started detached, so it keeps running (and its agents keep
 * working) while Codex Deck restarts; the next Codex Deck finds it through
 * `<data-dir>/server.json` and attaches again.
 */

export interface OfficeAddress {
  port: number;
  token: string | null;
}

/** The parts of `GET /api/towns/:town/state` Codex Deck reads. */
export interface OfficeTownState {
  characters: Array<Record<string, unknown>>;
  providers: Array<{ id: string; name: string }>;
  /** Missing from offices older than rooms. */
  rooms?: Array<{ id: string; name?: string; cwd?: string }>;
}

/** `<data-dir>/server.json`, which a running office keeps up to date. */
export interface OfficeRegistration {
  port: number;
  pid: number;
  token?: string;
}

export function readRegistration(dataDir: string): OfficeRegistration | null {
  try {
    const value = JSON.parse(
      readFileSync(join(dataDir, "server.json"), "utf8"),
    ) as Record<string, unknown>;
    if (typeof value.port !== "number" || typeof value.pid !== "number")
      return null;
    return {
      port: value.port,
      pid: value.pid,
      ...(typeof value.token === "string" ? { token: value.token } : {}),
    };
  } catch {
    return null;
  }
}

export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Calls to the office's HTTP API on this machine. */
export class OfficeClient {
  constructor(private readonly address: OfficeAddress) {}

  get port(): number {
    return this.address.port;
  }

  async request<T>(
    path: string,
    init: { method?: string; body?: unknown; timeoutMs?: number } = {},
  ): Promise<T> {
    const response = await fetch(
      `http://127.0.0.1:${this.address.port}${path}`,
      {
        method: init.method ?? "GET",
        headers: {
          ...(this.address.token
            ? { authorization: `Bearer ${this.address.token}` }
            : {}),
          ...(init.body === undefined
            ? {}
            : { "content-type": "application/json" }),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        signal: AbortSignal.timeout(init.timeoutMs ?? 5000),
      },
    );
    const payload = (await response.json().catch(() => null)) as T & {
      error?: string;
    };
    if (!response.ok)
      throw new Error(
        payload?.error ?? `The office answered ${response.status}`,
      );
    return payload;
  }

  health(): Promise<{
    ok: boolean;
    version: string;
    embed?: boolean;
    basePath?: string;
  }> {
    return this.request("/api/health", { timeoutMs: 2000 });
  }

  /** The office's plugin API features; an older office lacks the ones Codex Deck needs. */
  async features(): Promise<string[]> {
    const api = await this.request<{ features?: string[] }>(
      "/api/towns/default/plugins/api",
    );
    return Array.isArray(api.features) ? api.features : [];
  }

  towns(): Promise<{ towns: Array<{ id: string; name: string }> }> {
    return this.request("/api/towns");
  }

  townState(town: string): Promise<OfficeTownState> {
    return this.request(`/api/towns/${encodeURIComponent(town)}/state`);
  }

  /** Load a plugin the office already knows again, or rescan for new ones. */
  async reloadPlugin(id: string): Promise<void> {
    try {
      await this.request(
        `/api/towns/default/plugins/${encodeURIComponent(id)}/reload`,
        { method: "POST", timeoutMs: 30_000 },
      );
    } catch {
      await this.request("/api/towns/default/plugins/reload", {
        method: "POST",
        timeoutMs: 30_000,
      });
    }
  }
}

/** Listen on `host:port` and close again; the error, or null if it could. */
function probePort(
  port: number,
  host: string,
): Promise<NodeJS.ErrnoException | null> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", (error) => resolve(error as NodeJS.ErrnoException));
    probe.listen(port, host, () => probe.close(() => resolve(null)));
  });
}

/**
 * Addresses whose listeners this machine's own clients may reach instead of
 * a server on another address: the wildcards, and loopback, where Codex Deck
 * calls the office.
 */
const SHADOWING_HOSTS = ["0.0.0.0", "::", "127.0.0.1", "::1"];

/** Probe errors that mean the machine lacks the address (no IPv6), not that the port is taken. */
const ADDRESS_MISSING = new Set(["EADDRNOTAVAIL", "EAFNOSUPPORT"]);

/**
 * Whether a TCP port is free for a server on `host`.
 *
 * Probing `host` alone is not enough. On macOS a listener on one address
 * does not stop a probe of another: 127.0.0.1 probes free while another
 * process listens on `*:port`, and a server started there then takes this
 * machine's connections to 127.0.0.1 from it. So the port is free only when
 * it can be bound on `host` and on every address in SHADOWING_HOSTS this
 * machine has. The probes run one at a time, so they never collide with
 * each other.
 */
export async function portFree(port: number, host: string): Promise<boolean> {
  if (await probePort(port, host)) return false;
  for (const other of SHADOWING_HOSTS) {
    if (other === host) continue;
    const error = await probePort(port, other);
    if (error && !ADDRESS_MISSING.has(error.code ?? "")) return false;
  }
  return true;
}

/** `preferred`, or the next free port after it. */
export async function choosePort(
  preferred: number,
  host: string,
): Promise<number> {
  for (let port = preferred; port < preferred + 50 && port < 65536; port++) {
    if (await portFree(port, host)) return port;
  }
  throw new Error(`No free port from ${preferred} to ${preferred + 49}.`);
}

export interface StartOptions {
  sourceDir: string;
  dataDir: string;
  port: number;
  host: string;
  token: string;
  embedKey: string;
  /** Accept any Host header (the access token still guards every route). */
  anyHost: boolean;
  codexHome: string;
  logFile: string;
}

/** Start the office detached; its output goes to `logFile`. */
export function startOffice(options: StartOptions): ChildProcess {
  const out = openSync(options.logFile, "a");
  try {
    const args = [
      join(options.sourceDir, "dist", "server", "index.js"),
      "--port",
      String(options.port),
      "--host",
      options.host,
      "--data-dir",
      options.dataDir,
      "--no-open",
      "--base-path",
      SPRITECUBBY_BASE_PATH,
      "--token",
      options.token,
      "--embed-key",
      options.embedKey,
      ...(options.anyHost ? ["--allowed-host", "*"] : []),
    ];
    const child = spawn(process.execPath, args, {
      cwd: options.sourceDir,
      detached: true,
      stdio: ["ignore", out, out],
      env: {
        ...process.env,
        CODEX_HOME: options.codexHome,
        SPRITECUBBY_NO_OPEN: "1",
        // The key and token travel as flags; keep the environment's own out.
        SPRITECUBBY_EMBED_KEY: "",
        SPRITECUBBY_TOKEN: "",
      },
    });
    child.unref();
    return child;
  } finally {
    closeSync(out);
  }
}

/** Ask the office to stop, then make sure it did. */
export async function stopOffice(pid: number): Promise<void> {
  if (!processAlive(pid)) return;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return;
  }
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (!processAlive(pid)) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // already gone
  }
}

/** Wait until the office answers its health check, or fail with why. */
export async function waitHealthy(
  client: OfficeClient,
  options: { alive(): boolean; timeoutMs: number; signal: AbortSignal },
): Promise<{ version: string; embed: boolean }> {
  const deadline = Date.now() + options.timeoutMs;
  let last = "";
  while (Date.now() < deadline) {
    if (options.signal.aborted) throw new Error("Canceled");
    if (!options.alive())
      throw new Error("The office exited while starting; see its log.");
    try {
      const health = await client.health();
      if (health.ok)
        return { version: health.version, embed: health.embed === true };
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(
    `The office did not answer within ${Math.round(options.timeoutMs / 1000)} s${last ? ` (${last})` : ""}.`,
  );
}

/** The last `lines` lines of a log file. */
export function tailFile(file: string, lines = 40): string[] {
  try {
    const text = readFileSync(file, "utf8");
    return text
      .slice(-20_000)
      .split(/\r?\n/)
      .filter((line) => line.trim())
      .slice(-lines);
  } catch {
    return [];
  }
}
