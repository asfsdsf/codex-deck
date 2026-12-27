import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { delimiter, join, win32 } from "node:path";
import { pathKey } from "../../api/path-utils";
import { PluginError } from "../../api/plugins/errors";
import { connectionOf, Job, type ComputerUseHelper } from "./helper";
import { packageRoot } from "./package-root";
import {
  BROWSERS,
  nodeHostSystem,
  type Browser,
  type CodexMcpConfigAccess,
  type HostSystem,
} from "./system";
import {
  BRIDGE_PORT,
  BROWSER_MCP_SERVER_NAME,
  type ActionResult,
  type BrowserControlStatus,
} from "./types";

const BRIDGE_SERVICE = "codex-deck-browser-bridge";
const BUILD_MS = 5 * 60_000;

/**
 * The Node.js binary to write into Codex's config: a stable link such as
 * `/opt/homebrew/bin/node` when it points at the running Node, so the entry
 * survives version upgrades (Homebrew's Cellar path changes with each one).
 */
export function stableNodePath(
  execPath = process.execPath,
  searchPath = process.env.PATH ?? "",
): string {
  const resolve = (path: string) => {
    try {
      return realpathSync(path);
    } catch {
      return null;
    }
  };
  const running = resolve(execPath);
  const candidates = [
    ...searchPath
      .split(delimiter)
      .filter(Boolean)
      .map((directory) =>
        join(directory, process.platform === "win32" ? "node.exe" : "node"),
      ),
    "/opt/homebrew/bin/node",
    "/usr/local/bin/node",
  ];
  for (const candidate of candidates)
    if (candidate !== execPath && running && resolve(candidate) === running)
      return candidate;
  return execPath;
}

/**
 * Codex Deck's own browser control: the Codex Deck Browser extension
 * (built into dist/browser-extension), the bridge daemon on 127.0.0.1 and
 * the browser MCP server (browser-control/).
 */
export class BrowserControl {
  readonly root: string;
  readonly extensionDir: string;
  readonly mcpScript: string;
  readonly bridgeScript: string;
  private job: Job | null = null;
  private readonly now: () => number;

  constructor(
    private readonly system: HostSystem = nodeHostSystem(),
    options: {
      root?: string;
      now?: () => number;
      fetchStatus?: () => Promise<Record<string, any> | null>;
      spawnBridge?: (script: string) => void;
      deckAlive?: (url: string) => Promise<boolean>;
    } = {},
  ) {
    if (options.spawnBridge) this.spawnBridge = options.spawnBridge;
    this.root = options.root ?? packageRoot();
    this.extensionDir = join(this.root, "dist", "browser-extension");
    this.mcpScript = join(this.root, "browser-control", "mcp.mjs");
    this.bridgeScript = join(this.root, "browser-control", "bridge.mjs");
    this.now = options.now ?? Date.now;
    if (options.fetchStatus) this.fetchStatus = options.fetchStatus;
    if (options.deckAlive) this.deckAlive = options.deckAlive;
  }

  private stateDirPath(): string {
    return (
      this.system.env.CODEX_DECK_BROWSER_STATE_DIR ??
      join(this.system.homedir(), ".codex-deck", "browser")
    );
  }

  stateDir(): string {
    const directory = this.stateDirPath();
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    return directory;
  }

  /** Whether browser control was set up on this machine (the bridge ran before). */
  wasUsed(): boolean {
    return existsSync(join(this.stateDirPath(), "bridge.json"));
  }

  /** Starts the bridge as its own daemon: it outlives Codex Deck and terminal signals. */
  spawnBridge = (script: string) => {
    const child = spawn(process.execPath, [script], {
      detached: true,
      windowsHide: true,
      stdio: "ignore",
      env: process.env,
    });
    child.unref();
  };

  /** The bridge's public status, or null when no Codex Deck bridge answers. */
  fetchStatus = async (): Promise<Record<string, any> | null> => {
    try {
      const response = await fetch(`http://127.0.0.1:${BRIDGE_PORT}/status`, {
        signal: AbortSignal.timeout(1500),
      });
      if (!response.ok) return null;
      const status = await response.json();
      return status?.service === BRIDGE_SERVICE ? status : null;
    } catch {
      return null;
    }
  };

  /** Whether a Codex Deck answers at `url`. */
  deckAlive = async (url: string): Promise<boolean> => {
    try {
      const response = await fetch(`${url}/api/system/context`, {
        signal: AbortSignal.timeout(1000),
      });
      return response.ok;
    } catch {
      return false;
    }
  };

