/**
 * Plugin composition: how patch files and the Plugins window's choices turn
 * the installed plugins into the ones that run. Pure and browser-safe; the
 * host, `--dump-plugins` and the Plugins window's editor share it.
 *
 * Layers, lowest first: a plugin's own default, the registry (what the
 * Plugins window saved), the patch file shared by every home, the home's
 * patch file.
 */
import { blockedPlugins, type DependencyCandidate } from "./dependencies";
import { PluginError } from "./errors";
import { isValidPluginId } from "./manifest";
import type { Json, PluginScope } from "./types";

export const PLUGIN_PATCH_FILE = "plugins.patch.jsonc";
export const PLUGIN_PATCH_MAX_BYTES = 256 * 1024;

/**
 * Built-ins that always run as shipped: the services every plugin stands on,
 * and the Plugins window, which undoes a bad customization.
 */
export const PROTECTED_PLUGINS: ReadonlySet<string> = new Set([
  "codex-deck.core",
  "codex-deck.manager",
]);

export interface PluginPatch {
  enabled?: boolean;
  /** JSON merge patch (RFC 7396) over the saved configuration. */
  config?: Json;
  /** The plugin that runs instead of this one; null keeps this one. */
  replaceWith?: string | null;
}

/** Changes to one UI contribution, named `<kind>:<plugin id>/<id>`. */
export interface UiPatch {
  hidden?: boolean;
  order?: number;
  priority?: number;
  title?: string;
}

export interface PluginPatchDocument {
  plugins: Record<string, PluginPatch>;
  ui: Record<string, UiPatch>;
}

export interface PluginPatchLayer {
  scope: PluginScope;
  file: string;
  patch: PluginPatchDocument;
}

export const EMPTY_PATCH: PluginPatchDocument = { plugins: {}, ui: {} };

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const invalid = (message: string) => new PluginError("invalid-input", message);

/** JSON with comments and trailing commas, as plain JSON of the same length. */
export function stripJsonComments(text: string): string {
  const out = text.split("");
  const blank = (from: number, to: number) => {
    for (let index = from; index < to; index++)
      if (out[index] !== "\n" && out[index] !== "\r") out[index] = " ";
  };
  let comma = -1;
  for (let index = 0; index < text.length; ) {
    const char = text[index];
    if (char === '"') {
      index++;
      while (index < text.length && text[index] !== '"')
        index += text[index] === "\\" ? 2 : 1;
      index++;
      comma = -1;
    } else if (text.startsWith("//", index)) {
      let end = index;
      while (end < text.length && text[end] !== "\n") end++;
      blank(index, end);
      index = end;
    } else if (text.startsWith("/*", index)) {
      const close = text.indexOf("*/", index + 2);
      if (close < 0) throw invalid("A /* comment is not closed.");
      blank(index, close + 2);
      index = close + 2;
    } else {
      if (char === ",") comma = index;
      else if ((char === "}" || char === "]") && comma >= 0) {
        out[comma] = " ";
        comma = -1;
      } else if (!/\s/.test(char)) comma = -1;
      index++;
    }
  }
  return out.join("");
}

function onlyKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
  where: string,
): void {
  const unknown = Object.keys(value).filter((key) => !keys.includes(key));
  if (unknown.length)
    throw invalid(
      `${where} has unknown keys: ${unknown.join(", ")}. Supported keys are ${keys.join(", ")}.`,
    );
}

function readPluginPatch(value: unknown, where: string): PluginPatch {
  if (!isObject(value)) throw invalid(`${where} must be an object.`);
  onlyKeys(value, ["enabled", "config", "replaceWith"], where);
  const { enabled, config, replaceWith } = value;
  if (enabled !== undefined && typeof enabled !== "boolean")
    throw invalid(`${where}.enabled must be true or false.`);
  if (
    replaceWith !== undefined &&
    replaceWith !== null &&
    !isValidPluginId(replaceWith)
  )
    throw invalid(`${where}.replaceWith must be a plugin id or null.`);
  return {
    ...(enabled === undefined ? {} : { enabled }),
    ...(config === undefined ? {} : { config: config as Json }),
    ...(replaceWith === undefined ? {} : { replaceWith }),
  };
}

