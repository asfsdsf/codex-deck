const assert = require("node:assert/strict");
const { spawn, execFileSync } = require("node:child_process");
const { createInterface } = require("node:readline");
const fs = require("node:fs");
const path = require("node:path");
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const entry = process.argv[2],
  fixture = process.argv[3],
  selector = process.argv[4] || fixture;
const child = spawn(process.execPath, [entry, "mcp"], {
  windowsHide: true,
  stdio: ["pipe", "pipe", "inherit"],
});
const replies = createInterface({ input: child.stdout })[
  Symbol.asyncIterator
]();
let id = 0,
  pid,
  permission;
async function request(method, params = {}) {
  child.stdin.write(
    JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) + "\n",
  );
  const { value } = await replies.next();
  if (!value) throw Error("MCP exited");
  const r = JSON.parse(value);
  assert.equal(r.id, id);
  return r.result;
}
async function run(code, fail = false, timeoutMs = 20000) {
  const r = await request("tools/call", {
    name: "cua_run_code",
    arguments: {
      code,
      description: "Verify the temporary Deck native fixture",
      timeoutMs,
    },
  });
  if (fail) {
    assert(r.isError, JSON.stringify(r));
    console.log("Expected rejection", r.content[0].text);
    return r;
  }
  if (r.isError) throw Error(r.content[0].text);
  return r.content;
}
async function value(code) {
  const r = await run(code);
  return JSON.parse(r[0].text);
}
const native = (...args) =>
  JSON.parse(
    execFileSync(process.execPath, [entry, ...args], {
      encoding: "utf8",
      windowsHide: true,
    }),
  );
