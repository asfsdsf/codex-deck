/**
 * `plugin.json` validation. The manifest carries package metadata only; every
 * contribution is registered in code by the server or client module.
 */
import { PluginError } from "./errors";
import type { PluginManifest } from "./types";

/** Lowercase letters, digits, dots, underscores and hyphens; 1 to 64 characters. */
export const PLUGIN_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
/** Only plugins shipped with Codex Deck may use this ID prefix. */
export const BUILTIN_PLUGIN_ID_PREFIX = "codex-deck.";
export const PLUGIN_MANIFEST_FILE = "plugin.json";
export const PLUGIN_MANIFEST_MAX_BYTES = 128 * 1024;

const MANIFEST_KEYS = [
  "id",
  "name",
  "version",
  "description",
  "author",
  "server",
  "client",
] as const;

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
  const server = readEntryPath(source, "server");
  const client = readEntryPath(source, "client");

  return {
    id,
    name,
    version,
    description,
    ...(author === undefined ? {} : { author }),
    ...(server === undefined ? {} : { server }),
    ...(client === undefined ? {} : { client }),
  };
}
