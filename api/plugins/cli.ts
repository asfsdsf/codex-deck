/**
 * `codex-deck plugin ...` CLI commands: scaffold, install (npm, Git, or local
 * folder/link), remove, enable/disable, replace/restore, list, edit patches,
 * and inspect installed SDK/docs/examples paths — all safely cooperating with
 * a running Codex Deck daemon through the same locks and atomic writes.
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  lstat,
  mkdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { Command } from "commander";
import { PROTECTED_PLUGINS, parsePluginPatch } from "./composition";
import { evaluateDependencies, type DependencyCandidate } from "./dependencies";
import { dumpPlugins, type PluginDump } from "./dump";
import { PluginError } from "./errors";
import { PackageLoader } from "./loader";
import {
  BUILTIN_PLUGIN_ID_PREFIX,
  PLUGIN_MANIFEST_FILE,
  isAbsoluteSourcePath,
  isGitUrl,
  isValidNpmRegistryUrl,
  isValidNpmSpec,
  isValidPluginId,
  normalizeRepositoryDirectory,
} from "./manifest";
import {
  PLUGIN_RESERVED_IDS,
  installPluginPackage,
  uninstallPluginPackage,
} from "./package";
import { PluginPatchStore } from "./patches";
import { globalPluginDeckDir } from "./paths";
import { PluginRegistry } from "./registry";
import { fetchPluginPackage, installPluginNpmDependencies } from "./source";
import type {
  PluginManifest,
  PluginPackageOrigin,
  PluginPackageSource,
  PluginScope,
} from "./types";

export interface CliBuiltinMeta {
  manifest: PluginManifest;
  canDisable: boolean;
  defaultEnabled: boolean;
  scope?: PluginScope;
}

export interface PluginCliContext {
  deckDir: string;
  globalDeckDir: string;
  builtins: readonly CliBuiltinMeta[];
  packageRoot: string;
  homeDir?: string;
}

export interface InitPluginOptions {
  id: string;
  scope?: PluginScope;
  outDir?: string;
  name?: string;
  description?: string;
  kind?: "both" | "client" | "server";
  replaces?: string[];
}

export interface InitPluginResult {
  id: string;
  uuid: string;
  dir: string;
  scope: PluginScope | "custom";
  files: string[];
}

export interface AddPluginOptions {
  source: string;
  from?: "auto" | "npm" | "git" | "path";
  scope?: PluginScope;
  ref?: string;
  directory?: string;
  registry?: string;
  link?: boolean;
  installDeps?: boolean;
  replace?: string;
}

export interface AddPluginResult {
  id: string;
  uuid: string;
  name: string;
  version: string;
  scope: PluginScope;
  dir: string;
  replacedExisting: boolean;
  linked: boolean;
  enabled: boolean;
  installedDependencies: boolean;
  origin: PluginPackageOrigin;
  unmetDependencies: Array<{
    uuid: string;
    name: string | null;
    status: string;
  }>;
  replacedTarget?: string;
}

export interface RemovePluginResult {
  id: string;
  scope: PluginScope;
}

export interface TogglePluginResult {
  id: string;
  enabled: boolean;
  scope: PluginScope;
  pinnedBy?: string;
}

export interface ReplacePluginResult {
  targetId: string;
  replacedBy: string | null;
  pinnedBy?: string;
}

export interface SdkPathsInfo {
  packageRoot: string;
  sdkEntry: string;
  sdkTypes: string;
  testingEntry: string;
  testingTypes: string;
  docs: {
    plugins: string;
    architecture: string;
    agents: string;
  };
  examples: string;
}

function titleFromId(id: string): string {
  return id
    .split(/[-_.]+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join(" ");
}

function validateNewPluginId(id: string): void {
  if (!isValidPluginId(id)) {
    throw new PluginError(
      "invalid-input",
      "Plugin id must be 1 to 64 lowercase letters, digits, dots, underscores or hyphens, starting with a letter or digit.",
    );
  }
  if (id.startsWith(BUILTIN_PLUGIN_ID_PREFIX)) {
    throw new PluginError(
      "not-permitted",
      `The "${BUILTIN_PLUGIN_ID_PREFIX}" ID prefix is reserved for built-in plugins.`,
    );
  }
  if (PLUGIN_RESERVED_IDS.has(id)) {
    throw new PluginError(
      "invalid-input",
      `The plugin ID "${id}" is reserved by Codex Deck.`,
    );
  }
}

function expandUserPath(value: string, home: string): string {
  if (value === "~") return home;
  if (value.startsWith("~/") || value.startsWith("~\\"))
    return join(home, value.slice(2));
  return value;
}

/** Resolve a CLI argument into a `PluginPackageSource`. */
export async function resolveCliSource(
  input: string,
  options: {
    from?: "auto" | "npm" | "git" | "path";
    ref?: string;
    directory?: string;
    registry?: string;
    homeDir?: string;
  } = {},
): Promise<PluginPackageSource> {
  const raw = input.trim();
  if (!raw) throw new PluginError("invalid-input", "Specify a plugin source.");
  const from = options.from ?? "auto";
  const home = options.homeDir ?? homedir();
  let directory: string | undefined;
  if (options.directory !== undefined && options.directory.trim() !== "") {
    const normalized = normalizeRepositoryDirectory(options.directory.trim());
    if (normalized === null) {
      throw new PluginError(
        "invalid-input",
        'The --directory option must be a relative path inside the package (no "..").',
      );
    }
    directory = normalized || undefined;
  }

  const buildGit = (): PluginPackageSource => {
    if (!isGitUrl(raw)) {
      throw new PluginError(
        "invalid-input",
        `"${raw}" is not a valid Git repository URL.`,
      );
    }
    return {
      kind: "git",
      url: raw,
      ...(options.ref?.trim() ? { ref: options.ref.trim() } : {}),
      ...(directory ? { directory } : {}),
    };
  };

  const buildNpm = (): PluginPackageSource => {
    const spec = /\.(?:tgz|tar\.gz)$/i.test(raw)
      ? resolve(expandUserPath(raw, home))
      : raw;
    if (!isValidNpmSpec(spec)) {
      throw new PluginError(
        "invalid-input",
        `"${raw}" is not a valid npm package spec or .tgz archive.`,
      );
    }
    const registry = options.registry?.trim();
    if (registry && !isValidNpmRegistryUrl(registry)) {
      throw new PluginError(
        "invalid-input",
        "The --registry option must be an http:// or https:// URL.",
      );
    }
    return {
      kind: "npm",
      spec,
      ...(registry ? { registry } : {}),
      ...(directory ? { directory } : {}),
    };
  };

  const buildPath = (): PluginPackageSource => ({
    kind: "path",
    path: resolve(expandUserPath(raw, home)),
  });

  if (from === "git") return buildGit();
  if (from === "npm") return buildNpm();
  if (from === "path") return buildPath();

  // Auto-detect source kind.
  if (raw.startsWith("npm:") || /\.(?:tgz|tar\.gz)$/i.test(raw)) {
    return buildNpm();
  }
  if (isGitUrl(raw)) {
    return buildGit();
  }
  const expanded = expandUserPath(raw, home);
  if (
    isAbsoluteSourcePath(raw) ||
    raw.startsWith("./") ||
    raw.startsWith("../") ||
    raw === "." ||
    raw === ".."
  ) {
    return buildPath();
  }
  const existing = await stat(resolve(expanded)).catch(() => null);
  if (existing?.isDirectory()) {
    return buildPath();
  }
  if (isValidNpmSpec(raw)) {
    return buildNpm();
  }
  return buildPath();
}

