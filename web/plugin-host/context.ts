/**
 * Builds the `ClientContext` one client module instance receives. Every
 * registration and effect is tracked; disposing the context aborts
 * `ctx.signal` and runs the disposers in reverse order (LIFO).
 */
import type {
  AiAssistantOptions,
  AiPreset,
  AppControllerRegistration,
  ClientContext,
  ClientState,
  CommandRegistration,
  ComponentRegistration,
  DeckAppActions,
  DeckAppState,
  DeckComponentName,
  DeckContext,
  DeckMenuTargetName,
  DeckRendererKind,
  Dispose,
  FileViewerProps,
  FileViewerRegistration,
  LayoutProps,
  LayoutRegistration,
  MenuItemRegistration,
  MenuTargetContext,
  PaneRegistration,
  PaneSide,
  PluginInfo,
  RendererProps,
  RendererRegistration,
  ServiceCallOptions,
  SessionTipRegistration,
  SessionToggleRegistration,
  SettingsRegistration,
  SlotProps,
  SlotRegistration,
  TransportRegistration,
  UiIsolation,
  UiPiece,
  ViewProps,
  ViewRegistration,
} from "../../plugin-sdk";
import { PACKAGE_PANE_ORDERS } from "../../builtin-plugins/panes/manifests";
import { assistantContext, readAiPreset, type AiLaunch } from "../ai/assistant";
import { editableInput } from "../ai/input-assistant";
import type { AssistantStore } from "../ai/assistant-store";
import {
  paneKey,
  uiAddress,
  viewKey,
  type ContributionStores,
  type SessionUiStore,
} from "./contributions";
import type { PluginEventHub } from "./events";
import type { PluginModuleLoader } from "./loader";
import type { PluginServiceCallInput } from "./services";
import {
  createPluginState,
  type PluginStateHandle,
  type StateEventSource,
  type StateStorage,
} from "./state";
import type { Readable, ToastStore, ValueStore } from "./store";

/** App actions behind `ctx.navigate`, keyed by registry keys. */
export interface DeckNavigator {
  /**
   * `homeId`: switch to that home (a Codex home, or an agent home's
   * `agent:<id>`) first when it is not the page's. `cwd`: an agent session's
   * folder.
   */
  session(threadId: string, options?: { homeId?: string; cwd?: string }): void;
  pane(side: PaneSide, key: string): boolean;
  view(key: string, args?: string): void;
  settings(id?: string): void;
}

/** What the registry offers each context. */
export interface ClientContextHost {
  readonly assistant: Pick<AssistantStore, "toggle" | "set">;
  readonly homeId: string;
  readonly stores: ContributionStores;
  readonly sessionUi: SessionUiStore;
  readonly toasts: ToastStore;
  readonly deckContext: ValueStore<DeckContext>;
  readonly appState: Readable<DeckAppState>;
  readonly loader: PluginModuleLoader;
  readonly hub: PluginEventHub | null;
  readonly stateStorage?: StateStorage | null;
  readonly stateEvents?: StateEventSource | null;
  nextSeq(): number;
  navigator(): DeckNavigator;
  appActions(): DeckAppActions;
  callService(input: PluginServiceCallInput): Promise<unknown>;
  /** A plugin callback failed outside `apply` (logged and shown as a toast). */
  reportError(plugin: PluginInfo, error: unknown, where: string): void;
}

export interface ClientContextOptions {
  host: ClientContextHost;
  plugin: PluginInfo;
  /** Revision used for asset caching. */
  rev: string;
}

export interface ClientContextHandle {
  readonly ctx: ClientContext;
  readonly disposed: boolean;
  dispose(): Promise<void>;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function requireText(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim())
    throw new TypeError(`${field} must be a non-empty string.`);
  return value;
}

function optionalText(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string")
    throw new TypeError(`${field} must be a string.`);
  return value;
}

function order(value: unknown, field: string): number {
  if (value === undefined) return 0;
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new TypeError(`${field} must be a finite number.`);
  return value;
}

