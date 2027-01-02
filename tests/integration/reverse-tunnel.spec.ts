import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { connect, createServer, type Socket } from "node:net";
import { join } from "node:path";
import { provider } from "./helpers/assistant-provider";
import { expect, test } from "./helpers/codex-deck-fixture";
import { CodexDeckPage } from "./pages/codex-deck-page";

// Keep traffic on the test machine while exercising a non-local HTTP origin.
test.use({
  launchOptions: {
    args: [
      "--host-resolver-rules=MAP deck.test 127.0.0.1",
      "--no-proxy-server",
    ],
  },
});

test("a forwarded port stays in browser links while assistant instructions use Deck's listening port", async ({
  app,
  page,
  request,
}) => {
  // Like an SSH tunnel, forward raw TCP without rewriting the browser's Host.
  const sockets = new Set<Socket>();
  const tunnel = createServer((client) => {
    const upstream = connect(Number(new URL(app.baseURL).port), "127.0.0.1");
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on("error", () => socket.destroy());
      socket.on("close", () => {
        sockets.delete(socket);
        client.destroy();
        upstream.destroy();
      });
    }
    client.pipe(upstream).pipe(client);
  });
  const chat = await provider(request, app.baseURL, () => "Updated draft");
  try {
    tunnel.listen(0, "127.0.0.1");
    await once(tunnel, "listening");
    const address = tunnel.address();
    if (!address || typeof address === "string")
      throw new Error("No tunnel port");
    const forwarded = `http://deck.test:${address.port}`;
    const ui = new CodexDeckPage(page);
    await ui.goto(forwarded);
    const docs = await page.evaluate(async () => (await fetch("/doc")).text());
    expect(docs).toContain(forwarded + "/doc/panes/right");
    await ui.selectSession("Review the launch checklist");
    const draft = page.getByPlaceholder("Ask Codex anything...");
    await draft.fill("Change me");
    await page.locator(".deck-ai-composer-button").click();
    const panel = page.getByRole("dialog", { name: "Message draft assistant" });
    await panel.getByLabel("AI destination").selectOption(chat.id);
    await panel.getByLabel("Assistant instructions").click();
    const topic = app.baseURL + "/doc/inputs/message";
    await expect(panel.locator(".deck-ai-info")).toContainText(topic);
    await expect(panel.locator(".deck-ai-info")).not.toContainText(forwarded);
    const input = panel.getByLabel("Message assistant");
    await input.fill("Rewrite");
    await input.press("Enter");
    await expect(draft).toHaveValue("Updated draft");
    expect(chat.received[0][0].content).toContain(topic);
    expect(chat.received[0].at(-1)?.content).toContain(topic);
    expect(JSON.stringify(chat.received)).not.toContain(forwarded);
    expect((await request.get(topic)).ok()).toBe(true);
  } finally {
    chat.close();
    tunnel.close();
    for (const socket of sockets) socket.destroy();
  }
});

test("secondary homes use the parent's CLI port and keep the public origin in proxied docs", async ({
  app,
  request,
}) => {
  const home = join(app.rootDir, "work");
  await mkdir(home);
  const config = app.baseURL + "/api/codex-deck/config";
  const { revision } = await (await request.get(config)).json();
  const content = `[codex_homes.work]\npath = ${JSON.stringify(home)}\n`;
  expect(
    (await request.post(config, { data: { revision, content } })).ok(),
  ).toBe(true);
  const headers = {
    "x-forwarded-host": "deck.example.test",
    "x-forwarded-port": "8443",
    "x-forwarded-proto": "https",
  };
  const context = await request.get(
    app.baseURL + "/api/system/context?codexHome=work",
    { headers },
  );
  expect((await context.json()).localOrigin).toBe(app.baseURL);
  const docs = await request.get(
    app.baseURL + "/doc/panes/right?codexHome=work",
    { headers },
  );
  expect(await docs.text()).toContain(
    "https://deck.example.test:8443/doc/panes?codexHome=work",
  );
});

