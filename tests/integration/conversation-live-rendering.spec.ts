import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test, expect } from "./helpers/codex-deck-fixture";
import { CodexDeckPage } from "./pages/codex-deck-page";

test("message Markdown renders absolute images from the session, including a live file URL", async ({
  page,
  app,
}) => {
  const inside = join(app.projects.alpha, "chart.png").replaceAll("\\", "/");
  const outside = join(app.rootDir, "design #1.svg");
  await writeFile(
    inside,
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO2pWuoAAAAASUVORK5CYII=",
      "base64",
    ),
  );
  await writeFile(
    outside,
    '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="24"><circle cx="10" cy="10" r="8"/></svg>',
  );
  await app.appendSessionMessage("alpha", "assistant", `![Chart](${inside})`);
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await ui.selectSession("Review the launch checklist");
  const chart = page.getByRole("img", { name: "Chart", exact: true });
  await expect(chart).toHaveJSProperty("naturalWidth", 1);

  await app.appendSessionMessage(
    "alpha",
    "assistant",
    `![Design][preview]\n\n[preview]: ${pathToFileURL(outside).href} "Full size"`,
  );
  const design = page.getByRole("img", { name: "Design", exact: true });
  await expect(design).toHaveJSProperty("naturalWidth", 32);
  await expect(design).toHaveAttribute("title", "Full size");
  await expect(chart).toBeVisible();
});

test("mobile messages keep web images and show alt text for a missing local image", async ({
  page,
  app,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark" });
  const missing = join(app.rootDir, "missing image.png").replaceAll("\\", "/");
  const url = "https://example.com/photo.svg";
  await page.route(url, (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="100"/>',
    }),
  );
  await app.appendSessionMessage(
    "alpha",
    "user",
    `![Missing chart](<${missing}>)\n\n![Photo](${url})`,
  );
  const response = page.waitForResponse(
    (res) => new URL(res.url()).searchParams.get("linkedPath") === missing,
  );
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await ui.selectSession("Review the launch checklist");
  await ui.collapseLeftPane();
  expect((await response).status()).toBe(404);
  await expect(page.getByText("Missing chart", { exact: true })).toBeVisible();
  const photo = page.getByRole("img", { name: "Photo", exact: true });
  await expect(photo).toHaveJSProperty("naturalWidth", 800);
  await expect(photo).toHaveAttribute("src", url);
});

for (const viewport of [
  { width: 1440, height: 960 },
  { width: 390, height: 844 },
]) {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`keeps message content mounted during live updates at width ${viewport.width} in ${colorScheme}`, async ({
      page,
      app,
    }) => {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme });
      await app.appendSessionMessage(
        "alpha",
        "assistant",
        [
          "Existing **formatted** answer with [source](src/main.ts).",
          "",
          "```ts",
          `export const longLine = "${"keep this code scrolled ".repeat(20)}";`,
          "```",
        ].join("\n"),
      );
      const ui = new CodexDeckPage(page);
      await ui.goto(app.baseURL);
      await ui.selectSession("Review the launch checklist");
      if (viewport.width < 500) await ui.collapseLeftPane();
      const entry = page.locator('[data-conversation-message="4"]');
      await expect(entry.getByRole("link", { name: "source" })).toBeVisible();
      const code = entry.locator("pre");
      await code.evaluate((node) => (node.scrollLeft = 120));
      await expect
        .poll(() => code.evaluate((node) => node.scrollLeft))
        .toBe(120);

      await page.evaluate(() => {
        const nodes = Array.from(
          document.querySelectorAll(
            "[data-search-entry], [data-search-entry] p, [data-search-entry] pre, [data-search-entry] a",
          ),
        );
        const state = window as typeof window & {
          liveRenderingFaults: string[];
          liveRenderingObserver: MutationObserver;
        };
        state.liveRenderingFaults = [];
        state.liveRenderingObserver = new MutationObserver(() => {
          for (const node of nodes) {
            if (!node.isConnected) {
              state.liveRenderingFaults.push(node.tagName);
            }
          }
        });
        state.liveRenderingObserver.observe(document.body, {
          childList: true,
          subtree: true,
        });
      });

      for (let index = 1; index <= 3; index += 1) {
        const text = `Live answer ${index}`;
        await app.appendSessionMessage("alpha", "assistant", text);
        await expect(page.getByText(text, { exact: true })).toBeVisible();
      }
      const faults = await page.evaluate(() => {
        const state = window as typeof window & {
          liveRenderingFaults: string[];
          liveRenderingObserver: MutationObserver;
        };
        state.liveRenderingObserver.disconnect();
        return [...new Set(state.liveRenderingFaults)];
      });
      expect(faults).toEqual([]);
      await expect
        .poll(() => code.evaluate((node) => node.scrollLeft))
        .toBe(120);

      await entry.getByRole("link", { name: "source" }).click();
      await expect(
        ui.rightPane.getByText("launchChecklist", { exact: false }).first(),
      ).toBeVisible();
    });
  }
}
