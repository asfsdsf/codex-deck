import { currentPrefixedToken } from "./composer-token";

export interface ActiveFileMentionToken {
  query: string;
  start: number;
  end: number;
}

const DEFAULT_FILE_MENTION_LIMIT = 40;

function normalizeQuery(query: string): string {
  return query
    .trim()
    .replace(/^["']+/, "")
    .toLowerCase();
}

function basename(path: string): string {
  const slashIndex = path.lastIndexOf("/");
  if (slashIndex === -1) {
    return path;
  }
  return path.slice(slashIndex + 1);
}

function scoreFilePath(path: string, query: string): [number, number] | null {
  const normalizedPath = path.toLowerCase();
  const normalizedBasename = basename(normalizedPath);

  if (normalizedPath === query) {
    return [0, 0];
  }

  if (normalizedPath.startsWith(query)) {
    return [1, normalizedPath.length];
  }

  if (normalizedBasename === query) {
    return [2, 0];
  }

  if (normalizedBasename.startsWith(query)) {
    return [3, normalizedBasename.length];
  }

  const segmentIndex = normalizedPath.indexOf(`/${query}`);
  if (segmentIndex >= 0) {
    return [4, segmentIndex];
  }

  const containsIndex = normalizedPath.indexOf(query);
  if (containsIndex >= 0) {
    return [5, containsIndex];
  }

  return null;
}

export function findActiveFileMentionToken(
  text: string,
  cursor: number,
): ActiveFileMentionToken | null {
  return currentPrefixedToken(text, cursor, "@", false);
}

export function getFileMentionSuggestions(
  query: string,
  files: string[],
  limit: number = DEFAULT_FILE_MENTION_LIMIT,
): string[] {
  const max = Math.max(0, limit);
  if (max === 0 || files.length === 0) {
    return [];
  }

  const normalizedQuery = normalizeQuery(query);
  if (!normalizedQuery) {
    return files.slice(0, max);
  }

  return files
    .map((path) => ({
      path,
      score: scoreFilePath(path, normalizedQuery),
    }))
    .filter(
      (entry): entry is { path: string; score: [number, number] } =>
        entry.score !== null,
    )
    .sort((a, b) => {
      if (a.score[0] !== b.score[0]) {
        return a.score[0] - b.score[0];
      }
      if (a.score[1] !== b.score[1]) {
        return a.score[1] - b.score[1];
      }
      return a.path.localeCompare(b.path);
    })
    .slice(0, max)
    .map((entry) => entry.path);
}
