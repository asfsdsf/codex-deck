import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, expect } from "./helpers/codex-deck-fixture";
import { CodexDeckPage } from "./pages/codex-deck-page";

test("settings display effective config values without saving inherited fields", async ({
  page,
  app,
}) => {
  // Model effective values that differ from the file without changing the
  // developer's config.
  await page.route("**/api/codex-deck/config", async (route) => {
    const response = await route.fetch();
    const file = await response.json();
    await route.fulfill({
      response,
      json: {
        ...file,
        effectiveConfig: {
          ...file.effectiveConfig,
          port: 14000,
          dev: false,
          open: false,
          translationCommand: "printf inherited",
          proxy: {
            httpProxy: "http://127.0.0.1:7890",
            httpsProxy: "http://127.0.0.1:7890",
            noProxy: "localhost,127.0.0.1,::1",
          },
          remote: { username: "inherited-user" },
          conversationHover: { model: true, timestamp: false },
        },
      },
    });
  });
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await page
    .getByRole("button", { name: "Codex Deck settings", exact: true })
    .click();
  const settings = page.getByRole("dialog", { name: "Settings", exact: true });
  await expect(settings.getByLabel("Port", { exact: false })).toHaveValue(
    "14000",
  );
  await expect(
    settings
      .getByRole("group", { name: "Development CORS" })
      .getByRole("button", { name: "Off", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    settings
      .getByRole("group", { name: "Open browser on startup" })
      .getByRole("button", { name: "Off", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    settings.getByRole("button", { name: "Apply changes", exact: true }),
  ).toBeDisabled();

  await settings
    .getByRole("button", { name: "Translation", exact: true })
    .click();
  await expect(
    settings.getByLabel("Translation command", { exact: false }),
  ).toHaveValue("printf inherited");
  await settings.getByRole("button", { name: "Proxy", exact: true }).click();
  await expect(settings.getByLabel("HTTP_PROXY", { exact: true })).toHaveValue(
    "http://127.0.0.1:7890",
  );
  await expect(settings.getByLabel("HTTPS_PROXY", { exact: true })).toHaveValue(
    "http://127.0.0.1:7890",
  );
  await expect(settings.getByLabel("NO_PROXY", { exact: true })).toHaveValue(
    "localhost,127.0.0.1,::1",
  );
  await settings.getByRole("button", { name: "Remote", exact: true }).click();
  await expect(settings.getByLabel("Username", { exact: true })).toHaveValue(
    "inherited-user",
  );
  await settings
    .getByRole("button", { name: "Floating tip", exact: true })
    .click();
  await expect(
    settings.getByRole("checkbox", { name: "Model", exact: true }),
  ).toBeChecked();
  await expect(
    settings.getByRole("checkbox", { name: "Message time", exact: true }),
  ).not.toBeChecked();
  await settings
    .getByRole("checkbox", { name: "Input tokens", exact: true })
    .uncheck();
  await settings
    .getByRole("button", { name: "Apply changes", exact: true })
    .click();
  await expect(
    settings.getByText("Settings applied", { exact: true }),
  ).toBeVisible();
  const saved = await readFile(
    join(app.rootDir, "codex-deck", "config.toml"),
    "utf-8",
  );
  expect(saved).toContain("input_tokens = false");
  expect(saved).not.toMatch(
    /port =|open =|dev =|translation_command =|http_proxy =|https_proxy =|no_proxy =|username =|model =|timestamp =/,
  );
  await settings.getByRole("button", { name: "General", exact: true }).click();
  await expect(settings.getByLabel("Port", { exact: false })).toHaveValue(
    "14000",
  );
  await settings.getByRole("button", { name: "Close settings" }).click();
  await expect(settings).not.toBeVisible();
  await page
    .getByRole("button", { name: "Codex Deck settings", exact: true })
    .click();
  await expect(settings).toBeVisible();
  await expect(
    settings.getByText("Loading settings", { exact: true }),
  ).not.toBeVisible();
  await expect(settings.getByLabel("Port", { exact: false })).toHaveValue(
    "14000",
  );
});

test("No proxy affects only the selected Codex home and keeps its saved proxy", async ({
  page,
  app,
}) => {
  const work = join(app.rootDir, "work");
  const workFile = join(work, "codex-deck", "config.toml");
  await mkdir(join(work, "codex-deck"), { recursive: true });
  await writeFile(workFile, '[proxy]\nhttps_proxy = "http://work:7890"\n');
  const url = app.baseURL + "/api/codex-deck/config";
  const { revision } = await (await page.request.get(url)).json();
  const content = [
    "[proxy]",
    'http_proxy = "http://main:7890"',
    "",
    "[codex_homes.work]",
    "path = " + JSON.stringify(work),
    'label = "Work"',
    "",
  ].join("\n");
  expect(
    (await page.request.post(url, { data: { revision, content } })).ok(),
  ).toBe(true);

  await new CodexDeckPage(page).goto(app.baseURL);
  await page.getByRole("button", { name: /^Codex home:/ }).click();
  await page.getByRole("menuitemradio", { name: /Work/ }).click();
  await page
    .getByRole("button", { name: "Codex Deck settings", exact: true })
    .click();
  const settings = page.getByRole("dialog", { name: "Settings", exact: true });
  await settings
    .getByRole("tab", { name: /Current home settings.*Work/ })
    .click();
  await settings.getByRole("button", { name: "Proxy", exact: true }).click();
  const toggle = settings.getByRole("checkbox", {
    name: "No proxy for this home",
  });
  const http = settings.getByLabel("HTTP_PROXY", { exact: true });
  const https = settings.getByLabel("HTTPS_PROXY", { exact: true });
  const apply = settings.getByRole("button", { name: "Apply changes" });
  await expect(http).toHaveAttribute("placeholder", "http://main:7890");
  await expect(https).toHaveValue("http://work:7890");
  await toggle.check();
  await expect(http).toBeDisabled();
  await expect(https).toBeDisabled();
  await apply.click();
  await expect(settings.getByText("Applied now: proxy")).toBeVisible();
  expect(await readFile(workFile, "utf8")).toContain(
    "disabled_for_home = true",
  );
  expect(
    await readFile(join(app.rootDir, "codex-deck", "config.toml"), "utf8"),
  ).toBe(content);

  await settings.getByRole("button", { name: "Reload settings" }).click();
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  await expect(https).toBeEnabled();
  await expect(https).toHaveValue("http://work:7890");
  await apply.click();
  await expect(settings.getByText("Applied now: proxy")).toBeVisible();
  expect(await readFile(workFile, "utf8")).toBe(
    '[proxy]\nhttps_proxy = "http://work:7890"\n',
  );
});

test("closing during a reload keeps settings usable on reopen", async ({
  page,
  app,
}) => {
  let reads = 0;
  let releaseReload!: () => void;
  let reloadStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    reloadStarted = resolve;
  });
  const released = new Promise<void>((resolve) => {
    releaseReload = resolve;
  });
  await page.route("**/api/codex-deck/config", async (route) => {
    if (route.request().method() === "GET" && ++reads === 2) {
      reloadStarted();
      await released;
    }
    await route.continue();
  });
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  const open = page.getByRole("button", {
    name: "Codex Deck settings",
    exact: true,
  });
  const settings = page.getByRole("dialog", { name: "Settings", exact: true });
  await open.click();
  await expect(settings.getByLabel("Port", { exact: false })).toBeVisible();
  await settings
    .getByRole("button", { name: "Reload settings", exact: true })
    .click();
  await started;
  try {
    await settings.getByRole("button", { name: "Close settings" }).click();
    await open.click();
    await expect(settings.getByLabel("Port", { exact: false })).toBeEnabled();
  } finally {
    releaseReload();
  }
  await expect(
    settings.getByText("Loading settings", { exact: true }),
  ).not.toBeVisible();
  await expect(settings.getByLabel("Port", { exact: false })).toBeEnabled();
});

test("a delayed background refresh preserves edits and their saved revision", async ({
  page,
  app,
}) => {
  let reads = 0;
  let releaseRefresh!: () => void;
  let refreshStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    refreshStarted = resolve;
  });
  const released = new Promise<void>((resolve) => {
    releaseRefresh = resolve;
  });
  await page.route("**/api/codex-deck/config", async (route) => {
    if (route.request().method() === "GET" && ++reads === 2) {
      const response = await route.fetch();
      refreshStarted();
      await released;
      await route.fulfill({ response });
      return;
    }
    await route.continue();
  });
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  const open = page.getByRole("button", {
    name: "Codex Deck settings",
    exact: true,
  });
  const settings = page.getByRole("dialog", { name: "Settings", exact: true });
  const port = settings.getByLabel("Port", { exact: false });
  await open.click();
  await expect(port).toBeVisible();
  await settings.getByRole("button", { name: "Close settings" }).click();
  await open.click();
  await started;
  try {
    await port.fill("14001");
    await settings
      .getByRole("button", { name: "Apply changes", exact: true })
      .click();
    await expect(
      settings.getByText("Settings applied", { exact: true }),
    ).toBeVisible();
  } finally {
    releaseRefresh();
  }
  await expect(port).toHaveValue("14001");
  await port.fill("14002");
  await settings
    .getByRole("button", { name: "Apply changes", exact: true })
    .click();
  await expect(
    settings.getByText("Settings applied", { exact: true }),
  ).toBeVisible();
  expect(
    await readFile(join(app.rootDir, "codex-deck", "config.toml"), "utf-8"),
  ).toContain("port = 14002");
});

