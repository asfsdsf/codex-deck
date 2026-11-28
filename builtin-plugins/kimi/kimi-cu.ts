import { execFile, spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, readFile } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { PluginError } from "../../api/plugins/errors";
import {
  KIMI_INSTALL_COMMAND,
  KIMI_MCP_SERVER_NAME,
  type KimiActionResult,
  type KimiAppStatus,
  type KimiBridgeStatus,
  type KimiBrowser,
  type KimiBrowserInfo,
  type KimiCodexConnection,
  type KimiFeatureSwitches,
  type KimiHealthCheck,
  type KimiHealthItem,
  type KimiInstallState,
  type KimiPermissionKind,
  type KimiPermissions,
  type KimiServiceState,
  type KimiStatus,
} from "./types";

/**
 * Codex Deck's side of Kimi Computer Use: it finds Moonshot's KimiCU.app on
 * this machine, reads its state through the app's own CLI, opens its native
 * windows (control panel, permission guide), and adds its CodeAct MCP server
 * to Codex. KimiCU holds the macOS permissions in its own launchd service, so
 * Codex Deck never needs Accessibility or Screen Recording itself.
 */

export const KIMI_APP_BUNDLE = "/Applications/KimiCU.app";
/** The arguments KimiCU's "Connect local agents" uses for Codex. */
export const KIMI_MCP_ARGS = ["mcp", "-s", "user", "--surface", "codeact"];

export const SYSTEM_SETTINGS_URLS: Record<KimiPermissionKind, string> = {
  accessibility:
    "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
  "screen-recording":
    "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
};

/** The Kimi extension in each store (the ids KimiCU itself verifies). */
export const EXTENSION_STORES: Record<
  KimiBrowser,
  { name: string; app: string; url: string }
> = {
  chrome: {
    name: "Google Chrome",
    app: "Google Chrome",
    url: "https://chromewebstore.google.com/detail/kimi/fldmhceldgbpfpkbgopacenieobmligc",
  },
  edge: {
    name: "Microsoft Edge",
    app: "Microsoft Edge",
    url: "https://microsoftedge.microsoft.com/addons/detail/kimi/bnlffdbcfnanfbknnlaflhlhkocccckg",
  },
};

const PROBE_TIMEOUT_MS = 5_000;
const CHECK_TIMEOUT_MS = 90_000;
const BRIDGE_TIMEOUT_MS = 20_000;
const REPAIR_TIMEOUT_MS = 60_000;
const INSTALL_TIMEOUT_MS = 15 * 60_000;
/** Guide windows wait for the user; stop waiting after this long. */
const WINDOW_LIFETIME_MS = 15 * 60_000;
/** How long a window command may take to fail before we call it open. */
const WINDOW_SETTLE_MS = 1_200;
const STATUS_CACHE_MS = 1_500;
const INSTALL_LOG_LIMIT = 8_000;

/* ------------------------------------------------------------------ */
/* System access (injectable for tests)                               */
/* ------------------------------------------------------------------ */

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

export interface KimiSystem {
  platform: NodeJS.Platform;
  hostname(): string;
  homedir(): string;
  env: NodeJS.ProcessEnv;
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
  readFile(path: string): Promise<string>;
}

