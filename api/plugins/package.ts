/**
 * Package plugin installation: validate an uploaded package and place it at
 * `<deckDir>/plugins/<id>` atomically, or remove an installed package with its
 * registry entry, load snapshots and private data.
 *
 * Several Codex Deck processes may share one home, so installs and
 * uninstalls run under a directory lock inside the plugins directory. Work
 * directories start with "." so the loader and its watcher ignore them.
 */
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { renameReplacing } from "../atomic-file";
import { PluginError } from "./errors";
import { withDirectoryLock } from "./fs-lock";
import type { PackageLoader } from "./loader";
import {
  BUILTIN_PLUGIN_ID_PREFIX,
  PLUGIN_MANIFEST_FILE,
  PLUGIN_MANIFEST_MAX_BYTES,
  PLUGIN_PACKAGE_IGNORED_NAMES,
  isValidPluginId,
  parsePluginManifest,
} from "./manifest";
import type { PluginRegistry } from "./registry";
import type { PluginManifest } from "./types";

export const PLUGIN_UPLOAD_MAX_FILES = 256;
export const PLUGIN_UPLOAD_MAX_BYTES = 8 * 1024 * 1024;
/** Uploads carry base64 in JSON: 4/3 of the payload plus paths and framing. */
export const PLUGIN_UPLOAD_MAX_BODY_BYTES =
  Math.ceil((PLUGIN_UPLOAD_MAX_BYTES * 4) / 3) + 1024 * 1024;
export const PLUGIN_UPLOAD_MAX_PATH_LENGTH = 512;
/** Installed packages per Codex home. */
export const PLUGIN_MAX_INSTALLED = 64;
/** Ids that would collide with fixed routes under PLUGIN_API_BASE. */
export const PLUGIN_RESERVED_IDS: ReadonlySet<string> = new Set([
  "events",
  "fetch",
  "first-message",
  "install",
  "jobs",
  "patches",
  "services",
]);

// Check the quartet length separately. Repeating a group per quartet can
// exhaust V8's regexp stack on a single multi-megabyte plugin asset.
const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
const LOCK_NAME = ".install.lock";

export interface PluginUploadFile {
  path: string;
  bytes: Buffer;
}

export interface ParsedPluginUpload {
  manifest: PluginManifest;
  files: PluginUploadFile[];
  totalBytes: number;
}

export interface InstalledPluginPackage {
  id: string;
  dir: string;
  /** Whether an existing install of the same id was replaced. */
  replaced: boolean;
}

export interface UninstallPluginPackageOptions {
  /** `<home>/codex-deck` */
  deckDir: string;
  id: string;
  registry: PluginRegistry;
  loader: PackageLoader;
  /**
   * Runs once the package directory is gone and before the plugin's data is
   * deleted, so the host can stop the plugin first.
   */
  stop?: () => Promise<void>;
}

function invalid(message: string, details?: unknown): PluginError {
  return new PluginError("invalid-input", message, details);
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

function formatMiB(bytes: number): string {
  return `${bytes / 1024 / 1024} MiB`;
}

/** A relative POSIX file path inside the package; throws `invalid-input`. */
export function parseUploadPath(value: unknown): string {
  if (
    typeof value !== "string" ||
    !value ||
    value.length > PLUGIN_UPLOAD_MAX_PATH_LENGTH
  ) {
    throw invalid(
      `Package file paths must be nonempty text of at most ${PLUGIN_UPLOAD_MAX_PATH_LENGTH} characters.`,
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
        CONTROL_CHARACTERS.test(segment),
    )
  ) {
    throw invalid(
      `Package file "${value}" must be a relative path inside the package (no "..", no leading "/", no backslashes).`,
      { path: value },
    );
  }
  if (segments.some((segment) => PLUGIN_PACKAGE_IGNORED_NAMES.has(segment))) {
    throw invalid(`Package file "${value}" uses a reserved path.`, {
      path: value,
    });
  }
  return value;
}

function decodeFile(value: unknown): PluginUploadFile {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw invalid("Package files must be { path, contentBase64 } objects.");
  }
  const source = value as Record<string, unknown>;
  const path = parseUploadPath(source.path);
  if (
    typeof source.contentBase64 !== "string" ||
    source.contentBase64.length % 4 !== 0 ||
    !BASE64_PATTERN.test(source.contentBase64)
  ) {
    throw invalid(`Package file "${path}" must contain valid base64 data.`, {
      path,
    });
  }
  return { path, bytes: Buffer.from(source.contentBase64, "base64") };
}