function makeStarterClient(id: string, name: string): string {
  return `/** @type {import("codex-deck/plugin-sdk").ClientModule} */
export default {
  apply(ctx) {
    ctx.commands.register({
      id: "${id}",
      title: "${name}",
      description: "Run the ${name} plugin command",
      run() {
        ctx.notify.toast({
          tone: "info",
          title: "${name}",
          message: "Hello from ${id}!",
        });
      },
    });
  },
};
`;
}

function makeStarterServer(id: string): string {
  return `/** @type {import("codex-deck/plugin-sdk").PluginDefinition} */
export default {
  apply(ctx) {
    ctx.routes.get("/ping", (c) => c.json({ ok: true, plugin: "${id}" }));
    ctx.logger.info("${id} server plugin started");
  },
};
`;
}

/** Scaffold a new Codex Deck plugin package. */
export async function initPluginCli(
  ctx: PluginCliContext,
  options: InitPluginOptions,
): Promise<InitPluginResult> {
  const id = options.id.trim();
  validateNewPluginId(id);
  const kind = options.kind ?? "both";
  if (kind !== "both" && kind !== "client" && kind !== "server") {
    throw new PluginError(
      "invalid-input",
      'The --kind option must be "both", "client", or "server".',
    );
  }
  const replaces = (options.replaces ?? [])
    .map((item) => item.trim())
    .filter(Boolean);
  for (const target of replaces) {
    if (!isValidPluginId(target) || target === id) {
      throw new PluginError(
        "invalid-input",
        `Invalid replaces target "${target}".`,
      );
    }
  }

  const scope = options.scope ?? "home";
  const targetDir = options.outDir
    ? resolve(expandUserPath(options.outDir, ctx.homeDir ?? homedir()))
    : join(scope === "global" ? ctx.globalDeckDir : ctx.deckDir, "plugins", id);

  const existing = await lstat(targetDir).catch(() => null);
  if (existing) {
    throw new PluginError(
      "conflict",
      `Target directory already exists: ${targetDir}`,
    );
  }

  const uuid = randomUUID();
  const name = options.name?.trim() || titleFromId(id);
  const description =
    options.description?.trim() || `Custom Codex Deck plugin (${id}).`;
  const hasServer = kind === "both" || kind === "server";
  const hasClient = kind === "both" || kind === "client";

  const manifest: Record<string, unknown> = {
    id,
    uuid,
    name,
    version: "0.1.0",
    description,
    ...(hasServer ? { server: "server.mjs" } : {}),
    ...(hasClient ? { client: "client.mjs" } : {}),
    ...(replaces.length ? { replaces } : {}),
  };

  const pkgJson = {
    name: `codex-deck-plugin-${id}`,
    version: "0.1.0",
    type: "module",
    private: true,
    description,
  };

  await mkdir(targetDir, { recursive: true });
  const files: string[] = [];
  await writeFile(
    join(targetDir, PLUGIN_MANIFEST_FILE),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );
  files.push(PLUGIN_MANIFEST_FILE);

  await writeFile(
    join(targetDir, "package.json"),
    `${JSON.stringify(pkgJson, null, 2)}\n`,
    "utf8",
  );
  files.push("package.json");

  if (hasServer) {
    await writeFile(
      join(targetDir, "server.mjs"),
      makeStarterServer(id),
      "utf8",
    );
    files.push("server.mjs");
  }
  if (hasClient) {
    await writeFile(
      join(targetDir, "client.mjs"),
      makeStarterClient(id, name),
      "utf8",
    );
    files.push("client.mjs");
  }

  return {
    id,
    uuid,
    dir: targetDir,
    scope: options.outDir ? "custom" : scope,
    files,
  };
}

