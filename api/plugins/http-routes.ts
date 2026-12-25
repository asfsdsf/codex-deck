/**
 * The plugin HTTP surface under PLUGIN_API_BASE (contract: http-types.ts).
 *
 * Every endpoint answers JSON so it works unchanged over the remote relay:
 * client modules and assets are returned as JSON bodies, long service calls
 * turn into jobs that are long-polled, and plugin events have a long-poll
 * endpoint next to the shared local SSE stream (see `pluginSseBatch`).
 */
import { randomUUID } from "node:crypto";
import { access, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Context, Hono } from "hono";
import { PluginError, pluginErrorBody, pluginErrorStatus } from "./errors";
import type { FirstMessageJobs } from "./first-message";
import type { PluginHost } from "./host";
import {
  PLUGIN_API_BASE,
  PLUGIN_CALL_WAIT_MS,
  type FirstMessageStartRequest,
  type PluginAssetResponse,
  type PluginClientModuleResponse,
  type PluginConfigBody,
  type PluginEventsResponse,
  type PluginFetchResponse,
  type PluginInstallResponse,
  type PluginJobResponse,
  type PluginListResponse,
  type PluginLogsResponse,
  type PluginPatchesResponse,
  type PluginSecretsResponse,
  type PluginServiceCallResponse,
  type PluginSourceFileResponse,
  type PluginSourceResponse,
} from "./http-types";
import { createPluginIngest, type PluginIngest } from "./ingest";
import type { PackageRecord } from "./loader";
import { PLUGIN_MANIFEST_FILE } from "./manifest";
import { PluginRegistry } from "./registry";
import {
  PLUGIN_UPLOAD_MAX_BODY_BYTES,
  installPluginPackage,
  parsePluginUpload,
  uninstallPluginPackage,
} from "./package";
import { createPluginSecrets } from "./secrets";
import {
  fetchPluginPackage,
  installPluginNpmDependencies,
  parsePackageOrigin,
  parsePackageSource,
} from "./source";
import { PluginUiStore } from "./ui";
import type { Disposer, Json, PluginScope } from "./types";

/** Upper bound of every long poll (jobs and events). */
export const PLUGIN_LONG_POLL_MAX_MS = 25_000;
/** Service call jobs are dropped this long after they finish or were last polled. */
export const PLUGIN_CALL_JOB_TTL_MS = 5 * 60 * 1000;
export const PLUGIN_MAX_CALL_JOBS = 256;
/** Largest file shown by GET /:id/source?path=. */
export const PLUGIN_SOURCE_TEXT_MAX_BYTES = 1024 * 1024;
/** Manual-action kind published when a session toggle changes. */
export const PLUGIN_TOGGLE_ACTION = "plugin-toggle";

const HOST_LOG_ID = "codex-deck.host";
/** Subscriber id of the HTTP layer on the bus (never addressed by `to`). */
const HTTP_LISTENER_ID = "codex-deck.http";
const SMALL_BODY = 16 * 1024;
const CALL_BODY = 1024 * 1024;
// The native composer accepts a 20 MiB audio attachment, encoded as a data URL.
const AI_SEND_BODY = 32 * 1024 * 1024;
const CONFIG_BODY = 1024 * 1024;
const SECRETS_BODY = 64 * 1024;
const FIRST_MESSAGE_BODY = 300 * 1024;

/** A Codex home whose own plugins a global install must not collide with. */
export interface PluginRoutesHome {
  id: string;
  label: string;
  /** The Codex home directory. */
  path: string;
}

export interface PluginRoutesDeps {
  host: PluginHost | (() => PluginHost);
  firstMessage: FirstMessageJobs;
  /** `<home>/codex-deck` */
  deckDir: string;
  homeId: string;
  /**
   * Every Codex home (this one included), checked for a home plugin with the
   * id of a plugin being installed for all homes. Defaults to this home.
   */
  homes?: () => PluginRoutesHome[];
  /** Receives the manual action of a session toggle; defaults to a private ingest. */
  ingest?: PluginIngest;
  /** Service calls answering later than this become jobs (default PLUGIN_CALL_WAIT_MS). */
  callWaitMs?: number;
  now?: () => number;
}

