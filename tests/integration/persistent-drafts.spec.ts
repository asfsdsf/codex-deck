import { test, expect } from "./helpers/codex-deck-fixture";
import { CodexDeckPage } from "./pages/codex-deck-page";
const alpha = "Review the launch checklist";
const beta = "Summarize the beta release notes";

test("a delayed plugin snapshot cannot lose the first draft or send a plugin command as text", async ({
  page,
  app,
}) => {
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/plugins?*", async (route) => {
    await waiting;
    await route.continue();
  });
  let sent = false;
  await page.route("**/api/codex/threads/*/messages", async (route) => {
    sent = true;
    await route.fulfill({ status: 500, json: { error: "Unexpected send" } });
  });
  const ui = new CodexDeckPage(page);
  const composer = page.getByPlaceholder("Ask Codex anything...");
  try {
    await ui.goto(app.baseURL);
    await ui.selectSession(alpha);
    await expect(composer).toBeVisible();
    await expect(composer).toBeDisabled({ timeout: 1000 });
  } finally {
    release();
  }
  await composer.fill("Review the third item");
  await ui.selectSession(beta);
  await expect(composer).toHaveValue("");
  await expect(page.getByTitle("Unsent message")).toHaveCount(1);
  await composer.fill("/ps");
  await composer.press("Enter");
  await expect(page.getByRole("tab", { name: "Process Close" })).toBeVisible();
  expect(sent).toBe(false);
});

test("a failed plugin snapshot leaves the basic composer usable", async ({
  page,
  app,
}) => {
  await page.route("**/api/plugins?*", (route) =>
    route.fulfill({ status: 503, json: { error: "Plugins unavailable" } }),
  );
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await ui.selectSession(alpha);
  const composer = page.getByPlaceholder("Ask Codex anything...");
  await expect(composer).toBeEnabled();
  await composer.fill("Local composition still works");
  await expect(composer).toHaveValue("Local composition still works");
});

test("drafts survive navigation, reload and failed sends, and clear on success", async ({
  page,
  app,
}) => {
  const ui = new CodexDeckPage(page);
  let fail = true;
  await page.route("**/api/codex/threads/*/messages", (route) =>
    route.fulfill(
      fail
        ? { status: 500, json: { error: "Temporary failure" } }
        : { json: { turnId: "sent-turn" } },
    ),
  );
  await ui.goto(app.baseURL);
  const composer = page.getByPlaceholder("Ask Codex anything...");
  await ui.selectSession(alpha);
  await composer.fill("Review the third item");
  await ui.selectSession(beta);
  await expect(composer).toHaveValue("");
  await composer.fill("Beta draft");
  await expect(page.getByTitle("Unsent message")).toHaveCount(2);
  await page.reload();
  await ui.selectSession(alpha);
  await expect(composer).toHaveValue("Review the third item");
  await composer.press("Enter");
  await expect(
    page.getByText("Temporary failure", { exact: true }),
  ).toBeVisible();
  await expect(composer).toHaveValue("Review the third item");
  fail = false;
  await composer.press("Enter");
  await expect(composer).toHaveValue("");
  await expect(page.getByTitle("Unsent message")).toHaveCount(1);
  await ui.selectSession(beta);
  await expect(composer).toHaveValue("Beta draft");
  await composer.clear();
  await expect(page.getByTitle("Unsent message")).toHaveCount(0);
});
