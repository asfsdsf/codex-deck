import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import {
  eventMsgLine,
  responseItemMessageLine,
  responseItemRawLine,
  sessionMetaLine,
} from "../unit/test-utils";
import { expect, test } from "./helpers/codex-deck-fixture";
import { installPluginPackage, pluginPackage } from "./helpers/plugin-packages";
import { CodexDeckPage } from "./pages/codex-deck-page";

const alpha = "Review the launch checklist";
const beta = "Summarize the beta release notes";

test("generated image links reuse addressed media and still open inline results", async ({
  app,
  page,
}) => {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO2pWuoAAAAASUVORK5CYII=",
    "base64",
  );
  // The same 1px PNG below and above the server's media-by-address threshold.
  const images = [png, Buffer.concat([png, Buffer.alloc(4096)])];
  await appendFile(
    join(app.rootDir, "sessions", app.sessions.alpha + ".jsonl"),
    images
      .map(
        (bytes, i) =>
          responseItemRawLine({
            type: "image_generation_call",
            id: "ig-" + i,
            status: "completed",
            result: bytes.toString("base64"),
          }) + "\n",
      )
      .join(""),
  );
  const requests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/media/"))
      requests.push(request.resourceType());
  });
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await ui.selectSession(alpha);
  await page.getByRole("button", { name: /^2 steps/ }).click();
  await page
    .getByRole("button", { name: "Expand this default block group" })
    .click();
  const links = page.getByRole("link", { name: "Open generated image" });
  await expect(links).toHaveCount(2);
  await expect(links.first()).toHaveAttribute("href", /^blob:/);
  const large = links.last().locator("img");
  await expect(large).toHaveJSProperty("naturalWidth", 1);
  await expect(links.last()).toHaveAttribute(
    "href",
    (await large.getAttribute("src"))!,
  );
  expect(requests).toEqual(["image"]);
  for (const link of await links.all()) {
    const [preview] = await Promise.all([
      page.waitForEvent("popup"),
      link.press("Enter"),
    ]);
    await expect(preview.locator("img")).toHaveJSProperty("naturalWidth", 1);
    await preview.close();
  }
});

// Observe objects the app already exposes to packages. Weak references let
// Chromium collect them without relying on machine-specific heap sizes.
interface Probes {
  instances: WeakRef<AbortSignal>[];
  lists: WeakRef<object>[];
  visible: boolean;
}

const probe = pluginPackage(
  { id: "example.memory", name: "Memory probe", client: "client.mjs" },
  {
    "client.mjs": `export default {
      apply(ctx) {
        const probes = window.probes ??= { instances: [], lists: [] };
        probes.instances.push(new WeakRef(ctx.signal));
        ctx.app.state.subscribe(({sessions, visible}) => {
          probes.visible = visible;
          if (sessions.length && probes.lists.at(-1)?.deref() !== sessions)
            probes.lists.push(new WeakRef(sessions));
        });
        ctx.commands.register({
          id: "probe", title: "Probe", description: "Read the current context",
          run() { return ctx.context.get(); },
        });
        ctx.panes.register("left", {
          id: "notes", title: "Memory notes",
          component: { mount() { return () => {}; } },
          main: { mount(el, props) {
            const input = document.createElement("input");
            input.placeholder = "Plugin note";
            const close = document.createElement("button");
            close.textContent = "Hide note";
            close.onclick = props.close;
            el.append(input, close);
            return { dispose: () => el.replaceChildren() };
          } },
        });
      },
    };`,
  },
);

async function retained(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("HeapProfiler.collectGarbage");
    return page.evaluate(() => {
      const { instances, lists } = (window as unknown as { probes: Probes })
        .probes;
      return {
        active: instances.filter((ref) => ref.deref()?.aborted === false)
          .length,
        old: instances.filter((ref) => ref.deref()?.aborted).length,
        lists: lists.filter((ref) => ref.deref()).length,
        total: lists.length,
      };
    });
  } finally {
    await cdp.detach();
  }
}

