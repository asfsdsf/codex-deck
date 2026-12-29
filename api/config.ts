import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { writeFileAtomic } from "./atomic-file";
import { dirname, join } from "node:path";
import { resolveDefaultCodexHome } from "./codex-home";
import {
  isConversationHoverSetting,
  type ConversationHoverConfig,
} from "./conversation-hover-settings";
import {
  isTranslationBackend,
  type TranslationConfig,
} from "./translation-settings";

export interface CodexDeckRemoteConfig {
  serverUrl?: string;
  username?: string;
  password?: string;
  setupToken?: string;
  machineId?: string;
  pinnedRealmId?: string;
  pinnedOpaqueServerKey?: string;
}

export interface CodexDeckHomeConfig {
  path?: string;
  label?: string;
}

export interface CodexDeckProxyConfig {
  /** Bypass proxies for this Codex home only. Other homes inherit just the variables. */
  disabledForHome?: boolean;
  httpProxy?: string;
  httpsProxy?: string;
  noProxy?: string;
}

export interface CodexDeckConfig extends TranslationConfig {
  port?: number;
  dir?: string;
  dev?: boolean;
  open?: boolean;
  proxy?: CodexDeckProxyConfig;
  conversationHover?: ConversationHoverConfig;
  codexHomes?: Record<string, CodexDeckHomeConfig>;
  remote?: CodexDeckRemoteConfig;
}

export interface LoadedCodexDeckConfig {
  /** The config file that was loaded, or null when there is none. */
  path: string | null;
  config: CodexDeckConfig;
  /** Keys found in the file that it may not set, and so were ignored. */
  warnings: string[];
}

/** What selected the main Codex home, in priority order. */
export type CodexDeckMainHomeSource = "cli" | "env" | "default";

export interface ResolvedMainCodexHome {
  path: string;
  source: CodexDeckMainHomeSource;
}

export interface LoadedCodexDeckStartupConfig extends LoadedCodexDeckConfig {
  mainCodexHome: ResolvedMainCodexHome;
}

/** CLI option values that were explicitly passed on the command line. */
export interface CodexDeckCliOptions {
  port?: string;
  dir?: string;
  dev?: boolean;
  open?: boolean;
  remoteServerUrl?: string;
  remoteUsername?: string;
  remotePassword?: string;
  remoteSetupToken?: string;
  remoteMachineId?: string;
  remotePinnedRealmId?: string;
  remotePinnedOpaqueServerKey?: string;
}

export interface ResolvedCodexDeckOptions {
  port: number;
  dir: string;
  dev: boolean;
  open: boolean;
  remoteServerUrl?: string;
  remoteUsername?: string;
  remotePassword?: string;
  remoteSetupToken?: string;
  remoteMachineId?: string;
  remotePinnedRealmId?: string;
  remotePinnedOpaqueServerKey?: string;
  translationCommand?: string;
  proxy?: CodexDeckProxyConfig;
}

const DEFAULT_PORT = 12001;
export const MAX_CODEX_DECK_CONFIG_BYTES = 1024 * 1024;

const REMOTE_KEY_MAP: Record<string, keyof CodexDeckRemoteConfig> = {
  server_url: "serverUrl",
  username: "username",
  password: "password",
  setup_token: "setupToken",
  machine_id: "machineId",
  pinned_realm_id: "pinnedRealmId",
  pinned_opaque_server_key: "pinnedOpaqueServerKey",
};

const PROXY_KEY_MAP: Record<
  string,
  Exclude<keyof CodexDeckProxyConfig, "disabledForHome">
> = {
  http_proxy: "httpProxy",
  https_proxy: "httpsProxy",
  no_proxy: "noProxy",
};

/**
 * Parses the small TOML subset supported by codex-deck config files:
 * comments, `[remote]`, `[proxy]`, `[conversation_hover]` and `[codex_homes.<id>]` tables, double-quoted strings,
 * integers, booleans.
 * Unknown keys, unknown tables, and malformed lines are ignored.
 */
