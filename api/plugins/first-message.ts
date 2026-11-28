/**
 * First-message jobs: run the "session/before-first-message" transform chain
 * in the background while the browser shows which plugin is working, then
 * hand the result to the send route exactly once.
 *
 * The browser only names a job; developer context and base instructions are
 * taken from the job on the server when the message is sent (`claim`).
 */
import { randomUUID } from "node:crypto";
import { PluginError, toPluginError } from "./errors";
import type { PluginHost } from "./host";
import type {
  FirstMessageJobResponse,
  FirstMessageResult,
  FirstMessageStartRequest,
  FirstMessageStartResponse,
} from "./http-types";
import type { FirstMessageDraft } from "./types";

export const FIRST_MESSAGE_EVENT = "session/before-first-message";
export const FIRST_MESSAGE_JOB_TTL_MS = 5 * 60 * 1000;
export const FIRST_MESSAGE_MAX_JOBS = 128;
export const FIRST_MESSAGE_MAX_INPUT_BYTES = 256 * 1024;
export const FIRST_MESSAGE_MAX_TEXT_BYTES = 512 * 1024;
export const FIRST_MESSAGE_MAX_CONTEXT_BYTES = 64 * 1024;
export const FIRST_MESSAGE_MAX_CONTEXT_ITEMS = 32;
export const FIRST_MESSAGE_MAX_INSTRUCTIONS_BYTES = 512 * 1024;

export interface FirstMessageJobsOptions {
  now?: () => number;
  /** Jobs are forgotten this long after they start (default 5 minutes). */
  ttlMs?: number;
  maxJobs?: number;
}

interface Job {
  id: string;
  threadId: string;
  startedAt: number;
  state: FirstMessageJobResponse["state"];
  step: { pluginId: string; label: string | null } | null;
  progress: string | null;
  result: FirstMessageResult | null;
  error: string | null;
  claimed: boolean;
  abort: AbortController;
}

const bytes = (value: string) => Buffer.byteLength(value, "utf8");

function optionalText(value: unknown, field: string, max: number) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string")
    throw new PluginError("invalid-input", `${field} must be text or null.`);
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

function count(value: unknown, field: string): number {
  if (value === undefined || value === null) return 0;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0)
    throw new PluginError(
      "invalid-input",
      `${field} must be a nonnegative integer.`,
    );
  return value;
}

/** Validate a start request and build the initial draft. */
export function parseFirstMessageRequest(input: unknown): FirstMessageDraft {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new PluginError("invalid-input", "Expected a first-message request.");
  const source = input as Record<string, unknown>;
  const threadId =
    typeof source.threadId === "string" ? source.threadId.trim() : "";
  if (!threadId || threadId.length > 256)
    throw new PluginError("invalid-input", "threadId is required.");
  if (
    typeof source.text !== "string" ||
    !source.text.trim() ||
    bytes(source.text) > FIRST_MESSAGE_MAX_INPUT_BYTES
  )
    throw new PluginError(
      "invalid-input",
      `text is required and must be at most ${FIRST_MESSAGE_MAX_INPUT_BYTES / 1024} KiB.`,
    );
  return {
    threadId,
    cwd: optionalText(source.cwd, "cwd", 4096),
    model: optionalText(source.model, "model", 200),
    effort: optionalText(source.effort, "effort", 64),
    mode: optionalText(source.mode, "mode", 64),
    text: source.text,
    originalText: source.text,
    imageCount: count(source.imageCount, "imageCount"),
    audioCount: count(source.audioCount, "audioCount"),
    context: [],
    baseInstructions: null,
  };
}

/** Check the chain's final draft; throws `invalid-input` naming the bad field. */
export function toFirstMessageResult(
  value: unknown,
  applied: string[],
): FirstMessageResult {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new PluginError(
      "invalid-input",
      "A first-message transform returned something other than the draft.",
    );
  const draft = value as Partial<FirstMessageDraft>;
  if (
    typeof draft.text !== "string" ||
    !draft.text.trim() ||
    bytes(draft.text) > FIRST_MESSAGE_MAX_TEXT_BYTES
  )
    throw new PluginError(
      "invalid-input",
      `A first-message transform returned invalid text (nonempty, at most ${FIRST_MESSAGE_MAX_TEXT_BYTES / 1024} KiB).`,
    );
  const rawContext = draft.context ?? [];
  if (
    !Array.isArray(rawContext) ||
    rawContext.some((item) => typeof item !== "string")
  )
    throw new PluginError(
      "invalid-input",
      "A first-message transform returned invalid context (a list of strings).",
    );
  const context = rawContext
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  if (
    context.length > FIRST_MESSAGE_MAX_CONTEXT_ITEMS ||
    context.some((item) => bytes(item) > FIRST_MESSAGE_MAX_CONTEXT_BYTES)
  )
    throw new PluginError(
      "invalid-input",
      `A first-message transform returned too much context (at most ${FIRST_MESSAGE_MAX_CONTEXT_ITEMS} items of ${FIRST_MESSAGE_MAX_CONTEXT_BYTES / 1024} KiB).`,
    );
  const instructions = draft.baseInstructions ?? null;
  if (
    instructions !== null &&
    (typeof instructions !== "string" ||
      !instructions.trim() ||
      bytes(instructions) > FIRST_MESSAGE_MAX_INSTRUCTIONS_BYTES)
  )
    throw new PluginError(
      "invalid-input",
      `A first-message transform returned invalid base instructions (nonempty, at most ${FIRST_MESSAGE_MAX_INSTRUCTIONS_BYTES / 1024} KiB).`,
    );
  return {
    text: draft.text,
    context,
    baseInstructions: instructions,
    applied: [...applied],
  };
}

