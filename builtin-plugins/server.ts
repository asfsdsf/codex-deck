import type { Hono } from "hono";
import type { CodexDeckProxyConfig } from "../api/config";
import type { PluginContext, PluginDefinition } from "../api/plugins/types";
import type { CodexFacadeService } from "../api/plugins/core/types";
import { notificationsServer } from "./notifications/server";
import { deepSearchServer } from "./deep-search/server";
import { agentsServer } from "./agents/server";
import agentConfigServer from "./agent-config/src/server.mjs";
import type { AgentDescriptor } from "./agents/types";
import { browserUseServer } from "./browser-use/server";
import { computerUseServer } from "./computer-use/server";
import { registerFeatureRoutes as daybreak } from "./daybreak/server";
import { registerFeatureRoutes as diagnostics } from "./diagnostics/server";
import { dshAdditionServer } from "./dsh-addition/server";
import { registerFeatureRoutes as warnings } from "./warnings/server";
import { registerFeatureRoutes as experimental } from "./experimental/server";
import { filesServer } from "./files/server";
import { gitServer } from "./git/server";
import { hooksServer } from "./hooks/server";
import { registerMemoryInsightRoutes } from "./memory/server";
import { registerFeatureRoutes as recap } from "./recap/server";
import type {
  BuiltinCodexRouteOptions,
  PaneServerDeps,
} from "./server-context";
import {
  sessionProcessServer,
  type SessionProcessDeps,
} from "./session-process/server";
import { spritecubbyServer } from "./spritecubby/server";
import type { BridgeHome, CodexDriveDeps } from "./spritecubby/bridge";
import { terminalServer } from "./terminal/server";
import { registerTranslationRoutes } from "./translation/server";
import type { ProviderTranslator } from "./translation/translation";
import type { TranslationSettings } from "../api/translation-settings";
import { turnChangesServer } from "./turn-changes/server";
import { registerFeatureRoutes as usage } from "./usage/server";
import { workflowServer } from "./workflow/server";
import { workflowNotificationsServer } from "./workflow-notifications/server";

export interface BuiltinServerOptions {
  /** This Codex Deck's version, sent to agents that ask who their client is. */
  appVersion?: string;
  /** `<main home>/codex-deck/agents`: one folder per agent home. */
  agentsDir?: string;
  agentManualAction?: (key: string, kind: string) => void;
  /** Main settings' proxy, for agent homes left on it. */
  mainProxy?: MainProxySource;
  /** Subscribe the server to app-server events before a route reads live state. */
  subscribe?: () => void;
  getTranslationCommand?: () => string | undefined;
  /** The translation backend and its settings, read on every translation. */
  getTranslationSettings?: () => TranslationSettings;
  /** Sends a translation to a Codex Deck chat provider. */
  translateWithProvider?: ProviderTranslator;
  /** This Codex Deck's local address (for the browser extension's side panel). */
  deckUrl?: () => string | null;
  /** Backends of the pane built-ins; without them those built-ins are client-only. */
  panes?: PaneServerDeps;
  /** Codex Deck's own Codex sessions, which SpriteCubby's office drives through its bridge. */
  codexDrive?: CodexDriveDeps;
  /** The interface this Codex Deck listens on. */
  bindHost?: () => string;
  /** This Codex Deck's available Codex homes, which office agents may run in. */
  codexHomes?: () => BridgeHome[];
  /** The Agents built-in's agent homes, which may keep office agents' sessions. */
  agentHomes?: () => Promise<AgentDescriptor[]>;
  /** The sessions this home's Codex app-server holds, with Start and Stop. */
  sessionProcesses?: SessionProcessDeps;
}

/** Main settings' proxy as it is now, and word when a save changes it. */
export interface MainProxySource {
  read(): CodexDeckProxyConfig | undefined;
  subscribe(listener: () => void): () => void;
}

/** The core `codex` facade of a plugin context. */
const codexOf = (ctx: PluginContext) => (): CodexFacadeService =>
  ctx.use("codex");

/** A built-in whose routes read the Codex app-server through `codex`. */
function codexRoutes(
  register: (routes: Hono, deps: BuiltinCodexRouteOptions) => void,
  options: BuiltinServerOptions,
): PluginDefinition {
  return {
    inject: ["codex"],
    apply(ctx) {
      register(ctx.routes, {
        subscribe: options.subscribe,
        getClient: codexOf(ctx),
      });
    },
  };
}

/**
 * Server definitions of the built-ins that have a backend, by plugin id. Their
 * routes are mounted at /api/plugins/<id>/routes while the plugin is active.
 */
export function builtinServerDefinitions(
  options: BuiltinServerOptions = {},
): Record<string, PluginDefinition> {
  return {
    "codex-deck.notifications": notificationsServer(options.subscribe),
    "codex-deck.workflow-notifications": workflowNotificationsServer(),
    "codex-deck.deep-search": deepSearchServer,
    "codex-deck.diagnostics": codexRoutes(diagnostics, options),
    "codex-deck.warnings": codexRoutes(warnings, options),
    "codex-deck.daybreak": codexRoutes(daybreak, options),
    "codex-deck.experimental": codexRoutes(experimental, options),
    "codex-deck.recap": codexRoutes(recap, options),
    "codex-deck.turn-changes": turnChangesServer(),
    "codex-deck.session-process": sessionProcessServer(
      options.sessionProcesses,
    ),
    "codex-deck.usage": codexRoutes(usage, options),
    "codex-deck.translation": {
      apply(ctx) {
        registerTranslationRoutes(ctx.routes, {
          getTranslationCommand: options.getTranslationCommand,
          getTranslationSettings: options.getTranslationSettings,
          translateWithProvider: options.translateWithProvider,
          signal: ctx.signal,
        });
      },
    },
    "codex-deck.memory": {
      inject: ["codex"],
      apply(ctx) {
        registerMemoryInsightRoutes(ctx.routes, codexOf(ctx));
      },
    },
    "codex-deck.computer-use": computerUseServer({ deckUrl: options.deckUrl }),
    "codex-deck.browser-use": browserUseServer({ deckUrl: options.deckUrl }),
    "codex-deck.agents": agentsServer({
      version: options.appVersion,
      agentsDir: options.agentsDir,
      onManualAction: options.agentManualAction,
      mainProxy: options.mainProxy,
    }),
    "codex-deck.dsh-addition": dshAdditionServer(),
    "codex-deck.agent-config": agentConfigServer,
    "codex-deck.spritecubby": spritecubbyServer({
      drive: options.codexDrive,
      deckUrl: options.deckUrl ?? (() => null),
      bindHost: options.bindHost ?? (() => "127.0.0.1"),
      codexHomes: options.codexHomes,
      agentHomes: options.agentHomes,
    }),
    ...(options.panes ? paneServerDefinitions(options.panes) : {}),
  };
}

/** The pane built-ins whose backends run as plugins. */
function paneServerDefinitions(
  deps: PaneServerDeps,
): Record<string, PluginDefinition> {
  return {
    "codex-deck.terminal": terminalServer(deps),
    "codex-deck.workflow": workflowServer(deps),
    "codex-deck.git": gitServer(deps),
    "codex-deck.files": filesServer(deps),
    "codex-deck.hooks": hooksServer(deps),
  };
}
