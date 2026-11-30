/**
 * Shared, browser-safe contracts of the SpriteCubby built-in: its settings,
 * the office status the runner publishes, and what the browser half reads.
 *
 * Codex Deck never contains SpriteCubby's code. It runs a SpriteCubby
 * checkout (a folder, or a Git repository it clones) as its own process and
 * installs one ordinary office plugin into it, `codex-deck-bridge`
 * (`office-plugin/`), which talks back to this built-in over HTTP.
 */

export const SPRITECUBBY_PLUGIN_ID = "codex-deck.spritecubby";
/** The plugin this built-in installs into the office's data directory. */
export const OFFICE_BRIDGE_PLUGIN_ID = "codex-deck-bridge";
/** Version of the bridge contract between this built-in and the office plugin. */
export const BRIDGE_PROTOCOL_VERSION = 1;
/** The port the office gets when the settings leave it on automatic. */
export const DEFAULT_OFFICE_PORT = 41790;

export type SpriteCubbySource =
  /** A SpriteCubby checkout on this machine; Codex Deck never edits it. */
  | { kind: "path"; path: string }
  /** A repository Codex Deck clones into its own folder; `ref` is a branch, tag or commit. */
  | { kind: "git"; url: string; ref: string };

export interface SpriteCubbySettings {
  /** Where SpriteCubby's code comes from; null until it is set up. */
  source: SpriteCubbySource | null;
  /** The office's data directory; empty uses a folder of this plugin. */
  dataDir: string;
  /** The office's port; 0 picks DEFAULT_OFFICE_PORT or the next free one. */
  port: number;
  /**
   * `deck`: listen where Codex Deck listens, so other machines and phones
   * that reach Codex Deck reach the office too. `local`: this machine only.
   * Either way the office requires an access token.
   */
  network: "deck" | "local";
  /** Start the office when Codex Deck starts. */
  autoStart: boolean;
  /**
   * Run the office's Codex agents through this Codex Deck, so the office and
   * the Codex pane drive one Codex app-server and never fight over a
   * session's writer lock.
   */
  bridgeCodex: boolean;
}

export const DEFAULT_SETTINGS: SpriteCubbySettings = {
  source: null,
  dataDir: "",
  port: 0,
  network: "deck",
  autoStart: true,
  bridgeCodex: true,
};

export type OfficePhase =
  | "unconfigured"
  | "stopped"
  | "preparing"
  | "building"
  | "starting"
  | "running"
  | "failed";

export interface OfficeBridgeStatus {
  /** The office plugin called the bridge within the last 30 seconds. */
  connected: boolean;
  lastSeenAt: number | null;
  /** Office agents whose Codex turns run through this Codex Deck now. */
  routedSessions: number;
}

/** What the runner process publishes about the office (shared by every process). */
export interface OfficeStatus {
  phase: OfficePhase;
  /** The current step, or why the office stopped. */
  message: string;
  updatedAt: number;
  /** False when Codex Deck found an office already running on the data directory. */
  managed: boolean;
  port: number | null;
  pid: number | null;
  /** The checkout's commit (short), when it is a Git checkout. */
  commit: string | null;
  sourceDir: string | null;
  dataDir: string | null;
  /** The office's own version string from `/api/health`. */
  officeVersion: string | null;
  /** Missing office features that Codex Deck needs, when the checkout is too old. */
  missingFeatures: string[];
  bridge: OfficeBridgeStatus;
  /**
   * The Codex home the office's agents run in (the runner's home), whose
   * Codex pane their sessions open in.
   */
  homeId: string | null;
  /** The last lines of preparation, build and server output. */
  log: string[];
}

export const IDLE_STATUS: OfficeStatus = {
  phase: "unconfigured",
  message: "Choose where SpriteCubby's code is.",
  updatedAt: 0,
  managed: false,
  port: null,
  pid: null,
  commit: null,
  sourceDir: null,
  dataDir: null,
  officeVersion: null,
  missingFeatures: [],
  bridge: { connected: false, lastSeenAt: null, routedSessions: 0 },
  homeId: null,
  log: [],
};

