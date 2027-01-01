import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { appendFile, cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { test, expect } from "./helpers/codex-deck-fixture";
import {
  addMockAgentHome,
  configureMockAgentDefaults,
} from "./helpers/mock-agent";
import { installPluginPackage, pluginPackage } from "./helpers/plugin-packages";
import { CodexDeckPage } from "./pages/codex-deck-page";
import {
  eventMsgLine,
  responseItemMessageLine,
  responseItemRawLine,
} from "../unit/test-utils";

const assistantMessages =
  '.deck-ai-log [data-message-kind="assistant"] [data-search-message]';

type Message = { role: string; content: string };

async function provider(
  request: APIRequestContext,
  base: string,
  reply: (messages: Message[]) => string | Promise<string>,
) {
  const received: Message[][] = [];
  const settings: { model: string; effort?: string }[] = [];
  const server = createServer(async (req, res) => {
    if (req.method === "GET") {
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end('{"data":[{"id":"fixture"}]}');
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    const { messages, model, reasoning_effort } = JSON.parse(body);
    settings.push({ model, effort: reasoning_effort });
    received.push(messages);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        choices: [
          {
            finish_reason: "stop",
            message: { content: await reply(messages) },
          },
        ],
      }),
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("No provider port.");
  const response = await request.post(base + "/api/codex-homes/providers", {
    data: {
      label: "Local test",
      url: "http://127.0.0.1:" + address.port + "/v1",
      model: "fixture",
      proxyMode: "off",
    },
  });
  expect(response.ok()).toBeTruthy();
  const { id } = await response.json();
  return { id: id as string, received, settings, close: () => server.close() };
}

async function pasteScreenshot(page: Page, input: Locator) {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.bringToFront();
  await input.focus();
  await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 36;
    canvas.height = 24;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#0078bf";
    ctx.fillRect(0, 0, 36, 24);
    const blob = await new Promise<Blob>((resolve) =>
      canvas.toBlob((data) => resolve(data!)),
    );
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
  });
  await input.press("ControlOrMeta+v");
  await expect(page.getByAltText("Attached image 1")).toBeVisible();
}

async function openFiles(page: Page, base: string) {
  const ui = new CodexDeckPage(page);
  await ui.goto(base);
  await ui.selectSession("Review the launch checklist");
  await page.getByRole("button", { name: "Expand right pane" }).click();
  const pane = page.locator(".pane-right");
  await pane.locator('[data-right-pane-guide-entry="files"]').click();
  await expect(
    pane.getByRole("treeitem", { name: "src", exact: true }),
  ).toBeVisible();
  return pane.getByRole("button", { name: "Ask AI about Files", exact: true });
}

async function dragBy(page: Page, grip: Locator, dx: number, dy: number) {
  const bounds = (await grip.boundingBox())!;
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + bounds.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 5 });
  await page.mouse.up();
}

test("the same icon toggles its assistant and dragging its frame keeps the composer reachable", async ({
  page,
  app,
}) => {
  const icon = await openFiles(page, app.baseURL);
  const panel = page.getByRole("dialog", { name: "Files assistant" });
  await icon.click();
  await expect(icon).toHaveAttribute("aria-expanded", "true");
  await expect(panel).toBeVisible();
  await icon.click();
  await expect(panel).toHaveCount(0);
  await expect(icon).toHaveAttribute("aria-expanded", "false");
  await icon.click();
  const input = panel.getByLabel("Message assistant");
  await expect(input).toBeFocused();
  const start = (await panel.boundingBox())!;
  const southeast = panel.getByRole("button", { name: "Resize assistant" });
  await dragBy(page, southeast, 62, 90);
  await expect(panel).toHaveCSS("width", start.width + 62 + "px");
  await expect(panel).toHaveCSS("height", start.height + 90 + "px");
  await dragBy(page, panel.locator('[data-ai-resize="nw"]'), 90, 60);
  const smaller = (await panel.boundingBox())!;
  expect(smaller.x + smaller.width).toBeCloseTo(start.x + start.width + 62);
  expect(smaller.y + smaller.height).toBeCloseTo(start.y + start.height + 90);
  expect(smaller.width).toBeCloseTo(start.width - 28);
  expect(smaller.height).toBeCloseTo(start.height + 30);
  await dragBy(page, panel.locator('[data-ai-resize="w"]'), -70, 0);
  await expect(panel).toHaveCSS("width", smaller.width + 70 + "px");
  await southeast.dblclick();
  await expect(panel).toHaveCSS("width", start.width + "px");
  await southeast.press("ArrowLeft");
  await expect(panel).toHaveCSS("width", start.width - 16 + "px");
  await southeast.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(icon).toBeFocused();
  await icon.click();
  await expect(panel).toHaveCSS("width", start.width - 16 + "px");
  await input.fill("unsubmitted text");
  const originalInput = (await input.boundingBox())!;
  await dragBy(
    page,
    panel.getByTitle("Drag to resize", { exact: true }),
    0,
    -40,
  );
  await expect(input).toHaveCSS("height", originalInput.height + 40 + "px");
  await page.setViewportSize({ width: 600, height: 440 });
  await expect(panel).toBeInViewport({ ratio: 1 });
  await expect(input).toBeInViewport({ ratio: 1 });
  await expect(input).toHaveValue("unsubmitted text");
  await input.press("Escape");
  await expect(panel).toHaveCount(0);
});

test("the title bar remembers a provider without sending and chat uses the native controls and progress", async ({
  page,
  request,
  app,
  browser,
}) => {
  let finish!: (answer: string) => void;
  const response = new Promise<string>((resolve) => {
    finish = resolve;
  });
  const chat = await provider(request, app.baseURL, () => response);
  const other = await browser.newPage();
  try {
    const icon = await openFiles(page, app.baseURL);
    const panel = page.getByRole("dialog", { name: "Files assistant" });
    const destination = panel.locator("header").getByLabel("AI destination");
    await icon.click();
    await destination.selectOption(chat.id);
    await destination.selectOption("main");
    await destination.selectOption(chat.id);
    await icon.click();
    await icon.click();
    await expect(destination).toHaveValue(chat.id);
    await icon.click();
    await (await openFiles(other, app.baseURL)).click();
    const restored = other.getByRole("dialog", { name: "Files assistant" });
    await expect(
      restored.locator("header").getByLabel("AI destination"),
    ).toHaveValue(chat.id);
    await expect(restored.getByText(/Your first message/)).toBeVisible();
    expect(chat.received).toHaveLength(0);
    const controls = restored.locator(".composer-toolbar");
    await controls.getByRole("button", { name: "Default (fixture)" }).click();
    const model = controls.getByRole("textbox", { name: "Model" });
    await model.fill("custom-model");
    await model.press("Enter");
    await controls.getByRole("button", { name: "Reasoning effort" }).click();
    await controls.getByRole("option", { name: "high", exact: true }).click();
    // There is no session receipt yet. The pending message must not
    // briefly show the Codex progress line in a provider conversation.
    let release!: () => void;
    const pendingSend = new Promise<void>((resolve) => {
      release = resolve;
    });
    await other.route(
      "**/api/plugins/services/ai/send*",
      async (route) => {
        await pendingSend;
        await route.continue();
      },
      { times: 1 },
    );
    const input = restored.getByLabel("Message assistant");
    await input.fill("Check my settings");
    await input.press("Enter");
    try {
      await expect(restored.locator(".deck-ai-log")).toContainText(
        "Check my settings",
      );
      await expect(restored).not.toContainText("Working");
    } finally {
      release();
    }
    await expect(
      restored.getByText("Waiting for reply...", { exact: true }),
    ).toBeVisible();
    await expect(restored).not.toContainText("Working");
    finish("Settings checked");
    await expect(restored.locator(assistantMessages)).toHaveText(
      "Settings checked",
    );
    expect(chat.settings).toEqual([{ model: "custom-model", effort: "high" }]);
  } finally {
    finish("Done");
    await other.close();
    chat.close();
  }
});

