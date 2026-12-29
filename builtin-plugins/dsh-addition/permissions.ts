/**
 * Session permissions for DeepSeek harness (`dsh`) agent homes.
 *
 * `dsh --profile acp` does not advertise ACP modes or a `permissions` config
 * option, even though `dsh` pins each session's effective preset, sandbox
 * mode, and approval policy into its session log before `session/new` returns
 * (`@deepseek-ai/dsh-permission-presets`, `pinInitialPermission`) and
 * checkpoints them into `session_projcache`.
 *
 * When a session runs with `approval: "never"` (such as `danger-full-access`,
 * which runs unconfined with no approval prompts), Codex Deck's generic
 * fallback would otherwise display "Ask for approval". Reading the session's
 * actual permission state lets Codex Deck show the truthful permission label
 * (e.g. "Full Access") and keep `autoApprove` aligned, while sessions that
 * still use `approval: "ask"` continue to use Codex Deck's interactive
 * "Ask for approval" / "Full Access" toggle.
 */
import { readFile, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type {
  AgentSessionRequest,
  AgentSessionSupplement,
} from "../agents/extensions";
import { findSessionFileAsync, openDshLogStream } from "./history";
import { sessionCacheFolder } from "./sessions";

export type DshSandboxMode =
  | "read-only"
  | "workspace-write"
  | "danger-full-access";
export type DshApprovalPolicy = "ask" | "never";

export interface DshSessionPermission {
  preset: string | null;
  sandbox: DshSandboxMode | null;
  approval: DshApprovalPolicy | null;
}

/** Display-only config option ID for DeepSeek harness session permissions. */
export const DSH_PERMISSION_OPTION_ID = "dsh:permission";

const CACHE_VERSIONS = new Set([3, 4, 5, 6, 7]);
const SAFE_KEY = /^[A-Za-z0-9_-]+$/;
const PERM_TYPE_PREFIX =
  /^\{"type":"(permission\/preset|sandbox\/mode|approval\/policy)"/;

const BUILTIN_PRESETS: Record<
  string,
  { sandbox: DshSandboxMode; approval: DshApprovalPolicy }
> = {
  "read-only": { sandbox: "read-only", approval: "ask" },
  "workspace-write": { sandbox: "workspace-write", approval: "ask" },
  "danger-full-access": { sandbox: "danger-full-access", approval: "never" },
  auto: { sandbox: "danger-full-access", approval: "ask" },
};

function asSandboxMode(value: unknown): DshSandboxMode | null {
  return value === "read-only" ||
    value === "workspace-write" ||
    value === "danger-full-access"
    ? value
    : null;
}

function asApprovalPolicy(value: unknown): DshApprovalPolicy | null {
  return value === "ask" || value === "never" ? value : null;
}

function asPresetName(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function rowValue(rows: Record<string, unknown>, key: string): unknown {
  const row = rows[key];
  return row && typeof row === "object" && "val" in row
    ? (row as { val: unknown }).val
    : undefined;
}

/** Resolve missing sandbox/approval knobs from known built-in preset names. */
export function resolveDshPermission(
  raw: DshSessionPermission | null | undefined,
): {
  preset: string | null;
  sandbox: DshSandboxMode | null;
  approval: DshApprovalPolicy | null;
} | null {
  if (!raw) return null;
  const fallback = raw.preset ? BUILTIN_PRESETS[raw.preset] : undefined;
  const sandbox = raw.sandbox ?? fallback?.sandbox ?? null;
  const approval = raw.approval ?? fallback?.approval ?? null;
  if (!sandbox && !approval) return null;
  return { preset: raw.preset, sandbox, approval };
}

/**
 * Turn a resolved DeepSeek harness permission state into the Codex Deck
 * session supplement, or null when the session asks for approval (leaving
 * Codex Deck's interactive "Ask for approval" / "Full Access" toggle in place).
 */
export function dshPermissionSupplement(
  raw: DshSessionPermission | null | undefined,
): AgentSessionSupplement | null {
  const resolved = resolveDshPermission(raw);
  if (!resolved || resolved.approval !== "never") return null;
  if (resolved.sandbox === "danger-full-access") {
    return {
      autoApprove: true,
      configOptions: [
        {
          id: DSH_PERMISSION_OPTION_ID,
          name: "Permissions",
          category: "permissions",
          type: "select",
          currentValue: "danger-full-access",
          options: [
            {
              value: "danger-full-access",
              name: "Full Access",
              description:
                "DeepSeek harness runs this session with danger-full-access (no sandbox, no approval prompts).",
            },
          ],
        },
      ],
    };
  }
  if (resolved.sandbox === "workspace-write") {
    return {
      autoApprove: false,
      configOptions: [
        {
          id: DSH_PERMISSION_OPTION_ID,
          name: "Permissions",
          category: "permissions",
          type: "select",
          currentValue: "workspace-write",
          options: [
            {
              value: "workspace-write",
              name: "Workspace Write",
              description:
                "DeepSeek harness restricts writes to the workspace and disables approval prompts.",
            },
          ],
        },
      ],
    };
  }
  if (resolved.sandbox === "read-only") {
    return {
      autoApprove: false,
      configOptions: [
        {
          id: DSH_PERMISSION_OPTION_ID,
          name: "Permissions",
          category: "permissions",
          type: "select",
          currentValue: "read-only",
          options: [
            {
              value: "read-only",
              name: "Read Only",
              description:
                "DeepSeek harness runs this session read-only and disables approval prompts.",
            },
          ],
        },
      ],
    };
  }
  return null;
}

/**
 * Extract permission rows from a `session_projcache` JSON document; null when
 * the document is invalid, belongs to another folder, or carries no permission
 * state.
 */
export function parseCachePermission(
  text: string,
  allowedCwds: ReadonlySet<string>,
): DshSessionPermission | null {
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    return null;
  }
  if (!document || typeof document !== "object") return null;
  const { version, record } = document as { version?: unknown; record?: any };
  if (typeof version !== "number" || !CACHE_VERSIONS.has(version)) return null;
  if (!record || typeof record !== "object") return null;
  const recordCwd =
    typeof record.identity?.cwd === "string" ? record.identity.cwd : null;
  if (allowedCwds.size > 0 && (!recordCwd || !allowedCwds.has(recordCwd)))
    return null;
  const rows =
    record.rows && typeof record.rows === "object" ? record.rows : {};
  const perms = rowValue(rows, "permissions") as
    | { preset?: unknown; sandbox?: unknown; approval?: unknown }
    | null
    | undefined;
  const sandboxRow = rowValue(rows, "sandboxMode");
  const approvalRow = rowValue(rows, "approvalState") as
    | { policy?: unknown }
    | null
    | undefined;
  const preset = asPresetName(perms?.preset);
  const sandbox = asSandboxMode(sandboxRow) ?? asSandboxMode(perms?.sandbox);
  const approval =
    asApprovalPolicy(approvalRow?.policy) ?? asApprovalPolicy(perms?.approval);
  if (!preset && !sandbox && !approval) return null;
  return { preset, sandbox, approval };
}

/** Stream a `session.v4.jsonl(.zstd)` log for its latest permission events. */
export async function readLogPermission(
  logPath: string,
  signal: AbortSignal,
): Promise<DshSessionPermission | null> {
  const stream = openDshLogStream(logPath, signal);
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  let first = true;
  let preset: string | null = null;
  let sandbox: DshSandboxMode | null = null;
  let approval: DshApprovalPolicy | null = null;
  try {
    for await (const line of lines) {
      if (first) {
        first = false;
        let header: { type?: unknown } | null = null;
        try {
          header = JSON.parse(line) as { type?: unknown };
        } catch {
          return null;
        }
        if (header?.type !== "session") return null;
        continue;
      }
      if (!PERM_TYPE_PREFIX.test(line)) continue;
      let event: { type?: unknown; data?: Record<string, unknown> };
      try {
        event = JSON.parse(line) as {
          type?: unknown;
          data?: Record<string, unknown>;
        };
      } catch {
        continue;
      }
      if (!event.data || typeof event.data !== "object") continue;
      if (event.type === "permission/preset") {
        const next = asPresetName(event.data.preset);
        if (next) preset = next;
      } else if (event.type === "sandbox/mode") {
        const next = asSandboxMode(event.data.mode);
        if (next) sandbox = next;
      } else if (event.type === "approval/policy") {
        const next = asApprovalPolicy(event.data.policy);
        if (next) approval = next;
      }
    }
  } catch {
    signal.throwIfAborted();
    // Ignore torn trailing frames; keep any permission events already read.
  } finally {
    lines.close();
    stream.destroy();
  }
  signal.throwIfAborted();
  if (!preset && !sandbox && !approval) return null;
  return { preset, sandbox, approval };
}

/** Strip YAML `#` comments outside quotes and trim surrounding quotes. */
function stripYamlScalar(raw: string): string {
  let inSingle = false;
  let inDouble = false;
  let end = raw.length;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle && raw[i - 1] !== "\\")
      inDouble = !inDouble;
    else if (
      ch === "#" &&
      !inSingle &&
      !inDouble &&
      (i === 0 || /\s/.test(raw[i - 1]!))
    ) {
      end = i;
      break;
    }
  }
  const trimmed = raw.slice(0, end).trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  )
    return trimmed.slice(1, -1).trim();
  return trimmed;
}