test("switching homes releases unloaded plugin instances", async ({
  page,
  app,
  request,
}) => {
  const workHome = join(app.rootDir, "work-home");
  await mkdir(join(workHome, "sessions"), { recursive: true });
  await writeFile(
    join(workHome, "sessions", "work.jsonl"),
    [
      sessionMetaLine("work", app.projects.alpha, Date.now()),
      responseItemMessageLine("user", "Work home conversation"),
      responseItemMessageLine("assistant", "Work home reply"),
      "",
    ].join("\n"),
  );
  const configUrl = app.baseURL + "/api/codex-deck/config";
  const { revision } = await (await request.get(configUrl)).json();
  const content =
    "[codex_homes.work]\npath = " +
    JSON.stringify(workHome) +
    '\nlabel = "Work"\n';
  expect(
    (await request.post(configUrl, { data: { revision, content } })).ok(),
  ).toBe(true);
  await installPluginPackage(request, app.baseURL, probe, "global");
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  for (let i = 0; i <= 6; i++) {
    const work = i % 2 === 1;
    if (i) {
      await page.getByRole("button", { name: /^Codex home:/ }).click();
      await page
        .getByRole("menuitemradio", { name: work ? /Work/ : /^Main/ })
        .click();
    }
    await ui.selectSession(work ? "Work home conversation" : alpha);
    await expect(
      page.getByText(
        work ? "Work home reply" : "The deployment steps are ready.",
        { exact: true },
      ),
    ).toBeVisible();
    await page.waitForFunction(
      (count) =>
        (window as unknown as { probes?: Probes }).probes?.instances.length ===
        count,
      i + 1,
    );
    const note = page.getByPlaceholder("Plugin note");
    // No hidden panes left over from a different home, even for a global plugin.
    await expect(note).toHaveCount(0);
    if (i === 0) {
      const open = page.getByRole("button", {
        name: "Memory notes",
        exact: true,
      });
      const close = page.getByRole("button", { name: "Hide note" });
      await open.click();
      await note.fill("Keep this while hidden");
      await close.click();
      await expect(note).toBeHidden();
      await open.click();
      await expect(note).toHaveValue("Keep this while hidden");
      await close.click();
    }
  }
  await expect.poll(() => retained(page)).toMatchObject({ active: 1, old: 0 });
});

test("switching sessions and editing drafts releases superseded session lists", async ({
  page,
  app,
  request,
}) => {
  await installPluginPackage(request, app.baseURL, probe);
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  const composer = page.getByPlaceholder("Ask Codex anything...");
  const rounds = 18;
  for (let i = 0; i < rounds; i++) {
    const isBeta = i % 2 === 1;
    await ui.selectSession(isBeta ? beta : alpha);
    if (i >= 2) await expect(composer).toHaveValue("Draft " + (i - 2));
    await composer.fill("Draft " + i);
    await composer.press("ArrowLeft");
    const reply = "Live update " + i;
    await app.appendSessionMessage(
      isBeta ? "beta" : "alpha",
      "assistant",
      reply,
    );
    await expect(page.getByText(reply, { exact: true })).toBeVisible();
  }
  // Allow current, concurrent and startup renders. Old lists used to stay
  // reachable from every selection and every live update.
  await expect
    .poll(async () => (await retained(page)).total)
    .toBeGreaterThanOrEqual(rounds);
  await expect
    .poll(async () => (await retained(page)).lists)
    .toBeLessThanOrEqual(10);
  await composer.press("ArrowUp");
  await expect(composer).toHaveValue(beta);
  await composer.press("ArrowDown");
  await expect(composer).toHaveValue("Draft " + (rounds - 1));
});

test("live replies in one open conversation release earlier renders", async ({
  page,
  app,
  request,
}) => {
  await installPluginPackage(request, app.baseURL, probe);
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await ui.selectSession(alpha);
  const file = join(app.rootDir, "sessions", app.sessions.alpha + ".jsonl");
  const composer = page.getByPlaceholder("Ask Codex anything...");
  const rounds = 24;
  for (let i = 0; i < rounds; i++) {
    await composer.fill("Draft while reading " + i);
    const reply = "Reply in this conversation " + i;
    await appendFile(
      file,
      [
        responseItemMessageLine("user", "Ask question " + i),
        responseItemMessageLine("assistant", reply),
        "",
      ].join("\n"),
    );
    await page.waitForFunction(
      (text) =>
        Array.from(
          document.querySelectorAll("[data-conversation-message] p"),
        ).some((p) => p.textContent === text),
      reply,
    );
  }
  await expect(composer).toHaveValue("Draft while reading " + (rounds - 1));
  await expect
    .poll(async () => (await retained(page)).total)
    .toBeGreaterThanOrEqual(rounds);
  await expect
    .poll(async () => (await retained(page)).lists)
    .toBeLessThanOrEqual(10);
});

