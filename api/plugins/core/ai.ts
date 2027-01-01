import { parseSessionCheckout } from "../../codex-worktree-git";
import { CodexWorkspaceError } from "../../codex-working-directory";
import { isChatImage } from "../../llm-messages";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { MAX_THREAD_CONTEXT_VALUE_BYTES } from "../../codex-thread-context";
import { PluginError, toPluginError } from "../errors";
import { withDirectoryLock } from "../fs-lock";
import type { PluginCaller, PluginContext } from "../types";
import { prependAiSourceContextChangeNote } from "./ai-context";
import { AiNative, type NativeHistory, type NativeSession } from "./ai-native";
import { homeKind } from "./bridge";
import type { CodexSessions } from "./codex-sessions";
import type {
  AiBinding,
  AiComposerOptions,
  AiReceipt,
  AiSendInput,
  AiService,
  AiSessionRef,
  AiSessionView,
  AiSourceContext,
  CoreDeps,
} from "./types";
import {
  canceledIfAborted,
  identifier,
  MAX_MESSAGE_LENGTH,
  pluginCaller,
  record,
  sha256,
} from "./util";

interface Submission {
  requestId: string;
  textHash: string;
  sentTextHash?: string;
  composerHash?: string;
  sourceContextHash?: string;
  turnIndex: number;
  turnId: string | null;
  pending: boolean;
}

function readOptionalContextText(
  value: unknown,
  label: string,
  maxLength: number,
): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.length > maxLength)
    throw new PluginError("invalid-input", `Invalid ${label}.`);
  const normalized = value.replace(/[\r\n]+/g, " ").trim();
  return normalized || null;
}

function readSourceContext(value: unknown): AiSourceContext | undefined {
  if (value === undefined) return undefined;
  const input = record(value, "sourceContext");
  const kind = input.homeKind;
  if (kind !== "codex" && kind !== "agent" && kind !== "chat")
    throw new PluginError(
      "invalid-input",
      "sourceContext.homeKind must be codex, agent or chat.",
    );
  const origin = identifier(input.origin, "sourceContext.origin", 512);
  const homeLabel = readOptionalContextText(
    input.homeLabel,
    "sourceContext.homeLabel",
    512,
  );
  const sessionId = readOptionalContextText(
    input.sessionId,
    "sourceContext.sessionId",
    8192,
  );
  const cwd = readOptionalContextText(input.cwd, "sourceContext.cwd", 8192);
  return {
    homeKind: kind,
    origin,
    ...(homeLabel ? { homeLabel } : {}),
    sessionId,
    ...(cwd ? { cwd } : {}),
  };
}

/** Validate capabilities before creating a thread. Only the browser composer
 * can attach media or choose interactive Codex permissions. */
