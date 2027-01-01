import type { Page } from "@playwright/test";
import { test, expect } from "./helpers/codex-deck-fixture";
import { CodexDeckPage } from "./pages/codex-deck-page";
const alpha = "Review the launch checklist";
const beta = "Summarize the beta release notes";

async function setEnabled(
  page: Page,
  baseURL: string,
  id: string,
  enabled: boolean,
) {
  const response = await page.request.post(
    `${baseURL}/api/plugins/${id}/enabled`,
    { data: { enabled } },
  );
  expect(response.ok(), await response.text()).toBe(true);
}

test("with Drafts and Deep search off, composers keep nothing and deep search lists sessions only", async ({
  page,
  app,
}) => {
  await setEnabled(page, app.baseURL, "codex-deck.drafts", false);
  await setEnabled(page, app.baseURL, "codex-deck.deep-search", false);
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  const composer = page.getByPlaceholder("Ask Codex anything...");
  await ui.selectSession(alpha);
  await composer.fill("Not kept");
  await ui.selectSession(beta);
  await ui.selectSession(alpha);
  await expect(composer).toHaveValue("");
  await expect(page.getByTitle("Unsent message")).toHaveCount(0);

  await ui.filterSessions("LAUNCH");
  await page.getByPlaceholder("Search...").press("Enter");
  await expect(page.getByText(/deep search match/)).toBeVisible();
  const matches = page.getByRole("button", { name: /^Open message \d+/ });
  await expect(matches).toHaveCount(0);

  // Turning Deep search on adds the matching messages to the same results.
  await setEnabled(page, app.baseURL, "codex-deck.deep-search", true);
  await expect(
    page.getByRole("button", { name: "Open message 3 matching LAUNCH" }),
  ).toBeVisible();

  // Turning Drafts on keeps what is typed from then on.
  await setEnabled(page, app.baseURL, "codex-deck.drafts", true);
  await ui.filterSessions("");
  await ui.selectSession(beta);
  await composer.fill("Kept now");
  await expect(page.getByTitle("Unsent message")).toHaveCount(1);
  await ui.selectSession(alpha);
  await ui.selectSession(beta);
  await expect(composer).toHaveValue("Kept now");
});

test("the plugin list reports a built-in blocked by the one it needs", async ({
  page,
  app,
}) => {
  await setEnabled(page, app.baseURL, "codex-deck.workflow", true);
  await setEnabled(page, app.baseURL, "codex-deck.notifications", false);
  const list = await (
    await page.request.get(`${app.baseURL}/api/plugins`)
  ).json();
  const workflowNotifications = list.plugins.find(
    (plugin: { info: { id: string } }) =>
      plugin.info.id === "codex-deck.workflow-notifications",
  );
  expect(workflowNotifications.enabled).toBe(true);
  expect(workflowNotifications.state.kind).toBe("blocked");
  expect(
    workflowNotifications.dependencies.map(
      (dependency: { name: string; status: string }) =>
        `${dependency.name}: ${dependency.status}`,
    ),
  ).toEqual(["Notifications: disabled", "Workflow: ok"]);
});
