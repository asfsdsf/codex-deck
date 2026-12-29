import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createInterface } from "node:readline";
import { join } from "node:path";
import test from "node:test";

const entry = join(
  process.cwd(),
  "native",
  "windows-computer-use",
  "entry.mjs",
);

test("Windows Computer Use advertises the Deck MCP tools without starting a desktop session", async (t) => {
  const mcp = spawn(process.execPath, [entry, "mcp"], { windowsHide: true });
  t.after(() => {
    mcp.stdin.end();
  });
  const replies = createInterface({ input: mcp.stdout })[
    Symbol.asyncIterator
  ]();
  let id = 0;
  async function request(method: string, params = {}) {
    mcp.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) + "\n",
    );
    const reply = JSON.parse((await replies.next()).value);
    assert.equal(reply.id, id);
    return reply.result;
  }
  assert.equal(
    (await request("initialize")).serverInfo.name,
    "codex-deck-computer-use",
  );
  assert.deepEqual(
    (await request("tools/list")).tools.map(
      (tool: { name: string }) => tool.name,
    ),
    ["cua_get_api_reference", "cua_run_code", "cua_reset"],
  );
  assert.match(
    (await request("tools/call", { name: "cua_get_api_reference" })).content[0]
      .text,
    /Windows Computer Use/,
  );
  const reference = (
    await request("tools/call", { name: "cua_get_api_reference" })
  ).content[0].text;
  for (const feature of [
    "findApps",
    "app.launch()",
    "Always allow",
    "getNotifications",
    "getDesktopActivity",
    "waitForIdle",
    "Windows Graphics Capture",
  ])
    assert.ok(reference.includes(feature), feature);
  assert.equal(
    (
      await request("tools/call", {
        name: "cua_run_code",
        arguments: { code: "inspect(1)" },
      })
    ).isError,
    true,
  );
});

test(
  "Windows programs retain TypeScript bindings, isolate Node and reset on timeouts",
  { timeout: 30000 },
  async (t) => {
    const { Program } =
      await import("../../native/windows-computer-use/mcp.mjs");
    const program = new Program(() =>
      spawn(
        process.execPath,
        [
          "-e",
          [
            'require("node:readline").createInterface({input:process.stdin}).on("line",line=>{',
            "const {method,params}=JSON.parse(line);",
            'const result=method==="getApp"?{appHandle:"one"}:method==="getState"?{tree:"[a] Button",snapshotId:"first"}:method==="screenshot"?{mimeType:"image/png",data:"aW1hZ2U="}:params||true;',
            "console.log(JSON.stringify({result}));});",
          ].join(""),
        ],
        { windowsHide: true },
      ),
    );
    t.after(() => program.reset());
    const run = (code: string, timeoutMs = 10000) =>
      program.run(1, { code, description: "test", timeoutMs });
    const first = await run(
      'const n:number=42;const app=await cua.getApp(1);const w=await app.getWindow("win");inspect(await w.getAccessibilityTree());',
    );
    assert.equal(first.content[0].text, "[a] Button");
    const result = await run(
      'inspect(n+1,typeof process,typeof require,await w.invoke("a"),await w.getScreenshot());',
    );
    assert.deepEqual(
      result.content.slice(0, 3).map((part: { text: string }) => part.text),
      ["43", "undefined", "undefined"],
    );
    assert.deepEqual(JSON.parse(result.content[3].text), {
      appHandle: "one",
      windowId: "win",
      snapshotId: "first",
      elementId: "a",
    });
    assert.equal(result.content[4].type, "image");
    const events = await run(
      "inspect(await w.getNotifications({waitMs:1500}),await cua.waitForIdle({quietForMs:500,timeoutMs:2000}));",
    );
    assert.deepEqual(JSON.parse(events.content[0].text), {
      waitMs: 1500,
      appHandle: "one",
      windowId: "win",
    });
    assert.deepEqual(JSON.parse(events.content[1].text), {
      quietForMs: 500,
      timeoutMs: 2000,
    });
    assert.equal((await run('import fs from "node:fs"')).isError, true);
    const stuck = run("while(true){}", 300);
    assert.match((await run("inspect(1)")).content[0].text, /already running/);
    assert.match((await stuck).content[0].text, /timed out/);
    assert.equal((await run("inspect(typeof w)")).content[0].text, "undefined");
  },
);

test(
  "Windows can start the native source helper without a developer SDK",
  { skip: process.platform !== "win32" },
  () => {
    const status = JSON.parse(
      execFileSync(process.execPath, [entry, "status"], {
        windowsHide: true,
        encoding: "utf8",
        timeout: 45000,
      }),
    );
    assert.equal(status.running, true);
    assert.equal(typeof status.interactive, "boolean");
    assert.equal(typeof status.enabled, "boolean");
  },
);