function readComposer(
  caller: PluginCaller,
  homeId: string,
  options?: AiComposerOptions,
): AiComposerOptions | undefined {
  if (options === undefined) return;
  if (caller.kind !== "browser")
    throw new PluginError(
      "not-permitted",
      "Interactive controls require a browser.",
    );
  record(options, "composer");
  const kind = homeKind(homeId);
  const {
    model,
    effort,
    serviceTier,
    collaborationMode,
    permissionKey,
    attachments,
  } = options;
  let checkout: AiComposerOptions["checkout"];
  if (options.checkout !== undefined) {
    if (kind === "chat")
      throw new PluginError(
        "invalid-input",
        "Chat providers have no checkout.",
      );
    try {
      checkout = parseSessionCheckout(options.checkout);
    } catch (error) {
      if (error instanceof CodexWorkspaceError)
        throw new PluginError("invalid-input", error.message);
      throw error;
    }
  }
  let agentSelection: AiComposerOptions["agentSelection"];
  if (options.agentSelection !== undefined) {
    if (kind !== "agent")
      throw new PluginError(
        "invalid-input",
        "Choose an agent home for agent settings.",
      );
    const choice = record(options.agentSelection, "agentSelection");
    agentSelection = {};
    if (choice.model !== undefined)
      agentSelection.model = identifier(choice.model, "agentSelection.model");
    if (choice.effort !== undefined)
      agentSelection.effort =
        choice.effort === ""
          ? ""
          : identifier(choice.effort, "agentSelection.effort");
  }
  if (model !== undefined) identifier(model, "model");
  if (effort !== undefined) identifier(effort, "effort");
  if (kind === "agent" && (model || effort))
    throw new PluginError(
      "invalid-input",
      "Choose models in the agent's settings.",
    );
  if (
    kind !== "codex" &&
    (serviceTier !== undefined ||
      collaborationMode !== undefined ||
      permissionKey !== undefined)
  )
    throw new PluginError(
      "invalid-input",
      "These settings require a Codex home.",
    );
  if (serviceTier != null) identifier(serviceTier, "serviceTier");
  if (permissionKey !== undefined) identifier(permissionKey, "permissionKey");
  if (collaborationMode != null) {
    record(collaborationMode, "collaborationMode");
    identifier(collaborationMode.mode, "mode");
  }
  if (
    attachments !== undefined &&
    (!Array.isArray(attachments) ||
      attachments.some(
        (url) =>
          typeof url !== "string" ||
          (kind === "chat" && !isChatImage(url)) ||
          !/^data:(image|audio)\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/]+=*$/i.test(
            url,
          ) ||
          (kind === "agent" && !url.startsWith("data:image/")),
      ))
  )
    throw new PluginError(
      "invalid-input",
      "The selected destination cannot accept this attachment.",
    );
  return {
    model,
    effort,
    serviceTier,
    collaborationMode,
    permissionKey,
    attachments,
    checkout,
    agentSelection,
  };
}

interface Binding {
  ref: NativeSession;
  requests: Submission[];
  sourceContext?: AiSourceContext;
}

function reference({
  homeId,
  kind,
  session,
  cwd,
}: NativeSession): AiSessionRef {
  return { homeId, kind, session, cwd };
}

function receipt(
  ref: NativeSession,
  { requestId, turnIndex, turnId }: Submission,
): AiReceipt {
  return { ...reference(ref), requestId, turnIndex, turnId };
}

const changed = () =>
  new PluginError(
    "conflict",
    "The assistant's session changed. Review it before sending.",
  );
const uncertain =
  "The last send could not be confirmed. Open the session to check it, or unbind to start another.";

/** An interrupted RPC must not duplicate a message or its preset on retry. */
function reconcile(binding: Binding, history: NativeHistory) {
  const last = binding.requests.at(-1);
  if (!last?.pending) return;
  const turn = history.turns[last.turnIndex];
  if (
    turn &&
    sha256(turn.userText.trim()) === (last.sentTextHash ?? last.textHash)
  ) {
    last.pending = false;
    last.turnId = turn.id;
  }
}

/**
 * One durable native conversation per (caller, assistant key, destination).
 * The actual transcript stays with the provider. Mutations serialize across
 * tabs and daemon processes, never across unrelated assistants.
 */
export class CoreAi {
  private readonly native: AiNative;
  constructor(
    private readonly ctx: PluginContext,
    private readonly deps: CoreDeps,
    codexSessions: CodexSessions,
  ) {
    this.native = new AiNative(ctx, deps, codexSessions);
  }

  forCaller(caller: PluginCaller): AiService {
    return {
      homes: () => this.native.homes(),
      destination: (input) => this.destination(caller, input),
      get: (input) => this.get(caller, input),
      send: (input) => this.send(caller, input),
      syncContext: (input) => this.syncContext(caller, input),
      unbind: (input) => this.unbind(caller, input),
      complete: (input, options) => this.complete(caller, input, options),
    };
  }

  /** Kept in the source host so opening an icon can find its destination
   * before choosing which host to ask for the native session. */
  private async destination(caller: PluginCaller, value: AiBinding) {
    const input = record(value, "input");
    const key = identifier(input.key, "key", 32768);
    const storage =
      "ai-destination/" +
      sha256(JSON.stringify([caller.kind, caller.pluginId, key]));
    if (input.homeId === undefined)
      return (await this.ctx.storage.get<string>(storage))?.value ?? null;
    const homeId = identifier(input.homeId, "homeId");
    await this.ctx.storage.set(storage, homeId);
    return homeId;
  }

