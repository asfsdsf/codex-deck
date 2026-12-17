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
/**
 * SpriteCubby's built-in Codex home plugin. A Codex agent's entry in its
 * `pluginData` (`{ path }`) is the Codex home its session lives in.
 */
export const CODEX_HOME_PLUGIN_ID = "office-codex-home";
/** Version of the bridge contract between this built-in and the office plugin. */
export const BRIDGE_PROTOCOL_VERSION = 1;
/** The port the office gets when the settings leave it on automatic. */
export const DEFAULT_OFFICE_PORT = 41790;
export const SPRITECUBBY_BASE_PATH = "/spritecubby/";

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
   * Direct port access: `deck` listens where Deck listens; `local` binds loopback.
   * The embedded view always goes through Deck, regardless of this setting.
   * Direct clients still require an office access token.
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
  /** The latest Update or Build, while it runs and after it ends. */
  update: OfficeUpdate | null;
}

/**
 * An Update (a Git source: fetch, check out, build) or a Build (any source).
 * While the office runs, the new code is built beside it and the office
 * restarts only once the build is done, so it keeps working meanwhile and a
 * failed build leaves it running.
 */
export interface OfficeUpdate {
  action: "update" | "rebuild";
  state: "running" | "done" | "failed" | "canceled";
  /** The current step, or how it ended. */
  message: string;
  startedAt: number;
  finishedAt: number | null;
  /** The commit (short) the office ran before, and runs after. */
  from: string | null;
  to: string | null;
  /** The office kept running while the new code was built. */
  live: boolean;
}

export interface SourceCommit {
  /** Short hash. */
  hash: string;
  subject: string;
  /** Committer date, ISO 8601. */
  date: string;
}

/** What "Check for updates" found: the code the office runs against what an update would run. */
export interface SourceUpdateCheck {
  checkedAt: number;
  /** The source checked (`JSON.stringify(settings.source)`); a check of another source is not shown. */
  source: string;
  /**
   * The commit compared against (short): the one the office runs, or for a
   * stopped office the clone's checkout. Null when neither is known.
   */
  current: string | null;
  currentKind: "running" | "checkout" | null;
  /** What an update would run: the folder's commit, or the tip of the branch or tag. */
  latest: {
    commit: string | null;
    version: string | null;
    subject: string | null;
    date: string | null;
  };
  /** Commits `latest` has that `current` lacks, newest first (at most 20). */
  commits: SourceCommit[];
  /** How many such commits there are; null when they cannot be counted. */
  behind: number | null;
  /** Commits `current` has that `latest` lacks (a branch that moved back); null when unknown. */
  ahead: number | null;
  /** Whether an update would change the code; null when there is nothing to compare. */
  updateAvailable: boolean | null;
  /** A Git source set to a commit: Update keeps it. */
  pinned: boolean;
  /** A folder with uncommitted changes to tracked files; a build includes them. */
  dirty: boolean;
  /** Something about the comparison worth saying (for example, "not a Git checkout"). */
  note: string | null;
}

/** Two spellings of one commit (full or abbreviated). */
export function sameCommit(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  const length = Math.min(a.length, b.length);
  return (
    length >= 7 &&
    a.slice(0, length).toLowerCase() === b.slice(0, length).toLowerCase()
  );
}

/** Whether a check still describes `source`. */
export function checkMatchesSource(
  check: SourceUpdateCheck | null,
  source: SpriteCubbySource | null,
): check is SourceUpdateCheck {
  return Boolean(check && source && check.source === JSON.stringify(source));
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
  update: null,
};

/** `cancel` stops an Update or Build that is still building; the office keeps running. */
export type OfficeAction =
  | "start"
  | "stop"
  | "restart"
  | "rebuild"
  | "update"
  | "cancel";

export const OFFICE_ACTIONS: readonly OfficeAction[] = [
  "start",
  "stop",
  "restart",
  "rebuild",
  "update",
  "cancel",
];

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
  /**
   * The Codex Deck home that has the agent's session, by its picker id. A
   * Codex agent's is a Codex home: the office's own, or the one the agent's
   * Codex home setting names. Another agent's is the agent home
   * (`agent:<id>`) of its provider's agent type on the same folder (for
   * example DeepSeek harness on `~/.dsh`). Null when none of Codex Deck's
   * homes has it.
   */
  homeId: string | null;
  /** The room (project folder) the agent sits in; empty when unknown. */
  roomId: string;
  roomName: string;
  /** When the agent was created (ms epoch); 0 when the office does not say. */
  createdAt: number;
  /**
   * The latest thing that happened to the agent (a message to or from it, or
   * a question it asked), else `createdAt`.
   */
  lastActivityAt: number;
  model: string;
  /** What the agent is for, shortened. */
  description: string;
  /**
   * The agent's free-text labels, in the office's order. Empty when it has
   * none, or the office is older than labels (SpriteCubby feature `labels`).
   */
  labels: string[];
  /** The last line said by or to the agent, shortened. */
  lastMessage: {
    text: string;
    direction: "in" | "out";
    fromName: string;
    at: number;
  } | null;
  /** The question the agent is waiting on an answer to, shortened. */
  question: string | null;
  /** Messages queued until its current turn ends. */
  pendingMessages: number;
  /** The branch of the git worktree the agent was created in. */
  worktreeBranch: string | null;
  /** The office plugin that owns the agent (for example a team package). */
  ownerPluginId: string | null;
}

export interface OfficeAgentsResponse {
  agents: OfficeAgent[];
  /** Null when the office answered; otherwise why the list is empty. */
  error: string | null;
}

/** What the browser needs to show the office in a frame. */
export interface OfficeEmbedInfo {
  port: number;
  /** Same-origin browser URL; the service token stays on the server. */
  url: string;
  error: string | null;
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
  /** The latest Check for updates of the current source, if any. */
  updateCheck: SourceUpdateCheck | null;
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
