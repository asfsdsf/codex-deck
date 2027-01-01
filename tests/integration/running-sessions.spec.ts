import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { test, expect } from "./helpers/codex-deck-fixture";
import { addMockAgentHome } from "./helpers/mock-agent";
import { setPluginEnabled } from "./helpers/plugin-packages";
import { CodexDeckPage } from "./pages/codex-deck-page";

test("both Running panes switch the existing canvas between Codex, agent and chat sessions", async ({
  app,
  page,
  request,
}, testInfo) => {
  const call = await addMockAgentHome(request, app.baseURL, app.rootDir);
  const active = await call("newSession", {
    agentId: "demo",
    cwd: app.projects.beta,
  });
  const waiting = await call("newSession", {
    agentId: "demo",
    cwd: app.projects.alpha,
  });
  await call("prompt", { key: active.key, text: "Run the slow checks" });
  await call("prompt", { key: waiting.key, text: "permission" });

  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const upstream = createServer(async (req, res) => {
    req.resume();
    await gate;
    res.end(
      JSON.stringify({
        choices: [{ message: { content: "Finished the report" } }],
      }),
    );
  }).listen(0, "127.0.0.1");
  await once(upstream, "listening");
  try {
    const address = upstream.address();
    if (!address || typeof address === "string")
      throw Error("Missing provider port");
    const root = app.baseURL + "/api/codex-homes/providers";
    const added = await request.post(root, {
      data: {
        label: "Research",
        model: "example-model",
        url: "http://127.0.0.1:" + address.port + "/v1",
      },
    });
    expect(added.ok(), await added.text()).toBeTruthy();
    const provider = await added.json();
    const send = async (message: string, model?: string) => {
      const id = randomUUID();
      const response = await request.post(
        root + "/" + provider.id.slice(4) + "/conversations/" + id,
        {
          data: { message, model, expectedTurns: 0, requestId: randomUUID() },
        },
      );
      expect(response.ok(), await response.text()).toBeTruthy();
      return id;
    };
    const first = await send("Draft a research report", "research-model");
    await send("Compare the latest findings");

    // Supply Main's held turns without contacting a model. Agent and provider
    // sessions, their activity events, and all three workspaces are real.
    await page.route("**/api/codex-homes/activity*", async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      json.activity.main = {
        state: "up",
        open: 3,
        idle: 1,
        running: [app.sessions.beta],
        waiting: [app.sessions.alpha],
        runningDetails: [
          {
            id: app.sessions.beta,
            title: "Summarize the beta release notes",
            cwd: app.projects.beta,
          },
        ],
      };
      await route.fulfill({ response, json });
    });
    await page.addInitScript(() =>
      localStorage.setItem("codex-deck:theme:v1", "light"),
    );
    await new CodexDeckPage(page).goto(app.baseURL);
    const left = page.locator(".pane-left");
    const right = page.locator(".pane-right");
    const canvas = page.locator(".pane-main");
    await left.getByRole("button", { name: "Running", exact: true }).click();
    await page.getByRole("button", { name: "Expand right pane" }).click();
    await right.locator('[data-right-pane-guide-entry="running"]').click();
    for (const pane of [left, right]) {
      await expect(pane.getByText("4 running")).toBeVisible();
      await expect(pane.getByRole("listitem")).toHaveCount(4);
      await expect(
        pane.getByRole("button", { name: /Draft a research report/ }),
      ).toContainText("research-model");
      await expect(
        pane.getByText("Run the slow checks", { exact: true }),
      ).toBeVisible();
      await expect(pane.getByText("permission", { exact: true })).toHaveCount(
        0,
      );
    }
    await left.getByRole("button", { name: /Summarize the beta/ }).click();
    await expect(
      canvas.getByText("Beta release notes are ready."),
    ).toBeVisible();
    await expect(
      canvas.getByPlaceholder("Ask Codex anything..."),
    ).toBeVisible();
    await expect(
      right.getByRole("button", { name: /Summarize the beta/ }),
    ).toHaveAttribute("aria-current", "true");
    await page.screenshot({ path: testInfo.outputPath("running-light.png") });
    const search = left.getByRole("textbox", {
      name: "Search running sessions",
    });
    await search.fill("demo");
    await expect(left.getByRole("listitem")).toHaveCount(1);
    await expect(right.getByRole("listitem")).toHaveCount(4);
    await search.press("Escape");
    await right.getByRole("button", { name: /All open/ }).click();
    await expect(right.getByText("6 open")).toBeVisible();
    await expect(
      right.getByRole("button", { name: /permission/ }),
    ).toContainText("Waiting for you");
    await expect(right.getByRole("listitem")).toHaveCount(6);
    await expect(left.getByRole("listitem")).toHaveCount(4);
    await right.getByRole("button", { name: "View options" }).click();
    const options = page.getByRole("dialog", {
      name: "Running sessions view options",
    });
    await options.getByRole("radio", { name: "Chat", exact: true }).click();
    await expect(
      options.getByRole("radio", { name: "Waiting for you" }),
    ).toBeDisabled();
    await expect(
      options.getByRole("combobox", { name: "Project" }),
    ).toBeDisabled();
    await expect(right.getByRole("listitem")).toHaveCount(2);
    await options.getByRole("button", { name: "Done" }).click();
    await left.getByRole("button", { name: /Run the slow checks/ }).click();
    await expect(page).toHaveURL(/#agent:demo$/);
    await expect(
      canvas.getByPlaceholder("Ask Demo Agent anything..."),
    ).toBeVisible();
    await expect(canvas).toContainText("Run the slow checks");
    await expect(
      left.getByRole("button", { name: /Run the slow checks/ }),
    ).toHaveAttribute("aria-current", "true");
    await expect(right.getByText("2 open")).toBeVisible();
    await right
      .getByRole("button", { name: "Fullscreen", exact: true })
      .click();
    await right
      .getByRole("button", { name: /Draft a research report/ })
      .click();
    await expect(right).toHaveAttribute("data-fullscreen", "false");
    await expect(canvas.getByTitle("Conversation ID")).toContainText(first);
    await expect(
      canvas.getByRole("textbox", { name: "Message", exact: true }),
    ).toBeVisible();
    await expect(
      left.getByRole("button", { name: /Draft a research report/ }),
    ).toHaveAttribute("aria-current", "true");
    release();
    await expect(canvas).toContainText("Finished the report");
    await expect(right.getByText("No matching sessions")).toBeVisible();
    await right
      .getByRole("button", { name: "Clear search and filters" })
      .click();
    await right.getByRole("button", { name: /^Running \d/ }).click();
    await call("cancel", { key: active.key });
    await expect(left.getByText("1 running")).toBeVisible();
    await expect(right.getByText("1 running")).toBeVisible();
    await right.getByRole("button", { name: /Summarize the beta/ }).click();
    await expect(
      canvas.getByText("Beta release notes are ready."),
    ).toBeVisible();
    await expect(
      left.getByRole("button", { name: /Summarize the beta/ }),
    ).toHaveAttribute("aria-current", "true");
  } finally {
    release();
    upstream.closeAllConnections();
    upstream.close();
  }
});

