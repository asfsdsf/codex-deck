/**
 * AI-friendly live documentation endpoints at `GET /doc` and `GET /doc/*`.
 *
 * Every response is `text/markdown; charset=utf-8` built dynamically against
 * the incoming request's origin (`X-Forwarded-Proto`/`-Host`/`-Port`,
 * `Host`, or `c.req.url`) and live plugin/home state. Every sub-page starts
 * with a `Parent: <url> — <one-line description>` line pointing to its parent.
 */
import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Context, Hono } from "hono";
import { aiInputs, aiInputDocPath, type AiInputId } from "../ai-inputs";
import type { PluginHost } from "../plugins/host";
import type { PackageRecord } from "../plugins/loader";
import { createPluginSecrets } from "../plugins/secrets";
import type { Json, PluginSnapshot } from "../plugins/types";
import type { CodexHomeDescriptor } from "../storage";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const MAX_PACKAGE_CLIENT_SCAN_BYTES = 512 * 1024;
const MAX_PLUGIN_README_BYTES = 128 * 1024;

export interface DocRoutesDeps {
  host: PluginHost | (() => PluginHost);
  /** All configured homes (Codex homes, ACP agent homes, and LLM chat providers). */
  homes: () => Promise<CodexHomeDescriptor[]> | CodexHomeDescriptor[];
  /** Package root containing `docs/` (defaults to auto-detected repo/npm root). */
  packageRoot?: string;
}

interface DocParentLink {
  path: string;
  description: string;
}

interface DocChildLink {
  path: string;
  description: string;
}

interface DetectedPane {
  id: string;
  title: string;
  order?: number;
  dynamic?: boolean;
}

interface DetectedRegistration {
  id: string;
  label?: string;
}

interface DetectedKeyedRegistration {
  key: string;
  id?: string;
  detail?: string;
}

interface PluginUiContributions {
  rightPanes: DetectedPane[];
  leftPanes: DetectedPane[];
  settingsPages: DetectedRegistration[];
  views: DetectedRegistration[];
  slots: DetectedKeyedRegistration[];
  renderers: DetectedKeyedRegistration[];
  menus: DetectedKeyedRegistration[];
  components: string[];
  layouts: string[];
  commands: DetectedRegistration[];
  fileViewers: DetectedRegistration[];
  shellPart?: boolean;
  configGuide?: string;
  relatedGuideSlug?: string;
  readmeFile?: string | null;
  configFile?: string | null;
}

const PARENT_DESCRIPTIONS = {
  root: "Codex Deck live documentation index: workspace panes, plugins, settings, homes, conversation APIs, extensibility, and guides.",
  panes:
    "Left and right workspace panes, how panes are registered, and how to inspect or customize active pane plugins.",
  plugins:
    "Live catalog of all built-in and installed plugins in this home, plus HTTP APIs and CLI commands to manage them.",
  settings:
    "Codex Deck settings surfaces (config.toml, proxy, translation, appearance, Codex CLI, and plugin settings).",
  homes:
    "All Codex homes, ACP agent homes, and LLM chat providers configured in this instance, plus multi-home routing.",
  inputs: "Input assistants, field formats, constraints and example drafts.",
  conversation:
    "Conversation surface overview: sessions, messages, composer, search, rails, tools, and HTTP read APIs.",
  extending:
    "Extending and customizing Codex Deck with npm plugins, fine-grained UI slots, keyed renderers, menus, patches, and CLI.",
  guides: "Full Markdown guides shipped with this Codex Deck installation.",
} as const;

interface GuideSpec {
  slug: string;
  file: string;
  title: string;
  description: string;
}

const SHIPPED_GUIDES: readonly GuideSpec[] = [
  {
    slug: "deck-plugins",
    file: "DECK_PLUGINS.md",
    title: "Deck Plugins Authoring & SDK Guide",
    description:
      "Complete plugin manifest, server/client APIs, slots, renderers, menus, patches, and CLI reference.",
  },
  {
    slug: "plugin-architecture",
    file: "PLUGIN_ARCHITECTURE.md",
    title: "Plugin Architecture",
    description:
      "In-process plugin host, event bus, composition layers, browser shell runtime, and safety boundaries.",
  },
  {
    slug: "acp-agents",
    file: "ACP_AGENTS.md",
    title: "ACP Agent Homes Guide",
    description:
      "Running external coding agents (Claude Code, DeepSeek harness, Gemini CLI, etc.) over ACP in Codex Deck.",
  },
  {
    slug: "workflow-ui",
    file: "WORKFLOW_UI.md",
    title: "Workflow UI Reference",
    description:
      "Workflow orchestration, task sessions, daemon status, and codex-deck-flow integration.",
  },
  {
    slug: "terminal-implementation",
    file: "TERMINAL_IMPLEMENTATION.md",
    title: "Terminal Implementation",
    description:
      "Shared live PTY terminals, single-writer ownership, replay buffers, and bound Codex chats.",
  },
  {
    slug: "spritecubby",
    file: "SPRITECUBBY.md",
    title: "SpriteCubby Integration",
    description:
      "Embedded SpriteCubby agent office, proxy routes, and session navigation.",
  },
  {
    slug: "computer-use",
    file: "COMPUTER_USE.md",
    title: "Computer Use Reference",
    description:
      "Windows UI Automation, macOS accessibility, window capture, app permissions and the MCP bridge.",
  },
  {
    slug: "start-guide",
    file: "START_GUIDE.md",
    title: "Start Guide",
    description:
      "Installing, launching, and configuring Codex Deck locally or remotely.",
  },
];

const BUILTIN_UI_CATALOG: Readonly<
  Record<string, Partial<PluginUiContributions>>
> = {
  "codex-deck.left-pane": {
    shellPart: true,
    components: ["left-pane"],
    configGuide:
      "Controlled via `plugins.patch.jsonc` (`component.left-pane` or replacement plugin) and sidebar pane registrations.",
  },
  "codex-deck.right-pane": {
    shellPart: true,
    components: ["right-pane"],
    configGuide:
      'Right-pane tabs are contributed by plugins calling `ctx.panes.register("right", ...)`. Hide, rename, or reorder tabs via `plugins.patch.jsonc` (`pane.right:<pluginId>/<paneId>`).',
  },
  "codex-deck.conversation": {
    shellPart: true,
    components: ["conversation.header", "conversation.view"],
  },
  "codex-deck.composer": {
    shellPart: true,
    components: ["composer"],
  },
  "codex-deck.home-picker": {
    shellPart: true,
    components: ["app.home-picker"],
  },
  "codex-deck.settings": {
    shellPart: true,
    components: ["settings.dialog"],
  },
  "codex-deck.dialogs": {
    shellPart: true,
    components: ["dialogs"],
  },
  "codex-deck.assistant": {
    shellPart: true,
    components: ["assistant.window", "toasts"],
  },
  "codex-deck.workspace-views": {
    shellPart: true,
    components: ["workspace.agent", "workspace.chat"],
  },
  "codex-deck.pets": {
    shellPart: true,
    components: ["pets"],
    configGuide:
      "Choose active companion via the Pets picker or `GET`/`POST /api/codex/pets`.",
  },
  "codex-deck.transport": {
    shellPart: true,
  },
  "codex-deck.state": {
    shellPart: true,
  },
  "codex-deck.manager": {
    views: [{ id: "plugins", label: "Plugins" }],
    commands: [{ id: "open", label: "Open Plugins" }],
  },
  "codex-deck.terminal": {
    leftPanes: [{ id: "terminal", title: "Terminal", order: 10 }],
    relatedGuideSlug: "terminal-implementation",
  },
  "codex-deck.sessions": {
    leftPanes: [{ id: "sessions", title: "Codex", order: 20 }],
  },
  "codex-deck.running-sessions": {
    leftPanes: [{ id: "running", title: "Running", order: 25 }],
    rightPanes: [{ id: "running", title: "Running sessions", order: 35 }],
  },
  "codex-deck.workflow": {
    leftPanes: [{ id: "workflow", title: "Workflow", order: 30 }],
    relatedGuideSlug: "workflow-ui",
  },
  "codex-deck.spritecubby": {
    leftPanes: [{ id: "spritecubby", title: "SpriteCubby", order: 40 }],
    settingsPages: [{ id: "spritecubby", label: "SpriteCubby" }],
    slots: [{ key: "session.toolbar", id: "spritecubby" }],
    relatedGuideSlug: "spritecubby",
    configGuide:
      "Configure under Settings → SpriteCubby or via `GET`/`PUT /api/plugins/codex-deck.spritecubby/config`.",
  },
  "codex-deck.files": {
    rightPanes: [{ id: "files", title: "Files", order: 10 }],
    commands: [{ id: "open", label: "Open Files" }],
  },
  "codex-deck.git": {
    rightPanes: [{ id: "git", title: "Git", order: 20 }],
    commands: [{ id: "open", label: "Open Git" }],
  },
  "codex-deck.turn-changes": {
    rightPanes: [{ id: "turn-changes", title: "Changes", order: 21 }],
    slots: [{ key: "session.turn-end", id: "turn-changes" }],
    commands: [{ id: "open", label: "Open Changes" }],
  },
  "codex-deck.tasks": {
    rightPanes: [{ id: "tasks", title: "Tasks", order: 30 }],
  },
  "codex-deck.skills": {
    rightPanes: [{ id: "skills", title: "Skills", order: 40 }],
    commands: [{ id: "open", label: "Open Skills" }],
  },
  "codex-deck.hooks": {
    rightPanes: [{ id: "hooks", title: "Hooks", order: 50 }],
    commands: [{ id: "open", label: "Open Hooks" }],
  },
  "codex-deck.process": {
    rightPanes: [{ id: "process", title: "Process", order: 60 }],
    commands: [{ id: "open", label: "Open Process" }],
  },
  "codex-deck.html-preview": {
    fileViewers: [{ id: "html-preview", label: "HTML Preview (.html, .htm)" }],
  },
  "codex-deck.session-process": {
    slots: [{ key: "session-list.status", id: "session-process" }],
  },
  "codex-deck.deep-search": {
    slots: [{ key: "session-list.search-result", id: "deep-search" }],
  },
  "codex-deck.workspaces": {
    settingsPages: [{ id: "workspaces", label: "Workspaces" }],
    slots: [{ key: "app.sidebar", id: "workspaces" }],
  },
  "codex-deck.notifications": {
    settingsPages: [{ id: "notifications", label: "Notifications" }],
    configGuide:
      "Configure Web Push & turn notifications under Settings → Notifications.",
  },
  "codex-deck.performance": {
    settingsPages: [{ id: "performance", label: "Performance" }],
  },
  "codex-deck.computer-use": {
    settingsPages: [{ id: "computer-use", label: "Computer use" }],
    relatedGuideSlug: "computer-use",
  },
  "codex-deck.browser-use": {
    settingsPages: [{ id: "browser-use", label: "Browser control" }],
  },
  "codex-deck.diagnostics": {
    views: [{ id: "diagnostics", label: "Diagnostics" }],
  },
  "codex-deck.warnings": {
    views: [{ id: "warnings", label: "Retained warnings" }],
  },
  "codex-deck.daybreak": {
    views: [{ id: "daybreak", label: "Daybreak" }],
  },
  "codex-deck.experimental": {
    views: [{ id: "experimental", label: "Experimental" }],
  },
  "codex-deck.export": {
    views: [{ id: "export", label: "Export" }],
  },
  "codex-deck.recap": {
    views: [{ id: "recap", label: "Recap" }],
  },
  "codex-deck.usage": {
    views: [{ id: "usage", label: "Usage" }],
  },
  "codex-deck.memory": {
    views: [{ id: "memory", label: "Memory" }],
    slots: [{ key: "memory.settings", id: "memory" }],
  },
  "codex-deck.translation": {
    configGuide:
      "Configured via `<home>/codex-deck/config.toml` keys `translation_backend` (`command` | `provider` | `macos`), `translation_command`, `translation_provider`, and `translation_prompt` (see `/doc/settings/translation`).",
  },
  "codex-deck.agents": {
    relatedGuideSlug: "acp-agents",
    configGuide:
      "Manage ACP agent homes under Settings → Agents or via `/api/plugins/codex-deck.agents/routes` (see `/doc/homes/agents`).",
  },
};

function emptyContributions(): PluginUiContributions {
  return {
    rightPanes: [],
    leftPanes: [],
    settingsPages: [],
    views: [],
    slots: [],
    renderers: [],
    menus: [],
    components: [],
    layouts: [],
    commands: [],
    fileViewers: [],
    readmeFile: null,
    configFile: null,
  };
}

/** Auto-detect the repository / npm package root holding `docs/`. */
export function resolvePackageRoot(override?: string): string {
  if (override) return override;
  const candidates = [
    join(__dirname, ".."),
    join(__dirname, "..", ".."),
    process.cwd(),
  ];
  for (const dir of candidates) {
    if (existsSync(join(dir, "docs"))) return dir;
  }
  return candidates[0];
}

