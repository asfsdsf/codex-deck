import assert from "node:assert/strict";
import { test } from "node:test";
import { markdownUrlTransform } from "../../web/components/markdown-renderer";

test("relative file links with a line keep their target", () => {
  for (const url of ["notes.md:2", "src/app.ts:3:5", "./web/x.tsx:10"])
    assert.equal(markdownUrlTransform(url), url);
});

test("local file URLs and Windows drives are preserved only for links", () => {
  for (const url of [
    "file:///tmp/test%20file.md#L3",
    "C:/project/test.ts",
    "C:%5Cproject%5Ctest.ts:4:1",
  ]) {
    assert.equal(markdownUrlTransform(url), url);
    assert.equal(markdownUrlTransform(url, "src"), "");
  }
  assert.equal(markdownUrlTransform("file://host/share/other.ts"), "");
});

test("other links are transformed as by default", () => {
  assert.equal(
    markdownUrlTransform("https://example.com/a"),
    "https://example.com/a",
  );
  assert.equal(markdownUrlTransform("/abs/path.ts#L3"), "/abs/path.ts#L3");
  assert.equal(markdownUrlTransform("javascript:alert(1)"), "");
  assert.equal(markdownUrlTransform("data:text/html,hi"), "");
});