test("session and composer plugins follow the assistant destination and see the same session when opened in chat", async ({
  page,
  app,
  request,
}) => {
  const chat = await provider(request, app.baseURL, () => "Ready.");
  try {
    await installPluginPackage(
      request,
      app.baseURL,
      pluginPackage(
        {
          id: "example.composer-target",
          name: "Composer target",
          client: "client.mjs",
        },
        {
          "client.mjs": `export default { apply(ctx) {
            for (const slot of ["session.toolbar", "session.footer", "composer.dock", "composer.toolbar.left"]) {
              ctx.slots.register(slot, {
                id: "target",
                component: { mount(el, props) {
                  const marker = document.createElement("span");
                  marker.dataset.targetSlot = slot;
                  el.append(marker);
                  function update({ context, sessionId }) {
                    marker.dataset.origin = context.origin;
                    marker.dataset.folder = context.cwd || "";
                    marker.dataset.thread = context.threadId || "";
                    marker.dataset.session = sessionId || "";
                  }
                  update(props);
                  return { update, dispose() { marker.remove(); } };
                } },
              });
            }
          } }`,
        },
      ),
    );
    const icon = await openFiles(page, app.baseURL);
    const main = page.locator(".pane-main [data-target-slot='composer.dock']");
    await expect(main).toHaveAttribute("data-thread", app.sessions.alpha);
    await icon.click();
    const panel = page.getByRole("dialog", { name: "Files assistant" });
    const dock = panel.locator("[data-target-slot='composer.dock']");
    const sessionSlots = ["session.toolbar", "session.footer"];
    for (const slot of sessionSlots) {
      const marker = `[data-target-slot="${slot}"]`;
      await expect(page.locator(".pane-main " + marker)).toHaveAttribute(
        "data-thread",
        app.sessions.alpha,
      );
      await expect(panel.locator(marker)).toHaveAttribute("data-thread", "");
      await expect(panel.locator(marker)).toHaveAttribute(
        "data-folder",
        app.projects.alpha,
      );
    }
    await expect(dock).toHaveAttribute("data-thread", "");
    await expect(dock).toHaveAttribute("data-folder", app.projects.alpha);
    await panel.getByLabel("AI destination").selectOption(chat.id);
    await expect(dock).toHaveAttribute("data-origin", chat.id);
    await expect(dock).toHaveAttribute("data-folder", "");
    await expect(
      panel.getByRole("region", { name: "New session setup" }),
    ).toHaveCount(0);
    const input = panel.getByLabel("Message assistant");
    await input.fill("Check the destination");
    await input.press("Enter");
    await expect(panel.locator(assistantMessages)).toHaveText("Ready.");
    const id = await dock.getAttribute("data-thread");
    expect(id).toMatch(/^llm:.+\/.+$/);
    for (const slot of ["composer.dock", "composer.toolbar.left"]) {
      const marker = panel.locator(`[data-target-slot="${slot}"]`);
      await expect(marker).toHaveAttribute("data-session", id!);
      await expect(marker).toHaveAttribute("data-thread", id!);
    }
    for (const slot of sessionSlots) {
      const marker = panel.locator(`[data-target-slot="${slot}"]`);
      await expect(marker).toHaveAttribute("data-origin", chat.id);
      await expect(marker).toHaveAttribute("data-thread", id!);
    }
    await expect(main).toHaveAttribute("data-thread", app.sessions.alpha);
    await panel.getByRole("button", { name: "Open session" }).click();
    await expect(main).toHaveAttribute("data-session", id!);
    await expect(main).toHaveAttribute("data-thread", id!);
    await expect(main).toHaveAttribute("data-origin", chat.id);
    for (const slot of sessionSlots) {
      const marker = page.locator(`.pane-main [data-target-slot="${slot}"]`);
      await expect(marker).toHaveAttribute("data-thread", id!);
      await expect(marker).toHaveAttribute("data-origin", chat.id);
    }
  } finally {
    chat.close();
  }
});

test("chat accepts an image-only paste and keeps the image when opened in the full conversation", async ({
  page,
  app,
  request,
}, testInfo) => {
  const chat = await provider(request, app.baseURL, () => "I see an image.");
  try {
    await (await openFiles(page, app.baseURL)).click();
    const panel = page.getByRole("dialog", { name: "Files assistant" });
    await panel.getByLabel("AI destination").selectOption(chat.id);
    await expect(
      panel.getByRole("button", { name: "Attach image" }),
    ).toBeEnabled();
    const input = panel.getByLabel("Message assistant");
    await pasteScreenshot(page, input);
    await expect(input).toHaveValue("");
    await panel
      .locator(".composer-card")
      .screenshot({ path: testInfo.outputPath("chat-paste.png") });
    await input.press("Enter");
    await expect(panel.locator(assistantMessages)).toHaveText(
      "I see an image.",
    );
    const first = chat.received[0][1];
    expect(first.content).toEqual([
      {
        type: "image_url",
        image_url: { url: expect.stringMatching(/^data:image\/png;base64,/) },
      },
    ]);
    await expect(panel.getByAltText("User image")).toBeVisible();
    await panel.getByRole("button", { name: "Open session" }).click();
    const main = page.locator("main");
    await expect(main.getByAltText("User image")).toBeVisible();
    const native = main.getByRole("textbox", { name: "Message", exact: true });
    await native.fill("Another");
    await pasteScreenshot(page, native);
    await native.press("Enter");
    await expect(main.getByAltText("User image")).toHaveCount(2);
    await expect.poll(() => chat.received.length).toBe(2);
    expect(chat.received[1][1]).toEqual(first);
    expect(chat.received[1].at(-1)?.content).toEqual([
      { type: "text", text: "Another" },
      {
        type: "image_url",
        image_url: { url: expect.stringMatching(/^data:image\/png;base64,/) },
      },
    ]);
  } finally {
    chat.close();
  }
});

test("Files assistant reviews a proposed file, remembers the binding and opens the exact chat", async ({
  page,
  request,
  app,
}, testInfo) => {
  const chat = await provider(request, app.baseURL, (messages) =>
    messages.length === 2
      ? 'Please review this file.\n```deck-action\n{"action":"create-file","args":{"path":"made.txt","content":"Hello, 世界!"}}\n```'
      : "Second **reply**.",
  );
  try {
    const icon = await openFiles(page, app.baseURL);
    const panel = page.getByRole("dialog", { name: "Files assistant" });
    const input = panel.getByRole("textbox", { name: "Message assistant" });
    const select = panel.getByLabel("AI destination");
    await page.mouse.move(500, 450);
    await expect(icon).toHaveCSS("opacity", "0");
    await page.locator(".pane-right").hover();
    await expect(icon).toHaveCSS("opacity", "1");
    await icon.click();
    await expect(select).toHaveValue("main");
    await select.selectOption(chat.id);
    await expect(panel.getByText(/Your first message/)).toBeVisible();
    expect(chat.received).toHaveLength(0);
    await input.fill("Create made.txt here.");
    await input.press("Enter");
    const apply = panel.getByRole("button", {
      name: "Create file",
      exact: true,
    });
    await expect(apply).toBeVisible();
    await expect(
      readFile(join(app.projects.alpha, "made.txt")),
    ).rejects.toThrow();
    expect(chat.received).toHaveLength(1);
    expect(chat.received[0].map((item) => item.role)).toEqual([
      "system",
      "user",
    ]);
    expect(chat.received[0][0].content).toContain(app.projects.alpha);
    expect(chat.received[0][1].content).toBe("Create made.txt here.");
    await expect(panel.getByRole("figure")).toContainText("Hello, 世界!");
    await page.screenshot({ path: testInfo.outputPath("assistant-file.png") });
    await panel
      .getByRole("button", { name: "Search this conversation" })
      .click();
    const search = panel.getByRole("searchbox", {
      name: "Search conversation",
    });
    await expect(search).toBeFocused();
    await search.fill("Create made.txt here");
    await expect(panel.getByText("1/1", { exact: true })).toBeVisible();
    await search.press("Escape");
    await expect(search).toBeHidden();
    await panel
      .getByRole("button", { name: "More conversation actions" })
      .click();
    const menu = page.getByRole("menu", { name: "Conversation actions" });
    await expect(menu.getByText("Copy session ID")).toBeVisible();
    await menu.getByText("Text mode").click();
    await expect(menu).toBeHidden();
    await apply.click();
    await expect(panel.getByText("Created made.txt")).toBeVisible();
    expect(await readFile(join(app.projects.alpha, "made.txt"), "utf8")).toBe(
      "Hello, 世界!",
    );
    await panel.getByRole("button", { name: "Close assistant" }).click();
    await icon.click();
    await expect(select).toHaveValue(chat.id);
    await expect(panel.getByText("Create made.txt here.")).toBeVisible();
    await expect(panel.getByText("Created made.txt")).toBeVisible();
    await expect(apply).toHaveCount(0);
    const canvas = panel.getByRole("region", { name: "Message canvas" });
    await expect(canvas.locator("[data-conversation-message]")).toHaveCount(2);
    await expect(panel.locator(".composer-card textarea")).toBeVisible();
    await canvas.getByText("Please review this file.").dblclick();
    await expect(input).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(input).toBeVisible();
    await input.press("ArrowUp");
    await expect(input).toHaveValue("Create made.txt here.");
    await input.press("ArrowDown");
    await expect(input).toHaveValue("");
    await input.fill("Hello again");
    await input.press("Enter");
    await expect(panel.locator(assistantMessages).last()).toHaveText(
      "Second reply.",
    );
    await expect(panel.locator(".deck-ai-log")).not.toContainText(
      "deck-action",
    );
    expect(chat.received[1].map((item) => item.role)).toEqual([
      "system",
      "user",
      "assistant",
      "user",
    ]);
    await select.selectOption("main");
    await expect(panel.getByText(/Your first message/)).toBeVisible();
    await expect(
      panel.getByRole("button", { name: "Open session" }),
    ).toHaveCount(0);
    await select.selectOption(chat.id);
    await expect(panel.getByText("Hello again")).toBeVisible();
    const base =
      app.baseURL +
      "/api/codex-homes/providers/" +
      chat.id.slice(4) +
      "/conversations";
    const [original] = await (await request.get(base)).json();
    await panel.getByRole("button", { name: "Unbind session" }).click();
    await panel.getByRole("button", { name: "Unbind", exact: true }).click();
    await expect(panel.getByText(/Your first message/)).toBeVisible();
    await input.fill("Another session");
    await input.press("Enter");
    await expect(panel.getByText("Please review this file.")).toBeVisible();
    const list = await (await request.get(base)).json();
    expect(list).toHaveLength(2);
    expect(list[1].id).toEqual(original.id);
    expect(chat.received[2][0].role).toBe("system");
    // A newer conversation must not win over the requested one.
    await request.post(base + "/44444444-4444-4444-8444-444444444444", {
      data: {
        requestId: "other",
        message: "Newer conversation",
        expectedTurns: 0,
      },
    });
    await panel.getByRole("button", { name: "Open session" }).click();
    await expect(panel).toHaveCount(0);
    await expect(page.getByTitle("Conversation ID")).toHaveText(list[0].id);
  } finally {
    chat.close();
  }
});

