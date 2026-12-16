/**
 * Proxy URLs the user types for a chat provider or an agent home. Browser
 * safe: the settings forms check them with the same rules as the server.
 */

/**
 * Where requests go: through the proxy in Main settings (the default),
 * through the item's own proxy, or directly.
 */
export type ProxyMode = "main" | "custom" | "off";

export const PROXY_MODES: readonly ProxyMode[] = ["main", "custom", "off"];

const PROXY_PROTOCOLS = ["http:", "https:", "socks:", "socks5:"];

export const PROXY_URL_HINT =
  "Enter a proxy URL such as http://127.0.0.1:7890 (HTTP, HTTPS or SOCKS5).";

/**
 * The proxy URL to save, or null when the text is not one. A proxy written
 * without a scheme, such as 127.0.0.1:7890, is HTTP.
 */
export function normalizeProxyUrl(text: string): string | null {
  const raw = text.trim();
  const value = raw && !raw.includes("://") ? "http://" + raw : raw;
  let url: URL | null = null;
  try {
    url = value && !/\s/.test(value) ? new URL(value) : null;
  } catch {
    url = null;
  }
  return url && PROXY_PROTOCOLS.includes(url.protocol) && url.hostname
    ? value
    : null;
}