export function parseConfigToml(content: string): CodexDeckConfig {
  const config: CodexDeckConfig = {};
  let table = "";
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const tableMatch = /^\[([A-Za-z0-9_.-]+)\]$/.exec(line);
    if (tableMatch && tableMatch[1]) {
      table = tableMatch[1].trim();
      continue;
    }
    const kvMatch = /^([A-Za-z0-9_-]+)\s*=\s*(.*)$/.exec(line);
    if (!kvMatch || !kvMatch[1]) {
      continue;
    }
    const key = kvMatch[1];
    const rawValue = kvMatch[2] ?? "";
    if (table === "") {
      assignTopLevel(config, key, rawValue);
    } else if (
      table === "conversation_hover" &&
      isConversationHoverSetting(key)
    ) {
      const value = parseTomlBoolean(rawValue);
      if (value !== undefined) (config.conversationHover ??= {})[key] = value;
    } else if (table === "remote") {
      const mapped = REMOTE_KEY_MAP[key];
      if (!mapped) {
        continue;
      }
      const value = parseTomlString(rawValue);
      if (value !== undefined) {
        (config.remote ??= {})[mapped] = value;
      }
    } else if (table === "proxy") {
      if (key === "disabled_for_home") {
        const value = parseTomlBoolean(rawValue);
        if (value !== undefined) (config.proxy ??= {}).disabledForHome = value;
        continue;
      }
      const mapped = PROXY_KEY_MAP[key];
      if (!mapped) {
        continue;
      }
      const value = parseTomlString(rawValue);
      if (value?.trim()) {
        (config.proxy ??= {})[mapped] = value;
      }
    } else if (table.startsWith("codex_homes.")) {
      const homeId = table.slice("codex_homes.".length).trim();
      if (!homeId || homeId.includes(".")) {
        continue;
      }
      if (key !== "path" && key !== "label") {
        continue;
      }
      const value = parseTomlString(rawValue);
      if (value?.trim()) {
        const home = (config.codexHomes ??= {})[homeId] ?? {};
        home[key] = value;
        config.codexHomes[homeId] = home;
      }
    }
  }
  return config;
}

function assignTopLevel(
  config: CodexDeckConfig,
  key: string,
  rawValue: string,
): void {
  switch (key) {
    case "port": {
      const value = parseTomlInteger(rawValue);
      if (value !== undefined && value > 0 && value <= 65535) {
        config.port = value;
      }
      break;
    }
    case "dir": {
      const value = parseTomlString(rawValue);
      if (value?.trim()) {
        config.dir = value;
      }
      break;
    }
    case "dev": {
      const value = parseTomlBoolean(rawValue);
      if (value !== undefined) {
        config.dev = value;
      }
      break;
    }
    case "open": {
      const value = parseTomlBoolean(rawValue);
      if (value !== undefined) {
        config.open = value;
      }
      break;
    }
    case "translation_command": {
      const value = parseTomlString(rawValue);
      if (value?.trim()) {
        config.translationCommand = value;
      }
      break;
    }
    case "translation_backend": {
      const value = parseTomlString(rawValue)?.trim();
      if (isTranslationBackend(value)) {
        config.translationBackend = value;
      }
      break;
    }
    case "translation_provider": {
      const value = parseTomlString(rawValue)?.trim();
      if (value) {
        config.translationProvider = value;
      }
      break;
    }
    case "translation_prompt": {
      const value = parseTomlString(rawValue);
      if (value?.trim()) {
        config.translationPrompt = value;
      }
      break;
    }
    default:
      break;
  }
}

function parseTomlString(rawValue: string): string | undefined {
  const trimmed = rawValue.trim();
  // TOML literal strings keep backslashes in Windows paths intact.
  if (trimmed.startsWith("'")) return /^'([^']*)'/.exec(trimmed)?.[1];
  if (!trimmed.startsWith('"')) {
    return undefined;
  }
  let result = "";
  let escaped = false;
  for (let i = 1; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (escaped) {
      result += ch === "n" ? "\n" : ch === "t" ? "\t" : ch === "r" ? "\r" : ch;
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      return result;
    }
    result += ch;
  }
  return undefined;
}

function parseTomlInteger(rawValue: string): number | undefined {
  const match = /^[+-]?\d+/.exec(rawValue.trim());
  if (!match) {
    return undefined;
  }
  const value = Number.parseInt(match[0], 10);
  return Number.isFinite(value) ? value : undefined;
}

function parseTomlBoolean(rawValue: string): boolean | undefined {
  const trimmed = rawValue.trim().split(/\s+#/, 1)[0]?.trim();
  if (trimmed === "true") {
    return true;
  }
  if (trimmed === "false") {
    return false;
  }
  return undefined;
}

function readConfigFileIfPresent(path: string): CodexDeckConfig | null {
  if (!existsSync(path)) {
    return null;
  }
  try {
    return parseConfigToml(readFileSync(path, "utf-8"));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`Failed to read config file ${path}: ${message}`);
    return null;
  }
}

/**
 * Picks the Codex home the daemon serves: `--dir` > `$CODEX_HOME` >
 * `~/.codex`. No config file selects it, since config lives inside a home.
 */
export function resolveMainCodexHome(input: {
  cliDir?: string;
  env?: NodeJS.ProcessEnv;
}): ResolvedMainCodexHome {
  const cliDir = input.cliDir?.trim();
  if (cliDir) {
    return { path: cliDir, source: "cli" };
  }
  const envHome = (input.env ?? process.env).CODEX_HOME?.trim();
  if (envHome) {
    return { path: envHome, source: "env" };
  }
  return { path: resolveDefaultCodexHome(""), source: "default" };
}