test("an unavailable address can be retried before starting an assistant session", async ({
  app,
  page,
  request,
}) => {
  const chat = await provider(request, app.baseURL, () => "Ready");
  try {
    let finishLookup!: () => void;
    const pending = new Promise<void>((resolve) => {
      finishLookup = resolve;
    });
    await page.route(
      "**/api/system/context",
      async (route) => {
        await pending;
        await route.fulfill({ status: 503, json: { error: "Unavailable" } });
      },
      { times: 1 },
    );
    await new CodexDeckPage(page).goto(app.baseURL);
    await page.getByRole("button", { name: "Expand right pane" }).click();
    const open = page.getByRole("button", {
      name: "Ask AI about Workspace tools",
    });
    await open.click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("AI destination").selectOption(chat.id);
    const input = dialog.getByLabel("Message assistant");
    await input.fill("What is here?");
    const send = dialog.getByRole("button", { name: "Send", exact: true });
    await expect(dialog.getByText(/Loading the Deck address/)).toBeVisible();
    await expect(send).toBeDisabled();
    finishLookup();
    await expect(
      dialog.getByText(/Could not load the Deck address/),
    ).toBeVisible();
    await expect(send).toBeDisabled();
    await dialog.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(send).toBeEnabled();
    await send.click();
    await expect.poll(() => chat.received.length).toBe(1);
    expect(chat.received[0][0].content).toContain(
      app.baseURL + "/doc/panes/right",
    );

    // An existing conversation already has its preset. A missing address
    // must not stop a regular follow-up or replace the original instructions.
    await expect(dialog.locator(".deck-ai-log")).toContainText("Ready");
    await dialog.getByLabel("Close assistant").click();
    await page.route("**/api/system/context", (route) =>
      route.fulfill({ json: {} }),
    );
    await open.click();
    await expect(dialog.locator(".deck-ai-log")).toContainText("Ready");
    await expect(
      dialog.getByText(/Could not load the Deck address/),
    ).toHaveCount(0);
    await dialog.getByLabel("Assistant instructions").click();
    await expect(
      dialog.getByText(/Could not load the Deck address/),
    ).toBeVisible();
    await input.fill("Tell me more");
    await send.click();
    await expect.poll(() => chat.received.length).toBe(2);
    expect(chat.received[1][0]).toEqual(chat.received[0][0]);
    expect(chat.received[1].at(-1)?.content).toBe("Tell me more");
  } finally {
    chat.close();
  }
});

test("plain HTTP supports copying Markdown and retrying a diff guide", async ({
  app,
  page,
}) => {
  await writeFile(
    join(app.projects.alpha, "sample.md"),
    "```ts\nconst value = 1;\n```\n",
  );
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL.replace("127.0.0.1", "deck.test"));
  await ui.selectSession("Review the launch checklist");
  expect(await page.evaluate(() => window.isSecureContext)).toBe(false);
  await page.getByRole("button", { name: "Expand right pane" }).click();
  const pane = page.locator(".pane-right");
  await pane.locator('[data-right-pane-guide-entry="files"]').click();
  await pane.getByRole("treeitem", { name: "sample.md", exact: true }).click();
  const code = pane.locator(".right-pane-document__code-block");
  await code.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(code.getByRole("button", { name: "Copied" })).toBeVisible();

  const ids: string[] = [];
  await page.route("**/api/diff-guides/start", (route) => {
    ids.push(route.request().postDataJSON().requestId);
    return route.fulfill({
      status: 503,
      json: { error: "Try the guide again" },
    });
  });
  const composer = page.getByPlaceholder("Ask Codex anything...");
  for (let attempt = 1; attempt <= 2; attempt++) {
    await composer.fill("/codex-deck-diff Explain these changes");
    await page.getByRole("button", { name: "Run", exact: true }).click();
    await expect.poll(() => ids.length).toBe(attempt);
    await expect(page.getByText("Try the guide again").first()).toBeVisible();
  }
  expect(ids[0]).toBeTruthy();
  expect(ids[1]).toBe(ids[0]);
});

test("usage retries keep the same attempt ID over plain HTTP", async ({
  app,
  page,
}) => {
  const ids: string[] = [];
  await page.route("**/codex-deck.usage/routes/usage**", (route) => {
    if (route.request().method() === "POST") {
      ids.push(route.request().postDataJSON().idempotencyKey);
      return ids.length === 1
        ? route.fulfill({ status: 503, json: { error: "Unavailable" } })
        : route.fulfill({ json: { outcome: "reset" } });
    }
    return route.fulfill({
      json: {
        rates: { rateLimitResetCredits: { availableCount: 1, credits: [] } },
        errors: [],
      },
    });
  });
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL.replace("127.0.0.1", "deck.test"));
  await ui.selectSession("Review the launch checklist");
  const composer = page.getByPlaceholder("Ask Codex anything...");
  await composer.fill("/usage");
  await composer.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Usage dashboard" });
  await dialog.getByRole("button", { name: "Redeem reset credit" }).click();
  expect(ids).toHaveLength(0);
  const confirm = dialog.getByRole("button", { name: "Confirm redeem" });
  await confirm.click();
  await expect(
    dialog.getByText(/Retry uses the same attempt ID/),
  ).toBeVisible();
  await confirm.click();
  await expect(dialog.getByText("Usage limits reset.")).toBeVisible();
  expect(ids[0]).toBeTruthy();
  expect(ids).toEqual([ids[0], ids[0]]);
});
