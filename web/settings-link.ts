/**
 * `?settings=<plugin id>` opens that plugin's settings page when Codex Deck
 * loads, so other apps can link straight to it. The Computer Use helper's
 * panel opens `?settings=codex-deck.computer-use` from its Codex Deck
 * settings button.
 */
export const SETTINGS_LINK_PARAM = "settings";

/** The plugin whose settings `href` asks for, and `href` without the request. */
export function settingsLinkFrom(href: string): {
  pluginId: string | null;
  cleaned: string;
} {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return { pluginId: null, cleaned: href };
  }
  const pluginId = url.searchParams.get(SETTINGS_LINK_PARAM)?.trim() || null;
  if (!url.searchParams.has(SETTINGS_LINK_PARAM))
    return { pluginId: null, cleaned: href };
  url.searchParams.delete(SETTINGS_LINK_PARAM);
  return { pluginId, cleaned: url.toString() };
}
