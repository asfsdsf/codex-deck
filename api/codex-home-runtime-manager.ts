import { fork, type ChildProcess } from "node:child_process";
import { access, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { ResolvedCodexHome } from "./codex-home-registry";
import { emptyHomeActivity } from "./home-activity";
import type { HomeActivity } from "./storage";
import { PLUGIN_MANIFEST_FILE } from "./plugins/manifest";
import { globalPluginDeckDir } from "./plugins/paths";
import {
  CODEX_HOME_RUNTIME_CHILD_ENV,
  CODEX_HOME_RUNTIME_MAIN_HOME_ENV,
  isCodexHomeRuntimeChildMessage,
  type CodexHomeRuntimeAbortMessage,
  type CodexHomeRuntimeParentMessage,
  type CodexHomeRuntimeResponseChunkMessage,
  type CodexHomeRuntimeResponseEndMessage,
  type CodexHomeRuntimeResponseErrorMessage,
  type CodexHomeRuntimeResponseStartMessage,
} from "./codex-home-runtime-ipc";

export {
  CODEX_HOME_RUNTIME_CHILD_ENV,
  CODEX_HOME_RUNTIME_MAIN_HOME_ENV,
} from "./codex-home-runtime-ipc";

interface PendingRuntimeRequest {
  resolve: (response: Response) => void;
  responseStarted: boolean;
  streamController: ReadableStreamDefaultController<Uint8Array> | null;
  removeAbortListener: () => void;
}

interface RuntimeHandle {
  child: ChildProcess;
  pendingRequests: Map<string, PendingRuntimeRequest>;
}

export interface CodexHomeRuntimeManagerOptions {
  /** The parent owns the HTTP listener. Children serve requests over IPC. */
  getParentPort?: () => number;
  /** How long a runtime gets to exit after SIGTERM before it is SIGKILLed. */
  stopTimeoutMs?: number;
}

/** Matches the grace period a runtime child allows its own shutdown. */
const DEFAULT_RUNTIME_STOP_TIMEOUT_MS = 5_000;
/** SIGKILL cannot be caught, so its exit event should follow almost at once. */
const RUNTIME_KILL_WAIT_MS = 1_000;

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The ids of the package plugins in `<deckDir>/plugins`. */
async function packagePluginIds(deckDir: string): Promise<string[]> {
  const pluginsDir = join(deckDir, "plugins");
  let entries;
  try {
    entries = await readdir(pluginsDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const ids: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    try {
      await access(join(pluginsDir, entry.name, PLUGIN_MANIFEST_FILE));
      ids.push(entry.name);
    } catch {
      // Not a plugin package.
    }
  }
  return ids;
}

/** The plugins a deck directory's registry disables. */
async function disabledPluginsIn(deckDir: string): Promise<Set<string>> {
  try {
    const document = JSON.parse(
      await readFile(join(deckDir, "plugin-registry.json"), "utf8"),
    ) as { plugins?: Record<string, { enabled?: unknown }> };
    return new Set(
      Object.entries(document.plugins ?? {})
        .filter(([, entry]) => entry?.enabled === false)
        .map(([id]) => id),
    );
  } catch {
    return new Set();
  }
}

/**
 * Whether a home has package plugins to run: its own, or global ones (in
 * `globalDeckDir`) that are neither globally disabled nor disabled in this home.
 */
async function hasPackagePlugins(
  homePath: string,
  globalDeckDir: string | null,
): Promise<boolean> {
  if ((await packagePluginIds(join(homePath, "codex-deck"))).length)
    return true;
  if (!globalDeckDir) return false;
  const global = await packagePluginIds(globalDeckDir);
  if (!global.length) return false;
  const [disabled, globalDisabled] = await Promise.all([
    disabledPluginsIn(join(homePath, "codex-deck")),
    disabledPluginsIn(globalDeckDir),
  ]);
  return global.some((id) => !disabled.has(id) && !globalDisabled.has(id));
}

function hasExited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (hasExited(child)) {
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    const onExit = () => {
      clearTimeout(timeout);
      resolve(true);
    };
    const timeout = setTimeout(() => {
      child.off("exit", onExit);
      resolve(hasExited(child));
    }, timeoutMs);
    child.once("exit", onExit);
  });
}

function signalChild(child: ChildProcess, signal: NodeJS.Signals): void {
  try {
    child.kill(signal);
  } catch (error) {
    console.error(
      `Could not send ${signal} to Codex home runtime ${child.pid ?? "unknown"}:`,
      toErrorMessage(error),
    );
  }
}

