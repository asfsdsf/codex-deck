import { readFile, stat } from "node:fs/promises";
import { extname, isAbsolute } from "node:path";
import type {
  CodexApprovalPolicy,
  CodexApprovalsReviewer,
  CodexCollaborationModeInput,
  CodexPermissionSelection,
  CodexReasoningEffort,
  CodexServiceTier,
  CodexUserInputResponsePayload,
  ConversationMessage,
  SendCodexMessageInputItem,
} from "../storage";
import {
  isCodexReasoningEffort,
  isCodexServiceTier,
} from "../codex-app-server";
import type {
  AgentChoice,
  AgentSessionView,
  AgentsServerService,
} from "../../builtin-plugins/agents/types";
import {
  parseSessionKey,
  sessionKey,
} from "../../builtin-plugins/agents/types";
import { parseOptionalString } from "./utils";

export const SESSION_API_MAX_MEDIA_BYTES = 20 * 1024 * 1024;
export const SESSION_API_MAX_WAIT_MS = 300_000;
export const SESSION_API_DEFAULT_WAIT_MS = 60_000;

export type SessionPermissionLevel =
  | "read-only"
  | "workspace-write"
  | "danger-full-access";

export type SessionSendMode =
  | "default"
  | "steer"
  | "queue"
  | "stop_and_send"
  | "start";

export type SessionHomeKind = "codex" | "agent" | "llm";

export class SessionApiError extends Error {
  public readonly status: 400 | 403 | 404 | 409 | 501 | 503;
  public readonly code: string;

  public constructor(
    status: 400 | 403 | 404 | 409 | 501 | 503,
    code: string,
    message: string,
  ) {
    super(message);
    this.name = "SessionApiError";
    this.status = status;
    this.code = code;
  }
}

export function isAgentHomeId(homeId: string | null | undefined): boolean {
  return typeof homeId === "string" && homeId.startsWith("agent:");
}

export function isLlmHomeId(homeId: string | null | undefined): boolean {
  return typeof homeId === "string" && homeId.startsWith("llm:");
}

export function agentIdFromHomeId(homeId: string): string {
  return isAgentHomeId(homeId) ? homeId.slice("agent:".length) : homeId;
}

export function providerIdFromHomeId(homeId: string): string {
  return isLlmHomeId(homeId) ? homeId.slice("llm:".length) : homeId;
}

export interface ParsedLlmSessionRef {
  providerId: string;
  conversationId: string;
}

export function parseLlmSessionKey(id: string): ParsedLlmSessionRef | null {
  if (!id.startsWith("llm:")) return null;
  const slash = id.indexOf("/");
  if (slash <= "llm:".length || slash === id.length - 1) return null;
  const providerId = id.slice("llm:".length, slash).trim();
  const conversationId = id.slice(slash + 1).trim();
  if (!providerId || !conversationId || conversationId.includes("/")) {
    return null;
  }
  return { providerId, conversationId };
}

export function resolveAgentSessionKey(
  rawId: string,
  explicitHomeId: string | null,
): { agentId: string; sessionId: string; key: string } | null {
  const parsed = parseSessionKey(rawId);
  if (explicitHomeId && isAgentHomeId(explicitHomeId)) {
    const agentId = agentIdFromHomeId(explicitHomeId);
    if (parsed && parsed.agentId === agentId) {
      return {
        agentId,
        sessionId: parsed.sessionId,
        key: sessionKey(agentId, parsed.sessionId),
      };
    }
    return {
      agentId,
      sessionId: rawId,
      key: sessionKey(agentId, rawId),
    };
  }
  if (parsed) {
    return {
      agentId: parsed.agentId,
      sessionId: parsed.sessionId,
      key: sessionKey(parsed.agentId, parsed.sessionId),
    };
  }
  return null;
}

export function resolveLlmSessionRef(
  rawId: string,
  explicitHomeId: string | null,
): ParsedLlmSessionRef | null {
  const parsed = parseLlmSessionKey(rawId);
  if (explicitHomeId && isLlmHomeId(explicitHomeId)) {
    const providerId = providerIdFromHomeId(explicitHomeId);
    if (parsed && parsed.providerId === providerId) return parsed;
    return { providerId, conversationId: rawId };
  }
  return parsed;
}

export function parseSessionPermission(
  value: unknown,
): SessionPermissionLevel | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (
    value === "read-only" ||
    value === "workspace-write" ||
    value === "danger-full-access"
  ) {
    return value;
  }
  throw new SessionApiError(
    400,
    "invalid-input",
    "permission must be one of read-only, workspace-write, danger-full-access.",
  );
}

