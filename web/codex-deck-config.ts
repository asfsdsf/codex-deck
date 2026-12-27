import type { CodexDeckConfigFileResponse } from "@codex-deck/api";
import {
  CONVERSATION_HOVER_FIELDS,
  isConversationHoverSetting,
  type ConversationHoverConfig,
} from "../api/conversation-hover-settings";
import {
  isTranslationBackend,
  type TranslationBackend,
} from "../api/translation-settings";

export interface EditableCodexHome {
  id: string;
  label: string;
  path: string;
}

export interface EditableRemoteConfig {
  serverUrl: string;
  username: string;
  password: string;
  setupToken: string;
  machineId: string;
  pinnedRealmId: string;
  pinnedOpaqueServerKey: string;
}

export interface EditableProxyConfig {
  disabledForHome?: boolean;
  httpProxy: string;
  httpsProxy: string;
  noProxy: string;
}

/** The translation keys, as Main and Current home settings edit them. */
export interface EditableTranslationConfig {
  /** Empty when the file does not set `translation_backend`. */
  translationBackend: TranslationBackend | "";
  translationCommand: string;
  translationProvider: string;
  translationPrompt: string;
}

export function emptyTranslationConfig(): EditableTranslationConfig {
  return {
    translationBackend: "",
    translationCommand: "",
    translationProvider: "",
    translationPrompt: "",
  };
}

function pickTranslationConfig(
  config: EditableTranslationConfig,
): EditableTranslationConfig {
  return {
    translationBackend: config.translationBackend,
    translationCommand: config.translationCommand,
    translationProvider: config.translationProvider,
    translationPrompt: config.translationPrompt,
  };
}

export interface EditableCodexDeckConfig extends EditableTranslationConfig {
  port: string;
  dev: boolean | null;
  open: boolean | null;
  proxy: EditableProxyConfig;
  conversationHover: ConversationHoverConfig;
  codexHomes: EditableCodexHome[];
  remote: EditableRemoteConfig;
}

interface TomlSection {
  tableName: string | null;
  lines: string[];
}

const REMOTE_KEYS = {
  server_url: "serverUrl",
  username: "username",
  password: "password",
  setup_token: "setupToken",
  machine_id: "machineId",
  pinned_realm_id: "pinnedRealmId",
  pinned_opaque_server_key: "pinnedOpaqueServerKey",
} as const satisfies Record<string, keyof EditableRemoteConfig>;

const PROXY_KEYS = {
  http_proxy: "httpProxy",
  https_proxy: "httpsProxy",
  no_proxy: "noProxy",
} as const satisfies Record<string, keyof EditableProxyConfig>;

function emptyRemoteConfig(): EditableRemoteConfig {
  return {
    serverUrl: "",
    username: "",
    password: "",
    setupToken: "",
    machineId: "",
    pinnedRealmId: "",
    pinnedOpaqueServerKey: "",
  };
}

function emptyProxyConfig(): EditableProxyConfig {
  return { httpProxy: "", httpsProxy: "", noProxy: "" };
}

export function createEmptyCodexDeckConfig(): EditableCodexDeckConfig {
  return {
    port: "",
    dev: null,
    open: null,
    ...emptyTranslationConfig(),
    proxy: emptyProxyConfig(),
    conversationHover: {},
    codexHomes: [],
    remote: emptyRemoteConfig(),
  };
}

export function readCodexDeckConfigForm(
  response: CodexDeckConfigFileResponse,
): EditableCodexDeckConfig {
  const config = response.effectiveConfig;
  if (!config) return parseCodexDeckConfigContent(response.content);
  return {
    port: config.port === undefined ? "" : String(config.port),
    dev: config.dev ?? null,
    open: config.open ?? null,
    translationBackend: config.translationBackend ?? "",
    translationCommand: config.translationCommand ?? "",
    translationProvider: config.translationProvider ?? "",
    translationPrompt: config.translationPrompt ?? "",
    proxy: { ...emptyProxyConfig(), ...config.proxy },
    conversationHover: { ...config.conversationHover },
    codexHomes: Object.entries(config.codexHomes ?? {}).map(([id, home]) => ({
      id,
      label: home.label ?? "",
      path: home.path ?? "",
    })),
    remote: { ...emptyRemoteConfig(), ...config.remote },
  };
}

function applyChangedProperties<T extends object>(
  base: T,
  previous: T,
  next: T,
): T {
  const result = { ...base };
  const keys = new Set([...Object.keys(previous), ...Object.keys(next)]);
  for (const key of keys as Set<keyof T>) {
    if (previous[key] === next[key]) continue;
    if (key in next) result[key] = next[key];
    else delete result[key];
  }
  return result;
}