  /**
   * Tells the side panel where this Codex Deck is (~/.codex-deck/browser/deck.json).
   * One file serves every Codex Deck of this user, so another Codex Deck that
   * published first and still answers keeps it: a dev server or a test run
   * must not take the side panel away from the one the user runs.
   *
   * The Computer Use helper's panel reads it too: its Codex Deck settings
   * link, the extension folder to drag, and the browser MCP server it adds to
   * other agents (Claude Code, Kimi Code, Antigravity…) come from here.
   */
  async publishDeck(url: string): Promise<boolean> {
    const file = join(this.stateDir(), "deck.json");
    // The Codex Deck the user installed as a daemon outranks ones started by
    // hand (dev servers), even while those still answer.
    const managed = this.system.env.CODEX_DECK_DAEMON_MANAGED === "1";
    let current: { url?: unknown; managed?: unknown } = {};
    try {
      current = JSON.parse(readFileSync(file, "utf8")) ?? {};
    } catch {
      current = {};
    }
    if (typeof current.url === "string" && current.url !== url) {
      const outranks = managed && current.managed !== true;
      if (!outranks && (await this.deckAlive(current.url))) return false;
    }
    const info = {
      url,
      defaultCwd: this.system.homedir(),
      managed,
      extensionDir: this.extensionDir,
      browserMcp: this.browserMcpServer(),
      updatedAt: this.now(),
    };
    writeFileSync(file, `${JSON.stringify(info, null, 2)}\n`, { mode: 0o600 });
    return true;
  }

  /** How an agent launches the browser MCP server (the same entry Codex gets). */
  browserMcpServer(): { command: string; args: string[] } {
    return { command: stableNodePath(), args: [this.mcpScript] };
  }

  /**
   * Whether `path` is the user's own Codex home ($CODEX_HOME, else ~/.codex).
   * Only a Codex Deck serving it speaks for the user in the side panel; dev
   * and test servers run on other homes.
   */
  isDefaultCodexHome(path: string): boolean {
    const resolve = (value: string) => {
      try {
        return realpathSync(value);
      } catch {
        return value.replace(/\/+$/, "");
      }
    };
    const home =
      this.system.env.CODEX_HOME || join(this.system.homedir(), ".codex");
    return pathKey(resolve(path)) === pathKey(resolve(home));
  }

  private extensionVersion(): string | null {
    try {
      return (
        JSON.parse(
          readFileSync(join(this.extensionDir, "manifest.json"), "utf8"),
        ).version ?? null
      );
    } catch {
      return null;
    }
  }

  private async windowsBrowserPath(browser: Browser): Promise<string | null> {
    const { env } = this.system;
    const executable =
      browser === "edge"
        ? "Microsoft/Edge/Application/msedge.exe"
        : "Google/Chrome/Application/chrome.exe";
    const roots = new Set([
      env.ProgramFiles,
      env["ProgramFiles(x86)"],
      env.ProgramW6432,
      env.LOCALAPPDATA,
    ]);
    for (const root of roots) {
      if (!root) continue;
      const path = win32.join(root, executable);
      if (await this.system.exists(path)) return path;
    }
    return null;
  }

  private async browserInstalled(browser: Browser): Promise<boolean> {
    if (this.system.platform === "win32")
      return Boolean(await this.windowsBrowserPath(browser));
    if (this.system.platform !== "darwin") return true;
    const name = BROWSERS[browser].app + ".app";
    return (
      (await this.system.exists("/Applications/" + name)) ||
      (await this.system.exists(
        join(this.system.homedir(), "Applications", name),
      ))
    );
  }

  async status(
    codex: CodexMcpConfigAccess | null,
    configPath: string,
    deckUrl: string | null,
    host: string,
  ): Promise<BrowserControlStatus> {
    const [bridge, built, canBuild, browsers] = await Promise.all([
      this.fetchStatus(),
      this.system.exists(join(this.extensionDir, "manifest.json")),
      this.system.exists(join(this.root, "node_modules", "vite")),
      Promise.all(
        (["chrome", "edge"] as const).map(async (id) => ({
          id,
          name: BROWSERS[id].name,
          installed: await this.browserInstalled(id),
        })),
      ),
    ]);
    let servers: Record<string, Record<string, unknown>> | null = null;
    let error: string | null = null;
    try {
      servers = (await codex?.readMcpServerConfigs?.()) ?? null;
    } catch (reason) {
      error = reason instanceof Error ? reason.message : String(reason);
    }
    return {
      host,
      platform: this.system.platform,
      deckUrl,
      extension: {
        built,
        path: this.extensionDir,
        version: built ? this.extensionVersion() : null,
        canBuild,
      },
      bridge: {
        running: Boolean(bridge),
        port: BRIDGE_PORT,
        extensionConnected: bridge?.extensionConnected === true,
        browsers: Array.isArray(bridge?.extensions)
          ? bridge.extensions.map((entry: any) => ({
              browser: String(entry.browser),
              version: String(entry.version),
            }))
          : [],
        browserControl: bridge ? bridge.browserControl !== false : true,
        error: null,
      },
      browsers,
      codex: connectionOf(
        servers,
        (name, entry) =>
          name === BROWSER_MCP_SERVER_NAME ||
          (Array.isArray(entry.args) &&
            entry.args.some((arg) => String(arg) === this.mcpScript)),
        configPath,
        Boolean(codex?.writeMcpServerConfig) && !error,
        error,
      ),
      build: this.job?.state() ?? Job.idle(),
      checkedAt: this.now(),
    };
  }

