import {
  Agent,
  EnvHttpProxyAgent,
  fetch as undiciFetch,
  type Dispatcher,
} from "undici";
import type { CodexDeckProxyConfig } from "../config";
import { PluginError } from "./errors";

export type PluginFetch = (
  input: string | URL | Request,
  init?: RequestInit & { timeoutMs?: number },
) => Promise<Response>;

/**
 * fetch() that honours Codex Deck's configured proxy. One agent is shared per
 * proxy configuration; `signal` stops every request of a disposed plugin.
 */
export function createProxyFetch(
  getProxy: () => CodexDeckProxyConfig | undefined,
): (signal?: AbortSignal) => PluginFetch {
  let key: string | null = null;
  let agent: Dispatcher | null = null;
  const dispatcher = () => {
    const proxy = getProxy();
    const next = proxy?.disabledForHome
      ? "direct"
      : JSON.stringify([
          proxy?.httpProxy?.trim() ?? "",
          proxy?.httpsProxy?.trim() ?? "",
          proxy?.noProxy?.trim() ?? "",
        ]);
    if (next !== key) {
      void agent?.close().catch(() => {});
      key = next;
      agent = proxy?.disabledForHome
        ? new Agent()
        : proxy?.httpProxy?.trim() || proxy?.httpsProxy?.trim()
          ? new EnvHttpProxyAgent({
              httpProxy: proxy?.httpProxy?.trim() || undefined,
              httpsProxy: proxy?.httpsProxy?.trim() || undefined,
              noProxy: proxy?.noProxy?.trim() || undefined,
            })
          : null;
    }
    return agent;
  };
  return (owner) =>
    async (input, init = {}) => {
      const { timeoutMs, signal, ...rest } = init;
      const signals = [owner, signal ?? undefined].filter(
        (item): item is AbortSignal => !!item,
      );
      if (timeoutMs !== undefined) {
        if (!Number.isFinite(timeoutMs) || timeoutMs <= 0)
          throw new PluginError(
            "invalid-input",
            "timeoutMs must be a positive number.",
          );
        signals.push(AbortSignal.timeout(timeoutMs));
      }
      const combined = signals.length ? AbortSignal.any(signals) : undefined;
      const proxyAgent = dispatcher();
      try {
        if (!proxyAgent)
          return await fetch(input, { ...rest, signal: combined });
        // Node's Request and the installed undici's Request are distinct.
        // Keep native requests with Node's fetch, using the same dispatcher.
        if (input instanceof Request) {
          const options = { ...rest, signal: combined, dispatcher: proxyAgent };
          return await fetch(input, options);
        }
        // undici's types describe the same WHATWG objects as the DOM lib.
        return (await undiciFetch(
          input as never,
          {
            ...(rest as object),
            signal: combined,
            dispatcher: proxyAgent,
          } as never,
        )) as unknown as Response;
      } catch (error) {
        if (combined?.aborted) {
          const reason = combined.reason;
          if (reason instanceof Error && reason.name === "TimeoutError")
            throw new PluginError("timeout", "Request timed out.");
          throw new PluginError("canceled", "Request canceled.");
        }
        throw new PluginError(
          "upstream",
          error instanceof Error ? error.message : String(error),
        );
      }
    };
}
