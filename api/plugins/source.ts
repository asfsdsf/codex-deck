/**
 * Fetch a plugin package from where a dependency (or the user) says it lives:
 * a Git repository (a branch, tag or commit, and a folder inside it) or a
 * folder on this machine. The package is only read here; browsers review its
 * files and install it through `POST /install` like a folder they chose.
 */
import { spawn } from "node:child_process";
import crossSpawn from "cross-spawn";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { PluginError } from "./errors";
import {
  PLUGIN_PACKAGE_IGNORED_NAMES,
  isAbsoluteSourcePath,
  isGitUrl,
  isValidGitRef,
  isValidNpmRegistryUrl,
  isValidNpmSpec,
  normalizeRepositoryDirectory,
} from "./manifest";
import {
  PLUGIN_UPLOAD_MAX_BYTES,
  PLUGIN_UPLOAD_MAX_FILES,
  parsePluginUpload,
  type ParsedPluginUpload,
} from "./package";
import type { PluginPackageOrigin, PluginPackageSource } from "./types";

/** A Git fetch that takes longer than this is stopped. */
export const PLUGIN_GIT_TIMEOUT_MS = 120_000;

export interface FetchedPluginPackage {
  upload: ParsedPluginUpload;
  /** The files as uploads (`POST /install` takes them as they are). */
  files: Array<{ path: string; contentBase64: string }>;
  origin: PluginPackageOrigin;
}

export interface FetchPluginPackageOptions {
  /** Where the plugin that names this source came from (for relative paths). */
  relativeTo?: PluginPackageOrigin | null;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Expands `~`; defaults to the user's home directory. */
  homeDir?: string;
}

function invalid(message: string): PluginError {
  return new PluginError("invalid-input", message);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function optionalText(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || value.length > 1024)
    throw invalid(`${field} must be text of at most 1024 characters.`);
  return value.trim() || undefined;
}

/** Validate a source from a request. */
export function parsePackageSource(value: unknown): PluginPackageSource {
  if (!isObject(value))
    throw invalid("Name an npm package, a Git repository, or a folder.");
  if (value.kind === "git") {
    const url = optionalText(value.url, "The repository URL");
    if (!url || !isGitUrl(url))
      throw invalid(
        "Enter a Git repository URL (https://, ssh://, git://, file:// or user@host:path).",
      );
    const ref = optionalText(value.ref, "The branch, tag or commit");
    if (ref !== undefined && !isValidGitRef(ref))
      throw invalid(`"${ref}" is not a branch, tag or commit name.`);
    const directoryText = optionalText(value.directory, "The folder");
    let directory: string | undefined;
    if (directoryText !== undefined) {
      const normalized = normalizeRepositoryDirectory(directoryText);
      if (normalized === null)
        throw invalid(
          'The folder must be a relative path inside the repository (no "..").',
        );
      directory = normalized || undefined;
    }
    return {
      kind: "git",
      url,
      ...(ref ? { ref } : {}),
      ...(directory ? { directory } : {}),
    };
  }
  if (value.kind === "npm") {
    const spec = optionalText(value.spec, "The npm package");
    if (!spec || !isValidNpmSpec(spec))
      throw invalid(
        'Enter an npm package spec (such as "@scope/my-plugin@^1.0.0") or a .tgz archive path.',
      );
    const registry = optionalText(value.registry, "The npm registry URL");
    if (registry !== undefined && !isValidNpmRegistryUrl(registry))
      throw invalid("The npm registry must be an http:// or https:// URL.");
    const directoryText = optionalText(value.directory, "The folder");
    let directory: string | undefined;
    if (directoryText !== undefined) {
      const normalized = normalizeRepositoryDirectory(directoryText);
      if (normalized === null)
        throw invalid(
          'The folder must be a relative path inside the package (no "..").',
        );
      directory = normalized || undefined;
    }
    return {
      kind: "npm",
      spec,
      ...(registry ? { registry } : {}),
      ...(directory ? { directory } : {}),
    };
  }
  if (value.kind === "path") {
    const path = optionalText(value.path, "The folder");
    if (!path || /[\u0000-\u001f\u007f]/.test(path))
      throw invalid("Enter the folder of a plugin package.");
    return { kind: "path", path };
  }
  throw invalid('A source kind must be "git", "npm", or "path".');
}

