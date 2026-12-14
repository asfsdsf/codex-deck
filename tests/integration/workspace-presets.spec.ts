import { test, expect } from "./helpers/codex-deck-fixture";
import { CodexDeckPage } from "./pages/codex-deck-page";
const alpha = "Review the launch checklist";
const beta = "Summarize the beta release notes";

test("a saved workspace restores project, session and right pane after a reload", async ({
  page,
  app,
}) => {
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await ui.selectProject("project-alpha");
  await ui.selectSession(alpha);
  await page
    .getByRole("button", { name: "Expand right pane", exact: true })
    .click();
  await expect(page.locator(".pane-right")).toBeVisible();
  await page.getByRole("button", { name: "Codex Deck settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
  await dialog.getByRole("button", { name: "Workspaces", exact: true }).click();
  await dialog.getByLabel("Workspace name").fill("Project review");
  await dialog.getByRole("button", { name: "Save workspace" }).click();
  await expect(
    dialog.getByText("Project review", { exact: true }),
  ).toBeVisible();
  await page.reload();
  await ui.selectSession(beta);
  await expect(page.locator(".pane-right")).toBeHidden();
  await page
    .getByRole("combobox", { name: "Switch workspace" })
    .selectOption("Project review");
  await expect(page.locator(".pane-right")).toBeVisible();
  await expect(page.getByText("The deployment steps are ready.")).toBeVisible();
  await expect(
    page.locator(".session-list-surface").getByText(beta),
  ).toHaveCount(0);
});