/** React components (functions or exotic objects) and mountables. */
export function isUiPiece(value: unknown): boolean {
  if (typeof value === "function") return true;
  if (!value || typeof value !== "object") return false;
  return (
    typeof (value as { mount?: unknown }).mount === "function" ||
    "$$typeof" in value
  );
}

function requirePiece<P>(value: unknown, field: string): UiPiece<P> {
  if (!isUiPiece(value))
    throw new TypeError(
      `${field} must be a React component or { mount(el, props) }.`,
    );
  return value as UiPiece<P>;
}

/** A left pane's optional center view; right panes have none. */
function mainPiece(side: PaneSide, value: unknown): UiPiece<ViewProps> | null {
  if (value === undefined || value === null) return null;
  if (side !== "left")
    throw new TypeError("only a left pane can have a main view.");
  return requirePiece<ViewProps>(value, "pane main view");
}

/** Normalized lowercase renderer match patterns (exact, `prefix*`, or `*`). */
function rendererPatternsOf(value: unknown): string[] {
  const list = Array.isArray(value) ? value : [value];
  if (list.length === 0) {
    throw new TypeError("renderer match must be a non-empty string or array.");
  }
  const normalized: string[] = [];
  for (const item of list) {
    if (typeof item !== "string" || !item.trim()) {
      throw new TypeError("renderer match patterns must be non-empty strings.");
    }
    const pattern = item.trim().toLowerCase();
    const starIndex = pattern.indexOf("*");
    if (starIndex >= 0 && starIndex !== pattern.length - 1) {
      throw new TypeError(
        `renderer match pattern "${item}" may only use "*" as a trailing wildcard or standalone "*".`,
      );
    }
    if (!normalized.includes(pattern)) normalized.push(pattern);
  }
  return normalized;
}

/** File name endings such as ".html", lowercased and deduplicated. */
function extensionsOf(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0)
    throw new TypeError("file viewer extensions must be a non-empty array.");
  return [
    ...new Set(
      value.map((extension: unknown) => {
        if (typeof extension !== "string" || !/^\.[^\s/\\]+$/.test(extension))
          throw new TypeError(
            'file viewer extensions must be file name endings like ".html".',
          );
        return extension.toLowerCase();
      }),
    ),
  ];
}

function assistantOf(value: AiPreset | undefined) {
  return value === undefined ? {} : { ai: readAiPreset(value) };
}

function isolationOf(value: unknown): UiIsolation {
  if (value === undefined || value === "none") return "none";
  if (value === "shadow") return "shadow";
  throw new TypeError('isolation must be "none" or "shadow".');
}

/** Cancel on unload or caller abort, without retaining completed calls until unload. */
async function withCallSignal<T>(
  plugin: AbortSignal,
  caller: AbortSignal | undefined,
  call: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (!caller || caller === plugin || plugin.aborted) return call(plugin);
  if (caller.aborted) return call(caller);
  const combined = new AbortController();
  const onUnload = () => combined.abort(plugin.reason);
  const onCancel = () => combined.abort(caller.reason);
  plugin.addEventListener("abort", onUnload);
  caller.addEventListener("abort", onCancel);
  try {
    return await call(combined.signal);
  } finally {
    plugin.removeEventListener("abort", onUnload);
    caller.removeEventListener("abort", onCancel);
  }
}

