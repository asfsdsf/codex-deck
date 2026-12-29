import { execa } from "execa";
import { writeFileAtomic } from "./atomic-file";
import {
  copyWindowsBuildInputs,
  type WindowsTrayUpdates,
} from "./windows-tray-updates";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { access, mkdir, readFile, realpath, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type {
  CodexDeckUpdateMethod,
  CodexDeckUpdateOutputResponse,
  CodexDeckUpdateRequest,
  CodexDeckUpdateResponse,
  CodexDeckUpdateStatusResponse,
} from "./storage";

const NPM_PACKAGE_NAME = "codex-deck";
const UPDATE_SETTINGS_FILE = "update-settings.json";
const ACTIVE_PROJECT_ROOT_FILE = "active-project-root";
const DEFAULT_COMMAND_TIMEOUT_MS = 15 * 60 * 1000;
const NPM_CHECK_TIMEOUT_MS = 30 * 1000;
const MAX_UPDATE_OUTPUT_LENGTH = 1024 * 1024;

interface DaemonUpdateCommandOptions {
  cwd?: string;
  timeoutMs: number;
  onOutput?: (output: string) => void;
}

interface DaemonUpdateSettings {
  method: CodexDeckUpdateMethod;
  sourceRoot: string;
}

export interface DaemonUpdateCommandResult {
  stdout: string;
  stderr: string;
}

export type RunDaemonUpdateCommand = (
  command: string,
  args: string[],
  options: DaemonUpdateCommandOptions,
) => Promise<DaemonUpdateCommandResult>;

export interface DaemonUpdaterOptions {
  currentVersion: string;
  managed: boolean;
  stateDir?: string;
  commandPath?: string;
  startDirectory?: string;
  npmExecutable?: string;
  pnpmExecutable?: string;
  runCommand?: RunDaemonUpdateCommand;
  scheduleRestart?: () => void;
  windowsTray?: WindowsTrayUpdates;
  now?: () => Date;
}

interface PackageManifest {
  name?: unknown;
  version?: unknown;
  scripts?: {
    build?: unknown;
  };
}

function normalizeVersion(value: string): string {
  return value.trim().replace(/^v/, "");
}

function parseVersion(value: string): {
  core: number[];
  prerelease: string[];
} | null {
  const normalized = normalizeVersion(value);
  const match = normalized.match(
    /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/,
  );
  if (!match) {
    return null;
  }
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4]?.split(".") ?? [],
  };
}

export function isVersionNewer(candidate: string, current: string): boolean {
  const candidateVersion = parseVersion(candidate);
  const currentVersion = parseVersion(current);
  if (!candidateVersion || !currentVersion) {
    return normalizeVersion(candidate) !== normalizeVersion(current);
  }

  for (let index = 0; index < candidateVersion.core.length; index += 1) {
    if (candidateVersion.core[index] !== currentVersion.core[index]) {
      return candidateVersion.core[index] > currentVersion.core[index];
    }
  }

  if (candidateVersion.prerelease.length === 0) {
    return currentVersion.prerelease.length > 0;
  }
  if (currentVersion.prerelease.length === 0) {
    return false;
  }

  const length = Math.max(
    candidateVersion.prerelease.length,
    currentVersion.prerelease.length,
  );
  for (let index = 0; index < length; index += 1) {
    const candidatePart = candidateVersion.prerelease[index];
    const currentPart = currentVersion.prerelease[index];
    if (candidatePart === undefined) {
      return false;
    }
    if (currentPart === undefined) {
      return true;
    }
    if (candidatePart === currentPart) {
      continue;
    }
    const candidateNumber = /^\d+$/.test(candidatePart)
      ? Number(candidatePart)
      : null;
    const currentNumber = /^\d+$/.test(currentPart)
      ? Number(currentPart)
      : null;
    if (candidateNumber !== null && currentNumber !== null) {
      return candidateNumber > currentNumber;
    }
    if (candidateNumber !== null) {
      return false;
    }
    if (currentNumber !== null) {
      return true;
    }
    return candidatePart.localeCompare(currentPart) > 0;
  }
  return false;
}