test("the home picker assistant defaults to the selected chat provider and follows it across conversations", async ({
  page,
  request,
  app,
}) => {
  const chat = await provider(request, app.baseURL, () => "Provider answer");
  try {
    const original = "55555555-5555-4555-8555-555555555555";
    const base =
      app.baseURL +
      "/api/codex-homes/providers/" +
      chat.id.slice(4) +
      "/conversations";
    const seeded = await request.post(base + "/" + original, {
      data: {
        requestId: "source",
        message: "Original private question",
        expectedTurns: 0,
      },
    });
    expect(seeded.ok()).toBeTruthy();
    await new CodexDeckPage(page).goto(app.baseURL);
    const selector = page.getByRole("button", { name: /^Codex home:/ });
    await selector.click();
    await page.getByRole("menuitemradio", { name: /Local test/ }).click();
    await expect(page.getByTitle("Conversation ID")).toHaveText(original);
    const help = page.getByRole("button", {
      name: "Ask AI about Local test",
      exact: true,
    });
    const panel = page.getByRole("dialog", { name: "Local test assistant" });
    await selector.hover();
    await expect(help).toHaveCSS("opacity", "1");
    await help.click();
    await expect(panel.getByLabel("AI destination")).toHaveValue(chat.id);
    await panel
      .getByRole("textbox", { name: "Message assistant" })
      .fill("How do I select a model?");
    await panel.getByRole("button", { name: "Send", exact: true }).click();
    await expect(panel.locator(assistantMessages)).toHaveText(
      "Provider answer",
    );
    expect(chat.received.at(-1)?.[0].content).toContain("this chat provider");
    expect(chat.received.at(-1)?.[0].content).toContain(
      `Chat provider "Local test" (${chat.id})`,
    );
    expect(chat.received.at(-1)?.[0].content).toContain(original);
    expect(JSON.stringify(chat.received.at(-1))).not.toContain(
      "Original private question",
    );
    const sessions = await (await request.get(base)).json();
    expect(sessions).toHaveLength(2);
    await panel.getByRole("button", { name: "Open session" }).click();
    await expect(page.getByTitle("Conversation ID")).toHaveText(sessions[0].id);
    await selector.hover();
    await help.click();
    await expect(panel.getByText("How do I select a model?")).toBeVisible();
    expect(chat.received).toHaveLength(2);
  } finally {
    chat.close();
  }
});

test("two pages follow a shared global binding and prepend a context-change note when switching sessions", async ({
  app,
  browser,
  page,
  request,
}) => {
  // A separate browser without access to the first browser's cookies, local
  // storage or even an up-to-date catalog at the time of opening.
  const other = await browser.newPage();
  const secondIcon = await openFiles(other, app.baseURL);
  const chat = await provider(
    request,
    app.baseURL,
    (messages) => "Answering " + messages.at(-1)?.content,
  );
  try {
    const icon = await openFiles(page, app.baseURL);
    await icon.click();
    await page.getByLabel("AI destination").selectOption(chat.id);
    await expect(page.getByText(/Your first message starts/)).toBeVisible();
    await page.getByLabel("Message assistant").fill("from page one");
    await page.getByLabel("Message assistant").press("Enter");
    await expect(page.locator(assistantMessages)).toHaveText(
      "Answering from page one",
    );
    const preference = other.waitForResponse((response) =>
      response.url().includes("/api/plugins/services/ai/destination"),
    );
    await other.route(
      "**/api/codex-homes",
      async (route) => {
        await preference;
        await route.continue();
      },
      { times: 1 },
    );
    await secondIcon.click();
    await expect(other.getByLabel("AI destination")).toHaveValue(chat.id);
    await expect(other.locator(assistantMessages)).toHaveText(
      "Answering from page one",
    );
    await other.getByLabel("Message assistant").fill("from page two");
    await other.getByLabel("Message assistant").press("Enter");
    await expect(page.locator(assistantMessages).last()).toHaveText(
      "Answering from page two",
    );
    expect(chat.received).toHaveLength(2);
    expect(chat.received[1].at(-1)?.content).toBe("from page two");
    await other.getByRole("button", { name: "Close assistant" }).click();
    const ui = new CodexDeckPage(other);
    await ui.selectSession("Summarize the beta release notes");
    await other.locator(".pane-right").hover();
    await other
      .getByRole("button", { name: "Ask AI about Files", exact: true })
      .click();
    // Global Files assistant keeps the same conversation across sessions.
    await expect(other.getByLabel("AI destination")).toHaveValue(chat.id);
    await expect(other.locator(assistantMessages)).toHaveCount(2);
    // Drafts still stay separate per destination while the window is open.
    await other.getByLabel("Message assistant").fill("draft for chat");
    await other.getByLabel("AI destination").selectOption("main");
    await expect(other.getByLabel("Message assistant")).toHaveValue("");
    await other.getByLabel("AI destination").selectOption(chat.id);
    await expect(other.getByLabel("Message assistant")).toHaveValue(
      "draft for chat",
    );
    // Sending after switching sessions prepends a "> Context changed: ..." blockquote note.
    await other.getByLabel("Message assistant").fill("from beta session");
    await other.getByLabel("Message assistant").press("Enter");
    await expect(other.locator(assistantMessages)).toHaveCount(3);
    const switchedMessage = chat.received[2].at(-1)?.content;
    expect(switchedMessage).toMatch(
      /^> Context changed: session switched from /,
    );
    expect(switchedMessage).toContain("\n\nfrom beta session");
    await page.getByRole("button", { name: "Unbind session" }).click();
    await page.getByRole("button", { name: "Unbind", exact: true }).click();
    await expect(other.getByText(/Your first message starts/)).toBeVisible();
  } finally {
    await other.close();
    chat.close();
  }
});

test("the conversation assistant shares recent messages only on request", async ({
  page,
  app,
  request,
}) => {
  const chat = await provider(request, app.baseURL, () => "Provider response");
  try {
    const conversationId = "11111111-1111-4111-8111-111111111111";
    const url =
      app.baseURL +
      "/api/codex-homes/providers/" +
      chat.id.slice(4) +
      "/conversations/" +
      conversationId;
    const result = await request.post(url, {
      data: {
        requestId: "original",
        expectedTurns: 0,
        message: "Only include this if checked",
      },
    });
    expect(result.ok()).toBeTruthy();
    await page.goto(app.baseURL + "/#" + chat.id);
    await expect(page.getByTitle("Conversation ID")).toHaveText(conversationId);
    const icon = page.getByRole("button", {
      name: "Ask AI about Conversation",
      exact: true,
    });
    await page.keyboard.press("Tab");
    await icon.focus();
    await expect(icon).toHaveCSS("opacity", "1");
    await page.keyboard.press("Enter");
    const panel = page.getByRole("dialog", { name: "Conversation assistant" });
    await expect(panel.getByLabel("AI destination")).toHaveValue(chat.id);
    await panel.getByRole("button", { name: "Assistant instructions" }).click();
    await expect(panel.locator(".deck-ai-info")).not.toContainText(
      "Only include this if checked",
    );
    await panel.getByRole("checkbox").check();
    await expect(panel.locator(".deck-ai-info")).toContainText(
      "Only include this if checked",
    );
    await panel
      .getByRole("textbox", { name: "Message assistant" })
      .fill("What did I ask?");
    await panel.getByRole("button", { name: "Send", exact: true }).click();
    await expect(panel.locator(assistantMessages)).toHaveText(
      "Provider response",
    );
    expect(chat.received[1][0].content).toContain(
      "Only include this if checked",
    );
    await expect(panel.getByRole("checkbox")).toHaveCount(0);
    await panel.getByRole("button", { name: "Open session" }).click();
    await expect(page.getByTitle("Conversation ID")).not.toHaveText(
      conversationId,
    );
    await expect(
      page.locator("main p").filter({ hasText: /^What did I ask\?$/ }),
    ).toBeVisible();
  } finally {
    chat.close();
  }
});

