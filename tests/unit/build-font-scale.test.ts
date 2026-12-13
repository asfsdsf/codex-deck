import assert from "node:assert/strict";
import test from "node:test";
import {
  fontScalePostcssPlugin,
  scaleFontDeclaration,
} from "../../web/build-font-scale";

const SCALE = "var(--app-font-scale, 1)";

test("fixed font sizes and Tailwind text tokens scale", () => {
  assert.equal(
    scaleFontDeclaration("font-size", "11px"),
    `calc(11px * ${SCALE})`,
  );
  assert.equal(
    scaleFontDeclaration("font-size", "0.875rem"),
    `calc(0.875rem * ${SCALE})`,
  );
  assert.equal(
    scaleFontDeclaration("font-size", "12.5px"),
    `calc(12.5px * ${SCALE})`,
  );
  assert.equal(
    scaleFontDeclaration("--text-xs", ".75rem"),
    `calc(.75rem * ${SCALE})`,
  );
});

test("relative, variable and already scaled sizes stay as they are", () => {
  for (const value of [
    "inherit",
    "0.875em",
    "120%",
    "var(--text-xs)",
    "calc(1px + 1em)",
    `calc(11px * ${SCALE})`,
  ]) {
    assert.equal(scaleFontDeclaration("font-size", value), null, value);
  }
  assert.equal(scaleFontDeclaration("--text-xs--line-height", "16px"), null);
  assert.equal(
    scaleFontDeclaration("--text-shadow-xs", "0px 1px 1px rgb(0 0 0)"),
    null,
  );
  assert.equal(scaleFontDeclaration("padding", "12px"), null);
  assert.equal(scaleFontDeclaration("--spacing", "0.25rem"), null);
});

test("fixed line heights scale with the text; unitless ones already do", () => {
  assert.equal(
    scaleFontDeclaration("line-height", "20px"),
    `calc(20px * ${SCALE})`,
  );
  assert.equal(
    scaleFontDeclaration("line-height", "calc(var(--spacing) * 5)"),
    `calc(calc(var(--spacing) * 5) * ${SCALE})`,
  );
  assert.equal(
    scaleFontDeclaration("--tw-leading", "calc(var(--spacing) * 4)"),
    `calc(calc(var(--spacing) * 4) * ${SCALE})`,
  );
  for (const value of [
    "1.5",
    "normal",
    "var(--leading-relaxed)",
    "var(--tw-leading, var(--text-xs--line-height))",
  ]) {
    assert.equal(scaleFontDeclaration("line-height", value), null, value);
  }
});

test("the font shorthand scales its size and line height", () => {
  assert.equal(
    scaleFontDeclaration("font", '12px/20px "SF Mono", Menlo, monospace'),
    `calc(12px * ${SCALE}) / calc(20px * ${SCALE}) "SF Mono", Menlo, monospace`,
  );
  assert.equal(
    scaleFontDeclaration("font", "italic 600 14px system-ui"),
    `italic 600 calc(14px * ${SCALE}) system-ui`,
  );
  assert.equal(scaleFontDeclaration("font", "inherit"), null);
});

test("the PostCSS step leaves CSS from packages alone", () => {
  const plugin = fontScalePostcssPlugin();
  const app = {
    prop: "font-size",
    value: "11px",
    source: { input: { file: "/repo/web/index.css" } },
  };
  plugin.Declaration(app);
  assert.equal(app.value, `calc(11px * ${SCALE})`);

  const vendor = {
    prop: "font-size",
    value: "11px",
    source: {
      input: { file: "/repo/node_modules/@xterm/xterm/css/xterm.css" },
    },
  };
  plugin.Declaration(vendor);
  assert.equal(vendor.value, "11px");
});
