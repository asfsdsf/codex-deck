import { dirname, join } from "node:path";
import { PluginError } from "../../api/plugins/errors";
import { packageRoot } from "./package-root";
import {
  nodeHostSystem,
  type CodexMcpConfigAccess,
  type HostSystem,
  type LaunchedProcess,
} from "./system";
import {
  CU_MCP_SERVER_NAME,
  HELPER_APP_NAME,
  type ActionResult,
  type PermissionKind,
  type CodexConnection,
  type ComputerUseStatus,
  type HelperSwitches,
  type JobState,
  type OwnCheck,
} from "./types";

const PROBE_MS = 5_000;
const STATUS_MS = 12_000;
const BUILD_MS = 15 * 60_000;
const CACHE_MS = 1_500;
// Creating the identity may wait on a keychain prompt.
const SIGNING_MS = 2 * 60_000;
/** Matches SIGNING_NAME in scripts/build-computer-use.mjs. */
export const SIGNING_NAME = "Codex Deck Computer Use (local signing)";

/** A long-running command (a build) whose progress the settings page polls. */
export class Job {
  readonly startedAt: number;
  finishedAt: number | null = null;
  exitCode: number | null = null;

  constructor(
    readonly process: LaunchedProcess,
    now: () => number,
    onDone: () => void,
  ) {
    this.startedAt = now();
    void process.done.then((code) => {
      this.finishedAt = now();
      this.exitCode = code;
      onDone();
    });
  }

  get running() {
    return this.process.running();
  }

  static idle(): JobState {
    return {
      running: false,
      startedAt: null,
      finishedAt: null,
      exitCode: null,
      log: "",
    };
  }

  state(): JobState {
    return {
      running: this.running,
      startedAt: this.startedAt,
      finishedAt: this.finishedAt,
      exitCode: this.exitCode,
      log: this.process.output(),
    };
  }
}

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

function parseJson(text: string): Record<string, any> | null {
  const start = text.indexOf("{");
  if (start < 0) return null;
  try {
    return JSON.parse(text.slice(start));
  } catch {
    return null;
  }
}

/** The `[mcp_servers]` entry matching `matches`, as the settings pages show it. */
export function connectionOf(
  servers: Record<string, Record<string, unknown>> | null,
  matches: (name: string, entry: Record<string, unknown>) => boolean,
  configPath: string,
  available: boolean,
  error: string | null = null,
): CodexConnection {
  const found = Object.entries(servers ?? {}).filter(([name, entry]) =>
    matches(name, entry),
  );
  const enabled = found.find(([, entry]) => entry.enabled !== false);
  const entry = enabled ?? found[0];
  return {
    available,
    connected: Boolean(enabled),
    serverName: entry?.[0] ?? null,
    disabled: Boolean(entry && !enabled),
    configPath,
    error,
  };
}

/**
 * Codex Deck's own computer use: the "Codex Deck Computer Use.app" helper
 * built from native/computer-use and installed in ~/Applications.
 */
export class ComputerUseHelper {
  readonly root: string;
  readonly appPath: string;
  readonly binary: string;
  private job: Job | null = null;
  private cached: {
    at: number;
    value: Promise<Omit<ComputerUseStatus, "codex" | "build" | "checkedAt">>;
  } | null = null;
  private sourceHash: { at: number; value: string | null } | null = null;
  private identity: { at: number; value: boolean } | null = null;
  private swift: boolean | null = null;
  private computerName: Promise<string> | null = null;
  private readonly now: () => number;

  constructor(
    private readonly system: HostSystem = nodeHostSystem(),
    options: { root?: string; now?: () => number } = {},
  ) {
    this.root = options.root ?? packageRoot();
    if (this.windows) {
      this.appPath = join(this.root, "native", "windows-computer-use");
      this.binary = join(this.appPath, "entry.mjs");
    } else {
      this.appPath = join(
        system.homedir(),
        "Applications",
        `${HELPER_APP_NAME}.app`,
      );
      this.binary = join(this.appPath, "Contents", "MacOS", "codex-deck-cu");
    }
    this.now = options.now ?? Date.now;
  }

  private get windows() {
    return this.system.platform === "win32";
  }

  get supported() {
    return this.windows || this.system.platform === "darwin";
  }

  invalidate() {
    this.cached = null;
  }