function loaderFor(deckDir: string): PackageLoader {
  return new PackageLoader({
    pluginsDir: join(deckDir, "plugins"),
    cacheDir: join(deckDir, "plugin-cache"),
  });
}

function registryFor(deckDir: string): PluginRegistry {
  return new PluginRegistry(join(deckDir, "plugin-registry.json"));
}

async function scanInstalled(ctx: PluginCliContext) {
  const [home, global, stored, globalStored] = await Promise.all([
    loaderFor(ctx.deckDir).scan(),
    loaderFor(ctx.globalDeckDir).scan(),
    registryFor(ctx.deckDir).read(),
    registryFor(ctx.globalDeckDir).read(),
  ]);
  return { home, global, stored, globalStored };
}

/** Install a plugin from npm, Git, or a local folder (or symlink for dev). */
export async function addPluginCli(
  ctx: PluginCliContext,
  options: AddPluginOptions,
): Promise<AddPluginResult> {
  const scope = options.scope ?? "home";
  const targetDeckDir = scope === "global" ? ctx.globalDeckDir : ctx.deckDir;
  const source = await resolveCliSource(options.source, {
    from: options.from,
    ref: options.ref,
    directory: options.directory,
    registry: options.registry,
    homeDir: ctx.homeDir,
  });

  if (options.link && source.kind !== "path") {
    throw new PluginError(
      "invalid-input",
      "The --link option can only be used with a local folder path.",
    );
  }

  const fetched = await fetchPluginPackage(source, {
    homeDir: ctx.homeDir,
  });
  const { manifest } = fetched.upload;
  validateNewPluginId(manifest.id);

  // Check collisions against built-ins and installed packages across both scopes.
  const { home, global, stored, globalStored } = await scanInstalled(ctx);
  const builtinClash = ctx.builtins.find(
    (item) =>
      item.manifest.id === manifest.id || item.manifest.uuid === manifest.uuid,
  );
  if (builtinClash) {
    throw new PluginError(
      "conflict",
      `Plugin "${manifest.id}" conflicts with built-in plugin "${builtinClash.manifest.id}".`,
    );
  }

  const otherRecords = scope === "global" ? home.records : global.records;
  const sameRecords = scope === "global" ? global.records : home.records;
  const otherClash = otherRecords.find(
    (record) =>
      record.id === manifest.id || record.manifest.uuid === manifest.uuid,
  );
  if (otherClash) {
    const otherScope = scope === "global" ? "this Codex home" : "all homes";
    throw new PluginError(
      "conflict",
      `Plugin "${otherClash.id}" is already installed in ${otherScope}. Remove it there first.`,
    );
  }
  const sameUuidClash = sameRecords.find(
    (record) =>
      record.manifest.uuid === manifest.uuid && record.id !== manifest.id,
  );
  if (sameUuidClash) {
    throw new PluginError(
      "conflict",
      `Another installed plugin ("${sameUuidClash.id}") already uses UUID ${manifest.uuid}.`,
    );
  }
  const sameIdExisting = sameRecords.find(
    (record) => record.id === manifest.id,
  );
  if (sameIdExisting && sameIdExisting.manifest.uuid !== manifest.uuid) {
    throw new PluginError(
      "conflict",
      `Installed plugin "${manifest.id}" has a different UUID (${sameIdExisting.manifest.uuid}). Uninstall it first.`,
    );
  }

  // Evaluate dependencies against currently installed plugins.
  const candidates: DependencyCandidate[] = [
    ...ctx.builtins.map((item) => {
      const itemScope = item.scope ?? ("home" as const);
      const homeOn =
        !item.canDisable ||
        (stored[item.manifest.id]?.enabled ?? item.defaultEnabled);
      const globalOn =
        itemScope !== "global" ||
        !item.canDisable ||
        (globalStored[item.manifest.id]?.enabled ?? true);
      return {
        id: item.manifest.id,
        uuid: item.manifest.uuid,
        name: item.manifest.name,
        version: item.manifest.version,
        source: "builtin" as const,
        scope: itemScope,
        enabled: itemScope === "global" ? globalOn && homeOn : homeOn,
        ...(itemScope === "global" ? { globalEnabled: globalOn } : {}),
        dependencies: item.manifest.dependencies ?? [],
      };
    }),
    ...[...global.records, ...home.records]
      .filter((record) => record.id !== manifest.id)
      .map((record) => {
        const recordScope = global.records.includes(record)
          ? ("global" as const)
          : ("home" as const);
        const homeOn = stored[record.id]?.enabled ?? true;
        const globalOn =
          recordScope !== "global" ||
          (globalStored[record.id]?.enabled ?? true);
        return {
          id: record.id,
          uuid: record.manifest.uuid,
          name: record.manifest.name,
          version: record.manifest.version,
          source: "package" as const,
          scope: recordScope,
          enabled: recordScope === "global" ? globalOn && homeOn : homeOn,
          ...(recordScope === "global" ? { globalEnabled: globalOn } : {}),
          dependencies: record.manifest.dependencies ?? [],
        };
      }),
    {
      id: manifest.id,
      uuid: manifest.uuid,
      name: manifest.name,
      version: manifest.version,
      source: "package" as const,
      scope,
      enabled: true,
      dependencies: manifest.dependencies ?? [],
    },
  ];
  const depStates = evaluateDependencies(
    manifest.dependencies ?? [],
    candidates,
  );
  const incompatible = depStates.filter((dep) => dep.status === "incompatible");
  if (incompatible.length) {
    const detail = incompatible
      .map(
        (dep) =>
          `${dep.name ?? dep.uuid} (needs ${dep.version}, installed ${dep.installed?.version ?? "unknown"})`,
      )
      .join(", ");
    throw new PluginError(
      "conflict",
      `Incompatible plugin dependencies: ${detail}.`,
    );
  }
  const unmet = depStates.filter((dep) => dep.status !== "ok");
  const shouldEnable = unmet.length === 0;

  let installedDir: string;
  let replacedExisting = false;
  if (options.link && source.kind === "path") {
    const pluginsDir = resolve(targetDeckDir, "plugins");
    await mkdir(pluginsDir, { recursive: true });
    const target = join(pluginsDir, manifest.id);
    const existingEntry = await lstat(target).catch(() => null);
    if (existingEntry) {
      throw new PluginError(
        "conflict",
        `${target} already exists. Remove it before linking.`,
      );
    }
    const realSource = await realpath(source.path);
    await symlink(
      realSource,
      target,
      process.platform === "win32" ? "junction" : "dir",
    );
    installedDir = target;
  } else {
    const installed = await installPluginPackage(targetDeckDir, fetched.upload);
    installedDir = installed.dir;
    replacedExisting = installed.replaced;
  }

  let installedDependencies = false;
  if (!options.link && options.installDeps !== false) {
    try {
      installedDependencies = await installPluginNpmDependencies(installedDir, {
        registry: source.kind === "npm" ? source.registry : undefined,
      });
    } catch (error) {
      if (!replacedExisting) {
        await rm(installedDir, { recursive: true, force: true }).catch(
          () => undefined,
        );
      }
      throw error;
    }
  }

  const originRegistry = registryFor(targetDeckDir);
  await originRegistry.setOrigin(manifest.id, fetched.origin);
  if (!shouldEnable) {
    await registryFor(ctx.deckDir).setEnabled(manifest.id, false);
  }

  let replacedTarget: string | undefined;
  if (options.replace?.trim()) {
    const targetId = options.replace.trim();
    if (!shouldEnable) {
      throw new PluginError(
        "conflict",
        `Installed "${manifest.id}" disabled due to unmet dependencies, so it cannot replace "${targetId}" yet.`,
      );
    }
    await setPluginReplacementCli(ctx, targetId, manifest.id);
    replacedTarget = targetId;
  }

  return {
    id: manifest.id,
    uuid: manifest.uuid,
    name: manifest.name,
    version: manifest.version,
    scope,
    dir: installedDir,
    replacedExisting,
    linked: options.link === true,
    enabled: shouldEnable,
    installedDependencies,
    origin: fetched.origin,
    unmetDependencies: unmet.map((dep) => ({
      uuid: dep.uuid,
      name: dep.name,
      status: dep.status,
    })),
    ...(replacedTarget ? { replacedTarget } : {}),
  };
}