/** SIGTERM, wait for the child to exit, then SIGKILL if it would not. */
async function terminateChild(
  child: ChildProcess,
  timeoutMs: number,
): Promise<void> {
  // No pid means the process was never spawned, so there is nothing to stop.
  if (child.pid === undefined || hasExited(child)) {
    return;
  }
  const exited = waitForExit(child, timeoutMs);
  signalChild(child, "SIGTERM");
  if (await exited) {
    return;
  }
  console.error(
    `Codex home runtime ${child.pid ?? "unknown"} did not exit within ${timeoutMs} ms of SIGTERM; sending SIGKILL.`,
  );
  const killed = waitForExit(child, RUNTIME_KILL_WAIT_MS);
  signalChild(child, "SIGKILL");
  await killed;
}

function runtimeErrorResponse(error: unknown): Response {
  return Response.json(
    { error: `Codex home runtime failed: ${toErrorMessage(error)}` },
    { status: 502 },
  );
}

function abortedResponse(): Response {
  return new Response(null, {
    status: 499,
    statusText: "Client Closed Request",
  });
}

function sendRuntimeMessage(
  child: ChildProcess,
  message: CodexHomeRuntimeParentMessage,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!child.connected) {
      reject(new Error("Codex home runtime IPC channel is closed"));
      return;
    }
    try {
      child.send(message, (error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    } catch (error) {
      reject(error);
    }
  });
}

export class CodexHomeRuntimeManager {
  private readonly activity = new Map<string, HomeActivity>();
  private readonly activityListeners = new Set<() => void>();

  /** Never start a runtime to populate the home picker. */
  public activitySnapshot(): Record<string, HomeActivity> {
    return Object.fromEntries(this.activity);
  }

  public onActivityChanged(listener: () => void): () => void {
    this.activityListeners.add(listener);
    return () => this.activityListeners.delete(listener);
  }

  private setActivity(homeId: string, value: HomeActivity | null): void {
    if (value) this.activity.set(homeId, value);
    else this.activity.delete(homeId);
    for (const listener of this.activityListeners) listener();
  }

  /** A page of another home receives SSE from that home's child. */
  public broadcastActivityChange(): void {
    for (const child of this.children) {
      void sendRuntimeMessage(child, {
        type: "codex-home-activity-changed",
      }).catch(() => {});
    }
  }

  private readonly homesById: Map<string, ResolvedCodexHome>;
  private readonly runtimes = new Map<string, Promise<RuntimeHandle>>();
  /** Every forked child that has not exited yet, including ones starting up. */
  private readonly children = new Set<ChildProcess>();
  private readonly stopTimeoutMs: number;
  private nextRequestId = 0;
  private backgroundTimer: ReturnType<typeof setInterval> | undefined;
  private backgroundActive = false;
  private stopped = false;

  public constructor(
    homes: ResolvedCodexHome[],
    private readonly entryPath: string,
    private readonly mainCodexHome?: string,
    private readonly options: CodexHomeRuntimeManagerOptions = {},
  ) {
    this.homesById = new Map(homes.map((home) => [home.id, home]));
    this.stopTimeoutMs =
      options.stopTimeoutMs ?? DEFAULT_RUNTIME_STOP_TIMEOUT_MS;
  }

  public getHome(homeId: string): ResolvedCodexHome | null {
    return this.homesById.get(homeId) ?? null;
  }

  public async updateHomes(homes: ResolvedCodexHome[]): Promise<void> {
    const nextHomesById = new Map(homes.map((home) => [home.id, home]));
    const changedHomeIds = new Set<string>();

    for (const [homeId, current] of this.homesById) {
      const next = nextHomesById.get(homeId);
      if (
        !next ||
        current.path !== next.path ||
        current.available !== next.available
      ) {
        changedHomeIds.add(homeId);
      }
    }

    // stopRuntime() forgets each runtime synchronously; switch to the new
    // homes before waiting for the old children to exit so a request that
    // arrives meanwhile starts a runtime with the new settings.
    const stopped = Array.from(changedHomeIds, (homeId) =>
      this.stopRuntime(homeId),
    );
    for (const id of changedHomeIds) this.setActivity(id, null);
    this.homesById.clear();
    for (const [homeId, home] of nextHomesById) {
      this.homesById.set(homeId, home);
    }
    await Promise.all(stopped);
  }

