import { abbreviateHomePath } from "./session-list-model";

const LEFT_TO_RIGHT_MARK = "‎";

/**
 * Path inputs lay an empty field out right-to-left so a long placeholder
 * shows its tail (`.project-path-placeholder-tail`). That also moves a
 * leading or trailing slash to the other end ("/a/b" reads "a/b/"), so the
 * text is wrapped in left-to-right marks that keep every slash in place.
 */
export function formatPathPlaceholder(text: string): string {
  return `${LEFT_TO_RIGHT_MARK}${text}${LEFT_TO_RIGHT_MARK}`;
}

const MATCH = 1;
const CONSECUTIVE_BONUS = 9;
const FOLDER_START_BONUS = 9;
const WORD_START_BONUS = 7;
const FOLDER_NAME_BONUS = 10;
const GAP_PENALTY = 0.1;

function lastSegmentStart(path: string): number {
  const trimmed = path.replace(/[\\/]+$/u, "");
  return Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")) + 1;
}

function characterBonus(text: string, index: number, nameStart: number) {
  const before = index === 0 ? "/" : text[index - 1]!;
  let bonus = MATCH;
  if (before === "/" || before === "\\") bonus += FOLDER_START_BONUS;
  else if ("-_. ".includes(before)) bonus += WORD_START_BONUS;
  if (index >= nameStart) bonus += FOLDER_NAME_BONUS;
  return bonus;
}

/**
 * Scores one lower-cased query term against one lower-cased path, or returns
 * null when the term's characters do not all appear in order. It finds the
 * best placement of those characters (as fzy does): runs of adjacent
 * characters, starts of folder names and words, and the project folder's own
 * name score highest, and gaps cost a little.
 */
function scoreTerm(
  text: string,
  term: string,
  nameStart: number,
): number | null {
  const length = text.length;
  if (term.length > length) return null;
  const bonuses = Array.from({ length }, (_, index) =>
    characterBonus(text, index, nameStart),
  );
  // endingAt[j]: best score with the term so far matched and its last
  // character at j. upTo[j]: best score with its last character at or before
  // j, minus the gap since then.
  let endingAt = new Array<number>(length).fill(-Infinity);
  let upTo = new Array<number>(length).fill(-Infinity);
  for (let termIndex = 0; termIndex < term.length; termIndex += 1) {
    const nextEndingAt = new Array<number>(length).fill(-Infinity);
    const nextUpTo = new Array<number>(length).fill(-Infinity);
    let running = -Infinity;
    for (let index = 0; index < length; index += 1) {
      running -= GAP_PENALTY;
      if (text[index] === term[termIndex]) {
        const score =
          termIndex === 0
            ? bonuses[index]!
            : index === 0
              ? -Infinity
              : Math.max(
                  upTo[index - 1]! + bonuses[index]!,
                  endingAt[index - 1]! + bonuses[index]! + CONSECUTIVE_BONUS,
                );
        nextEndingAt[index] = score;
        running = Math.max(running, score);
      }
      nextUpTo[index] = running;
    }
    endingAt = nextEndingAt;
    upTo = nextUpTo;
  }
  const best = upTo[length - 1]!;
  return Number.isFinite(best) ? best : null;
}

function scorePath(path: string, terms: readonly string[]): number | null {
  const text = path.toLowerCase();
  const nameStart = lastSegmentStart(text);
  let total = 0;
  for (const term of terms) {
    const score = scoreTerm(text, term, nameStart);
    if (score === null) return null;
    total += score;
  }
  return total;
}

/**
 * Fuzzy-filters project paths for what the user has typed so far. Every
 * whitespace-separated term must match, either as written or with the home
 * folder shown as `~`. Results keep the input order (most recent first)
 * among equal scores. An empty query returns the first `limit` projects.
 */
export function searchProjectPaths(
  projects: readonly string[],
  query: string,
  limit: number,
): string[] {
  const terms = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  if (terms.length === 0) return projects.slice(0, limit);

  const matches: { project: string; score: number; order: number }[] = [];
  projects.forEach((project, order) => {
    let best: number | null = null;
    for (const form of new Set([project, abbreviateHomePath(project)])) {
      const score = scorePath(form, terms);
      if (score !== null) best = Math.max(best ?? score, score);
    }
    if (best !== null) matches.push({ project, score: best, order });
  });
  return matches
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, limit)
    .map((match) => match.project);
}
