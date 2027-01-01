/**
 * The agents this Codex Deck process runs over ACP.
 *
 * One process per agent and home serves every session of that pair (ACP
 * multiplexes sessions on one connection). A process starts on first use
 * and stops after it has been idle for the time its home sets (ten minutes
 * unless set); settings that change how it starts stop it once no turn is
 * running.
 *
 * Nothing here is written to disk. An open session's messages are what the
 * agent sent since it was opened (on `session/load`, its whole history),
 * held in memory for the browsers that watch it and dropped when the
 * process stops. Every browser watching a session sees the same state, and
 * a permission request is answered by whichever browser answers first.
 */
import { createHash, randomUUID } from "node:crypto";
import { readFile, realpath, rmdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute } from "node:path";
import type { CodexDeckProxyConfig } from "../../api/config";
import {
  clearGitWorktreeParentCache,
  resolveGitWorktreeParent,
  resolveGitWorktreeParents,
} from "../../api/git-worktree-parent";
import {
  runGit,
  switchLocalBranch,
  type SessionCheckout,
} from "../../api/codex-worktree-git";
import {
  retainedWorktreeError,
  withLocalBranchSwitchLock,
  WORKTREE_BUSY_MESSAGE,
  WorktreeManager,
} from "../../api/codex-worktrees";
import { CodexWorkspaceError } from "../../api/codex-working-directory";
import { emptyHomeActivity } from "../../api/home-activity";
import { codexProxyEnvironment } from "../../api/codex-proxy";
import { isPathWithinDirectory, pathKey } from "../../api/path-utils";
import { PluginError } from "../../api/plugins/errors";
import type { CoreSessionSnapshot } from "../../api/plugins/core/types";
import type {
  CodexWorktreeEntry,
  CodexWorktreeList,
  ConversationMessage,
  HomeActivity,
  StopIdleResult,
} from "../../api/storage";
import { AcpConnection, AcpError } from "./acp-connection";
import { sessionControls } from "./controls";
import {
  ACP_ERRORS,
  ACP_PROTOCOL_VERSION,
  type AcpAvailableCommand,
  type AcpConfigOption,
  type AcpInitializeResponse,
  type AcpListSessionsResponse,
  type AcpSessionInfo,
  type AcpModeState,
  type AcpModelState,
  type AcpNewSessionResponse,
  type AcpPermissionOutcome,
  type AcpPromptResponse,
  type AcpRequestPermissionRequest,
  type AcpSessionNotification,
  type AcpSessionSetup,
  type AcpSessionUpdate,
} from "./acp-types";
import {
  agentPath,
  expandHome,
  folderProblem,
  resolveCommand,
} from "./executable";
import {
  AgentExtensionRegistry,
  type AgentChoiceLabel,
  type AgentExtension,
  type AgentExtendOptions,
  type AgentHistoryEntry,
  type AgentHistoryReplay,
  type AgentSelectOption,
  type AgentSessionRequest,
  type AgentSessionSupplement,
  type AgentSessionsRequest,
} from "./extensions";
import { AcpTranscript } from "./transcript";
import {
  agentLaunchSpecs,
  agentOriginId,
  parseSessionKey,
  sessionKey,
  type AgentConfigOption,
  type AgentConfigHome,
  type AgentConnectionInfo,
  type AgentDescriptor,
  type AgentHistoryWindow,
  type AgentPermissionRequest,
  type AgentRunStatus,
  type AgentSessionChangedEvent,
  type AgentSessionsChangedEvent,
  type AgentSessionList,
  type AgentSessionStatus,
  type AgentSessionSummary,
  type AgentComposerState,
  type AgentSessionView,
  type AgentSessionsWatch,
  type AgentWorktreeStartResult,
  type AgentLaunchSpec,
  type AgentsSettings,
  DEFAULT_AGENT_IDLE_MINUTES,
} from "./types";

export interface AgentsRuntimeOptions {
  settings: () => Promise<AgentsSettings>;
  /**
   * Main settings' proxy as it is now, for agent homes left on it. Read at
   * each start; a change restarts those agents once no turn runs.
   */
  mainProxy?: () => CodexDeckProxyConfig | undefined;
  /** A sign-in method worked for an agent home: keep it for next time. */
  onAuthenticated?: (agentId: string, methodId: string) => Promise<void> | void;
  /** Codex Deck's version, sent in `initialize`. */
  clientVersion?: string;
  log?: (level: "info" | "warn" | "error", message: string) => void;
  /**
   * Stop an agent process nobody has used for this long, when its home sets
   * no idle time of its own.
   */
  idleMs?: number;
  /** `initialize` and sign-in may wait for an npx download or a browser. */
  startTimeoutMs?: number;
  /** `session/new`, `session/load` and `session/resume`. */
  openTimeoutMs?: number;
  /** A session's turn ended (its last outstanding prompt answered). */
  onTurnEnded?: (event: AgentTurnEnd) => void;
  /** Invalidate pending automation when a user takes over a session. */
  onManualAction?: (key: string, kind: string) => void;
  /** Activity that invalidates a session snapshot without a manual action. */
  onActivity?: (
    key: string,
    kind: "turn-started" | "permission-requested",
  ) => void;
  /** An open session changed (debounced) or closed (immediate). */
  onSessionChanged?: (event: AgentSessionChangedEvent) => void;
  /** An agent home's open-session list changed. */
  onSessionsChanged?: (event: AgentSessionsChangedEvent) => void;
  /** An agent home's run status changed. */
  onRunStatusChanged?: (status: AgentRunStatus) => void;
  /** Managed Git worktree pool directory for one agent home. */
  worktreeRoot?: (agentId: string) => string;
}

/** How a session's turn ended, for the session bridge. */
export interface AgentTurnEnd {
  key: string;
  agentId: string;
  status: "completed" | "failed" | "interrupted";
  at: number;
}

type AcpImage = { data: string; mimeType: string };
type AcpAudio = { data: string; mimeType: string };

/**
 * The proxy variables an agent home starts with, over Codex Deck's own
 * environment: Main settings' values (none when Main sets none, so the
 * inherited ones stay; "No proxy for the main home" is the main Codex
 * home's alone), the home's own proxy, or none at all. A variable the
 * home's Environment sets, in either case, is left to it.
 */
export function agentProxyEnvironment(
  spec: Pick<AgentLaunchSpec, "proxyMode" | "proxyUrl" | "env">,
  mainProxy: CodexDeckProxyConfig | undefined,
): NodeJS.ProcessEnv {
  let proxyEnv: NodeJS.ProcessEnv;
  if (spec.proxyMode === "off")
    // spawn omits undefined values, so inherited proxies are dropped.
    proxyEnv = {
      HTTP_PROXY: undefined,
      http_proxy: undefined,
      HTTPS_PROXY: undefined,
      https_proxy: undefined,
      ALL_PROXY: undefined,
      all_proxy: undefined,
    };
  else if (spec.proxyMode === "custom")
    proxyEnv = codexProxyEnvironment({
      httpProxy: spec.proxyUrl ?? undefined,
      httpsProxy: spec.proxyUrl ?? undefined,
    });
  else
    proxyEnv = codexProxyEnvironment({
      httpProxy: mainProxy?.httpProxy,
      httpsProxy: mainProxy?.httpsProxy,
      noProxy: mainProxy?.noProxy,
    });
  const own = new Set(Object.keys(spec.env).map((name) => name.toUpperCase()));
  return Object.fromEntries(
    Object.entries(proxyEnv).filter(([name]) => !own.has(name.toUpperCase())),
  );
}

const DEFAULT_IDLE_MS = DEFAULT_AGENT_IDLE_MINUTES * 60_000;
// Listed sessions whose folder is remembered for the Files and Git panes.
const MAX_LISTED_CWDS = 5000;
const DEFAULT_START_TIMEOUT_MS = 120_000;
const DEFAULT_OPEN_TIMEOUT_MS = 180_000;
const QUICK_TIMEOUT_MS = 60_000;
/** How long a list page waits for the additions' titles and times. */
const DETAILS_TIMEOUT_MS = 3_000;
const AUTH_TIMEOUT_MS = 10 * 60_000;
const MAX_WAIT_MS = 20_000;
// A steer the agent has not refused by then is taken as accepted (agents
// that refuse a prompt during a turn do so at once).
const STEER_ACCEPT_MS = 1_500;
/** Coalesce streaming chunks into one browser update. */
const WAKE_DELAY_MS = 60;
const MAX_BUFFERED_UPDATES = 500;

/** The same environment for additions and the subprocess, even before launch. */
export function agentLaunchEnvironment(
  spec: AgentLaunchSpec,
  extra: NodeJS.ProcessEnv,
  platform = process.platform,
) {
  const homePath = spec.homePath ? expandHome(spec.homePath) : null;
  const folder = spec.homeEnv && homePath ? { [spec.homeEnv]: homePath } : {};
  // Windows spawn keeps the first spelling of a case-insensitive variable.
  // Merge each layer under one spelling so the most specific value wins.
  const windows = platform === "win32";
  const env: NodeJS.ProcessEnv = windows
    ? Object.fromEntries(
        [process.env, extra, spec.env, folder].flatMap((layer) =>
          Object.entries(layer).map(([key, value]) => [
            key.toUpperCase(),
            value,
          ]),
        ),
      )
    : { ...process.env, ...extra, ...spec.env, ...folder };
  const read = (name: string) => env[windows ? name.toUpperCase() : name];
  // Only the folder picker and catalog defaults support tilde expansion.
  // Environment values go to spawn verbatim. An ambiguous value must not
  // redirect a settings reader to the default home.
  const directory = spec.homeEnv
    ? (read(spec.homeEnv) ?? expandHome(spec.defaultHome ?? ""))
    : "";
  const dataHome =
    directory === directory.trim() && isAbsolute(directory) ? directory : null;
  const configKey = createHash("sha256")
    .update(
      JSON.stringify([
        spec.type,
        spec.command,
        spec.args,
        spec.env,
        spec.homeEnv,
        homePath,
        dataHome,
      ]),
    )
    .digest("hex");
  return { env, read, dataHome, configKey };
}

interface Launch {
  agentId: string;
  configKey: string;
  name: string;
  /** The home's type: a catalog id, or `custom`. */
  type: string;
  /** The variable that selects the agent's home, or null. */
  homeEnv: string | null;
  /**
   * The folder the agent keeps its data in (its home), absolute, for
   * additions that read the agent's own files; null when unknown.
   */
  dataHome: string | null;
  /** Sign in with this method right after `initialize`, when offered. */
  authMethod: string | null;
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  fingerprint: string;
  /**
   * How long the process may go unused; null keeps it running. Not part of
   * the fingerprint: changing it never restarts the agent.
   */
  idleMs: number | null;
}

/** Open here: loading, idle or running, not closed (Stop, or its agent stopped). */
function isHeld(session: LiveSession): boolean {
  return session.status !== "closed" && session.status !== "error";
}

/** An addition's time (ISO text or epoch ms) as ISO text; null if unreadable. */
function timeText(value: string | number | null | undefined): string | null {
  if (value === null || value === undefined || value === "") return null;
  const time =
    typeof value === "number" ? value : Date.parse(String(value).trim());
  if (!Number.isFinite(time)) return null;
  const date = new Date(time);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** "10 minutes", "1 minute", or seconds below a minute (tests). */
function idleText(ms: number): string {
  if (ms < 60_000) {
    const seconds = Math.max(1, Math.round(ms / 1000));
    return `${seconds} second${seconds === 1 ? "" : "s"}`;
  }
  const minutes = Math.round(ms / 60_000);
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

function invalid(message: string): PluginError {
  return new PluginError("invalid-input", message);
}

function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  // An agent's reason is often only in the error's details ("Internal
  // error" with the failed program's output beside it).
  const details =
    error instanceof AcpError
      ? (error.data as { details?: unknown } | null | undefined)?.details
      : null;
  return typeof details === "string" &&
    details.trim() &&
    !error.message.includes(details.trim())
    ? `${error.message}: ${details.trim()}`
    : error.message;
}

function isAuthError(error: unknown): boolean {
  return (
    error instanceof AcpError &&
    (error.code === ACP_ERRORS.authRequired ||
      /auth(entication)? required|not (signed|logged) in|sign in|log ?in/i.test(
        error.message,
      ))
  );
}

/** Agent errors as plugin errors, so browsers get a code they can act on. */
function toPluginError(error: unknown, agentName: string): PluginError {
  if (error instanceof PluginError) return error;
  if (isAuthError(error))
    return new PluginError(
      "not-permitted",
      `${agentName} needs you to sign in: ${describeError(error)}`,
    );
  if (error instanceof AcpError) {
    if (error.code === ACP_ERRORS.resourceNotFound)
      return new PluginError("not-found", describeError(error));
    if (error.code === ACP_ERRORS.invalidParams)
      return new PluginError("invalid-input", describeError(error));
    if (error.code === -32098) return new PluginError("timeout", error.message);
  }
  return new PluginError("upstream", `${agentName}: ${describeError(error)}`);
}

function choices(
  list: { id: string; name: string; description?: string | null }[],
) {
  return list.map((item) => ({
    id: item.id,
    name: item.name,
    description: item.description ?? null,
  }));
}

const isModeOption = (option: AcpConfigOption) =>
  option.category === "mode" || option.id === "mode";

const PERMISSION_OPTION_ID = /permission|approval|allow_?all/i;
const isPermissionOption = (option: AcpConfigOption) =>
  option.type === "select" &&
  (option.category === "permissions" || PERMISSION_OPTION_ID.test(option.id));

/** Defensively validate a display-only config option supplied by an addition. */
function validConfigOption(value: unknown): AcpConfigOption | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Record<string, unknown>;
  if (
    typeof item.id !== "string" ||
    !item.id.trim() ||
    typeof item.name !== "string" ||
    !item.name.trim()
  )
    return null;
  if (item.type === "boolean") {
    if (typeof item.currentValue !== "boolean") return null;
    return {
      id: item.id,
      name: item.name,
      ...(typeof item.description === "string" || item.description === null
        ? { description: item.description }
        : {}),
      ...(typeof item.category === "string" || item.category === null
        ? { category: item.category }
        : {}),
      type: "boolean",
      currentValue: item.currentValue,
    };
  }
  if (item.type === "select") {
    if (typeof item.currentValue !== "string" || !Array.isArray(item.options))
      return null;
    return {
      id: item.id,
      name: item.name,
      ...(typeof item.description === "string" || item.description === null
        ? { description: item.description }
        : {}),
      ...(typeof item.category === "string" || item.category === null
        ? { category: item.category }
        : {}),
      type: "select",
      currentValue: item.currentValue,
      options: item.options as Extract<
        AcpConfigOption,
        { type: "select" }
      >["options"],
    };
  }
  return null;
}

