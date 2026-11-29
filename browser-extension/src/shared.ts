/** Shared between the background worker, the content script and the side panel. */

/** Set by build.mjs: 17860, or another port for the copies the tests build. */
declare const __CODEX_DECK_BRIDGE_PORT__: number;
export const BRIDGE_PORT: number =
  typeof __CODEX_DECK_BRIDGE_PORT__ === "number"
    ? __CODEX_DECK_BRIDGE_PORT__
    : 17860;
export const BRIDGE_ORIGIN = `http://127.0.0.1:${BRIDGE_PORT}`;
export const BRIDGE_SOCKET = `ws://127.0.0.1:${BRIDGE_PORT}/extension`;
export const DEFAULT_DECK_URL = "http://127.0.0.1:12001";
export const AGENT_GROUP_TITLE = "Codex";

/** What the side panel shows: Codex Deck itself (default) or the compact chat. */
export type PanelView = "deck" | "chat";
export const PANEL_VIEW_KEY = "panelView";
export const panelViewOf = (value: unknown): PanelView =>
  value === "chat" ? "chat" : "deck";

/** Tool result the background sends back to the bridge (→ MCP content). */
export interface ToolResult {
  text: string;
  image?: { data: string; mimeType: string };
}

/** Messages from the background to the content script. */
export type ContentRequest =
  | { type: "ping" }
  | { type: "snapshot" }
  | { type: "text"; ref?: string }
  | { type: "click"; ref: string; double?: boolean; button?: string }
  | {
      type: "type";
      ref: string;
      text: string;
      clear?: boolean;
      submit?: boolean;
    }
  | { type: "key"; key: string }
  | { type: "select"; ref: string; values: string[] }
  | { type: "hover"; ref: string }
  | { type: "scroll"; direction: string; ref?: string; amount?: number }
  | { type: "wait"; text?: string; textGone?: string; timeMs?: number }
  | { type: "agent"; state: "working" | "idle" | "stopped"; label?: string };

export type ContentResponse =
  | { ok: true; result: string }
  | { ok: false; error: string };

/** The tab the side panel is showing, for the chat's context. */
export type { PageContext } from "./page-context";
