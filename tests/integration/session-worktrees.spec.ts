import { execFileSync } from "node:child_process";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, expect } from "./helpers/codex-deck-fixture";
import { CodexDeckPage } from "./pages/codex-deck-page";
import {
  responseItemMessageLine,
  sessionMetaLine,
  writeSessionFile,
} from "../unit/test-utils";

function git(cwd: string, ...args: string[]) {
  return execFileSync(
    "git",
    ["-c", "user.email=test@example.org", "-c", "user.name=Test", ...args],
    { cwd, encoding: "utf8" },
  ).trim();
}

async function prepareProject(cwd: string) {
  git(cwd, "init", "-q", "-b", "main");
  git(cwd, "add", ".");
  git(cwd, "commit", "-qm", "initial");
  git(cwd, "branch", "release/preview");
  await writeFile(join(cwd, "src/main.ts"), "// only in the project folder\n");
}

for (const theme of ["dark", "light"] as const) {
  test(`New session chooses a branch before the first send in ${theme} mode`, async ({
    page,
    app,
  }, testInfo) => {
    await page.addInitScript(
      (value) => localStorage.setItem("codex-deck:theme:v1", value),
      theme,
    );
    await prepareProject(app.projects.alpha);
    const ui = new CodexDeckPage(page);
    const threadId = "aaaaaaaa-2222-4444-8888-111111111111";
    const cwd = join(app.rootDir, "worktrees", "abcd", "project-alpha");
    const created: unknown[] = [];
    const sent: { cwd: string; input: unknown[] }[] = [];
    await page.route("**/api/codex/threads", (route) => {
      created.push(route.request().postDataJSON());
      return route.fulfill({ json: { threadId, cwd } });
    });
    await page.route(`**/api/codex/threads/${threadId}/messages`, (route) => {
      sent.push(route.request().postDataJSON());
      return route.fulfill({ json: { turnId: "new-turn" } });
    });
    await ui.goto(app.baseURL);
    await ui.selectSession("Review the launch checklist");
    if (theme === "light") {
      await page.setViewportSize({ width: 390, height: 844 });
      await ui.collapseLeftPane();
    }
    await page
      .getByRole("button", { name: "New session", exact: true })
      .first()
      .click();
    const canvas = page.getByRole("region", { name: "Message canvas" });
    const worktree = canvas.getByRole("button", {
      name: "Worktree",
      exact: true,
    });
    await expect(worktree).toBeEnabled();
    await expect(
      canvas.getByRole("button", { name: "Local branch: main" }),
    ).toBeVisible();
    const composer = page.getByPlaceholder("Ask Codex anything...");
    await composer.fill("Review this branch");
    await worktree.click();
    const changes = canvas.getByRole("checkbox", {
      name: "Include uncommitted changes",
    });
    await expect(changes).toBeChecked();
    await page.screenshot({
      path: testInfo.outputPath(`new-session-${theme}.png`),
    });
    await canvas.getByRole("button", { name: "Starting branch: main" }).click();
    const search = page.getByRole("combobox", { name: "Search branches" });
    await search.fill("preview");
    await page.screenshot({
      path: testInfo.outputPath(`branches-${theme}.png`),
    });
    await search.press("Enter");
    await expect(changes).toHaveCount(0);
    await expect(
      canvas.getByRole("button", { name: "Starting branch: release/preview" }),
    ).toBeVisible();
    await expect(composer).toHaveValue("Review this branch");
    expect(created).toHaveLength(0);
    await composer.press("Enter");
    await expect.poll(() => sent.length).toBe(1);
    expect(created).toEqual([
      expect.objectContaining({
        cwd: app.projects.alpha,
        checkout: {
          mode: "worktree",
          ref: "refs/heads/release/preview",
          includeChanges: false,
        },
      }),
    ]);
    expect(sent[0]).toMatchObject({
      cwd,
      input: [{ type: "text", text: "Review this branch" }],
    });
    await expect(composer).toHaveValue("");
    await expect(
      canvas.getByRole("heading", { name: "New session" }),
    ).toHaveCount(0);
  });
}

