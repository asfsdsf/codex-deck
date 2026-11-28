import test from "node:test";
import assert from "node:assert/strict";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ConversationMessage } from "@codex-deck/api";
import {
  formatTurnErrorDetail,
  getTurnErrorCopyText,
  isLongTurnErrorDetail,
  isTurnErrorInTranscript,
} from "../../web/turn-error-notice";
import TurnErrorCard from "../../web/components/turn-error-card";

(globalThis as { React?: typeof React }).React = React;

function systemError(text: string): ConversationMessage {
  return {
    type: "system_error",
    summary: "Error",
    message: { role: "assistant", content: text },
  };
}

function user(text: string): ConversationMessage {
  return { type: "user", message: { role: "user", content: text } };
}

test("formatTurnErrorDetail drops details that repeat the message", () => {
  assert.equal(formatTurnErrorDetail("Quota exceeded", null), null);
  assert.equal(formatTurnErrorDetail("Quota exceeded", "  "), null);
  assert.equal(
    formatTurnErrorDetail("Quota  exceeded", "quota exceeded\n"),
    null,
  );
  assert.equal(
    formatTurnErrorDetail("Reconnecting... 2/5", "stream disconnected"),
    "stream disconnected",
  );
});

test("formatTurnErrorDetail pretty-prints JSON and keeps other text as written", () => {
  assert.equal(
    formatTurnErrorDetail("Bad request", '{"error":{"code":"invalid"}}'),
    '{\n  "error": {\n    "code": "invalid"\n  }\n}',
  );
  assert.equal(formatTurnErrorDetail("Bad request", "{not json"), "{not json");
});

test("isLongTurnErrorDetail flags many lines or many characters", () => {
  assert.equal(isLongTurnErrorDetail("short"), false);
  assert.equal(isLongTurnErrorDetail("a\n".repeat(9)), true);
  assert.equal(isLongTurnErrorDetail("x".repeat(601)), true);
});

test("getTurnErrorCopyText joins the message and the new details", () => {
  assert.equal(
    getTurnErrorCopyText("Reconnecting... 2/5", "stream disconnected"),
    "Reconnecting... 2/5\n\nstream disconnected",
  );
  assert.equal(getTurnErrorCopyText("Failed", "Failed"), "Failed");
});

test("isTurnErrorInTranscript only matches the latest turn's persisted error", () => {
  const message = "unexpected status 500";
  assert.equal(
    isTurnErrorInTranscript([user("hi"), systemError(message)], message),
    true,
  );
  assert.equal(
    isTurnErrorInTranscript([systemError(message), user("try again")], message),
    false,
  );
  assert.equal(
    isTurnErrorInTranscript([user("hi"), systemError("other")], message),
    false,
  );
  assert.equal(isTurnErrorInTranscript([systemError(message)], ""), false);
});

test("TurnErrorCard shows the whole message, open details, and actions", () => {
  const message = `unexpected status 400 Bad Request: ${"x".repeat(300)}`;
  const html = renderToStaticMarkup(
    createElement(TurnErrorCard, {
      message,
      detail: '{"detail":"model not supported"}',
      retrying: false,
      onDismiss: () => {},
    }),
  );
  assert.match(html, /role="alert"/);
  assert.match(html, /Turn failed/);
  assert.ok(html.includes(message));
  assert.doesNotMatch(html, /truncate[^"]*">unexpected/);
  assert.match(html, /aria-expanded="true"/);
  assert.match(html, /&quot;detail&quot;: &quot;model not supported&quot;/);
  assert.match(html, />Copy</);
  assert.match(html, /aria-label="Dismiss error"/);
});

test("TurnErrorCard collapses long details and marks retries as status", () => {
  const html = renderToStaticMarkup(
    createElement(TurnErrorCard, {
      message: "Reconnecting... 2/5",
      detail: Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n"),
      retrying: true,
    }),
  );
  assert.match(html, /role="status"/);
  assert.match(html, /Connection interrupted/);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /20 lines/);
  assert.doesNotMatch(html, /<pre/);
  assert.doesNotMatch(html, /Dismiss error/);
});

test("TurnErrorCard shows only new details when the transcript has the message", () => {
  assert.equal(
    renderToStaticMarkup(
      createElement(TurnErrorCard, {
        message: "Failed",
        detail: null,
        retrying: false,
        messageInTranscript: true,
      }),
    ),
    "",
  );
  const html = renderToStaticMarkup(
    createElement(TurnErrorCard, {
      message: "Failed",
      detail: "upstream timeout",
      retrying: false,
      messageInTranscript: true,
    }),
  );
  assert.match(html, /Error details/);
  assert.match(html, /upstream timeout/);
  assert.doesNotMatch(html, /<p[^>]*>Failed<\/p>/);
});