interface CallJob {
  controller: AbortController;
  outcome: PluginJobResponse | null;
  settled: Promise<void>;
  /** Completion time, or the last poll while running. */
  touchedAt: number;
}

type Handler = (
  c: Context,
  host: PluginHost,
) => Promise<Response | object> | Response | object;

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/**
 * A Response from either class: @hono/node-server replaces the global
 * Response, and plugin routes may still build one of the original class
 * (for example with `Response.json`).
 */
function isResponse(value: unknown): value is Response {
  return (
    value instanceof Response ||
    Object.prototype.toString.call(value) === "[object Response]"
  );
}

function tooLarge(maxBytes: number): PluginError {
  return new PluginError(
    "invalid-input",
    `The request body can be at most ${maxBytes >= 1024 * 1024 ? `${Math.round(maxBytes / 1024 / 1024)} MiB` : `${Math.round(maxBytes / 1024)} KiB`}.`,
  );
}

/** Read a JSON object body of at most `maxBytes`; an empty body reads as {}. */
async function readBody(
  c: Context,
  maxBytes: number,
): Promise<Record<string, unknown>> {
  const declared = Number(c.req.header("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes)
    throw tooLarge(maxBytes);
  const body = c.req.raw.body;
  if (!body) return {};
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge(maxBytes);
    }
    chunks.push(value);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text.trim()) return {};
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new PluginError("invalid-input", "Expected a JSON object.");
  }
  if (!isObject(data))
    throw new PluginError("invalid-input", "Expected a JSON object.");
  return data;
}

/** A route parameter (always present once the route matched). */
function param(c: Context, name: string): string {
  const value = c.req.param(name);
  if (typeof value !== "string")
    throw new PluginError("invalid-input", `Missing route parameter ${name}.`);
  return value;
}

function requireText(
  input: Record<string, unknown>,
  field: string,
  max = 256,
): string {
  const value = input[field];
  if (typeof value !== "string" || !value.trim() || value.length > max)
    throw new PluginError(
      "invalid-input",
      `${field} must be nonempty text of at most ${max} characters.`,
    );
  return value.trim();
}

function requireBoolean(input: Record<string, unknown>, field: string) {
  const value = input[field];
  if (typeof value !== "boolean")
    throw new PluginError("invalid-input", `${field} must be a boolean.`);
  return value;
}

function waitParam(value: string | undefined, fallback = 0): number {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(0, Math.floor(parsed)), PLUGIN_LONG_POLL_MAX_MS);
}

function delay(ms: number): { promise: Promise<void>; cancel(): void } {
  let timer: NodeJS.Timeout | undefined;
  const promise = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  return { promise, cancel: () => clearTimeout(timer) };
}

function requirePlugin(host: PluginHost, id: string): void {
  if (!host.has(id))
    throw new PluginError("not-found", `Unknown plugin ${id}.`);
}

/** The package record of an installed package plugin, or `not-found`. */
function requirePackage(host: PluginHost, id: string): PackageRecord {
  const entry = host.entry(id);
  if (!entry) throw new PluginError("not-found", `Unknown plugin ${id}.`);
  if (entry.source === "builtin" || !entry.record)
    throw new PluginError(
      "not-found",
      `${entry.manifest.name} is built into Codex Deck and has no package files.`,
    );
  return entry.record;
}

function hostResolver(host: PluginHost | (() => PluginHost)): () => PluginHost {
  if (typeof host === "function") return host;
  const value = host;
  return () => value;
}