async function defaultRunCommand(
  command: string,
  args: string[],
  options: DaemonUpdateCommandOptions,
): Promise<DaemonUpdateCommandResult> {
  // npm and pnpm on Windows are usually .cmd shims. Keep the arguments
  // separate so a path containing spaces or shell punctuation stays one path.
  const child = execa(command, args, {
    cwd: options.cwd,
    windowsHide: true,
    env: { NO_COLOR: "1", FORCE_COLOR: "0" },
    timeout: options.timeoutMs,
    maxBuffer: 10 * 1024 * 1024,
    stripFinalNewline: false,
    reject: false,
  });
  child.stdout
    ?.setEncoding("utf8")
    .on("data", (output: string) => options.onOutput?.(output));
  child.stderr
    ?.setEncoding("utf8")
    .on("data", (output: string) => options.onOutput?.(output));
  const result = await child;
  if (result instanceof Error) {
    const detail = (result.stderr || result.stdout).trim();
    throw new Error(command + " failed: " + (detail || result.message));
  }
  return { stdout: result.stdout, stderr: result.stderr };
}

function parseNpmVersionOutput(output: string): string {
  const trimmed = output.trim();
  if (!trimmed) {
    throw new Error("npm did not return a codex-deck version");
  }
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (typeof parsed === "string" && parsed.trim()) {
      return normalizeVersion(parsed);
    }
    if (Array.isArray(parsed)) {
      const last = parsed.at(-1);
      if (typeof last === "string" && last.trim()) {
        return normalizeVersion(last);
      }
    }
  } catch {
    // npm may emit a plain version when a user-level config changes output.
  }
  if (/^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(trimmed)) {
    return normalizeVersion(trimmed);
  }
  throw new Error(`npm returned an invalid codex-deck version: ${trimmed}`);
}

async function readPackageManifest(
  projectRoot: string,
): Promise<PackageManifest> {
  const content = await readFile(join(projectRoot, "package.json"), "utf-8");
  return JSON.parse(content) as PackageManifest;
}

function normalizeOptionalPath(value: string | undefined): string {
  return value?.trim() ? resolve(value.trim()) : "";
}

function resolveUserPath(value: string): string {
  const trimmed = value.trim();
  if (trimmed === "~") {
    return homedir();
  }
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return resolve(homedir(), trimmed.slice(2));
  }
  return resolve(trimmed);
}

function legacyRunnerMatchesCurrentProcess(runnerPath: string): boolean {
  const entryPath = process.argv[1]?.trim();
  if (!entryPath || !process.argv.includes("--no-open")) {
    return false;
  }
  try {
    return readFileSync(runnerPath, "utf-8").includes(resolve(entryPath));
  } catch {
    return false;
  }
}

export function createDaemonUpdaterOptionsFromEnvironment(
  currentVersion: string,
): DaemonUpdaterOptions {
  const defaultStateDir = join(
    process.env.XDG_STATE_HOME?.trim() || join(homedir(), ".local", "state"),
    "codex-deck",
  );
  const defaultCommandPath = join(
    process.env.XDG_BIN_HOME?.trim() || join(homedir(), ".local", "bin"),
    "codex-deck-daemon",
  );
  const stateDir =
    normalizeOptionalPath(process.env.CODEX_DECK_DAEMON_STATE_DIR) ||
    defaultStateDir;
  const commandPath =
    normalizeOptionalPath(process.env.CODEX_DECK_DAEMON_COMMAND_PATH) ||
    defaultCommandPath;
  const startDirectory = normalizeOptionalPath(
    process.env.CODEX_DECK_DAEMON_START_DIRECTORY,
  );
  const explicitlyManaged =
    process.env.CODEX_DECK_DAEMON_MANAGED?.trim() === "1";
  const runnerPath = join(stateDir, "run-server.sh");
  const legacyDaemonDetected =
    process.env.NODE_ENV === "production" &&
    existsSync(commandPath) &&
    legacyRunnerMatchesCurrentProcess(runnerPath);
  return {
    currentVersion,
    managed: explicitlyManaged || legacyDaemonDetected,
    stateDir,
    commandPath,
    startDirectory: startDirectory || process.cwd(),
    npmExecutable: process.env.CODEX_DECK_DAEMON_NPM_BIN?.trim() || "npm",
    pnpmExecutable: process.env.CODEX_DECK_DAEMON_PNPM_BIN?.trim() || "pnpm",
  };
}

