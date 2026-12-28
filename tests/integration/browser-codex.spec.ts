import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, expect, test, type BrowserContext } from "@playwright/test";
import {
  bridgeStatus,
  chromiumExecutable,
  EXTENSION_ID,
  freePort,
  repoRoot as root,
  testExtension,
  waitForOwnBridge,
  type TestExtension,
} from "./helpers/browser-extension";

/**
 * The whole browser-use chain with a real Codex: side panel → Codex Deck (the
 * built CLI) → codex app-server → the browser MCP server → bridge → extension
 * → page. Only the model is scripted, by a local Responses API, so the test
 * needs no account and makes no network requests. Needs `codex` on PATH (or
 * CODEX_CLI_PATH) and `pnpm build`.
 */

const ASK =
  "Sign me up on this page as Grace Hopper on the Pro plan, accept the terms, submit, and tell me the message that appears.";

// A 512 px page icon, as some sites serve: the panel must still draw it small.
const BIG_ICON = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect width="512" height="512" rx="96" fill="#111"/><circle cx="200" cy="256" r="90" fill="#fff"/></svg>',
)}`;

const PAGE = `<!doctype html><html><head><title>Join the club</title>
<link rel="icon" href="${BIG_ICON}"></head>
<body style="font-family: sans-serif; padding: 32px 40px; max-width: 520px">
<h1>Join the club</h1><p>Fill in the form below.</p>
<form style="display:grid; gap:10px" onsubmit="event.preventDefault(); document.getElementById('result').textContent = 'Welcome, ' + document.getElementById('name').value + ' (' + document.getElementById('plan').value + ')' + (document.getElementById('terms').checked ? '' : ' (terms not accepted)');">
<label for="name">Your name</label><input id="name" placeholder="Ada Lovelace">
<label for="plan">Plan</label><select id="plan"><option value="free">Free</option><option value="pro">Pro</option></select>
<label><input type="checkbox" id="terms"> I agree to the terms</label>
<button type="submit">Create account</button></form>
<p id="result"></p></body></html>`;

function codexBinary(): string | null {
  if (process.env.CODEX_CLI_PATH) return process.env.CODEX_CLI_PATH;
  const found = spawnSync("which", ["codex"], { encoding: "utf8" });
  return found.status === 0 ? found.stdout.trim() || null : null;
}

type Tool = { name: string; namespace?: string };
type Body = { tools?: any[]; input?: any[] };

/** How Codex named an MCP tool for the model (MCP tools sit in a namespace). */
function findTool(body: Body, name: string): Tool {
  for (const tool of body.tools ?? []) {
    for (const inner of Array.isArray(tool.tools) ? tool.tools : [tool])
      if (inner.name === name)
        return inner === tool ? { name } : { name, namespace: tool.name };
  }
  throw new Error(`Codex did not offer ${name} to the model`);
}

const outputText = (output: unknown): string =>
  typeof output === "string"
    ? output
    : Array.isArray(output)
      ? output.map((part) => part?.text ?? "").join("\n")
      : "";

/** A scripted model: read the page, fill the form, read it again, answer. */
function scriptedModel() {
  let seq = 0;
  const sawContext: boolean[] = [];
  /** Every user message Codex sent the model, as the model saw it. */
  const userTexts: string[] = [];
  const message = (text: string) => {
    const id = `msg_${++seq}`;
    return [
      {
        type: "response.output_item.done",
        item: {
          type: "message",
          role: "assistant",
          id,
          content: [{ type: "output_text", text }],
        },
      },
    ];
  };
  const call = (tool: Tool, args: Record<string, unknown>) => {
    const n = ++seq;
    return [
      {
        type: "response.output_item.done",
        item: {
          type: "function_call",
          id: `fc_${n}`,
          call_id: `call_${n}`,
          ...tool,
          arguments: JSON.stringify(args),
        },
      },
    ];
  };
  const decide = (body: Body) => {
    const input = body.input ?? [];
    const user = input
      .filter((item) => item.type === "message" && item.role === "user")
      .map((item) =>
        (item.content ?? []).map((part: any) => part.text ?? "").join(""),
      )
      .join("\n");
    if (user) userTexts.push(user);
    if (user.includes("heading of this page"))
      return message("The heading is “Join the club”.");
    if (!user.includes("Grace Hopper")) return message("OK.");
    sawContext.push(user.includes("<browser_context>"));
    const calls = input.filter((item) => item.type === "function_call").length;
    const outputs = input
      .filter((item) => item.type === "function_call_output")
      .map((item) => outputText(item.output));
    const ref = (pattern: RegExp) => pattern.exec(outputs[0] ?? "")?.[1];
    switch (calls) {
      case 0:
        return [
          ...message("I'll read the page first."),
          ...call(findTool(body, "browser_snapshot"), {}),
        ];
      case 1:
        return call(findTool(body, "browser_type"), {
          ref: ref(/textbox "Your name" \[ref=(e\d+)\]/),
          text: "Grace Hopper",
        });
      case 2:
        return call(findTool(body, "browser_select_option"), {
          ref: ref(/combobox "Plan" \[ref=(e\d+)\]/),
          values: ["Pro"],
        });
      case 3:
        return call(findTool(body, "browser_click"), {
          ref: ref(/checkbox "I agree to the terms" \[ref=(e\d+)\]/),
        });
      case 4:
        return call(findTool(body, "browser_click"), {
          ref: ref(/button "Create account" \[ref=(e\d+)\]/),
        });
      case 5:
        return call(findTool(body, "browser_snapshot"), {});
      default: {
        const result = /Welcome, [^"\n]+/.exec(outputs.at(-1) ?? "")?.[0];
        return message(
          result
            ? `Done — you're signed up. The page now says **${result}**.`
            : "I couldn't find a confirmation.",
        );
      }
    }
  };
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    if (request.method === "GET") {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ data: [], models: [] }));
      return;
    }
    if (!request.url?.endsWith("/responses")) {
      response.writeHead(404).end();
      return;
    }
    const id = `resp_${++seq}`;
    const events = [
      { type: "response.created", response: { id } },
      ...decide(JSON.parse(raw || "{}")),
      {
        type: "response.completed",
        response: {
          id,
          usage: {
            input_tokens: 1,
            input_tokens_details: null,
            output_tokens: 1,
            output_tokens_details: null,
            total_tokens: 2,
          },
        },
      },
    ];
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const event of events)
      response.write(
        `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
      );
    response.end();
  });
  return { server, sawContext, userTexts };
}

const codex = codexBinary();
let context: BrowserContext;
let model: ReturnType<typeof scriptedModel>;
let site: Server;
let siteUrl = "";
let extension: TestExtension;
let workDir = "";
let deckBase = "";
const children: ChildProcess[] = [];
const dirs: string[] = [];

test.describe.configure({ mode: "serial" });
test.setTimeout(150_000);

test.beforeAll(async () => {
  test.skip(!codex, "Needs the codex CLI on PATH or CODEX_CLI_PATH.");
  test.skip(
    !existsSync(join(root, "dist", "index.js")),
    "Run `pnpm build` first.",
  );
  extension = await testExtension();
  const [home, state, work, profile] = ["home", "state", "work", "profile"].map(
    (name) => mkdtempSync(join(tmpdir(), `codex-deck-browser-codex-${name}-`)),
  ) as [string, string, string, string];
  dirs.push(home, state, work, profile);
  workDir = work;

  model = scriptedModel();
  await new Promise<void>((resolve) =>
    model.server.listen(0, "127.0.0.1", resolve),
  );
  const modelAddress = model.server.address();
  const modelPort =
    typeof modelAddress === "object" && modelAddress ? modelAddress.port : 0;
  writeFileSync(
    join(home, "config.toml"),
    [
      'model = "gpt-5"',
      'model_provider = "scripted"',
      "",
      "[model_providers.scripted]",
      'name = "Scripted test model"',
      `base_url = "http://127.0.0.1:${modelPort}/v1"`,
      'wire_api = "responses"',
      "requires_openai_auth = false",
      "stream_max_retries = 0",
      "request_max_retries = 0",
      "",
      "[mcp_servers.codex-deck-browser]",
      `command = ${JSON.stringify(process.execPath)}`,
      `args = [${JSON.stringify(join(root, "browser-control", "mcp.mjs"))}]`,
      "startup_timeout_sec = 20",
      `env = { CODEX_DECK_BROWSER_STATE_DIR = ${JSON.stringify(state)}, CODEX_DECK_BROWSER_PORT = "${extension.port}" }`,
      "",
    ].join("\n"),
  );

  site = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end(PAGE);
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  const siteAddress = site.address();
  siteUrl = `http://127.0.0.1:${typeof siteAddress === "object" && siteAddress ? siteAddress.port : 0}/`;

  const deckPort = await freePort();
  const deckUrl = `http://127.0.0.1:${deckPort}`;
  deckBase = deckUrl;
  writeFileSync(
    join(state, "deck.json"),
    JSON.stringify({ url: deckUrl, defaultCwd: work }),
  );
  const env = {
    ...process.env,
    ...extension.env,
    CODEX_DECK_BROWSER_STATE_DIR: state,
    CODEX_CLI_PATH: codex!,
  };
  const bridge = spawn(
    process.execPath,
    [join(root, "browser-control", "bridge.mjs")],
    { env, stdio: "ignore" },
  );
  children.push(bridge);
  await waitForOwnBridge(bridge.pid, extension.port);
  children.push(
    spawn(
      process.execPath,
      [
        join(root, "dist", "index.js"),
        "--port",
        String(deckPort),
        "--local-only",
        "--dir",
        home,
        "--no-open",
      ],
      { env, cwd: work, stdio: "ignore" },
    ),
  );
  await expect
    .poll(
      () =>
        fetch(`${deckUrl}/api/system/context`)
          .then((response) => response.ok)
          .catch(() => false),
      { timeout: 30_000 },
    )
    .toBe(true);

  context = await chromium.launchPersistentContext(profile, {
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
  await Promise.all(
    children.map(
      (child) =>
        new Promise<void>((resolve) => {
          if (child.exitCode !== null || child.signalCode !== null)
            return resolve();
          child.once("exit", () => resolve());
          child.kill();
        }),
    ),
  );
  site?.close();
  model?.server.close();
  // Codex may still be writing its state while it shuts down.
  for (const directory of dirs)
    rmSync(directory, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 200,
    });
});