  private requireSupported() {
    if (!this.supported)
      throw new PluginError(
        "conflict",
        `Codex Deck Computer Use runs on macOS and Windows; this Codex Deck runs on ${this.system.platform}.`,
      );
  }

  private async requireInstalled() {
    this.requireSupported();
    if (
      !(this.windows
        ? await this.system.exists(this.binary)
        : await this.system.isExecutable(this.binary))
    )
      throw new PluginError(
        "not-found",
        `${HELPER_APP_NAME} is not installed. Click Install first.`,
      );
  }

  private requireMac() {
    if (this.system.platform !== "darwin")
      throw new PluginError(
        "conflict",
        "This helper action is only available on macOS.",
      );
  }

  private async mcpCommand() {
    if (!this.windows) return { command: this.binary, args: ["mcp"] };
    const state = this.system.env.CODEX_DECK_WINDOWS_UPDATE_DIR;
    const bundle = join(
      dirname(process.execPath),
      "..",
      "app",
      "native",
      "windows-computer-use",
      "entry.mjs",
    );
    const args =
      state && (await this.system.exists(bundle))
        ? [bundle, "mcp", state]
        : [this.binary, "mcp"];
    return { command: process.execPath, args };
  }

  hostName(): Promise<string> {
    if (this.windows) return Promise.resolve(this.system.hostname());
    this.computerName ??= (
      this.supported
        ? this.system
            .run("/usr/sbin/scutil", ["--get", "ComputerName"], {
              timeoutMs: PROBE_MS,
            })
            .then((result) =>
              result.code === 0 ? result.stdout.trim() || null : null,
            )
            .catch(() => null)
        : Promise.resolve(null)
    ).then((name) => name ?? this.system.hostname());
    return this.computerName;
  }

  /** Hash of the shipped Swift sources (scripts/build-computer-use.mjs --hash). */
  private async shippedHash(): Promise<string | null> {
    if (this.sourceHash && this.now() - this.sourceHash.at < 60_000)
      return this.sourceHash.value;
    const script = join(this.root, "scripts", "build-computer-use.mjs");
    let value: string | null = null;
    if (
      await this.system.exists(
        join(this.root, "native", "computer-use", "Package.swift"),
      )
    ) {
      const result = await this.system
        .run(process.execPath, [script, "--hash"], { timeoutMs: PROBE_MS })
        .catch(() => null);
      value =
        result?.code === 0
          ? (parseJson(result.stdout)?.sourceHash ?? null)
          : null;
    }
    this.sourceHash = { at: this.now(), value };
    return value;
  }

  /** Whether the local signing identity exists (build-computer-use.mjs --signing-status). */
  private async signingIdentity(): Promise<boolean> {
    if (this.identity && this.now() - this.identity.at < 60_000)
      return this.identity.value;
    const result = await this.system
      .run(
        process.execPath,
        [
          join(this.root, "scripts", "build-computer-use.mjs"),
          "--signing-status",
        ],
        { timeoutMs: PROBE_MS },
      )
      .catch(() => null);
    const value =
      result?.code === 0 && Boolean(parseJson(result.stdout)?.identity);
    this.identity = { at: this.now(), value };
    return value;
  }

