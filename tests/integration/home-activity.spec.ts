import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { APIRequestContext } from "@playwright/test";
import { WebSocketServer } from "ws";
import { test, expect } from "./helpers/codex-deck-fixture";
import { CodexDeckPage } from "./pages/codex-deck-page";
import {
  responseItemMessageLine,
  sessionMetaLine,
  writeSessionFile,
} from "../unit/test-utils";

for (const theme of ["light", "dark"] as const) {
  test(
    "home activity filters across projects and confirms management actions in " +
      theme,
    async ({ page, app }, testInfo) => {
      await page.addInitScript((value) => {
        localStorage.setItem("codex-deck:theme:v1", value);
        localStorage.setItem(
          "codex-deck:session-list-view:v1",
          JSON.stringify({ show: "unread" }),
        );
      }, theme);
      const main = {
        open: 3,
        idle: 1,
        running: [app.sessions.beta],
        waiting: [app.sessions.alpha],
        state: "up",
      };
      const actions: string[] = [];
      await page.route("**/api/codex-homes/activity", (route) =>
        route.fulfill({ json: { activity: { main } } }),
      );
      await page.route("**/api/codex/home/**", (route) => {
        const url = new URL(route.request().url());
        actions.push(url.pathname + url.search);
        if (url.pathname.endsWith("/stop-idle")) {
          main.idle = 0;
          main.open--;
          return route.fulfill({ json: { stopped: 1, skipped: 0, failed: 0 } });
        }
        return route.fulfill({
          status: 409,
          json: { error: "A turn just started." },
        });
      });
      const ui = new CodexDeckPage(page);
      await ui.goto(app.baseURL);
      const picker = page.getByRole("button", {
        name: "Codex home: Main",
        exact: true,
      });
      await expect(picker.locator("svg.lucide-house")).toHaveCount(1);
      const trigger = page.getByRole("button", {
        name: /^Home activity for Main/,
      });
      await expect(trigger.locator('[data-activity="waiting"]')).toBeVisible();
      await ui.selectProject("project-alpha");
      await page.getByPlaceholder("Search...").fill("unrelated search");
      if (theme === "light")
        await page.setViewportSize({ width: 390, height: 844 });
      await trigger.click();
      const dialog = page.getByRole("dialog", {
        name: "Home activity for Main",
      });
      await expect(dialog).toBeInViewport({ ratio: 1 });
      const restart = dialog.getByRole("button", {
        name: "Restart Codex server",
      });
      await expect(restart).toBeDisabled();
      await expect(dialog.getByText("Open sessions")).toContainText("3");
      await page.screenshot({
        path: testInfo.outputPath("activity-" + theme + ".png"),
        clip: { x: 0, y: 0, width: 355, height: 485 },
      });
      await dialog
        .getByRole("button", { name: /Show running sessions/ })
        .click();
      const rows = page.locator("[data-row-main][data-session-id]");
      await expect(rows).toHaveCount(1);
      await expect(rows).toHaveAttribute("data-session-id", app.sessions.beta);
      await expect(page.getByPlaceholder("Search...")).toHaveValue("");
      await trigger.click();
      await dialog
        .getByRole("button", { name: /Show waiting sessions/ })
        .click();
      await expect(rows).toHaveAttribute("data-session-id", app.sessions.alpha);
      await page.getByRole("button", { name: /Restore Unread filter/ }).click();
      await expect(
        page.getByRole("button", { name: /Unread.*Show all sessions/ }),
      ).toBeVisible();
      if (theme === "light")
        await page.setViewportSize({ width: 812, height: 375 });
      await trigger.click();
      const stop = dialog.getByRole("button", { name: /Stop idle sessions/ });
      await stop.click();
      await expect(dialog).toBeInViewport({ ratio: 1 });
      await dialog.getByRole("button", { name: "Cancel" }).click();
      expect(actions).toEqual([]);
      await stop.click();
      await stop.click();
      await expect(dialog.getByRole("status")).toHaveText("1 stopped");
      await expect(stop).toBeDisabled();
      expect(actions).toEqual(["/api/codex/home/stop-idle?codexHome=main"]);
      await page.keyboard.press("Escape");
      await expect(trigger).toBeFocused();
      main.running = [];
      main.waiting = [];
      main.open = 0;
      await trigger.click();
      await expect(restart).toBeEnabled();
      await restart.click();
      await dialog
        .getByRole("button", { name: "Restart", exact: true })
        .click();
      await expect(dialog.getByRole("alert")).toHaveText(
        "A turn just started.",
      );
      expect(actions[1]).toBe("/api/codex/home/restart?codexHome=main");
      await picker.click();
      await expect(dialog).toHaveCount(0);
      await expect(
        page.getByRole("menu", { name: "Codex homes" }),
      ).toBeInViewport({ ratio: 1 });
      await expect(
        page.getByRole("menuitemradio", { name: /Main/ }),
      ).toBeChecked();
    },
  );
}

