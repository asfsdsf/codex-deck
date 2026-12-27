// Run after swift build. All native requests go to a private fixture socket.
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

const dir = mkdtempSync("/tmp/deck-cua-");
const socket = `${dir}/service.sock`;
const calls = [];
const server = createServer((client) => {
  createInterface({ input: client }).on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    let result = {};
    if (method === "cua") {
      calls.push(params);
      if (params.params.text === "drop") return client.end();
      result = {
        getApp: { appHandle: "agent-A" },
        listWindows: [{ windowId: "7" }, { windowId: "8" }],
        getState: {
          tree: "[a] button",
          snapshotId: `state-${params.params.windowId}`,
        },
        screenshot: {
          mimeType: "image/jpeg",
          data: "AQID",
          width: 120,
          height: 60,
        },
      }[params.method] ?? { dispatched: true };
    }
    client.write(JSON.stringify({ id, result }) + "\n");
  });
});
server.listen(socket);
await once(server, "listening");
const binary =
  process.argv[2] ??
  fileURLToPath(new URL("../.build/debug/codex-deck-cu", import.meta.url));
const child = spawn(binary, ["mcp"], {
  env: { ...process.env, CODEX_DECK_CU_SOCKET: socket },
  stdio: ["pipe", "pipe", "inherit"],
});
const output = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
let sequence = 0;
async function rpc(method, params) {
  const message = {
    jsonrpc: "2.0",
    id: ++sequence,
    method,
    params,
  };
  child.stdin.write(JSON.stringify(message) + "\n");
  const reply = JSON.parse((await output.next()).value);
  assert.equal(reply.id, sequence);
  return reply.result;
}
const request = (name, args = {}) =>
  rpc("tools/call", { name, arguments: args });
const run = (code, timeoutMs = 5000) =>
  request("cua_run_code", {
    code,
    timeoutMs,
    description: "Check the test fixture",
  });
try {
  const { instructions } = await rpc("initialize", {
    protocolVersion: "2025-06-18",
  });
  assert.match(instructions, /native macOS apps/);
  assert.match(instructions, /Codex Deck Browser.*signed-in/);
  assert.match(instructions, /isolated browser/);
  assert.match(instructions, /fall back to Computer Use.*get consent/);
  assert.match(instructions, /cua_get_api_reference before.*cua_run_code/);
  assert.match(instructions, /background.*accessibility tree/);
  assert.match(instructions, /Never repeat an uncertain submission/);
  assert.match(instructions, /Esc.*ask how to proceed/);
  assert.match(
    (await request("cua_get_api_reference")).content[0].text,
    /getAccessibilityTree/,
  );
  await run("let v: number = 3, value: number = 2");
  await run("v += 1; value += 2");
  assert.equal((await run("inspect(v + value)")).content[0].text, "8");
  const first = await run(`
    const n: number = 3;
    await cua.getCapabilities(); await cua.listApps(); await cua.findApps(null);
    const app = await cua.getApp('fixture'); await app.launch(); await app.activate();
    const [row] = await app.getWindows(); const w = await app.getWindow(row.windowId);
    await w.show(); inspect(await w.getAccessibilityTree(), await w.getScreenshot());
  `);
  assert.equal(first.isError, undefined, JSON.stringify(first));
  assert.deepEqual(first.content, [
    { type: "text", text: "[a] button" },
    { type: "image", mimeType: "image/jpeg", data: "AQID" },
  ]);
  const second = await run(`
    await w.listActions('a'); await w.getActionSchema('Press'); await w.performAction('a','Press');
    await w.invoke('a'); await w.setValue('a', n); await w.selectText('a', 'hello');
    await w.typeText('hello'); await w.paste('world'); await w.pressKey('a', ['command']);
    await w.sendKeyEvent('a','down'); await w.sendKeyEvent('a','up');
    await w.mouseMove([1,2]); await w.toggleMouse('left','down'); await w.toggleMouse('left','up');
    await w.click('a'); await w.scroll({x:0,y:0,deltaLinesY:1}); await w.drag([1,2],[3,4]); inspect(n);
  `);
  assert.equal(second.content[0].text, "3");
  assert.equal(new Set(calls.map((c) => c.method)).size, 25);
  assert.deepEqual(calls.find((c) => c.method === "invoke").params, {
    appHandle: "agent-A",
    windowId: "7",
    elementId: "a",
    snapshotId: "state-7",
  });
  const multi = await run(`
    const other = await app.getWindow('8'); await other.getAccessibilityTree();
    await app.getAccessibilityTree(); await other.invoke('a'); await w.invoke('a');
    const again = await app.getWindow('7'); await again.invoke('a');
  `);
  assert.equal(multi.isError, undefined, JSON.stringify(multi));
  assert.deepEqual(
    calls.slice(-3).map((c) => [c.params.windowId, c.params.snapshotId]),
    [
      ["8", "state-8"],
      ["7", "state-7"],
      ["7", "state-7"],
    ],
  );
  assert.equal((await run(`await w.typeText('drop')`)).isError, true);
  assert.equal(calls.filter((c) => c.params.text === "drop").length, 1);
  await request("cua_reset");
  assert.equal((await run("inspect(typeof w)")).content[0].text, "undefined");
  assert.equal((await run("while (true) {}", 100)).isError, true);
  assert.equal((await run("inspect(2+2)")).content[0].text, "4");
  console.log("MCP tests passed");
} finally {
  child.stdin.end();
  server.close();
  rmSync(dir, { recursive: true, force: true });
}