const UI_ADDRESS = /^[a-z][A-Za-z0-9.-]*:[a-z0-9][a-z0-9._-]*\/.+$/;

function readUiPatch(value: unknown, where: string): UiPatch {
  if (!isObject(value)) throw invalid(`${where} must be an object.`);
  onlyKeys(value, ["hidden", "order", "priority", "title"], where);
  const { hidden, order, priority, title } = value;
  if (hidden !== undefined && typeof hidden !== "boolean")
    throw invalid(`${where}.hidden must be true or false.`);
  for (const [name, number] of [
    ["order", order],
    ["priority", priority],
  ] as const)
    if (
      number !== undefined &&
      (typeof number !== "number" || !Number.isFinite(number))
    )
      throw invalid(`${where}.${name} must be a number.`);
  if (title !== undefined && (typeof title !== "string" || !title.trim()))
    throw invalid(`${where}.title must be nonempty text.`);
  return value as UiPatch;
}

/** Parse a patch file. Throws `invalid-input` naming the first problem. */
export function parsePluginPatch(text: string): PluginPatchDocument {
  if (text.length > PLUGIN_PATCH_MAX_BYTES)
    throw invalid("A plugin patch file can be at most 256 KiB.");
  const plain = stripJsonComments(text.replace(/^\uFEFF/, ""));
  if (!plain.trim()) return EMPTY_PATCH;
  let value: unknown;
  try {
    value = JSON.parse(plain);
  } catch (error) {
    throw invalid(
      `Not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!isObject(value)) throw invalid("A plugin patch must be an object.");
  onlyKeys(value, ["plugins", "ui"], "The patch");
  const plugins: Record<string, PluginPatch> = {};
  const ui: Record<string, UiPatch> = {};
  for (const name of ["plugins", "ui"] as const)
    if (value[name] !== undefined && !isObject(value[name]))
      throw invalid(`${name} must be an object.`);
  for (const [id, patch] of Object.entries(value.plugins ?? {})) {
    if (!isValidPluginId(id)) throw invalid(`"${id}" is not a plugin id.`);
    plugins[id] = readPluginPatch(patch, `plugins["${id}"]`);
  }
  for (const [address, patch] of Object.entries(value.ui ?? {})) {
    if (!UI_ADDRESS.test(address))
      throw invalid(
        `"${address}" does not name a UI contribution (<kind>:<plugin id>/<id>).`,
      );
    ui[address] = readUiPatch(patch, `ui["${address}"]`);
  }
  return { plugins, ui };
}

/** RFC 7396: objects merge, null removes, anything else replaces. */
export function mergeConfig(
  base: Json | undefined,
  patch: Json | undefined,
): Json | undefined {
  if (patch === undefined) return base;
  if (!isObject(patch)) return patch;
  const result: Record<string, unknown> = isObject(base) ? { ...base } : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete result[key];
    else {
      const merged = mergeConfig(
        Object.prototype.hasOwnProperty.call(result, key)
          ? (result[key] as Json)
          : undefined,
        value as Json,
      );
      Object.defineProperty(result, key, {
        value: merged,
        configurable: true,
        enumerable: true,
        writable: true,
      });
    }
  }
  return result as Json;
}

export interface CompositionPlugin extends DependencyCandidate {
  canDisable: boolean;
  /** Its own choice, before patches (`enabled` of the candidate). */
  enabled: boolean;
  /** The replacement picked in the Plugins window. */
  replacedBy?: string | null;
  /** Its code cannot stand in now: it did not load or gave up starting. */
  broken?: string | null;
}

export interface CompositionProblem {
  pluginId: string;
  message: string;
}

/** Which patch file fixed a value, so the Plugins window cannot change it. */
export interface PluginPins {
  enabled?: string;
  replaceWith?: string;
  config?: string[];
}

export interface PluginComposition {
  /** Each plugin's own enablement, whether or not it is replaced. */
  own: Map<string, boolean>;
  /** `own`, with every replaced plugin counted as present. */
  enabled: Map<string, boolean>;
  blocked: Set<string>;
  /** Replaced plugin id -> the plugin that runs instead. */
  replaced: Map<string, string>;
  pins: Map<string, PluginPins>;
  /** Merge patches over saved configuration, lowest layer first. */
  config: Map<string, Json[]>;
  ui: Record<string, UiPatch>;
  problems: CompositionProblem[];
  /** The dependency candidates as composed. */
  candidates: DependencyCandidate[];
}

export function composePlugins(
  plugins: readonly CompositionPlugin[],
  layers: readonly PluginPatchLayer[],
): PluginComposition {
  const byId = new Map(plugins.map((plugin) => [plugin.id, plugin]));
  const own = new Map(plugins.map((plugin) => [plugin.id, plugin.enabled]));
  const wanted = new Map<string, string>();
  const pins = new Map<string, PluginPins>();
  const config = new Map<string, Json[]>();
  const ui: Record<string, UiPatch> = {};
  const problems: CompositionProblem[] = [];
  const pin = (id: string) => {
    let value = pins.get(id);
    if (!value) pins.set(id, (value = {}));
    return value;
  };

  for (const plugin of plugins)
    if (plugin.replacedBy) wanted.set(plugin.id, plugin.replacedBy);
  for (const { file, patch } of layers) {
    for (const [id, change] of Object.entries(patch.plugins)) {
      const plugin = byId.get(id);
      if (!plugin) {
        problems.push({
          pluginId: id,
          message: `${file} changes ${id}, which is not installed.`,
        });
        continue;
      }
      if (change.enabled !== undefined) {
        if (!change.enabled && !plugin.canDisable)
          problems.push({
            pluginId: id,
            message: `${plugin.name} is required; ${file} cannot disable it.`,
          });
        else {
          own.set(id, change.enabled);
          pin(id).enabled = file;
        }
      }
      if (change.config !== undefined) {
        config.set(id, [...(config.get(id) ?? []), change.config]);
        const pinned = pin(id);
        pinned.config = [...(pinned.config ?? []), file];
      }
      if (change.replaceWith !== undefined) {
        pin(id).replaceWith = file;
        if (change.replaceWith === null) wanted.delete(id);
        else wanted.set(id, change.replaceWith);
      }
    }
    for (const [address, change] of Object.entries(patch.ui))
      ui[address] = { ...ui[address], ...change };
  }

  const replaced = new Map<string, string>();
  const reject = (id: string, message: string) => {
    replaced.delete(id);
    problems.push({ pluginId: id, message });
  };
  for (const [id, by] of wanted) {
    const plugin = byId.get(id)!;
    const stand = byId.get(by);
    const keeps = `${plugin.name} keeps running`;
    if (PROTECTED_PLUGINS.has(id))
      reject(id, `${plugin.name} cannot be replaced.`);
    else if (by === id) reject(id, `${plugin.name} cannot replace itself.`);
    else if (!stand) reject(id, `${keeps}: ${by} is not installed.`);
    else if (wanted.has(by))
      reject(id, `${keeps}: ${stand.name} is itself replaced.`);
    else if (!own.get(by)) reject(id, `${keeps}: ${stand.name} is disabled.`);
    else if (stand.broken)
      reject(id, `${keeps}: ${stand.name} failed (${stand.broken}).`);
    else replaced.set(id, by);
  }

  // A replacement blocked by its own dependencies gives its place back, which
  // can change what else is blocked.
  for (;;) {
    const candidates = plugins.map(
      (plugin): DependencyCandidate => ({
        ...plugin,
        // Whoever needs a replaced plugin is served by its replacement.
        enabled: replaced.has(plugin.id) || (own.get(plugin.id) ?? false),
        dependencies: replaced.has(plugin.id) ? [] : plugin.dependencies,
      }),
    );
    const blocked = blockedPlugins(candidates);
    const failed = [...replaced].filter(([, by]) => blocked.has(by));
    if (!failed.length)
      return {
        own,
        enabled: new Map(
          candidates.map((candidate) => [candidate.id, candidate.enabled]),
        ),
        blocked,
        replaced,
        pins,
        config,
        ui,
        problems,
        candidates,
      };
    for (const [id, by] of failed)
      reject(
        id,
        `${byId.get(id)!.name} keeps running: the dependencies of ${byId.get(by)!.name} are not met.`,
      );
  }
}
