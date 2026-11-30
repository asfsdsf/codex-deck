/**
 * HTTP contract between the plugin host (api/plugins/http-routes.ts) and the
 * browser plugin runtime (web/plugin-host). Type-only: safe to import from web.
 *
 * Every path below is relative to PLUGIN_API_BASE and honours the usual
 * `?codexHome=<id>` forwarding to non-main Codex homes.
 */
import type { PluginErrorCode } from "./errors";
import type {
  Json,
  PluginEvent,
  PluginLogEntry,
  PluginManifest,
  PluginScope,
  PluginSessionStatus,
  PluginSnapshot,
} from "./types";

export const PLUGIN_API_BASE = "/api/plugins";
/** Event name on the shared local SSE stream (/api/sessions/stream). */
export const PLUGIN_SSE_EVENT = "plugins";
/** Query parameter of /api/sessions/stream carrying the last plugin cursor. */
export const PLUGIN_SSE_SINCE_PARAM = "pluginsSince";
/** Service calls answer within this time or return a job id. */
export const PLUGIN_CALL_WAIT_MS = 25_000;

/** GET / */
export interface PluginListResponse {
  homeId: string;
  /** Event cursor at snapshot time; stream from here to stay consistent. */
  cursor: string;
  plugins: PluginSnapshot[];
  packageErrors: Array<{ id: string; dir: string; error: string }>;
  runner: { holder: boolean; pid: number | null };
  /** Session toggles and status tips per plugin id. */
  sessionUi: Record<
    string,
    { toggles: string[]; statuses: Record<string, PluginSessionStatus> }
  >;
}

/**
 * POST /install. `scope: "global"` installs the package for every Codex home
 * (`<main home>/codex-deck/global/plugins/<id>`); the default installs it for
 * the requested home only. An id another scope already uses is a `conflict`.
 */
export interface PluginInstallRequest {
  files: Array<{ path: string; contentBase64: string }>;
  scope?: PluginScope;
}
export interface PluginInstallResponse {
  plugin: PluginSnapshot;
}

/** DELETE /:id -> { ok: true } */

/** POST /:id/enabled */
export interface PluginEnabledRequest {
  enabled: boolean;
}

/** POST /:id/restart -> { ok: true } */

/** GET /:id/logs?after=<seq> */
export interface PluginLogsResponse {
  entries: Array<PluginLogEntry & { seq: number }>;
  cursor: number;
}

/** GET /:id/source and GET /:id/source?path=<file> */
export interface PluginSourceResponse {
  manifest: PluginManifest;
  files: Array<{ path: string; size: number }>;
}
export interface PluginSourceFileResponse {
  path: string;
  text: string;
}

/** GET|PUT /:id/config */
export interface PluginConfigBody {
  config: Json | null;
}

/** GET /:id/secrets returns names only; PUT sets or clears (null) values. */
export interface PluginSecretsResponse {
  names: string[];
}
export interface PluginSecretsRequest {
  secrets: Record<string, string | null>;
}

/** POST /:id/toggle (a manual action on the thread) */
export interface PluginToggleRequest {
  threadId: string;
  enabled: boolean;
}

/** POST /:id/status-action: delivered to the owner as "ui/status-action". */
export interface PluginStatusActionRequest {
  threadId: string;
  actionId: string;
}

/** POST /services/:service/:method */
export interface PluginServiceCallRequest {
  params?: unknown;
  /** The calling plugin's client module, if any (caller identity). */
  pluginId?: string | null;
}
export type PluginServiceCallResponse =
  | { done: true; result: unknown }
  | { done: false; jobId: string };

/** GET /jobs/:jobId?waitMs=<ms>; DELETE /jobs/:jobId cancels. */
export type PluginJobResponse =
  | { done: false }
  | { done: true; result: unknown }
  | { done: true; error: string; code: PluginErrorCode };

/** GET /events?since=<cursor>&waitMs=<ms> (remote mode); same shape on SSE. */
export interface PluginEventsResponse {
  /** Only events with `client: true`. */
  events: PluginEvent[];
  cursor: string;
  /** The cursor was from another epoch or too old: refetch state. */
  reset: boolean;
}

/** GET /:id/client */
export interface PluginClientModuleResponse {
  rev: string;
  code: string;
}

/** GET /:id/assets/<path> */
export interface PluginAssetResponse {
  mime: string;
  base64: string;
}

/** POST /first-message */
export interface FirstMessageStartRequest {
  threadId: string;
  cwd: string | null;
  model: string | null;
  effort: string | null;
  mode: string | null;
  text: string;
  imageCount: number;
  audioCount: number;
}
export interface FirstMessageStartResponse {
  /** null when no plugin transforms first messages. */
  jobId: string | null;
  chain: Array<{ pluginId: string; label: string | null }>;
}

export interface FirstMessageResult {
  text: string;
  context: string[];
  baseInstructions: string | null;
  applied: string[];
}

/** GET /first-message/:jobId; POST /first-message/:jobId/cancel */
export interface FirstMessageJobResponse {
  state: "running" | "done" | "failed" | "canceled";
  step: { pluginId: string; label: string | null } | null;
  progress: string | null;
  result: FirstMessageResult | null;
  error: string | null;
}