test("/worktree from a draft browses this project without starting an empty session", async ({
  page,
  app,
}) => {
  await prepareProject(app.projects.alpha);
  const ui = new CodexDeckPage(page);
  const creates: string[] = [];
  await page.route("**/api/codex/threads", (route) => {
    creates.push(route.request().url());
    return route.abort();
  });
  await ui.goto(app.baseURL);
  await ui.selectSession("Review the launch checklist");
  await page.getByRole("button", { name: "New session", exact: true }).click();
  const composer = page.getByPlaceholder("Ask Codex anything...");
  await composer.fill("/worktree");
  await composer.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Worktrees" });
  const first = dialog.getByRole("button", {
    name: "Continue current conversation",
  });
  await expect(first).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(
    dialog.getByRole("button", { name: "Start new conversation" }),
  ).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(
    dialog.getByText(/No worktrees in this repository/),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(first).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(composer).toBeFocused();
  expect(creates).toHaveLength(0);
});

test("Git project lookup and retry preserve the prompt after a branch is removed", async ({
  page,
  app,
}) => {
  await prepareProject(app.projects.alpha);
  const ui = new CodexDeckPage(page);
  const repo = await realpath(app.projects.alpha);
  await ui.goto(app.baseURL);
  await ui.selectSession("Review the launch checklist");
  await page.getByRole("button", { name: "New session", exact: true }).click();
  await page.getByRole("button", { name: "Worktree", exact: true }).click();
  await page.getByRole("button", { name: "Starting branch: main" }).click();
  await page.getByRole("option", { name: /release\/preview/ }).click();
  git(repo, "branch", "-D", "release/preview");
  const composer = page.getByPlaceholder("Ask Codex anything...");
  await composer.fill("Do not lose this prompt");
  await composer.press("Enter");
  await expect(
    page.getByText(/The selected branch is no longer available/).first(),
  ).toBeVisible();
  await expect(composer).toHaveValue("Do not lose this prompt");
  expect(
    git(repo, "worktree", "list", "--porcelain").match(/^worktree /gm),
  ).toHaveLength(1);
  expect(await readFile(join(repo, "src/main.ts"), "utf8")).toContain(
    "only in the project folder",
  );
});

const alpha = "Review the launch checklist";
const threadId = "aaaaaaaa-2222-4444-8888-222222222222";

test("project suggestions work on the blank canvas and do not allocate a thread", async ({
  page,
  app,
}) => {
  const ui = new CodexDeckPage(page);
  let creations = 0;
  await page.route("**/api/codex/threads", (route) => {
    creations++;
    return route.abort();
  });
  await page.route("**/api/codex/draft/skills?*", (route) => {
    expect(new URL(route.request().url()).searchParams.get("cwd")).toBe(
      app.projects.alpha,
    );
    return route.fulfill({
      json: {
        skills: [
          {
            name: "review-project",
            description: "Check this project",
            enabled: true,
          },
        ],
      },
    });
  });
  await ui.goto(app.baseURL);
  await ui.selectSession(alpha);
  await page.getByRole("button", { name: "New session", exact: true }).click();
  await expect(
    page.getByText("Worktrees are available in Git repositories."),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Worktree", exact: true }),
  ).toBeDisabled();
  const composer = page.getByPlaceholder("Ask Codex anything...");
  await composer.fill("Review @main");
  await expect(page.getByText("src/main.ts", { exact: true })).toBeVisible();
  await composer.press("Enter");
  await expect(composer).toHaveValue(/src\/main\.ts/);
  await composer.fill("Use $review");
  await expect(page.getByText("Check this project")).toBeVisible();
  await composer.press("Enter");
  await expect(composer).toHaveValue("Use $review-project ");
  expect(creations).toBe(0);
});

test("retry after a failed first turn uses the same managed checkout and protects other drafts", async ({
  page,
  app,
}) => {
  await prepareProject(app.projects.alpha);
  const ui = new CodexDeckPage(page);
  const cwd = join(app.rootDir, "worktrees", "0dce", "project-alpha");
  let creations = 0;
  const turns: string[] = [];
  let succeed!: () => void;
  const send = new Promise<void>((resolve) => {
    succeed = resolve;
  });
  await page.route("**/api/codex/threads", (route) => {
    creations++;
    expect(route.request().postDataJSON().checkout).toEqual({
      mode: "worktree",
      ref: "refs/heads/main",
      includeChanges: true,
    });
    return route.fulfill({ json: { threadId, cwd } });
  });
  await page.route(
    `**/api/codex/threads/${threadId}/messages`,
    async (route) => {
      turns.push(route.request().postDataJSON().cwd);
      if (turns.length === 1)
        return route.fulfill({
          status: 500,
          json: { error: "Temporary outage" },
        });
      await send;
      return route.fulfill({ json: { turnId: "retried" } });
    },
  );
  await ui.goto(app.baseURL);
  await ui.selectSession(alpha);
  await page.getByPlaceholder("Ask Codex anything...").fill("Unrelated notes");
  await page.getByRole("button", { name: "New session", exact: true }).click();
  await page.getByRole("button", { name: "Worktree", exact: true }).click();
  const composer = page.getByPlaceholder("Ask Codex anything...");
  await composer.fill("Run tests");
  await composer.press("Enter");
  await expect(
    page.getByText("Temporary outage", { exact: true }),
  ).toBeVisible();
  await expect(composer).toHaveValue("Run tests");
  await composer.press("Enter");
  await expect.poll(() => turns).toEqual([cwd, cwd]);
  const sent = page.waitForResponse((response) =>
    response.url().endsWith(`${threadId}/messages`),
  );
  await expect(composer).toBeDisabled();
  await ui.selectSession(alpha);
  succeed();
  await sent;
  await expect(composer).toHaveValue("Unrelated notes");
  expect(creations).toBe(1);
});

for (const mode of ["fork", "new"] as const) {
  test(`/worktree ${mode} uses the selected thread and switches to the new checkout`, async ({
    page,
    app,
  }) => {
    await prepareProject(app.projects.alpha);
    const ui = new CodexDeckPage(page);
    const cwd = join(app.rootDir, "worktrees", "9def", "project-alpha");
    const starts: unknown[] = [];
    await page.route(
      `**/api/codex/threads/${app.sessions.alpha}/worktrees`,
      (route) => {
        starts.push(route.request().postDataJSON());
        return route.fulfill({
          json: {
            mode,
            previousThreadId: app.sessions.alpha,
            checkout: { cwd, root: cwd },
            thread: {
              threadId,
              cwd,
              preview: mode === "fork" ? "Forked launch checklist" : "",
              updatedAt: Date.now(),
              status: "idle",
            },
          },
        });
      },
    );
    const messages: unknown[] = [];
    await page.route(`**/api/codex/threads/${threadId}/messages`, (route) => {
      messages.push(route.request().postDataJSON());
      return route.fulfill({ json: { turnId: "next" } });
    });
    await ui.goto(app.baseURL);
    await ui.selectSession(alpha);
    const composer = page.getByPlaceholder("Ask Codex anything...");
    await composer.fill("/worktree");
    await composer.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Worktrees" });
    await expect(
      dialog.getByRole("button", { name: "Continue current conversation" }),
    ).toBeFocused();
    await page.keyboard.press(mode === "fork" ? "1" : "2");
    await expect(dialog).toHaveCount(0);
    expect(starts).toEqual([{ mode, currentCwd: app.projects.alpha }]);
    await expect(
      page.getByText(`Working directory changed to: ${cwd}`),
    ).toBeVisible();
    await composer.fill("Next step");
    await composer.press("Enter");
    await expect.poll(() => messages.length).toBe(1);
    expect(messages[0]).toMatchObject({
      cwd,
      input: [{ type: "text", text: "Next step" }],
    });
    await ui.expectSessionVisible(alpha);
  });
}

test("/worktree browser distinguishes current, archived, resumable and ownerless checkouts", async ({
  page,
  app,
  context,
}) => {
  await prepareProject(app.projects.alpha);
  const ui = new CodexDeckPage(page);
  const root = join(app.rootDir, "worktrees");
  const statuses = ["resumable", "archived", "none", "unavailable"];
  const entries = statuses.map((status, i) => {
    const cwd = join(root, `aaaa${i}`, "project-alpha");
    return {
      cwd,
      root: cwd,
      headSha: "deadc0de",
      ownerThreadId: status === "none" ? null : app.sessions.beta,
      owner: {
        status,
        title: i === 0 ? "Resume this session" : i === 1 ? "Past work" : null,
        updatedAt: Date.now(),
      },
      isCurrent: i === 3,
    };
  });
  const removed: unknown[] = [];
  const url = `**/api/codex/threads/${app.sessions.alpha}/worktrees`;
  await page.route(`${url}?*`, (route) =>
    route.fulfill({
      json: { root, entries: removed.length ? entries.slice(0, 2) : entries },
    }),
  );
  await page.route(`${url}/remove`, (route) => {
    removed.push(route.request().postDataJSON());
    return route.fulfill({
      json: { message: "Removed checkout. Thread history was kept." },
    });
  });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: app.baseURL,
  });
  await ui.goto(app.baseURL);
  await ui.selectSession(alpha);
  const composer = page.getByPlaceholder("Ask Codex anything...");
  await composer.fill("/worktree");
  await composer.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Worktrees" });
  await dialog.getByRole("button", { name: "Browse worktrees" }).click();
  await dialog
    .getByRole("button", { name: /Current.*Owner thread unavailable/ })
    .click();
  await expect(
    dialog.getByRole("button", { name: /Delete worktree/ }),
  ).toBeDisabled();
  await dialog.getByRole("button", { name: "Copy working directory" }).click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(entries[3].cwd);
  await page.keyboard.press("Escape");
  await dialog.getByRole("button", { name: /Past work.*Archived/ }).click();
  await expect(
    dialog.getByRole("button", { name: "Resume owner thread" }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await dialog.getByRole("button", { name: /No attached thread/ }).click();
  await dialog.getByRole("button", { name: "Delete worktree" }).click();
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Escape");
  expect(removed).toHaveLength(0);
  await dialog.getByRole("button", { name: "Delete worktree" }).click();
  await dialog
    .getByRole("alertdialog")
    .getByRole("button", { name: "Delete worktree" })
    .click();
  await expect(dialog.getByText(/Thread history was kept/)).toBeVisible();
  expect(removed).toEqual([
    { root: entries[2].root, currentCwd: app.projects.alpha },
  ]);
  const search = dialog.getByRole("searchbox");
  await search.fill("no match");
  await expect(dialog.getByText("No matching worktrees")).toBeVisible();
  await search.fill("resume");
  await search.press("Enter");
  await dialog.getByRole("button", { name: "Resume owner thread" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByText("Beta release notes are ready.", { exact: true }),
  ).toBeVisible();
});

test("Local guards a dirty branch switch and prepares a clean one only on first send", async ({
  page,
  app,
}) => {
  await prepareProject(app.projects.alpha);
  const ui = new CodexDeckPage(page);
  const creates: unknown[] = [];
  await page.route("**/api/codex/threads", (route) => {
    creates.push(route.request().postDataJSON());
    return route.fulfill({ json: { threadId, cwd: app.projects.alpha } });
  });
  await page.route(`**/api/codex/threads/${threadId}/messages`, (route) =>
    route.fulfill({ json: { turnId: "test" } }),
  );
  await ui.goto(app.baseURL);
  await ui.selectSession(alpha);
  const composer = page.getByPlaceholder("Ask Codex anything...");
  await composer.fill("/new");
  await composer.press("Enter");
  await page.getByRole("button", { name: "Local branch: main" }).click();
  await page.getByRole("option", { name: /release\/preview/ }).click();
  await expect(page.getByText(/This folder has local changes/)).toBeVisible();
  await composer.fill("Review local files");
  await composer.press("Enter");
  await expect(composer).toHaveValue("Review local files");
  git(app.projects.alpha, "commit", "-qam", "save edits");
  await page.getByRole("button", { name: "Refresh branches" }).click();
  await expect(
    page.getByText(/Sending your first message will switch/),
  ).toBeVisible();
  expect(creates).toEqual([]);
  expect(git(app.projects.alpha, "branch", "--show-current")).toBe("main");
  await composer.press("Enter");
  await expect(composer).toHaveValue("");
  expect(creates).toEqual([
    expect.objectContaining({
      cwd: app.projects.alpha,
      checkout: {
        mode: "local",
        ref: "refs/heads/release/preview",
        expectedRef: "refs/heads/main",
      },
    }),
  ]);
});

test("/worktree from a draft explicitly starts a clean checkout at HEAD", async ({
  page,
  app,
}) => {
  await prepareProject(app.projects.alpha);
  const ui = new CodexDeckPage(page);
  const cwd = join(app.rootDir, "worktrees", "1234", "project-alpha");
  const creations: unknown[] = [];
  await page.route("**/api/codex/threads", (route) => {
    creations.push(route.request().postDataJSON());
    return route.fulfill({ json: { threadId, cwd } });
  });
  await ui.goto(app.baseURL);
  await ui.selectSession(alpha);
  await page.getByRole("button", { name: "New session", exact: true }).click();
  const composer = page.getByPlaceholder("Ask Codex anything...");
  await composer.fill("/worktree");
  await composer.press("Enter");
  await page.getByRole("button", { name: "Start new conversation" }).click();
  await expect(
    page.getByText(`Working directory changed to: ${cwd}`),
  ).toBeVisible();
  expect(creations).toEqual([
    expect.objectContaining({
      cwd: app.projects.alpha,
      checkout: { mode: "worktree", ref: "HEAD", includeChanges: false },
    }),
  ]);
  await expect(composer).toHaveValue("");
});

for (const theme of ["dark", "light"] as const) {
  test(`linked git worktrees render as nested sub-items under their main repo in ${theme} mode`, async ({
    page,
    app,
  }, testInfo) => {
    await page.addInitScript(
      (value) => localStorage.setItem("codex-deck:theme:v1", value),
      theme,
    );
    await prepareProject(app.projects.alpha);

    const siblingWt = join(app.rootDir, "projects", "project-alpha-feature");
    const managedWt = join(app.rootDir, "worktrees", "aadd", "project-alpha");
    await mkdir(join(app.rootDir, "worktrees", "aadd"), { recursive: true });
    git(
      app.projects.alpha,
      "worktree",
      "add",
      "-b",
      "feat/nested-ui",
      siblingWt,
    );
    git(app.projects.alpha, "worktree", "add", "--detach", managedWt);

    const now = Date.now();
    const siblingSessionId = "77777777-1111-4444-8888-111111111111";
    const managedSessionId = "88888888-1111-4444-8888-111111111111";
    await writeSessionFile(
      join(app.rootDir, "sessions"),
      `${siblingSessionId}.jsonl`,
      [
        sessionMetaLine(siblingSessionId, siblingWt, now + 2_000),
        responseItemMessageLine("user", "Build worktree feature branch"),
      ],
    );
    await writeSessionFile(
      join(app.rootDir, "sessions"),
      `${managedSessionId}.jsonl`,
      [
        sessionMetaLine(managedSessionId, managedWt, now + 1_000),
        responseItemMessageLine("user", "Inspect detached managed worktree"),
      ],
    );

    const ui = new CodexDeckPage(page);
    await ui.goto(app.baseURL);

    const list = page.locator(".session-list-surface");
    await expect(list.getByText("Build worktree feature branch")).toBeVisible();
    await expect(
      list.getByText("Inspect detached managed worktree"),
    ).toBeVisible();

    const mainHeader = list.getByRole("button", {
      name: /^project-alpha, 4 sessions$/,
    });
    const siblingHeader = list.getByRole("button", {
      name: /^project-alpha-feature worktree, 1 session$/,
    });
    const managedHeader = list.getByRole("button", {
      name: /^aadd\/project-alpha worktree, 1 session$/,
    });
    await expect(mainHeader).toBeVisible();
    await expect(siblingHeader).toBeVisible();
    await expect(managedHeader).toBeVisible();

    // Worktree headers and their session rows are visually nested under the main repo.
    const nested = list.locator("[data-worktree-nested]");
    await expect(
      nested.getByRole("button", {
        name: /^project-alpha-feature worktree, 1 session$/,
      }),
    ).toBeVisible();
    await expect(
      nested.getByText("Build worktree feature branch"),
    ).toBeVisible();
    await expect(
      nested.getByRole("button", {
        name: /^aadd\/project-alpha worktree, 1 session$/,
      }),
    ).toBeVisible();

    await page.screenshot({
      path: testInfo.outputPath(`worktree-group-${theme}.png`),
    });

    // Collapsing one worktree hides only its own sessions.
    await siblingHeader.click();
    await expect(list.getByText("Build worktree feature branch")).toHaveCount(
      0,
    );
    await expect(
      list.getByText("Inspect detached managed worktree"),
    ).toBeVisible();

    // Collapsing the main repo hides both its direct sessions and nested worktrees.
    await mainHeader.click();
    await expect(siblingHeader).toHaveCount(0);
    await expect(managedHeader).toHaveCount(0);
    await expect(list.getByText("Review the launch checklist")).toHaveCount(0);

    // Expanding restores the main repo and its worktrees.
    await mainHeader.click();
    await expect(siblingHeader).toBeVisible();
    await expect(managedHeader).toBeVisible();
    await expect(list.getByText("Review the launch checklist")).toBeVisible();

    // Filtering to the main repository keeps its linked worktrees visible while hiding other projects.
    await list
      .getByRole("button", {
        name: "Project actions project-alpha",
        exact: true,
      })
      .click({ force: true });
    await page
      .getByRole("menuitem", { name: "Show only this project" })
      .click();
    await expect(mainHeader).toBeVisible();
    await expect(siblingHeader).toBeVisible();
    await expect(managedHeader).toBeVisible();
    await expect(
      list.getByRole("button", { name: /^project-beta,/ }),
    ).toHaveCount(0);
  });
}

const mockAgentEntry = join(process.cwd(), "tests/helpers/mock-acp-agent.mjs");

async function addMockAgentHome(
  request: import("@playwright/test").APIRequestContext,
  baseURL: string,
  homeDir: string,
) {
  const call = async (method: string, params: unknown) => {
    const response = await request.post(
      `${baseURL}/api/plugins/services/codex-deck.agents/${method}`,
      { data: { params } },
    );
    expect(response.ok(), await response.text()).toBeTruthy();
    return (await response.json()).result;
  };
  await call("saveSettings", {
    settings: {
      homes: [
        {
          id: "demo",
          label: "Demo Agent",
          type: "custom",
          command: process.execPath,
          args: [mockAgentEntry],
          path: homeDir,
          homeEnv: "MOCK_ACP_HOME",
        },
      ],
    },
  });
  return call;
}

test("workspace and assistant drafts share the project picker and guard dirty branch switches independently", async ({
  page,
  app,
}) => {
  await prepareProject(app.projects.alpha);
  await page.emulateMedia({ colorScheme: "light" });
  const ui = new CodexDeckPage(page);
  const requests: string[] = [];
  await page.route(
    /\/api\/(codex\/threads|plugins\/services\/ai\/send)(\?|$)/,
    (route) => {
      requests.push(route.request().url());
      return route.abort();
    },
  );
  await ui.goto(app.baseURL);
  await ui.selectSession(alpha);

  const workspace = page.locator(".pane-main");
  const assistant = page.getByRole("dialog", {
    name: "Conversation assistant",
  });
  await workspace
    .getByRole("button", { name: "Ask AI about Conversation" })
    .press("Enter");
  await expect(
    assistant.getByRole("region", { name: "New session setup" }),
  ).toBeVisible();

  // Run the same interaction against each page, with separate unsent text.
  for (const pane of [assistant, workspace]) {
    if (pane === workspace)
      await page
        .getByRole("button", { name: "New session", exact: true })
        .first()
        .click();
    const setup = pane.getByRole("region", { name: "New session setup" });
    const input = pane.locator(".composer-card textarea").first();
    const project = setup.getByRole("button", { name: "Choose project" });
    await expect(project).toHaveAttribute("title", app.projects.alpha);
    await project.click();
    const picker = page.getByRole("dialog", { name: "Choose project" });
    await expect(
      picker.getByRole("option", { name: /project-beta/ }),
    ).toBeVisible();
    await picker.getByRole("combobox").press("Escape");
    await expect(picker).toBeHidden();

    const text = pane === assistant ? "Assistant draft" : "Workspace draft";
    await input.fill(text);
    await setup.getByRole("button", { name: "Local branch: main" }).click();
    await page.getByRole("option", { name: /release\/preview/ }).click();
    await expect(
      setup.getByText(/This folder has local changes/),
    ).toBeVisible();
    await input.press("Enter");
    await expect(input).toHaveValue(text);
    await setup.getByRole("button", { name: "Worktree", exact: true }).click();
    await expect(
      setup.getByRole("button", { name: "Starting branch: release/preview" }),
    ).toBeVisible();
    await expect(setup.getByText(/This folder has local changes/)).toHaveCount(
      0,
    );
    if (pane === assistant)
      await assistant.getByRole("button", { name: "Close assistant" }).click();
  }
  expect(requests).toEqual([]);
  expect(git(app.projects.alpha, "branch", "--show-current")).toBe("main");
  expect(
    git(app.projects.alpha, "worktree", "list", "--porcelain").match(
      /^worktree /gm,
    ),
  ).toHaveLength(1);
});

test("the assistant shares session setup and keeps its chosen checkout after the first send", async ({
  page,
  request,
  app,
}, testInfo) => {
  const project = app.projects.beta;
  await mkdir(join(project, "src"));
  await prepareProject(project);
  const agentDir = join(app.rootDir, "mock-agent-home");
  await mkdir(agentDir);
  const call = await addMockAgentHome(request, app.baseURL, agentDir);
  // ACP advertises the model and effort lists when opening a session.
  await call("newSession", { agentId: "demo", cwd: app.projects.alpha });
  await writeFile(
    join(agentDir, "config.json"),
    JSON.stringify({ model: "fast", effort: "low" }),
  );
  const config = await request.put(
    app.baseURL + "/api/plugins/codex-deck.agent-config/config",
    {
      data: {
        config: {
          custom: {
            demo: {
              homeEnv: "MOCK_ACP_HOME",
              file: "config.json",
              model: "model",
              effort: "effort",
            },
          },
        },
      },
    },
  );
  expect(config.ok(), await config.text()).toBeTruthy();
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await ui.selectSession(alpha);
  const icon = page.getByRole("button", {
    name: "Ask AI about Conversation",
    exact: true,
  });
  await icon.press("Enter");
  const panel = page.getByRole("dialog", { name: "Conversation assistant" });
  const setup = panel.getByRole("region", { name: "New session setup" });
  const destination = panel.getByLabel("AI destination");
  const input = panel.getByLabel("Message assistant");
  await expect(
    setup.getByRole("heading", { name: "New session" }),
  ).toBeVisible();
  await expect(
    setup.getByRole("button", { name: "Choose project" }),
  ).toHaveAttribute("title", app.projects.alpha);
  await destination.selectOption("agent:demo");
  await setup.getByRole("button", { name: "Choose project" }).click();
  const projectPicker = page.getByRole("dialog", { name: "Choose project" });
  await projectPicker.getByRole("combobox").fill(project);
  await projectPicker.getByRole("button", { name: "Use project" }).click();
  await input.fill("Check the release branch");
  await setup.getByRole("button", { name: "Worktree", exact: true }).click();
  await expect(setup.getByLabel("Include uncommitted changes")).toBeChecked();
  await setup.getByRole("button", { name: "Starting branch: main" }).click();
  await page.getByRole("option", { name: /release\/preview/ }).click();
  await expect(setup.getByLabel("Include uncommitted changes")).toHaveCount(0);
  await destination.selectOption("main");
  await expect(input).toHaveValue("");
  await expect(
    setup.getByRole("button", { name: "Choose project" }),
  ).toHaveAttribute("title", app.projects.alpha);
  await destination.selectOption("agent:demo");
  await expect(
    setup.getByRole("button", { name: "Starting branch: release/preview" }),
  ).toBeVisible();
  await expect(input).toHaveValue("Check the release branch");
  expect(
    git(project, "worktree", "list", "--porcelain").match(/^worktree /gm),
  ).toHaveLength(1);
  const defaults = setup.getByRole("region", { name: "Agent defaults" });
  await expect(defaults.getByRole("status")).toHaveText("Home config");
  const controls = panel.locator(".composer-toolbar");
  const model = controls.locator('button[aria-haspopup="listbox"]').first();
  const effort = controls.locator('button[aria-haspopup="listbox"]').nth(1);
  await expect(model).toHaveText("Fast");
  await expect(effort).toHaveText("low");
  await model.click();
  const chooseModel = panel.getByRole("textbox", {
    name: "Model",
    exact: true,
  });
  await chooseModel.fill("smart");
  await chooseModel.press("Enter");
  await effort.click();
  const chooseEffort = panel.getByRole("textbox", {
    name: "Reasoning effort",
    exact: true,
  });
  await chooseEffort.fill("high");
  await chooseEffort.press("Enter");
  await expect(defaults.getByRole("status")).toContainText("this session only");
  await panel.screenshot({ path: testInfo.outputPath("assistant-setup.png") });

  const sent = page.waitForResponse((response) =>
    response.url().includes("/services/ai/send"),
  );
  await input.press("Enter");
  const first = await sent;
  expect(first.ok(), await first.text()).toBeTruthy();
  const { result } = await first.json();
  expect(result.cwd).not.toBe(project);
  const stored = JSON.parse(
    await readFile(join(agentDir, "sessions.json"), "utf8"),
  );
  expect(stored).toHaveLength(2);
  expect(stored.at(-1)).toMatchObject({
    model: "smart",
    effort: "high",
    cwd: result.cwd,
  });
  expect(git(result.cwd, "rev-parse", "HEAD")).toBe(
    git(project, "rev-parse", "release/preview"),
  );
  expect(git(project, "branch", "--show-current")).toBe("main");
  await expect(setup).toHaveCount(0);
  const canvas = panel.getByRole("region", { name: "Message canvas" });
  await expect(
    canvas
      .locator('[data-message-kind="assistant"]')
      .getByText("Check the release branch", { exact: true }),
  ).toBeVisible();
  await expect(panel.locator(".deck-ai-folder")).toHaveAttribute(
    "title",
    result.cwd,
  );
  await panel.getByRole("button", { name: "Search this conversation" }).click();
  const search = panel.getByRole("searchbox", { name: "Search conversation" });
  await search.fill("release branch");
  await expect(
    panel.getByRole("button", { name: "Next search result" }),
  ).toBeEnabled();
  await search.press("Escape");
  await expect(search).toBeHidden();
  await input.fill("Still here?");
  // Reading mode should only hide the assistant composer, preserving its draft.
  await canvas
    .locator('[data-message-kind="assistant"]')
    .getByText("Check the release branch", { exact: true })
    .dblclick();
  await expect(input).toBeHidden();
  await expect(
    page.locator(".pane-main .composer-card textarea").first(),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(input).toHaveValue("Still here?");
  await input.press("Enter");
  await expect(
    canvas.getByText("Echo: Still here?", { exact: true }),
  ).toBeVisible();
  await panel.getByRole("button", { name: "Close assistant" }).click();
  await icon.press("Enter");
  await expect(
    canvas.getByText("Echo: Still here?", { exact: true }),
  ).toBeVisible();
  await expect(panel.locator(".deck-ai-folder")).toHaveAttribute(
    "title",
    result.cwd,
  );
  expect(
    git(project, "worktree", "list", "--porcelain").match(/^worktree /gm),
  ).toHaveLength(2);
  await panel.getByRole("button", { name: "Unbind session" }).click();
  await panel.getByRole("button", { name: "Unbind", exact: true }).click();
  await expect(
    setup.getByRole("button", { name: "Choose project" }),
  ).toHaveAttribute("title", app.projects.alpha);
  await expect(
    setup.getByRole("button", { name: "Local", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
});

for (const theme of ["dark", "light"] as const) {
  test(`Agent home New session canvas chooses branch/worktree and supports /worktree in ${theme} mode`, async ({
    page,
    request,
    app,
  }, testInfo) => {
    await page.addInitScript(
      (value) => localStorage.setItem("codex-deck:theme:v1", value),
      theme,
    );
    await prepareProject(app.projects.alpha);
    const agentHomeDir = join(app.rootDir, "mock-agent-home");
    await mkdir(agentHomeDir, { recursive: true });
    const call = await addMockAgentHome(request, app.baseURL, agentHomeDir);
    await call("newSession", { agentId: "demo", cwd: app.projects.alpha });

    await page.goto(`${app.baseURL}/#agent:demo`, {
      waitUntil: "domcontentloaded",
    });
    const composer = page.getByPlaceholder("Ask Demo Agent anything...");
    await expect(composer).toBeVisible();

    if (theme === "light") {
      await page.setViewportSize({ width: 390, height: 844 });
      const collapse = page.getByRole("button", { name: "Collapse left pane" });
      if (await collapse.isVisible()) await collapse.click();
    }

    await page
      .getByRole("button", { name: "New session", exact: true })
      .first()
      .click();
    const canvas = page.getByRole("region", { name: "Message canvas" });
    await expect(
      canvas.getByRole("heading", { name: "New session" }),
    ).toBeVisible();
    const worktreeBtn = canvas.getByRole("button", {
      name: "Worktree",
      exact: true,
    });
    await expect(worktreeBtn).toBeEnabled();
    await expect(
      canvas.getByRole("button", { name: "Local branch: main" }),
    ).toBeVisible();

    // Plain composer on draft: model picker is not shown until the first message creates the session.
    await expect(
      page.getByRole("button", { name: /Model|Mock Model/i }),
    ).toHaveCount(0);

    await composer.fill("Inspect this agent worktree");
    await worktreeBtn.click();
    const changes = canvas.getByRole("checkbox", {
      name: "Include uncommitted changes",
    });
    await expect(changes).toBeChecked();
    await page.screenshot({
      path: testInfo.outputPath(`agent-new-session-${theme}.png`),
    });

    await canvas.getByRole("button", { name: "Starting branch: main" }).click();
    const search = page.getByRole("combobox", { name: "Search branches" });
    await search.fill("preview");
    await search.press("Enter");
    await expect(changes).toHaveCount(0);
    await expect(
      canvas.getByRole("button", { name: "Starting branch: release/preview" }),
    ).toBeVisible();
    await expect(composer).toHaveValue("Inspect this agent worktree");

    // First send creates the worktree and ACP session and sends the prompt.
    await composer.press("Enter");
    await expect(
      canvas.getByRole("heading", { name: "New session" }),
    ).toHaveCount(0);
    await expect(composer).toHaveValue("");
    await expect(
      canvas.getByText("Inspect this agent worktree").first(),
    ).toBeVisible();

    // /worktree dialog offers Start new conversation + Browse worktrees (no Continue current conversation / fork).
    await composer.fill("/worktree");
    await composer.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Worktrees" });
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "Continue current conversation" }),
    ).toHaveCount(0);
    await expect(
      dialog.getByRole("button", { name: "Start new conversation" }),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "Browse worktrees" }).click();
    await expect(dialog.getByText(/^Current$/)).toBeVisible();
    await expect(
      dialog.getByText(/^Pool: .*agents[\\/]demo[\\/]worktrees/),
    ).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath(`agent-worktree-browse-${theme}.png`),
    });
    await dialog.getByRole("button", { name: "Back", exact: true }).click();
    await dialog
      .getByRole("button", { name: "Start new conversation" })
      .click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText(/Working directory changed to:/)).toBeVisible();

    // Browse again from the second worktree: the first worktree is resumable and deletable.
    await composer.fill("/worktree");
    await composer.press("Enter");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Browse worktrees" }).click();
    const firstEntry = dialog.getByRole("button", {
      name: /Inspect this agent worktree/,
    });
    await expect(firstEntry).toBeVisible();
    await firstEntry.click();
    await expect(
      dialog.getByRole("button", { name: "Resume owner thread" }),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "Delete worktree" }).click();
    await dialog
      .getByRole("alertdialog", { name: "Delete this worktree?" })
      .getByRole("button", { name: "Delete worktree" })
      .click();
    await expect(dialog.getByText(/Removed worktree/)).toBeVisible();
    await expect(firstEntry).toHaveCount(0);
  });
}