/** Validate an origin from a request; null when there is none. */
export function parsePackageOrigin(value: unknown): PluginPackageOrigin | null {
  if (value === undefined || value === null) return null;
  const source = parsePackageSource(value);
  const commit = isObject(value) ? value.commit : undefined;
  if (
    source.kind === "git" &&
    typeof commit === "string" &&
    /^[0-9a-f]{7,64}$/i.test(commit)
  )
    return { ...source, commit: commit.toLowerCase() };
  const version = isObject(value) ? value.version : undefined;
  if (
    source.kind === "npm" &&
    typeof version === "string" &&
    version.trim().length > 0 &&
    version.length <= 64
  )
    return { ...source, version: version.trim() };
  return source;
}

function expandHome(path: string, home: string): string {
  if (path === "~") return home;
  if (path.startsWith("~/") || path.startsWith("~\\"))
    return join(home, path.slice(2));
  return path;
}

/**
 * Turn a source into one that can be fetched on its own. A relative path is
 * resolved against the origin it was named next to: a folder, or a folder of
 * the same Git repository and ref.
 */
export function resolvePackageSource(
  source: PluginPackageSource,
  relativeTo: PluginPackageOrigin | null = null,
  home: string = homedir(),
): PluginPackageSource {
  if (source.kind === "git") return source;
  if (source.kind === "npm") {
    if (/\.(?:tgz|tar\.gz)$/i.test(source.spec)) {
      const expanded = expandHome(source.spec, home);
      if (isAbsoluteSourcePath(source.spec) || isAbsolute(expanded))
        return { ...source, spec: resolve(expanded) };
      if (relativeTo?.kind === "path")
        return { ...source, spec: resolve(relativeTo.path, expanded) };
      return { ...source, spec: resolve(expanded) };
    }
    return source;
  }
  const path = expandHome(source.path, home);
  if (isAbsoluteSourcePath(source.path) || isAbsolute(path))
    return { kind: "path", path: resolve(path) };
  if (!relativeTo || relativeTo.kind === "npm")
    throw invalid(
      `The relative path "${source.path}" can only be used when the plugin naming it was imported from a folder path or a Git repository.`,
    );
  if (relativeTo.kind === "path")
    return { kind: "path", path: resolve(relativeTo.path, path) };
  const base = relativeTo.directory ? relativeTo.directory.split("/") : [];
  for (const segment of source.path.split(/[\\/]/)) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (!base.length)
        throw invalid(
          `The relative path "${source.path}" leaves the Git repository it was named in.`,
        );
      base.pop();
    } else base.push(segment);
  }
  return {
    kind: "git",
    url: relativeTo.url,
    // The same commit as the dependent plugin, so the two match.
    ...(relativeTo.commit
      ? { ref: relativeTo.commit }
      : relativeTo.ref
        ? { ref: relativeTo.ref }
        : {}),
    ...(base.length ? { directory: base.join("/") } : {}),
  };
}

function isWithin(root: string, target: string): boolean {
  const path = relative(root, target);
  return (
    path === "" ||
    (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path))
  );
}