/** Apply only edited fields, leaving every other value in the file alone. */
export function applyCodexDeckConfigFormChanges(
  base: EditableCodexDeckConfig,
  previous: EditableCodexDeckConfig,
  next: EditableCodexDeckConfig,
): EditableCodexDeckConfig {
  const previousHomes = new Map(
    previous.codexHomes.map((home) => [home.id, home]),
  );
  const nextIds = new Set(next.codexHomes.map((home) => home.id));
  const homes = new Map(
    base.codexHomes
      .filter((home) => !previousHomes.has(home.id) || nextIds.has(home.id))
      .map((home) => [home.id, home]),
  );
  for (const home of next.codexHomes) {
    const previousHome = previousHomes.get(home.id);
    if (!previousHome) {
      homes.set(home.id, { ...home });
    } else if (
      home.path !== previousHome.path ||
      home.label !== previousHome.label
    ) {
      homes.set(
        home.id,
        applyChangedProperties(
          homes.get(home.id) ?? { id: home.id, path: "", label: "" },
          previousHome,
          home,
        ),
      );
    }
  }
  return {
    ...applyChangedProperties(base, previous, next),
    remote: applyChangedProperties(base.remote, previous.remote, next.remote),
    proxy: applyChangedProperties(base.proxy, previous.proxy, next.proxy),
    conversationHover: applyChangedProperties(
      base.conversationHover,
      previous.conversationHover,
      next.conversationHover,
    ),
    codexHomes: [...homes.values()],
  };
}

function parseTomlString(rawValue: string): string | undefined {
  const trimmed = rawValue.trim();
  if (trimmed.startsWith("'")) return /^'([^']*)'/.exec(trimmed)?.[1];
  if (!trimmed.startsWith('"')) {
    return undefined;
  }
  let result = "";
  let escaped = false;
  for (let index = 1; index < trimmed.length; index += 1) {
    const character = trimmed[index];
    if (escaped) {
      result +=
        character === "n"
          ? "\n"
          : character === "t"
            ? "\t"
            : character === "r"
              ? "\r"
              : character;
      escaped = false;
      continue;
    }
    if (character === "\\") {
      escaped = true;
      continue;
    }
    if (character === '"') {
      return result;
    }
    result += character;
  }
  return undefined;
}

function parseTomlBoolean(rawValue: string): boolean | undefined {
  const normalized = rawValue.trim().split(/\s+#/, 1)[0]?.trim();
  if (normalized === "true") {
    return true;
  }
  if (normalized === "false") {
    return false;
  }
  return undefined;
}

export function parseCodexDeckConfigContent(
  content: string,
): EditableCodexDeckConfig {
  const config = createEmptyCodexDeckConfig();
  let tableName = "";
  const homes = new Map<string, EditableCodexHome>();

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const tableMatch = /^\[([A-Za-z0-9_.-]+)\]$/.exec(line);
    if (tableMatch?.[1]) {
      tableName = tableMatch[1];
      continue;
    }
    const keyValueMatch = /^([A-Za-z0-9_-]+)\s*=\s*(.*)$/.exec(line);
    if (!keyValueMatch?.[1]) {
      continue;
    }
    const key = keyValueMatch[1];
    const rawValue = keyValueMatch[2] ?? "";

    if (!tableName) {
      if (key === "port") {
        const portMatch = /^[+-]?\d+/.exec(rawValue.trim());
        if (portMatch) {
          config.port = portMatch[0];
        }
      } else if (key === "dev") {
        config.dev = parseTomlBoolean(rawValue) ?? config.dev;
      } else if (key === "open") {
        config.open = parseTomlBoolean(rawValue) ?? config.open;
      } else if (key === "translation_command") {
        config.translationCommand =
          parseTomlString(rawValue) ?? config.translationCommand;
      } else if (key === "translation_backend") {
        const value = parseTomlString(rawValue)?.trim();
        if (isTranslationBackend(value)) config.translationBackend = value;
      } else if (key === "translation_provider") {
        config.translationProvider =
          parseTomlString(rawValue)?.trim() ?? config.translationProvider;
      } else if (key === "translation_prompt") {
        config.translationPrompt =
          parseTomlString(rawValue) ?? config.translationPrompt;
      }
      continue;
    }

    if (tableName === "conversation_hover") {
      const value = parseTomlBoolean(rawValue);
      if (isConversationHoverSetting(key) && value !== undefined)
        config.conversationHover[key] = value;
      continue;
    }

    if (tableName === "remote") {
      const property = REMOTE_KEYS[key as keyof typeof REMOTE_KEYS];
      const value = parseTomlString(rawValue);
      if (property && value !== undefined) {
        config.remote[property] = value;
      }
      continue;
    }

    if (tableName === "proxy") {
      if (key === "disabled_for_home") {
        const value = parseTomlBoolean(rawValue);
        if (value !== undefined) config.proxy.disabledForHome = value;
        continue;
      }
      const property = PROXY_KEYS[key as keyof typeof PROXY_KEYS];
      const value = parseTomlString(rawValue);
      if (property && value !== undefined) {
        config.proxy[property] = value;
      }
      continue;
    }

    if (!tableName.startsWith("codex_homes.")) {
      continue;
    }
    const id = tableName.slice("codex_homes.".length);
    if (!id || id.includes(".") || (key !== "path" && key !== "label")) {
      continue;
    }
    const value = parseTomlString(rawValue);
    if (value === undefined) {
      continue;
    }
    const home = homes.get(id) ?? { id, label: "", path: "" };
    home[key] = value;
    homes.set(id, home);
  }

  config.codexHomes = [...homes.values()];
  return config;
}

