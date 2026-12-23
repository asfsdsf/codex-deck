/**
 * Titles and times for the DeepSeek harness session list. dsh's ACP
 * `session/list` sends only each session's id and folder. dsh's own session
 * list (`@deepseek-ai/dsh-api-session-controller`, `list.ts`) reads a
 * session that is not open from its projection cache instead of its log: one
 * small JSON document per session, `<home>/storages/session_projcache/
 * sessions/<id>.json` (`@deepseek-ai/dsh-session-projection-cache`), rewritten
 * at each turn's end. This reads the same rows the same way:
 *
 * - `title`: the session's latest title (`session/title`);
 * - `sessionListMetadata.lastPromptAt`: when the user last wrote; the
 *   session's time is the later of it and the session's creation, as dsh
 *   lists it.
 *
 * As dsh does, a record counts only when it was written for the listed
 * session (same folder); otherwise, and for sessions without a record, the
 * time is the session log's last change and there is no title. Records are
 * read again only when they change, so a list costs one `stat` per session.
 */
import { readdir, stat, readFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  AgentSessionDetails,
  AgentSessionsRequest,
} from "../agents/extensions";
import { findSessionFileAsync } from "./history";

/** Record versions dsh reads (the current one and its `compatibleVersions`). */
const CACHE_VERSIONS = new Set([3, 4, 5, 6, 7]);
/** dsh stores a record under its key only when the key is path-safe. */
const SAFE_KEY = /^[A-Za-z0-9_-]+$/;
/** Parsed records kept, by file; the oldest go first. */
const MAX_REMEMBERED = 4000;

/** What a session's cache record says. */
interface CachedSession {
  cwd: string | null;
  createdAt: number | null;
  title: string | null;
  lastPromptAt: number | null;
}

const remembered = new Map<
  string,
  { mtimeMs: number; size: number; session: CachedSession | null }
>();

/** The folder of dsh's per-session cache records. */
export function sessionCacheFolder(home: string): string {
  return join(home, "storages", "session_projcache", "sessions");
}

/** A row's value, when the row is `{ver, seq, val}`. */
function rowValue(rows: Record<string, unknown>, key: string): unknown {
  const row = rows[key];
  return row && typeof row === "object" && "val" in row
    ? (row as { val: unknown }).val
    : undefined;
}

/** The parts of a record document the list needs; null when it is not one. */
export function parseSessionRecord(text: string): CachedSession | null {
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    return null;
  }
  if (!document || typeof document !== "object") return null;
  const { version, record } = document as { version?: unknown; record?: any };
  if (typeof version !== "number" || !CACHE_VERSIONS.has(version)) return null;
  if (!record || typeof record !== "object") return null;
  const identity = record.identity ?? {};
  const rows =
    record.rows && typeof record.rows === "object" ? record.rows : {};
  const title = rowValue(rows, "title");
  const metadata = rowValue(rows, "sessionListMetadata") as
    | { lastPromptAt?: unknown }
    | null
    | undefined;
  const number = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) ? value : null;
  return {
    cwd: typeof identity.cwd === "string" ? identity.cwd : null,
    createdAt: number(identity.createdAt),
    title: typeof title === "string" && title.trim() ? title.trim() : null,
    lastPromptAt: number(metadata?.lastPromptAt),
  };
}

/** A session's cache record, parsed again only when its file changed. */
async function cachedSession(path: string): Promise<CachedSession | null> {
  let info;
  try {
    info = await stat(path);
  } catch {
    remembered.delete(path);
    return null;
  }
  const known = remembered.get(path);
  if (known && known.mtimeMs === info.mtimeMs && known.size === info.size)
    return known.session;
  let session: CachedSession | null = null;
  try {
    session = parseSessionRecord(await readFile(path, "utf8"));
  } catch {
    session = null;
  }
  remembered.delete(path);
  remembered.set(path, { mtimeMs: info.mtimeMs, size: info.size, session });
  while (remembered.size > MAX_REMEMBERED)
    remembered.delete(remembered.keys().next().value!);
  return session;
}

/** When the session's log last changed, for a session without a record. */
async function logTime(
  home: string,
  sessionId: string,
  cwd: string,
  projectDirs: () => Promise<string[]>,
): Promise<number | null> {
  const { path } = await findSessionFileAsync(
    home,
    sessionId,
    cwd,
    projectDirs,
  );
  if (!path) return null;
  try {
    return (await stat(path)).mtimeMs;
  } catch {
    return null;
  }
}

/**
 * Titles and times for a page of dsh's session list, by session id, for the
 * sessions dsh lists without them; null without a home.
 */
export async function describeDshSessions(
  request: AgentSessionsRequest,
  options: { signal?: AbortSignal } = {},
): Promise<Record<string, AgentSessionDetails> | null> {
  const home = request.homePath;
  if (!home) return null;
  const folder = sessionCacheFolder(home);
  const sessionsRoot = join(home, "sessions");
  let projectDirsPromise: Promise<string[]> | null = null;
  const projectDirs = () => {
    projectDirsPromise ??= readdir(sessionsRoot, { withFileTypes: true })
      .then((entries) =>
        entries
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name),
      )
      .catch(() => []);
    return projectDirsPromise;
  };
  const answer: Record<string, AgentSessionDetails> = {};
  await Promise.all(
    request.sessions.map(async ({ sessionId, cwd, title, updatedAt }) => {
      if ((title && updatedAt) || options.signal?.aborted) return;
      const cached = SAFE_KEY.test(sessionId)
        ? await cachedSession(join(folder, `${sessionId}.json`))
        : null;
      // dsh's own check: a record of another folder is another lifecycle's.
      const own = cached && cached.cwd === cwd ? cached : null;
      const time = own
        ? Math.max(own.createdAt ?? 0, own.lastPromptAt ?? 0) || null
        : await logTime(home, sessionId, cwd, projectDirs);
      const details: AgentSessionDetails = {};
      if (!title && own?.title) details.title = own.title;
      if (!updatedAt && time) details.updatedAt = time;
      if (details.title || details.updatedAt) answer[sessionId] = details;
    }),
  );
  return answer;
}