export function parseSessionApprovalPolicy(
  value: unknown,
): "untrusted" | "on-failure" | "on-request" | "never" | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (
    value === "untrusted" ||
    value === "on-failure" ||
    value === "on-request" ||
    value === "never"
  ) {
    return value;
  }
  throw new SessionApiError(
    400,
    "invalid-input",
    "approvalPolicy must be one of untrusted, on-failure, on-request, never.",
  );
}

export function parseSessionSendMode(value: unknown): SessionSendMode {
  if (value === undefined || value === null || value === "") return "default";
  if (typeof value !== "string") {
    throw new SessionApiError(400, "invalid-input", "mode must be a string.");
  }
  const normalized = value.trim().toLowerCase().replaceAll("-", "_");
  switch (normalized) {
    case "default":
    case "auto":
      return "default";
    case "steer":
      return "steer";
    case "queue":
    case "queued":
      return "queue";
    case "stop_and_send":
    case "interrupt_and_send":
      return "stop_and_send";
    case "start":
    case "idle":
      return "start";
    default:
      throw new SessionApiError(
        400,
        "invalid-input",
        "mode must be one of default, steer, queue, stop_and_send, start.",
      );
  }
}

export function parseEffortValue(
  value: unknown,
): CodexReasoningEffort | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (isCodexReasoningEffort(value)) return value;
  throw new SessionApiError(400, "invalid-input", "effort is invalid.");
}

export function parseServiceTierValue(
  value: unknown,
): CodexServiceTier | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (isCodexServiceTier(value)) return value;
  throw new SessionApiError(400, "invalid-input", "serviceTier is invalid.");
}

export function parseCollaborationModeValue(
  value: unknown,
): CodexCollaborationModeInput | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (typeof value === "string") {
    const mode = value.trim();
    return mode ? { mode } : null;
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new SessionApiError(
      400,
      "invalid-input",
      "collaborationMode must be a string, object, or null.",
    );
  }
  const record = value as Record<string, unknown>;
  const mode = typeof record.mode === "string" ? record.mode.trim() : "";
  if (!mode) {
    throw new SessionApiError(
      400,
      "invalid-input",
      "collaborationMode.mode is required.",
    );
  }
  const settingsValue = record.settings;
  if (settingsValue === undefined || settingsValue === null) {
    return { mode };
  }
  if (typeof settingsValue !== "object" || Array.isArray(settingsValue)) {
    throw new SessionApiError(
      400,
      "invalid-input",
      "collaborationMode.settings must be an object.",
    );
  }
  const settings = settingsValue as Record<string, unknown>;
  const model = parseOptionalString(settings.model);
  if (settings.model !== undefined && model === undefined) {
    throw new SessionApiError(
      400,
      "invalid-input",
      "collaborationMode.settings.model must be a string or null.",
    );
  }
  const rawEffort =
    "reasoningEffort" in settings
      ? settings.reasoningEffort
      : "reasoning_effort" in settings
        ? settings.reasoning_effort
        : undefined;
  const reasoningEffort = parseEffortValue(rawEffort);
  const developerInstructions = parseOptionalString(
    "developerInstructions" in settings
      ? settings.developerInstructions
      : settings.developer_instructions,
  );
  return {
    mode,
    settings: {
      ...(model !== undefined ? { model } : {}),
      ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
      ...(developerInstructions !== undefined ? { developerInstructions } : {}),
    },
  };
}

export interface NormalizedMediaItem {
  url: string;
  data?: string;
  mimeType?: string;
}

export interface NormalizedSessionSendInput {
  codexInput: SendCodexMessageInputItem[];
  text: string;
  images: NormalizedMediaItem[];
  audio: NormalizedMediaItem[];
}

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".svg": "image/svg+xml",
};

const AUDIO_MIME_BY_EXT: Record<string, string> = {
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".mpeg": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".mp4": "audio/mp4",
  ".webm": "audio/webm",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".opus": "audio/ogg",
  ".flac": "audio/flac",
  ".aac": "audio/aac",
};

function detectImageMime(buffer: Buffer, filePath: string): string | null {
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return "image/png";
  }
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  ) {
    return "image/jpeg";
  }
  if (
    buffer.length >= 6 &&
    buffer.subarray(0, 6).toString("ascii").startsWith("GIF8")
  ) {
    return "image/gif";
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  return IMAGE_MIME_BY_EXT[extname(filePath).toLowerCase()] ?? null;
}

function detectAudioMime(buffer: Buffer, filePath: string): string | null {
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WAVE"
  ) {
    return "audio/wav";
  }
  if (
    buffer.length >= 4 &&
    buffer.subarray(0, 4).toString("ascii") === "OggS"
  ) {
    return "audio/ogg";
  }
  if (
    buffer.length >= 4 &&
    buffer.subarray(0, 4).toString("ascii") === "fLaC"
  ) {
    return "audio/flac";
  }
  if (
    buffer.length >= 3 &&
    (buffer.subarray(0, 3).toString("ascii") === "ID3" ||
      (buffer[0] === 0xff && (buffer[1]! & 0xe0) === 0xe0))
  ) {
    return "audio/mpeg";
  }
  return AUDIO_MIME_BY_EXT[extname(filePath).toLowerCase()] ?? null;
}