  /**
   * Package plugins (the home's own and the global ones it runs) must run
   * even if no browser has opened their home.
   */
  public async startBackgroundHomes(): Promise<void> {
    this.backgroundActive = true;
    if (!this.backgroundTimer) {
      this.backgroundTimer = setInterval(() => {
        void this.reconcileBackgroundHomes();
      }, 5000);
      this.backgroundTimer.unref();
    }
    await this.reconcileBackgroundHomes();
  }

  private async reconcileBackgroundHomes(): Promise<void> {
    await Promise.all(
      [...this.homesById.values()]
        .filter((home) => home.available)
        .map(async (home) => {
          try {
            if (
              (await hasPackagePlugins(
                home.path,
                this.mainCodexHome
                  ? globalPluginDeckDir(this.mainCodexHome)
                  : null,
              )) &&
              this.backgroundActive
            )
              await this.getOrStartRuntime(home);
          } catch (error) {
            console.error(
              `Background plugins for Codex home ${home.id} could not start:`,
              toErrorMessage(error),
            );
          }
        }),
    );
  }

  public async fetch(homeId: string, request: Request): Promise<Response> {
    const home = this.getHome(homeId);
    if (!home) {
      return Response.json({ error: "Unknown Codex home" }, { status: 404 });
    }
    if (!home.available) {
      return Response.json(
        { error: home.unavailableReason || "Codex home is unavailable" },
        { status: 409 },
      );
    }
    if (request.signal.aborted) {
      return abortedResponse();
    }

    let runtime: RuntimeHandle;
    try {
      runtime = await this.getOrStartRuntime(home);
    } catch (error) {
      return runtimeErrorResponse(error);
    }

    const sourceUrl = new URL(request.url);
    sourceUrl.searchParams.delete("codexHome");
    const headers = new Headers(request.headers);
    headers.delete("connection");
    headers.delete("content-length");
    headers.delete("host");
    const method = request.method.toUpperCase();
    let bodyBase64: string | null = null;
    try {
      if (method !== "GET" && method !== "HEAD") {
        const body = await request.arrayBuffer();
        if (body.byteLength > 0) {
          bodyBase64 = Buffer.from(body).toString("base64");
        }
      }
    } catch (error) {
      return request.signal.aborted
        ? abortedResponse()
        : runtimeErrorResponse(error);
    }

    const requestId = `${home.id}:${++this.nextRequestId}`;
    let settleResponse: (response: Response) => void = () => {};
    const responsePromise = new Promise<Response>((resolve) => {
      settleResponse = resolve;
    });
    const onAbort = () => {
      this.abortRequest(runtime, requestId);
    };
    runtime.pendingRequests.set(requestId, {
      resolve: settleResponse,
      responseStarted: false,
      streamController: null,
      removeAbortListener: () => {
        request.signal.removeEventListener("abort", onAbort);
      },
    });
    request.signal.addEventListener("abort", onAbort, { once: true });
    if (request.signal.aborted) {
      onAbort();
      return responsePromise;
    }

    try {
      await sendRuntimeMessage(runtime.child, {
        type: "codex-home-runtime-request",
        requestId,
        url: sourceUrl.toString(),
        method,
        headers: Array.from(headers.entries()),
        bodyBase64,
      });
    } catch (error) {
      this.finishRequest(runtime, requestId, runtimeErrorResponse(error));
    }

    return responsePromise;
  }

  /**
   * Stop every runtime, including ones still starting up, and resolve once
   * they have all exited (each is SIGKILLed if SIGTERM does not do it).
   */
  public async stop(): Promise<void> {
    this.stopped = true;
    this.backgroundActive = false;
    clearInterval(this.backgroundTimer);
    this.backgroundTimer = undefined;
    for (const runtimePromise of this.runtimes.values()) {
      void runtimePromise
        .then((runtime) => {
          this.failPendingRequests(
            runtime,
            new Error("Codex home runtime stopped"),
          );
        })
        .catch(() => {});
    }
    this.runtimes.clear();
    this.activity.clear();
    this.activityListeners.clear();
    await Promise.all(
      Array.from(this.children, (child) =>
        terminateChild(child, this.stopTimeoutMs),
      ),
    );
  }

