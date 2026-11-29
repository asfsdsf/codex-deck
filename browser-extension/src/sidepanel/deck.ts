import { BRIDGE_ORIGIN, DEFAULT_DECK_URL, type PageContext } from "../shared";

/** What the bridge reports (see browser-control/bridge.mjs). */
export interface BridgeStatus {
  running: boolean;
  extensionConnected: boolean;
  browserControl: boolean;
  deck: { url: string | null; defaultCwd: string | null } | null;
}

export async function fetchBridgeStatus(): Promise<BridgeStatus | null> {
  try {
    const response = await fetch(`${BRIDGE_ORIGIN}/status`, {
      cache: "no-store",
      signal: AbortSignal.timeout(2000),
    });
    return response.ok ? ((await response.json()) as BridgeStatus) : null;
  } catch {
    return null;
  }
}

export interface Settings {
  deckUrl: string;
  cwd: string;
}

export interface ChatRecord {
  threadId: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  pageTitle?: string;
  pageUrl?: string;
}

export async function loadSettings(): Promise<Partial<Settings>> {
  const stored = await chrome.storage.local.get(["deckUrl", "cwd"]);
  return { deckUrl: stored.deckUrl, cwd: stored.cwd };
}

export async function saveSettings(settings: Partial<Settings>) {
  await chrome.storage.local.set(settings);
}

export async function loadChats(): Promise<ChatRecord[]> {
  const stored = await chrome.storage.local.get("chats");
  return Array.isArray(stored.chats) ? stored.chats : [];
}

export async function saveChat(record: ChatRecord) {
  const chats = (await loadChats()).filter(
    (chat) => chat.threadId !== record.threadId,
  );
  chats.unshift(record);
  await chrome.storage.local.set({
    chats: chats.slice(0, 50),
    lastThreadId: record.threadId,
  });
}

export async function lastThreadId(): Promise<string | null> {
  const stored = await chrome.storage.local.get("lastThreadId");
  return typeof stored.lastThreadId === "string" ? stored.lastThreadId : null;
}

export async function forgetLastThread() {
  await chrome.storage.local.remove("lastThreadId");
}

export function resolveDeckUrl(
  settings: Partial<Settings>,
  bridge: BridgeStatus | null,
): string {
  return (settings.deckUrl || bridge?.deck?.url || DEFAULT_DECK_URL).replace(
    /\/+$/,
    "",
  );
}

/* ------------------------------------------------------------------ */
/* Codex Deck API                                                      */
/* ------------------------------------------------------------------ */

export interface ContentBlock {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
}

export interface ConversationMessage {
  type: string;
  turnId?: string;
  sequence?: number;
  streaming?: boolean;
  timestamp?: string;
  message?: {
    role: string;
    content: string | ContentBlock[];
    phase?: "commentary" | "final_answer";
  };
  summary?: string;
}

export interface ApprovalRequest {
  requestId: string;
  kind: string;
  reason: string | null;
  command: string | null;
  cwd: string | null;
  availableDecisions: Array<{ id: string; label: string; description: string }>;
}

export class DeckClient {
  constructor(readonly baseUrl: string) {}

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers: { "Content-Type": "application/json", ...(init.headers ?? {}) },
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok)
      throw new Error(
        (body as { error?: string }).error ??
          `Codex Deck answered ${response.status}.`,
      );
    return body as T;
  }

  async health(): Promise<boolean> {
    try {
      await this.request("/api/system/context", {
        signal: AbortSignal.timeout(2500),
      });
      return true;
    } catch {
      return false;
    }
  }

  async createThread(cwd: string): Promise<string> {
    const { threadId } = await this.request<{ threadId: string }>(
      "/api/codex/threads",
      {
        method: "POST",
        body: JSON.stringify({ cwd }),
      },
    );
    return threadId;
  }

  async send(threadId: string, text: string): Promise<void> {
    await this.request(
      `/api/codex/threads/${encodeURIComponent(threadId)}/messages`,
      {
        method: "POST",
        body: JSON.stringify({ text }),
      },
    );
  }

  async state(
    threadId: string,
  ): Promise<{ isGenerating: boolean; activeTurnId: string | null }> {
    return this.request(
      `/api/codex/threads/${encodeURIComponent(threadId)}/state`,
    );
  }

  async messages(threadId: string): Promise<ConversationMessage[]> {
    const body = await this.request<{ messages?: ConversationMessage[] }>(
      `/api/conversation/${encodeURIComponent(threadId)}/messages`,
    );
    return body.messages ?? [];
  }

  async approvals(threadId: string): Promise<ApprovalRequest[]> {
    const body = await this.request<{ requests?: ApprovalRequest[] }>(
      `/api/codex/threads/${encodeURIComponent(threadId)}/requests/approvals`,
    );
    return body.requests ?? [];
  }

  async respond(
    threadId: string,
    requestId: string,
    decisionId: string,
  ): Promise<void> {
    await this.request(
      `/api/codex/threads/${encodeURIComponent(threadId)}/requests/approvals/${encodeURIComponent(requestId)}/respond`,
      { method: "POST", body: JSON.stringify({ decisionId }) },
    );
  }

  async interrupt(threadId: string): Promise<void> {
    await this.request(
      `/api/codex/threads/${encodeURIComponent(threadId)}/interrupt`,
      { method: "POST", body: "{}" },
    );
  }
}

/* ------------------------------------------------------------------ */
/* Page context                                                        */
/* ------------------------------------------------------------------ */

const CONTEXT_OPEN = "<browser_context>";
const CONTEXT_CLOSE = "</browser_context>";

/** Appends what the model needs to work on the page the user is looking at. */
export function withPageContext(
  text: string,
  page: PageContext | null,
): string {
  if (!page) return text;
  return `${text}\n\n${CONTEXT_OPEN}
The user is chatting from the Codex Deck side panel in their browser, looking at tab ${page.tabId}: "${page.title}" (${page.url}).
To read or act on that page, use the Codex Deck browser tools (browser_snapshot, browser_click, browser_type, …) with tab_id ${page.tabId}. Answer in the user's language.
${CONTEXT_CLOSE}`;
}

/** Splits a user message into what the user typed and the page it was about. */
export function splitPageContext(text: string): {
  text: string;
  page: { title: string; url: string } | null;
} {
  const start = text.indexOf(CONTEXT_OPEN);
  if (start < 0) return { text, page: null };
  const end = text.indexOf(CONTEXT_CLOSE, start);
  const block = text.slice(start, end < 0 ? undefined : end);
  const match = /tab \d+: "([\s\S]*?)" \(([^)\s]*)\)/.exec(block);
  return {
    text: text.slice(0, start).trimEnd(),
    page: match ? { title: match[1]!, url: match[2]! } : null,
  };
}