function parseDataUrl(
  url: string,
  expectedPrefix: "image" | "audio",
): { data: string; mimeType: string } | null {
  const match = new RegExp(
    `^data:(${expectedPrefix}\\/[a-z0-9.+-]+)(?:;[^,]*)?;base64,([A-Za-z0-9+/=\\s]+)$`,
    "i",
  ).exec(url);
  if (!match) return null;
  const mimeType = match[1]!.toLowerCase();
  const data = match[2]!.replace(/\s+/g, "");
  if (!data) return null;
  return { data, mimeType };
}

async function resolveMediaEntry(
  raw: unknown,
  kind: "image" | "audio",
): Promise<NormalizedMediaItem> {
  if (typeof raw === "string") {
    const value = raw.trim();
    if (!value) {
      throw new SessionApiError(400, "invalid-input", `Empty ${kind} entry.`);
    }
    const parsedData = parseDataUrl(value, kind);
    if (parsedData) {
      return {
        url: `data:${parsedData.mimeType};base64,${parsedData.data}`,
        data: parsedData.data,
        mimeType: parsedData.mimeType,
      };
    }
    if (/^https:\/\//i.test(value)) {
      return { url: value };
    }
    if (isAbsolute(value)) {
      return readLocalMediaFile(value, kind);
    }
    throw new SessionApiError(
      400,
      "invalid-input",
      `${kind} string must be a data:${kind}/...;base64,... URL, https:// URL, or absolute file path.`,
    );
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new SessionApiError(
      400,
      "invalid-input",
      `Each ${kind} entry must be a string or object.`,
    );
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.path === "string" && obj.path.trim()) {
    return readLocalMediaFile(
      obj.path.trim(),
      kind,
      typeof obj.mimeType === "string" ? obj.mimeType.trim() : undefined,
    );
  }
  if (typeof obj.data === "string" && obj.data.trim()) {
    const mimeRaw =
      typeof obj.mimeType === "string" && obj.mimeType.trim()
        ? obj.mimeType.trim().toLowerCase()
        : typeof obj.mediaType === "string" && obj.mediaType.trim()
          ? obj.mediaType.trim().toLowerCase()
          : "";
    if (!mimeRaw || !mimeRaw.startsWith(`${kind}/`)) {
      throw new SessionApiError(
        400,
        "invalid-input",
        `${kind} entry with base64 data requires a valid ${kind}/* mimeType.`,
      );
    }
    const cleanData = obj.data.replace(/\s+/g, "");
    const decodedBytes = Buffer.byteLength(cleanData, "base64");
    if (decodedBytes === 0 || decodedBytes > SESSION_API_MAX_MEDIA_BYTES) {
      throw new SessionApiError(
        400,
        "invalid-input",
        `${kind} data must be non-empty and at most ${SESSION_API_MAX_MEDIA_BYTES} bytes.`,
      );
    }
    return {
      url: `data:${mimeRaw};base64,${cleanData}`,
      data: cleanData,
      mimeType: mimeRaw,
    };
  }
  if (typeof obj.url === "string" && obj.url.trim()) {
    return resolveMediaEntry(obj.url.trim(), kind);
  }
  throw new SessionApiError(
    400,
    "invalid-input",
    `${kind} entry must specify url, path, or data + mimeType.`,
  );
}

async function readLocalMediaFile(
  filePath: string,
  kind: "image" | "audio",
  explicitMime?: string,
): Promise<NormalizedMediaItem> {
  if (!isAbsolute(filePath)) {
    throw new SessionApiError(
      400,
      "invalid-input",
      `${kind} file path must be absolute.`,
    );
  }
  let info;
  try {
    info = await stat(filePath);
  } catch {
    throw new SessionApiError(
      400,
      "invalid-input",
      `${kind} file does not exist: ${filePath}`,
    );
  }
  if (!info.isFile()) {
    throw new SessionApiError(
      400,
      "invalid-input",
      `${kind} path is not a file: ${filePath}`,
    );
  }
  if (info.size === 0 || info.size > SESSION_API_MAX_MEDIA_BYTES) {
    throw new SessionApiError(
      400,
      "invalid-input",
      `${kind} file must be between 1 byte and ${SESSION_API_MAX_MEDIA_BYTES} bytes.`,
    );
  }
  const buffer = await readFile(filePath);
  const mime =
    explicitMime && explicitMime.toLowerCase().startsWith(`${kind}/`)
      ? explicitMime.toLowerCase()
      : kind === "image"
        ? detectImageMime(buffer, filePath)
        : detectAudioMime(buffer, filePath);
  if (!mime) {
    throw new SessionApiError(
      400,
      "invalid-input",
      `Unsupported ${kind} file format: ${filePath}`,
    );
  }
  const data = buffer.toString("base64");
  return {
    url: `data:${mime};base64,${data}`,
    data,
    mimeType: mime,
  };
}