/** Uninstall a package plugin from home or global scope. */
export async function removePluginCli(
  ctx: PluginCliContext,
  id: string,
  scope?: PluginScope,
): Promise<RemovePluginResult> {
  const cleanId = id.trim();
  if (!isValidPluginId(cleanId)) {
    throw new PluginError("invalid-input", `Invalid plugin ID "${id}".`);
  }
  if (cleanId.startsWith(BUILTIN_PLUGIN_ID_PREFIX)) {
    throw new PluginError(
      "not-permitted",
      "Built-in plugins cannot be removed. Disable or replace them instead.",
    );
  }

  let targetScope = scope;
  if (!targetScope) {
    const inHome = await lstat(join(ctx.deckDir, "plugins", cleanId)).catch(
      () => null,
    );
    const inGlobal = await lstat(
      join(ctx.globalDeckDir, "plugins", cleanId),
    ).catch(() => null);
    if (inHome) targetScope = "home";
    else if (inGlobal) targetScope = "global";
    else {
      throw new PluginError(
        "not-found",
        `Plugin "${cleanId}" is not installed.`,
      );
    }
  }

  const targetDeckDir =
    targetScope === "global" ? ctx.globalDeckDir : ctx.deckDir;
  await uninstallPluginPackage({
    deckDir: targetDeckDir,
    id: cleanId,
    registry: registryFor(targetDeckDir),
    loader: loaderFor(targetDeckDir),
  });

  // Clear home-level enablement/replacement references to the removed plugin.
  const homeRegistry = registryFor(ctx.deckDir);
  if (targetScope === "global") {
    await homeRegistry.remove(cleanId);
  }
  const entries = await homeRegistry.read();
  for (const [otherId, entry] of Object.entries(entries)) {
    if (entry.replacedBy === cleanId) {
      await homeRegistry.setReplacement(otherId, null);
    }
  }

  return { id: cleanId, scope: targetScope };
}