export function createClientContext(
  options: ClientContextOptions,
): ClientContextHandle {
  const { host, plugin, rev } = options;
  const pluginId = plugin.id;
  const controller = new AbortController();
  const disposers: Array<() => void | Promise<void>> = [];
  let disposed = false;
  let state: PluginStateHandle | null = null;

  const runSafely = (dispose: () => void | Promise<void>) => {
    try {
      const result = dispose();
      if (result && typeof result.then === "function")
        result.catch((error) => host.reportError(plugin, error, "dispose"));
    } catch (error) {
      host.reportError(plugin, error, "dispose");
    }
  };

  /** Track a disposer; the returned Dispose runs it early (once). */
  const track = (dispose: () => void | Promise<void>): Dispose => {
    if (disposed) {
      runSafely(dispose);
      return () => {};
    }
    let done = false;
    const run = () => {
      if (done) return;
      done = true;
      const index = disposers.indexOf(run);
      if (index >= 0) disposers.splice(index, 1);
      return dispose();
    };
    disposers.push(run);
    return () => runSafely(run);
  };

  const register = (add: () => () => void): Dispose => {
    if (disposed) return () => {};
    return track(add());
  };

  const base = () => ({
    pluginId,
    source: plugin.source,
    seq: host.nextSeq(),
  });

  const guard =
    <A extends unknown[]>(
      where: string,
      fn: (...args: A) => void | Promise<void>,
    ) =>
    async (...args: A): Promise<void> => {
      try {
        await fn(...args);
      } catch (error) {
        host.reportError(plugin, error, where);
      }
    };

  const assetUrls = new Map<string, Promise<string>>();

  const assistantLaunch = (options: AiAssistantOptions): AiLaunch => {
    const spec = readAiPreset(options);
    const input = options.input;
    if (
      input &&
      (!editableInput(input.element) ||
        typeof input.replace !== "function" ||
        (input.validate !== undefined && typeof input.validate !== "function"))
    )
      throw new TypeError(
        "Pass an editable text field and a draft setter to the input assistant.",
      );
    const baseContext = host.deckContext.getSnapshot();
    return {
      pluginId,
      pluginUuid: plugin.uuid,
      pluginScope: plugin.scope,
      source: plugin.source,
      openedDeckContext: baseContext,
      context: assistantContext(baseContext),
      input,
      id: "custom/" + requireText(options?.id, "assistant id"),
      title: requireText(options?.title, "assistant title"),
      ...spec,
    };
  };

  const services = {
    call(
      service: string,
      method: string,
      params?: unknown,
      callOptions: ServiceCallOptions = {},
    ): Promise<unknown> {
      const input = {
        service: requireText(service, "service"),
        method: requireText(method, "method"),
        params,
        pluginId,
      };
      return withCallSignal(controller.signal, callOptions.signal, (signal) =>
        host.callService({ ...input, signal }),
      );
    },
  } as ClientContext["services"];

  const ctx: ClientContext = {
    plugin,
    signal: controller.signal,

    async effect(setup) {
      if (disposed) return;
      const cleanup = await setup();
      if (typeof cleanup === "function") track(cleanup);
    },

    slots: {
      register(slot, registration) {
        return register(() => {
          const name = requireText(slot, "slot");
          const id = requireText(registration.id, "slot id");
          return host.stores.slots.add({
            ...base(),
            key: `${name}:${pluginId}/${id}`,
            slot: name,
            id,
            title: optionalText(registration.title, "slot title"),
            order: order(registration.order, "slot order"),
            component: requirePiece<SlotProps<string>>(
              (registration as SlotRegistration<string>).component,
              "slot component",
            ),
            isolation: isolationOf(registration.isolation),
          });
        });
      },
    },

    ai: {
      open(options) {
        if (!disposed) host.assistant.set(assistantLaunch(options));
      },
      toggle(options, trigger) {
        if (disposed) return;
        if (typeof trigger?.getBoundingClientRect !== "function")
          throw new TypeError("Pass the assistant button to ai.toggle.");
        host.assistant.toggle({ ...assistantLaunch(options), trigger });
      },
    },

    views: {
      register(registration: ViewRegistration) {
        return register(() => {
          const id = requireText(registration.id, "view id");
          return host.stores.views.add({
            ...base(),
            key: viewKey(pluginId, id),
            ...assistantOf(registration.ai),
            id,
            title: requireText(registration.title, "view title"),
            description: optionalText(
              registration.description,
              "view description",
            ),
            component: requirePiece(registration.component, "view component"),
            isolation: isolationOf(registration.isolation),
          });
        });
      },
    },

    panes: {
      register(side: PaneSide, registration: PaneRegistration) {
        return register(() => {
          if (side !== "left" && side !== "right")
            throw new TypeError('pane side must be "left" or "right".');
          const id = requireText(registration.id, "pane id");
          const address = uiAddress(`pane.${side}`, pluginId, id);
          const { order: paneOrder = PACKAGE_PANE_ORDERS[address], onOpen } =
            registration;
          return host.stores.panes[side].add({
            ...base(),
            key: paneKey(pluginId, plugin.source, id, plugin.replaces),
            ...assistantOf(registration.ai),
            side,
            id,
            title: requireText(registration.title, "pane title"),
            description: optionalText(
              registration.description,
              "pane description",
            ),
            icon: registration.icon ?? null,
            order: order(paneOrder, "pane order"),
            component: requirePiece(registration.component, "pane component"),
            main: mainPiece(side, registration.main),
            isolation: isolationOf(registration.isolation),
            // The original built-in tools need a session or workflow target.
            // Cross-home tools can explicitly opt out, including in chat.
            requiresSession:
              registration.requiresSession ??
              (side === "right" && plugin.source === "builtin"),
            open: guard(`pane ${id} onOpen`, (context: DeckContext) =>
              onOpen?.call(registration, context),
            ),
          });
        });
      },
    },

    layouts: {
      register<P = LayoutProps>(
        side: PaneSide,
        registration: LayoutRegistration<P>,
      ) {
        return register(() => {
          if (side !== "left" && side !== "right")
            throw new TypeError('layout side must be "left" or "right".');
          return host.stores.layouts[side].add({
            ...base(),
            ...assistantOf(registration.ai),
            key: `${pluginId}/layout`,
            side,
            priority: order(registration.priority, "layout priority"),
            component: requirePiece<LayoutProps>(
              registration.component,
              "layout component",
            ),
            isolation: isolationOf(registration.isolation),
          });
        });
      },
    },

    components: {
      register<N extends DeckComponentName>(
        name: N,
        registration: ComponentRegistration<N>,
      ) {
        return register(() => {
          const id = requireText(name, "component name");
          return host.stores.components.add({
            ...base(),
            key: `${id}:${pluginId}`,
            name: id,
            priority: order(registration.priority, "component priority"),
            component: requirePiece<never>(
              registration.component as unknown as UiPiece<never>,
              "component",
            ),
            isolation: isolationOf(registration.isolation),
          });
        });
      },
    },

    transport: {
      register(registration: TransportRegistration) {
        return register(() => {
          const id =
            registration.id === undefined
              ? "transport"
              : requireText(registration.id, "transport id");
          if (typeof registration.create !== "function")
            throw new TypeError("transport create must be a function.");
          return host.stores.transports.add({
            ...base(),
            key: `${pluginId}/${id}`,
            id,
            priority: order(registration.priority, "transport priority"),
            create: registration.create,
          });
        });
      },
    },

    app: {
      state: {
        get: () => host.appState.getSnapshot(),
        subscribe(listener) {
          return register(() =>
            host.appState.subscribe(() => {
              try {
                listener(host.appState.getSnapshot());
              } catch (error) {
                host.reportError(plugin, error, "app state listener");
              }
            }),
          );
        },
      },
      actions: {
        selectSession: (sessionId) =>
          host.appActions().selectSession(requireText(sessionId, "sessionId")),
        createSession: (input) => host.appActions().createSession(input),
        selectHome: (homeId) =>
          host.appActions().selectHome(requireText(homeId, "homeId")),
        selectCenterView: (view) => host.appActions().selectCenterView(view),
        sendMessage: (input) => host.appActions().sendMessage(input),
        stopTurn: (sessionId) => host.appActions().stopTurn(sessionId),
        setInteractionError: (error) =>
          host.appActions().setInteractionError(error),
        navigate: {
          session: (threadId, options) =>
            host.appActions().navigate.session(threadId, options),
          pane: (side, id) => host.appActions().navigate.pane(side, id),
          view: (id, args) => host.appActions().navigate.view(id, args),
          settings: (id) => host.appActions().navigate.settings(id),
        },
      },
      register(registration: AppControllerRegistration) {
        return register(() => {
          const id =
            registration.id === undefined
              ? "controller"
              : requireText(registration.id, "app controller id");
          if (
            registration.actions !== undefined &&
            typeof registration.actions !== "function"
          )
            throw new TypeError("app actions must be a function.");
          if (
            registration.transformState !== undefined &&
            typeof registration.transformState !== "function"
          )
            throw new TypeError("app transformState must be a function.");
          if (!registration.actions && !registration.transformState)
            throw new TypeError(
              "app controller must provide actions and/or transformState.",
            );
          return host.stores.appControllers.add({
            ...base(),
            key: `${pluginId}/${id}`,
            id,
            priority: order(registration.priority, "app controller priority"),
            actions: registration.actions,
            transformState: registration.transformState,
          });
        });
      },
    },

    settings: {
      register(registration: SettingsRegistration) {
        return register(() => {
          const id =
            registration.id === undefined
              ? pluginId
              : requireText(registration.id, "settings id");
          return host.stores.settings.add({
            ...base(),
            ...assistantOf(registration.ai),
            key: id,
            id,
            ...(registration.scope === "agent"
              ? { scope: "agent" as const }
              : {}),
            title: requireText(registration.title, "settings title"),
            description: optionalText(
              registration.description,
              "settings description",
            ),
            icon: registration.icon ?? null,
            order: order(registration.order, "settings order"),
            component: requirePiece(
              registration.component,
              "settings component",
            ),
            isolation: isolationOf(registration.isolation),
          });
        });
      },
    },

    commands: {
      register(registration: CommandRegistration) {
        return register(() => {
          const id = requireText(registration.id, "command id");
          if (/\s|^\//.test(id))
            throw new TypeError(
              "command id must not contain spaces or start with /.",
            );
          if (typeof registration.run !== "function")
            throw new TypeError("command run must be a function.");
          return host.stores.commands.add({
            ...base(),
            key: `${pluginId}/${id}`,
            id,
            name: `/${id}`,
            title: requireText(registration.title, "command title"),
            description: requireText(
              registration.description,
              "command description",
            ),
            supportsInlineArgs: registration.supportsInlineArgs === true,
            requiresSession: registration.requiresSession === true,
            run: guard(`command /${id}`, (input) =>
              registration.run.call(registration, input),
            ),
          });
        });
      },
    },

    fileViewers: {
      register(registration: FileViewerRegistration) {
        return register(() => {
          const id = requireText(registration.id, "file viewer id");
          return host.stores.fileViewers.add({
            ...base(),
            key: `${pluginId}/${id}`,
            id,
            title:
              optionalText(registration.title, "file viewer title")?.trim() ||
              "Preview",
            extensions: extensionsOf(registration.extensions),
            order: order(registration.order, "file viewer order"),
            component: requirePiece<FileViewerProps>(
              registration.component,
              "file viewer component",
            ),
            isolation: isolationOf(registration.isolation),
          });
        });
      },
    },

    renderers: {
      register<K extends DeckRendererKind>(
        kind: K,
        registration: RendererRegistration<K>,
      ) {
        return register(() => {
          const rendererKind = requireText(kind, "renderer kind");
          const id = requireText(registration.id, "renderer id");
          return host.stores.renderers.add({
            ...base(),
            key: `${pluginId}/${rendererKind}/${id}`,
            kind: rendererKind,
            id,
            patterns: rendererPatternsOf(registration.match),
            priority: order(registration.priority, "renderer priority"),
            component: requirePiece<RendererProps<string>>(
              registration.component,
              "renderer component",
            ),
            isolation: isolationOf(registration.isolation),
          });
        });
      },
    },

    menus: {
      register<T extends DeckMenuTargetName>(
        target: T,
        registration: MenuItemRegistration<T>,
      ) {
        return register(() => {
          const menuTarget = requireText(target, "menu target");
          const id = requireText(registration.id, "menu item id");
          if (typeof registration.run !== "function") {
            throw new TypeError("menu item run must be a function.");
          }
          if (
            registration.when !== undefined &&
            typeof registration.when !== "function"
          ) {
            throw new TypeError("menu item when must be a function.");
          }
          if (
            registration.checked !== undefined &&
            typeof registration.checked !== "boolean" &&
            typeof registration.checked !== "function"
          ) {
            throw new TypeError(
              "menu item checked must be a boolean or function.",
            );
          }
          const runFn = registration.run as (
            item: MenuTargetContext<string>,
          ) => void | Promise<void>;
          return host.stores.menus.add({
            ...base(),
            key: `${pluginId}/${menuTarget}/${id}`,
            target: menuTarget,
            id,
            label: requireText(registration.label, "menu item label"),
            detail: optionalText(registration.detail, "menu item detail"),
            icon: registration.icon ?? null,
            order: order(registration.order, "menu item order"),
            danger: registration.danger === true,
            ...(registration.checked === undefined
              ? {}
              : {
                  checked: registration.checked as
                    | boolean
                    | ((item: MenuTargetContext<string>) => boolean),
                }),
            ...(registration.when
              ? {
                  when: (item: MenuTargetContext<string>) => {
                    try {
                      return Boolean(
                        (
                          registration.when as (
                            ctx: MenuTargetContext<string>,
                          ) => boolean
                        )(item),
                      );
                    } catch (error) {
                      host.reportError(
                        plugin,
                        error,
                        `menu ${menuTarget}/${id} when`,
                      );
                      return false;
                    }
                  },
                }
              : {}),
            run: guard(`menu ${menuTarget}/${id}`, runFn),
          });
        });
      },
    },

    session: {
      toggle(registration: SessionToggleRegistration) {
        return register(() => {
          const indicator = registration.indicator ?? "trailing";
          if (!["leading", "trailing", "none"].includes(indicator))
            throw new TypeError(
              'toggle indicator must be "leading", "trailing" or "none".',
            );
          return host.stores.toggles.add({
            ...base(),
            key: pluginId,
            label: requireText(registration.label, "toggle label"),
            icon: registration.icon ?? null,
            indicator,
          });
        });
      },
      tip(registration: SessionTipRegistration = {}) {
        return register(() =>
          host.stores.tips.add({
            ...base(),
            key: pluginId,
            component:
              registration.component === undefined
                ? null
                : requirePiece(registration.component, "tip component"),
            isolation: isolationOf(registration.isolation),
          }),
        );
      },
      isOn(threadId: string) {
        return host.sessionUi.isOn(pluginId, threadId);
      },
    },

    services,
    server: {
      call<T = unknown>(
        method: string,
        params?: unknown,
        callOptions?: ServiceCallOptions,
      ): Promise<T> {
        return services.call(
          pluginId,
          method,
          params,
          callOptions,
        ) as Promise<T>;
      },
    },

    events: {
      on(type: string, listener: (payload: never, event: never) => void) {
        const hub = host.hub;
        if (!hub) return track(() => {});
        return register(() =>
          hub.on({
            pluginId,
            type: requireText(type, "event type"),
            listener: (event) =>
              (listener as (payload: unknown, event: unknown) => void)(
                event.payload,
                event,
              ),
          }),
        );
      },
      onPush(topic, listener) {
        const hub = host.hub;
        if (!hub) return track(() => {});
        const name = requireText(topic, "push topic");
        return register(() =>
          hub.on({
            pluginId,
            type: "ui/push",
            listener: (event) => {
              const push = event.payload as {
                pluginId?: unknown;
                topic?: unknown;
                payload?: unknown;
              } | null;
              if (push?.pluginId === pluginId && push.topic === name)
                listener(push.payload as never, event as never);
            },
          }),
        );
      },
      onResync(listener) {
        const hub = host.hub;
        if (!hub) return track(() => {});
        return register(() =>
          hub.onResync(() => {
            try {
              listener();
            } catch (error) {
              host.reportError(plugin, error, "resync listener");
            }
          }),
        );
      },
    } as ClientContext["events"],

    notify: {
      toast(toast) {
        const id = host.toasts.push({
          ...toast,
          message: requireText(toast?.message, "toast message"),
          pluginId,
        });
        return () => host.toasts.dismiss(id);
      },
    },

    navigate: {
      session(threadId, options) {
        const text = (value: unknown) =>
          typeof value === "string" && value.trim() ? value.trim() : undefined;
        const homeId = text(options?.homeId);
        const cwd = text(options?.cwd);
        // The home goes along even when it is the registry's own: an agent
        // home or a chat provider shows its own workspace over the main
        // home's registry, and the app knows which one the page shows.
        host.navigator().session(requireText(threadId, "threadId"), {
          ...(homeId ? { homeId } : {}),
          ...(cwd ? { cwd } : {}),
        });
      },
      pane(side, id) {
        const entries = host.stores.sortedPanes[side]?.getSnapshot() ?? [];
        const entry =
          entries.find(
            (item) => item.pluginId === pluginId && item.id === id,
          ) ?? entries.find((item) => item.key === id);
        return entry ? host.navigator().pane(side, entry.key) : false;
      },
      view(id, args) {
        const entries = host.stores.patchedViews.getSnapshot();
        const entry =
          entries.find(
            (item) => item.pluginId === pluginId && item.id === id,
          ) ?? entries.find((item) => item.key === id);
        if (!entry) {
          console.warn(`Plugin ${pluginId} opened an unknown view "${id}".`);
          return;
        }
        host.navigator().view(entry.key, args);
      },
      settings(id) {
        const own = host.stores.settings
          .getSnapshot()
          .find((item) => item.pluginId === pluginId);
        host.navigator().settings(id ?? own?.id ?? pluginId);
      },
    },

    context: {
      get: () => host.deckContext.getSnapshot(),
      subscribe(listener) {
        return register(() =>
          host.deckContext.subscribe(() => {
            try {
              listener(host.deckContext.getSnapshot());
            } catch (error) {
              host.reportError(plugin, error, "context listener");
            }
          }),
        );
      },
    },

    get state(): ClientState {
      if (!state) {
        state = createPluginState({
          homeId: host.homeId,
          pluginId,
          storage: host.stateStorage,
          events: host.stateEvents,
        });
        const created = state;
        track(() => created.dispose());
      }
      return state;
    },

    assets: {
      url(path) {
        let url = assetUrls.get(path);
        if (!url) {
          url = host.loader.assetUrl(pluginId, rev, path).then((value) => {
            track(() => host.loader.revoke(value));
            return value;
          });
          assetUrls.set(path, url);
          url.catch(() => assetUrls.delete(path));
        }
        return url;
      },
      text: (path) => host.loader.assetText(pluginId, rev, path),
      import: (path) => host.loader.importAsset(pluginId, rev, path),
      async style(path, styleOptions = {}) {
        const css = await host.loader.assetText(pluginId, rev, path);
        return register(() => {
          if (typeof document === "undefined")
            throw new Error("Styles need a document.");
          const root = styleOptions.root ?? document;
          const style = document.createElement("style");
          style.dataset.deckPlugin = pluginId;
          style.dataset.deckAsset = path;
          style.textContent = css;
          if ("head" in root && root.head) root.head.append(style);
          else (root as ShadowRoot | HTMLElement).append(style);
          return () => style.remove();
        });
      },
    },
  };

  return {
    ctx,
    get disposed() {
      return disposed;
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      controller.abort(
        new DOMException("The plugin was unloaded.", "AbortError"),
      );
      while (disposers.length > 0) {
        const run = disposers[disposers.length - 1];
        try {
          await run();
        } catch (error) {
          host.reportError(plugin, error, "dispose");
        }
        // `run` removes itself; guard against a disposer that re-registers.
        if (disposers[disposers.length - 1] === run) disposers.pop();
      }
    },
  };
}
