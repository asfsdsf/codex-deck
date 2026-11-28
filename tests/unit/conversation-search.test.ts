import test from "node:test";
import assert from "node:assert/strict";
import {
  countConversationSearchMatches,
  findConversationSearchAnchor,
  findConversationSearchMatches,
  foldConversationSearchText,
  getConversationSearchMatchIndex,
  getConversationSearchPositionAt,
  getConversationSearchTotal,
  normalizeConversationSearchQuery,
  resolveConversationSearchPosition,
  stepConversationSearchPosition,
} from "../../web/conversation-search";

test("normalizeConversationSearchQuery trims and lowercases input", () => {
  assert.equal(normalizeConversationSearchQuery("  HeLLo  "), "hello");
});

test("findConversationSearchMatches finds case-insensitive matches", () => {
  const matches = findConversationSearchMatches(["Alpha beta ALPHA"], "alpha");

  assert.deepEqual(matches, [
    {
      startFragmentIndex: 0,
      startOffset: 0,
      endFragmentIndex: 0,
      endOffset: 5,
    },
    {
      startFragmentIndex: 0,
      startOffset: 11,
      endFragmentIndex: 0,
      endOffset: 16,
    },
  ]);
});

test("findConversationSearchMatches resolves matches across fragment boundaries", () => {
  const matches = findConversationSearchMatches(
    ["Searching ", "across ", "nodes works"],
    "across nodes",
  );

  assert.deepEqual(matches, [
    {
      startFragmentIndex: 1,
      startOffset: 0,
      endFragmentIndex: 2,
      endOffset: 5,
    },
  ]);
});

test("findConversationSearchMatches skips overlapping matches", () => {
  const matches = findConversationSearchMatches(["ababa"], "aba");

  assert.deepEqual(matches, [
    {
      startFragmentIndex: 0,
      startOffset: 0,
      endFragmentIndex: 0,
      endOffset: 3,
    },
  ]);
});

test("findConversationSearchMatches keeps offsets aligned after letters whose lowercase is longer", () => {
  const text = "İstanbul needle";
  const [match] = findConversationSearchMatches([text], "needle");

  assert.equal(text.slice(match.startOffset, match.endOffset), "needle");
  assert.equal(foldConversationSearchText(text).length, text.length);
  assert.equal(findConversationSearchMatches([text], "istanbul").length, 1);
});

test("findConversationSearchMatches matches a final sigma with a medial one", () => {
  assert.equal(findConversationSearchMatches(["ΟΔΟΣ"], "οδοσ").length, 1);
  assert.equal(findConversationSearchMatches(["οδος"], "ΟΔΟΣ").length, 1);
});

test("findConversationSearchMatches ends a match in the fragment holding its last character", () => {
  assert.deepEqual(findConversationSearchMatches(["abc", "def"], "abc"), [
    {
      startFragmentIndex: 0,
      startOffset: 0,
      endFragmentIndex: 0,
      endOffset: 3,
    },
  ]);
  assert.deepEqual(findConversationSearchMatches(["ab", "", "cd"], "cd"), [
    {
      startFragmentIndex: 2,
      startOffset: 0,
      endFragmentIndex: 2,
      endOffset: 2,
    },
  ]);
});

test("findConversationSearchMatches does not match across a newline separator", () => {
  assert.equal(
    findConversationSearchMatches(["end", "\n", "start"], "endstart").length,
    0,
  );
});

test("countConversationSearchMatches counts non-overlapping folded matches", () => {
  assert.equal(
    countConversationSearchMatches(
      foldConversationSearchText("Needle, NEEDLE, needle"),
      "needle",
    ),
    3,
  );
  assert.equal(countConversationSearchMatches("aaaa", "aa"), 2);
  assert.equal(countConversationSearchMatches("abc", ""), 0);
});

const units = [
  { key: "a", count: 2, messageNumber: 1 },
  { key: "b", count: 0, messageNumber: 2 },
  { key: "c", count: 1, messageNumber: 3 },
  { key: "d", count: 3, messageNumber: 7 },
];

test("conversation search positions map to and from global match indexes", () => {
  assert.equal(getConversationSearchTotal(units), 6);
  assert.equal(
    getConversationSearchMatchIndex(units, { unitKey: "c", ordinal: 0 }),
    2,
  );
  assert.equal(
    getConversationSearchMatchIndex(units, { unitKey: "d", ordinal: 2 }),
    5,
  );
  assert.equal(
    getConversationSearchMatchIndex(units, { unitKey: "d", ordinal: 3 }),
    null,
  );
  assert.equal(
    getConversationSearchMatchIndex(units, { unitKey: "missing", ordinal: 0 }),
    null,
  );
  assert.deepEqual(getConversationSearchPositionAt(units, 3), {
    unitKey: "d",
    ordinal: 0,
  });
  assert.deepEqual(getConversationSearchPositionAt(units, 99), {
    unitKey: "d",
    ordinal: 2,
  });
  assert.equal(getConversationSearchPositionAt([], 0), null);
});

