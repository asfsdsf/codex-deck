import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { test, expect } from "./helpers/codex-deck-fixture";
import { TERMINAL_ROUTES } from "../../builtin-plugins/panes/routes";
import type { TerminalStreamEvent } from "../../api/storage";

test.skip(process.platform !== "win32", "Exercises native Windows behavior");
test.use({ channel: process.env.PLAYWRIGHT_CHANNEL ?? "msedge", video: "off" });

test("Windows browser settings locate the bundled extension and offer Edge setup", async ({
  app,
  page,
}) => {
  await page.goto(app.baseURL);
  await page
    .getByRole("button", { name: "Codex Deck settings", exact: true })
    .click();
  const settings = page.getByRole("dialog", { name: "Settings", exact: true });
  await settings
    .getByRole("button", { name: "Browser use", exact: true })
    .click();
  await expect(
    settings.getByText(join(process.cwd(), "dist", "browser-extension"), {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    settings.getByRole("button", { name: "Show folder" }).first(),
  ).toBeEnabled();
  await expect(
    settings.getByRole("button", { name: "Microsoft Edge" }),
  ).toBeEnabled();
  await expect(
    settings.getByRole("button", { name: "Drag-and-drop guide" }),
  ).toHaveCount(0);
});

test("Windows Computer use offers native setup without Apple permissions", async ({
  app,
  page,
}) => {
  await page.goto(app.baseURL);
  await page
    .getByRole("button", { name: "Codex Deck settings", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
  await dialog
    .getByRole("button", { name: "Computer use", exact: true })
    .click();
  await expect(dialog.getByText("Windows helper", { exact: true })).toBeVisible(
    { timeout: 45000 },
  );
  await expect(dialog.getByRole("button", { name: "Run check" })).toBeEnabled();
  await expect(
    dialog.getByText("macOS permissions", { exact: true }),
  ).toHaveCount(0);
  await expect(dialog.getByText("Keep permissions across updates")).toHaveCount(
    0,
  );
});

async function watchTerminal(page: Page, url: string) {
  await page.goto(new URL("/api/sessions", url).href);
  await page.evaluate(
    (url) =>
      new Promise<void>((resolve, reject) => {
        const events = new EventSource(url);
        document.body.dataset.output = "";
        events.addEventListener("terminal", (event) => {
          const data = JSON.parse(event.data) as TerminalStreamEvent;
          if (data.type === "bootstrap") resolve();
          if (data.type === "output")
            document.body.dataset.output += data.chunk;
        });
        events.onerror = () =>
          reject(new Error("Terminal stream disconnected"));
      }),
    url,
  );
}

test("Windows terminal runs a real shell, broadcasts output, and replays it after reconnect", async ({
  app,
  request,
  context,
  page,
}) => {
  const cwd = join(app.projects.alpha, "workspace 测试");
  await mkdir(cwd);
  await writeFile(join(cwd, "marker.txt"), "working directory");
  const terminals = app.baseURL + TERMINAL_ROUTES + "/terminals";
  const created = await request.post(terminals, { data: { cwd } });
  expect(created.ok()).toBeTruthy();
  const snapshot = await created.json();
  expect(snapshot.running).toBe(true);
  expect(snapshot.output).not.toMatch(
    /PTY startup failed|node-pty unavailable/,
  );
  const url = terminals + "/" + snapshot.terminalId;
  const post = (path: string, data: object) =>
    request.post(url + path, { data });
  try {
    const second = await context.newPage();
    await Promise.all(
      [page, second].map((p) => watchTerminal(p, url + "/stream?bootstrap=1")),
    );
    expect((await post("/claim-write", { clientId: "a" })).status()).toBe(200);
    expect((await post("/input?clientId=b", { input: "no" })).status()).toBe(
      403,
    );
    expect(
      (await post("/resize?clientId=a", { cols: 104, rows: 28 })).status(),
    ).toBe(200);
    // The command echo cannot contain the expected output. A pipe fallback has no TTY.
    const input =
      "node -e \"process.stdout.write(['CHECK',process.stdout.isTTY,require('fs').existsSync('marker.txt'),process.stdout.columns].join(' '))\"\r";
    const result = await post("/input?clientId=a", { input });
    expect(result.status()).toBe(200);
    const { startSeq } = await result.json();
    const expected = "CHECK true true 104";
    for (const client of [page, second]) {
      await expect
        .poll(() => client.evaluate(() => document.body.dataset.output))
        .toContain(expected);
    }
    const replay = await request.get(url + "/events?fromSeq=" + startSeq);
    const { events } = (await replay.json()) as {
      events: TerminalStreamEvent[];
    };
    expect(events.every((event) => event.seq > startSeq)).toBe(true);
    expect(
      events
        .map((event) => (event.type === "output" ? event.chunk : ""))
        .join(""),
    ).toContain(expected);
    expect((await post("/release-write", { clientId: "a" })).status()).toBe(
      200,
    );
    expect((await post("/claim-write", { clientId: "b" })).status()).toBe(200);
    expect(
      (await post("/resize?clientId=a", { cols: 80, rows: 24 })).status(),
    ).toBe(403);
  } finally {
    expect((await request.delete(url)).status()).toBe(200);
  }
});
