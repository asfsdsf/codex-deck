/**
 * Pure composition engine for replaceable transport layers (`ctx.transport`)
 * and replaceable app state & actions layers (`ctx.app`).
 *
 * Every layer wraps `next` (ending in the shipped local/remote transport or
 * shell actions). Higher priority runs outermost; ties prefer packages over
 * built-ins, then newest registration. Faulty package layers report errors and
 * fall back cleanly so recovery (Plugins window / safe mode) stays intact.
 */
import type {
  DeckAppActions,
  DeckAppState,
  DeckConnection,
  DeckTransportMeta,
  NavigateSessionOptions,
  PaneSide,
} from "../../plugin-sdk";
import type { WebTransport } from "../transport/types";
import type {
  PluginAppControllerEntry,
  PluginEntryBase,
  PluginTransportEntry,
} from "./contributions";

export type LayerErrorHandler = (
  entry: PluginEntryBase,
  error: unknown,
  where: string,
) => void;

/**
 * Plugin management & recovery routes: if a package transport fails on these,
 * fall back to the underlying layer so the Plugins window and patch editor
 * remain reachable without requiring `?safeMode=1`.
 */
export function isPluginRecoveryUrl(url: string): boolean {
  const path = url.split("?", 1)[0];
  return (
    path === "/api/plugins" ||
    path === "/api/plugins/patches" ||
    path === "/api/plugins/events" ||
    /^\/api\/plugins\/[^/]+(?:\/(?:enabled|replacement|client|restart))?$/.test(
      path,
    )
  );
}

type TransportSubMethod =
  | "subscribeConversationHoverSettings"
  | "subscribeCodexDeckUpdateOutput"
  | "subscribeSessionsStream"
  | "subscribeTerminalsStream"
  | "subscribeWorkflowsStream"
  | "subscribeWorkflowDaemonStatusStream"
  | "subscribeWorkflowDetailStream"
  | "subscribeConversationStream"
  | "subscribeTerminalStream"
  | "subscribePluginEvents"
  | "subscribeOriginsChanged";

const SUB_METHODS: readonly TransportSubMethod[] = [
  "subscribeConversationHoverSettings",
  "subscribeCodexDeckUpdateOutput",
  "subscribeSessionsStream",
  "subscribeTerminalsStream",
  "subscribeWorkflowsStream",
  "subscribeWorkflowDaemonStatusStream",
  "subscribeWorkflowDetailStream",
  "subscribeConversationStream",
  "subscribeTerminalStream",
  "subscribePluginEvents",
  "subscribeOriginsChanged",
];

