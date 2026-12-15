import type { CodexDeckProxyConfig } from "./config";

const PROXY_ENV_KEYS = {
  httpProxy: "HTTP_PROXY",
  httpsProxy: "HTTPS_PROXY",
  noProxy: "NO_PROXY",
} as const;

const proxyProperties = Object.keys(PROXY_ENV_KEYS) as Array<
  keyof typeof PROXY_ENV_KEYS
>;

export function codexProxyEnvironment(
  proxy?: CodexDeckProxyConfig,
): NodeJS.ProcessEnv {
  if (proxy?.disabledForHome) {
    // spawn omits undefined values after this is merged over process.env.
    // NO_PROXY also keeps this home off a shared, possibly proxied server.
    return {
      HTTP_PROXY: undefined,
      http_proxy: undefined,
      HTTPS_PROXY: undefined,
      https_proxy: undefined,
      ALL_PROXY: undefined,
      all_proxy: undefined,
      NO_PROXY: "*",
      no_proxy: "*",
    };
  }
  const env: NodeJS.ProcessEnv = {};
  for (const property of proxyProperties) {
    const value = proxy?.[property]?.trim();
    if (!value) continue;
    const key = PROXY_ENV_KEYS[property];
    // HTTP clients differ in which spelling they prefer. Override both so
    // a lowercase value inherited from the shell cannot shadow the config.
    env[key] = value;
    env[key.toLowerCase()] = value;
  }
  return env;
}

/**
 * The proxy that `codexProxyEnvironment` put in an app-server's extra
 * environment. Variables the daemon inherited are not consulted.
 */
export function proxyConfigFromEnvironment(
  env?: NodeJS.ProcessEnv,
): CodexDeckProxyConfig {
  const proxy: CodexDeckProxyConfig = {};
  for (const property of proxyProperties) {
    const key = PROXY_ENV_KEYS[property];
    const value = env?.[key]?.trim() || env?.[key.toLowerCase()]?.trim();
    if (value) proxy[property] = value;
  }
  return proxy;
}

export function hasCodexProxyEnvironment(env?: NodeJS.ProcessEnv): boolean {
  return Object.values(PROXY_ENV_KEYS).some(
    (key) => !!(env?.[key]?.trim() || env?.[key.toLowerCase()]?.trim()),
  );
}

export function equalCodexProxyConfig(
  left?: CodexDeckProxyConfig,
  right?: CodexDeckProxyConfig,
): boolean {
  return (
    !!left?.disabledForHome === !!right?.disabledForHome &&
    proxyProperties.every(
      (property) => left?.[property]?.trim() === right?.[property]?.trim(),
    )
  );
}
