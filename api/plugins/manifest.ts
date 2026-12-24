/**
 * `plugin.json` validation. The manifest carries package metadata only; every
 * contribution is registered in code by the server or client module.
 */
import { PluginError } from "./errors";
import { VersionRangeError, parseVersionRange } from "./semver";
import {
  PLUGIN_HOME_KINDS,
  type PluginDependency,
  type PluginHomeKind,
  type PluginManifest,
  type PluginPackageSource,
} from "./types";

/** Lowercase letters, digits, dots, underscores and hyphens; 1 to 64 characters. */
export const PLUGIN_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
/** Only plugins shipped with Codex Deck may use this ID prefix. */
export const BUILTIN_PLUGIN_ID_PREFIX = "codex-deck.";
export const PLUGIN_MANIFEST_FILE = "plugin.json";
export const PLUGIN_MANIFEST_MAX_BYTES = 128 * 1024;

const MANIFEST_KEYS = [
  "id",
  "uuid",
  "name",
  "version",
  "description",
  "author",
  "dependencies",
  "server",
  "client",
  "homes",
  "replaces",
] as const;

const DEPENDENCY_KEYS = [
  "uuid",
  "name",
  "version",
  "git",
  "ref",
  "directory",
  "path",
  "toggle",
] as const;

export const PLUGIN_MAX_DEPENDENCIES = 32;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NIL_UUID = "00000000-0000-0000-0000-000000000000";
/** `https://…`, `ssh://…`, `git://…`, `file://…` or `user@host:path`. */
const GIT_URL_PATTERN =
  /^(?:(?:https?|ssh|git|file):\/\/\S+|[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:\S+)$/i;
/** Branch, tag or commit names: no spaces, no leading "-", no "..". */
const GIT_REF_PATTERN = /^(?!-)(?!.*\.\.)[A-Za-z0-9._\/-]{1,255}$/;

/** Package path segments that are never part of a plugin package. */
export const PLUGIN_PACKAGE_IGNORED_NAMES: ReadonlySet<string> = new Set([
  ".git",
  "node_modules",
  ".DS_Store",
]);

const SEMVER_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

export function isValidPluginId(id: unknown): id is string {
  return typeof id === "string" && PLUGIN_ID_PATTERN.test(id);
}

/** A UUID such as `3f2b8c1e-5d4a-4f6b-9c7e-1a2b3c4d5e6f` (not the nil UUID). */
export function isValidPluginUuid(value: unknown): value is string {
  return (
    typeof value === "string" && UUID_PATTERN.test(value) && value !== NIL_UUID
  );
}

export function isGitUrl(value: string): boolean {
  return (
    value.length <= 1024 &&
    !value.startsWith("-") &&
    !CONTROL_CHARACTERS.test(value) &&
    GIT_URL_PATTERN.test(value)
  );
}

export function isValidGitRef(value: string): boolean {
  return GIT_REF_PATTERN.test(value) && !value.endsWith("/");
}

/** A relative POSIX folder inside a repository; null when it is not one. */
export function normalizeRepositoryDirectory(value: string): string | null {
  if (
    value.length > 512 ||
    value.startsWith("/") ||
    value.includes("\\") ||
    CONTROL_CHARACTERS.test(value)
  )
    return null;
  const segments: string[] = [];
  for (const segment of value.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") return null;
    segments.push(segment);
  }
  return segments.join("/");
}

/** Whether a `path` source is absolute (`/…`, `~/…`, `C:\\…`). */
export function isAbsoluteSourcePath(path: string): boolean {
  return (
    path.startsWith("/") ||
    path === "~" ||
    path.startsWith("~/") ||
    /^[A-Za-z]:[\\/]/.test(path) ||
    path.startsWith("\\\\")
  );
}

/** The import source a dependency names, if any. */
export function dependencySource(
  dependency: PluginDependency,
): PluginPackageSource | null {
  if (dependency.git)
    return {
      kind: "git",
      url: dependency.git,
      ...(dependency.ref ? { ref: dependency.ref } : {}),
      ...(dependency.directory ? { directory: dependency.directory } : {}),
    };
  if (dependency.path) return { kind: "path", path: dependency.path };
  return null;
}

/**
 * Whether a source can be fetched: Git sources and absolute paths always;
 * a relative path only next to a known origin (a folder chosen in the
 * browser has none).
 */
export function canResolveSource(
  source: PluginPackageSource | null,
  origin: PluginPackageSource | null,
): boolean {
  if (!source) return false;
  if (source.kind === "git") return true;
  return isAbsoluteSourcePath(source.path) || origin !== null;
}

/** A short label for a source: `github.com/me/plugin @ v1.2 · plugins/a`. */
export function describeSource(source: PluginPackageSource): string {
  if (source.kind === "path") return source.path;
  const url = source.url
    .replace(/^[a-z+]+:\/\//i, "")
    .replace(/^[^@/]+@/, "")
    .replace(/\.git$/, "");
  // A pinned commit reads as its short form.
  const ref =
    source.ref && /^[0-9a-f]{40}$/i.test(source.ref)
      ? source.ref.slice(0, 7)
      : source.ref;
  return [ref ? `${url} @ ${ref}` : url, source.directory || null]
    .filter(Boolean)
    .join(" · ");
}

function invalid(field: string, message: string): PluginError {
  return new PluginError("invalid-input", message, { field });
}

function readText(
  source: Record<string, unknown>,
  field: string,
  maxLength: number,
): string {
  const value = source[field];
  if (typeof value !== "string" || !value.trim() || value.length > maxLength) {
    throw invalid(
      field,
      `Plugin manifest ${field} must be nonempty text of at most ${maxLength} characters.`,
    );
  }
  return value.trim();
}

function readEntryPath(
  source: Record<string, unknown>,
  field: "server" | "client",
): string | undefined {
  const value = source[field];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value || value.length > 512) {
    throw invalid(
      field,
      `Plugin manifest ${field} must be a package file path of at most 512 characters.`,
    );
  }
  const segments = value.split("/");
  if (
    value.startsWith("/") ||
    value.includes("\\") ||
    /^[a-zA-Z]:/.test(value) ||
    segments.some(
      (segment) =>
        !segment ||
        segment === "." ||
        segment === ".." ||
        CONTROL_CHARACTERS.test(segment) ||
        PLUGIN_PACKAGE_IGNORED_NAMES.has(segment),
    )
  ) {
    throw invalid(
      field,
      `Plugin manifest ${field} must be a relative POSIX path inside the package (no "..", no leading "/", no backslashes).`,
    );
  }
  if (!/\.m?js$/.test(value)) {
    throw invalid(
      field,
      `Plugin manifest ${field} must point to a .mjs or .js module.`,
    );
  }
  return value;
}

function readOptionalText(
  source: Record<string, unknown>,
  field: string,
  maxLength: number,
  label: string,
): string | undefined {
  const value = source[field];
  if (value === undefined) return undefined;
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > maxLength ||
    CONTROL_CHARACTERS.test(value)
  ) {
    throw invalid(
      field,
      `${label} ${field} must be nonempty text of at most ${maxLength} characters.`,
    );
  }
  return value.trim();
}