test("Running recovers from unavailable activity, shows empty results and closes the phone drawer on selection", async ({
  app,
  page,
}, testInfo) => {
  let status: "failed" | "idle" | "running" = "failed";
  await page.route("**/api/codex-homes/activity*", async (route) => {
    if (status === "failed")
      return route.fulfill({ status: 503, json: { error: "Unavailable" } });
    const running =
      status === "idle" ? [] : [app.sessions.alpha, app.sessions.beta];
    await route.fulfill({
      json: {
        activity: {
          main: { open: running.length, running, idle: 0, waiting: [] },
        },
      },
    });
  });
  await page.addInitScript(() =>
    localStorage.setItem("codex-deck:theme:v1", "dark"),
  );
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await ui.showRightPaneAtPhoneWidth();
  const right = page.locator(".pane-right");
  await right.locator('[data-right-pane-guide-entry="running"]').click();
  await expect(right.getByRole("alert")).toContainText("Activity unavailable");
  status = "idle";
  await right.getByRole("button", { name: "Try again" }).click();
  await expect(right.getByText("No running sessions")).toBeVisible();
  await expect(right.getByPlaceholder("Search...")).toBeVisible();
  await right.getByRole("button", { name: /All open/ }).click();
  await expect(right.getByText("No open sessions")).toBeVisible();
  await right.getByRole("button", { name: "View options" }).click();
  const dialog = page.getByRole("dialog", {
    name: "Running sessions view options",
  });
  await expect(dialog).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole("radio", { name: "All open" })).toBeChecked();
  await dialog.getByRole("button", { name: "Reset view" }).click();
  await page.keyboard.press("Escape");
  await expect(
    right.getByRole("button", { name: "View options" }),
  ).toBeFocused();
  status = "running";
  await right.getByRole("button", { name: "Refresh running sessions" }).click();
  const search = right.getByRole("textbox", {
    name: "Search running sessions",
  });
  await search.fill("missing title");
  await expect(right.getByText("No matching sessions")).toBeVisible();
  await right
    .getByRole("button", { name: "Clear search", exact: true })
    .click();
  const target = right.getByRole("button", { name: /Summarize the beta/ });
  await expect(target).toBeInViewport({ ratio: 1 });
  await page.screenshot({
    path: testInfo.outputPath("running-phone-dark.png"),
  });
  await target.click();
  await expect(right).toHaveCount(0);
  await expect(
    page.locator(".pane-main").getByText("Beta release notes are ready."),
  ).toBeVisible();
  await page
    .locator(".pane-left")
    .getByRole("button", { name: "Running", exact: true })
    .click();
  await page
    .locator(".pane-left")
    .getByRole("button", { name: /Review the launch/ })
    .click();
  await expect(page.locator(".pane-left")).toHaveAttribute(
    "aria-label",
    "Collapsed left pane",
  );
  await expect(
    page.locator(".pane-main").getByText("The deployment steps are ready."),
  ).toBeVisible();
});

