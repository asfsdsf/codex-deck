import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_TERMINAL_FONT_SIZE,
  DEFAULT_TERMINAL_HEIGHT,
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_HEIGHT,
  clampTerminalFontSize,
  clampTerminalHeight,
  readStoredTerminalFontSize,
  readStoredTerminalHeight,
  writeStoredTerminalFontSize,
  writeStoredTerminalHeight,
} from "../../web/terminal-preferences";

function createStorage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
}

test("clampTerminalFontSize keeps sizes in the supported range", () => {
  assert.equal(clampTerminalFontSize(1), MIN_TERMINAL_FONT_SIZE);
  assert.equal(clampTerminalFontSize(99), MAX_TERMINAL_FONT_SIZE);
  assert.equal(clampTerminalFontSize(14.4), 14);
  assert.equal(clampTerminalFontSize(Number.NaN), DEFAULT_TERMINAL_FONT_SIZE);
});

test("terminal font size round-trips through storage", () => {
  const storage = createStorage();
  assert.equal(readStoredTerminalFontSize(storage), DEFAULT_TERMINAL_FONT_SIZE);

  writeStoredTerminalFontSize(16, storage);
  assert.equal(readStoredTerminalFontSize(storage), 16);

  storage.values.set("codex-deck:terminal-font-size", "garbage");
  assert.equal(readStoredTerminalFontSize(storage), DEFAULT_TERMINAL_FONT_SIZE);
});

test("terminal font size falls back when storage is unavailable", () => {
  const throwingStorage = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    },
  };

  assert.equal(
    readStoredTerminalFontSize(throwingStorage),
    DEFAULT_TERMINAL_FONT_SIZE,
  );
  assert.doesNotThrow(() => writeStoredTerminalFontSize(15, throwingStorage));
  assert.equal(readStoredTerminalFontSize(null), DEFAULT_TERMINAL_FONT_SIZE);
});

test("clampTerminalHeight keeps the terminal between the minimum and the room it has", () => {
  assert.equal(clampTerminalHeight(10), MIN_TERMINAL_HEIGHT);
  assert.equal(clampTerminalHeight(400.6), 401);
  assert.equal(clampTerminalHeight(5000), 5000);
  assert.equal(clampTerminalHeight(900, 600.8), 600);
  assert.equal(clampTerminalHeight(300, 600), 300);
  // A viewport shorter than the minimum still leaves the minimum.
  assert.equal(clampTerminalHeight(300, 90), MIN_TERMINAL_HEIGHT);
  assert.equal(clampTerminalHeight(Number.NaN), DEFAULT_TERMINAL_HEIGHT);
  assert.equal(clampTerminalHeight(300, Number.NaN), 300);
  assert.equal(clampTerminalHeight(300, null), 300);
});

test("terminal height round-trips through storage", () => {
  const storage = createStorage();
  assert.equal(readStoredTerminalHeight(storage), DEFAULT_TERMINAL_HEIGHT);

  writeStoredTerminalHeight(480.2, storage);
  assert.equal(storage.values.get("codex-deck:terminal-height"), "480");
  assert.equal(readStoredTerminalHeight(storage), 480);

  writeStoredTerminalHeight(20, storage);
  assert.equal(readStoredTerminalHeight(storage), MIN_TERMINAL_HEIGHT);

  storage.values.set("codex-deck:terminal-height", "garbage");
  assert.equal(readStoredTerminalHeight(storage), DEFAULT_TERMINAL_HEIGHT);
});

test("terminal height falls back when storage is unavailable", () => {
  const throwingStorage = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    },
  };

  assert.equal(
    readStoredTerminalHeight(throwingStorage),
    DEFAULT_TERMINAL_HEIGHT,
  );
  assert.doesNotThrow(() => writeStoredTerminalHeight(300, throwingStorage));
  assert.equal(readStoredTerminalHeight(null), DEFAULT_TERMINAL_HEIGHT);
});