function splitTomlSections(content: string): TomlSection[] {
  const sections: TomlSection[] = [{ tableName: null, lines: [] }];
  for (const line of content.split(/\r?\n/)) {
    const tableMatch = /^\s*\[([A-Za-z0-9_.-]+)\]\s*$/.exec(line);
    if (tableMatch?.[1]) {
      sections.push({ tableName: tableMatch[1], lines: [line] });
      continue;
    }
    sections[sections.length - 1]?.lines.push(line);
  }
  return sections;
}

function serializeTomlString(value: string): string {
  return `"${value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t")}"`;
}

function updateSectionKeys(
  section: TomlSection,
  values: Record<string, string | undefined>,
): void {
  for (const [key, value] of Object.entries(values)) {
    const assignmentPattern = new RegExp(`^(\\s*)${key}\\s*=`);
    const indexes: number[] = [];
    for (
      let index = section.tableName ? 1 : 0;
      index < section.lines.length;
      index += 1
    ) {
      if (assignmentPattern.test(section.lines[index] ?? "")) {
        indexes.push(index);
      }
    }

    if (value === undefined) {
      for (const index of indexes.reverse()) {
        section.lines.splice(index, 1);
      }
      continue;
    }

    if (indexes.length > 0) {
      const firstIndex = indexes[0] as number;
      const indentation =
        assignmentPattern.exec(section.lines[firstIndex] ?? "")?.[1] ?? "";
      section.lines[firstIndex] = `${indentation}${key} = ${value}`;
      for (const index of indexes.slice(1).reverse()) {
        section.lines.splice(index, 1);
      }
      continue;
    }

    let insertIndex = section.lines.length;
    while (insertIndex > (section.tableName ? 1 : 0)) {
      const previousLine = section.lines[insertIndex - 1];
      if (previousLine?.trim()) {
        break;
      }
      insertIndex -= 1;
    }
    section.lines.splice(insertIndex, 0, `${key} = ${value}`);
  }
}

function optionalString(value: string): string | undefined {
  return value.trim() ? serializeTomlString(value) : undefined;
}

function createHomeSection(home: EditableCodexHome): TomlSection {
  const section: TomlSection = {
    tableName: `codex_homes.${home.id.trim()}`,
    lines: [`[codex_homes.${home.id.trim()}]`],
  };
  updateSectionKeys(section, {
    path: optionalString(home.path),
    label: optionalString(home.label),
  });
  return section;
}

/** The settings an additional Codex home's own file may set. */
export interface EditableCodexHomeConfig extends EditableTranslationConfig {
  proxy: EditableProxyConfig;
}

export function readCodexHomeConfigForm(
  content: string,
): EditableCodexHomeConfig {
  const config = parseCodexDeckConfigContent(content);
  return {
    ...pickTranslationConfig(config),
    proxy: config.proxy,
  };
}

/** Sets a home file's per-home settings, keeping the rest of the file. */
export function updateCodexHomeConfigContent(
  content: string,
  settings: EditableCodexHomeConfig,
): string {
  return updateCodexDeckConfigContent(content, {
    ...parseCodexDeckConfigContent(content),
    ...pickTranslationConfig(settings),
    proxy: settings.proxy,
  });
}