export class DaemonUpdater {
  private readonly currentVersion: string;
  private readonly managed: boolean;
  private readonly stateDir: string;
  private readonly commandPath: string;
  private readonly windowsTray?: WindowsTrayUpdates;
  private restartPending = false;
  private readonly defaultSourceRoot: string;
  private readonly npmExecutable: string;
  private readonly pnpmExecutable: string;
  private readonly runCommand: RunDaemonUpdateCommand;
  private readonly scheduleRestart: () => void;
  private readonly now: () => Date;
  private readonly daemonStartedAt: string;
  private updateInProgress = false;
  private latestNpmVersion: string | null = null;
  private npmCheckedAt: string | null = null;
  private updateId: string | null = null;
  private updateOutput = "";
  private outputTruncated = false;
  private readonly outputListeners = new Set<() => void>();

  constructor(options: DaemonUpdaterOptions) {
    this.currentVersion = normalizeVersion(options.currentVersion || "0.0.0");
    this.managed = options.managed;
    this.windowsTray = options.windowsTray;
    this.stateDir =
      this.windowsTray?.stateDir ?? normalizeOptionalPath(options.stateDir);
    this.commandPath = normalizeOptionalPath(options.commandPath);
    this.defaultSourceRoot =
      normalizeOptionalPath(options.startDirectory) ||
      (this.windowsTray ? "" : process.cwd());
    this.npmExecutable = options.npmExecutable?.trim() || "npm";
    this.pnpmExecutable = options.pnpmExecutable?.trim() || "pnpm";
    this.runCommand = options.runCommand ?? defaultRunCommand;
    this.now = options.now ?? (() => new Date());
    this.daemonStartedAt = this.now().toISOString();
    this.scheduleRestart =
      options.scheduleRestart ??
      (() => {
        const timer = setTimeout(() => {
          this.appendOutput(`\n$ ${this.commandPath} restart-after-update\n`);
          const child = spawn(this.commandPath, ["restart-after-update"], {
            cwd: this.defaultSourceRoot,
            env: process.env,
            detached: true,
            stdio: ["ignore", "pipe", "pipe"],
          });
          child.stdout?.setEncoding("utf-8");
          child.stderr?.setEncoding("utf-8");
          child.stdout?.on("data", (output: string) =>
            this.appendOutput(output),
          );
          child.stderr?.on("data", (output: string) =>
            this.appendOutput(output),
          );
          child.on("error", (error) => {
            this.appendOutput(`Restart failed: ${error.message}\n`);
          });
          child.on("exit", (code, signal) => {
            if (code !== null && code !== 0) {
              this.appendOutput(`Restart command exited with code ${code}.\n`);
            } else if (signal) {
              this.appendOutput(`Restart command stopped by ${signal}.\n`);
            }
          });
          child.unref();
        }, 1_000);
        timer.unref?.();
      });
  }

  private unavailableReason(): string | null {
    if (!this.managed) {
      if (process.platform === "win32") {
        return "Live updates are available only in the Windows tray app. Open Codex Deck.exe from the extracted Windows ZIP.";
      }
      return "Live updates are available only when codex-deck is running through codex-deck-daemon.";
    }
    if (!this.stateDir || (!this.commandPath && !this.windowsTray)) {
      return "The daemon update environment is incomplete. Reinstall the daemon from this codex-deck version.";
    }
    return null;
  }