/**
 * Lists the keys a Codex home's own `codex-deck/config.toml` sets but may not
 * control. No config file selects the main home (`dir`). An additional
 * home's file only sets the `translation_*` keys and `[proxy]`; everything
 * else comes from the main config.
 */
export function getIgnoredHomeConfigKeys(
  config: CodexDeckConfig,
  scope: "main" | "additional",
): string[] {
  const ignored: string[] = [];
  if (config.dir !== undefined) ignored.push("dir");
  if (scope === "additional") {
    if (config.port !== undefined) ignored.push("port");
    if (config.dev !== undefined) ignored.push("dev");
    if (config.open !== undefined) ignored.push("open");
    if (config.conversationHover) ignored.push("[conversation_hover]");
    if (config.codexHomes) ignored.push("[codex_homes]");
    if (config.remote) ignored.push("[remote]");
  }
  return ignored;
}

export function describeIgnoredHomeConfigKeys(
  path: string,
  config: CodexDeckConfig,
  scope: "main" | "additional",
): string | null {
  const keys = getIgnoredHomeConfigKeys(config, scope);
  if (keys.length === 0) {
    return null;
  }
  const hint =
    scope === "main"
      ? "Set the main Codex home with --dir or CODEX_HOME."
      : "An additional Codex home's file only sets the translation_* keys and [proxy].";
  return `Ignoring ${keys.join(", ")} in ${path}. ${hint}`;
}

/**
 * Loads the main config: `<codexHome>/codex-deck/config.toml`. A `dir` in it
 * is dropped and reported in `warnings`.
 */
export function loadCodexDeckConfig(codexHome: string): LoadedCodexDeckConfig {
  const path = getCodexDeckHomeConfigPath(codexHome);
  const config = readConfigFileIfPresent(path);
  if (!config) {
    return { path: null, config: {}, warnings: [] };
  }
  const warning = describeIgnoredHomeConfigKeys(path, config, "main");
  const withoutDir = { ...config };
  delete withoutDir.dir;
  return { path, config: withoutDir, warnings: warning ? [warning] : [] };
}

/** Resolves the main Codex home, then loads the main config from it. */
export function loadCodexDeckStartupConfig(input: {
  cliDir?: string;
  env?: NodeJS.ProcessEnv;
}): LoadedCodexDeckStartupConfig {
  const mainCodexHome = resolveMainCodexHome(input);
  return { ...loadCodexDeckConfig(mainCodexHome.path), mainCodexHome };
}

export function loadCodexDeckHomeConfig(codexHome: string): CodexDeckConfig {
  const path = getCodexDeckHomeConfigPath(codexHome);
  try {
    return parseConfigToml(readFileSync(path, "utf-8"));
  } catch (err) {
    const code =
      err && typeof err === "object" && "code" in err
        ? (err as { code?: unknown }).code
        : undefined;
    if (code !== "ENOENT") {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`Failed to read config file ${path}: ${message}`);
    }
    return {};
  }
}

export interface CodexDeckHomeConfigFile {
  path: string;
  content: string;
  revision: string;
}

export function getCodexDeckHomeConfigPath(codexHome: string): string {
  return join(codexHome, "codex-deck", "config.toml");
}

