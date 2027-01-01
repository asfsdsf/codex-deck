/**
 * Client for the plugin HTTP API (api/plugins/http-types.ts). Requests go
 * through the transport, so they work in local and remote mode, and always
 * name their Codex home with `?codexHome=` so a home switch mid-request
 * cannot redirect them.
 */
import {
  PLUGIN_API_BASE,
  type FirstMessageJobResponse,
  type FirstMessageStartRequest,
  type FirstMessageStartResponse,
  type PluginAssetResponse,
  type PluginClientModuleResponse,
  type PluginConfigBody,
  type PluginEventsResponse,
  type PluginFetchRequest,
  type PluginFetchResponse,
  type PluginInstallRequest,
  type PluginInstallResponse,
  type PluginJobResponse,
  type PluginListResponse,
  type PluginLogsResponse,
  type PluginPatchesResponse,
  type PluginPatchWriteRequest,
  type PluginSecretsResponse,
  type PluginServiceCallRequest,
  type PluginServiceCallResponse,
  type PluginSourceFileResponse,
  type PluginSourceResponse,
} from "../api/plugins/http-types";
import type { Json, PluginScope } from "../api/plugins/types";
import { getActiveCodexHomeId } from "./codex-home-scope";
import { callPluginService, PLUGIN_JOB_WAIT_MS } from "./plugin-host/services";
import { requestJson as transportRequestJson } from "./transport";

export type PluginRequestJson = <T>(
  url: string,
  init?: RequestInit,
) => Promise<T>;

export interface PluginOkResponse {
  ok: true;
}

export interface PluginServiceCallOptions {
  /** The calling client module (caller identity on the server). */
  pluginId?: string | null;
  /** Aborting cancels the server job. */
  signal?: AbortSignal;
}

/** Every endpoint of the plugin HTTP API, bound to one Codex home. */
export interface PluginApi {
  readonly homeId: string;
  list(): Promise<PluginListResponse>;
  install(request: PluginInstallRequest): Promise<PluginInstallResponse>;
  /** Read a package from a Git repository or a folder, for review. */
  fetchPackage(request: PluginFetchRequest): Promise<PluginFetchResponse>;
  uninstall(pluginId: string): Promise<PluginOkResponse>;
  /**
   * Enable or disable a plugin. `alsoEnable`: plugins (ids) to enable together
   * with it. `scope`: `"home"` (default) or `"global"` for global plugins.
   */
  setEnabled(
    pluginId: string,
    enabled: boolean,
    alsoEnable?: string[],
    scope?: PluginScope,
  ): Promise<PluginOkResponse>;
  /** Turn a plugin on or off for agent homes or chat providers (main home). */
  setHomeEnabled(
    pluginId: string,
    kind: "agent" | "chat",
    enabled: boolean,
  ): Promise<PluginOkResponse>;
  /** Run another plugin instead of this one; null runs it again. */
  setReplacement(
    pluginId: string,
    by: string | null,
  ): Promise<PluginOkResponse>;
  /** The `plugins.patch.jsonc` files, lowest layer first. */
  readPatches(): Promise<PluginPatchesResponse>;
  writePatch(request: PluginPatchWriteRequest): Promise<PluginPatchesResponse>;
  restart(pluginId: string): Promise<PluginOkResponse>;
  logs(pluginId: string, after?: number): Promise<PluginLogsResponse>;
  source(pluginId: string): Promise<PluginSourceResponse>;
  sourceFile(pluginId: string, path: string): Promise<PluginSourceFileResponse>;
  getConfig(pluginId: string): Promise<PluginConfigBody>;
  setConfig(
    pluginId: string,
    config: Json | null,
    expectedConfig?: Json | null,
  ): Promise<PluginConfigBody>;
  /** Secret names only; values never reach browsers. */
  getSecrets(pluginId: string): Promise<PluginSecretsResponse>;
  /** Set values, or clear them with null. */
  setSecrets(
    pluginId: string,
    secrets: Record<string, string | null>,
  ): Promise<PluginSecretsResponse>;
  toggle(
    pluginId: string,
    threadId: string,
    enabled: boolean,
  ): Promise<PluginOkResponse>;
  statusAction(
    pluginId: string,
    threadId: string,
    actionId: string,
  ): Promise<PluginOkResponse>;
  startServiceCall(
    service: string,
    method: string,
    request: PluginServiceCallRequest,
    signal?: AbortSignal,
  ): Promise<PluginServiceCallResponse>;
  readJob(
    jobId: string,
    waitMs?: number,
    signal?: AbortSignal,
  ): Promise<PluginJobResponse>;
  cancelJob(jobId: string): Promise<PluginOkResponse>;
  /** A service call, long-polling its job when it outlives the server wait. */
  callService<T = unknown>(
    service: string,
    method: string,
    params?: unknown,
    options?: PluginServiceCallOptions,
  ): Promise<T>;
  events(
    since?: string,
    waitMs?: number,
    signal?: AbortSignal,
  ): Promise<PluginEventsResponse>;
  client(pluginId: string): Promise<PluginClientModuleResponse>;
  asset(pluginId: string, path: string): Promise<PluginAssetResponse>;
  startFirstMessage(
    request: FirstMessageStartRequest,
  ): Promise<FirstMessageStartResponse>;
  readFirstMessage(jobId: string): Promise<FirstMessageJobResponse>;
  cancelFirstMessage(jobId: string): Promise<FirstMessageJobResponse>;
}

