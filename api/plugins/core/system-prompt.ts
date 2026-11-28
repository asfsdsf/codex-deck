/**
 * `systemPrompt`: the base instructions Codex would give a new session.
 *
 * Codex has no API that returns them, so read-only sources are tried in turn:
 *   1. `codex debug prompt-input`, which renders a session's model input
 *      without sending anything (newer models record the base instructions
 *      in history, and config overrides apply);
 *   2. the newest rollout whose base instructions came from the model's own
 *      catalog (provenance "model", never ones a plugin replaced);
 *   3. `codex debug models`, when the catalog entry has no template variables.
 */
import { execFile } from "node:child_process";
import { readdir, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { readRolloutPrefix } from "../../rollout-files";
import { PluginError, toPluginError } from "../errors";
import type { PluginContext } from "../types";
import { configVersion, readConfigToml, topLevelTomlString } from "./state-db";
import type {
  CoreDeps,
  CoreProcessRunner,
  SystemPromptBase,
  SystemPromptService,
} from "./types";
import { record } from "./util";

export const SYSTEM_PROMPT_CACHE_MS = 10 * 60_000;
export const DEFAULT_CLI_TIMEOUT_MS = 30_000;
const CACHE_LIMIT = 32;
const MAX_ROLLOUTS = 400;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const BASE_KIND = "model.base_instructions";
const MODEL = /^[A-Za-z0-9._:/@+-]{1,200}$/;

/** `execFile`; stderr's last lines become the error message. */
export const runProcess: CoreProcessRunner = ({
  command,
  args,
  cwd,
  env,
  signal,
}) =>
  new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { cwd, env, signal, maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true },
      (error, stdout, stderr) => {
        if (!error) return resolve({ stdout: String(stdout) });
        const detail = String(stderr || error.message)
          .trim()
          .split("\n")
          .slice(-2)
          .join(" ")
          .slice(0, 300);
        const failure = new Error(detail || error.message);
        failure.name = error.name;
        reject(failure);
      },
    );
  });

/** The system prompt item Codex records in history for newer models. */
export function baseInstructionsFromPromptInput(value: unknown): string | null {
  for (const item of Array.isArray(value) ? value : []) {
    const kinds = (
      item as {
        internal_chat_message_metadata_passthrough?: {
          content_item_kinds?: unknown;
        };
      }
    )?.internal_chat_message_metadata_passthrough?.content_item_kinds;
    if (
      (item as { role?: unknown })?.role !== "developer" ||
      !Array.isArray(kinds) ||
      kinds.length !== 1 ||
      kinds[0] !== BASE_KIND
    )
      continue;
    const content = (item as { content?: unknown }).content;
    const text = (Array.isArray(content) ? content : [])
      .map((part) =>
        typeof (part as { text?: unknown })?.text === "string"
          ? (part as { text: string }).text
          : "",
      )
      .join("");
    if (text.trim()) return text;
  }
  return null;
}

/** Catalog base instructions usable as-is (no template variables). */
export function baseInstructionsFromCatalog(
  value: unknown,
  model: string,
): string | null {
  const models = Array.isArray(value)
    ? value
    : ((value as { models?: unknown })?.models ?? []);
  if (!Array.isArray(models)) return null;
  const entry = models.find(
    (item) => (item as { slug?: unknown })?.slug === model,
  ) as
    | {
        base_instructions?: unknown;
        model_messages?: { instructions_variables?: unknown };
      }
    | undefined;
  const text = entry?.base_instructions;
  const variables = entry?.model_messages?.instructions_variables;
  const hasVariables =
    !!variables &&
    (Array.isArray(variables)
      ? variables.length > 0
      : typeof variables === "object" && Object.keys(variables).length > 0);
  if (typeof text !== "string" || !text.trim() || hasVariables) return null;
  return text.includes("{{") ? null : text;
}

