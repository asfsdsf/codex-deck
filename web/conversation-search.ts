export interface ConversationSearchMatch {
  startFragmentIndex: number;
  startOffset: number;
  endFragmentIndex: number;
  endOffset: number;
}

export type ConversationSearchDirection = "next" | "previous";

/** How many matches one searchable unit (a message part) currently has. */
export interface ConversationSearchUnitCount {
  key: string;
  count: number;
}

/** The active match, kept by unit so it survives matches added elsewhere. */
export interface ConversationSearchPosition {
  unitKey: string;
  ordinal: number;
}

function foldCodePoints(text: string): string {
  let folded = "";
  for (const character of text) {
    const lower = character.toLowerCase();
    if (lower.length === character.length) {
      folded += lower;
    } else if (character.length === 1 && lower.length > 0) {
      // "İ" lowercases to "i" plus a combining dot; keep the base letter.
      folded += lower.charAt(0);
    } else {
      folded += character;
    }
  }
  return folded;
}

/**
 * Lowercases text without changing its UTF-16 length, so offsets found in
 * the folded text are valid in the original text.
 */
export function foldConversationSearchText(text: string): string {
  const lower = text.toLowerCase();
  const folded = lower.length === text.length ? lower : foldCodePoints(text);
  // Final sigma depends on its context; fold both forms to one letter.
  return folded.includes("ς") ? folded.replace(/ς/g, "σ") : folded;
}

export function normalizeConversationSearchQuery(query: string): string {
  return foldConversationSearchText(query.trim());
}

/** Start offsets of non-overlapping matches of an already normalized query. */
export function findConversationSearchOffsets(
  foldedText: string,
  normalizedQuery: string,
): number[] {
  const offsets: number[] = [];
  if (normalizedQuery.length === 0) {
    return offsets;
  }

  let searchStart = 0;
  while (searchStart <= foldedText.length - normalizedQuery.length) {
    const matchStart = foldedText.indexOf(normalizedQuery, searchStart);
    if (matchStart === -1) {
      break;
    }
    offsets.push(matchStart);
    searchStart = matchStart + normalizedQuery.length;
  }
  return offsets;
}

export function countConversationSearchMatches(
  foldedText: string,
  normalizedQuery: string,
): number {
  return findConversationSearchOffsets(foldedText, normalizedQuery).length;
}

function buildFragmentOffsets(fragments: readonly string[]): number[] {
  const offsets: number[] = [];
  let cursor = 0;

  for (const fragment of fragments) {
    offsets.push(cursor);
    cursor += fragment.length;
  }

  return offsets;
}

function resolveFragmentPosition(
  fragmentOffsets: readonly number[],
  fragments: readonly string[],
  absoluteOffset: number,
  edge: "start" | "end",
): {
  fragmentIndex: number;
  fragmentOffset: number;
} {
  for (
    let fragmentIndex = 0;
    fragmentIndex < fragments.length;
    fragmentIndex++
  ) {
    const fragmentLength = fragments[fragmentIndex].length;
    if (fragmentLength === 0) {
      continue;
    }

    const fragmentStart = fragmentOffsets[fragmentIndex];
    const fragmentEnd = fragmentStart + fragmentLength;
    // A match starts in the fragment holding its first character and ends
    // in the fragment holding its last one, never at an empty boundary.
    const contains =
      edge === "start"
        ? absoluteOffset >= fragmentStart && absoluteOffset < fragmentEnd
        : absoluteOffset > fragmentStart && absoluteOffset <= fragmentEnd;
    if (contains) {
      return {
        fragmentIndex,
        fragmentOffset: absoluteOffset - fragmentStart,
      };
    }
  }

  const lastFragmentIndex = Math.max(fragments.length - 1, 0);
  return {
    fragmentIndex: lastFragmentIndex,
    fragmentOffset: fragments[lastFragmentIndex]?.length ?? 0,
  };
}

export function findConversationSearchMatches(
  fragments: readonly string[],
  query: string,
): ConversationSearchMatch[] {
  if (fragments.length === 0) {
    return [];
  }

  const normalizedQuery = normalizeConversationSearchQuery(query);
  if (normalizedQuery.length === 0) {
    return [];
  }

  const haystack = foldConversationSearchText(fragments.join(""));
  if (haystack.length === 0) {
    return [];
  }

  const fragmentOffsets = buildFragmentOffsets(fragments);
  return findConversationSearchOffsets(haystack, normalizedQuery).map(
    (matchStart) => {
      const start = resolveFragmentPosition(
        fragmentOffsets,
        fragments,
        matchStart,
        "start",
      );
      const end = resolveFragmentPosition(
        fragmentOffsets,
        fragments,
        matchStart + normalizedQuery.length,
        "end",
      );
      return {
        startFragmentIndex: start.fragmentIndex,
        startOffset: start.fragmentOffset,
        endFragmentIndex: end.fragmentIndex,
        endOffset: end.fragmentOffset,
      };
    },
  );
}

