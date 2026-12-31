import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fixture } from "./support.mjs";
import { parseNative } from "../../../builtin-plugins/agent-config/src/formats.mjs";

const profile = "profiles/acp/cordis.patch.yml";
const shared = "cordis.patch.yml";
const routes =
  [
    "# provider data",
    "- id: llm-pi-ai",
    "  config:",
    "    providers:",
    "      one:",
    "        apiKeyEnv: KEEP_PRIVATE",
    "        models:",
    "          - id: same",
    "            name: Alpha",
    "            reasoningEfforts: {low: low, high: high, xhigh: null}",
    "      two:",
    "        reasoning: high",
    "        models:",
    "          - id: same",
    "            name: Beta",
    "            reasoningEfforts: {medium: medium, high: high}",
  ].join("\n") + "\n";
const defaultModel = (provider) =>
  "- id: agent-default-model\n  config:\n    provider: " +
  provider +
  "\n    model: same # choice\n";

test("DeepSeek uses only the acp profile and reads the last shared override", async (t) => {
  const f = await fixture(t, "dsh");
  await f.write(profile, routes + defaultModel("one"));
  const elsewhere = await f.write(
    "profiles/web/cordis.patch.yml",
    defaultModel("web"),
  );
  const first = await f.inspect();
  assert.equal(first.path, join(f.folder, profile));
  assert.equal(first.model, '["one","same"]');
  assert.deepEqual(
    first.models.map((row) => [row.id, row.name, row.efforts]),
    [
      ['["one","same"]', "Alpha (one)", ["", "low", "high"]],
      ['["two","same"]', "Beta (two)", ["medium", "high"]],
    ],
  );
  assert.doesNotMatch(JSON.stringify(first), /PRIVATE|apiKey/);
  const separate = await f.write(
    shared,
    defaultModel("unused") + defaultModel("two"),
  );
  await assert.rejects(f.save(first, { effort: "low" }), /Reload/);
  const info = await f.inspect();
  assert.equal(info.path, separate);
  assert.equal(info.shared, true);
  assert.equal(info.model, '["two","same"]');
  assert.equal(info.effort, "high");
  assert.equal(info.fields.effort, null);
  await assert.rejects(f.save(info, { effort: "low" }), /unavailable/);
  await assert.rejects(f.save(info, { provider: null }), /requires a provider/);
  const saved = await f.save(info, { effort: "medium" });
  assert.equal(saved.effort, "medium");
  assert.equal(saved.fields.effort, "medium");
  assert.equal(await f.read(profile), routes + defaultModel("one"));
  assert.equal(await readFile(elsewhere, "utf8"), defaultModel("web"));
  const content = await f.read(shared);
  assert.match(content, /# choice/);
  const data = parseNative(content, "yaml", true).data;
  assert.deepEqual(data[0].config, { provider: "unused", model: "same" });
  assert.deepEqual(data[1].config, {
    provider: "two",
    model: "same",
    reasoningEffort: "medium",
  });
  await f.write(profile, routes + defaultModel("different"));
  await assert.rejects(f.save(saved, { effort: "high" }), /Reload/);
});

test("DeepSeek previews the ACP launch selection and provider effort before a session exists", async (t) => {
  const f = await fixture(t, "dsh");
  const base = "profiles/acp/cordis.yml";
  await f.write(
    base,
    "- insert:\n    - id: acp\n      name: '@deepseek-ai/dsh-acp'\n      config: {provider: one, model: same}\n",
  );
  await f.write(
    profile,
    routes +
      defaultModel("one") +
      "- id: acp\n  config: {provider: two, model: same}\n",
  );
  const elsewhere = await f.write(
    "profiles/web/cordis.patch.yml",
    defaultModel("web"),
  );
  const info = await f.inspect();
  assert.equal(info.model, '["two","same"]');
  assert.equal(info.effort, "high");
  assert.deepEqual(info.efforts, ["medium", "high"]);
  assert.deepEqual(info.fields, { provider: "two", model: "same" });
  assert.equal(info.modelSource, "file");
  const saved = await f.save(info, { provider: "one" });
  assert.equal(saved.model, '["one","same"]');
  const rows = parseNative(await f.read(profile), "yaml", true).data;
  assert.equal(rows.find((row) => row.id === "acp").config.provider, "one");
  assert.equal(
    rows.find((row) => row.id === "agent-default-model").config.provider,
    "one",
  );
  assert.equal(await readFile(elsewhere, "utf8"), defaultModel("web"));
  await f.write(base, "- id: acp\n  config: {provider: two, model: another}\n");
  await assert.rejects(f.save(saved, { model: "stale" }), /Reload/);
});

test("DeepSeek composes a shared ACP override independently from the interactive default", async (t) => {
  const f = await fixture(t, "dsh");
  await f.write(
    profile,
    routes + "- id: acp\n  config: {provider: one, model: same}\n",
  );
  const sharedPath = await f.write(
    shared,
    defaultModel("web") + "- id: acp\n  config: {provider: two}\n",
  );
  const info = await f.inspect();
  assert.equal(info.model, '["two","same"]');
  assert.equal(info.effort, "high");
  assert.equal(info.path, sharedPath);
  await f.save(info, { model: "other" });
  const rows = parseNative(await f.read(shared), "yaml", true).data;
  assert.equal(rows[0].config.provider, "web");
  assert.deepEqual(rows[1].config, { provider: "two", model: "other" });
});

test("custom Claude launchers use their selected native home without a custom field mapping", async (t) => {
  const f = await fixture(t, "custom", { homeEnv: "CLAUDE_CONFIG_DIR" });
  await f.write(
    "settings.json",
    JSON.stringify({
      model: "claude-opus-5-5",
      modelSettings: { "claude-opus-5-5": { effortLevel: "xhigh" } },
    }),
  );
  const otherFile = await f.write(
    "settings.json",
    '{"model":"other"}',
    f.other,
  );
  const info = await f.inspect();
  assert.equal(info.path, join(f.folder, "settings.json"));
  assert.equal(info.model, "claude-opus-5-5");
  assert.equal(info.effort, "xhigh");
  await f.save(info, { effort: "high" });
  assert.equal(await readFile(otherFile, "utf8"), '{"model":"other"}');
});

test("DeepSeek reads inserted providers, empty off values and explicit reasoning opt-outs", async (t) => {
  const f = await fixture(t, "dsh");
  await f.write(profile, routes + defaultModel("one"));
  const extra =
    [
      "- insert:",
      "    - id: custom-router",
      "      name: '@deepseek-ai/dsh-llm-pi-ai/provider'",
      "      config:",
      "        provider: one",
      "        apiKeyEnv: PRIVATE",
      "        models:",
      "          - id: same",
      "            reasoningEfforts: {max: ultra, off: null, high: high}",
      "          - id: lite",
      "            reasoningEfforts: false",
    ].join("\n") + "\n";
  await f.write(shared, extra);
  const info = await f.inspect();
  assert.equal(info.shared, false);
  assert.doesNotMatch(JSON.stringify(info), /PRIVATE|apiKeyEnv/);
  assert.deepEqual(info.efforts, ["off", "high", "max"]);
  assert.equal(info.effort, "off");
  await assert.rejects(
    f.save(info, { model: "lite", effort: "high" }),
    /unavailable/,
  );
  const saved = await f.save(info, { effort: "max" });
  assert.equal(saved.effort, "max");
  assert.equal(await f.read(shared), extra);
  await f.write(shared, extra + "- id: custom-router\n  disabled: true\n");
  assert.deepEqual((await f.inspect()).efforts, ["", "low", "high"]);
  await f.write(shared, "- id: agent-default-model\n  config: null\n");
  const broken = await f.inspect();
  assert.equal(broken.shared, true);
  assert.equal(broken.fields, null);
  assert.match(broken.issue, /must be a mapping/);
  await assert.rejects(f.save(broken, { model: "oops" }), /file editor/);
});

test("DeepSeek can add and clear a complete selection without modifying credentials or other rows", async (t) => {
  const f = await fixture(t, "dsh");
  await f.write(profile, routes);
  const info = await f.inspect();
  assert.equal(info.model, null);
  const saved = await f.save(info, {
    provider: "one",
    model: "same",
    effort: "high",
  });
  assert.equal(saved.model, '["one","same"]');
  assert.equal(saved.effort, "high");
  const next = await f.save(saved, { provider: "two", effort: null });
  assert.equal(next.effort, "high");
  const rows = parseNative(await f.read(profile), "yaml", true).data;
  assert.deepEqual(rows[0], parseNative(routes, "yaml", true).data[0]);
  assert.deepEqual(rows[1], {
    id: "agent-default-model",
    config: { provider: "two", model: "same" },
  });
});

test("Kimi reads per-model overrides and keeps comments, a disabled level, BOM and CRLF", async (t) => {
  const f = await fixture(t, "kimi");
  const config = [
    '\uFEFFdefault_model = "fast" # startup',
    "[models.fast]",
    'model = "a"',
    'capabilities = ["thinking"]',
    'support_efforts = ["low", "high"]',
    'default_effort = "high"',
    "[models.smart]",
    'model = "b"',
    'capabilities = ["always_thinking"]',
    "[models.smart.overrides]",
    'support_efforts = ["medium", "max"]',
    'default_effort = "max"',
    "[thinking]",
    "enabled = false # toggle",
    'effort = "low"',
    "[providers.alpha]",
    'api_key = "keep-private"',
    "",
  ].join("\r\n");
  await f.write("config.toml", config);
  const info = await f.inspect();
  assert.equal(info.model, "fast");
  assert.equal(info.effort, "off");
  assert.deepEqual(info.efforts, ["off", "low", "high"]);
  assert.deepEqual(info.models[1].efforts, ["medium", "max"]);
  assert.doesNotMatch(JSON.stringify(info), /keep-private|api_key/);
  await assert.rejects(
    f.save(info, { model: "smart", effort: "off" }),
    /thinking level/,
  );
  const saved = await f.save(info, { model: "smart", effort: "medium" });
  assert.equal(saved.effort, "medium");
  assert.equal(
    await f.read("config.toml"),
    config
      .replace('"fast"', '"smart"')
      .replace("false # toggle", "true # toggle")
      .replace('effort = "low"', 'effort = "medium"'),
  );
  const clear = await f.save(saved, { effort: null });
  assert.equal(clear.effort, "max");
  assert.equal(clear.fields.effort, null);
  const restored = await f.save(clear, { model: "fast", effort: "low" });
  await f.save(restored, { effort: "off" });
  assert.match(await f.read("config.toml"), /effort = "low"/);
});

test("Kimi ignores a forced effort when off and retains the saved level for an always-thinking model", async (t) => {
  const f = await fixture(t, "kimi", {
    env: { KIMI_MODEL_THINKING_EFFORT: "high" },
  });
  await f.write(
    "config.toml",
    [
      'default_model = "fast"',
      "[thinking]",
      "enabled = false",
      'effort = "low"',
      "[models.fast]",
      'capabilities = ["thinking"]',
      "[models.always]",
      'capabilities = ["always_thinking"]',
      'support_efforts = ["low", "medium", "high"]',
      'default_effort = "unavailable"',
    ].join("\n"),
  );
  const off = await f.inspect();
  assert.equal(off.effort, "off");
  assert.equal(off.effortSource, "file");
  const forced = await f.save(off, { model: "always" });
  assert.equal(forced.effort, "high");
  delete f.env.KIMI_MODEL_THINKING_EFFORT;
  const active = await f.inspect();
  assert.equal(active.effort, "low");
  assert.equal(active.fields.effort, "off");
  const cleared = await f.save(active, { effort: null });
  assert.equal(cleared.effort, "medium");
  assert.equal(cleared.fields.effort, null);
});

test("Claude follows settings env and per-model effort keys, then launch overrides", async (t) => {
  const f = await fixture(t, "claude");
  const settings = {
    model: "fallback",
    env: {
      ANTHROPIC_MODEL: "opus",
      ANTHROPIC_DEFAULT_OPUS_MODEL: "claude-opus-4-6[1m]",
    },
    modelSettings: {
      "claude-opus-4-6": { effortLevel: "medium", other: true },
    },
    modelPicker: { options: [{ model: "alternate", label: "Alternate" }] },
    effortLevel: "low",
  };
  await f.write("settings.json", JSON.stringify(settings));
  const info = await f.inspect();
  assert.equal(info.model, "opus");
  assert.equal(info.effort, "medium");
  assert.deepEqual(info.efforts, ["low", "medium", "high", "max"]);
  await assert.rejects(f.save(info, { effort: "xhigh" }), /does not offer/);
  assert.ok(info.models.some((row) => row.id === "alternate"));
  const saved = await f.save(info, { effort: "high" });
  settings.modelSettings["claude-opus-4-6"].effortLevel = "high";
  assert.deepEqual(JSON.parse(await f.read("settings.json")), settings);
  const pinned = await f.save(saved, { model: "alternate", effort: "max" });
  assert.equal(pinned.effort, "max");
  assert.equal(pinned.model, "alternate");
  const result = JSON.parse(await f.read("settings.json"));
  assert.equal(result.env.CLAUDE_CODE_EFFORT_LEVEL, "max");
  assert.equal(result.model, "fallback");
  f.env.ANTHROPIC_MODEL = "forced";
  f.env.CLAUDE_CODE_EFFORT_LEVEL = "medium";
  const override = await f.inspect();
  assert.equal(override.model, "forced");
  assert.equal(override.effort, "medium");
  assert.equal(override.modelSource, "ANTHROPIC_MODEL");
  await assert.rejects(f.save(pinned, { effort: "off" }), /Reload/);
  await assert.rejects(f.save(override, { model: "x" }), /cannot be changed/);
});

test("Claude keeps global effort separate from model-specific settings across model changes", async (t) => {
  const f = await fixture(t, "claude");
  const data = {
    model: "route/claude-opus-5.5[1m]",
    availableModels: ["claude-opus-4-5", "claude-haiku-4-5"],
    effortLevel: "medium",
  };
  await f.write("settings.json", JSON.stringify(data));
  const info = await f.inspect();
  assert.equal(info.effort, null);
  assert.deepEqual(info.models[0].efforts, ["low", "medium", "high"]);
  assert.deepEqual(info.models[1].efforts, []);
  const changed = await f.save(info, { effort: "high" });
  assert.equal(changed.effort, "high");
  assert.deepEqual(JSON.parse(await f.read("settings.json")), {
    ...data,
    modelSettings: { "claude-opus-5-5": { effortLevel: "high" } },
  });
  const switched = await f.save(changed, { model: "claude-opus-4-5" });
  assert.equal(switched.effort, "medium");
  await assert.rejects(f.save(switched, { effort: "max" }), /does not offer/);
});

test("OpenCode respects explicit config and JSONC, and refuses ambiguous directories", async (t) => {
  const f = await fixture(t, "opencode");
  f.env.OPENCODE_CONFIG_DIR = f.folder;
  const path = await f.write(
    "opencode.jsonc",
    '{\n  // preserve\n  "model": "p/m#high",\n  "providers": { "p": { "models": { "m": { "variants": { "high": {}, "low": {}, "off": {"disabled":true} } } } } },\n}\n',
  );
  await f.write("opencode.json", '{"model":"ignored/setting"}');
  const info = await f.inspect();
  assert.equal(info.path, path);
  assert.deepEqual(info.efforts, ["high", "low"]);
  assert.equal(info.model, "p/m");
  assert.equal(info.effort, "high");
  const saved = await f.save(info, { effort: "low" });
  assert.equal(saved.effort, "low");
  assert.match(await f.read("opencode.jsonc"), /preserve[\s\S]*p\/m#low/);
  assert.equal(await f.read("opencode.json"), '{"model":"ignored/setting"}');
  f.env.OPENCODE_CONFIG = await f.write(
    "work.json",
    '{"model":"p/m", "agent":{"build":{"model":"p/m","variant":"high"}}}',
  );
  const previous = await f.inspect();
  assert.equal(previous.effort, "high");
  await f.save(previous, { model: "p/s", effort: "low" });
  assert.deepEqual(JSON.parse(await f.read("work.json")), {
    model: "p/s",
    agent: { build: { model: "p/s", variant: "low" } },
  });
  f.env.OPENCODE_CONFIG_DIR = f.other;
  await assert.rejects(f.inspect(), /different folders/);
  delete f.env.OPENCODE_CONFIG_DIR;
  f.env.OPENCODE_CONFIG = "relative.json";
  await assert.rejects(f.inspect(), /absolute/);
  f.env.OPENCODE_CONFIG_CONTENT = "secret-inline";
  await assert.rejects(f.inspect(), /inline configuration/);
});

test("Hermes reads the active profile below the configured root and refuses unsafe selectors", async (t) => {
  const f = await fixture(t, "hermes");
  f.env.HERMES_HOME = f.folder;
  await f.write("active_profile", "work\n");
  await f.write("config.yaml", "model: {default: personal}\n");
  const path = await f.write(
    "profiles/work/config.yaml",
    "model:\n  default: work # choice\n  provider: route\nagent:\n  reasoning_effort: medium\n",
  );
  const info = await f.inspect();
  assert.equal(info.path, path);
  assert.equal(info.model, "work");
  const saved = await f.save(info, { model: "changed", effort: "high" });
  assert.equal(saved.effort, "high");
  assert.match(await f.read("profiles/work/config.yaml"), /"changed" # choice/);
  assert.equal(await f.read("config.yaml"), "model: {default: personal}\n");
  await f.write("active_profile", "default");
  await assert.rejects(f.save(saved, { model: "should-not-write" }), /Reload/);
  await f.write("active_profile", "../other");
  await assert.rejects(f.inspect(), /profile/);
  f.env.HERMES_HOME = join(f.folder, "profiles", "work");
  assert.equal((await f.inspect()).model, "changed");
});

for (const [type, variable, file, data, effort] of [
  ["gemini", null, ".gemini/settings.json", { model: { name: "first" } }],
  [
    "auggie",
    null,
    ".augment/settings.json",
    { defaultModel: "first", defaultThinkingLevel: "low" },
    "low",
  ],
  ["agy", null, "antigravity-cli/settings.json", { model: "first" }],
  ["qwen", "QWEN_HOME", "settings.json", { model: { name: "first" } }],
  ["codebuddy", "CODEBUDDY_CONFIG_DIR", "settings.json", { model: "first" }],
  [
    "qoder",
    "QODER_CONFIG_DIR",
    "settings.json",
    {
      model: {
        name: "first",
        preferences: { first: { reasoning: { effort: "low" } } },
      },
    },
    "low",
  ],
  [
    "copilot",
    "COPILOT_HOME",
    "settings.json",
    { model: "first", effortLevel: "high" },
    "high",
  ],
  [
    "droid",
    "FACTORY_HOME_OVERRIDE",
    ".factory/settings.json",
    {
      sessionDefaultSettings: { model: "first" },
      customModels: [{ id: "first", reasoningEffort: "high" }],
    },
    "high",
  ],
  [
    "cursor",
    "CURSOR_CONFIG_DIR",
    "cli-config.json",
    { model: { modelId: "first" } },
  ],
  ["vibe", "VIBE_HOME", "config.toml", 'active_model = "first"\n'],
  [
    "goose",
    process.platform === "win32" ? "APPDATA" : "XDG_CONFIG_HOME",
    process.platform === "win32"
      ? "Block/goose/config/config.yaml"
      : "goose/config.yaml",
    "active_provider: p\nproviders:\n  p:\n    model: first\nGOOSE_THINKING_EFFORT: high\n",
    "high",
  ],
])
  test(
    type + " uses the selected directory and edits only the mapped file",
    async (t) => {
      const f = await fixture(t, type);
      if (variable) f.env[variable] = f.folder;
      const path = await f.write(
        file,
        typeof data === "string" ? data : JSON.stringify(data),
      );
      const info = await f.inspect();
      assert.equal(info.path, path);
      assert.equal(info.model, "first");
      assert.equal(info.effort, effort ?? null);
      const next = await f.save(info, {
        model: "second",
        ...(effort ? { effort: "medium" } : {}),
      });
      assert.equal(next.model, "second");
      assert.equal(next.effort, effort ? "medium" : null);
      if (variable) {
        f.env[variable] = "";
        await assert.rejects(f.inspect(), /absolute/);
      }
    },
  );

test("unknown agents disclose only previous new-session controls and cannot write files", async (t) => {
  const initial = {
    current: "a",
    models: [
      { id: "a", name: "A" },
      { id: "b", name: "B" },
    ],
    efforts: ["", "high"],
    effort: "",
  };
  const f = await fixture(t, "custom", { initial });
  const info = await f.inspect();
  assert.equal(info.path, null);
  assert.equal(info.model, "a");
  assert.equal(info.modelSource, "acp");
  assert.equal(info.effort, "");
  assert.equal(info.effortSource, "acp");
  assert.deepEqual(info.efforts, ["", "high"]);
  await assert.rejects(f.save(info, { model: "b" }), /No editor/);
  f.agent.initial = { ...initial, current: null, models: [] };
  const effortOnly = await f.inspect();
  assert.equal(effortOnly.model, null);
  assert.deepEqual(effortOnly.efforts, ["", "high"]);
});

test("Kiro resolves the selected home and model-specific reasoning field with literal dotted keys", async (t) => {
  const f = await fixture(t, "kiro");
  f.env.KIRO_HOME = f.other;
  const config = {
    "chat.defaultModel": "claude-sonnet-4.6",
    "chat.modelDefaults": {
      "claude-sonnet-4.6": { output_config: { effort: "high" } },
      "gpt-5.6-sol": { reasoning: { effort: "max" } },
    },
  };
  const path = await f.write(
    "settings/cli.json",
    JSON.stringify(config),
    f.other,
  );
  const info = await f.inspect();
  assert.equal(info.path, path);
  assert.equal(info.effort, "high");
  const saved = await f.save(info, { model: "gpt-5.6-sol", effort: "medium" });
  assert.equal(saved.effort, "medium");
  config["chat.defaultModel"] = "gpt-5.6-sol";
  config["chat.modelDefaults"]["gpt-5.6-sol"].reasoning.effort = "medium";
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), config);
  for (const dir of [f.folder, f.root, "relative"]) {
    f.env.KIRO_HOME = dir;
    await assert.rejects(f.inspect(), /absolute|ancestors/);
  }
});

test("DeepSeek can read a shared selection even before the first ACP profile exists", async (t) => {
  const f = await fixture(t, "dsh");
  await assert.rejects(f.inspect(), /ACP profile directory/);
  const path = await f.write(shared, defaultModel("shared"));
  const info = await f.inspect();
  assert.equal(info.path, path);
  assert.equal(info.shared, true);
  assert.equal(info.model, '["shared","same"]');
});