/**
 * Normalize text, structured `input[]`, `images[]`, and `audio[]`/`voice[]`
 * into a single multimodal representation usable by Codex, ACP Agents, and Chat.
 */
export async function normalizeSessionSendInput(
  body: Record<string, unknown>,
): Promise<NormalizedSessionSendInput> {
  const codexInput: SendCodexMessageInputItem[] = [];
  const textParts: string[] = [];
  const images: NormalizedMediaItem[] = [];
  const audio: NormalizedMediaItem[] = [];

  if (body.input !== undefined) {
    if (!Array.isArray(body.input)) {
      throw new SessionApiError(
        400,
        "invalid-input",
        "input must be an array of text, image, or audio items.",
      );
    }
    for (const raw of body.input) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new SessionApiError(
          400,
          "invalid-input",
          "Each input item must be an object.",
        );
      }
      const item = raw as Record<string, unknown>;
      if (item.type === "text") {
        if (typeof item.text !== "string") {
          throw new SessionApiError(
            400,
            "invalid-input",
            "text input item requires a text string.",
          );
        }
        const trimmed = item.text.trim();
        if (trimmed) {
          codexInput.push({ type: "text", text: trimmed });
          textParts.push(trimmed);
        }
      } else if (item.type === "image") {
        const media = await resolveMediaEntry(item, "image");
        codexInput.push({ type: "image", url: media.url });
        images.push(media);
      } else if (item.type === "audio" || item.type === "voice") {
        const media = await resolveMediaEntry(item, "audio");
        codexInput.push({ type: "audio", url: media.url });
        audio.push(media);
      } else {
        throw new SessionApiError(
          400,
          "invalid-input",
          `Unsupported input item type: ${String(item.type)}`,
        );
      }
    }
  }

  if (typeof body.text === "string" && body.text.trim()) {
    const trimmed = body.text.trim();
    if (textParts.length === 0) {
      codexInput.unshift({ type: "text", text: trimmed });
      textParts.unshift(trimmed);
    }
  } else if (body.text !== undefined && typeof body.text !== "string") {
    throw new SessionApiError(400, "invalid-input", "text must be a string.");
  }

  if (body.images !== undefined) {
    if (!Array.isArray(body.images)) {
      throw new SessionApiError(
        400,
        "invalid-input",
        "images must be an array.",
      );
    }
    for (const raw of body.images) {
      const media = await resolveMediaEntry(raw, "image");
      codexInput.push({ type: "image", url: media.url });
      images.push(media);
    }
  }

  const audioField = body.audio !== undefined ? body.audio : body.voice;
  if (audioField !== undefined) {
    if (!Array.isArray(audioField)) {
      throw new SessionApiError(
        400,
        "invalid-input",
        "audio/voice must be an array.",
      );
    }
    for (const raw of audioField) {
      const media = await resolveMediaEntry(raw, "audio");
      codexInput.push({ type: "audio", url: media.url });
      audio.push(media);
    }
  }

  if (codexInput.length === 0) {
    throw new SessionApiError(
      400,
      "invalid-input",
      "At least one text, image, or audio/voice item is required.",
    );
  }

  return {
    codexInput,
    text: textParts.join("\n"),
    images,
    audio,
  };
}

/**
 * Accept both Codex's native `{ answers: { [id]: { answers: string[] } } }`
 * and ergonomic shorthands `{ answers: { [id]: "yes" | ["a", "b"] } }`.
 */