  getOutput(): CodexDeckUpdateOutputResponse {
    return {
      updateId: this.updateId,
      output: this.updateOutput,
      truncated: this.outputTruncated,
      updateInProgress: this.updateInProgress,
    };
  }

  subscribeOutput(listener: () => void): () => void {
    this.outputListeners.add(listener);
    return () => {
      this.outputListeners.delete(listener);
    };
  }

  private appendOutput(output: string): void {
    this.updateOutput += output;
    if (this.updateOutput.length > MAX_UPDATE_OUTPUT_LENGTH) {
      this.updateOutput = this.updateOutput.slice(-MAX_UPDATE_OUTPUT_LENGTH);
      this.outputTruncated = true;
    }
    for (const listener of this.outputListeners) {
      listener();
    }
  }

  private async runUpdateCommand(
    command: string,
    args: string[],
    options: DaemonUpdateCommandOptions,
  ): Promise<DaemonUpdateCommandResult> {
    this.appendOutput(`\n$ ${[command, ...args].join(" ")}\n`);
    let streamed = false;
    const result = await this.runCommand(command, args, {
      ...options,
      onOutput: (output) => {
        streamed = true;
        this.appendOutput(output);
      },
    });
    if (!streamed) {
      this.appendOutput(result.stdout + result.stderr);
    }
    return result;
  }

  private async readSettings(): Promise<DaemonUpdateSettings> {
    const fallback: DaemonUpdateSettings = {
      method: "source",
      sourceRoot: this.defaultSourceRoot,
    };
    if (!this.stateDir) {
      return fallback;
    }
    try {
      const content = await readFile(
        this.windowsTray?.settingsPath ??
          join(this.stateDir, UPDATE_SETTINGS_FILE),
        "utf-8",
      );
      const parsed = JSON.parse(content) as Partial<DaemonUpdateSettings>;
      return {
        method: parsed.method === "npm" ? "npm" : "source",
        sourceRoot:
          typeof parsed.sourceRoot === "string" && parsed.sourceRoot.trim()
            ? resolve(parsed.sourceRoot.trim())
            : fallback.sourceRoot,
      };
    } catch {
      return fallback;
    }
  }

  private async writeAtomic(path: string, content: string): Promise<void> {
    await mkdir(this.stateDir, { recursive: true, mode: 0o700 });
    await writeFileAtomic(path, content, 0o600);
  }

  private async writeSettings(settings: DaemonUpdateSettings): Promise<void> {
    await this.writeAtomic(
      join(this.stateDir, UPDATE_SETTINGS_FILE),
      `${JSON.stringify(settings, null, 2)}\n`,
    );
  }

  private async activateProjectRoot(projectRoot: string): Promise<void> {
    if (projectRoot.includes("\n") || projectRoot.includes("\r")) {
      throw new Error("The project root must not contain line breaks");
    }
    await access(join(projectRoot, "dist", "index.js"));
    await this.writeAtomic(
      join(this.stateDir, ACTIVE_PROJECT_ROOT_FILE),
      `${projectRoot}\n`,
    );
  }

  async getStatus(): Promise<CodexDeckUpdateStatusResponse> {
    const settings = await this.readSettings();
    const unavailableReason = this.unavailableReason();
    return {
      daemonManaged: this.managed,
      ...(this.windowsTray && {
        windowsTray: { releaseId: this.windowsTray.releaseId },
      }),
      restartSupported: unavailableReason === null,
      unavailableReason,
      currentVersion: this.currentVersion,
      updateMethod: settings.method,
      sourceRoot: settings.sourceRoot,
      defaultSourceRoot: this.defaultSourceRoot,
      daemonStartedAt: this.daemonStartedAt,
      updateInProgress: this.updateInProgress,
      npm: {
        checked: this.latestNpmVersion !== null,
        latestVersion: this.latestNpmVersion,
        updateAvailable: this.latestNpmVersion
          ? isVersionNewer(this.latestNpmVersion, this.currentVersion)
          : null,
        checkedAt: this.npmCheckedAt,
      },
    };
  }

