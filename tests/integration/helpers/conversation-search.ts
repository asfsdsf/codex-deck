import type { Page } from "@playwright/test";

export interface ConversationSearchHighlights {
  /** Every painted match, the active one included. */
  total: number;
  active: number;
  activeText: string | null;
  activeMessage: number | null;
  activeInViewport: boolean;
}

/** Reads the matches painted with the CSS Custom Highlight API. */
export async function readConversationSearchHighlights(
  page: Page,
): Promise<ConversationSearchHighlights> {
  return page.evaluate(() => {
    const matches = CSS.highlights.get("conversation-search");
    const active = CSS.highlights.get("conversation-search-active");
    const [first] = active ? Array.from(active) : [];
    let activeText: string | null = null;
    let activeMessage: number | null = null;
    let activeInViewport = false;
    if (first) {
      const range = document.createRange();
      range.setStart(first.startContainer, first.startOffset);
      range.setEnd(first.endContainer, first.endOffset);
      activeText = range.toString();
      const message = first.startContainer.parentElement
        ?.closest<HTMLElement>("[data-conversation-message]")
        ?.getAttribute("data-conversation-message");
      activeMessage = message ? Number(message) : null;
      const rect = range.getBoundingClientRect();
      const viewport = document
        .querySelector("[data-conversation-scroll]")
        ?.getBoundingClientRect();
      activeInViewport =
        !!viewport &&
        rect.height > 0 &&
        rect.top >= viewport.top &&
        rect.bottom <= viewport.bottom;
    }
    const activeCount = active?.size ?? 0;
    return {
      total: (matches?.size ?? 0) + activeCount,
      active: activeCount,
      activeText,
      activeMessage,
      activeInViewport,
    };
  });
}
