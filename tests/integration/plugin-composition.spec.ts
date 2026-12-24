import { expect, test } from "./helpers/codex-deck-fixture";
import { CodexDeckPage } from "./pages/codex-deck-page";
import { installPluginPackage } from "./helpers/plugin-packages";
import { testPluginUuid } from "../unit/test-utils";

const SESSION = "Review the launch checklist";

function clientPackage(
  id: string,
  name: string,
  client: string,
  manifest: Record<string, unknown> = {},
) {
  return {
    "plugin.json": JSON.stringify({
      id,
      uuid: testPluginUuid(id),
      name,
      version: "1.0.0",
      description: name,
      client: "client.mjs",
      ...manifest,
    }),
    "client.mjs": client,
  };
}

test("a package wraps the conversation header, and the shipped one returns when it breaks", async ({
  app,
  page,
  request,
}) => {
  await installPluginPackage(
    request,
    app.baseURL,
    clientPackage(
      "header-note",
      "Header note",
      `export default { apply(ctx) {
        ctx.components.register("conversation.header", { component: {
          mount(el, props) {
            const note = document.createElement("div");
            note.textContent = "Note for " + props.session.id;
            note.dataset.note = "";
            const next = document.createElement("div");
            el.append(note, next);
            const stop = props.renderNext(next);
            return {
              update(value) { note.textContent = "Note for " + value.session.id; },
              dispose() { stop(); },
            };
          },
        } });
        ctx.components.register("app.home-picker", { component: {
          mount() { throw new Error("broken on purpose"); },
        } });
      } };`,
    ),
  );
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await expect(page.getByText("broken on purpose").first()).toBeVisible();
  await expect(
    page.locator(".pane-left").getByText("Main", { exact: true }),
  ).toBeVisible();
  await ui.selectSession(SESSION);
  await expect(page.locator("[data-note]")).toContainText("Note for ");
  // The shipped header, drawn by the package.
  await expect(page.locator("[data-note] + div")).toContainText(SESSION);

  // Safe mode runs only what ships.
  await page.goto(`${app.baseURL}/?safeMode=1`);
  await ui.selectSession(SESSION);
  await expect(page.locator("[data-note]")).toHaveCount(0);
});

test("the Plugins window swaps a built-in for a package and back, and applies a patch file", async ({
  app,
  page,
  request,
}) => {
  await installPluginPackage(
    request,
    app.baseURL,
    clientPackage(
      "my-sessions",
      "My sessions",
      `export default { apply(ctx) {
        ctx.panes.register("left", { id: "sessions", title: "Sessions", component: {
          mount(el) { el.innerHTML = "<p data-mine>My own session list</p>"; return () => el.replaceChildren(); },
        } });
      } };`,
      { replaces: ["codex-deck.sessions"] },
    ),
  );
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  const openPlugins = async () => {
    await page.getByRole("button", { name: "More left pane options" }).click();
    await page.getByRole("menuitem", { name: "Browse other plugins" }).click();
    return page.getByRole("dialog", { name: "Plugins" });
  };
  let dialog = await openPlugins();
  await dialog
    .getByRole("searchbox", { name: "Search Deck plugins" })
    .fill("my-sessions");
  await dialog
    .getByRole("button", { name: /^My sessions/ })
    .first()
    .click();
  await dialog.getByRole("button", { name: "Use instead of Sessions" }).click();
  await expect(
    dialog.getByRole("button", { name: "Use Sessions again" }),
  ).toBeVisible();
  await expect(page.locator(".pane-left [data-mine]")).toHaveCount(1);
  await dialog.getByRole("button", { name: "Use Sessions again" }).click();
  await expect(page.locator(".pane-left [data-mine]")).toHaveCount(0);
  await expect(
    page.locator(".pane-left").getByText(SESSION).first(),
  ).toBeAttached();

  await dialog.getByRole("button", { name: "Back to plugins" }).click();
  await dialog.getByRole("button", { name: "Edit patch files" }).click();
  const editor = dialog.getByRole("textbox", { name: /^This Codex home/ });
  await editor.fill(`{ "plugins": { "codex-deck.git": `);
  const save = dialog.getByRole("button", { name: "Save and apply" }).first();
  await save.click();
  await expect(dialog.getByText(/Not valid JSON/)).toBeVisible();
  await editor.fill(`{
    // a comment
    "plugins": { "codex-deck.git": { "enabled": false } },
    "ui": { "pane.right:codex-deck.files/files": { "title": "Project tree" } },
  }`);
  await save.click();
  await expect(save).toBeDisabled();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "Expand right pane" }).click();
  await expect(
    page.locator(".pane-right").getByText("Project tree").first(),
  ).toBeVisible();
  await expect(page.locator('[data-right-pane-guide-entry="git"]')).toHaveCount(
    0,
  );
  dialog = await openPlugins();
  await dialog
    .getByRole("searchbox", { name: "Search Deck plugins" })
    .fill("codex-deck.git");
  await dialog.getByRole("button", { name: /^Git/ }).first().click();
  await expect(
    dialog.getByRole("button", { name: "Enable", exact: true }),
  ).toBeDisabled();
});