  async checkNpm(
    captureOutput = false,
  ): Promise<CodexDeckUpdateStatusResponse> {
    const runCommand = captureOutput
      ? this.runUpdateCommand.bind(this)
      : this.runCommand;
    const result = await runCommand(
      this.npmExecutable,
      ["view", `${NPM_PACKAGE_NAME}@latest`, "version", "--json"],
      { timeoutMs: NPM_CHECK_TIMEOUT_MS },
    );
    this.latestNpmVersion = parseNpmVersionOutput(result.stdout);
    this.npmCheckedAt = this.now().toISOString();
    return await this.getStatus();
  }

  private assertCanUpdate(): void {
    const unavailableReason = this.unavailableReason();
    if (unavailableReason) {
      throw new Error(unavailableReason);
    }
    if (this.updateInProgress || this.restartPending) {
      throw new Error("A daemon update is already in progress");
    }
  }

  private async updateFromNpm(
    settings: DaemonUpdateSettings,
    windowsReleaseId?: string,
  ): Promise<{ installedVersion: string; sourceRoot: null }> {
    const checked = await this.checkNpm(true);
    const latestVersion = checked.npm.latestVersion;
    if (!latestVersion) {
      throw new Error("npm did not return a codex-deck version");
    }

    const releasesRoot = join(this.stateDir, "releases");
    await mkdir(releasesRoot, { recursive: true, mode: 0o700 });
    const safeVersion = latestVersion.replace(/[^0-9A-Za-z._-]/g, "-");
    const releaseRoot =
      this.windowsTray && windowsReleaseId
        ? await this.windowsTray.prepare(windowsReleaseId)
        : join(releasesRoot, `npm-${safeVersion}-${randomUUID()}`);
    if (!this.windowsTray)
      await mkdir(releaseRoot, { recursive: true, mode: 0o700 });
    try {
      await this.runUpdateCommand(
        this.npmExecutable,
        [
          "install",
          "--prefix",
          releaseRoot,
          "--omit=dev",
          "--no-audit",
          "--no-fund",
          `${NPM_PACKAGE_NAME}@${latestVersion}`,
        ],
        { timeoutMs: DEFAULT_COMMAND_TIMEOUT_MS },
      );
      const packageRoot = join(releaseRoot, "node_modules", NPM_PACKAGE_NAME);
      const manifest = await readPackageManifest(packageRoot);
      if (
        manifest.name !== NPM_PACKAGE_NAME ||
        normalizeVersion(String(manifest.version ?? "")) !== latestVersion
      ) {
        throw new Error(
          "The npm release did not contain the expected codex-deck package",
        );
      }
      if (this.windowsTray && windowsReleaseId) {
        await this.windowsTray.stage(windowsReleaseId, packageRoot, {
          ...settings,
          method: "npm",
        });
      } else {
        await this.writeSettings({ ...settings, method: "npm" });
        try {
          await this.activateProjectRoot(packageRoot);
        } catch (error) {
          await this.writeSettings(settings).catch(() => {});
          throw error;
        }
      }
      return { installedVersion: latestVersion, sourceRoot: null };
    } catch (error) {
      await rm(releaseRoot, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  }

  private async updateFromSource(
    sourceRootInput: string | undefined,
    windowsReleaseId?: string,
  ): Promise<{ installedVersion: string; sourceRoot: string }> {
    if (!sourceRootInput?.trim()) {
      throw new Error("sourceRoot is required for a source update");
    }
    const sourceRoot = await realpath(resolveUserPath(sourceRootInput)).catch(
      () => {
        throw new Error(
          `Source project root does not exist: ${sourceRootInput.trim()}`,
        );
      },
    );
    if (sourceRoot.includes("\n") || sourceRoot.includes("\r")) {
      throw new Error("The source project root must not contain line breaks");
    }
    const manifest = await readPackageManifest(sourceRoot).catch((error) => {
      if (error instanceof SyntaxError) {
        throw new Error(
          `Invalid package.json in source project root: ${sourceRoot}`,
        );
      }
      throw new Error(
        `package.json was not found in source project root: ${sourceRoot}`,
      );
    });
    if (manifest.name !== NPM_PACKAGE_NAME) {
      throw new Error(
        `Source project package must be named ${NPM_PACKAGE_NAME}: ${sourceRoot}`,
      );
    }
    if (manifest.scripts?.build === undefined) {
      throw new Error(
        `Source project does not define a build script: ${sourceRoot}`,
      );
    }

    this.appendOutput(`Source project: ${sourceRoot}\n`);
    const buildRoot =
      this.windowsTray && windowsReleaseId
        ? await this.windowsTray.prepare(windowsReleaseId)
        : sourceRoot;
    try {
      if (this.windowsTray) {
        this.appendOutput(
          "Copying build inputs to a local Windows directory…\n",
        );
        await copyWindowsBuildInputs(sourceRoot, buildRoot);
      }
      const options = { cwd: buildRoot, timeoutMs: DEFAULT_COMMAND_TIMEOUT_MS };
      const dir = this.windowsTray ? [] : ["--dir", buildRoot];
      await this.runUpdateCommand(
        this.pnpmExecutable,
        // The local app builds wire, but never needs the remote server's
        // database tooling or its postinstall downloads.
        [
          ...dir,
          ...(this.windowsTray ? ["--filter", ".", "--filter", "./wire"] : []),
          "install",
          "--frozen-lockfile",
        ],
        options,
      );
      await this.runUpdateCommand(
        this.pnpmExecutable,
        [...dir, "build"],
        options,
      );
      if (this.windowsTray && windowsReleaseId) {
        await this.windowsTray.stage(windowsReleaseId, buildRoot, {
          method: "source",
          sourceRoot,
        });
      } else {
        const previousSettings = await this.readSettings();
        await this.writeSettings({ method: "source", sourceRoot });
        try {
          await this.activateProjectRoot(sourceRoot);
        } catch (error) {
          await this.writeSettings(previousSettings).catch(() => {});
          throw error;
        }
      }
    } catch (error) {
      if (this.windowsTray && buildRoot !== sourceRoot) {
        await rm(buildRoot, { recursive: true, force: true }).catch(() => {});
      }
      throw error;
    }
    return {
      installedVersion: normalizeVersion(String(manifest.version ?? "0.0.0")),
      sourceRoot,
    };
  }

  async update(
    request: CodexDeckUpdateRequest,
  ): Promise<CodexDeckUpdateResponse> {
    this.assertCanUpdate();
    this.updateInProgress = true;
    this.updateId = randomUUID();
    this.updateOutput = "";
    this.outputTruncated = false;
    this.appendOutput(
      request.method === "source"
        ? "Starting source build and restart.\n"
        : "Starting npm update and restart.\n",
    );
    try {
      const settings = await this.readSettings();
      const windowsReleaseId = this.windowsTray
        ? request.method + "-" + this.updateId.replaceAll("-", "")
        : undefined;
      const result =
        request.method === "npm"
          ? await this.updateFromNpm(settings, windowsReleaseId)
          : await this.updateFromSource(request.sourceRoot, windowsReleaseId);
      this.scheduleRestart();
      this.restartPending = Boolean(this.windowsTray);
      this.appendOutput("\nUpdate completed. Daemon restart scheduled.\n");
      return {
        ok: true,
        method: request.method,
        installedVersion: result.installedVersion,
        sourceRoot: result.sourceRoot,
        restartScheduled: true,
        ...(windowsReleaseId && { windowsReleaseId }),
        daemonStartedAt: this.daemonStartedAt,
        message:
          request.method === "npm"
            ? `Installed codex-deck ${result.installedVersion} from npm.`
            : `Built codex-deck from ${result.sourceRoot}.`,
      };
    } catch (error) {
      this.appendOutput(
        `\nUpdate failed: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      throw error;
    } finally {
      this.updateInProgress = false;
      this.appendOutput("");
    }
  }
}