/** Enable or disable a plugin in this Codex home, or globally for a global plugin. */
export async function setPluginEnabledCli(
  ctx: PluginCliContext,
  id: string,
  enabled: boolean,
  scope: PluginScope = "home",
): Promise<TogglePluginResult> {
  const cleanId = id.trim();
  if (!isValidPluginId(cleanId)) {
    throw new PluginError("invalid-input", `Invalid plugin ID "${id}".`);
  }
  const dump = await dumpPlugins({
    deckDir: ctx.deckDir,
    globalDeckDir: ctx.globalDeckDir,
    builtins: ctx.builtins,
  });
  const entry = dump.plugins.find((plugin) => plugin.id === cleanId);
  if (!entry) {
    throw new PluginError("not-found", `Plugin "${cleanId}" is not installed.`);
  }
  if (scope === "global" && entry.scope !== "global") {
    throw new PluginError(
      "not-permitted",
      `Plugin "${cleanId}" is not a global plugin.`,
    );
  }
  const builtin = ctx.builtins.find((item) => item.manifest.id === cleanId);
  if (!enabled && builtin && !builtin.canDisable) {
    throw new PluginError(
      "not-permitted",
      `Built-in plugin "${cleanId}" is required and cannot be disabled (you can replace it instead).`,
    );
  }
  await registryFor(
    scope === "global" ? ctx.globalDeckDir : ctx.deckDir,
  ).setEnabled(cleanId, enabled);
  return {
    id: cleanId,
    enabled,
    scope,
    ...(entry.setBy?.enabled ? { pinnedBy: entry.setBy.enabled } : {}),
  };
}

/** Set or clear a replacement plugin in this Codex home. */
export async function setPluginReplacementCli(
  ctx: PluginCliContext,
  targetId: string,
  replacementId: string | null,
): Promise<ReplacePluginResult> {
  const target = targetId.trim();
  const by = replacementId === null ? null : replacementId.trim();
  if (!isValidPluginId(target)) {
    throw new PluginError("invalid-input", `Invalid plugin ID "${targetId}".`);
  }
  if (PROTECTED_PLUGINS.has(target)) {
    throw new PluginError(
      "not-permitted",
      `Plugin "${target}" is protected and cannot be replaced.`,
    );
  }
  if (by !== null) {
    if (!isValidPluginId(by)) {
      throw new PluginError(
        "invalid-input",
        `Invalid replacement plugin ID "${replacementId}".`,
      );
    }
    if (by === target) {
      throw new PluginError(
        "invalid-input",
        `Plugin "${target}" cannot replace itself.`,
      );
    }
  }
  const dump = await dumpPlugins({
    deckDir: ctx.deckDir,
    globalDeckDir: ctx.globalDeckDir,
    builtins: ctx.builtins,
  });
  const targetEntry = dump.plugins.find((plugin) => plugin.id === target);
  if (!targetEntry) {
    throw new PluginError("not-found", `Plugin "${target}" is not installed.`);
  }
  if (by !== null && !dump.plugins.some((plugin) => plugin.id === by)) {
    throw new PluginError("not-found", `Plugin "${by}" is not installed.`);
  }
  await registryFor(ctx.deckDir).setReplacement(target, by);
  return {
    targetId: target,
    replacedBy: by,
    ...(targetEntry.setBy?.replaceWith
      ? { pinnedBy: targetEntry.setBy.replaceWith }
      : {}),
  };
}

export async function readPatchCli(
  ctx: PluginCliContext,
  scope: PluginScope = "home",
) {
  const store = new PluginPatchStore(
    scope,
    scope === "global" ? ctx.globalDeckDir : ctx.deckDir,
  );
  return store.read();
}

export async function writePatchCli(
  ctx: PluginCliContext,
  text: string,
  scope: PluginScope = "home",
) {
  parsePluginPatch(text);
  const store = new PluginPatchStore(
    scope,
    scope === "global" ? ctx.globalDeckDir : ctx.deckDir,
  );
  const current = await store.read();
  await store.write(text, current.rev);
  return store.read();
}

/** Locate bundled SDK types, test kit, docs, and examples inside the installed package. */
export function sdkPathsCli(packageRoot: string): SdkPathsInfo {
  const root = resolve(packageRoot);
  const bundledSdkTypes = join(root, "dist", "plugin-sdk", "index.d.ts");
  const bundledSdkEntry = join(root, "dist", "plugin-sdk", "index.js");
  const bundledTestEntry = join(root, "dist", "plugin-testing.js");
  const bundledTestTypes = join(root, "dist", "plugin-testing.d.ts");
  return {
    packageRoot: root,
    sdkEntry: existsSync(bundledSdkEntry)
      ? bundledSdkEntry
      : join(root, "plugin-sdk", "index.mjs"),
    sdkTypes: existsSync(bundledSdkTypes)
      ? bundledSdkTypes
      : join(root, "plugin-sdk", "index.d.ts"),
    testingEntry: existsSync(bundledTestEntry)
      ? bundledTestEntry
      : join(root, "plugin-sdk", "testing.mjs"),
    testingTypes: existsSync(bundledTestTypes)
      ? bundledTestTypes
      : join(root, "plugin-sdk", "testing.d.ts"),
    docs: {
      plugins: join(root, "docs", "DECK_PLUGINS.md"),
      architecture: join(root, "docs", "PLUGIN_ARCHITECTURE.md"),
      agents: join(root, "docs", "ACP_AGENTS.md"),
    },
    examples: join(root, "examples", "deck-plugins"),
  };
}

