import { PluginError } from "../../api/plugins/errors";
import { parseSessionCheckout } from "../../api/codex-worktree-git";
import { CodexWorkspaceError } from "../../api/codex-working-directory";
import type { CoreAgentSessions } from "../../api/plugins/core/types";
import type {
  Json,
  PluginContext,
  PluginDefinition,
} from "../../api/plugins/types";
import { join } from "node:path";
import type { AgentExtension, AgentExtendOptions } from "./extensions";
import { AgentHomeStore } from "./home-store";
import { AgentsRuntime } from "./runtime";
import type { MainProxySource } from "../server";
import type {
  CodexHomeDescriptor,
  CodexWorktreeList,
  SessionCheckout,
} from "../../api/storage";
import {
  AGENTS_PLUGIN_ID,
  AGENT_SESSION_CHANGED_EVENT,
  AGENT_SESSIONS_CHANGED_EVENT,
  AGENT_SETTINGS_CHANGED_EVENT,
  AGENT_STATUS_CHANGED_EVENT,
  agentOriginId,
  parseAgentsSettings,
  parseSessionKey,
  type AgentConnectionInfo,
  type AgentConfigHome,
  type AgentDescriptor,
  type AgentHistoryResult,
  type AgentRunStatus,
  type AgentSessionList,
  type AgentSessionView,
  type AgentSessionResult,
  type AgentSignInNeeded,
  type AgentWatchResult,
  type AgentSessionsWatch,
  type AgentWorktreeStartResponse,
  type AgentsSettings,
  type AgentsState,
} from "./types";

const SETTINGS_KEY = "settings";
/** Methods the browser may call. */
const EXPOSED = [
  "state",
  "saveSettings",
  "connect",
  "status",
  "authenticate",
  "listSessions",
  "newSession",
  "openSession",
  "listWorktrees",
  "startWorktree",
  "removeWorktree",
  "watch",
  "history",
  "watchSessions",
  "prompt",
  "steer",
  "cancel",
  "respondPermission",
  "setMode",
  "setModel",
  "setConfigOption",
  "setAutoApprove",
  "closeSession",
  "stopIdleSessions",
  "cancelQueued",
  "editQueued",
  "moveQueued",
  "sendQueuedNow",
] as const;

type Params = Record<string, unknown> | null | undefined;

function text(params: Params, name: string, required = true): string {
  const value = params?.[name];
  if (typeof value === "string" && value.trim()) return value.trim();
  if (!required && (value === undefined || value === null || value === ""))
    return "";
  throw new PluginError("invalid-input", `${name} is required.`);
}

function key(params: Params): string {
  const value = text(params, "key");
  if (!parseSessionKey(value))
    throw new PluginError(
      "invalid-input",
      "That is not a session of an agent.",
    );
  return value;
}

function number(params: Params, name: string, fallback: number): number {
  const value = params?.[name];
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function images(params: Params): { data: string; mimeType: string }[] {
  const value = params?.images;
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value))
    throw new PluginError("invalid-input", "images must be a list.");
  return value.map((image) => {
    const item = image as { data?: unknown; mimeType?: unknown };
    if (typeof item?.data !== "string" || typeof item.mimeType !== "string")
      throw new PluginError(
        "invalid-input",
        "Each image needs data and a type.",
      );
    return { data: item.data, mimeType: item.mimeType };
  });
}

function audioClips(params: Params): { data: string; mimeType: string }[] {
  const value = params?.audio;
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value))
    throw new PluginError("invalid-input", "audio must be a list.");
  return value.map((clip) => {
    const item = clip as { data?: unknown; mimeType?: unknown };
    if (typeof item?.data !== "string" || typeof item.mimeType !== "string")
      throw new PluginError(
        "invalid-input",
        "Each audio item needs data and a type.",
      );
    return { data: item.data, mimeType: item.mimeType };
  });
}

/**
 * The agent homes, one folder each under `agentsDir` (the main home's
 * `codex-deck/agents`); the list moves there from the plugin's storage
 * entry, where it was kept before, on the first start.
 */
async function homeStore(
  ctx: PluginContext,
  agentsDir: string | undefined,
): Promise<AgentHomeStore> {
  const store = new AgentHomeStore(
    agentsDir ?? join(ctx.dataDir, "agents"),
    (message) => ctx.logger.warn(message),
  );
  await store.migrate(
    async () => (await ctx.storage.get<unknown>(SETTINGS_KEY))?.value,
    async () => {
      await ctx.storage.delete(SETTINGS_KEY);
    },
  );
  return store;
}

