import assert from "node:assert/strict";
import { test } from "node:test";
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
