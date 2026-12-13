import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import vm from "node:vm";
import {
  ACCENT_ATTRIBUTE,
  APPEARANCE_STORAGE_KEY,
  applyAppearance,
  CODE_FONT_ATTRIBUTE,
  CONVERSATION_WIDTH_ATTRIBUTE,
  DEFAULT_APPEARANCE_SETTINGS,
  FONT_SCALE_PROPERTY,
  isDefaultAppearance,
  normalizeTextScale,
  parseAppearanceSettings,
  persistAppearance,
  readStoredAppearance,
  REDUCE_MOTION_ATTRIBUTE,
  type AppearanceSettings,
} from "../../web/appearance";

function createRoot() {
  const attributes = new Map<string, string>();
  const properties = new Map<string, string>();
  return {
    attributes,
    properties,
    setAttribute(name: string, value: string) {
      attributes.set(name, value);
    },
    removeAttribute(name: string) {
      attributes.delete(name);
    },
    style: {
      setProperty(name: string, value: string) {
        properties.set(name, value);
      },
      removeProperty(name: string) {
        const value = properties.get(name) ?? "";
        properties.delete(name);
        return value;
      },
    },
  };
}

function createStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
}

const CUSTOM: AppearanceSettings = {
  textScale: 1.25,
  accent: "purple",
  codeFont: "fira-code",
  conversationWidth: "wide",
  reduceMotion: true,
};

test("text scale is clamped to 80–150% and rounded to 5% steps", () => {
  assert.equal(normalizeTextScale(1), 1);
  assert.equal(normalizeTextScale(1.23), 1.25);
  assert.equal(normalizeTextScale(1.1 + 0.05), 1.15);
  assert.equal(normalizeTextScale(0.2), 0.8);
  assert.equal(normalizeTextScale(9), 1.5);
  assert.equal(normalizeTextScale(Number.NaN), 1);
  assert.equal(normalizeTextScale("1.2"), 1);
});

test("stored appearance falls back to defaults for missing or bad values", () => {
  assert.deepEqual(parseAppearanceSettings(null), DEFAULT_APPEARANCE_SETTINGS);
  assert.deepEqual(parseAppearanceSettings("{"), DEFAULT_APPEARANCE_SETTINGS);
  assert.deepEqual(
    parseAppearanceSettings(
      JSON.stringify({
        textScale: 1.3,
        accent: "neon",
        codeFont: "comic-sans",
        conversationWidth: "full",
        reduceMotion: "yes",
      }),
    ),
    {
      ...DEFAULT_APPEARANCE_SETTINGS,
      textScale: 1.3,
      conversationWidth: "full",
    },
  );
  assert.deepEqual(
    readStoredAppearance({
      getItem() {
        throw new Error("blocked");
      },
    }),
    DEFAULT_APPEARANCE_SETTINGS,
  );
});

test("default appearance removes the stored entry", () => {
  const storage = createStorage();
  persistAppearance(storage, CUSTOM);
  assert.deepEqual(
    JSON.parse(storage.values.get(APPEARANCE_STORAGE_KEY)!),
    CUSTOM,
  );
  assert.deepEqual(readStoredAppearance(storage), CUSTOM);

  persistAppearance(storage, { ...DEFAULT_APPEARANCE_SETTINGS });
  assert.equal(storage.values.has(APPEARANCE_STORAGE_KEY), false);
  assert.equal(isDefaultAppearance(readStoredAppearance(storage)), true);
});

test("applyAppearance sets only the values that differ from the defaults", () => {
  const root = createRoot();
  applyAppearance(CUSTOM, root);
  assert.equal(root.properties.get(FONT_SCALE_PROPERTY), "1.25");
  assert.equal(root.attributes.get(ACCENT_ATTRIBUTE), "purple");
  assert.equal(root.attributes.get(CODE_FONT_ATTRIBUTE), "fira-code");
  assert.equal(root.attributes.get(CONVERSATION_WIDTH_ATTRIBUTE), "wide");
  assert.equal(root.attributes.get(REDUCE_MOTION_ATTRIBUTE), "");

  applyAppearance({ ...DEFAULT_APPEARANCE_SETTINGS }, root);
  assert.equal(root.properties.size, 0);
  assert.equal(root.attributes.size, 0);
});

function runIndexHtmlAppearanceScript(stored: string | null) {
  const html = readFileSync(resolve("web/index.html"), "utf8");
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
    (match) => match[1]!,
  );
  const script = scripts.find((source) =>
    source.includes(APPEARANCE_STORAGE_KEY),
  );
  assert.ok(script, "index.html applies the stored appearance");
  const root = createRoot();
  vm.runInNewContext(script, {
    window: {
      localStorage: {
        getItem: (key: string) =>
          key === APPEARANCE_STORAGE_KEY ? stored : null,
      },
    },
    document: { documentElement: root },
  });
  return root;
}

test("index.html applies stored appearance the same way as the app", () => {
  const samples: AppearanceSettings[] = [
    CUSTOM,
    { ...DEFAULT_APPEARANCE_SETTINGS, textScale: 0.8, accent: "graphite" },
    { ...DEFAULT_APPEARANCE_SETTINGS, codeFont: "hack", accent: "green" },
    {
      ...DEFAULT_APPEARANCE_SETTINGS,
      textScale: 1.5,
      accent: "orange",
      conversationWidth: "full",
    },
    { ...DEFAULT_APPEARANCE_SETTINGS, accent: "pink" },
    { ...DEFAULT_APPEARANCE_SETTINGS },
  ];
  for (const settings of samples) {
    const expected = createRoot();
    applyAppearance(settings, expected);
    const actual = runIndexHtmlAppearanceScript(JSON.stringify(settings));
    assert.deepEqual(actual.attributes, expected.attributes);
    assert.deepEqual(actual.properties, expected.properties);
  }

  for (const stored of [null, "{", '"text"', '{"textScale":4,"accent":"x"}']) {
    const root = runIndexHtmlAppearanceScript(stored);
    assert.equal(root.attributes.size, 0, String(stored));
    assert.equal(root.properties.size, 0, String(stored));
  }
});

test("every accent, code font and width has its stylesheet rule", () => {
  const css = readFileSync(resolve("web/index.css"), "utf8");
  for (const accent of ["purple", "pink", "orange", "green", "graphite"]) {
    assert.match(css, new RegExp(`:root\\[data-accent="${accent}"\\] \\{`));
    assert.match(
      css,
      new RegExp(`:root\\[data-theme="light"\\]\\[data-accent="${accent}"\\]`),
    );
  }
  for (const font of ["fira-code", "hack"]) {
    assert.match(css, new RegExp(`:root\\[data-code-font="${font}"\\]`));
  }
  for (const width of ["wide", "full"]) {
    assert.match(
      css,
      new RegExp(`:root\\[data-conversation-width="${width}"\\] \\{`),
    );
  }
  assert.match(css, /:root\[data-reduce-motion\] \*/);
});