test("touch users can reach the assistant and its controls on a narrow dark screen", async ({
  browser,
  app,
  request,
}, testInfo) => {
  const page = await browser.newPage({
    hasTouch: true,
    colorScheme: "dark",
    viewport: { width: 1440, height: 960 },
  });
  const chat = await provider(request, app.baseURL, () => "Mobile answer.");
  try {
    const icon = await openFiles(page, app.baseURL);
    await new CodexDeckPage(page).showRightPaneAtPhoneWidth();
    await expect(icon).toHaveCSS("opacity", "1");
    await icon.tap();
    const panel = page.getByRole("dialog", { name: "Files assistant" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    const setup = panel.getByRole("region", { name: "New session setup" });
    const project = setup.getByRole("button", { name: "Choose project" });
    await expect(project).toBeInViewport({ ratio: 1 });
    await project.tap();
    const picker = page.getByRole("dialog", { name: "Choose project" });
    await picker.getByRole("option", { name: /project-beta/ }).tap();
    await expect(project).toHaveAttribute("title", app.projects.beta);
    await expect(panel.getByLabel("Message assistant")).toBeInViewport({
      ratio: 1,
    });
    expect(
      await setup.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBeTruthy();
    await panel.getByLabel("AI destination").selectOption(chat.id);
    await expect(panel.getByText(/Your first message starts/)).toBeVisible();
    await panel
      .getByRole("button", { name: "Create a new file in this directory" })
      .tap();
    await panel.getByRole("button", { name: "Send", exact: true }).tap();
    await expect(panel.locator(assistantMessages)).toHaveText("Mobile answer.");
    await expect(panel).toBeInViewport({ ratio: 1 });
    expect(
      await panel.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBeTruthy();
    await expect(
      panel.getByRole("button", { name: "Open session" }),
    ).toBeInViewport();
    await page.screenshot({
      path: testInfo.outputPath("assistant-mobile.png"),
    });
    await icon.tap();
    await expect(panel).toHaveCount(0);
    await icon.tap();
    await expect(panel.locator(assistantMessages)).toHaveText("Mobile answer.");
    const grip = (await panel.locator('[data-ai-resize="n"]').boundingBox())!;
    const before = (await panel.boundingBox())!;
    const touch = await page.context().newCDPSession(page);
    const point = { x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 };
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [point],
    });
    for (let dy = 10; dy <= 110; dy += 10)
      await touch.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ ...point, y: point.y + dy }],
      });
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await touch.detach();
    await expect(panel).toHaveCSS("height", before.height - 110 + "px");
    await expect(panel.getByLabel("Message assistant")).toBeInViewport({
      ratio: 1,
    });
    await icon.tap();
    await expect(panel).toHaveCount(0);
    await icon.tap();
    await expect(panel).toHaveCSS("height", before.height - 110 + "px");
    await icon.tap();
    await expect(panel).toHaveCount(0);
  } finally {
    await page.close();
    chat.close();
  }
});

test("a built-in action validates a Process setting and updates the browser only after review", async ({
  page,
  app,
  request,
}) => {
  const chat = await provider(
    request,
    app.baseURL,
    (messages) =>
      'Review this interval.\n```deck-action\n{"action":"refresh-interval","args":{"mode":"local","seconds":' +
      (messages.length === 2 ? "0" : "1.5") +
      "}}\n```",
  );
  try {
    const ui = new CodexDeckPage(page);
    await ui.goto(app.baseURL);
    await ui.selectSession("Review the launch checklist");
    await page.getByRole("button", { name: "Expand right pane" }).click();
    await page.locator('[data-right-pane-guide-entry="process"]').click();
    await page
      .getByRole("button", { name: "Ask AI about Process", exact: true })
      .click();
    const panel = page.getByRole("dialog", { name: "Process assistant" });
    await panel.getByLabel("AI destination").selectOption(chat.id);
    await expect(panel.getByText(/Your first message starts/)).toBeVisible();
    const apply = panel.getByRole("button", {
      name: "Change refresh interval",
    });
    const input = panel.getByRole("textbox", { name: "Message assistant" });
    await input.fill("Set the local interval to zero");
    await input.press("Enter");
    await apply.click();
    await expect(panel.getByRole("alert")).toContainText("0.1 to 60 seconds");
    await input.fill("Use 1.5 seconds instead");
    await input.press("Enter");
    await expect(
      panel.getByRole("region", { name: "Review proposed change" }),
    ).toContainText("1.5");
    expect(
      await page.evaluate(() =>
        localStorage.getItem("codex-deck:process-refresh"),
      ),
    ).toBeNull();
    await apply.click();
    await expect(
      panel.getByText(/refreshes local processes every 1.5 s/),
    ).toBeVisible();
    await panel.getByRole("button", { name: "Close assistant" }).click();
    await page
      .getByRole("button", { name: "Codex Deck settings", exact: true })
      .click();
    await expect(
      page.getByLabel("Local refresh (seconds)", { exact: true }),
    ).toHaveValue("1.5");
    await expect(
      page.getByLabel("Remote refresh (seconds)", { exact: true }),
    ).toHaveValue("2");
  } finally {
    chat.close();
  }
});

test("a package preset and reviewed configuration use the plugin's own home", async ({
  app,
  request,
  page,
}) => {
  const id = "example.shelf";
  const chat = await provider(
    request,
    app.baseURL,
    () =>
      'Review your theme.\n```deck-action\n{"action":"configure","args":{"theme":"blue"}}\n```',
  );
  try {
    await installPluginPackage(
      request,
      app.baseURL,
      pluginPackage(
        {
          id,
          name: "Shelf",
          client: "client.mjs",
        },
        {
          "client.mjs": `export default { apply(ctx) {
        ctx.panes.register("right", {
          id:"shelf", title:"Shelf", component:{ mount(el) {
            const button = document.createElement("button");
            button.textContent = "Explain shelf";
            button.style.cssText = "position:absolute;bottom:32px;right:32px";
            button.onclick = () => ctx.ai.toggle({id:"custom",title:"Custom",preset:"Explain the shelf."}, button);
            el.append(button);
            return () => button.remove();
          }}, ai:{preset:"Shelf supports theme blue.", scope:"home", defaultHomeId:"${chat.id}"}
        });
      }}`,
        },
      ),
    );
    const config = app.baseURL + "/api/plugins/" + id + "/config";
    await request.put(config, { data: { config: { untouched: "private" } } });
    const ui = new CodexDeckPage(page);
    await ui.goto(app.baseURL);
    await page.getByRole("button", { name: "Expand right pane" }).click();
    await page.getByRole("button", { name: "Shelf", exact: true }).click();
    const custom = page.getByRole("button", { name: "Explain shelf" });
    const customPanel = page.getByRole("dialog", { name: "Custom assistant" });
    await custom.click();
    await expect(customPanel).toBeVisible();
    await custom.click();
    await expect(customPanel).toHaveCount(0);
    await custom.click();
    await expect(customPanel).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(customPanel).toHaveCount(0);
    await page.locator(".pane-right").hover();
    await page.getByRole("button", { name: "Ask AI about Shelf" }).click();
    const panel = page.getByRole("dialog", { name: "Shelf assistant" });
    await expect(panel.getByLabel("AI destination")).toHaveValue(chat.id);
    await expect(panel.getByText(/Your first message/)).toBeVisible();
    await panel
      .getByRole("textbox", { name: "Message assistant" })
      .fill("Set up the blue theme");
    await panel.getByRole("button", { name: "Send", exact: true }).click();
    const apply = panel.getByRole("button", { name: "Apply settings" });
    await expect(apply).toBeVisible();
    expect(chat.received[0][0].content).toContain("Shelf supports theme blue.");
    expect(JSON.stringify(chat.received)).not.toContain("private");
    expect((await (await request.get(config)).json()).config).toEqual({
      untouched: "private",
    });
    await apply.click();
    await expect(panel.getByText("Settings saved.")).toBeVisible();
    expect((await (await request.get(config)).json()).config).toEqual({
      theme: "blue",
      untouched: "private",
    });
    await panel.getByRole("button", { name: "Close assistant" }).click();
    await ui.showRightPaneAtPhoneWidth();
    await custom.click();
    await expect(customPanel).toBeVisible();
    const buttonBox = (await custom.boundingBox())!;
    const windowBox = (await customPanel.boundingBox())!;
    expect(windowBox.y + windowBox.height).toBeLessThan(buttonBox.y);
    await custom.click();
    await expect(customPanel).toHaveCount(0);
  } finally {
    chat.close();
  }
});

