import type { EditableCodexHomeConfig } from "./codex-deck-config";

/** A setting that both Main and Current home settings have. */
export type HomeSetting = "translation" | "proxy";

/**
 * Whether an additional Codex home sets this setting itself. A home that
 * sets any translation key or proxy variable has set that setting.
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
    : Object.values(home.proxy).some((value) => value.trim());
}
