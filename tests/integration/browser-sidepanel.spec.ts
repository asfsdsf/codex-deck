import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, expect, test, type BrowserContext } from "@playwright/test";
import {
  bridgeStatus,
  chromiumExecutable,
  EXTENSION_ID,
  repoRoot as root,
  testExtension,
  waitForOwnBridge,
} from "./helpers/browser-extension";

/**
 * The side panel chat against a scripted Codex Deck API: a full turn with
 * steps, an approval and a markdown answer. No real Codex involved.
 */

/** A tiny stand-in for Codex Deck's session API. */
function fakeDeck() {
  const sent: string[] = [];
  let generating = false;
  let approval = false;
  const messages: unknown[] = [];
  const turn = "turn-1";
  const add = (message: Record<string, unknown>) =>
    messages.push({ turnId: turn, sequence: messages.length + 1, ...message });
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const url = request.url ?? "";
    const json = (value: unknown) => {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify(value));
    };
    if (url === "/api/system/context") return json({ hostname: "test" });
    if (url === "/api/codex/threads" && request.method === "POST")
      return json({ threadId: "thread-1" });
    if (
      url === "/api/codex/threads/thread-1/messages" &&
      request.method === "POST"
    ) {
      const text = JSON.parse(body).text as string;
      sent.push(text);
      generating = true;
      add({ type: "user", message: { role: "user", content: text } });
      setTimeout(
        () =>
          add({
            type: "assistant",
            message: {
              role: "assistant",
              phase: "commentary",
              content: [{ type: "text", text: "I'll read the page first." }],
            },
          }),
        150,
      );
      setTimeout(
        () =>
          add({
            type: "assistant",
            message: {
              role: "assistant",
              content: [
                {
                  type: "tool_use",
                  id: "c1",
                  name: "browser_snapshot",
                  input: { tab_id: 1 },
                },
                {
                  type: "tool_result",
                  tool_use_id: "c1",
                  content: [{ type: "text", text: "Tab 1\nTitle: Signup" }],
                },
                {
                  type: "tool_use",
                  id: "c2",
                  name: "browser_click",
                  input: { ref: "e4" },
                },
              ],
            },
          }),
        300,
      );
      setTimeout(() => (approval = true), 400);
      return json({ ok: true });
    }
    if (url === "/api/codex/threads/thread-1/state")
      return json({
        isGenerating: generating,
        activeTurnId: generating ? turn : null,
      });
    if (url === "/api/conversation/thread-1/messages")
      return json({ messages });
    if (url === "/api/codex/threads/thread-1/requests/approvals")
      return json({
        requests: approval
          ? [
              {
                requestId: "r1",
                kind: "commandExecution",
                reason: "Check the page title from the terminal",
                command: "curl -s https://example.com | head -1",
                cwd: "/tmp",
                availableDecisions: [
                  { id: "accept", label: "Allow once", description: "" },
                  { id: "decline", label: "Deny", description: "" },
                ],
              },
            ]
          : [],
      });
    if (url === "/api/codex/threads/thread-1/requests/approvals/r1/respond") {
      approval = false;
      setTimeout(() => {
        add({
          type: "assistant",
          message: {
            role: "assistant",
            content: [
              {
                type: "tool_result",
                tool_use_id: "c2",
                // Real Codex sends a timing header as its own part before MCP tool output.
                content: [
                  { type: "text", text: "Wall time: 0.6404 seconds\nOutput:" },
                  {
                    type: "text",
                    text: 'Clicked button "Create account". Tab 1: "Welcome"',
                  },
                ],
              },
            ],
          },
        });
        add({
          type: "assistant",
          message: {
            role: "assistant",
            phase: "final_answer",
            content: [
              {
                type: "text",
                text: "**Done.** I created the account.\n\n| Field | Value |\n| --- | --- |\n| Name | Grace Hopper |\n| Plan | Pro |\n\nYou can now [sign in](https://example.com).",
              },
            ],
          },
        });
        add({ type: "task_complete" });
        generating = false;
      }, 200);
      return json({ ok: true });
    }
    if (url.endsWith("/interrupt")) {
      generating = false;
      add({ type: "turn_aborted" });
      return json({ ok: true });
    }
    response.writeHead(404).end();
  });
  return { server, sent };
}

let context: BrowserContext;
let deck: ReturnType<typeof fakeDeck>;
let bridge: ChildProcessWithoutNullStreams;
let stateDir = "";
let profileDir = "";
let deckUrl = "";

test.describe.configure({ mode: "serial" });
test.setTimeout(90_000);