test("Running retries a failed lookup for a new agent in a secondary home and stays open on selection", async ({
  app,
  page,
  request,
}) => {
  const config = app.baseURL + "/api/codex-deck/config";
  const { revision } = await (await request.get(config)).json();
  const content =
    "[codex_homes.work]\npath = " + JSON.stringify(app.projects.alpha);
  const saved = await request.post(config, { data: { revision, content } });
  expect(saved.ok(), await saved.text()).toBeTruthy();
  await page.goto(app.baseURL + "/#work", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Expand right pane" }).click();
  const right = page.locator(".pane-right");
  await right.locator('[data-right-pane-guide-entry="running"]').click();
  await expect(right.getByText("No running sessions")).toBeVisible();
  await right.getByRole("button", { name: /All open/ }).click();
  // Another client configures an agent after this page has loaded its catalog.
  // Fail only the first lookup that would have revealed the new home.
  let failed = false;
  await page.route("**/api/codex-homes", async (route) => {
    const response = await route.fetch();
    const { homes } = await response.json();
    if (
      !failed &&
      homes.some((home: { id: string }) => home.id === "agent:demo")
    ) {
      failed = true;
      await route.fulfill({ status: 503, json: { error: "Unavailable" } });
    } else {
      await route.fulfill({ response });
    }
  });
  const call = await addMockAgentHome(request, app.baseURL, app.rootDir);
  const active = await call("newSession", {
    agentId: "demo",
    cwd: app.projects.beta,
  });
  await expect(right.getByRole("alert")).toContainText(
    "Some homes are unavailable",
  );
  await expect(right.getByText("No open sessions")).toHaveCount(0);
  await expect(right.getByRole("listitem")).toHaveCount(1, { timeout: 8000 });
  await expect(right.getByRole("listitem")).toContainText("Idle");
  await call("prompt", { key: active.key, text: "Check slow build" });
  const row = right.getByRole("button", { name: /Check slow build/ });
  await expect(row).toBeVisible();
  await expect(right.getByRole("alert")).toHaveCount(0);
  await row.click();
  await expect(page).toHaveURL(/#agent:demo$/);
  await expect(
    page.getByPlaceholder("Ask Demo Agent anything..."),
  ).toBeVisible();
  await expect(row).toHaveAttribute("aria-current", "true");
  await call("cancel", { key: active.key });
  await expect(row).toContainText("Idle");
  await call("closeSession", { key: active.key });
  await expect(right.getByText("No open sessions")).toBeVisible();
});

test("a split Running pane requests labels and disabling the plugin restores basic activity", async ({
  app,
  page,
  request,
}) => {
  const activity = app.baseURL + "/api/codex-homes/activity";
  const initial = page.waitForRequest(activity);
  await new CodexDeckPage(page).goto(app.baseURL);
  await initial;
  await page.getByRole("button", { name: "Expand right pane" }).click();
  const right = page.locator(".pane-right");
  await right.getByRole("button", { name: "Fullscreen", exact: true }).click();
  await right.getByRole("button", { name: "Split", exact: true }).click();
  const second = right.locator(".right-pane__dock").nth(1);
  const detailed = page.waitForRequest(activity + "?details=open");
  await second.locator('[data-right-pane-guide-entry="running"]').click();
  await detailed;
  await expect(second.getByText("No running sessions")).toBeVisible();
  const first = right.locator(".right-pane__dock").first();
  await first.locator('[data-right-pane-guide-entry="running"]').click();
  await first.getByRole("button", { name: /All open/ }).click();
  await expect(first.getByText("No open sessions")).toBeVisible();
  await expect(second.getByText("No running sessions")).toBeVisible();
  await second.getByRole("button", { name: "Exit fullscreen" }).click();
  const left = page.getByRole("button", { name: "Running", exact: true });
  await left.click();
  await expect(page.getByText("No running sessions")).toHaveCount(2);
  const basic = page.waitForRequest(activity);
  await setPluginEnabled(
    request,
    app.baseURL,
    "codex-deck.running-sessions",
    false,
  );
  await basic;
  await expect(left).toHaveCount(0);
  await expect(
    right.getByRole("tab", { name: "Running sessions" }),
  ).toHaveCount(0);
  await expect(
    second.locator('[data-right-pane-guide-entry="files"]'),
  ).toBeVisible();
});

test("search and view options narrow open sessions without changing the Codex list", async ({
  app,
  page,
  request,
}, testInfo) => {
  const call = await addMockAgentHome(request, app.baseURL, app.rootDir);
  const make = (cwd: string) => call("newSession", { agentId: "demo", cwd });
  const pending = await make(app.projects.alpha);
  const idle = await make(app.projects.beta);
  await call("prompt", { key: pending.key, text: "Review permission request" });
  await call("prompt", { key: idle.key, text: "Check for updates" });
  await page.addInitScript(() =>
    localStorage.setItem("codex-deck:theme:v1", "light"),
  );
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  const left = page.locator(".pane-left");
  await left.getByRole("button", { name: "Running", exact: true }).click();
  const pane = left.getByRole("region", { name: "Running sessions" });
  const search = pane.getByPlaceholder("Search...");
  const trigger = pane.getByRole("button", { name: "View options" });
  const options = page.getByRole("dialog", {
    name: "Running sessions view options",
  });
  const radio = (name: string) =>
    options.getByRole("radio", { name, exact: true });
  const home = options.getByRole("combobox", { name: "Home", exact: true });
  const project = options.getByRole("combobox", {
    name: "Project",
    exact: true,
  });
  const rows = pane.getByRole("listitem");
  await expect(pane.getByText("No running sessions")).toBeVisible();
  await expect(search).toBeVisible();
  await pane.getByRole("button", { name: /All open/ }).click();
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: "Check for updates" })).toContainText(
    "Idle",
  );
  await expect(
    rows.filter({ hasText: "Review permission request" }),
  ).toContainText("Waiting for you");
  await expect(rows.locator(".motion-safe\\:animate-spin")).toHaveCount(0);
  await trigger.click();
  await expect(options).toBeInViewport({ ratio: 1 });
  await expect(radio("All open")).toBeChecked();
  await radio("Waiting for you").check();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Review permission request");
  await radio("Agent").click();
  await expect(home.locator("option")).toHaveCount(2);
  await home.selectOption("agent:demo");
  await project.selectOption(app.projects.beta);
  await expect(pane.getByText("No matching sessions")).toBeVisible();
  await radio("Idle").check();
  await radio("Status").click();
  await radio("Compact").click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Check for updates");
  await expect(pane.getByRole("heading", { name: /Idle/ })).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("open-filters-light.png"),
  });
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await expect(
    pane.getByRole("button", { name: /Clear source filter/ }),
  ).toBeVisible();
  await pane.getByRole("button", { name: /Clear project filter/ }).click();
  await trigger.click();
  await expect(project).toHaveValue("");
  await radio("All open").check();
  await radio("Project").click();
  await options.getByRole("button", { name: "Done" }).click();
  await expect(pane.getByRole("heading")).toHaveCount(2);
  await search.fill("  REVIEW ");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Demo Agent");
  await search.fill("unmatched");
  await pane.getByRole("button", { name: "Clear search and filters" }).click();
  await expect(search).toHaveValue("");
  await expect(
    pane.getByRole("button", { name: /Clear .* filter/ }),
  ).toHaveCount(0);
  await expect(rows).toHaveCount(2);
  await trigger.click();
  await radio("Waiting for you").check();
  await options.getByRole("button", { name: "Done" }).click();
  const target = pane.getByRole("button", {
    name: /Review permission request/,
  });
  await target.click();
  await expect(page).toHaveURL(/#agent:demo$/);
  await expect(target).toHaveAttribute("aria-current", "true");
  await expect(page.locator(".pane-main")).toContainText(
    "Review permission request",
  );
  await call("cancel", { key: pending.key });
  await expect(pane.getByText("Nothing waiting for you")).toBeVisible();
  await pane.getByRole("button", { name: /All open/ }).click();
  await expect(target).toContainText("Idle");
  await page.getByRole("button", { name: /^Codex home:/ }).click();
  await page.getByRole("menuitemradio", { name: /Main/ }).click();
  await left.getByRole("button", { name: "Codex", exact: true }).click();
  await expect(left.getByPlaceholder("Search...")).toHaveValue("");
  await left.getByRole("button", { name: "View options" }).click();
  await expect(
    page
      .getByRole("dialog", { name: "Session list view options" })
      .getByRole("combobox", { name: "Project" }),
  ).toHaveValue("");
});
