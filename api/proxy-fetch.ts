import {
  Agent,
  EnvHttpProxyAgent,
  fetch as undiciFetch,
  type Dispatcher,
} from "undici";
import type { CodexDeckProxyConfig } from "./config";

/**
 * How a request reaches its server: through the proxies in a config (none
 * when it is empty), or `"direct"`, which also ignores proxy variables the
 * daemon inherited.
 */
export type ProxyRoute = CodexDeckProxyConfig | "direct";

const MAX_DISPATCHERS = 8;
// One connection pool per route, so repeated requests reuse connections.
const dispatchers = new Map<string, Dispatcher>();

/** A proxy written without a scheme, such as `127.0.0.1:7890`, is HTTP. */
function proxyUrl(value: string | undefined): string {
  const trimmed = value?.trim() ?? "";
  return !trimmed || trimmed.includes("://") ? trimmed : "http://" + trimmed;
}

function routeKey(route: ProxyRoute | undefined): string | null {
  // A home that opts out passes NO_PROXY=* to Codex. Its in-process model
  // requests must also bypass any proxy on the global fetch dispatcher.
  if (route === "direct" || route?.noProxy?.trim() === "*") return "direct";
  const httpProxy = proxyUrl(route?.httpProxy);
  const httpsProxy = proxyUrl(route?.httpsProxy);
  if (!httpProxy && !httpsProxy) return null;
  return JSON.stringify([httpProxy, httpsProxy, route?.noProxy?.trim() ?? ""]);
}

function dispatcherFor(key: string): Dispatcher {
  const cached = dispatchers.get(key);
  if (cached) {
    dispatchers.delete(key);
    dispatchers.set(key, cached);
    return cached;
  }
  let dispatcher: Dispatcher;
  if (key === "direct") {
    dispatcher = new Agent();
  } else {
    const [httpProxy, httpsProxy, noProxy] = JSON.parse(key) as string[];
    // Empty strings, not undefined, so the daemon's own HTTP(S)_PROXY and
    // NO_PROXY variables never fill a value the route leaves out. An HTTP
    // request through an HTTP proxy is forwarded as curl does, not tunneled.
    dispatcher = new EnvHttpProxyAgent({
      httpProxy,
      httpsProxy,
      noProxy,
      proxyTunnel: false,
    });
  }
  dispatchers.set(key, dispatcher);
  if (dispatchers.size > MAX_DISPATCHERS) {
    const [oldest, evicted] = dispatchers.entries().next().value!;
    dispatchers.delete(oldest);
    // close() lets requests already running on it finish.
    void evicted.close().catch(() => {});
  }
  return dispatcher;
}

/**
 * fetch() along a proxy route. Without a proxy it is the global fetch, as
 * before proxies applied; a proxy, or `"direct"`, uses undici's own fetch
 * with a dispatcher for that route.
 */
export function proxiedFetch(
  route: ProxyRoute | undefined,
  input: string | URL,
  init: RequestInit = {},
): Promise<Response> {
  const key = routeKey(route);
  if (key === null) return fetch(input, init);
  // undici's types describe the same WHATWG objects as the DOM lib.
  return undiciFetch(input, {
    ...(init as object),
    dispatcher: dispatcherFor(key),
  } as never) as unknown as Promise<Response>;
}
