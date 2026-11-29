#!/usr/bin/env node
// @ts-check
// Codex Deck browser control: the stdio MCP server Codex launches. Tool calls
// go through the local bridge (bridge.mjs, started on demand) to the Codex
// Deck Browser extension, which runs them in the user's Chrome or Edge.
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import WebSocket from "ws";
import {
  BRIDGE_HOST,
  BRIDGE_PORT,
  BRIDGE_VERSION,
  ensureBridge,
  readOrCreateToken,
} from "./protocol.mjs";

export const INSTRUCTIONS = `Codex Deck browser control operates the user's real Chrome or Edge (their tabs, logins and cookies) through the Codex Deck Browser extension.
Workflow: browser_snapshot to read the page (interactive elements carry [ref=eN]); act with those refs (browser_click, browser_type, browser_select_option…); then browser_snapshot again to verify. Refs are only valid for the latest snapshot of that tab.
Tabs: tools default to the tab the user is looking at (or the last tab you used). Pass tab_id to target another tab. Use browser_open_tab for new work so the user's tabs stay as they are; it opens in the background, in a "Codex" tab group.
Use browser_get_text to read long articles, browser_screenshot when layout or images matter.
Never submit payments, change passwords or account security, send messages or posts, or delete data unless the user explicitly asked for exactly that. If a tool reports that the user pressed Stop, stop and ask the user before continuing.`;

const readOnly = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
const action = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};
const tabId = {
  type: "integer",
  description: "Target tab id (default: the current tab).",
};
const ref = {
  type: "string",
  description: "Element ref from the latest browser_snapshot, e.g. e12.",
};

/** @param {string} name @param {string} description @param {Record<string, unknown>} properties @param {string[]} required @param {object} annotations */
function tool(name, description, properties, required, annotations) {
  return {
    name,
    description,
    inputSchema: {
      type: "object",
      properties,
      required,
      additionalProperties: false,
    },
    annotations,
  };
}

export const TOOLS = [
  tool(
    "browser_tabs",
    "List open tabs with ids, titles, URLs and which one is active.",
    {},
    [],
    readOnly,
  ),
  tool(
    "browser_snapshot",
    "Read a tab: title, URL, scroll position and an outline of the page with headings, text and interactive elements marked [ref=eN].",
    { tab_id: tabId },
    [],
    readOnly,
  ),
  tool(
    "browser_screenshot",
    "Take a screenshot of the visible part of a tab.",
    { tab_id: tabId },
    [],
    readOnly,
  ),
  tool(
    "browser_get_text",
    "Read the text of the page (or of one element) as plain text, for articles and long content.",
    { tab_id: tabId, ref },
    [],
    readOnly,
  ),
  tool(
    "browser_navigate",
    "Load a URL in a tab (default: the current tab).",
    { url: { type: "string" }, tab_id: tabId },
    ["url"],
    action,
  ),
  tool(
    "browser_open_tab",
    'Open a URL in a new background tab in the "Codex" tab group and make it the current tab for later calls.',
    {
      url: { type: "string" },
      active: {
        type: "boolean",
        description: "Bring the new tab to the front.",
      },
    },
    ["url"],
    action,
  ),
  tool(
    "browser_switch_tab",
    "Make a tab the current tab for later calls; with focus, also bring it to the front.",
    { tab_id: tabId, focus: { type: "boolean" } },
    ["tab_id"],
    action,
  ),
  tool(
    "browser_close_tab",
    'Close a tab that Codex opened (tabs in the "Codex" group).',
    { tab_id: tabId },
    ["tab_id"],
    action,
  ),
  tool(
    "browser_history",
    "Go back or forward in a tab's history.",
    { direction: { type: "string", enum: ["back", "forward"] }, tab_id: tabId },
    ["direction"],
    action,
  ),
  tool(
    "browser_click",
    "Click an element by ref.",
    {
      ref,
      tab_id: tabId,
      double_click: { type: "boolean" },
      button: { type: "string", enum: ["left", "right", "middle"] },
    },
    ["ref"],
    action,
  ),
  tool(
    "browser_type",
    "Type text into an input, text area or editable element by ref. clear replaces the current value; submit presses Enter afterwards (which may submit a form or send a message).",
    {
      ref,
      text: { type: "string" },
      clear: { type: "boolean" },
      submit: { type: "boolean" },
      tab_id: tabId,
    },
    ["ref", "text"],
    action,
  ),
  tool(
    "browser_press_key",
    "Press a key in the focused element of a tab, e.g. Enter, Escape, Tab, ArrowDown, Backspace, ctrl+a.",
    { key: { type: "string" }, tab_id: tabId },
    ["key"],
    action,
  ),
  tool(
    "browser_select_option",
    "Choose options in a <select> by value or label.",
    {
      ref,
      values: { type: "array", items: { type: "string" }, minItems: 1 },
      tab_id: tabId,
    },
    ["ref", "values"],
    action,
  ),
  tool(
    "browser_hover",
    "Move the pointer over an element (menus, tooltips).",
    { ref, tab_id: tabId },
    ["ref"],
    action,
  ),
  tool(
    "browser_scroll",
    "Scroll the page or an element (ref).",
    {
      direction: { type: "string", enum: ["up", "down", "left", "right"] },
      ref,
      amount: { type: "number", description: "Screens to scroll (default 1)." },
      tab_id: tabId,
    },
    ["direction"],
    action,
  ),
  tool(
    "browser_wait",
    "Wait until text appears (text), disappears (text_gone) or for time_ms (at most 15000).",
    {
      text: { type: "string" },
      text_gone: { type: "string" },
      time_ms: { type: "integer", minimum: 0, maximum: 15000 },
      tab_id: tabId,
    },
    [],
    readOnly,
  ),
];

