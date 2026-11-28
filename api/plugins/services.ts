import { PluginError, toPluginError } from "./errors";
import type {
  Disposer,
  PluginCaller,
  ProvideOptions,
  ServiceImpl,
  ServiceObject,
} from "./types";

interface Provider {
  name: string;
  pluginId: string;
  impl: ServiceImpl;
  expose: Set<string>;
  /** Identity of this registration; a new registration is a new provider. */
  token: symbol;
  facades: Map<string, ServiceObject>;
}

export interface ServiceListing {
  name: string;
  pluginId: string;
  expose: string[];
}

const callerKey = (caller: PluginCaller) =>
  `${caller.kind}:${caller.pluginId ?? ""}`;

/**
 * Named services. Consumers receive a proxy facade: once its provider is gone,
 * every call fails with `service-unavailable`, and thrown values become
 * PluginErrors so codes survive across plugins.
 */
export class ServiceRegistry {
  private providers = new Map<string, Provider>();
  private listeners = new Set<(names: string[]) => void>();
  constructor(
    private onError?: (info: {
      pluginId: string;
      service: string;
      method: string;
      error: unknown;
    }) => void,
  ) {}

  register(
    pluginId: string,
    name: string,
    impl: ServiceImpl,
    options: ProvideOptions = {},
  ): Disposer {
    if (!/^[A-Za-z][A-Za-z0-9._-]{0,127}$/.test(name))
      throw new PluginError("invalid-input", `Invalid service name ${name}.`);
    if (
      typeof impl !== "function" &&
      (impl === null || typeof impl !== "object")
    )
      throw new PluginError(
        "invalid-input",
        `Service ${name} must be an object or a caller factory.`,
      );
    const existing = this.providers.get(name);
    if (existing)
      throw new PluginError(
        "conflict",
        `Service ${name} is already provided by ${existing.pluginId}.`,
      );
    const provider: Provider = {
      name,
      pluginId,
      impl,
      expose: new Set(options.expose ?? []),
      token: Symbol(name),
      facades: new Map(),
    };
    this.providers.set(name, provider);
    this.notify([name]);
    return () => {
      if (this.providers.get(name)?.token !== provider.token) return;
      this.providers.delete(name);
      provider.facades.clear();
      this.notify([name]);
    };
  }

  has(name: string): boolean {
    return this.providers.has(name);
  }

  providerOf(name: string): string | null {
    return this.providers.get(name)?.pluginId ?? null;
  }

  /** Opaque identity of the current provider (changes on every re-registration). */
  tokenOf(name: string): symbol | null {
    return this.providers.get(name)?.token ?? null;
  }

  list(): ServiceListing[] {
    return [...this.providers.values()]
      .map((provider) => ({
        name: provider.name,
        pluginId: provider.pluginId,
        expose: [...provider.expose].sort(),
      }))
      .sort((left, right) => left.name.localeCompare(right.name));
  }

  /** A facade bound to the current provider, or undefined when none exists. */
  resolve(name: string, caller: PluginCaller): ServiceObject | undefined {
    const provider = this.providers.get(name);
    if (!provider) return undefined;
    const key = callerKey(caller);
    let facade = provider.facades.get(key);
    if (!facade) {
      facade = this.facade(provider, caller);
      provider.facades.set(key, facade);
    }
    return facade;
  }

  /** Browser entry point: only methods listed in `expose` are callable. */
  async callExposed(
    name: string,
    method: string,
    params: unknown,
    caller: PluginCaller,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const provider = this.providers.get(name);
    if (!provider)
      throw new PluginError(
        "service-unavailable",
        `Service ${name} is not available.`,
      );
    if (!provider.expose.has(method))
      throw new PluginError(
        "not-permitted",
        `Service ${name} does not expose ${method}.`,
      );
    const facade = this.resolve(name, caller)!;
    const fn = facade[method];
    if (typeof fn !== "function")
      throw new PluginError("not-found", `${name}.${method} is not a method.`);
    signal?.throwIfAborted();
    return await (fn as (params: unknown, options: object) => unknown)(params, {
      signal,
      caller,
    });
  }

  subscribe(listener: (names: string[]) => void): Disposer {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(names: string[]) {
    for (const listener of [...this.listeners]) {
      try {
        listener(names);
      } catch {
        /* Listeners belong to the host; never let them break registration. */
      }
    }
  }

  private facade(provider: Provider, caller: PluginCaller): ServiceObject {
    const target =
      typeof provider.impl === "function"
        ? (provider.impl as (caller: PluginCaller) => ServiceObject)(caller)
        : provider.impl;
    if (!target || typeof target !== "object")
      throw new PluginError(
        "internal",
        `Service ${provider.name} factory returned no object.`,
      );
    const live = () =>
      this.providers.get(provider.name)?.token === provider.token;
    const wrapped = new Map<PropertyKey, unknown>();
    return new Proxy(target, {
      get: (object, property, receiver) => {
        const value = Reflect.get(object, property, receiver);
        if (typeof value !== "function" || typeof property === "symbol")
          return value;
        if (!wrapped.has(property))
          wrapped.set(property, (...args: unknown[]) => {
            if (!live())
              return Promise.reject(
                new PluginError(
                  "service-unavailable",
                  `Service ${provider.name} is no longer available.`,
                ),
              );
            const report = (error: unknown) => {
              const value = toPluginError(error);
              if (value.code === "internal")
                this.onError?.({
                  pluginId: provider.pluginId,
                  service: provider.name,
                  method: String(property),
                  error,
                });
              return value;
            };
            try {
              const result = (value as (...input: unknown[]) => unknown).apply(
                object,
                args,
              );
              return result instanceof Promise
                ? result.catch((error) => {
                    throw report(error);
                  })
                : result;
            } catch (error) {
              throw report(error);
            }
          });
        return wrapped.get(property);
      },
    }) as ServiceObject;
  }
}
