import assert from "node:assert/strict";
import test from "node:test";
import type { EditableCodexHomeConfig } from "../../web/codex-deck-config";
import { isHomeSettingSet } from "../../web/home-settings";

function homeSettings(
  overrides: Partial<EditableCodexHomeConfig> = {},
): EditableCodexHomeConfig {
  return {
    translationCommand: "",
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

  assert.equal(isHomeSettingSet("proxy", homeSettings()), false);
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
