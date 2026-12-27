import { execFile, spawn } from "node:child_process";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { homedir, hostname } from "node:os";

/**
 * What the Computer use and Browser use built-ins need from the machine that
 * runs Codex Deck: run commands, start long-lived processes (installers,
 * windows), and look at files. Injectable, so tests use a fake Mac.
 */

/** How much output a launched process keeps for the settings page log. */
const OUTPUT_LOG_LIMIT = 8_000;

export interface CommandResult {
  /** Exit code; null when the process was killed (for example on timeout). */
  code: number | null;
  stdout: string;
  stderr: string;
}

export interface LaunchedProcess {
  /** Resolves with the exit code once the process ends. */
  done: Promise<number | null>;
  output(): string;
  running(): boolean;
  kill(): void;
}

export interface HostSystem {
  platform: NodeJS.Platform;
  hostname(): string;
  homedir(): string;
  env: NodeJS.ProcessEnv;
  /** Opens a desktop app. It can outlive Deck and has no job timeout. */
  openApplication(command: string, args: readonly string[]): Promise<void>;
  /** Runs to completion. Rejects only when the command cannot start. */
  run(
    command: string,
    args: readonly string[],
    options: { timeoutMs: number },
  ): Promise<CommandResult>;
  /** Starts a process that may outlive the request (windows, installers). */
  launch(
    command: string,
    args: readonly string[],
    options: { timeoutMs: number; onOutput?: (text: string) => void },
  ): LaunchedProcess;
  isExecutable(path: string): Promise<boolean>;
  exists(path: string): Promise<boolean>;
}

export function nodeHostSystem(): HostSystem {
  return {
    platform: process.platform,
    hostname,
    homedir,
    env: process.env,
    openApplication(command, args) {
      return new Promise((resolve, reject) => {
        const child = spawn(command, args, { detached: true, stdio: "ignore" });
        child.once("error", reject);
        child.once("spawn", () => {
          child.unref();
          resolve();
        });
      });
    },
    run(command, args, { timeoutMs }) {
      return new Promise((resolve, reject) => {
        execFile(
          command,
          [...args],
          {
            windowsHide: true,
            timeout: timeoutMs,
            maxBuffer: 4 * 1024 * 1024,
            encoding: "utf8",
          },
          (error, stdout, stderr) => {
            const code = (error as NodeJS.ErrnoException | null)?.code;
            if (typeof code === "string") return reject(error);
            const killed = Boolean(
              error && (error as { killed?: boolean }).killed,
            );
            resolve({
              code: error ? (typeof code === "number" ? code : null) : 0,
              stdout: String(stdout ?? ""),
              stderr:
                String(stderr ?? "") ||
                (killed ? `Timed out after ${timeoutMs} ms.` : ""),
            });
          },
        );
      });
    },
    launch(command, args, { timeoutMs, onOutput }) {
      const child = spawn(command, [...args], {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      const append = (chunk: Buffer | string) => {
        const text = String(chunk);
        output = (output + text).slice(-OUTPUT_LOG_LIMIT);
        onOutput?.(text);
      };
      child.stdout?.on("data", append);
      child.stderr?.on("data", append);
      let exited = false;
      const done = new Promise<number | null>((resolve) => {
        child.once("exit", (code) => {
          exited = true;
          resolve(code);
        });
        child.once("error", (error) => {
          exited = true;
          append(`${error.message}\n`);
          resolve(null);
        });
      });
      const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
      timer.unref?.();
      void done.finally(() => clearTimeout(timer));
      // Never keep Codex Deck alive for a window or an installer.
      child.unref();
      (child.stdout as { unref?: () => void } | null)?.unref?.();
      (child.stderr as { unref?: () => void } | null)?.unref?.();
      return {
        done,
        output: () => output,
        running: () => !exited,
        kill: () => {
          if (!exited) child.kill("SIGTERM");
        },
      };
    },
    isExecutable: (path) =>
      access(path, constants.X_OK).then(
        () => true,
        () => false,
      ),
    exists: (path) =>
      access(path).then(
        () => true,
        () => false,
      ),
  };
}

/** The `codex` facade methods the built-ins use to edit Codex's MCP servers. */
export interface CodexMcpConfigAccess {
  readMcpServerConfigs?: () => Promise<Record<string, Record<string, unknown>>>;
  writeMcpServerConfig?: (
    name: string,
    value: Record<string, unknown> | null,
  ) => Promise<void>;
}

export type Browser = "chrome" | "edge";

/** The browsers the extension supports, as macOS knows the apps. */
export const BROWSERS: Record<Browser, { name: string; app: string }> = {
  chrome: { name: "Google Chrome", app: "Google Chrome" },
  edge: { name: "Microsoft Edge", app: "Microsoft Edge" },
};
