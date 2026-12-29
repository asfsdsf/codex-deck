/**
 * Test kit for plugin authors. A harness runs the plugin under test inside a
 * real PluginHost (temporary Codex home, no runner lock, no file watching),
 * next to fake core services supplied by the test.
 */
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PluginError } from "./errors";
import { PluginHost, type PluginHostTiming } from "./host";
import type {
  Json,
  PluginDefinition,
  PluginEvent,
  PluginHomeInfo,
  PluginSessionStatus,
  ProvideOptions,
  ServiceImpl,
  ServiceObject,
} from "./types";

export interface FakeService {
  impl: ServiceImpl;
  expose?: ProvideOptions["expose"];
}

export interface TestHarnessOptions {
  /** Id the plugin under test runs as (default "test-plugin"). */
  id?: string;
  /** Run under built-in rules (any service name) instead of package rules. */
  builtin?: boolean;
  config?: Json;
  /** Fake services by name, provided by a helper plugin before the test plugin starts. */
  services?: Record<string, ServiceImpl | FakeService>;
  /** Additional plugins, for example a real dependency. */
  plugins?: Array<{ id: string; definition: PluginDefinition<any> }>;
  /** Whether this host holds the runner lease (default true). */
  runner?: boolean;
  /**
   * Whether this host holds `globalLease`, the lease of work done once for
   * all Codex homes (default: the value of `runner`).
   */
  globalRunner?: boolean;
  home?: Partial<PluginHomeInfo>;
  now?: () => number;
  timing?: PluginHostTiming;
}

export interface TestHarness {
  host: PluginHost;
  pluginId: string;
  home: PluginHomeInfo;
  /** Every event published on the bus, in order. */
  events: PluginEvent[];
  /** Publish a platform event (for example "turn/failed"). */
  publish(
    name: string,
    payload: Json | object,
    options?: { threadId?: string; to?: string },
  ): PluginEvent;
  transform<V>(
    name: string,
    value: V,
  ): Promise<{ value: V; applied: string[] }>;
  veto(
    name: string,
    payload: unknown,
  ): Promise<{ veto: string; pluginId: string } | null>;
  /** Resolve a service as a plugin caller (default caller "test-caller"). */
  service<T = ServiceObject>(name: string, callerId?: string): T;
  /** Call an exposed service method the way a browser would. */
  callExposed(
    service: string,
    method: string,
    params?: unknown,
  ): Promise<unknown>;
  /** Send an HTTP request to the plugin's routes (path relative to /routes). */
  request(
    method: string,
    path: string,
    body?: unknown,
    pluginId?: string,
  ): Promise<Response>;
  toggle(threadId: string, enabled: boolean, pluginId?: string): Promise<void>;
  /** Turn the toggle on or off for sessions without a choice. */
  toggleDefault(enabled: boolean, pluginId?: string): Promise<void>;
  statuses(pluginId?: string): Promise<Record<string, PluginSessionStatus>>;
  toasts(pluginId?: string): Json[];
  pushes(pluginId?: string): Json[];
  logs(
    pluginId?: string,
  ): Array<{ level: string; source: string; message: string }>;
  state(pluginId?: string): Promise<string>;
  /** Wait until every queued event has been delivered. */
  flush(): Promise<void>;
  dispose(): Promise<void>;
}

const FAKES_ID = "test.fakes";