/** Read a package folder as uploads, within the import limits. */
async function readPackageFolder(
  folder: string,
): Promise<Array<{ path: string; contentBase64: string }>> {
  const info = await stat(folder).catch(() => null);
  if (!info?.isDirectory())
    throw new PluginError("not-found", `${folder} is not a folder.`);
  const root = await realpath(folder);
  const files: Array<{ path: string; contentBase64: string }> = [];
  let totalBytes = 0;
  const walk = async (dir: string, prefix: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((left, right) => (left.name < right.name ? -1 : 1));
    for (const entry of entries) {
      if (PLUGIN_PACKAGE_IGNORED_NAMES.has(entry.name)) continue;
      const abs = join(dir, entry.name);
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      let target = abs;
      let kind = await lstat(abs);
      if (kind.isSymbolicLink()) {
        target = await realpath(abs).catch(() => "");
        if (!target || !isWithin(root, target))
          throw invalid(
            `${path} links outside the plugin package; packages may only link to their own files.`,
          );
        kind = await stat(target);
      }
      if (kind.isDirectory()) {
        await walk(target, path);
        continue;
      }
      if (!kind.isFile()) continue;
      if (files.length >= PLUGIN_UPLOAD_MAX_FILES)
        throw invalid(
          `A plugin package can contain at most ${PLUGIN_UPLOAD_MAX_FILES} files.`,
        );
      totalBytes += kind.size;
      if (totalBytes > PLUGIN_UPLOAD_MAX_BYTES)
        throw invalid(
          `Plugin packages can be at most ${PLUGIN_UPLOAD_MAX_BYTES / 1024 / 1024} MiB.`,
        );
      files.push({
        path,
        contentBase64: (await readFile(target)).toString("base64"),
      });
    }
  };
  await walk(root, "");
  return files;
}

function runGit(
  args: string[],
  options: { cwd?: string; signal?: AbortSignal; timeoutMs: number },
): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      // Never wait for a password or a host key prompt nobody can answer.
      ...(process.env.GIT_SSH_COMMAND
        ? {}
        : { GIT_SSH_COMMAND: "ssh -o BatchMode=yes" }),
    };
    const child = spawn(
      "git",
      [
        "-c",
        "protocol.ext.allow=never",
        // No background gc or maintenance: it would hold the pipes open.
        "-c",
        "gc.auto=0",
        "-c",
        "maintenance.auto=false",
        ...args,
      ],
      {
        cwd: options.cwd,
        windowsHide: true,
        env,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (error: Error | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolvePromise(stdout);
    };
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      finish(
        new PluginError(
          "timeout",
          `Git did not finish within ${Math.round(options.timeoutMs / 1000)} seconds.`,
        ),
      );
    }, options.timeoutMs);
    const abort = () => {
      child.kill("SIGTERM");
      finish(new PluginError("canceled", "The fetch was canceled."));
    };
    options.signal?.addEventListener("abort", abort, { once: true });
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-4000);
    });
    child.on("error", (error) =>
      finish(
        new PluginError(
          "upstream",
          (error as NodeJS.ErrnoException).code === "ENOENT"
            ? "Git is not installed on the Codex Deck machine."
            : error.message,
        ),
      ),
    );
    child.on("close", (code) => {
      if (code === 0) finish(null);
      else {
        const detail = stderr
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean)
          .slice(-3)
          .join(" ");
        finish(
          new PluginError("upstream", detail || `git exited with ${code}.`),
        );
      }
    });
  });
}

function toPackage(
  files: Array<{ path: string; contentBase64: string }>,
  where: string,
): ParsedPluginUpload {
  if (!files.some((file) => file.path === "plugin.json"))
    throw invalid(`${where} has no plugin.json at its root.`);
  const upload = parsePluginUpload(files);
  if (!upload.manifest.server && !upload.manifest.client)
    throw invalid(
      "plugin.json must name a server module, a client module, or both.",
    );
  return upload;
}