export function nodeKimiSystem(): KimiSystem {
  return {
    platform: process.platform,
    hostname,
    homedir,
    env: process.env,
    run(command, args, { timeoutMs }) {
      return new Promise((resolve, reject) => {
        execFile(
          command,
          [...args],
          { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, encoding: "utf8" },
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
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      const append = (chunk: Buffer | string) => {
        const text = String(chunk);
        output = (output + text).slice(-INSTALL_LOG_LIMIT);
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
    readFile: (path) => readFile(path, "utf8"),
  };
}

/* ------------------------------------------------------------------ */
/* Paths and parsing                                                  */
/* ------------------------------------------------------------------ */

export interface KimiPaths {
  appBundle: string;
  cli: string;
  mcpLauncher: string;
  infoPlist: string;
  /** The daemon binary bundled in KimiCU.app. */
  webbridge: string;
  /** The daemon a standalone extension install puts in the home folder. */
  webbridgeFallback: string;
  settingsFile: string;
}

export function kimiPaths(env: NodeJS.ProcessEnv, home: string): KimiPaths {
  const appBundle = env.KIMI_CU_APP_BUNDLE?.trim() || KIMI_APP_BUNDLE;
  return {
    appBundle,
    cli: join(appBundle, "Contents", "MacOS", "kimi-cu"),
    mcpLauncher: join(appBundle, "Contents", "Resources", "kimi-cu-mcp"),
    infoPlist: join(appBundle, "Contents", "Info.plist"),
    webbridge: join(
      appBundle,
      "Contents",
      "Resources",
      "webbridge",
      "kimi-webbridge",
    ),
    webbridgeFallback: join(home, ".kimi-webbridge", "bin", "kimi-webbridge"),
    settingsFile: join(home, ".kimi-cu", "cua-settings.json"),
  };
}

/** `permissions: accessibility=true screenRecording=false` (xpc-ping and friends). */
export function parsePermissionStatus(
  output: string,
): { accessibility: boolean; screenRecording: boolean } | null {
  const match =
    /(?:permissions|permissionStatus):\s*accessibility=(true|false)\s+screenRecording=(true|false)/.exec(
      output,
    );
  if (!match) return null;
  return {
    accessibility: match[1] === "true",
    screenRecording: match[2] === "true",
  };
}

export function parseRuntimeSocket(output: string): boolean | null {
  const match = /runtimeSocket:\s*([A-Za-z-]+)/.exec(output);
  return match ? match[1] === "listening" : null;
}

/** `SMAppService status=1 (1=enabled,2=requiresApproval,3=notFound,0=notRegistered)`. */
export function parseServiceState(output: string): KimiServiceState {
  const match = /status=(\d+)/.exec(output);
  switch (match?.[1]) {
    case "1":
      return "enabled";
    case "2":
      return "requires-approval";
    case "3":
      return "not-found";
    case "0":
      return "not-registered";
    default:
      return "unknown";
  }
}

/** `~/.kimi-cu/cua-settings.json`: `{ "enabled_domains": ["computer-use"] }`. */
export function parseFeatureSwitches(text: string | null): KimiFeatureSwitches {
  if (text === null) return { computerUse: null, browserUse: null };
  try {
    const domains = (JSON.parse(text) as { enabled_domains?: unknown })
      ?.enabled_domains;
    if (!Array.isArray(domains)) return { computerUse: null, browserUse: null };
    return {
      computerUse: domains.includes("computer-use"),
      browserUse: domains.includes("browser-use"),
    };
  } catch {
    return { computerUse: null, browserUse: null };
  }
}

function firstJsonObject(text: string): Record<string, unknown> | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const value: unknown = JSON.parse(text.slice(start, end + 1));
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

const text = (value: unknown) =>
  typeof value === "string" && value.trim() ? value.trim() : null;

/** `kimi-webbridge status`: `{"addr":"127.0.0.1:10086","running":false,…}`. */
export function parseBridgeStatus(
  output: string,
): Omit<KimiBridgeStatus, "available" | "error"> | null {
  const json = firstJsonObject(output);
  if (!json || typeof json.running !== "boolean") return null;
  return {
    running: json.running,
    addr: text(json.addr),
    version: text(json.version),
    extensionConnected:
      typeof json.extension_connected === "boolean"
        ? json.extension_connected
        : json.running
          ? false
          : null,
    extensionVersion: text(json.extension_version),
    versionMismatch: json.version_mismatch === true,
  };
}

const HEALTH_LABELS: Record<string, string> = {
  accessibility: "Accessibility permission",
  screen_recording: "Screen Recording permission",
  runtime_listening: "CodeAct runtime",
  service_identity_matches: "Service identity",
  codeact_read: "Read-only CodeAct call",
};

/** `kimi-cu fix --check --json`. */
export function parseHealthCheck(
  output: string,
  now: number,
): KimiHealthCheck | null {
  const json = firstJsonObject(output);
  if (!json || typeof json.ok !== "boolean") return null;
  const health =
    json.health && typeof json.health === "object"
      ? (json.health as Record<string, unknown>)
      : {};
  const items: KimiHealthItem[] = Object.entries(health)
    .filter(([, value]) => typeof value === "boolean")
    .map(([id, value]) => ({
      id,
      label: HEALTH_LABELS[id] ?? id.replaceAll("_", " "),
      ok: value as boolean,
    }));
  return {
    ok: json.ok,
    stage: text(json.stage),
    message: text(json.message),
    items,
    checkedAt: now,
  };
}

/** The `[mcp_servers.kimi-cu]` table Codex Deck writes. */
export function kimiMcpServerEntry(paths: KimiPaths): Record<string, unknown> {
  return { command: paths.mcpLauncher, args: [...KIMI_MCP_ARGS] };
}

/** Whether an `[mcp_servers]` entry launches KimiCU (ours or one Kimi wrote). */
export function isKimiMcpEntry(
  entry: Record<string, unknown>,
  paths: KimiPaths,
): boolean {
  const command = typeof entry.command === "string" ? entry.command : "";
  if (!command) return false;
  return (
    command === paths.mcpLauncher ||
    command.includes("/KimiCU.app/") ||
    /(^|\/)kimi-cu-mcp$/.test(command)
  );
}

/** Kimi entries, the canonical name first. */
export function findKimiMcpServers(
  servers: Record<string, Record<string, unknown>>,
  paths: KimiPaths,
): Array<{ name: string; enabled: boolean }> {
  return Object.entries(servers)
    .filter(([, entry]) => isKimiMcpEntry(entry, paths))
    .map(([name, entry]) => ({ name, enabled: entry.enabled !== false }))
    .sort(
      (left, right) =>
        Number(right.name === KIMI_MCP_SERVER_NAME) -
        Number(left.name === KIMI_MCP_SERVER_NAME),
    );
}

/* ------------------------------------------------------------------ */
/* Host                                                               */
/* ------------------------------------------------------------------ */

/** The `codex` facade methods the integration needs. */
export interface CodexMcpConfigAccess {
  readMcpServerConfigs?: () => Promise<Record<string, Record<string, unknown>>>;
  writeMcpServerConfig?: (
    name: string,
    value: Record<string, unknown> | null,
  ) => Promise<void>;
}

type LocalStatus = Pick<
  KimiStatus,
  | "host"
  | "supported"
  | "unsupportedReason"
  | "app"
  | "service"
  | "permissions"
  | "features"
>;

const NO_PERMISSIONS: KimiPermissions = {
  accessibility: null,
  screenRecording: null,
  runtimeListening: null,
  error: null,
};

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

function commandError(result: CommandResult): string {
  return (
    result.stderr.trim() ||
    result.stdout.trim() ||
    (result.code === null
      ? "The command was stopped."
      : `Exit code ${result.code}.`)
  );
}

/**
 * One per Codex Deck process: both built-ins share it, so a window opened
 * from one settings page is not opened twice from the other.
 */
export class KimiHost {
  readonly paths: KimiPaths;
  private readonly windows = new Map<string, LaunchedProcess>();
  private installJob: {
    process: LaunchedProcess;
    startedAt: number;
    finishedAt: number | null;
    exitCode: number | null;
  } | null = null;
  private cached: { at: number; value: Promise<LocalStatus> } | null = null;
  private computerName: Promise<string> | null = null;

  private readonly now: () => number;
  private readonly windowSettleMs: number;

  constructor(
    private readonly system: KimiSystem = nodeKimiSystem(),
    options: { now?: () => number; windowSettleMs?: number } = {},
  ) {
    this.paths = kimiPaths(system.env, system.homedir());
    this.now = options.now ?? Date.now;
    this.windowSettleMs = options.windowSettleMs ?? WINDOW_SETTLE_MS;
  }

  get supported(): boolean {
    return this.system.platform === "darwin";
  }

  private unsupportedReason(): string | null {
    return this.supported
      ? null
      : `Kimi Computer Use runs on macOS; this Codex Deck runs on ${this.system.platform}.`;
  }

  private requireSupported(): void {
    const reason = this.unsupportedReason();
    if (reason) throw new PluginError("conflict", reason);
  }

  private async requireInstalled(): Promise<void> {
    this.requireSupported();
    if (!(await this.system.isExecutable(this.paths.cli)))
      throw new PluginError(
        "not-found",
        `KimiCU.app is not installed at ${this.paths.appBundle}.`,
      );
  }

  /** Forget cached probes after an action that may change them. */
  invalidate(): void {
    this.cached = null;
  }

  /** The Mac's name as the user knows it (System Settings → Sharing). */
  private hostName(): Promise<string> {
    this.computerName ??= (
      this.supported
        ? this.system
            .run("/usr/sbin/scutil", ["--get", "ComputerName"], {
              timeoutMs: PROBE_TIMEOUT_MS,
            })
            .then((result) => (result.code === 0 ? text(result.stdout) : null))
            .catch(() => null)
        : Promise.resolve(null)
    ).then((name) => name ?? this.system.hostname());
    return this.computerName;
  }

  /* ---------------------------- status ---------------------------- */

  private async probeApp(): Promise<KimiAppStatus> {
    const installed = await this.system.isExecutable(this.paths.cli);
    if (!installed)
      return { installed, path: this.paths.appBundle, version: null };
    const result = await this.system
      .run(
        "/usr/bin/plutil",
        [
          "-extract",
          "CFBundleShortVersionString",
          "raw",
          "-o",
          "-",
          this.paths.infoPlist,
        ],
        { timeoutMs: PROBE_TIMEOUT_MS },
      )
      .catch(() => null);
    return {
      installed,
      path: this.paths.appBundle,
      version: result?.code === 0 ? text(result.stdout) : null,
    };
  }

  private async probeService(): Promise<LocalStatus["service"]> {
    try {
      const result = await this.system.run(this.paths.cli, ["service-status"], {
        timeoutMs: PROBE_TIMEOUT_MS,
      });
      const state = parseServiceState(result.stdout);
      return {
        state,
        detail: state === "unknown" ? commandError(result) : null,
      };
    } catch (error) {
      return { state: "unknown", detail: errorText(error) };
    }
  }

  private async probePermissions(): Promise<KimiPermissions> {
    try {
      const result = await this.system.run(this.paths.cli, ["xpc-ping"], {
        timeoutMs: PROBE_TIMEOUT_MS,
      });
      const output = `${result.stdout}\n${result.stderr}`;
      const permissions = parsePermissionStatus(output);
      return {
        accessibility: permissions?.accessibility ?? null,
        screenRecording: permissions?.screenRecording ?? null,
        runtimeListening: parseRuntimeSocket(output),
        error: permissions ? null : commandError(result),
      };
    } catch (error) {
      return { ...NO_PERMISSIONS, error: errorText(error) };
    }
  }

  private async readFeatures(): Promise<KimiFeatureSwitches> {
    const content = await this.system
      .readFile(this.paths.settingsFile)
      .catch(() => null);
    return parseFeatureSwitches(content);
  }

  private async probeLocal(): Promise<LocalStatus> {
    const base = {
      host: await this.hostName(),
      supported: this.supported,
      unsupportedReason: this.unsupportedReason(),
    };
    if (!this.supported)
      return {
        ...base,
        app: { installed: false, path: this.paths.appBundle, version: null },
        service: { state: "unknown", detail: null },
        permissions: NO_PERMISSIONS,
        features: { computerUse: null, browserUse: null },
      };
    const app = await this.probeApp();
    if (!app.installed)
      return {
        ...base,
        app,
        service: { state: "unknown", detail: null },
        permissions: NO_PERMISSIONS,
        features: await this.readFeatures(),
      };
    const [service, permissions, features] = await Promise.all([
      this.probeService(),
      this.probePermissions(),
      this.readFeatures(),
    ]);
    return { ...base, app, service, permissions, features };
  }

  private localStatus(): Promise<LocalStatus> {
    const at = this.now();
    if (!this.cached || at - this.cached.at > STATUS_CACHE_MS) {
      const value = this.probeLocal();
      this.cached = { at, value };
      value.catch(() => {
        if (this.cached?.value === value) this.cached = null;
      });
    }
    return this.cached.value;
  }

  async codexConnection(
    codex: CodexMcpConfigAccess | null,
    configPath: string,
  ): Promise<KimiCodexConnection> {
    const empty = {
      connected: false,
      serverName: null,
      disabled: false,
      configPath,
    };
    if (!codex?.readMcpServerConfigs)
      return { ...empty, available: false, error: null };
    try {
      const servers = findKimiMcpServers(
        await codex.readMcpServerConfigs(),
        this.paths,
      );
      const enabled = servers.find((server) => server.enabled);
      const found = enabled ?? servers[0];
      return {
        available: Boolean(codex.writeMcpServerConfig),
        connected: Boolean(enabled),
        serverName: found?.name ?? null,
        disabled: Boolean(found && !found.enabled),
        configPath,
        error: null,
      };
    } catch (error) {
      return { ...empty, available: false, error: errorText(error) };
    }
  }

  private installState(): KimiInstallState {
    const job = this.installJob;
    if (!job)
      return {
        running: false,
        startedAt: null,
        finishedAt: null,
        exitCode: null,
        log: "",
      };
    return {
      running: job.process.running(),
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      exitCode: job.exitCode,
      log: job.process.output(),
    };
  }

  async status(
    codex: CodexMcpConfigAccess | null,
    configPath: string,
  ): Promise<KimiStatus> {
    const [local, connection] = await Promise.all([
      this.localStatus(),
      this.codexConnection(codex, configPath),
    ]);
    return {
      ...local,
      codex: connection,
      install: this.installState(),
      installCommand: KIMI_INSTALL_COMMAND,
      checkedAt: this.now(),
    };
  }

  private async webbridgePath(): Promise<string | null> {
    if (await this.system.isExecutable(this.paths.webbridge))
      return this.paths.webbridge;
    if (await this.system.isExecutable(this.paths.webbridgeFallback))
      return this.paths.webbridgeFallback;
    return null;
  }

  async bridgeStatus(): Promise<KimiBridgeStatus> {
    const empty: KimiBridgeStatus = {
      available: false,
      running: false,
      addr: null,
      version: null,
      extensionConnected: null,
      extensionVersion: null,
      versionMismatch: false,
      error: null,
    };
    if (!this.supported) return empty;
    const binary = await this.webbridgePath();
    if (!binary) return empty;
    try {
      const result = await this.system.run(binary, ["status"], {
        timeoutMs: PROBE_TIMEOUT_MS,
      });
      const parsed = parseBridgeStatus(result.stdout);
      return parsed
        ? { ...empty, ...parsed, available: true }
        : { ...empty, available: true, error: commandError(result) };
    } catch (error) {
      return { ...empty, available: true, error: errorText(error) };
    }
  }

  async browsers(): Promise<KimiBrowserInfo[]> {
    const home = this.system.homedir();
    return Promise.all(
      (Object.keys(EXTENSION_STORES) as KimiBrowser[]).map(async (id) => {
        const store = EXTENSION_STORES[id];
        const installed =
          this.supported &&
          ((await this.system.exists(`/Applications/${store.app}.app`)) ||
            (await this.system.exists(
              join(home, "Applications", `${store.app}.app`),
            )));
        return { id, name: store.name, installed, storeUrl: store.url };
      }),
    );
  }

  async healthCheck(): Promise<KimiHealthCheck> {
    await this.requireInstalled();
    const result = await this.system.run(
      this.paths.cli,
      ["fix", "--check", "--json"],
      { timeoutMs: CHECK_TIMEOUT_MS },
    );
    this.invalidate();
    const parsed = parseHealthCheck(result.stdout, this.now());
    if (!parsed)
      throw new PluginError(
        "upstream",
        `KimiCU did not report a check result: ${commandError(result)}`,
      );
    return parsed;
  }

  /* ---------------------------- actions --------------------------- */

  /**
   * Opens one of KimiCU's native windows on this machine. A window of the
   * same kind that is still open is reused instead of opening another.
   */
  private async openWindow(
    key: string,
    args: readonly string[],
    opened: string,
  ): Promise<KimiActionResult & { exited: boolean; exitCode: number | null }> {
    await this.requireInstalled();
    const existing = this.windows.get(key);
    if (existing?.running())
      return {
        message: `Already open on ${await this.hostName()}.`,
        exited: false,
        exitCode: null,
      };
    const window = this.system.launch(this.paths.cli, args, {
      timeoutMs: WINDOW_LIFETIME_MS,
    });
    this.windows.set(key, window);
    void window.done.then(() => {
      if (this.windows.get(key) === window) this.windows.delete(key);
      this.invalidate();
    });
    let settle: ReturnType<typeof setTimeout> | undefined;
    const exitCode = await Promise.race([
      window.done,
      new Promise<"open">((resolve) => {
        settle = setTimeout(() => resolve("open"), this.windowSettleMs);
      }),
    ]).finally(() => clearTimeout(settle));
    if (exitCode === "open")
      return {
        message: `${opened} on ${await this.hostName()}.`,
        exited: false,
        exitCode: null,
      };
    return { message: window.output().trim(), exited: true, exitCode };
  }

  async openControlPanel(): Promise<KimiActionResult> {
    const result = await this.openWindow(
      "control-panel",
      ["preview-control-panel"],
      "Opened the Kimi Computer Use panel",
    );
    if (result.exited && result.exitCode !== 0)
      throw new PluginError(
        "upstream",
        `KimiCU could not open its panel: ${result.message || `exit code ${result.exitCode}`}`,
      );
    return { message: result.message || "The Kimi panel closed." };
  }

  /** Kimi's own permission walkthrough (it opens System Settings and guides the drag). */
  async openPermissionGuide(): Promise<KimiActionResult> {
    const result = await this.openWindow(
      "permissions",
      ["preview-onboarding"],
      "Opened the Kimi permission guide",
    );
    if (!result.exited || result.exitCode === 0)
      return { message: result.message || "The permission guide closed." };
    // Older KimiCU builds have no onboarding preview: ask for both instead.
    return this.requestPermissions(["accessibility", "screen-recording"]);
  }

  async requestPermission(kind: KimiPermissionKind): Promise<KimiActionResult> {
    return this.requestPermissions([kind]);
  }

  private async requestPermissions(
    kinds: readonly KimiPermissionKind[],
  ): Promise<KimiActionResult> {
    const flags = kinds.map((kind) =>
      kind === "accessibility" ? "--ax" : "--screen",
    );
    const result = await this.openWindow(
      "permissions",
      ["request-permissions", ...flags],
      "Opened the Kimi permission guide",
    );
    if (!result.exited) return { message: result.message };
    const granted = parsePermissionStatus(result.message);
    if (result.exitCode === 0 && granted)
      return {
        message: kinds.every((kind) =>
          kind === "accessibility"
            ? granted.accessibility
            : granted.screenRecording,
        )
          ? "Already granted to KimiCU."
          : "KimiCU did not open its guide; use System Settings instead.",
      };
    if (result.exitCode !== 0)
      throw new PluginError(
        "upstream",
        `KimiCU could not request permissions: ${result.message || `exit code ${result.exitCode}`}`,
      );
    return { message: result.message || "The permission guide closed." };
  }

  async openSystemSettings(
    kind: KimiPermissionKind,
  ): Promise<KimiActionResult> {
    this.requireSupported();
    const result = await this.system.run(
      "/usr/bin/open",
      [SYSTEM_SETTINGS_URLS[kind]],
      { timeoutMs: PROBE_TIMEOUT_MS },
    );
    if (result.code !== 0)
      throw new PluginError("upstream", commandError(result));
    return {
      message: `Opened System Settings on ${await this.hostName()}.`,
    };
  }

  async openExtensionStore(browser: KimiBrowser): Promise<KimiActionResult> {
    this.requireSupported();
    const info = (await this.browsers()).find((entry) => entry.id === browser);
    if (!info?.installed)
      throw new PluginError(
        "not-found",
        `${EXTENSION_STORES[browser].name} is not installed on ${await this.hostName()}.`,
      );
    const result = await this.system.run(
      "/usr/bin/open",
      ["-a", EXTENSION_STORES[browser].app, info.storeUrl],
      { timeoutMs: PROBE_TIMEOUT_MS },
    );
    if (result.code !== 0)
      throw new PluginError("upstream", commandError(result));
    return {
      message: `Opened the Kimi extension page in ${info.name} on ${await this.hostName()}.`,
    };
  }

  async startBridge(restart = false): Promise<KimiActionResult> {
    this.requireSupported();
    const binary = await this.webbridgePath();
    if (!binary)
      throw new PluginError(
        "not-found",
        "The Kimi browser bridge (kimi-webbridge) is not installed. Install KimiCU first.",
      );
    const result = await this.system.run(
      binary,
      [restart ? "restart" : "start"],
      { timeoutMs: BRIDGE_TIMEOUT_MS },
    );
    if (result.code !== 0)
      throw new PluginError("upstream", commandError(result));
    return {
      message: restart
        ? "Restarted the browser bridge."
        : "Started the browser bridge.",
    };
  }

  /** Re-registers KimiCU's launchd service (`kimi-cu install`). */
  async repairService(): Promise<KimiActionResult> {
    await this.requireInstalled();
    const result = await this.system.run(this.paths.cli, ["install"], {
      timeoutMs: REPAIR_TIMEOUT_MS,
    });
    this.invalidate();
    if (result.code !== 0)
      throw new PluginError("upstream", commandError(result));
    return { message: "Registered the KimiCU background service." };
  }

  /** Runs Moonshot's official installer in the background; status reports progress. */
  async install(): Promise<KimiActionResult> {
    this.requireSupported();
    if (this.installJob?.process.running())
      return { message: "The KimiCU installer is already running." };
    const process = this.system.launch(
      "/bin/bash",
      ["-c", `set -o pipefail; ${KIMI_INSTALL_COMMAND}`],
      { timeoutMs: INSTALL_TIMEOUT_MS },
    );
    const job = {
      process,
      startedAt: this.now(),
      finishedAt: null as number | null,
      exitCode: null as number | null,
    };
    this.installJob = job;
    void process.done.then((code) => {
      job.finishedAt = this.now();
      job.exitCode = code;
      this.invalidate();
    });
    return {
      message: `Started the KimiCU installer on ${await this.hostName()}.`,
    };
  }

  /** Adds `[mcp_servers.kimi-cu]` to this home's config.toml. */
  async connectCodex(
    codex: CodexMcpConfigAccess | null,
    configPath: string,
  ): Promise<KimiActionResult> {
    await this.requireInstalled();
    if (!codex?.writeMcpServerConfig)
      throw new PluginError(
        "service-unavailable",
        "This Codex Deck cannot edit Codex config.",
      );
    const connection = await this.codexConnection(codex, configPath);
    if (connection.connected)
      return {
        message: `Codex already uses KimiCU as "${connection.serverName}".`,
      };
    const name =
      connection.disabled && connection.serverName
        ? connection.serverName
        : KIMI_MCP_SERVER_NAME;
    await codex.writeMcpServerConfig(name, kimiMcpServerEntry(this.paths));
    return {
      message: `Added "${name}" to ${configPath}. New Codex sessions get the KimiCU tools.`,
    };
  }

  /** Removes every `[mcp_servers]` entry that launches KimiCU. */
  async disconnectCodex(
    codex: CodexMcpConfigAccess | null,
    configPath: string,
  ): Promise<KimiActionResult> {
    if (!codex?.readMcpServerConfigs || !codex.writeMcpServerConfig)
      throw new PluginError(
        "service-unavailable",
        "This Codex Deck cannot edit Codex config.",
      );
    const servers = findKimiMcpServers(
      await codex.readMcpServerConfigs(),
      this.paths,
    );
    if (servers.length === 0)
      return { message: "Codex is not connected to KimiCU." };
    for (const server of servers)
      await codex.writeMcpServerConfig(server.name, null);
    return {
      message: `Removed ${servers.map((server) => `"${server.name}"`).join(", ")} from ${configPath}.`,
    };
  }
}

let shared: KimiHost | null = null;

/** The process-wide host used by the Computer use and Browser use built-ins. */
export function sharedKimiHost(): KimiHost {
  shared ??= new KimiHost();
  return shared;
}
