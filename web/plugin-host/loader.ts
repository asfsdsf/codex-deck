/**
 * Loads client modules. Built-ins come from a provided map of dynamic
 * imports; package modules are fetched as JSON through the transport (so
 * they work over the remote relay) and imported from a Blob URL. Modules and
 * assets are cached in memory by home, plugin and revision.
 */
import type { ClientModule, PluginSnapshot } from "../../plugin-sdk";
import type {
  PluginAssetResponse,
  PluginClientModuleResponse,
} from "../../api/plugins/http-types";

export type BuiltinClientModules = Record<
  string,
  () => Promise<{ default: ClientModule }>
>;

/** Where package code comes from (the plugin HTTP API of one home). */
export interface PluginModuleSource {
  client(pluginId: string): Promise<PluginClientModuleResponse>;
  asset(pluginId: string, path: string): Promise<PluginAssetResponse>;
}

export interface PluginModuleLoaderOptions {
  homeId: string;
  source: PluginModuleSource;
  /** Defaults to dynamic `import()`. */
  importModule?: (url: string) => Promise<unknown>;
  createObjectUrl?: (blob: Blob) => string;
  revokeObjectUrl?: (url: string) => void;
  /** Defaults to one cache shared by every loader of the page. */
  cache?: PluginModuleCache;
}

export type PluginModuleCache = Map<string, Promise<unknown>>;

const MAX_MODULE_CACHE_ENTRIES = 256;
const MAX_MODULE_CACHE_WEIGHT = 32 * 1024 * 1024;
const sharedCache: PluginModuleCache = new Map();
const cacheWeights = new WeakMap<PluginModuleCache, Map<string, number>>();

function getCacheWeights(cache: PluginModuleCache): Map<string, number> {
  let weights = cacheWeights.get(cache);
  if (!weights) {
    weights = new Map();
    cacheWeights.set(cache, weights);
  }
  return weights;
}

function moduleCacheWeight(key: string, value?: unknown): number {
  const base64 =
    value && typeof value === "object" && "base64" in value
      ? (value as { base64?: unknown }).base64
      : null;
  return key.length * 2 + (typeof base64 === "string" ? base64.length : 0);
}

export function createPluginModuleCache(): PluginModuleCache {
  return new Map();
}

/** The `//# sourceURL` of a plugin file, shown in devtools and stacks. */
export function pluginSourceUrl(
  homeId: string,
  pluginId: string,
  path = "client.mjs",
): string {
  const file = path
    .split("/")
    .filter(Boolean)
    .map(encodeURIComponent)
    .join("/");
  return `deck-plugin://${encodeURIComponent(homeId)}/${encodeURIComponent(pluginId)}/${file}`;
}

/**
 * The revision a client instance is keyed by: the client module's hash plus
 * the package hash, so lazily loaded assets reload too.
 */
export function pluginClientRevision(snapshot: PluginSnapshot): string {
  const rev =
    snapshot.info.source === "builtin"
      ? `builtin@${snapshot.info.hash}`
      : `${snapshot.clientRev ?? ""}@${snapshot.info.hash}`;
  // What it replaces decides what it registers.
  return snapshot.info.replaces?.length
    ? `${rev}+${snapshot.info.replaces.join("+")}`
    : rev;
}

export function decodeBase64(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++)
    bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** Accept `export default { apply }` (or a bare module with `apply`). */
export function toClientModule(value: unknown, pluginId: string): ClientModule {
  const candidate =
    value && typeof value === "object" && "default" in value
      ? (value as { default: unknown }).default
      : value;
  if (
    !candidate ||
    (typeof candidate !== "object" && typeof candidate !== "function") ||
    typeof (candidate as ClientModule).apply !== "function"
  )
    throw new Error(
      `The client module of ${pluginId} must export default { apply(ctx) }.`,
    );
  return candidate as ClientModule;
}

function defaultImport(url: string): Promise<unknown> {
  return import(/* @vite-ignore */ url);
}

export class PluginModuleLoader {
  readonly homeId: string;
  private readonly source: PluginModuleSource;
  private readonly importModule: (url: string) => Promise<unknown>;
  private readonly createObjectUrl: (blob: Blob) => string;
  private readonly revokeObjectUrl: (url: string) => void;
  private readonly cache: PluginModuleCache;

  constructor(options: PluginModuleLoaderOptions) {
    this.homeId = options.homeId;
    this.source = options.source;
    this.importModule = options.importModule ?? defaultImport;
    this.createObjectUrl =
      options.createObjectUrl ?? ((blob) => URL.createObjectURL(blob));
    this.revokeObjectUrl =
      options.revokeObjectUrl ?? ((url) => URL.revokeObjectURL(url));
    this.cache = options.cache ?? sharedCache;
  }