(async () => {
  await request("initialize");
  await request("tools/call", { name: "cua_get_api_reference" });
  const caps = await value("inspect(await cua.getCapabilities())");
  assert(
    caps.launch &&
      caps.installedApps &&
      caps.notifications &&
      caps.activityDetection &&
      caps.graphicsCapture,
  );
  console.log("Capabilities", caps);
  const apps = await value("inspect(await cua.findApps())");
  assert(apps.some((a) => a.isRunning === false));
  console.log("Installed catalog count", apps.length);
  const matches = await value(
    "inspect(await cua.findApps(" + JSON.stringify(fixture) + "))",
  );
  assert.equal(matches.length, 1);
  assert.equal(matches[0].isRunning, false);
  if (selector !== fixture) {
    const found = await value(
      "inspect(await cua.findApps(" + JSON.stringify(selector) + "))",
    );
    assert(
      found.some((a) => a.id === selector && !a.isRunning),
      "Stopped fixture missing from installed catalog",
    );
  }
  await run(
    "const app=await cua.getApp(" +
      JSON.stringify(selector) +
      ");inspect(await app.launch())",
  );
  for (let i = 0; i < 30; i++) {
    await delay(150);
    const wins = await value("inspect(await app.getWindows())");
    if (wins.length) break;
  }
  const wins = await value(
    "const wins=await app.getWindows();const w=await app.getWindow(wins[0].windowId);inspect(wins)",
  );
  assert.equal(wins[0].title, "Deck native test");
  console.log("Launched fixture", wins[0].bounds);
  pid = Number(
    (await value("inspect(await cua.listApps())")).find(
      (a) => a.name === "DeckFixtureNext",
    ).pid,
  );
  let tree = (
    await run("inspect(await w.getAccessibilityTree({details:true}))")
  )[0].text;
  console.log("Tree", tree.slice(0, 500));
  const f = tree.match(/\[([^\]]+)\] Edit /)[1],
    b = tree.match(/\[([^\]]+)\] Button Clicks/)[1];
  const r = await run(
    "const img=await w.getScreenshot();inspect({width:img.width,height:img.height,captureMethod:img.captureMethod},img)",
  );
  const meta = JSON.parse(r[0].text);
  assert.equal(meta.captureMethod, "windows-graphics-capture");
  const png = Buffer.from(r[1].data, "base64");
  assert.equal(png.readUInt32BE(16), meta.width);
  assert.equal(png.readUInt32BE(20), meta.height);
  assert(png.length > 2000);
  console.log("Modern screenshot", meta, png.length);
  fs.writeFileSync(path.join(path.dirname(fixture), "cu-modern.png"), png);
  await run(
    "const f=" +
      JSON.stringify(f) +
      ",b=" +
      JSON.stringify(b) +
      ';await w.setValue(f,"Native value");await w.invoke(b)',
  );
  await delay(350);
  const notices = await value(
    "inspect(await w.getNotifications({waitMs:1500}))",
  );
  assert(notices.available);
  assert(notices.events.length > 0);
  assert(notices.events.some((n) => n.kind === "PropertyChanged"));
  console.log("Native events", notices);
  const diff = (
    await run(
      "inspect(await w.getAccessibilityTree({details:true,showDiff:true}))",
    )
  )[0].text;
  assert.match(diff, /Clicks 1/);
  assert.match(diff, /Native value/);
  await run(
    'for(let i=0;i<180;i++)await w.setValue(f,"burst-"+i)',
    false,
    60000,
  );
  await delay(300);
  const burst = await value("inspect(await w.getNotifications())");
  assert(burst.overflowed, "Event overflow was not reported");
  assert.equal(burst.events.length, 256);
  assert(burst.events[0].sequence > notices.lastSequence);
  console.log("Native event queue is bounded and reports overflow");
  await run("inspect(await w.getAccessibilityTree())");
  await run(
    'await w.show();await w.performAction(f,"focus");await w.pressKey("a",["ctrl"]);await w.typeText("Deck测试");await w.click(b);await w.click([115,182])',
  );
  await run(
    "await w.drag([600,530],[780,600],{relative:true});await w.scroll({x:400,y:680,relative:true,deltaLinesY:1})",
  );
  tree = (await run("inspect(await w.getAccessibilityTree())"))[0].text;
  assert.match(tree, /Deck测试/);
  assert.match(tree, /Clicks 3/);
  assert.match(tree, /Drags 1/);
  console.log("Unicode, click, scroll, drag passed");
  await run("await w.click([-1,10])", true);
  await run(
    'const wrong=await app.getWindow("foreign");await wrong.getScreenshot()',
    true,
  );
  const inject = spawn(fixture, ["--activity"], { windowsHide: true });
  await delay(200);
  let before;
  for (let n = 0; n < 30; n++) {
    before = await value("inspect(await cua.getDesktopActivity())");
    if (before.idleMs < 100) break;
    await delay(100);
  }
  assert(before.idleMs < 500, JSON.stringify(before));
  await run("await w.click(b)", true);
  await new Promise((r) => inject.once("exit", r));
  const stable = (await run("inspect(await w.getAccessibilityTree())"))[0].text;
  assert.match(stable, /Clicks 3/);
  await run("inspect(await cua.waitForIdle({quietForMs:500,timeoutMs:2000}))");
  console.log("User activity prevented input");
  const saved = native("permissions");
  permission = saved.find(
    (p) => p.path.toLowerCase() === fixture.toLowerCase(),
  );
  assert(permission, "Remembered fixture permission missing");
  await request("tools/call", { name: "cua_reset" });
  await run(
    "const restored=await cua.getApp(" +
      JSON.stringify(selector) +
      ");inspect(await restored.getWindows())",
  );
  console.log("Remembered approval reused across connections");
  process.kill(pid);
  pid = null;
  await delay(500);
  fs.appendFileSync(fixture, Buffer.from("Deck fixture executable revision"));
  await request("tools/call", { name: "cua_reset" });
  await run(
    "const changed=await cua.getApp(" +
      JSON.stringify(selector) +
      ");inspect(await changed.getWindows())",
  );
  console.log("Changed executable required fresh approval");
  const stuck = run("while(true){}", true, 10000);
  await delay(500);
  native("revoke", permission.id);
  const stop = await stuck;
  assert.match(stop.content[0].text, /stopped/i);
  assert(!native("permissions").some((p) => p.id === permission.id));
  console.log("Revocation stopped active program");
  fs.writeFileSync(path.join(path.dirname(fixture), "cu-once-phase"), "once");
  await run("const once=await cua.getApp(" + JSON.stringify(selector) + ")");
  assert(!native("permissions").some((p) => p.id === permission.id));
  await request("tools/call", { name: "cua_reset" });
  console.log("Allow once did not persist permission");
  fs.writeFileSync(path.join(path.dirname(fixture), "cu-deny-phase"), "deny");
  await run(
    "const denied=await cua.getApp(" + JSON.stringify(selector) + ")",
    true,
  );
  console.log("ALL ENHANCED NATIVE TESTS PASSED");
})()
  .catch((e) => {
    console.error(e.stack);
    process.exitCode = 1;
  })
  .finally(() => {
    child.stdin.end();
    if (permission) {
      try {
        native("revoke", permission.id);
      } catch {}
    }
    if (pid) {
      try {
        process.kill(pid);
      } catch {}
    }
  });
