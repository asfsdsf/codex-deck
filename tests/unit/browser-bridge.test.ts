import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import WebSocket from "ws";

const EXTENSION_ORIGIN = "chrome-extension://chmieadiakpljdbkbfhibpiojminjidg";

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        resolve(typeof address === "object" && address ? address.port : 0),
      );
    });
  });
}

function open(
  url: string,
  options: WebSocket.ClientOptions = {},
): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, options);
    socket.once("open", () => resolve(socket));
    socket.once("error", reject);
    socket.once("unexpected-response", (_request, response) =>
      reject(new Error(`HTTP ${response.statusCode}`)),
    );
  });
}

const next = (socket: WebSocket) =>
  new Promise<any>((resolve) =>
    socket.once("message", (raw) => resolve(JSON.parse(String(raw)))),
  );

test("the bridge only serves the extension and token holders, and routes requests", async (t) => {
  const port = await freePort();
  const state = mkdtempSync(join(tmpdir(), "codex-deck-bridge-test-"));
  const home = mkdtempSync(join(tmpdir(), "codex-deck-bridge-home-"));
  process.env.CODEX_DECK_BROWSER_STATE_DIR = state;
  process.env.HOME = home;
  if (process.platform === "win32") process.env.USERPROFILE = home;
  const { createBridge } = await import("../../browser-control/bridge.mjs");
  const { readOrCreateToken } =
    await import("../../browser-control/protocol.mjs");
  const bridge = createBridge({ port, host: "127.0.0.1" });
  await bridge.listen();
  t.after(() => {
    bridge.close();
    rmSync(state, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${port}`;

  const plain = await fetch(`${base}/status`).then((response) =>
    response.json(),
  );
  assert.equal(plain.service, "codex-deck-browser-bridge");
  assert.equal(plain.extensionConnected, false);
  assert.equal(
    (
      await fetch(`${base}/status`, {
        headers: { Origin: "https://evil.example" },
      })
    ).status,
    403,
  );
  const fromExtension = await fetch(`${base}/status`, {
    headers: { Origin: EXTENSION_ORIGIN },
  });
  assert.equal(
    fromExtension.headers.get("access-control-allow-origin"),
    EXTENSION_ORIGIN,
  );

  await assert.rejects(
    open(`ws://127.0.0.1:${port}/extension`, {
      origin: "https://evil.example",
    }),
    /403/,
  );
  await assert.rejects(open(`ws://127.0.0.1:${port}/client`), /401/);
  await assert.rejects(
    open(`ws://127.0.0.1:${port}/client?token=wrong`),
    /401/,
  );

  const token = readOrCreateToken();
  const client = await open(`ws://127.0.0.1:${port}/client`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  t.after(() => client.close());

  // No browser yet.
  client.send(
    JSON.stringify({ id: 1, method: "tool", params: { name: "browser_tabs" } }),
  );
  assert.equal((await next(client)).error.code, "unavailable");

  const extension = await open(`ws://127.0.0.1:${port}/extension`, {
    origin: EXTENSION_ORIGIN,
  });
  t.after(() => extension.close());
  extension.send(
    JSON.stringify({ type: "hello", browser: "Chrome", version: "1.0.0" }),
  );
  assert.equal((await next(extension)).type, "welcome");
  const status = await fetch(`${base}/status`).then((response) =>
    response.json(),
  );
  assert.deepEqual(
    status.extensions.map((entry: any) => entry.browser),
    ["Chrome"],
  );

  client.send(
    JSON.stringify({
      id: "a",
      method: "tool",
      params: { name: "browser_tabs", arguments: {} },
    }),
  );
  const forwarded = await next(extension);
  assert.equal(forwarded.type, "request");
  assert.equal(forwarded.method, "tool");
  assert.deepEqual(forwarded.params, { name: "browser_tabs", arguments: {} });
  extension.send(
    JSON.stringify({
      type: "response",
      id: forwarded.id,
      result: { text: "Open tabs: none" },
    }),
  );
  assert.deepEqual(await next(client), {
    id: "a",
    result: { text: "Open tabs: none" },
  });

  // The helper's Browser switch turns browser control off.
  const settings = join(
    home,
    "Library",
    "Application Support",
    "Codex Deck",
    "Computer Use",
  );
  mkdirSync(settings, { recursive: true });
  writeFileSync(
    join(settings, "settings.json"),
    JSON.stringify({ browser: false }),
  );
  client.send(
    JSON.stringify({ id: 2, method: "tool", params: { name: "browser_tabs" } }),
  );
  assert.equal((await next(client)).error.code, "disabled");
});

test("the MCP server relays tool calls through the bridge", async (t) => {
  const port = await freePort();
  const state = mkdtempSync(join(tmpdir(), "codex-deck-mcp-test-"));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const env = {
    ...process.env,
    CODEX_DECK_BROWSER_STATE_DIR: state,
    CODEX_DECK_BROWSER_PORT: String(port),
    HOME: state,
    USERPROFILE: state,
  };
  const root = join(import.meta.dirname, "..", "..", "browser-control");
  const bridge = spawn(process.execPath, [join(root, "bridge.mjs")], { env });
  t.after(() => bridge.kill());
  for (let attempt = 0; attempt < 50; attempt++) {
    const ok = await fetch(`http://127.0.0.1:${port}/status`).then(
      () => true,
      () => false,
    );
    if (ok) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const extension = await open(`ws://127.0.0.1:${port}/extension`, {
    origin: EXTENSION_ORIGIN,
  });
  t.after(() => extension.close());
  extension.on("message", (raw) => {
    const message = JSON.parse(String(raw));
    if (message.type === "request")
      extension.send(
        JSON.stringify({
          type: "response",
          id: message.id,
          result: {
            text: `ran ${message.params.name}`,
            image: { data: "aGk=", mimeType: "image/jpeg" },
          },
        }),
      );
  });

  const mcp = spawn(process.execPath, [join(root, "mcp.mjs")], { env });
  t.after(() => mcp.kill());
  const replies = new Map<number, (value: any) => void>();
  createInterface({ input: mcp.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    replies.get(message.id)?.(message);
  });
  const request = (id: number, method: string, params: unknown) =>
    new Promise<any>((resolve) => {
      replies.set(id, resolve);
      mcp.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
      );
    });

  const init = await request(1, "initialize", {
    protocolVersion: "2025-06-18",
  });
  assert.equal(init.result.serverInfo.name, "codex-deck-browser");
  const { instructions } = init.result;
  assert.match(instructions, /Chrome or Edge.*signed-in/);
  assert.match(instructions, /isolated browser/);
  assert.match(instructions, /Computer Use.*native macOS/);
  assert.match(instructions, /fall back to Computer Use.*get consent/);
  assert.match(instructions, /side panel.*tab_id/);
  assert.match(instructions, /browser_snapshot.*ref=eN.*verify/);
  assert.match(instructions, /Never repeat an uncertain submission/);
  assert.match(instructions, /Stop.*ask how to proceed/);
  const tools = await request(2, "tools/list", {});
  assert.ok(tools.result.tools.length >= 15);
  const call = await request(3, "tools/call", {
    name: "browser_screenshot",
    arguments: {},
  });
  assert.deepEqual(call.result.content, [
    { type: "text", text: "ran browser_screenshot" },
    { type: "image", data: "aGk=", mimeType: "image/jpeg" },
  ]);
  const unknown = await request(4, "tools/call", {
    name: "rm_rf",
    arguments: {},
  });
  assert.equal(unknown.result.isError, true);
});