export function parseUserInputAnswersPayload(
  raw: unknown,
): CodexUserInputResponsePayload {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new SessionApiError(
      400,
      "invalid-input",
      "answers must be an object mapping question IDs to answers.",
    );
  }
  const source =
    "answers" in (raw as Record<string, unknown>) &&
    typeof (raw as Record<string, unknown>).answers === "object" &&
    (raw as Record<string, unknown>).answers !== null &&
    !Array.isArray((raw as Record<string, unknown>).answers)
      ? ((raw as Record<string, unknown>).answers as Record<string, unknown>)
      : (raw as Record<string, unknown>);

  const normalized: CodexUserInputResponsePayload["answers"] = {};
  for (const [questionId, value] of Object.entries(source)) {
    const key = questionId.trim();
    if (!key) continue;
    if (typeof value === "string") {
      normalized[key] = { answers: [value] };
    } else if (
      Array.isArray(value) &&
      value.every((entry) => typeof entry === "string")
    ) {
      normalized[key] = { answers: [...value] };
    } else if (
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Array.isArray((value as { answers?: unknown }).answers) &&
      (value as { answers: unknown[] }).answers.every(
        (entry) => typeof entry === "string",
      )
    ) {
      normalized[key] = {
        answers: [...(value as { answers: string[] }).answers],
      };
    } else {
      throw new SessionApiError(
        400,
        "invalid-input",
        `Invalid answer for question "${key}": expected string, string[], or { answers: string[] }.`,
      );
    }
  }
  if (Object.keys(normalized).length === 0) {
    throw new SessionApiError(
      400,
      "invalid-input",
      "At least one question answer is required.",
    );
  }
  return { answers: normalized };
}

export function parsePermissionCommandArgs(
  args: string,
): CodexPermissionSelection {
  const tokens = args.trim().split(/\s+/).filter(Boolean);
  const positionals: string[] = [];
  const flags: Record<string, string> = {};
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    const match = /^(--approval-policy|--reviewer)(?:=(.*))?$/.exec(token);
    if (!match) {
      if (token.startsWith("--")) {
        throw new SessionApiError(
          400,
          "invalid-input",
          `Unknown permission option \`${token}\`.`,
        );
      }
      positionals.push(token);
      continue;
    }
    const value = match[2] ?? tokens[++index];
    if (!value) {
      throw new SessionApiError(
        400,
        "invalid-input",
        `Missing value for \`${match[1]}\`.`,
      );
    }
    flags[match[1]!] = value;
  }
  if (!positionals[0] || positionals[1]) {
    throw new SessionApiError(
      400,
      "invalid-input",
      "Usage: /permissions <profile-id> [--approval-policy=<policy>] [--reviewer=user|auto_review]",
    );
  }
  let approvalPolicy: CodexApprovalPolicy | null = null;
  if (flags["--approval-policy"]) {
    const raw = flags["--approval-policy"];
    if (raw === "untrusted" || raw === "on-request" || raw === "never") {
      approvalPolicy = raw;
    } else {
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (parsed && typeof parsed === "object" && "granular" in parsed) {
          approvalPolicy = parsed as CodexApprovalPolicy;
        }
      } catch {
        // Fall through
      }
      if (!approvalPolicy) {
        throw new SessionApiError(
          400,
          "invalid-input",
          `Unknown approval policy \`${raw}\`.`,
        );
      }
    }
  }
  let approvalsReviewer: CodexApprovalsReviewer | null = null;
  if (flags["--reviewer"]) {
    const raw = flags["--reviewer"];
    if (raw !== "user" && raw !== "auto_review") {
      throw new SessionApiError(
        400,
        "invalid-input",
        `Unknown permission reviewer \`${raw}\`.`,
      );
    }
    approvalsReviewer = raw;
  }
  return {
    profileId: positionals[0],
    approvalPolicy,
    approvalsReviewer,
  };
}

export interface SessionSlashCommandSpec {
  name: string;
  description: string;
  supportsInlineArgs?: boolean;
  aliases?: string[];
  source: "codex-deck" | "agent";
}