function wrapTransportLayer(
  inner: WebTransport,
  entry: PluginTransportEntry,
  meta: DeckTransportMeta,
  onError: LayerErrorHandler,
): WebTransport {
  let override: Partial<WebTransport>;
  try {
    const built = entry.create(inner, meta);
    if (!built || typeof built !== "object") {
      throw new TypeError("transport create() must return an object.");
    }
    override = built;
  } catch (error) {
    onError(entry, error, "transport.create");
    return inner;
  }

  const wrapRequest = (
    method: "requestJson" | "requestCodexSnapshot",
    fn: <T>(url: string, init?: RequestInit) => Promise<T>,
    fallback: <T>(url: string, init?: RequestInit) => Promise<T>,
  ): (<T>(url: string, init?: RequestInit) => Promise<T>) => {
    return <T>(url: string, init?: RequestInit): Promise<T> => {
      try {
        const result = fn<T>(url, init);
        if (!result || typeof (result as Promise<T>).then !== "function") {
          throw new TypeError(`transport.${method} must return a Promise.`);
        }
        if (entry.source !== "builtin" && isPluginRecoveryUrl(url)) {
          return result.catch((error: unknown) => {
            onError(entry, error, `transport.${method}`);
            return fallback<T>(url, init);
          });
        }
        return result;
      } catch (error) {
        onError(entry, error, `transport.${method}`);
        return fallback<T>(url, init);
      }
    };
  };

  const next: WebTransport = {
    ...inner,
    requestJson:
      typeof override.requestJson === "function"
        ? wrapRequest(
            "requestJson",
            override.requestJson.bind(override),
            <T>(url: string, init?: RequestInit) =>
              inner.requestJson<T>(url, init),
          )
        : inner.requestJson,
    requestCodexSnapshot:
      typeof override.requestCodexSnapshot === "function"
        ? wrapRequest(
            "requestCodexSnapshot",
            override.requestCodexSnapshot.bind(override),
            <T>(url: string, init?: RequestInit) =>
              inner.requestCodexSnapshot
                ? inner.requestCodexSnapshot<T>(url, init)
                : inner.requestJson<T>(url, init),
          )
        : typeof override.requestJson === "function"
          ? // When a plugin overrides requestJson without a separate snapshot
            // hook, let snapshot reads flow through the overridden requestJson
            // too (preserving inner snapshot throttling when no package overrides).
            wrapRequest(
              "requestJson",
              override.requestJson.bind(override),
              <T>(url: string, init?: RequestInit) =>
                inner.requestCodexSnapshot
                  ? inner.requestCodexSnapshot<T>(url, init)
                  : inner.requestJson<T>(url, init),
            )
          : inner.requestCodexSnapshot,
    notifyConversationMutation:
      typeof override.notifyConversationMutation === "function"
        ? (sessionId: string) => {
            try {
              override.notifyConversationMutation!(sessionId);
            } catch (error) {
              onError(entry, error, "transport.notifyConversationMutation");
              inner.notifyConversationMutation?.(sessionId);
            }
          }
        : inner.notifyConversationMutation,
    notifyWorkflowMutation:
      typeof override.notifyWorkflowMutation === "function"
        ? (workflowKey?: string | null) => {
            try {
              override.notifyWorkflowMutation!(workflowKey);
            } catch (error) {
              onError(entry, error, "transport.notifyWorkflowMutation");
              inner.notifyWorkflowMutation?.(workflowKey);
            }
          }
        : inner.notifyWorkflowMutation,
  };

  for (const method of SUB_METHODS) {
    const custom = override[method];
    if (typeof custom !== "function") continue;
    const innerFn = inner[method] as (...args: unknown[]) => () => void;
    const customFn = custom.bind(override) as (
      ...args: unknown[]
    ) => () => void;
    (next as unknown as Record<string, unknown>)[method] = (
      ...args: unknown[]
    ): (() => void) => {
      try {
        const dispose = customFn(...args);
        if (typeof dispose !== "function") {
          throw new TypeError(`transport.${method} must return a disposer.`);
        }
        return () => {
          try {
            dispose();
          } catch (error) {
            onError(entry, error, `transport.${method} dispose`);
          }
        };
      } catch (error) {
        onError(entry, error, `transport.${method}`);
        return innerFn(...args);
      }
    };
  }

  return next;
}

/**
 * Fold `entries` (sorted highest-priority first) over `base` so the highest
 * priority layer runs outermost.
 */
export function composeTransport(
  base: WebTransport,
  entries: readonly PluginTransportEntry[],
  meta: DeckTransportMeta,
  onError: LayerErrorHandler,
): WebTransport {
  let current = base;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    current = wrapTransportLayer(current, entries[index], meta, onError);
  }
  return current;
}

/** Stable signature of package transport layers (empty when only built-ins run). */
export function packageTransportSignature(
  entries: readonly PluginTransportEntry[],
): string {
  return entries
    .filter((entry) => entry.source !== "builtin")
    .map((entry) => `${entry.key}@${entry.priority}#${entry.seq}`)
    .join("|");
}

/* ------------------------------------------------------------------ */
/* App state and actions composition                                  */
/* ------------------------------------------------------------------ */

export function defaultAppState(
  homeId: string,
  connection: DeckConnection = "local",
): DeckAppState {
  return {
    homeId,
    homeKind: "codex",
    origin: homeId,
    connection,
    visible:
      typeof document === "undefined" || document.visibilityState !== "hidden",
    centerView: "session",
    sessions: [],
    loadingSessions: false,
    selectedSessionId: null,
    homes: [],
    activeTurn: null,
    sendingMessage: false,
    stoppingTurn: false,
    model: null,
    effort: null,
    collaborationMode: null,
    interactionError: null,
  };
}

export function noopAppActions(): DeckAppActions {
  return {
    selectSession() {},
    async createSession() {
      return false;
    },
    selectHome() {},
    selectCenterView() {},
    async sendMessage() {
      return false;
    },
    async stopTurn() {},
    setInteractionError() {},
    navigate: {
      session() {},
      pane() {
        return false;
      },
      view() {},
      settings() {},
    },
  };
}

/**
 * Apply `transformState` hooks from lowest priority (innermost) to highest
 * priority (outermost), so higher-priority plugins see lower-priority edits
 * and have final say. Returns `base` unchanged (same identity) when no entry
 * supplies `transformState`.
 */
export function applyAppStateTransforms<S extends DeckAppState>(
  base: S,
  entries: readonly PluginAppControllerEntry[],
  onError: LayerErrorHandler,
): S {
  let current: DeckAppState = base;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (typeof entry.transformState !== "function") continue;
    try {
      const transformed = entry.transformState(current);
      if (
        transformed &&
        typeof transformed === "object" &&
        Array.isArray(transformed.sessions)
      ) {
        current = transformed;
      } else {
        throw new TypeError(
          "transformState() must return a DeckAppState with a sessions array.",
        );
      }
    } catch (error) {
      onError(entry, error, "app.transformState");
    }
  }
  return current as S;
}

