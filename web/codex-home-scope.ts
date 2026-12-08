export const MAIN_CODEX_HOME_ID = "main";

let activeCodexHomeId = MAIN_CODEX_HOME_ID;

/** A chat provider (`llm:`) or an agent (`agent:`): no Codex runs there. */
export function isNonCodexOriginId(homeId: string): boolean {
  return homeId.startsWith("llm:") || homeId.startsWith("agent:");
}

export function getActiveCodexHomeId(): string {
  return activeCodexHomeId;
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
  const parsed = new URL(url, "http://codex-deck.local");
  if (!parsed.searchParams.has("codexHome"))
    parsed.searchParams.set("codexHome", normalizedHomeId);
  return `${parsed.pathname}${parsed.search}`;
}
