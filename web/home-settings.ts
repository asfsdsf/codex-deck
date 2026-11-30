import type { EditableCodexHomeConfig } from "./codex-deck-config";

/** A setting that both Main and Current home settings have. */
export type HomeSetting = "translation" | "proxy";

/**
 * Whether an additional Codex home sets this setting itself. A home that
 * sets any proxy variable has set its proxy.
 */
export function isHomeSettingSet(
  setting: HomeSetting,
  home: EditableCodexHomeConfig,
): boolean {
  return setting === "translation"
    ? Boolean(home.translationCommand.trim())
    : Object.values(home.proxy).some((value) => value.trim());
}
