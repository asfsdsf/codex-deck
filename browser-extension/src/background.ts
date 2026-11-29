import {
  AGENT_GROUP_TITLE,
  BRIDGE_SOCKET,
  PANEL_VIEW_KEY,
  panelViewOf,
  type ContentRequest,
  type ContentResponse,
  type PageContext,
  type PanelView,
  type ToolResult,
} from "./shared";

/**
 * The extension's service worker: keeps a WebSocket to the Codex Deck bridge
 * on 127.0.0.1, runs browser tools in tabs, and answers the side panel.
 */

const STOP_MS = 20_000;
let socket: WebSocket | null = null;
let connecting = false;
let retryMs = 1000;
let keepalive: ReturnType<typeof setInterval> | undefined;
/** The tab tools act on when no tab_id is given. */
let currentTabId: number | null = null;
let stoppedUntil = 0;

/* ------------------------------------------------------------------ */
/* Bridge connection                                                   */
/* ------------------------------------------------------------------ */

function browserName(): string {
  const brands =
    (
      navigator as Navigator & {
        userAgentData?: { brands: Array<{ brand: string }> };
      }
    ).userAgentData?.brands ?? [];
  const names = brands.map((entry) => entry.brand);
  if (names.some((name) => /Edge/i.test(name))) return "Edge";
  if (names.some((name) => /Brave/i.test(name))) return "Brave";
  if (names.some((name) => /Google Chrome/i.test(name))) return "Chrome";
  return "Chromium";
}

function connect() {
  if (connecting || (socket && socket.readyState <= WebSocket.OPEN)) return;
  connecting = true;
  let ws: WebSocket;
  try {
    ws = new WebSocket(BRIDGE_SOCKET);
  } catch {
    connecting = false;
    scheduleReconnect();
    return;
  }
  ws.onopen = () => {
    connecting = false;
    socket = ws;
    retryMs = 1000;
    ws.send(
      JSON.stringify({
        type: "hello",
        browser: browserName(),
        version: chrome.runtime.getManifest().version,
      }),
    );
    clearInterval(keepalive);
    // Messages keep the service worker alive while the bridge is connected.
    keepalive = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN)
        ws.send(JSON.stringify({ type: "ping" }));
    }, 20_000);
    void broadcastStatus();
  };
  ws.onmessage = (event) => {
    let message: { type?: string; id?: number; method?: string; params?: any };
    try {
      message = JSON.parse(String(event.data));
    } catch {
      return;
    }
    if (message.type === "request" && typeof message.id === "number")
      void answer(ws, message.id, message.method ?? "", message.params ?? {});
  };
  ws.onclose = () => {
    connecting = false;
    if (socket === ws) socket = null;
    clearInterval(keepalive);
    void broadcastStatus();
    scheduleReconnect();
  };
  ws.onerror = () => {
    // onclose follows
  };
}

let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
function scheduleReconnect() {
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(connect, retryMs);
  retryMs = Math.min(retryMs * 2, 15_000);
}

async function broadcastStatus() {
  await chrome.runtime
    .sendMessage({
      type: "bridge-status",
      connected: socket?.readyState === WebSocket.OPEN,
    })
    .catch(() => {});
}