test("closing settings asks before dropping unsaved forms and keeps blank home rows", async ({
  page,
  app,
}) => {
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  const open = page.getByRole("button", {
    name: "Codex Deck settings",
    exact: true,
  });
  const settings = page.getByRole("dialog", { name: "Settings", exact: true });
  const discardPrompt = page.getByRole("dialog", {
    name: "Discard unsaved changes?",
    exact: true,
  });
  const close = settings.getByRole("button", { name: "Close settings" });
  await open.click();
  const port = settings.getByLabel("Port", { exact: false });
  await expect(port).toBeVisible();
  await port.fill("14500");

  // Keep editing leaves the form as it was.
  await close.click();
  await discardPrompt
    .getByRole("button", { name: "Keep editing", exact: true })
    .click();
  await expect(discardPrompt).toBeHidden();
  await expect(port).toHaveValue("14500");

  // Discard closes, and the next opening starts from the saved settings.
  await close.click();
  await discardPrompt
    .getByRole("button", { name: "Discard", exact: true })
    .click();
  await expect(settings).toBeHidden();
  await open.click();
  await expect(port).toHaveValue("");

  // A blank home row is not a change to ask about, and it is still there
  // when settings open again.
  await settings
    .getByRole("button", { name: "Codex homes", exact: true })
    .click();
  await settings.getByRole("button", { name: "Add home", exact: true }).click();
  await expect(settings.getByLabel("Home ID", { exact: true })).toBeVisible();
  await close.click();
  await expect(settings).toBeHidden();
  await expect(discardPrompt).toHaveCount(0);
  await open.click();
  await settings
    .getByRole("button", { name: "Codex homes", exact: true })
    .click();
  await expect(settings.getByLabel("Home ID", { exact: true })).toBeVisible();
});