export function getCodexDeckConfigRevision(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

export async function readCodexDeckHomeConfigFile(
  codexHome: string,
): Promise<CodexDeckHomeConfigFile> {
  const path = getCodexDeckHomeConfigPath(codexHome);
  let content = "";
  try {
    content = await readFile(path, "utf-8");
  } catch (error) {
    const code =
      error && typeof error === "object" && "code" in error
        ? (error as { code?: unknown }).code
        : undefined;
    if (code !== "ENOENT") {
      throw error;
    }
  }
  return {
    path,
    content,
    revision: getCodexDeckConfigRevision(content),
  };
}

export async function writeCodexDeckHomeConfigFile(
  codexHome: string,
  content: string,
): Promise<CodexDeckHomeConfigFile> {
  if (content.includes("\0")) {
    throw new Error("Config content must not contain null bytes");
  }
  if (Buffer.byteLength(content, "utf-8") > MAX_CODEX_DECK_CONFIG_BYTES) {
    throw new Error(
      `Config content must be at most ${MAX_CODEX_DECK_CONFIG_BYTES} bytes`,
    );
  }

  const path = getCodexDeckHomeConfigPath(codexHome);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFileAtomic(path, content, 0o600);
  return {
    path,
    content,
    revision: getCodexDeckConfigRevision(content),
  };
}

export function resolveCodexDeckRuntimeConfig(
  mainConfig: CodexDeckConfig,
  homeConfig: CodexDeckConfig,
): Pick<ResolvedCodexDeckOptions, "translationCommand" | "proxy"> {
  const proxy: CodexDeckProxyConfig = {};
  if (homeConfig.proxy?.disabledForHome) {
    proxy.disabledForHome = true;
  } else {
    for (const key of Object.values(PROXY_KEY_MAP)) {
      const value = homeConfig.proxy?.[key] ?? mainConfig.proxy?.[key];
      if (value !== undefined) proxy[key] = value;
    }
  }
  return {
    translationCommand:
      homeConfig.translationCommand ?? mainConfig.translationCommand,
    ...(Object.keys(proxy).length > 0 ? { proxy } : {}),
  };
}

/** Each config file's `[proxy]` as last read, until the file changes. */
const proxyFileCache = new Map<
  string,
  { version: string; proxy: CodexDeckProxyConfig | undefined }
>();

function readProxyFile(codexHome: string): CodexDeckProxyConfig | undefined {
  const path = getCodexDeckHomeConfigPath(codexHome);
  let version: string;
  try {
    const stat = statSync(path);
    // Saves replace the file, so the inode changes even within one mtime.
    version = `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
  } catch {
    proxyFileCache.delete(path);
    return undefined;
  }
  const cached = proxyFileCache.get(path);
  if (cached?.version === version) return cached.proxy;
  let proxy: CodexDeckProxyConfig | undefined;
  try {
    proxy = parseConfigToml(readFileSync(path, "utf-8")).proxy;
  } catch (error) {
    // A file that cannot be read now keeps the proxy it last had.
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`Failed to read config file ${path}: ${message}`);
    proxy = cached?.proxy;
  }
  proxyFileCache.set(path, { version, proxy });
  return proxy;
}

/**
 * A Codex home's proxy as the config files set it now: Main settings'
 * `[proxy]` for the main home, and for an additional home its own `[proxy]`
 * over Main settings' values (as `resolveCodexDeckRuntimeConfig`). Read on
 * each use, so an edit applies without restarting Codex Deck.
 */
export function readCodexHomeProxy(
  mainCodexHome: string,
  additionalCodexHome?: string,
): CodexDeckProxyConfig | undefined {
  const mainProxy = readProxyFile(mainCodexHome);
  if (!additionalCodexHome) return mainProxy;
  return resolveCodexDeckRuntimeConfig(mainProxy ? { proxy: mainProxy } : {}, {
    proxy: readProxyFile(additionalCodexHome),
  }).proxy;
}

/**
 * Merges option sources in priority order:
 * CLI arguments > `CODEXDECK_*` environment variables > config file >
 * built-in defaults. `dir` is `--dir` > `$CODEX_HOME` > `~/.codex` (see
 * `resolveMainCodexHome`); no config file sets it.
 */
export function resolveCodexDeckOptions(
  cli: CodexDeckCliOptions,
  config: CodexDeckConfig,
  env: NodeJS.ProcessEnv = process.env,
): ResolvedCodexDeckOptions {
  const portRaw =
    cli.port ?? (config.port !== undefined ? String(config.port) : "12001");
  const parsedPort = Number.parseInt(portRaw, 10);
  const port =
    Number.isFinite(parsedPort) && parsedPort > 0 && parsedPort <= 65535
      ? parsedPort
      : DEFAULT_PORT;

  return {
    port,
    dir: resolveMainCodexHome({ cliDir: cli.dir, env }).path,
    dev: cli.dev ?? config.dev ?? false,
    open: cli.open ?? config.open ?? true,
    remoteServerUrl:
      cli.remoteServerUrl ??
      env.CODEXDECK_REMOTE_SERVER_URL ??
      config.remote?.serverUrl,
    remoteUsername:
      cli.remoteUsername ??
      env.CODEXDECK_REMOTE_USERNAME ??
      config.remote?.username,
    remotePassword:
      cli.remotePassword ??
      env.CODEXDECK_REMOTE_PASSWORD ??
      config.remote?.password,
    remoteSetupToken:
      cli.remoteSetupToken ??
      env.CODEXDECK_REMOTE_SETUP_TOKEN ??
      config.remote?.setupToken,
    remoteMachineId:
      cli.remoteMachineId ??
      env.CODEXDECK_REMOTE_MACHINE_ID ??
      config.remote?.machineId,
    remotePinnedRealmId:
      cli.remotePinnedRealmId ??
      env.CODEXDECK_REMOTE_PINNED_REALM_ID ??
      config.remote?.pinnedRealmId,
    remotePinnedOpaqueServerKey:
      cli.remotePinnedOpaqueServerKey ??
      env.CODEXDECK_REMOTE_PINNED_OPAQUE_SERVER_KEY ??
      config.remote?.pinnedOpaqueServerKey,
    translationCommand: config.translationCommand,
    ...(config.proxy ? { proxy: config.proxy } : {}),
  };
}