/**
 * The Agents built-in: other coding agents over ACP, next to Codex.
 * Settings are global (one list of agents and homes for every Codex home);
 * browsers drive the agents of the main home's process, so a session keeps
 * running whichever Codex home a page shows.
 */
export function agentsServer(
  options: {
    version?: string;
    agentsDir?: string;
    mainProxy?: MainProxySource;
    onManualAction?: (key: string, kind: string) => void;
  } = {},
): PluginDefinition {
  return {
    provides: [AGENTS_PLUGIN_ID],
    async apply(ctx) {
      const store = await homeStore(ctx, options.agentsDir);
      const readSettings = () => store.read();
      const runtime = new AgentsRuntime({
        settings: readSettings,
        worktreeRoot: (agentId) => join(store.homeDir(agentId), "worktrees"),
        mainProxy: () => options.mainProxy?.read(),
        clientVersion: options.version,
        onManualAction: options.onManualAction,
        onActivity: (threadId, kind) =>
          ctx.emit(`${AGENTS_PLUGIN_ID}/${kind}`, { threadId }, { threadId }),
        log: (level, message) => ctx.logger[level](message),
        // Remember the sign-in method that worked; it applies on every start.
        onAuthenticated: async (agentId, methodId) => {
          await store.update((settings) => ({
            homes: settings.homes.map((home) =>
              home.id === agentId ? { ...home, authMethod: methodId } : home,
            ),
          }));
        },
        // The core bridges it to `bridge/turn-ended` for plugins.
        onTurnEnded: (event) =>
          ctx.emit(`${AGENTS_PLUGIN_ID}/turn-ended`, event as unknown as Json, {
            threadId: event.key,
          }),
        // Push lightweight change notifications to local browsers over the
        // shared SSE stream so they do not hold HTTP/1.1 long-poll slots.
        onSessionChanged: (event) =>
          ctx.emit(AGENT_SESSION_CHANGED_EVENT, event as unknown as Json, {
            client: true,
            threadId: event.key,
          }),
        onSessionsChanged: (event) =>
          ctx.emit(AGENT_SESSIONS_CHANGED_EVENT, event as unknown as Json, {
            client: true,
          }),
        onRunStatusChanged: (status) =>
          ctx.emit(AGENT_STATUS_CHANGED_EVENT, status as unknown as Json, {
            client: true,
          }),
      });
      // A sign-in is an expected state: answered as data so every transport
      // keeps it apart from failures.
      const signIn = async <T>(
        run: () => Promise<T>,
      ): Promise<T | AgentSignInNeeded> => {
        try {
          return await run();
        } catch (error) {
          if (error instanceof PluginError && error.code === "not-permitted")
            return { needsSignIn: true, error: error.message };
          throw error;
        }
      };
      // Agent homes on Main settings' proxy restart with a saved change
      // once no turn runs (a hand edit applies at the next start).
      const stopProxyWatch = options.mainProxy?.subscribe(() => {
        void runtime
          .settingsChanged()
          .catch((error: unknown) =>
            ctx.logger.warn(
              `Applying the proxy to agents failed: ${error instanceof Error ? error.message : String(error)}`,
            ),
          );
      });
      // The agent processes stop with the plugin.
      ctx.signal.addEventListener(
        "abort",
        () => {
          stopProxyWatch?.();
          runtime.dispose();
        },
        { once: true },
      );

      const state = async (): Promise<AgentsState> => ({
        settings: await readSettings(),
        agents: await runtime.describeAgents(),
      });

      const service = {
        homeActivity: (includeOpen = false) =>
          runtime.homeActivity(includeOpen),
        stopIdleSessions: (params: Params) =>
          runtime.stopIdleSessions(text(params, "agentId")),
        // Server-only: Codex Deck lists the agent homes the user added next
        // to Codex homes and chat providers (none until one is added).
        async origins(): Promise<CodexHomeDescriptor[]> {
          return (await runtime.describeAgents()).map((agent) => ({
            id: agentOriginId(agent.id),
            kind: "agent",
            agentId: agent.id,
            label: agent.label,
            isMain: false,
            available: agent.available,
            unavailableReason: agent.unavailableReason,
          }));
        },
        async homes(): Promise<AgentDescriptor[]> {
          return runtime.describeAgents();
        },
        // Server-only. Serialize native config edits with moves and removals,
        // including those from another Deck process using the same main home.
        withConfigHome<T>(
          agentId: string,
          work: (read: () => Promise<AgentConfigHome>) => Promise<T>,
        ): Promise<T> {
          return store.lock(() => work(() => runtime.configHome(agentId)));
        },
        async sessionCwd(key: string): Promise<string | undefined> {
          return typeof key === "string" ? runtime.sessionCwd(key) : undefined;
        },
        async sessionMessages(key: string) {
          return typeof key === "string"
            ? runtime.sessionMessages(key)
            : undefined;
        },
        async sessionMedia(key: string, sequence: number, hash: string) {
          return typeof key === "string"
            ? runtime.sessionMedia(key, sequence, hash)
            : undefined;
        },
        async knownSessions(agentId: string) {
          return typeof agentId === "string"
            ? runtime.knownSessions(agentId)
            : [];
        },
        async sessionState(key: string) {
          return typeof key === "string"
            ? runtime.sessionState(key)
            : undefined;
        },
        // Server-only operations for the core's bound agent sessions.
        assistantHistory: (key: string, cwd: string) =>
          runtime.assistantHistory(key, cwd),
        async promptAssistant(
          key: string,
          text: string,
          preset?: string,
          images?: { mimeType: string; data: string }[],
        ) {
          await runtime.prompt(key, { text, preset, images, idleOnly: true });
        },
        state,
        async saveSettings(params: Params): Promise<AgentsState> {
          let settings: AgentsSettings;
          try {
            settings = parseAgentsSettings(params?.settings);
          } catch (error) {
            throw new PluginError(
              "invalid-input",
              error instanceof Error ? error.message : String(error),
            );
          }
          await store.write(settings);
          await runtime.settingsChanged();
          // Invalidate previews in all open tabs without publishing paths or env.
          ctx.emit(AGENT_SETTINGS_CHANGED_EVENT, {}, { client: true });
          return state();
        },
        connect(params: Params): Promise<AgentConnectionInfo> {
          return runtime.connect(text(params, "agentId"));
        },
        // Read-only: asking never starts the agent (`connect` does).
        async status(params: Params): Promise<AgentRunStatus> {
          return runtime.runStatus(text(params, "agentId"));
        },
        authenticate(params: Params): Promise<AgentConnectionInfo> {
          return runtime.authenticate(
            text(params, "agentId"),
            text(params, "methodId"),
          );
        },
        async listSessions(params: Params): Promise<AgentSessionList> {
          try {
            return await runtime.listSessions(text(params, "agentId"), {
              cwd: text(params, "cwd", false) || null,
              cursor: text(params, "cursor", false) || null,
            });
          } catch (error) {
            // A sign-in is an expected state, answered as data so every
            // transport keeps it apart from failures.
            if (error instanceof PluginError && error.code === "not-permitted")
              return {
                supported: false,
                sessions: [],
                nextCursor: null,
                needsSignIn: true,
                error: error.message,
              };
            throw error;
          }
        },
        newSession(params: Params): Promise<AgentSessionResult> {
          let checkout: SessionCheckout | undefined;
          if (params?.checkout !== undefined) {
            try {
              checkout = parseSessionCheckout(params.checkout);
            } catch (error) {
              if (error instanceof CodexWorkspaceError)
                throw new PluginError("invalid-input", error.message);
              throw error;
            }
          }
          return signIn(() =>
            runtime.newSession(
              text(params, "agentId"),
              text(params, "cwd"),
              checkout,
            ),
          );
        },
        openSession(params: Params): Promise<AgentSessionResult> {
          return signIn(() =>
            runtime.openSession(
              text(params, "agentId"),
              text(params, "sessionId"),
              text(params, "cwd"),
            ),
          );
        },
        listWorktrees(params: Params): Promise<CodexWorktreeList> {
          return runtime.listWorktrees(
            text(params, "agentId"),
            text(params, "sessionId", false) || null,
            text(params, "cwd", false) || null,
          );
        },
        startWorktree(params: Params): Promise<AgentWorktreeStartResponse> {
          return signIn(() =>
            runtime.startWorktree(
              text(params, "agentId"),
              text(params, "sessionId"),
              text(params, "currentCwd", false) || null,
            ),
          );
        },
        removeWorktree(params: Params): Promise<{ message: string }> {
          return runtime.removeWorktree(
            text(params, "agentId"),
            text(params, "sessionId", false) || null,
            text(params, "root"),
            text(params, "currentCwd", false) || null,
          );
        },
        async watch(
          params: Params,
          call?: { signal?: AbortSignal },
        ): Promise<AgentWatchResult> {
          try {
            return await runtime.watch(
              key(params),
              {
                epoch: text(params, "epoch", false) || null,
                revision: number(params, "revision", -1),
                version: number(params, "version", -1),
                waitMs: number(params, "waitMs", 0),
              },
              call?.signal,
            );
          } catch (error) {
            if (error instanceof PluginError && error.code === "not-found")
              // Stopped on request: the page leaves it closed.
              return runtime.wasStopped(key(params))
                ? { missing: true, stopped: true }
                : { missing: true };
            throw error;
          }
        },
        /** Earlier messages of an open session, before `before`. */
        history(params: Params): AgentHistoryResult {
          try {
            return runtime.history(key(params), number(params, "before", 0));
          } catch (error) {
            if (error instanceof PluginError && error.code === "not-found")
              return { missing: true };
            throw error;
          }
        },
        /** The agent home's open sessions once they change (long poll). */
        watchSessions(
          params: Params,
          call?: { signal?: AbortSignal },
        ): Promise<AgentSessionsWatch> {
          return runtime.watchSessions(
            text(params, "agentId"),
            {
              revision: number(params, "revision", -1),
              waitMs: number(params, "waitMs", 0),
            },
            call?.signal,
          );
        },
        async prompt(
          params: Params,
        ): Promise<{ ok: true; queued: string | null }> {
          const value = params?.text;
          const result = await runtime.prompt(key(params), {
            text: typeof value === "string" ? value : "",
            images: images(params),
            audio: audioClips(params),
            ...(params?.idleOnly === true ? { idleOnly: true } : {}),
          });
          return { ok: true, ...result };
        },
        /** Send into the running turn (Codex's Steer); idle, a plain send. */
        async steer(params: Params): Promise<{
          ok: true;
          queued: string | null;
          steered: string | null;
        }> {
          const value = params?.text;
          const result = await runtime.steer(key(params), {
            text: typeof value === "string" ? value : "",
            images: images(params),
            audio: audioClips(params),
          });
          return { ok: true, ...result };
        },
        cancelQueued(params: Params): { ok: true } {
          runtime.cancelQueued(key(params), text(params, "id"));
          return { ok: true };
        },
        editQueued(params: Params): { ok: true } {
          const value = params?.text;
          runtime.editQueued(
            key(params),
            text(params, "id"),
            typeof value === "string" ? value : "",
          );
          return { ok: true };
        },
        moveQueued(params: Params): { ok: true } {
          const direction = params?.direction === "down" ? "down" : "up";
          runtime.moveQueued(key(params), text(params, "id"), direction);
          return { ok: true };
        },
        sendQueuedNow(params: Params): { ok: true } {
          runtime.sendQueuedNow(key(params), text(params, "id"));
          return { ok: true };
        },
        cancel(params: Params): { ok: true } {
          runtime.cancel(key(params));
          return { ok: true };
        },
        respondPermission(params: Params): { ok: true } {
          runtime.respondPermission(
            key(params),
            text(params, "requestId"),
            text(params, "optionId"),
          );
          return { ok: true };
        },
        setMode(params: Params): Promise<AgentSessionView> {
          return runtime.setMode(key(params), text(params, "modeId"));
        },
        setModel(params: Params): Promise<AgentSessionView> {
          return runtime.setModel(key(params), text(params, "modelId"));
        },
        setConfigOption(params: Params): Promise<AgentSessionView> {
          const value = params?.value;
          if (typeof value !== "string" && typeof value !== "boolean")
            throw new PluginError(
              "invalid-input",
              "value must be text or true/false.",
            );
          return runtime.setConfigOption(
            key(params),
            text(params, "configId"),
            value,
          );
        },
        setAutoApprove(params: Params): AgentSessionView {
          return runtime.setAutoApprove(key(params), params?.on === true);
        },
        async closeSession(params: Params): Promise<{ ok: true }> {
          await runtime.closeSession(key(params));
          return { ok: true };
        },
      };
      // Only the host supplies these to the guarded sessions service.
      const pluginSessions: CoreAgentSessions = {
        readPluginSession: (key) => runtime.readPluginSession(key),
        submitPluginMessage: (key, text, expectedTurnId) =>
          runtime.submitPluginMessage(key, text, expectedTurnId),
      };
      // Bound to each caller, so an addition is known by its plugin.
      ctx.provide(
        AGENTS_PLUGIN_ID,
        (caller) => ({
          ...service,
          ...(caller.pluginId === "codex-deck.host" ? pluginSessions : {}),
          /**
           * Server-only: register what a plugin adds for some agent types
           * (`AgentExtension`); the returned function or `options.signal`
           * (the plugin's `ctx.signal`) removes it.
           */
          extend(extension: AgentExtension, options?: AgentExtendOptions) {
            return runtime.extend(
              extension,
              caller.pluginId,
              options && typeof options === "object" ? options : {},
            );
          },
        }),
        { expose: EXPOSED },
      );
    },
  };
}