test("stepConversationSearchPosition visits every match and wraps at both ends", () => {
  const visited: string[] = [];
  let position = stepConversationSearchPosition(units, null, "next");
  for (let step = 0; step < 7; step++) {
    visited.push(`${position?.unitKey}${position?.ordinal}`);
    position = stepConversationSearchPosition(units, position, "next");
  }
  assert.deepEqual(visited, ["a0", "a1", "c0", "d0", "d1", "d2", "a0"]);

  assert.deepEqual(stepConversationSearchPosition(units, null, "previous"), {
    unitKey: "d",
    ordinal: 2,
  });
  assert.deepEqual(
    stepConversationSearchPosition(
      units,
      { unitKey: "a", ordinal: 0 },
      "previous",
    ),
    { unitKey: "d", ordinal: 2 },
  );
  assert.deepEqual(
    stepConversationSearchPosition(
      units,
      { unitKey: "c", ordinal: 0 },
      "previous",
    ),
    { unitKey: "a", ordinal: 1 },
  );
  assert.equal(stepConversationSearchPosition([], null, "next"), null);
});

test("resolveConversationSearchPosition keeps the same occurrence when matches are added before it", () => {
  const position = { unitKey: "c", ordinal: 0 };
  const withPrependedHistory = [
    { key: "older", count: 4 },
    ...units.map(({ key, count }) => ({ key, count })),
  ];

  const resolved = resolveConversationSearchPosition(
    withPrependedHistory,
    position,
    { direction: "next", fallbackIndex: 2 },
  );
  assert.equal(resolved, position);
  assert.equal(
    getConversationSearchMatchIndex(withPrependedHistory, resolved),
    6,
  );
});

test("resolveConversationSearchPosition clamps to a unit's rendered matches", () => {
  const rendered = [
    { key: "a", count: 2 },
    { key: "d", count: 1 },
  ];
  assert.deepEqual(
    resolveConversationSearchPosition(
      rendered,
      { unitKey: "d", ordinal: 2 },
      { direction: "previous", fallbackIndex: null },
    ),
    { unitKey: "d", ordinal: 0 },
  );
});

test("resolveConversationSearchPosition moves past a unit without rendered matches in the travel direction", () => {
  const rendered = [
    { key: "a", count: 2 },
    { key: "b", count: 0 },
    { key: "c", count: 1 },
  ];
  assert.deepEqual(
    resolveConversationSearchPosition(
      rendered,
      { unitKey: "b", ordinal: 0 },
      { direction: "next", fallbackIndex: null },
    ),
    { unitKey: "c", ordinal: 0 },
  );
  assert.deepEqual(
    resolveConversationSearchPosition(
      rendered,
      { unitKey: "b", ordinal: 3 },
      { direction: "previous", fallbackIndex: null },
    ),
    { unitKey: "a", ordinal: 1 },
  );
  assert.equal(
    resolveConversationSearchPosition(
      [{ key: "b", count: 0 }],
      { unitKey: "b", ordinal: 0 },
      { direction: "next", fallbackIndex: null },
    ),
    null,
  );
});

test("resolveConversationSearchPosition falls back to the last index when the unit disappears", () => {
  assert.deepEqual(
    resolveConversationSearchPosition(
      units,
      { unitKey: "removed", ordinal: 0 },
      { direction: "next", fallbackIndex: 4 },
    ),
    { unitKey: "d", ordinal: 1 },
  );
});

test("findConversationSearchAnchor starts at the reading position and wraps", () => {
  assert.deepEqual(findConversationSearchAnchor(units, 2), {
    unitKey: "c",
    ordinal: 0,
  });
  assert.deepEqual(findConversationSearchAnchor(units, 3), {
    unitKey: "c",
    ordinal: 0,
  });
  assert.deepEqual(findConversationSearchAnchor(units, 8), {
    unitKey: "a",
    ordinal: 0,
  });
  assert.deepEqual(findConversationSearchAnchor(units, null), {
    unitKey: "a",
    ordinal: 0,
  });
  assert.equal(
    findConversationSearchAnchor([{ key: "x", count: 0, messageNumber: 1 }], 1),
    null,
  );
});
