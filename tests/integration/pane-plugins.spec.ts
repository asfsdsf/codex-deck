import { expect, test } from "./helpers/codex-deck-fixture";
import { CodexDeckPage } from "./pages/codex-deck-page";
import {
  installPluginPackage,
  notesClientModule,
  notesServerModule,
  pluginPackage,
  setPluginEnabled,
} from "./helpers/plugin-packages";

test("package panes open in both panes and unload when disabled", async ({
  app,
  page,
  request,
}) => {
  const id = "example.pane-notes";
  await installPluginPackage(
    request,
    app.baseURL,
    pluginPackage(
      {
        id,
        name: "Notebook",
        description: "Workspace notes",
        server: "server.mjs",
        client: "client.mjs",
      },
      {
        "server.mjs": notesServerModule(id),
        "client.mjs": notesClientModule({
          panes: [
            { side: "left", id: "left", title: "Notes list" },
            { side: "right", id: "right", title: "Notes page" },
          ],
        }),
      },
    ),
  );
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  const views = page.getByRole("group", { name: "Primary views" });
  await views.getByRole("button", { name: "Notes list", exact: true }).click();
  await expect(views.getByRole("button").first()).toHaveAccessibleName("Codex");
  await expect(
    page.locator(".pane-left").getByRole("heading", {
      name: "Notebook contents",
    }),
  ).toBeVisible();
  await expect(
    page.locator(".pane-left").locator("[data-notes-server]"),
  ).toHaveText("Saved plugin note");
  await page.getByRole("button", { name: "Expand right pane" }).click();
  await page.getByRole("button", { name: "Notes page", exact: true }).click();
  await expect(
    page.locator(".pane-right").getByRole("heading", {
      name: "Notebook contents",
    }),
  ).toBeVisible();
  await expect(page.locator("iframe")).toHaveCount(0);
  await setPluginEnabled(request, app.baseURL, id, false);
  await expect(
    page.getByRole("heading", { name: "Notebook contents" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Notes list", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Notes page" })).toHaveCount(0);
  await expect(
    page.locator('[data-right-pane-guide-entry="git"]'),
  ).toBeVisible();
});

test("More browses plugins and prepares an unsent pane-specific draft", async ({
  app,
  page,
}) => {
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await ui.selectSession("Review the launch checklist");
  await page.getByRole("button", { name: "More left pane options" }).click();
  await page.getByRole("menuitem", { name: "Browse other plugins" }).click();
  const dialog = page.getByRole("dialog", { name: "Plugins" });
  await expect(
    dialog.getByRole("searchbox", { name: "Search Deck plugins" }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await ui.showRightPaneAtPhoneWidth();
  await page.getByRole("button", { name: "More right pane options" }).click();
  await expect(
    page.getByRole("menuitem", { name: "Create your plugin" }),
  ).toBeInViewport();
  let sent = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/messages(?:\?|$)/.test(request.url()))
      sent++;
  });
  await page.route("**/api/codex/threads", (route) =>
    route.fulfill({
      json: { threadId: "99999999-9999-9999-9999-999999999999" },
    }),
  );
  await page.getByRole("menuitem", { name: "Create your plugin" }).click();
  await expect(page.getByPlaceholder("Ask Codex anything...")).toHaveValue(
    /ctx\.panes\.register\("right"/,
  );
  expect(sent).toBe(0);
});

test("disabling package layouts restores the built-in panes", async ({
  app,
  page,
  request,
}) => {
  const id = "example.layout";
  await installPluginPackage(
    request,
    app.baseURL,
    pluginPackage(
      {
        id,
        name: "Custom workspace",
        description: "Alternate pane layouts",
        server: "server.mjs",
        client: "client.mjs",
      },
      {
        "server.mjs": notesServerModule(id),
        "client.mjs": notesClientModule({
          layouts: [
            { side: "left", heading: "Notebook navigation" },
            { side: "right", heading: "Project notebook" },
          ],
        }),
      },
    ),
  );
  await page.goto(app.baseURL);
  await expect(
    page
      .locator(".pane-left")
      .getByRole("heading", { name: "Notebook navigation" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Expand right pane" }).click();
  await expect(
    page
      .locator(".pane-right")
      .getByRole("heading", { name: "Project notebook" }),
  ).toBeVisible();
  await expect(
    page.getByRole("complementary", { name: "Custom workspace" }),
  ).toHaveCount(2);
  await page.getByRole("button", { name: "More left pane options" }).click();
  await page.getByRole("menuitem", { name: "Browse other plugins" }).click();
  await page
    .getByRole("dialog", { name: "Plugins" })
    .getByRole("button", { name: "Close", exact: true })
    .click();
  await setPluginEnabled(request, app.baseURL, "codex-deck.workflow", true);
  await setPluginEnabled(request, app.baseURL, id, false);
  await expect(
    page.getByRole("button", { name: "Workflow", exact: true }),
  ).toBeVisible();
  await expect(
    page.locator('[data-right-pane-guide-entry="files"]'),
  ).toBeVisible();
});