export type OfficeAction = "start" | "stop" | "restart" | "rebuild" | "update";

/** One agent of the office, as the Codex Deck UI lists it. */
export interface OfficeAgent {
  town: string;
  townName: string;
  id: string;
  name: string;
  provider: string;
  sessionId: string;
  status: "starting" | "idle" | "busy" | "waiting" | "error";
  activity: string;
  cwd: string;
  /** The provider's display name, for example "Codex CLI". */
  providerName: string;
}

export interface OfficeAgentsResponse {
  agents: OfficeAgent[];
  /** Null when the office answered; otherwise why the list is empty. */
  error: string | null;
}

/** What the browser needs to show the office in a frame. */
export interface OfficeEmbedInfo {
  port: number;
  /** Opened once as `?token=`; the office swaps it for a cookie. */
  token: string;
  /** Sent in the embed handshake (`hello`). */
  embedKey: string;
}

export interface SpriteCubbyState {
  settings: SpriteCubbySettings;
  status: OfficeStatus;
  /** Whether the process answering is the one that runs the office. */
  runner: boolean;
  /** Where the plugin keeps clones and the default data directory. */
  pluginDataDir: string;
}

const GIT_URL =
  /^(?:https?:\/\/|ssh:\/\/|git:\/\/|file:\/\/|[\w.-]+@[\w.-]+:)[^\s]+$/;
const GIT_REF = /^(?!-)[\w./@+-]{1,200}$/;

function isAbsolutePath(value: string): boolean {
  return value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value);
}

/**
 * Validate settings from the browser or from storage. Unknown fields are
 * dropped; a value that is wrong throws with a message naming it.
 */
export function parseSettings(input: unknown): SpriteCubbySettings {
  const record =
    typeof input === "object" && input !== null && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {};
  const settings: SpriteCubbySettings = { ...DEFAULT_SETTINGS };
  const source = record.source;
  if (source !== undefined && source !== null) {
    const value = source as Record<string, unknown>;
    if (value.kind === "path") {
      const path = typeof value.path === "string" ? value.path.trim() : "";
      if (!path || !isAbsolutePath(path))
        throw new Error("The SpriteCubby folder must be an absolute path.");
      settings.source = { kind: "path", path };
    } else if (value.kind === "git") {
      const url = typeof value.url === "string" ? value.url.trim() : "";
      const ref = typeof value.ref === "string" ? value.ref.trim() : "";
      if (!GIT_URL.test(url))
        throw new Error(
          "Enter a Git repository URL (https://, ssh://, git@host:… or file://).",
        );
      if (ref && !GIT_REF.test(ref))
        throw new Error(
          "The branch, tag or commit has characters Git does not allow.",
        );
      settings.source = { kind: "git", url, ref };
    } else {
      throw new Error("Choose a folder or a Git repository.");
    }
  }
  if (record.dataDir !== undefined) {
    const dataDir =
      typeof record.dataDir === "string" ? record.dataDir.trim() : "";
    if (dataDir && !isAbsolutePath(dataDir))
      throw new Error("The office data folder must be an absolute path.");
    settings.dataDir = dataDir;
  }
  if (record.port !== undefined) {
    const port = Number(record.port);
    if (!Number.isInteger(port) || port < 0 || port > 65535)
      throw new Error("The port must be a number from 1 to 65535, or 0.");
    settings.port = port;
  }
  if (record.network !== undefined) {
    if (record.network !== "deck" && record.network !== "local")
      throw new Error('network must be "deck" or "local".');
    settings.network = record.network;
  }
  if (record.autoStart !== undefined)
    settings.autoStart = record.autoStart !== false;
  if (record.bridgeCodex !== undefined)
    settings.bridgeCodex = record.bridgeCodex !== false;
  return settings;
}

/** A short label for where the code comes from. */
export function describeSource(source: SpriteCubbySource | null): string {
  if (!source) return "Not set up";
  if (source.kind === "path") return source.path;
  return source.ref ? `${source.url} @ ${source.ref}` : source.url;
}
