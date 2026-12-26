import type { SessionFileContentResponse } from "@codex-deck/api";
import { isAbsoluteFilePath } from "../../web/path-utils";

/** Files with more pages are not read whole for a file viewer. */
export const VIEWER_MAX_PAGES = 64;

/**
 * The workspace path a link in `basePath` points to: relative to its folder,
 * or to the workspace root when it starts with "/". Null for URLs, fragments
 * and paths that climb above the root.
 */
export function resolveWorkspaceHref(
  basePath: string | null,
  href: string,
): string | null {
  // A message can open a single file outside the workspace, never its neighbours.
  if (basePath && isAbsoluteFilePath(basePath)) return null;
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(href)) return null;
  let path: string;
  try {
    path = decodeURIComponent(href.split(/[?#]/)[0]);
  } catch {
    return null;
  }
  const parts = path.startsWith("/")
    ? []
    : (basePath ?? "").split("/").slice(0, -1);
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(part);
  }
  const result = parts.join("/");
  return result && !isAbsoluteFilePath(result) ? result : null;
}

/**
 * The whole text of a file, given its first page; the other pages come from
 * `readPage`. Null for binary or unavailable files, files with more than
 * `maxPages` pages, and pages that do not line up.
 */
export async function readWholeText(
  first: SessionFileContentResponse,
  readPage: (page: number) => Promise<SessionFileContentResponse | null>,
  maxPages = VIEWER_MAX_PAGES,
): Promise<string | null> {
  if (first.isBinary || first.unavailableReason) return null;
  const totalPages = Math.max(first.totalPages || 1, 1);
  if (totalPages > maxPages) return null;
  if (first.page > 1) {
    const start = await readPage(1);
    if (!start || start.page !== 1) return null;
    return readWholeText(start, readPage, maxPages);
  }
  const chunks = [first.content];
  for (let page = 2; page <= totalPages; page += 1) {
    const next = await readPage(page);
    if (!next || next.page !== page || next.isBinary || next.unavailableReason)
      return null;
    chunks.push(next.content);
  }
  return chunks.join("");
}