async function answer(ws: WebSocket, id: number, method: string, params: any) {
  let reply: Record<string, unknown>;
  try {
    if (method !== "tool")
      throw Object.assign(new Error(`Unknown method ${method}`), {
        code: "invalid-input",
      });
    reply = {
      type: "response",
      id,
      result: await runTool(String(params.name ?? ""), params.arguments ?? {}),
    };
  } catch (error) {
    reply = {
      type: "response",
      id,
      error: {
        code: (error as { code?: string }).code ?? "failed",
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(reply));
}

/* ------------------------------------------------------------------ */
/* Tabs                                                                */
/* ------------------------------------------------------------------ */

async function activeTab(): Promise<chrome.tabs.Tab | undefined> {
  const window = await chrome.windows
    .getLastFocused({ windowTypes: ["normal"] })
    .catch(() => undefined);
  const [tab] = await chrome.tabs.query(
    window?.id !== undefined
      ? { active: true, windowId: window.id }
      : { active: true, lastFocusedWindow: true },
  );
  return tab;
}

async function targetTab(tabId?: unknown): Promise<chrome.tabs.Tab> {
  if (typeof tabId === "number") {
    const tab = await chrome.tabs.get(tabId).catch(() => undefined);
    if (!tab) throw new Error(`No tab ${tabId}. Call browser_tabs.`);
    return tab;
  }
  if (currentTabId !== null) {
    const tab = await chrome.tabs.get(currentTabId).catch(() => undefined);
    if (tab) return tab;
    currentTabId = null;
  }
  const tab = await activeTab();
  if (!tab?.id) throw new Error("No tab is open. Use browser_open_tab.");
  return tab;
}

function restricted(url = ""): boolean {
  return (
    /^(chrome|edge|brave|about|devtools|chrome-extension|view-source):/i.test(
      url,
    ) ||
    /chromewebstore\.google\.com|microsoftedge\.microsoft\.com\/addons/i.test(
      url,
    )
  );
}

async function agentGroupId(windowId: number): Promise<number | undefined> {
  const groups = await chrome.tabGroups
    .query({ windowId, title: AGENT_GROUP_TITLE })
    .catch(() => []);
  return groups[0]?.id;
}

async function addToAgentGroup(tab: chrome.tabs.Tab) {
  if (tab.id === undefined) return;
  const existing = await agentGroupId(tab.windowId);
  const groupId = await chrome.tabs
    .group({
      tabIds: tab.id,
      ...(existing !== undefined ? { groupId: existing } : {}),
    })
    .catch(() => undefined);
  if (groupId !== undefined && existing === undefined)
    await chrome.tabGroups
      .update(groupId, { title: AGENT_GROUP_TITLE, color: "blue" })
      .catch(() => {});
}

function waitForLoad(tabId: number, timeoutMs = 20_000): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      chrome.tabs.onUpdated.removeListener(listener);
      clearTimeout(timer);
      resolve();
    };
    const listener = (id: number, change: { status?: string }) => {
      if (id === tabId && change.status === "complete") done();
    };
    const timer = setTimeout(done, timeoutMs);
    chrome.tabs.onUpdated.addListener(listener);
    void chrome.tabs.get(tabId).then((tab) => {
      if (tab.status === "complete" && !tab.pendingUrl) done();
    }, done);
  });
}

function normalizeUrl(raw: unknown): string {
  const text = String(raw ?? "").trim();
  if (!text) throw new Error("url is required.");
  if (/^(javascript|data|file|vbscript):/i.test(text))
    throw new Error("Only http and https pages can be opened.");
  if (/^https?:\/\//i.test(text)) return text;
  if (
    /^[\w-]+(\.[\w-]+)+(:\d+)?(\/|$)/.test(text) ||
    /^localhost(:\d+)?/.test(text)
  )
    return `${text.startsWith("localhost") ? "http" : "https"}://${text}`;
  return `https://www.google.com/search?q=${encodeURIComponent(text)}`;
}

/* ------------------------------------------------------------------ */
/* Content script                                                      */
/* ------------------------------------------------------------------ */

async function ensureContent(tab: chrome.tabs.Tab) {
  if (tab.id === undefined) throw new Error("That tab has no id.");
  if (restricted(tab.url ?? tab.pendingUrl))
    throw new Error(
      `Codex cannot work on browser pages such as ${tab.url}. Open a website first.`,
    );
  if (tab.discarded) await chrome.tabs.update(tab.id, {}).catch(() => {});
  try {
    const reply = await chrome.tabs.sendMessage<ContentResponse>(
      tab.id,
      { type: "ping" } satisfies ContentRequest,
      { frameId: 0 },
    );
    if (reply?.ok) return;
  } catch {
    // not injected yet
  }
  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    files: ["content.js"],
  });
}

