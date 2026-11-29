import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { chromium, expect, test, type BrowserContext } from "@playwright/test";
import {
  assertNoOtherBridge,
  chromiumExecutable,
  EXTENSION_ID,
  extensionDir,
  repoRoot as root,
  waitForOwnBridge,
} from "./helpers/browser-extension";

/**
 * End to end: the built Codex Deck Browser extension in Chromium, the real
 * bridge daemon and the real MCP server, driving a local test page.
 */

const PAGE = `<!doctype html>
<html><head><title>Signup test</title></head>
<body style="font-family: sans-serif; padding: 40px">
  <h1>Join the club</h1>
  <p>Fill in the form below.</p>
  <form id="form" onsubmit="event.preventDefault(); document.getElementById('result').textContent = 'Welcome, ' + document.getElementById('name').value + ' (' + document.getElementById('plan').value + ')';">
    <label for="name">Your name</label>
    <input id="name" placeholder="Ada Lovelace">
    <label for="plan">Plan</label>
    <select id="plan"><option value="free">Free</option><option value="pro">Pro</option></select>
    <label><input type="checkbox" id="terms"> I agree</label>
    <button type="submit">Create account</button>
  </form>
  <div id="result"></div>
  <a href="/second">Second page</a>
</body></html>`;

class McpClient {
  private nextId = 1;
  private pending = new Map<number, (value: any) => void>();
  constructor(private child: ChildProcessWithoutNullStreams) {
    createInterface({ input: child.stdout }).on("line", (line) => {
      const message = JSON.parse(line);
      this.pending.get(message.id)?.(message);
      this.pending.delete(message.id);
    });
  }
  request(method: string, params: unknown = {}): Promise<any> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
      );
    });
  }
  async call(name: string, args: Record<string, unknown> = {}) {
    const reply = await this.request("tools/call", { name, arguments: args });
    const text = (reply.result?.content ?? [])
      .filter((c: any) => c.type === "text")
      .map((c: any) => c.text)
      .join("\n");
    return {
      text,
      isError: reply.result?.isError === true,
      content: reply.result?.content ?? [],
    };
  }
}

let context: BrowserContext;
let site: Server;
let siteUrl = "";
let mcp: ChildProcessWithoutNullStreams;
let client: McpClient;
let bridge: ChildProcessWithoutNullStreams;
let stateDir = "";
let profileDir = "";

test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);