test("sending and completing turns releases previous session lists", async ({
  page,
  app,
  request,
}) => {
  await installPluginPackage(request, app.baseURL, probe);
  const ui = new CodexDeckPage(page);
  const sends: { id: string; text: string }[] = [];
  // Sending once per session also exercises the initial save of its mode.
  const sessions = Array.from({ length: 14 }, (_, i) => ({
    sessionId: "44444444-4444-4444-8444-" + (100000000000 + i),
    prompt: "Check release number " + (100 + i),
  }));
  for (const session of sessions) {
    await app.createSession({
      ...session,
      projectKey: "alpha",
      assistantReply: "Ready to review",
    });
  }
  await page.route("**/api/codex/threads/*/messages", async (route) => {
    const id = new URL(route.request().url()).pathname.split("/").at(-2)!;
    const text = route.request().postDataJSON().input[0].text;
    sends.push({ id, text });
    await route.fulfill({ json: { threadId: id, turnId: text } });
  });
  await ui.goto(app.baseURL);
  const composer = page.getByPlaceholder("Ask Codex anything...");
  for (const [i, { sessionId: id, prompt }] of sessions.entries()) {
    await page.getByPlaceholder("Search...").fill(prompt);
    await ui.selectSession(prompt);
    await expect(page.getByText(prompt, { exact: true }).last()).toBeVisible();
    const text = "prompt-" + i;
    await composer.fill(text);
    await composer.press("Enter");
    await expect(composer).toHaveValue("");
    expect(sends[i]).toEqual({ id, text });
    const reply = "Confirmed " + i;
    await appendFile(
      join(app.rootDir, "sessions", id + ".jsonl"),
      [
        eventMsgLine({ type: "task_started", turn_id: text }),
        responseItemMessageLine("user", text),
        responseItemMessageLine("assistant", reply),
        eventMsgLine({ type: "task_complete", turn_id: text }),
        "",
      ].join("\n"),
    );
    await expect(page.getByText(reply, { exact: true })).toBeVisible();
  }
  await expect
    .poll(async () => (await retained(page)).total)
    .toBeGreaterThan(28);
  await expect.poll(async () => (await retained(page)).lists).toBeLessThan(20);
});

async function setPageVisible(page: Page, visible: boolean) {
  await page.evaluate((visible) => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: visible ? "visible" : "hidden",
    });
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: !visible,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  }, visible);
  await page.waitForFunction(
    (visible) =>
      (window as unknown as { probes?: Probes }).probes?.visible === visible,
    visible,
  );
}

test("a split Tasks pane refreshes when the tab becomes visible again", async ({
  page,
  app,
  request,
}) => {
  await installPluginPackage(request, app.baseURL, probe);
  let calls = 0;
  await page.route("**/api/codex/threads/*/agent-threads", async (route) => {
    calls++;
    await route.fulfill({ json: { threads: [] } });
  });
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await ui.selectSession(alpha);
  await page
    .getByRole("button", { name: "Expand right pane", exact: true })
    .click();
  const pane = page.locator(".pane-right");
  await pane.evaluate((element) => (element.style.width = "648px"));
  await pane.getByRole("button", { name: "Split", exact: true }).click();
  const secondary = pane.locator(".right-pane__dock").last();
  await secondary.locator('[data-right-pane-guide-entry="tasks"]').click();
  await expect(
    secondary.getByText("No subagents", { exact: true }),
  ).toBeVisible();
  await expect.poll(() => calls).toBeGreaterThan(0);
  await setPageVisible(page, false);
  const previous = calls;
  await setPageVisible(page, true);
  await expect.poll(() => calls).toBeGreaterThan(previous);
});

test("reconnecting after tab switches catches up without retaining earlier lists", async ({
  page,
  app,
  request,
}) => {
  await installPluginPackage(request, app.baseURL, probe);
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  for (let i = 0; i < 10; i++) {
    const isBeta = i % 2 === 1;
    await ui.selectSession(isBeta ? beta : alpha);
    await expect(
      page.getByText(
        isBeta
          ? "Beta release notes are ready."
          : "The deployment steps are ready.",
        { exact: true },
      ),
    ).toBeVisible();
    await setPageVisible(page, false);
    const reply = "While hidden " + i;
    await app.appendSessionMessage(
      isBeta ? "beta" : "alpha",
      "assistant",
      reply,
    );
    await setPageVisible(page, true);
    await expect(page.getByText(reply, { exact: true })).toBeVisible();
  }
  await expect
    .poll(async () => (await retained(page)).total)
    .toBeGreaterThan(20);
  await expect.poll(async () => (await retained(page)).lists).toBeLessThan(15);
});
