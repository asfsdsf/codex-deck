/**
 * Per-home plugin registry: `<home>/codex-deck/plugin-registry.json`.
 *
 * Holds whether each plugin is enabled and its stored configuration. Several
 * processes may share one Codex home, so every write re-reads the file under a
 * directory lock and replaces it atomically.
 */
import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { PluginError } from "./errors";
import { withDirectoryLock, writeFileAtomic } from "./fs-lock";
import { isValidPluginId } from "./manifest";
import type {
  Disposer,
  Json,
  PluginHomeKind,
  PluginPackageOrigin,
} from "./types";

/** Kinds of home a plugin can be turned off for apart from `enabled`. */
export const PLUGIN_SWITCHABLE_HOMES: readonly PluginHomeKind[] = [
  "agent",
  "chat",
];

export interface PluginRegistryEntry {
  enabled?: boolean;
  config?: Json;
  /** Where the package was imported from (Git or a folder), when known. */
  origin?: PluginPackageOrigin;
  /** Agent homes and chat providers the plugin is turned off for. */
  disabledHomes?: PluginHomeKind[];
  /** The plugin chosen in the Plugins window to run instead of this one. */
  replacedBy?: string;
}

function readDisabledHomes(value: unknown): PluginHomeKind[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const kinds = PLUGIN_SWITCHABLE_HOMES.filter((kind) => value.includes(kind));
  return kinds.length ? kinds : undefined;
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 4096;
}

/** A stored origin, or undefined when it is missing or malformed. */
function readOrigin(value: unknown): PluginPackageOrigin | undefined {
  if (!isObject(value)) return undefined;
  if (value.kind === "path" && isText(value.path))
    return { kind: "path", path: value.path };
  if (value.kind === "git" && isText(value.url))
    return {
      kind: "git",
      url: value.url,
      ...(isText(value.ref) ? { ref: value.ref } : {}),
      ...(isText(value.directory) ? { directory: value.directory } : {}),
      ...(isText(value.commit) ? { commit: value.commit } : {}),
    };
  if (value.kind === "npm" && isText(value.spec))
    return {
      kind: "npm",
      spec: value.spec,
      ...(isText(value.registry) ? { registry: value.registry } : {}),
      ...(isText(value.directory) ? { directory: value.directory } : {}),
      ...(isText(value.version) ? { version: value.version } : {}),
    };
  return undefined;
}

type RawEntry = Record<string, unknown>;
interface RawDocument {
  [key: string]: unknown;
  plugins: Record<string, RawEntry>;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function requireId(id: string): void {
  if (!isValidPluginId(id)) {
    throw new PluginError("invalid-input", `Invalid plugin ID "${id}".`);
  }
}

function toJson(value: Json): Json {
  let text: string | undefined;
  try {
    text = JSON.stringify(value);
  } catch (error) {
    throw new PluginError(
      "invalid-input",
      `Plugin configuration must be JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (text === undefined) {
    throw new PluginError(
      "invalid-input",
      "Plugin configuration must be JSON.",
    );
  }
  return JSON.parse(text) as Json;
}

export class PluginRegistry {
  private readonly listeners = new Set<() => void>();

  constructor(readonly file: string) {}

  private async readDocument(): Promise<RawDocument> {
    let text: string;
    try {
      text = await readFile(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { plugins: {} };
      }
      throw new PluginError(
        "internal",
        `Could not read the plugin registry ${this.file}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new PluginError(
        "internal",
        `The plugin registry ${this.file} is not valid JSON.`,
      );
    }
    if (!isObject(parsed) || !isObject(parsed.plugins)) {
      throw new PluginError(
        "internal",
        `The plugin registry ${this.file} must be an object with a "plugins" object.`,
      );
    }
    for (const [id, entry] of Object.entries(parsed.plugins)) {
      if (
        !isValidPluginId(id) ||
        !isObject(entry) ||
        (entry.enabled !== undefined && typeof entry.enabled !== "boolean")
      ) {
        throw new PluginError(
          "internal",
          `The plugin registry ${this.file} has an invalid entry for "${id}".`,
        );
      }
    }
    return parsed as RawDocument;
  }

  /** Read-modify-write under the cross-process lock; `mutate` returns whether it changed anything. */
  private async update(
    mutate: (plugins: Record<string, RawEntry>) => boolean,
  ): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    const changed = await withDirectoryLock(`${this.file}.lock`, async () => {
      const document = await this.readDocument();
      if (!mutate(document.plugins)) return false;
      await writeFileAtomic(
        this.file,
        `${JSON.stringify(document, null, 2)}\n`,
        0o600,
      );
      return true;
    });
    if (changed) this.notify();
  }