test("Codex fills a form from the side panel through the browser MCP", async () => {
  const shots = process.env.CODEX_DECK_TEST_SHOTS;
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto(siteUrl);
  await expect
    .poll(
      async () => (await bridgeStatus(extension.port))?.extensionConnected,
      {
        timeout: 20_000,
      },
    )
    .toBe(true);

  // The panel in its own window, so the page stays the active tab it reads.
  const worker =
    context.serviceWorkers()[0] ??
    (await context.waitForEvent("serviceworker"));
  // This test drives the compact chat (the panel shows Codex Deck by default).
  await worker.evaluate(() => chrome.storage.local.set({ panelView: "chat" }));
  const opened = context.waitForEvent("page");
  await worker.evaluate(
    (url) => chrome.windows.create({ url, type: "popup" }),
    `chrome-extension://${EXTENSION_ID}/sidepanel.html`,
  );
  const panel = await opened;
  await panel.setViewportSize({ width: 400, height: 720 });
  // An extension popup can take its language from Edge before Playwright
  // applies the context locale. Check the panel in either supported language.
  await expect(panel.getByText(/^(Connected|已连接)$/)).toBeVisible({
    timeout: 20_000,
  });
  // The composer offers the page Codex will work on, with its icon kept small.
  await expect(panel.getByText("Join the club").first()).toBeVisible();
  const icon = panel.locator(".context-chip :is(img, .favicon-fallback)");
  await expect(icon).toBeVisible({ timeout: 10_000 });
  const box = await icon.boundingBox();
  expect(box?.width).toBeLessThanOrEqual(16);
  expect(box?.height).toBeLessThanOrEqual(16);
  if (shots)
    await panel.screenshot({ path: join(shots, "codex-panel-composer.png") });

  await panel.getByRole("textbox").fill(ASK);
  await panel.keyboard.press("Enter");
  await expect(page.locator("#result")).toHaveText(
    "Welcome, Grace Hopper (pro)",
    { timeout: 90_000 },
  );
  if (shots) await page.screenshot({ path: join(shots, "codex-page.png") });
  await expect(panel.locator(".answer").last()).toContainText(
    "Welcome, Grace Hopper (pro)",
    { timeout: 30_000 },
  );
  await expect(
    panel.getByRole("button", { name: /^(Stop|停止)$/ }),
  ).toBeHidden();

  // The finished steps fold away; each one says what Codex did on the page.
  const steps = panel.getByRole("button", { name: /6 (steps|个步骤)/ });
  await expect(steps).toHaveAttribute("aria-expanded", "false");
  await steps.click();
  for (const label of [
    "Read the page",
    'Typed “Grace Hopper” into textbox "Your name"',
    'Selected Pro in combobox "Plan"',
    'Clicked checkbox "I agree to the terms"',
    'Clicked button "Create account"',
  ])
    await expect(panel.getByText(label, { exact: true }).first()).toBeVisible();
  if (shots) await panel.screenshot({ path: join(shots, "codex-panel.png") });

  // The side panel sent the page along with the request.
  expect(model.sawContext.length).toBeGreaterThan(0);
  expect(model.sawContext.every(Boolean)).toBe(true);
  await panel.close();
});

