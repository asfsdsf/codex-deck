/**
 * `codex-deck.core`: the required built-in that provides the core services
 * `sessions`, `bridge`, `ai`, `codexSessions`, `chat`, `codex` and `systemPrompt`
 * (see ./types for the API).
 */
import { PluginError } from "../errors";
import type { PluginHost } from "../host";
import type { PluginDefinition, ServiceObject } from "../types";
import { CoreAi } from "./ai";
import { CoreBridge } from "./bridge";
import { createChatService, createCodexFacade } from "./chat";
import { CodexSessions } from "./codex-sessions";
import { CoreSessions } from "./sessions";
import { SystemPromptSource } from "./system-prompt";
import type { CoreCodexHome, CoreDeps } from "./types";

export type * from "./types";

export const CORE_PLUGIN_ID = "codex-deck.core";
export const CORE_SERVICES = [
  "sessions",
  "bridge",
  "ai",
  "codexSessions",
  "sessionApi",
  "chat",
  "codex",
  "systemPrompt",
] as const;

/** Methods browsers may call (everything else is plugin-only). */
export const CORE_EXPOSED = {
  sessions: ["state", "turns", "lastTurnEnd", "items", "tree"],
  bridge: ["homes", "list", "state", "turns", "messages"],
  ai: ["homes", "destination", "get", "send", "syncContext", "unbind"],
  codexSessions: ["homes"],
  chat: ["providers"],
  systemPrompt: ["base"],
} as const;

/** Typed service objects are plain objects; the registry wants the open shape. */
const asService = (value: object) => value as ServiceObject;

export function createCorePlugin<H extends CoreCodexHome>(
  deps: CoreDeps<H>,
): PluginDefinition {
  const core: CoreDeps = deps;
  return {
    provides: CORE_SERVICES,
    async apply(ctx) {
      const sessions = new CoreSessions(ctx, core);
      sessions.listen();
      const bridge = new CoreBridge(ctx, core, sessions);
      await bridge.listen();
      const codexSessions = new CodexSessions(ctx, core);
      await ctx.effect(() => () => codexSessions.stop());
      const ai = new CoreAi(ctx, core, codexSessions);
      ctx.provide("ai", (caller) => asService(ai.forCaller(caller)), {
        expose: CORE_EXPOSED.ai,
      });
      ctx.provide(
        "sessions",
        (caller) => asService(sessions.forCaller(caller)),
        {
          expose: CORE_EXPOSED.sessions,
        },
      );
      ctx.provide("bridge", (caller) => asService(bridge.forCaller(caller)), {
        expose: CORE_EXPOSED.bridge,
      });
      ctx.provide(
        "codexSessions",
        (caller) => asService(codexSessions.forCaller(caller)),
        { expose: CORE_EXPOSED.codexSessions },
      );
      ctx.provide(
        "sessionApi",
        asService(
          core.sessionApi ?? {
            origin: () => null,
            request: async () => {
              throw new PluginError(
                "service-unavailable",
                "Session API is unavailable on this host.",
              );
            },
          },
        ),
      );
      ctx.provide("chat", asService(createChatService(ctx, core)), {
        expose: CORE_EXPOSED.chat,
      });
      ctx.provide("codex", asService(createCodexFacade(core)));
      ctx.provide(
        "systemPrompt",
        asService(new SystemPromptSource(ctx, core).service()),
        { expose: CORE_EXPOSED.systemPrompt },
      );
      await codexSessions.start();
    },
  };
}

type HostView = Pick<PluginHost, "bus" | "ui" | "isRunner">;

/**
 * The host-backed part of `CoreDeps`. The host is resolved on every call, so
 * the core can be listed in the host's own built-ins:
 *
 *   let host: PluginHost | null = null;
 *   host = new PluginHost({ builtins: [coreBuiltin({ ...hostDeps(() => host), ... })] });
 */
export function hostDeps(
  host: () => HostView | null | undefined,
): Pick<CoreDeps, "isRunner" | "isToggleOn" | "veto" | "publish"> {
  const current = () => {
    const value = host();
    if (!value)
      throw new PluginError(
        "service-unavailable",
        "The plugin host is not running.",
      );
    return value;
  };
  return {
    isRunner: () => host()?.isRunner ?? false,
    isToggleOn: (pluginId, threadId) => current().ui.isOn(pluginId, threadId),
    veto: (name, payload) => current().bus.veto(name, payload),
    publish: (name, payload, options) => {
      current().bus.publish(name, payload, {
        to: options.to ?? null,
        threadId: options.threadId ?? null,
        client: options.client === true,
      });
    },
  };
}