/**
 * Validate an uploaded package (`PluginInstallRequest.files`). Paths are
 * compared case-insensitively, since case-insensitive file systems would merge
 * them, and a path may not be both a file and a directory.
 */
export function parsePluginUpload(value: unknown): ParsedPluginUpload {
  if (!Array.isArray(value) || value.length === 0) {
    throw invalid("Select a plugin package folder.");
  }
  if (value.length > PLUGIN_UPLOAD_MAX_FILES) {
    throw invalid(
      `A plugin package can contain at most ${PLUGIN_UPLOAD_MAX_FILES} files.`,
    );
  }
  const files = value.map(decodeFile);
  const seen = new Set<string>();
  const directories = new Set<string>();
  let totalBytes = 0;
  for (const file of files) {
    const key = file.path.toLowerCase();
    if (seen.has(key)) {
      throw invalid(`Package contains duplicate file "${file.path}".`, {
        path: file.path,
      });
    }
    seen.add(key);
    const segments = key.split("/");
    for (let index = 1; index < segments.length; index++)
      directories.add(segments.slice(0, index).join("/"));
    totalBytes += file.bytes.byteLength;
  }
  for (const file of files) {
    if (directories.has(file.path.toLowerCase())) {
      throw invalid(
        `Package path "${file.path}" is both a file and a directory.`,
        { path: file.path },
      );
    }
  }
  if (totalBytes > PLUGIN_UPLOAD_MAX_BYTES) {
    throw invalid(
      `Plugin packages can be at most ${formatMiB(PLUGIN_UPLOAD_MAX_BYTES)}.`,
    );
  }

  const manifestFile = files.find((file) => file.path === PLUGIN_MANIFEST_FILE);
  if (!manifestFile) {
    throw invalid(
      `A plugin package must contain ${PLUGIN_MANIFEST_FILE} at its root.`,
    );
  }
  if (manifestFile.bytes.byteLength > PLUGIN_MANIFEST_MAX_BYTES) {
    throw invalid(
      `${PLUGIN_MANIFEST_FILE} can be at most ${PLUGIN_MANIFEST_MAX_BYTES / 1024} KiB.`,
    );
  }
  let raw: unknown;
  try {
    raw = JSON.parse(manifestFile.bytes.toString("utf8"));
  } catch {
    throw invalid(`${PLUGIN_MANIFEST_FILE} must contain valid JSON.`);
  }
  const manifest = parsePluginManifest(raw);
  const paths = new Set(files.map((file) => file.path));
  for (const field of ["server", "client"] as const) {
    const entry = manifest[field];
    if (entry !== undefined && !paths.has(entry)) {
      throw invalid(
        `The ${field} entry "${entry}" is missing from the package.`,
        { field },
      );
    }
  }
  return { manifest, files, totalBytes };
}

async function ensureDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true });
  const info = await lstat(path).catch(() => null);
  if (!info?.isDirectory() && !info?.isSymbolicLink()) {
    throw new PluginError(
      "internal",
      `The plugins directory ${path} is not a directory.`,
    );
  }
}

function lockOf<T>(pluginsDir: string, work: () => Promise<T>): Promise<T> {
  return withDirectoryLock(join(pluginsDir, LOCK_NAME), work, {
    staleMs: 60_000,
    timeoutMs: 30_000,
  });
}

async function countInstalled(
  pluginsDir: string,
  except: string,
): Promise<number> {
  const entries = await readdir(pluginsDir, { withFileTypes: true });
  return entries.filter(
    (entry) =>
      !entry.name.startsWith(".") &&
      entry.name !== except &&
      (entry.isDirectory() || entry.isSymbolicLink()),
  ).length;
}

/**
 * Write the package to a temporary directory, then swap it into place. An
 * existing install is moved aside first and restored if the swap fails.
 */
