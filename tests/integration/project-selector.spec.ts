import { access, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { test, expect } from "./helpers/codex-deck-fixture";
import { CodexDeckPage } from "./pages/codex-deck-page";
import {
  responseItemMessageLine,
  sessionMetaLine,
  writeSessionFile,
} from "../unit/test-utils";

test.beforeEach(async ({ page }) => {
  await page.route("**/api/codex/threads/*/messages", (route) =>
    route.fulfill({ json: { turnId: "first-turn" } }),
  );
});

test("adds a new project to the open project filter without reloading", async ({
  page,
  app,
}) => {
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await ui.expectSessionVisible("Review the launch checklist");
  const select = await ui.openProjectFilter();
  // "All projects" plus the fixture's two projects.
  await expect(select.locator("option")).toHaveCount(3);
  await expect(ui.projectFilterOption(select, "project-gamma")).toHaveCount(0);

  const projectRoot = join(app.rootDir, "projects", "project-gamma");
  const sessionId = "44444444-4444-4444-4444-444444444444";
  await mkdir(projectRoot, { recursive: true });
  await writeSessionFile(join(app.rootDir, "sessions"), `${sessionId}.jsonl`, [
    sessionMetaLine(sessionId, projectRoot, Date.now()),
    responseItemMessageLine("user", "Start the new gamma project"),
  ]);

  // The session stream already updates the list; its project must follow too.
  await ui.expectSessionVisible("Start the new gamma project");
  const option = ui.projectFilterOption(select, "project-gamma");
  await expect(option).toHaveCount(1);
  await select.selectOption((await option.getAttribute("value"))!);
  await page.keyboard.press("Escape");
  await expect(page.getByTitle(/^Showing .*project-gamma\./)).toBeVisible();
  await ui.expectSessionVisible("Start the new gamma project");
  await ui.expectSessionHidden("Review the launch checklist");
});

test("New session adds a .vim project before Codex writes its history file", async ({
  page,
  app,
}) => {
  const ui = new CodexDeckPage(page);
  const projectRoot = join(app.rootDir, ".vim");
  const sessionId = "55555555-5555-5555-5555-555555555555";
  const sessionPath = join(app.rootDir, "sessions", `${sessionId}.jsonl`);
  await mkdir(projectRoot, { recursive: true });
  await page.route("**/api/codex/threads", async (route) => {
    expect(route.request().postDataJSON().cwd).toBe(projectRoot);
    await route.fulfill({ json: { threadId: sessionId } });
  });
  await ui.goto(app.baseURL);
  await ui.expectSessionVisible("Review the launch checklist");
  await ui.createSession(projectRoot);

  // Creation succeeds before the filesystem watcher has anything to discover.
  await expect(page.getByRole("dialog", { name: "New session" })).toBeHidden();
  await expect(
    page.getByRole("button", { name: "New session", exact: true }),
  ).toBeEnabled();
  await expect(access(sessionPath)).rejects.toThrow(/ENOENT/);
  const select = await ui.openProjectFilter();
  const option = ui.projectFilterOption(select, ".vim");
  await expect(option).toHaveCount(1);
  await expect(select.locator("option")).toHaveCount(4);
  await select.selectOption((await option.getAttribute("value"))!);
  await page.keyboard.press("Escape");
  await ui.expectSessionVisible("(new session)");
  await ui.expectSessionHidden("Review the launch checklist");

  // The persisted session replaces the temporary entry without duplicating it.
  await writeSessionFile(join(app.rootDir, "sessions"), `${sessionId}.jsonl`, [
    sessionMetaLine(sessionId, projectRoot, Date.now()),
    responseItemMessageLine("user", "hi from .vim"),
  ]);
  await ui.expectSessionVisible("hi from .vim");
  await ui.expectSessionHidden("(new session)");
  const reopened = await ui.openProjectFilter();
  await expect(ui.projectFilterOption(reopened, ".vim")).toHaveCount(1);
  await expect(reopened.locator("option")).toHaveCount(4);
});

test("a failed New session request does not add a project", async ({
  page,
  app,
}) => {
  const ui = new CodexDeckPage(page);
  const projectRoot = join(app.rootDir, ".vim");
  await page.route("**/api/codex/threads", (route) =>
    route.fulfill({
      status: 400,
      json: { error: "Project path does not exist" },
    }),
  );
  await ui.goto(app.baseURL);
  await ui.expectSessionVisible("Review the launch checklist");
  await ui.createSession(projectRoot);
  await expect(
    page.getByText("Project path does not exist", { exact: true }),
  ).toBeVisible();
  // A failed request keeps the canvas open for a corrected path.
  await expect(
    page.getByRole("region", { name: "New session setup" }),
  ).toBeVisible();
  await expect(page.getByPlaceholder("Ask Codex anything...")).toHaveValue(
    "Start the session",
  );
  const select = await ui.openProjectFilter();
  await expect(select.locator("option")).toHaveCount(3);
  await expect(ui.projectFilterOption(select, ".vim")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await ui.expectSessionVisible("Review the launch checklist");
});

test("New session preserves session data received before the create response", async ({
  page,
  app,
}) => {
  const ui = new CodexDeckPage(page);
  const projectRoot = join(app.rootDir, ".vim");
  const sessionId = "66666666-6666-6666-6666-666666666666";
  await mkdir(projectRoot, { recursive: true });
  await page.route("**/api/codex/threads", async (route) => {
    await writeSessionFile(
      join(app.rootDir, "sessions"),
      `${sessionId}.jsonl`,
      [
        sessionMetaLine(sessionId, projectRoot, Date.now()),
        responseItemMessageLine("user", "hi from the persisted .vim session"),
      ],
    );
    await ui.expectSessionVisible("hi from the persisted .vim session");
    await route.fulfill({ json: { threadId: sessionId } });
  });
  await ui.goto(app.baseURL);
  await ui.expectSessionVisible("Review the launch checklist");
  await ui.createSession(projectRoot);
  await expect(
    page.getByRole("button", { name: "New session", exact: true }),
  ).toBeEnabled();
  await ui.expectSessionVisible("hi from the persisted .vim session");
  await ui.expectSessionHidden("(new session)");
  await ui.selectProject(".vim");
  await ui.expectSessionVisible("hi from the persisted .vim session");
  await ui.expectSessionHidden("Review the launch checklist");
});