  private address(caller: PluginCaller, value: unknown) {
    const input = record(value, "input");
    // A stable surface key may contain both a project path and a file name.
    const key = identifier(input.key, "key", 32768);
    const homeId =
      input.homeId === undefined
        ? this.ctx.home.id
        : identifier(input.homeId, "homeId");
    const digest = sha256(
      JSON.stringify([caller.kind, caller.pluginId, key, homeId]),
    );
    return {
      homeId,
      storage: "ai/" + digest,
      lock: join(this.ctx.dataDir, "ai-locks", digest),
    };
  }

  private notify(caller: PluginCaller, ref: NativeSession, removed = false) {
    this.deps.publish(
      "ai/changed",
      { homeId: ref.homeId, session: ref.session, removed },
      {
        threadId: ref.session,
        ...(caller.kind === "browser"
          ? { client: true }
          : { to: caller.pluginId }),
      },
    );
  }

  private async get(
    caller: PluginCaller,
    input: AiBinding & { includeMessages?: boolean },
  ): Promise<AiSessionView | null> {
    const { storage } = this.address(caller, input);
    const binding = (await this.ctx.storage.get<Binding>(storage))?.value;
    if (!binding) return null;
    const ref = reference(binding.ref);
    try {
      const history = await this.native.read(
        caller,
        binding.ref,
        caller.kind === "browser" && input.includeMessages === true,
      );
      reconcile(binding, history);
      const hasEarlier = caller.kind === "browser" && history.turns.length > 40;
      const turnOffset = hasEarlier ? history.turns.length - 40 : 0;
      if (hasEarlier) {
        history.turns = history.turns.slice(turnOffset);
        if (history.messages) {
          const ids = new Set(history.turns.map((turn) => turn.id));
          history.messages = history.messages.filter(
            (message) => message.turnId && ids.has(message.turnId),
          );
        }
      }
      return {
        ...ref,
        ...history,
        ...(binding.sourceContext
          ? { sourceContext: binding.sourceContext }
          : {}),
        ...(!binding.requests.length && { needsPreset: true }),
        ...(hasEarlier && { turnOffset }),
        hasEarlier,
        error: binding.requests.at(-1)?.pending ? uncertain : null,
      };
    } catch (error) {
      return {
        ...ref,
        ...(binding.sourceContext
          ? { sourceContext: binding.sourceContext }
          : {}),
        turns: [],
        hasEarlier: false,
        running: false,
        waiting: false,
        error: toPluginError(error).message,
      };
    }
  }