  /** How the installed app is signed, from its designated requirement. */
  private async installedSigning(): Promise<"local" | "adhoc" | null> {
    const result = await this.system
      .run("/usr/bin/codesign", ["-d", "-r", "-", this.appPath], {
        timeoutMs: PROBE_MS,
      })
      .catch(() => null);
    const text = `${result?.stdout ?? ""}\n${result?.stderr ?? ""}`;
    if (/certificate leaf = H"/.test(text)) return "local";
    if (/cdhash H"/.test(text)) return "adhoc";
    return null;
  }

  private async canBuild(): Promise<boolean> {
    if (this.swift !== null) return this.swift;
    const result = await this.system
      .run("/usr/bin/xcrun", ["--find", "swift"], { timeoutMs: PROBE_MS })
      .catch(() => null);
    this.swift =
      result?.code === 0 &&
      (await this.system.exists(
        join(this.root, "native", "computer-use", "Package.swift"),
      ));
    return this.swift;
  }

  private async plistValue(key: string): Promise<string | null> {
    const result = await this.system
      .run(
        "/usr/bin/plutil",
        [
          "-extract",
          key,
          "raw",
          "-o",
          "-",
          join(this.appPath, "Contents", "Info.plist"),
        ],
        { timeoutMs: PROBE_MS },
      )
      .catch(() => null);
    return result?.code === 0 ? result.stdout.trim() || null : null;
  }

  private async probe() {
    const host = await this.hostName();
    const base = {
      host,
      supported: this.supported,
      unsupportedReason: this.supported
        ? null
        : `Codex Deck Computer Use runs on macOS and Windows; this Codex Deck runs on ${this.system.platform}.`,
    };
    if (this.windows) {
      let error: string | null = null;
      let interactive = false,
        enabled = false;
      let windows: ComputerUseStatus["windows"];
      try {
        const info = await this.windowsCommand("status");
        interactive = info.interactive === true;
        enabled = info.enabled === true;
        windows = {
          graphicsCapture: info.graphicsCapture === true,
          appPermissions: Array.isArray(info.appPermissions)
            ? info.appPermissions
            : [],
        };
      } catch (e) {
        error = errorText(e);
      }
      return {
        ...base,
        platform: this.system.platform,
        helper: {
          installed: !error,
          appPath: this.appPath,
          version: null,
          upToDate: null,
          canBuild: false,
          signing: null,
        },
        signing: { identity: false, name: "" },
        service: { running: !error && interactive, error },
        permissions: { accessibility: null, screenRecording: null },
        windows,
        switches: error
          ? null
          : { computerUse: enabled, browser: false, showCursor: false },
      };
    }
    const installed =
      this.supported && (await this.system.isExecutable(this.binary));
    const [installedHash, shipped, canBuild, version, signing, identity] =
      await Promise.all([
        installed
          ? this.plistValue("CodexDeckSourceHash")
          : Promise.resolve(null),
        this.supported ? this.shippedHash() : Promise.resolve(null),
        this.supported ? this.canBuild() : Promise.resolve(false),
        installed
          ? this.plistValue("CFBundleShortVersionString")
          : Promise.resolve(null),
        installed ? this.installedSigning() : Promise.resolve(null),
        this.supported ? this.signingIdentity() : Promise.resolve(false),
      ]);
    const helper = {
      installed,
      appPath: this.appPath,
      version,
      upToDate: installed && shipped ? installedHash === shipped : null,
      canBuild,
      signing,
    };
    const signingInfo = { identity, name: SIGNING_NAME };
    let service = { running: false, error: null as string | null };
    let permissions = {
      accessibility: null as boolean | null,
      screenRecording: null as boolean | null,
    };
    let switches: HelperSwitches | null = null;
    if (installed) {
      // `status` starts the helper's service when it is not running.
      const result = await this.system
        .run(this.binary, ["status"], { timeoutMs: STATUS_MS })
        .catch((error) => ({
          code: 1,
          stdout: "",
          stderr: errorText(error),
        }));
      const json = parseJson(result.stdout);
      if (json?.running) {
        service = { running: true, error: null };
        permissions = {
          accessibility: json.permissions?.accessibility ?? null,
          screenRecording: json.permissions?.screenRecording ?? null,
        };
        switches = {
          computerUse: json.settings?.computerUse !== false,
          browser: json.settings?.browser !== false,
          showCursor: json.settings?.showCursor !== false,
          ...(typeof json.settings?.livePreviews === "boolean"
            ? { livePreviews: json.settings.livePreviews }
            : {}),
        };
      } else {
        service.error =
          json?.error ?? (result.stderr.trim() || "The helper did not start.");
      }
    }
    return {
      ...base,
      platform: this.system.platform,
      helper,
      signing: signingInfo,
      service,
      permissions,
      switches,
    };
  }

  async status(
    codex: CodexMcpConfigAccess | null,
    configPath: string,
  ): Promise<ComputerUseStatus> {
    const at = this.now();
    if (!this.cached || at - this.cached.at > CACHE_MS) {
      const value = this.probe();
      this.cached = { at, value };
      value.catch(() => {
        if (this.cached?.value === value) this.cached = null;
      });
    }
    const local = await this.cached.value;
    let servers: Record<string, Record<string, unknown>> | null = null;
    let error: string | null = null;
    try {
      servers = (await codex?.readMcpServerConfigs?.()) ?? null;
    } catch (reason) {
      error = errorText(reason);
    }
    return {
      ...local,
      codex: connectionOf(
        servers,
        (name, entry) =>
          name === CU_MCP_SERVER_NAME ||
          (!this.windows && entry.command === this.binary),
        configPath,
        Boolean(codex?.writeMcpServerConfig) && !error,
        error,
      ),
      build: this.job?.state() ?? Job.idle(),
      checkedAt: this.now(),
    };
  }

  async install(): Promise<ActionResult> {
    this.requireMac();
    if (this.job?.running)
      return { message: "The helper is already being built." };
    if (!(await this.canBuild()))
      throw new PluginError(
        "conflict",
        "Building the helper needs the Xcode Command Line Tools. Click Install Command Line Tools, then try again.",
      );
    const process_ = this.system.launch(
      process.execPath,
      [join(this.root, "scripts", "build-computer-use.mjs"), "--install"],
      { timeoutMs: BUILD_MS },
    );
    this.job = new Job(process_, this.now, () => {
      this.sourceHash = null;
      this.invalidate();
    });
    return {
      message: `Building ${HELPER_APP_NAME} on ${await this.hostName()}…`,
    };
  }

  /**
   * Creates the local signing identity in the user's login keychain, so
   * helper updates keep the macOS permissions. Runs only on the user's click.
   */
  async setUpSigning(): Promise<ActionResult> {
    this.requireMac();
    const result = await this.system
      .run(
        process.execPath,
        [
          join(this.root, "scripts", "build-computer-use.mjs"),
          "--setup-signing",
        ],
        { timeoutMs: SIGNING_MS },
      )
      .catch((error) => ({ code: 1, stdout: "", stderr: errorText(error) }));
    const json = parseJson(result.stdout);
    if (result.code !== 0 || !json?.identity)
      throw new PluginError(
        "upstream",
        `Could not create the signing certificate: ${result.stderr.trim() || "unknown error"}`,
      );
    this.identity = null;
    this.invalidate();
    return {
      message: json.created
        ? `Created "${SIGNING_NAME}" in your login keychain on ${await this.hostName()}. Update the helper once and allow its permissions one last time; later updates keep them.`
        : `"${SIGNING_NAME}" is already set up. Update the helper to sign it with it.`,
    };
  }

  async installCommandLineTools(): Promise<ActionResult> {
    this.requireMac();
    await this.system
      .run("/usr/bin/xcode-select", ["--install"], { timeoutMs: PROBE_MS })
      .catch(() => null);
    this.swift = null;
    return {
      message:
        "macOS is asking to install the Command Line Tools. Follow its window, then click Install.",
    };
  }

  private async windowsCommand(action: string, args: string[] = []) {
    await this.requireInstalled();
    const result = await this.system.run(
      process.execPath,
      [this.binary, action, ...args],
      { timeoutMs: 45000 },
    );
    const json = parseJson(result.stdout);
    if (result.code !== 0 || !json || json.error)
      throw new PluginError(
        "upstream",
        json?.error?.message ||
          result.stderr.trim() ||
          "The Windows helper did not respond.",
      );
    return json;
  }

  async revokeAppPermission(id: string): Promise<ActionResult> {
    if (!this.windows)
      throw new PluginError(
        "conflict",
        "Application permission management requires Windows.",
      );
    if (id !== "all" && !/^[a-f0-9]{64}$/.test(id))
      throw new PluginError(
        "invalid-input",
        "Invalid application permission id.",
      );
    const result = await this.windowsCommand("revoke", [id]);
    this.invalidate();
    return { message: result.message };
  }

  private async command(
    args: string[],
    timeoutMs = STATUS_MS,
  ): Promise<Record<string, any>> {
    await this.requireInstalled();
    this.requireMac();
    const result = await this.system.run(this.binary, args, { timeoutMs });
    const json = parseJson(result.stdout);
    if (result.code !== 0 || !json || json.error)
      throw new PluginError(
        "upstream",
        json?.error?.message ??
          (result.stderr.trim() ||
            result.stdout.trim() ||
            `Exit code ${result.code}.`),
      );
    this.invalidate();
    return json;
  }

  async openPanel(
    options: {
      deckUrl?: string | null;
      extensionDir?: string | null;
      /** Open on the browser setup step (the folder to drag) rather than the main panel. */
      browserSetup?: boolean;
    } = {},
  ): Promise<ActionResult> {
    const args = ["panel"];
    if (options.extensionDir)
      args.push("--extension-dir", options.extensionDir);
    if (options.deckUrl) args.push("--deck-url", options.deckUrl);
    if (options.browserSetup) args.push("--browser-setup");
    await this.command(args);
    return {
      message: options.browserSetup
        ? `Opened the extension setup guide on ${await this.hostName()}: drag the folder onto the extensions page.`
        : `Opened the ${HELPER_APP_NAME} panel on ${await this.hostName()}.`,
    };
  }

  async previewCursor(): Promise<ActionResult> {
    await this.command(["preview-cursor"]);
    return { message: `Playing Codex's pointer on ${await this.hostName()}.` };
  }

  async openGuide(): Promise<ActionResult> {
    await this.command(["guide"]);
    return {
      message: `Opened the permission guide on ${await this.hostName()}.`,
    };
  }

  async requestPermission(kind: PermissionKind): Promise<ActionResult> {
    const result = await this.command(["request-permission", kind]);
    return {
      message: result.granted
        ? "Already allowed."
        : `Opened the permission guide on ${await this.hostName()}. Drag the app into the list, then switch it on.`,
    };
  }

  async openSystemSettings(kind: PermissionKind): Promise<ActionResult> {
    await this.command(["open-settings", kind]);
    return { message: `Opened System Settings on ${await this.hostName()}.` };
  }

  async setSwitch(
    name: keyof HelperSwitches,
    value: boolean,
  ): Promise<ActionResult> {
    if (this.windows) {
      if (name !== "computerUse") this.requireMac();
      await this.windowsCommand(value ? "enable" : "disable");
      this.invalidate();
    } else await this.command(["settings", JSON.stringify({ [name]: value })]);
    return { message: value ? "Turned on." : "Turned off." };
  }

  async check(): Promise<OwnCheck> {
    const json = this.windows
      ? await this.windowsCommand("check")
      : await this.command(["check"], 30_000);
    return {
      ok: json.ok === true,
      message: typeof json.message === "string" ? json.message : null,
      items: Array.isArray(json.items) ? json.items : [],
    };
  }

  async connectCodex(
    codex: CodexMcpConfigAccess | null,
    configPath: string,
  ): Promise<ActionResult> {
    await this.requireInstalled();
    if (!codex?.writeMcpServerConfig || !codex.readMcpServerConfigs)
      throw new PluginError(
        "service-unavailable",
        "This Codex Deck cannot edit Codex config.",
      );
    const servers = await codex.readMcpServerConfigs();
    const existing = servers[CU_MCP_SERVER_NAME];
    const mcp = await this.mcpCommand();
    if (
      existing &&
      existing.enabled !== false &&
      existing.command === mcp.command &&
      (!this.windows ||
        JSON.stringify(existing.args) === JSON.stringify(mcp.args))
    )
      return { message: `Codex already uses ${HELPER_APP_NAME}.` };
    await codex.writeMcpServerConfig(CU_MCP_SERVER_NAME, {
      ...mcp,
      startup_timeout_sec: 30,
    });
    this.invalidate();
    return {
      message: `Added "${CU_MCP_SERVER_NAME}" to ${configPath}. New Codex sessions can use your apps.`,
    };
  }

  async disconnectCodex(
    codex: CodexMcpConfigAccess | null,
    configPath: string,
  ): Promise<ActionResult> {
    if (!codex?.writeMcpServerConfig || !codex.readMcpServerConfigs)
      throw new PluginError(
        "service-unavailable",
        "This Codex Deck cannot edit Codex config.",
      );
    const servers = await codex.readMcpServerConfigs();
    const names = Object.entries(servers)
      .filter(
        ([name, entry]) =>
          name === CU_MCP_SERVER_NAME ||
          (!this.windows && entry.command === this.binary),
      )
      .map(([name]) => name);
    if (names.length === 0)
      return { message: "Codex is not connected to the helper." };
    for (const name of names) await codex.writeMcpServerConfig(name, null);
    return {
      message: `Removed ${names.map((name) => `"${name}"`).join(", ")} from ${configPath}.`,
    };
  }
}

let shared: ComputerUseHelper | null = null;
export function sharedHelper(): ComputerUseHelper {
  shared ??= new ComputerUseHelper();
  return shared;
}
