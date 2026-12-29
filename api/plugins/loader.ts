/**
 * Package plugins on disk: `<home>/codex-deck/plugins/<id>/plugin.json`.
 *
 * Packages are scanned and hashed in place, then copied into a
 * content-addressed snapshot (`<cacheDir>/<id>/<hash>/`) before their server
 * module is imported. Every content version therefore has its own module URLs,
 * so the ESM cache never serves a stale relative import after an edit.
 */
import { createHash, randomUUID, type Hash } from "node:crypto";
import { mkdirSync, realpathSync, type Dirent, type Stats } from "node:fs";
import {
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { extname } from "node:path/posix";
import { pathToFileURL } from "node:url";
import { watch } from "chokidar";
import { renameReplacing } from "../atomic-file";
import { PluginError } from "./errors";
import {
  PLUGIN_MANIFEST_FILE,
  PLUGIN_MANIFEST_MAX_BYTES,
  PLUGIN_PACKAGE_IGNORED_NAMES,
  isValidPluginId,
  parsePluginManifest,
} from "./manifest";
import type { Disposer, PluginDefinition, PluginManifest } from "./types";

export const PLUGIN_PACKAGE_MAX_FILES = 2000;
export const PLUGIN_PACKAGE_MAX_BYTES = 64 * 1024 * 1024;
export const PLUGIN_SNAPSHOTS_KEPT = 2;

/** Leftover snapshot temp directories older than this are removed while pruning. */
const STALE_TEMP_MS = 60 * 60 * 1000;
const HASH_PATTERN = /^[0-9a-f]{64}$/;

const MIME_TYPES: Record<string, string> = {
  ".css": "text/css",
  ".html": "text/html",
  ".htm": "text/html",
  ".js": "text/javascript",
  ".cjs": "text/javascript",
  ".json": "application/json",
  ".mjs": "text/javascript",
  ".svg": "image/svg+xml",
  ".txt": "text/plain",
  ".webp": "image/webp",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
};

export interface PackageRecord {
  id: string;
  dir: string;
  manifest: PluginManifest;
  /** sha256 over the sorted package files (path, size and bytes). */
  hash: string;
  /** sha256 of the client entry's bytes, or null without a client. */
  clientRev: string | null;
  /** Relative POSIX paths, sorted. */
  files: string[];
}

export interface PackageScanError {
  id: string;
  dir: string;
  error: string;
}

export interface PackageScanResult {
  records: PackageRecord[];
  errors: PackageScanError[];
}

export interface LoadedPackage {
  definition: PluginDefinition | null;
  snapshotDir: string;
}

export interface PackageLoaderOptions {
  /** `<home>/codex-deck/plugins` */
  pluginsDir: string;
  /** `<home>/codex-deck/plugin-cache` */
  cacheDir: string;
  maxFiles?: number;
  maxBytes?: number;
  keepSnapshots?: number;
}

interface WalkedFile {
  path: string;
  abs: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

function isWithin(root: string, target: string): boolean {
  const path = relative(root, target);
  return (
    path === "" ||
    (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path))
  );
}

function comparePaths(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** One package file's contribution to the package hash. */
function hashFile(hash: Hash, path: string, bytes: Uint8Array): void {
  hash.update(path);
  hash.update("\0");
  hash.update(String(bytes.byteLength));
  hash.update("\0");
  hash.update(bytes);
}

function formatBytes(bytes: number): string {
  return bytes % (1024 * 1024) === 0
    ? `${bytes / 1024 / 1024} MiB`
    : `${bytes} bytes`;
}

function mimeTypeOf(path: string): string {
  return MIME_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

function packagePath(root: string, path: string): string {
  const target = resolve(root, ...path.split("/"));
  if (!path || path.includes("\\") || !isWithin(root, target)) {
    throw new PluginError("not-found", `Package file "${path}" was not found.`);
  }
  return target;
}

function isNameList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((name) => typeof name === "string" && name.length > 0)
  );
}

function validateDefinition(
  id: string,
  server: string,
  value: unknown,
): PluginDefinition {
  const fail = (detail: string) =>
    new PluginError(
      "invalid-input",
      `The server module "${server}" of plugin "${id}" ${detail}`,
    );
  if (!value || typeof value !== "object") {
    throw fail(
      "must default-export a plugin definition object with an apply function.",
    );
  }
  const definition = value as Record<string, unknown>;
  if (typeof definition.apply !== "function") {
    throw fail("must export a plugin definition whose apply is a function.");
  }
  const inject = definition.inject;
  if (inject !== undefined && !isNameList(inject)) {
    const shape = inject as Record<string, unknown> | null;
    if (
      !shape ||
      typeof shape !== "object" ||
      Array.isArray(shape) ||
      Object.keys(shape).some(
        (key) => key !== "required" && key !== "optional",
      ) ||
      (shape.required !== undefined && !isNameList(shape.required)) ||
      (shape.optional !== undefined && !isNameList(shape.optional))
    ) {
      throw fail(
        "has an invalid inject: use an array of service names or { required?: string[]; optional?: string[] }.",
      );
    }
  }
  if (definition.provides !== undefined && !isNameList(definition.provides)) {
    throw fail("has an invalid provides: use an array of service names.");
  }
  const config = definition.config as Record<string, unknown> | undefined;
  if (
    config !== undefined &&
    (!config ||
      typeof config !== "object" ||
      typeof config.parse !== "function")
  ) {
    throw fail("has an invalid config: use an object with a parse function.");
  }
  return value as PluginDefinition;
}

export class PackageLoader {
  readonly pluginsDir: string;
  readonly cacheDir: string;
  private readonly maxFiles: number;
  private readonly maxBytes: number;
  private readonly keepSnapshots: number;
  private readonly queues = new Map<string, Promise<void>>();

  constructor(options: PackageLoaderOptions) {
    this.pluginsDir = resolve(options.pluginsDir);
    this.cacheDir = resolve(options.cacheDir);
    this.maxFiles = options.maxFiles ?? PLUGIN_PACKAGE_MAX_FILES;
    this.maxBytes = options.maxBytes ?? PLUGIN_PACKAGE_MAX_BYTES;
    this.keepSnapshots = Math.max(
      1,
      Math.floor(options.keepSnapshots ?? PLUGIN_SNAPSHOTS_KEPT),
    );
  }

  /** Scan every immediate subdirectory of `pluginsDir` that holds a plugin.json. */
  async scan(): Promise<PackageScanResult> {
    let entries: Dirent[];
    try {
      entries = await readdir(this.pluginsDir, { withFileTypes: true });
    } catch (error) {
      const code = errorCode(error);
      if (code === "ENOENT" || code === "ENOTDIR") {
        return { records: [], errors: [] };
      }
      throw new PluginError(
        "internal",
        `Could not read the plugins directory ${this.pluginsDir}: ${errorMessage(error)}`,
      );
    }
    const names = entries
      .filter(
        (entry) =>
          !entry.name.startsWith(".") &&
          (entry.isDirectory() || entry.isSymbolicLink()),
      )
      .map((entry) => entry.name)
      .sort(comparePaths);
    const results = await Promise.all(
      names.map((name) => this.scanPackage(name)),
    );
    const records: PackageRecord[] = [];
    const errors: PackageScanError[] = [];
    for (const result of results) {
      if (!result) continue;
      if ("error" in result) errors.push(result);
      else records.push(result);
    }
    return { records, errors };
  }

  private async scanPackage(
    name: string,
  ): Promise<PackageRecord | PackageScanError | null> {
    const dir = join(this.pluginsDir, name);
    let root: string;
    try {
      root = await realpath(dir);
      if (!(await isDirectory(root))) return null;
    } catch {
      return null;
    }
    const manifestPath = join(root, PLUGIN_MANIFEST_FILE);
    try {
      let manifestFile: string;
      try {
        manifestFile = await realpath(manifestPath);
      } catch (error) {
        if (errorCode(error) === "ENOENT") return null;
        throw error;
      }
      const info = await stat(manifestFile);
      if (!isWithin(root, manifestFile) || !info.isFile()) {
        throw new PluginError(
          "invalid-input",
          `${PLUGIN_MANIFEST_FILE} must be a file inside the package.`,
        );
      }
      if (info.size > PLUGIN_MANIFEST_MAX_BYTES) {
        throw new PluginError(
          "invalid-input",
          `${PLUGIN_MANIFEST_FILE} can be at most ${PLUGIN_MANIFEST_MAX_BYTES / 1024} KiB.`,
        );
      }
      let raw: unknown;
      try {
        raw = JSON.parse(await readFile(manifestFile, "utf8"));
      } catch {
        throw new PluginError(
          "invalid-input",
          `${PLUGIN_MANIFEST_FILE} must contain valid JSON.`,
        );
      }
      const manifest = parsePluginManifest(raw);
      if (manifest.id !== name) {
        throw new PluginError(
          "invalid-input",
          `Plugin id "${manifest.id}" must match its directory name "${name}".`,
        );
      }

      const walked = await this.walk(root);
      const paths = new Set(walked.map((file) => file.path));
      for (const field of ["server", "client"] as const) {
        const entry = manifest[field];
        if (entry !== undefined && !paths.has(entry)) {
          throw new PluginError(
            "invalid-input",
            `The ${field} entry "${entry}" is missing from the package.`,
          );
        }
      }

      const hash = createHash("sha256");
      let clientRev: string | null = null;
      for (const file of walked) {
        const bytes = await readFile(file.abs);
        hashFile(hash, file.path, bytes);
        if (file.path === manifest.client) clientRev = sha256(bytes);
      }
      return {
        id: name,
        dir,
        manifest,
        hash: hash.digest("hex"),
        clientRev,
        files: walked.map((file) => file.path),
      };
    } catch (error) {
      return { id: name, dir, error: errorMessage(error) };
    }
  }

  /**
   * List package files, sorted by path. Skips ignored names and symbolic links
   * that are broken or lead outside the package; each real directory is
   * visited once so link cycles terminate.
   */
  private async walk(root: string): Promise<WalkedFile[]> {
    const files: WalkedFile[] = [];
    const visited = new Set<string>([root]);
    let totalBytes = 0;
    const visit = async (directory: string, prefix: string) => {
      const entries = await readdir(directory, { withFileTypes: true });
      for (const entry of entries) {
        if (PLUGIN_PACKAGE_IGNORED_NAMES.has(entry.name)) continue;
        const path = prefix ? `${prefix}/${entry.name}` : entry.name;
        let target = join(directory, entry.name);
        if (entry.isSymbolicLink()) {
          try {
            target = await realpath(target);
          } catch {
            continue;
          }
          if (!isWithin(root, target)) continue;
        } else if (!entry.isDirectory() && !entry.isFile()) {
          continue;
        }
        let info: Stats;
        try {
          info = await stat(target);
        } catch (error) {
          if (errorCode(error) === "ENOENT") continue;
          throw error;
        }
        if (info.isDirectory()) {
          if (visited.has(target)) continue;
          visited.add(target);
          await visit(target, path);
        } else if (info.isFile()) {
          files.push({ path, abs: target });
          totalBytes += info.size;
          if (files.length > this.maxFiles) {
            throw new PluginError(
              "invalid-input",
              `Plugin packages can contain at most ${this.maxFiles} files.`,
            );
          }
          if (totalBytes > this.maxBytes) {
            throw new PluginError(
              "invalid-input",
              `Plugin packages can be at most ${formatBytes(this.maxBytes)}.`,
            );
          }
        }
      }
    };
    await visit(root, "");
    return files.sort((left, right) => comparePaths(left.path, right.path));
  }

  private snapshotDirOf(record: PackageRecord): string {
    if (!isValidPluginId(record.id) || !HASH_PATTERN.test(record.hash)) {
      throw new PluginError(
        "invalid-input",
        `Invalid package record for "${record.id}".`,
      );
    }
    return join(this.cacheDir, record.id, record.hash);
  }

  /** Run per-plugin work one at a time within this process. */
  private serialize<T>(id: string, work: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(id) ?? Promise.resolve();
    const next = previous.then(work);
    const settled = next.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(id, settled);
    void settled.then(() => {
      if (this.queues.get(id) === settled) this.queues.delete(id);
    });
    return next;
  }

  /**
   * Snapshot the package (once per content hash) and import its server
   * module. Throws `conflict` when the package changed since it was scanned.
   */
  load(record: PackageRecord): Promise<LoadedPackage> {
    return this.serialize(record.id, async () => {
      const snapshotDir = this.snapshotDirOf(record);
      if (!(await isDirectory(snapshotDir))) {
        await this.createSnapshot(record, snapshotDir);
      }
      await this.linkNodeModules(record, snapshotDir);
      const now = new Date();
      await utimes(snapshotDir, now, now).catch(() => undefined);
      const definition = record.manifest.server
        ? await this.importDefinition(record, snapshotDir)
        : null;
      await this.prune(record.id, record.hash).catch(() => undefined);
      return { definition, snapshotDir };
    });
  }

  private async createSnapshot(
    record: PackageRecord,
    snapshotDir: string,
  ): Promise<void> {
    const changed = () =>
      new PluginError(
        "conflict",
        `Plugin "${record.id}" changed while it was loading; scan it again.`,
      );
    const base = dirname(snapshotDir);
    await mkdir(base, { recursive: true });
    const temporary = join(base, `.tmp-${randomUUID()}`);
    try {
      const root = await realpath(record.dir).catch(() => {
        throw changed();
      });
      await mkdir(temporary);
      const hash = createHash("sha256");
      for (const path of [...record.files].sort(comparePaths)) {
        let bytes: Buffer;
        try {
          const source = await realpath(packagePath(root, path));
          if (!isWithin(root, source)) throw changed();
          bytes = await readFile(source);
        } catch (error) {
          if (error instanceof PluginError) throw changed();
          if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR")
            throw changed();
          throw error;
        }
        hashFile(hash, path, bytes);
        const destination = packagePath(temporary, path);
        await mkdir(dirname(destination), { recursive: true });
        await writeFile(destination, bytes, { flag: "wx" });
      }
      if (hash.digest("hex") !== record.hash) throw changed();
      try {
        await renameReplacing(
          temporary,
          snapshotDir,
          async () => !(await isDirectory(snapshotDir)),
        );
      } catch (error) {
        // Another loader may have published the same snapshot first.
        if (!(await isDirectory(snapshotDir))) throw error;
      }
    } finally {
      await rm(temporary, { recursive: true, force: true, maxRetries: 5 });
    }
  }

  /** Share the package's node_modules with the snapshot instead of copying it. */
  private async linkNodeModules(
    record: PackageRecord,
    snapshotDir: string,
  ): Promise<void> {
    let target: string;
    try {
      target = await realpath(join(record.dir, "node_modules"));
      if (!(await isDirectory(target))) return;
    } catch {
      return;
    }
    try {
      await symlink(
        target,
        join(snapshotDir, "node_modules"),
        process.platform === "win32" ? "junction" : "dir",
      );
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error;
    }
  }

  private async importDefinition(
    record: PackageRecord,
    snapshotDir: string,
  ): Promise<PluginDefinition> {
    const server = record.manifest.server!;
    let mod: Record<string, unknown>;
    try {
      mod = await import(pathToFileURL(packagePath(snapshotDir, server)).href);
    } catch (error) {
      throw new PluginError(
        "internal",
        `Could not import the server module "${server}" of plugin "${record.id}": ${errorMessage(error)}`,
      );
    }
    return validateDefinition(
      record.id,
      server,
      mod.default !== undefined ? mod.default : mod,
    );
  }

  /** Keep the newest snapshots (by mtime); never remove `keepHash`. */
  private async prune(id: string, keepHash: string): Promise<void> {
    const base = join(this.cacheDir, id);
    const entries = await readdir(base, { withFileTypes: true });
    const now = Date.now();
    const snapshots: Array<{ name: string; mtime: number }> = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === keepHash) continue;
      const path = join(base, entry.name);
      const info = await stat(path).catch(() => null);
      if (!info) continue;
      if (entry.name.startsWith(".")) {
        if (now - info.mtimeMs > STALE_TEMP_MS) {
          await rm(path, { recursive: true, force: true });
        }
        continue;
      }
      snapshots.push({ name: entry.name, mtime: info.mtimeMs });
    }
    snapshots.sort((left, right) => right.mtime - left.mtime);
    for (const snapshot of snapshots.slice(this.keepSnapshots - 1)) {
      await rm(join(base, snapshot.name), { recursive: true, force: true });
    }
  }

  /** Read a package file, preferring the immutable snapshot of this hash. */
  private async readPackageFile(
    record: PackageRecord,
    path: string,
  ): Promise<Buffer> {
    const notFound = () =>
      new PluginError(
        "not-found",
        `Package file "${path}" of plugin "${record.id}" was not found.`,
      );
    if (typeof path !== "string" || !record.files.includes(path)) {
      throw notFound();
    }
    try {
      return await readFile(packagePath(this.snapshotDirOf(record), path));
    } catch (error) {
      const code = errorCode(error);
      if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
    }
    try {
      const root = await realpath(record.dir);
      const source = await realpath(packagePath(root, path));
      if (!isWithin(root, source)) throw notFound();
      return await readFile(source);
    } catch (error) {
      if (error instanceof PluginError) throw error;
      const code = errorCode(error);
      if (code === "ENOENT" || code === "ENOTDIR" || code === "EISDIR")
        throw notFound();
      throw error;
    }
  }

  /** The client entry's UTF-8 source and its content hash. */
  async readClient(
    record: PackageRecord,
  ): Promise<{ rev: string; code: string } | null> {
    const client = record.manifest.client;
    if (!client) return null;
    const bytes = await this.readPackageFile(record, client);
    let code: string;
    try {
      code = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw new PluginError(
        "invalid-input",
        `The client module "${client}" of plugin "${record.id}" is not valid UTF-8.`,
      );
    }
    return { rev: sha256(bytes), code };
  }

  /** A package file listed in `record.files`, base64-encoded. */
  async readAsset(
    record: PackageRecord,
    path: string,
  ): Promise<{ mime: string; base64: string }> {
    const bytes = await this.readPackageFile(record, path);
    return { mime: mimeTypeOf(path), base64: bytes.toString("base64") };
  }

  /**
   * Watch `pluginsDir` and report the top-level plugin directory names that
   * changed (debounced). Added and removed directories count.
   */
  watch(
    onChange: (ids: string[]) => void,
    options: { debounceMs?: number; onReady?: () => void } = {},
  ): Disposer {
    const debounceMs = options.debounceMs ?? 500;
    mkdirSync(this.pluginsDir, { recursive: true });
    const roots = [this.pluginsDir];
    try {
      const real = realpathSync(this.pluginsDir);
      if (real !== this.pluginsDir) roots.push(real);
    } catch {
      // Keep the configured path only.
    }
    const segmentsOf = (path: string): string[] | null => {
      for (const root of roots) {
        const rel = relative(root, resolve(path));
        if (!rel) return [];
        if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
          continue;
        return rel.split(sep);
      }
      return null;
    };

    const pending = new Set<string>();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let closed = false;
    const flush = () => {
      timer = null;
      if (closed || !pending.size) return;
      const ids = [...pending].sort(comparePaths);
      pending.clear();
      void Promise.resolve()
        .then(() => onChange(ids))
        .catch(() => undefined);
    };

    const watcher = watch(this.pluginsDir, {
      ignoreInitial: true,
      // The loader excludes links, including junctions back to the package.
      followSymlinks: false,
      // Windows invalidates fs.watch handles with EPERM when a package is
      // replaced or removed. Match the session watcher's polling default.
      usePolling: process.platform === "win32",
      // Never what keeps the process alive: a directory chokidar is still
      // adding when it closes can leave its fs.watch behind.
      persistent: false,
      ignored: (path: string) =>
        !!segmentsOf(path)?.some((segment) =>
          PLUGIN_PACKAGE_IGNORED_NAMES.has(segment),
        ),
    });
    watcher.on("all", (_event, path) => {
      const name = segmentsOf(path)?.[0];
      if (!name || name.startsWith(".")) return;
      pending.add(name);
      if (timer) clearTimeout(timer);
      timer = setTimeout(flush, debounceMs);
    });
    watcher.on("error", () => undefined);
    if (options.onReady) watcher.once("ready", options.onReady);

    return async () => {
      closed = true;
      if (timer) clearTimeout(timer);
      pending.clear();
      await watcher.close();
    };
  }

  /** Delete every snapshot of a plugin. */
  async removeSnapshots(id: string): Promise<void> {
    if (!isValidPluginId(id)) {
      throw new PluginError("invalid-input", `Invalid plugin ID "${id}".`);
    }
    await this.serialize(id, () =>
      rm(join(this.cacheDir, id), {
        recursive: true,
        force: true,
        maxRetries: 5,
      }),
    );
  }
}