/** The options with `match`'s current value set to `value`. */
function withOptionValue(
  options: AcpConfigOption[],
  match: (option: AcpConfigOption) => boolean,
  value: string | boolean,
): AcpConfigOption[] {
  return options.map((option) =>
    match(option)
      ? ({ ...option, currentValue: value } as AcpConfigOption)
      : option,
  );
}

/**
 * The config options as browsers see them: select choices listed without
 * the agent's groups, named as `labels` names them (an addition's
 * `labelChoices`), else as the agent does.
 */
function configOptionsOf(
  options: AcpConfigOption[],
  labels: (
    option: AgentSelectOption,
  ) => ReadonlyMap<string, AgentChoiceLabel> | null = () => null,
): AgentConfigOption[] {
  return options.map((option) => {
    if (option.type === "boolean")
      return {
        id: option.id,
        name: option.name,
        description: option.description ?? null,
        category: option.category ?? null,
        type: "boolean",
        value: option.currentValue,
        options: [],
      };
    const flat = (option.options ?? []).flatMap((item) =>
      "group" in item ? item.options : [item],
    );
    const named = labels(option);
    return {
      id: option.id,
      name: option.name,
      description: option.description ?? null,
      category: option.category ?? null,
      type: "select",
      value: option.currentValue,
      options: flat.map((item) => {
        const label = named?.get(item.value);
        return {
          id: item.value,
          name: label?.name ?? item.name,
          description:
            label && label.description !== undefined
              ? label.description
              : (item.description ?? null),
        };
      }),
    };
  });
}

class LiveSession {
  readonly key: string;
  transcript: AcpTranscript;
  epoch = randomUUID();
  version = 0;
  status: AgentSessionStatus = "loading";
  /** How the running turn's last answered prompt ended. */
  outcome: AgentTurnEnd["status"] = "completed";
  /** ACP history has neither stable turn IDs nor authoritative failures.
   * Record only turns started here, with their actual prompt outcomes. */
  readonly liveTurns: CoreSessionSnapshot["turns"] = [];
  cancelRequested = false;
  error: string | null = null;
  title: string | null = null;
  updatedAt: string | null = null;
  historyNote: string | null = null;
  modes: AcpModeState | null = null;
  /** Codex Deck answers every permission request of the session itself. */
  autoApprove = false;
  /**
   * Messages waiting for the running turn to end; each then starts a turn,
   * in order. `held` marks a steer the agent refused, which goes first.
   */
  queue: {
    id: string;
    text: string;
    images: AcpImage[];
    audio?: AcpAudio[];
    held?: boolean;
    /** Already in the conversation (a steer refused after it showed). */
    shown?: boolean;
  }[] = [];
  /** Steers sent to the agent mid-turn and not yet in the conversation. */
  steering: {
    id: string;
    text: string;
    images: AcpImage[];
    audio?: AcpAudio[];
  }[] = [];
  /** The agent's last `usage_update`: context tokens used of its size. */
  usage: { used: number; size: number } | null = null;
  models: AcpModelState | null = null;
  configOptions: AcpConfigOption[] = [];
  /**
   * Extra display-only config options supplied by an agent addition (kept apart
   * from `configOptions` so `config_option_update` from the agent does not drop
   * them, while still yielding if the agent later sends the same option).
   */
  supplementConfigOptions: AcpConfigOption[] = [];
  commands: AcpAvailableCommand[] = [];
  readonly permissions = new Map<
    string,
    {
      request: AgentPermissionRequest;
      optionIds: Set<string>;
      /** The option that allows the action, for auto-approval. */
      allowId: string | null;
      resolve: (outcome: AcpPermissionOutcome) => void;
    }
  >();
  /** `session/prompt` requests the agent has not answered yet. */
  outstanding = 0;
  get prompting(): boolean {
    return this.outstanding > 0;
  }
  lastUsed = Date.now();
  private waiters = new Set<() => void>();
  private wakeTimer: ReturnType<typeof setTimeout> | null = null;
  private notifyTimer: ReturnType<typeof setTimeout> | null = null;

  /** While history is replayed: when the entry being applied happened. */
  private clock: string | null = null;

  constructor(
    readonly process: AgentProcess,
    readonly sessionId: string,
    public cwd: string,
  ) {
    this.key = sessionKey(process.launch.agentId, sessionId);
    this.transcript = new AcpTranscript(
      this.key,
      () => this.clock ?? new Date().toISOString(),
    );
  }

  /** Set by the runtime: a change the session list may show. */
  onChange: (() => void) | null = null;
  /** Set by the runtime: push notification for browsers following this session. */
  onNotify: ((closed: boolean) => void) | null = null;

  /**
   * Set by the runtime: the config options as browsers see them, with the
   * names additions give their choices.
   */
  viewOptions: (options: AcpConfigOption[]) => AgentConfigOption[] = (
    options,
  ) => configOptionsOf(options);

  changed(immediate = false): void {
    this.version += 1;
    // Untitled by the agent: named by its first message, as Codex names a
    // thread (an agent's own title replaces it).
    if (!this.title) {
      const first = this.transcript.firstUserText();
      if (first)
        this.title = first.length > 80 ? `${first.slice(0, 79)}…` : first;
    }
    this.onChange?.();
    if (immediate) {
      if (this.wakeTimer) {
        clearTimeout(this.wakeTimer);
        this.wakeTimer = null;
      }
      if (this.notifyTimer) {
        clearTimeout(this.notifyTimer);
        this.notifyTimer = null;
      }
      this.wakeWaiters();
      this.onNotify?.(this.status === "closed");
      return;
    }
    if (this.waiters.size > 0 && !this.wakeTimer) {
      this.wakeTimer = setTimeout(() => {
        this.wakeTimer = null;
        this.wakeWaiters();
      }, WAKE_DELAY_MS);
      this.wakeTimer.unref?.();
    }
    if (this.onNotify && !this.notifyTimer) {
      this.notifyTimer = setTimeout(() => {
        this.notifyTimer = null;
        this.onNotify?.(false);
      }, 100);
      this.notifyTimer.unref?.();
    }
  }

  private wakeWaiters(): void {
    if (this.waiters.size === 0) return;
    const waiters = [...this.waiters];
    this.waiters.clear();
    for (const wake of waiters) wake();
  }

  waitForChange(
    version: number,
    waitMs: number,
    signal?: AbortSignal,
  ): Promise<void> {
    if (this.version > version || waitMs <= 0 || signal?.aborted)
      return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.waiters.delete(done);
        signal?.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, waitMs);
      this.waiters.add(done);
      signal?.addEventListener("abort", done, { once: true });
    });
  }

  applySetup(setup: AcpSessionSetup | null | undefined): void {
    if (!setup) return;
    if (setup.modes) this.modes = setup.modes;
    if (setup.models) this.models = setup.models;
    if (setup.configOptions) this.configOptions = setup.configOptions;
  }

  /**
   * History an addition read (the agent resumes without sending it), with
   * the times it happened; one change for the whole of it.
   */
  replayHistory(entries: readonly AgentHistoryEntry[]): void {
    try {
      for (const entry of entries) {
        this.clock = timeText(entry.at);
        if ("turnEnd" in entry) this.transcript.endTurn(entry.turnEnd);
        else if ("notice" in entry)
          this.transcript.addNotice(
            String(entry.notice?.title ?? "Notice"),
            String(entry.notice?.text ?? ""),
          );
        else if (entry.update) this.applyUpdate(entry.update, false);
      }
      this.transcript.endTurn(null);
    } finally {
      this.clock = null;
    }
    this.changed();
  }

  applyUpdate(update: AcpSessionUpdate, notify = true): void {
    let touched = this.transcript.apply(update, {
      ignoreUserEcho: this.prompting,
    });
    switch (update.sessionUpdate) {
      case "available_commands_update":
        this.commands =
          (update as { availableCommands: AcpAvailableCommand[] })
            .availableCommands ?? [];
        touched = true;
        break;
      case "current_mode_update":
        this.setCurrentMode(
          (update as { currentModeId: string }).currentModeId,
        );
        touched = true;
        break;
      case "config_option_update":
        this.configOptions =
          (update as { configOptions: AcpConfigOption[] }).configOptions ?? [];
        touched = true;
        break;
      case "usage_update": {
        const usage = update as { used?: unknown; size?: unknown };
        if (typeof usage.used === "number" && typeof usage.size === "number")
          this.usage = { used: usage.used, size: usage.size };
        touched = true;
        break;
      }
      case "session_info_update": {
        const info = update as {
          title?: string | null;
          updatedAt?: string | null;
        };
        if (info.title !== undefined) this.title = info.title;
        if (info.updatedAt !== undefined) this.updatedAt = info.updatedAt;
        touched = true;
        break;
      }
    }
    if (touched && notify) this.changed();
  }

  /**
   * Record the agent's current mode in both places it may report modes: its
   * `modes` and a mode config option. An agent with both may announce a
   * change with only one of `current_mode_update` and `config_option_update`.
   */
  setCurrentMode(modeId: string): void {
    if (this.modes) this.modes = { ...this.modes, currentModeId: modeId };
    this.configOptions = withOptionValue(
      this.configOptions,
      isModeOption,
      modeId,
    );
  }

  /** Whether the agent is in its plan mode, where nothing is auto-approved. */
  inPlanMode(): boolean {
    const current =
      this.configOptions.find(isModeOption)?.currentValue ??
      this.modes?.currentModeId;
    return typeof current === "string" && /\bplan\b/i.test(current);
  }

  /** Answer every open permission request with `cancelled`. */
  cancelPermissions(): void {
    if (this.permissions.size === 0) return;
    for (const pending of this.permissions.values())
      pending.resolve({ outcome: "cancelled" });
    this.permissions.clear();
    this.changed();
  }

  composer(images: boolean, audio = false): AgentComposerState {
    return {
      key: this.key,
      agentId: this.process.launch.agentId,
      autoApprove: this.autoApprove,
      modes: {
        current: this.modes?.currentModeId ?? null,
        available: choices(this.modes?.availableModes ?? []),
      },
      models: {
        current: this.models?.currentModelId ?? null,
        available: (this.models?.availableModels ?? []).map((model) => ({
          id: model.modelId,
          name: model.name,
          description: model.description ?? null,
        })),
      },
      configOptions: this.viewOptions(this.configOptions),
      commands: this.commands.map((command) => ({
        name: command.name,
        description: command.description,
        hint: command.input?.hint ?? null,
      })),
      images,
      audio,
      usage: this.usage,
      permissions: [...this.permissions.values()].map((item) => item.request),
      queue: [
        ...this.steering.map((item) => ({ ...item, steered: true })),
        ...this.queue.map((item) => ({ ...item, steered: false })),
      ].map((item) => ({
        id: item.id,
        text: item.text,
        images: item.images.map(
          (image) => `data:${image.mimeType};base64,${image.data}`,
        ),
        steered: item.steered,
      })),
    };
  }

  /**
   * The session for a browser that has the message changes up to `after`;
   * a negative `after` starts over with the newest messages, as a Codex
   * session opens (earlier ones come from `history`).
   */
  view(after: number, images: boolean, audio = false): AgentSessionView {
    const reset = after < 0;
    const window = reset ? this.transcript.latestWindow() : null;
    const changes = reset ? null : this.transcript.changesSince(after);
    const revision = changes?.revision ?? this.transcript.revision;
    const hasMore = changes !== null && revision < this.transcript.revision;
    return {
      ...this.composer(images, audio),
      sessionId: this.sessionId,
      cwd: this.cwd,
      title: this.title,
      status: this.status,
      error: this.error,
      epoch: this.epoch,
      revision,
      ...(hasMore ? { hasMore: true } : {}),
      version: this.version,
      messages: window?.messages ?? changes?.messages ?? [],
      reset,
      historyStart: window?.historyStart ?? 0,
      totalMessages: this.transcript.visibleCount,
      historyNote: this.historyNote,
    };
  }
}