/**
 * Fallback parser for `<DSH_HOME>/profiles/acp/cordis.patch.yml` when a
 * session has no v4 log or cache permission rows yet. Reads `- id: permission`
 * (`defaultPreset` and optional `presets.<name>`), `- id: sandbox-policy`
 * (`mode`), and `- id: approval` (`policy`).
 */
export function parseAcpProfilePermission(
  yamlText: string,
): DshSessionPermission | null {
  let currentId: string | null = null;
  let itemIndent = -1;
  let inConfig = false;
  let configIndent = -1;
  let inPresets = false;
  let presetsIndent = -1;
  let currentPresetName: string | null = null;
  let currentPresetIndent = -1;

  let defaultPreset: string | null = null;
  let sandboxMode: DshSandboxMode | null = null;
  let approvalPolicy: DshApprovalPolicy | null = null;
  const presets: Record<
    string,
    { sandbox?: DshSandboxMode; approval?: DshApprovalPolicy }
  > = {};

  for (const rawLine of yamlText.split(/\r?\n/)) {
    if (!rawLine.trim() || rawLine.trimStart().startsWith("#")) continue;
    const indent = rawLine.length - rawLine.trimStart().length;
    const trimmed = rawLine.trimStart();

    // Top-level patch entry (`- id: ...` or `- insert:`)
    if (trimmed.startsWith("- ") && (itemIndent < 0 || indent <= itemIndent)) {
      itemIndent = indent;
      inConfig = false;
      configIndent = -1;
      inPresets = false;
      presetsIndent = -1;
      currentPresetName = null;
      currentPresetIndent = -1;
      const idMatch = /^-\s+id:\s*(.+)$/.exec(trimmed);
      currentId = idMatch ? stripYamlScalar(idMatch[1]!) : null;
      continue;
    }
    if (!currentId) continue;

    if (inPresets && indent <= presetsIndent) {
      inPresets = false;
      presetsIndent = -1;
      currentPresetName = null;
      currentPresetIndent = -1;
    } else if (currentPresetName && indent <= currentPresetIndent) {
      currentPresetName = null;
      currentPresetIndent = -1;
    }
    if (inConfig && indent <= configIndent) {
      inConfig = false;
      configIndent = -1;
    }

    const kv = /^([A-Za-z0-9_.-]+|"[^"]+"|'[^']+')\s*:\s*(.*)$/.exec(trimmed);
    if (!kv) continue;
    const key = stripYamlScalar(kv[1]!);
    const val = stripYamlScalar(kv[2]!);

    if (!inConfig) {
      if (key === "config" && !val) {
        inConfig = true;
        configIndent = indent;
      }
      continue;
    }

    if (currentId === "permission") {
      if (!inPresets) {
        if (key === "defaultPreset" && val && !val.startsWith("!!js")) {
          defaultPreset = val;
        } else if (key === "presets" && !val) {
          inPresets = true;
          presetsIndent = indent;
        }
      } else if (!currentPresetName) {
        if (!val) {
          currentPresetName = key;
          currentPresetIndent = indent;
          presets[currentPresetName] ??= {};
        }
      } else {
        const entry = (presets[currentPresetName] ??= {});
        if (key === "sandbox") {
          const mode = asSandboxMode(val);
          if (mode) entry.sandbox = mode;
        } else if (key === "approval") {
          const policy = asApprovalPolicy(val);
          if (policy) entry.approval = policy;
        }
      }
    } else if (currentId === "sandbox-policy") {
      if (key === "mode" && !val.startsWith("!!js")) {
        const mode = asSandboxMode(val);
        if (mode) sandboxMode = mode;
      }
    } else if (currentId === "approval") {
      if (key === "policy" && !val.startsWith("!!js")) {
        const policy = asApprovalPolicy(val);
        if (policy) approvalPolicy = policy;
      }
    }
  }

  if (defaultPreset) {
    const defined = presets[defaultPreset];
    const builtin = BUILTIN_PRESETS[defaultPreset];
    return {
      preset: defaultPreset,
      sandbox: defined?.sandbox ?? builtin?.sandbox ?? sandboxMode,
      approval: defined?.approval ?? builtin?.approval ?? approvalPolicy,
    };
  }
  if (sandboxMode || approvalPolicy) {
    return {
      preset: null,
      sandbox: sandboxMode,
      approval: approvalPolicy,
    };
  }
  return null;
}