  private notify(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        // A failing listener must not break the writer or other listeners.
      }
    }
  }

  /** All entries. A missing file reads as empty; a corrupt one throws `internal`. */
  async read(): Promise<Record<string, PluginRegistryEntry>> {
    const { plugins } = await this.readDocument();
    const result: Record<string, PluginRegistryEntry> = {};
    for (const [id, entry] of Object.entries(plugins)) {
      const origin = readOrigin(entry.origin);
      const disabledHomes = readDisabledHomes(entry.disabledHomes);
      result[id] = {
        ...(entry.enabled === undefined
          ? {}
          : { enabled: entry.enabled as boolean }),
        ...(entry.config === undefined ? {} : { config: entry.config as Json }),
        ...(origin ? { origin } : {}),
        ...(disabledHomes ? { disabledHomes } : {}),
        ...(isValidPluginId(entry.replacedBy)
          ? { replacedBy: entry.replacedBy }
          : {}),
      };
    }
    return result;
  }

  /** Turn a plugin on or off for agent homes or chat providers. */
  async setHomeEnabled(
    id: string,
    kind: PluginHomeKind,
    enabled: boolean,
  ): Promise<void> {
    requireId(id);
    if (!PLUGIN_SWITCHABLE_HOMES.includes(kind))
      throw new PluginError(
        "invalid-input",
        "Only agent homes and chat providers are turned on and off apart.",
      );
    await this.update((plugins) => {
      const entry = plugins[id];
      const current = readDisabledHomes(entry?.disabledHomes) ?? [];
      const next = PLUGIN_SWITCHABLE_HOMES.filter((other) =>
        other === kind ? !enabled : current.includes(other),
      );
      if (next.join() === current.join()) return false;
      const rest = { ...entry };
      if (next.length) rest.disabledHomes = next;
      else delete rest.disabledHomes;
      if (Object.keys(rest).length) plugins[id] = rest;
      else delete plugins[id];
      return true;
    });
  }

  async setEnabled(id: string, enabled: boolean): Promise<void> {
    requireId(id);
    await this.update((plugins) => {
      const entry = plugins[id];
      if (entry?.enabled === enabled) return false;
      plugins[id] = { ...entry, enabled };
      return true;
    });
  }

  /** Set several plugins in one write. */
  async setEnabledMany(
    ids: readonly string[],
    enabled: boolean,
  ): Promise<void> {
    ids.forEach(requireId);
    await this.update((plugins) => {
      let changed = false;
      for (const id of ids) {
        const entry = plugins[id];
        if (entry?.enabled === enabled) continue;
        plugins[id] = { ...entry, enabled };
        changed = true;
      }
      return changed;
    });
  }

  /** Choose the plugin that runs instead of this one; `null` clears it. */
  async setReplacement(id: string, by: string | null): Promise<void> {
    requireId(id);
    if (by !== null) requireId(by);
    await this.update((plugins) => {
      const entry = plugins[id];
      if ((entry?.replacedBy ?? null) === by) return false;
      const rest = { ...entry };
      if (by === null) delete rest.replacedBy;
      else rest.replacedBy = by;
      if (Object.keys(rest).length) plugins[id] = rest;
      else delete plugins[id];
      return true;
    });
  }

  async getConfig(id: string): Promise<Json | undefined> {
    requireId(id);
    return (await this.read())[id]?.config;
  }

  /** Store the configuration; `null` removes it. */
  async setConfig(
    id: string,
    config: Json | null,
    expected?: Json | null,
  ): Promise<void> {
    requireId(id);
    const value = config === null ? undefined : toJson(config);
    await this.update((plugins) => {
      const entry = plugins[id];
      if (
        expected !== undefined &&
        JSON.stringify(entry?.config ?? null) !== JSON.stringify(expected)
      )
        throw new PluginError(
          "conflict",
          "The plugin settings changed. Review them again before applying.",
        );
      if (value === undefined) {
        if (!entry || entry.config === undefined) return false;
        const rest = { ...entry };
        delete rest.config;
        if (Object.keys(rest).length) plugins[id] = rest;
        else delete plugins[id];
        return true;
      }
      plugins[id] = { ...entry, config: value };
      return true;
    });
  }

  /** Remember where the package was imported from; `null` forgets it. */
  async setOrigin(
    id: string,
    origin: PluginPackageOrigin | null,
  ): Promise<void> {
    requireId(id);
    const value = origin === null ? undefined : readOrigin(origin);
    await this.update((plugins) => {
      const entry = plugins[id];
      if (JSON.stringify(entry?.origin) === JSON.stringify(value)) return false;
      const rest = { ...entry };
      if (value === undefined) delete rest.origin;
      else rest.origin = value;
      if (Object.keys(rest).length) plugins[id] = rest;
      else delete plugins[id];
      return true;
    });
  }

  async remove(id: string): Promise<void> {
    requireId(id);
    await this.update((plugins) => {
      if (!Object.hasOwn(plugins, id)) return false;
      delete plugins[id];
      return true;
    });
  }

  /** Called after this process changes the registry. */
  subscribe(listener: () => void): Disposer {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
