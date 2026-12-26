import assert from "node:assert/strict";
import test from "node:test";
import type { SessionFileContentResponse } from "../../api/storage";
import { DECK_BUILTIN_PLUGINS } from "../../builtin-plugins/catalog";
import {
  readWholeText,
  resolveWorkspaceHref,
} from "../../builtin-plugins/files/file-text";
import {
  buildHtmlPreviewDocument,
  HTML_PREVIEW_CSP,
  inlineHtmlAssets,
  isWorkspaceHref,
  joinHref,
  rewriteCssUrls,
  textDataUrl,
} from "../../builtin-plugins/html-preview/document";
import { HTML_PREVIEW_PLUGIN_ID } from "../../builtin-plugins/html-preview/manifest";
import { fileViewerFor } from "../../web/plugin-host/contributions";
import { applyBuiltinClients } from "../helpers/builtin-clients";

function page(
  content: string,
  pageNumber: number,
  totalPages: number,
): SessionFileContentResponse {
  return {
    sessionId: "s",
    projectPath: "/w",
    path: "big.html",
    content,
    page: pageNumber,
    totalPages,
    paginationMode: "lines",
    lineStart: null,
    lineEnd: null,
    isBinary: false,
    previewKind: null,
    previewMediaType: null,
    previewDataUrl: null,
    previewUnavailableReason: null,
    unavailableReason: null,
  };
}

test("the HTML preview built-in is on by default, can be disabled and claims .html and .htm", async () => {
  const meta = DECK_BUILTIN_PLUGINS.find(
    (plugin) => plugin.manifest.id === HTML_PREVIEW_PLUGIN_ID,
  );
  assert.ok(meta);
  assert.equal(meta.defaultEnabled, true);
  assert.equal(meta.canDisable, true);
  assert.equal(meta.hasClient, true);

  const registry = await applyBuiltinClients([HTML_PREVIEW_PLUGIN_ID]);
  const viewers = registry.stores.sortedFileViewers.getSnapshot();
  assert.deepEqual(
    viewers.map(({ key, title, extensions }) => ({ key, title, extensions })),
    [
      {
        key: `${HTML_PREVIEW_PLUGIN_ID}/html`,
        title: "Preview",
        extensions: [".html", ".htm"],
      },
    ],
  );
  assert.equal(fileViewerFor(viewers, "site/INDEX.HTML")?.id, "html");
  assert.equal(fileViewerFor(viewers, "old/page.htm")?.id, "html");
  assert.equal(fileViewerFor(viewers, "notes.md"), null);
  assert.equal(fileViewerFor(viewers, "page.xhtml"), null);
  await registry.dispose();
});

test("workspace hrefs exclude URLs, fragments and empty links", () => {
  for (const href of ["page.html", "./a/b.css", "../x.png", "/root.js"])
    assert.equal(isWorkspaceHref(href), true, href);
  for (const href of [
    "",
    "  ",
    "#top",
    "https://example.com/a.css",
    "//cdn.example.com/x.js",
    "data:image/png;base64,AA",
    "mailto:someone@example.com",
    "javascript:void(0)",
  ])
    assert.equal(isWorkspaceHref(href), false, href);
});

test("joinHref resolves a stylesheet's url() against the stylesheet", () => {
  assert.equal(joinHref("css/site.css", "../img/a.png"), "img/a.png");
  assert.equal(joinHref("css/site.css", "fonts/x.woff2"), "css/fonts/x.woff2");
  assert.equal(joinHref("site.css", "../shared/a.png"), "../shared/a.png");
  assert.equal(joinHref("../up/site.css", "../a.png"), "../a.png");
  assert.equal(joinHref("../site.css", "../a.png"), "../../a.png");
  assert.equal(joinHref("/css/site.css", "../../a.png"), "/a.png");
  assert.equal(joinHref("css/site.css?v=2", "./b.png?x#y"), "css/b.png?x#y");
  assert.equal(joinHref("css/site.css", "/abs.png"), "/abs.png");
  assert.equal(joinHref("", "a.png"), "a.png");
  assert.equal(
    joinHref("css/site.css", "https://cdn.example.com/a.png"),
    "https://cdn.example.com/a.png",
  );
});