  private getOrStartRuntime(home: ResolvedCodexHome): Promise<RuntimeHandle> {
    if (this.stopped) {
      return Promise.reject(
        new Error("Codex home runtime manager has stopped"),
      );
    }
    const existing = this.runtimes.get(home.id);
    if (existing) {
      return existing;
    }
    const runtime = this.startRuntime(home);
    this.runtimes.set(home.id, runtime);
    this.setActivity(home.id, emptyHomeActivity("starting"));
    runtime.catch(() => {
      if (this.runtimes.get(home.id) === runtime) {
        this.runtimes.delete(home.id);
        this.setActivity(home.id, emptyHomeActivity("failed"));
      }
    });
    return runtime;
  }

  private abortRequest(runtime: RuntimeHandle, requestId: string): void {
    const pending = runtime.pendingRequests.get(requestId);
    if (!pending) {
      return;
    }
    const message: CodexHomeRuntimeAbortMessage = {
      type: "codex-home-runtime-abort",
      requestId,
    };
    void sendRuntimeMessage(runtime.child, message).catch(() => {});
    runtime.pendingRequests.delete(requestId);
    pending.removeAbortListener();
    if (pending.responseStarted) {
      try {
        pending.streamController?.close();
      } catch {}
      return;
    }
    pending.resolve(abortedResponse());
  }

  private finishRequest(
    runtime: RuntimeHandle,
    requestId: string,
    fallbackResponse?: Response,
  ): void {
    const pending = runtime.pendingRequests.get(requestId);
    if (!pending) {
      return;
    }
    runtime.pendingRequests.delete(requestId);
    pending.removeAbortListener();
    if (!pending.responseStarted) {
      pending.resolve(
        fallbackResponse ??
          runtimeErrorResponse("Runtime ended before sending a response"),
      );
      return;
    }
    try {
      pending.streamController?.close();
    } catch {}
  }

  private handleResponseStart(
    runtime: RuntimeHandle,
    message: CodexHomeRuntimeResponseStartMessage,
  ): void {
    const pending = runtime.pendingRequests.get(message.requestId);
    if (!pending || pending.responseStarted) {
      return;
    }
    pending.responseStarted = true;
    const body = message.hasBody
      ? new ReadableStream<Uint8Array>({
          start: (controller) => {
            pending.streamController = controller;
          },
          pull: () =>
            sendRuntimeMessage(runtime.child, {
              type: "codex-home-runtime-response-credit",
              requestId: message.requestId,
            }).catch(() => {
              this.abortRequest(runtime, message.requestId);
            }),
          cancel: () => {
            this.abortRequest(runtime, message.requestId);
          },
        })
      : null;
    pending.resolve(
      new Response(body, {
        status: message.status,
        statusText: message.statusText,
        headers: message.headers,
      }),
    );
  }

  private handleResponseChunk(
    runtime: RuntimeHandle,
    message: CodexHomeRuntimeResponseChunkMessage,
  ): void {
    const pending = runtime.pendingRequests.get(message.requestId);
    if (!pending?.responseStarted || !pending.streamController) {
      return;
    }
    try {
      pending.streamController.enqueue(
        Buffer.from(message.chunkBase64, "base64"),
      );
    } catch {
      this.abortRequest(runtime, message.requestId);
    }
  }

  private handleResponseEnd(
    runtime: RuntimeHandle,
    message: CodexHomeRuntimeResponseEndMessage,
  ): void {
    this.finishRequest(runtime, message.requestId);
  }

  private handleResponseError(
    runtime: RuntimeHandle,
    message: CodexHomeRuntimeResponseErrorMessage,
  ): void {
    const pending = runtime.pendingRequests.get(message.requestId);
    if (!pending) {
      return;
    }
    if (!pending.responseStarted) {
      this.finishRequest(
        runtime,
        message.requestId,
        runtimeErrorResponse(message.error),
      );
      return;
    }
    runtime.pendingRequests.delete(message.requestId);
    pending.removeAbortListener();
    pending.streamController?.error(new Error(message.error));
  }

  private failPendingRequests(runtime: RuntimeHandle, error: Error): void {
    for (const [requestId, pending] of runtime.pendingRequests) {
      if (!pending.responseStarted) {
        pending.resolve(runtimeErrorResponse(error));
      } else {
        pending.streamController?.error(error);
      }
      pending.removeAbortListener();
      runtime.pendingRequests.delete(requestId);
    }
  }

  /**
   * Forget a home's runtime at once (the next request starts a fresh one),
   * then terminate it and resolve once the child has exited.
   */
  private async stopRuntime(homeId: string): Promise<void> {
    const runtimePromise = this.runtimes.get(homeId);
    if (!runtimePromise) {
      return;
    }
    this.runtimes.delete(homeId);
    let runtime: RuntimeHandle;
    try {
      runtime = await runtimePromise;
    } catch {
      // A runtime that failed to start has already been terminated.
      return;
    }
    this.failPendingRequests(
      runtime,
      new Error(`Codex home runtime ${homeId} stopped`),
    );
    await terminateChild(runtime.child, this.stopTimeoutMs);
  }