function readDependency(
  value: unknown,
  index: number,
  ownUuid: string,
): PluginDependency {
  const label = `Plugin manifest dependencies[${index}]`;
  const field = `dependencies[${index}]`;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw invalid(field, `${label} must be an object.`);
  }
  const source = value as Record<string, unknown>;
  const unknownKeys = Object.keys(source).filter(
    (key) => !(DEPENDENCY_KEYS as readonly string[]).includes(key),
  );
  if (unknownKeys.length) {
    throw new PluginError(
      "invalid-input",
      `${label} has unknown keys: ${unknownKeys.join(", ")}. Supported keys are ${DEPENDENCY_KEYS.join(", ")}.`,
      { field, unknownKeys },
    );
  }
  if (!isValidPluginUuid(source.uuid)) {
    throw invalid(
      `${field}.uuid`,
      `${label} uuid must be the UUID of the plugin it needs.`,
    );
  }
  const uuid = source.uuid.toLowerCase();
  if (uuid === ownUuid) {
    throw invalid(`${field}.uuid`, `${label} names the plugin itself.`);
  }
  const name = readOptionalText(source, "name", 80, label);
  const version = readOptionalText(source, "version", 128, label);
  if (version !== undefined) {
    try {
      parseVersionRange(version);
    } catch (error) {
      throw invalid(
        `${field}.version`,
        `${label} version: ${error instanceof VersionRangeError ? error.message : "not a valid version range"} Use ranges such as ">=1.2.1" or ">2.1 <3.0.0".`,
      );
    }
  }
  const git = readOptionalText(source, "git", 1024, label);
  const ref = readOptionalText(source, "ref", 255, label);
  const directoryText = readOptionalText(source, "directory", 512, label);
  const path = readOptionalText(source, "path", 1024, label);
  if (source.toggle !== undefined && typeof source.toggle !== "boolean") {
    throw invalid(`${field}.toggle`, `${label} toggle must be true or false.`);
  }
  if (git !== undefined && path !== undefined) {
    throw invalid(
      field,
      `${label} can name a git repository or a path, not both.`,
    );
  }
  if (git !== undefined && !isGitUrl(git)) {
    throw invalid(
      `${field}.git`,
      `${label} git must be a repository URL (https://, ssh://, git://, file:// or user@host:path).`,
    );
  }
  if ((ref !== undefined || directoryText !== undefined) && git === undefined) {
    throw invalid(field, `${label} ref and directory need a git repository.`);
  }
  if (ref !== undefined && !isValidGitRef(ref)) {
    throw invalid(
      `${field}.ref`,
      `${label} ref must be a branch, tag or commit name.`,
    );
  }
  let directory: string | undefined;
  if (directoryText !== undefined) {
    const normalized = normalizeRepositoryDirectory(directoryText);
    if (normalized === null) {
      throw invalid(
        `${field}.directory`,
        `${label} directory must be a relative folder inside the repository (no "..").`,
      );
    }
    directory = normalized || undefined;
  }
  return {
    uuid,
    ...(name === undefined ? {} : { name }),
    ...(version === undefined ? {} : { version }),
    ...(git === undefined ? {} : { git }),
    ...(ref === undefined ? {} : { ref }),
    ...(directory === undefined ? {} : { directory }),
    ...(path === undefined ? {} : { path }),
    ...(source.toggle === true ? { toggle: true } : {}),
  };
}