function runCommand(
  command: string,
  args: string[],
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    signal?: AbortSignal;
    timeoutMs: number;
    missingMessage: string;
  },
): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const child = crossSpawn.spawn(command, args, {
      windowsHide: true,
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (error: Error | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolvePromise(stdout);
    };
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      finish(
        new PluginError(
          "timeout",
          `${command} did not finish within ${Math.round(options.timeoutMs / 1000)} seconds.`,
        ),
      );
    }, options.timeoutMs);
    const abort = () => {
      child.kill("SIGTERM");
      finish(new PluginError("canceled", "The operation was canceled."));
    };
    options.signal?.addEventListener("abort", abort, { once: true });
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-4000);
    });
    child.on("error", (error) =>
      finish(
        new PluginError(
          "upstream",
          (error as NodeJS.ErrnoException).code === "ENOENT"
            ? options.missingMessage
            : error.message,
        ),
      ),
    );
    child.on("close", (code) => {
      if (code === 0) finish(null);
      else {
        const detail = stderr
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean)
          .slice(-3)
          .join(" ");
        finish(
          new PluginError(
            "upstream",
            detail || `${command} exited with ${code}.`,
          ),
        );
      }
    });
  });
}

function npmEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    NPM_CONFIG_UPDATE_NOTIFIER: "false",
    NPM_CONFIG_FUND: "false",
    NPM_CONFIG_AUDIT: "false",
  };
}

/**
 * Install production npm dependencies declared in `<pluginDir>/package.json`
 * (with lifecycle scripts disabled) so `PackageLoader` can link `node_modules`
 * into the plugin's runtime snapshot. Returns true when dependencies were installed.
 */