  private async send(
    caller: PluginCaller,
    input: AiSendInput & { composer?: AiComposerOptions },
    signal = this.ctx.signal,
  ): Promise<AiReceipt> {
    const { storage, lock, homeId } = this.address(caller, input);
    const requestId = identifier(input.requestId, "requestId", 128);
    const composer = readComposer(caller, homeId, input.composer);
    if (composer?.checkout && !input.cwd)
      throw new PluginError(
        "invalid-input",
        "Choose a project before checking out a branch.",
      );
    const composerHash = composer && sha256(JSON.stringify(composer));
    const sourceContext = readSourceContext(input.sourceContext);
    const sourceContextHash =
      sourceContext && sha256(JSON.stringify(sourceContext));
    if (
      typeof input.text !== "string" ||
      (!input.text.trim() && !composer?.attachments?.length) ||
      input.text.length > MAX_MESSAGE_LENGTH
    )
      throw new PluginError(
        "invalid-input",
        `Write a message of up to ${MAX_MESSAGE_LENGTH} characters.`,
      );
    const text = input.text.trim();
    const textHash = sha256(text);
    const { expectedSession } = input;
    if (caller.kind === "browser" && expectedSession === undefined)
      throw new PluginError(
        "invalid-input",
        "expectedSession is required for interactive sends.",
      );
    return withDirectoryLock(
      lock,
      async () => {
        canceledIfAborted(signal);
        const existing = (await this.ctx.storage.get<Binding>(storage))?.value;
        const previous = existing?.requests.find(
          (request) => request.requestId === requestId,
        );
        if (existing && previous) {
          if (
            previous.textHash !== textHash ||
            previous.composerHash !== composerHash ||
            previous.sourceContextHash !== sourceContextHash
          )
            throw new PluginError(
              "conflict",
              "This request ID belongs to another message.",
            );
          if (previous.pending) {
            reconcile(existing, await this.native.read(caller, existing.ref));
            if (previous.pending) throw new PluginError("conflict", uncertain);
            await this.ctx.storage.set(storage, existing);
          }
          return receipt(existing.ref, previous);
        }
        if (
          expectedSession !== undefined &&
          (existing?.ref.session ?? null) !== expectedSession
        )
          throw changed();
        let preset: string | undefined;
        if (!existing?.requests.length) {
          if (
            typeof input.preset !== "string" ||
            !input.preset.trim() ||
            Buffer.byteLength(input.preset) > MAX_THREAD_CONTEXT_VALUE_BYTES
          )
            throw new PluginError(
              "invalid-input",
              "A new assistant needs a preset of up to 64 KiB.",
            );
          preset = input.preset.trim();
        }
        let turnIndex = 0;
        if (existing) {
          if (composer?.checkout || composer?.agentSelection)
            throw new PluginError(
              "conflict",
              "Session setup is only available before the first message.",
            );
          if (composer?.permissionKey)
            throw new PluginError(
              "conflict",
              "Set permissions on the bound session.",
            );
          if (
            caller.kind === "plugin" &&
            existing.ref.cwd &&
            input.cwd &&
            input.cwd !== existing.ref.cwd
          )
            throw new PluginError(
              "conflict",
              "The working directory changed. Unbind before using a different folder.",
            );
          const history = await this.native.read(caller, existing.ref);
          reconcile(existing, history);
          if (existing.requests.at(-1)?.pending)
            throw new PluginError("conflict", uncertain);
          if (history.running || history.waiting)
            throw new PluginError(
              "busy",
              "This assistant is replying or waiting for input.",
            );
          turnIndex = history.turns.length;
        }
        canceledIfAborted(signal);
        const sentText =
          existing && existing.sourceContext && sourceContext
            ? prependAiSourceContextChangeNote(
                text,
                existing.sourceContext,
                sourceContext,
              )
            : text;
        const sentTextHash = sha256(sentText.trim());
        const previousSourceContext = existing?.sourceContext;
        let binding = existing;
        if (!binding) {
          const { setupError, ...ref } = await this.native.create(
            caller,
            homeId,
            input.cwd,
            composer,
          );
          binding = { ref, requests: [] };
          // The checkout already exists. If the runtime rejects a setting or
          // stops during creation, retry in this session via its live controls.
          if (setupError || (signal.aborted && composer?.checkout)) {
            await this.ctx.storage.set(storage, binding);
            this.notify(caller, ref);
            canceledIfAborted(signal);
            throw new PluginError(
              "invalid-input",
              setupError +
                " Your message was not sent. Check the session controls and send again.",
            );
          }
        }
        const request: Submission = {
          requestId,
          textHash,
          ...(sentTextHash !== textHash && { sentTextHash }),
          ...(composerHash && { composerHash }),
          ...(sourceContextHash && { sourceContextHash }),
          turnIndex,
          turnId: null,
          pending: true,
        };
        binding.requests = [...binding.requests.slice(-199), request];
        if (sourceContext) binding.sourceContext = sourceContext;
        if (signal.aborted && !existing)
          await this.native.forget(caller, binding.ref);
        canceledIfAborted(signal);
        await this.ctx.storage.set(storage, binding);
        let submitted = false;
        try {
          canceledIfAborted(signal);
          submitted = true;
          request.turnId = await this.native.send(
            caller,
            binding.ref,
            requestId,
            turnIndex,
            sentText,
            preset,
            composer,
          );
          request.pending = false;
          await this.ctx.storage.set(storage, binding);
          return receipt(binding.ref, request);
        } catch (error) {
          // Definite refusals are safe to retry. Unknown outcomes keep their
          // intent until history confirms them or the user detaches the session.
          if (
            !submitted ||
            [
              "busy",
              "conflict",
              "invalid-input",
              "not-permitted",
              "not-found",
            ].includes(toPluginError(error).code)
          ) {
            binding.requests.pop();
            binding.sourceContext = previousSourceContext;
            if (existing || composer?.checkout)
              await this.ctx.storage.set(storage, binding);
            else {
              await this.ctx.storage.delete(storage);
              await this.native.forget(caller, binding.ref);
            }
          }
          throw error;
        } finally {
          this.notify(caller, binding.ref);
        }
      },
      { staleMs: 300_000 },
    );
  }

