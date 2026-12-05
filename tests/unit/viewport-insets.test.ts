import assert from "node:assert/strict";
import test from "node:test";
import {
  resolveVisualViewportOffsets,
  shouldUseTopSafeAreaInset,
} from "../../web/viewport-insets";

const ANDROID_BROWSER_UA =
  "Mozilla/5.0 (Linux; Android 15; V2309A) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Mobile Safari/537.36 VivoBrowser/20.1.0.0";
const IPHONE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

test("an Android browser tab drops the top inset the browser bars already cover", () => {
  assert.equal(
    shouldUseTopSafeAreaInset({
      userAgent: ANDROID_BROWSER_UA,
      edgeToEdgeDisplay: false,
      innerHeight: 807,
      screenHeight: 873,
    }),
    false,
  );
});

test("an installed or fullscreen Android page keeps the top inset", () => {
  assert.equal(
    shouldUseTopSafeAreaInset({
      userAgent: ANDROID_BROWSER_UA,
      edgeToEdgeDisplay: true,
      innerHeight: 807,
      screenHeight: 873,
    }),
    true,
  );
});

test("an Android page as tall as the screen keeps the top inset", () => {
  assert.equal(
    shouldUseTopSafeAreaInset({
      userAgent: ANDROID_BROWSER_UA,
      edgeToEdgeDisplay: false,
      innerHeight: 873,
      screenHeight: 873,
    }),
    true,
  );
});

test("other browsers keep the top inset", () => {
  assert.equal(
    shouldUseTopSafeAreaInset({
      userAgent: IPHONE_UA,
      edgeToEdgeDisplay: false,
      innerHeight: 664,
      screenHeight: 844,
    }),
    true,
  );
});

test("visual viewport offsets fill the room an on-screen keyboard leaves", () => {
  assert.deepEqual(
    resolveVisualViewportOffsets({
      layoutHeight: 800,
      visualHeight: 500,
      visualOffsetTop: 120,
    }),
    { top: 120, bottom: 180 },
  );
});

test("a visual viewport offset larger than the spare room is clamped", () => {
  assert.deepEqual(
    resolveVisualViewportOffsets({
      layoutHeight: 800,
      visualHeight: 800,
      visualOffsetTop: 46,
    }),
    { top: 0, bottom: 0 },
  );
  assert.deepEqual(
    resolveVisualViewportOffsets({
      layoutHeight: 800,
      visualHeight: 760,
      visualOffsetTop: 90,
    }),
    { top: 40, bottom: 0 },
  );
});