test("jumping from a plugin's own assistant respects unsaved settings", async ({
  app,
  request,
  page,
}) => {
  const chat = await provider(request, app.baseURL, () => "Scratch reply");
  try {
    await installPluginPackage(
      request,
      app.baseURL,
      pluginPackage(
        { id: "example.scratch", name: "Scratch", client: "client.mjs" },
        {
          "client.mjs": `export default { apply(ctx) {
        ctx.settings.register({ title: "Scratch settings", component: {
          mount(el, props) {
            const input = document.createElement("input");
            input.placeholder = "Scratch name";
            input.oninput = () => props.setDirty(true);
            const help = document.createElement("button");
            help.textContent = "Ask about this field";
            help.onclick = () => ctx.ai.open({
              id: "name", title: "Name", scope: "home", preset: "Help choose a name.",
              defaultHomeId: "${chat.id}",
            });
            el.append(input, help);
            return () => el.replaceChildren();
          }
        }});
      }}`,
        },
      ),
    );
    await new CodexDeckPage(page).goto(app.baseURL);
    await page.getByRole("button", { name: "Codex Deck settings" }).click();
    await page.getByRole("button", { name: "Scratch settings" }).click();
    const field = page.getByPlaceholder("Scratch name");
    await field.fill("Uncommitted draft");
    const help = page.getByRole("button", { name: "Ask about this field" });
    const panel = page.getByRole("dialog", { name: "Name assistant" });
    await help.click();
    await panel
      .getByRole("textbox", { name: "Message assistant" })
      .fill("Help me name this");
    await panel.getByRole("button", { name: "Send", exact: true }).click();
    await expect(panel.getByText("Scratch reply")).toBeVisible();
    expect(JSON.stringify(chat.received)).not.toContain("Uncommitted draft");
    await panel.getByRole("button", { name: "Open session" }).click();
    await page.getByRole("button", { name: "Keep editing" }).click();
    await expect(field).toHaveValue("Uncommitted draft");
    await help.click();
    await panel.getByRole("button", { name: "Open session" }).click();
    await page.getByRole("button", { name: "Discard", exact: true }).click();
    await expect(field).toHaveCount(0);
    await expect(page.getByTitle("Conversation ID")).toBeVisible();
    await expect(
      page.locator("main").getByText("Scratch reply").first(),
    ).toBeVisible();
    expect(chat.received).toHaveLength(1);
  } finally {
    chat.close();
  }
});