export const CODEX_SESSION_API_COMMANDS: readonly SessionSlashCommandSpec[] = [
  {
    name: "/compact",
    description: "Compact the conversation",
    source: "codex-deck",
  },
  {
    name: "/rename",
    description: "Rename the session",
    supportsInlineArgs: true,
    source: "codex-deck",
  },
  { name: "/fork", description: "Fork the session", source: "codex-deck" },
  {
    name: "/side",
    description:
      "Start a side conversation (optionally with an initial prompt)",
    supportsInlineArgs: true,
    aliases: ["/btw"],
    source: "codex-deck",
  },
  {
    name: "/archive",
    description: "Archive the session",
    source: "codex-deck",
  },
  {
    name: "/review",
    description: "Start an inline code review",
    supportsInlineArgs: true,
    source: "codex-deck",
  },
  {
    name: "/goal",
    description: "Get, set, pause, resume, or clear the session goal",
    supportsInlineArgs: true,
    source: "codex-deck",
  },
  {
    name: "/plan",
    description:
      "Send a prompt in Plan collaboration mode or inspect Plan mode",
    supportsInlineArgs: true,
    source: "codex-deck",
  },
  {
    name: "/cd",
    description: "Change the working directory",
    supportsInlineArgs: true,
    source: "codex-deck",
  },
  {
    name: "/pwd",
    description: "Show the current working directory",
    source: "codex-deck",
  },
  {
    name: "/status",
    description: "Show current session configuration and token usage",
    source: "codex-deck",
  },
  {
    name: "/permissions",
    description: "Inspect or update session permissions",
    supportsInlineArgs: true,
    aliases: ["/approvals"],
    source: "codex-deck",
  },
  {
    name: "/approve",
    description: "Inspect or approve a guardian auto-review denial",
    supportsInlineArgs: true,
    source: "codex-deck",
  },
  {
    name: "/model",
    description: "Inspect available models and defaults",
    supportsInlineArgs: true,
    source: "codex-deck",
  },
  {
    name: "/collab",
    description: "Inspect available collaboration modes",
    supportsInlineArgs: true,
    source: "codex-deck",
  },
  {
    name: "/worktree",
    description: "Inspect or start a managed worktree (new | fork)",
    supportsInlineArgs: true,
    source: "codex-deck",
  },
  {
    name: "/stop",
    description: "Stop all background terminals for this session",
    aliases: ["/clean"],
    source: "codex-deck",
  },
  {
    name: "/init",
    description: "Generate an AGENTS.md contributor guide",
    source: "codex-deck",
  },
  {
    name: "/copy",
    description: "Return the latest assistant message",
    source: "codex-deck",
  },
  {
    name: "/new",
    description: "Create a new session in the same working directory",
    aliases: ["/clear"],
    source: "codex-deck",
  },
  {
    name: "/attachments",
    description: "List durable thread attachments",
    source: "codex-deck",
  },
  {
    name: "/memories",
    description: "Inspect memory status and thread memory",
    source: "codex-deck",
  },
  {
    name: "/agent",
    description: "List descendant sub-agent threads",
    aliases: ["/multi-agents"],
    source: "codex-deck",
  },
  {
    name: "/voice",
    description: "Inspect or stop realtime voice, or set voice",
    supportsInlineArgs: true,
    source: "codex-deck",
  },
  {
    name: "/ide",
    description: "Inspect IDE context status",
    source: "codex-deck",
  },
];

export const AGENT_PAGE_SESSION_API_COMMANDS: readonly SessionSlashCommandSpec[] =
  [
    {
      name: "/model",
      description: "Inspect or switch the session model",
      supportsInlineArgs: true,
      source: "codex-deck",
    },
    {
      name: "/collab",
      description: "Inspect or switch the collaboration mode",
      supportsInlineArgs: true,
      source: "codex-deck",
    },
    {
      name: "/plan",
      description: "Switch to Plan mode (optionally with a prompt)",
      supportsInlineArgs: true,
      source: "codex-deck",
    },
    {
      name: "/status",
      description: "Show current session configuration and context usage",
      source: "codex-deck",
    },
    {
      name: "/new",
      description: "Create a new session in the same working directory",
      aliases: ["/clear"],
      source: "codex-deck",
    },
    {
      name: "/pwd",
      description: "Show the current working directory",
      source: "codex-deck",
    },
    {
      name: "/copy",
      description: "Return the latest assistant message",
      source: "codex-deck",
    },
  ];

export const CHAT_SESSION_API_COMMANDS: readonly SessionSlashCommandSpec[] = [
  {
    name: "/status",
    description: "Show conversation metadata and provider settings",
    source: "codex-deck",
  },
  {
    name: "/new",
    description: "Start a new conversation",
    aliases: ["/clear"],
    source: "codex-deck",
  },
  {
    name: "/copy",
    description: "Return the latest assistant message",
    source: "codex-deck",
  },
];

const SLASH_ALIASES: Record<string, string> = {
  "/btw": "/side",
  "/approvals": "/permissions",
  "/clean": "/stop",
  "/multi-agents": "/agent",
  "/clear": "/new",
};

export interface ParsedSessionCommand {
  raw: string;
  typedName: string;
  resolvedName: string;
  args: string;
}

export function parseSessionSlashCommand(input: {
  input?: unknown;
  command?: unknown;
  args?: unknown;
}): ParsedSessionCommand | null {
  let raw = "";
  if (typeof input.input === "string" && input.input.trim()) {
    raw = input.input.trim();
  } else if (typeof input.command === "string" && input.command.trim()) {
    const cmd = input.command.trim().startsWith("/")
      ? input.command.trim()
      : `/${input.command.trim()}`;
    const argsStr = typeof input.args === "string" ? input.args.trim() : "";
    raw = argsStr ? `${cmd} ${argsStr}` : cmd;
  } else {
    return null;
  }

  const match = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(raw);
  if (!match) return null;
  const typedName = `/${match[1]!.toLowerCase()}`;
  const resolvedName = SLASH_ALIASES[typedName] ?? typedName;
  const args = (match[2] ?? "").trim();
  return { raw, typedName, resolvedName, args };
}

