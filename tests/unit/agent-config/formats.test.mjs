import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parseNative,
  patchNative,
} from "../../../builtin-plugins/agent-config/src/formats.mjs";
import { fixture } from "./support.mjs";

for (const [format, invalid, valid] of [
  [
    "json",
    '{"env":"keep-private","model":}',
    '{"env":"keep-private","model":"a"}',
  ],
  [
    "jsonc",
    '{"env":"keep-private","model":}',
    '{// comment\n"env":"keep-private","model":"a",}',
  ],
  ["yaml", "env: keep-private\nmodel: [", "env: keep-private\nmodel: a"],
  [
    "toml",
    'env = "keep-private"\nmodel = [',
    'env = "keep-private"\nmodel = "a"',
  ],
])
  test(
    format +
      " parser hides syntax details, permits explicit repair, and never writes invalid text",
    async (t) => {
      const config = {
        custom: {
          work: {
            homeEnv: "WORK_HOME",
            file: "config." + format,
            model: "model",
          },
        },
      };
      const f = await fixture(t, "custom", { config });
      await f.write(config.custom.work.file, invalid);
      const info = await f.inspect();
      assert.match(info.issue, /Invalid/);
      assert.doesNotMatch(JSON.stringify(info), /keep-private/);
      assert.equal(info.fields, null);
      await assert.rejects(f.save(info, { model: "b" }), /file editor/);
      await assert.rejects(f.replace(info, invalid), (error) => {
        assert.doesNotMatch(error.message, /keep-private/);
        return true;
      });
      assert.equal(await f.read(config.custom.work.file), invalid);
      const corrected = await f.replace(info, valid);
      assert.equal(corrected.issue, null);
      assert.equal(corrected.model, "a");
      const saved = await f.save(corrected, { model: "b" });
      assert.equal(saved.model, "b");
      assert.match(await f.read(config.custom.work.file), /keep-private/);
    },
  );

test("strict JSON rejects trailing commas, comments and duplicate keys", () => {
  for (const text of [
    '{"m":1,}',
    '{ // x\n"m":1}',
    '{"m":1,"m":2}',
    '{"other":{"x":1,"x":2}}',
    "[]",
  ])
    assert.throws(() => parseNative(text, "json"));
  assert.throws(() => parseNative("model: a\nmodel: b\n", "yaml"));
  assert.throws(() => parseNative('model="a"\nmodel="b"', "toml"));
});

test("structured editing cannot replace non-scalar values or unexpected nested layouts", () => {
  const parsed = parseNative('{"model":{"secret":"x"},"agent":false}', "json");
  for (const path of [
    ["model"],
    ["agent", "reasoning"],
    ["__proto__", "polluted"],
    ["constructor", "prototype", "bad"],
  ])
    assert.throws(() => patchNative(parsed, [[path, "new"]]), /file editor/);
  assert.equal({}.polluted, undefined);
  const text = '[meta]\ntext = """\n[thinking]\neffort = "low"\n"""\n';
  assert.throws(
    () =>
      patchNative(parseNative(text, "toml"), [
        [["thinking", "effort"], "high"],
      ]),
    /file editor/,
  );
});

test("structural YAML edits preserve unrelated values and comments, including large integers", () => {
  const text =
    "# header\nmodel:\n  default: a\nsequence: 9999999999999999999999999\n";
  const result = patchNative(parseNative(text, "yaml"), [
    [["agent", "reasoning_effort"], "high"],
  ]);
  assert.match(result, /# header/);
  assert.match(result, /9999999999999999999999999/);
  assert.equal(parseNative(result, "yaml").data.agent.reasoning_effort, "high");
});

test("DeepSeek offers repair only for a malformed layer and re-evaluates the target after save", async (t) => {
  const f = await fixture(t, "dsh");
  const profile = "profiles/acp/cordis.patch.yml";
  const valid =
    "- id: agent-default-model\n  config: { provider: one, model: alpha }\n";
  const profilePath = await f.write(profile, valid);
  const shared = await f.write("cordis.patch.yml", "- invalid: [\n");
  const issue = await f.inspect();
  assert.equal(issue.path, shared);
  assert.equal(issue.shared, true);
  assert.match(issue.issue, /YAML/);
  const repaired = await f.replace(issue, "[]\n");
  assert.equal(repaired.path, profilePath);
  assert.equal(repaired.model, '["one","alpha"]');
  assert.equal(await f.read(profile), valid);
});
