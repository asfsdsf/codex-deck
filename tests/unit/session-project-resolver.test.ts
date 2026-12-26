import assert from "node:assert/strict";
import { test } from "node:test";
import { sessionLinksToFile } from "../../api/server/message-file-links";
import type { ConversationMessage } from "../../api/storage";
import {
  addSessionConversationResolver,
  addSessionProjectResolver,
  resolveExternalSessionConversation,
  resolveSessionProjectPath,
} from "../../api/server/route-helpers";

test("a session that is not Codex's resolves through an added resolver", async () => {
  const remove = addSessionProjectResolver(async (sessionId) =>
    sessionId === "kimi/abc" ? "/work/project" : undefined,
  );
  try {
    assert.equal(await resolveSessionProjectPath("kimi/abc"), "/work/project");
  } finally {
    remove();
  }
});

test("an agent session's transcript comes from its resolver", async () => {
  const remove = addSessionConversationResolver(async (sessionId) =>
    sessionId === "kimi/abc"
      ? [
          {
            type: "user",
            uuid: "1:acp:1",
            message: { role: "user", content: "hi" },
          },
        ]
      : undefined,
  );
  try {
    assert.equal(
      (await resolveExternalSessionConversation("kimi/abc"))?.length,
      1,
    );
    assert.equal(
      await resolveExternalSessionConversation("codex-thread"),
      undefined,
    );
  } finally {
    remove();
  }
});

test("linked previews follow the current agent transcript and its rendered review locations", async (t) => {
  const sessionId = "agent/linked-files";
  const messages: ConversationMessage[] = [
    {
      type: "assistant",
      message: {
        role: "assistant",
        content:
          "[First][path]\n\n[path]: /tmp/first.txt\n[path]: /tmp/ignored.txt\n\n`[Example](/tmp/ignored.txt)`",
      },
    },
  ];
  t.after(
    addSessionConversationResolver(async (id) =>
      id === sessionId ? messages : undefined,
    ),
  );
  const linked = (path: string) => sessionLinksToFile(sessionId, path);
  assert.equal(await linked("/tmp/first.txt"), true);
  assert.equal(await linked("/tmp/ignored.txt"), false);
  messages[0] = {
    type: "assistant",
    message: {
      role: "assistant",
      content: [
        {
          type: "text",
          text: JSON.stringify({
            findings: [
              {
                title: "Review",
                body: "[Details](/tmp/details.md#L2)",
                code_location: {
                  absolute_file_path: "/tmp/example #1.ts",
                  line_range: { start: 1, end: 3 },
                },
              },
            ],
          }),
        },
      ],
    },
  };
  assert.equal(await linked("/tmp/first.txt"), false);
  assert.equal(await linked("/tmp/example #1.ts"), true);
  assert.equal(await linked("/tmp/details.md"), true);
});