test("a plugin can route reviewed settings to its own service without enabling automation", async ({
  app,
  page,
  request,
}) => {
  const chat = await provider(
    request,
    app.baseURL,
    () =>
      'Review the new limit.\n```deck-action\n{"action":"configure","args":{"limit":30}}\n```',
  );
  try {
    const files: Record<string, string> = {};
    for (const name of ["plugin.json", "server.mjs", "client.mjs"])
      files[name] = await readFile(
        join("examples/deck-plugins/turn-notes", name),
        "utf8",
      );
    await installPluginPackage(request, app.baseURL, files);
    const ui = new CodexDeckPage(page);
    await ui.goto(app.baseURL);
    await page
      .getByRole("button", { name: "Codex Deck settings", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
    await dialog
      .getByRole("button", { name: "Turn notes", exact: true })
      .click();
    const summaries = dialog.getByRole("combobox", {
      name: "Automatic summaries",
    });
    await expect(summaries).toHaveValue("");
    const limit = dialog.getByRole("spinbutton", {
      name: "Notes kept per session",
    });
    await expect(limit).toHaveValue("20");
    await dialog
      .getByRole("button", { name: "Ask AI about Turn notes settings" })
      .click();
    const panel = page.getByRole("dialog", {
      name: "Turn notes settings assistant",
    });
    await panel.getByLabel("AI destination").selectOption(chat.id);
    await panel.getByRole("button", { name: "Keep the last 30 notes" }).click();
    await panel.getByRole("button", { name: "Send", exact: true }).click();
    const apply = panel.getByRole("button", { name: "Save note limit" });
    await expect(apply).toBeVisible();
    await expect(limit).toHaveValue("20");
    await apply.click();
    await expect(limit).toHaveValue("30");
    await expect(summaries).toHaveValue("");
    await panel
      .getByRole("textbox", { name: "Message assistant" })
      .press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(dialog).toBeVisible();
    await summaries.selectOption(chat.id);
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog.getByText("Saved.", { exact: true })).toBeVisible();
    const result = await request.post(
      app.baseURL + "/api/plugins/services/turn-notes/getSettings",
      { data: {} },
    );
    expect((await result.json()).result).toEqual({
      limit: 30,
      summaryHomeId: chat.id,
    });
  } finally {
    chat.close();
  }
});

for (const source of ["main", "work"]) {
  test(`Agent config previews and applies assistant choices from ${source}`, async ({
    app,
    request,
    page,
  }, testInfo) => {
    const home = join(app.rootDir, "demo");
    await mkdir(home);
    const file = join(home, "config.json");
    const defaults = { model: "fast", effort: "low" };
    if (source === "work") {
      const work = join(app.rootDir, "work");
      await cp(join(app.rootDir, "sessions"), join(work, "sessions"), {
        recursive: true,
      });
      const url = app.baseURL + "/api/codex-deck/config";
      const { revision } = await (await request.get(url)).json();
      const content = `[codex_homes.work]\npath = ${JSON.stringify(work)}\nlabel = "Work"\n`;
      expect(
        (await request.post(url, { data: { revision, content } })).ok(),
      ).toBeTruthy();
    }
    const call = await addMockAgentHome(request, app.baseURL, home);
    await configureMockAgentDefaults(request, app.baseURL, home);
    await page.addInitScript(
      (theme) => localStorage.setItem("codex-deck:theme:v1", theme),
      source === "work" ? "light" : "dark",
    );
    const icon = await openFiles(page, app.baseURL + "/#" + source);
    await icon.click();
    const panel = page.getByRole("dialog", { name: "Files assistant" });
    const destination = panel.getByLabel("AI destination");
    await destination.selectOption("agent:demo");
    await expect(panel.getByText(/Your first message/)).toBeVisible();
    const draft = panel.getByRole("region", { name: "Agent defaults" });
    await expect(draft.getByRole("status")).toHaveText("Home config");
    const toolbar = panel.locator(".composer-card");
    const pickers = toolbar.locator('button[aria-haspopup="listbox"]');
    await expect(pickers).toHaveText(["fast", "low"]);
    const input = panel.getByLabel("Message assistant");
    await input.fill("Use these choices.");
    await pickers.last().click();
    const effort = panel.getByRole("textbox", { name: "Reasoning effort" });
    await effort.fill("high");
    await effort.press("Enter");
    await draft.getByRole("button", { name: "Reset" }).click();
    await expect(pickers).toHaveText(["fast", "low"]);
    if (source === "work") {
      // A different client saves on the main runtime while this assistant
      // stays on the secondary Codex page.
      const service =
        app.baseURL + "/api/plugins/services/codex-deck.agent-config";
      const origin = "agent:demo";
      const inspected = await request.post(service + "/inspect", {
        data: { params: { origin } },
      });
      const { version } = (await inspected.json()).result;
      const saved = await request.post(service + "/save", {
        data: { params: { origin, version, changes: { effort: "high" } } },
      });
      expect(saved.ok(), await saved.text()).toBeTruthy();
      defaults.effort = "high";
      await expect(pickers).toHaveText(["fast", "high"]);
      await page.setViewportSize({ width: 390, height: 844 });
      await draft.getByRole("button", { name: "Edit defaults" }).click();
      const dialog = panel.getByRole("dialog", { name: "Agent config" });
      await expect(dialog.getByLabel("Model ID")).toHaveValue("fast");
      await expect(dialog.getByLabel("Reasoning effort")).toHaveValue("high");
      await expect(dialog).toBeInViewport({ ratio: 0.99 });
      expect(
        await dialog.evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBeLessThanOrEqual(1);
      await page.screenshot({
        path: testInfo.outputPath("assistant-agent-defaults.png"),
      });
      await dialog.getByLabel("Reasoning effort").fill("medium");
      page.once("dialog", (prompt) => prompt.dismiss());
      await dialog.getByLabel("Reasoning effort").press("Escape");
      await expect(dialog.getByLabel("Reasoning effort")).toHaveValue("medium");
      await dialog.getByRole("button", { name: "Review changes" }).click();
      expect(JSON.parse(await readFile(file, "utf8"))).toEqual(defaults);
      await dialog.getByRole("button", { name: "Save changes" }).click();
      await expect(dialog.getByRole("status")).toContainText("Saved");
      await dialog.getByRole("button", { name: "Close" }).click();
      defaults.effort = "medium";
      await expect(pickers).toHaveText(["fast", "medium"]);
      await expect(page).toHaveURL(/#work$/);
    }
    await pickers.first().click();
    const model = panel.getByRole("textbox", { name: "Model", exact: true });
    await model.fill("smart");
    await model.press("Enter");
    await expect(pickers).toHaveText(["smart", "Select effort"]);
    await pickers.last().click();
    await effort.fill("high");
    await effort.press("Enter");
    await expect(pickers).toHaveText(["smart", "high"]);
    await expect(pickers.first()).toBeInViewport({ ratio: 0.99 });
    await expect(pickers.last()).toBeInViewport({ ratio: 0.99 });
    await panel.screenshot({
      path: testInfo.outputPath("assistant-agent-draft.png"),
    });
    await destination.selectOption(source);
    await expect(draft).toHaveCount(0);
    // Returning to a draft must not lose its overrides if the user sends
    // before the background refresh of the home's defaults finishes.
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      "**/api/plugins/services/codex-deck.agent-config/inspect*",
      async (route) => {
        await pending;
        await route.continue();
      },
    );
    try {
      await destination.selectOption("agent:demo");
      await expect(input).toHaveValue("Use these choices.");
      await expect(pickers).toHaveText(["smart", "high"]);
      expect(await call("status", { agentId: "demo" })).toMatchObject({
        state: "down",
      });
      await input.press("Enter");
    } finally {
      release();
    }
    await expect(panel.locator(assistantMessages)).toContainText([
      "Use these choices.",
    ]);
    const sessions = JSON.parse(
      await readFile(join(home, "sessions.json"), "utf8"),
    );
    expect(sessions).toMatchObject([{ model: "smart", effort: "high" }]);
    await expect(draft).toHaveCount(0);
    await expect(pickers.first()).toHaveText("Smart");
    await expect(pickers.nth(1)).toHaveText("high");
    await panel.getByRole("button", { name: "Unbind session" }).click();
    await panel.getByRole("button", { name: "Unbind", exact: true }).click();
    await expect(pickers).toHaveText(["Fast", defaults.effort]);
    await expect(draft.getByRole("button", { name: "Reset" })).toBeHidden();
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual(defaults);
  });
}

test("the conversation assistant keeps the prompt when the agent rejects a draft effort", async ({
  app,
  page,
  request,
}) => {
  const home = join(app.rootDir, "demo");
  await mkdir(home);
  await addMockAgentHome(request, app.baseURL, home);
  const sessions = async () =>
    JSON.parse(await readFile(join(home, "sessions.json"), "utf8"));
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await ui.selectSession("Review the launch checklist");
  await page
    .getByRole("button", { name: "Ask AI about Conversation" })
    .press("Enter");
  const panel = page.getByRole("dialog", { name: "Conversation assistant" });
  await panel.getByLabel("AI destination").selectOption("agent:demo");
  // No native mapping or previous ACP session to supply suggestions.
  await expect(
    panel.getByRole("button", { name: "Select model" }),
  ).toBeVisible();
  await panel.getByRole("button", { name: "Select effort" }).click();
  const effort = panel.getByRole("textbox", { name: "Reasoning effort" });
  await effort.fill("unsupported");
  await effort.press("Enter");
  const input = panel.getByLabel("Message assistant");
  const prompt = "Keep this prompt for the retry.";
  await input.fill(prompt);
  await input.press("Enter");
  await expect(
    panel.getByText(/selected reasoning effort is unavailable/),
  ).toBeVisible();
  await expect(input).toHaveValue(prompt);
  await expect(
    panel.getByRole("region", { name: "Agent defaults" }),
  ).toHaveCount(0);
  const [created] = await sessions();
  expect(created.history).toEqual([]);
  await panel.getByRole("button", { name: "medium", exact: true }).click();
  await panel.getByRole("option", { name: "high", exact: true }).click();
  await expect(
    panel.getByRole("button", { name: "high", exact: true }),
  ).toBeVisible();
  await input.press("Enter");
  await expect(panel.locator(assistantMessages)).toContainText([prompt]);
  await expect(input).toHaveValue("");
  expect(await sessions()).toMatchObject([
    { sessionId: created.sessionId, effort: "high" },
  ]);
});

test("agent home reads the preset before the first user message and can jump to the session", async ({
  app,
  request,
  page,
}) => {
  const result = await request.post(
    app.baseURL + "/api/plugins/services/codex-deck.agents/saveSettings",
    {
      data: {
        params: {
          settings: {
            homes: [
              {
                id: "demo",
                label: "Demo",
                type: "custom",
                command: process.execPath,
                args: [join(process.cwd(), "tests/helpers/mock-acp-agent.mjs")],
                env: { MOCK_ACP_HOME: app.rootDir },
              },
            ],
          },
        },
      },
    },
  );
  expect(result.ok(), await result.text()).toBeTruthy();
  const icon = await openFiles(page, app.baseURL);
  await icon.click();
  const panel = page.getByRole("dialog", { name: "Files assistant" });
  await panel.getByLabel("AI destination").selectOption("agent:demo");
  await expect(panel.getByText(/Your first message/)).toBeVisible();
  await expect(
    panel.getByRole("button", { name: "Attach image" }),
  ).toBeEnabled();
  await pasteScreenshot(page, panel.getByLabel("Message assistant"));
  await panel.getByLabel("Message assistant").fill("Tell me about my folder.");
  await panel.getByRole("button", { name: "Send", exact: true }).click();
  await expect(panel.locator(assistantMessages)).toContainText(
    "Tell me about my folder.",
  );
  await expect(panel.getByAltText("User image")).toBeVisible();
  const reply = await panel.locator(assistantMessages).innerText();
  await expect(
    panel.getByRole("button", { name: "Thought", exact: true }),
  ).toBeVisible();
  expect(reply.indexOf("Help with the Files pane")).toBeGreaterThan(0);
  expect(reply.indexOf("Help with the Files pane")).toBeLessThan(
    reply.indexOf("Tell me about my folder."),
  );
  await panel
    .getByRole("textbox", { name: "Message assistant" })
    .fill("Next request");
  await panel.getByRole("button", { name: "Send", exact: true }).click();
  await expect(panel.locator(assistantMessages).last()).toHaveText(
    "Echo: Next request",
  );
  const input = panel.getByLabel("Message assistant");
  const more = panel.getByRole("button", { name: "Show controls" });
  if (await more.isVisible()) await more.click();
  await panel.getByRole("button", { name: "Fast", exact: true }).click();
  await panel.getByRole("option", { name: "Smart", exact: true }).click();
  // The longer model name can move the row into the compact toolbar.
  const smart = panel.getByRole("button", { name: "Smart", exact: true });
  await expect(smart.or(more).first()).toBeVisible();
  if (await more.isVisible()) await more.click();
  await expect(smart).toBeVisible();
  await input.fill("slow");
  await input.press("Enter");
  const stop = panel.getByRole("button", { name: "Stop", exact: true });
  await expect(stop).toBeEnabled();
  await expect(panel.getByText(/^Working(…|\.\.\.)$/)).toHaveCount(0);
  await input.fill("Queued draft");
  await expect(
    panel.getByRole("button", { name: "Steer", exact: true }),
  ).toBeVisible();
  await panel.getByRole("button", { name: "Queue", exact: true }).click();
  await panel.getByRole("button", { name: "Edit", exact: true }).click();
  await panel.getByLabel("Edit queued message").fill("Edited draft");
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  await expect(panel.getByText("Edited draft", { exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(panel.getByText("Edited draft", { exact: true })).toBeHidden();
  await stop.click();
  // The Stop button changes its label during cancellation. Wait for the
  // idle composer before starting a new turn, or Enter would try to steer.
  await expect(
    panel.getByRole("button", { name: "Send", exact: true }),
  ).toBeVisible();
  await input.fill("slow");
  await input.press("Enter");
  await expect(stop).toBeEnabled();
  await input.fill("Use a tool to list files");
  await expect(
    panel.getByRole("button", { name: "Steer", exact: true }),
  ).toBeEnabled();
  await input.press("Enter");
  const tool = panel.getByRole("button", { name: /^Listed a folder/ });
  await expect(tool).toHaveAttribute("aria-expanded", "false");
  await tool.click();
  await expect(tool).toHaveAttribute("aria-expanded", "true");
  await expect(panel.getByTitle("List .", { exact: true })).toBeVisible();
  await panel.getByRole("textbox", { name: "Message assistant" }).fill("fail");
  await panel.getByRole("button", { name: "Send", exact: true }).click();
  await expect(
    panel.locator('[data-message-kind="system_error"]'),
  ).toContainText("The mock agent failed on purpose.");
  await panel
    .getByRole("textbox", { name: "Message assistant" })
    .fill("permission");
  await panel.getByRole("button", { name: "Send", exact: true }).click();
  const deny = panel.getByRole("button", { name: "Deny", exact: true });
  await deny.click();
  await expect(deny).toBeHidden();
  await panel.getByRole("button", { name: "Open session" }).click();
  await expect(page).toHaveURL(/#agent:demo$/);
  await expect(
    page.locator("main").getByText("Next request", { exact: true }).first(),
  ).toBeVisible();
});

test("the same completed turn shows its changes in the assistant and workspace", async ({
  app,
  page,
}) => {
  const session = app.sessions.beta;
  const cwd = app.projects.beta;
  const turn = "update-notes";
  await appendFile(
    join(app.rootDir, "sessions", `${session}.jsonl`),
    [
      eventMsgLine({ type: "task_started", turn_id: turn }),
      responseItemMessageLine("user", "Add the migration notes"),
      eventMsgLine({
        type: "item_completed",
        thread_id: session,
        turn_id: turn,
        item: {
          type: "FileChange",
          id: "fc-notes",
          status: "completed",
          changes: {
            [join(cwd, "docs", "migration.md")]: {
              type: "add",
              content: "Check staging first.\n",
            },
          },
        },
      }),
      responseItemMessageLine("assistant", "Added the notes."),
      eventMsgLine({ type: "task_complete", turn_id: turn }),
    ].join("\n") + "\n",
  );
  await page.route("**/api/plugins/services/ai/get*", (route) =>
    route.fulfill({
      json: {
        done: true,
        result: { session, homeId: "main", kind: "codex", cwd, turns: [] },
      },
    }),
  );
  const icon = await openFiles(page, app.baseURL);
  await icon.click();
  const panel = page.getByRole("dialog", { name: "Files assistant" });
  const file = { name: "Show changes in docs/migration.md" };
  const editor = page.locator(".pane-main");
  await panel.getByRole("button", file).click();
  const diff = panel.locator("[data-turn-changes-pane]");
  await expect(diff).toContainText("Check staging first.");
  await expect(editor.getByRole("button", file)).toHaveCount(0);
  await expect(
    page
      .locator(".pane-right")
      .getByRole("treeitem", { name: "src", exact: true }),
  ).toBeVisible();
  const desktop = page.viewportSize()!;
  const input = panel.getByLabel("Message assistant");
  await input.fill("Keep this draft");
  await page.setViewportSize({ width: 360, height: 680 });
  await expect(input).toBeInViewport({ ratio: 1 });
  await expect(diff).toContainText("Check staging first.");
  await expect
    .poll(() => panel.evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBe(0);
  await panel.getByRole("button", { name: "Close changes" }).click();
  await expect(diff).toHaveCount(0);
  await page.setViewportSize(desktop);
  await expect(input).toHaveValue("Keep this draft");
  await panel.getByRole("button", { name: "Open session" }).click();
  await editor.getByRole("button", file).click();
  await expect(
    page.locator(".pane-right [data-turn-changes-pane]"),
  ).toContainText("Check staging first.");
});

test("assistant keeps async answers pending until their own replies reach the transcript", async ({
  app,
  page,
}) => {
  const session = app.sessions.beta;
  const questions = [
    { title: "Where should we deploy?", options: ["Staging", "Production"] },
    { title: "Any release notes?" },
  ];
  await appendFile(
    join(app.rootDir, "sessions", `${session}.jsonl`),
    questions
      .flatMap((question, index) => [
        responseItemRawLine({
          type: "function_call",
          call_id: `ask-${index}`,
          name: "request_user_input_async",
          arguments: JSON.stringify({ questions: [question] }),
        }),
        responseItemRawLine({
          type: "function_call_output",
          call_id: `ask-${index}`,
          output: '{"accepted":true}',
        }),
      ])
      .join("\n") + "\n",
  );
  await page.route("**/api/plugins/services/ai/get*", (route) =>
    route.fulfill({
      json: {
        done: true,
        result: {
          session,
          homeId: "main",
          kind: "codex",
          cwd: app.projects.beta,
          running: true,
          activeTurnId: "deploy",
          turns: [],
        },
      },
    }),
  );
  const replies: string[] = [];
  await page.route(`**/api/codex/threads/${session}/messages*`, (route) => {
    const body = route.request().postDataJSON();
    expect(body.steerActiveTurn).toBe(true);
    expect(body.expectedTurnId).toBe("deploy");
    replies.push(body.text);
    if (replies.length === 2)
      return route.fulfill({ status: 500, json: { error: "Send failed" } });
    // A steer can be accepted well before Codex writes the user message.
    return route.fulfill({
      json: { ok: true, turnId: "deploy", steered: true },
    });
  });
  const icon = await openFiles(page, app.baseURL);
  await icon.click();
  const panel = page.getByRole("dialog", { name: "Files assistant" });
  const choice = panel.getByRole("button", { name: "Staging", exact: true });
  const answer = panel.getByRole("textbox", { name: questions[1].title });
  const submit = panel.getByRole("button", { name: "Submit answers" });
  const steering = panel.getByText(/Steering — submitted/);
  const reply = panel.getByRole("paragraph").filter({
    hasText: /^Include migration instructions\.$/,
  });
  await choice.click();
  await expect(steering).toHaveCount(1);
  await expect(choice).toBeDisabled();
  await answer.fill("Include migration instructions.");
  await submit.click();
  await expect(panel.getByText(/Could not send your answer/)).toBeVisible();
  await expect(answer).toHaveValue("Include migration instructions.");
  await expect(choice).toBeDisabled();
  await submit.click();
  await expect(steering).toHaveCount(2);
  await expect(reply).toHaveCount(1);
  await expect(answer).toBeDisabled();
  expect(replies).toHaveLength(3);
  expect(replies[2]).toBe(replies[1]);

  await panel.getByRole("button", { name: "Close assistant" }).click();
  await icon.click();
  await expect(steering).toHaveCount(2);
  await app.appendSessionMessage("beta", "user", "Unrelated follow-up");
  await expect(panel.getByText("Unrelated follow-up")).toBeVisible();
  await expect(steering).toHaveCount(2);
  await app.appendSessionMessage("beta", "user", replies[2]);
  await expect(steering).toHaveCount(1);
  await expect(choice).toBeDisabled();
  await expect(answer).toBeDisabled();
  await app.appendSessionMessage("beta", "user", replies[0]);
  await expect(steering).toHaveCount(0);
  await expect(choice).toBeDisabled();
  await expect(answer).toHaveValue("Include migration instructions.");
  await expect(reply).toHaveCount(1);
  expect(replies).toHaveLength(3);
});

test("a second Codex home starts one native session with the preset and opens it in that home", async ({
  app,
  page,
  request,
}, testInfo) => {
  test.skip(
    spawnSync(process.env.CODEX_CLI_PATH || "codex", ["--version"]).status !==
      0,
    "Needs the Codex CLI",
  );
  test.setTimeout(60_000);
  // Only the model is scripted. The CLI, home worker and conversation are real.
  const inputs: string[] = [];
  const model = createServer(async (req, res) => {
    if (req.method === "GET") {
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end('{"data":[],"models":[]}');
      return;
    }
    if (!req.url?.endsWith("/responses")) {
      res.writeHead(404).end();
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    inputs.push(JSON.stringify(JSON.parse(body).input));
    const id = "resp_" + inputs.length;
    const proposal =
      '\n```deck-action\n{"action":"create-file","args":{"path":"native.txt","content":"From the Work home"}}\n```';
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const event of [
      { type: "response.created", response: { id } },
      {
        type: "response.output_item.done",
        item: {
          id: "msg_" + inputs.length,
          type: "message",
          role: "assistant",
          content: [
            {
              type: "output_text",
              text:
                "Native answer " +
                inputs.length +
                (inputs.length === 2 ? proposal : ""),
            },
          ],
        },
      },
      {
        type: "response.completed",
        response: {
          id,
          usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
        },
      },
    ]) {
      res.write(
        "event: " + event.type + "\ndata: " + JSON.stringify(event) + "\n\n",
      );
    }
    res.end();
  });
  model.listen(0, "127.0.0.1");
  await once(model, "listening");
  const chat = await provider(request, app.baseURL, () => "Automatic note");
  try {
    const address = model.address();
    if (!address || typeof address === "string")
      throw new Error("No local model port.");
    const home = join(app.rootDir, "other");
    await mkdir(home);
    await cp(
      "examples/deck-plugins/turn-notes",
      join(home, "codex-deck", "plugins", "turn-notes"),
      { recursive: true },
    );
    await writeFile(
      join(home, "config.toml"),
      [
        'model = "gpt-5"',
        'model_provider = "scripted"',
        "[model_providers.scripted]",
        'name = "Scripted"',
        'base_url = "http://127.0.0.1:' + address.port + '/v1"',
        'wire_api = "responses"',
        "requires_openai_auth = false",
        "stream_max_retries = 0",
        "request_max_retries = 0",
      ].join("\n"),
    );
    const url = app.baseURL + "/api/codex-deck/config";
    const { revision } = await (await request.get(url)).json();
    const content =
      "[codex_homes.work]\npath = " +
      JSON.stringify(home) +
      '\nlabel = "Work"\n';
    expect(
      (await request.post(url, { data: { revision, content } })).ok(),
    ).toBeTruthy();
    const project = app.projects.alpha;
    for (const command of [
      ["init", "-q", "-b", "main"],
      ["add", "."],
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.org",
        "commit",
        "-qm",
        "initial",
      ],
    ]) {
      expect(spawnSync("git", command, { cwd: project }).status).toBe(0);
    }
    const icon = await openFiles(page, app.baseURL);
    await icon.click();
    const panel = page.getByRole("dialog", { name: "Files assistant" });
    const branchRead = page.waitForRequest((request) => {
      const url = new URL(request.url());
      return (
        url.pathname === "/api/codex/worktrees/branches" &&
        url.searchParams.get("codexHome") === "work"
      );
    });
    await panel.getByLabel("AI destination").selectOption("work");
    expect(new URL((await branchRead).url()).searchParams.get("cwd")).toBe(
      project,
    );
    const setup = panel.getByRole("region", { name: "New session setup" });
    await setup.getByRole("button", { name: "Worktree", exact: true }).click();
    await expect(
      setup.getByRole("button", { name: "Starting branch: main" }),
    ).toBeVisible();
    await dragBy(page, panel.locator('[data-ai-resize="w"]'), 170, 0);
    await expect(
      panel.getByRole("button", { name: "Attach image" }),
    ).toBeInViewport({ ratio: 1 });
    await expect(
      panel.getByRole("button", { name: "Translate to English" }),
    ).toBeInViewport({ ratio: 1 });
    const controls = panel.locator(".composer-toolbar");
    await expect(
      controls.getByRole("button", { name: "Hide controls" }),
    ).toBeVisible();
    await controls
      .getByRole("button", { name: "Permissions", exact: true })
      .click();
    const menu = controls.getByRole("listbox", { name: "Permissions" });
    await expect(menu).toBeInViewport({ ratio: 1 });
    await menu.getByRole("option", { name: /^Read Only/ }).press("Escape");
    await expect(menu).toBeHidden();
    await expect(panel).toBeVisible();
    await controls
      .getByRole("button", { name: "Permissions", exact: true })
      .click();
    await menu.getByRole("option", { name: /^Read Only/ }).click();
    await expect(
      controls.getByRole("button", { name: "Read Only" }),
    ).toBeVisible();
    await controls.getByRole("button", { name: "Hide controls" }).click();
    const input = panel.getByLabel("Message assistant");
    await input.fill("/model");
    await input.press("Enter");
    const modelPicker = controls.getByRole("textbox", {
      name: "Model",
      exact: true,
    });
    await modelPicker.fill("gpt-5");
    await modelPicker.press("Escape");
    await pasteScreenshot(page, input);
    // Paste repeatedly in a small window. The attachments must never push
    // the send button outside the visible dialog.
    for (let i = 2; i <= 5; i++) await input.press("ControlOrMeta+v");
    await expect(panel.getByAltText("Attached image 5")).toBeVisible();
    const send = panel.getByRole("button", { name: "Send", exact: true });
    await expect(send).toBeInViewport({ ratio: 1 });
    for (let i = 0; i < 4; i++)
      await panel.getByRole("button", { name: "Remove image" }).first().click();
    await expect(panel.getByAltText("Attached image 2")).toHaveCount(0);
    const plugin = (path: string, params: object) =>
      request.post(app.baseURL + "/api/plugins/" + path + "?codexHome=work", {
        data: params,
      });
    // File summaries for completed turns must use the assistant home, too.
    const summaryHomes: (string | null)[] = [];
    page.on("response", (response) => {
      const url = new URL(response.url());
      if (
        url.pathname ===
          "/api/plugins/services/codex-deck.turn-changes/turns" &&
        response.ok()
      )
        summaryHomes.push(url.searchParams.get("codexHome"));
    });
    let threadId = "";
    for (const i of [1, 2]) {
      const snapshot = page.waitForResponse(
        (response) =>
          response.url().includes("/api/plugins/services/ai/get") &&
          response.url().includes("codexHome=work"),
      );
      await panel
        .getByRole("textbox", { name: "Message assistant" })
        .fill("Native question " + i);
      await panel.getByRole("button", { name: "Send", exact: true }).click();
      await expect(panel.locator(assistantMessages).last()).toHaveText(
        "Native answer " + i,
        { timeout: 20_000 },
      );
      const ref = (await (await snapshot).json()).result;
      if (i === 1) {
        // Only the second completed turn should trigger the example's
        // automatic use of the same AI service.
        threadId = ref.session;
        expect(threadId).toBeTruthy();
        expect(ref.cwd).not.toBe(project);
        expect(
          await readFile(join(ref.cwd, "src", "main.ts"), "utf8"),
        ).toContain("launchChecklist");
        await expect(setup).toHaveCount(0);
        await expect(panel.locator(".deck-ai-folder")).toHaveAttribute(
          "title",
          ref.cwd,
        );
        const settings = await plugin("services/turn-notes/saveSettings", {
          params: { limit: 10, summaryHomeId: chat.id },
        });
        expect(settings.ok(), await settings.text()).toBeTruthy();
        const toggle = await plugin("turn-notes/toggle", {
          threadId,
          enabled: true,
        });
        expect(toggle.ok(), await toggle.text()).toBeTruthy();
        expect(chat.received).toHaveLength(0);
      } else expect(ref.session).toBe(threadId);
    }
    await expect
      .poll(async () => {
        const response = await plugin("services/turn-notes/list", {
          params: { threadId },
        });
        return (await response.json()).result?.at(-1)?.text;
      })
      .toBe("Automatic note");
    expect(chat.received).toHaveLength(1);
    expect(chat.received[0][0].role).toBe("system");
    expect(chat.received[0][1].content).toContain("Native answer 2");
    await expect.poll(() => summaryHomes.length).toBeGreaterThan(0);
    expect(new Set(summaryHomes)).toEqual(new Set(["work"]));
    expect(inputs).toHaveLength(2);
    expect(inputs[0]).toContain("input_image");
    await panel
      .getByRole("button", { name: "Resize assistant" })
      .press("Enter");
    await expect(
      controls.getByRole("button", { name: "Hide controls" }),
    ).toBeVisible();
    await expect(
      panel.getByRole("button", { name: "Attach audio", exact: true }),
    ).toBeVisible();
    await expect(
      controls.getByRole("button", { name: "Read Only" }),
    ).toBeVisible();
    await input.focus();
    await page.mouse.move(500, 450);
    const createFile = panel.getByRole("button", {
      name: "Create file",
      exact: true,
    });
    await expect(createFile).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("assistant-codex.png") });
    const presetIndex = inputs[0].indexOf("Help with the Files pane");
    expect(presetIndex).toBeGreaterThanOrEqual(0);
    expect(presetIndex).toBeLessThan(inputs[0].indexOf("Native question 1"));
    expect(inputs[1].split("Help with the Files pane").length - 1).toBe(1);
    await expect(panel.locator(".deck-ai-log")).not.toContainText(
      "deck-action",
    );
    await createFile.click();
    await expect(panel.getByText("Created native.txt")).toBeVisible();
    expect(await readFile(join(app.projects.alpha, "native.txt"), "utf8")).toBe(
      "From the Work home",
    );
    // Approvals shown in the assistant belong to the Work home, even
    // though the page behind the window is still on the main home.
    let decision = "";
    await page.route(
      "**/api/codex/threads/" + threadId + "/requests/approvals**",
      async (route) => {
        const url = new URL(route.request().url());
        expect(url.searchParams.get("codexHome")).toBe("work");
        if (url.pathname.endsWith("/respond")) {
          decision = route.request().postDataJSON().decisionId;
          return route.fulfill({ json: { ok: true } });
        }
        return route.fulfill({
          json: {
            requests: decision
              ? []
              : [
                  {
                    threadId,
                    requestId: "work-request",
                    turnId: "other",
                    itemId: "work-item",
                    kind: "commandExecution",
                    command: "echo test",
                    reason: "Check the work home",
                    cwd: app.projects.alpha,
                    permissions: null,
                    availableDecisions: [
                      {
                        id: "decline",
                        label: "Deny",
                        description: "Reject this request.",
                      },
                    ],
                  },
                ],
          },
        });
      },
    );
    const deny = panel.getByRole("button", { name: "Deny", exact: true });
    await deny.click({ timeout: 8000 });
    await expect(deny).toBeHidden();
    expect(decision).toBe("decline");
    // Removing the approval card scrolls the transcript back to the bottom.
    // Focus the first message's action before activating it with the keyboard.
    const pencil = panel
      .getByRole("button", { name: "Edit history message" })
      .first();
    await pencil.focus();
    await pencil.press("Enter");
    const edit = panel.getByRole("textbox", { name: "Edit history message" });
    await expect(edit).toBeVisible();
    await edit.press("Escape");
    await expect(edit).toBeHidden();
    await panel.getByRole("button", { name: "Open session" }).click();
    await expect(page).toHaveURL(/#work$/);
    await expect(
      page
        .locator("main")
        .getByText("Native answer 2", { exact: true })
        .first(),
    ).toBeVisible();
  } finally {
    chat.close();
    model.close();
  }
});
