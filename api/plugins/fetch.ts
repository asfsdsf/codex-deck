import { EnvHttpProxyAgent, fetch as undiciFetch } from "undici";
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
  let agent: EnvHttpProxyAgent | null = null;
  const dispatcher = () => {
    const proxy = getProxy();
    const next = JSON.stringify([
      proxy?.httpProxy?.trim() ?? "",
      proxy?.httpsProxy?.trim() ?? "",
      proxy?.noProxy?.trim() ?? "",
    ]);
    if (next !== key) {
      void agent?.close().catch(() => {});
      key = next;
      agent =
        proxy?.httpProxy?.trim() || proxy?.httpsProxy?.trim()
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
