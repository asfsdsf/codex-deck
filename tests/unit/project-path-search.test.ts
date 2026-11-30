import test from "node:test";
import assert from "node:assert/strict";
import {
  formatPathPlaceholder,
  searchProjectPaths,
} from "../../web/project-path-search";

const PROJECTS = [
  "/Users/zky/Programming/Web/Project/codex-deck",
  "/Users/zky/Software/cloudflare",
  "/Users/zky/Software/cloud-tools",
  "/Users/zky/Documents/notes",
  "/opt/services/cloudflared",
];

test("path placeholders keep their slashes in place", () => {
  const placeholder = formatPathPlaceholder("/Users/zky/Software/cloudflare/");
  assert.equal(placeholder, "‎/Users/zky/Software/cloudflare/‎");
  assert.equal(
    placeholder.replace(/‎/gu, ""),
    "/Users/zky/Software/cloudflare/",
  );
});

test("an empty query returns the most recent projects", () => {
  assert.deepEqual(searchProjectPaths(PROJECTS, "  ", 2), PROJECTS.slice(0, 2));
});

test("folder-name matches rank above parent-folder matches", () => {
  assert.deepEqual(searchProjectPaths(PROJECTS, "cloud", 10), [
    "/Users/zky/Software/cloudflare",
    "/Users/zky/Software/cloud-tools",
    "/opt/services/cloudflared",
  ]);
});

test("scattered characters match in order and are case-insensitive", () => {
  assert.deepEqual(searchProjectPaths(PROJECTS, "CDX", 10), [
    "/Users/zky/Programming/Web/Project/codex-deck",
  ]);
  assert.deepEqual(searchProjectPaths(PROJECTS, "deckq", 10), []);
});

test("matches in the project folder's name beat scattered parent matches", () => {
  const [first] = searchProjectPaths(
    [
      "/Users/me/Library/Containers/com.example.xapp/Data/x_files/2026-08",
      "/Users/me/Programming/Web/Project/codex-deck",
    ],
    "cdx",
    10,
  );
  assert.equal(first, "/Users/me/Programming/Web/Project/codex-deck");
});

test("contiguous matches beat scattered ones", () => {
  const [first] = searchProjectPaths(["/a/c-l-o-u-d", "/a/cloud"], "cloud", 10);
  assert.equal(first, "/a/cloud");
});

test("every whitespace-separated term has to match", () => {
  assert.deepEqual(searchProjectPaths(PROJECTS, "soft tools", 10), [
    "/Users/zky/Software/cloud-tools",
  ]);
});

test("typed paths match whole prefixes and the ~ home form", () => {
  assert.deepEqual(searchProjectPaths(PROJECTS, "/Users/zky/Software/", 10), [
    "/Users/zky/Software/cloudflare",
    "/Users/zky/Software/cloud-tools",
  ]);
  assert.deepEqual(searchProjectPaths(PROJECTS, "~/doc", 10), [
    "/Users/zky/Documents/notes",
  ]);
});

test("results are capped at the limit", () => {
  assert.equal(searchProjectPaths(PROJECTS, "s", 2).length, 2);
});
