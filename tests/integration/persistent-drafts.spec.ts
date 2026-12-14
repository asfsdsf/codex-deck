import { test, expect } from "./helpers/codex-deck-fixture";
import { CodexDeckPage } from "./pages/codex-deck-page";
const alpha = "Review the launch checklist";
const beta = "Summarize the beta release notes";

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
