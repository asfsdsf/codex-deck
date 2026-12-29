/**
 * Agent additions: what other plugins add to the agent homes of the Agents
 * built-in for the agent types they know.
 *
 * ACP leaves gaps some agents never fill: DeepSeek harness, for one,
 * continues a session (`session/resume`) without sending its earlier
 * messages. A plugin that knows such an agent's own files registers an
 * addition with the `codex-deck.agents` service's server-only `extend`, and
 * the runtime asks it where ACP has nothing to give. Additions are plain
 * objects with functions; the service passes them through unchanged, so a
 * package plugin registers one exactly as a built-in does.
 */
import type {
  AcpConfigOption,
  AcpSessionUpdate,
  AcpStopReason,
} from "./acp-types";

/** One step of a session's history, in the order it happened. */
export type AgentHistoryEntry =
  | {
      /** An update as `session/load` would replay it. */
      update: AcpSessionUpdate;
      /** When it happened (ISO text or epoch ms); missing: when it is shown. */
      at?: string | number | null;
    }
  | {
      /**
       * A turn ended here. `cancelled` leaves Codex's "The turn was
       * stopped." card and marks its unfinished tool calls failed; the other
       * unusual stops leave their notice.
       */
      turnEnd: AcpStopReason;
      at?: string | number | null;
    }
  | {
      /** A red card, as a failed turn leaves one ("Error", the reason). */
      notice: { title: string; text: string };
      at?: string | number | null;
    };

/** A session's earlier messages, as an addition read them. */
export interface AgentHistoryReplay {
  entries: AgentHistoryEntry[];
  /** Shown above the conversation, for example that some of it is missing. */
  note?: string | null;
}

/** The session an addition is asked about when it is created or opened. */
export interface AgentSessionRequest {
  /** The agent home's id (`agent:<id>` in the home picker). */
  agentId: string;
  /** Its type: a catalog id such as `dsh`, or `custom`. */
  agentType: string;
  sessionId: string;
  /** The session's project folder. */
  cwd: string;
  /**
   * The folder the agent keeps its data in, absolute: the home's directory,
   * else the home variable as the agent starts with it, else the type's
   * default home. Null for a type without one.
   */
  homePath: string | null;
  /** The home variable (`DSH_HOME`, ...), or null. */
  homeEnv: string | null;
}

/**
 * Session details an addition supplies when the agent omits them from
 * `session/new` / `session/resume` (for example, DeepSeek harness's session
 * permission preset).
 */
export interface AgentSessionSupplement {
  /**
   * Extra config options shown alongside the agent's own options. Any option
   * whose id the agent already sends (or a `permissions` option when the agent
   * already sends permissions or modes) is ignored so the agent's own state
   * wins. These options are display-only and are not forwarded to ACP's
   * `session/set_config_option`.
   */
  configOptions?: AcpConfigOption[] | null;
  /** Initial client-side auto-approval state for this session. */
  autoApprove?: boolean | null;
}

/** The session an addition is asked about, and where its agent keeps it. */
export interface AgentHistoryRequest extends AgentSessionRequest {}

/** A page of an agent's session list, and where the agent keeps its data. */
export interface AgentSessionsRequest {
  /** The agent home's id (`agent:<id>` in the home picker). */
  agentId: string;
  /** Its type: a catalog id such as `dsh`, or `custom`. */
  agentType: string;
  /** As in {@link AgentHistoryRequest}: the agent's data folder, or null. */
  homePath: string | null;
  /** The home variable (`DSH_HOME`, ...), or null. */
  homeEnv: string | null;
  /** The page's sessions as the agent listed them (`session/list`). */
  sessions: {
    sessionId: string;
    cwd: string;
    title: string | null;
    updatedAt: string | null;
  }[];
}

/**
 * What an addition knows of a listed session. A field left out (or null)
 * adds nothing; what the agent itself sent wins.
 */
export interface AgentSessionDetails {
  title?: string | null;
  /** Its last activity: ISO text or epoch ms. */
  updatedAt?: string | number | null;
}

/** One of an agent's select options, as the agent sent it (groups kept). */
export type AgentSelectOption = Extract<AcpConfigOption, { type: "select" }>;

/**
 * What a choice is called instead of the agent's name for it. A field left
 * out keeps the agent's; a null description removes it.
 */
export interface AgentChoiceLabel {
  name?: string;
  description?: string | null;
}

/** The session whose choices an addition names. */
export interface AgentChoiceContext {
  agentId: string;
  agentType: string;
  sessionId: string;
  cwd: string;
}

/**
 * What a plugin adds for some agent types. Every hook is optional; the
 * runtime uses the first addition (in registration order) that has the hook
 * and answers.
 */