export function updateCodexDeckConfigContent(
  content: string,
  config: EditableCodexDeckConfig,
): string {
  const sections = splitTomlSections(content);
  const rootSection = sections[0] as TomlSection;
  updateSectionKeys(rootSection, {
    port: config.port.trim() || undefined,
    dev: config.dev === null ? undefined : String(config.dev),
    open: config.open === null ? undefined : String(config.open),
    translation_backend: config.translationBackend
      ? serializeTomlString(config.translationBackend)
      : undefined,
    translation_command: optionalString(config.translationCommand),
    translation_provider: optionalString(config.translationProvider.trim()),
    translation_prompt: optionalString(config.translationPrompt),
  });

  const proxyValues: Record<string, string | undefined> = {
    disabled_for_home: config.proxy.disabledForHome?.toString(),
  };
  for (const [key, property] of Object.entries(PROXY_KEYS)) {
    proxyValues[key] = optionalString(config.proxy[property]);
  }
  let proxySection = sections.find((section) => section.tableName === "proxy");
  if (!proxySection && Object.values(proxyValues).some(Boolean)) {
    proxySection = { tableName: "proxy", lines: ["[proxy]"] };
    sections.push(proxySection);
  }
  if (proxySection) {
    const hadHomeOverride = proxySection.lines.some((line) =>
      /^\s*disabled_for_home\s*=/.test(line),
    );
    updateSectionKeys(proxySection, proxyValues);
    // Toggling No proxy back off should not leave a new empty table.
    if (
      hadHomeOverride &&
      !proxySection.lines.slice(1).some((line) => line.trim())
    ) {
      sections.splice(sections.indexOf(proxySection), 1);
    }
    for (const section of sections) {
      if (section !== proxySection && section.tableName === "proxy") {
        updateSectionKeys(
          section,
          Object.fromEntries(
            Object.keys(proxyValues).map((key) => [key, undefined]),
          ),
        );
      }
    }
  }

  const hoverValues: Record<string, string | undefined> = {};
  for (const key of [
    "enabled",
    ...CONVERSATION_HOVER_FIELDS.map((field) => field.key),
  ]) {
    if (isConversationHoverSetting(key)) {
      const value = config.conversationHover[key];
      hoverValues[key] = value === undefined ? undefined : String(value);
    }
  }
  let hoverSection = sections.find(
    (section) => section.tableName === "conversation_hover",
  );
  if (
    !hoverSection &&
    Object.values(hoverValues).some((value) => value !== undefined)
  ) {
    hoverSection = {
      tableName: "conversation_hover",
      lines: ["[conversation_hover]"],
    };
    sections.push(hoverSection);
  }
  if (hoverSection) {
    updateSectionKeys(hoverSection, hoverValues);
    for (const section of sections) {
      if (
        section !== hoverSection &&
        section.tableName === "conversation_hover"
      ) {
        updateSectionKeys(
          section,
          Object.fromEntries(
            Object.keys(hoverValues).map((key) => [key, undefined]),
          ),
        );
      }
    }
  }

  let remoteSection = sections.find(
    (section) => section.tableName === "remote",
  );
  const remoteValues: Record<string, string | undefined> = {};
  for (const [key, property] of Object.entries(REMOTE_KEYS)) {
    remoteValues[key] = optionalString(config.remote[property]);
  }
  if (!remoteSection && Object.values(remoteValues).some(Boolean)) {
    remoteSection = { tableName: "remote", lines: ["[remote]"] };
    sections.push(remoteSection);
  }
  if (remoteSection) {
    updateSectionKeys(remoteSection, remoteValues);
  }

  const desiredHomes = new Map(
    config.codexHomes.map((home) => [home.id.trim(), home] as const),
  );
  const usedHomeIds = new Set<string>();
  for (let index = sections.length - 1; index >= 1; index -= 1) {
    const section = sections[index];
    const homeTableMatch = section?.tableName
      ? /^codex_homes\.([A-Za-z0-9_-]+)$/.exec(section.tableName)
      : null;
    if (!homeTableMatch?.[1]) {
      continue;
    }
    const id = homeTableMatch[1];
    const home = desiredHomes.get(id);
    if (!home || usedHomeIds.has(id)) {
      sections.splice(index, 1);
      continue;
    }
    updateSectionKeys(section, {
      path: optionalString(home.path),
      label: optionalString(home.label),
    });
    usedHomeIds.add(id);
  }
  for (const home of config.codexHomes) {
    const id = home.id.trim();
    if (!id || usedHomeIds.has(id)) {
      continue;
    }
    sections.push(createHomeSection(home));
    usedHomeIds.add(id);
  }

  const normalizedSections = sections
    .map((section) => section.lines.join("\n").replace(/\n+$/g, ""))
    .filter((section, index) => index === 0 || section.trim());
  const result = normalizedSections.join("\n\n").replace(/^\n+/, "");
  return result ? `${result}\n` : "";
}