function readDependencies(
  value: unknown,
  ownUuid: string,
): PluginDependency[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > PLUGIN_MAX_DEPENDENCIES) {
    throw invalid(
      "dependencies",
      `Plugin manifest dependencies must be a list of at most ${PLUGIN_MAX_DEPENDENCIES} entries.`,
    );
  }
  const dependencies = value.map((entry, index) =>
    readDependency(entry, index, ownUuid),
  );
  const seen = new Set<string>();
  for (const dependency of dependencies) {
    if (seen.has(dependency.uuid))
      throw invalid(
        "dependencies",
        `Plugin manifest dependencies list ${dependency.uuid} more than once.`,
      );
    seen.add(dependency.uuid);
  }
  return dependencies.length ? dependencies : undefined;
}

/** Validate a parsed `plugin.json`. Throws `invalid-input` PluginErrors. */
export function parsePluginManifest(
  input: unknown,
  options: { builtin?: boolean } = {},
): PluginManifest {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw invalid("", "Plugin manifest must be a JSON object.");
  }
  const source = input as Record<string, unknown>;
  const unknownKeys = Object.keys(source).filter(
    (key) => !(MANIFEST_KEYS as readonly string[]).includes(key),
  );
  if (unknownKeys.length) {
    throw new PluginError(
      "invalid-input",
      `Plugin manifest has unknown keys: ${unknownKeys.join(", ")}. Supported keys are ${MANIFEST_KEYS.join(", ")}.`,
      { unknownKeys },
    );
  }

  const id = source.id;
  if (!isValidPluginId(id)) {
    throw invalid(
      "id",
      "Plugin manifest id must be 1 to 64 lowercase letters, digits, dots, underscores or hyphens, starting with a letter or digit.",
    );
  }
  if (id.startsWith(BUILTIN_PLUGIN_ID_PREFIX) && !options.builtin) {
    throw invalid(
      "id",
      `The "${BUILTIN_PLUGIN_ID_PREFIX}" ID prefix is reserved for built-in plugins.`,
    );
  }

  if (!isValidPluginUuid(source.uuid)) {
    throw invalid(
      "uuid",
      `Plugin manifest uuid must be a UUID such as "3f2b8c1e-5d4a-4f6b-9c7e-1a2b3c4d5e6f" that stays the same in every version. Generate one with \`uuidgen\` or crypto.randomUUID().`,
    );
  }
  const uuid = source.uuid.toLowerCase();

  const version = source.version;
  if (
    typeof version !== "string" ||
    version.length > 64 ||
    !SEMVER_PATTERN.test(version)
  ) {
    throw invalid(
      "version",
      "Plugin manifest version must be a semantic version such as 1.0.0 or 1.0.0-beta.1.",
    );
  }

  const name = readText(source, "name", 80);
  const description = readText(source, "description", 400);
  const author =
    source.author === undefined ? undefined : readText(source, "author", 80);
  const dependencies = readDependencies(source.dependencies, uuid);
  const server = readEntryPath(source, "server");
  const client = readEntryPath(source, "client");
  const homes = readHomes(source.homes);
  const replaces = readReplaces(source.replaces, id);

  return {
    id,
    uuid,
    name,
    version,
    description,
    ...(author === undefined ? {} : { author }),
    ...(dependencies === undefined ? {} : { dependencies }),
    ...(server === undefined ? {} : { server }),
    ...(client === undefined ? {} : { client }),
    ...(homes === undefined ? {} : { homes }),
    ...(replaces === undefined ? {} : { replaces }),
  };
}

