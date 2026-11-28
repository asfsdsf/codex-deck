import test from "node:test";
import assert from "node:assert/strict";
import type { ConversationMessage } from "@codex-deck/api";
import {
  countConversationSearchMatches,
  normalizeConversationSearchQuery,
} from "../../web/conversation-search";
import {
  buildConversationSearchUnits,
  getConversationSearchUnitKey,
  getMarkdownSearchText,
  type ConversationSearchUnit,
} from "../../web/conversation-search-units";

function entry(
  entryKey: string,
  messageNumber: number,
  message: ConversationMessage,
) {
  return { entryKey, page: 1, messageNumber, message };
}

function countIn(unit: ConversationSearchUnit, query: string): number {
  return countConversationSearchMatches(
    unit.foldedText,
    normalizeConversationSearchQuery(query),
  );
}

test("buildConversationSearchUnits lists primary text before auxiliary blocks, as MessageBlock renders them", () => {
  const units = buildConversationSearchUnits([
    entry("m1", 1, {
      type: "assistant",
      message: {
        role: "assistant",
        content: [
          { type: "reasoning", text: "needle in the reasoning" },
          { type: "text", text: "needle in the answer" },
          {
            type: "tool_use",
            id: "call-1",
            name: "exec_command",
            input: { cmd: "grep needle" },
          },
          { type: "text", text: "second needle paragraph" },
        ],
      },
    }),
  ]);

  assert.deepEqual(
    units.map((unit) => [unit.blockIndex, countIn(unit, "needle")]),
    [
      [null, 2],
      [0, 1],
      [2, 1],
    ],
  );
  assert.equal(units[0].key, getConversationSearchUnitKey("m1", null));
  assert.deepEqual(units[0].excludedBlockIndexes, [0, 2]);
  assert.equal(countIn(units[0], "answersecond"), 0);
});

test("buildConversationSearchUnits counts what Markdown renders, not its syntax", () => {
  const [unit] = buildConversationSearchUnits([
    entry("m1", 1, {
      type: "assistant",
      message: {
        role: "assistant",
        content:
          "Found **nee**dle in [the docs](https://example.com/needle-url).\n\n```needle\ncode\n```\n# Heading",
      },
    }),
  ]);

  assert.equal(countIn(unit, "needle"), 1);
  assert.equal(countIn(unit, "the docs"), 1);
  assert.equal(countIn(unit, "# heading"), 0);
  assert.equal(countIn(unit, "heading"), 1);
});

test("buildConversationSearchUnits skips moderated answers and suppressed user-input results", () => {
  const units = buildConversationSearchUnits(
    [
      entry("hidden", 1, {
        type: "assistant",
        moderation: { display: { mode: "hide" } },
        message: { role: "assistant", content: "secret needle" },
      } as ConversationMessage),
      entry("tools", 2, {
        type: "user",
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "answered",
              content: "needle answer",
            },
            {
              type: "tool_result",
              tool_use_id: "other",
              content: "needle output",
            },
          ],
        },
      }),
    ],
    { suppressedResultIds: new Set(["answered"]) },
  );

  assert.deepEqual(
    units.map((unit) => [unit.entryKey, unit.blockIndex]),
    [
      ["tools", null],
      ["tools", 1],
    ],
  );
});

test("getMarkdownSearchText keeps link and image labels but drops their targets", () => {
  assert.equal(
    getMarkdownSearchText("See [guide](https://x.test/a) and ![chart](c.png)"),
    "See guide and chart",
  );
  assert.equal(getMarkdownSearchText("`code` and __bold__"), "code and bold");
});