async function inTab(
  tab: chrome.tabs.Tab,
  request: ContentRequest,
): Promise<string> {
  await ensureContent(tab);
  const reply = await chrome.tabs
    .sendMessage<ContentResponse>(tab.id!, request, { frameId: 0 })
    .catch((error) => ({
      ok: false as const,
      error: error instanceof Error ? error.message : String(error),
    }));
  if (!reply)
    throw new Error(
      "The page did not answer (it may be navigating). Try again.",
    );
  if (!reply.ok) throw new Error(reply.error);
  return reply.result;
}

async function settle(tab: chrome.tabs.Tab) {
  await new Promise((resolve) => setTimeout(resolve, 350));
  const now = await chrome.tabs.get(tab.id!).catch(() => undefined);
  if (now?.status === "loading") await waitForLoad(tab.id!, 12_000);
}

async function describeTab(tabId: number) {
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  return tab
    ? `Tab ${tabId}: "${tab.title ?? ""}" — ${tab.url ?? ""}`
    : `Tab ${tabId} closed.`;
}

/* ------------------------------------------------------------------ */
/* Screenshots                                                         */
/* ------------------------------------------------------------------ */

async function screenshot(tab: chrome.tabs.Tab): Promise<string> {
  if (tab.active) {
    const url = await chrome.tabs.captureVisibleTab(tab.windowId, {
      format: "jpeg",
      quality: 70,
    });
    return url.slice(url.indexOf(",") + 1);
  }
  // Background tabs: capture through the debugger protocol, then detach.
  const target = { tabId: tab.id! };
  await chrome.debugger.attach(target, "1.3");
  try {
    const result = await chrome.debugger.sendCommand<{ data: string }>(
      target,
      "Page.captureScreenshot",
      { format: "jpeg", quality: 70 },
    );
    return result.data;
  } finally {
    await chrome.debugger.detach(target).catch(() => {});
  }
}

/* ------------------------------------------------------------------ */
/* Tools                                                               */
/* ------------------------------------------------------------------ */

const text = (value: string): ToolResult => ({ text: value });

