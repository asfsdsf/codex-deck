import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { test, expect } from "./helpers/codex-deck-fixture";
import { addMockAgentHome } from "./helpers/mock-agent";
import {
  installPluginPackage,
  notesServerModule,
  pluginPackage,
  setPluginEnabled,
} from "./helpers/plugin-packages";
import { CodexDeckPage } from "./pages/codex-deck-page";

test("both Running panes switch the existing canvas between Codex, agent and chat sessions", async ({
  app,
  page,
  request,
}, testInfo) => {
  const call = await addMockAgentHome(request, app.baseURL, app.rootDir);
  const agentOnly = {
    id: "agent-actions",
    name: "Agent actions",
    client: "client.mjs",
    homes: ["agent"],
  };
  await installPluginPackage(
    request,
    app.baseURL,
    pluginPackage(agentOnly, {
      "client.mjs": `export default { apply(ctx) {
      ctx.session.toggle({label: "Track agent", icon: "bell"});
      ctx.menus.register("session-row", {
        id: "inspect", label: "Inspect agent",
        when: row => ctx.context.get().origin === row.origin.homeId &&
          ctx.app.state.get().homeKind === "agent",
        run() {},
      });
    } };`,
    }),
  );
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
    const second = await send("Compare the latest findings");
    const chatOnly = {
      id: "chat-actions",
      name: "Chat actions",
      client: "client.mjs",
      homes: ["chat"],
    };
    await installPluginPackage(
      request,
      app.baseURL,
      pluginPackage(chatOnly, {
        "client.mjs": `export default { apply(ctx) {
          ctx.session.toggle({ label: "Track chat", icon: "bell" });
          ctx.menus.register("session-row", {
            id: "inspect", label: "Inspect chat",
            when: row => row.origin.kind === "chat" && row.origin.homeId === "main" &&
              ctx.context.get().homeKind === "chat" &&
              ctx.app.state.get().origin === "${provider.id}",
            run() {},
          });
        } };`,
      }),
    );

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
    // These rows share a pane and a plugin runtime but have different menus.
    const actions = (id: string) =>
      left.getByRole("button", { name: "Session actions " + id });
    const items = page.getByRole("menu").locator('[role^="menuitem"]');
    await actions(first).click();
    await expect(items).toHaveText(["Pin", "Copy session ID", "Inspect chat"]);
    await page.keyboard.press("Escape");
    const agentItems = [
      "Pin",
      "Mark as unread",
      "Track agent",
      "Copy session ID",
      "Copy project path",
      "Show only this project",
      "Inspect agent",
    ];
    await actions(active.sessionId).click();
    await expect(items).toHaveText(agentItems);
    const toggled = page.waitForRequest(
      "**/api/plugins/agent-actions/toggle?codexHome=main",
    );
    await page.getByRole("menuitemcheckbox", { name: "Track agent" }).click();
    expect((await toggled).postDataJSON()).toEqual({
      threadId: active.key,
      enabled: true,
    });
    await actions(active.sessionId).click();
    await page.getByRole("menuitem", { name: "Mark as unread" }).click();
    await actions(active.sessionId).click();
    await expect(
      page.getByRole("menuitem", { name: "Mark as read" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("button", { name: "Codex home: Main" }),
    ).toBeVisible();
    await left.getByRole("button", { name: /Summarize the beta/ }).click();
    await expect(
      canvas.getByText("Beta release notes are ready."),
    ).toBeVisible();
    await expect(
      canvas.getByPlaceholder("Ask Codex anything..."),
    ).toBeVisible();
    await expect(
      right.getByRole("button", { name: /Summarize the beta/ }),
    ).toHaveAttribute("aria-current", "page");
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
    ).toHaveAttribute("aria-current", "page");
    await expect(right.getByText("2 open")).toBeVisible();
    // Compare the source list with the same session in Running.
    await left.getByRole("button", { name: "Sessions", exact: true }).click();
    await actions(active.sessionId).click();
    await expect(items).toHaveText(agentItems);
    await expect(
      page.getByRole("menuitemcheckbox", { name: "Track agent" }),
    ).toBeChecked();
    await page.getByRole("menuitem", { name: "Mark as unread" }).click();
    await left.getByRole("button", { name: "Running", exact: true }).click();
    await actions(active.sessionId).click();
    await page.getByRole("menuitem", { name: "Mark as read" }).click();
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
    ).toHaveAttribute("aria-current", "page");
    // The process mark targets this reply without changing the composer.
    await right
      .getByRole("button", {
        name: new RegExp("Start or stop session " + second),
      })
      .click();
    const processMenu = page.getByRole("menu", { name: "Session process" });
    await processMenu
      .getByRole("menuitem", { name: "Stop (ends the running turn)" })
      .click();
    await expect(right.getByText("1 open")).toBeVisible();
    await expect(right.getByText("Draft a research report")).toBeVisible();
    await expect(canvas.getByTitle("Conversation ID")).toContainText(first);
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
    // A cross-home jump must never open Main's first session before the
    // requested one, even when the sessions stream wins the race.
    const opened: string[] = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith("/api/conversation/") && path.endsWith("/messages"))
        opened.push(path);
    });
    await right.getByRole("button", { name: /Summarize the beta/ }).click();
    await expect(
      canvas.getByText("Beta release notes are ready."),
    ).toBeVisible();
    await expect(
      left.getByRole("button", { name: /Summarize the beta/ }),
    ).toHaveAttribute("aria-current", "page");
    expect(opened).not.toContain(
      "/api/conversation/" + app.sessions.alpha + "/messages",
    );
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
  await expect(row).toHaveAttribute("aria-current", "page");
  await call("cancel", { key: active.key });
  await expect(row).toContainText("Idle");
  await right.locator('[data-session-process="held"]').click();
  await page
    .getByRole("menu", { name: "Session process" })
    .getByRole("menuitem", { name: "Stop", exact: true })
    .click();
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
  const permissionMark = pane.locator('[data-session-process="waiting"]');
  await permissionMark.click();
  await expect(
    page.getByRole("menuitem", { name: "Stop (ends the running turn)" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(permissionMark).toBeFocused();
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
  await expect(target).toHaveAttribute("aria-current", "page");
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

test("Running uses the Codex group, hover card and session actions in both panes", async ({
  page,
  app,
}, testInfo) => {
  const { alpha, beta } = app.sessions;
  const ui = new CodexDeckPage(page);
  await page.route("**/api/codex-homes/activity*", (route) =>
    route.fulfill({
      json: {
        activity: {
          main: {
            open: 2,
            idle: 0,
            running: [alpha],
            waiting: [beta],
            openDetails: [
              { id: alpha, status: "running" },
              { id: beta, status: "waiting" },
            ],
          },
        },
      },
    }),
  );
  await ui.goto(app.baseURL);
  const left = page.locator(".pane-left");
  const right = page.locator(".pane-right");
  const codexRow = left.locator('[data-session-id="' + alpha + '"]');
  const group = (pane: typeof left) =>
    pane.getByRole("button", { name: /Main, 2 sessions/ });
  const actions = (pane: typeof left) =>
    pane.getByRole("button", { name: "Session actions " + alpha });
  const tooltip = page.getByRole("tooltip");
  const menu = page.getByRole("menu", {
    name: /Actions for Review the launch/,
  });
  const item = (name: string) =>
    menu.getByRole("menuitem", { name, exact: true });
  const bounds = (locator: typeof left) =>
    locator.evaluate((el) => {
      const { left, right, height } = el.getBoundingClientRect();
      return { left, right, height };
    });
  await expect(codexRow).toBeVisible();
  const rowHeight = (await bounds(codexRow)).height;
  const headerHeight = (
    await bounds(left.getByRole("button", { name: /^project-alpha, / }))
  ).height;
  await left.getByRole("button", { name: "Running", exact: true }).click();
  await page.getByRole("button", { name: "Expand right pane" }).click();
  await right.locator('[data-right-pane-guide-entry="running"]').click();
  for (const pane of [left, right]) {
    await pane.getByRole("button", { name: /All open/ }).click();
    await expect(group(pane)).toHaveAttribute("aria-expanded", "true");
    expect((await bounds(group(pane))).height).toBe(headerHeight);
    expect(
      (await bounds(pane.locator('[data-session-id="' + alpha + '"]'))).height,
    ).toBe(rowHeight);
    await expect(pane.getByRole("listitem")).toHaveCount(2);
  }
  await group(left).click();
  await expect(group(left)).toHaveAttribute("aria-expanded", "false");
  await expect(
    group(left).getByRole("img", { name: "1 running" }),
  ).toBeVisible();
  await expect(
    group(left).getByRole("img", { name: "1 waiting for you" }),
  ).toBeVisible();
  await expect(left.getByRole("listitem")).toHaveCount(0);
  await expect(right.getByRole("listitem")).toHaveCount(2);
  const search = left.getByPlaceholder("Search...");
  await search.fill("Review the launch");
  await expect(codexRow).toBeVisible();
  await search.press("Escape");
  await expect(group(left)).toHaveAttribute("aria-expanded", "false");
  await group(left).press("Enter");
  await expect(group(left)).toHaveAttribute("aria-expanded", "true");

  for (const pane of [left, right]) {
    const row = pane.locator('[data-session-id="' + alpha + '"]');
    await row.hover();
    await expect(actions(pane)).toHaveCSS("opacity", "1");
    await expect(tooltip).toContainText("Review the launch");
    await expect(tooltip).toContainText("Last activity");
    await expect(tooltip).toContainText("Created");
    await expect(tooltip).toContainText("Running");
    const card = await bounds(tooltip);
    const rect = await bounds(row);
    if (pane === left) expect(card.left).toBeGreaterThan(rect.right);
    else expect(card.right).toBeLessThan(rect.left);
    await pane.locator('[data-session-id="' + beta + '"]').hover();
    await expect(tooltip).toContainText("Summarize the beta");
    await expect(tooltip).toContainText("Waiting for you");
    await actions(pane).click();
    await expect(tooltip).toHaveCount(0);
    for (const label of [
      "Pin",
      "Rename",
      "Copy session ID",
      "Copy project path",
      "Show only this project",
      "Archive",
      "Delete session",
    ])
      await expect(item(label)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(actions(pane)).toBeFocused();
  }
  await codexRow.click({ button: "right" });
  await item("Rename").click();
  const input = left.getByRole("textbox", { name: "Session name" });
  await expect(input).toBeFocused();
  await input.press("Escape");
  await expect(input).toHaveCount(0);
  await actions(left).click();
  await item("Pin").click();
  for (const pane of [left, right])
    await expect(pane.getByRole("img", { name: "Pinned" })).toBeVisible();
  await actions(right).click();
  await item("Show only this project").click();
  await expect(right.getByRole("listitem")).toHaveCount(1);
  await expect(left.getByRole("listitem")).toHaveCount(2);
  await actions(left).click();
  await item("Delete session").click();
  await ui.expectDeleteSessionConfirmVisible();
  await ui.cancelDeleteSession();
  await left.getByRole("button", { name: "Codex", exact: true }).click();
  const sourcePin = codexRow.getByRole("img", { name: "Pinned" });
  await expect(sourcePin).toHaveCount(0);
  await actions(left).click();
  await item("Pin").click();
  await expect(sourcePin).toBeVisible();
  await actions(right).click();
  await item("Unpin").click();
  await expect(right.getByRole("img", { name: "Pinned" })).toHaveCount(0);
  await expect(sourcePin).toBeVisible();
  await actions(left).click();
  await item("Unpin").click();
  await expect(sourcePin).toHaveCount(0);
  await right.getByRole("button", { name: "View options" }).click();
  const options = page.getByRole("dialog", {
    name: "Running sessions view options",
  });
  await options.getByRole("radio", { name: "Project", exact: true }).click();
  await options.getByRole("radio", { name: "Compact" }).click();
  await options.getByRole("button", { name: "Done" }).click();
  const project = right.getByRole("button", { name: /^project-alpha, / });
  // The right pane normally remaps text colors and fonts. Check the visible
  // labels, since the same row component can inherit different styles.
  const labelStyle = (label: typeof left) =>
    label.evaluate((el) => {
      const { fontFamily, fontSize, fontWeight, lineHeight, color } =
        getComputedStyle(el);
      return { fontFamily, fontSize, fontWeight, lineHeight, color };
    });
  const titleOf = (pane: typeof left) =>
    pane.getByText("Review the launch checklist", { exact: true });
  const projectOf = (pane: typeof left) =>
    pane
      .getByRole("button", { name: /^project-alpha, / })
      .getByText("project-alpha", { exact: true });
  await page.mouse.move(0, 0);
  for (const label of [titleOf, projectOf]) {
    await expect
      .poll(() => labelStyle(label(right)))
      .toEqual(await labelStyle(label(left)));
  }
  await project.hover();
  await expect(
    right.getByRole("button", { name: "New session in project-alpha" }),
  ).toBeVisible();
  await right
    .getByRole("button", { name: "Project actions project-alpha" })
    .click();
  await expect(
    page.getByRole("menuitem", { name: "Copy project path" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  const sameRow = right.locator('[data-session-id="' + alpha + '"]');
  await expect(sameRow).toBeVisible();
  expect((await bounds(sameRow)).height).toBe((await bounds(codexRow)).height);
  await sameRow.hover();
  await expect(tooltip).toContainText("Review the launch");
  await page.screenshot({ path: testInfo.outputPath("codex-and-running.png") });

  // At the minimum sidebar width the time and project text give way to
  // the controls. The title and group count must remain usable.
  await right.getByRole("separator", { name: "Resize right pane" }).hover();
  await page.mouse.down();
  await page.mouse.move(page.viewportSize()!.width - 20, 300);
  await page.mouse.up();
  await expect(right).toHaveCSS("width", "120px");
  await project.hover();
  const projectMenu = right.getByRole("button", {
    name: "Project actions project-alpha",
  });
  const count = project.getByText("1", { exact: true });
  expect((await bounds(count)).right).toBeLessThanOrEqual(
    (await bounds(projectMenu)).left,
  );
  await projectMenu.click();
  await expect(
    page.getByRole("menuitem", { name: "New session here" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await sameRow.hover();
  const title = await bounds(
    sameRow.getByText("Review the launch checklist", { exact: true }),
  );
  expect(title.right).toBeGreaterThan(title.left);
  expect(title.right).toBeLessThanOrEqual((await bounds(actions(right))).left);
  await actions(right).click();
  await expect(menu).toBeInViewport({ ratio: 1 });
});

test("a pending Stop blocks duplicate clicks across Running panes and recovers from failure", async ({
  app,
  page,
}) => {
  const id = app.sessions.alpha;
  await page.route("**/api/codex-homes/activity*", (route) =>
    route.fulfill({
      json: {
        activity: { main: { open: 1, idle: 0, running: [id], waiting: [] } },
      },
    }),
  );
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const requests: string[] = [];
  await page.route("**/api/v1/sessions/*/stop*", async (route) => {
    requests.push(route.request().url());
    await pending;
    await route.fulfill({
      status: 503,
      json: { error: "Could not release the test session." },
    });
  });
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  const left = page.locator(".pane-left");
  const right = page.locator(".pane-right");
  await left.getByRole("button", { name: "Running", exact: true }).click();
  await page.getByRole("button", { name: "Expand right pane" }).click();
  await right.locator('[data-right-pane-guide-entry="running"]').click();
  const header = left.getByRole("button", { name: "Main, 1 session" });
  await header.click();
  await left.getByRole("button", { name: "View options" }).click();
  await page.getByRole("button", { name: "Reset view" }).click();
  await page.keyboard.press("Escape");
  await expect(header).toHaveAttribute("aria-expanded", "true");
  const stop = page.getByRole("menuitem", { name: /^Stop/ });
  try {
    await left.locator('[data-session-process="running"]').click();
    await stop.click();
    await expect(left.locator('[data-session-process="busy"]')).toBeVisible();
    const busy = right.locator('[data-session-process="busy"]');
    await expect(busy).toBeVisible();
    await busy.click();
    await expect(stop).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(stop).toHaveCount(0);
    await expect(busy).toBeFocused();
    await expect
      .poll(() => requests)
      .toEqual([
        app.baseURL +
          "/api/v1/sessions/" +
          id +
          "/stop?homeId=main&codexHome=main",
      ]);
  } finally {
    release();
  }
  await expect(
    page.getByText("Could not release the test session."),
  ).toBeVisible();
  for (const pane of [left, right])
    await expect(
      pane.locator('[data-session-process="running"]'),
    ).toBeVisible();
});

test.describe("Running on a short touch screen", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 288 } });

  test("the row, process and actions are independent touch targets and the menu scrolls", async ({
    app,
    page,
  }) => {
    const id = app.sessions.alpha;
    await page.route("**/api/codex-homes/activity*", (route) =>
      route.fulfill({
        json: {
          activity: { main: { open: 1, idle: 0, running: [id], waiting: [] } },
        },
      }),
    );
    await new CodexDeckPage(page).goto(app.baseURL);
    const left = page.locator(".pane-left");
    await left.getByRole("button", { name: "Running", exact: true }).tap();
    const row = left.getByRole("listitem");
    const actions = row.getByRole("button", { name: "Session actions " + id });
    await expect(actions).toHaveCSS("opacity", "1");
    await row.locator('[data-session-process="running"]').tap();
    await expect(
      page.getByRole("menu", { name: "Session process" }),
    ).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Escape");
    await actions.tap();
    const menu = page.getByRole("menu", {
      name: /Actions for Review the launch/,
    });
    await expect(menu).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await page.keyboard.press("End");
    const last = menu.getByRole("menuitem", { name: "Delete session" });
    await expect(last).toBeFocused();
    await expect(last).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Escape");
    await expect(actions).toBeFocused();
    await expect(row).toBeVisible();
  });
});

test("Running resolves plugin actions, toggles and read receipts in the row's Codex home", async ({
  app,
  page,
  request,
}) => {
  // Main has a private plugin. Work is the selected home, and has a row
  // with the very same id. No session has to be opened to use its menu.
  const { alpha, beta } = app.sessions;
  const config = app.baseURL + "/api/codex-deck/config";
  const { revision } = await (await request.get(config)).json();
  const content =
    "[codex_homes.work]\npath = " + JSON.stringify(app.projects.alpha);
  const saved = await request.post(config, { data: { revision, content } });
  expect(saved.ok(), await saved.text()).toBeTruthy();
  await installPluginPackage(
    request,
    app.baseURL,
    pluginPackage(
      {
        id: "main-actions",
        name: "Main actions",
        server: "server.mjs",
        client: "client.mjs",
      },
      {
        "server.mjs": notesServerModule("main-actions"),
        "client.mjs": `export default {
        apply(ctx) {
          ctx.session.toggle({ label: "Follow", icon: "bell" });
          ctx.views.register({
            id: "review", title: "Main review",
            component: {
              mount(el, props) {
                const button = document.createElement("button");
                button.textContent = "Load note";
                button.onclick = async () => {
                  const note = await ctx.server.call("note");
                  el.textContent = [props.context.origin, props.args, note.text].join(" · ");
                };
                el.append(button);
                return () => el.replaceChildren();
              },
            },
          });
          ctx.menus.register("session-row", {
            id: "review", label: "Review unread session",
            when: row => row.state === "unread",
            run: row => ctx.navigate.view("review", row.sessionId),
          });
          ctx.menus.register("session-row", {
            id: "details",
            label: "Inspect in Main",
            when: row => row.origin.homeId === "main" && row.sessionId === "${alpha}" && !row.pinned,
            async run(row) {
              const result = await ctx.server.call("note");
              ctx.notify.toast({ message: result.text + " for " + row.title });
            },
          });
        }
      };`,
      },
    ),
  );
  const activity = {
    main: {
      open: 2,
      idle: 1,
      running: [alpha],
      waiting: [],
      openDetails: [
        {
          id: alpha,
          title: "Main alpha",
          status: "running",
          cwd: app.projects.alpha,
        },
        { id: beta, title: "Main beta", status: "idle" },
      ],
    },
    work: {
      open: 1,
      idle: 0,
      running: [alpha],
      waiting: [],
      openDetails: [
        {
          id: alpha,
          title: "Work alpha",
          status: "running",
          cwd: app.projects.beta,
        },
      ],
    },
  };
  await page.route("**/api/codex-homes/activity*", (route) =>
    route.fulfill({ json: { activity } }),
  );
  await page.route("**/api/codex/read-states?codexHome=main", (route) =>
    route.fulfill({
      json: {
        available: true,
        states: {
          [alpha]: { firstUnread: null, revision: "main-1" },
          [beta]: { firstUnread: { type: "threadStart" }, revision: "main-2" },
        },
      },
    }),
  );
  const writes: { path: string; body: unknown }[] = [];
  await page.route("**/api/codex/threads/" + alpha + "/*", (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (!/\/(read-state|name|archive)$/.test(url.pathname))
      return route.continue();
    writes.push({
      path: url.pathname.split("/").at(-1) + url.search,
      body: req.postDataJSON(),
    });
    return route.fulfill({ json: { ok: true, status: "updated" } });
  });
  await page.route("**/api/diff-guides?codexHome=main", (route) =>
    route.fulfill({ json: [{ sessionId: alpha }] }),
  );
  await page.route("**/api/sessions/" + alpha + "?*", (route) => {
    if (route.request().method() !== "DELETE") return route.continue();
    const params = new URL(route.request().url()).searchParams;
    writes.push({
      path: "delete",
      body: [params.get("codexHome"), params.get("deleteDiffGuide")],
    });
    return route.fulfill({ json: { sessionId: alpha } });
  });
  await page.goto(app.baseURL + "/#work", { waitUntil: "domcontentloaded" });
  const left = page.locator(".pane-left");
  await left.getByRole("button", { name: "Running", exact: true }).click();
  const actions = (home = "main", id = alpha) =>
    left
      .locator('[data-home-id="' + home + '"]')
      .getByRole("button", { name: "Session actions " + id });
  const menu = page.getByRole("menu", { name: /^Actions for / });
  const items = menu.locator('[role^="menuitem"]');
  const choose = (name: string) =>
    menu.getByRole("menuitem", { name, exact: true }).click();
  await actions("work").click();
  await expect(items).toHaveText([
    "Pin",
    "Rename",
    "Copy session ID",
    "Copy project path",
    "Show only this project",
    "Archive",
    "Delete session",
  ]);
  await page.keyboard.press("Escape");
  await left.getByRole("button", { name: /All open/ }).click();
  await actions("main", beta).click();
  await expect(items).toHaveText([
    "Pin",
    "Rename",
    "Mark as read",
    "Follow",
    "Copy session ID",
    "Review unread session",
    "Archive",
    "Delete session",
  ]);
  await choose("Review unread session");
  const review = page.getByRole("dialog", { name: "Main review" });
  await review.getByRole("button", { name: "Load note" }).click();
  await expect(review).toContainText("main · " + beta + " · Saved plugin note");
  await review.getByRole("button", { name: "Close", exact: true }).click();
  await expect(review).toHaveCount(0);
  await actions().click();
  await expect(items).toHaveText([
    "Pin",
    "Rename",
    "Mark as unread",
    "Follow",
    "Copy session ID",
    "Copy project path",
    "Show only this project",
    "Inspect in Main",
    "Archive",
    "Delete session",
  ]);
  await choose("Pin");
  await expect(
    left.locator('[data-home-id="work"]').getByRole("img", { name: "Pinned" }),
  ).toHaveCount(0);
  await actions().click();
  await choose("Inspect in Main");
  await expect(
    page.getByText("Saved plugin note for Main alpha"),
  ).toBeVisible();
  await actions().click();
  const toggle = menu.getByRole("menuitemcheckbox", { name: "Follow" });
  const toggled = page.waitForResponse(
    "**/api/plugins/main-actions/toggle?codexHome=main",
  );
  await toggle.click();
  expect((await toggled).ok()).toBeTruthy();
  await actions().click();
  await expect(toggle).toBeChecked();
  await choose("Mark as unread");
  await actions().click();
  await choose("Rename");
  const input = left.getByRole("textbox", { name: "Session name" });
  await input.fill("Renamed alpha");
  await input.press("Enter");
  await expect(page.getByText("Renamed session.")).toBeVisible();
  await actions().click();
  page.once("dialog", (dialog) => dialog.accept());
  await choose("Archive");
  await expect(page.getByText("Archived session.")).toBeVisible();
  await actions().click();
  await choose("Delete session");
  const dialog = page.getByRole("dialog", {
    name: "Delete this diff guide session?",
  });
  await expect(dialog).toContainText("Main · Main alpha");
  await dialog.getByRole("button", { name: "Delete session only" }).click();
  await expect(dialog).toHaveCount(0);
  expect(writes).toEqual([
    {
      path: "read-state?codexHome=main",
      body: { operation: "unread", expectedRevision: "main-1" },
    },
    { path: "name?codexHome=main", body: { name: "Renamed alpha" } },
    { path: "archive?codexHome=main", body: null },
    { path: "delete", body: ["main", "false"] },
  ]);
  await expect(page).toHaveURL(/#work$/);
  await expect(left.locator('[data-home-id="work"]')).toContainText(
    "Work alpha",
  );
});