export async function installPluginPackage(
  deckDir: string,
  upload: ParsedPluginUpload,
): Promise<InstalledPluginPackage> {
  const { id } = upload.manifest;
  if (!isValidPluginId(id) || id.startsWith(BUILTIN_PLUGIN_ID_PREFIX)) {
    throw new PluginError(
      "not-permitted",
      `The "${BUILTIN_PLUGIN_ID_PREFIX}" ID prefix is reserved for built-in plugins.`,
    );
  }
  if (PLUGIN_RESERVED_IDS.has(id)) {
    throw invalid(`The plugin ID "${id}" is reserved by Codex Deck.`, {
      field: "id",
    });
  }
  const pluginsDir = resolve(deckDir, "plugins");
  await ensureDirectory(pluginsDir);
  return lockOf(pluginsDir, async () => {
    const target = join(pluginsDir, id);
    const existing = await lstat(target).catch((error) => {
      if (errorCode(error) === "ENOENT") return null;
      throw error;
    });
    if (existing?.isSymbolicLink()) {
      throw new PluginError(
        "conflict",
        `Plugin ${id} is linked from another folder; remove the link before installing.`,
      );
    }
    if (existing && !existing.isDirectory()) {
      throw new PluginError(
        "conflict",
        `${target} exists and is not a plugin directory.`,
      );
    }
    if (
      !existing &&
      (await countInstalled(pluginsDir, id)) >= PLUGIN_MAX_INSTALLED
    ) {
      throw new PluginError(
        "conflict",
        `A Codex home can have at most ${PLUGIN_MAX_INSTALLED} installed plugins.`,
      );
    }

    const temporary = join(pluginsDir, `.install-${randomUUID()}`);
    const backup = join(pluginsDir, `.replace-${randomUUID()}`);
    let movedExisting = false;
    let movedNew = false;
    try {
      await mkdir(temporary, { mode: 0o700 });
      for (const file of upload.files) {
        const destination = join(temporary, ...file.path.split("/"));
        await mkdir(dirname(destination), { recursive: true });
        await writeFile(destination, file.bytes, { mode: 0o600, flag: "wx" });
      }
      if (existing) {
        await renameReplacing(target, backup);
        movedExisting = true;
      }
      await renameReplacing(temporary, target);
      movedNew = true;
    } catch (error) {
      if (movedNew)
        await rm(target, { recursive: true, force: true, maxRetries: 5 });
      if (movedExisting)
        await renameReplacing(backup, target).catch(() => undefined);
      throw error;
    } finally {
      await rm(temporary, { recursive: true, force: true, maxRetries: 5 });
    }
    if (movedExisting)
      await rm(backup, { recursive: true, force: true, maxRetries: 5 });
    return { id, dir: target, replaced: movedExisting };
  });
}

/**
 * Remove an installed package. The directory is moved aside atomically, then
 * `stop` runs, then the registry entry, load snapshots and the plugin's data
 * directory (`<deckDir>/plugin-data/<id>`) are deleted.
 */
export async function uninstallPluginPackage(
  options: UninstallPluginPackageOptions,
): Promise<void> {
  const { deckDir, id } = options;
  if (!isValidPluginId(id)) {
    throw invalid(`Invalid plugin ID "${id}".`);
  }
  if (id.startsWith(BUILTIN_PLUGIN_ID_PREFIX)) {
    throw new PluginError(
      "not-permitted",
      "Built-in plugins are shipped with Codex Deck and cannot be uninstalled.",
    );
  }
  const pluginsDir = resolve(deckDir, "plugins");
  await ensureDirectory(pluginsDir);
  const trash = await lockOf(pluginsDir, async () => {
    const target = join(pluginsDir, id);
    try {
      await lstat(target);
    } catch (error) {
      if (errorCode(error) === "ENOENT")
        throw new PluginError("not-found", `Plugin ${id} is not installed.`);
      throw error;
    }
    const moved = join(pluginsDir, `.uninstall-${randomUUID()}`);
    await renameReplacing(target, moved);
    return moved;
  });
  try {
    await options.stop?.();
  } finally {
    // A linked package is only unlinked: rm does not follow symbolic links.
    await rm(trash, { recursive: true, force: true, maxRetries: 5 });
    await options.registry.remove(id);
    await options.loader.removeSnapshots(id);
    await rm(join(resolve(deckDir), "plugin-data", id), {
      recursive: true,
      force: true,
      maxRetries: 5,
    });
  }
}