async function runTool(
  name: string,
  args: Record<string, any>,
): Promise<ToolResult> {
  const readOnly = [
    "browser_tabs",
    "browser_snapshot",
    "browser_screenshot",
    "browser_get_text",
    "browser_wait",
  ].includes(name);
  if (!readOnly && Date.now() < stoppedUntil)
    throw Object.assign(
      new Error(
        "The user pressed Stop. Do not continue; ask the user what to do next.",
      ),
      { code: "stopped" },
    );

  switch (name) {
    case "browser_tabs": {
      const tabs = await chrome.tabs.query({});
      const current = (await targetTab().catch(() => undefined))?.id;
      const lines = tabs.map((tab) => {
        const flags = [
          tab.id === current ? "current" : "",
          tab.active ? "active" : "",
          tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE ? "grouped" : "",
        ].filter(Boolean);
        return `- [${tab.id}] ${tab.title ?? ""} — ${tab.url ?? tab.pendingUrl ?? ""}${flags.length ? ` (${flags.join(", ")})` : ""}`;
      });
      return text(`Open tabs:\n${lines.join("\n")}`);
    }
    case "browser_snapshot": {
      const tab = await targetTab(args.tab_id);
      currentTabId = tab.id!;
      return text(`Tab ${tab.id}\n${await inTab(tab, { type: "snapshot" })}`);
    }
    case "browser_get_text": {
      const tab = await targetTab(args.tab_id);
      return text(await inTab(tab, { type: "text", ref: args.ref }));
    }
    case "browser_screenshot": {
      const tab = await targetTab(args.tab_id);
      const data = await screenshot(tab);
      return {
        text: `Screenshot of ${await describeTab(tab.id!)}`,
        image: { data, mimeType: "image/jpeg" },
      };
    }
    case "browser_wait": {
      const tab = await targetTab(args.tab_id);
      return text(
        await inTab(tab, {
          type: "wait",
          text: args.text,
          textGone: args.text_gone,
          timeMs: args.time_ms,
        }),
      );
    }
    case "browser_navigate": {
      const tab = await targetTab(args.tab_id);
      const url = normalizeUrl(args.url);
      await chrome.tabs.update(tab.id!, { url });
      currentTabId = tab.id!;
      await waitForLoad(tab.id!);
      return text(
        `Opened ${url}. ${await describeTab(tab.id!)}. Call browser_snapshot to read it.`,
      );
    }
    case "browser_open_tab": {
      const url = normalizeUrl(args.url);
      const anchor = await activeTab();
      const tab = await chrome.tabs.create({
        url,
        active: args.active === true,
        ...(anchor ? { windowId: anchor.windowId } : {}),
      });
      await addToAgentGroup(tab);
      currentTabId = tab.id!;
      await waitForLoad(tab.id!);
      return text(
        `Opened ${url} in tab ${tab.id} (now the current tab). ${await describeTab(tab.id!)}`,
      );
    }
    case "browser_switch_tab": {
      const tab = await targetTab(args.tab_id);
      currentTabId = tab.id!;
      if (args.focus === true) {
        await chrome.tabs.update(tab.id!, { active: true });
        await chrome.windows
          .update(tab.windowId, { focused: true })
          .catch(() => {});
      }
      return text(`Current tab is now ${await describeTab(tab.id!)}.`);
    }
    case "browser_close_tab": {
      const tab = await targetTab(args.tab_id);
      const group = await agentGroupId(tab.windowId);
      if (group === undefined || tab.groupId !== group)
        throw new Error(
          'Codex only closes tabs it opened (in the "Codex" tab group). Ask the user to close this tab.',
        );
      await chrome.tabs.remove(tab.id!);
      if (currentTabId === tab.id) currentTabId = null;
      return text(`Closed tab ${tab.id}.`);
    }
    case "browser_history": {
      const tab = await targetTab(args.tab_id);
      if (args.direction === "forward") await chrome.tabs.goForward(tab.id!);
      else await chrome.tabs.goBack(tab.id!);
      await waitForLoad(tab.id!, 10_000);
      return text(
        `Went ${args.direction === "forward" ? "forward" : "back"}. ${await describeTab(tab.id!)}`,
      );
    }
    case "browser_click": {
      const tab = await targetTab(args.tab_id);
      currentTabId = tab.id!;
      const result = await inTab(tab, {
        type: "click",
        ref: String(args.ref ?? ""),
        double: args.double_click === true,
        button: args.button,
      });
      await settle(tab);
      return text(`${result} ${await describeTab(tab.id!)}`);
    }
    case "browser_type": {
      const tab = await targetTab(args.tab_id);
      currentTabId = tab.id!;
      const result = await inTab(tab, {
        type: "type",
        ref: String(args.ref ?? ""),
        text: String(args.text ?? ""),
        clear: args.clear === true,
        submit: args.submit === true,
      });
      if (args.submit === true) await settle(tab);
      return text(result);
    }
    case "browser_press_key": {
      const tab = await targetTab(args.tab_id);
      currentTabId = tab.id!;
      const result = await inTab(tab, {
        type: "key",
        key: String(args.key ?? ""),
      });
      await settle(tab);
      return text(`${result} ${await describeTab(tab.id!)}`);
    }
    case "browser_select_option": {
      const tab = await targetTab(args.tab_id);
      return text(
        await inTab(tab, {
          type: "select",
          ref: String(args.ref ?? ""),
          values: Array.isArray(args.values) ? args.values.map(String) : [],
        }),
      );
    }
    case "browser_hover": {
      const tab = await targetTab(args.tab_id);
      return text(
        await inTab(tab, { type: "hover", ref: String(args.ref ?? "") }),
      );
    }
    case "browser_scroll": {
      const tab = await targetTab(args.tab_id);
      return text(
        await inTab(tab, {
          type: "scroll",
          direction: String(args.direction ?? "down"),
          ref: args.ref,
          amount: typeof args.amount === "number" ? args.amount : 1,
        }),
      );
    }
  }
  throw Object.assign(new Error(`Unknown tool ${name}.`), {
    code: "invalid-input",
  });
}