export interface AgentExtension {
  /** Shown in messages and logs, as the plugin is named. */
  name: string;
  /** The agent types it serves: catalog ids such as `dsh`, or `custom`. */
  agentTypes: readonly string[];
  /**
   * The earlier messages of a session the agent reopens without sending
   * them (it offers `session/resume` and no `session/load`). Asked once the
   * agent has resumed the session (so its files are current), before the
   * session is shown; they come first in the conversation. Null when it has
   * nothing for this session; a failure or a timeout is reported in the
   * conversation's note and the session opens without them.
   */
  loadHistory?(
    request: AgentHistoryRequest,
    options: { signal: AbortSignal },
  ): Promise<AgentHistoryReplay | null> | AgentHistoryReplay | null;
  /**
   * Titles and times for the sessions of a list page the agent leaves
   * without them (DeepSeek harness lists only ids and folders), by session
   * id. Asked for each page `session/list` answers, before the page is
   * shown, so it must be quick: read what the agent already keeps, never
   * open sessions. A run longer than a few seconds, or a throw, is logged
   * and the page is shown as the agent sent it. Null leaves the page to the
   * next addition.
   */
  describeSessions?(
    request: AgentSessionsRequest,
    options: { signal: AbortSignal },
  ):
    | Promise<Record<string, AgentSessionDetails> | null>
    | Record<string, AgentSessionDetails>
    | null;
  /**
   * Session details the agent leaves out of `session/new` and `session/resume`
   * (such as DeepSeek harness's effective permission preset). Asked once the
   * session is created or resumed and before it is shown; a run longer than a
   * few seconds, or a throw, is logged and ignored. Null leaves the session to
   * the next addition.
   */
  describeSession?(
    request: AgentSessionRequest,
    options: { signal: AbortSignal },
  ):
    | Promise<AgentSessionSupplement | null | undefined>
    | AgentSessionSupplement
    | null
    | undefined;
  /**
   * Names for the choices of one of a session's select options (model,
   * mode, reasoning effort, ...), keyed by choice value, for agents whose
   * own names do not tell them apart (Codex Deck lists choices without the
   * agent's groups). Asked, at once (no promise), each time the agent sends
   * the option, with a copy of it; values the answer does not list keep the
   * agent's names, and the values sent back to the agent never change. Null,
   * or a throw (logged), leaves the option to the next addition.
   */
  labelChoices?(
    option: AgentSelectOption,
    context: AgentChoiceContext,
  ): Record<string, AgentChoiceLabel> | null | undefined;
}

/** How a registration ends: by the function `extend` returns, or a signal. */
export interface AgentExtendOptions {
  /** The plugin's `ctx.signal`: the addition goes when the plugin stops. */
  signal?: AbortSignal;
}

/** The checked form of an addition, with who registered it. */
export interface RegisteredExtension {
  extension: AgentExtension;
  /** The plugin that registered it, when known. */
  pluginId: string | null;
}

/** Throws a readable error for an addition the runtime cannot use. */
export function checkExtension(value: unknown): AgentExtension {
  const extension = value as Partial<AgentExtension> | null;
  if (!extension || typeof extension !== "object")
    throw new TypeError("An agent addition must be an object.");
  if (typeof extension.name !== "string" || !extension.name.trim())
    throw new TypeError("An agent addition needs a name.");
  if (
    !Array.isArray(extension.agentTypes) ||
    extension.agentTypes.length === 0 ||
    extension.agentTypes.some((type) => typeof type !== "string" || !type)
  )
    throw new TypeError(
      `${extension.name}: agentTypes must list at least one agent type.`,
    );
  if (
    extension.loadHistory !== undefined &&
    typeof extension.loadHistory !== "function"
  )
    throw new TypeError(`${extension.name}: loadHistory must be a function.`);
  if (
    extension.describeSessions !== undefined &&
    typeof extension.describeSessions !== "function"
  )
    throw new TypeError(
      `${extension.name}: describeSessions must be a function.`,
    );
  if (
    extension.describeSession !== undefined &&
    typeof extension.describeSession !== "function"
  )
    throw new TypeError(
      `${extension.name}: describeSession must be a function.`,
    );
  if (
    extension.labelChoices !== undefined &&
    typeof extension.labelChoices !== "function"
  )
    throw new TypeError(`${extension.name}: labelChoices must be a function.`);
  return extension as AgentExtension;
}

/** The registered additions, in the order they came. */
export class AgentExtensionRegistry {
  private readonly items: RegisteredExtension[] = [];
  private changes = 0;

  /** Goes up each time an addition comes or goes, for what was worked out. */
  get version(): number {
    return this.changes;
  }

  /** Add one; the returned function (or the signal) removes it again. */
  add(
    value: unknown,
    pluginId: string | null,
    options: AgentExtendOptions = {},
  ): () => void {
    const extension = checkExtension(value);
    const item: RegisteredExtension = { extension, pluginId };
    let removed = false;
    const remove = () => {
      if (removed) return;
      removed = true;
      const index = this.items.indexOf(item);
      if (index >= 0) {
        this.items.splice(index, 1);
        this.changes += 1;
      }
      options.signal?.removeEventListener("abort", remove);
    };
    if (options.signal?.aborted) return () => {};
    this.items.push(item);
    this.changes += 1;
    options.signal?.addEventListener("abort", remove, { once: true });
    return remove;
  }

  /** The additions serving an agent type. */
  forType(type: string): RegisteredExtension[] {
    return this.items.filter((item) =>
      item.extension.agentTypes.includes(type),
    );
  }

  /** Every addition, for the state the settings read. */
  all(): readonly RegisteredExtension[] {
    return this.items;
  }

  clear(): void {
    this.items.length = 0;
    this.changes += 1;
  }
}