  /** The client module of a plugin, or null when it has none. */
  async loadClient(
    snapshot: PluginSnapshot,
    builtins: BuiltinClientModules,
  ): Promise<ClientModule | null> {
    const { id } = snapshot.info;
    if (snapshot.info.source === "builtin") {
      const load = builtins[id];
      return load ? toClientModule(await load(), id) : null;
    }
    if (!snapshot.hasClient) return null;
    const rev = snapshot.clientRev ?? snapshot.info.hash;
    this.dropOtherRevisions(id, rev, pluginClientRevision(snapshot));
    const module = await this.cached(["client", id, rev], async () => {
      const response = await this.source.client(id);
      return this.importCode(response.code, pluginSourceUrl(this.homeId, id));
    });
    return toClientModule(module, id);
  }

  /** An asset file as delivered by the server (cached per revision). */
  fetchAsset(
    pluginId: string,
    rev: string,
    path: string,
  ): Promise<PluginAssetResponse> {
    return this.cached(["asset", pluginId, rev, path], () =>
      this.source.asset(pluginId, path),
    );
  }

  async assetText(
    pluginId: string,
    rev: string,
    path: string,
  ): Promise<string> {
    const asset = await this.fetchAsset(pluginId, rev, path);
    return new TextDecoder().decode(decodeBase64(asset.base64));
  }

  /** A new blob URL for an asset; the caller revokes it. */
  async assetUrl(pluginId: string, rev: string, path: string): Promise<string> {
    const asset = await this.fetchAsset(pluginId, rev, path);
    return this.createObjectUrl(
      new Blob([decodeBase64(asset.base64)], {
        type: asset.mime || "application/octet-stream",
      }),
    );
  }

  /** Import a self-contained ES module asset. */
  importAsset<T = unknown>(
    pluginId: string,
    rev: string,
    path: string,
  ): Promise<T> {
    return this.cached(["module", pluginId, rev, path], async () => {
      const code = await this.assetText(pluginId, rev, path);
      return this.importCode(
        code,
        pluginSourceUrl(this.homeId, pluginId, path),
      );
    }) as Promise<T>;
  }

  revoke(url: string): void {
    this.revokeObjectUrl(url);
  }

  private async importCode(code: string, sourceUrl: string): Promise<unknown> {
    const url = this.createObjectUrl(
      new Blob([`${code}\n//# sourceURL=${sourceUrl}\n`], {
        type: "text/javascript",
      }),
    );
    try {
      return await this.importModule(url);
    } finally {
      // The module is evaluated (or failed); its URL is no longer needed.
      this.revokeObjectUrl(url);
    }
  }

  /** Failed loads are evicted so a later attempt retries. */
  private cached<T>(parts: string[], load: () => Promise<T>): Promise<T> {
    const key = [this.homeId, ...parts].join("\u0000");
    const weights = getCacheWeights(this.cache);
    let entry = this.cache.get(key) as Promise<T> | undefined;
    if (entry) {
      this.cache.delete(key);
      this.cache.set(key, entry);
      return entry;
    }

    entry = load();
    this.cache.set(key, entry);
    weights.set(key, moduleCacheWeight(key));
    while (this.cache.size > MAX_MODULE_CACHE_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
      weights.delete(oldest);
    }
    entry.then(
      (value) => {
        if (this.cache.get(key) !== entry) return;
        weights.set(key, moduleCacheWeight(key, value));
        let totalWeight = 0;
        for (const weight of weights.values()) totalWeight += weight;
        while (
          this.cache.size > MAX_MODULE_CACHE_ENTRIES ||
          totalWeight > MAX_MODULE_CACHE_WEIGHT
        ) {
          const oldest = this.cache.keys().next().value;
          if (oldest === undefined) break;
          this.cache.delete(oldest);
          totalWeight -= weights.get(oldest) ?? 0;
          weights.delete(oldest);
        }
      },
      () => {},
    );
    entry.catch(() => {
      if (this.cache.get(key) === entry) {
        this.cache.delete(key);
        weights.delete(key);
      }
    });
    return entry;
  }

  /** Forget a plugin's older client module and asset revisions. */
  private dropOtherRevisions(
    pluginId: string,
    clientRev: string,
    assetRev: string,
  ): void {
    for (const key of [...this.cache.keys()]) {
      const [homeId, kind, id, rev] = key.split("\u0000");
      if (homeId !== this.homeId || id !== pluginId) continue;
      if (kind === "client" ? rev !== clientRev : rev !== assetRev) {
        this.cache.delete(key);
        getCacheWeights(this.cache).delete(key);
      }
    }
  }
}
