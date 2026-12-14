import { test, expect } from "./helpers/codex-deck-fixture";
import { CodexDeckPage } from "./pages/codex-deck-page";
import { readConversationSearchHighlights } from "./helpers/conversation-search";
const beta = "Summarize the beta release notes";

test("deep search highlights snippets and opens the chosen message in the same or another session", async ({
  page,
  app,
}) => {
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await ui.selectSession(beta);
  await ui.filterSessions("LAUNCH");
  await page.getByPlaceholder("Search...").press("Enter");
  const result = (number: number) =>
    page.getByRole("button", {
      name: "Open message " + number + " matching LAUNCH",
    });
  await expect(result(3).locator("mark")).toHaveText("launch");
  for (const number of [3, 1]) {
    await result(number).click();
    await expect
      .poll(
        async () =>
          (await readConversationSearchHighlights(page)).activeMessage,
      )
      .toBe(number);
    await expect
      .poll(
        async () =>
          (await readConversationSearchHighlights(page)).activeInViewport,
      )
      .toBe(true);
  }
  await ui.filterSessions("beta");
  await expect(page.locator(".session-list-surface mark")).toHaveCount(0);
});
