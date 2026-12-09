/**
 * Large inline media (base64 screenshots in tool results, pasted images,
 * voice input) travels to the conversation view by address and loads only
 * when shown, so a page does not hold every image of a session in memory.
 * Browser-safe: the server makes the addresses, the page resolves them.
 */

/** Inline media at least this long is sent by address. */
export const MIN_EXTERNAL_MEDIA_CHARS = 4096;

// Raster images and audio only: an SVG served from Codex Deck's origin could
// run script when opened on its own.
const MEDIA_DATA_URL =
  /^data:(image\/(?:png|jpe?g|webp|gif|avif|bmp)|audio\/[a-z0-9.+-]+);base64,/i;

const MEDIA_REF =
  /^\/api\/conversation\/[^/?#]+\/media\/[0-9a-f]{32}\?sequence=\d+$/;

/** A data URL the server sends by address (large enough, a safe type). */
export function isExternalMediaDataUrl(value: string): boolean {
  return value.length >= MIN_EXTERNAL_MEDIA_CHARS && MEDIA_DATA_URL.test(value);
}

/** The address of one media item of a session's message. */
export function conversationMediaRef(
  sessionId: string,
  hash: string,
  sequence: number,
): string {
  return `/api/conversation/${encodeURIComponent(sessionId)}/media/${hash}?sequence=${sequence}`;
}

/** Whether a media source is an address to load (not inline data). */
export function isConversationMediaRef(value: unknown): value is string {
  return typeof value === "string" && MEDIA_REF.test(value);
}