  /** Drop a home's runtime after its child exited on its own. */
  private async forgetExitedRuntime(
    homeId: string,
    child: ChildProcess,
  ): Promise<void> {
    const runtimePromise = this.runtimes.get(homeId);
    if (!runtimePromise) {
      return;
    }
    const runtime = await runtimePromise.catch(() => null);
    if (
      runtime?.child === child &&
      this.runtimes.get(homeId) === runtimePromise
    ) {
      this.runtimes.delete(homeId);
      this.setActivity(homeId, emptyHomeActivity("failed"));
    }
  }

  private startRuntime(home: ResolvedCodexHome): Promise<RuntimeHandle> {
    return new Promise((resolve, reject) => {
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        CODEX_HOME: home.path,
        [CODEX_HOME_RUNTIME_CHILD_ENV]: "1",
      };
      if (this.mainCodexHome) {
        env[CODEX_HOME_RUNTIME_MAIN_HOME_ENV] = this.mainCodexHome;
      } else {
        delete env[CODEX_HOME_RUNTIME_MAIN_HOME_ENV];
      }

      // A CLI override or a config edit since startup can make the port in
      // config.toml different from the one this runtime should advertise.
      const args = ["--dir", home.path, "--no-open"];
      const port = this.options.getParentPort?.();
      if (port) args.push("--port", String(port));
      const child = fork(this.entryPath, args, {
        env,
        execArgv: process.execArgv,
        stdio: ["ignore", "inherit", "inherit", "ipc"],
      });
      if (child.pid !== undefined) {
        this.children.add(child);
      }
      const runtime: RuntimeHandle = {
        child,
        pendingRequests: new Map(),
      };
      let settled = false;
      const timeout = setTimeout(() => {
        fail(new Error(`Timed out starting Codex home runtime ${home.id}`));
      }, 20_000);

      const cleanupStartup = () => {
        clearTimeout(timeout);
        child.off("error", fail);
      };
      const fail = (error: Error) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanupStartup();
        child.removeListener("message", handleMessage);
        void terminateChild(child, this.stopTimeoutMs);
        reject(error);
      };
      const handleMessage = (value: unknown) => {
        if (!isCodexHomeRuntimeChildMessage(value)) {
          return;
        }
        if (value.type === "codex-home-runtime-ready") {
          if (settled) {
            return;
          }
          settled = true;
          cleanupStartup();
          resolve(runtime);
          return;
        }
        if (value.type === "codex-home-runtime-startup-error") {
          fail(new Error(value.error));
          return;
        }
        if (!settled) {
          return;
        }
        if (value.type === "codex-home-activity") {
          // A replaced child can still send a final update during shutdown.
          void this.runtimes.get(home.id)?.then(
            (current) => {
              if (current === runtime)
                this.setActivity(home.id, value.activity);
            },
            () => {},
          );
        } else if (value.type === "codex-home-runtime-response-start") {
          this.handleResponseStart(runtime, value);
        } else if (value.type === "codex-home-runtime-response-chunk") {
          this.handleResponseChunk(runtime, value);
        } else if (value.type === "codex-home-runtime-response-end") {
          this.handleResponseEnd(runtime, value);
        } else if (value.type === "codex-home-runtime-response-error") {
          this.handleResponseError(runtime, value);
        }
      };

      child.on("message", handleMessage);
      // Kill and IPC failures after startup surface here; without a listener
      // they would be thrown as an uncaught "error" event.
      child.on("error", (error) => {
        if (settled) {
          console.error(
            `Codex home runtime ${home.id} error:`,
            toErrorMessage(error),
          );
        }
      });
      child.once("error", fail);
      child.once("exit", (code, signal) => {
        this.children.delete(child);
        if (!settled) {
          fail(
            new Error(
              `Codex home runtime ${home.id} exited before startup (${code ?? signal ?? "unknown"})`,
            ),
          );
          return;
        }
        this.failPendingRequests(
          runtime,
          new Error(
            `Codex home runtime ${home.id} exited (${code ?? signal ?? "unknown"})`,
          ),
        );
        void this.forgetExitedRuntime(home.id, child);
      });
    });
  }
}