  private async syncContext(
    caller: PluginCaller,
    input: AiBinding & { session: string; sourceContext: AiSourceContext },
  ) {
    const { storage, lock } = this.address(caller, input);
    const session = identifier(input.session, "session", 8192);
    const sourceContext = readSourceContext(input.sourceContext);
    if (!sourceContext)
      throw new PluginError("invalid-input", "sourceContext is required.");
    return withDirectoryLock(
      lock,
      async () => {
        const binding = (await this.ctx.storage.get<Binding>(storage))?.value;
        if (!binding) return { updated: false };
        if (binding.ref.session !== session) throw changed();
        binding.sourceContext = sourceContext;
        await this.ctx.storage.set(storage, binding);
        this.notify(caller, binding.ref);
        return { updated: true };
      },
      { staleMs: 300_000 },
    );
  }

  private async unbind(
    caller: PluginCaller,
    input: AiBinding & { session: string },
  ) {
    const { storage, lock } = this.address(caller, input);
    const session = identifier(input.session, "session", 8192);
    return withDirectoryLock(
      lock,
      async () => {
        const binding = (await this.ctx.storage.get<Binding>(storage))?.value;
        if (!binding) return { removed: false };
        if (binding.ref.session !== session) throw changed();
        await this.native.forget(caller, binding.ref);
        await this.ctx.storage.delete(storage);
        this.notify(caller, binding.ref, true);
        return { removed: true };
      },
      { staleMs: 300_000 },
    );
  }

  private async complete(
    caller: PluginCaller,
    input: AiSendInput,
    options?: { signal?: AbortSignal; timeoutMs?: number },
  ) {
    pluginCaller(caller);
    const timeoutMs = options?.timeoutMs ?? 120_000;
    if (
      !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 1 ||
      timeoutMs > 2_147_483_647
    )
      throw new PluginError("invalid-input", "Invalid completion timeout.");
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), timeoutMs);
    const signal = AbortSignal.any([
      this.ctx.signal,
      options?.signal ?? this.ctx.signal,
      timeout.signal,
    ]);
    // Bound the wait even when a native RPC hangs. A turn already submitted
    // can still finish and be retrieved by retrying the same requestId.
    const stopped = new Promise<never>((_, reject) => {
      const cancel = () =>
        reject(
          timeout.signal.aborted
            ? new PluginError("timeout", "Timed out waiting for the assistant.")
            : new PluginError("canceled", "Stopped waiting for the assistant."),
        );
      if (signal.aborted) cancel();
      else signal.addEventListener("abort", cancel, { once: true });
    });
    try {
      return await Promise.race([
        stopped,
        this.waitForReply(caller, input, signal),
      ]);
    } finally {
      clearTimeout(timer);
      timeout.abort();
    }
  }

  private async waitForReply(
    caller: PluginCaller,
    input: AiSendInput,
    signal: AbortSignal,
  ) {
    canceledIfAborted(signal);
    const result = await this.send(caller, input, signal);
    while (!signal.aborted) {
      const view = await this.get(caller, input);
      if (view?.session !== result.session) throw changed();
      if (view.error) throw new PluginError("upstream", view.error);
      const turn = result.turnId
        ? view.turns.find((item) => item.id === result.turnId)
        : view.turns[result.turnIndex];
      if (turn?.status === "completed")
        return { ...result, turnId: turn.id, text: turn.assistantText };
      if (turn?.status === "failed" || turn?.status === "interrupted")
        throw new PluginError(
          "upstream",
          turn.error?.message || `The turn was ${turn.status}.`,
        );
      if (view.waiting)
        throw new PluginError("busy", "The assistant needs user input.");
      await delay(750, undefined, { signal }).catch(() => {});
    }
    throw new PluginError("canceled", "Stopped waiting for the assistant.");
  }
}
