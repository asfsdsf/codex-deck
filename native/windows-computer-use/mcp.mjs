import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { MessageChannel, Worker } from "node:worker_threads";
import { helperPath } from "./helper.mjs";

const instructions =
  "Call cua_get_api_reference before using Windows. Prefer purpose-built APIs. Ask before interrupting the user. If access is declined or the user presses Esc or Stop, stop and ask how to proceed. Never submit payments, change passwords or account security, send messages or delete data without an explicit request for that exact action.";
const reference = `Windows Computer Use
Write TypeScript with top-level await. Use inspect(...values) or console.log for output. Successful top-level declarations persist. No imports, Node APIs or top-level return. cua_reset clears variables, one-time app approvals and handles. Remembered permissions remain until revoked in Settings → Computer use. Reobserve after any failure before retrying.

inspect(await cua.listApps()) // visible running apps, no window contents
inspect(await cua.findApps("Calculator")) // installed app catalog, including stopped apps
const app = await cua.getApp(id) // exact returned id, PID, unique name or absolute .exe path
// New access requires a local Windows dialog. Only the user can choose Allow once or Always allow.
// app.launch() launches a selected executable or installed app without command-line arguments.
inspect(await app.getWindows()) // title, bounds, isFocused, isMinimized, windowId
const win = await app.getWindow(windowId) // use the exact string from getWindows
inspect(await win.getAccessibilityTree({ details:true }))
inspect(await win.getScreenshot()) // Windows Graphics Capture PNG, width and height in physical pixels

cua.getCapabilities() reports supported features. cua.getState().apps lists running applications. findApps(query?) searches installed display names, IDs and executable paths, with running apps added. Empty or null queries return the catalog. App IDs are exact and case-sensitive. Absolute .exe selection is supported. app.launch() may take foreground focus. Catalog entries can be incomplete or unavailable. app.activate() and win.show() request foreground focus and can interrupt the user. Check isFocused before input. If Windows denies focus, ask the user to select the window.
App or window: getAccessibilityTree({maxDepth?:1..100, maxElements?:1..10000, details?, showDiff?}). Defaults to 45 levels and 700 controls. IDs are the strings inside brackets from the latest tree on that surface. Prefer UI Automation operations: listActions(id), getActionSchema(action), invoke(id), setValue(id,string), selectText(id,string), performAction(id,action,argument?). Check available actions first. Re-read to verify changes.
Foreground app or window: typeText(text), paste(text) (plain Unicode typing without clipboard changes), pressKey(key,modifiers?), sendKeyEvent(key,'down'|'up'). Letters, digits, function and navigation keys, Ctrl, Alt and Shift. Escape is reserved for stopping.
Foreground window: mouseMove(pointOrId,options?), click(pointOrId,{clickCount?:1|2,holdMs?:0..5000,mouseButton?,modifiers?,relative?}), drag(from,to,options?), toggleMouse('left'|'right'|'middle','down'|'up'), scroll({x,y,deltaLinesX?,deltaLinesY?,relative?}) with -10..10 lines, positive down/right. Points [x,y] are pixels in the latest screenshot, or integer thousandths 0..999 with relative:true. Recapture after resizing or changing DPI. Screenshots expose captureMethod, normally "windows-graphics-capture". Absolute points are relative to the captured image, including the correct frame offset. No desktop-crop fallback is used. Capture-protected content may be blank or unavailable.
Window getAccessibilityTree() starts UI Automation event observation. win.getNotifications({waitMs?:0..10000}) drains native structure, property and text-change notifications, including changes that occurred between snapshots. It returns {available, events:[{sequence,kind,elementId,property,observedAt}], overflowed, lastSequence}. Events contain no text values. Re-read the tree before acting on IDs, after overflow, or when available is false. Buffers hold at most 256 events per window and 32 windows per connection. No events does not prove the UI is unchanged.
cua.getDesktopActivity() returns {available,idleMs,quietForMs}. cua.waitForIdle({quietForMs?:100..10000,timeoutMs?:100..30000}) waits without input. Input, UI Automation actions, focus changes and launch normally wait for 500ms of quiet, for at most 2 seconds. The helper ignores its tagged input. New user input interrupts an in-progress input sequence. On user-activity failure, stop dependent actions and reobserve. Do not keep retrying while the user is active.
All mouse and keyboard events use real system input. Pair down/up within a single program.`;
function tool(name, description, properties = {}, required = []) {
  return {
    name,
    description,
    inputSchema: {
      type: "object",
      properties,
      required,
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: name === "cua_get_api_reference",
      destructiveHint: name === "cua_run_code",
      openWorldHint: name === "cua_run_code",
    },
  };
}
const tools = [
  tool(
    "cua_get_api_reference",
    "Read the Windows cua TypeScript API before using it.",
  ),
  tool(
    "cua_run_code",
    "Run TypeScript with persistent cua app and window objects. Use inspect() for output.",
    {
      code: { type: "string", minLength: 1 },
      description: { type: "string", minLength: 1 },
      timeoutMs: {
        type: "integer",
        minimum: 1,
        maximum: 600000,
        default: 120000,
      },
    },
    ["code", "description"],
  ),
  tool(
    "cua_reset",
    "Reset this connection's program and release its native resources.",
  ),
];
const message = (text, isError = false) => ({
  content: [{ type: "text", text }],
  isError,
});
const stopped =
  "Computer use stopped or was disabled. Ask the user before continuing.";