function sanitizeHeaderHost(raw: string | undefined): string | null {
  if (!raw) return null;
  const first = raw.split(",")[0]?.trim() ?? "";
  if (!first || /[\s/\\@#?]/.test(first) || !URL.canParse(`http://${first}`))
    return null;
  return first;
}

function sanitizeProto(raw: string | undefined): "http" | "https" | null {
  if (!raw) return null;
  const first = raw.split(",")[0]?.trim().toLowerCase();
  return first === "http" || first === "https" ? first : null;
}

/**
 * Derive the dynamic base origin (`http://host:port` or `https://host`)
 * from the incoming request so `/doc` never hardcodes `127.0.0.1:12001`.
 */
export function resolveDocOrigin(c: Context): string {
  const url = new URL(c.req.url);
  const forwardedProto = sanitizeProto(c.req.header("x-forwarded-proto"));
  const forwardedHost = sanitizeHeaderHost(c.req.header("x-forwarded-host"));
  const headerHost = sanitizeHeaderHost(c.req.header("host"));
  const proto =
    forwardedProto ?? (url.protocol === "https:" ? "https" : "http");
  const origin = new URL(
    `${proto}://${forwardedHost ?? headerHost ?? url.host}`,
  );
  // Some proxies send the public port separately and rewrite Host to the
  // upstream listener. An explicit port in X-Forwarded-Host takes priority.
  const port = c.req.header("x-forwarded-port")?.split(",")[0]?.trim();
  if (
    port &&
    /^\d{1,5}$/.test(port) &&
    Number(port) > 0 &&
    Number(port) <= 65535 &&
    !forwardedHost?.match(/:\d+$/)
  ) {
    origin.port = port;
  }
  return origin.origin;
}

function codexHomeQueryOf(c: Context): string {
  const home =
    c.req.query("codexHome")?.trim() ||
    c.req.header("x-codex-deck-doc-home")?.trim();
  if (!home || home === "main") return "";
  return `?codexHome=${encodeURIComponent(home)}`;
}

function buildDocUrl(origin: string, path: string, query = ""): string {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return `${origin}${normalized}${query}`;
}

function renderDocPage(options: {
  title: string;
  origin: string;
  query: string;
  parent: DocParentLink | null;
  body: string;
  children?: readonly DocChildLink[];
}): string {
  const parts: string[] = [`# ${options.title}`];
  if (options.parent) {
    parts.push(
      `Parent: ${buildDocUrl(options.origin, options.parent.path, options.query)} — ${options.parent.description}`,
    );
  }
  if (options.body.trim()) {
    parts.push(options.body.trim());
  }
  if (options.children && options.children.length > 0) {
    const lines = [
      "## Sub-pages",
      "",
      ...options.children.map(
        (child) =>
          `- ${buildDocUrl(options.origin, child.path, options.query)} — ${child.description}`,
      ),
    ];
    parts.push(lines.join("\n"));
  }
  return `${parts.join("\n\n")}\n`;
}

function markdownResponse(
  c: Context,
  body: string,
  status: 200 | 404 = 200,
): Response {
  c.header("Content-Type", "text/markdown; charset=utf-8");
  c.header("Cache-Control", "no-cache");
  return c.body(body, status);
}

/** Extract string field value from a small JS object literal snippet. */
function extractLiteralField(snippet: string, field: string): string | null {
  const regex = new RegExp(
    `(?:^|[{,\\s])${field}\\s*:\\s*(?:"([^"\\\\]*)"|'([^'\\\\]*)'|\`([^\`\\\\$]*)\`)`,
  );
  const match = regex.exec(snippet);
  return match ? (match[1] ?? match[2] ?? match[3] ?? null) : null;
}

function extractNumericField(
  snippet: string,
  field: string,
): number | undefined {
  const regex = new RegExp(
    `(?:^|[{,\\s])${field}\\s*:\\s*(-?\\d+(?:\\.\\d+)?)`,
  );
  const match = regex.exec(snippet);
  if (!match) return undefined;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : undefined;
}

/**
 * Lightweight static scan of a package's client module so server-side `/doc`
 * can list installed right-pane/left-pane/settings/view/slot/renderer/menu
 * plugins without executing browser JS on the server.
 */
export function scanPackageClientRegistrations(
  source: string,
  fallbackTitle: string,
): Omit<
  PluginUiContributions,
  "readmeFile" | "shellPart" | "configGuide" | "relatedGuideSlug"
> {
  const out = emptyContributions();

  const snippetAfter = (index: number, maxLen = 400) =>
    source.slice(index, Math.min(source.length, index + maxLen));

  // ctx.panes.register("right" | "left", { ... })
  for (const match of source.matchAll(
    /\bpanes\.register\s*\(\s*["'`](right|left)["'`]\s*,/g,
  )) {
    const side = match[1];
    const snippet = snippetAfter(match.index + match[0].length);
    const id = extractLiteralField(snippet, "id");
    const title = extractLiteralField(snippet, "title");
    const order = extractNumericField(snippet, "order");
    const entry: DetectedPane = {
      id: id ?? "(dynamic)",
      title: title ?? fallbackTitle,
      ...(order !== undefined ? { order } : {}),
      ...(id ? {} : { dynamic: true }),
    };
    if (side === "right") out.rightPanes.push(entry);
    else out.leftPanes.push(entry);
  }

  // ctx.settings.register({ ... })
  for (const match of source.matchAll(/\bsettings\.register\s*\(/g)) {
    const snippet = snippetAfter(match.index + match[0].length);
    out.settingsPages.push({
      id: extractLiteralField(snippet, "id") ?? "(dynamic)",
      label: extractLiteralField(snippet, "title") ?? fallbackTitle,
    });
  }

  // ctx.views.register({ ... })
  for (const match of source.matchAll(/\bviews\.register\s*\(/g)) {
    const snippet = snippetAfter(match.index + match[0].length);
    out.views.push({
      id: extractLiteralField(snippet, "id") ?? "(dynamic)",
      label: extractLiteralField(snippet, "title") ?? fallbackTitle,
    });
  }

  // ctx.slots.register("<slot>", { ... })
  for (const match of source.matchAll(
    /\bslots\.register\s*\(\s*["'`]([^"'`]+)["'`]\s*,/g,
  )) {
    const snippet = snippetAfter(match.index + match[0].length);
    out.slots.push({
      key: match[1],
      id: extractLiteralField(snippet, "id") ?? undefined,
    });
  }

  // ctx.renderers.register("<kind>", { ... })
  for (const match of source.matchAll(
    /\brenderers\.register\s*\(\s*["'`]([^"'`]+)["'`]\s*,/g,
  )) {
    const snippet = snippetAfter(match.index + match[0].length);
    out.renderers.push({
      key: match[1],
      id: extractLiteralField(snippet, "id") ?? undefined,
      detail: extractLiteralField(snippet, "match") ?? undefined,
    });
  }

  // ctx.menus.register("<target>", { ... })
  for (const match of source.matchAll(
    /\bmenus\.register\s*\(\s*["'`]([^"'`]+)["'`]\s*,/g,
  )) {
    const snippet = snippetAfter(match.index + match[0].length);
    out.menus.push({
      key: match[1],
      id: extractLiteralField(snippet, "id") ?? undefined,
      detail: extractLiteralField(snippet, "label") ?? undefined,
    });
  }

  // ctx.components.register("<name>", ...)
  for (const match of source.matchAll(
    /\bcomponents\.register\s*\(\s*["'`]([^"'`]+)["'`]/g,
  )) {
    if (!out.components.includes(match[1])) out.components.push(match[1]);
  }

  // ctx.layouts.register("left" | "right", ...)
  for (const match of source.matchAll(
    /\blayouts\.register\s*\(\s*["'`](left|right)["'`]/g,
  )) {
    if (!out.layouts.includes(match[1])) out.layouts.push(match[1]);
  }

  // ctx.commands.register({ ... })
  for (const match of source.matchAll(/\bcommands\.register\s*\(/g)) {
    const snippet = snippetAfter(match.index + match[0].length);
    out.commands.push({
      id: extractLiteralField(snippet, "id") ?? "(dynamic)",
      label: extractLiteralField(snippet, "title") ?? undefined,
    });
  }

  // ctx.fileViewers.register({ ... })
  for (const match of source.matchAll(/\bfileViewers\.register\s*\(/g)) {
    const snippet = snippetAfter(match.index + match[0].length);
    out.fileViewers.push({
      id: extractLiteralField(snippet, "id") ?? "(dynamic)",
      label: extractLiteralField(snippet, "title") ?? fallbackTitle,
    });
  }

  return out;
}

function findPackageDocFile(
  record: PackageRecord | null,
  lowerName: string,
): string | null {
  if (!record) return null;
  const preferred = record.files.find(
    (file) => file.toLowerCase() === lowerName,
  );
  if (preferred) return preferred;
  const suffix = `/${lowerName}`;
  return (
    record.files.find((file) => file.toLowerCase().endsWith(suffix)) ?? null
  );
}

function findReadmeFile(record: PackageRecord | null): string | null {
  return findPackageDocFile(record, "readme.md");
}

function findConfigFile(record: PackageRecord | null): string | null {
  return findPackageDocFile(record, "config.md");
}

function builtinDocFilePath(
  packageRoot: string,
  pluginId: string,
  fileName: "README.md" | "CONFIG.md",
): string | null {
  if (!pluginId.startsWith("codex-deck.")) return null;
  const slug = pluginId.slice("codex-deck.".length);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) return null;
  const candidate = join(packageRoot, "builtin-plugins", slug, fileName);
  return existsSync(candidate) ? candidate : null;
}

/**
 * Describe stored config shape using key names and JS types ONLY — never echo
 * raw values so credentials or private user data are never leaked into `/doc`.
 */
export function describeConfigShape(
  value: Json | null,
  indent = "",
  depth = 0,
): string[] {
  if (value === null || value === undefined) {
    return [`${indent}(no config object saved yet; using plugin defaults)`];
  }
  if (typeof value !== "object") {
    return [`${indent}(${typeof value} value)`];
  }
  if (Array.isArray(value)) {
    return [
      `${indent}array (${value.length} item${value.length === 1 ? "" : "s"})`,
    ];
  }
  const entries = Object.entries(value);
  if (entries.length === 0) {
    return [`${indent}(empty object \`{}\`)`];
  }
  const lines: string[] = [];
  for (const [key, child] of entries.sort(([a], [b]) => a.localeCompare(b))) {
    if (child === null) {
      lines.push(`${indent}- \`${key}\`: null`);
    } else if (Array.isArray(child)) {
      lines.push(
        `${indent}- \`${key}\`: array (${child.length} item${child.length === 1 ? "" : "s"})`,
      );
    } else if (typeof child === "object") {
      if (depth >= 2) {
        lines.push(
          `${indent}- \`${key}\`: object (${Object.keys(child).length} keys)`,
        );
      } else {
        lines.push(`${indent}- \`${key}\`: object`);
        lines.push(...describeConfigShape(child, `${indent}  `, depth + 1));
      }
    } else {
      lines.push(`${indent}- \`${key}\`: ${typeof child}`);
    }
  }
  return lines;
}

function formatPluginState(plugin: PluginSnapshot): string {
  const { state } = plugin;
  if (state.kind === "replaced") return `replaced by \`${state.by}\``;
  if (state.kind === "failed") return `failed (${state.error})`;
  if (state.kind === "waiting" && state.missing.length) {
    return `waiting (missing: ${state.missing.join(", ")})`;
  }
  return state.kind;
}

function renderExposedServicesSection(
  host: PluginHost,
  pluginId: string,
  origin: string,
  query: string,
): string | null {
  const exposed = host.services
    .list()
    .filter((svc) => svc.pluginId === pluginId && svc.expose.length > 0);
  if (exposed.length === 0) return null;

  const first = exposed[0];
  const sampleUrl = buildDocUrl(
    origin,
    `/api/plugins/services/${encodeURIComponent(first.name)}/${encodeURIComponent(first.expose[0])}`,
    query,
  );
  const jobsUrl = buildDocUrl(origin, "/api/plugins/jobs/<jobId>", query);

  const lines: string[] = [
    "Call exposed plugin service methods directly over HTTP (prefer calling these endpoints via `curl` over browser control or clicking the UI whenever a method supports the requested change):",
    "",
    "```bash",
    `curl -s -X POST -H "Content-Type: application/json" \\`,
    `  -d '{"params":{}}' \\`,
    `  ${sampleUrl}`,
    "```",
    "",
    `- **Response**: HTTP \`200\` returns \`{"done":true,"result":...}\`; long-running calls return HTTP \`202\` \`{"done":false,"jobId":"<id>"}\` (poll \`GET ${jobsUrl}\`, cancel with \`DELETE\`).`,
  ];

  for (const svc of exposed) {
    lines.push("", `### Service \`${svc.name}\``);
    for (const method of svc.expose) {
      const url = buildDocUrl(
        origin,
        `/api/plugins/services/${encodeURIComponent(svc.name)}/${encodeURIComponent(method)}`,
        query,
      );
      lines.push(`- \`${method}\` — \`POST ${url}\``);
    }
  }

  return lines.join("\n");
}

function formatHomesList(plugin: PluginSnapshot): string {
  const active = plugin.homes.filter(
    (kind) => !plugin.disabledHomes.includes(kind),
  );
  if (active.length === 0) return "none";
  return active.join(", ");
}

export function registerDocRoutes(app: Hono, deps: DocRoutesDeps): void {
  const getHost =
    typeof deps.host === "function" ? deps.host : () => deps.host as PluginHost;
  const packageRoot = resolvePackageRoot(deps.packageRoot);
  const scanCache = new Map<string, PluginUiContributions>();

  const inspectPlugin = async (
    host: PluginHost,
    plugin: PluginSnapshot,
  ): Promise<PluginUiContributions> => {
    const cacheKey = `${plugin.info.id}:${plugin.info.hash ?? "builtin"}`;
    const cached = scanCache.get(cacheKey);
    if (cached) return cached;

    if (plugin.info.source === "builtin") {
      const meta = BUILTIN_UI_CATALOG[plugin.info.id] ?? {};
      const result: PluginUiContributions = {
        ...emptyContributions(),
        ...meta,
        readmeFile: builtinDocFilePath(packageRoot, plugin.info.id, "README.md")
          ? "README.md"
          : null,
        configFile: builtinDocFilePath(packageRoot, plugin.info.id, "CONFIG.md")
          ? "CONFIG.md"
          : null,
      };
      scanCache.set(cacheKey, result);
      return result;
    }

    const entry = host.entry(plugin.info.id);
    const record = entry?.record ?? null;
    const readmeFile = findReadmeFile(record);
    const configFile = findConfigFile(record);
    let scanned = emptyContributions();
    if (record?.manifest.client) {
      const clientPath = join(record.dir, ...record.manifest.client.split("/"));
      try {
        const info = await stat(clientPath);
        if (info.size <= MAX_PACKAGE_CLIENT_SCAN_BYTES) {
          const text = await readFile(clientPath, "utf-8");
          scanned = {
            ...scanPackageClientRegistrations(text, plugin.info.name),
            readmeFile,
            configFile,
          };
        }
      } catch {
        // Ignore unreadable client files; manifest metadata still renders.
      }
    }
    scanned.readmeFile = readmeFile;
    scanned.configFile = configFile;
    if (scanCache.size > 512) scanCache.clear();
    scanCache.set(cacheKey, scanned);
    return scanned;
  };

  const inspectAllPlugins = async (host: PluginHost) => {
    const snap = await host.snapshot();
    const inspected = await Promise.all(
      snap.plugins.map(async (plugin) => ({
        plugin,
        ui: await inspectPlugin(host, plugin),
      })),
    );
    return { snap, inspected };
  };

  const existingGuides = (): GuideSpec[] =>
    SHIPPED_GUIDES.filter((guide) =>
      existsSync(join(packageRoot, "docs", guide.file)),
    );

  const renderNotFound = (
    c: Context,
    origin: string,
    query: string,
    path: string,
    parent: DocParentLink,
    extra?: string,
  ): Response =>
    markdownResponse(
      c,
      renderDocPage({
        title: "Documentation Page Not Found",
        origin,
        query,
        parent,
        body: [
          `No documentation page exists at \`${path}\`.`,
          extra ?? "",
          `Start from ${buildDocUrl(origin, "/doc", query)} or visit the parent page above to list valid sub-pages.`,
        ]
          .filter(Boolean)
          .join("\n\n"),
      }),
      404,
    );

  /* ------------------------------------------------------------------ */
  /* GET /doc — Root index                                              */
  /* ------------------------------------------------------------------ */
  const handleRoot = async (c: Context) => {
    const origin = resolveDocOrigin(c);
    const query = codexHomeQueryOf(c);
    const host = getHost();
    const [snap, homes] = await Promise.all([
      host.snapshot(),
      Promise.resolve(deps.homes()),
    ]);
    const activeCount = snap.plugins.filter(
      (p) => p.enabled && p.state.kind === "active",
    ).length;
    const packageCount = snap.plugins.filter(
      (p) => p.info.source === "package",
    ).length;
    const codexCount = homes.filter((h) => !h.kind).length;
    const agentCount = homes.filter((h) => h.kind === "agent").length;
    const chatCount = homes.filter((h) => h.kind === "llm").length;

    const body = [
      `Live AI-friendly documentation for this running Codex Deck instance.`,
      [
        `- **Base URL**: ${origin}`,
        `- **Active Codex home**: \`${host.home.id}\` (${host.home.label})`,
        `- **Plugins**: ${snap.plugins.length} total (${activeCount} active, ${packageCount} installed packages${snap.composition.safeMode ? ", SAFE MODE active" : ""})`,
        `- **Homes**: ${codexCount} Codex, ${agentCount} Agent (ACP), ${chatCount} Chat provider${chatCount === 1 ? "" : "s"}`,
      ].join("\n"),
      "## How to navigate these docs",
      [
        "- Fetch any page with `curl -s <url>` (returns concise `text/markdown`).",
        "- Every sub-page starts with `Parent: <url> — <description>` so you can move upward at any time, and ends with `## Sub-pages` to drill down.",
        `- Scope any \`/doc/...\` or \`/api/...\` request to another Codex home by appending \`?codexHome=<id>\` (see ${buildDocUrl(origin, "/doc/homes/codex", query)}).`,
      ].join("\n"),
      "## Quick recipes",
      [
        `- **See all right-pane plugins**: \`curl -s ${buildDocUrl(origin, "/doc/panes/right", query)}\``,
        `- **See all left-pane plugins**: \`curl -s ${buildDocUrl(origin, "/doc/panes/left", query)}\``,
        `- **Inspect & configure a specific plugin**: \`curl -s ${buildDocUrl(origin, "/doc/plugins/<plugin-id>", query)}\` and \`curl -s ${buildDocUrl(origin, "/doc/plugins/<plugin-id>/config", query)}\``,
        `- **Check live plugin JSON**: \`curl -s ${buildDocUrl(origin, "/api/plugins", query)}\``,
      ].join("\n"),
    ].join("\n\n");

    return markdownResponse(
      c,
      renderDocPage({
        title: "Codex Deck Live Documentation",
        origin,
        query,
        parent: null,
        body,
        children: [
          { path: "/doc/panes", description: PARENT_DESCRIPTIONS.panes },
          { path: "/doc/plugins", description: PARENT_DESCRIPTIONS.plugins },
          { path: "/doc/settings", description: PARENT_DESCRIPTIONS.settings },
          { path: "/doc/homes", description: PARENT_DESCRIPTIONS.homes },
          { path: "/doc/inputs", description: PARENT_DESCRIPTIONS.inputs },
          {
            path: "/doc/conversation",
            description: PARENT_DESCRIPTIONS.conversation,
          },
          {
            path: "/doc/extending",
            description: PARENT_DESCRIPTIONS.extending,
          },
          {
            path: "/doc/api",
            description:
              "HTTP API quick reference for sessions, conversations, plugins, config, homes, terminals, workflows, files, and git.",
          },
          { path: "/doc/guides", description: PARENT_DESCRIPTIONS.guides },
        ],
      }),
    );
  };

  app.get("/doc", handleRoot);
  app.get("/doc/", handleRoot);

  const inputIndex = {
    path: "/doc/inputs",
    description: PARENT_DESCRIPTIONS.inputs,
  };
  const handleInputs = (c: Context) => {
    const origin = resolveDocOrigin(c);
    const query = codexHomeQueryOf(c);
    const id = c.req.param("id");
    if (!id) {
      return markdownResponse(
        c,
        renderDocPage({
          title: "Input assistants",
          origin,
          query,
          parent: { path: "/doc", description: PARENT_DESCRIPTIONS.root },
          body: "Focus a supported field and open its AI button. Sending an edit request can include the current text. The assistant closes automatically after updating the draft. Reopen it to undo the edit while the generated text is intact. These pages describe the fields and never return their contents.",
          children: (Object.keys(aiInputs) as AiInputId[]).map((key) => ({
            path: aiInputDocPath(key),
            description: aiInputs[key].title + " — " + aiInputs[key].location,
          })),
        }),
      );
    }
    if (!Object.hasOwn(aiInputs, id))
      return renderNotFound(c, origin, query, c.req.path, inputIndex);
    const field = aiInputs[id as AiInputId];
    return markdownResponse(
      c,
      renderDocPage({
        title: field.title,
        origin,
        query,
        parent: inputIndex,
        body: [
          field.location,
          "## Writing this field",
          field.guidance,
          "Return only the complete replacement text. Leave submission, saving and all other actions to the user.",
          "## Example",
          "> " + field.example,
          "Related documentation — " +
            buildDocUrl(origin, field.related, query),
        ].join("\n\n"),
      }),
    );
  };
  app.get("/doc/inputs", handleInputs);
  app.get("/doc/inputs/", handleInputs);
  app.get("/doc/inputs/:id", handleInputs);
  app.get("/doc/inputs/:id/", handleInputs);

  /* ------------------------------------------------------------------ */
  /* GET /doc/panes, /doc/panes/right, /doc/panes/left                  */
  /* ------------------------------------------------------------------ */
  const handlePanesIndex = async (c: Context) => {
    const origin = resolveDocOrigin(c);
    const query = codexHomeQueryOf(c);
    const host = getHost();
    const { inspected } = await inspectAllPlugins(host);
    const rightCount = inspected.filter(
      (x) => x.ui.rightPanes.length > 0,
    ).length;
    const leftCount = inspected.filter((x) => x.ui.leftPanes.length > 0).length;

    const body = [
      "Codex Deck organizes its three-pane workspace into a **left pane** (navigation & primary workspace views), a **center canvas** (conversation, terminal, workflow, or active left-pane main view), and a **right pane** (workspace tools, tabs, split panes, and fullscreen mode).",
      [
        `- **Right-pane plugins detected**: ${rightCount} (see ${buildDocUrl(origin, "/doc/panes/right", query)})`,
        `- **Left-pane plugins detected**: ${leftCount} (see ${buildDocUrl(origin, "/doc/panes/left", query)})`,
      ].join("\n"),
      "## How pane plugins work",
      [
        '- Plugins register tabs via `ctx.panes.register("right", { id, title, order?, component, ai?, ... })` or `ctx.panes.register("left", { id, title, order?, component, main?, ... })`.',
        `- Hide, rename, or reorder any pane without editing code using \`plugins.patch.jsonc\` (\`pane.right:<pluginId>/<paneId>\` or \`pane.left:<pluginId>/<paneId>\`; see ${buildDocUrl(origin, "/doc/extending/patches", query)}).`,
        `- Enable, disable, or replace a pane plugin via \`POST ${buildDocUrl(origin, "/api/plugins/<pluginId>/enabled", query)}\` or \`codex-deck plugin\`.`,
      ].join("\n"),
    ].join("\n\n");

    return markdownResponse(
      c,
      renderDocPage({
        title: "Workspace Panes",
        origin,
        query,
        parent: { path: "/doc", description: PARENT_DESCRIPTIONS.root },
        body,
        children: [
          {
            path: "/doc/panes/right",
            description:
              "Live catalog of all right-pane plugins (built-in and installed), tabs, split/fullscreen usage, and customization.",
          },
          {
            path: "/doc/panes/left",
            description:
              "Live catalog of all left-pane plugins, primary views, sidebar slots, and session-row menus.",
          },
        ],
      }),
    );
  };

  const handlePaneSide = async (c: Context, side: "right" | "left") => {
    const origin = resolveDocOrigin(c);
    const query = codexHomeQueryOf(c);
    const host = getHost();
    const { snap, inspected } = await inspectAllPlugins(host);
    const sideLabel = side === "right" ? "Right Pane" : "Left Pane";

    const rows = inspected
      .flatMap(({ plugin, ui }) => {
        const panes = side === "right" ? ui.rightPanes : ui.leftPanes;
        return panes.map((pane) => ({ plugin, pane }));
      })
      .sort((a, b) => {
        const orderDiff = (a.pane.order ?? 100) - (b.pane.order ?? 100);
        if (orderDiff !== 0) return orderDiff;
        return a.plugin.info.id.localeCompare(b.plugin.info.id);
      });

    const layoutPlugins = inspected.filter(({ ui }) =>
      ui.layouts.includes(side),
    );
    const uiPatches = Object.entries(snap.composition.ui).filter(([key]) =>
      key.startsWith(`pane.${side}:`),
    );

    const tableLines =
      rows.length > 0
        ? [
            "| Title | Plugin ID | Pane ID | Source | State | Homes | Doc URL |",
            "| --- | --- | --- | --- | --- | --- | --- |",
            ...rows.map(
              ({ plugin, pane }) =>
                `| ${pane.title} | \`${plugin.info.id}\` | \`${pane.id}\` | ${plugin.info.source} | ${formatPluginState(plugin)} | ${formatHomesList(plugin)} | ${buildDocUrl(origin, `/doc/plugins/${encodeURIComponent(plugin.info.id)}`, query)} |`,
            ),
          ].join("\n")
        : "_No plugins currently register panes on this side._";

    const sections: string[] = [
      side === "right"
        ? "The right pane hosts workspace tool tabs (Files, Git, Changes, Tasks, Skills, Hooks, Process, plus any installed right-pane packages). Tabs can be opened from the Start tab, split side-by-side, or expanded fullscreen."
        : "The left pane hosts primary workspace navigation views (Terminal, Codex Sessions, Workflow, SpriteCubby, plus any installed left-pane packages), the home picker, and sidebar slots.",
      `## Live ${side}-pane plugins (${rows.length})`,
      tableLines,
    ];

    if (layoutPlugins.length > 0) {
      sections.push(
        `## Custom ${side} layouts`,
        layoutPlugins
          .map(
            ({ plugin }) =>
              `- \`${plugin.info.id}\` (${plugin.info.name}, ${formatPluginState(plugin)}) — ${buildDocUrl(origin, `/doc/plugins/${encodeURIComponent(plugin.info.id)}`, query)}`,
          )
          .join("\n"),
      );
    }

    if (uiPatches.length > 0) {
      sections.push(
        `## Active \`plugins.patch.jsonc\` rules for \`pane.${side}\``,
        uiPatches
          .map(([addr, patch]) => `- \`${addr}\`: \`${JSON.stringify(patch)}\``)
          .join("\n"),
      );
    }

    sections.push(
      `## Inspecting and managing ${side}-pane plugins`,
      [
        `- **Live snapshot of all plugins**: \`curl -s ${buildDocUrl(origin, "/api/plugins", query)}\``,
        `- **Inspect a plugin's config & docs**: \`curl -s ${buildDocUrl(origin, "/doc/plugins/<pluginId>", query)}\` and \`curl -s ${buildDocUrl(origin, "/doc/plugins/<pluginId>/config", query)}\``,
        `- **Hide, rename, or reorder a ${side}-pane tab**: add \`"pane.${side}:<pluginId>/<paneId>": { "hidden": true | "title": "..." | "order": 15 }\` in \`plugins.patch.jsonc\` (see ${buildDocUrl(origin, "/doc/extending/patches", query)}).`,
        `- **Enable or disable a plugin**: \`curl -s -X POST -H "Content-Type: application/json" -d '{"enabled":true}' ${buildDocUrl(origin, "/api/plugins/<pluginId>/enabled", query)}\``,
        `- **Check active patch files**: \`curl -s ${buildDocUrl(origin, "/api/plugins/patches", query)}\``,
      ].join("\n"),
    );

    if (side === "left") {
      sections.push(
        "## Sidebar slots and menus",
        [
          `- Slots: \`app.sidebar\`, \`session-list.status\`, \`session-list.row-badges\`, \`session-list.search-result\` (see ${buildDocUrl(origin, "/doc/extending/slots", query)})`,
          `- Structured menus: \`session-row\`, \`project-group\` (see ${buildDocUrl(origin, "/doc/extending/menus", query)})`,
        ].join("\n"),
      );
    }

    return markdownResponse(
      c,
      renderDocPage({
        title: sideLabel,
        origin,
        query,
        parent: { path: "/doc/panes", description: PARENT_DESCRIPTIONS.panes },
        body: sections.join("\n\n"),
        children: rows.map(({ plugin, pane }) => ({
          path: `/doc/plugins/${encodeURIComponent(plugin.info.id)}`,
          description: `${pane.title} (\`${plugin.info.id}\`, ${plugin.info.source}, ${formatPluginState(plugin)})`,
        })),
      }),
    );
  };

  app.get("/doc/panes", handlePanesIndex);
  app.get("/doc/panes/", handlePanesIndex);
  app.get("/doc/panes/right", (c) => handlePaneSide(c, "right"));
  app.get("/doc/panes/right/", (c) => handlePaneSide(c, "right"));
  app.get("/doc/panes/left", (c) => handlePaneSide(c, "left"));
  app.get("/doc/panes/left/", (c) => handlePaneSide(c, "left"));

  /* ------------------------------------------------------------------ */
  /* GET /doc/plugins, /doc/plugins/authoring, /doc/plugins/:id[/sub]   */
  /* ------------------------------------------------------------------ */
  const handlePluginsIndex = async (c: Context) => {
    const origin = resolveDocOrigin(c);
    const query = codexHomeQueryOf(c);
    const host = getHost();
    const { snap, inspected } = await inspectAllPlugins(host);
    const packages = inspected.filter(
      (x) => x.plugin.info.source === "package",
    );
    const builtins = inspected.filter(
      (x) => x.plugin.info.source === "builtin",
    );

    const summarizeSurfaces = (ui: PluginUiContributions): string => {
      const tags: string[] = [];
      if (ui.rightPanes.length) tags.push("right-pane");
      if (ui.leftPanes.length) tags.push("left-pane");
      if (ui.settingsPages.length) tags.push("settings");
      if (ui.views.length) tags.push("view");
      if (ui.slots.length) tags.push("slots");
      if (ui.renderers.length) tags.push("renderers");
      if (ui.menus.length) tags.push("menus");
      if (ui.fileViewers.length) tags.push("file-viewer");
      if (ui.shellPart) tags.push("shell-part");
      return tags.join(", ") || "server/background";
    };

    const formatTable = (items: typeof inspected) =>
      items.length === 0
        ? "_None._"
        : [
            "| Plugin ID | Name | Scope | State | Surfaces | Doc URL |",
            "| --- | --- | --- | --- | --- | --- |",
            ...items.map(
              ({ plugin, ui }) =>
                `| \`${plugin.info.id}\` | ${plugin.info.name} | ${plugin.info.scope} | ${formatPluginState(plugin)} | ${summarizeSurfaces(ui)} | ${buildDocUrl(origin, `/doc/plugins/${encodeURIComponent(plugin.info.id)}`, query)} |`,
            ),
          ].join("\n");

    const body = [
      `Home \`${host.home.id}\` has **${snap.plugins.length}** plugins (**${packages.length}** installed packages, **${builtins.length}** built-ins).`,
      "## Management HTTP API & CLI",
      [
        `- List live plugin snapshots: \`curl -s ${buildDocUrl(origin, "/api/plugins", query)}\``,
        `- Call an exposed plugin RPC service: \`POST ${buildDocUrl(origin, "/api/plugins/services/<service>/<method>", query)}\` with \`{"params":{...}}\` (poll \`202\` jobs at \`GET ${buildDocUrl(origin, "/api/plugins/jobs/<jobId>", query)}\`)`,
        `- Read/write a plugin's config: \`GET\` / \`PUT ${buildDocUrl(origin, "/api/plugins/<id>/config", query)}\``,
        `- List/set secret names: \`GET\` / \`PUT ${buildDocUrl(origin, "/api/plugins/<id>/secrets", query)}\``,
        `- Read package source files: \`GET ${buildDocUrl(origin, "/api/plugins/<id>/source", query)}\` and \`?path=<file>\``,
        `- Enable/disable: \`POST ${buildDocUrl(origin, "/api/plugins/<id>/enabled", query)}\` with \`{"enabled":true|false}\` (add \`"scope":"global"\` for a global plugin across all homes)`,
        `- Replace a built-in: \`POST ${buildDocUrl(origin, "/api/plugins/<targetId>/replacement", query)}\` with \`{"with":"<pkgId>"|null}\``,
        `- Read/write \`plugins.patch.jsonc\`: \`GET\` / \`PUT ${buildDocUrl(origin, "/api/plugins/patches", query)}\``,
        `- CLI equivalent: \`codex-deck plugin list|init|add|remove|enable|disable|replace|restore|patch|sdk-path\``,
      ].join("\n"),
      `## Installed packages (${packages.length})`,
      formatTable(packages),
      `## Built-in plugins (${builtins.length})`,
      formatTable(builtins),
    ].join("\n\n");

    return markdownResponse(
      c,
      renderDocPage({
        title: "Plugins",
        origin,
        query,
        parent: { path: "/doc", description: PARENT_DESCRIPTIONS.root },
        body,
        children: [
          {
            path: "/doc/plugins/authoring",
            description:
              "Create, install, link, test, and replace plugins with codex-deck/plugin-sdk and the plugin CLI.",
          },
          {
            path: "/doc/extending",
            description: PARENT_DESCRIPTIONS.extending,
          },
        ],
      }),
    );
  };

  const handlePluginsAuthoring = (c: Context) => {
    const origin = resolveDocOrigin(c);
    const query = codexHomeQueryOf(c);
    const body = [
      "Codex Deck ships a self-contained plugin SDK (`codex-deck/plugin-sdk` and `codex-deck/plugin-sdk/testing`) and CLI (`codex-deck plugin`) so users and AI assistants can author and install plugins even when Codex Deck was installed via npm.",
      "## Quick workflow",
      [
        "1. Scaffold a new plugin: `codex-deck plugin init my-plugin`",
        "2. Inspect bundled SDK/docs/examples paths: `codex-deck plugin sdk-path --json`",
        "3. Link locally during development: `codex-deck plugin add ./my-plugin --link` (or install from npm/Git: `codex-deck plugin add @scope/pkg`)",
        "4. Replace a built-in (if `plugin.json` declares `replaces`): `codex-deck plugin replace codex-deck.files my-plugin`",
        "5. Tweak UI/config without code via `plugins.patch.jsonc`: `codex-deck plugin patch show`",
      ].join("\n"),
      "## Choosing the right extension point",
      [
        `- **Add buttons, badges, or banners inside existing UI** → Slots (${buildDocUrl(origin, "/doc/extending/slots", query)})`,
        `- **Render specific messages, tool calls/results, or Markdown code fences** → Keyed renderers (${buildDocUrl(origin, "/doc/extending/renderers", query)})`,
        `- **Add actions to session row, project group, or header menus** → Structured menus (${buildDocUrl(origin, "/doc/extending/menus", query)})`,
        `- **Add a full tool tab or primary view** → \`ctx.panes.register("right" | "left", ...)\` (${buildDocUrl(origin, "/doc/panes", query)})`,
        `- **Hide/rename/reorder existing pieces or override plugin config** → Patch files (${buildDocUrl(origin, "/doc/extending/patches", query)})`,
      ].join("\n"),
    ].join("\n\n");

    return markdownResponse(
      c,
      renderDocPage({
        title: "Plugin Authoring",
        origin,
        query,
        parent: {
          path: "/doc/plugins",
          description: PARENT_DESCRIPTIONS.plugins,
        },
        body,
        children: [
          {
            path: "/doc/extending/slots",
            description: "All 16 UI slots and their prop contracts.",
          },
          {
            path: "/doc/extending/renderers",
            description:
              "Keyed content renderers for messages, tool calls/results, and Markdown fences.",
          },
          {
            path: "/doc/extending/menus",
            description:
              "Structured menu items for session rows, project groups, and conversation headers.",
          },
          {
            path: "/doc/extending/cli",
            description: "Full `codex-deck plugin` CLI subcommand reference.",
          },
          {
            path: "/doc/guides/deck-plugins",
            description: "Full DECK_PLUGINS.md authoring & SDK reference.",
          },
        ],
      }),
    );
  };

  const handlePluginDetail = async (c: Context) => {
    const origin = resolveDocOrigin(c);
    const query = codexHomeQueryOf(c);
    const id = decodeURIComponent(c.req.param("id") ?? "");
    const host = getHost();
    const snap = await host.snapshot();
    const plugin = snap.plugins.find((p) => p.info.id === id);
    if (!plugin) {
      return renderNotFound(
        c,
        origin,
        query,
        `/doc/plugins/${id}`,
        { path: "/doc/plugins", description: PARENT_DESCRIPTIONS.plugins },
        `Plugin \`${id}\` is not installed in home \`${host.home.id}\`.`,
      );
    }

    const ui = await inspectPlugin(host, plugin);
    const entry = host.entry(id);
    const encodedId = encodeURIComponent(id);

    const globalStateNote =
      plugin.info.scope === "global" && plugin.globalEnabled !== undefined
        ? `, globalEnabled: \`${plugin.globalEnabled}\`, homeEnabled: \`${plugin.homeEnabled ?? plugin.enabled}\``
        : "";
    const overviewLines = [
      `- **ID**: \`${plugin.info.id}\` (UUID: \`${plugin.info.uuid}\`)`,
      `- **Version**: \`${plugin.info.version}\``,
      `- **Source**: ${plugin.info.source} | **Scope**: ${plugin.info.scope}`,
      `- **State**: ${formatPluginState(plugin)} (enabled: \`${plugin.enabled}\`${globalStateNote}, canDisable: \`${plugin.canDisable}\`)`,
      `- **Serves homes**: ${formatHomesList(plugin)}${plugin.disabledHomes.length ? ` (disabled in: ${plugin.disabledHomes.join(", ")})` : ""}`,
      `- **Has client UI module**: \`${plugin.hasClient}\``,
    ];
    if (plugin.info.description) {
      overviewLines.push(`- **Description**: ${plugin.info.description}`);
    }
    if (plugin.provides.length) {
      overviewLines.push(
        `- **Provides services**: ${plugin.provides.map((s) => `\`${s}\``).join(", ")}`,
      );
    }
    if (plugin.inject.required.length || plugin.inject.optional.length) {
      const req = plugin.inject.required.map((s) => `\`${s}\``).join(", ");
      const opt = plugin.inject.optional
        .map((s) => `\`${s}\` (optional)`)
        .join(", ");
      overviewLines.push(
        `- **Injects services**: ${[req, opt].filter(Boolean).join(", ")}`,
      );
    }
    if (plugin.canReplace.length) {
      overviewLines.push(
        `- **Can replace**: ${plugin.canReplace.map((r) => `\`${r}\``).join(", ")}`,
      );
    }
    if (plugin.info.replaces?.length) {
      overviewLines.push(
        `- **Currently replaces**: ${plugin.info.replaces.map((r) => `\`${r}\``).join(", ")}`,
      );
    }
    if (plugin.origin) {
      overviewLines.push(
        `- **Install origin**: \`${JSON.stringify(plugin.origin)}\``,
      );
    }
    if (plugin.lastError) {
      overviewLines.push(
        `- **Last error**: ${plugin.lastError.message} (${plugin.lastError.time})`,
      );
    }

    const uiLines: string[] = [];
    for (const pane of ui.rightPanes) {
      uiLines.push(
        `- Right pane: **${pane.title}** (\`id: ${pane.id}\`, patch address \`pane.right:${id}/${pane.id}\`)`,
      );
    }
    for (const pane of ui.leftPanes) {
      uiLines.push(
        `- Left pane: **${pane.title}** (\`id: ${pane.id}\`, patch address \`pane.left:${id}/${pane.id}\`)`,
      );
    }
    for (const page of ui.settingsPages) {
      uiLines.push(
        `- Settings page: **${page.label ?? page.id}** (\`settings:${id}/${page.id}\`)`,
      );
    }
    for (const view of ui.views) {
      uiLines.push(
        `- Dialog view: **${view.label ?? view.id}** (\`view:${id}/${view.id}\`)`,
      );
    }
    for (const slot of ui.slots) {
      uiLines.push(
        `- Slot: \`${slot.key}\`${slot.id ? ` (\`slot.${slot.key}:${id}/${slot.id}\`)` : ""}`,
      );
    }
    for (const renderer of ui.renderers) {
      uiLines.push(
        `- Renderer: \`${renderer.key}\`${renderer.detail ? ` match \`${renderer.detail}\`` : ""}${renderer.id ? ` (\`renderer.${renderer.key}:${id}/${renderer.id}\`)` : ""}`,
      );
    }
    for (const menu of ui.menus) {
      uiLines.push(
        `- Menu item: \`${menu.key}\`${menu.detail ? ` ("${menu.detail}")` : ""}${menu.id ? ` (\`menu.${menu.key}:${id}/${menu.id}\`)` : ""}`,
      );
    }
    for (const comp of ui.components) {
      uiLines.push(`- Component: \`component.${comp}:${id}/component\``);
    }
    for (const viewer of ui.fileViewers) {
      uiLines.push(
        `- File viewer: **${viewer.label ?? viewer.id}** (\`file-viewer:${id}/${viewer.id}\`)`,
      );
    }
    for (const cmd of ui.commands) {
      uiLines.push(
        `- Command: \`${cmd.id}\`${cmd.label ? ` (${cmd.label})` : ""}`,
      );
    }

    const apiLines = [
      `- Configuration guide: ${buildDocUrl(origin, `/doc/plugins/${encodedId}/config`, query)}`,
      `- Read live config JSON: \`curl -s ${buildDocUrl(origin, `/api/plugins/${encodedId}/config`, query)}\``,
      `- Read recent plugin logs: \`curl -s ${buildDocUrl(origin, `/api/plugins/${encodedId}/logs`, query)}\``,
      `- Enable/disable: \`curl -s -X POST -H "Content-Type: application/json" -d '{"enabled":true}' ${buildDocUrl(origin, `/api/plugins/${encodedId}/enabled`, query)}\`${plugin.info.scope === "global" ? ' (add `"scope":"global"` to toggle across all homes)' : ""}`,
      `- Restart plugin: \`curl -s -X POST ${buildDocUrl(origin, `/api/plugins/${encodedId}/restart`, query)}\``,
    ];
    if (plugin.info.source === "package") {
      apiLines.push(
        `- List package source files: \`curl -s ${buildDocUrl(origin, `/api/plugins/${encodedId}/source`, query)}\``,
        `- Read a package file: \`curl -s "${buildDocUrl(origin, `/api/plugins/${encodedId}/source`, query ? `${query}&path=<file>` : "?path=<file>")}"\``,
      );
    }
    if (entry?.record?.manifest.server) {
      apiLines.push(
        `- Plugin HTTP routes base (if registered): \`${buildDocUrl(origin, `/api/plugins/${encodedId}/routes/...`, query)}\``,
      );
    }

    const exposedServicesSection = renderExposedServicesSection(
      host,
      id,
      origin,
      query,
    );

    const sections = [
      overviewLines.join("\n"),
      ...(uiLines.length > 0
        ? ["## UI contributions", uiLines.join("\n")]
        : []),
      ...(ui.configGuide ? ["## Configuration notes", ui.configGuide] : []),
      ...(exposedServicesSection
        ? [
            "## Exposed RPC service methods (callable via HTTP)",
            exposedServicesSection,
          ]
        : []),
      "## Live HTTP endpoints",
      apiLines.join("\n"),
    ];

    const children: DocChildLink[] = [
      {
        path: `/doc/plugins/${encodedId}/config`,
        description: `How to inspect and configure ${plugin.info.name} (\`${id}\`): current config shape, secrets, HTTP API, deck-action proposal, and patch overrides.`,
      },
      {
        path: `/doc/plugins/${encodedId}/readme`,
        description: ui.readmeFile
          ? `Package documentation from \`${ui.readmeFile}\` and source file list.`
          : `Documentation summary, related guide, and source inspection for ${plugin.info.name}.`,
      },
    ];
    if (ui.relatedGuideSlug) {
      const guide = existingGuides().find(
        (g) => g.slug === ui.relatedGuideSlug,
      );
      if (guide) {
        children.push({
          path: `/doc/guides/${guide.slug}`,
          description: guide.description,
        });
      }
    }

    return markdownResponse(
      c,
      renderDocPage({
        title: `Plugin: ${plugin.info.name} (${id})`,
        origin,
        query,
        parent: {
          path: "/doc/plugins",
          description: PARENT_DESCRIPTIONS.plugins,
        },
        body: sections.join("\n\n"),
        children,
      }),
    );
  };

  const handlePluginConfig = async (c: Context) => {
    const origin = resolveDocOrigin(c);
    const query = codexHomeQueryOf(c);
    const id = decodeURIComponent(c.req.param("id") ?? "");
    const host = getHost();
    const snap = await host.snapshot();
    const plugin = snap.plugins.find((p) => p.info.id === id);
    if (!plugin) {
      return renderNotFound(
        c,
        origin,
        query,
        `/doc/plugins/${id}/config`,
        { path: "/doc/plugins", description: PARENT_DESCRIPTIONS.plugins },
        `Plugin \`${id}\` is not installed in home \`${host.home.id}\`.`,
      );
    }

    const encodedId = encodeURIComponent(id);
    const ui = await inspectPlugin(host, plugin);
    const entry = host.entry(id);
    const config = await host.getConfig(id).catch(() => null);
    const secretNames = await createPluginSecrets(
      join(host.dataRootOf(id), id, "secrets.json"),
    )
      .names()
      .catch(() => [] as string[]);

    const pinLines: string[] = [];
    if (plugin.pins?.enabled) {
      pinLines.push(`- \`enabled\` is pinned by \`${plugin.pins.enabled}\``);
    }
    if (plugin.pins?.replaceWith) {
      pinLines.push(
        `- \`replaceWith\` is pinned by \`${plugin.pins.replaceWith}\``,
      );
    }
    if (plugin.pins?.config?.length) {
      pinLines.push(
        `- Config keys pinned by patch files: ${plugin.pins.config.map((k) => `\`${k}\``).join(", ")}`,
      );
    }

    const sections: string[] = [
      [
        `- **Plugin**: ${plugin.info.name} (\`${id}\`, ${plugin.info.source}, scope: \`${plugin.info.scope}\`)`,
        `- **State**: ${formatPluginState(plugin)} (enabled: \`${plugin.enabled}\`)`,
        `- **Serves home kinds**: ${formatHomesList(plugin)}`,
      ].join("\n"),
    ];

    const configDocPath =
      plugin.info.source === "package"
        ? entry?.record && ui.configFile
          ? join(entry.record.dir, ...ui.configFile.split("/"))
          : null
        : builtinDocFilePath(packageRoot, id, "CONFIG.md");
    if (configDocPath) {
      try {
        const info = await stat(configDocPath);
        const text = await readFile(configDocPath, "utf-8");
        const truncated =
          info.size > MAX_PLUGIN_README_BYTES
            ? `${text.slice(0, MAX_PLUGIN_README_BYTES)}\n\n_(Truncated at ${MAX_PLUGIN_README_BYTES} bytes.)_`
            : text.trim();
        sections.push(
          `_Source file: \`${ui.configFile ?? "CONFIG.md"}\`_`,
          truncated,
        );
      } catch {
        if (ui.configGuide) {
          sections.push("## Plugin-specific configuration", ui.configGuide);
        }
      }
    } else if (ui.configGuide) {
      sections.push("## Plugin-specific configuration", ui.configGuide);
    }

    const exposedServicesSection = renderExposedServicesSection(
      host,
      id,
      origin,
      query,
    );
    if (exposedServicesSection) {
      sections.push(
        "## Exposed RPC service methods (callable via HTTP)",
        exposedServicesSection,
      );
    }

    if (ui.settingsPages.length > 0) {
      sections.push(
        "## Settings UI",
        `Open **Settings → ${ui.settingsPages.map((s) => s.label ?? s.id).join(" / ")}** in Codex Deck to configure this plugin interactively.`,
      );
    }

    sections.push(
      "## Stored config structure (values omitted for safety)",
      describeConfigShape(config).join("\n"),
    );

    sections.push(
      "## Configured secret names (values never returned)",
      secretNames.length > 0
        ? secretNames.map((name) => `- \`${name}\``).join("\n")
        : "_No secrets stored._",
    );

    if (pinLines.length > 0) {
      sections.push(
        "## Active `plugins.patch.jsonc` pins",
        pinLines.join("\n"),
      );
    }

    const apiSteps = [
      `1. **Read current config JSON**:\n   \`\`\`bash\n   curl -s ${buildDocUrl(origin, `/api/plugins/${encodedId}/config`, query)}\n   \`\`\``,
      `2. **Update config JSON** (include \`expectedConfig\` for optimistic concurrency when editing an existing config):\n   \`\`\`bash\n   curl -s -X PUT -H "Content-Type: application/json" \\\n     -d '{"config":{"exampleKey":"exampleValue"}}' \\\n     ${buildDocUrl(origin, `/api/plugins/${encodedId}/config`, query)}\n   \`\`\``,
      `3. **Manage secrets** (ask the user to enter secrets via the UI or \`PUT /secrets\`; never echo secrets in chat):\n   \`\`\`bash\n   curl -s ${buildDocUrl(origin, `/api/plugins/${encodedId}/secrets`, query)}\n   \`\`\``,
      `4. **Override config declaratively in \`plugins.patch.jsonc\`** (see ${buildDocUrl(origin, "/doc/extending/patches", query)}):\n   \`\`\`jsonc\n   {\n     "plugins": {\n       "${id}": { "config": { "exampleKey": "exampleValue" } }\n     }\n   }\n   \`\`\``,
    ];
    if (plugin.info.source === "package") {
      apiSteps.push(
        `5. **Propose a config change from an AI assistant**: when the user asks to apply non-secret top-level fields, emit a \`deck-action\` proposal block:\n   \`\`\`deck-action\n   {"action":"configure","args":{"exampleKey":"exampleValue"}}\n   \`\`\``,
        `6. **Discover every supported option in package source & README**:\n   - README: ${buildDocUrl(origin, `/doc/plugins/${encodedId}/readme`, query)}\n   - Source files: \`curl -s ${buildDocUrl(origin, `/api/plugins/${encodedId}/source`, query)}\``,
      );
    }
    sections.push(
      "## How to read and change configuration",
      apiSteps.join("\n\n"),
    );

    sections.push(
      "## Enable, disable, and home-kind toggles",
      [
        `- Enable/disable in this home: \`POST ${buildDocUrl(origin, `/api/plugins/${encodedId}/enabled`, query)}\` with \`{"enabled":true|false}\``,
        ...(plugin.info.scope === "global"
          ? [
              `- Enable/disable globally (preserves per-home settings): \`POST ${buildDocUrl(origin, `/api/plugins/${encodedId}/enabled`, query)}\` with \`{"enabled":true|false,"scope":"global"}\``,
            ]
          : []),
        `- Toggle in Agent or Chat homes: \`POST ${buildDocUrl(origin, `/api/plugins/${encodedId}/homes`, query)}\` with \`{"kind":"agent"|"chat","enabled":true|false}\``,
        `- CLI: \`codex-deck plugin enable ${id}${plugin.info.scope === "global" ? " [--global]" : ""}\` / \`codex-deck plugin disable ${id}${plugin.info.scope === "global" ? " [--global]" : ""}\``,
      ].join("\n"),
    );

    return markdownResponse(
      c,
      renderDocPage({
        title: `Configure Plugin: ${plugin.info.name} (${id})`,
        origin,
        query,
        parent: {
          path: `/doc/plugins/${encodedId}`,
          description: `Overview, state, UI contributions, and endpoints for ${plugin.info.name} (\`${id}\`).`,
        },
        body: sections.join("\n\n"),
        children: [
          {
            path: `/doc/plugins/${encodedId}/readme`,
            description: `README and source file list for ${plugin.info.name}.`,
          },
          {
            path: "/doc/extending/patches",
            description:
              "Declarative `plugins.patch.jsonc` schema for config and UI overrides.",
          },
        ],
      }),
    );
  };

  const handlePluginReadme = async (c: Context) => {
    const origin = resolveDocOrigin(c);
    const query = codexHomeQueryOf(c);
    const id = decodeURIComponent(c.req.param("id") ?? "");
    const host = getHost();
    const snap = await host.snapshot();
    const plugin = snap.plugins.find((p) => p.info.id === id);
    if (!plugin) {
      return renderNotFound(
        c,
        origin,
        query,
        `/doc/plugins/${id}/readme`,
        { path: "/doc/plugins", description: PARENT_DESCRIPTIONS.plugins },
        `Plugin \`${id}\` is not installed in home \`${host.home.id}\`.`,
      );
    }

    const encodedId = encodeURIComponent(id);
    const ui = await inspectPlugin(host, plugin);
    const entry = host.entry(id);
    const sections: string[] = [];

    if (entry?.record && ui.readmeFile) {
      try {
        const filePath = join(entry.record.dir, ...ui.readmeFile.split("/"));
        const info = await stat(filePath);
        const text = await readFile(filePath, "utf-8");
        const sourceUrl = buildDocUrl(
          origin,
          `/api/plugins/${encodedId}/source`,
          query
            ? `${query}&path=${encodeURIComponent(ui.readmeFile)}`
            : `?path=${encodeURIComponent(ui.readmeFile)}`,
        );
        const truncated =
          info.size > MAX_PLUGIN_README_BYTES
            ? `${text.slice(0, MAX_PLUGIN_README_BYTES)}\n\n_(Truncated at ${MAX_PLUGIN_README_BYTES} bytes; read full file via \`GET ${sourceUrl}\`.)_`
            : text;
        sections.push(`_Source file: \`${ui.readmeFile}\`_`, truncated);
      } catch {
        sections.push(
          `Could not read \`${ui.readmeFile}\` from package directory.`,
        );
      }
    } else if (plugin.info.source === "package") {
      sections.push(
        `This installed package does not include a \`README.md\`. Inspect its manifest and source files via \`curl -s ${buildDocUrl(origin, `/api/plugins/${encodedId}/source`, query)}\`.`,
      );
    } else {
      const builtinReadme = builtinDocFilePath(packageRoot, id, "README.md");
      if (builtinReadme) {
        try {
          const info = await stat(builtinReadme);
          const text = await readFile(builtinReadme, "utf-8");
          const truncated =
            info.size > MAX_PLUGIN_README_BYTES
              ? `${text.slice(0, MAX_PLUGIN_README_BYTES)}\n\n_(Truncated at ${MAX_PLUGIN_README_BYTES} bytes.)_`
              : text.trim();
          sections.push("_Source file: `README.md`_", truncated);
        } catch {
          sections.push(
            plugin.info.description ||
              `${plugin.info.name} is a built-in Codex Deck plugin.`,
          );
        }
      } else {
        sections.push(
          plugin.info.description ||
            `${plugin.info.name} is a built-in Codex Deck plugin.`,
        );
        if (ui.configGuide) sections.push(ui.configGuide);
      }
      if (ui.relatedGuideSlug) {
        const guide = existingGuides().find(
          (g) => g.slug === ui.relatedGuideSlug,
        );
        if (guide) {
          sections.push(
            `Full guide: ${buildDocUrl(origin, `/doc/guides/${guide.slug}`, query)} — ${guide.description}`,
          );
        }
      }
    }

    if (entry?.record?.files.length) {
      sections.push(
        "## Package files",
        entry.record.files
          .slice(0, 60)
          .map((file) => `- \`${file}\``)
          .join("\n"),
      );
    }

    return markdownResponse(
      c,
      renderDocPage({
        title: `README: ${plugin.info.name} (${id})`,
        origin,
        query,
        parent: {
          path: `/doc/plugins/${encodedId}`,
          description: `Overview, state, UI contributions, and endpoints for ${plugin.info.name} (\`${id}\`).`,
        },
        body: sections.join("\n\n"),
      }),
    );
  };

  app.get("/doc/plugins", handlePluginsIndex);
  app.get("/doc/plugins/", handlePluginsIndex);
  app.get("/doc/plugins/authoring", handlePluginsAuthoring);
  app.get("/doc/plugins/authoring/", handlePluginsAuthoring);
  app.get("/doc/plugins/:id/config", handlePluginConfig);
  app.get("/doc/plugins/:id/config/", handlePluginConfig);
  app.get("/doc/plugins/:id/readme", handlePluginReadme);
  app.get("/doc/plugins/:id/readme/", handlePluginReadme);
  app.get("/doc/plugins/:id", handlePluginDetail);
  app.get("/doc/plugins/:id/", handlePluginDetail);

  /* ------------------------------------------------------------------ */
  /* GET /doc/settings and sub-pages                                    */
  /* ------------------------------------------------------------------ */
  const handleSettingsIndex = (c: Context) => {
    const origin = resolveDocOrigin(c);
    const query = codexHomeQueryOf(c);
    const body = [
      "Codex Deck splits configuration across four clean layers:",
      [
        "1. **Main Codex Deck config** (`<main home>/codex-deck/config.toml`) — port, additional Codex homes, remote mode, hover settings, default proxy, default translation. API: `GET`/`POST " +
          buildDocUrl(origin, "/api/codex-deck/config", query) +
          "`.",
        "2. **Per-home overrides** (`<additional home>/codex-deck/config.toml`) — only `translation_*` keys and `[proxy]` are read from additional homes. API: `GET`/`POST " +
          buildDocUrl(origin, "/api/codex-deck/config/homes/<homeId>", query) +
          "`.",
        "3. **Plugin config & patches** — per-plugin JSON via `GET`/`PUT " +
          buildDocUrl(origin, "/api/plugins/<id>/config", query) +
          "`, secrets via `/secrets`, and declarative overrides in `plugins.patch.jsonc`.",
        "4. **Browser Appearance preferences** — theme, text size, accent color, code font, conversation width, and reduced motion (stored locally in the browser).",
      ].join("\n"),
      "Option priority for daemon settings: **CLI args > `CODEXDECK_*` env vars > `config.toml` > built-in defaults**.",
    ].join("\n\n");

    return markdownResponse(
      c,
      renderDocPage({
        title: "Settings",
        origin,
        query,
        parent: { path: "/doc", description: PARENT_DESCRIPTIONS.root },
        body,
        children: [
          {
            path: "/doc/settings/config-toml",
            description:
              "Schema, priority, main vs additional-home keys, and HTTP API for `config.toml`.",
          },
          {
            path: "/doc/settings/proxy",
            description:
              "Proxy configuration for Codex homes, chat providers, and agent homes (applies live without restart).",
          },
          {
            path: "/doc/settings/translation",
            description:
              "Translation backends (`command`, `provider`, `macos`), settings keys, and routes.",
          },
          {
            path: "/doc/settings/appearance",
            description:
              "Theme, text size (80%–150%), accent color, code font, conversation width, reduced motion, and floating tips.",
          },
          {
            path: "/doc/settings/codex",
            description:
              "Codex CLI settings (models, permissions, memories, hooks, skills, presets, remote mode, and updates).",
          },
          {
            path: "/doc/plugins",
            description:
              "Inspect and configure individual built-in or installed plugins.",
          },
        ],
      }),
    );
  };

  const handleSettingsSub = (
    c: Context,
    topic: "config-toml" | "proxy" | "translation" | "appearance" | "codex",
  ) => {
    const origin = resolveDocOrigin(c);
    const query = codexHomeQueryOf(c);
    const pages: Record<
      typeof topic,
      { title: string; body: string; children?: DocChildLink[] }
    > = {
      "config-toml": {
        title: "Settings: config.toml",
        body: [
          "Codex Deck reads `<main home>/codex-deck/config.toml` (never from the daemon's current working directory). Main home resolution: `--dir` > `$CODEX_HOME` > `~/.codex`.",
          "## HTTP API",
          [
            `- Read main config (with revision & effective config): \`curl -s ${buildDocUrl(origin, "/api/codex-deck/config", query)}\``,
            `- Write main config: \`POST ${buildDocUrl(origin, "/api/codex-deck/config", query)}\` with \`{"content":"...","revision":"..."}\` (optimistic concurrency via \`revision\`).`,
            `- Read/write an additional home's file (\`translation_*\` and \`[proxy]\` only): \`GET\` / \`POST ${buildDocUrl(origin, "/api/codex-deck/config/homes/<homeId>", query)}\`.`,
          ].join("\n"),
          "## Main vs additional homes",
          [
            "- **Main config** controls server options, `[codex_homes]` entries, remote relay flags, floating tip defaults, default `[proxy]`, and default `translation_*` settings.",
            "- **Additional home config** may only override `translation_backend`, `translation_command`, `translation_provider`, `translation_prompt`, and `[proxy]`. Other keys are ignored with warnings.",
          ].join("\n"),
        ].join("\n\n"),
      },
      proxy: {
        title: "Settings: Proxy",
        body: [
          "Proxy settings apply **live without restarting Codex Deck**.",
          "## Where proxy is configured",
          [
            "- **Main Codex home**: Settings → Main settings → Proxy (`[proxy]` in `<main home>/codex-deck/config.toml`).",
            "- **Additional Codex homes**: Settings → Current Codex home → Proxy (`[proxy]` in that home's `config.toml`, including `disabled_for_home = true` to opt out of Main proxy). Its `codex app-server` restarts with the new proxy once no turn is running.",
            "- **Chat providers**: Settings → Current provider → Proxy (inherits Main settings by default, or chooses Custom proxy / No proxy; applied on every request).",
            "- **Agent homes (ACP)**: Settings → Current agent home → Proxy (Main settings / Custom / No proxy; restarts the agent when idle).",
          ].join("\n"),
          "## Verification",
          `- Inspect current main config: \`curl -s ${buildDocUrl(origin, "/api/codex-deck/config", query)}\``,
        ].join("\n\n"),
      },
      translation: {
        title: "Settings: Translation",
        body: [
          "Message and tool-block translation is served by the built-in `codex-deck.translation` plugin at `/api/plugins/codex-deck.translation/routes`.",
          "## Supported backends (`translation_backend`)",
          [
            "- `provider`: uses a Codex Deck chat provider (`translation_provider` + `translation_prompt` as system prompt, streamed without saving provider conversations).",
            "- `command`: executes `translation_command` template.",
            "- `macos`: uses macOS built-in Translation framework via a lazily compiled Swift helper.",
          ].join("\n"),
          "## Where to configure",
          [
            "- Settings → Main settings → Translation (or Current Codex home → Translation for per-home overrides).",
            `- Inspect effective config: \`curl -s ${buildDocUrl(origin, "/api/codex-deck/config", query)}\``,
          ].join("\n"),
        ].join("\n\n"),
      },
      appearance: {
        title: "Settings: Appearance & Floating Tips",
        body: [
          "## Browser Appearance (Settings → Main settings → Appearance)",
          [
            "- **Theme**: System, Light, or Dark (applied immediately via `data-theme`).",
            "- **Text size**: 80%–150% (scales fixed CSS font sizes and line heights).",
            "- **Accent color**, **code font**, **conversation width**, and **reduced motion**.",
            "- Saved per browser in local storage; includes a one-click Reset.",
          ].join("\n"),
          "## Floating tip (hover settings)",
          `- Read/update hover tip settings: \`GET\` / \`POST ${buildDocUrl(origin, "/api/codex-deck/hover-settings", query)}\``,
        ].join("\n\n"),
      },
      codex: {
        title: "Settings: Codex CLI, Remote & Updates",
        body: [
          "## Codex CLI & workspace endpoints",
          [
            `- Models & defaults: \`GET ${buildDocUrl(origin, "/api/codex/models", query)}\`, \`GET ${buildDocUrl(origin, "/api/codex/defaults", query)}\`, \`GET ${buildDocUrl(origin, "/api/codex/collaboration-modes", query)}\``,
            `- Memories settings: \`GET\` / \`POST ${buildDocUrl(origin, "/api/codex/memories", query)}\``,
            `- Hooks & skills (session-scoped): \`GET ${buildDocUrl(origin, "/api/plugins/codex-deck.hooks/routes/sessions/<sessionId>/hooks", query)}\`, \`GET ${buildDocUrl(origin, "/api/sessions/<sessionId>/skills", query)}\``,
            `- Daemon and Windows tray updates: \`GET ${buildDocUrl(origin, "/api/codex-deck/update", query)}\``,
            `- System context: \`GET ${buildDocUrl(origin, "/api/system/context", query)}\``,
          ].join("\n"),
          "Do not request API keys, passwords, or private tokens from users, and never edit `~/.codex/config.toml` without explicit user confirmation.",
        ].join("\n\n"),
      },
    };
    const spec = pages[topic];
    return markdownResponse(
      c,
      renderDocPage({
        title: spec.title,
        origin,
        query,
        parent: {
          path: "/doc/settings",
          description: PARENT_DESCRIPTIONS.settings,
        },
        body: spec.body,
        children: spec.children,
      }),
    );
  };

  app.get("/doc/settings", handleSettingsIndex);
  app.get("/doc/settings/", handleSettingsIndex);
  for (const topic of [
    "config-toml",
    "proxy",
    "translation",
    "appearance",
    "codex",
  ] as const) {
    app.get(`/doc/settings/${topic}`, (c) => handleSettingsSub(c, topic));
    app.get(`/doc/settings/${topic}/`, (c) => handleSettingsSub(c, topic));
  }

  /* ------------------------------------------------------------------ */
  /* GET /doc/homes, /doc/homes/codex, /doc/homes/agents, /doc/homes/chat */
  /* ------------------------------------------------------------------ */
  const handleHomesIndex = async (c: Context) => {
    const origin = resolveDocOrigin(c);
    const query = codexHomeQueryOf(c);
    const homes = await Promise.resolve(deps.homes());
    const codexHomes = homes.filter((h) => !h.kind);
    const agentHomes = homes.filter((h) => h.kind === "agent");
    const chatHomes = homes.filter((h) => h.kind === "llm");

    const body = [
      "Codex Deck can switch between **Codex homes**, **ACP agent homes**, and **LLM chat providers** from the home picker in the left pane.",
      [
        `- **Codex homes (${codexHomes.length})**: ${codexHomes.map((h) => `\`${h.id}\` (${h.label})`).join(", ") || "none"}`,
        `- **Agent homes (${agentHomes.length})**: ${agentHomes.map((h) => `\`${h.id}\` (${h.label})`).join(", ") || "none"}`,
        `- **Chat providers (${chatHomes.length})**: ${chatHomes.map((h) => `\`${h.id}\` (${h.label})`).join(", ") || "none"}`,
      ].join("\n"),
      "## Multi-home HTTP routing",
      [
        `- List all homes via HTTP: \`curl -s ${buildDocUrl(origin, "/api/codex-homes", query)}\``,
        `- Target an additional Codex home on any \`/api/*\` or \`/doc/*\` endpoint by appending \`?codexHome=<id>\`.`,
        "- Agent homes and chat providers share the main Codex home's plugin host; plugins filter themselves by `homes` (`codex`, `agent`, `chat`).",
      ].join("\n"),
    ].join("\n\n");

    return markdownResponse(
      c,
      renderDocPage({
        title: "Homes & Providers",
        origin,
        query,
        parent: { path: "/doc", description: PARENT_DESCRIPTIONS.root },
        body,
        children: [
          {
            path: "/doc/homes/codex",
            description:
              "Live list of Codex homes, availability, switching, and per-home overrides.",
          },
          {
            path: "/doc/homes/agents",
            description:
              "Live list of ACP agent homes, connection status, permissions, idle timeout, and agent additions.",
          },
          {
            path: "/doc/homes/chat",
            description:
              "Live list of LLM chat providers, models, and per-provider proxy configuration.",
          },
        ],
      }),
    );
  };

  const handleHomesKind = async (
    c: Context,
    kind: "codex" | "agents" | "chat",
  ) => {
    const origin = resolveDocOrigin(c);
    const query = codexHomeQueryOf(c);
    const homes = await Promise.resolve(deps.homes());
    const filtered = homes.filter((h) =>
      kind === "codex"
        ? !h.kind
        : kind === "agents"
          ? h.kind === "agent"
          : h.kind === "llm",
    );

    const table =
      filtered.length > 0
        ? [
            "| ID | Label | Available | Details |",
            "| --- | --- | --- | --- |",
            ...filtered.map((h) => {
              const details = [
                h.isMain ? "main" : "",
                h.agentId ? `agent: ${h.agentId}` : "",
                h.model ? `model: ${h.model}` : "",
                h.unavailableReason
                  ? `unavailable: ${h.unavailableReason}`
                  : "",
              ]
                .filter(Boolean)
                .join(", ");
              return `| \`${h.id}\` | ${h.label} | ${h.available ? "yes" : "no"} | ${details || "—"} |`;
            }),
          ].join("\n")
        : "_None currently configured._";

    const titles = {
      codex: "Codex Homes",
      agents: "Agent Homes (ACP)",
      chat: "Chat Providers (LLM)",
    } as const;
    const notes = {
      codex: [
        "Each Codex home stores its own conversation history (`sessions/`), `codex-deck/plugins/`, and optional `codex-deck/config.toml` (`translation_*` and `[proxy]`).",
        `- Query a secondary Codex home's live docs or plugins with \`?codexHome=<id>\`, e.g. \`curl -s ${origin}/doc/plugins?codexHome=<id>\`.`,
        `- Configure additional homes in \`<main home>/codex-deck/config.toml\` (see ${buildDocUrl(origin, "/doc/settings/config-toml", query)}).`,
      ].join("\n"),
      agents: [
        "Agent homes run external coding agents (Claude Code, DeepSeek harness, Gemini CLI, OpenCode, etc.) over ACP via the `codex-deck.agents` built-in.",
        `- Full ACP architecture & setup guide: ${buildDocUrl(origin, "/doc/guides/acp-agents", query)}`,
        "- Per-agent settings (idle timeout in minutes, proxy choice, and environment variables) live under **Settings → Current agent home**.",
      ].join("\n"),
      chat: [
        'Chat providers offer direct LLM chat conversations and can also back Codex Deck\'s `translation_backend = "provider"` mode.',
        `- Provider API base: \`${buildDocUrl(origin, "/api/codex-homes/providers", query)}\``,
        "- Never ask users to paste API keys in chat; configure credentials in Settings → Providers.",
      ].join("\n"),
    } as const;

    return markdownResponse(
      c,
      renderDocPage({
        title: titles[kind],
        origin,
        query,
        parent: { path: "/doc/homes", description: PARENT_DESCRIPTIONS.homes },
        body: [notes[kind], "## Configured entries", table].join("\n\n"),
      }),
    );
  };

  app.get("/doc/homes", handleHomesIndex);
  app.get("/doc/homes/", handleHomesIndex);
  app.get("/doc/homes/codex", (c) => handleHomesKind(c, "codex"));
  app.get("/doc/homes/codex/", (c) => handleHomesKind(c, "codex"));
  app.get("/doc/homes/agents", (c) => handleHomesKind(c, "agents"));
  app.get("/doc/homes/agents/", (c) => handleHomesKind(c, "agents"));
  app.get("/doc/homes/chat", (c) => handleHomesKind(c, "chat"));
  app.get("/doc/homes/chat/", (c) => handleHomesKind(c, "chat"));

  /* ------------------------------------------------------------------ */
  /* GET /doc/conversation and sub-pages                                */
  /* ------------------------------------------------------------------ */
  const handleConversationIndex = (c: Context) => {
    const origin = resolveDocOrigin(c);
    const query = codexHomeQueryOf(c);
    const body = [
      "The conversation view displays session history, live streaming turns, collapsible tool rails (Text Mode vs Block Mode), conversation search, side chats, and the interactive message composer.",
      "## Key invariants",
      [
        "- **Manual-only Fix Dangling**: `fixDanglingTurns` appends synthetic completions to session files and must ONLY be triggered manually by the user clicking Fix dangling.",
        "- **Concurrent access**: multiple tabs/devices can read the same session via SSE; interactive mutations are serialized by the `codex app-server` subprocess.",
        "- **Customization hooks**: plugins can extend the header (`conversation.header.leading`, `conversation.header.actions`, `conversation-header` menu), messages (`message.actions`, `message.footer`, `message`/`tool-use`/`tool-result`/`markdown-fence` renderers), and composer (`composer.dock`, `composer.actions`, `composer.toolbar.left`, `composer.toolbar.right`).",
      ].join("\n"),
    ].join("\n\n");

    return markdownResponse(
      c,
      renderDocPage({
        title: "Conversation Surface",
        origin,
        query,
        parent: { path: "/doc", description: PARENT_DESCRIPTIONS.root },
        body,
        children: [
          {
            path: "/doc/conversation/api",
            description:
              "HTTP endpoints for listing sessions, reading conversation messages, thread state, files, git, terminals, and workflows.",
          },
          {
            path: "/doc/conversation/tools",
            description:
              "Overview of built-in conversation & workspace tools (Files, Git, Changes, Tasks, Skills, Hooks, Process, Terminal, Workflow).",
          },
          {
            path: "/doc/extending/renderers",
            description:
              "Customizing messages, tool calls/results, and Markdown code fences via keyed renderers.",
          },
        ],
      }),
    );
  };

  const handleConversationApi = (c: Context) => {
    const origin = resolveDocOrigin(c);
    const query = codexHomeQueryOf(c);
    const body = [
      "Unified server-authoritative Session API (`/api/v1/*`, works across Codex homes, ACP Agent homes `agent:<id>`, and Chat provider homes `llm:<id>` — every session process is owned by Codex Deck server):",
      [
        `- **Homes**: \`GET ${buildDocUrl(origin, "/api/v1/homes", query)}\``,
        `- **Session lifecycle**: \`GET\` / \`POST ${buildDocUrl(origin, "/api/v1/sessions", query)}\`, \`GET\` / \`PATCH\` / \`DELETE ${buildDocUrl(origin, "/api/v1/sessions/<id>", query)}\`, \`POST /open\`, \`POST /stop\`, \`POST /interrupt\`, \`POST /wait\`, \`GET /events\``,
        `- **Messages (text, images, audio/voice; modes \`default\`/\`steer\`/\`queue\`/\`stop_and_send\`/\`start\`)**: \`GET\` / \`POST ${buildDocUrl(origin, "/api/v1/sessions/<id>/messages", query)}\`, \`PATCH /messages/<editId>\``,
        `- **Queue**: \`GET\` / \`POST /api/v1/sessions/<id>/queue\`, \`PATCH\` / \`DELETE /queue/<itemId>\`, \`POST /queue/reorder\`, \`POST /queue/<itemId>/move\`, \`POST /queue/<itemId>/start\``,
        `- **Questions, approvals & elicitations**: \`GET /api/v1/sessions/<id>/interactions\`, \`POST /questions/<requestId>/respond\`, \`POST /approvals/<requestId>/respond\`, \`POST /elicitations/<requestId>/respond\`, \`POST /interactions/<requestId>/respond\`, \`POST /auto-review/<reviewId>/approve\``,
        `- **Slash commands**: \`GET\` / \`POST ${buildDocUrl(origin, "/api/v1/sessions/<id>/commands", query)}\` (also \`parseSlashCommand: true\` on \`POST /messages\`)`,
        `- **Config, permissions, history, voice & workspace**: \`GET\` / \`PATCH /config\`, \`GET\` / \`POST /permissions\`, \`POST /fork\`, \`POST /revert\`, \`GET\` / \`POST /side\`, \`POST /compact\`, \`POST /archive\`, \`POST /review\`, \`POST /implement-plan\`, \`POST /working-directory\`, \`GET\` / \`POST\` / \`DELETE /goal\`, \`/attachments\`, \`/worktrees\`, \`GET /voice\`, \`POST /voice/{start,heartbeat,stop,settings}\`, \`GET /subagents\`, \`GET /context\`, \`/diff\`, \`/files\`, \`/terminals\`, \`/skills\`, \`/hooks\``,
      ].join("\n"),
      "Legacy / browser-specific endpoints:",
      [
        `- **Sessions**: \`GET ${buildDocUrl(origin, "/api/sessions", query)}\`, \`GET ${buildDocUrl(origin, "/api/projects", query)}\``,
        `- **Conversation messages**: \`GET ${buildDocUrl(origin, "/api/conversation/<sessionId>/messages", query)}\` (or \`/window\`, \`/updates\`)`,
        `- **Live thread state & pending requests**: \`GET ${buildDocUrl(origin, "/api/codex/threads/<sessionId>/state", query)}\`, \`GET ${buildDocUrl(origin, "/api/codex/requests/pending", query)}\``,
        `- **Workspace files & git**: \`GET ${buildDocUrl(origin, "/api/sessions/<sessionId>/file-tree", query)}\`, \`GET ${buildDocUrl(origin, "/api/sessions/<sessionId>/file-content?path=...", query)}\`, \`GET ${buildDocUrl(origin, "/api/sessions/<sessionId>/diff", query)}\``,
        `- **Hooks & skills**: \`GET ${buildDocUrl(origin, "/api/plugins/codex-deck.hooks/routes/sessions/<sessionId>/hooks", query)}\`, \`GET ${buildDocUrl(origin, "/api/sessions/<sessionId>/skills", query)}\``,
        `- **Terminals & workflows**: \`GET ${buildDocUrl(origin, "/api/plugins/codex-deck.terminal/routes/terminals", query)}\`, \`GET ${buildDocUrl(origin, "/api/plugins/codex-deck.workflow/routes/workflows", query)}\``,
      ].join("\n"),
    ].join("\n\n");

    return markdownResponse(
      c,
      renderDocPage({
        title: "Conversation & Workspace HTTP API",
        origin,
        query,
        parent: {
          path: "/doc/conversation",
          description: PARENT_DESCRIPTIONS.conversation,
        },
        body,
        children: [
          {
            path: "/doc/api/sessions",
            description:
              "Complete `/api/v1/sessions` reference covering lifecycle, multimodal send modes, queue, questions/approvals, slash commands, voice, and multi-home routing.",
          },
        ],
      }),
    );
  };

  const handleConversationTools = (c: Context) => {
    const origin = resolveDocOrigin(c);
    const query = codexHomeQueryOf(c);
    const tools: Array<[string, string, string]> = [
      [
        "codex-deck.files",
        "Files (right pane)",
        "Browse, search, edit, and preview workspace files.",
      ],
      [
        "codex-deck.git",
        "Git (right pane)",
        "Inspect working-tree status, diffs, and commit history.",
      ],
      [
        "codex-deck.turn-changes",
        "Changes (right pane)",
        "Review files changed in a single conversation turn.",
      ],
      [
        "codex-deck.tasks",
        "Tasks (right pane)",
        "Track subagents spawned by the current session.",
      ],
      [
        "codex-deck.skills",
        "Skills (right pane)",
        "Explore and manage SKILL.md agent capabilities.",
      ],
      [
        "codex-deck.hooks",
        "Hooks (right pane)",
        "Inspect automation hooks and execution runs.",
      ],
      [
        "codex-deck.process",
        "Process (right pane)",
        "Monitor background processes and live output.",
      ],
      [
        "codex-deck.terminal",
        "Terminal (left pane)",
        "Shared live PTY terminals with single-writer ownership.",
      ],
      [
        "codex-deck.workflow",
        "Workflow (left pane)",
        "Multi-task workflow orchestration and bound sessions.",
      ],
    ];
    const body = [
      "Built-in workspace tools integrated with conversations:",
      ...tools.map(
        ([id, label, desc]) =>
          `- **${label}** — ${desc} (${buildDocUrl(origin, `/doc/plugins/${id}`, query)})`,
      ),
    ].join("\n");

    return markdownResponse(
      c,
      renderDocPage({
        title: "Conversation & Workspace Tools",
        origin,
        query,
        parent: {
          path: "/doc/conversation",
          description: PARENT_DESCRIPTIONS.conversation,
        },
        body,
        children: [
          {
            path: "/doc/panes/right",
            description:
              "Live list of all right-pane plugins including installed third-party tools.",
          },
          {
            path: "/doc/panes/left",
            description:
              "Live list of all left-pane plugins including installed third-party views.",
          },
        ],
      }),
    );
  };

  app.get("/doc/conversation", handleConversationIndex);
  app.get("/doc/conversation/", handleConversationIndex);
  app.get("/doc/conversation/api", handleConversationApi);
  app.get("/doc/conversation/api/", handleConversationApi);
  app.get("/doc/conversation/tools", handleConversationTools);
  app.get("/doc/conversation/tools/", handleConversationTools);

  /* ------------------------------------------------------------------ */
  /* GET /doc/extending and sub-pages                                   */
  /* ------------------------------------------------------------------ */
  const handleExtendingIndex = (c: Context) => {
    const origin = resolveDocOrigin(c);
    const query = codexHomeQueryOf(c);
    const body = [
      "Codex Deck can be customized without modifying its installed source files via plugins (`codex-deck/plugin-sdk`), fine-grained UI hooks, component replacements, and declarative `plugins.patch.jsonc` files.",
      "## Layers of customization (prefer surgical before coarse)",
      [
        "1. **Declarative patches** (`plugins.patch.jsonc`) — hide, rename, reorder UI pieces, disable/replace plugins, or merge plugin config.",
        "2. **Fine-grained slots, keyed renderers & structured menus** — inject buttons/badges/banners, customize specific messages/tools/code fences, or add native menu items.",
        "3. **Panes, views, settings pages & file viewers** — add full tools to the left/right pane, dialogs, Settings, or Files preview.",
        "4. **Component/layout/transport/app replacement** — wrap (`renderNext`) or replace coarse shell parts when full redesign is needed.",
      ].join("\n"),
    ].join("\n\n");

    return markdownResponse(
      c,
      renderDocPage({
        title: "Extending Codex Deck",
        origin,
        query,
        parent: { path: "/doc", description: PARENT_DESCRIPTIONS.root },
        body,
        children: [
          {
            path: "/doc/extending/slots",
            description:
              "All 16 UI slots (`ctx.slots.register`) and their props.",
          },
          {
            path: "/doc/extending/renderers",
            description:
              "All 4 keyed renderer kinds (`ctx.renderers.register`), matching rules, and `renderDefault`.",
          },
          {
            path: "/doc/extending/menus",
            description:
              "All 3 structured menu targets (`ctx.menus.register`) and context fields.",
          },
          {
            path: "/doc/extending/patches",
            description:
              "`plugins.patch.jsonc` format, UI address syntax, and HTTP/CLI editing.",
          },
          {
            path: "/doc/extending/cli",
            description: "`codex-deck plugin` CLI subcommands reference.",
          },
        ],
      }),
    );
  };

  const handleExtendingSub = (
    c: Context,
    topic: "slots" | "renderers" | "menus" | "patches" | "cli",
  ) => {
    const origin = resolveDocOrigin(c);
    const query = codexHomeQueryOf(c);
    const pages: Record<typeof topic, { title: string; body: string }> = {
      slots: {
        title: "UI Slots (ctx.slots.register)",
        body: [
          "Register additive pieces with `ctx.slots.register(slotName, { id, component, order?, title?, isolation? })`. Patch address: `slot.<slotName>:<pluginId>/<id>`.",
          "| Slot | Location | Extra Props |",
          "| --- | --- | --- |",
          "| `app.sidebar` | Left sidebar below primary navigation | `{}` |",
          "| `session-list.status` | Status indicator left of each session row | `SessionListStatusProps` |",
          "| `session-list.row-badges` | Inline badges on each session row | `SessionRowBadgeProps` (`sessionId`, `pinned`, `selected`, `density`, `state`, ...) |",
          "| `session-list.search-result` | Extra search results in session list | `SessionListSearchResultProps` |",
          "| `conversation.header.leading` | Conversation header beside title/project chip | `ConversationHeaderSlotProps` (`session`, `crowded`) |",
          "| `conversation.header.actions` | Conversation header action buttons | `ConversationHeaderSlotProps` (`session`, `crowded`) |",
          "| `session.toolbar` | Top of active conversation canvas | `{}` |",
          "| `session.turn-end` | Below the last turn | `{}` |",
          "| `session.footer` | Bottom of active conversation canvas | `{}` |",
          "| `message.actions` | Hover action bar on user/assistant messages | `MessageSlotProps` (`sessionId`, `message`, `messageKey`, `isLast`) |",
          "| `message.footer` | Beneath user/assistant message bubbles | `MessageSlotProps` |",
          "| `composer.dock` | Banner/dock directly above composer textarea | `ComposerSlotProps` (`sessionId`, `draft`, `setDraft`, `insertText`, `isGenerating`, `disabled`) |",
          "| `composer.actions` | Action strip beside attach/voice/translate buttons | `ComposerSlotProps` |",
          "| `composer.toolbar.left` | Left side of composer toolbar (Codex, Agent, Chat) | `ComposerToolbarSlotProps` (`sessionId`, `disabled`, `compact`) |",
          "| `composer.toolbar.right` | Right side of composer toolbar before context meter | `ComposerToolbarSlotProps` |",
          "| `memory.settings` | Inside the Memory dialog | `{}` |",
        ].join("\n"),
      },
      renderers: {
        title: "Keyed Content Renderers (ctx.renderers.register)",
        body: [
          "Intercept specific items without replacing the whole conversation view: `ctx.renderers.register(kind, { id, match, priority?, component, isolation? })`. Patch address: `renderer.<kind>:<pluginId>/<id>`.",
          "## Supported kinds",
          [
            '- `"message"` — matches `message.type` (`"user"`, `"assistant"`, `"system_error"`, `"*"`, ...). Props: `MessageRendererProps`.',
            '- `"tool-use"` — matches normalized lowercase tool name (`"bash"`, `"apply_patch"`, `"mcp__*"`, `"*"`). Props: `ToolUseRendererProps`.',
            '- `"tool-result"` — matches normalized lowercase tool name (`"bash"`, `"read"`, `"mcp__*"`, `"*"`). Props: `ToolResultRendererProps`.',
            '- `"markdown-fence"` — matches lowercase fenced code block language (`"mermaid"`, `"json"`, `"csv"`, `"*"`). Props: `MarkdownFenceRendererProps` (`language`, `code`, `className`).',
          ].join("\n"),
          "## Matching, chaining, and safety",
          [
            '- `match` accepts a string or string array (case-insensitive): exact match outranks prefix wildcard (`"mcp__*"`, longest prefix wins), which outranks `"*"`. Within a tier, higher `priority` wins (packages beat built-ins on ties).',
            "- Call `props.renderDefault(el, overrides?)` to render the next matching renderer or shipped default inside a container.",
            "- When a renderer throws, Codex Deck shows a toast and falls back automatically; when no renderer matches, Codex Deck runs a zero-overhead fast path.",
          ].join("\n"),
        ].join("\n\n"),
      },
      menus: {
        title: "Structured Menus (ctx.menus.register)",
        body: [
          "Add native keyboard-accessible, light/dark-themed action items with `ctx.menus.register(target, { id, label, detail?, icon?, order?, danger?, checked?, when?, run })`. Patch address: `menu.<target>:<pluginId>/<id>`.",
          "## Targets",
          [
            '- `"session-row"` — session `…` / context menu. Context: `SessionRowMenuContext` (`origin`, `sessionId`, `title`, `cwd`, `pinned`, `selected`, `state`).',
            '- `"project-group"` — project group header `…` menu. Context: `ProjectGroupMenuContext` (`origin`, `project`, `label`, `count`, `collapsed`).',
            '- `"conversation-header"` — conversation header overflow `…` menu (shown automatically on wide headers whenever a plugin contributes items). Context: `ConversationHeaderMenuContext` (`session`, `railCollapsedByDefault`, `resolvedTheme`).',
          ].join("\n"),
          "Throwing `when` or `run` callbacks are caught and reported as error toasts without breaking the menu.",
        ].join("\n\n"),
      },
      patches: {
        title: "Patch Files (plugins.patch.jsonc)",
        body: [
          "Declaratively enable/disable plugins, pick replacements, merge plugin config, and hide/rename/reorder UI pieces without editing Codex Deck code.",
          "## Files & scopes",
          [
            "- **Global**: `<main home>/codex-deck/global/plugins.patch.jsonc` (applies to every home).",
            "- **Home**: `<home>/codex-deck/plugins.patch.jsonc` (overrides global for that home).",
          ].join("\n"),
          "## UI address syntax (`<kind>:<pluginId>/<id>`)",
          [
            "- `pane.left`, `pane.right` — e.g. `pane.right:codex-deck.files/files`",
            "- `slot.<slotName>` — e.g. `slot.composer.dock:my-plugin/dock`",
            "- `renderer.<kind>` — e.g. `renderer.markdown-fence:my-plugin/mermaid`",
            "- `menu.<target>` — e.g. `menu.session-row:my-plugin/tag`",
            "- `component.<name>` — e.g. `component.conversation.header:my-plugin/component`",
            "- `view`, `settings`, `command`, `file-viewer`, `layout.left`, `layout.right`, `toggle`, `tip`, `transport`, `app`",
          ].join("\n"),
          "## Reading & writing live",
          [
            `- HTTP: \`GET ${buildDocUrl(origin, "/api/plugins/patches", query)}\` and \`PUT ${buildDocUrl(origin, "/api/plugins/patches", query)}\` with \`{"scope":"home"|"global","rev":"...","text":"..."}\`.`,
            "- CLI: `codex-deck plugin patch path|show|set|clear`.",
            "- Recovery: open `?safeMode=1` in the browser to load only shipped built-ins.",
          ].join("\n"),
        ].join("\n\n"),
      },
      cli: {
        title: "Plugin CLI (codex-deck plugin)",
        body: [
          "Manage plugins safely from the command line (uses the same locks and atomic writes as the running daemon):",
          [
            "- `codex-deck plugin list [--json]` — list installed & built-in plugins and states.",
            "- `codex-deck plugin init <id> [--kind both|client|server] [--replaces <builtin>]` — scaffold a plugin package.",
            "- `codex-deck plugin add <spec> [--link] [--global] [--replace <target>] [--from npm|git|path]` — install from npm, `.tgz`, Git, or local folder.",
            "- `codex-deck plugin remove <id>` — uninstall a package.",
            "- `codex-deck plugin enable <id> [--global]` / `disable <id> [--global]` — toggle plugin enablement (add `--global` for global plugins across all homes).",
            "- `codex-deck plugin replace <targetId> <withId>` / `restore <targetId>` — swap a built-in for a package and back.",
            "- `codex-deck plugin patch path|show|set|clear [--global]` — manage `plugins.patch.jsonc`.",
            "- `codex-deck plugin sdk-path [--json]` — print installed SDK, docs, and examples paths.",
          ].join("\n"),
        ].join("\n\n"),
      },
    };
    const spec = pages[topic];
    return markdownResponse(
      c,
      renderDocPage({
        title: spec.title,
        origin,
        query,
        parent: {
          path: "/doc/extending",
          description: PARENT_DESCRIPTIONS.extending,
        },
        body: spec.body,
      }),
    );
  };

  app.get("/doc/extending", handleExtendingIndex);
  app.get("/doc/extending/", handleExtendingIndex);
  for (const topic of [
    "slots",
    "renderers",
    "menus",
    "patches",
    "cli",
  ] as const) {
    app.get(`/doc/extending/${topic}`, (c) => handleExtendingSub(c, topic));
    app.get(`/doc/extending/${topic}/`, (c) => handleExtendingSub(c, topic));
  }

  /* ------------------------------------------------------------------ */
  /* GET /doc/api — HTTP API quick reference                            */
  /* ------------------------------------------------------------------ */
  const handleApiIndex = (c: Context) => {
    const origin = resolveDocOrigin(c);
    const query = codexHomeQueryOf(c);
    const body = [
      `Base URL for this instance: \`${origin}\`${query ? ` (scoped with \`${query}\`)` : ""}.`,
      "## Documentation",
      `- \`GET ${buildDocUrl(origin, "/doc", query)}\` and \`GET ${buildDocUrl(origin, "/doc/...", query)}\` — live Markdown docs with Parent/Sub-page links.`,
      "## Plugins",
      [
        `- \`GET ${buildDocUrl(origin, "/api/plugins", query)}\` — full live snapshot (plugins, states, composition, pins).`,
        `- \`POST ${buildDocUrl(origin, "/api/plugins/services/<service>/<method>", query)}\` — invoke an exposed plugin RPC service method with JSON body \`{"params": ...}\` (\`200 {"done":true,"result":...}\` or \`202 {"done":false,"jobId":"..."}\`).`,
        `- \`GET\` / \`DELETE ${buildDocUrl(origin, "/api/plugins/jobs/<jobId>", query)}\` — poll or cancel an async plugin service call.`,
        `- \`GET\` / \`PUT ${buildDocUrl(origin, "/api/plugins/<id>/config", query)}\` — read/write plugin config JSON.`,
        `- \`GET\` / \`PUT ${buildDocUrl(origin, "/api/plugins/<id>/secrets", query)}\` — list secret names / set secret values.`,
        `- \`GET ${buildDocUrl(origin, "/api/plugins/<id>/source", query)}\` — list/read installed package source files (\`?path=...\`).`,
        `- \`GET ${buildDocUrl(origin, "/api/plugins/<id>/logs", query)}\` — read plugin logs.`,
        `- \`POST ${buildDocUrl(origin, "/api/plugins/<id>/enabled", query)}\` — enable or disable plugin (supports \`"scope":"global"\` for global plugins).`,
        `- \`POST ${buildDocUrl(origin, "/api/plugins/<id>/replacement", query)}\` — pick or clear a built-in replacement.`,
        `- \`GET\` / \`PUT ${buildDocUrl(origin, "/api/plugins/patches", query)}\` — read/write \`plugins.patch.jsonc\`.`,
      ].join("\n"),
      "## Homes & Config",
      [
        `- \`GET ${buildDocUrl(origin, "/api/codex-homes", query)}\` — list Codex homes, agent homes, and chat providers.`,
        `- \`GET\` / \`POST ${buildDocUrl(origin, "/api/codex-deck/config", query)}\` — read/write main \`config.toml\`.`,
        `- \`GET\` / \`POST ${buildDocUrl(origin, "/api/codex-deck/config/homes/<homeId>", query)}\` — per-home \`config.toml\`.`,
        `- \`GET ${buildDocUrl(origin, "/api/system/context", query)}\` — host OS, shell, and local origin.`,
      ].join("\n"),
      "## Unified Session Control API (`/api/v1/*`)",
      [
        "All session operations (Codex homes, ACP Agent homes `agent:<id>`, and Chat provider homes `llm:<id>`) go through Codex Deck server so every session process is owned by Codex Deck. Pass `?homeId=<id>` (or `homeId` in the JSON body) to target any home:",
        `- \`GET ${buildDocUrl(origin, "/api/v1/homes", query)}\` — list all Codex, Agent, and Chat homes.`,
        `- \`GET\` / \`POST ${buildDocUrl(origin, "/api/v1/sessions", query)}\` — list or create a session.`,
        `- \`GET\` / \`PATCH\` / \`DELETE ${buildDocUrl(origin, "/api/v1/sessions/<id>", query)}\` — read state, rename/configure, or delete/close a session.`,
        `- \`POST ${buildDocUrl(origin, "/api/v1/sessions/<id>/messages", query)}\` — send text, images, and audio/voice with \`mode\`: \`default\` (steer if running), \`steer\`, \`queue\`, \`stop_and_send\`, or \`start\`, plus optional \`wait: true\` and \`parseSlashCommand: true\`.`,
        `- \`POST ${buildDocUrl(origin, "/api/v1/sessions/<id>/questions/<requestId>/respond", query)}\` / \`/approvals/<requestId>/respond\` / \`/interactions/<requestId>/respond\` — submit answers to questions, approvals, elicitations, or agent permissions.`,
        `- \`GET\` / \`POST ${buildDocUrl(origin, "/api/v1/sessions/<id>/commands", query)}\` — list or execute slash commands (\`/compact\`, \`/rename\`, \`/fork\`, \`/side\`, \`/archive\`, \`/review\`, \`/goal\`, \`/plan\`, \`/cd\`, \`/permissions\`, agent commands, etc.).`,
        `- Full reference: ${buildDocUrl(origin, "/doc/api/sessions", query)}`,
      ].join("\n"),
      "## Sessions, Conversations, Workspaces & Tools",
      [
        `- \`GET ${buildDocUrl(origin, "/api/sessions", query)}\`, \`GET ${buildDocUrl(origin, "/api/projects", query)}\``,
        `- \`GET ${buildDocUrl(origin, "/api/conversation/<sessionId>/messages", query)}\`, \`GET ${buildDocUrl(origin, "/api/codex/threads/<sessionId>/state", query)}\``,
        `- \`GET ${buildDocUrl(origin, "/api/sessions/<sessionId>/file-tree", query)}\`, \`GET ${buildDocUrl(origin, "/api/sessions/<sessionId>/diff", query)}\``,
        `- \`GET ${buildDocUrl(origin, "/api/plugins/codex-deck.terminal/routes/terminals", query)}\`, \`GET ${buildDocUrl(origin, "/api/plugins/codex-deck.workflow/routes/workflows", query)}\``,
      ].join("\n"),
    ].join("\n\n");

    return markdownResponse(
      c,
      renderDocPage({
        title: "HTTP API Quick Reference",
        origin,
        query,
        parent: { path: "/doc", description: PARENT_DESCRIPTIONS.root },
        body,
        children: [
          {
            path: "/doc/api/sessions",
            description:
              "Complete `/api/v1/sessions` reference covering lifecycle, multimodal send modes, queue, questions/approvals, slash commands, voice, and multi-home routing.",
          },
        ],
      }),
    );
  };

  const handleSessionApiDoc = (c: Context) => {
    const origin = resolveDocOrigin(c);
    const query = codexHomeQueryOf(c);
    const body = [
      "The unified `/api/v1/*` Session API exposes every session capability available in the Codex Deck web UI. Every call executes on the owning Codex Deck server process (secondary Codex homes are automatically forwarded to their own runtime via `homeId` / `codexHome`), so session processes are always owned by Codex Deck — never orphaned as child processes of another session.",
      "## Addressing Homes & Sessions",
      [
        "- Discover homes with `GET /api/v1/homes` (`kind`: `codex`, `agent`, `llm`).",
        '- Select a home via `?homeId=<id>` (or `?codexHome=<id>`) or JSON body `"homeId": "<id>"`.',
        "- URL-encode agent session keys containing `/` (e.g. `agy%2Fsess-1`), or pass bare `sess-1` alongside `?homeId=agent:agy`.",
      ].join("\n"),
      "## Lifecycle & Control",
      [
        "- `GET /api/v1/sessions` (`?homeId=&cwd=&query=&limit=&cursor=`) — list sessions.",
        "- `POST /api/v1/sessions` — create session (`homeId`, `cwd`, `model`, `effort`, `mode`, `permission`: `read-only` | `workspace-write` | `danger-full-access`, `approvalPolicy`, `permissionProfile`, `autoApprove`, `configOptions`, `checkout`, `baseInstructions`, `developerInstructions`, `name`).",
        "- `GET /api/v1/sessions/:id` — full normalized status, active turn, pending interactions, queue, composer capabilities, latest assistant text, tokens.",
        "- `PATCH /api/v1/sessions/:id` — rename or update session config/permissions.",
        "- `DELETE /api/v1/sessions/:id` — delete Codex/Chat session or close Agent session.",
        "- `POST /api/v1/sessions/:id/open` (alias `/start`) & `POST /api/v1/sessions/:id/stop` (alias `/close`) — hold/open or unload/stop the session process in Codex Deck.",
        "- `POST /api/v1/sessions/:id/interrupt` — interrupt the active running turn.",
        "- `POST` / `GET /api/v1/sessions/:id/wait` (`timeoutMs`, `turnId`, `stopOnInteraction`) — long-poll until the active turn settles.",
        "- `GET /api/v1/sessions/:id/events` — SSE stream of live session events.",
      ].join("\n"),
      "## Messages, Input Modes, Images & Voice/Audio",
      [
        "- `GET /api/v1/sessions/:id/messages` (`?limit=&before=`) — read messages.",
        "- `POST /api/v1/sessions/:id/messages` — send a message:",
        '  - **Multimodal input**: `text`, structured `input: [{ type: "text" | "image" | "audio", ... }]`, plus `images: [...]` and `audio: [...]` (alias `voice: [...]`). Media items accept `data:<mime>;base64,...`, `https://...`, `{ data, mimeType }`, or `{ path: "/abs/path" }`.',
        "  - **Delivery modes (`mode`)**:",
        "    - `default` (input-box Enter): starts when idle, steers when running (auto-queues on non-steerable review/compact turns).",
        "    - `steer`: steer into the active turn (`expectedTurnId` optional).",
        "    - `queue` (input-box Tab): enqueue behind the active turn.",
        "    - `stop_and_send` (aliases `stop-and-send`, `interrupt_and_send`): interrupt active turn, wait for settle, then start a new turn.",
        "    - `start`: strict idle-only start (`409` if busy).",
        "  - **Options**: `model`, `effort`, `serviceTier`, `collaborationMode`, `permission`, `approvalPolicy`, `outputSchema`, `ideContext`, `allowCompactFirst`, `runFirstMessageHooks`, `parseSlashCommand`, `wait`, `timeoutMs`, `stopOnInteraction`.",
        "- `PATCH /api/v1/sessions/:id/messages/:editId` — edit a conversation message.",
      ].join("\n"),
      "## Queue, Interactions & Slash Commands",
      [
        "- Queue: `GET` / `POST /queue`, `PATCH` / `DELETE /queue/:itemId`, `POST /queue/reorder`, `POST /queue/:itemId/move`, `POST /queue/:itemId/start`.",
        "- Pending interactions: `GET /api/v1/sessions/pending-interactions`, `GET /api/v1/sessions/:id/interactions`.",
        '- Respond: `POST /questions/:requestId/respond` (`{ answers: { [id]: "value" | ["a"] | { answers: ["a"] } } }`), `POST /approvals/:requestId/respond`, `POST /elicitations/:requestId/respond`, `POST /interactions/:requestId/respond`, `POST /auto-review/:reviewId/approve`.',
        '- Slash commands: `GET /api/v1/sessions/:id/commands`, `POST /api/v1/sessions/:id/commands` (`{ command: "/compact" }` or `{ input: "/rename New name" }`).',
      ].join("\n"),
      "## Branching, Config, Voice & Workspace",
      [
        "- `GET` / `PATCH /config`, `GET` / `POST /permissions`",
        "- `POST /fork`, `POST /revert`, `GET` / `POST /side`, `POST /compact`, `POST /archive`, `POST /review`, `POST /implement-plan`, `POST /working-directory`, `POST /fix-dangling` (manual-only)",
        "- `GET` / `POST` / `DELETE /goal`, `/attachments`, `/worktrees`",
        "- `GET /voice`, `POST /voice/start`, `POST /voice/heartbeat`, `POST /voice/stop`, `POST /voice/settings`",
        "- `GET /subagents`, `POST /subagents/action`, `GET /context`, `GET /diff`, `GET /files`, `GET /terminals`, `POST /terminals/clean`, `GET /skills`, `POST /skills/config`, `GET /hooks`",
      ].join("\n"),
    ].join("\n\n");

    return markdownResponse(
      c,
      renderDocPage({
        title: "Unified Session Control API (/api/v1/sessions)",
        origin,
        query,
        parent: {
          path: "/doc/api",
          description:
            "HTTP API quick reference for sessions, conversations, plugins, config, homes, terminals, workflows, files, and git.",
        },
        body,
      }),
    );
  };

  app.get("/doc/api", handleApiIndex);
  app.get("/doc/api/", handleApiIndex);
  app.get("/doc/api/sessions", handleSessionApiDoc);
  app.get("/doc/api/sessions/", handleSessionApiDoc);

  /* ------------------------------------------------------------------ */
  /* GET /doc/guides and /doc/guides/:slug                              */
  /* ------------------------------------------------------------------ */
  const handleGuidesIndex = (c: Context) => {
    const origin = resolveDocOrigin(c);
    const query = codexHomeQueryOf(c);
    const guides = existingGuides();

    return markdownResponse(
      c,
      renderDocPage({
        title: "Shipped Guides",
        origin,
        query,
        parent: { path: "/doc", description: PARENT_DESCRIPTIONS.root },
        body:
          guides.length > 0
            ? "Full long-form Markdown guides shipped with this Codex Deck installation."
            : "No shipped `docs/*.md` files were found in this installation.",
        children: guides.map((guide) => ({
          path: `/doc/guides/${guide.slug}`,
          description: `${guide.title} (\`${guide.file}\`) — ${guide.description}`,
        })),
      }),
    );
  };

  const handleGuideDetail = async (c: Context) => {
    const origin = resolveDocOrigin(c);
    const query = codexHomeQueryOf(c);
    const slug = decodeURIComponent(c.req.param("slug") ?? "").toLowerCase();
    const guide = existingGuides().find((item) => item.slug === slug);
    if (!guide) {
      return renderNotFound(
        c,
        origin,
        query,
        `/doc/guides/${slug}`,
        { path: "/doc/guides", description: PARENT_DESCRIPTIONS.guides },
        `Unknown guide \`${slug}\`.`,
      );
    }
    const content = await readFile(
      join(packageRoot, "docs", guide.file),
      "utf-8",
    );
    const parentLine = `Parent: ${buildDocUrl(origin, "/doc/guides", query)} — ${PARENT_DESCRIPTIONS.guides}`;
    return markdownResponse(c, `${parentLine}\n\n${content}`);
  };

  app.get("/doc/guides", handleGuidesIndex);
  app.get("/doc/guides/", handleGuidesIndex);
  app.get("/doc/guides/:slug", handleGuideDetail);
  app.get("/doc/guides/:slug/", handleGuideDetail);

  /* ------------------------------------------------------------------ */
  /* Catch-all 404 under /doc/* (never fall through to SPA index.html)  */
  /* ------------------------------------------------------------------ */
  app.get("/doc/*", (c) => {
    const origin = resolveDocOrigin(c);
    const query = codexHomeQueryOf(c);
    const path = c.req.path;
    const section = Object.entries(PARENT_DESCRIPTIONS).find(
      ([key]) => key !== "root" && path.startsWith(`/doc/${key}/`),
    );
    const nearestParent: DocParentLink = section
      ? { path: "/doc/" + section[0], description: section[1] }
      : { path: "/doc", description: PARENT_DESCRIPTIONS.root };
    return renderNotFound(c, origin, query, path, nearestParent);
  });
}