function secretsOf(host: PluginHost, id: string) {
  return createPluginSecrets(join(host.dataRootOf(id), id, "secrets.json"));
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

/** Whether `<deckDir>/plugins/<id>` holds a package. */
function installedIn(deckDir: string, id: string): Promise<boolean> {
  return exists(join(deckDir, "plugins", id, PLUGIN_MANIFEST_FILE));
}

function parseScope(value: unknown): PluginScope {
  if (value === undefined || value === null || value === "home") return "home";
  if (value === "global") return "global";
  throw new PluginError("invalid-input", 'scope must be "home" or "global".');
}

/**
 * Client events after `since` for one push to browsers (the shared SSE stream
 * or a poll). Without a cursor nothing is replayed; the browser starts from
 * the cursor of GET / instead.
 */
export function pluginSseBatch(
  host: PluginHost,
  since: string | undefined,
): PluginEventsResponse {
  if (since === undefined || since === "")
    return { events: [], cursor: host.bus.cursor(), reset: false };
  const page = host.bus.recent({ after: since, clientOnly: true });
  return { events: page.events, cursor: page.cursor, reset: page.reset };
}

/**
 * Call `onBatch` with every new batch of client events after `since` (for the
 * shared SSE stream). Batches arrive in order; empty batches are skipped.
 */
export function watchPluginClientEvents(
  host: PluginHost,
  since: string | undefined,
  onBatch: (batch: PluginEventsResponse) => void,
): Disposer {
  let cursor = since || host.bus.cursor();
  return host.bus.subscribe(HTTP_LISTENER_ID, "*", () => {
    const batch = pluginSseBatch(host, cursor);
    cursor = batch.cursor;
    if (batch.events.length || batch.reset) onBatch(batch);
  });
}

/** Long-poll for client events after `since` (at most `waitMs`). */
export function waitForPluginClientEvents(
  host: PluginHost,
  since: string | undefined,
  waitMs: number,
): Promise<PluginEventsResponse> {
  const first = pluginSseBatch(host, since);
  if (!since || first.events.length || first.reset || waitMs <= 0)
    return Promise.resolve(first);
  return new Promise((resolve) => {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      timer.cancel();
      unsubscribe();
      resolve(pluginSseBatch(host, since));
    };
    const timer = delay(Math.min(waitMs, PLUGIN_LONG_POLL_MAX_MS));
    void timer.promise.then(finish);
    const unsubscribe = host.bus.subscribe(HTTP_LISTENER_ID, "*", () => {
      const batch = pluginSseBatch(host, since);
      if (batch.events.length || batch.reset) finish();
    });
  });
}

