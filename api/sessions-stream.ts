/**
 * Timing and paging of the shared local stream `/api/sessions/stream`, shared
 * by the server and the browser transport.
 *
 * The server sends a heartbeat as soon as a connection opens, then the
 * session list newest first: the first page as `sessions`, the rest as
 * `sessionsUpdate` pages after the other initial lists, then a heartbeat
 * every interval. Small pages keep a slow or lossy connection delivering
 * events, so the browser can tell a stalled connection from a slow one.
 */
export const SESSIONS_STREAM_FIRST_PAGE_SIZE = 100;
export const SESSIONS_STREAM_PAGE_SIZE = 200;
export const SESSIONS_STREAM_HEARTBEAT_MS = 15_000;
/**
 * A browser reopens a connection that sent nothing for this long after its
 * first heartbeat (three heartbeat intervals).
 */
export const SESSIONS_STREAM_STALE_MS = 3 * SESSIONS_STREAM_HEARTBEAT_MS;