/** `/api/plugins<path>` with this home's `codexHome` parameter. */
export function pluginApiUrl(
  path: string,
  homeId: string,
  query: Record<string, string | number | undefined> = {},
): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query))
    if (value !== undefined) params.set(key, String(value));
  params.set("codexHome", homeId);
  return `${PLUGIN_API_BASE}${path}?${params.toString()}`;
}

function segment(value: string): string {
  return `/${encodeURIComponent(value)}`;
}

function filePath(path: string): string {
  return path.split("/").filter(Boolean).map(encodeURIComponent).join("/");
}

function json(
  method: string,
  body: unknown,
  signal?: AbortSignal,
): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  };
}

export function createPluginApi(
  homeId: string = getActiveCodexHomeId(),
  requestJson: PluginRequestJson = transportRequestJson,
): PluginApi {
  const url = (
    path: string,
    query?: Record<string, string | number | undefined>,
  ) => pluginApiUrl(path, homeId, query);
  const plugin = (pluginId: string, path = "") => `${segment(pluginId)}${path}`;

  const api: PluginApi = {
    homeId,
    list: () => requestJson(url("")),
    install: (request) => requestJson(url("/install"), json("POST", request)),
    fetchPackage: (request) =>
      requestJson(url("/fetch"), json("POST", request)),
    uninstall: (pluginId) =>
      requestJson(url(plugin(pluginId)), { method: "DELETE" }),
    setEnabled: (pluginId, enabled, alsoEnable, scope) =>
      requestJson(
        url(plugin(pluginId, "/enabled")),
        json("POST", {
          enabled,
          ...(scope === "global" ? { scope } : {}),
          ...(alsoEnable?.length ? { alsoEnable } : {}),
        }),
      ),
    setHomeEnabled: (pluginId, kind, enabled) =>
      requestJson(
        url(plugin(pluginId, "/homes")),
        json("POST", { kind, enabled }),
      ),
    setReplacement: (pluginId, by) =>
      requestJson(
        url(plugin(pluginId, "/replacement")),
        json("POST", { with: by }),
      ),
    readPatches: () => requestJson(url("/patches")),
    writePatch: (request) => requestJson(url("/patches"), json("PUT", request)),
    restart: (pluginId) =>
      requestJson(url(plugin(pluginId, "/restart")), json("POST", {})),
    logs: (pluginId, after) =>
      requestJson(url(plugin(pluginId, "/logs"), { after })),
    source: (pluginId) => requestJson(url(plugin(pluginId, "/source"))),
    sourceFile: (pluginId, path) =>
      requestJson(url(plugin(pluginId, "/source"), { path })),
    getConfig: (pluginId) => requestJson(url(plugin(pluginId, "/config"))),
    setConfig: (pluginId, config, expectedConfig) =>
      requestJson(
        url(plugin(pluginId, "/config")),
        json("PUT", { config, expectedConfig }),
      ),
    getSecrets: (pluginId) => requestJson(url(plugin(pluginId, "/secrets"))),
    setSecrets: (pluginId, secrets) =>
      requestJson(url(plugin(pluginId, "/secrets")), json("PUT", { secrets })),
    toggle: (pluginId, threadId, enabled) =>
      requestJson(
        url(plugin(pluginId, "/toggle")),
        json("POST", { threadId, enabled }),
      ),
    statusAction: (pluginId, threadId, actionId) =>
      requestJson(
        url(plugin(pluginId, "/status-action")),
        json("POST", { threadId, actionId }),
      ),
    // A call still running after `waitMs` becomes a job. Naming the wait
    // also gives the remote relay its long-poll timeout, which is longer.
    startServiceCall: (service, method, request, signal) =>
      requestJson(
        url(`/services${segment(service)}${segment(method)}`, {
          waitMs: PLUGIN_JOB_WAIT_MS,
        }),
        json("POST", request, signal),
      ),
    readJob: (jobId, waitMs = PLUGIN_JOB_WAIT_MS, signal) =>
      requestJson(
        url(`/jobs${segment(jobId)}`, { waitMs }),
        signal ? { signal } : undefined,
      ),
    cancelJob: (jobId) =>
      requestJson(url(`/jobs${segment(jobId)}`), { method: "DELETE" }),
    callService: <T>(
      service: string,
      method: string,
      params?: unknown,
      options: PluginServiceCallOptions = {},
    ) =>
      callPluginService<T>(api, {
        service,
        method,
        params,
        pluginId: options.pluginId ?? null,
        signal: options.signal,
      }),
    events: (since, waitMs, signal) =>
      requestJson(url("/events", { since, waitMs }), { signal }),
    client: (pluginId) => requestJson(url(plugin(pluginId, "/client"))),
    asset: (pluginId, path) =>
      requestJson(url(plugin(pluginId, `/assets/${filePath(path)}`))),
    startFirstMessage: (request) =>
      requestJson(url("/first-message"), json("POST", request)),
    readFirstMessage: (jobId) =>
      requestJson(url(`/first-message${segment(jobId)}`)),
    cancelFirstMessage: (jobId) =>
      requestJson(
        url(`/first-message${segment(jobId)}/cancel`),
        json("POST", {}),
      ),
  };
  return api;
}

/** The plugin API of a home (the active one by default). */
export function pluginApi(homeId: string = getActiveCodexHomeId()): PluginApi {
  return createPluginApi(homeId);
}