  async buildExtension(): Promise<ActionResult> {
    if (this.job?.running)
      return { message: "The extension is already being built." };
    if (!(await this.system.exists(join(this.root, "node_modules", "vite"))))
      throw new PluginError(
        "conflict",
        "This Codex Deck ships the extension prebuilt; reinstall Codex Deck to get it.",
      );
    const child = this.system.launch(
      process.execPath,
      [join(this.root, "browser-extension", "build.mjs")],
      {
        timeoutMs: BUILD_MS,
      },
    );
    this.job = new Job(child, this.now, () => {});
    return { message: "Building the Codex Deck Browser extension…" };
  }

  /** Starts the bridge daemon when no bridge answers (restart replaces a running one). */
  async startBridge(restart = false): Promise<ActionResult> {
    if (restart) {
      try {
        const info = JSON.parse(
          readFileSync(join(this.stateDir(), "bridge.json"), "utf8"),
        );
        if (typeof info.pid === "number") process.kill(info.pid, "SIGTERM");
      } catch {
        // not running, or not ours to stop
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
    } else if (await this.fetchStatus()) {
      return { message: "The browser bridge is running." };
    }
    this.spawnBridge(this.bridgeScript);
    const deadline = this.now() + 6000;
    while (this.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      if (await this.fetchStatus())
        return {
          message: restart
            ? "Restarted the browser bridge."
            : "Started the browser bridge.",
        };
    }
    throw new PluginError(
      "upstream",
      `The browser bridge did not start. See ${join(this.stateDir(), "bridge.log")}.`,
    );
  }

  async openExtensionsPage(browser: Browser): Promise<ActionResult> {
    const app = BROWSERS[browser];
    const page = `${browser}://extensions`;
    if (this.system.platform === "win32") {
      const path = await this.windowsBrowserPath(browser);
      if (!path)
        throw new PluginError("conflict", `Open ${page} in ${app.name}.`);
      await this.system.openApplication(path, [page]);
    } else if (this.system.platform === "darwin") {
      const result = await this.system.run(
        "/usr/bin/open",
        ["-a", app.app, page],
        { timeoutMs: 5000 },
      );
      if (result.code !== 0)
        throw new PluginError(
          "upstream",
          result.stderr.trim() || `Could not open ${app.name}.`,
        );
    } else {
      throw new PluginError("conflict", `Open ${page} in the browser.`);
    }
    return {
      message: `Opened ${page} in ${app.name}. Turn on Developer mode, then load the folder.`,
    };
  }

  async revealExtension(): Promise<ActionResult> {
    if (!(await this.system.exists(join(this.extensionDir, "manifest.json"))))
      throw new PluginError("not-found", "Build the extension first.");
    if (this.system.platform === "win32" && this.system.env.SystemRoot) {
      await this.system.openApplication(
        win32.join(this.system.env.SystemRoot, "explorer.exe"),
        [this.extensionDir],
      );
      return { message: "Opened the extension folder in File Explorer." };
    }
    if (this.system.platform === "darwin") {
      await this.system.run(
        "/usr/bin/open",
        ["-R", join(this.extensionDir, "manifest.json")],
        { timeoutMs: 5000 },
      );
      return { message: "Showed the extension folder in Finder." };
    }
    return { message: `The extension folder is ${this.extensionDir}.` };
  }

  async openSetupGuide(
    helper: ComputerUseHelper,
    deckUrl: string | null,
  ): Promise<ActionResult> {
    return helper.openPanel({
      deckUrl,
      extensionDir: this.extensionDir,
      browserSetup: true,
    });
  }

  async connectCodex(
    codex: CodexMcpConfigAccess | null,
    configPath: string,
  ): Promise<ActionResult> {
    if (!codex?.writeMcpServerConfig || !codex.readMcpServerConfigs)
      throw new PluginError(
        "service-unavailable",
        "This Codex Deck cannot edit Codex config.",
      );
    const servers = await codex.readMcpServerConfigs();
    const existing = servers[BROWSER_MCP_SERVER_NAME];
    if (
      existing &&
      existing.enabled !== false &&
      Array.isArray(existing.args) &&
      existing.args.includes(this.mcpScript) &&
      existsSync(String(existing.command ?? ""))
    )
      return { message: "Codex already uses Codex Deck browser control." };
    await codex.writeMcpServerConfig(BROWSER_MCP_SERVER_NAME, {
      ...this.browserMcpServer(),
      startup_timeout_sec: 20,
    });
    return {
      message: `Added "${BROWSER_MCP_SERVER_NAME}" to ${configPath}. New Codex sessions can use your browser.`,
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
          name === BROWSER_MCP_SERVER_NAME ||
          (Array.isArray(entry.args) &&
            entry.args.some((arg) => String(arg) === this.mcpScript)),
      )
      .map(([name]) => name);
    if (names.length === 0)
      return { message: "Codex is not connected to browser control." };
    for (const name of names) await codex.writeMcpServerConfig(name, null);
    return {
      message: `Removed ${names.map((name) => `"${name}"`).join(", ")} from ${configPath}.`,
    };
  }
}

let shared: BrowserControl | null = null;
export function sharedBrowserControl(): BrowserControl {
  shared ??= new BrowserControl();
  return shared;
}
