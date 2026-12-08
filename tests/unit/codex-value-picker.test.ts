import test from "node:test";
import assert from "node:assert/strict";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import CodexValuePicker from "../../web/components/codex-value-picker";

(globalThis as { React?: typeof React }).React = React;

const OPTIONS = [{ value: "plan", label: "Plan" }];

function render(props: { value: string; defaultValueLabel?: string }): string {
  return renderToStaticMarkup(
    createElement(CodexValuePicker, {
      defaultLabel: "gpt-5.5(Default)",
      options: OPTIONS,
      onChange: () => {},
      inputAriaLabel: "Model",
      inputPlaceholder: "Search or enter a model ID",
      ...props,
    }),
  );
}

test("a closed picker with no value shows its value label, not the list's default row", () => {
  const html = render({ value: "", defaultValueLabel: "gpt-5.5" });
  assert.match(html, />gpt-5\.5<\/span>/);
  assert.doesNotMatch(html, /\(Default\)/);
});

test("a closed picker falls back to the default row's label", () => {
  assert.match(render({ value: "" }), />gpt-5\.5\(Default\)<\/span>/);
});

test("a closed picker shows the chosen option or custom value", () => {
  assert.match(
    render({ value: "plan", defaultValueLabel: "x" }),
    />Plan<\/span>/,
  );
  assert.match(
    render({ value: "review", defaultValueLabel: "x" }),
    />review<\/span>/,
  );
});

test("closed pickers have no arrow and take the toolbar's tones", () => {
  const html = render({ value: "", defaultValueLabel: "gpt-5.5" });
  assert.doesNotMatch(html, /<svg/);
  const strong = renderToStaticMarkup(
    createElement(CodexValuePicker, {
      value: "",
      defaultLabel: "Full Access",
      options: OPTIONS,
      onChange: () => {},
      inputAriaLabel: "Permissions",
      inputPlaceholder: "Search",
      tone: "strong",
    }),
  );
  assert.match(strong, /text-zinc-100/);
  const muted = renderToStaticMarkup(
    createElement(CodexValuePicker, {
      value: "",
      defaultLabel: "high",
      options: OPTIONS,
      onChange: () => {},
      inputAriaLabel: "Reasoning effort",
      inputPlaceholder: "Search",
      tone: "muted",
    }),
  );
  assert.match(muted, /text-zinc-500/);
});
