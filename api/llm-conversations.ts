import { randomUUID } from "node:crypto";
import {
  link,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { HTTPException } from "hono/http-exception";
import type { CodexHomeDescriptor } from "./storage";
import type {
  LlmConversation,
  LlmProviderInput,
  LlmProviderProxyMode,
  LlmProviderSettings,
  LlmTurn,
} from "./llm-types";
import { createSerializedRunner } from "./serialized-runner";
import { readChatCompletion } from "./llm-completion";
import { normalizeProviderModels } from "./codex-app-server";
import type { CodexDeckProxyConfig } from "./config";
import { proxiedFetch, type ProxyRoute } from "./proxy-fetch";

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
  messages: { role: string; content: string }[],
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
type ChatMessage = { role: string; content: string };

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

async function writeJson(path: string, value: unknown, exclusive = false) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = join(dirname(path), randomUUID() + ".tmp");
  try {
    await writeFile(temporary, JSON.stringify(value), {
      mode: 0o600,
      flag: "wx",
    });
    // Publishing a complete file with link() claims a turn across daemon processes.
    if (exclusive) await link(temporary, path);
    else await rename(temporary, path);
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

const PROXY_MODES: readonly LlmProviderProxyMode[] = ["main", "custom", "off"];
const PROXY_PROTOCOLS = ["http:", "https:", "socks:", "socks5:"];

/** The proxy fields to save: none for "main", the default. */
function providerProxy(
  input: Partial<LlmProviderInput>,
): Pick<LlmProviderInput, "proxyMode" | "proxyUrl"> {
  const mode = input.proxyMode ?? "main";
  if (!PROXY_MODES.includes(mode))
    throw new HTTPException(400, { message: "Invalid proxy setting." });
  if (mode === "main") return {};
  if (mode === "off") return { proxyMode: "off" };
  const raw = typeof input.proxyUrl === "string" ? input.proxyUrl.trim() : "";
  // A proxy written without a scheme, such as 127.0.0.1:7890, is HTTP.
  const proxyUrl = raw && !raw.includes("://") ? "http://" + raw : raw;
  let url: URL | null = null;
  try {
    url = proxyUrl && !/\s/.test(proxyUrl) ? new URL(proxyUrl) : null;
  } catch {
    url = null;
  }
  if (!url || !PROXY_PROTOCOLS.includes(url.protocol) || !url.hostname)
    throw new HTTPException(400, {
      message:
        "Enter a proxy URL such as http://127.0.0.1:7890 (HTTP, HTTPS or SOCKS5).",
    });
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

export class LlmConversations {
  private readonly changeProvider = createSerializedRunner();
  private readonly providersDir: string;
  private readonly historyDir: string;
  private readonly mainProxy: CodexDeckProxyConfig | undefined;
  /**
   * `mainProxy` is Main settings' proxy as this process started with it:
   * providers left on "main" use it, in every home's runtime.
   */
  constructor(
    codexHome: string,
    options: { mainProxy?: CodexDeckProxyConfig } = {},
  ) {
    this.providersDir = join(codexHome, "codex-deck", "providers");
    this.historyDir = join(codexHome, "codex-deck", "conversation");
    this.mainProxy = options.mainProxy;
  }

  /** How every request to this provider leaves: chat, translation, models. */
  private route(provider: LlmProviderInput): ProxyRoute | undefined {
    if (provider.proxyMode === "off") return "direct";
    if (provider.proxyMode === "custom" && provider.proxyUrl)
      return { httpProxy: provider.proxyUrl, httpsProxy: provider.proxyUrl };
    return this.mainProxy;
  }

  private async provider(id: string): Promise<StoredProvider> {
    try {
      return JSON.parse(
        await readFile(join(this.providersDir, validId(id) + ".json"), "utf8"),
      );
    } catch (error) {
      if (hasCode(error, "ENOENT"))
        throw new HTTPException(404, { message: "Provider not found" });
      throw error;
    }
  }

  async providers() {
    const files = (await entries(this.providersDir)).filter(
      (file) =>
        file.isFile() &&
        file.name.endsWith(".json") &&
        UUID.test(file.name.slice(0, -5)),
    );
    const providers = await Promise.all(
      files.map(async (file) => {
        const id = file.name.slice(0, -5);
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
    await writeJson(join(this.providersDir, id + ".json"), provider, true);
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
      await writeJson(join(this.providersDir, id + ".json"), next);
      return describe(id, next);
    });
  }

  removeProvider(id: string, revision: string | undefined) {
    return this.changeProvider(async () => {
      await this.providerAtRevision(id, revision);
      await rm(join(this.providersDir, id + ".json"));
    });
  }

  private directory(providerId: string, conversationId: string) {
    return join(this.historyDir, validId(providerId), validId(conversationId));
  }

  private async turnFiles(dir: string) {
    return (await entries(dir))
      .filter((file) => file.isFile() && /^\d+\.json$/.test(file.name))
      .map((file) => file.name)
      .sort((a, b) => parseInt(a) - parseInt(b));
  }

  async list(providerId: string) {
    await this.provider(providerId);
    const dirs = await entries(join(this.historyDir, providerId));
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
            title: first.user.slice(0, 100),
            updatedAt: last.startedAt,
          };
        }),
    );
    return summaries
      .filter((s) => s !== null)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async read(providerId: string, id: string): Promise<LlmConversation> {
    const dir = this.directory(providerId, id);
    const files = await this.turnFiles(dir);
    if (!files.length)
      throw new HTTPException(404, { message: "Conversation not found" });
    const turns = await Promise.all(
      files.map((file) => readTurn(join(dir, file))),
    );
    return {
      id,
      title: turns[0].user.slice(0, 100),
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
      expectedTurns?: unknown;
      reasoningEffort?: unknown;
      model?: unknown;
    },
  ) {
    const { message, requestId, expectedTurns } = input;
    if (
      typeof message !== "string" ||
      !message.trim() ||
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
    if (files[expectedTurns]) {
      const existing = await readTurn(join(dir, files[expectedTurns]));
      if (
        existing.requestId === requestId &&
        existing.user === message &&
        (!modelOverride || modelOverride === existing.model) &&
        (!override || override === existing.reasoningEffort)
      )
        return;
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
      model: modelOverride ?? provider.model,
      reasoningEffort: override ?? provider.reasoningEffort,
    };
    try {
      await writeJson(path, turn, true);
    } catch (error) {
      if (!hasCode(error, "EEXIST")) throw error;
      const existing = await readTurn(path);
      if (
        existing.requestId === requestId &&
        existing.user === message &&
        (!modelOverride || modelOverride === existing.model) &&
        (!override || override === existing.reasoningEffort)
      )
        return;
      throw conflict;
    }
    // Return the receipt before waiting on inference, including for short-lived relay RPCs.
    void this.complete(
      { ...provider, model: turn.model },
      history,
      turn,
      path,
    ).catch(() => {
      console.error(
        "[codex-deck] Could not persist a provider reply for conversation",
        id,
      );
    });
  }

  private async complete(
    provider: LlmProviderInput,
    history: LlmTurn[],
    turn: LlmTurn,
    path: string,
  ) {
    const messages = history.flatMap((previous) =>
      previous.assistant
        ? [
            { role: "user", content: previous.user },
            { role: "assistant", content: previous.assistant },
          ]
        : [],
    );
    messages.push({ role: "user", content: turn.user });
    let result: Pick<LlmTurn, "assistant" | "error">;
    try {
      const reply = await requestChatCompletion(provider, messages, {
        route: this.route(provider),
        effort: turn.reasoningEffort,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        onThinking: async (partial) => {
          turn.thinking = partial;
          await writeJson(path, turn);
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
        error:
          "Could not read a reply from the provider. Check its API URL, proxy setting and connection.",
      };
    }
    await writeJson(path, { ...turn, ...result });
  }
}