export const INIT_AGENTS_MD_PROMPT = `Generate a file named AGENTS.md that serves as a contributor guide for this repository.
Your goal is to produce a clear, concise, and well-structured document with descriptive headings and actionable explanations for each section.
Follow the outline below, but adapt as needed - add sections if relevant, and omit those that do not apply to this project.

Document Requirements

- Title the document "Repository Guidelines".
- Use Markdown headings (#, ##, etc.) for structure.
- Keep the document concise. 200-400 words is optimal.
- Keep explanations short, direct, and specific to this repository.
- Provide examples where helpful (commands, directory paths, naming patterns).
- Maintain a professional, instructional tone.

Recommended Sections

Project Structure & Module Organization

- Outline the project structure, including where the source code, tests, and assets are located.

Build, Test, and Development Commands

- List key commands for building, testing, and running locally (e.g., npm test, make build).
- Briefly explain what each command does.

Coding Style & Naming Conventions

- Specify indentation rules, language-specific style preferences, and naming patterns.

Testing Guidelines

- Identify testing frameworks and conventions.
- Explain how to run tests and verify changes.

Commit & Pull Request Guidelines

- Summarize commit conventions and pull request expectations.`;

export function extractMessagePlainText(message: ConversationMessage): string {
  const content = message?.message?.content;
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content
    .filter(
      (block) =>
        block && block.type === "text" && typeof block.text === "string",
    )
    .map((block) => block.text!)
    .join("\n")
    .trim();
}

export function extractLatestAssistantText(
  messages: readonly ConversationMessage[],
): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg?.type !== "assistant") continue;
    const text = extractMessagePlainText(msg);
    if (text) return text;
  }
  return "";
}

export function extractAgentTurnSummary(
  messages: readonly ConversationMessage[],
  baseMessageCount = 0,
): { finalText: string; errorMessage: string | null; interrupted: boolean } {
  let slice =
    baseMessageCount > 0 && baseMessageCount <= messages.length
      ? messages.slice(baseMessageCount)
      : messages;
  if (slice.length === 0 && messages.length > 0) {
    let lastUser = -1;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i]?.type === "user") {
        lastUser = i;
        break;
      }
    }
    slice = lastUser >= 0 ? messages.slice(lastUser) : messages;
  }
  const replies: string[] = [];
  const errors: string[] = [];
  let interrupted = false;
  for (const msg of slice) {
    if (!msg) continue;
    if (msg.type === "assistant") {
      const text = extractMessagePlainText(msg);
      if (text) replies.push(text);
    } else if (msg.type === "system_error") {
      const text =
        extractMessagePlainText(msg) ||
        (typeof msg.summary === "string" ? msg.summary : "");
      if (text) errors.push(text);
    } else if (msg.type === "turn_aborted") {
      interrupted = true;
    }
  }
  return {
    finalText: replies.join("\n\n"),
    errorMessage: errors.length > 0 ? errors[errors.length - 1]! : null,
    interrupted,
  };
}

const FULL_ACCESS_CHOICE =
  /yolo|bypass|allow.?all|turbo|always.?proceed|full.?access|dangerous/i;
const WORKSPACE_WRITE_CHOICE = /accept.?edits|workspace.?write|auto.?edit/i;
const EFFORT_OPTION_ID =
  /^(thought_?level|reasoning(_effort)?|effort|thinking(_level)?)$/i;
const PERMISSION_OPTION_ID = /permission|approval|allow_?all/i;

export function findAgentChoice(
  options: readonly AgentChoice[] | undefined,
  wanted: string,
): AgentChoice | undefined {
  if (!Array.isArray(options) || !wanted) return undefined;
  const exact = options.find((o) => o.id === wanted);
  if (exact) return exact;
  const lower = wanted.toLowerCase();
  return options.find(
    (o) =>
      o.id.toLowerCase() === lower ||
      (typeof o.name === "string" && o.name.toLowerCase() === lower),
  );
}

/**
 * Apply optional mode, model, effort, permission, autoApprove, and raw
 * configOptions onto a live ACP Agent session.
 */