class AgentProcess {
  initial: AgentConfigHome["initial"] = null;
  connection: AcpConnection | null = null;
  info: AcpInitializeResponse | null = null;
  lastUsed = Date.now();
  stale = false;
  /** Its home's idle time as last read (null: never stopped for idling). */
  idleMs: number | null;
  private starting: Promise<void> | null = null;
  /** Requests sent and not answered yet. */
  private inFlight = 0;
  /** Updates for sessions not open yet (they arrive around `session/new`). */
  readonly buffered = new Map<string, AcpSessionUpdate[]>();

  constructor(
    readonly launch: Launch,
    private readonly owner: AgentsRuntime,
  ) {
    this.idleMs = launch.idleMs;
  }

  get running(): boolean {
    return !!this.connection?.alive && !!this.info;
  }

  get isStarting(): boolean {
    return this.starting !== null;
  }

  /**
   * Starting, or waiting for an answer (a sign-in or a session load can
   * take minutes): in use, however short its home's idle time.
   */
  get busy(): boolean {
    return this.starting !== null || this.inFlight > 0;
  }

  get canList(): boolean {
    return !!this.info?.agentCapabilities?.sessionCapabilities?.list;
  }
  get canLoad(): boolean {
    return this.info?.agentCapabilities?.loadSession === true;
  }
  get canResume(): boolean {
    return !!this.info?.agentCapabilities?.sessionCapabilities?.resume;
  }
  get canClose(): boolean {
    return !!this.info?.agentCapabilities?.sessionCapabilities?.close;
  }
  get images(): boolean {
    return this.info?.agentCapabilities?.promptCapabilities?.image === true;
  }
  get audio(): boolean {
    return this.info?.agentCapabilities?.promptCapabilities?.audio === true;
  }

  connectionInfo(): AgentConnectionInfo {
    return {
      agentId: this.launch.agentId,
      name: this.info?.agentInfo?.title || this.info?.agentInfo?.name || null,
      version: this.info?.agentInfo?.version ?? null,
      protocolVersion: this.info?.protocolVersion ?? null,
      canList: this.canList,
      canLoad: this.canLoad,
      canResume: this.canResume,
      canClose: this.canClose,
      images: this.images,
      audio: this.audio,
      authMethods: (this.info?.authMethods ?? []).map((method) => ({
        id: method.id,
        name: method.name,
        description: method.description ?? null,
      })),
    };
  }

  ensure(): Promise<void> {
    this.lastUsed = Date.now();
    if (this.running) return Promise.resolve();
    this.starting ??= this.start().finally(() => {
      this.starting = null;
      // Idle time counts from when the start ended.
      this.lastUsed = Date.now();
    });
    return this.starting;
  }

  private async start(): Promise<void> {
    const { launch } = this;
    const connection = new AcpConnection({
      command: launch.command,
      args: launch.args,
      env: launch.env,
      cwd: homedir(),
      onNotification: (method, params) =>
        this.owner.notification(this, method, params),
      onRequest: (method, params) =>
        this.owner.agentRequest(this, method, params),
      onExit: (reason) => {
        if (this.connection === connection) {
          this.connection = null;
          this.info = null;
          this.owner.processExited(this, reason);
        }
      },
    });
    this.connection = connection;
    try {
      this.info = await connection.request<AcpInitializeResponse>(
        "initialize",
        {
          protocolVersion: ACP_PROTOCOL_VERSION,
          clientCapabilities: {
            fs: { readTextFile: false, writeTextFile: false },
            terminal: false,
          },
          clientInfo: {
            name: "codex-deck",
            title: "Codex Deck",
            version: this.owner.clientVersion,
          },
        },
        this.owner.startTimeoutMs,
      );
      this.owner.log("info", `${launch.name} started over ACP.`);
      // A home's chosen sign-in method applies again on every start.
      const method = launch.authMethod;
      if (method && this.info.authMethods?.some((item) => item.id === method))
        await connection
          .request("authenticate", { methodId: method }, AUTH_TIMEOUT_MS)
          .catch((error: unknown) =>
            this.owner.log(
              "warn",
              `${launch.name}: signing in with ${method} failed: ${describeError(error)}`,
            ),
          );
    } catch (error) {
      this.connection = null;
      this.info = null;
      connection.close();
      throw toPluginError(
        error instanceof AcpError && error.code === -32099
          ? new Error(`${launch.name} did not start: ${error.message}`)
          : error,
        launch.name,
      );
    }
  }

  async request<T>(
    method: string,
    params: unknown,
    timeoutMs?: number,
  ): Promise<T> {
    await this.ensure();
    this.lastUsed = Date.now();
    this.inFlight++;
    try {
      return await this.connection!.request<T>(method, params, timeoutMs);
    } catch (error) {
      throw toPluginError(error, this.launch.name);
    } finally {
      this.inFlight--;
      this.lastUsed = Date.now();
    }
  }

  notify(method: string, params: unknown): void {
    this.connection?.notify(method, params);
  }

  stop(): void {
    const connection = this.connection;
    this.connection = null;
    this.info = null;
    connection?.close();
  }
}

export class AgentsRuntime {
  readonly clientVersion: string;
  readonly startTimeoutMs: number;
  private readonly openTimeoutMs: number;
  private readonly idleMs: number;
  private readonly processes = new Map<string, AgentProcess>();
  private readonly sessions = new Map<string, LiveSession>();
  private readonly opening = new Map<string, Promise<LiveSession>>();
  private readonly creatingWorktrees = new Set<string>();
  /** Why each agent home's last start failed, until one works. */
  private readonly startErrors = new Map<string, string>();
  /** Sessions each agent home is creating or loading right now. */
  private readonly sessionOpens = new Map<string, number>();
  /** Why each agent home's last session did not open, until one does. */
  private readonly sessionErrors = new Map<string, string>();
  /** Last pushed run status per agent home, to avoid duplicate events. */
  private readonly lastRunStatus = new Map<string, string>();
  /**
   * What the agent's list said of its sessions (memory only): the folder
   * for `sessionCwd`, the title and time for a session opened from the list.
   */
  private readonly listed = new Map<
    string,
    { cwd: string; title: string | null; updatedAt: string | null }
  >();
  /** Titles of sessions named here (their first message), memory only. */
  private readonly knownTitles = new Map<string, string>();
  /**
   * Sessions closed on request (Stop) and not opened since: a page showing
   * one leaves it closed instead of opening it again by itself.
   */
  private readonly stoppedKeys = new Set<string>();
  /** Per agent home: what its session list shows of its open sessions. */
  private readonly sessionWatches = new Map<
    string,
    {
      revision: number;
      shown: Map<string, string>;
      waiters: Set<() => void>;
    }
  >();
  /** What other plugins add for the agent types they know. */
  readonly extensions = new AgentExtensionRegistry();
  /**
   * Each session's config options as browsers see them, by the list the
   * agent sent (a change replaces the list) and the additions' version.
   */
  private readonly optionViews = new WeakMap<
    AcpConfigOption[],
    { version: number; view: AgentConfigOption[] }
  >();
  private readonly reaper: ReturnType<typeof setInterval>;
  private reaping = false;
  private disposed = false;

  constructor(private readonly options: AgentsRuntimeOptions) {
    this.clientVersion = options.clientVersion ?? "0.0.0";
    this.startTimeoutMs = options.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS;
    this.openTimeoutMs = options.openTimeoutMs ?? DEFAULT_OPEN_TIMEOUT_MS;
    this.idleMs = options.idleMs ?? DEFAULT_IDLE_MS;
    this.reaper = setInterval(
      () =>
        void this.reapIdle().catch((error: unknown) =>
          this.log(
            "warn",
            `Stopping idle agents failed: ${describeError(error)}`,
          ),
        ),
      Math.min(60_000, this.idleMs),
    );
    this.reaper.unref?.();
  }

  log(level: "info" | "warn" | "error", message: string): void {
    this.options.log?.(level, message);
  }

  /** Every agent home, its command and folder checked on this machine. */
  async describeAgents(): Promise<AgentDescriptor[]> {
    const settings = await this.options.settings();
    const path = agentPath();
    return agentLaunchSpecs(settings).map((spec) => {
      const resolved = resolveCommand(spec.command, path);
      const folder = spec.homePath ? folderProblem(spec.homePath) : null;
      const inherited = spec.homeEnv ? process.env[spec.homeEnv] : undefined;
      return {
        id: spec.id,
        label: spec.label,
        type: spec.type,
        typeName: spec.typeName,
        custom: spec.custom,
        command: spec.command,
        args: spec.args,
        env: spec.env,
        homeEnv: spec.homeEnv,
        homePath: spec.homePath,
        defaultHome: inherited || spec.defaultHome,
        install: spec.install,
        resolvedCommand: resolved,
        available: !!resolved && !folder,
        unavailableReason: !resolved
          ? `${spec.command} is not installed (not found on PATH).`
          : folder
            ? `${spec.homePath}: ${folder}`
            : null,
      };
    });
  }

  private async launchSpec(agentId: string): Promise<AgentLaunchSpec> {
    const settings = await this.options.settings();
    const spec = agentLaunchSpecs(settings).find((item) => item.id === agentId);
    if (!spec)
      throw new PluginError(
        "not-found",
        `There is no agent home "${agentId}".`,
      );
    return spec;
  }

  /** No command lookup, ACP request or idle timer reset for a settings read. */
  async configHome(agentId: string): Promise<AgentConfigHome> {
    const spec = await this.launchSpec(agentId);
    const { dataHome, read, configKey } = agentLaunchEnvironment(spec, {
      PATH: agentPath(),
      ...agentProxyEnvironment(spec, this.options.mainProxy?.()),
    });
    const agent = this.processes.get(agentId);
    return {
      id: spec.id,
      label: spec.label,
      type: spec.type,
      typeName: spec.typeName,
      homeEnv: spec.homeEnv,
      homePath: dataHome,
      userHome: homedir(),
      revision: configKey,
      env: read,
      initial:
        agent?.running && !agent.stale && agent.launch.configKey === configKey
          ? structuredClone(agent.initial)
          : null,
    };
  }

  private async resolveLaunch(agentId: string): Promise<Launch> {
    const spec = await this.launchSpec(agentId);
    if (spec.homeEnv && spec.homePath) {
      const problem = folderProblem(spec.homePath);
      if (problem) throw invalid(`${spec.label}: ${problem}`);
    }
    const path = agentPath();
    const command = resolveCommand(spec.command, path);
    if (!command)
      throw invalid(
        `${spec.command} is not installed (not found on PATH).${spec.install ? ` ${spec.install}` : ""}`,
      );
    const proxyEnv = agentProxyEnvironment(spec, this.options.mainProxy?.());
    const { env, dataHome, configKey } = agentLaunchEnvironment(spec, {
      PATH: path,
      ...proxyEnv,
    });
    return {
      agentId,
      name: spec.label,
      type: spec.type,
      homeEnv: spec.homeEnv,
      dataHome,
      configKey,
      authMethod: spec.authMethod,
      command,
      args: spec.args,
      env,
      fingerprint: JSON.stringify([
        command,
        configKey,
        // Undefined (dropped) variables still differ from none.
        Object.entries(proxyEnv),
      ]),
      idleMs: this.idleLimit(spec.idleMinutes),
    };
  }

  /** A home's idle time in ms (null: never), the default when it sets none. */
  private idleLimit(minutes: number | null): number | null {
    if (minutes === null) return this.idleMs;
    return minutes === 0 ? null : minutes * 60_000;
  }

  private async process(agentId: string): Promise<AgentProcess> {
    if (this.disposed)
      throw new PluginError("service-unavailable", "Agents are stopping.");
    const id = agentId;
    // Settings live in files other Codex Deck processes may change, so the
    // launch is worked out every time and a changed one starts a new process.
    const launch = await this.resolveLaunch(agentId).catch((error: unknown) => {
      this.startErrors.set(id, describeError(error));
      this.emitRunStatus(id);
      throw error;
    });
    const current = this.processes.get(id);
    if (current && current.launch.fingerprint === launch.fingerprint) {
      current.idleMs = launch.idleMs;
      await this.ensureStarted(current);
      return current;
    }
    if (current) {
      current.stale = true;
      if (this.hasRunningTurn(current))
        throw new PluginError(
          "busy",
          `${launch.name}'s settings changed; it restarts when its running turn ends.`,
        );
      this.stopProcess(current, "Its settings changed.");
    }
    const created = new AgentProcess(launch, this);
    this.processes.set(id, created);
    await this.ensureStarted(created);
    return created;
  }

  private async ensureStarted(agent: AgentProcess): Promise<void> {
    const id = agent.launch.agentId;
    try {
      const starting = agent.ensure();
      this.emitRunStatus(id);
      await starting;
      this.startErrors.delete(id);
      this.emitRunStatus(id);
    } catch (error) {
      this.startErrors.set(id, describeError(error));
      this.emitRunStatus(id);
      throw error;
    }
  }

