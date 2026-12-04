import assert from "node:assert/strict";
import test from "node:test";
import { settingsLinkFrom } from "../../web/settings-link";

test("?settings= names the plugin settings page to open and leaves the address", () => {
  assert.deepEqual(
    settingsLinkFrom(
      "http://127.0.0.1:12001/?settings=codex-deck.computer-use",
    ),
    { pluginId: "codex-deck.computer-use", cleaned: "http://127.0.0.1:12001/" },
  );
  // Other parameters (the browser side panel's embed flag) stay.
  assert.deepEqual(
    settingsLinkFrom(
      "http://mac.local:12001/?embed=browser-sidepanel&settings=codex-deck.browser-use#top",
    ),
    {
      pluginId: "codex-deck.browser-use",
      cleaned: "http://mac.local:12001/?embed=browser-sidepanel#top",
    },
  );
  // An empty request opens nothing but is still removed.
  assert.deepEqual(settingsLinkFrom("http://127.0.0.1:12001/?settings="), {
    pluginId: null,
    cleaned: "http://127.0.0.1:12001/",
  });
  // Addresses without it are left alone.
  for (const href of ["http://127.0.0.1:12001/?embed=x", "not a url"])
    assert.deepEqual(settingsLinkFrom(href), { pluginId: null, cleaned: href });
});
