import type { EditableCodexHomeConfig } from "./codex-deck-config";

/** A setting that both Main and Current home settings have. */
export type HomeSetting = "translation" | "proxy";

/**
 * Whether an additional Codex home sets this setting itself. A home that
 * opts out of proxies also overrides Main settings, even with blank fields.
 */
export function isHomeSettingSet(
  setting: HomeSetting,
  home: EditableCodexHomeConfig,
): boolean {
  return setting === "translation"
    ? Boolean(
        home.translationBackend ||
        home.translationCommand.trim() ||
        home.translationProvider.trim() ||
        home.translationPrompt.trim(),
      )
    : Boolean(
        home.proxy.disabledForHome ||
        home.proxy.httpProxy.trim() ||
        home.proxy.httpsProxy.trim() ||
        home.proxy.noProxy.trim(),
      );
}