function wrapActionLayer(
  inner: DeckAppActions,
  entry: PluginAppControllerEntry,
  getState: () => DeckAppState,
  onError: LayerErrorHandler,
): DeckAppActions {
  if (typeof entry.actions !== "function") return inner;
  let override: ReturnType<NonNullable<PluginAppControllerEntry["actions"]>>;
  try {
    const built = entry.actions(inner, { getState });
    if (!built || typeof built !== "object") {
      throw new TypeError("app actions() must return an object.");
    }
    override = built;
  } catch (error) {
    onError(entry, error, "app.actions");
    return inner;
  }

  const nav = override.navigate;
  return {
    selectSession:
      typeof override.selectSession === "function"
        ? (sessionId: string) => {
            try {
              override.selectSession!(sessionId);
            } catch (error) {
              onError(entry, error, "app.selectSession");
              inner.selectSession(sessionId);
            }
          }
        : inner.selectSession,
    createSession:
      typeof override.createSession === "function"
        ? async (input) => {
            try {
              return Boolean(await override.createSession!(input));
            } catch (error) {
              onError(entry, error, "app.createSession");
              return false;
            }
          }
        : inner.createSession,
    selectHome:
      typeof override.selectHome === "function"
        ? (homeId: string) => {
            try {
              override.selectHome!(homeId);
            } catch (error) {
              onError(entry, error, "app.selectHome");
              inner.selectHome(homeId);
            }
          }
        : inner.selectHome,
    selectCenterView:
      typeof override.selectCenterView === "function"
        ? (view) => {
            try {
              override.selectCenterView!(view);
            } catch (error) {
              onError(entry, error, "app.selectCenterView");
              inner.selectCenterView(view);
            }
          }
        : inner.selectCenterView,
    // Fail closed on sendMessage errors so a broken validation/guard plugin
    // does not accidentally submit an unvalidated message.
    sendMessage:
      typeof override.sendMessage === "function"
        ? async (input) => {
            try {
              return Boolean(await override.sendMessage!(input));
            } catch (error) {
              onError(entry, error, "app.sendMessage");
              return false;
            }
          }
        : inner.sendMessage,
    stopTurn:
      typeof override.stopTurn === "function"
        ? async (sessionId) => {
            try {
              await override.stopTurn!(sessionId);
            } catch (error) {
              onError(entry, error, "app.stopTurn");
              await inner.stopTurn(sessionId);
            }
          }
        : inner.stopTurn,
    setInteractionError:
      typeof override.setInteractionError === "function"
        ? (message: string | null) => {
            try {
              override.setInteractionError!(message);
            } catch (error) {
              onError(entry, error, "app.setInteractionError");
              inner.setInteractionError(message);
            }
          }
        : inner.setInteractionError,
    navigate: {
      session:
        typeof nav?.session === "function"
          ? (threadId: string, options?: NavigateSessionOptions) => {
              try {
                nav.session!(threadId, options);
              } catch (error) {
                onError(entry, error, "app.navigate.session");
                inner.navigate.session(threadId, options);
              }
            }
          : inner.navigate.session,
      pane:
        typeof nav?.pane === "function"
          ? (side: PaneSide, id: string) => {
              try {
                return Boolean(nav.pane!(side, id));
              } catch (error) {
                onError(entry, error, "app.navigate.pane");
                return inner.navigate.pane(side, id);
              }
            }
          : inner.navigate.pane,
      view:
        typeof nav?.view === "function"
          ? (id: string, args?: string) => {
              try {
                nav.view!(id, args);
              } catch (error) {
                onError(entry, error, "app.navigate.view");
                inner.navigate.view(id, args);
              }
            }
          : inner.navigate.view,
      settings:
        typeof nav?.settings === "function"
          ? (id?: string) => {
              try {
                nav.settings!(id);
              } catch (error) {
                onError(entry, error, "app.navigate.settings");
                inner.navigate.settings(id);
              }
            }
          : inner.navigate.settings,
    },
  };
}

/**
 * Fold `entries` (sorted highest-priority first) over `base` so the highest
 * priority layer runs outermost for actions.
 */
export function composeAppActions(
  base: DeckAppActions,
  entries: readonly PluginAppControllerEntry[],
  getState: () => DeckAppState,
  onError: LayerErrorHandler,
): DeckAppActions {
  let current = base;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    current = wrapActionLayer(current, entries[index], getState, onError);
  }
  return current;
}