const mockAgent = join(process.cwd(), "tests/helpers/mock-acp-agent.mjs");

async function addAgent(
  request: APIRequestContext,
  baseURL: string,
  home: string,
  entry = mockAgent,
) {
  const call = async (method: string, params: unknown) => {
    const response = await request.post(
      baseURL + "/api/plugins/services/codex-deck.agents/" + method,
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
          label: "Demo",
          type: "custom",
          command: process.execPath,
          args: [entry],
          env: { MOCK_ACP_HOME: home },
        },
      ],
    },
  });
  return call;
}

async function addWorkHome(
  request: APIRequestContext,
  baseURL: string,
  work: string,
) {
  const config = baseURL + "/api/codex-deck/config";
  const { revision } = await (await request.get(config)).json();
  const content = [
    "[codex_homes.work]",
    "path = " + JSON.stringify(work),
    'label = "Work"',
    "[codex_homes.missing]",
    "path = " + JSON.stringify(join(work, "absent")),
    'label = "Unavailable home"',
  ].join("\n");
  expect(
    (await request.post(config, { data: { revision, content } })).ok(),
  ).toBeTruthy();
}

test("an agent's live state reaches pickers in Main and a secondary Codex home", async ({
  page,
  browser,
  request,
  app,
}, testInfo) => {
  const call = await addAgent(request, app.baseURL, app.rootDir);
  const work = join(app.rootDir, "work");
  await mkdir(work);
  await addWorkHome(request, app.baseURL, work);
  const snapshot = async () =>
    (
      await (
        await request.get(app.baseURL + "/api/codex-homes/activity")
      ).json()
    ).activity;
  await new CodexDeckPage(page).goto(app.baseURL);
  const picker = page.getByRole("button", { name: /^Codex home:/ });
  await picker.click();
  const agent = page.getByRole("menuitemradio", { name: /Demo/ });
  await expect(agent.locator('[data-activity="free"]')).toBeVisible();
  await expect(
    page.getByRole("menuitemradio", { name: /Unavailable home/ }),
  ).toBeDisabled();
  expect((await snapshot()).work).toBeUndefined();
  const second = await browser.newPage();
  try {
    await second.goto(app.baseURL + "/#work", {
      waitUntil: "domcontentloaded",
    });
    await second
      .getByRole("button", { name: "Codex home: Work", exact: true })
      .click();
    const otherAgent = second.getByRole("menuitemradio", { name: /Demo/ });
    await expect(otherAgent).toBeVisible();
    const make = () =>
      call("newSession", { agentId: "demo", cwd: app.projects.alpha });
    const active = await make();
    await expect(agent).toContainText("1 open");
    await call("prompt", { key: active.key, text: "slow" });
    await expect(otherAgent).toContainText("1 running");
    const pending = await make();
    await call("prompt", { key: pending.key, text: "permission" });
    const idle = await make();
    for (const row of [agent, otherAgent]) {
      await expect(row).toContainText("1 waiting · 1 running");
      await expect(row.locator('[data-activity="waiting"]')).toBeVisible();
    }
    await page.screenshot({
      path: testInfo.outputPath("home-picker.png"),
      clip: { x: 0, y: 0, width: 355, height: 555 },
    });
    await agent.click();
    const dot = page.getByRole("button", { name: /^Home activity for Demo/ });
    await dot.click();
    const dialog = page.getByRole("dialog", { name: "Home activity for Demo" });
    await expect(dialog.getByText("Open sessions")).toContainText("3");
    await expect(dialog.getByText("Restart Codex server")).toHaveCount(0);
    await dialog.getByRole("button", { name: /Stop idle sessions/ }).click();
    await dialog.getByRole("button", { name: /Stop idle sessions/ }).click();
    await expect(dialog.getByRole("status")).toHaveText("1 stopped");
    const sessions = await call("watchSessions", {
      agentId: "demo",
      waitMs: 0,
    });
    expect(
      sessions.sessions.some((item: { key: string }) => item.key === idle.key),
    ).toBeFalsy();
    await dialog.getByRole("button", { name: /Show waiting sessions/ }).click();
    await expect(
      page.locator("[data-row-main][data-session-id]"),
    ).toHaveAttribute("data-session-id", pending.sessionId);
    await call("cancel", { key: pending.key });
    await expect(otherAgent.locator('[data-activity="running"]')).toBeVisible();
    const visibility = (hidden: boolean) =>
      second.evaluate((hidden) => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          value: hidden ? "hidden" : "visible",
        });
        Object.defineProperty(document, "hidden", {
          configurable: true,
          value: hidden,
        });
        document.dispatchEvent(new Event("visibilitychange"));
      }, hidden);
    await visibility(true);
    await call("cancel", { key: active.key });
    await expect(dot.locator('[data-activity="idle"]')).toBeVisible();
    await expect(otherAgent).toContainText("1 running");
    await visibility(false);
    await expect(otherAgent).toContainText("2 open");
  } finally {
    await second.close();
  }
});