/* ------------------------------------------------------------------ */
/* Side panel and content messages                                     */
/* ------------------------------------------------------------------ */

async function pageContext(): Promise<PageContext | null> {
  const tab = await activeTab();
  if (!tab?.id) return null;
  return {
    tabId: tab.id,
    title: tab.title ?? "",
    url: tab.url ?? "",
    favIconUrl: tab.favIconUrl,
  };
}

async function stop() {
  stoppedUntil = Date.now() + STOP_MS;
  const tab = await targetTab().catch(() => undefined);
  if (tab?.id !== undefined)
    await chrome.tabs
      .sendMessage(tab.id, {
        type: "agent",
        state: "stopped",
      } satisfies ContentRequest)
      .catch(() => {});
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const reply = (work: Promise<unknown>) => {
    work.then(sendResponse, (error) =>
      sendResponse({
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return true;
  };
  switch (message?.type) {
    case "stop":
      return reply(stop().then(() => ({ stopped: true })));
    case "resume":
      stoppedUntil = 0;
      sendResponse({ resumed: true });
      return false;
    case "context":
      return reply(pageContext());
    case "status":
      connect();
      sendResponse({ connected: socket?.readyState === WebSocket.OPEN });
      return false;
    case "set-current-tab":
      if (typeof message.tabId === "number") currentTabId = message.tabId;
      sendResponse({ ok: true });
      return false;
  }
  return false;
});

chrome.tabs.onActivated.addListener(() => {
  void pageContext().then((context) =>
    chrome.runtime
      .sendMessage({ type: "context-changed", context })
      .catch(() => {}),
  );
});
chrome.tabs.onUpdated.addListener((_tabId, change) => {
  if (change.title || change.url || change.status === "complete")
    void pageContext().then((context) =>
      chrome.runtime
        .sendMessage({ type: "context-changed", context })
        .catch(() => {}),
    );
});
chrome.tabs.onRemoved.addListener((tabId) => {
  if (tabId === currentTabId) currentTabId = null;
});

/* ------------------------------------------------------------------ */
/* Side panel view (right-click the toolbar icon)                     */
/* ------------------------------------------------------------------ */

const VIEW_MENU: Array<{ id: string; title: string; view: PanelView }> = [
  { id: "panel-view-deck", title: "Side panel: Codex Deck", view: "deck" },
  { id: "panel-view-chat", title: "Side panel: compact chat", view: "chat" },
];

async function setUpViewMenu() {
  const view = panelViewOf(
    (await chrome.storage.local.get(PANEL_VIEW_KEY))[PANEL_VIEW_KEY],
  );
  chrome.contextMenus.removeAll(() => {
    for (const item of VIEW_MENU)
      chrome.contextMenus.create({
        id: item.id,
        title: item.title,
        type: "radio",
        checked: item.view === view,
        contexts: ["action"],
      });
  });
}

chrome.contextMenus.onClicked.addListener((info) => {
  const item = VIEW_MENU.find((entry) => entry.id === info.menuItemId);
  if (item) void chrome.storage.local.set({ [PANEL_VIEW_KEY]: item.view });
});

// The panel can switch views too (Compact chat on the fallback screen).
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !(PANEL_VIEW_KEY in changes)) return;
  const view = panelViewOf(changes[PANEL_VIEW_KEY]!.newValue);
  for (const item of VIEW_MENU)
    chrome.contextMenus.update(item.id, { checked: item.view === view });
});

function init() {
  void chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch(() => {});
  chrome.alarms.create("codex-deck-bridge", { periodInMinutes: 0.5 });
  void setUpViewMenu().catch(() => {});
  connect();
}

chrome.runtime.onInstalled.addListener(init);
chrome.runtime.onStartup.addListener(init);
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "codex-deck-bridge") connect();
});
init();