function formatDumpTable(
  dump: PluginDump,
  options: { packagesOnly?: boolean; all?: boolean },
): string {
  const rows = dump.plugins.filter((plugin) => {
    if (options.packagesOnly && plugin.source !== "package") return false;
    if (
      !options.all &&
      plugin.source === "builtin" &&
      plugin.state === "disabled"
    )
      return false;
    return true;
  });
  if (rows.length === 0) return "No matching plugins.\n";
  const lines = rows.map((plugin) => {
    const state = plugin.replacedBy
      ? `replaced -> ${plugin.replacedBy}`
      : plugin.state === "disabled" && plugin.globalEnabled === false
        ? "disabled (global)"
        : plugin.state;
    const pinned = plugin.setBy ? " [patched]" : "";
    return `${plugin.id.padEnd(34)} ${state.padEnd(24)} ${plugin.source.padEnd(8)} ${plugin.scope}${pinned}`;
  });
  if (dump.problems.length) {
    lines.push("", "Problems:");
    for (const problem of dump.problems) lines.push(`  - ${problem}`);
  }
  return `${lines.join("\n")}\n`;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function writeStdout(text: string): Promise<void> {
  await new Promise<void>((resolveWrite) => {
    process.stdout.write(text, () => resolveWrite());
  });
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Register `codex-deck plugin <subcommand>` on the root Commander program. */
export function registerPluginCliCommands(
  program: Command,
  config: {
    packageRoot: string;
    builtins: readonly CliBuiltinMeta[];
    resolveCodexDir: (cliDir?: string) => string;
  },
): void {
  const contextFor = (dirOpt?: string): PluginCliContext => {
    const rootDir =
      program.getOptionValueSource("dir") === "cli"
        ? (program.opts<{ dir?: string }>().dir ?? undefined)
        : undefined;
    const codexDir = config.resolveCodexDir(dirOpt ?? rootDir);
    return {
      deckDir: join(codexDir, "codex-deck"),
      globalDeckDir: globalPluginDeckDir(codexDir),
      builtins: config.builtins,
      packageRoot: config.packageRoot,
    };
  };

  const run =
    <A extends unknown[]>(fn: (...args: A) => Promise<void>) =>
    async (...args: A) => {
      try {
        await fn(...args);
      } catch (error) {
        process.stderr.write(`Error: ${toMessage(error)}\n`);
        process.exitCode = 1;
      }
    };

  const pluginCmd = program
    .command("plugin")
    .description(
      "Manage Codex Deck plugins, npm/Git/local installs, patches, and SDK paths",
    );

  pluginCmd
    .command("list")
    .alias("ls")
    .description(
      "List built-in and installed plugins and their effective state",
    )
    .option("-d, --dir <path>", "Codex directory path")
    .option("--packages", "Show only user-installed package plugins")
    .option("-a, --all", "Include disabled built-in plugins")
    .option("--json", "Output full composition as JSON")
    .action(
      run(
        async (opts: {
          dir?: string;
          packages?: boolean;
          all?: boolean;
          json?: boolean;
        }) => {
          const ctx = contextFor(opts.dir);
          const dump = await dumpPlugins({
            deckDir: ctx.deckDir,
            globalDeckDir: ctx.globalDeckDir,
            builtins: ctx.builtins,
          });
          if (opts.json) {
            const output = opts.packages
              ? {
                  ...dump,
                  plugins: dump.plugins.filter(
                    (plugin) => plugin.source === "package",
                  ),
                }
              : dump;
            await writeStdout(`${JSON.stringify(output, null, 2)}\n`);
          } else {
            await writeStdout(
              formatDumpTable(dump, {
                packagesOnly: opts.packages,
                all: opts.all,
              }),
            );
          }
        },
      ),
    );

  pluginCmd
    .command("init <id>")
    .alias("create")
    .description(
      "Scaffold a starter plugin directly into your Codex Deck plugins folder",
    )
    .option("-d, --dir <path>", "Codex directory path")
    .option("-g, --global", "Create in the all-homes global plugins folder")
    .option("--out <path>", "Create in a custom directory instead of plugins/")
    .option("--name <name>", "Human-readable plugin name")
    .option("--description <text>", "Short plugin description")
    .option(
      "--kind <kind>",
      "Modules to scaffold: both, client, or server",
      "both",
    )
    .option(
      "--replaces <ids>",
      "Comma-separated plugin IDs this plugin can replace",
    )
    .option("--json", "Output result as JSON")
    .action(
      run(
        async (
          id: string,
          opts: {
            dir?: string;
            global?: boolean;
            out?: string;
            name?: string;
            description?: string;
            kind?: "both" | "client" | "server";
            replaces?: string;
            json?: boolean;
          },
        ) => {
          const ctx = contextFor(opts.dir);
          const result = await initPluginCli(ctx, {
            id,
            scope: opts.global ? "global" : "home",
            outDir: opts.out,
            name: opts.name,
            description: opts.description,
            kind: opts.kind,
            replaces: opts.replaces ? opts.replaces.split(",") : undefined,
          });
          if (opts.json) {
            await writeStdout(`${JSON.stringify(result, null, 2)}\n`);
          } else {
            await writeStdout(
              `Created plugin "${result.id}" (${result.uuid}) at ${result.dir}\nFiles: ${result.files.join(", ")}\n`,
            );
          }
        },
      ),
    );

  pluginCmd
    .command("add <source>")
    .alias("install")
    .description(
      "Install a plugin from npm, a Git repository, or a local folder",
    )
    .option("-d, --dir <path>", "Codex directory path")
    .option("-g, --global", "Install for all Codex homes")
    .option("--from <kind>", "Source kind: auto, npm, git, or path", "auto")
    .option("--ref <ref>", "Git branch, tag, or commit")
    .option(
      "--directory <path>",
      "Subfolder inside the Git repo or npm package",
    )
    .option("--registry <url>", "Custom npm registry URL")
    .option("--link", "Symlink a local folder for live development")
    .option(
      "--no-install-deps",
      "Skip installing runtime npm dependencies from package.json",
    )
    .option(
      "--replace <targetId>",
      "Use this plugin in place of another plugin right away",
    )
    .option("--json", "Output result as JSON")
    .action(
      run(
        async (
          source: string,
          opts: {
            dir?: string;
            global?: boolean;
            from?: "auto" | "npm" | "git" | "path";
            ref?: string;
            directory?: string;
            registry?: string;
            link?: boolean;
            installDeps?: boolean;
            replace?: string;
            json?: boolean;
          },
        ) => {
          const ctx = contextFor(opts.dir);
          const result = await addPluginCli(ctx, {
            source,
            from: opts.from,
            scope: opts.global ? "global" : "home",
            ref: opts.ref,
            directory: opts.directory,
            registry: opts.registry,
            link: opts.link,
            installDeps: opts.installDeps,
            replace: opts.replace,
          });
          if (opts.json) {
            await writeStdout(`${JSON.stringify(result, null, 2)}\n`);
          } else {
            const verb = result.linked
              ? "Linked"
              : result.replacedExisting
                ? "Updated"
                : "Installed";
            const lines = [
              `${verb} ${result.id}@${result.version} (${result.scope}) -> ${result.dir}`,
            ];
            if (result.installedDependencies) {
              lines.push("Installed runtime npm dependencies.");
            }
            if (result.replacedTarget) {
              lines.push(`Set as replacement for ${result.replacedTarget}.`);
            }
            if (!result.enabled && result.unmetDependencies.length) {
              lines.push(
                `Installed disabled due to unmet dependencies: ${result.unmetDependencies
                  .map((dep) => `${dep.name ?? dep.uuid} (${dep.status})`)
                  .join(", ")}`,
              );
            }
            await writeStdout(`${lines.join("\n")}\n`);
          }
        },
      ),
    );

  pluginCmd
    .command("remove <id>")
    .aliases(["rm", "uninstall"])
    .description("Uninstall a package plugin and remove its data")
    .option("-d, --dir <path>", "Codex directory path")
    .option("-g, --global", "Remove from the all-homes global plugins folder")
    .option("--json", "Output result as JSON")
    .action(
      run(
        async (
          id: string,
          opts: { dir?: string; global?: boolean; json?: boolean },
        ) => {
          const ctx = contextFor(opts.dir);
          const result = await removePluginCli(
            ctx,
            id,
            opts.global ? "global" : undefined,
          );
          if (opts.json) {
            await writeStdout(`${JSON.stringify(result, null, 2)}\n`);
          } else {
            await writeStdout(
              `Removed plugin "${result.id}" (${result.scope}).\n`,
            );
          }
        },
      ),
    );

  pluginCmd
    .command("enable <id>")
    .description(
      "Enable a plugin in this Codex home (or globally for a global plugin)",
    )
    .option("-d, --dir <path>", "Codex directory path")
    .option("-g, --global", "Enable a global plugin across all Codex homes")
    .option("--json", "Output result as JSON")
    .action(
      run(
        async (
          id: string,
          opts: { dir?: string; global?: boolean; json?: boolean },
        ) => {
          const ctx = contextFor(opts.dir);
          const result = await setPluginEnabledCli(
            ctx,
            id,
            true,
            opts.global ? "global" : "home",
          );
          if (opts.json) {
            await writeStdout(`${JSON.stringify(result, null, 2)}\n`);
          } else {
            const where = result.scope === "global" ? " globally" : "";
            const note = result.pinnedBy
              ? ` (note: pinned by ${result.pinnedBy})`
              : "";
            await writeStdout(`Enabled "${result.id}"${where}${note}.\n`);
          }
        },
      ),
    );

  pluginCmd
    .command("disable <id>")
    .description(
      "Disable a plugin in this Codex home (or globally for a global plugin)",
    )
    .option("-d, --dir <path>", "Codex directory path")
    .option("-g, --global", "Disable a global plugin across all Codex homes")
    .option("--json", "Output result as JSON")
    .action(
      run(
        async (
          id: string,
          opts: { dir?: string; global?: boolean; json?: boolean },
        ) => {
          const ctx = contextFor(opts.dir);
          const result = await setPluginEnabledCli(
            ctx,
            id,
            false,
            opts.global ? "global" : "home",
          );
          if (opts.json) {
            await writeStdout(`${JSON.stringify(result, null, 2)}\n`);
          } else {
            const where = result.scope === "global" ? " globally" : "";
            const note = result.pinnedBy
              ? ` (note: pinned by ${result.pinnedBy})`
              : "";
            await writeStdout(`Disabled "${result.id}"${where}${note}.\n`);
          }
        },
      ),
    );

  pluginCmd
    .command("replace <targetId> <replacementId>")
    .description(
      "Run <replacementId> in place of <targetId> in this Codex home",
    )
    .option("-d, --dir <path>", "Codex directory path")
    .option("--json", "Output result as JSON")
    .action(
      run(
        async (
          targetId: string,
          replacementId: string,
          opts: { dir?: string; json?: boolean },
        ) => {
          const ctx = contextFor(opts.dir);
          const result = await setPluginReplacementCli(
            ctx,
            targetId,
            replacementId,
          );
          if (opts.json) {
            await writeStdout(`${JSON.stringify(result, null, 2)}\n`);
          } else {
            const note = result.pinnedBy
              ? ` (note: pinned by ${result.pinnedBy})`
              : "";
            await writeStdout(
              `Replaced "${result.targetId}" with "${result.replacedBy}"${note}.\n`,
            );
          }
        },
      ),
    );

  pluginCmd
    .command("restore <targetId>")
    .description("Restore the original <targetId> plugin in this Codex home")
    .option("-d, --dir <path>", "Codex directory path")
    .option("--json", "Output result as JSON")
    .action(
      run(async (targetId: string, opts: { dir?: string; json?: boolean }) => {
        const ctx = contextFor(opts.dir);
        const result = await setPluginReplacementCli(ctx, targetId, null);
        if (opts.json) {
          await writeStdout(`${JSON.stringify(result, null, 2)}\n`);
        } else {
          const note = result.pinnedBy
            ? ` (note: pinned by ${result.pinnedBy})`
            : "";
          await writeStdout(`Restored "${result.targetId}"${note}.\n`);
        }
      }),
    );

  const patchCmd = pluginCmd
    .command("patch")
    .description("Inspect or update plugins.patch.jsonc");

  patchCmd
    .command("path")
    .description("Print the path of plugins.patch.jsonc")
    .option("-d, --dir <path>", "Codex directory path")
    .option("-g, --global", "Target the all-homes global patch file")
    .action(
      run(async (opts: { dir?: string; global?: boolean }) => {
        const ctx = contextFor(opts.dir);
        const current = await readPatchCli(
          ctx,
          opts.global ? "global" : "home",
        );
        await writeStdout(`${current.file}\n`);
      }),
    );

  patchCmd
    .command("show")
    .description("Print the current plugins.patch.jsonc contents")
    .option("-d, --dir <path>", "Codex directory path")
    .option("-g, --global", "Target the all-homes global patch file")
    .option("--json", "Output file metadata and contents as JSON")
    .action(
      run(async (opts: { dir?: string; global?: boolean; json?: boolean }) => {
        const ctx = contextFor(opts.dir);
        const current = await readPatchCli(
          ctx,
          opts.global ? "global" : "home",
        );
        if (opts.json) {
          await writeStdout(`${JSON.stringify(current, null, 2)}\n`);
        } else if (!current.exists) {
          await writeStdout(`No patch file at ${current.file}\n`);
        } else {
          await writeStdout(
            current.text.endsWith("\n") ? current.text : `${current.text}\n`,
          );
        }
      }),
    );

  patchCmd
    .command("set <source>")
    .description(
      'Validate and write plugins.patch.jsonc (pass JSONC text, "@file", or "-" for stdin)',
    )
    .option("-d, --dir <path>", "Codex directory path")
    .option("-g, --global", "Target the all-homes global patch file")
    .option("--json", "Output result as JSON")
    .action(
      run(
        async (
          source: string,
          opts: { dir?: string; global?: boolean; json?: boolean },
        ) => {
          const ctx = contextFor(opts.dir);
          let text: string;
          if (source === "-") {
            text = await readStdin();
          } else if (source.startsWith("@") && source.length > 1) {
            const filePath = resolve(
              expandUserPath(source.slice(1), ctx.homeDir ?? homedir()),
            );
            text = await readFile(filePath, "utf8");
          } else {
            text = source;
          }
          const saved = await writePatchCli(
            ctx,
            text,
            opts.global ? "global" : "home",
          );
          if (opts.json) {
            await writeStdout(`${JSON.stringify(saved, null, 2)}\n`);
          } else {
            await writeStdout(
              saved.exists
                ? `Updated patch file ${saved.file}\n`
                : `Cleared patch file ${saved.file}\n`,
            );
          }
        },
      ),
    );

  patchCmd
    .command("clear")
    .description("Remove plugins.patch.jsonc")
    .option("-d, --dir <path>", "Codex directory path")
    .option("-g, --global", "Target the all-homes global patch file")
    .option("--json", "Output result as JSON")
    .action(
      run(async (opts: { dir?: string; global?: boolean; json?: boolean }) => {
        const ctx = contextFor(opts.dir);
        const saved = await writePatchCli(
          ctx,
          "",
          opts.global ? "global" : "home",
        );
        if (opts.json) {
          await writeStdout(`${JSON.stringify(saved, null, 2)}\n`);
        } else {
          await writeStdout(`Cleared patch file ${saved.file}\n`);
        }
      }),
    );

  pluginCmd
    .command("sdk-path")
    .description(
      "Print paths to the installed plugin SDK, bundled .d.ts types, test kit, docs, and examples",
    )
    .option("--json", "Output all paths as JSON")
    .action(
      run(async (opts: { json?: boolean }) => {
        const info = sdkPathsCli(config.packageRoot);
        if (opts.json) {
          await writeStdout(`${JSON.stringify(info, null, 2)}\n`);
        } else {
          await writeStdout(
            [
              `package:      ${info.packageRoot}`,
              `sdk:          ${info.sdkEntry}`,
              `types:        ${info.sdkTypes}`,
              `testing:      ${info.testingEntry}`,
              `testingTypes: ${info.testingTypes}`,
              `docs:         ${info.docs.plugins}`,
              `architecture: ${info.docs.architecture}`,
              `examples:     ${info.examples}`,
            ].join("\n") + "\n",
          );
        }
      }),
    );
}
