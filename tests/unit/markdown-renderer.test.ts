import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MarkdownRenderer } from "../../web/components/markdown-renderer";

(globalThis as { React?: typeof React }).React = React;

function render(content: string) {
  return renderToStaticMarkup(
    React.createElement(MarkdownRenderer, { content }),
  );
}

test("simple messages preserve paragraph styling, punctuation and internal whitespace", () => {
  const prose = "Hello,  世界！ 一二三。";
  const formatted = render("**formatted**");
  const paragraph = formatted.match(/<p [^>]+>/)?.[0];
  assert.ok(paragraph);
  assert.ok(render(prose).includes(paragraph + prose + "</p>"));
  assert.match(formatted, /<strong[^>]*>formatted<\/strong>/);
});

test("Markdown and GFM syntax still goes through the full renderer", () => {
  assert.match(render("1. First item"), /<ol /);
  assert.match(
    render("Open www.example.org"),
    /href="http:\/\/www\.example\.org"/,
  );
  assert.match(
    render("Open HTTPS://example.org"),
    /href="HTTPS:\/\/example\.org"/,
  );
  assert.match(
    render("Contact me@example.org"),
    /href="mailto:me@example\.org"/,
  );
  assert.match(
    render("See [this file](src/main.ts:2)"),
    /href="src\/main.ts:2"/,
  );
  assert.match(render("Read &amp; review"), /Read &amp; review/);
  assert.match(render("Value \\(x^2\\)"), /class="katex"/);
  assert.match(render("two lines\n\nsecond"), /<\/p>\s*<p /);
});

test("long identifiers wrap without altering the text or changing normal prose", () => {
  const token = "x".repeat(6000);
  const markup = render("Identifier " + token);
  assert.ok(markup.includes("Identifier " + token));
  assert.match(markup, /font-kerning:none/);
  assert.doesNotMatch(render("Normal sentence. ".repeat(120)), /font-kerning/);
  assert.doesNotMatch(render("你好".repeat(1200)), /font-kerning/);
});