/** A connection to the bridge, opened on first use and reopened when it drops. */
export class BridgeClient {
  /** @type {WebSocket | null} */
  socket = null;
  /** @type {Promise<WebSocket> | null} */
  opening = null;
  nextId = 1;
  /** @type {Map<number, { resolve: (value: any) => void, reject: (error: Error) => void, timer: NodeJS.Timeout }>} */
  pending = new Map();

  /** @returns {Promise<WebSocket>} */
  async connect() {
    if (this.socket?.readyState === WebSocket.OPEN) return this.socket;
    if (this.opening) return this.opening;
    this.opening = (async () => {
      await ensureBridge();
      const token = readOrCreateToken();
      const socket = new WebSocket(
        `ws://${BRIDGE_HOST}:${BRIDGE_PORT}/client`,
        {
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      await new Promise((resolve, reject) => {
        socket.once("open", resolve);
        socket.once("error", reject);
      });
      socket.on("message", (raw) => {
        let message;
        try {
          message = JSON.parse(String(raw));
        } catch {
          return;
        }
        const entry = this.pending.get(message.id);
        if (!entry) return;
        this.pending.delete(message.id);
        clearTimeout(entry.timer);
        if (message.error) {
          const error = new Error(
            message.error.message ?? "Browser request failed.",
          );
          /** @type {any} */ (error).code = message.error.code;
          entry.reject(error);
        } else entry.resolve(message.result);
      });
      socket.on("close", () => {
        if (this.socket === socket) this.socket = null;
        for (const [id, entry] of this.pending) {
          clearTimeout(entry.timer);
          entry.reject(new Error("Lost the connection to the browser bridge."));
          this.pending.delete(id);
        }
      });
      this.socket = socket;
      return socket;
    })().finally(() => {
      this.opening = null;
    });
    return this.opening;
  }

  /** @param {string} method @param {unknown} params @param {number} [timeoutMs] */
  async request(method, params, timeoutMs = 95_000) {
    const socket = await this.connect();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("The browser did not answer in time."));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    this.socket?.close();
  }
}

/**
 * Converts the extension's tool result ({ text, image? }) to MCP content.
 * @param {any} result
 */
export function toContent(result) {
  /** @type {any[]} */
  const content = [];
  if (typeof result?.text === "string" && result.text)
    content.push({ type: "text", text: result.text });
  if (result?.image?.data)
    content.push({
      type: "image",
      data: result.image.data,
      mimeType: result.image.mimeType ?? "image/jpeg",
    });
  if (content.length === 0) content.push({ type: "text", text: "Done." });
  return { content };
}

export function startServer({
  input = process.stdin,
  output = process.stdout,
} = {}) {
  const bridge = new BridgeClient();
  /** @param {object} message */
  const write = (message) =>
    output.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const names = new Set(TOOLS.map((entry) => entry.name));

  /** @param {any} message */
  async function handle(message) {
    const { id, method, params } = message;
    if (id === undefined || id === null) return;
    switch (method) {
      case "initialize":
        write({
          id,
          result: {
            protocolVersion: params?.protocolVersion ?? "2025-06-18",
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: "codex-deck-browser", version: BRIDGE_VERSION },
            instructions: INSTRUCTIONS,
          },
        });
        return;
      case "ping":
        write({ id, result: {} });
        return;
      case "tools/list":
        write({ id, result: { tools: TOOLS } });
        return;
      case "tools/call": {
        const name = params?.name;
        if (!names.has(name)) {
          write({
            id,
            result: {
              content: [{ type: "text", text: `Unknown tool ${name}.` }],
              isError: true,
            },
          });
          return;
        }
        try {
          const result = await bridge.request("tool", {
            name,
            arguments: params?.arguments ?? {},
          });
          write({ id, result: toContent(result) });
        } catch (error) {
          write({
            id,
            result: {
              content: [
                {
                  type: "text",
                  text: error instanceof Error ? error.message : String(error),
                },
              ],
              isError: true,
            },
          });
        }
        return;
      }
      default:
        write({
          id,
          error: { code: -32601, message: `Method not found: ${method}` },
        });
    }
  }

  const lines = createInterface({ input });
  lines.on("line", (line) => {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    void handle(message);
  });
  lines.on("close", () => {
    bridge.close();
    process.exitCode = 0;
  });
  return { bridge };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  startServer();
}