export async function createTestHarness(
  definition: PluginDefinition<any>,
  options: TestHarnessOptions = {},
): Promise<TestHarness> {
  const pluginId = options.id ?? "test-plugin";
  const homePath =
    options.home?.path ??
    (await mkdtemp(join(tmpdir(), "codex-deck-plugin-test-")));
  const ownsHome = !options.home?.path;
  const home: PluginHomeInfo = {
    id: options.home?.id ?? "main",
    path: homePath,
    label: options.home?.label ?? "Test home",
    isMain: options.home?.isMain ?? true,
  };
  const fakes = Object.entries(options.services ?? {}).map(([name, value]) =>
    typeof value === "object" && value !== null && "impl" in value
      ? {
          name,
          impl: (value as FakeService).impl,
          expose: (value as FakeService).expose,
        }
      : { name, impl: value as ServiceImpl, expose: undefined },
  );
  const manifest = (id: string, name: string) => ({
    id,
    uuid: randomUUID(),
    name,
    version: "0.0.0",
    description: name,
  });
  const host = new PluginHost({
    home,
    deckDir: join(homePath, "codex-deck"),
    packages: false,
    watch: false,
    runnerLock: false,
    runner: options.runner !== false,
    global: {
      deckDir: join(homePath, "codex-deck", "global"),
      runner: options.globalRunner ?? options.runner !== false,
    },
    now: options.now,
    timing: { retryBaseMs: 10, retryMaxMs: 50, ...options.timing },
    builtins: [
      {
        manifest: manifest(FAKES_ID, "Test services"),
        canDisable: false,
        defaultEnabled: true,
        hasClient: false,
        definition: {
          provides: fakes.map((fake) => fake.name),
          apply(ctx) {
            for (const fake of fakes)
              ctx.provide(fake.name, fake.impl, { expose: fake.expose });
          },
        },
      },
      ...(options.plugins ?? []).map((plugin) => ({
        manifest: manifest(plugin.id, plugin.id),
        canDisable: true,
        defaultEnabled: true,
        hasClient: false,
        definition: plugin.definition,
      })),
      {
        manifest: manifest(pluginId, pluginId),
        canDisable: true,
        defaultEnabled: true,
        hasClient: false,
        definition,
        source: options.builtin ? "builtin" : "package",
      },
    ],
  });
  if (options.config !== undefined)
    await host.registry.setConfig(pluginId, options.config);
  const events: PluginEvent[] = [];
  const originalPublish = host.bus.publish.bind(host.bus);
  host.bus.publish = ((
    name: string,
    payload: unknown,
    publishOptions?: object,
  ) => {
    const event = originalPublish(name, payload, publishOptions as never);
    events.push(event);
    return event;
  }) as typeof host.bus.publish;
  await host.start();
  await host.reconcile();
  await host.bus.idle();

  const byPlugin = (name: string, id: string) =>
    events
      .filter(
        (event) =>
          event.name === name &&
          (event.payload as { pluginId?: string }).pluginId === id,
      )
      .map((event) => event.payload as Json);

  return {
    host,
    pluginId,
    home,
    events,
    publish: (name, payload, publishOptions) =>
      host.bus.publish(name, payload, {
        threadId:
          publishOptions?.threadId ??
          ((payload as { threadId?: unknown })?.threadId as
            | string
            | undefined) ??
          null,
        to: publishOptions?.to ?? null,
      }),
    transform: (name, value) => host.bus.transform(name, value),
    veto: (name, payload) => host.bus.veto(name, payload),
    service: <T>(name: string, callerId = "test-caller") => {
      const service = host.services.resolve(name, {
        kind: "plugin",
        pluginId: callerId,
      });
      if (!service)
        throw new PluginError(
          "service-unavailable",
          `Service ${name} is not available.`,
        );
      return service as T;
    },
    callExposed: (service, method, params) =>
      host.services.callExposed(service, method, params, {
        kind: "browser",
        pluginId,
      }),
    request: (method, path, body, id = pluginId) =>
      host.fetchRoute(
        id,
        new Request(
          `http://plugin.test${path.startsWith("/") ? path : `/${path}`}`,
          {
            method,
            ...(body === undefined
              ? {}
              : {
                  body: JSON.stringify(body),
                  headers: { "content-type": "application/json" },
                }),
          },
        ),
      ),
    toggle: (threadId, enabled, id = pluginId) =>
      host.ui.setToggle(id, threadId, enabled),
    toggleDefault: (enabled, id = pluginId) =>
      host.ui.setToggleDefault(id, enabled),
    statuses: (id = pluginId) => host.ui.statuses(id),
    toasts: (id = pluginId) => byPlugin("ui/toast", id),
    pushes: (id = pluginId) => byPlugin("ui/push", id),
    logs: (id = pluginId) =>
      host.logs.list(id).entries.map(({ level, source, message }) => ({
        level,
        source,
        message,
      })),
    state: async (id = pluginId) =>
      (await host.snapshot()).plugins.find((plugin) => plugin.info.id === id)
        ?.state.kind ?? "missing",
    flush: async () => {
      for (let round = 0; round < 3; round++) {
        await host.bus.idle();
        await new Promise((resolve) => setImmediate(resolve));
      }
    },
    dispose: async () => {
      await host.stop();
      if (ownsHome) {
        // On Windows a just-closed child process can still hold its cwd open.
        await rm(homePath, { recursive: true, force: true, maxRetries: 5 });
      }
    },
  };
}

/** Alias used in the plugin authoring guide. */
export const createTestContext = createTestHarness;