export function getConversationSearchTotal(
  units: readonly ConversationSearchUnitCount[],
): number {
  let total = 0;
  for (const unit of units) {
    total += unit.count;
  }
  return total;
}

/** The 0-based index of a position in the whole match list. */
export function getConversationSearchMatchIndex(
  units: readonly ConversationSearchUnitCount[],
  position: ConversationSearchPosition | null,
): number | null {
  if (!position) {
    return null;
  }

  let before = 0;
  for (const unit of units) {
    if (unit.key === position.unitKey) {
      return position.ordinal >= 0 && position.ordinal < unit.count
        ? before + position.ordinal
        : null;
    }
    before += unit.count;
  }
  return null;
}

/** The position of an index in the whole match list, clamped to the list. */
export function getConversationSearchPositionAt(
  units: readonly ConversationSearchUnitCount[],
  index: number,
): ConversationSearchPosition | null {
  const total = getConversationSearchTotal(units);
  if (total === 0) {
    return null;
  }

  let remaining = Math.max(0, Math.min(Math.floor(index), total - 1));
  for (const unit of units) {
    if (remaining < unit.count) {
      return { unitKey: unit.key, ordinal: remaining };
    }
    remaining -= unit.count;
  }
  return null;
}

/** Moves to the next or previous match, wrapping at either end. */
export function stepConversationSearchPosition(
  units: readonly ConversationSearchUnitCount[],
  position: ConversationSearchPosition | null,
  direction: ConversationSearchDirection,
): ConversationSearchPosition | null {
  const total = getConversationSearchTotal(units);
  if (total === 0) {
    return null;
  }

  const currentIndex = getConversationSearchMatchIndex(units, position);
  if (currentIndex === null) {
    return getConversationSearchPositionAt(
      units,
      direction === "previous" ? total - 1 : 0,
    );
  }

  const nextIndex =
    direction === "previous"
      ? (currentIndex - 1 + total) % total
      : (currentIndex + 1) % total;
  return getConversationSearchPositionAt(units, nextIndex);
}

function findUnitWithMatches(
  units: readonly ConversationSearchUnitCount[],
  fromUnitIndex: number,
  direction: ConversationSearchDirection,
): number {
  const step = direction === "previous" ? -1 : 1;
  for (let offset = 1; offset <= units.length; offset++) {
    const unitIndex =
      (((fromUnitIndex + step * offset) % units.length) + units.length) %
      units.length;
    if (units[unitIndex].count > 0) {
      return unitIndex;
    }
  }
  return -1;
}

/**
 * Keeps the active match on the same occurrence after match counts change.
 * A unit that turns out to have fewer rendered matches than estimated keeps
 * its last match; one with none hands over to the next unit in the direction
 * the user was moving.
 */
export function resolveConversationSearchPosition(
  units: readonly ConversationSearchUnitCount[],
  position: ConversationSearchPosition | null,
  options: {
    direction: ConversationSearchDirection;
    fallbackIndex: number | null;
  },
): ConversationSearchPosition | null {
  if (!position) {
    return null;
  }

  const total = getConversationSearchTotal(units);
  if (total === 0) {
    return null;
  }

  const unitIndex = units.findIndex((unit) => unit.key === position.unitKey);
  if (unitIndex === -1) {
    return getConversationSearchPositionAt(units, options.fallbackIndex ?? 0);
  }

  const unit = units[unitIndex];
  if (position.ordinal >= 0 && position.ordinal < unit.count) {
    return position;
  }
  if (unit.count > 0) {
    return {
      unitKey: unit.key,
      ordinal: Math.max(0, Math.min(position.ordinal, unit.count - 1)),
    };
  }

  const nextUnitIndex = findUnitWithMatches(
    units,
    unitIndex,
    options.direction,
  );
  if (nextUnitIndex === -1) {
    return null;
  }
  const nextUnit = units[nextUnitIndex];
  return {
    unitKey: nextUnit.key,
    ordinal: options.direction === "previous" ? nextUnit.count - 1 : 0,
  };
}

/**
 * The first match in a message at or after the given message number, like a
 * browser find that starts from the reading position. Wraps to the first
 * match when nothing follows.
 */
export function findConversationSearchAnchor(
  units: readonly (ConversationSearchUnitCount & { messageNumber: number })[],
  fromMessageNumber: number | null,
): ConversationSearchPosition | null {
  let first: ConversationSearchPosition | null = null;
  for (const unit of units) {
    if (unit.count === 0) {
      continue;
    }
    const position = { unitKey: unit.key, ordinal: 0 };
    if (fromMessageNumber === null || unit.messageNumber >= fromMessageNumber) {
      return position;
    }
    first ??= position;
  }
  return first;
}