// Each worker and native child belongs to one MCP connection. The protocol
// permits one outstanding native call, so replies cannot cross programs.
export class Program {
  constructor(
    startNative = () =>
      spawn(helperPath(), ["serve"], {
        windowsHide: true,
        stdio: ["pipe", "pipe", "inherit"],
      }),
  ) {
    this.startNative = startNative;
  }
  start() {
    const child = (this.child = this.startNative());
    const signal = new Int32Array(new SharedArrayBuffer(4));
    const { port1, port2 } = new MessageChannel();
    const worker = (this.worker = new Worker(
      new URL("./worker.mjs", import.meta.url),
      {
        workerData: { signal, pipe: port2 },
        transferList: [port2],
        execArgv: [],
      },
    ));
    const fail = (error) => {
      if (this.child === child) this.reset(error?.message || stopped);
    };
    child.on("error", fail);
    child.stdin.on("error", fail);
    child.on("exit", () => fail());
    worker.on("error", fail);
    worker.on("exit", () => fail());
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      if (this.child !== child || !this.pending) return;
      const callback = this.pending;
      this.pending = null;
      callback(line);
    });
    worker.on("message", (reply) => {
      if (this.child !== child || !this.current) return;
      if (reply.request !== undefined) {
        const { method, params } = JSON.parse(reply.request);
        if (
          typeof method !== "string" ||
          method === "begin" ||
          method === "end" ||
          !params ||
          typeof params !== "object"
        )
          return fail(new Error("Invalid native operation."));
        this.send({ method, params }, (line) => {
          port1.postMessage(line);
          Atomics.store(signal, 0, 1);
          Atomics.notify(signal, 0);
        });
      } else
        this.send({ method: "end" }, (line) => {
          const { error } = JSON.parse(line);
          this.finish(error ? message(error, true) : reply);
        });
    });
  }
  send(request, callback) {
    this.pending = callback;
    this.child.stdin.write(JSON.stringify(request) + "\n");
  }
  finish(result) {
    clearTimeout(this.timer);
    this.current?.resolve(result);
    this.current = null;
  }
  reset(reason = stopped) {
    const child = this.child;
    this.child = null;
    this.pending = null;
    this.worker?.terminate();
    this.worker = null;
    if (child) {
      // Closing stdin wakes the native watchdog to release any held inputs.
      child.stdin.end();
      const fallback = setTimeout(() => child.kill(), 2000);
      fallback.unref();
      child.once("exit", () => clearTimeout(fallback));
    }
    this.finish(message(reason, true));
  }
  async run(id, { code, description, timeoutMs = 120000 }) {
    if (this.current) return message("A program is already running.", true);
    if (
      typeof code !== "string" ||
      !code.trim() ||
      Buffer.byteLength(code) > 262144 ||
      typeof description !== "string" ||
      !description.trim() ||
      description.length > 2048 ||
      !Number.isInteger(timeoutMs) ||
      timeoutMs < 1 ||
      timeoutMs > 600000
    )
      return message("Invalid code, description or timeoutMs.", true);
    if (!this.child) this.start();
    return new Promise((resolve) => {
      this.current = { id, resolve };
      this.timer = setTimeout(
        () => this.reset("Program timed out. Session reset."),
        timeoutMs,
      );
      this.send({ method: "begin", description }, (line) => {
        const { error } = JSON.parse(line);
        if (error) this.finish(message(error, true));
        else this.worker.postMessage(code);
      });
    });
  }
}

export function serve() {
  const program = new Program();
  const input = createInterface({ input: process.stdin });
  input.on("close", () => program.reset());
  input.on("line", async (line) => {
    let req;
    try {
      req = JSON.parse(line);
    } catch {
      return;
    }
    const { id, method, params = {} } = req ?? {};
    if (
      method === "notifications/cancelled" &&
      program.current &&
      program.current.id === params.requestId
    )
      program.reset("Cancelled. Session reset.");
    if (id == null) return;
    const send = (body) =>
      process.stdout.write(
        JSON.stringify({ jsonrpc: "2.0", id, ...body }) + "\n",
      );
    try {
      if (method === "initialize")
        return send({
          result: {
            protocolVersion: params.protocolVersion ?? "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: { name: "codex-deck-computer-use", version: "2.0.0" },
            instructions,
          },
        });
      if (method === "ping") return send({ result: {} });
      if (method === "tools/list") return send({ result: { tools } });
      if (method !== "tools/call")
        return send({ error: { code: -32601, message: "Method not found" } });
      if (params.name === "cua_get_api_reference")
        return send({ result: message(reference) });
      if (params.name === "cua_reset") {
        program.reset();
        return send({
          result: message(
            "Cleared this connection's variables, one-time approvals and handles. Remembered permissions remain in Settings → Computer use.",
          ),
        });
      }
      if (params.name === "cua_run_code")
        return send({ result: await program.run(id, params.arguments ?? {}) });
      send({ result: message("Unknown tool", true) });
    } catch (error) {
      send({ result: message(error.message, true) });
    }
  });
}