  private emitRunStatus(agentId: string): void {
    if (this.disposed || !this.options.onRunStatusChanged) return;
    const status = this.runStatus(agentId);
    const serialized = JSON.stringify(status);
    if (this.lastRunStatus.get(agentId) === serialized) return;
    this.lastRunStatus.set(agentId, serialized);
    try {
      this.options.onRunStatusChanged(status);
    } catch (error) {
      this.log("warn", `A run-status listener failed: ${describeError(error)}`);
    }
  }

  /** Whether an agent home's process is up, without starting it. */
  runStatus(agentId: string): AgentRunStatus {
    const agent = this.processes.get(agentId);
    const sessionError = this.sessionErrors.get(agentId);
    const state = agent?.running
      ? this.sessionOpens.get(agentId)
        ? "opening"
        : sessionError
          ? "failing"
          : "up"
      : agent?.isStarting
        ? "starting"
        : "down";
    return {
      agentId,
      state,
      error:
        state === "down"
          ? (this.startErrors.get(agentId) ?? null)
          : state === "failing"
            ? (sessionError ?? null)
            : null,
    };
  }

  /** Reading the picker must not start an agent or reset its idle timer. */
  homeActivity(includeOpen = false): Record<string, HomeActivity> {
    const homes: Record<string, HomeActivity> = {};
    for (const id of new Set([
      ...this.processes.keys(),
      ...this.startErrors.keys(),
    ])) {
      const { state, error } = this.runStatus(id);
      homes[agentOriginId(id)] = {
        ...emptyHomeActivity(state),
        ...(error && { error }),
      };
    }
    for (const session of this.sessions.values()) {
      const home = homes[agentOriginId(session.process.launch.agentId)];
      if (!home || !isHeld(session)) continue;
      home.open++;
      const status = session.permissions.size
        ? "waiting"
        : session.status === "running"
          ? "running"
          : this.canStopIdle(session)
            ? "idle"
            : session.status === "loading"
              ? "opening"
              : "open";
      if (status === "waiting") home.waiting.push(session.sessionId);
      if (status === "running") home.running.push(session.sessionId);
      if (status === "idle") home.idle++;
      if (!includeOpen && status !== "running") continue;
      const detail = {
        id: session.sessionId,
        title: session.title?.slice(0, 240),
        cwd: session.cwd,
      };
      if (includeOpen) {
        const updated = session.updatedAt ? Date.parse(session.updatedAt) : NaN;
        (home.openDetails ??= []).push({
          ...detail,
          status,
          ...(Number.isFinite(updated) && { lastUserMessageAt: updated }),
        });
      } else (home.runningDetails ??= []).push(detail);
    }
    return homes;
  }

  private canStopIdle(session: LiveSession): boolean {
    return (
      session.status === "idle" &&
      !session.permissions.size &&
      !session.outstanding &&
      !session.queue.length &&
      !this.opening.has(session.key)
    );
  }

  async stopIdleSessions(agentId: string): Promise<StopIdleResult> {
    const closing: Promise<void>[] = [];
    for (const session of this.sessions.values()) {
      // closeSession forgets it synchronously, before waiting for ACP.
      if (
        session.process.launch.agentId === agentId &&
        this.canStopIdle(session)
      ) {
        closing.push(this.closeSession(session.key));
      }
    }
    const results = await Promise.allSettled(closing);
    const failed = results.filter(
      (result) => result.status === "rejected",
    ).length;
    return { stopped: closing.length - failed, failed, skipped: 0 };
  }

  /**
   * Ask a running agent for a session (new or loaded), kept for the run
   * status: the agent may be up and still unable to open sessions. Only the
   * agent's own failures count, not a sign-in it wants or a session that is
   * gone.
   */
  private async openingSession<T>(
    agent: AgentProcess,
    run: () => Promise<T>,
  ): Promise<T> {
    const id = agent.launch.agentId;
    this.sessionOpens.set(id, (this.sessionOpens.get(id) ?? 0) + 1);
    this.emitRunStatus(id);
    try {
      const result = await run();
      this.sessionErrors.delete(id);
      return result;
    } catch (error) {
      if (
        error instanceof PluginError &&
        (error.code === "upstream" || error.code === "timeout")
      )
        this.sessionErrors.set(id, error.message);
      throw error;
    } finally {
      const left = (this.sessionOpens.get(id) ?? 1) - 1;
      if (left > 0) this.sessionOpens.set(id, left);
      else this.sessionOpens.delete(id);
      this.emitRunStatus(id);
    }
  }

  async connect(agentId: string): Promise<AgentConnectionInfo> {
    return (await this.process(agentId)).connectionInfo();
  }

  async authenticate(
    agentId: string,
    methodId: string,
  ): Promise<AgentConnectionInfo> {
    const agent = await this.process(agentId);
    if (!agent.info?.authMethods?.some((method) => method.id === methodId))
      throw invalid("Choose one of the agent's sign-in methods.");
    await agent.request("authenticate", { methodId }, AUTH_TIMEOUT_MS);
    await this.options.onAuthenticated?.(agentId, methodId);
    return agent.connectionInfo();
  }

  private summaryOf(session: LiveSession): AgentSessionSummary {
    return {
      key: session.key,
      sessionId: session.sessionId,
      cwd: session.cwd,
      title: session.title,
      updatedAt: session.updatedAt,
      open: true,
      running: session.status === "running",
      waiting: session.permissions.size,
    };
  }

  private sessionWatch(agentId: string) {
    let watch = this.sessionWatches.get(agentId);
    if (!watch) {
      // Starts from the clock, so a page notices a restarted Codex Deck.
      watch = { revision: Date.now(), shown: new Map(), waiters: new Set() };
      this.sessionWatches.set(agentId, watch);
    }
    return watch;
  }

  /** An open session changed: wake session-list watches if its row did. */
  private sessionChanged(session: LiveSession): void {
    if (session.title) {
      this.knownTitles.delete(session.key);
      this.knownTitles.set(session.key, session.title);
      while (this.knownTitles.size > MAX_LISTED_CWDS)
        this.knownTitles.delete(this.knownTitles.keys().next().value!);
    }
    const watch = this.sessionWatch(session.process.launch.agentId);
    const live = this.sessions.get(session.key) === session && isHeld(session);
    const shown = live
      ? JSON.stringify([
          // Activity readers also distinguish opening a session from idle.
          session.status,
          session.title,
          session.updatedAt,
          session.permissions.size,
          session.cwd,
        ])
      : null;
    if ((watch.shown.get(session.key) ?? null) === shown) return;
    if (shown === null) watch.shown.delete(session.key);
    else watch.shown.set(session.key, shown);
    watch.revision += 1;
    const waiters = [...watch.waiters];
    watch.waiters.clear();
    for (const wake of waiters) wake();
    if (!this.disposed) {
      this.options.onSessionsChanged?.({
        agentId: session.process.launch.agentId,
        revision: watch.revision,
      });
    }
  }

