import { isChatImage } from "./llm-messages";
import { emptyHomeActivity } from "./home-activity";
import { randomUUID } from "node:crypto";
import {
  link,
  lstat,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { HTTPException } from "hono/http-exception";
import type { CodexHomeDescriptor, HomeActivity } from "./storage";
import type {
  LlmConversation,
  LlmProviderInput,
  LlmProviderSettings,
  LlmTurn,
} from "./llm-types";
import { createSerializedRunner } from "./serialized-runner";
import { readChatCompletion } from "./llm-completion";
import { normalizeProviderModels } from "./codex-app-server";
import type { CodexDeckProxyConfig } from "./config";
import { proxiedFetch, type ProxyRoute } from "./proxy-fetch";
import { normalizeProxyUrl, PROXY_MODES, PROXY_URL_HINT } from "./proxy-url";
import { renameReplacing } from "./atomic-file";
import { withDirectoryLock } from "./plugins/fs-lock";

type StoredProvider = LlmProviderInput & { revision?: string };

const PROVIDER_RESPONSE_LIMIT = 4 * 1024 * 1024;
const PROVIDER_REQUEST_TIMEOUT_MS = 120_000;

async function readLimitedText(response: Response, limit: number) {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      throw new Error("Provider response is too large.");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * POST JSON to a chat provider along a proxy route and read the whole reply
 * (at most 4 MiB, within 120 seconds). Redirects are returned, not followed.
 */
export function providerHttpRequest(
  input: Record<string, unknown>,
  route?: ProxyRoute,
  signal?: AbortSignal,
): Promise<{ status: number; body: string }> {
  const url = new URL(String(input.url));
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new Error("Expected an HTTP(S) URL without credentials.");
  const headers = input.headers as Record<string, string> | undefined;
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (
      !/^[a-z0-9-]+$/i.test(name) ||
      typeof value !== "string" ||
      /[\r\n]/.test(value)
    )
      throw new Error("Invalid HTTP header.");
  }
  const timeout = AbortSignal.timeout(PROVIDER_REQUEST_TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  return (async () => {
    try {
      const response = await proxiedFetch(route, url, {
        method: "POST",
        redirect: "manual",
        headers,
        body: JSON.stringify(input.body ?? {}),
        signal: combined,
      });
      return {
        status: response.status,
        body: await readLimitedText(response, PROVIDER_RESPONSE_LIMIT),
      };
    } catch {
      // Never expose headers, URLs with tokens, or request bodies in errors.
      throw new Error(
        timeout.aborted
          ? "Provider request timed out."
          : "Provider network request failed.",
      );
    }
  })();
}

function completionRequest(
  provider: LlmProviderInput,
  messages: ChatMessage[],
  stream: boolean,
  effort = provider.reasoningEffort,
) {
  return {
    url: provider.url,
    headers: {
      "Content-Type": "application/json",
      ...(provider.apiKey && { Authorization: "Bearer " + provider.apiKey }),
    },
    body: { model: provider.model, reasoning_effort: effort, messages, stream },
  };
}
type ChatMessage = {
  role: string;
  content:
    | string
    | Array<
        | { type: "text"; text: string }
        | { type: "image_url"; image_url: { url: string } }
      >;
};

function conversationTitle(first: LlmTurn): string {
  return first.user.slice(0, 100) || "Image";
}

function chatUserMessage({ user, images }: LlmTurn): ChatMessage {
  if (!images?.length) return { role: "user", content: user };
  return {
    role: "user",
    content: [
      ...(user ? [{ type: "text" as const, text: user }] : []),
      ...images.map((url) => ({
        type: "image_url" as const,
        image_url: { url },
      })),
    ],
  };
}

/**
 * Streams a Chat Completions reply, falling back to one JSON reply when the
 * provider cannot stream. Throws when the request cannot be read.
 */
async function requestChatCompletion(
  provider: LlmProviderInput,
  messages: ChatMessage[],
  options: {
    route: ProxyRoute | undefined;
    effort?: string;
    signal: AbortSignal;
    onThinking?: (thinking: string) => Promise<void>;
    onContent?: (content: string) => void;
  },
): Promise<
  | { ok: false; status: number }
  | { ok: true; content: string; thinking: string }
> {
  const request = (stream: boolean) => {
    const { url, headers, body } = completionRequest(
      provider,
      messages,
      stream,
      options.effort,
    );
    return proxiedFetch(options.route, url, {
      method: "POST",
      redirect: "error",
      signal: options.signal,
      headers,
      body: JSON.stringify(body),
    });
  };
  let response = await request(true);
  if ([400, 406, 422, 501].includes(response.status)) {
    // A provider can support Chat Completions without implementing streaming.
    const reason = await response.text();
    if (
      /stream/i.test(reason) ||
      response.status === 406 ||
      response.status === 501
    )
      response = await request(false);
  }
  if (!response.ok) {
    if (!response.bodyUsed) await response.body?.cancel();
    return { ok: false, status: response.status };
  }
  const { content, thinking } = await readChatCompletion(
    response,
    options.onThinking ?? (async () => {}),
    options.onContent,
  );
  return { ok: true, content, thinking };
}

// Providers created before settings were editable have no revision on disk.
const INITIAL_REVISION = "initial";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REQUEST_TIMEOUT_MS = 5 * 60_000;

function validId(id: string) {
  if (!UUID.test(id)) throw new HTTPException(404, { message: "Unknown ID" });
  return id;
}

function hasCode(error: unknown, code: string) {
  return (error as NodeJS.ErrnoException)?.code === code;
}

async function entries(path: string) {
  try {
    return await readdir(path, { withFileTypes: true });
  } catch (error) {
    if (hasCode(error, "ENOENT")) return [];
    throw error;
  }
}

/**
 * Move chat providers from the first layout (`providers/<id>.json` and
 * `conversation/<id>/<conversation>/<n>.json`) into one folder each:
 * `providers/<id>/provider.json` and `providers/<id>/conversations/...`.
 * A provider's file moves last, so an interrupted move resumes; a process
 * of an older Codex Deck that wrote the first layout again is moved too.
 */
export async function migrateProviderLayout(deckDir: string): Promise<void> {
  const providersDir = join(deckDir, "providers");
  const legacyHistory = join(deckDir, "conversation");
  const legacy = (await entries(providersDir)).filter(
    (file) =>
      file.isFile() &&
      file.name.endsWith(".json") &&
      UUID.test(file.name.slice(0, -5)),
  );
  if (!legacy.length) return;
  await withDirectoryLock(join(deckDir, "providers.lock"), async () => {
    for (const file of legacy) {
      const id = file.name.slice(0, -5);
      const source = join(providersDir, file.name);
      const folder = join(providersDir, id);
      await mkdir(folder, { recursive: true, mode: 0o700 });
      await moveTree(join(legacyHistory, id), join(folder, "conversations"));
      try {
        await rename(source, join(folder, "provider.json"));
      } catch (error) {
        // Another process moved it first.
        if (!hasCode(error, "ENOENT")) throw error;
      }
    }
    // Kept while it holds conversations of providers removed before.
    await rmdir(legacyHistory).catch(() => {});
  });
}

/** Move a folder, merging into one that exists (files there win). */
async function moveTree(source: string, target: string): Promise<void> {
  try {
    await rename(source, target);
    return;
  } catch (error) {
    if (hasCode(error, "ENOENT")) return;
    // Windows reports EPERM when the destination directory already exists.
    // Only resume a merge for a real directory, never a junction or file.
    if (
      !hasCode(error, "EEXIST") &&
      !hasCode(error, "ENOTEMPTY") &&
      !(
        process.platform === "win32" &&
        hasCode(error, "EPERM") &&
        (await lstat(target).catch(() => null))?.isDirectory()
      )
    )
      throw error;
  }
  for (const entry of await entries(source)) {
    const from = join(source, entry.name);
    const to = join(target, entry.name);
    if (entry.isDirectory()) {
      await mkdir(to, { recursive: true, mode: 0o700 });
      await moveTree(from, to);
    } else {
      try {
        await link(from, to);
      } catch (error) {
        if (!hasCode(error, "EEXIST")) throw error;
      }
      await rm(from, { force: true });
    }
  }
  await rm(source, { recursive: true, force: true });
}

async function writeJson(
  path: string,
  value: unknown,
  exclusive = false,
  create = true,
) {
  if (create) await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = join(dirname(path), randomUUID() + ".tmp");
  try {
    await writeFile(temporary, JSON.stringify(value), {
      mode: 0o600,
      flag: "wx",
    });
    // Publishing a complete file with link() claims a turn across daemon processes.
    if (exclusive) await link(temporary, path);
    else await renameReplacing(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

function endpoint(input: string) {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new HTTPException(400, {
      message: "Enter an HTTP or HTTPS API URL.",
    });
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.hash
  ) {
    throw new HTTPException(400, {
      message:
        "Use an HTTP or HTTPS API URL without embedded credentials or fragments.",
    });
  }
  const base = url.pathname.replace(/\/+$/, "");
  url.pathname = base.endsWith("/chat/completions")
    ? base
    : (base || "/v1") + "/chat/completions";
  return url.href;
}

function reasoningEffort(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(value)) {
    throw new HTTPException(400, { message: "Invalid reasoning effort." });
  }
  return value;
}

/** The proxy fields to save: none for "main", the default. */
function providerProxy(
  input: Partial<LlmProviderInput>,
): Pick<LlmProviderInput, "proxyMode" | "proxyUrl"> {
  const mode = input.proxyMode ?? "main";
  if (!PROXY_MODES.includes(mode))
    throw new HTTPException(400, { message: "Invalid proxy setting." });
  if (mode === "main") return {};
  if (mode === "off") return { proxyMode: "off" };
  const proxyUrl = normalizeProxyUrl(
    typeof input.proxyUrl === "string" ? input.proxyUrl : "",
  );
  if (!proxyUrl) throw new HTTPException(400, { message: PROXY_URL_HINT });
  return { proxyMode: "custom", proxyUrl };
}

function describe(id: string, provider: StoredProvider): CodexHomeDescriptor {
  return {
    id: "llm:" + id,
    kind: "llm",
    label: provider.label,
    model: provider.model,
    reasoningEffort: provider.reasoningEffort,
    providerRevision: provider.revision ?? INITIAL_REVISION,
    isMain: false,
    available: true,
    unavailableReason: null,
  };
}

async function readTurn(path: string): Promise<LlmTurn> {
  const turn: LlmTurn = JSON.parse(await readFile(path, "utf8"));
  // A daemon may have exited while the upstream request was running.
  if (
    !turn.assistant &&
    !turn.error &&
    Date.now() - turn.startedAt > REQUEST_TIMEOUT_MS + 10_000
  ) {
    turn.error =
      "The provider request was interrupted. Send the message again to retry.";
  }
  return turn;
}

/** A conversation's turn got its reply or error in this process. */
export interface LlmTurnEnded {
  providerId: string;
  conversationId: string;
  /** The turn's position (its file's number), from 0. */
  turn: number;
  status: "completed" | "failed";
  at: number;
}

export class LlmConversations {
  private readonly activeReplies = new Set<{
    providerId: string;
    id: string;
    title: string;
    model: string;
    createdAt: number;
    lastUserMessageAt: number;
    controller: AbortController;
  }>();
  private readonly activityListeners = new Set<() => void>();

  /** Whether this process currently has a reply in flight for a conversation. */
  isActive(providerId: string, id: string): boolean {
    for (const entry of this.activeReplies) {
      if (entry.providerId === providerId && entry.id === id) return true;
    }
    return false;
  }

  /** Abort an in-flight reply for a conversation, if one is running. */
  interrupt(providerId: string, id: string): boolean {
    let interrupted = false;
    for (const entry of this.activeReplies) {
      if (entry.providerId === providerId && entry.id === id) {
        entry.controller.abort(new Error("Interrupted"));
        interrupted = true;
      }
    }
    return interrupted;
  }

  /** Delete a conversation and all of its stored turns. */
  async deleteConversation(
    providerId: string,
    id: string,
  ): Promise<{ deleted: boolean }> {
    await this.provider(providerId);
    const dir = this.directory(providerId, id);
    const files = await this.turnFiles(dir);
    if (!files.length)
      throw new HTTPException(404, { message: "Conversation not found" });
    this.interrupt(providerId, id);
    await rm(dir, { recursive: true, force: true });
    for (const listener of this.activityListeners) listener();
    return { deleted: true };
  }

  /** Providers only hold a conversation while a reply is in flight. */
  homeActivity(includeOpen = false): Record<string, HomeActivity> {
    const homes: Record<string, HomeActivity> = {};
    for (const {
      providerId,
      id,
      title,
      model,
      createdAt,
      lastUserMessageAt,
    } of this.activeReplies) {
      const home = (homes["llm:" + providerId] ??= emptyHomeActivity());
      home.running.push(id);
      if (includeOpen)
        (home.openDetails ??= []).push({
          id,
          title,
          model,
          createdAt,
          lastUserMessageAt,
          status: "running",
        });
      else (home.runningDetails ??= []).push({ id, title, model });
      home.open++;
    }
    return homes;
  }

  onActivityChanged(listener: () => void): () => void {
    this.activityListeners.add(listener);
    return () => this.activityListeners.delete(listener);
  }

  private readonly changeProvider = createSerializedRunner();
  private readonly turnEndListeners = new Set<(event: LlmTurnEnded) => void>();
  private readonly deckDir: string;
  private readonly providersDir: string;
  private readonly mainProxy: () => CodexDeckProxyConfig | undefined;
  private layout: Promise<void> | null = null;
  /**
   * `mainProxy` reads Main settings' proxy as it is now: providers left on
   * "main" use it, in every home's runtime, from their next request.
   */
  constructor(
    codexHome: string,
    options: { mainProxy?: () => CodexDeckProxyConfig | undefined } = {},
  ) {
    this.deckDir = join(codexHome, "codex-deck");
    this.providersDir = join(this.deckDir, "providers");
    this.mainProxy = options.mainProxy ?? (() => undefined);
  }

  /** Each provider's folder holds its settings and its conversations. */
  private providerDir(id: string) {
    return join(this.providersDir, validId(id));
  }

  private providerFile(id: string) {
    return join(this.providerDir(id), "provider.json");
  }

  /** Move the first layout's files once per process (see migrateProviderLayout). */
  private async ready() {
    this.layout ??= migrateProviderLayout(this.deckDir).catch((error) => {
      this.layout = null;
      throw error;
    });
    await this.layout;
  }

  /** Hear every turn this process completes; returns the unsubscribe. */
  onTurnEnded(listener: (event: LlmTurnEnded) => void): () => void {
    this.turnEndListeners.add(listener);
    return () => {
      this.turnEndListeners.delete(listener);
    };
  }

  /** How every request to this provider leaves: chat, translation, models. */
  private route(provider: LlmProviderInput): ProxyRoute | undefined {
    if (provider.proxyMode === "off") return "direct";
    if (provider.proxyMode === "custom" && provider.proxyUrl)
      return { httpProxy: provider.proxyUrl, httpsProxy: provider.proxyUrl };
    return this.mainProxy();
  }

  private async provider(id: string): Promise<StoredProvider> {
    await this.ready();
    try {
      return JSON.parse(await readFile(this.providerFile(id), "utf8"));
    } catch (error) {
      if (hasCode(error, "ENOENT"))
        throw new HTTPException(404, { message: "Provider not found" });
      throw error;
    }
  }

  async providers() {
    await this.ready();
    const folders = (await entries(this.providersDir)).filter(
      (entry) => entry.isDirectory() && UUID.test(entry.name),
    );
    const providers = await Promise.all(
      folders.map(async ({ name: id }) => {
        try {
          return describe(id, await this.provider(id));
        } catch (error) {
          if (error instanceof HTTPException && error.status === 404)
            return null;
          throw error;
        }
      }),
    );
    return providers
      .filter((p) => p !== null)
      .sort((a, b) => a.label.localeCompare(b.label));
  }

  async listModels(id: string) {
    const provider = await this.provider(id);
    const url = new URL(provider.url);
    url.pathname = url.pathname.replace(/\/chat\/completions$/, "/models");
    try {
      const response = await proxiedFetch(this.route(provider), url, {
        headers: {
          Accept: "application/json",
          ...(provider.apiKey && {
            Authorization: "Bearer " + provider.apiKey,
          }),
        },
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new HTTPException(502, {
          message: `Model discovery returned HTTP ${response.status}.`,
        });
      }
      return normalizeProviderModels(await response.json());
    } catch (error) {
      if (error instanceof HTTPException) throw error;
      throw new HTTPException(502, {
        message:
          "Could not load this provider's model list. Check its API URL and proxy setting.",
      });
    }
  }

  private normalizeProvider(input: Partial<LlmProviderInput>) {
    const { label, url, model, apiKey } = input;
    if (
      typeof label !== "string" ||
      !label.trim() ||
      typeof model !== "string" ||
      !model.trim() ||
      typeof url !== "string" ||
      (apiKey != null && (typeof apiKey !== "string" || /[\r\n]/.test(apiKey)))
    ) {
      throw new HTTPException(400, {
        message: "Enter a provider name, API URL and model ID.",
      });
    }
    return {
      label: label.trim(),
      url: endpoint(url),
      model: model.trim(),
      reasoningEffort: reasoningEffort(input.reasoningEffort),
      apiKey: apiKey?.trim(),
      ...providerProxy(input),
      revision: randomUUID(),
    };
  }

  async addProvider(input: Partial<LlmProviderInput>) {
    const provider = this.normalizeProvider(input);
    const id = randomUUID();
    await this.ready();
    await writeJson(this.providerFile(id), provider, true);
    return describe(id, provider);
  }

  async settings(id: string): Promise<LlmProviderSettings> {
    const {
      label,
      model,
      url,
      apiKey,
      revision,
      reasoningEffort,
      proxyMode,
      proxyUrl,
    } = await this.provider(id);
    return {
      label,
      model,
      url,
      hasApiKey: Boolean(apiKey),
      reasoningEffort,
      proxyMode: proxyMode ?? "main",
      ...(proxyMode === "custom" && { proxyUrl }),
      revision: revision ?? INITIAL_REVISION,
    };
  }

  /**
   * A plugin can request inference from a registered provider without
   * reading its credentials. The request uses the provider's proxy setting.
   */
  async completeForPlugin(
    params: Record<string, unknown>,
    signal: AbortSignal,
  ) {
    const { providerId, instructions, prompt, schema } = params;
    if (
      typeof providerId !== "string" ||
      !providerId.startsWith("llm:") ||
      typeof instructions !== "string" ||
      typeof prompt !== "string" ||
      !prompt.trim() ||
      !schema ||
      typeof schema !== "object" ||
      Array.isArray(schema)
    )
      throw new Error("Invalid structured chat completion request.");
    let provider: StoredProvider;
    try {
      provider = await this.provider(providerId.slice(4));
    } catch (error) {
      if (error instanceof HTTPException && error.status === 404)
        return { status: 404 };
      throw error;
    }
    // Blank instructions let a plugin send its whole prompt as the only message.
    const request = completionRequest(
      provider,
      [
        ...(instructions.trim()
          ? [{ role: "system", content: instructions }]
          : []),
        { role: "user", content: prompt },
      ],
      false,
    );
    const { status, body } = await providerHttpRequest(
      {
        ...request,
        body: {
          ...request.body,
          store: false,
          response_format: {
            type: "json_schema",
            json_schema: { name: "result", strict: true, schema },
          },
        },
      },
      this.route(provider),
      signal,
    );
    if (status < 200 || status >= 300) return { status };
    let payload;
    try {
      payload = JSON.parse(body);
    } catch {
      throw new Error("Chat provider returned invalid JSON.");
    }
    const choice = payload?.choices?.[0];
    if (
      payload?.error ||
      choice?.finish_reason !== "stop" ||
      choice.message?.refusal ||
      (Array.isArray(choice.message?.content) &&
        choice.message.content.some(
          (part: { type?: string }) => !part || part.type !== "text",
        )) ||
      choice.message?.tool_calls ||
      choice.message?.function_call
    )
      throw new Error("Chat provider returned an incomplete or refused reply.");
    const { content } = await readChatCompletion(
      Response.json(payload),
      async () => {},
    );
    return { status, content };
  }

  /**
   * Translates `text` with a provider's model and reasoning effort, using
   * `instructions` as the system prompt. Each call is a fresh one-turn
   * conversation, and nothing is saved to the provider's history.
   */
  async translate(input: {
    providerId: string;
    instructions: string;
    text: string;
    onProgress?: (text: string) => void;
    signal?: AbortSignal;
  }): Promise<string> {
    const id = input.providerId.startsWith("llm:")
      ? input.providerId.slice(4)
      : input.providerId;
    let provider: StoredProvider;
    try {
      provider = await this.provider(id);
    } catch (error) {
      if (error instanceof HTTPException && error.status === 404)
        throw new Error(
          "The chat provider chosen for translation no longer exists. Choose another one in Settings → Translation.",
        );
      throw error;
    }
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const signal = input.signal
      ? AbortSignal.any([input.signal, timeout])
      : timeout;
    let reply: Awaited<ReturnType<typeof requestChatCompletion>>;
    try {
      reply = await requestChatCompletion(
        provider,
        [
          ...(input.instructions.trim()
            ? [{ role: "system", content: input.instructions }]
            : []),
          { role: "user", content: input.text },
        ],
        { route: this.route(provider), signal, onContent: input.onProgress },
      );
    } catch {
      if (input.signal?.aborted) throw new Error("Translation was stopped.");
      throw new Error(
        timeout.aborted
          ? "The translation provider timed out."
          : "Could not read a reply from the translation provider. Check its API URL, proxy setting and connection.",
      );
    }
    if (!reply.ok)
      throw new Error(
        `The translation provider returned HTTP ${reply.status}.`,
      );
    const translated = reply.content.trim();
    if (!translated)
      throw new Error("The translation provider returned an empty reply.");
    return translated;
  }

  private async providerAtRevision(id: string, revision: unknown) {
    const current = await this.provider(id);
    if (revision !== (current.revision ?? INITIAL_REVISION)) {
      throw new HTTPException(409, {
        message:
          "Provider settings changed. Reopen the provider to use the latest settings.",
      });
    }
    return current;
  }

  updateProvider(
    id: string,
    input: Partial<LlmProviderInput> & { revision?: string },
  ) {
    return this.changeProvider(async () => {
      const current = await this.providerAtRevision(id, input.revision);
      const next = this.normalizeProvider(input);
      if (input.reasoningEffort === undefined)
        next.reasoningEffort = current.reasoningEffort;
      // A client that does not send the proxy setting keeps the saved one.
      if (input.proxyMode === undefined) {
        next.proxyMode = current.proxyMode;
        next.proxyUrl = current.proxyUrl;
      }
      if (
        input.apiKey === undefined &&
        new URL(next.url).origin === new URL(current.url).origin
      ) {
        next.apiKey = current.apiKey;
      }
      await writeJson(this.providerFile(id), next);
      return describe(id, next);
    });
  }

  /** Remove the provider with its conversations (its whole folder). */
  removeProvider(id: string, revision: string | undefined) {
    return this.changeProvider(async () => {
      await this.providerAtRevision(id, revision);
      // Out of the list at once; a reply still being written lands in the
      // removed folder, not in a provider that looks new.
      const removed = join(this.providersDir, `.removed-${id}-${randomUUID()}`);
      await rename(this.providerDir(id), removed);
      await rm(removed, { recursive: true, force: true });
    });
  }

  private directory(providerId: string, conversationId: string) {
    return join(
      this.providerDir(providerId),
      "conversations",
      validId(conversationId),
    );
  }

  private async turnFiles(dir: string) {
    return (await entries(dir))
      .filter((file) => file.isFile() && /^\d+\.json$/.test(file.name))
      .map((file) => file.name)
      .sort((a, b) => parseInt(a) - parseInt(b));
  }

  async list(providerId: string) {
    await this.provider(providerId);
    const dirs = await entries(
      join(this.providerDir(providerId), "conversations"),
    );
    const summaries = await Promise.all(
      dirs
        .filter((entry) => entry.isDirectory() && UUID.test(entry.name))
        .map(async ({ name: id }) => {
          const dir = this.directory(providerId, id);
          const files = await this.turnFiles(dir);
          if (!files.length) return null;
          const first = await readTurn(join(dir, files[0]));
          const last =
            files.length === 1
              ? first
              : await readTurn(join(dir, files[files.length - 1]));
          return {
            id,
            title: conversationTitle(first),
            updatedAt: last.startedAt,
          };
        }),
    );
    return summaries
      .filter((s) => s !== null)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async read(providerId: string, id: string): Promise<LlmConversation> {
    await this.ready();
    const dir = this.directory(providerId, id);
    const files = await this.turnFiles(dir);
    if (!files.length)
      throw new HTTPException(404, { message: "Conversation not found" });
    const turns = await Promise.all(
      files.map((file) => readTurn(join(dir, file))),
    );
    return {
      id,
      title: conversationTitle(turns[0]),
      updatedAt: turns[turns.length - 1].startedAt,
      turns,
    };
  }

  async send(
    providerId: string,
    id: string,
    input: {
      requestId?: unknown;
      message?: unknown;
      images?: unknown;
      expectedTurns?: unknown;
      reasoningEffort?: unknown;
      model?: unknown;
    },
    /** Supplied by the assistant service, never taken from the HTTP body. */
    instructions?: string,
  ) {
    const { message, requestId, expectedTurns, images = [] } = input;
    if (!Array.isArray(images) || !images.every(isChatImage)) {
      throw new HTTPException(400, { message: "Expected image data URLs." });
    }
    if (
      typeof message !== "string" ||
      (!message.trim() && !images.length) ||
      typeof requestId !== "string" ||
      !requestId ||
      requestId.length > 128 ||
      typeof expectedTurns !== "number" ||
      !Number.isSafeInteger(expectedTurns) ||
      expectedTurns < 0 ||
      (input.model !== undefined &&
        (typeof input.model !== "string" || !input.model.trim()))
    ) {
      throw new HTTPException(400, { message: "Invalid conversation turn" });
    }
    const provider = await this.provider(providerId);
    const modelOverride = input.model?.trim();
    const override = reasoningEffort(input.reasoningEffort);
    const dir = this.directory(providerId, id);
    const files = await this.turnFiles(dir);
    const conflict = new HTTPException(409, {
      message:
        "This conversation changed. Review the latest reply before sending.",
    });
    const sameRequest = (existing: LlmTurn) =>
      existing.requestId === requestId &&
      existing.user === message &&
      (existing.images?.length ?? 0) === images.length &&
      images.every((image, index) => image === existing.images?.[index]) &&
      (!modelOverride || modelOverride === existing.model) &&
      (!override || override === existing.reasoningEffort);
    if (files[expectedTurns]) {
      const existing = await readTurn(join(dir, files[expectedTurns]));
      if (sameRequest(existing)) return;
      throw conflict;
    }
    if (files.length !== expectedTurns) throw conflict;
    const history = await Promise.all(
      files.map((file) => readTurn(join(dir, file))),
    );
    if (history.some((turn) => !turn.assistant && !turn.error)) throw conflict;
    const path = join(dir, expectedTurns + ".json");
    const turn = {
      requestId,
      startedAt: Date.now(),
      user: message,
      ...(images.length ? { images } : {}),
      ...(expectedTurns === 0 && instructions ? { instructions } : {}),
      model: modelOverride ?? provider.model,
      reasoningEffort: override ?? provider.reasoningEffort,
    };
    try {
      await writeJson(path, turn, true);
    } catch (error) {
      if (!hasCode(error, "EEXIST")) throw error;
      const existing = await readTurn(path);
      if (sameRequest(existing)) return;
      throw conflict;
    }
    // Return the receipt before waiting on inference, including for short-lived relay RPCs.
    const controller = new AbortController();
    const active = {
      providerId,
      id,
      controller,
      title: conversationTitle(history[0] ?? turn),
      model: turn.model,
      createdAt: (history[0] ?? turn).startedAt,
      lastUserMessageAt: turn.startedAt,
    };
    this.activeReplies.add(active);
    for (const listener of this.activityListeners) listener();
    void this.complete(
      { ...provider, model: turn.model },
      history,
      turn,
      path,
      controller.signal,
    )
      .then((result) => {
        const event: LlmTurnEnded = {
          providerId,
          conversationId: id,
          turn: expectedTurns,
          status: result.error ? "failed" : "completed",
          at: Date.now(),
        };
        for (const listener of this.turnEndListeners) {
          try {
            listener(event);
          } catch {
            // One listener's failure does not stop the others.
          }
        }
      })
      .catch(() => {
        console.error(
          "[codex-deck] Could not persist a provider reply for conversation",
          id,
        );
      })
      .finally(() => {
        this.activeReplies.delete(active);
        for (const listener of this.activityListeners) listener();
      });
  }

  private async complete(
    provider: LlmProviderInput,
    history: LlmTurn[],
    turn: LlmTurn,
    path: string,
    abortSignal?: AbortSignal,
  ) {
    const messages = history.flatMap<ChatMessage>((previous) =>
      previous.assistant
        ? [
            chatUserMessage(previous),
            { role: "assistant", content: previous.assistant },
          ]
        : [],
    );
    // Provider calls are stateless. Replay the single system message with
    // the history, including when the first inference failed.
    const instructions = (history[0] ?? turn).instructions;
    if (instructions)
      messages.unshift({ role: "system", content: instructions });
    messages.push(chatUserMessage(turn));
    let result: Pick<LlmTurn, "assistant" | "error">;
    const signal = abortSignal
      ? AbortSignal.any([AbortSignal.timeout(REQUEST_TIMEOUT_MS), abortSignal])
      : AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    try {
      const reply = await requestChatCompletion(provider, messages, {
        route: this.route(provider),
        effort: turn.reasoningEffort,
        signal,
        onThinking: async (partial) => {
          turn.thinking = partial;
          await this.writeReply(path, turn);
        },
      });
      if (!reply.ok) {
        result = { error: "Provider returned HTTP " + reply.status + "." };
      } else {
        if (reply.thinking.trim()) turn.thinking = reply.thinking;
        result = reply.content.trim()
          ? { assistant: reply.content }
          : { error: "The provider returned an empty or unsupported reply." };
      }
    } catch {
      result = {
        error: abortSignal?.aborted
          ? "Interrupted."
          : "Could not read a reply from the provider. Check its API URL, proxy setting and connection.",
      };
    }
    await this.writeReply(path, { ...turn, ...result });
    return result;
  }

  /** A reply never recreates the folder of a provider removed meanwhile. */
  private async writeReply(path: string, turn: LlmTurn) {
    try {
      await writeJson(path, turn, false, false);
    } catch (error) {
      if (!hasCode(error, "ENOENT")) throw error;
    }
  }
}
