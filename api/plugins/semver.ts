/**
 * Semantic versions and version ranges for plugin dependencies. Browser-safe.
 *
 * A range is one or more alternatives joined by `||`; an alternative is a list
 * of comparators that must all hold, separated by spaces or commas:
 *
 * - `>=1.2.1`, `>2.1 <3.0.0`, `>=1.0.0, <2.0.0`, `<=2`, `=1.4.0`, `1.4.0`
 * - `^1.2.3` (same major; `^0.2.3` same minor), `~1.2.3` (same minor)
 * - `1.2.x`, `1.x`, `1.2` (any version in that line), `*` or empty (any)
 * - `1.2.3 - 2.0.0` (inclusive)
 *
 * Missing parts in `>`, `>=`, `<` and `<=` count as zero, so `>2.1` means
 * `>2.1.0`. Versions are ordered by semantic version precedence, prereleases
 * included (`1.0.0-beta.1` is below `1.0.0`); build metadata is ignored.
 */

export interface SemVer {
  major: number;
  minor: number;
  patch: number;
  prerelease: Array<string | number>;
}

type Operator = ">" | ">=" | "<" | "<=" | "=";

interface Comparator {
  operator: Operator;
  version: SemVer;
}

/** Alternatives of comparator sets; an empty set matches every version. */
export type VersionRange = Comparator[][];

export const VERSION_RANGE_MAX_LENGTH = 128;

const VERSION_PATTERN =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/;

/** A partial version: `1`, `1.2`, `1.2.3`, `1.x`, `1.2.*`, `1.2.3-beta.1`. */
const PARTIAL_PATTERN =
  /^v?(0|[1-9]\d*|[xX*])(?:\.(0|[1-9]\d*|[xX*]))?(?:\.(0|[1-9]\d*|[xX*]))?(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export class VersionRangeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VersionRangeError";
  }
}

function prereleaseParts(text: string | undefined): Array<string | number> {
  if (!text) return [];
  return text
    .split(".")
    .map((part) => (/^(0|[1-9]\d*)$/.test(part) ? Number(part) : part));
}

/** Parse a full semantic version (`1.2.3`, `v1.2.3-beta.1`); null if invalid. */
export function parseVersion(text: string): SemVer | null {
  const match = VERSION_PATTERN.exec(text.trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: prereleaseParts(match[4]),
  };
}

function compareIdentifiers(
  left: string | number,
  right: string | number,
): number {
  if (typeof left === "number" && typeof right === "number")
    return left - right;
  if (typeof left === "number") return -1;
  if (typeof right === "number") return 1;
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Semantic version precedence: negative, zero or positive. */
export function compareVersions(left: SemVer, right: SemVer): number {
  const core =
    left.major - right.major ||
    left.minor - right.minor ||
    left.patch - right.patch;
  if (core) return Math.sign(core);
  const a = left.prerelease;
  const b = right.prerelease;
  if (!a.length || !b.length) return Math.sign(b.length - a.length);
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    if (index >= a.length) return -1;
    if (index >= b.length) return 1;
    const order = compareIdentifiers(a[index], b[index]);
    if (order) return Math.sign(order);
  }
  return 0;
}

interface Partial {
  /** null for a wildcard or a missing part. */
  major: number | null;
  minor: number | null;
  patch: number | null;
  prerelease: Array<string | number>;
}

function parsePartial(text: string, range: string): Partial {
  const match = PARTIAL_PATTERN.exec(text);
  if (!match)
    throw new VersionRangeError(
      `"${text}" in the version range "${range}" is not a version.`,
    );
  const part = (value: string | undefined) =>
    value === undefined || /^[xX*]$/.test(value) ? null : Number(value);
  const major = part(match[1]);
  const minor = major === null ? null : part(match[2]);
  const patch = minor === null ? null : part(match[3]);
  return { major, minor, patch, prerelease: prereleaseParts(match[4]) };
}

function version(
  major: number,
  minor: number,
  patch: number,
  prerelease: Array<string | number> = [],
): SemVer {
  return { major, minor, patch, prerelease };
}

/** The first version above every version of a partial (`1.2` → `1.3.0`). */
function upperOf(partial: Partial): SemVer | null {
  if (partial.major === null) return null;
  if (partial.minor === null) return version(partial.major + 1, 0, 0);
  if (partial.patch === null)
    return version(partial.major, partial.minor + 1, 0);
  return null;
}

function lowerOf(partial: Partial): SemVer {
  return version(
    partial.major ?? 0,
    partial.minor ?? 0,
    partial.patch ?? 0,
    partial.patch === null ? [] : partial.prerelease,
  );
}