test("a stopped agent can be started from its activity panel after a failed launch", async ({
  page,
  request,
  app,
}) => {
  const entry = join(app.rootDir, "agent.mjs");
  await writeFile(entry, "process.exit(1)");
  await addAgent(request, app.baseURL, app.rootDir, entry);
  await page.goto(app.baseURL + "/#agent:demo", {
    waitUntil: "domcontentloaded",
  });
  const trigger = page.getByRole("button", { name: /^Home activity for Demo/ });
  await expect(trigger.locator('[data-activity="error"]')).toBeVisible();
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Home activity for Demo" });
  const start = dialog.getByRole("button", { name: "Start agent" });
  await expect(start).toBeEnabled();
  await writeFile(
    entry,
    "import " + JSON.stringify(pathToFileURL(mockAgent).href),
  );
  await start.click();
  await expect(dialog.getByRole("status")).toHaveText("Agent started.");
  await expect(start).toHaveCount(0);
  await expect(trigger.locator('[data-activity="free"]')).toBeVisible();
});

test("a secondary Codex home reports activity and reconnects only its own client", async ({
  page,
  request,
  app,
}) => {
  test.skip(
    process.platform === "win32",
    "Codex uses a Unix socket for the shared daemon",
  );
  // Keep the daemon socket path short enough for macOS.
  const work = await mkdtemp("/tmp/deck-home-");
  const server = createServer();
  const sockets = new WebSocketServer({ server });
  let connections = 0;
  const methods: string[] = [];
  const id = app.sessions.beta;
  let status = "idle";
  try {
    const directory = join(work, "app-server-control");
    await mkdir(directory);
    // Same id as Main, but a different rollout and project in Work.
    const createdAt = Date.now() - 65_000;
    const lastUserMessageAt = createdAt + 5_000;
    await writeSessionFile(join(work, "sessions"), id + ".jsonl", [
      sessionMetaLine(id, app.projects.alpha, createdAt),
      responseItemMessageLine(
        "user",
        "Check the work build",
        new Date(lastUserMessageAt).toISOString(),
      ),
      responseItemMessageLine("assistant", "The work build is underway."),
    ]);
    sockets.on("connection", (socket) => {
      connections++;
      socket.on("message", (data) => {
        const message = JSON.parse(data.toString());
        if (message.id === undefined) return;
        methods.push(message.method);
        let result: unknown = {};
        if (message.method === "config/read") result = { config: {} };
        if (
          message.method === "thread/resume" ||
          message.method === "thread/read"
        )
          result = { thread: { id, status: { type: status }, turns: [] } };
        if (message.method === "thread/unsubscribe")
          result = { status: "unsubscribed" };
        socket.send(JSON.stringify({ id: message.id, result }));
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(join(directory, "app-server-control.sock"), resolve),
    );
    await addWorkHome(request, app.baseURL, work);
    await new CodexDeckPage(page).goto(app.baseURL);
    await page.getByRole("button", { name: "Codex home: Main" }).click();
    const item = page.getByRole("menuitemradio", { name: /Work/ });
    await expect(item.locator('[data-activity="free"]')).toBeVisible();
    const activity = async (query = "") =>
      (
        await (
          await request.get(app.baseURL + "/api/codex-homes/activity" + query)
        ).json()
      ).activity;
    expect((await activity("?details=open")).work).toBeUndefined();
    expect(connections).toBe(0);
    const start = await request.post(
      app.baseURL +
        "/api/plugins/services/codex-deck.session-process/start?codexHome=work",
      { data: { params: { sessionId: id } } },
    );
    expect(start.ok(), await start.text()).toBeTruthy();
    await expect(item.locator('[data-activity="idle"]')).toBeVisible();
    const workSession = {
      id,
      title: "Check the work build",
      cwd: app.projects.alpha,
    };
    await expect
      .poll(async () => (await activity("?details=open")).work.openDetails)
      .toEqual([
        { ...workSession, createdAt, lastUserMessageAt, status: "idle" },
      ]);
    expect((await activity("?details=running")).work).toEqual(
      (await activity()).work,
    );
    expect((await activity()).work).not.toHaveProperty("openDetails");
    const notify = (type: string) => {
      status = type;
      for (const socket of sockets.clients)
        socket.send(
          JSON.stringify({
            method: "thread/status/changed",
            params: { threadId: id, status: { type } },
          }),
        );
    };
    notify("active");
    await expect(item).toContainText("1 running");
    const restart = app.baseURL + "/api/codex/home/restart?codexHome=work";
    expect((await request.post(restart, { data: {} })).status()).toBe(409);
    const picker = (await activity()).work;
    expect(picker).not.toHaveProperty("runningDetails");
    expect(picker).not.toHaveProperty("openDetails");
    expect((await activity("?details=running")).work).toEqual({
      ...picker,
      runningDetails: [workSession],
    });
    expect((await activity("?details=open")).work).toEqual({
      ...picker,
      openDetails: [
        { ...workSession, createdAt, lastUserMessageAt, status: "running" },
      ],
    });
    notify("idle");
    await expect(item).toContainText("1 open");
    notify("active");
    await expect(item).toContainText("1 running");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Running", exact: true }).click();
    await page.getByRole("button", { name: "Expand right pane" }).click();
    await page.locator('[data-right-pane-guide-entry="running"]').click();
    const inWork = page.getByRole("button", { name: /Check the work build/ });
    await expect(inWork).toHaveCount(2);
    const left = page.locator(".pane-left");
    await left.getByRole("button", { name: /All open/ }).click();
    await left.getByPlaceholder("Search...").fill("work build");
    // This is Work's session even while Main is selected and has the same ID.
    const foreign = left.locator('[data-home-id="work"]');
    await foreign
      .getByRole("button", { name: "Session actions " + id })
      .click();
    const rowMenu = page.getByRole("menu", {
      name: /Actions for Check the work build/,
    });
    await expect(
      rowMenu.getByRole("menuitem", { name: "Copy session ID" }),
    ).toBeVisible();
    for (const name of ["Rename", "Archive", "Delete session"])
      await expect(rowMenu.getByRole("menuitem", { name })).toBeVisible();
    await rowMenu.getByRole("menuitem", { name: "Pin", exact: true }).click();
    await expect(foreign.getByRole("img", { name: "Pinned" })).toBeVisible();
    await expect(
      page.locator(".pane-right").getByRole("img", { name: "Pinned" }),
    ).toBeVisible();
    await foreign
      .getByRole("button", { name: "Session actions " + id })
      .click();
    await rowMenu.getByRole("menuitem", { name: "Rename" }).click();
    const input = left.getByRole("textbox", { name: "Session name" });
    await input.fill("Check the work build again");
    await input.press("Enter");
    await expect(
      page.getByText("Check the work build again", { exact: true }),
    ).toHaveCount(2);
    expect(methods).toContain("thread/name/set");
    const processMenu = page.getByRole("menu", { name: "Session process" });
    await foreign.locator('[data-session-process="running"]').click();
    await expect(
      processMenu.getByRole("menuitem", {
        name: "Stop (ends the running turn)",
      }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    notify("idle");
    await foreign.locator('[data-session-process="held"]').click();
    await processMenu
      .getByRole("menuitem", { name: "Stop", exact: true })
      .click();
    await expect(inWork).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Codex home: Main" }),
    ).toBeVisible();
    expect(
      methods.filter((method) => method === "thread/unsubscribe"),
    ).toHaveLength(1);
    const reopen = await request.post(
      app.baseURL +
        "/api/plugins/services/codex-deck.session-process/start?codexHome=work",
      { data: { params: { sessionId: id } } },
    );
    expect(reopen.ok(), await reopen.text()).toBeTruthy();
    await expect(
      foreign.locator('[data-session-process="held"]'),
    ).toBeVisible();
    notify("active");
    await expect(inWork).toHaveCount(2);
    await inWork.first().click();
    await expect(page).toHaveURL(/#work$/);
    await expect(page.locator(".pane-main")).toContainText(
      "The work build is underway.",
    );
    await expect(
      page
        .locator(".pane-right")
        .getByRole("tab", { name: "Running sessions" }),
    ).toBeVisible();
    notify("idle");
    await expect(
      page.locator(".pane-right").getByText("No running sessions"),
    ).toBeVisible();
    await expect(left.getByPlaceholder("Search...")).toHaveValue("work build");
    await expect(inWork).toHaveCount(1);
    await expect(inWork).toContainText("Idle");
    await expect(inWork).toHaveAttribute("aria-current", "page");
    await left.getByRole("button", { name: "Clear search" }).click();
    const trigger = page.getByRole("button", {
      name: /^Home activity for Work/,
    });
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "Home activity for Work" });
    const stop = dialog.getByRole("button", { name: /Stop idle sessions/ });
    await stop.click();
    await stop.click();
    await expect(dialog.getByRole("status")).toHaveText("1 stopped");
    await expect(left.getByText("No open sessions")).toBeVisible();
    await expect(trigger.locator('[data-activity="free"]')).toBeVisible();
    expect(
      methods.filter((method) => method === "thread/unsubscribe"),
    ).toHaveLength(2);
    await dialog
      .getByRole("button", { name: "Reconnect to Codex server" })
      .click();
    await dialog
      .getByRole("button", { name: "Reconnect", exact: true })
      .click();
    await expect(dialog.getByRole("status")).toHaveText("Codex is ready.");
    expect(connections).toBe(2);
    expect(methods).not.toContain("turn/interrupt");
  } finally {
    for (const socket of sockets.clients) socket.terminate();
    await new Promise<void>((resolve) => sockets.close(() => resolve()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(work, { recursive: true, force: true });
  }
});
