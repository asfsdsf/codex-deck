/**
 * Browser calls to `expose`d plugin service methods. A call that outlives
 * the server's wait (25 s) turns into a job, which is long-polled until it
 * finishes; aborting the call cancels the job.
 */
import type { PluginErrorCode } from "../../plugin-sdk";
import type {
  PluginJobResponse,
  PluginServiceCallRequest,
  PluginServiceCallResponse,
} from "../../api/plugins/http-types";

/** Server wait per job poll; below the remote relay's 35 s timeout. */
export const PLUGIN_JOB_WAIT_MS = 20_000;
const MAX_POLL_FAILURES = 3;
const POLL_RETRY_MS = 1_000;

export interface PluginServiceTransport {
  startServiceCall(
    service: string,
    method: string,
    request: PluginServiceCallRequest,
    signal?: AbortSignal,
  ): Promise<PluginServiceCallResponse>;
  readJob(
    jobId: string,
    waitMs: number,
    signal?: AbortSignal,
  ): Promise<PluginJobResponse>;
  cancelJob(jobId: string): Promise<unknown>;
}

export interface PluginServiceCallInput {
  service: string;
  method: string;
  params?: unknown;
  /** The calling client module (caller identity on the server). */
  pluginId?: string | null;
  signal?: AbortSignal;
  /** Defaults to PLUGIN_JOB_WAIT_MS. */
  waitMs?: number;
  /** Pause before retrying a failed job poll; defaults to 1 s. */
  retryMs?: number;
}

/** A service method failed on the server with a plugin error code. */
export class PluginServiceError extends Error {
  readonly code: PluginErrorCode;
  constructor(code: PluginErrorCode, message: string) {
    super(message);
    this.name = "PluginServiceError";
    this.code = code;
  }
}

function abortReason(signal: AbortSignal): unknown {
  return (
    signal.reason ?? new DOMException("The call was aborted.", "AbortError")
  );
}

/** Settle with `promise`, or reject as soon as `signal` aborts. */
export function untilAborted<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortReason(signal));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortReason(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

async function pause(ms: number, signal?: AbortSignal): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const delay = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  try {
    await untilAborted(delay, signal);
  } finally {
    clearTimeout(timer);
  }
}

export async function callPluginService<T = unknown>(
  transport: PluginServiceTransport,
  input: PluginServiceCallInput,
): Promise<T> {
  const { signal } = input;
  signal?.throwIfAborted();
  const started = transport.startServiceCall(
    input.service,
    input.method,
    { params: input.params, pluginId: input.pluginId ?? null },
    signal,
  );
  let response: PluginServiceCallResponse;
  try {
    response = await untilAborted(started, signal);
  } catch (error) {
    // Aborted before the job id arrived: cancel it once it does.
    if (signal?.aborted)
      started.then(
        (late) => {
          if (!late.done) void transport.cancelJob(late.jobId).catch(() => {});
        },
        () => {},
      );
    throw error;
  }
  if (response.done) return response.result as T;

  const { jobId } = response;
  const cancel = () => {
    void transport.cancelJob(jobId).catch(() => {});
  };
  if (signal?.aborted) {
    cancel();
    throw abortReason(signal);
  }
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    let failures = 0;
    for (;;) {
      let job: PluginJobResponse;
      try {
        job = await untilAborted(
          transport.readJob(jobId, input.waitMs ?? PLUGIN_JOB_WAIT_MS, signal),
          signal,
        );
      } catch (error) {
        if (signal?.aborted || ++failures >= MAX_POLL_FAILURES) throw error;
        await pause(input.retryMs ?? POLL_RETRY_MS, signal);
        continue;
      }
      failures = 0;
      if (!job.done) continue;
      if ("error" in job) throw new PluginServiceError(job.code, job.error);
      return job.result as T;
    }
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}
