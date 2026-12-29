/**
 * Browser-safe shapes of Codex Deck's own (open source) computer use and
 * browser control: the native helper "Codex Deck Computer Use.app" and the
 * Codex Deck Browser extension with its local bridge.
 */

export const CU_MCP_SERVER_NAME = "codex-deck-computer-use";
export const BROWSER_MCP_SERVER_NAME = "codex-deck-browser";
export const HELPER_APP_NAME = "Codex Deck Computer Use";
export const BRIDGE_PORT = 17860;

export type PermissionKind = "accessibility" | "screen-recording";

/** What a settings button did, shown as the page's notice. */
export interface ActionResult {
  message: string;
}

/** The `[mcp_servers]` entry that gives Codex the tools. */
export interface CodexConnection {
  /** False when this Codex Deck cannot read or write Codex config. */
  available: boolean;
  connected: boolean;
  /** Name of the entry that points at the tools, if any. */
  serverName: string | null;
  /** The entry exists but has `enabled = false`. */
  disabled: boolean;
  /** The config file the entry lives in. */
  configPath: string;
  error: string | null;
}

/** A background job (building the helper or the extension). */
export interface JobState {
  running: boolean;
  startedAt: number | null;
  finishedAt: number | null;
  exitCode: number | null;
  /** The last lines the job printed. */
  log: string;
}

export interface HelperSwitches {
  computerUse: boolean;
  browser: boolean;
  showCursor: boolean;
  /** Absent on helpers released before 2.0. */
  livePreviews?: boolean;
}

export interface ComputerUseStatus {
  platform: string;
  host: string;
  supported: boolean;
  unsupportedReason: string | null;
  helper: {
    installed: boolean;
    appPath: string;
    version: string | null;
    /** null when the shipped sources are not available to compare. */
    upToDate: boolean | null;
    /** Whether this Mac can build the helper (Xcode Command Line Tools). */
    canBuild: boolean;
    /**
     * How the installed app is signed: "local" (the local signing identity,
     * so permissions survive updates) or "adhoc" (they reset on each update).
     */
    signing: "local" | "adhoc" | null;
  };
  /** The local signing identity in the login keychain (see build-computer-use.mjs). */
  signing: { identity: boolean; name: string };
  service: { running: boolean; error: string | null };
  permissions: {
    accessibility: boolean | null;
    screenRecording: boolean | null;
  };
  windows?: {
    graphicsCapture: boolean;
    appPermissions: Array<{
      id: string;
      name: string;
      path: string;
      updatedAt: string;
    }>;
  };
  switches: HelperSwitches | null;
  codex: CodexConnection;
  build: JobState;
  checkedAt: number;
}

export interface BrowserControlStatus {
  host: string;
  platform: string;
  deckUrl: string | null;
  extension: {
    built: boolean;
    path: string;
    version: string | null;
    canBuild: boolean;
  };
  bridge: {
    running: boolean;
    port: number;
    extensionConnected: boolean;
    browsers: Array<{ browser: string; version: string }>;
    browserControl: boolean;
    error: string | null;
  };
  browsers: Array<{ id: "chrome" | "edge"; name: string; installed: boolean }>;
  codex: CodexConnection;
  build: JobState;
  checkedAt: number;
}

export interface OwnCheck {
  ok: boolean;
  message: string | null;
  items: Array<{ id: string; label: string; ok: boolean; detail?: string }>;
}

export const OWN_COMPUTER_USE_METHODS = [
  "status",
  "check",
  "install",
  "openPanel",
  "openGuide",
  "previewCursor",
  "requestPermission",
  "openSystemSettings",
  "setSwitch",
  "connectCodex",
  "disconnectCodex",
  "installCommandLineTools",
  "setUpSigning",
  "revokeAppPermission",
  "revokeAllAppPermissions",
] as const;

export const OWN_BROWSER_METHODS = [
  "status",
  "buildExtension",
  "startBridge",
  "restartBridge",
  "openExtensionsPage",
  "revealExtension",
  "openSetupGuide",
  "connectCodex",
  "disconnectCodex",
] as const;