  /**
   * The open sessions of an agent home once they differ from `revision`
   * (at most `waitMs` later). It never starts the agent.
   */
  async watchSessions(
    agentId: string,
    options: { revision?: number | null; waitMs?: number },
    signal?: AbortSignal,
  ): Promise<AgentSessionsWatch> {
    const watch = this.sessionWatch(agentId);
    const waitMs = Math.min(Math.max(options.waitMs ?? 0, 0), MAX_WAIT_MS);
    if (options.revision === watch.revision && waitMs > 0 && !signal?.aborted)
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          watch.waiters.delete(done);
          signal?.removeEventListener("abort", done);
          resolve();
        };
        const timer = setTimeout(done, waitMs);
        watch.waiters.add(done);
        signal?.addEventListener("abort", done, { once: true });
      });
    const sessions = [...this.sessions.values()]
      .filter(
        (session) =>
          session.process.launch.agentId === agentId && isHeld(session),
      )
      .map((session) => this.summaryOf(session));
    return {
      revision: watch.revision,
      sessions: await this.withWorktreeParents(sessions),
    };
  }

  /** Resolve a large image served by address for an open agent session. */
  async sessionMedia(
    key: string,
    sequence: number,
    hash: string,
  ): Promise<{ mimeType: string; bytes: Buffer } | undefined> {
    const session = this.sessions.get(key);
    if (!session) return undefined;
    const item = session.transcript.media(sequence, hash);
    if (!item) return undefined;
    if ("bytes" in item) return { mimeType: item.mimeType, bytes: item.bytes };
    try {
      const info = await stat(item.filePath);
      if (!info.isFile() || info.size > 16 * 1024 * 1024) return undefined;
      const bytes = await readFile(item.filePath);
      if (bytes.byteLength > 16 * 1024 * 1024) return undefined;
      return { mimeType: item.mimeType, bytes };
    } catch {
      return undefined;
    }
  }

  /**
   * The messages of an open session, `uuid` led by their position (`<n>:`)
   * for Codex Deck's transcript readers (the last turn's file changes).
   */
  sessionMessages(key: string): ConversationMessage[] | undefined {
    const session = this.sessions.get(key);
    if (!session) return undefined;
    // ACP paths are absolute; Codex's are relative to the project.
    const folder = session.cwd.replace(/[\\/]+$/, "") + "/";
    const relative = (patch: string) =>
      patch.replace(
        /^(\*\*\* (?:Update|Add|Delete) File: )(.*)$/gm,
        (_line, head: string, path: string) =>
          head + (path.startsWith(folder) ? path.slice(folder.length) : path),
      );
    return session.transcript.changedSince(-1).map((message, index) => {
      const content = message.message?.content;
      return {
        ...message,
        uuid: `${index + 1}:${message.uuid ?? ""}`,
        ...(Array.isArray(content) && message.message
          ? {
              message: {
                ...message.message,
                content: content.map((block) =>
                  block.type === "tool_use" &&
                  block.name === "apply_patch" &&
                  typeof (block.input as { raw?: unknown })?.raw === "string"
                    ? {
                        ...block,
                        input: {
                          ...(block.input as object),
                          raw: relative((block.input as { raw: string }).raw),
                        },
                      }
                    : block,
                ),
              },
            }
          : {}),
      };
    });
  }

  /**
   * The sessions of an agent home this process knows (open or listed),
   * newest first. It never starts the agent.
   */
  knownSessions(agentId: string): AgentSessionSummary[] {
    const result = new Map<string, AgentSessionSummary>();
    for (const session of this.sessions.values())
      if (session.process.launch.agentId === agentId)
        result.set(session.key, this.summaryOf(session));
    for (const [key, entry] of this.listed) {
      if (result.has(key)) continue;
      const parsed = parseSessionKey(key);
      if (parsed?.agentId !== agentId) continue;
      result.set(key, {
        key,
        sessionId: parsed.sessionId,
        cwd: entry.cwd,
        title: this.knownTitles.get(key) ?? entry.title,
        updatedAt: entry.updatedAt,
        open: false,
        running: false,
      });
    }
    return [...result.values()].sort((left, right) =>
      (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""),
    );
  }

  /** An open or listed session's folder and whether a turn runs. */
  sessionState(
    key: string,
  ): { cwd: string; running: boolean; open: boolean } | undefined {
    const session = this.sessions.get(key);
    if (session)
      return {
        cwd: session.cwd,
        running: session.status === "running",
        open: true,
      };
    const listed = this.listed.get(key);
    return listed
      ? { cwd: listed.cwd, running: false, open: false }
      : undefined;
  }

  /** Reading a toggle must not start an agent, reopen a session or reset
   * its idle timer. Replayed error cards are never evidence for a retry. */
  readPluginSession(key: string): CoreSessionSnapshot {
    const session = this.sessions.get(key);
    const running = session?.status === "running";
    return {
      threadId: key,
      cwd: session?.cwd ?? null,
      interactive: running || session?.status === "idle",
      activeTurnId: running ? (session.liveTurns.at(-1)?.id ?? null) : null,
      pendingInteraction: Boolean(session?.permissions.size),
      queuedMessages: Boolean(
        session?.queue.length || session?.steering.length,
      ),
      turns: session?.liveTurns.map((turn) => ({ ...turn })) ?? [],
    };
  }

  /** The final check and dispatch run together. A normal prompt would
   * queue behind a newer turn, which a guarded submission must never do. */
  submitPluginMessage(key: string, text: string, expectedTurnId: string) {
    const session = this.session(key);
    if (
      session.status !== "idle" ||
      session.permissions.size ||
      session.queue.length ||
      session.steering.length
    )
      throw new PluginError("busy", "The agent session is not idle.");
    const last = session.liveTurns.at(-1);
    if (last?.status !== "failed" || last.id !== expectedTurnId)
      throw new PluginError("conflict", "The failed agent turn changed.");
    return { turnId: this.startTurn(session, text, []) };
  }

  /**
   * The project folder of an open or listed session, so Codex Deck's Files
   * and Git panes can show it; undefined for a key it does not know.
   */
  sessionCwd(key: string): string | undefined {
    return this.sessions.get(key)?.cwd ?? this.listed.get(key)?.cwd;
  }

  async listSessions(
    agentId: string,
    options: { cwd?: string | null; cursor?: string | null } = {},
  ): Promise<AgentSessionList> {
    const agent = await this.process(agentId);
    const open = [...this.sessions.values()].filter(
      (session) => session.process === agent,
    );
    const summary = (session: LiveSession) => this.summaryOf(session);
    if (!agent.canList)
      return {
        supported: false,
        sessions: await this.withWorktreeParents(open.map(summary)),
        nextCursor: null,
      };
    const response = await agent.request<AcpListSessionsResponse>(
      "session/list",
      {
        ...(options.cwd ? { cwd: options.cwd } : {}),
        ...(options.cursor ? { cursor: options.cursor } : {}),
      },
      QUICK_TIMEOUT_MS,
    );
    const rows = response?.sessions ?? [];
    const details = await this.sessionDetails(agent, rows);
    const listed = rows.map((info): AgentSessionSummary => {
      const key = sessionKey(agentId, info.sessionId);
      const live = this.sessions.get(key);
      const known = details.get(info.sessionId);
      return {
        key,
        sessionId: info.sessionId,
        cwd: info.cwd,
        title:
          live?.title ||
          info.title ||
          known?.title ||
          this.knownTitles.get(key) ||
          null,
        updatedAt:
          info.updatedAt ?? known?.updatedAt ?? live?.updatedAt ?? null,
        open: !!live && isHeld(live),
        running: live?.status === "running",
        ...(live && isHeld(live) ? { waiting: live.permissions.size } : {}),
      };
    });
    for (const item of listed) {
      if (!item.cwd) continue;
      this.listed.delete(item.key);
      this.listed.set(item.key, {
        cwd: item.cwd,
        title: item.title,
        updatedAt: item.updatedAt,
      });
    }
    while (this.listed.size > MAX_LISTED_CWDS)
      this.listed.delete(this.listed.keys().next().value!);
    const seen = new Set(listed.map((item) => item.key));
    const extra = options.cursor
      ? []
      : open
          .filter((session) => !seen.has(session.key))
          .filter((session) => !options.cwd || session.cwd === options.cwd)
          .map(summary);
    return {
      supported: true,
      sessions: await this.withWorktreeParents([...extra, ...listed]),
      nextCursor: response?.nextCursor ?? null,
    };
  }

  private async withWorktreeParents(
    sessions: AgentSessionSummary[],
  ): Promise<AgentSessionSummary[]> {
    if (sessions.length === 0) return sessions;
    const worktreeParents = await resolveGitWorktreeParents(
      sessions.map((item) => item.cwd),
    );
    if (worktreeParents.size === 0) return sessions;
    return sessions.map((item) => {
      const worktreeParent = worktreeParents.get(item.cwd.trim());
      return worktreeParent ? { ...item, worktreeParent } : item;
    });
  }

  private checkCwd(cwd: string): string {
    const path = expandHome(cwd.trim());
    if (!path || !isAbsolute(path))
      throw invalid("Choose the project folder by its full path.");
    const problem = folderProblem(path);
    if (problem) throw invalid(`${path}: ${problem}`);
    return path;
  }

  private adopt(
    agent: AgentProcess,
    sessionId: string,
    cwd: string,
  ): LiveSession {
    const session = new LiveSession(agent, sessionId, cwd);
    // A session opened from the list keeps the title the list showed until
    // the agent sends one (`session/load` does not say it).
    const known = this.listed.get(session.key);
    session.title = known?.title || this.knownTitles.get(session.key) || null;
    session.updatedAt = known?.updatedAt ?? null;
    this.sessions.set(session.key, session);
    session.onChange = () => this.sessionChanged(session);
    session.onNotify = (closed) => {
      if (this.disposed) return;
      this.options.onSessionChanged?.({
        key: session.key,
        agentId: agent.launch.agentId,
        epoch: session.epoch,
        version: session.version,
        revision: session.transcript.revision,
        ...(closed ? { closed: true } : {}),
      });
    };
    session.viewOptions = (options) => this.optionsView(session, options);
    this.sessionChanged(session);
    const buffered = agent.buffered.get(sessionId);
    if (buffered) {
      agent.buffered.delete(sessionId);
      for (const update of buffered) session.applyUpdate(update);
    }
    return session;
  }

  private toWorkspaceError(error: unknown): never {
    if (error instanceof PluginError) throw error;
    if (error instanceof CodexWorkspaceError) {
      throw new PluginError(
        error.status === 409 ? "conflict" : "invalid-input",
        error.message,
      );
    }
    throw error;
  }

  private async worktreeManager(agentId: string): Promise<WorktreeManager> {
    if (!this.options.worktreeRoot)
      throw new PluginError(
        "service-unavailable",
        "Managed worktrees are unavailable.",
      );
    const settings = await this.options.settings();
    if (!settings.homes.some((home) => home.id === agentId))
      throw new PluginError("not-found", `Unknown agent home: ${agentId}`);
    return new WorktreeManager(
      this.options.worktreeRoot(agentId),
      "agent-session.json",
    );
  }

  private rawSessionId(agentId: string, sessionIdOrKey: string): string {
    const trimmed = sessionIdOrKey.trim();
    const parsed = parseSessionKey(trimmed);
    if (parsed) {
      if (parsed.agentId !== agentId)
        throw invalid("That session belongs to another agent home.");
      return parsed.sessionId;
    }
    return trimmed;
  }

  private resolveWorktreeSourceCwd(
    agentId: string,
    sessionId: string,
    fallbackCwd?: string | null,
  ): string {
    const key = sessionKey(agentId, sessionId);
    const cwd =
      this.sessions.get(key)?.cwd ||
      this.listed.get(key)?.cwd ||
      fallbackCwd?.trim() ||
      "";
    if (!cwd)
      throw invalid("Managed worktrees require a local Git repository.");
    return this.checkCwd(cwd);
  }

  private resolveWorktreeBrowseCwd(
    agentId: string,
    sessionIdOrKey: string | null | undefined,
    fallbackCwd?: string | null,
  ): string {
    if (sessionIdOrKey?.trim())
      return this.resolveWorktreeSourceCwd(
        agentId,
        this.rawSessionId(agentId, sessionIdOrKey),
        fallbackCwd,
      );
    if (!fallbackCwd?.trim()) throw invalid("Choose a project directory.");
    return this.checkCwd(fallbackCwd);
  }

  private checkWorktreeIdle(key: string): void {
    const live = this.sessions.get(key);
    if (
      live &&
      (live.status === "running" ||
        live.prompting ||
        live.queue.length > 0 ||
        live.steering.length > 0 ||
        live.permissions.size > 0)
    )
      throw new PluginError("conflict", WORKTREE_BUSY_MESSAGE);
  }

  private async createSessionInDir(
    agent: AgentProcess,
    folder: string,
    worktreeParent?: string,
  ): Promise<{ session: LiveSession; view: AgentSessionView }> {
    const response = await this.openingSession(agent, () =>
      agent.request<AcpNewSessionResponse>(
        "session/new",
        { cwd: folder, mcpServers: [] },
        this.openTimeoutMs,
      ),
    );
    if (!response?.sessionId)
      throw new PluginError(
        "upstream",
        `${agent.launch.name} did not return a session.`,
      );
    const session = this.adopt(agent, response.sessionId, folder);
    session.applySetup(response);
    await this.applySessionSupplement(session);
    session.status = "idle";
    session.changed();
    const resolvedParent =
      worktreeParent ?? (await resolveGitWorktreeParent(folder));
    const view: AgentSessionView = {
      ...session.view(-1, agent.images, agent.audio),
      ...(resolvedParent ? { worktreeParent: resolvedParent } : {}),
    };
    // Keep only the offered controls, never the prompt, transcript or a
    // selection made later in this session. They expire with the process.
    const { modelOption, effortOption } = sessionControls(view);
    agent.initial = {
      current: modelOption ? String(modelOption.value) : view.models.current,
      models: (modelOption?.options ?? view.models.available).map(
        ({ id, name }) => ({ id, name }),
      ),
      effort: effortOption ? String(effortOption.value) : null,
      efforts: effortOption?.options.map(({ id }) => id) ?? [],
    };
    return { session, view };
  }

  private async discardUnboundWorktree(
    sourceRoot: string,
    root: string,
  ): Promise<void> {
    await runGit(sourceRoot, ["worktree", "remove", "--force", root]).catch(
      () => undefined,
    );
    await rmdir(dirname(root)).catch(() => undefined);
    clearGitWorktreeParentCache();
  }

  async newSession(
    agentId: string,
    cwd: string,
    checkout?: SessionCheckout,
  ): Promise<AgentSessionView> {
    const folder = this.checkCwd(cwd);
    const agent = await this.process(agentId);
    if (!checkout) {
      const { view } = await this.createSessionInDir(agent, folder);
      return view;
    }
    if (checkout.mode === "local") {
      try {
        return await withLocalBranchSwitchLock(folder, async () => {
          await switchLocalBranch(folder, checkout);
          const { view } = await this.createSessionInDir(agent, folder);
          return view;
        });
      } catch (error) {
        this.toWorkspaceError(error);
      }
    }
    const manager = await this.worktreeManager(agentId);
    let tree;
    try {
      tree = await manager.create(folder, checkout);
    } catch (error) {
      this.toWorkspaceError(error);
    }
    let created: { session: LiveSession; view: AgentSessionView };
    try {
      created = await this.createSessionInDir(agent, tree.cwd, tree.sourceRoot);
    } catch (error) {
      if (error instanceof PluginError && error.code === "not-permitted") {
        await this.discardUnboundWorktree(tree.sourceRoot, tree.root);
        throw error;
      }
      throw new PluginError(
        "upstream",
        retainedWorktreeError(
          tree,
          `Could not start a session in the managed worktree: ${error instanceof Error ? error.message : String(error)}.`,
        ).message,
      );
    }
    try {
      await manager.bindThread(tree.root, created.session.sessionId);
    } catch (error) {
      throw new PluginError(
        "internal",
        retainedWorktreeError(
          tree,
          `Cannot register managed worktree ownership: ${error instanceof Error ? error.message : String(error)}.`,
        ).message,
      );
    }
    return created.view;
  }

  async listWorktrees(
    agentId: string,
    sessionIdOrKey: string | null = null,
    fallbackCwd?: string | null,
  ): Promise<CodexWorktreeList> {
    const cwd = this.resolveWorktreeBrowseCwd(
      agentId,
      sessionIdOrKey,
      fallbackCwd,
    );
    const manager = await this.worktreeManager(agentId);
    let checkouts;
    try {
      checkouts = await manager.list(cwd);
    } catch (error) {
      this.toWorkspaceError(error);
    }
    const resolvedCwd = await realpath(cwd).catch(() => cwd);
    const owners = await Promise.all(
      checkouts.map((checkout) =>
        manager.owner(checkout.root).catch(() => null),
      ),
    );
    const missingKnown = owners.some((ownerId) => {
      if (!ownerId) return false;
      const key = sessionKey(agentId, ownerId);
      return !this.sessions.has(key) && !this.listed.has(key);
    });
    if (missingKnown) {
      await this.listSessions(agentId).catch(() => undefined);
    }
    const proc = this.processes.get(agentId);
    const entries = await Promise.all(
      checkouts.map(async (checkout, index): Promise<CodexWorktreeEntry> => {
        const ownerThreadId = owners[index] ?? null;
        let owner: CodexWorktreeEntry["owner"] = {
          status: ownerThreadId ? "unavailable" : "none",
          title: null,
          updatedAt: null,
        };
        if (ownerThreadId) {
          const ownerKey = sessionKey(agentId, ownerThreadId);
          const live = this.sessions.get(ownerKey);
          const listed = this.listed.get(ownerKey);
          const knownTitle = this.knownTitles.get(ownerKey);
          if (live || listed) {
            const rawTitle =
              (live?.title || listed?.title || knownTitle || "").trim() ||
              "Untitled conversation";
            const updatedAtRaw = live?.updatedAt ?? listed?.updatedAt ?? null;
            const parsedTime = updatedAtRaw ? Date.parse(updatedAtRaw) : NaN;
            owner = {
              status: "resumable",
              title:
                [...rawTitle].length > 80
                  ? `${[...rawTitle].slice(0, 79).join("")}…`
                  : rawTitle,
              updatedAt: Number.isFinite(parsedTime) ? parsedTime : null,
            };
          } else if (
            proc &&
            !proc.canList &&
            (proc.canLoad || proc.canResume)
          ) {
            const rawTitle =
              (knownTitle || "").trim() || "Untitled conversation";
            owner = {
              status: "resumable",
              title:
                [...rawTitle].length > 80
                  ? `${[...rawTitle].slice(0, 79).join("")}…`
                  : rawTitle,
              updatedAt: null,
            };
          }
        }
        return {
          ...checkout,
          ownerThreadId,
          owner,
          isCurrent: isPathWithinDirectory(
            resolvedCwd,
            await realpath(checkout.root).catch(() => checkout.root),
          ),
        };
      }),
    );
    return { root: manager.root, sourceCwd: cwd, entries };
  }

  async startWorktree(
    agentId: string,
    sessionIdOrKey: string,
    fallbackCwd?: string | null,
  ): Promise<AgentWorktreeStartResult> {
    const sessionId = this.rawSessionId(agentId, sessionIdOrKey);
    if (!sessionId) throw invalid("sessionId is required.");
    const lockKey = sessionKey(agentId, sessionId);
    if (this.creatingWorktrees.has(lockKey))
      throw new PluginError("conflict", "A worktree is already being created.");
    this.creatingWorktrees.add(lockKey);
    try {
      const cwd = this.resolveWorktreeSourceCwd(
        agentId,
        sessionId,
        fallbackCwd,
      );
      this.checkWorktreeIdle(lockKey);
      const agent = await this.process(agentId);
      const manager = await this.worktreeManager(agentId);
      let checkout;
      try {
        checkout = await manager.create(cwd);
      } catch (error) {
        this.toWorkspaceError(error);
      }
      let created: { session: LiveSession; view: AgentSessionView };
      try {
        const currentLive = this.sessions.get(lockKey);
        if (currentLive && pathKey(currentLive.cwd) !== pathKey(cwd))
          throw new Error(
            "The source session changed while creating the worktree.",
          );
        this.checkWorktreeIdle(lockKey);
        created = await this.createSessionInDir(
          agent,
          checkout.cwd,
          checkout.sourceRoot,
        );
      } catch (error) {
        if (error instanceof PluginError && error.code === "not-permitted") {
          await this.discardUnboundWorktree(checkout.sourceRoot, checkout.root);
          throw error;
        }
        throw new PluginError(
          error instanceof PluginError ? error.code : "upstream",
          retainedWorktreeError(
            checkout,
            `Could not start a session in the managed worktree: ${error instanceof Error ? error.message : String(error)}.`,
          ).message,
        );
      }
      try {
        await manager.bindThread(checkout.root, created.session.sessionId);
      } catch (error) {
        throw new PluginError(
          "internal",
          retainedWorktreeError(
            checkout,
            `Cannot register managed worktree ownership: ${error instanceof Error ? error.message : String(error)}.`,
          ).message,
        );
      }
      return {
        mode: "new",
        checkout,
        session: created.view,
        previousSessionId: sessionId,
        warning: null,
      };
    } finally {
      this.creatingWorktrees.delete(lockKey);
    }
  }

  async removeWorktree(
    agentId: string,
    sessionIdOrKey: string | null,
    root: string,
    fallbackCwd?: string | null,
  ): Promise<{ message: string }> {
    const targetRoot = root.trim();
    if (!targetRoot) throw invalid("root is required.");
    const cwd = this.resolveWorktreeBrowseCwd(
      agentId,
      sessionIdOrKey,
      fallbackCwd,
    );
    const manager = await this.worktreeManager(agentId);
    try {
      await manager.remove(cwd, targetRoot);
    } catch (error) {
      this.toWorkspaceError(
        new CodexWorkspaceError(
          `Could not remove worktree at ${targetRoot}: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
    }
    return {
      message: `Removed worktree at ${targetRoot}. Thread history was kept.`,
    };
  }

  async openSession(
    agentId: string,
    sessionId: string,
    cwd: string,
  ): Promise<AgentSessionView> {
    const key = sessionKey(agentId, sessionId);
    this.stoppedKeys.delete(key);
    const existing = this.sessions.get(key);
    if (
      existing &&
      existing.status !== "closed" &&
      existing.status !== "error"
    ) {
      existing.lastUsed = Date.now();
      return existing.view(-1, existing.process.images, existing.process.audio);
    }
    if (existing) this.forget(existing);
    let opening = this.opening.get(key);
    if (!opening) {
      opening = this.load(agentId, sessionId, cwd).finally(() =>
        this.opening.delete(key),
      );
      this.opening.set(key, opening);
    }
    const session = await opening;
    return session.view(-1, session.process.images, session.process.audio);
  }

  /**
   * Register what a plugin adds for some agent types (`extensions.ts`); the
   * returned function, or the plugin's signal, removes it.
   */
  extend(
    extension: AgentExtension,
    pluginId: string | null = null,
    options: AgentExtendOptions = {},
  ): () => void {
    if (this.disposed)
      throw new PluginError("service-unavailable", "Agents are stopping.");
    try {
      return this.extensions.add(extension, pluginId, options);
    } catch (error) {
      throw invalid(error instanceof Error ? error.message : String(error));
    }
  }

  /**
   * Titles and times for a list page, from the first addition for the
   * agent's type that answers. Never throws and waits at most
   * `DETAILS_TIMEOUT_MS`: a failure is logged and the page shows as the
   * agent listed it.
   */
  private async sessionDetails(
    agent: AgentProcess,
    rows: readonly AcpSessionInfo[],
  ): Promise<Map<string, { title: string | null; updatedAt: string | null }>> {
    const details = new Map<
      string,
      { title: string | null; updatedAt: string | null }
    >();
    if (rows.length === 0) return details;
    const { launch } = agent;
    const request: AgentSessionsRequest = {
      agentId: launch.agentId,
      agentType: launch.type,
      homePath: launch.dataHome,
      homeEnv: launch.homeEnv,
      sessions: rows.map((row) => ({
        sessionId: row.sessionId,
        cwd: row.cwd,
        title: row.title ?? null,
        updatedAt: row.updatedAt ?? null,
      })),
    };
    for (const { extension, pluginId } of this.extensions.forType(
      launch.type,
    )) {
      if (!extension.describeSessions) continue;
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const answer: unknown = await Promise.race([
          Promise.resolve(
            extension.describeSessions(structuredClone(request), {
              signal: controller.signal,
            }),
          ),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () =>
                reject(
                  new Error(
                    `it took longer than ${DETAILS_TIMEOUT_MS / 1000} s`,
                  ),
                ),
              DETAILS_TIMEOUT_MS,
            );
          }),
        ]);
        if (answer === null || answer === undefined) continue;
        if (typeof answer !== "object" || Array.isArray(answer))
          throw new Error("it answered without details by session id");
        for (const row of rows) {
          if (!Object.hasOwn(answer, row.sessionId)) continue;
          const item = (answer as Record<string, unknown>)[row.sessionId];
          if (!item || typeof item !== "object") continue;
          const { title, updatedAt } = item as Record<string, unknown>;
          const named =
            typeof title === "string" && title.trim() ? title.trim() : null;
          const time =
            typeof updatedAt === "string" || typeof updatedAt === "number"
              ? timeText(updatedAt)
              : null;
          if (named || time)
            details.set(row.sessionId, { title: named, updatedAt: time });
        }
        return details;
      } catch (error) {
        controller.abort();
        this.options.log?.(
          "warn",
          `${extension.name}${pluginId ? ` (${pluginId})` : ""} could not describe the sessions of ${launch.name}: ${error instanceof Error ? error.message : String(error)}`,
        );
        return details;
      } finally {
        clearTimeout(timer);
      }
    }
    return details;
  }

  /**
   * A session's config options as browsers see them, its choices named by
   * the additions for its agent's type; worked out once per list the agent
   * sends (views are built for every update) and again when an addition
   * comes or goes.
   */
  private optionsView(
    session: LiveSession,
    options: AcpConfigOption[],
  ): AgentConfigOption[] {
    const version = this.extensions.version;
    let agentView: AgentConfigOption[];
    const known = this.optionViews.get(options);
    if (known?.version === version) {
      agentView = known.view;
    } else {
      agentView = configOptionsOf(options, (option) =>
        this.choiceLabels(session, option),
      );
      this.optionViews.set(options, { version, view: agentView });
    }
    if (session.supplementConfigOptions.length === 0) return agentView;
    const agentIds = new Set(options.map((option) => option.id));
    const agentHasPermissions =
      options.some(isPermissionOption) ||
      (session.modes?.availableModes?.length ?? 0) > 0;
    const extras = session.supplementConfigOptions.filter((option) => {
      if (agentIds.has(option.id)) return false;
      if (isPermissionOption(option) && agentHasPermissions) return false;
      return true;
    });
    if (extras.length === 0) return agentView;
    return [
      ...agentView,
      ...configOptionsOf(extras, (option) =>
        this.choiceLabels(session, option),
      ),
    ];
  }

  /**
   * Session details an addition supplies after `session/new` or
   * `session/resume` when the agent omits them over ACP. Never throws: a
   * failure or timeout is logged and ignored.
   */
  private async applySessionSupplement(session: LiveSession): Promise<void> {
    const { launch } = session.process;
    const request: AgentSessionRequest = {
      agentId: launch.agentId,
      agentType: launch.type,
      sessionId: session.sessionId,
      cwd: session.cwd,
      homePath: launch.dataHome,
      homeEnv: launch.homeEnv,
    };
    for (const { extension, pluginId } of this.extensions.forType(
      launch.type,
    )) {
      if (!extension.describeSession) continue;
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const answer: unknown = await Promise.race([
          Promise.resolve(
            extension.describeSession(structuredClone(request), {
              signal: controller.signal,
            }),
          ),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () =>
                reject(
                  new Error(
                    `it took longer than ${DETAILS_TIMEOUT_MS / 1000} s`,
                  ),
                ),
              DETAILS_TIMEOUT_MS,
            );
          }),
        ]);
        if (answer === null || answer === undefined) continue;
        if (typeof answer !== "object" || Array.isArray(answer))
          throw new Error("it answered without session details");
        const supplement = answer as AgentSessionSupplement;
        if (typeof supplement.autoApprove === "boolean")
          session.autoApprove = supplement.autoApprove;
        if (Array.isArray(supplement.configOptions)) {
          session.supplementConfigOptions = supplement.configOptions
            .map(validConfigOption)
            .filter((option): option is AcpConfigOption => option !== null);
        }
        return;
      } catch (error) {
        controller.abort();
        this.options.log?.(
          "warn",
          `${extension.name}${pluginId ? ` (${pluginId})` : ""} could not describe session ${session.sessionId} of ${launch.name}: ${error instanceof Error ? error.message : String(error)}`,
        );
      } finally {
        clearTimeout(timer);
      }
    }
  }

  /**
   * The first answer of the additions for the session's agent type naming
   * the choices of one select option; null keeps the agent's names. A
   * failing addition is logged and passed over.
   */
  private choiceLabels(
    session: LiveSession,
    option: AgentSelectOption,
  ): ReadonlyMap<string, AgentChoiceLabel> | null {
    const { launch } = session.process;
    for (const { extension, pluginId } of this.extensions.forType(
      launch.type,
    )) {
      if (!extension.labelChoices) continue;
      try {
        const answer: unknown = extension.labelChoices(
          structuredClone(option),
          {
            agentId: launch.agentId,
            agentType: launch.type,
            sessionId: session.sessionId,
            cwd: session.cwd,
          },
        );
        if (answer === null || answer === undefined) continue;
        if (
          typeof answer !== "object" ||
          typeof (answer as { then?: unknown }).then === "function"
        )
          throw new Error("it must answer at once with names by choice value");
        const labels = new Map<string, AgentChoiceLabel>();
        for (const [value, label] of Object.entries(answer)) {
          if (!label || typeof label !== "object") continue;
          const { name, description } = label as AgentChoiceLabel;
          const checked: AgentChoiceLabel = {};
          if (typeof name === "string" && name.trim()) checked.name = name;
          if (description === null || typeof description === "string")
            checked.description = description;
          labels.set(value, checked);
        }
        return labels;
      } catch (error) {
        this.options.log?.(
          "warn",
          `${extension.name}${pluginId ? ` (${pluginId})` : ""} could not name the choices of ${option.name} in session ${session.sessionId} of ${launch.name}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return null;
  }

  /**
   * The earlier messages of a session its agent resumes without them, from
   * the first addition for its type that has them. Never throws: a failure
   * is a sentence for the conversation's note.
   */
  private async additionHistory(
    agent: AgentProcess,
    sessionId: string,
    cwd: string,
  ): Promise<{ replay: AgentHistoryReplay | null; problem: string | null }> {
    const { launch } = agent;
    for (const { extension, pluginId } of this.extensions.forType(
      launch.type,
    )) {
      if (!extension.loadHistory) continue;
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const answer = await Promise.race([
          Promise.resolve(
            extension.loadHistory(
              {
                agentId: launch.agentId,
                agentType: launch.type,
                sessionId,
                cwd,
                homePath: launch.dataHome,
                homeEnv: launch.homeEnv,
              },
              { signal: controller.signal },
            ),
          ),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () =>
                reject(
                  new Error(
                    `it took longer than ${Math.round(this.openTimeoutMs / 1000)} s`,
                  ),
                ),
              this.openTimeoutMs,
            );
          }),
        ]);
        if (!answer) continue;
        if (!Array.isArray(answer.entries))
          throw new Error("it answered without entries");
        return { replay: answer, problem: null };
      } catch (error) {
        controller.abort();
        const reason = (
          error instanceof Error ? error.message : String(error)
        ).replace(/[.\s]+$/, "");
        this.options.log?.(
          "warn",
          `${extension.name}${pluginId ? ` (${pluginId})` : ""} could not read session ${sessionId} of ${launch.name}: ${reason}`,
        );
        return {
          replay: null,
          problem: `${extension.name} could not read them: ${reason}.`,
        };
      } finally {
        clearTimeout(timer);
      }
    }
    return { replay: null, problem: null };
  }

  private async load(
    agentId: string,
    sessionId: string,
    cwd: string,
  ): Promise<LiveSession> {
    const folder = this.checkCwd(cwd);
    const agent = await this.process(agentId);
    if (!agent.canLoad && !agent.canResume)
      throw new PluginError(
        "conflict",
        `${agent.launch.name} cannot reopen earlier sessions over ACP.`,
      );
    const session = this.adopt(agent, sessionId, folder);
    session.changed();
    try {
      const params = { sessionId, cwd: folder, mcpServers: [] };
      if (agent.canLoad) {
        session.applySetup(
          await this.openingSession(agent, () =>
            agent.request<AcpSessionSetup>(
              "session/load",
              params,
              this.openTimeoutMs,
            ),
          ),
        );
      } else {
        session.applySetup(
          await this.openingSession(agent, () =>
            agent.request<AcpSessionSetup>(
              "session/resume",
              params,
              this.openTimeoutMs,
            ),
          ),
        );
        // An addition may read the history the agent does not send, now that
        // the agent has the session (an older log is migrated, a crashed
        // turn closed). Resuming sends no messages, so it still comes first.
        const history = await this.openingSession(agent, () =>
          this.additionHistory(agent, sessionId, folder),
        );
        if (history.replay) session.replayHistory(history.replay.entries);
        session.historyNote = history.replay
          ? (history.replay.note ?? null)
          : `${agent.launch.name} continues this session without sending its earlier messages, so only new ones appear here.${history.problem ? ` ${history.problem}` : ""}`;
      }
      await this.applySessionSupplement(session);
    } catch (error) {
      this.forget(session);
      throw error;
    }
    session.transcript.endTurn(null);
    session.status = "idle";
    session.changed();
    return session;
  }

  private session(key: string): LiveSession {
    const session = this.sessions.get(key);
    if (!session)
      throw new PluginError(
        "not-found",
        "This session is not open here. Open it again.",
      );
    session.lastUsed = Date.now();
    session.process.lastUsed = Date.now();
    return session;
  }

  async watch(
    key: string,
    options: {
      epoch?: string | null;
      revision?: number;
      version?: number;
      waitMs?: number;
    },
    signal?: AbortSignal,
  ): Promise<AgentSessionView> {
    const session = this.session(key);
    const sameEpoch = options.epoch === session.epoch;
    const version = sameEpoch ? (options.version ?? -1) : -1;
    const hasRevision =
      typeof options.revision === "number" && options.revision >= 0;
    // A browser still behind on messages (its last update was cut to size)
    // gets the rest at once. Callers omitting revision (-1) wait on version
    // instead of spinning against the transcript revision.
    const behind =
      sameEpoch &&
      hasRevision &&
      options.revision! < session.transcript.revision;
    const clampedWaitMs = Math.min(
      Math.max(options.waitMs ?? 0, 0),
      MAX_WAIT_MS,
    );
    const effectiveWaitMs = behind ? 0 : clampedWaitMs;
    const immediate =
      session.version > version ||
      effectiveWaitMs <= 0 ||
      Boolean(signal?.aborted);
    await session.waitForChange(version, effectiveWaitMs, signal);
    if (immediate && clampedWaitMs > 0 && !signal?.aborted) {
      // Yield to libuv so rapid in-process catch-up loops never starve I/O or timers.
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    const current = this.sessions.get(key) ?? session;
    const after =
      current === session && sameEpoch && hasRevision ? options.revision! : -1;
    return current.view(after, current.process.images, current.process.audio);
  }

  /**
   * The messages of an open session just before `before` (a `sequence`):
   * the earlier windows a browser loads after the newest ones.
   */
  history(key: string, before: number): AgentHistoryWindow {
    const session = this.session(key);
    return {
      epoch: session.epoch,
      ...session.transcript.windowBefore(before),
      totalMessages: session.transcript.visibleCount,
    };
  }

  /**
   * Send a message. While a turn runs it waits in the session's queue, as a
   * Codex session queues it, and starts its own turn when the running one
   * ends. Returns the queued message's id, or null when it started now.
   */
  async prompt(
    key: string,
    input: {
      text: string;
      images?: AcpImage[];
      audio?: AcpAudio[];
      preset?: string;
      idleOnly?: boolean;
    },
  ): Promise<{ queued: string | null }> {
    const session = this.session(key);
    const text = input.text ?? "";
    if (input.idleOnly && input.images?.length && !session.process.images)
      throw invalid("This agent cannot receive images.");
    if (input.audio?.length && !session.process.audio)
      throw invalid("This agent cannot receive audio.");
    const images = session.process.images ? (input.images ?? []) : [];
    const audio = session.process.audio ? (input.audio ?? []) : [];
    if (!text.trim() && images.length === 0 && audio.length === 0)
      throw invalid("Write a message first.");
    if (session.status === "running") {
      if (input.idleOnly)
        throw new PluginError("busy", "The agent is already replying.");
      const item = { id: randomUUID(), text, images, audio };
      this.options.onManualAction?.(key, "queue");
      session.queue.push(item);
      session.changed();
      return { queued: item.id };
    }
    if (session.status !== "idle")
      throw new PluginError(
        "conflict",
        "This session is not ready. Open it again.",
      );
    this.options.onManualAction?.(key, "messages");
    this.startTurn(session, text, images, false, input.preset, audio);
    return { queued: null };
  }

  /**
   * Steer the running turn, as Codex does: the message goes to the agent
   * now (a `session/prompt` while one runs). An agent that takes it either
   * adds it to the work in progress or ends that work and goes on with it;
   * one that refuses (busy) keeps it for right after the turn, as Codex
   * keeps a message a turn cannot take. When idle, it is a plain send.
   */
  async steer(
    key: string,
    input: { text: string; images?: AcpImage[]; audio?: AcpAudio[] },
  ): Promise<{ queued: string | null; steered: string | null }> {
    const session = this.session(key);
    if (session.status !== "running") {
      const result = await this.prompt(key, input);
      return { ...result, steered: null };
    }
    const text = input.text ?? "";
    if (input.audio?.length && !session.process.audio)
      throw invalid("This agent cannot receive audio.");
    const images = session.process.images ? (input.images ?? []) : [];
    const audio = session.process.audio ? (input.audio ?? []) : [];
    if (!text.trim() && images.length === 0 && audio.length === 0)
      throw invalid("Write a message first.");
    const item = { id: randomUUID(), text, images, audio };
    this.options.onManualAction?.(key, "steer");
    session.steering.push(item);
    session.changed();
    this.sendPrompt(session, item, true);
    return { queued: null, steered: item.id };
  }

  private startTurn(
    session: LiveSession,
    text: string,
    images: AcpImage[],
    shown = false,
    preset?: string,
    audio: AcpAudio[] = [],
  ) {
    const id = randomUUID();
    this.options.onActivity?.(session.key, "turn-started");
    session.cancelRequested = false;
    session.liveTurns.push({
      id,
      userText: text,
      status: "inProgress",
      error: null,
      completedAt: null,
    });
    this.sendPrompt(session, { id, text, images, audio }, false, shown, preset);
    return id;
  }

  /**
   * One `session/prompt`. The session runs while any is unanswered. A steer
   * enters the conversation once the agent shows it took it: another prompt
   * of the session ended meanwhile (the agent went on with the steer), or
   * the agent did not refuse it within `STEER_ACCEPT_MS`.
   */
  private sendPrompt(
    session: LiveSession,
    item: { id: string; text: string; images: AcpImage[]; audio?: AcpAudio[] },
    steer: boolean,
    shown = false,
    preset?: string,
  ) {
    const { text, images, audio = [] } = item;
    session.outstanding += 1;
    session.status = "running";
    session.error = null;
    // The session list sorts by activity, as Codex's does.
    session.updatedAt = new Date().toISOString();
    const accept = () => {
      const index = session.steering.indexOf(item);
      if (index < 0) return false;
      session.steering.splice(index, 1);
      session.transcript.addUserPrompt(text, images, audio);
      session.changed();
      return true;
    };
    if (!steer && !shown) session.transcript.addUserPrompt(text, images, audio);
    session.changed();
    const acceptTimer = steer ? setTimeout(accept, STEER_ACCEPT_MS) : null;
    acceptTimer?.unref?.();
    const prompt = [
      // ACP has no system role. Send the preset as the first content block
      // in the same turn, while keeping the user's own message in the UI.
      ...(preset ? [{ type: "text", text: preset + "\n\n" }] : []),
      ...(text ? [{ type: "text", text }] : []),
      ...images.map((image) => ({
        type: "image",
        data: image.data,
        mimeType: image.mimeType,
      })),
      ...audio.map((clip) => ({
        type: "audio",
        data: clip.data,
        mimeType: clip.mimeType,
      })),
    ];
    const agent = session.process;
    void agent
      .request<AcpPromptResponse>("session/prompt", {
        sessionId: session.sessionId,
        prompt,
      })
      .then(
        (response) => {
          if (steer) accept();
          const reason = response?.stopReason ?? "end_turn";
          session.outcome =
            reason === "cancelled"
              ? "interrupted"
              : reason === "refusal"
                ? "failed"
                : "completed";
          const turn = session.liveTurns.at(-1);
          if (turn)
            turn.error =
              reason === "refusal"
                ? {
                    message: "The agent refused to continue this turn.",
                    additionalDetails: null,
                  }
                : null;
          session.transcript.endTurn(reason);
        },
        (error: unknown) => {
          const index = steer ? session.steering.indexOf(item) : -1;
          // Refused while another prompt runs (busy): run it right after
          // the turn, also when it was already shown as taken.
          if (index >= 0 || (steer && session.outstanding > 1)) {
            if (index >= 0) session.steering.splice(index, 1);
            const first = session.queue.findIndex((queued) => !queued.held);
            session.queue.splice(first < 0 ? session.queue.length : first, 0, {
              ...item,
              held: true,
              ...(index < 0 ? { shown: true } : {}),
            });
            return;
          }
          session.outcome = "failed";
          const message = describeError(error);
          const turn = session.liveTurns.at(-1);
          if (turn) turn.error = { message, additionalDetails: null };
          session.transcript.endTurn(null);
          session.transcript.addNotice("Error", message);
        },
      )
      .finally(() => {
        if (acceptTimer) clearTimeout(acceptTimer);
        session.outstanding = Math.max(0, session.outstanding - 1);
        if (session.outstanding > 0) {
          // This prompt ended while a steer runs: the agent went on with it.
          for (const next of session.steering.splice(0))
            session.transcript.addUserPrompt(
              next.text,
              next.images,
              next.audio,
            );
          session.changed();
          return;
        }
        session.cancelPermissions();
        const ended = session.status === "running";
        if (ended) session.status = "idle";
        session.updatedAt = new Date().toISOString();
        session.changed(ended);
        if (ended) this.turnEnded(session);
        if (agent.stale && !this.hasRunningTurn(agent)) {
          this.stopProcess(agent, "Its settings changed.");
          return;
        }
        const next =
          session.status === "idle" ? session.queue.shift() : undefined;
        if (next)
          this.startTurn(
            session,
            next.text,
            next.images,
            next.shown,
            undefined,
            next.audio,
          );
      });
  }

  private turnEnded(session: LiveSession): void {
    const status = session.cancelRequested ? "interrupted" : session.outcome;
    const at = Date.now();
    const turn = session.liveTurns.at(-1);
    if (turn) {
      turn.status = status;
      turn.completedAt = at;
      if (status !== "failed") turn.error = null;
    }
    session.outcome = "completed";
    try {
      this.options.onTurnEnded?.({
        key: session.key,
        agentId: session.process.launch.agentId,
        status,
        at,
      });
    } catch (error) {
      this.options.log?.(
        "warn",
        `A turn-end listener failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  cancel(key: string): void {
    const session = this.session(key);
    if (session.status !== "running") return;
    session.cancelRequested = true;
    this.options.onManualAction?.(key, "interrupt");
    session.process.notify("session/cancel", { sessionId: session.sessionId });
    session.cancelPermissions();
  }

  private queued(key: string, id: string) {
    const session = this.session(key);
    const index = session.queue.findIndex((item) => item.id === id);
    if (index < 0)
      throw new PluginError("conflict", "This message was already sent.");
    return { session, index };
  }

  /** Drop a queued message. */
  cancelQueued(key: string, id: string): void {
    const { session, index } = this.queued(key, id);
    this.options.onManualAction?.(key, "queue-cancel");
    session.queue.splice(index, 1);
    session.changed();
  }

  editQueued(key: string, id: string, text: string): void {
    const { session, index } = this.queued(key, id);
    if (!text.trim() && session.queue[index]!.images.length === 0)
      throw invalid("Write a message first.");
    this.options.onManualAction?.(key, "queue-edit");
    session.queue[index] = { ...session.queue[index]!, text };
    session.changed();
  }

  moveQueued(key: string, id: string, direction: "up" | "down"): void {
    const { session, index } = this.queued(key, id);
    const target = direction === "up" ? index - 1 : index + 1;
    if (target < 0 || target >= session.queue.length) return;
    this.options.onManualAction?.(key, "queue-move");
    const [item] = session.queue.splice(index, 1);
    session.queue.splice(target, 0, item!);
    session.changed();
  }

  /** Send a queued message now: it goes first and the running turn stops. */
  sendQueuedNow(key: string, id: string): void {
    // Already sent (the turn ended meanwhile): nothing left to do.
    if (!this.session(key).queue.some((item) => item.id === id)) return;
    this.options.onManualAction?.(key, "queue-send");
    const { session, index } = this.queued(key, id);
    const [item] = session.queue.splice(index, 1);
    session.queue.unshift(item!);
    session.changed();
    if (session.status === "running") this.cancel(key);
    else if (session.status === "idle") {
      session.queue.shift();
      this.startTurn(
        session,
        item!.text,
        item!.images,
        item!.shown,
        undefined,
        item!.audio,
      );
    }
  }

  respondPermission(key: string, requestId: string, optionId: string): void {
    const session = this.session(key);
    const pending = session.permissions.get(requestId);
    if (!pending)
      throw new PluginError("conflict", "This request was already answered.");
    if (!pending.optionIds.has(optionId))
      throw invalid("Choose one of the offered answers.");
    this.options.onManualAction?.(key, "approval");
    session.permissions.delete(requestId);
    pending.resolve({ outcome: "selected", optionId });
    session.changed();
  }

  async setMode(key: string, modeId: string): Promise<AgentSessionView> {
    const session = this.session(key);
    this.options.onManualAction?.(key, "mode");
    await session.process.request(
      "session/set_mode",
      { sessionId: session.sessionId, modeId },
      QUICK_TIMEOUT_MS,
    );
    session.setCurrentMode(modeId);
    session.changed();
    return session.view(-1, session.process.images, session.process.audio);
  }

  async setModel(key: string, modelId: string): Promise<AgentSessionView> {
    const session = this.session(key);
    this.options.onManualAction?.(key, "model");
    await session.process.request(
      "session/set_model",
      { sessionId: session.sessionId, modelId },
      QUICK_TIMEOUT_MS,
    );
    if (session.models)
      session.models = { ...session.models, currentModelId: modelId };
    session.changed();
    return session.view(-1, session.process.images, session.process.audio);
  }

  async setConfigOption(
    key: string,
    configId: string,
    value: string | boolean,
  ): Promise<AgentSessionView> {
    const session = this.session(key);
    this.options.onManualAction?.(key, "config");
    const supplement = !session.configOptions.some(
      (option) => option.id === configId,
    )
      ? session.supplementConfigOptions.find((option) => option.id === configId)
      : undefined;
    if (supplement) {
      if (supplement.currentValue === value)
        return session.view(-1, session.process.images, session.process.audio);
      throw invalid(
        `${supplement.name} is fixed for this session and cannot be changed over ACP.`,
      );
    }
    const response = await session.process.request<{
      configOptions?: AcpConfigOption[];
    }>(
      "session/set_config_option",
      {
        sessionId: session.sessionId,
        configId,
        value,
        ...(typeof value === "boolean" ? { type: "boolean" } : {}),
      },
      QUICK_TIMEOUT_MS,
    );
    // The answer should carry every option; an agent that leaves them out
    // has still taken the value.
    if (response?.configOptions) session.configOptions = response.configOptions;
    else
      session.configOptions = withOptionValue(
        session.configOptions,
        (option) => option.id === configId,
        value,
      );
    const mode = session.configOptions.find(isModeOption);
    if (mode?.id === configId && typeof mode.currentValue === "string")
      session.setCurrentMode(mode.currentValue);
    session.changed();
    return session.view(-1, session.process.images, session.process.audio);
  }

  /**
   * Let Codex Deck approve every permission request of the session (or stop
   * doing so). Requests already waiting are approved at once.
   */
  setAutoApprove(key: string, on: boolean): AgentSessionView {
    const session = this.session(key);
    this.options.onManualAction?.(key, "permissions");
    session.autoApprove = on;
    if (on && !session.inPlanMode())
      for (const [requestId, pending] of [...session.permissions]) {
        const optionId = pending.allowId;
        if (!optionId) continue;
        session.permissions.delete(requestId);
        pending.resolve({ outcome: "selected", optionId });
      }
    session.changed();
    return session.view(-1, session.process.images, session.process.audio);
  }

  /** Stop showing a session here; the agent keeps it in its own store. */
  async closeSession(key: string): Promise<void> {
    const session = this.sessions.get(key);
    if (!session) return;
    this.options.onManualAction?.(key, "close");
    this.stoppedKeys.delete(key);
    this.stoppedKeys.add(key);
    while (this.stoppedKeys.size > MAX_LISTED_CWDS)
      this.stoppedKeys.delete(this.stoppedKeys.values().next().value!);
    if (session.status === "running") this.cancel(key);
    const agent = session.process;
    this.forget(session);
    if (agent.running && agent.canClose)
      await agent
        .request(
          "session/close",
          { sessionId: session.sessionId },
          QUICK_TIMEOUT_MS,
        )
        .catch(() => {});
  }

  /** Whether a session was closed on request (Stop) and not opened since. */
  wasStopped(key: string): boolean {
    return this.stoppedKeys.has(key) && !this.sessions.has(key);
  }

  /** Read the live transcript without asking the agent to reload it on every
   * poll. After a restart restore the binding, but respect an explicit Stop. */
  async assistantHistory(key: string, cwd: string) {
    const ids = parseSessionKey(key);
    if (!ids) throw invalid("Invalid agent session.");
    if (this.wasStopped(key))
      throw new PluginError(
        "conflict",
        "This agent was stopped. Open the session to resume it.",
      );
    if (!this.sessions.has(key))
      await this.openSession(ids.agentId, ids.sessionId, cwd);
    const session = this.session(key);
    if (session.status === "closed" || session.status === "error")
      throw new PluginError(
        "conflict",
        session.error || "Open the session to reconnect the agent.",
      );
    return {
      messages: this.sessionMessages(key)!,
      composer: session.composer(session.process.images, session.process.audio),
      running: session.status === "running",
      waiting: session.permissions.size > 0,
    };
  }

  /** Settings changed: agents that would start differently restart. */
  async settingsChanged(): Promise<void> {
    for (const agent of [...this.processes.values()]) {
      let launch: Launch | null = null;
      try {
        launch = await this.resolveLaunch(agent.launch.agentId);
      } catch {
        launch = null;
      }
      // A new idle time applies to the running process as it is.
      if (launch?.fingerprint === agent.launch.fingerprint) {
        agent.idleMs = launch.idleMs;
        continue;
      }
      agent.stale = true;
      if (!this.hasRunningTurn(agent))
        this.stopProcess(agent, "Its settings changed.");
    }
  }

  notification(agent: AgentProcess, method: string, params: unknown): void {
    if (method !== "session/update") return;
    const { sessionId, update } = (params ?? {}) as AcpSessionNotification;
    if (!sessionId || !update || typeof update.sessionUpdate !== "string")
      return;
    const session = this.sessions.get(
      sessionKey(agent.launch.agentId, sessionId),
    );
    if (session && session.process === agent) {
      session.applyUpdate(update);
      return;
    }
    const list = agent.buffered.get(sessionId) ?? [];
    if (list.length < MAX_BUFFERED_UPDATES) list.push(update);
    agent.buffered.set(sessionId, list);
  }

  async agentRequest(
    agent: AgentProcess,
    method: string,
    params: unknown,
  ): Promise<unknown> {
    if (method !== "session/request_permission")
      throw new AcpError(
        ACP_ERRORS.methodNotFound,
        `Codex Deck does not offer ${method}.`,
      );
    const request = (params ?? {}) as AcpRequestPermissionRequest;
    const session = this.sessions.get(
      sessionKey(agent.launch.agentId, String(request.sessionId)),
    );
    if (
      !session ||
      session.process !== agent ||
      !Array.isArray(request.options)
    )
      return { outcome: { outcome: "cancelled" } };
    const asked = request.toolCall ?? { toolCallId: "" };
    if (asked.toolCallId)
      session.applyUpdate({ sessionUpdate: "tool_call_update", ...asked });
    // Allow this time rather than from now on: an approval Codex Deck gives
    // must not become one of the agent's saved rules.
    const allowId =
      request.options.find((option) => option.kind === "allow_once")
        ?.optionId ??
      request.options.find((option) => option.kind === "allow_always")
        ?.optionId ??
      null;
    if (session.autoApprove && allowId && !session.inPlanMode())
      return { outcome: { outcome: "selected", optionId: allowId } };
    // The request may name only the call; its earlier updates carry the rest.
    const tool =
      (asked.toolCallId && session.transcript.tool(asked.toolCallId)) || asked;
    const requestId = randomUUID();
    const isEdit =
      tool.kind === "edit" || tool.kind === "delete" || tool.kind === "move";
    const raw = (
      tool.rawInput && typeof tool.rawInput === "object" ? tool.rawInput : {}
    ) as Record<string, unknown>;
    const command =
      tool.kind === "execute"
        ? typeof raw.command === "string"
          ? raw.command
          : Array.isArray(raw.command)
            ? raw.command.join(" ")
            : (tool.title ?? null)
        : null;
    const kindLabels: Record<string, string> = {
      allow_once: "Allow this time",
      allow_always: "Allow from now on",
      reject_once: "Deny this time",
      reject_always: "Deny from now on",
    };
    const approval: AgentPermissionRequest = {
      requestId,
      threadId: session.key,
      turnId: null,
      itemId: tool.toolCallId || requestId,
      kind: isEdit ? "fileChange" : "commandExecution",
      reason: tool.title ?? `${agent.launch.name} asks for permission.`,
      command,
      cwd: session.cwd,
      permissions: null,
      availableDecisions: request.options.map((option) => ({
        id: option.optionId,
        label: option.name,
        description: kindLabels[option.kind] ?? option.kind,
      })),
    };
    const outcome = await new Promise<AcpPermissionOutcome>((resolve) => {
      this.options.onActivity?.(session.key, "permission-requested");
      session.permissions.set(requestId, {
        request: approval,
        optionIds: new Set(request.options.map((option) => option.optionId)),
        allowId,
        resolve,
      });
      session.changed();
    });
    return { outcome };
  }

  processExited(agent: AgentProcess, reason: string): void {
    const id = agent.launch.agentId;
    if (this.processes.get(id) === agent) {
      this.processes.delete(id);
      this.sessionErrors.delete(id);
      // An intentional idle stop clears the connection before onExit runs.
      this.startErrors.set(id, reason || "Agent stopped unexpectedly");
    }
    agent.buffered.clear();
    for (const session of [...this.sessions.values()]) {
      if (session.process !== agent) continue;
      session.cancelPermissions();
      const running = session.status === "running";
      if (running) session.transcript.endTurn(null);
      session.status = "closed";
      if (running) {
        session.outcome = "failed";
        this.turnEnded(session);
      }
      session.error = `${agent.launch.name} stopped. ${reason}`.trim();
      session.outstanding = 0;
      session.steering = [];
      session.changed(true);
    }
    this.emitRunStatus(id);
    if (!this.disposed)
      this.log("warn", `${agent.launch.name} stopped: ${reason}`);
  }

  private hasRunningTurn(agent: AgentProcess): boolean {
    for (const session of this.sessions.values())
      if (session.process === agent && session.status === "running")
        return true;
    return false;
  }

  private forget(session: LiveSession): void {
    session.cancelPermissions();
    if (this.sessions.get(session.key) === session)
      this.sessions.delete(session.key);
    session.status = "closed";
    session.changed(true);
  }

  private stopProcess(agent: AgentProcess, reason: string): void {
    const id = agent.launch.agentId;
    if (this.processes.get(id) === agent) {
      this.processes.delete(id);
      this.sessionErrors.delete(id);
    }
    for (const session of [...this.sessions.values()])
      if (session.process === agent) {
        session.error = reason;
        this.forget(session);
      }
    agent.stop();
    this.emitRunStatus(id);
  }

  private async reapIdle(): Promise<void> {
    if (this.reaping || this.processes.size === 0) return;
    this.reaping = true;
    try {
      // Another Codex Deck process may have changed a home's idle time, so
      // it is read again; a process keeps the one it had if reading fails.
      const settings = await Promise.resolve()
        .then(() => this.options.settings())
        .catch(() => null);
      if (this.disposed) return;
      if (settings)
        for (const spec of agentLaunchSpecs(settings)) {
          const agent = this.processes.get(spec.id);
          if (agent) agent.idleMs = this.idleLimit(spec.idleMinutes);
        }
      const now = Date.now();
      for (const agent of [...this.processes.values()]) {
        if (agent.idleMs === null || agent.busy || this.hasRunningTurn(agent))
          continue;
        let lastUsed = agent.lastUsed;
        for (const session of this.sessions.values())
          if (session.process === agent)
            lastUsed = Math.max(lastUsed, session.lastUsed);
        if (now - lastUsed < agent.idleMs) continue;
        const reason = `It was idle for ${idleText(agent.idleMs)}.`;
        this.log("info", `${agent.launch.name} stopped: ${reason}`);
        this.stopProcess(agent, reason);
      }
    } finally {
      this.reaping = false;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.extensions.clear();
    clearInterval(this.reaper);
    for (const agent of [...this.processes.values()])
      this.stopProcess(agent, "Codex Deck stopped it.");
    this.processes.clear();
  }
}