/**
 * Describe a DeepSeek harness session's effective permissions for the Agents
 * built-in (`describeSession`). Prefers fresh `session_projcache`, then the
 * session log (`session.v4.jsonl(.zstd)`), and falls back to the ACP profile
 * patch (`profiles/acp/cordis.patch.yml`).
 */
export async function describeDshSession(
  request: AgentSessionRequest,
  options: { signal: AbortSignal },
): Promise<AgentSessionSupplement | null> {
  const home = request.homePath;
  if (!home) return null;

  const allowedCwds = new Set<string>();
  if (request.cwd) {
    allowedCwds.add(request.cwd);
    try {
      allowedCwds.add(await realpath(request.cwd));
    } catch {
      // Missing folder still matches its recorded cwd string.
    }
  }

  const { path: logPath } = await findSessionFileAsync(
    home,
    request.sessionId,
    request.cwd,
  );
  const cachePath = SAFE_KEY.test(request.sessionId)
    ? join(sessionCacheFolder(home), `${request.sessionId}.json`)
    : null;

  const [logStat, cacheStat] = await Promise.all([
    logPath ? stat(logPath).catch(() => null) : Promise.resolve(null),
    cachePath ? stat(cachePath).catch(() => null) : Promise.resolve(null),
  ]);

  if (
    cachePath &&
    cacheStat &&
    (!logStat || cacheStat.mtimeMs >= logStat.mtimeMs)
  ) {
    try {
      const fromCache = parseCachePermission(
        await readFile(cachePath, "utf8"),
        allowedCwds,
      );
      if (fromCache) return dshPermissionSupplement(fromCache);
    } catch {
      // Fall through to the session log.
    }
  }

  if (logPath) {
    const fromLog = await readLogPermission(logPath, options.signal);
    if (fromLog) return dshPermissionSupplement(fromLog);
  }

  try {
    const patchText = await readFile(
      join(home, "profiles", "acp", "cordis.patch.yml"),
      "utf8",
    );
    return dshPermissionSupplement(parseAcpProfilePermission(patchText));
  } catch {
    return null;
  }
}
