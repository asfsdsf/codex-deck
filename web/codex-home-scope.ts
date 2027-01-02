export const MAIN_CODEX_HOME_ID = "main";

let activeCodexHomeId = MAIN_CODEX_HOME_ID;

/** A chat provider (`llm:`) or an agent (`agent:`): no Codex runs there. */
export function isNonCodexOriginId(homeId: string): boolean {
  return homeId.startsWith("llm:") || homeId.startsWith("agent:");
}

export function getActiveCodexHomeId(): string {
  return activeCodexHomeId;
}

/**
 * The Codex home whose `/api/*` routes serve a page: a chat provider or an
 * agent home is served by the main home (its plugins and their events too).
 */
export function apiCodexHomeId(homeId = activeCodexHomeId): string {
  return isNonCodexOriginId(homeId) ? MAIN_CODEX_HOME_ID : homeId;
}

export function setActiveCodexHomeId(homeId: string): void {
  const normalized = homeId.trim();
  activeCodexHomeId = normalized || MAIN_CODEX_HOME_ID;
}

export function addCodexHomeToApiUrl(
  url: string,
  homeId = activeCodexHomeId,
): string {
  if (
    !url.startsWith("/api/") ||
    url.startsWith("/api/codex-homes") ||
    url.startsWith("/api/codex-deck/config") ||
    // The listening address belongs to the connected Deck process.
    url === "/api/system/context" ||
    // A chat provider or an agent has no Codex home of its own: its pages
    // use the main home's services (translation, files, plugins).
    isNonCodexOriginId(homeId)
  ) {
    return url;
  }
  const normalizedHomeId = homeId.trim() || MAIN_CODEX_HOME_ID;
  if (normalizedHomeId === MAIN_CODEX_HOME_ID) {
    return url;
  }
  return pinCodexHomeToApiUrl(url, normalizedHomeId);
}

/** A conversation can be embedded in another home. An explicit main home
 * must survive the transport adding the page's home to unscoped requests. */
export function pinCodexHomeToApiUrl(url: string, homeId?: string): string {
  if (!homeId) return url;
  const parsed = new URL(url, "http://codex-deck.local");
  if (!parsed.searchParams.has("codexHome"))
    parsed.searchParams.set("codexHome", apiCodexHomeId(homeId));
  return `${parsed.pathname}${parsed.search}`;
}

/**
 * The home, chat provider or agent a page address names in its fragment
 * (`/#work`, `/#llm:openai`); the main home when it names none.
 */
export function codexHomeIdFromHash(hash: string): string {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    // A fragment that is not valid percent-encoding is read as written.
  }
  return decoded.trim() || MAIN_CODEX_HOME_ID;
}

/** `href` with its fragment naming `homeId`; the main home leaves none. */
export function hrefWithCodexHome(href: string, homeId: string): string {
  const hashStart = href.indexOf("#");
  const base = hashStart === -1 ? href : href.slice(0, hashStart);
  const normalized = homeId.trim();
  if (!normalized || normalized === MAIN_CODEX_HOME_ID) return base;
  // A colon is legal in a fragment and keeps `llm:` and `agent:` ids readable.
  return `${base}#${encodeURIComponent(normalized).replace(/%3A/gi, ":")}`;
}
