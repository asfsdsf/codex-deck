import { test, expect } from "./helpers/codex-deck-fixture";
import { CodexDeckPage } from "./pages/codex-deck-page";
const alpha = "Review the launch checklist";

test("performance settings show conversation samples and can pause and reset", async ({
  page,
  app,
}) => {
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await ui.selectSession(alpha);
  await expect(page.getByText("The deployment steps are ready.")).toBeVisible();
  await page.getByRole("button", { name: "Codex Deck settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
  await dialog
    .getByRole("button", { name: "Performance", exact: true })
    .click();
  await expect(
    dialog.getByRole("row", { name: /Open conversation/ }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("row", { name: /Render messages/ }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Pause", exact: true }).click();
  await dialog.getByRole("button", { name: "Clear samples" }).click();
  await expect(dialog.getByText(/No samples yet/)).toBeVisible();
  await dialog.getByRole("button", { name: "Resume", exact: true }).click();
  await expect(dialog.getByText("Recording in this tab")).toBeVisible();
  await dialog.getByRole("button", { name: "Close settings" }).click();
  const composer = page.getByPlaceholder("Ask Codex anything...");
  await composer.fill("/performance");
  await composer.press("Enter");
  await expect(dialog.getByText("Recording in this tab")).toBeVisible();
});
