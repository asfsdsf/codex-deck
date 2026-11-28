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
  await dialog
    .getByLabel("Plugin package folder")
    .setInputFiles(await writePluginFolder(notesPackage, "notebook"));
  await expect(
    dialog.getByText("Example team · v1.0.0 · Package"),
  ).toBeVisible();
  await expect(dialog.getByRole("note")).toContainText(
    "Plugins run as trusted code in Codex Deck",
  );
  await expect(
    dialog.getByRole("button", { name: "Install plugin" }),
  ).toBeDisabled();
  await dialog
    .getByLabel("I reviewed the package source and trust this plugin.")
    .check();
  await dialog.getByRole("button", { name: "Install plugin" }).click();
  await expect(
    dialog.getByRole("button", { name: "Disable", exact: true }),
  ).toBeVisible();
  await expect(dialog.getByText("Active", { exact: true })).toBeVisible();
  await dialog
    .getByRole("button", { name: "Review plugin code", exact: true })
    .click();
  await expect(dialog.getByText(/ctx\.panes\.register/)).toBeVisible();
  await dialog.getByRole("button", { name: "Logs", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "Logs" })).toBeVisible();

  // Its client module mounts in the page (no iframes) and reaches its server.
  await expect(page.locator("iframe")).toHaveCount(0);
  await dialog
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

  await ui.selectSession("Review the launch checklist");
  await page.getByRole("button", { name: "Collapse left pane" }).click();
  const draft = page.getByPlaceholder("Ask Codex anything...");
  await draft.fill("/plugins");
  await draft.press("Enter");
  await expect(page.getByRole("dialog", { name: "Plugins" })).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();

  await page.getByRole("button", { name: "Expand left pane" }).click();
  await page.getByRole("button", { name: "plugins", exact: true }).click();
  const reopened = page.getByRole("dialog", { name: "Plugins" });
  await reopened
    .getByRole("searchbox", { name: "Search Deck plugins" })
    .fill("Notebook");
  await reopened.getByText("Notebook", { exact: true }).click();
  await expect(reopened.getByText("Disabled", { exact: true })).toBeVisible();
  await expect(reopened.getByRole("button", { name: "Enable" })).toBeVisible();
  expect(pluginErrors).toEqual([]);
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
  const recap = dialog
    .locator("li")
    .filter({ has: page.getByText("Conversation recap", { exact: true }) });
  await expect(recap.getByText("Built-in", { exact: true })).toBeVisible();
  await expect(recap.getByText("Active", { exact: true })).toBeVisible();
  await recap.getByRole("button").click();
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
  await dialog.getByRole("button", { name: "Enable", exact: true }).click();
  await expect(
    dialog.getByRole("button", { name: "Disable", exact: true }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Back to plugins" }).click();
  const manager = dialog
    .locator("li")
    .filter({ has: page.getByText("Plugin manager", { exact: true }) });
  await manager.getByRole("button").click();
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
  await expect(broken.getByText("Failed", { exact: true })).toBeVisible();
  await broken.getByRole("button").click();
  await expect(dialog.getByRole("alert")).toContainText("Broken on purpose");
  await expect(
    dialog.getByRole("button", { name: "Restart", exact: true }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Back to plugins" }).click();

  await dialog
    .locator("li")
    .filter({ has: page.getByText("Session inspector", { exact: true }) })
    .getByRole("button")
    .click();
  await dialog
    .getByRole("button", { name: "Open Session inspector", exact: true })
    .click();
  const view = page.getByRole("dialog", { name: "Session inspector" });
  await expect(
    view.getByRole("heading", { name: "Session inspector" }),
  ).toBeVisible();
  await expect(view.locator("[data-notes-server]")).toHaveText("warnings: 0");
  const color = () =>
    view
      .getByRole("heading", { name: "Session inspector" })
      .evaluate((element) => getComputedStyle(element).color);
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