test("the side panel shows Codex Deck itself and sends the page along", async () => {
  const shots = process.env.CODEX_DECK_TEST_SHOTS;
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto(siteUrl);
  const worker =
    context.serviceWorkers()[0] ??
    (await context.waitForEvent("serviceworker"));
  await worker.evaluate(() => chrome.storage.local.set({ panelView: "deck" }));
  const opened = context.waitForEvent("page");
  await worker.evaluate(
    (url) => chrome.windows.create({ url, type: "popup" }),
    `chrome-extension://${EXTENSION_ID}/sidepanel.html`,
  );
  const panel = await opened;
  await panel.setViewportSize({ width: 400, height: 760 });

  // Codex Deck in the panel, laid out for the narrow width: the session list
  // starts folded into its rail.
  const deck = panel.frameLocator("iframe.deck-frame");
  await expect(
    deck.getByRole("button", { name: "Expand left pane" }),
  ).toBeVisible({ timeout: 30_000 });
  await deck.getByRole("button", { name: "New session" }).first().click();
  await deck
    .getByRole("button", { name: "Choose project", exact: true })
    .click();
  const dialog = deck.getByRole("dialog", { name: "Choose project" });
  await dialog.getByRole("combobox", { name: "Project path" }).fill(workDir);
  await dialog.getByRole("button", { name: "Use project" }).click();

  // Its composer offers the tab the user is looking at, icon kept small.
  const chip = deck.getByTestId("browser-page-chip");
  await expect(chip).toContainText("Join the club", { timeout: 15_000 });
  const icon = await chip.locator("img, svg").first().boundingBox();
  expect(icon?.width).toBeLessThanOrEqual(16);
  if (shots) await panel.screenshot({ path: join(shots, "deck-panel.png") });

  const composer = deck.getByPlaceholder("Ask Codex anything...");
  await composer.fill("What is the heading of this page?");
  await composer.press("Enter");

  // Codex got the page with the question; Codex Deck shows it as a tag.
  await expect
    .poll(
      () =>
        model.userTexts.some(
          (text) =>
            text.includes("What is the heading of this page?") &&
            text.includes("<browser_context>") &&
            text.includes('"Join the club"'),
        ),
      { timeout: 60_000 },
    )
    .toBe(true);
  await expect(deck.getByText("The heading is “Join the club”.")).toBeVisible({
    timeout: 30_000,
  });
  await expect(
    deck.getByRole("link", { name: "Join the club" }).first(),
  ).toBeVisible();
  await expect(deck.getByText("<browser_context>")).toHaveCount(0);
  if (shots)
    await panel.screenshot({ path: join(shots, "deck-panel-answer.png") });

  // Codex Deck lets only itself and this extension frame it.
  const policy = (await fetch(`${deckBase}/`)).headers.get(
    "content-security-policy",
  );
  expect(policy).toBe(
    `frame-ancestors 'self' chrome-extension://${EXTENSION_ID}`,
  );
});
