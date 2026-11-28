/**
 * Shared, browser-safe shapes of the Kimi Computer Use integration. The
 * Computer use and Browser use built-ins drive Moonshot's KimiCU.app on the
 * machine that runs Codex Deck; their settings pages read these shapes.
 */

/** The name Codex Deck (and KimiCU's own "Connect local agents") registers. */
export const KIMI_MCP_SERVER_NAME = "kimi-cu";

/** Moonshot's official macOS installer, run by the Install button. */
export const KIMI_INSTALL_COMMAND =
  "curl -fsSL https://cdn.kimi.com/kimi-computer-use/latest/setup_macos.sh | bash";

export type KimiPermissionKind = "accessibility" | "screen-recording";
export type KimiBrowser = "chrome" | "edge";

/** `SMAppService` state of KimiCU's launchd service (`kimi-cu service-status`). */
export type KimiServiceState =
  | "enabled"
  | "requires-approval"
  | "not-registered"
  | "not-found"
  | "unknown";

export interface KimiAppStatus {
  installed: boolean;
  /** The KimiCU.app bundle this machine uses. */
  path: string;
  version: string | null;
}

export interface KimiPermissions {
  /** null: unknown (the service did not answer). */
  accessibility: boolean | null;
  screenRecording: boolean | null;
  /** Whether the CodeAct runtime socket of the service is listening. */
  runtimeListening: boolean | null;
  error: string | null;
}

/** KimiCU's own switches (its control panel): which domains Kimi may act in. */
export interface KimiFeatureSwitches {
  computerUse: boolean | null;
  browserUse: boolean | null;
}

/** The `[mcp_servers]` entry that gives Codex the KimiCU tools. */
export interface KimiCodexConnection {
  /** False when this Codex Deck cannot read or write Codex config. */
  available: boolean;
  connected: boolean;
  /** Name of the entry that points at KimiCU, if any. */
  serverName: string | null;
  /** The entry exists but has `enabled = false`. */
  disabled: boolean;
  /** The config file the entry lives in. */
  configPath: string;
  error: string | null;
}

export interface KimiInstallState {
  running: boolean;
  startedAt: number | null;
  finishedAt: number | null;
  exitCode: number | null;
  /** The last lines the installer printed. */
  log: string;
}

export interface KimiStatus {
  /** The machine KimiCU runs on (where windows open). */
  host: string;
  supported: boolean;
  /** Why the integration cannot work here, when it cannot. */
  unsupportedReason: string | null;
  app: KimiAppStatus;
  service: { state: KimiServiceState; detail: string | null };
  permissions: KimiPermissions;
  features: KimiFeatureSwitches;
  codex: KimiCodexConnection;
  install: KimiInstallState;
  installCommand: string;
  checkedAt: number;
}

/** The Kimi browser extension's local daemon (`kimi-webbridge status`). */
export interface KimiBridgeStatus {
  available: boolean;
  running: boolean;
  addr: string | null;
  version: string | null;
  /** null while the daemon is stopped (it alone knows). */
  extensionConnected: boolean | null;
  extensionVersion: string | null;
  versionMismatch: boolean;
  error: string | null;
}

export interface KimiBrowserInfo {
  id: KimiBrowser;
  name: string;
  installed: boolean;
  storeUrl: string;
}

export interface KimiBrowserStatus extends KimiStatus {
  bridge: KimiBridgeStatus;
  browsers: KimiBrowserInfo[];
}

export interface KimiHealthItem {
  id: string;
  label: string;
  ok: boolean;
}

/** `kimi-cu fix --check --json`: a read-only end-to-end check. */
export interface KimiHealthCheck {
  ok: boolean;
  stage: string | null;
  message: string | null;
  items: KimiHealthItem[];
  checkedAt: number;
}

export interface KimiActionResult {
  message: string;
}

/** Exposed methods of the `codex-deck.computer-use` service. */
export const COMPUTER_USE_METHODS = [
  "status",
  "check",
  "openControlPanel",
  "openPermissionGuide",
  "requestPermission",
  "openSystemSettings",
  "connectCodex",
  "disconnectCodex",
  "repairService",
  "install",
] as const;

/** Exposed methods of the `codex-deck.browser-use` service. */
export const BROWSER_USE_METHODS = [
  "status",
  "openControlPanel",
  "openExtensionStore",
  "startBridge",
  "restartBridge",
  "connectCodex",
  "disconnectCodex",
] as const;

export type ComputerUseMethod = (typeof COMPUTER_USE_METHODS)[number];
export type BrowserUseMethod = (typeof BROWSER_USE_METHODS)[number];
