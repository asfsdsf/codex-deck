import assert from "node:assert/strict";
import test from "node:test";
import { searchSnippets } from "../../builtin-plugins/deep-search/server";

test("snippets match displayed Markdown and tool blocks and exclude hidden answers", () => {
  const results = searchSnippets(
    [
      {
        type: "user",
        messageNumber: 1,
        message: { role: "user", content: "**LOOK HERE**" },
      },
      {
        type: "assistant",
        messageNumber: 2,
        message: { role: "assistant", content: "look here too" },
        moderation: { moderated: true, display: null },
      },
      {
        type: "assistant",
        messageNumber: 3,
        message: {
          role: "assistant",
          content: [
            {
              type: "tool_result",
              tool_use_id: "result",
              content: "files: look here",
            },
          ],
        },
      },
      {
        type: "user",
        messageNumber: 4,
        message: {
          role: "user",
          content: "<browser_context>look here</browser_context>",
        },
      },
    ],
    "look HERE",
  );
  assert.deepEqual(results, [
    {
      messageNumber: 3,
      blockIndex: 0,
      before: "files: ",
      match: "look here",
      after: "",
    },
    {
      messageNumber: 1,
      blockIndex: null,
      before: "",
      match: "LOOK HERE",
      after: "",
    },
  ]);
});
