import { useCallback, useEffect, useRef, useState } from "react";
import { MessageSquare, RefreshCw } from "lucide-react";
import App from "./App";
import {
  DeckClient,
  fetchBridgeStatus,
  loadSettings,
  resolveDeckUrl,
} from "./deck";
import {
  isEmbedMessage,
  SIDE_PANEL_EMBED,
  type EmbedMessage,
  type PageContext,
} from "../page-context";
import { PANEL_VIEW_KEY, panelViewOf, type PanelView } from "../shared";

/**
 * The side panel shows Codex Deck itself, the way ChatGPT's extension shows
 * the ChatGPT app: the web app runs in a frame and the panel tells it which
 * tab the user is looking at. The compact chat (App) is the alternative,
 * chosen from the extension's context menu.
 */

export default function Root() {
  const [view, setView] = useState<PanelView | null>(null);
  useEffect(() => {
    void chrome.storage.local
      .get(PANEL_VIEW_KEY)
      .then((stored) => setView(panelViewOf(stored[PANEL_VIEW_KEY])));
    const listener = (
      changes: Record<string, { newValue?: unknown }>,
      area: string,
    ) => {
      if (area === "local" && PANEL_VIEW_KEY in changes)
        setView(panelViewOf(changes[PANEL_VIEW_KEY]!.newValue));
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }, []);
  if (view === null) return null;
  return view === "chat" ? <App /> : <DeckView />;
}

type Connection =
  | { state: "checking" }
  | { state: "ok"; url: string }
  | { state: "down"; url: string };

function DeckView() {
  const [connection, setConnection] = useState<Connection>({
    state: "checking",
  });
  const frame = useRef<HTMLIFrameElement>(null);
  const page = useRef<PageContext | null>(null);
  const [attempt, setAttempt] = useState(0);

  // Find Codex Deck (settings, else what the bridge publishes) and check it answers.
  useEffect(() => {
    let stopped = false;
    void (async () => {
      const url = resolveDeckUrl(
        await loadSettings(),
        await fetchBridgeStatus(),
      );
      const ok = await new DeckClient(url).health();
      if (!stopped) setConnection({ state: ok ? "ok" : "down", url });
    })();
    return () => {
      stopped = true;
    };
  }, [attempt]);

  // While Codex Deck is down, keep checking so the panel recovers by itself.
  useEffect(() => {
    if (connection.state !== "down") return;
    const timer = setTimeout(() => setAttempt((value) => value + 1), 4000);
    return () => clearTimeout(timer);
  }, [connection]);

  const origin =
    connection.state === "ok" ? new URL(connection.url).origin : null;

  const postToDeck = useCallback(
    (message: EmbedMessage) => {
      // Only to Codex Deck's own origin, whatever the frame navigated to.
      if (origin) frame.current?.contentWindow?.postMessage(message, origin);
    },
    [origin],
  );

  // The tab the user is looking at, passed on to Codex Deck as it changes.
  useEffect(() => {
    const send = () =>
      postToDeck({ type: "codex-deck:page", page: page.current });
    void chrome.runtime
      .sendMessage<PageContext | null>({ type: "context" })
      .catch(() => null)
      .then((context) => {
        page.current = context ?? null;
        send();
      });
    const listener = (message: any) => {
      if (message?.type !== "context-changed") return;
      page.current = message.context ?? null;
      send();
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, [postToDeck]);

  // Messages from Codex Deck: it is ready, or it sends a message about a tab.
  useEffect(() => {
    if (!origin) return;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== origin) return;
      if (event.source !== frame.current?.contentWindow) return;
      if (!isEmbedMessage(event.data)) return;
      if (event.data.type === "codex-deck:embed-ready")
        postToDeck({ type: "codex-deck:page", page: page.current });
      if (event.data.type === "codex-deck:sending") {
        const { tabId } = event.data;
        // A new request lifts a Stop and points the browser tools at that tab.
        void chrome.runtime.sendMessage({ type: "resume" }).catch(() => {});
        void chrome.runtime
          .sendMessage({ type: "set-current-tab", tabId })
          .catch(() => {});
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [origin, postToDeck]);

  if (connection.state === "ok")
    return (
      <iframe
        ref={frame}
        className="deck-frame"
        title="Codex Deck"
        src={`${connection.url}/?embed=${SIDE_PANEL_EMBED}`}
        allow="clipboard-read; clipboard-write; microphone"
      />
    );

  return (
    <div className="deck-unavailable">
      <div className="empty">
        <img className="empty-logo" src="icons/icon-128.png" alt="" />
        {connection.state === "checking" ? (
          <h1>Connecting to Codex Deck…</h1>
        ) : (
          <>
            <h1>Can't reach Codex Deck</h1>
            <p>
              Start Codex Deck on this computer. The panel opens it as soon as
              it answers at <code>{connection.url}</code>.
            </p>
            <div className="deck-unavailable-actions">
              <button
                type="button"
                className="button primary"
                onClick={() => setAttempt((value) => value + 1)}
              >
                <RefreshCw size={14} /> Try again
              </button>
              <button
                type="button"
                className="button"
                onClick={() =>
                  void chrome.storage.local.set({ [PANEL_VIEW_KEY]: "chat" })
                }
              >
                <MessageSquare size={14} /> Compact chat
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