export async function applyAgentSessionSettings(
  agents: AgentsServerService,
  initialView: AgentSessionView,
  settings: {
    mode?: string | null;
    model?: string | null;
    effort?: string | null;
    permission?: SessionPermissionLevel;
    autoApprove?: boolean;
    configOptions?: Record<string, string | boolean>;
  },
): Promise<AgentSessionView> {
  let current = initialView;
  const key = current.key;
  const options = current.configOptions ?? [];
  const modeOption = options.find(
    (o) => o.type === "select" && (o.category === "mode" || o.id === "mode"),
  );
  const modelOption = options.find(
    (o) => o.type === "select" && (o.category === "model" || o.id === "model"),
  );
  const effortOption = options.find(
    (o) =>
      o.type === "select" &&
      o !== modelOption &&
      (o.category === "thought_level" || EFFORT_OPTION_ID.test(o.id)),
  );
  const permOption = options.find(
    (o) =>
      o.type === "select" &&
      o !== modeOption &&
      o !== modelOption &&
      o !== effortOption &&
      (o.category === "permissions" || PERMISSION_OPTION_ID.test(o.id)),
  );

  const availableModes = modeOption
    ? modeOption.options
    : (current.modes?.available ?? []);
  if (settings.mode) {
    const matched = findAgentChoice(availableModes, settings.mode);
    if (matched) {
      current = modeOption
        ? await agents.setConfigOption({
            key,
            configId: modeOption.id,
            value: matched.id,
          })
        : await agents.setMode({ key, modeId: matched.id });
    }
  } else if (settings.permission === "danger-full-access") {
    const permChoice = permOption?.options?.find(
      (c) => FULL_ACCESS_CHOICE.test(c.id) || FULL_ACCESS_CHOICE.test(c.name),
    );
    const modeChoice = availableModes.find(
      (c) => FULL_ACCESS_CHOICE.test(c.id) || FULL_ACCESS_CHOICE.test(c.name),
    );
    if (permChoice && permOption) {
      current = await agents
        .setConfigOption({
          key,
          configId: permOption.id,
          value: permChoice.id,
        })
        .catch(() => current);
    } else if (modeChoice) {
      current = await (
        modeOption
          ? agents.setConfigOption({
              key,
              configId: modeOption.id,
              value: modeChoice.id,
            })
          : agents.setMode({ key, modeId: modeChoice.id })
      ).catch(() => current);
    }
  } else if (settings.permission === "workspace-write") {
    const editChoice = availableModes.find(
      (c) =>
        WORKSPACE_WRITE_CHOICE.test(c.id) ||
        WORKSPACE_WRITE_CHOICE.test(c.name),
    );
    if (editChoice) {
      current = await (
        modeOption
          ? agents.setConfigOption({
              key,
              configId: modeOption.id,
              value: editChoice.id,
            })
          : agents.setMode({ key, modeId: editChoice.id })
      ).catch(() => current);
    }
  }

  if (settings.model) {
    const availableModels = modelOption
      ? modelOption.options
      : (current.models?.available ?? []);
    const matched = findAgentChoice(availableModels, settings.model);
    if (matched) {
      current = modelOption
        ? await agents.setConfigOption({
            key,
            configId: modelOption.id,
            value: matched.id,
          })
        : await agents.setModel({ key, modelId: matched.id });
    }
  }

  if (settings.effort && effortOption) {
    const matched = findAgentChoice(effortOption.options, settings.effort);
    if (matched) {
      current = await agents.setConfigOption({
        key,
        configId: effortOption.id,
        value: matched.id,
      });
    }
  }

  if (settings.configOptions) {
    for (const [configId, value] of Object.entries(settings.configOptions)) {
      if (typeof value === "string" || typeof value === "boolean") {
        current = await agents.setConfigOption({ key, configId, value });
      }
    }
  }

  const resolvedAutoApprove =
    settings.autoApprove !== undefined
      ? settings.autoApprove
      : settings.permission !== undefined
        ? settings.permission === "workspace-write" ||
          settings.permission === "danger-full-access"
        : undefined;
  if (resolvedAutoApprove !== undefined) {
    current = agents.setAutoApprove({ key, on: resolvedAutoApprove });
  }

  return current;
}

export function clampWaitMs(
  rawMs: unknown,
  rawSeconds?: unknown,
  defaultMs = SESSION_API_DEFAULT_WAIT_MS,
): number {
  let ms = defaultMs;
  if (typeof rawMs === "number" && Number.isFinite(rawMs)) {
    ms = Math.trunc(rawMs);
  } else if (
    typeof rawMs === "string" &&
    rawMs.trim() &&
    /^\d+$/.test(rawMs.trim())
  ) {
    ms = Number(rawMs.trim());
  } else if (typeof rawSeconds === "number" && Number.isFinite(rawSeconds)) {
    ms = Math.trunc(rawSeconds * 1000);
  } else if (
    typeof rawSeconds === "string" &&
    rawSeconds.trim() &&
    /^\d+(\.\d+)?$/.test(rawSeconds.trim())
  ) {
    ms = Math.trunc(Number(rawSeconds.trim()) * 1000);
  }
  return Math.min(SESSION_API_MAX_WAIT_MS, Math.max(100, ms));
}

export function isNonSteerableTurnErrorMessage(message: string): boolean {
  return /^cannot steer a (review|compact) turn$/i.test(message.trim());
}
