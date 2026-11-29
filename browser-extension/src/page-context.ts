/**
 * The page a side panel message is about, shared by the extension and the
 * Codex Deck web app (which runs embedded in the side panel). Pure: no
 * browser or extension APIs, so both builds can import it.
 */

/** The browser tab the user is looking at. */
export interface PageContext {
  tabId: number;
  title: string;
  url: string;
  favIconUrl?: string;
}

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

/* ------------------------------------------------------------------ */
/* Side panel ⇄ embedded Codex Deck                                    */
/* ------------------------------------------------------------------ */

/** Query value that tells Codex Deck it runs inside the side panel. */
export const SIDE_PANEL_EMBED = "browser-sidepanel";

/**
 * Messages between the side panel (an extension page) and Codex Deck in its
 * iframe. Codex Deck accepts them only from the pinned extension origin; the
 * side panel posts only to Codex Deck's own origin.
 */
export type EmbedMessage =
  /** Codex Deck → side panel: ready to receive the page. */
  | { type: "codex-deck:embed-ready" }
  /** Side panel → Codex Deck: the tab the user is looking at (null: none usable). */
  | { type: "codex-deck:page"; page: PageContext | null }
  /** Codex Deck → side panel: a message about this tab is being sent. */
  | { type: "codex-deck:sending"; tabId: number };

export function isEmbedMessage(value: unknown): value is EmbedMessage {
  if (!value || typeof value !== "object") return false;
  const type = (value as { type?: unknown }).type;
  return (
    type === "codex-deck:embed-ready" ||
    type === "codex-deck:page" ||
    type === "codex-deck:sending"
  );
}