/** Background runs of the first-message transform chain, one per send. */
export class FirstMessageJobs {
  private jobs = new Map<string, Job>();
  private readonly resolveHost: () => PluginHost;
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly maxJobs: number;

  constructor(
    host: PluginHost | (() => PluginHost),
    options: FirstMessageJobsOptions = {},
  ) {
    if (typeof host === "function") this.resolveHost = host;
    else {
      const value = host;
      this.resolveHost = () => value;
    }
    this.now = options.now ?? Date.now;
    this.ttlMs = options.ttlMs ?? FIRST_MESSAGE_JOB_TTL_MS;
    this.maxJobs = options.maxJobs ?? FIRST_MESSAGE_MAX_JOBS;
  }

  /** The transform chain in run order. */
  chain(): FirstMessageStartResponse["chain"] {
    return this.resolveHost()
      .bus.chain(FIRST_MESSAGE_EVENT, "transform")
      .map(({ pluginId, label }) => ({ pluginId, label }));
  }

  start(request: FirstMessageStartRequest): FirstMessageStartResponse {
    const draft = parseFirstMessageRequest(request);
    const bus = this.resolveHost().bus;
    const chain = this.chain();
    if (!chain.length) return { jobId: null, chain: [] };
    this.sweep();
    if (this.jobs.size >= this.maxJobs)
      throw new PluginError("busy", "Too many pending first-message jobs.");
    const job: Job = {
      id: randomUUID(),
      threadId: draft.threadId,
      startedAt: this.now(),
      state: "running",
      step: chain[0],
      progress: null,
      result: null,
      error: null,
      claimed: false,
      abort: new AbortController(),
    };
    this.jobs.set(job.id, job);
    const signal = job.abort.signal;
    void bus
      .transform(FIRST_MESSAGE_EVENT, draft, {
        signal,
        onStep: (step) => {
          if (job.state !== "running") return;
          job.step = { pluginId: step.pluginId, label: step.label };
          job.progress = null;
        },
        onProgress: (info) => {
          if (job.state !== "running") return;
          job.step = { pluginId: info.pluginId, label: info.label };
          job.progress = info.detail.slice(0, 2000);
        },
      })
      .then(({ value, applied }) => {
        if (job.state !== "running") return;
        job.result = toFirstMessageResult(value, applied);
        job.state = "done";
      })
      .catch((error) => {
        if (job.state !== "running") return;
        if (signal.aborted) job.state = "canceled";
        else {
          job.state = "failed";
          job.error = toPluginError(error).message;
        }
      })
      .finally(() => {
        job.step = null;
        job.progress = null;
      });
    return { jobId: job.id, chain };
  }

  read(jobId: string): FirstMessageJobResponse {
    const job = this.live(jobId);
    if (!job)
      throw new PluginError(
        "not-found",
        "The first-message job expired or was not found.",
      );
    return this.format(job);
  }

  /** Cancel a running job (aborting the current listener). Unknown jobs read as canceled. */
  cancel(jobId: string): FirstMessageJobResponse {
    const job = this.live(jobId);
    if (!job)
      return {
        state: "canceled",
        step: null,
        progress: null,
        result: null,
        error: null,
      };
    if (job.state === "running") {
      job.state = "canceled";
      job.step = null;
      job.progress = null;
      job.abort.abort(
        new PluginError("canceled", "The first-message job was canceled."),
      );
    }
    return this.format(job);
  }

  /**
   * The send route takes a finished job's result once, for the thread it was
   * started for. Anything else (running, failed, canceled, expired, another
   * thread, already claimed) returns null.
   */
  claim(jobId: string, threadId: string): FirstMessageResult | null {
    const job = this.live(jobId);
    if (
      !job ||
      job.state !== "done" ||
      job.claimed ||
      job.threadId !== threadId ||
      !job.result
    )
      return null;
    job.claimed = true;
    return job.result;
  }

  /** Abort every running job (server shutdown). */
  dispose(): void {
    for (const job of this.jobs.values())
      if (job.state === "running") {
        job.state = "canceled";
        job.abort.abort(new PluginError("canceled", "Codex Deck stopped."));
      }
    this.jobs.clear();
  }

  private live(jobId: string): Job | null {
    this.sweep();
    return (typeof jobId === "string" && this.jobs.get(jobId)) || null;
  }

  private sweep(): void {
    const cutoff = this.now() - this.ttlMs;
    for (const [id, job] of this.jobs) {
      if (job.startedAt > cutoff) continue;
      if (job.state === "running") {
        job.state = "canceled";
        job.abort.abort(
          new PluginError("timeout", "The first-message job expired."),
        );
      }
      this.jobs.delete(id);
    }
  }

  private format(job: Job): FirstMessageJobResponse {
    return {
      state: job.state,
      step: job.state === "running" ? job.step : null,
      progress: job.state === "running" ? job.progress : null,
      result: job.state === "done" ? job.result : null,
      error: job.state === "failed" ? job.error : null,
    };
  }
}
