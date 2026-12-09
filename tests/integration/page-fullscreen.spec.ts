import { test, expect } from "./helpers/codex-deck-fixture";
import { CodexDeckPage } from "./pages/codex-deck-page";
import type { Page } from "@playwright/test";

// Chrome under automation refuses real full screen ("not granted"), so the
// page gets a stand-in that behaves like the Fullscreen API.
async function fakeFullscreen(page: Page): Promise<void> {
  await page.addInitScript(() => {
    let element: Element | null = null;
    const calls: string[] = [];
    Object.assign(window, { fullscreenCalls: calls });
    const change = (next: Element | null) => {
      element = next;
      document.dispatchEvent(new Event("fullscreenchange"));
    };
    Object.defineProperty(Document.prototype, "fullscreenEnabled", {
      get: () => true,
    });
    Object.defineProperty(Document.prototype, "fullscreenElement", {
      get: () => element,
    });
    Element.prototype.requestFullscreen = function (options) {
      calls.push(`request ${this.tagName} ${options?.navigationUI}`);
      change(this);
      return Promise.resolve();
    };
    Document.prototype.exitFullscreen = () => {
      calls.push("exit");
      change(null);
      return Promise.resolve();
    };
  });
}

function pageIsFullscreen(page: Page): Promise<boolean> {
  return page.evaluate(() => document.fullscreenElement !== null);
}

function fullscreenCalls(page: Page): Promise<string[]> {
  return page.evaluate(
    () => (window as unknown as { fullscreenCalls: string[] }).fullscreenCalls,
  );
}

test("the top bar puts the page in full screen and back", async ({
  page,
  app,
}) => {
  await page.setViewportSize({ width: 1280, height: 560 });
  await fakeFullscreen(page);
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  const header = page.locator(".pane-header-center");
  // Also there before a session is open.
  await expect(
    header.getByRole("button", { name: "Enter full screen" }),
  ).toBeVisible();

  await ui.selectSession("Review the launch checklist");
  const enter = header.getByRole("button", { name: "Enter full screen" });
  await expect(enter).toBeVisible();
  // Last of the conversation buttons, just left of the right pane toggle.
  const copyId = await header
    .getByRole("button", { name: "Copy ID" })
    .boundingBox();
  const own = await enter.boundingBox();
  const expandRight = await header
    .getByRole("button", { name: "Expand right pane", exact: true })
    .boundingBox();
  if (!copyId || !own || !expandRight) throw new Error("Missing bounds");
  expect(own.x).toBeGreaterThan(copyId.x + copyId.width);
  expect(expandRight.x).toBeGreaterThan(own.x + own.width);
  expect(expandRight.x - (own.x + own.width)).toBeLessThan(24);

  await enter.click();
  await expect.poll(() => pageIsFullscreen(page)).toBe(true);
  const exit = header.getByRole("button", { name: "Exit full screen" });
  await expect(exit).toBeVisible();
  await exit.click();
  await expect.poll(() => pageIsFullscreen(page)).toBe(false);
  await expect(enter).toBeVisible();
  expect(await fullscreenCalls(page)).toEqual(["request HTML hide", "exit"]);

  // Leaving another way (Esc, the browser's own controls) updates the button.
  await enter.click();
  await expect(exit).toBeVisible();
  await page.evaluate(() => document.exitFullscreen());
  await expect(enter).toBeVisible();
});

test("a crowded top bar moves full screen into its More menu", async ({
  page,
  app,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fakeFullscreen(page);
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await ui.selectSession("Review the launch checklist");
  const header = page.locator(".pane-header-center");
  const more = header.getByRole("button", {
    name: "More conversation actions",
  });
  await expect(more).toBeVisible();
  await expect(
    header.getByRole("button", { name: "Enter full screen" }),
  ).toHaveCount(0);
  const item = page.getByRole("menuitemcheckbox", { name: "Full screen" });

  await more.click();
  await expect(item).toHaveAttribute("aria-checked", "false");
  await item.click();
  await expect.poll(() => pageIsFullscreen(page)).toBe(true);
  await expect(item).toHaveCount(0);

  await more.click();
  await expect(item).toHaveAttribute("aria-checked", "true");
  await item.click();
  await expect.poll(() => pageIsFullscreen(page)).toBe(false);
  expect(await fullscreenCalls(page)).toEqual(["request HTML hide", "exit"]);
});

test("browsers without full screen get no button or menu item", async ({
  page,
  app,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(Document.prototype, "fullscreenEnabled", {
      get: () => false,
    });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await ui.selectSession("Review the launch checklist");
  const header = page.locator(".pane-header-center");
  await header
    .getByRole("button", { name: "More conversation actions" })
    .click();
  await expect(
    page.getByRole("menuitem", { name: "Copy session ID" }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitemcheckbox", { name: "Full screen" }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");

  await page.setViewportSize({ width: 1280, height: 560 });
  await expect(header.getByRole("button", { name: "Copy ID" })).toBeVisible();
  await expect(
    header.getByRole("button", { name: /full screen/i }),
  ).toHaveCount(0);
});