/** The first line of a rollout (its `session_meta`), plain or compressed. */
async function firstLine(path: string): Promise<string | null> {
  for (const bytes of [256 * 1024, 4 * 1024 * 1024]) {
    const prefix = await readRolloutPrefix(path, bytes);
    const newline = prefix.indexOf(0x0a);
    if (newline >= 0) return prefix.subarray(0, newline).toString("utf8");
    if (prefix.length < bytes) return prefix.toString("utf8") || null;
  }
  return null;
}

/** Abort a pending promise when `signal` fires, even if it ignores it. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

interface Attempt {
  cli: boolean;
  source: SystemPromptBase["source"];
  read(): Promise<{ text: string; model: string | null } | null>;
}

export class SystemPromptSource {
  private readonly cache = new Map<
    string,
    { at: number; value: SystemPromptBase }
  >();
  private readonly pending = new Map<string, Promise<SystemPromptBase>>();

  constructor(
    private readonly ctx: PluginContext,
    private readonly deps: Pick<CoreDeps, "cli">,
    private readonly now: () => number = Date.now,
  ) {}

  service(): SystemPromptService {
    return {
      base: (input, options) => this.base(input, options?.signal),
    };
  }

  private get home(): string {
    return this.ctx.home.path;
  }

  async base(
    input: unknown = {},
    signal?: AbortSignal,
  ): Promise<SystemPromptBase> {
    const params =
      input === undefined || input === null ? {} : record(input, "input");
    const model = params.model ?? null;
    if (model !== null && (typeof model !== "string" || !MODEL.test(model)))
      throw new PluginError("invalid-input", "model must be a model slug.");
    const cwd = params.cwd ?? null;
    if (cwd !== null && typeof cwd !== "string")
      throw new PluginError("invalid-input", "cwd must be a string.");

    const resolvedModel =
      model ?? topLevelTomlString(await readConfigToml(this.home), "model");
    const workdir =
      cwd &&
      isAbsolute(cwd) &&
      (await stat(cwd).catch(() => null))?.isDirectory()
        ? cwd
        : this.home;
    const key = JSON.stringify([
      resolvedModel,
      workdir,
      await configVersion(this.home),
    ]);
    const cached = this.cache.get(key);
    if (cached && this.now() - cached.at < SYSTEM_PROMPT_CACHE_MS)
      return { ...cached.value };
    let task = this.pending.get(key);
    if (!task) {
      task = this.resolve(resolvedModel, workdir).then((value) => {
        this.cache.delete(key);
        this.cache.set(key, { at: this.now(), value });
        while (this.cache.size > CACHE_LIMIT) {
          const oldest = this.cache.keys().next().value;
          if (oldest === undefined) break;
          this.cache.delete(oldest);
        }
        return value;
      });
      this.pending.set(key, task);
      void task
        .finally(() => {
          if (this.pending.get(key) === task) this.pending.delete(key);
        })
        .catch(() => {});
    }
    const value = await (signal ? abortable(task, signal) : task).catch(
      (error: unknown) => {
        if (signal?.aborted)
          throw new PluginError("canceled", "The request was canceled.");
        throw error;
      },
    );
    return { ...value };
  }

  private async resolve(
    model: string | null,
    cwd: string,
  ): Promise<SystemPromptBase> {
    const attempts: Attempt[] = [
      {
        cli: true,
        source: "cli",
        read: async () => {
          const args = ["debug", "prompt-input"];
          if (model) args.push("-c", `model=${JSON.stringify(model)}`);
          args.push(".");
          const text = baseInstructionsFromPromptInput(
            this.json(await this.run(args, cwd), args),
          );
          return text ? { text, model } : null;
        },
      },
      { cli: false, source: "rollout", read: () => this.fromRollouts(model) },
      {
        cli: true,
        source: "cli",
        read: async () => {
          if (!model) return null;
          const args = ["debug", "models"];
          const text = baseInstructionsFromCatalog(
            this.json(await this.run(args, this.home), args),
            model,
          );
          return text ? { text, model } : null;
        },
      },
    ];
    const failures: PluginError[] = [];
    for (const attempt of attempts) {
      // A CLI that hung once is not run again for the same request.
      if (attempt.cli && failures.some((error) => error.code === "timeout"))
        continue;
      try {
        const found = await attempt.read();
        if (found)
          return {
            text: found.text,
            model: found.model,
            source: attempt.source,
          };
      } catch (error) {
        const failure = toPluginError(error, "upstream");
        if (failure.code === "canceled") throw failure;
        failures.push(failure);
      }
    }
    const code = failures.some((error) => error.code === "timeout")
      ? "timeout"
      : failures.some((error) => error.code === "upstream")
        ? "upstream"
        : "not-found";
    const detail = failures.map((error) => error.message).join("; ");
    throw new PluginError(
      code,
      `The base instructions for ${model ?? "the default model"} are unavailable. ${
        detail || "Start one session with this model, then try again."
      }`,
    );
  }

  private json(stdout: string, args: string[]): unknown {
    try {
      return JSON.parse(stdout);
    } catch {
      throw new PluginError(
        "upstream",
        `codex ${args.slice(0, 2).join(" ")} printed no JSON.`,
      );
    }
  }

  /** Run a read-only Codex CLI command in this home. */
  private async run(args: string[], cwd: string): Promise<string> {
    const cli = this.deps.cli ?? {};
    const timeoutMs = cli.timeoutMs ?? DEFAULT_CLI_TIMEOUT_MS;
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = AbortSignal.any([this.ctx.signal, timeout]);
    const name = `codex ${args.slice(0, 2).join(" ")}`;
    try {
      const { stdout } = await abortable(
        (cli.run ?? runProcess)({
          command:
            cli.codexPath?.() || process.env.CODEX_CLI_PATH?.trim() || "codex",
          args,
          cwd,
          env: { ...process.env, ...cli.env?.(), CODEX_HOME: this.home },
          signal,
        }),
        signal,
      );
      return String(stdout);
    } catch (error) {
      if (timeout.aborted)
        throw new PluginError(
          "timeout",
          `${name} did not finish within ${Math.ceil(timeoutMs / 1000)} s.`,
        );
      if (this.ctx.signal.aborted)
        throw new PluginError("canceled", "The core plugin stopped.");
      throw new PluginError(
        "upstream",
        `${name} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Newest rollouts first: `sessions/<year>/<month>/<day>/rollout-*`. */
  private async fromRollouts(
    model: string | null,
  ): Promise<{ text: string; model: string | null } | null> {
    const files: string[] = [];
    const descend = async (directory: string, depth: number) => {
      const entries = (
        await readdir(directory, { withFileTypes: true }).catch(() => [])
      ).sort((left, right) => right.name.localeCompare(left.name));
      for (const entry of entries) {
        if (files.length >= MAX_ROLLOUTS) return;
        const path = join(directory, entry.name);
        if (entry.isDirectory() && depth < 3) await descend(path, depth + 1);
        else if (
          entry.isFile() &&
          entry.name.startsWith("rollout-") &&
          /\.jsonl(?:\.zst)?$/.test(entry.name)
        )
          files.push(path);
      }
    };
    await descend(join(this.home, "sessions"), 0);
    for (const path of files) {
      if (this.ctx.signal.aborted)
        throw new PluginError("canceled", "The core plugin stopped.");
      const line = await firstLine(path).catch(() => null);
      if (!line) continue;
      let meta: unknown;
      try {
        meta = (JSON.parse(line) as { payload?: unknown })?.payload;
      } catch {
        continue;
      }
      const base = (
        meta as {
          base_instructions?: {
            text?: unknown;
            provenance?: { type?: unknown; model?: unknown };
          };
        }
      )?.base_instructions;
      const provenance = base?.provenance;
      if (provenance?.type !== "model") continue;
      if (model && provenance.model !== model) continue;
      if (typeof base?.text === "string" && base.text.trim())
        return {
          text: base.text,
          model:
            model ??
            (typeof provenance.model === "string" ? provenance.model : null),
        };
    }
    return null;
  }
}
