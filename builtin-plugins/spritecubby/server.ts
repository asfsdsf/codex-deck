import { randomBytes } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { chmod, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type {
  Json,
  PluginContext,
  PluginDefinition,
  ServiceObject,
} from "../../api/plugins/types";
import type { AgentDescriptor } from "../agents/types";
import { packageRoot } from "../own/package-root";
import { officeAgentHomes, type OfficeAgentHome } from "./agent-homes";
import {
  BridgeEvents,
  registerBridgeRoutes,
  type BridgeHome,
  type CodexDriveDeps,
} from "./bridge";
import {
  OfficeClient,
  type OfficeTownState,
  choosePort,
  portFree,
  processAlive,
  readRegistration,
  startOffice,
  stopOffice,
  tailFile,
  waitHealthy,
} from "./office";
import {
  NeedsBuildError,
  checkSource,
  prepareSource,
  type PreparedSource,
} from "./source";
import {
  BRIDGE_PROTOCOL_VERSION,
  CODEX_HOME_PLUGIN_ID,
  DEFAULT_OFFICE_PORT,
  IDLE_STATUS,
  OFFICE_ACTIONS,
  OFFICE_BRIDGE_PLUGIN_ID,
  SPRITECUBBY_PLUGIN_ID,
  SPRITECUBBY_BASE_PATH,
  checkMatchesSource,
  parseSettings,
  sameCommit,
  type OfficeAction,
  type OfficeAgent,
  type OfficeAgentsResponse,
  type OfficeEmbedInfo,
  type OfficeStatus,
  type OfficeUpdate,
  type SourceUpdateCheck,
  type SpriteCubbySettings,
  type SpriteCubbyState,
} from "./types";

/**
 * The SpriteCubby built-in's server half.
 *
 * The built-in is global: one office, with one set of settings, secrets and
 * state, for every Codex home. Every Codex Deck process of every home answers
 * the browser (settings, status, the office's agents) from that shared
 * storage. Only the global runner (the `globalLease` holder, a process of the
 * main home) prepares, starts, watches and stops the office, so two processes
 * never start two offices; it publishes what it does as `status`. The
 * browser asks for actions by writing `control`, which the runner picks up
 * within two seconds wherever the request arrived. Without global plugins
 * (tests) the plugin is the home's and its runner is the home's `lease`.
 */

export interface SpriteCubbyServerOptions {
  /** Codex Deck's own Codex app-server, for the bridge; absent in tests. */
  drive?: CodexDriveDeps;
  /** This process's local address, which the office plugin calls. */
  deckUrl: () => string | null;
  /** The interface Codex Deck listens on (`0.0.0.0` by default). */
  bindHost: () => string;
  /** Codex Deck's available Codex homes, for agents that run in another one. */
  codexHomes?: () => BridgeHome[];
  /**
   * Codex Deck's agent homes (the Agents built-in's), for office agents whose
   * sessions one of them keeps; none while that built-in is off.
   */
  agentHomes?: () => Promise<AgentDescriptor[]>;
}

/** Features an office needs for Codex Deck to embed it and share Codex. */
const REQUIRED_FEATURES = ["embed", "providers.override"];
const OFFICE_PLUGIN_FILES = ["plugin.json", "host.js", "client.js"];
const LOG_LINES = 200;
const AGENTS_CACHE_MS = 1500;
const CHECK_TIMEOUT_MS = 150_000;

interface ControlRequest {
  nonce: string;
  action: OfficeAction;
  at: number;
}

/** The office this plugin started, so a later process can recognize it. */
interface OfficeInstance {
  pid: number;
  port: number;
  dataDir: string;
  sourceDir: string;
  commit: string | null;
  startedAt: number;
}

const SETTINGS_KEY = "settings";
const STATUS_KEY = "status";
const CONTROL_KEY = "control";
const INSTANCE_KEY = "instance";
const UPDATE_CHECK_KEY = "updateCheck";

/**
 * A new random secret, base64url, that never starts with "-": the office
 * takes its token and embed key as `--token <value>` and `--embed-key
 * <value>`, and SpriteCubby reads a value that starts with "-" as missing.
 */
export function newSecret(): string {
  for (;;) {
    const value = randomBytes(24).toString("base64url");
    if (!value.startsWith("-")) return value;
  }
}

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** Secrets the plugin generates once per home and keeps. */
async function ensureSecret(ctx: PluginContext, name: string): Promise<string> {
  const existing = await ctx.secrets.get(name);
  if (existing) return existing;
  const value = newSecret();
  await ctx.secrets.set(name, value);
  return value;
}

async function readSettings(ctx: PluginContext): Promise<SpriteCubbySettings> {
  const stored = await ctx.storage.get<Json>(SETTINGS_KEY);
  try {
    return parseSettings(stored?.value);
  } catch {
    return parseSettings(undefined);
  }
}

async function readStatus(ctx: PluginContext): Promise<OfficeStatus> {
  const stored = await ctx.storage.get<OfficeStatus>(STATUS_KEY);
  return stored?.value ? { ...IDLE_STATUS, ...stored.value } : IDLE_STATUS;
}

function officeDataDir(
  ctx: PluginContext,
  settings: SpriteCubbySettings,
): string {
  return settings.dataDir || join(ctx.dataDir, "office");
}

/** The settings that need the office started again when they change. */
function processFingerprint(settings: SpriteCubbySettings): string {
  return JSON.stringify([
    settings.source,
    settings.dataDir,
    settings.port,
    settings.network,
  ]);
}

/** The office plugin's files, shipped with Codex Deck. */
function officePluginSourceDir(): string {
  return join(packageRoot(), "builtin-plugins", "spritecubby", "office-plugin");
}

/**
 * Put the office plugin into the office's data directory and tell it where
 * Codex Deck is. True when a file changed (a running office must reload it).
 */
async function installOfficePlugin(
  dataDir: string,
  connection: Record<string, Json>,
): Promise<boolean> {
  const target = join(dataDir, "plugins", OFFICE_BRIDGE_PLUGIN_ID);
  await mkdir(target, { recursive: true, mode: 0o700 });
  let changed = false;
  for (const file of OFFICE_PLUGIN_FILES) {
    const from = join(officePluginSourceDir(), file);
    const to = join(target, file);
    const [next, current] = await Promise.all([
      readFile(from),
      readFile(to).catch(() => null),
    ]);
    if (current && current.equals(next)) continue;
    await copyFile(from, to);
    changed = true;
  }
  const file = join(target, "connection.json");
  const text = `${JSON.stringify(connection, null, 2)}\n`;
  const current = await readFile(file, "utf8").catch(() => null);
  // The token in it lets the office drive Codex: readable by its owner only.
  if (current !== text) {
    await writeFile(file, text, { mode: 0o600 });
    changed = true;
  }
  await chmod(file, 0o600).catch(() => undefined);
  return changed;
}

/** The same folder reached through a symlink compares equal. */
function canonicalPath(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

/**
 * The Codex Deck home an office agent's session is in (see
 * `OfficeAgent.homeId`). A Codex agent's is the office's own home, unless
 * SpriteCubby's Codex home plugin gave the agent another folder; another
 * agent's is the agent home that keeps its provider's sessions, if any
 * (`agentHomes`, from `officeAgentHomes`).
 */
export function agentHomeId(
  raw: Record<string, unknown>,
  officeHomeId: string | null,
  homes: Array<{ id: string; path: string }>,
  agentHomes?: ReadonlyMap<string, OfficeAgentHome>,
): string | null {
  if (raw.provider !== "codex")
    return typeof raw.provider === "string"
      ? (agentHomes?.get(raw.provider)?.homeId ?? null)
      : null;
  const data =
    raw.pluginData && typeof raw.pluginData === "object"
      ? (raw.pluginData as Record<string, unknown>)
      : {};
  const entry = data[CODEX_HOME_PLUGIN_ID] as { path?: unknown } | undefined;
  const path = typeof entry?.path === "string" ? entry.path.trim() : "";
  if (!path) return officeHomeId;
  const wanted = canonicalPath(path);
  return homes.find((home) => canonicalPath(home.path) === wanted)?.id ?? null;
}

/** Longest text an agent row carries; the list is polled every few seconds. */
const AGENT_TEXT_LIMIT = 280;
const AGENT_STATUSES: ReadonlyArray<OfficeAgent["status"]> = [
  "starting",
  "idle",
  "busy",
  "waiting",
  "error",
];

function shorten(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > AGENT_TEXT_LIMIT
    ? `${flat.slice(0, AGENT_TEXT_LIMIT - 1).trimEnd()}…`
    : flat;
}

/** The office keeps at most this many labels per agent, of at most this many characters. */
const AGENT_LABEL_LIMIT = 20;
const AGENT_LABEL_CHARS = 40;

/** An agent's labels as the office reports them: strings, trimmed, none blank, within the office's limits. */
function labelsOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((label): label is string => typeof label === "string")
    .map((label) => label.replace(/\s+/g, " ").trim())
    .filter((label) => label && [...label].length <= AGENT_LABEL_CHARS)
    .slice(0, AGENT_LABEL_LIMIT);
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A positive finite time, else 0. */
function timeOf(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : 0;
}

/** One town's agents as the Codex Deck UI lists them (robots are not agents). */
export function townAgents(
  town: { id: string; name?: string },
  state: OfficeTownState,
  homeOf: (raw: Record<string, unknown>) => string | null,
): OfficeAgent[] {
  const providers = new Map(
    (state.providers ?? []).map((provider) => [provider.id, provider.name]),
  );
  const rooms = new Map(
    (state.rooms ?? []).map((room) => [room.id, room.name || room.id]),
  );
  return (state.characters ?? []).flatMap((raw): OfficeAgent[] => {
    if (raw.kind !== undefined && raw.kind !== "agent") return [];
    const text = (key: string) =>
      typeof raw[key] === "string" ? (raw[key] as string) : "";
    const provider = text("provider");
    const status = text("status") as OfficeAgent["status"];
    const roomId = text("roomId");
    const createdAt = timeOf(raw.createdAt);
    const last = recordOf(raw.lastMessage);
    const lastMessage =
      last && typeof last.text === "string"
        ? {
            text: shorten(last.text),
            direction:
              last.direction === "in" ? ("in" as const) : ("out" as const),
            fromName: typeof last.fromName === "string" ? last.fromName : "",
            at: timeOf(last.at),
          }
        : null;
    const question = recordOf(raw.question);
    const bubble = recordOf(raw.bubble);
    const worktree = recordOf(raw.worktree);
    const owner = recordOf(raw.owner);
    return [
      {
        town: town.id,
        townName: town.name || town.id,
        id: text("id"),
        name: text("name"),
        provider,
        sessionId: text("sessionId"),
        status: AGENT_STATUSES.includes(status) ? status : "idle",
        activity: text("activity"),
        cwd: text("cwd"),
        // "Codex CLI · Codex Deck" (the bridged provider) reads as "Codex CLI".
        providerName: (providers.get(provider) ?? provider).split(" · ")[0]!,
        homeId: homeOf(raw),
        roomId,
        roomName: roomId ? (rooms.get(roomId) ?? "") : "",
        createdAt,
        lastActivityAt: Math.max(
          createdAt,
          lastMessage?.at ?? 0,
          timeOf(question?.at),
          timeOf(bubble?.at),
        ),
        model: text("model"),
        description: shorten(text("description")),
        labels: labelsOf(raw.labels),
        lastMessage,
        question:
          typeof question?.text === "string" ? shorten(question.text) : null,
        pendingMessages:
          typeof raw.pendingMessages === "number" && raw.pendingMessages > 0
            ? raw.pendingMessages
            : 0,
        worktreeBranch:
          typeof worktree?.branch === "string" && worktree.branch
            ? worktree.branch
            : null,
        ownerPluginId:
          typeof owner?.pluginId === "string" && owner.pluginId
            ? owner.pluginId
            : null,
      },
    ];
  });
}

/** Read the office's agents through its HTTP API (any process can). */
async function listAgents(
  client: OfficeClient,
  homeOf: (raw: Record<string, unknown>) => string | null,
): Promise<OfficeAgent[]> {
  const { towns } = await client.towns();
  const lists = await Promise.all(
    towns.map(async (town) =>
      townAgents(town, await client.townState(town.id), homeOf),
    ),
  );
  return lists
    .flat()
    .sort(
      (a, b) =>
        a.townName.localeCompare(b.townName) || a.name.localeCompare(b.name),
    );
}

/** The runner: the only process that starts and stops the office. */
class OfficeRunner {
  private status: OfficeStatus = { ...IDLE_STATUS };
  private logLines: string[] = [];
  private queue: Promise<void> = Promise.resolve();
  private operation: AbortController | null = null;
  private handledNonce: string | null = null;
  private fingerprint: string | null = null;
  private sourceKey: string | null = null;
  private bridgeCodex: boolean | null = null;
  private watchedPid: number | null = null;
  private stopping = false;
  private statusTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly ctx: PluginContext,
    private readonly options: SpriteCubbyServerOptions,
    private readonly bridgeSeen: () => { at: number | null; sessions: number },
  ) {}

  async start(): Promise<void> {
    this.status = await readStatus(this.ctx);
    if (this.status.update?.state === "running")
      this.status = {
        ...this.status,
        update: {
          ...this.status.update,
          state: "failed",
          message: "Codex Deck restarted before the update finished.",
          finishedAt: Date.now(),
        },
      };
    const control = (await this.ctx.storage.get<ControlRequest>(CONTROL_KEY))
      ?.value;
    // A request made before this runner started belongs to the one before it.
    this.handledNonce = control?.nonce ?? null;
    const settings = await readSettings(this.ctx);
    this.fingerprint = processFingerprint(settings);
    this.sourceKey = JSON.stringify(settings.source);
    this.bridgeCodex = settings.bridgeCodex;
    this.enqueue(async () => {
      if (!settings.source)
        return this.publish({ ...IDLE_STATUS, updatedAt: Date.now() });
      // An office a previous Codex Deck started is still running: attach.
      if (await this.attach(settings, false)) return;
      if (settings.autoStart) return this.launch(settings, {});
      return this.publish({
        phase: "stopped",
        message: "The office is stopped.",
        pid: null,
        port: null,
      });
    });
    this.ctx.setInterval(() => this.tick(), 2000);
  }

  private enqueue(work: () => Promise<void>): void {
    this.queue = this.queue.then(work).catch((error) => {
      const message = error instanceof Error ? error.message : String(error);
      this.ctx.logger.warn("SpriteCubby", message);
      this.line(message);
      void this.publish({
        phase: "failed",
        message,
        ...(error instanceof NeedsBuildError
          ? { missingFeatures: ["build"] }
          : {}),
      });
    });
  }

  /**
   * A secret the office takes as a flag's value. One saved before secrets
   * avoided a leading "-" may start with one, which SpriteCubby reads as a
   * missing value, so the office could never start; it is replaced. No
   * office can be running with it, and the page reads the new key once the
   * office runs.
   */
  private async flagSecret(name: string): Promise<string> {
    const saved = await ensureSecret(this.ctx, name);
    if (!saved.startsWith("-")) return saved;
    const value = newSecret();
    await this.ctx.secrets.set(name, value);
    this.line(
      `Replaced the saved ${name}: SpriteCubby cannot take a value that starts with "-".`,
    );
    return value;
  }

  private line(text: string): void {
    this.logLines.push(text.length > 400 ? `${text.slice(0, 400)}…` : text);
    if (this.logLines.length > LOG_LINES)
      this.logLines.splice(0, this.logLines.length - LOG_LINES);
    this.scheduleStatus();
  }

  private scheduleStatus(): void {
    if (this.statusTimer) return;
    this.statusTimer = setTimeout(() => {
      this.statusTimer = null;
      void this.publish({});
    }, 500);
  }

  private async publish(patch: Partial<OfficeStatus>): Promise<void> {
    const seen = this.bridgeSeen();
    this.status = {
      ...this.status,
      ...patch,
      updatedAt: Date.now(),
      homeId: this.ctx.home.id,
      log: this.logLines.slice(-60),
      bridge: {
        connected: seen.at !== null && Date.now() - seen.at < 30_000,
        lastSeenAt: seen.at,
        routedSessions: seen.sessions,
      },
    };
    await this.ctx.storage
      .set(STATUS_KEY, this.status as unknown as Json)
      .catch(() => undefined);
    this.ctx.ui.push("status", this.status as unknown as Json);
  }

  /** Every two seconds: actions, settings changes and a dead office. */
  private async tick(): Promise<void> {
    const control = (await this.ctx.storage.get<ControlRequest>(CONTROL_KEY))
      ?.value;
    if (control && control.nonce !== this.handledNonce) {
      this.handledNonce = control.nonce;
      this.act(control.action);
    }
    const settings = await readSettings(this.ctx);
    const fingerprint = processFingerprint(settings);
    if (fingerprint !== this.fingerprint) {
      this.fingerprint = fingerprint;
      this.bridgeCodex = settings.bridgeCodex;
      // How the last update of other code ended says nothing about this code.
      const sourceKey = JSON.stringify(settings.source);
      if (sourceKey !== this.sourceKey) {
        this.sourceKey = sourceKey;
        if (this.status.update?.state !== "running")
          await this.publish({ update: null });
      }
      if (!settings.source)
        this.enqueue(() =>
          this.halt("Choose where SpriteCubby's code is.", "unconfigured"),
        );
      else if (this.running() || settings.autoStart) this.act("restart");
    } else if (settings.bridgeCodex !== this.bridgeCodex) {
      this.bridgeCodex = settings.bridgeCodex;
      if (this.running()) this.enqueue(() => this.refreshPlugin(settings));
    }
    if (
      this.watchedPid !== null &&
      !this.stopping &&
      !processAlive(this.watchedPid)
    ) {
      const pid = this.watchedPid;
      this.watchedPid = null;
      for (const text of tailFile(this.logFile(), 20)) this.line(text);
      await this.publish({
        phase: "failed",
        message: `The office (process ${pid}) stopped unexpectedly. Its last output is below.`,
        pid: null,
      });
    } else if (this.status.phase === "running") {
      await this.publish({});
    }
  }

  private running(): boolean {
    return this.status.phase === "running" || this.status.phase === "starting";
  }

  private act(action: OfficeAction): void {
    // A new request cancels a preparation or build that is still going.
    this.operation?.abort();
    if (action === "cancel") return;
    this.enqueue(async () => {
      const settings = await readSettings(this.ctx);
      if (action === "stop") return this.halt("The office is stopped.");
      if (!settings.source)
        return this.halt("Choose where SpriteCubby's code is.", "unconfigured");
      if (action === "start") {
        if (await this.attach(settings, true)) return;
        return this.launch(settings, {});
      }
      // A folder has nothing to fetch: updating it is building it.
      if (action === "update" || action === "rebuild")
        return this.runUpdate(
          settings,
          settings.source.kind === "path" ? "rebuild" : action,
        );
      await this.halt("Restarting…", "starting", true);
      return this.launch(settings, {});
    });
  }

  /**
   * Update (a Git source: fetch, check out, build) or Build. A running
   * office keeps running while the new code builds and restarts only once
   * the build is done; a failed or canceled build leaves it running the code
   * it has. A stopped office is built and started as Start would.
   */
  private async runUpdate(
    settings: SpriteCubbySettings,
    action: "update" | "rebuild",
  ): Promise<void> {
    const source = settings.source!;
    const live =
      this.status.phase === "running" &&
      this.status.managed &&
      this.watchedPid !== null;
    const from = this.status.commit;
    const startedAt = Date.now();
    const operation = new AbortController();
    this.operation = operation;
    const progress = (
      state: OfficeUpdate["state"],
      message: string,
      to: string | null = null,
    ) =>
      this.publish({
        update: {
          action,
          state,
          message,
          startedAt,
          finishedAt: state === "running" ? null : Date.now(),
          from,
          to,
          live,
        },
      });
    const canceled = async () => {
      this.line("Update canceled.");
      if (this.status.phase === "running")
        return progress(
          "canceled",
          `Canceled. The office still runs ${from ?? "the code it had"}.`,
        );
      await progress("canceled", "Canceled.");
      await this.publish({
        phase: "stopped",
        message: "The office is stopped.",
        pid: null,
        port: null,
      });
    };
    const finished = () => {
      const to = this.status.commit;
      return progress(
        "done",
        from && to && !sameCommit(from, to)
          ? `Updated from ${from} to ${to}.`
          : `Built ${to ?? "SpriteCubby"} and ${live ? "restarted" : "started"} the office.`,
        to,
      );
    };
    const restart = async (flags: { rebuild?: boolean; update?: boolean }) => {
      try {
        await this.halt("Restarting…", "starting", true);
        await this.launch(settings, flags, operation);
      } catch (error) {
        if (operation.signal.aborted) return canceled();
        await progress(
          "failed",
          live
            ? `The new build did not start: ${errorText(error)}`
            : errorText(error),
        );
        throw error;
      }
      if (operation.signal.aborted) return canceled();
      return finished();
    };

    this.line(
      action === "update"
        ? `Updating SpriteCubby (${source.kind === "git" ? "fetch, build, restart" : "build, restart"})…`
        : "Building SpriteCubby…",
    );
    await progress(
      "running",
      action === "update" && source.kind === "git"
        ? "Fetching the latest SpriteCubby…"
        : "Building SpriteCubby…",
    );
    if (!live)
      return restart({
        rebuild: action === "rebuild",
        update: action === "update",
      });

    let prepared: PreparedSource;
    try {
      prepared = await prepareSource({
        source,
        pluginDataDir: this.ctx.dataDir,
        log: (text) => this.line(text),
        phase: (_phase, message) => void progress("running", message),
        signal: operation.signal,
        update: action === "update",
        rebuild: action === "rebuild",
      });
    } catch (error) {
      if (operation.signal.aborted) return canceled();
      const message = errorText(error);
      this.line(message);
      return progress(
        "failed",
        `${message}\nThe office still runs ${from ?? "the code it had"}.`,
      );
    }
    if (operation.signal.aborted) return canceled();
    if (action === "update" && sameCommit(prepared.commit, from))
      return progress(
        "done",
        `Already up to date: the office runs ${from}, the latest commit.`,
        from,
      );
    await progress("running", "Restarting the office on the new build…");
    return restart({});
  }

  private logFile(): string {
    return join(this.ctx.dataDir, "office.log");
  }

  private connection(
    settings: SpriteCubbySettings,
    token: string,
  ): Record<string, Json> {
    return {
      version: BRIDGE_PROTOCOL_VERSION,
      deckUrl: this.options.deckUrl() ?? "",
      token,
      homeId: this.ctx.home.id,
      bridgeCodex: settings.bridgeCodex && Boolean(this.options.drive),
      writtenAt: new Date().toISOString(),
    };
  }

  /** Install (or update) the office plugin; reload it in a running office. */
  private async refreshPlugin(settings: SpriteCubbySettings): Promise<void> {
    const dataDir = officeDataDir(this.ctx, settings);
    const token = await ensureSecret(this.ctx, "bridge-token");
    const changed = await installOfficePlugin(
      dataDir,
      this.connection(settings, token),
    );
    if (!changed || this.status.port === null) return;
    const client = new OfficeClient({
      port: this.status.port,
      token: await ensureSecret(this.ctx, "office-token"),
    });
    await client
      .reloadPlugin(OFFICE_BRIDGE_PLUGIN_ID)
      .catch((error) =>
        this.line(`Could not reload the bridge plugin: ${error.message}`),
      );
  }

  /**
   * Find an office already running on the data directory. One this plugin
   * started (it knows the keys) is attached; another one is reported, since
   * Codex Deck cannot embed it.
   */
  private async attach(
    settings: SpriteCubbySettings,
    takeOver: boolean,
  ): Promise<boolean> {
    const dataDir = officeDataDir(this.ctx, settings);
    const registration = readRegistration(dataDir);
    if (!registration || !processAlive(registration.pid)) return false;
    const instance = (await this.ctx.storage.get<OfficeInstance>(INSTANCE_KEY))
      ?.value;
    const ours =
      instance?.pid === registration.pid && instance.dataDir === dataDir;
    if (!ours) {
      if (takeOver) {
        this.line(
          `Stopping the office already running on ${dataDir} (process ${registration.pid})…`,
        );
        await stopOffice(registration.pid);
        return false;
      }
      await this.publish({
        phase: "failed",
        message: `Another SpriteCubby office (process ${registration.pid}, port ${registration.port}) already runs on ${dataDir}. Start replaces it with one Codex Deck can show, or choose another data folder.`,
        managed: false,
        pid: registration.pid,
        port: registration.port,
        dataDir,
        missingFeatures: ["takeover"],
      });
      return true;
    }
    const client = new OfficeClient({
      port: registration.port,
      token: await ensureSecret(this.ctx, "office-token"),
    });
    const health = await client.health().catch(() => null);
    if (!health?.ok) return false;
    await this.refreshPlugin(settings);
    this.watchedPid = registration.pid;
    await this.publish({
      phase: "running",
      message: "The office is running.",
      managed: true,
      pid: registration.pid,
      port: registration.port,
      dataDir,
      sourceDir: instance.sourceDir,
      commit: instance.commit,
      officeVersion: health.version,
      missingFeatures: await this.missing(client),
    });
    return true;
  }

  private async missing(client: OfficeClient): Promise<string[]> {
    const features = await client.features().catch(() => [] as string[]);
    return REQUIRED_FEATURES.filter((feature) => !features.includes(feature));
  }

  private async launch(
    settings: SpriteCubbySettings,
    flags: { rebuild?: boolean; update?: boolean },
    operation = new AbortController(),
  ): Promise<void> {
    if (!settings.source) return;
    this.operation = operation;
    this.stopping = false;
    const dataDir = officeDataDir(this.ctx, settings);
    await mkdir(dataDir, { recursive: true, mode: 0o700 });
    await this.publish({
      phase: "preparing",
      message: "Preparing SpriteCubby…",
      managed: true,
      dataDir,
      missingFeatures: [],
    });
    const prepared = await prepareSource({
      source: settings.source,
      pluginDataDir: this.ctx.dataDir,
      log: (text) => this.line(text),
      phase: (phase, message) => void this.publish({ phase, message }),
      signal: operation.signal,
      ...flags,
    });
    if (operation.signal.aborted) return;

    await this.refreshPlugin(settings);
    const host =
      settings.network === "local" ? "127.0.0.1" : this.options.bindHost();
    let port: number;
    if (settings.port) {
      if (!(await portFree(settings.port, host)))
        throw new Error(
          `Port ${settings.port} is in use. Choose another port in SpriteCubby's settings, or leave it on automatic.`,
        );
      port = settings.port;
    } else {
      port = await choosePort(DEFAULT_OFFICE_PORT, host);
    }
    const officeToken = await this.flagSecret("office-token");
    const embedKey = await this.flagSecret("embed-key");
    await this.publish({
      phase: "starting",
      message: `Starting the office on port ${port}…`,
      sourceDir: prepared.dir,
      commit: prepared.commit,
    });
    this.line(
      `$ spritecubby --port ${port} --host ${host} --data-dir ${dataDir}`,
    );
    const child = startOffice({
      sourceDir: prepared.dir,
      dataDir,
      port: port,
      host,
      token: officeToken,
      embedKey,
      anyHost: host !== "127.0.0.1",
      codexHome: this.ctx.home.path,
      logFile: this.logFile(),
    });
    if (!child.pid) throw new Error("The office process did not start.");
    let exited = false;
    child.once("exit", () => (exited = true));
    const instance: OfficeInstance = {
      pid: child.pid,
      port: port,
      dataDir,
      sourceDir: prepared.dir,
      commit: prepared.commit,
      startedAt: Date.now(),
    };
    await this.ctx.storage.set(INSTANCE_KEY, instance as unknown as Json);
    const client = new OfficeClient({ port: port, token: officeToken });
    let health: { version: string };
    try {
      health = await waitHealthy(client, {
        alive: () => !exited && processAlive(child.pid!),
        timeoutMs: 60_000,
        signal: operation.signal,
      });
    } catch (error) {
      for (const text of tailFile(this.logFile(), 20)) this.line(text);
      if (!exited) await stopOffice(child.pid);
      throw error;
    }
    this.watchedPid = child.pid;
    await this.publish({
      phase: "running",
      message: "The office is running.",
      pid: child.pid,
      port: port,
      officeVersion: health.version,
      missingFeatures: await this.missing(client),
    });
  }

  /** Stop the office this plugin runs (or replaces), keeping the settings. */
  private async halt(
    message: string,
    phase: OfficeStatus["phase"] = "stopped",
    restarting = false,
  ): Promise<void> {
    this.stopping = true;
    const pid = this.watchedPid ?? this.status.pid;
    this.watchedPid = null;
    if (pid !== null && (this.status.managed || restarting)) {
      await this.publish({
        phase: restarting ? "starting" : this.status.phase,
        message: restarting ? "Restarting the office…" : "Stopping the office…",
      });
      await stopOffice(pid);
    }
    await this.publish({
      phase,
      message,
      pid: null,
      port: null,
      missingFeatures: [],
    });
  }
}

export function spritecubbyServer(
  options: SpriteCubbyServerOptions,
): PluginDefinition {
  return {
    provides: [SPRITECUBBY_PLUGIN_ID],
    apply(ctx) {
      const events = new BridgeEvents();
      // Only a server that can drive Codex keeps events for the office;
      // the listeners stop with the plugin.
      if (options.drive) events.listen(ctx);
      let runnerHere = false;
      let seen: { at: number | null; sessions: number } = {
        at: null,
        sessions: 0,
      };
      // Which agent home keeps each office provider's sessions; none while
      // the Agents built-in is off or cannot answer.
      const readAgentHomes = async (): Promise<Map<string, OfficeAgentHome>> =>
        officeAgentHomes(
          (await options.agentHomes?.().catch(() => undefined)) ?? [],
        );

      if (options.drive)
        registerBridgeRoutes(ctx.routes, {
          deps: options.drive,
          events,
          token: () =>
            ctx.secrets.get("bridge-token").then((value) => value ?? null),
          seen: (sessions) => {
            seen = { at: Date.now(), sessions: sessions ?? seen.sessions };
          },
          homeId: ctx.home.id,
          codexHome: ctx.home.path,
          homes: options.codexHomes,
          agentHomes: readAgentHomes,
        });

      let agentsCache: { at: number; value: OfficeAgentsResponse } | null =
        null;
      let checking: Promise<SourceUpdateCheck> | null = null;
      let proxyHealth: {
        port: number;
        token: string;
        at: number;
        supported: boolean;
      } | null = null;
      const proxyTarget = async () => {
        const status = await readStatus(ctx);
        if (
          status.phase !== "running" ||
          status.port === null ||
          !status.managed
        )
          return null;
        const token = await ctx.secrets.get("office-token");
        if (!token) return null;
        if (
          !proxyHealth ||
          proxyHealth.port !== status.port ||
          proxyHealth.token !== token ||
          Date.now() - proxyHealth.at > 2000
        ) {
          const health = await new OfficeClient({ port: status.port, token })
            .health()
            .catch(() => null);
          proxyHealth = {
            port: status.port,
            token,
            at: Date.now(),
            supported: health?.basePath === SPRITECUBBY_BASE_PATH,
          };
        }
        return proxyHealth.supported ? { port: status.port, token } : null;
      };
      const service = {
        // Server-only: deliberately absent from the browser's exposed methods.
        proxyTarget,
        async state(): Promise<SpriteCubbyState> {
          const settings = await readSettings(ctx);
          const check = (
            await ctx.storage.get<SourceUpdateCheck>(UPDATE_CHECK_KEY)
          )?.value;
          return {
            settings,
            status: await readStatus(ctx),
            runner: runnerHere,
            pluginDataDir: ctx.dataDir,
            updateCheck: checkMatchesSource(check ?? null, settings.source)
              ? check!
              : null,
          };
        },
        /**
         * Compare the code the office runs with what an update would run.
         * Any process can answer: it only reads the folder, or fetches a
         * clone's tip into a ref the office does not use. The result is kept
         * for every page.
         */
        checkUpdates(): Promise<SourceUpdateCheck> {
          checking ??= (async () => {
            const settings = await readSettings(ctx);
            if (!settings.source)
              throw Object.assign(
                new Error("Choose where SpriteCubby's code is first."),
                { code: "invalid-input" },
              );
            const status = await readStatus(ctx);
            const result = await checkSource({
              source: settings.source,
              pluginDataDir: ctx.dataDir,
              running:
                status.phase === "running" && status.managed
                  ? status.commit
                  : null,
              signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
            });
            const check: SourceUpdateCheck = {
              ...result,
              checkedAt: Date.now(),
              source: JSON.stringify(settings.source),
            };
            await ctx.storage.set(UPDATE_CHECK_KEY, check as unknown as Json);
            ctx.ui.push("updateCheck", check as unknown as Json);
            return check;
          })().finally(() => {
            checking = null;
          });
          return checking;
        },
        async saveSettings(params: {
          settings?: unknown;
        }): Promise<SpriteCubbySettings> {
          let settings: SpriteCubbySettings;
          try {
            settings = parseSettings(params?.settings);
          } catch (error) {
            throw Object.assign(
              new Error(error instanceof Error ? error.message : String(error)),
              { code: "invalid-input" },
            );
          }
          await ctx.storage.set(SETTINGS_KEY, settings as unknown as Json);
          return settings;
        },
        async control(params: { action?: unknown }): Promise<{ ok: true }> {
          const action = params?.action;
          if (!OFFICE_ACTIONS.includes(action as OfficeAction))
            throw Object.assign(new Error("Unknown action."), {
              code: "invalid-input",
            });
          const request: ControlRequest = {
            nonce: newSecret(),
            action: action as OfficeAction,
            at: Date.now(),
          };
          await ctx.storage.set(CONTROL_KEY, request as unknown as Json);
          return { ok: true };
        },
        async embed(): Promise<OfficeEmbedInfo | null> {
          const status = await readStatus(ctx);
          if (
            status.phase !== "running" ||
            status.port === null ||
            !status.managed
          )
            return null;
          return {
            port: status.port,
            url: SPRITECUBBY_BASE_PATH,
            error: (await proxyTarget())
              ? null
              : "Update and restart SpriteCubby to enable access through Codex Deck.",
            embedKey: await ensureSecret(ctx, "embed-key"),
          };
        },
        async agents(): Promise<OfficeAgentsResponse> {
          if (agentsCache && Date.now() - agentsCache.at < AGENTS_CACHE_MS)
            return agentsCache.value;
          const status = await readStatus(ctx);
          if (
            status.phase !== "running" ||
            status.port === null ||
            !status.managed
          )
            return { agents: [], error: "The office is not running." };
          const client = new OfficeClient({
            port: status.port,
            token: await ensureSecret(ctx, "office-token"),
          });
          const homes = options.codexHomes?.() ?? [];
          const agentHomes = await readAgentHomes();
          const value = await listAgents(client, (raw) =>
            agentHomeId(raw, status.homeId, homes, agentHomes),
          ).then(
            (agents) => ({ agents, error: null }),
            (error: unknown) => ({
              agents: [],
              error: error instanceof Error ? error.message : String(error),
            }),
          );
          agentsCache = { at: Date.now(), value };
          return value;
        },
      };
      ctx.provide(SPRITECUBBY_PLUGIN_ID, service as unknown as ServiceObject, {
        expose: [
          "state",
          "saveSettings",
          "control",
          "checkUpdates",
          "embed",
          "agents",
        ],
      });

      ctx.child({
        // One office for every home: the runner of all homes starts it.
        inject: [ctx.plugin.scope === "global" ? "globalLease" : "lease"],
        apply(run) {
          runnerHere = true;
          void run.effect(() => () => {
            runnerHere = false;
          });
          options.drive?.subscribe?.();
          const runner = new OfficeRunner(run, options, () => seen);
          run.setTimeout(() => void runner.start(), 0);
        },
      });
    },
  };
}

/** For tests: whether the office plugin's files ship with this checkout. */
export function officePluginShipped(): boolean {
  return OFFICE_PLUGIN_FILES.every((file) =>
    existsSync(join(officePluginSourceDir(), file)),
  );
}