test("rewriteCssUrls replaces resolved urls in every quoting style", async () => {
  const seen: string[] = [];
  const css = [
    "a { background: url(a.png); }",
    'b { background: url( "b c.png" ); }',
    "c { background: url('a.png'); }",
    "d { background: url(https://cdn.example.com/d.png); }",
    "e { background: url(missing.png); }",
  ].join("\n");
  const result = await rewriteCssUrls(css, (url) => {
    seen.push(url);
    if (url.startsWith("https:") || url === "missing.png") return null;
    return `data:image/png;base64,${url.length}`;
  });
  assert.deepEqual(seen.sort(), [
    "a.png",
    "b c.png",
    "https://cdn.example.com/d.png",
    "missing.png",
  ]);
  assert.equal(
    result,
    [
      'a { background: url("data:image/png;base64,5"); }',
      'b { background: url("data:image/png;base64,7"); }',
      'c { background: url("data:image/png;base64,5"); }',
      "d { background: url(https://cdn.example.com/d.png); }",
      "e { background: url(missing.png); }",
    ].join("\n"),
  );
  assert.equal(
    await rewriteCssUrls("p { color: red }", () => "x"),
    "p { color: red }",
  );
});

test("textDataUrl keeps UTF-8 text and markup intact", () => {
  const text = 'const s = "</script> é 中";\n';
  const url = textDataUrl("text/javascript", text);
  assert.ok(url.startsWith("data:text/javascript;charset=utf-8,"));
  assert.equal(decodeURIComponent(url.slice(url.indexOf(",") + 1)), text);
  assert.ok(!url.includes("<"));
});

test("the preview document puts the CSP and link script first, after the doctype", () => {
  assert.match(HTML_PREVIEW_CSP, /connect-src 'none'/);
  assert.match(HTML_PREVIEW_CSP, /form-action 'none'/);

  const withDoctype = buildHtmlPreviewDocument(
    "<!DOCTYPE html>\n<html><head><title>T</title></head><body>Hi</body></html>",
  );
  assert.ok(withDoctype.startsWith("<!DOCTYPE html>"));
  const afterDoctype = withDoctype.slice("<!DOCTYPE html>".length);
  assert.ok(
    afterDoctype.startsWith('<meta http-equiv="Content-Security-Policy"'),
  );
  assert.ok(afterDoctype.indexOf("<script>") < afterDoctype.indexOf("<html>"));
  assert.ok(withDoctype.endsWith("<body>Hi</body></html>"));

  const fragment = buildHtmlPreviewDocument("<p>Hello</p>");
  assert.ok(fragment.startsWith('<meta http-equiv="Content-Security-Policy"'));
  assert.ok(fragment.endsWith("<p>Hello</p>"));
});

test("inlineHtmlAssets leaves the page alone without a DOM", async () => {
  const html = '<link rel="stylesheet" href="a.css"><p>x</p>';
  assert.equal(
    await inlineHtmlAssets(html, {
      readText: async () => "p{}",
      readDataUrl: async () => null,
    }),
    html,
  );
});

test("resolveWorkspaceHref resolves links against the file's folder", () => {
  assert.equal(
    resolveWorkspaceHref("site/index.html", "about.html"),
    "site/about.html",
  );
  assert.equal(
    resolveWorkspaceHref("site/index.html", "../README.md"),
    "README.md",
  );
  assert.equal(
    resolveWorkspaceHref("site/index.html", "/docs/a.md#x"),
    "docs/a.md",
  );
  assert.equal(
    resolveWorkspaceHref("site/index.html", "a%20b.html?q=1"),
    "site/a b.html",
  );
  assert.equal(resolveWorkspaceHref("index.html", "../outside.html"), null);
  assert.equal(resolveWorkspaceHref("index.html", "https://example.com"), null);
  assert.equal(resolveWorkspaceHref("index.html", "#top"), null);
  assert.equal(resolveWorkspaceHref("index.html", "%E0%A4%A"), null);
  assert.equal(resolveWorkspaceHref("/tmp/demo.html", "next.html"), null);
  assert.equal(resolveWorkspaceHref("C:/other/demo.html", "image.png"), null);
  assert.equal(resolveWorkspaceHref("index.html", "D%3A/other.txt"), null);
});

test("readWholeText joins every page and gives up on large or broken files", async () => {
  const pages = ["<html>\n", "<body>\n", "</body></html>\n"];
  const read = async (n: number) => page(pages[n - 1], n, 3);
  assert.equal(await readWholeText(page(pages[0], 1, 3), read), pages.join(""));
  assert.equal(await readWholeText(page(pages[1], 2, 3), read), pages.join(""));
  assert.equal(await readWholeText(page("one", 1, 1), read), "one");
  assert.equal(await readWholeText(page(pages[0], 1, 3), read, 2), null);
  assert.equal(
    await readWholeText(page(pages[0], 1, 3), async (n) =>
      n === 3 ? null : read(n),
    ),
    null,
  );
  assert.equal(
    await readWholeText({ ...page("", 1, 1), isBinary: true }, read),
    null,
  );
});