/** The comparators of a bare or `=` version: exact, or its whole line. */
function exactly(partial: Partial): Comparator[] {
  if (partial.major === null) return [];
  const upper = upperOf(partial);
  if (!upper) return [{ operator: "=", version: lowerOf(partial) }];
  return [
    { operator: ">=", version: lowerOf(partial) },
    { operator: "<", version: upper },
  ];
}

function caret(partial: Partial): Comparator[] {
  if (partial.major === null) return [];
  const lower = { operator: ">=" as const, version: lowerOf(partial) };
  let upper: SemVer;
  if (partial.major > 0 || partial.minor === null)
    upper = version(partial.major + 1, 0, 0);
  else if (partial.minor > 0 || partial.patch === null)
    upper = version(0, partial.minor + 1, 0);
  else upper = version(0, 0, (partial.patch ?? 0) + 1);
  return [lower, { operator: "<", version: upper }];
}

function tilde(partial: Partial): Comparator[] {
  if (partial.major === null) return [];
  const upper =
    partial.minor === null
      ? version(partial.major + 1, 0, 0)
      : version(partial.major, partial.minor + 1, 0);
  return [
    { operator: ">=", version: lowerOf(partial) },
    { operator: "<", version: upper },
  ];
}

const COMPARATOR_PATTERN = /^(\^|~>?|>=|<=|>|<|=)?\s*(.+)$/;

function parseComparator(token: string, range: string): Comparator[] {
  const match = COMPARATOR_PATTERN.exec(token);
  if (!match)
    throw new VersionRangeError(`The version range "${range}" is not valid.`);
  const operator = match[1] ?? "";
  const partial = parsePartial(match[2], range);
  switch (operator) {
    case "^":
      return caret(partial);
    case "~":
    case "~>":
      return tilde(partial);
    case "":
    case "=":
      return exactly(partial);
    default:
      // Missing parts count as zero; a wildcard major matches everything.
      if (partial.major === null) return [];
      return [{ operator: operator as Operator, version: lowerOf(partial) }];
  }
}

function parseAlternative(text: string, range: string): Comparator[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(trimmed);
  if (hyphen) {
    const low = parsePartial(hyphen[1], range);
    const high = parsePartial(hyphen[2], range);
    const result: Comparator[] = [{ operator: ">=", version: lowerOf(low) }];
    // An inclusive upper bound; a partial one includes its whole line.
    const upper = high.major === null ? null : upperOf(high);
    if (upper) result.push({ operator: "<", version: upper });
    else if (high.major !== null)
      result.push({ operator: "<=", version: lowerOf(high) });
    return result;
  }
  // Glue operators to their versions: ">= 1.2" is one comparator.
  const tokens = trimmed
    .replace(/(\^|~>?|>=|<=|>|<|=)\s+/g, "$1")
    .split(/[\s,]+/)
    .filter(Boolean);
  return tokens.flatMap((token) => parseComparator(token, range));
}

/** Parse a version range; throws `VersionRangeError` when it is not valid. */
export function parseVersionRange(text: string): VersionRange {
  if (text.length > VERSION_RANGE_MAX_LENGTH)
    throw new VersionRangeError(
      `A version range can be at most ${VERSION_RANGE_MAX_LENGTH} characters.`,
    );
  const alternatives = text.split("||");
  if (alternatives.length > 1 && alternatives.some((part) => !part.trim()))
    throw new VersionRangeError(
      `The version range "${text}" has an empty alternative.`,
    );
  return alternatives.map((part) => parseAlternative(part, text));
}

export function isValidVersionRange(text: string): boolean {
  try {
    parseVersionRange(text);
    return true;
  } catch {
    return false;
  }
}

function holds(value: SemVer, comparator: Comparator): boolean {
  const order = compareVersions(value, comparator.version);
  switch (comparator.operator) {
    case ">":
      return order > 0;
    case ">=":
      return order >= 0;
    case "<":
      return order < 0;
    case "<=":
      return order <= 0;
    default:
      return order === 0;
  }
}

/**
 * Whether `value` is in `range`. An invalid version or range never
 * satisfies; a missing (null or empty) range accepts every valid version.
 */
export function satisfiesVersionRange(
  value: string,
  range: string | null | undefined,
): boolean {
  const parsed = parseVersion(value);
  if (!parsed) return false;
  if (!range || !range.trim()) return true;
  let alternatives: VersionRange;
  try {
    alternatives = parseVersionRange(range);
  } catch {
    return false;
  }
  return alternatives.some((set) =>
    set.every((comparator) => holds(parsed, comparator)),
  );
}