test("appearance settings apply at once and survive a reload", async ({
  page,
  app,
}) => {
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await page
    .getByRole("button", { name: "Codex Deck settings", exact: true })
    .click();
  const settings = page.getByRole("dialog", { name: "Settings", exact: true });
  await settings
    .getByRole("button", { name: "Appearance", exact: true })
    .click();
  await settings
    .getByRole("radio", { name: "Light", exact: true })
    .check({ force: true });
  await settings.getByRole("slider", { name: "Text size" }).fill("120");
  await settings
    .getByRole("radio", { name: "Purple", exact: true })
    .check({ force: true });
  await settings.getByRole("radio", { name: /^Wide/ }).check({ force: true });

  const root = page.locator("html");
  await expect(root).toHaveAttribute("data-theme", "light");
  await expect(root).toHaveAttribute("data-accent", "purple");
  await expect(root).toHaveAttribute("data-conversation-width", "wide");
  // Section titles are text-sm (14px).
  await expect(
    settings.getByRole("heading", { name: "Theme", exact: true }),
  ).toHaveCSS("font-size", "16.8px");
  // Appearance lives in the browser, not in the config file.
  await expect(
    settings.getByRole("button", { name: "Apply changes", exact: true }),
  ).toBeDisabled();

  await page.reload();
  await expect(root).toHaveAttribute("data-accent", "purple");
  await expect(root).toHaveAttribute("style", /--app-font-scale: 1\.2/);

  await page
    .getByRole("button", { name: "Codex Deck settings", exact: true })
    .click();
  await settings
    .getByRole("button", { name: "Appearance", exact: true })
    .click();
  await expect(
    settings.getByRole("radio", { name: "Light", exact: true }),
  ).toBeChecked();
  await settings
    .getByRole("button", { name: "Reset all appearance settings" })
    .click();
  await expect(root).not.toHaveAttribute("data-accent", /.*/);
  await expect(root).not.toHaveAttribute("style", /--app-font-scale/);
  await expect(
    settings.getByRole("radio", { name: "System", exact: true }),
  ).toBeChecked();
});