test.beforeAll(async () => {
  test.skip(
    !existsSync(join(extensionDir, "manifest.json")),
    "Run `node browser-extension/build.mjs` first.",
  );
  stateDir = mkdtempSync(join(tmpdir(), "codex-deck-browser-state-"));
  profileDir = mkdtempSync(join(tmpdir(), "codex-deck-browser-profile-"));
  const env = { ...process.env, CODEX_DECK_BROWSER_STATE_DIR: stateDir };

  site = createServer((request, response) => {
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end(
      request.url === "/second"
        ? "<title>Second</title><h1>Second page</h1>"
        : PAGE,
    );
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  const address = site.address();
  siteUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/`;

  await assertNoOtherBridge();
  bridge = spawn(
    process.execPath,
    [join(root, "browser-control", "bridge.mjs")],
    { env },
  );
  await waitForOwnBridge(bridge.pid);

  context = await chromium.launchPersistentContext(profileDir, {
    channel: "chromium",
    executablePath: chromiumExecutable(),
    headless: true,
    args: [
      `--disable-extensions-except=${extensionDir}`,
      `--load-extension=${extensionDir}`,
    ],
  });
  // The extension connects to the bridge by itself.
  await expect
    .poll(
      async () =>
        (await fetch("http://127.0.0.1:17860/status").then((r) => r.json()))
          .extensionConnected,
      { timeout: 20_000 },
    )
    .toBe(true);

  mcp = spawn(process.execPath, [join(root, "browser-control", "mcp.mjs")], {
    env,
  });
  client = new McpClient(mcp);
  await client.request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "0" },
  });
});

test.afterAll(async () => {
  mcp?.kill();
  await context?.close();
  bridge?.kill();
  site?.close();
  for (const directory of [stateDir, profileDir])
    if (directory) rmSync(directory, { recursive: true, force: true });
});

test("lists the tools", async () => {
  const reply = await client.request("tools/list");
  const names = reply.result.tools.map((tool: { name: string }) => tool.name);
  expect(names).toContain("browser_snapshot");
  expect(names).toContain("browser_click");
  expect(
    reply.result.tools.find((tool: any) => tool.name === "browser_snapshot")
      .annotations.readOnlyHint,
  ).toBe(true);
});

test("reads, fills and submits a form with the agent cursor", async () => {
  const page = await context.newPage();
  await page.goto(siteUrl);
  await page.bringToFront();

  const snapshot = await client.call("browser_snapshot");
  expect(snapshot.isError).toBe(false);
  expect(snapshot.text).toContain("Title: Signup test");
  expect(snapshot.text).toContain('heading "Join the club" [level=1]');
  const ref = (pattern: RegExp) => pattern.exec(snapshot.text)?.[1] ?? "";
  const name = ref(/textbox "Your name" \[ref=(e\d+)\]/);
  const plan = ref(/combobox "Plan" \[ref=(e\d+)\]/);
  const terms = ref(/checkbox "I agree" \[ref=(e\d+)\]/);
  const submit = ref(/button "Create account" \[ref=(e\d+)\]/);
  expect([name, plan, terms, submit].every(Boolean)).toBe(true);

  expect(
    (await client.call("browser_type", { ref: name, text: "Grace Hopper" }))
      .text,
  ).toContain("Typed 12 characters");
  await expect(page.locator("#name")).toHaveValue("Grace Hopper");
  // The overlay is drawn in the page while Codex works.
  expect(
    await page.evaluate(() => !!document.querySelector("codex-deck-agent")),
  ).toBe(true);

  expect(
    (await client.call("browser_select_option", { ref: plan, values: ["Pro"] }))
      .text,
  ).toContain("Selected Pro");
  await expect(page.locator("#plan")).toHaveValue("pro");
  await client.call("browser_click", { ref: terms });
  await expect(page.locator("#terms")).toBeChecked();
  const clicked = await client.call("browser_click", { ref: submit });
  expect(clicked.text).toContain('Clicked button "Create account"');
  await expect(page.locator("#result")).toHaveText(
    "Welcome, Grace Hopper (pro)",
  );
  // The pointer, glow and "Codex is working" pill stay up for a moment after an action.
  if (process.env.CODEX_DECK_TEST_SHOTS)
    await page.screenshot({
      path: join(process.env.CODEX_DECK_TEST_SHOTS, "page-overlay.png"),
    });

  const after = await client.call("browser_snapshot");
  expect(after.text).toContain("Welcome, Grace Hopper (pro)");
  expect(after.text).toContain('value="Grace Hopper"');

  const shot = await client.call("browser_screenshot");
  expect(
    shot.content.some(
      (item: any) => item.type === "image" && item.data.length > 1000,
    ),
  ).toBe(true);
});

test("opens background tabs in the Codex group and navigates", async () => {
  const opened = await client.call("browser_open_tab", {
    url: `${siteUrl}second`,
  });
  expect(opened.isError).toBe(false);
  expect(opened.text).toContain("Second");
  const tabs = await client.call("browser_tabs");
  expect(tabs.text).toMatch(
    /Second — http:\/\/127\.0\.0\.1:\d+\/second \(current, grouped\)/,
  );
  const id = Number(/\[(\d+)\] Second/.exec(tabs.text)?.[1]);
  expect(
    (await client.call("browser_close_tab", { tab_id: id })).text,
  ).toContain("Closed tab");
});

test("refuses unsafe URLs and stops when the user presses Stop", async () => {
  expect(
    (await client.call("browser_navigate", { url: "javascript:alert(1)" }))
      .isError,
  ).toBe(true);
  const page = context
    .pages()
    .find((candidate) => candidate.url() === siteUrl)!;
  await page.bringToFront();
  const snapshot = await client.call("browser_snapshot");
  const submit =
    /button "Create account" \[ref=(e\d+)\]/.exec(snapshot.text)?.[1] ?? "";
  // Stop (the in-page button or the side panel) blocks actions until the user sends again.
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${EXTENSION_ID}/sidepanel.html`);
  await panel.evaluate(() => chrome.runtime.sendMessage({ type: "stop" }));
  const blocked = await client.call("browser_click", { ref: submit });
  expect(blocked.isError).toBe(true);
  expect(blocked.text).toContain("pressed Stop");
  // Reading still works while stopped.
  expect((await client.call("browser_snapshot")).isError).toBe(false);
  await panel.evaluate(() => chrome.runtime.sendMessage({ type: "resume" }));
  expect((await client.call("browser_click", { ref: submit })).isError).toBe(
    false,
  );
  if (process.env.CODEX_DECK_TEST_SHOTS) {
    await panel.setViewportSize({ width: 420, height: 760 });
    await panel.waitForTimeout(800);
    await panel.screenshot({
      path: join(process.env.CODEX_DECK_TEST_SHOTS, "sidepanel.png"),
    });
  }
  await panel.close();
});

test("the bridge refuses web pages", async () => {
  const page = await context.newPage();
  await page.goto(siteUrl);
  const result = await page.evaluate(async () => {
    const status = await fetch("http://127.0.0.1:17860/status")
      .then((r) => r.status)
      .catch(() => "blocked");
    const socket = await new Promise<string>((resolve) => {
      const ws = new WebSocket("ws://127.0.0.1:17860/extension");
      ws.onopen = () => resolve("open");
      ws.onerror = () => resolve("refused");
    });
    return { status, socket };
  });
  expect(result.status === 403 || result.status === "blocked").toBe(true);
  expect(result.socket).toBe("refused");
});
