import { expect, test } from "./helpers/codex-deck-fixture";
import { CodexDeckPage } from "./pages/codex-deck-page";
import {
  installPluginPackage,
  notesClientModule,
  notesServerModule,
  pluginPackage,
  pluginSnapshot,
  setPluginEnabled,
  writePluginFolder,
} from "./helpers/plugin-packages";

const NOTES_ID = "example.notes";
const notesPackage = pluginPackage(
  {
    id: NOTES_ID,
    name: "Notebook",
    author: "Example team",
    description: "Workspace notes",
    server: "server.mjs",
    client: "client.mjs",
  },
  {
    "server.mjs": notesServerModule(NOTES_ID),
    "client.mjs": notesClientModule({
      panes: [{ side: "right", id: "notes", title: "Notes page" }],
      settings: { title: "Notebook settings" },
    }),
  },
);

test("the sidebar and /plugins share a window that lists both plugin systems", async ({
  app,
  context,
  page,
  request,
}) => {
  let codexPluginInstalled = false;
  let codexPluginInstallRequests = 0;
  const codexPluginsSnapshot = () => ({
    enabled: true,
    disabledReason: null,
    marketplaces: [
      {
        name: "example-market",
        displayName: "Example",
        path: null,
        removable: false,
        upgradable: false,
        plugins: [
          {
            id: "example.codex",
            name: "Example Codex plugin",
            displayName: "Example Codex plugin",
            description: "An upstream Codex plugin.",
            developer: "Example team",
            category: null,
            marketplaceName: "example-market",
            installed: codexPluginInstalled,
            enabled: codexPluginInstalled,
            statusLabel: codexPluginInstalled ? "Installed" : "Available",
            authPolicy: null,
            featured: false,
            canToggle: codexPluginInstalled,
            canInstall: !codexPluginInstalled,
            installBlockedReason: null,
            canUninstall: codexPluginInstalled,
            uninstallBlockedReason: null,
            sourceSummary: "Example marketplace",
            keywords: [],
          },
        ],
      },
    ],
    loadErrors: [],
  });
  await page.route("**/api/codex/plugins**", async (route) => {
    if (
      route.request().method() === "POST" &&
      new URL(route.request().url()).pathname === "/api/codex/plugins/install"
    ) {
      const payload = route.request().postDataJSON();
      expect(payload).toMatchObject({
        pluginId: "example.codex",
        marketplaceName: "example-market",
      });
      codexPluginInstalled = true;
      codexPluginInstallRequests++;
      await route.fulfill({
        json: {
          snapshot: codexPluginsSnapshot(),
          authPolicy: null,
          appsNeedingAuth: [],
        },
      });
      return;
    }
    await route.fulfill({ json: codexPluginsSnapshot() });
  });
  // Plugin failures surface as console errors ("Plugin … failed") or page
  // errors; failed loads of the fixture's synthetic Codex threads do not count.
  const pluginErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error" && /plugin/i.test(message.text()))
      pluginErrors.push(message.text());
  });
  page.on("pageerror", (error) => pluginErrors.push(String(error)));
  await context.addInitScript(() =>
    localStorage.setItem("codex-deck:theme:v1", "light"),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await ui.selectSession("Review the launch checklist");

  await page.getByRole("button", { name: "plugins", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Plugins" });
  const deck = dialog.locator("section").filter({
    has: page.getByRole("heading", { name: "Codex Deck plugins", exact: true }),
  });
  await expect(
    dialog.getByText(/A plugin is a folder with plugin\.json and its/),
  ).toBeVisible();
  await expect(dialog.getByText("Codex", { exact: true })).toBeVisible();
  await expect(
    dialog.getByText("Codex Deck", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    dialog.getByText("Example Codex plugin", { exact: false }).first(),
  ).toBeVisible();
  const codexPlugin = dialog
    .locator("li")
    .filter({ hasText: "Example Codex plugin" });
  await codexPlugin
    .getByRole("button", { name: "Install", exact: true })
    .click();
  const installConfirmation = dialog.getByRole("alertdialog", {
    name: "Confirm plugin change",
  });
  await expect(installConfirmation).toBeVisible();
  await expect(installConfirmation).toBeInViewport();
  await expect(installConfirmation).toContainText(
    "Install Example Codex plugin?",
  );
  await installConfirmation
    .getByRole("button", { name: "Install plugin", exact: true })
    .click();
  await expect.poll(() => codexPluginInstallRequests).toBe(1);
  await expect(
    dialog.getByText("Installed Example Codex plugin.", { exact: true }),
  ).toBeVisible();

  // A Deck package is reviewed, trusted and installed from its folder.
  await deck
    .getByLabel("Plugin package folder")
    .setInputFiles(await writePluginFolder(notesPackage, "notebook"));
  await expect(deck.getByText("Example team · v1.0.0 · Package")).toBeVisible();
  await expect(deck.getByRole("note")).toContainText(
    "Plugins run as trusted code in Codex Deck",
  );
  await expect(
    deck.getByText("server: server.mjs, client: client.mjs"),
  ).toBeVisible();
  const importPlugin = deck.getByRole("button", {
    name: "Import for this Codex home",
  });
  await expect(importPlugin).toBeDisabled();
  await deck.getByRole("checkbox", { name: "I trust this plugin." }).check();
  await importPlugin.click();
  await expect(
    deck.getByRole("heading", { name: "Notebook", exact: true }),
  ).toBeVisible();
  await expect(
    deck.getByRole("button", { name: "Disable", exact: true }),
  ).toBeVisible();
  await expect(deck.getByText("Active", { exact: true })).toBeVisible();
  await deck.getByRole("button", { name: "Logs", exact: true }).click();
  await expect(deck.getByRole("heading", { name: "Logs" })).toBeVisible();

  // Its client module mounts in the page (no iframes) and reaches its server.
  await expect(page.locator("iframe")).toHaveCount(0);
  await deck
    .getByRole("button", { name: "Open Notes page", exact: true })
    .click();
  await expect(dialog).toBeHidden();
  const pane = page.locator(".pane-right");
  await expect(
    pane.getByRole("heading", { name: "Notebook contents" }),
  ).toBeVisible();
  await expect(pane.locator("[data-notes-thread]")).toContainText(
    app.sessions.alpha,
  );
  await expect(pane.locator("[data-notes-server]")).toHaveText(
    "Saved plugin note",
  );
  await expect(page.locator("iframe")).toHaveCount(0);

  await setPluginEnabled(request, app.baseURL, NOTES_ID, false);
  await expect(
    pane.getByRole("heading", { name: "Notebook contents" }),
  ).toHaveCount(0);

  await pane.getByRole("button", { name: "Collapse right sidebar" }).click();
  await ui.collapseLeftPane();
  const draft = page.getByPlaceholder("Ask Codex anything...");
  await draft.fill("/plugins");
  await draft.press("Enter");
  await expect(page.getByRole("dialog", { name: "Plugins" })).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();

  await page.getByRole("button", { name: "Expand left pane" }).click();
  await page.getByRole("button", { name: "plugins", exact: true }).click();
  await deck
    .getByRole("searchbox", { name: "Search Deck plugins" })
    .fill("Notebook");
  await deck.getByRole("button", { name: /^Notebook/ }).click();
  await expect(
    deck.getByRole("button", { name: "Enable", exact: true }),
  ).toBeVisible();
  await expect(deck.getByText("Disabled", { exact: true })).toBeVisible();
  expect(pluginErrors).toEqual([]);
});

test("Codex plugin pages filter the entire catalog and refresh only on request", async ({
  app,
  page,
}) => {
  let refreshes = 0;
  await page.route("**/api/codex/plugins**", async (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.has("refresh")) refreshes++;
    const number = Number(params.get("page"));
    const filtered = params.get("q") === "calendar" || params.has("installed");
    const last = number === 2 || filtered;
    const name = last ? "Schedule meetings" : "Take notes";
    await route.fulfill({
      json: {
        enabled: true,
        disabledReason: null,
        page: {
          number,
          size: 1,
          total: 2,
          installed: 1,
          matched: filtered ? 1 : 2,
        },
        marketplaces: [
          {
            name: "catalog",
            displayName: "Catalog",
            plugins: [
              {
                id: name,
                name,
                displayName: name,
                marketplaceName: "catalog",
                installed: last,
              },
            ],
          },
        ],
        loadErrors: [],
      },
    });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await page.getByRole("button", { name: "plugins", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Plugins" });
  const list = dialog.getByRole("list", { name: "Codex plugins" });
  const pager = dialog
    .getByRole("navigation", { name: "Codex plugin pages" })
    .first();
  await expect(list).toContainText("Take notes");
  await expect(
    dialog.getByRole("tab", { name: "Installed (1)" }),
  ).toBeVisible();
  await pager.getByRole("button", { name: "Next" }).click();
  await expect(list).toContainText("Schedule meetings");
  await expect(pager).toContainText("2–2 of 2");
  await pager.getByRole("button", { name: "Previous" }).click();
  await expect(list).toContainText("Take notes");
  const search = dialog.getByRole("searchbox", {
    name: "Search plugins",
    exact: true,
  });
  await search.fill("calendar");
  await expect(list).toContainText("Schedule meetings");
  await expect(pager).toHaveCount(0);
  await search.clear();
  await expect(list).toContainText("Take notes");
  await dialog.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect.poll(() => refreshes).toBe(1);
  await dialog.getByRole("tab", { name: "Installed (1)" }).click();
  await expect(list).toContainText("Schedule meetings");
  expect(refreshes).toBe(1);
  expect(
    await dialog.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
  ).toBe(true);
});

test("built-in plugins expose optional enablement, states and plugin pages", async ({
  app,
  context,
  page,
  request,
}) => {
  await context.addInitScript(() =>
    localStorage.setItem("codex-deck:theme:v1", "light"),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await ui.selectSession("Review the launch checklist");
  await page.getByRole("button", { name: "plugins", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Plugins", exact: true });
  const search = dialog.getByRole("searchbox", { name: "Search Deck plugins" });
  const filters = dialog.getByRole("button", { name: /^Filters/ });
  const filter = (name: string) =>
    dialog.getByRole("checkbox", { name, exact: true });
  const builtIn = filter("Built-in");
  const notBuiltIn = filter("Not built-in");
  const enabled = filter("Enabled");
  const disabled = filter("Disabled");
  const thisHome = filter("This Codex home");
  const allHomes = filter("All Codex homes");
  const active = filter("Active");
  const failed = filter("Failed");
  const clear = dialog.getByRole("button", {
    name: "Clear search and filters",
  });
  const back = dialog.getByRole("button", { name: "Back to plugins" });
  const recap = dialog
    .locator("li")
    .filter({ has: page.getByText("Conversation recap", { exact: true }) });
  await expect(recap.getByText("Built-in", { exact: true })).toBeVisible();
  await expect(recap.getByText("Active", { exact: true })).toBeVisible();
  await expect(filters).toHaveAttribute("aria-expanded", "false");
  await expect(builtIn).toBeHidden();
  await filters.click();
  await builtIn.check();
  await enabled.check();
  await expect(filters).toHaveText("Filters (2)");
  await filters.click();
  await expect(builtIn).toBeHidden();
  const openRecap = recap.getByRole("button", { name: /^Conversation recap/ });
  await openRecap.click();
  await expect(
    dialog.getByRole("button", { name: "Uninstall", exact: true }),
  ).toHaveCount(0);
  await expect(
    dialog.getByRole("button", { name: "Open Conversation recap" }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Disable", exact: true }).click();
  await expect(
    dialog.getByRole("button", { name: "Enable", exact: true }),
  ).toBeVisible();
  await expect
    .poll(
      async () =>
        (await pluginSnapshot(request, app.baseURL, "codex-deck.recap"))
          ?.enabled,
    )
    .toBe(false);
  await back.click();
  await expect(recap).toHaveCount(0);
  await expect(filters).toHaveText("Filters (2)");
  await filters.click();
  await expect(builtIn).toBeChecked();
  await expect(enabled).toBeChecked();
  await disabled.check();
  await expect(recap).toBeVisible();
  await enabled.uncheck();
  await openRecap.click();
  await dialog.getByRole("button", { name: "Enable", exact: true }).click();
  await expect(
    dialog.getByRole("button", { name: "Disable", exact: true }),
  ).toBeVisible();
  await back.click();
  await expect(recap).toHaveCount(0);
  await disabled.uncheck();
  await enabled.check();
  const manager = dialog
    .locator("li")
    .filter({ has: page.getByText("Plugin manager", { exact: true }) });
  await manager.getByRole("button", { name: /^Plugin manager/ }).click();
  await expect(dialog.getByText("Required by Deck")).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Disable", exact: true }),
  ).toHaveCount(0);
  await dialog.getByRole("button", { name: "Close", exact: true }).click();

  // A package with a view and a settings page; a broken one shows its error.
  await installPluginPackage(
    request,
    app.baseURL,
    pluginPackage(
      {
        id: "example.inspector",
        name: "Session inspector",
        server: "server.mjs",
        client: "client.mjs",
      },
      {
        "server.mjs": notesServerModule("example.inspector", "warnings: 0"),
        "client.mjs": notesClientModule({
          view: { id: "inspector", title: "Session inspector" },
          settings: { title: "Inspector settings" },
        }),
      },
    ),
  );
  await installPluginPackage(
    request,
    app.baseURL,
    pluginPackage(
      { id: "example.broken", name: "Broken plugin", server: "server.mjs" },
      {
        "server.mjs":
          'export default { apply() { throw new Error("Broken on purpose"); } };',
      },
    ),
    "global",
  );
  await expect
    .poll(
      async () =>
        (await pluginSnapshot(request, app.baseURL, "example.broken"))?.state
          .kind,
    )
    .toBe("failed");

  await page.getByRole("button", { name: "plugins", exact: true }).click();
  const broken = dialog
    .locator("li")
    .filter({ has: page.getByText("Broken plugin", { exact: true }) });
  const inspector = dialog
    .locator("li")
    .filter({ has: page.getByText("Session inspector", { exact: true }) });
  await expect(filters).toHaveAttribute("aria-expanded", "false");
  await expect(filters).toHaveText("Filters");
  await filters.click();
  await expect(builtIn).not.toBeChecked();
  await expect(enabled).not.toBeChecked();
  await expect(inspector).toBeVisible();
  await expect(broken.getByText("Failed", { exact: true })).toBeVisible();
  await builtIn.check();
  await expect(recap).toBeVisible();
  await expect(inspector).toHaveCount(0);
  await expect(broken).toHaveCount(0);
  await notBuiltIn.check();
  await expect(recap).toBeVisible();
  await expect(inspector).toBeVisible();
  await builtIn.uncheck();
  await enabled.check();
  await expect(broken).toBeVisible();
  await active.check();
  await expect(inspector).toBeVisible();
  await expect(broken).toHaveCount(0);
  await failed.check();
  await expect(inspector).toBeVisible();
  await expect(broken).toBeVisible();
  await active.uncheck();
  await failed.uncheck();
  await thisHome.check();
  await expect(inspector).toBeVisible();
  await expect(broken).toHaveCount(0);
  await expect(recap).toHaveCount(0);
  await thisHome.uncheck();
  await allHomes.check();
  await failed.check();
  await search.fill(" EXAMPLE.BROKEN ");
  await expect(broken).toBeVisible();
  await expect(inspector).toHaveCount(0);
  await expect(dialog.getByText(/^Showing 1 of \d+ installed$/)).toBeVisible();
  await broken.getByRole("button", { name: /^Broken plugin/ }).click();
  await expect(dialog.getByRole("alert")).toContainText("Broken on purpose");
  await expect(
    dialog.getByRole("button", { name: "Restart", exact: true }),
  ).toBeVisible();
  await back.click();
  await expect(broken).toBeVisible();
  await expect(notBuiltIn).toBeChecked();
  await expect(enabled).toBeChecked();
  await expect(failed).toBeChecked();
  await expect(allHomes).toBeChecked();
  await expect(search).toHaveValue(" EXAMPLE.BROKEN ");

  await filters.click();
  await expect(filters).toHaveText("Filters (4)");
  await expect(broken).toBeVisible();
  await expect(failed).toBeHidden();
  await search.fill("Session inspector");
  await expect(
    dialog.getByText("No plugins match your search and filters."),
  ).toBeVisible();
  await clear.click();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("");
  await expect(filters).toHaveText("Filters");
  await expect(inspector).toBeVisible();
  await expect(broken).toBeVisible();

  const filterColor = () =>
    filters.evaluate((element) => getComputedStyle(element).color);
  const lightFilterColor = await filterColor();
  for (const theme of ["light", "dark"]) {
    await page.evaluate((theme) => {
      document.documentElement.dataset.theme = theme;
    }, theme);
    await search.focus();
    await page.keyboard.press("Tab");
    await expect(filters).toBeFocused();
    await page.keyboard.press("Space");
    await expect(filters).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Tab");
    await expect(builtIn).toBeFocused();
    await page.keyboard.press("Space");
    await expect(builtIn).toBeChecked();
    await page.keyboard.press("Space");
    await expect(builtIn).not.toBeChecked();
    expect(
      await dialog.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true);
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Space");
    await expect(filters).toHaveAttribute("aria-expanded", "false");
  }
  await expect.poll(filterColor).not.toBe(lightFilterColor);
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
  });

  await inspector.getByRole("button", { name: /^Session inspector/ }).click();
  await dialog
    .getByRole("button", { name: "Open Session inspector", exact: true })
    .click();
  const view = page.getByRole("dialog", { name: "Session inspector" });
  await expect(view).toBeVisible();
  const serverNote = view.locator("[data-notes-server]");
  await expect(serverNote).toHaveText("warnings: 0");
  const color = () =>
    serverNote.evaluate((element) => getComputedStyle(element).color);
  const lightColor = await color();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
  });
  await expect.poll(color).not.toBe(lightColor);
  await view.getByRole("button", { name: "Close", exact: true }).click();

  // The plugin's settings page is a section of Codex Deck settings.
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
  });
  await page.getByRole("button", { name: "Codex Deck settings" }).click();
  await page.getByRole("button", { name: "Inspector settings" }).click();
  await expect(
    page
      .getByRole("region", { name: "Inspector settings" })
      .locator("[data-notes-server]"),
  ).toHaveText("warnings: 0");
});

test("global plugins can be disabled globally while preserving and recording per-home enablement", async ({
  app,
  page,
  request,
}) => {
  await installPluginPackage(
    request,
    app.baseURL,
    pluginPackage(
      {
        id: "example.global-toggle",
        name: "Global toggle demo",
        description: "Tests global disable with preserved home choice.",
        server: "server.mjs",
      },
      {
        "server.mjs": notesServerModule("example.global-toggle"),
      },
    ),
    "global",
  );

  const deck = new CodexDeckPage(page);
  await deck.goto(app.baseURL);
  await page.getByRole("button", { name: "plugins", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Plugins" });
  const card = dialog
    .locator("li")
    .filter({ has: page.getByText("Global toggle demo", { exact: true }) });
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: /^Global toggle demo/ }).click();

  const disableGlobal = dialog.getByRole("button", {
    name: "Disable globally",
    exact: true,
  });
  const enableGlobal = dialog.getByRole("button", {
    name: "Enable globally",
    exact: true,
  });
  const disableHome = dialog.getByRole("button", {
    name: "Disable in this home",
    exact: true,
  });
  const enableHome = dialog.getByRole("button", {
    name: "Enable in this home",
    exact: true,
  });

  await expect(disableGlobal).toBeVisible();
  await expect(disableHome).toBeVisible();

  // Disable globally: home choice stays Enabled and is preserved.
  await disableGlobal.click();
  await expect(enableGlobal).toBeVisible();
  await expect(disableHome).toBeVisible();
  await expect(dialog.getByRole("note")).toContainText(
    "This home’s setting (Enabled) is kept",
  );
  await expect
    .poll(async () => {
      const snap = await pluginSnapshot(
        request,
        app.baseURL,
        "example.global-toggle",
      );
      return snap
        ? {
            enabled: snap.enabled,
            globalEnabled: snap.globalEnabled,
            homeEnabled: snap.homeEnabled,
          }
        : null;
    })
    .toEqual({ enabled: false, globalEnabled: false, homeEnabled: true });

  // While globally disabled, record home-wise disable in this home.
  await disableHome.click();
  await expect(enableHome).toBeVisible();
  await expect(dialog.getByRole("note")).toContainText(
    "This home’s setting (Disabled) is kept",
  );
  await expect
    .poll(async () => {
      const snap = await pluginSnapshot(
        request,
        app.baseURL,
        "example.global-toggle",
      );
      return snap
        ? {
            enabled: snap.enabled,
            globalEnabled: snap.globalEnabled,
            homeEnabled: snap.homeEnabled,
          }
        : null;
    })
    .toEqual({ enabled: false, globalEnabled: false, homeEnabled: false });

  // Re-enable globally: recorded home-wise disable takes effect!
  await enableGlobal.click();
  await expect(disableGlobal).toBeVisible();
  await expect(enableHome).toBeVisible();
  await expect
    .poll(async () => {
      const snap = await pluginSnapshot(
        request,
        app.baseURL,
        "example.global-toggle",
      );
      return snap
        ? {
            enabled: snap.enabled,
            globalEnabled: snap.globalEnabled,
            homeEnabled: snap.homeEnabled,
          }
        : null;
    })
    .toEqual({ enabled: false, globalEnabled: true, homeEnabled: false });

  // Enable in this home: now Active.
  await enableHome.click();
  await expect(disableHome).toBeVisible();
  await expect
    .poll(
      async () =>
        (await pluginSnapshot(request, app.baseURL, "example.global-toggle"))
          ?.state.kind,
    )
    .toBe("active");
});