export function registerPluginRoutes(app: Hono, deps: PluginRoutesDeps): void {
  const base = PLUGIN_API_BASE;
  const hostOf = hostResolver(deps.host);
  const now = deps.now ?? Date.now;
  const callWaitMs = deps.callWaitMs ?? PLUGIN_CALL_WAIT_MS;
  let ingest = deps.ingest ?? null;
  const ingestOf = () => (ingest ??= createPluginIngest(deps.host));
  const jobs = new Map<string, CallJob>();

  const handle =
    (handler: Handler) =>
    async (c: Context): Promise<Response> => {
      c.header("Cache-Control", "no-store");
      let current: PluginHost | null = null;
      try {
        current = hostOf();
        const value = await handler(c, current);
        return isResponse(value)
          ? value
          : c.json(value as Record<string, unknown>);
      } catch (error) {
        const body = pluginErrorBody(error);
        if (body.code === "internal")
          current?.logs.add(
            HOST_LOG_ID,
            "error",
            `http ${c.req.method} ${c.req.path}`,
            body.error,
            error,
          );
        return c.json(body, pluginErrorStatus(error) as 400);
      }
    };

  const sweepJobs = () => {
    const cutoff = now() - PLUGIN_CALL_JOB_TTL_MS;
    for (const [id, job] of jobs) {
      if (job.touchedAt > cutoff) continue;
      // Running jobs nobody polled for the whole TTL are abandoned.
      if (!job.outcome)
        job.controller.abort(
          new PluginError("canceled", "Nobody waited for this call."),
        );
      jobs.delete(id);
    }
  };

  const liveJob = (id: string): CallJob => {
    sweepJobs();
    const job = jobs.get(id);
    if (!job)
      throw new PluginError("not-found", "The call expired or was not found.");
    return job;
  };

  /* -------------------------------------------------------------- */
  /* Manager                                                        */
  /* -------------------------------------------------------------- */

  app.get(
    base,
    handle(async (_c, host): Promise<PluginListResponse> => {
      // Cursor first: anything that changes after the snapshot is replayed.
      const cursor = host.bus.cursor();
      const snapshot = await host.snapshot();
      const sessionUi: PluginListResponse["sessionUi"] = {};
      await Promise.all(
        snapshot.plugins.map(async (plugin) => {
          const id = plugin.info.id;
          const [toggles, off, defaultOn, statuses] = await Promise.all([
            host.ui.listOn(id),
            host.ui.listOff(id),
            host.ui.defaultOn(id),
            host.ui.statuses(id),
          ]);
          sessionUi[id] = {
            toggles: toggles.sort(),
            off: off.sort(),
            defaultOn,
            followers: [...host.followersOf(id)],
            statuses,
          };
        }),
      );
      return {
        homeId: deps.homeId,
        cursor,
        plugins: snapshot.plugins,
        packageErrors: snapshot.packageErrors,
        runner: snapshot.runner,
        composition: snapshot.composition,
        sessionUi,
      };
    }),
  );

  /** Refuse an install whose id another scope's plugin already uses. */
  const checkScopeConflict = async (
    host: PluginHost,
    id: string,
    scope: PluginScope,
  ): Promise<void> => {
    const globalDir = host.globalDeckDir;
    if (scope === "home") {
      if (
        host.entry(id)?.scope === "global" ||
        (globalDir !== null && (await installedIn(globalDir, id)))
      )
        throw new PluginError(
          "conflict",
          `${id} is already installed for all Codex homes. Uninstall it there first, or import it for all Codex homes to replace it.`,
        );
      return;
    }
    // Every home's folder once, this home's included.
    const folders = new Map<string, string>();
    for (const home of deps.homes?.() ?? []) {
      const folder = join(home.path, "codex-deck");
      if (!folders.has(folder)) folders.set(folder, home.label || home.id);
    }
    if (!folders.has(deps.deckDir)) folders.set(deps.deckDir, deps.homeId);
    const taken: string[] = [];
    for (const [folder, label] of folders)
      if (await installedIn(folder, id)) taken.push(label);
    if (taken.length)
      throw new PluginError(
        "conflict",
        `${id} is already installed for ${taken.length === 1 ? "the Codex home" : "the Codex homes"} ${taken.join(", ")}. Uninstall it there first, or import it for this Codex home only.`,
        { homes: taken },
      );
  };

  app.post(
    `${base}/install`,
    handle(async (c, host): Promise<PluginInstallResponse> => {
      const input = await readBody(c, PLUGIN_UPLOAD_MAX_BODY_BYTES);
      const upload = parsePluginUpload(input.files);
      const scope = parseScope(input.scope);
      const id = upload.manifest.id;
      if (host.entry(id)?.source === "builtin")
        throw new PluginError(
          "conflict",
          `A built-in plugin already uses the id ${id}.`,
        );
      if (scope === "global" && host.globalDeckDir === null)
        throw new PluginError(
          "not-permitted",
          "This Codex Deck cannot install plugins for all Codex homes.",
        );
      await checkScopeConflict(host, id, scope);
      const origin = parsePackageOrigin(input.origin);
      const { manifest } = upload;
      // One UUID, one plugin; and a different plugin never replaces another.
      const owner = host.uuidOwner(manifest.uuid);
      if (owner !== null && owner !== id)
        throw new PluginError(
          "conflict",
          `The plugin ${owner} already uses the UUID ${manifest.uuid}.`,
        );
      const current = host.entry(id);
      if (current && current.manifest.uuid !== manifest.uuid)
        throw new PluginError(
          "conflict",
          `A different plugin with the id ${id} is installed (its UUID is ${current.manifest.uuid}). Uninstall it first.`,
        );
      const dependencies = await host.previewDependencies(manifest, scope);
      const incompatible = dependencies.filter(
        (state) => state.status === "incompatible",
      );
      if (incompatible.length)
        throw new PluginError(
          "conflict",
          `${manifest.name} cannot be imported: ${incompatible
            .map(
              (state) =>
                `it needs ${state.name ?? state.uuid} ${state.version}, but ${state.installed?.version} is installed`,
            )
            .join(
              "; ",
            )}. Update ${incompatible.length === 1 ? "that plugin" : "those plugins"} first.`,
          { dependencies: incompatible },
        );
      const unmet = dependencies.filter((state) => state.status !== "ok");
      // It starts disabled until its dependencies are ready: disabled before
      // its files land, so it never runs, and restored if the install fails.
      const wasEnabled = unmet.length
        ? ((await host.registry.read())[id]?.enabled ?? true)
        : true;
      if (unmet.length) await host.registry.setEnabled(id, false);
      let installedDir: string | null = null;
      let replacedExisting = false;
      try {
        const installed = await installPluginPackage(
          scope === "global" ? host.globalDeckDir! : deps.deckDir,
          upload,
        );
        installedDir = installed.dir;
        replacedExisting = installed.replaced;
        if (origin?.kind === "npm") {
          await installPluginNpmDependencies(installed.dir, {
            registry: origin.registry,
            signal: c.req.raw.signal,
          });
        }
      } catch (error) {
        if (installedDir && !replacedExisting) {
          await rm(installedDir, { recursive: true, force: true }).catch(
            () => undefined,
          );
        }
        if (unmet.length)
          await host.registry.setEnabled(id, wasEnabled).catch(() => undefined);
        throw error;
      }
      await (scope === "global" ? host.globalRegistry! : host.registry)
        .setOrigin(id, origin)
        .catch(() => undefined);
      await host.rescanPackages();
      const snapshot = await host.snapshot();
      const plugin = snapshot.plugins.find((item) => item.info.id === id);
      if (!plugin) {
        const problem = snapshot.packageErrors.find((item) => item.id === id);
        throw new PluginError(
          "invalid-input",
          problem?.error ?? `Plugin ${id} was installed but did not load.`,
        );
      }
      return { plugin, unmet };
    }),
  );

  app.post(
    `${base}/fetch`,
    handle(async (c): Promise<PluginFetchResponse> => {
      const input = await readBody(c, SMALL_BODY);
      const fetched = await fetchPluginPackage(
        parsePackageSource(input.source),
        {
          relativeTo: parsePackageOrigin(input.relativeTo),
          signal: c.req.raw.signal,
        },
      );
      return {
        manifest: fetched.upload.manifest,
        files: fetched.files,
        totalBytes: fetched.upload.totalBytes,
        origin: fetched.origin,
      };
    }),
  );

  /* -------------------------------------------------------------- */
  /* Events                                                         */
  /* -------------------------------------------------------------- */

  app.get(
    `${base}/events`,
    handle(
      (c, host): Promise<PluginEventsResponse> =>
        waitForPluginClientEvents(
          host,
          c.req.query("since"),
          waitParam(c.req.query("waitMs")),
        ),
    ),
  );

  /* -------------------------------------------------------------- */
  /* Service calls and jobs                                         */
  /* -------------------------------------------------------------- */

  app.post(
    `${base}/services/:service/:method`,
    handle(async (c, host) => {
      const service = param(c, "service");
      const method = param(c, "method");
      if (!method || method.length > 128)
        throw new PluginError("invalid-input", "Invalid service method.");
      const input = await readBody(
        c,
        service === "ai" && method === "send" ? AI_SEND_BODY : CALL_BODY,
      );
      const pluginId = input.pluginId ?? null;
      if (pluginId !== null && typeof pluginId !== "string")
        throw new PluginError("invalid-input", "pluginId must be text.");
      sweepJobs();
      if (jobs.size >= PLUGIN_MAX_CALL_JOBS)
        throw new PluginError("busy", "Too many service calls are running.");
      const controller = new AbortController();
      const job: CallJob = {
        controller,
        outcome: null,
        settled: Promise.resolve(),
        touchedAt: now(),
      };
      const settle = (outcome: PluginJobResponse) => {
        if (job.outcome) return;
        job.outcome = outcome;
        job.touchedAt = now();
      };
      job.settled = host.services
        .callExposed(
          service,
          method,
          input.params,
          { kind: "browser", pluginId },
          controller.signal,
        )
        .then(
          (result) => settle({ done: true, result: result ?? null }),
          (error) => {
            const body = pluginErrorBody(error);
            settle({ done: true, error: body.error, code: body.code });
          },
        );
      // A caller behind a relay with a shorter timeout asks for less.
      const timer = delay(
        Math.min(waitParam(c.req.query("waitMs"), callWaitMs), callWaitMs),
      );
      await Promise.race([job.settled, timer.promise]);
      timer.cancel();
      const outcome = job.outcome as PluginJobResponse | null;
      if (outcome && "result" in outcome)
        return { done: true, result: outcome.result };
      if (outcome && "error" in outcome)
        return c.json(
          { error: outcome.error, code: outcome.code },
          pluginErrorStatus(
            new PluginError(outcome.code, outcome.error),
          ) as 400,
        );
      const jobId = randomUUID();
      jobs.set(jobId, job);
      return c.json(
        { done: false, jobId } satisfies PluginServiceCallResponse,
        202,
      );
    }),
  );

  app.get(
    `${base}/jobs/:jobId`,
    handle(async (c): Promise<PluginJobResponse> => {
      const job = liveJob(param(c, "jobId"));
      const waitMs = waitParam(c.req.query("waitMs"));
      if (!job.outcome && waitMs > 0) {
        const timer = delay(waitMs);
        await Promise.race([job.settled, timer.promise]);
        timer.cancel();
      }
      if (!job.outcome) job.touchedAt = now();
      return job.outcome ?? { done: false };
    }),
  );

  app.delete(
    `${base}/jobs/:jobId`,
    handle((c) => {
      const job = liveJob(param(c, "jobId"));
      if (!job.outcome) {
        const error = new PluginError("canceled", "The call was canceled.");
        job.outcome = { done: true, error: error.message, code: error.code };
        job.touchedAt = now();
        job.controller.abort(error);
      }
      return { ok: true };
    }),
  );

  /* -------------------------------------------------------------- */
  /* First message                                                  */
  /* -------------------------------------------------------------- */

  app.post(
    `${base}/first-message`,
    handle(async (c) => {
      const input = await readBody(c, FIRST_MESSAGE_BODY);
      return deps.firstMessage.start(
        input as unknown as FirstMessageStartRequest,
      );
    }),
  );
  app.get(
    `${base}/first-message/:jobId`,
    handle((c) => deps.firstMessage.read(param(c, "jobId"))),
  );
  app.post(
    `${base}/first-message/:jobId/cancel`,
    handle((c) => deps.firstMessage.cancel(param(c, "jobId"))),
  );

  /* -------------------------------------------------------------- */
  /* Per plugin                                                     */
  /* -------------------------------------------------------------- */

  app.delete(
    `${base}/:id`,
    handle(async (c, host) => {
      const id = param(c, "id");
      const entry = host.entry(id);
      if (entry?.source === "builtin")
        throw new PluginError(
          "not-permitted",
          "Built-in plugins are shipped with Codex Deck and cannot be uninstalled.",
        );
      const global = entry?.scope === "global" && host.globalDeckDir !== null;
      // Known before the rescan forgets the plugin and its scope.
      const statuses = new PluginUiStore(host.dataRootOf(id), host.bus);
      await uninstallPluginPackage({
        deckDir: global ? host.globalDeckDir! : deps.deckDir,
        id,
        registry: global ? host.globalRegistry! : host.registry,
        loader: global ? host.globalLoader! : host.loader,
        stop: async () => {
          await host.rescanPackages();
          // Browsers drop the plugin's status tips before its data goes.
          await statuses.clearStatuses(id).catch(() => undefined);
        },
      });
      // Each home's choice to disable it goes with it.
      if (global)
        for (const home of deps.homes?.() ?? []) {
          const file = join(home.path, "codex-deck", "plugin-registry.json");
          if (await exists(file))
            await new PluginRegistry(file).remove(id).catch(() => undefined);
        }
      await host.registry.remove(id).catch(() => undefined);
      host.logs.clear(id);
      return { ok: true };
    }),
  );

  app.get(
    `${base}/patches`,
    handle(
      async (_c, host): Promise<PluginPatchesResponse> => ({
        files: await host.readPatches(),
      }),
    ),
  );

  app.put(
    `${base}/patches`,
    handle(async (c, host): Promise<PluginPatchesResponse> => {
      const input = await readBody(c, CONFIG_BODY);
      if (typeof input.text !== "string" || typeof input.rev !== "string")
        throw new PluginError("invalid-input", "text and rev are required.");
      await host.writePatch(parseScope(input.scope), input.text, input.rev);
      return { files: await host.readPatches() };
    }),
  );

  app.post(
    `${base}/:id/replacement`,
    handle(async (c, host) => {
      const input = await readBody(c, SMALL_BODY);
      if (input.with !== null && typeof input.with !== "string")
        throw new PluginError(
          "invalid-input",
          "with must be a plugin id or null.",
        );
      await host.setReplacement(param(c, "id"), input.with);
      return { ok: true };
    }),
  );

  app.post(
    `${base}/:id/enabled`,
    handle(async (c, host) => {
      const input = await readBody(c, SMALL_BODY);
      const scope = parseScope(input.scope);
      const alsoEnable = input.alsoEnable;
      if (
        alsoEnable !== undefined &&
        (!Array.isArray(alsoEnable) ||
          alsoEnable.length > 64 ||
          alsoEnable.some((id) => typeof id !== "string"))
      )
        throw new PluginError(
          "invalid-input",
          "alsoEnable must be a list of plugin ids.",
        );
      await host.setEnabled(
        param(c, "id"),
        requireBoolean(input, "enabled"),
        (alsoEnable as string[] | undefined) ?? [],
        scope,
      );
      return { ok: true };
    }),
  );

  // Agent homes and chat providers are served by the main home's host, so
  // pages send this to the main home.
  app.post(
    `${base}/:id/homes`,
    handle(async (c, host) => {
      const input = await readBody(c, SMALL_BODY);
      const kind = input.kind;
      if (kind !== "agent" && kind !== "chat")
        throw new PluginError(
          "invalid-input",
          'kind must be "agent" or "chat".',
        );
      await host.setHomeEnabled(
        param(c, "id"),
        kind,
        requireBoolean(input, "enabled"),
      );
      return { ok: true };
    }),
  );

  app.post(
    `${base}/:id/restart`,
    handle(async (c, host) => {
      await host.restart(param(c, "id"));
      return { ok: true };
    }),
  );

  app.get(
    `${base}/:id/logs`,
    handle((c, host): PluginLogsResponse => {
      const after = Number(c.req.query("after") ?? 0);
      return host.logs.list(
        param(c, "id"),
        Number.isSafeInteger(after) && after > 0 ? after : 0,
      );
    }),
  );

  app.get(
    `${base}/:id/source`,
    handle(
      async (
        c,
        host,
      ): Promise<PluginSourceResponse | PluginSourceFileResponse> => {
        const record = requirePackage(host, param(c, "id"));
        const path = c.req.query("path");
        if (path === undefined) {
          const files = await Promise.all(
            record.files.map(async (file) => ({
              path: file,
              size: await stat(join(record.dir, ...file.split("/"))).then(
                (info) => info.size,
                () => 0,
              ),
            })),
          );
          return { manifest: record.manifest, files };
        }
        if (!record.files.includes(path))
          throw new PluginError(
            "not-found",
            `Package file "${path}" was not found.`,
          );
        const size = await stat(join(record.dir, ...path.split("/"))).then(
          (info) => info.size,
          () => 0,
        );
        if (size > PLUGIN_SOURCE_TEXT_MAX_BYTES)
          throw new PluginError(
            "invalid-input",
            `"${path}" is larger than ${PLUGIN_SOURCE_TEXT_MAX_BYTES / 1024 / 1024} MiB.`,
          );
        const { base64 } = await host
          .loaderOf(record.id)
          .readAsset(record, path);
        const bytes = Buffer.from(base64, "base64");
        if (bytes.byteLength > PLUGIN_SOURCE_TEXT_MAX_BYTES)
          throw new PluginError(
            "invalid-input",
            `"${path}" is larger than ${PLUGIN_SOURCE_TEXT_MAX_BYTES / 1024 / 1024} MiB.`,
          );
        let text: string;
        try {
          text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        } catch {
          throw new PluginError(
            "invalid-input",
            `"${path}" is not a text file.`,
          );
        }
        return { path, text };
      },
    ),
  );

  app.get(
    `${base}/:id/config`,
    handle(
      async (c, host): Promise<PluginConfigBody> => ({
        config: await host.getConfig(param(c, "id")),
      }),
    ),
  );
  app.put(
    `${base}/:id/config`,
    handle(async (c, host): Promise<PluginConfigBody> => {
      const id = param(c, "id");
      const input = await readBody(c, CONFIG_BODY);
      if (!("config" in input))
        throw new PluginError("invalid-input", "config is required.");
      await host.setConfig(
        id,
        (input.config ?? null) as Json | null,
        input.expectedConfig as Json | undefined,
      );
      return { config: await host.getConfig(id) };
    }),
  );

  app.get(
    `${base}/:id/secrets`,
    handle(async (c, host): Promise<PluginSecretsResponse> => {
      const id = param(c, "id");
      requirePlugin(host, id);
      return { names: await secretsOf(host, id).names() };
    }),
  );
  app.put(
    `${base}/:id/secrets`,
    handle(async (c, host): Promise<PluginSecretsResponse> => {
      const id = param(c, "id");
      requirePlugin(host, id);
      const input = await readBody(c, SECRETS_BODY);
      if (!isObject(input.secrets))
        throw new PluginError(
          "invalid-input",
          "secrets must map names to text or null.",
        );
      const entries = Object.entries(input.secrets);
      for (const [, value] of entries)
        if (value !== null && typeof value !== "string")
          throw new PluginError(
            "invalid-input",
            "Secret values must be text or null.",
          );
      const secrets = secretsOf(host, id);
      for (const [name, value] of entries)
        await secrets.set(name, value as string | null);
      return { names: await secrets.names() };
    }),
  );

  app.post(
    `${base}/:id/toggle`,
    handle(async (c, host) => {
      const id = param(c, "id");
      requirePlugin(host, id);
      const input = await readBody(c, SMALL_BODY);
      const threadId = requireText(input, "threadId");
      const enabled = requireBoolean(input, "enabled");
      // A toggle counts as a manual action: it invalidates pending automation.
      ingestOf().manualAction(threadId, PLUGIN_TOGGLE_ACTION);
      await host.ui.setToggle(id, threadId, enabled);
      return { ok: true };
    }),
  );

  app.post(
    `${base}/:id/status-action`,
    handle(async (c, host) => {
      const id = param(c, "id");
      requirePlugin(host, id);
      const input = await readBody(c, SMALL_BODY);
      const threadId = requireText(input, "threadId");
      const actionId = requireText(input, "actionId", 128);
      host.bus.publish(
        "ui/status-action",
        { threadId, actionId },
        { threadId, to: id, client: false },
      );
      return { ok: true };
    }),
  );

  app.get(
    `${base}/:id/client`,
    handle(async (c, host): Promise<PluginClientModuleResponse> => {
      const id = param(c, "id");
      const record = requirePackage(host, id);
      const client = await host.loaderOf(id).readClient(record);
      if (!client)
        throw new PluginError(
          "not-found",
          `Plugin ${id} has no client module.`,
        );
      return client;
    }),
  );

  app.get(
    `${base}/:id/assets/:path{.+}`,
    handle(async (c, host): Promise<PluginAssetResponse> => {
      const record = requirePackage(host, param(c, "id"));
      const path = param(c, "path");
      if (path === PLUGIN_MANIFEST_FILE || !record.files.includes(path))
        throw new PluginError(
          "not-found",
          `Package file "${path}" was not found.`,
        );
      return host.loaderOf(record.id).readAsset(record, path);
    }),
  );

  const forward = handle(async (c, host) => {
    const id = param(c, "id");
    const url = new URL(c.req.url);
    const prefix = `${base}/${encodeURIComponent(id)}/routes`;
    const index = url.pathname.indexOf(prefix);
    let rest =
      index >= 0 ? url.pathname.slice(index + prefix.length) : url.pathname;
    if (!rest.startsWith("/")) rest = `/${rest}`;
    url.pathname = rest;
    const method = c.req.method;
    const hasBody = method !== "GET" && method !== "HEAD";
    const headers = new Headers(c.req.raw.headers);
    headers.delete("content-length");
    const request = new Request(url, {
      method,
      headers,
      body: hasBody ? await c.req.raw.arrayBuffer() : undefined,
      signal: c.req.raw.signal,
    });
    return host.fetchRoute(id, request);
  });
  app.all(`${base}/:id/routes`, forward);
  app.all(`${base}/:id/routes/*`, forward);
}
