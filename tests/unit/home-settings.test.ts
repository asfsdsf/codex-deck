import assert from "node:assert/strict";
import test from "node:test";
import {
  emptyTranslationConfig,
  type EditableCodexHomeConfig,
} from "../../web/codex-deck-config";
import { isHomeSettingSet } from "../../web/home-settings";

function homeSettings(
  overrides: Partial<EditableCodexHomeConfig> = {},
): EditableCodexHomeConfig {
  return {
    ...emptyTranslationConfig(),
    proxy: { httpProxy: "", httpsProxy: "", noProxy: "" },
    ...overrides,
  };
}

test("a home sets a setting only with a non-blank value", () => {
  assert.equal(isHomeSettingSet("translation", homeSettings()), false);
  assert.equal(
    isHomeSettingSet("translation", homeSettings({ translationCommand: "  " })),
    false,
  );
  assert.equal(
    isHomeSettingSet(
      "translation",
      homeSettings({ translationCommand: "translate $PROMPT" }),
    ),
    true,
  );
  // Choosing a backend or provider, or a prompt, sets the home's translation.
  for (const overrides of [
    { translationBackend: "macos" },
    { translationProvider: "llm:provider" },
    { translationPrompt: "Translate." },
  ] as const) {
    assert.equal(
      isHomeSettingSet("translation", homeSettings(overrides)),
      true,
    );
  }

  assert.equal(isHomeSettingSet("proxy", homeSettings()), false);
  // No proxy is an override even when every proxy field is empty.
  for (const disabledForHome of [true, false]) {
    const home = homeSettings();
    home.proxy.disabledForHome = disabledForHome;
    assert.equal(isHomeSettingSet("proxy", home), disabledForHome);
  }
  assert.equal(
    isHomeSettingSet(
      "proxy",
      homeSettings({ proxy: { httpProxy: " ", httpsProxy: "", noProxy: "" } }),
    ),
    false,
  );
  // Any one proxy variable sets the home's proxy.
  assert.equal(
    isHomeSettingSet(
      "proxy",
      homeSettings({
        proxy: { httpProxy: "", httpsProxy: "", noProxy: "localhost" },
      }),
    ),
    true,
  );
});
