import { useCallback, useEffect, useState } from "react";
import {
  isEmbedMessage,
  SIDE_PANEL_EMBED,
  type EmbedMessage,
  type PageContext,
} from "../browser-extension/src/page-context";

/**
 * Codex Deck inside the Codex Deck Browser extension's side panel: the panel
 * frames this page (`?embed=browser-sidepanel`) and tells it which tab the
 * user is looking at, so messages can carry that page to Codex.
 */

/** The extension's origin, pinned by its manifest key. */
const EXTENSION_ORIGIN = "chrome-extension://chmieadiakpljdbkbfhibpiojminjidg";

/** The side panel's origin when this page is framed by it, else null. */
function sidePanelOrigin(): string | null {
  if (typeof window === "undefined" || window.parent === window) return null;
  if (
    new URLSearchParams(window.location.search).get("embed") !==
    SIDE_PANEL_EMBED
  )
    return null;
  // Only the extension itself counts, not any page that frames us with the flag.
  const parent = window.location.ancestorOrigins?.[0] ?? null;
  return parent === EXTENSION_ORIGIN ? parent : null;
}

/** Whether this page runs in the browser extension's side panel. */
export function isBrowserSidePanel(): boolean {
  return sidePanelOrigin() !== null;
}

function post(origin: string, message: EmbedMessage) {
  window.parent.postMessage(message, origin);
}

/**
 * The tab the user is looking at, as the side panel reports it (null when
 * not embedded or no web page is open), and a way to tell the panel that a
 * message about that tab is being sent.
 */
export function useBrowserSidePanelPage(): {
  embedded: boolean;
  page: PageContext | null;
  announceSending: (tabId: number) => void;
} {
  const [origin] = useState(sidePanelOrigin);
  const [page, setPage] = useState<PageContext | null>(null);

  useEffect(() => {
    if (!origin) return;
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window.parent || event.origin !== origin) return;
      if (!isEmbedMessage(event.data) || event.data.type !== "codex-deck:page")
        return;
      const next = event.data.page;
      setPage(
        next && /^https?:/.test(next.url) && Number.isInteger(next.tabId)
          ? next
          : null,
      );
    };
    window.addEventListener("message", onMessage);
    post(origin, { type: "codex-deck:embed-ready" });
    return () => window.removeEventListener("message", onMessage);
  }, [origin]);

  const announceSending = useCallback(
    (tabId: number) => {
      if (origin) post(origin, { type: "codex-deck:sending", tabId });
    },
    [origin],
  );

  return { embedded: origin !== null, page, announceSending };
}