export async function installPluginNpmDependencies(
  pluginDir: string,
  options: { registry?: string; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<boolean> {
  const pkgPath = join(pluginDir, "package.json");
  let raw: string;
  try {
    raw = await readFile(pkgPath, "utf8");
  } catch {
    return false;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return false;
  }
  if (!isObject(parsed) || !isObject(parsed.dependencies)) return false;
  if (Object.keys(parsed.dependencies).length === 0) return false;
  const args = [
    "install",
    "--omit=dev",
    "--no-audit",
    "--no-fund",
    "--ignore-scripts",
    ...(options.registry ? ["--registry", options.registry] : []),
  ];
  await runCommand("npm", args, {
    cwd: pluginDir,
    env: npmEnv(),
    signal: options.signal,
    timeoutMs: options.timeoutMs ?? PLUGIN_GIT_TIMEOUT_MS,
    missingMessage: "npm is not installed on the Codex Deck machine.",
  });
  return true;
}

async function fetchNpmPluginPackage(
  source: Extract<PluginPackageSource, { kind: "npm" }>,
  options: FetchPluginPackageOptions,
): Promise<FetchedPluginPackage> {
  const timeoutMs = options.timeoutMs ?? PLUGIN_GIT_TIMEOUT_MS;
  const staging = await mkdtemp(join(tmpdir(), "codex-deck-npm-plugin-"));
  try {
    const cleanSpec = source.spec.startsWith("npm:")
      ? source.spec.slice(4)
      : source.spec;
    let tarballPath: string;
    if (/\.(?:tgz|tar\.gz)$/i.test(cleanSpec)) {
      const info = await stat(cleanSpec).catch(() => null);
      if (!info?.isFile())
        throw new PluginError("not-found", `${cleanSpec} is not a file.`);
      tarballPath = cleanSpec;
    } else {
      const args = [
        "pack",
        cleanSpec,
        "--pack-destination",
        staging,
        "--ignore-scripts",
        ...(source.registry ? ["--registry", source.registry] : []),
      ];
      try {
        await runCommand("npm", args, {
          cwd: staging,
          env: npmEnv(),
          signal: options.signal,
          timeoutMs,
          missingMessage: "npm is not installed on the Codex Deck machine.",
        });
      } catch (error) {
        throw new PluginError(
          (error as PluginError).code ?? "upstream",
          `Could not fetch npm package ${source.spec}: ${(error as Error).message}`,
        );
      }
      const packed = (await readdir(staging)).filter((name) =>
        name.endsWith(".tgz"),
      );
      if (!packed.length)
        throw new PluginError(
          "upstream",
          `npm pack did not produce a tarball for ${source.spec}.`,
        );
      tarballPath = join(staging, packed[0]);
    }

    const unpacked = join(staging, "unpacked");
    await mkdir(unpacked, { recursive: true });
    await runCommand("tar", ["-xzf", tarballPath, "-C", unpacked], {
      cwd: staging,
      signal: options.signal,
      timeoutMs,
      missingMessage: "tar is not installed on the Codex Deck machine.",
    });

    const pkgSubdir = join(unpacked, "package");
    const packageRoot = (await stat(pkgSubdir).catch(() => null))?.isDirectory()
      ? pkgSubdir
      : unpacked;

    let resolvedVersion: string | undefined;
    try {
      const pkgJson = JSON.parse(
        await readFile(join(packageRoot, "package.json"), "utf8"),
      ) as unknown;
      if (isObject(pkgJson) && typeof pkgJson.version === "string") {
        resolvedVersion = pkgJson.version.trim() || undefined;
      }
    } catch {
      // Optional package.json
    }

    const folder = source.directory
      ? join(packageRoot, ...source.directory.split("/"))
      : packageRoot;
    const where = source.directory
      ? `The folder ${source.directory} of npm:${cleanSpec}`
      : `npm:${cleanSpec}`;
    const files = await readPackageFolder(folder).catch((error) => {
      if ((error as PluginError).code === "not-found")
        throw new PluginError("not-found", `${where} does not exist.`);
      throw error;
    });
    return {
      upload: toPackage(files, where),
      files,
      origin: {
        ...source,
        ...(resolvedVersion ? { version: resolvedVersion } : {}),
      },
    };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

/** Read the package a source names. */
export async function fetchPluginPackage(
  source: PluginPackageSource,
  options: FetchPluginPackageOptions = {},
): Promise<FetchedPluginPackage> {
  const resolved = resolvePackageSource(
    source,
    options.relativeTo ?? null,
    options.homeDir,
  );
  if (resolved.kind === "path") {
    const files = await readPackageFolder(resolved.path);
    return {
      upload: toPackage(files, resolved.path),
      files,
      origin: resolved,
    };
  }
  if (resolved.kind === "npm") {
    return fetchNpmPluginPackage(resolved, options);
  }
  const timeoutMs = options.timeoutMs ?? PLUGIN_GIT_TIMEOUT_MS;
  const checkout = await mkdtemp(join(tmpdir(), "codex-deck-plugin-"));
  try {
    const git = (args: string[]) =>
      runGit(args, { cwd: checkout, signal: options.signal, timeoutMs });
    await git(["init", "-q"]);
    try {
      await git([
        "fetch",
        "--depth",
        "1",
        "--no-tags",
        "-q",
        resolved.url,
        resolved.ref ?? "HEAD",
      ]);
    } catch (error) {
      throw new PluginError(
        (error as PluginError).code ?? "upstream",
        `Could not fetch ${resolved.url}${resolved.ref ? ` at ${resolved.ref}` : ""}: ${(error as Error).message}`,
      );
    }
    await git(["checkout", "-q", "--detach", "FETCH_HEAD"]);
    const commit = (await git(["rev-parse", "HEAD"])).trim();
    const folder = resolved.directory
      ? join(checkout, ...resolved.directory.split("/"))
      : checkout;
    const where = resolved.directory
      ? `The folder ${resolved.directory} of ${resolved.url}`
      : resolved.url;
    const files = await readPackageFolder(folder).catch((error) => {
      if ((error as PluginError).code === "not-found")
        throw new PluginError("not-found", `${where} does not exist.`);
      throw error;
    });
    return {
      upload: toPackage(files, where),
      files,
      origin: { ...resolved, ...(commit ? { commit } : {}) },
    };
  } finally {
    await rm(checkout, { recursive: true, force: true });
  }
}