/** `replaces`: ids of the plugins this one can stand in for. */
function readReplaces(value: unknown, ownId: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (
    !Array.isArray(value) ||
    value.length > PLUGIN_MAX_DEPENDENCIES ||
    value.some((id) => !isValidPluginId(id) || id === ownId) ||
    new Set(value).size !== value.length
  )
    throw invalid(
      "replaces",
      "Plugin manifest replaces must list other plugins' ids, each once.",
    );
  return value.length ? [...(value as string[])] : undefined;
}

/** `homes`: some of "codex", "agent" and "chat", each once. */
function readHomes(value: unknown): PluginHomeKind[] | undefined {
  if (value === undefined) return undefined;
  if (
    !Array.isArray(value) ||
    !value.length ||
    value.some((kind) => !PLUGIN_HOME_KINDS.includes(kind as PluginHomeKind)) ||
    new Set(value).size !== value.length
  )
    throw invalid(
      "homes",
      `Plugin manifest homes must list some of ${PLUGIN_HOME_KINDS.map((kind) => `"${kind}"`).join(", ")}, each once (omit it for every kind of home).`,
    );
  return PLUGIN_HOME_KINDS.filter((kind) => value.includes(kind));
}

/** The kinds of home a plugin supports. */
export function pluginHomes(manifest: PluginManifest): PluginHomeKind[] {
  return manifest.homes ? [...manifest.homes] : [...PLUGIN_HOME_KINDS];
}
