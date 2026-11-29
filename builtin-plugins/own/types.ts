/**
 * Browser-safe shapes of Codex Deck's own (open source) computer use and
 * browser control: the native helper "Codex Deck Computer Use.app" and the
 * Codex Deck Browser extension with its local bridge.
 */
import type { KimiCodexConnection, KimiInstallState } from "../kimi/types";

export const CU_MCP_SERVER_NAME = "codex-deck-computer-use";
export const BROWSER_MCP_SERVER_NAME = "codex-deck-browser";
export const HELPER_APP_NAME = "Codex Deck Computer Use";
export const BRIDGE_PORT = 17860;

export type CodexConnection = KimiCodexConnection;
export type JobState = KimiInstallState;

export interface HelperSwitches {
  computerUse: boolean;
  browser: boolean;
  showCursor: boolean;
}

export interface ComputerUseStatus {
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
  switches: HelperSwitches | null;
  codex: CodexConnection;
  /** Whether Kimi Computer Use is connected to Codex as well. */
  kimiConnected: boolean;
  build: JobState;
  checkedAt: number;
}

export interface BrowserControlStatus {
  host: string;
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
  kimiConnected: boolean;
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
