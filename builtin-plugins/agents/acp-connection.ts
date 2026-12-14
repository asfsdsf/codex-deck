import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { ACP_ERRORS } from "./acp-types";

/** A JSON-RPC error from the agent, or the connection ending. */
export class AcpError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = "AcpError";
  }
}

export interface AcpConnectionOptions {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwd: string;
  /** Agent notifications (`session/update`). */
  onNotification: (method: string, params: unknown) => void;
  /** Agent requests; throw an AcpError to answer with an error. */
  onRequest: (method: string, params: unknown) => Promise<unknown>;
  onExit: (reason: string) => void;
}

interface Pending {
  method: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

const STDERR_LINES = 40;
const KILL_GRACE_MS = 2000;

/**
 * One agent process speaking ACP: newline-delimited JSON-RPC 2.0 on stdio.
 * Requests in flight fail with code -32099 when the process ends.
 */
export class AcpConnection {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private buffer = "";
  /** Lines wait while the handlers of a reply run (see `drain`). */
  private paused = false;
  private stderrLines: string[] = [];
  private exited = false;

  constructor(private readonly options: AcpConnectionOptions) {
    this.child = spawn(options.command, options.args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      shell:
        process.platform === "win32" && /\.(cmd|bat)$/i.test(options.command),
    });
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => this.read(chunk));
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (chunk: string) => this.keepStderr(chunk));
    this.child.stdin.on("error", () => {});
    this.child.on("error", (error) => this.end(error.message));
    this.child.on("exit", (code, signal) =>
      this.end(
        signal
          ? `The agent stopped (${signal}).`
          : `The agent exited with code ${code ?? "?"}.`,
      ),
    );
  }

  get alive(): boolean {
    return !this.exited;
  }

  /** The agent's last lines of stderr, for error messages. */
  get stderr(): string {
    return this.stderrLines.join("\n");
  }

  request<T>(method: string, params: unknown, timeoutMs?: number): Promise<T> {
    if (this.exited)
      return Promise.reject(new AcpError(-32099, "The agent is not running."));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const done = () => {
        if (timer) clearTimeout(timer);
        this.pending.delete(id);
      };
      this.pending.set(id, {
        method,
        resolve: (value) => {
          done();
          resolve(value as T);
        },
        reject: (error) => {
          done();
          reject(error);
        },
      });
      if (timeoutMs)
        timer = setTimeout(
          () =>
            this.pending
              .get(id)
              ?.reject(
                new AcpError(
                  -32098,
                  `The agent did not answer ${method} within ${Math.round(timeoutMs / 1000)} s.`,
                ),
              ),
          timeoutMs,
        );
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    if (!this.exited) this.write({ jsonrpc: "2.0", method, params });
  }

  /** Stop the agent: SIGTERM, then SIGKILL if it lingers. */
  close(): void {
    if (this.exited) return;
    this.child.stdin.end();
    this.child.kill("SIGTERM");
    const timer = setTimeout(() => {
      if (!this.exited) this.child.kill("SIGKILL");
    }, KILL_GRACE_MS);
    timer.unref?.();
  }

  private write(message: object): void {
    try {
      this.child.stdin.write(JSON.stringify(message) + "\n");
    } catch {
      // The exit handler reports the end.
    }
  }

  private keepStderr(chunk: string): void {
    const lines = chunk.split(/\r?\n/).filter((line) => line.trim());
    this.stderrLines = [...this.stderrLines, ...lines].slice(-STDERR_LINES);
  }

  private read(chunk: string): void {
    this.buffer += chunk;
    if (!this.paused) this.drain();
  }

  /**
   * Handle the lines read so far, in order. A reply settles a promise whose
   * handlers run later, while notifications apply at once; so after a reply
   * the lines that follow wait for the next turn of the event loop. Otherwise
   * the first words of a steer, read with the reply to the prompt it ended,
   * would land before that prompt finished and split the conversation.
   */
  private drain(): void {
    this.paused = false;
    let newline: number;
    while ((newline = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (!line || !this.handleLine(line) || this.exited) continue;
      if (this.buffer.includes("\n")) {
        this.paused = true;
        setImmediate(() => this.drain());
        return;
      }
    }
  }

  /** Handle one line; true when it was the reply to a request. */
  private handleLine(line: string): boolean {
    let message: {
      id?: number | string | null;
      method?: string;
      params?: unknown;
      result?: unknown;
      error?: { code?: number; message?: string; data?: unknown };
    };
    try {
      message = JSON.parse(line);
    } catch {
      // Some agents log to stdout; keep it with stderr for diagnostics.
      this.keepStderr(line);
      return false;
    }
    if (!message || typeof message !== "object") return false;
    if (typeof message.method === "string") {
      if (message.id === undefined || message.id === null) {
        try {
          this.options.onNotification(message.method, message.params);
        } catch {
          // A bad notification must not break the stream.
        }
        return false;
      }
      void this.answer(message.id, message.method, message.params);
      return false;
    }
    if (typeof message.id !== "number") return false;
    const pending = this.pending.get(message.id);
    if (!pending) return false;
    if (message.error)
      pending.reject(
        new AcpError(
          typeof message.error.code === "number" ? message.error.code : -32603,
          message.error.message || `${pending.method} failed.`,
          message.error.data,
        ),
      );
    else pending.resolve(message.result ?? null);
    return true;
  }

  private async answer(
    id: number | string,
    method: string,
    params: unknown,
  ): Promise<void> {
    try {
      const result = await this.options.onRequest(method, params);
      this.write({ jsonrpc: "2.0", id, result: result ?? null });
    } catch (error) {
      const code = error instanceof AcpError ? error.code : ACP_ERRORS.internal;
      this.write({
        jsonrpc: "2.0",
        id,
        error: {
          code,
          message: error instanceof Error ? error.message : String(error),
        },
      });
    }
  }

  private end(reason: string): void {
    if (this.exited) return;
    // Lines held back after a reply still come before the end.
    while (this.paused) this.drain();
    this.exited = true;
    const detail = this.stderr ? `${reason}\n${this.stderr}` : reason;
    for (const pending of [...this.pending.values()])
      pending.reject(new AcpError(-32099, detail));
    this.pending.clear();
    this.options.onExit(detail);
  }
}