test("a package in the place of Files opens in its pane, and the editor fits a phone in dark mode", async ({
  app,
  page,
  request,
}) => {
  await installPluginPackage(
    request,
    app.baseURL,
    clientPackage(
      "my-files",
      "My files",
      `export default { apply(ctx) {
        ctx.panes.register("right", { id: "files", title: "My files", component: {
          mount(el, props) {
            const show = (value) => { el.textContent = "My files: " + JSON.stringify(value.file); };
            show(props);
            return { update: show, dispose() {} };
          },
        } });
      } };`,
      { replaces: ["codex-deck.files"] },
    ),
  );
  const picked = await request.post(
    `${app.baseURL}/api/plugins/codex-deck.files/replacement`,
    { data: { with: "my-files" } },
  );
  expect(picked.ok()).toBe(true);
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await ui.selectSession(SESSION);
  await page.getByRole("button", { name: "Expand right pane" }).click();
  await page.locator('[data-right-pane-guide-entry="files"]').click();
  await expect(page.locator(".pane-right")).toContainText("My files: null");

  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
  });
  await page.getByRole("button", { name: "More left pane options" }).click();
  await page.getByRole("menuitem", { name: "Browse other plugins" }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  const dialog = page.getByRole("dialog", { name: "Plugins" });
  await dialog.getByRole("button", { name: "Edit patch files" }).click();
  await dialog
    .getByRole("button", { name: "Start from an example" })
    .first()
    .click();
  await expect(
    dialog.getByRole("button", { name: "Save and apply" }).first(),
  ).toBeEnabled();
  expect(
    await dialog.evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(0);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
});

test("a package wraps transport, transforms app state, and intercepts selection and sends, with safe-mode recovery", async ({
  app,
  page,
  request,
}) => {
  await installPluginPackage(
    request,
    app.baseURL,
    clientPackage(
      "state-and-net",
      "State and net",
      `export default { apply(ctx) {
        const log = (window.__deckCompositionLog = window.__deckCompositionLog || []);
        ctx.transport.register({
          id: "net",
          create(next) {
            return {
              requestJson(url, init) {
                if (url.startsWith("/api/")) log.push("req:" + url.split("?")[0]);
                return next.requestJson(url, init);
              },
            };
          },
        });
        ctx.app.register({
          id: "state",
          transformState(state) {
            return {
              ...state,
              sessions: state.sessions.map((session) => ({
                ...session,
                display: "[Wrapped] " + session.display,
              })),
            };
          },
          actions(next) {
            return {
              selectSession(sessionId) {
                log.push("select:" + sessionId);
                next.selectSession(sessionId);
              },
              async sendMessage(input) {
                log.push("send:" + input.text);
                // Intercept and cancel so no live Codex process is required.
                return false;
              },
            };
          },
        });
      } };`,
      { replaces: ["codex-deck.transport", "codex-deck.state"] },
    ),
  );
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await expect(
    page.locator(".pane-left").getByText(`[Wrapped] ${SESSION}`).first(),
  ).toBeVisible();
  await page
    .locator(".pane-left")
    .getByText(`[Wrapped] ${SESSION}`)
    .first()
    .click();

  const composer = page.locator("textarea").first();
  await expect(composer).toBeVisible();
  await composer.fill("intercepted hello");
  await composer.press("Enter");

  const log = await page.evaluate(
    () =>
      (window as unknown as { __deckCompositionLog?: string[] })
        .__deckCompositionLog ?? [],
  );
  expect(log.some((entry) => entry.startsWith("select:"))).toBe(true);
  expect(log.some((entry) => entry.startsWith("req:/api/"))).toBe(true);
  expect(log).toContain("send:intercepted hello");

  // Safe mode skips both transport and state package layers.
  await page.goto(`${app.baseURL}/?safeMode=1`);
  await expect(
    page.locator(".pane-left").getByText(SESSION).first(),
  ).toBeVisible();
  await expect(
    page.locator(".pane-left").getByText(`[Wrapped] ${SESSION}`),
  ).toHaveCount(0);
});