test.beforeAll(async () => {
  const extension = await testExtension();
  stateDir = mkdtempSync(join(tmpdir(), "codex-deck-panel-state-"));
  profileDir = mkdtempSync(join(tmpdir(), "codex-deck-panel-profile-"));
  deck = fakeDeck();
  await new Promise<void>((resolve) =>
    deck.server.listen(0, "127.0.0.1", resolve),
  );
  const address = deck.server.address();
  deckUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  writeFileSync(
    join(stateDir, "deck.json"),
    JSON.stringify({ url: deckUrl, defaultCwd: tmpdir() }),
  );
  bridge = spawn(
    process.execPath,
    [join(root, "browser-control", "bridge.mjs")],
    {
      env: {
        ...process.env,
        ...extension.env,
        CODEX_DECK_BROWSER_STATE_DIR: stateDir,
      },
    },
  );
  await waitForOwnBridge(bridge.pid, extension.port);
  await expect
    .poll(async () => (await bridgeStatus(extension.port))?.deck?.url, {
      timeout: 10_000,
    })
    .toBe(deckUrl);
  context = await chromium.launchPersistentContext(profileDir, {
    channel: "chromium",
    executablePath: chromiumExecutable(),
    headless: true,
    colorScheme:
      (process.env.CODEX_DECK_TEST_SCHEME as "light" | "dark") ?? "light",
    args: [
      `--disable-extensions-except=${extension.dir}`,
      `--load-extension=${extension.dir}`,
    ],
  });
});

test.afterAll(async () => {
  await context?.close();
  bridge?.kill();
  deck?.server.close();
  for (const directory of [stateDir, profileDir])
    if (directory) rmSync(directory, { recursive: true, force: true });
});

test("chats with Codex, shows steps and approvals, and renders the answer", async () => {
  const shots = process.env.CODEX_DECK_TEST_SHOTS;
  // This spec drives the compact chat (the panel shows Codex Deck by default).
  const worker =
    context.serviceWorkers()[0] ??
    (await context.waitForEvent("serviceworker"));
  await worker.evaluate(() => chrome.storage.local.set({ panelView: "chat" }));
  const panel = await context.newPage();
  await panel.setViewportSize({ width: 400, height: 760 });
  await panel.goto(`chrome-extension://${EXTENSION_ID}/sidepanel.html`);
  // An extension popup can take its language from Edge before Playwright
  // applies the context locale. Check the panel in either supported language.
  await expect(panel.getByText(/^(Connected|已连接)$/)).toBeVisible({
    timeout: 15_000,
  });
  await expect(
    panel.getByText(
      /^(What can I do on this page\?|我能在这个页面帮你做什么？)$/,
    ),
  ).toBeVisible();
  if (shots) await panel.screenshot({ path: join(shots, "panel-empty.png") });

  await panel
    .getByRole("textbox")
    .fill("Create an account for Grace Hopper on the Pro plan");
  await panel.keyboard.press("Enter");
  await expect(panel.locator(".user-bubble")).toHaveText(
    "Create an account for Grace Hopper on the Pro plan",
  );
  await expect(panel.getByText("Read the page", { exact: true })).toBeVisible({
    timeout: 10_000,
  });
  await expect(
    panel.getByText(/^Codex (wants to run a command|想要运行命令)$/),
  ).toBeVisible({
    timeout: 10_000,
  });
  await expect(
    panel.getByRole("button", { name: /^(Stop|停止)$/ }),
  ).toBeVisible();
  if (shots) await panel.screenshot({ path: join(shots, "panel-working.png") });

  await panel.getByRole("button", { name: "Allow once" }).click();
  await expect(panel.locator(".answer table")).toBeVisible({ timeout: 10_000 });
  // Finished steps fold into a summary; expanding shows what each one did.
  await expect(
    panel.getByRole("button", { name: /2 (steps|个步骤)/ }),
  ).toHaveAttribute("aria-expanded", "false");
  if (shots) await panel.screenshot({ path: join(shots, "panel-done.png") });
  await panel.getByRole("button", { name: /2 (steps|个步骤)/ }).click();
  await expect(
    panel.getByText('Clicked button "Create account"'),
  ).toBeVisible();
  await expect(panel.getByRole("link", { name: "sign in" })).toHaveAttribute(
    "target",
    "_blank",
  );
  await expect(
    panel.getByRole("button", { name: /^(Send|发送)$/ }),
  ).toBeVisible();
  if (shots) await panel.screenshot({ path: join(shots, "panel-done.png") });

  expect(deck.sent).toHaveLength(1);
  expect(deck.sent[0]).toBe(
    "Create an account for Grace Hopper on the Pro plan",
  );
});
