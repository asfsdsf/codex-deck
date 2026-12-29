import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { agentModels } from "./agents.mjs";
import { planSelection, usesGateway } from "./codex.mjs";
import { readProjectConfig, writeConfig } from "./codex-rpc.mjs";
import { gatewayConfig, parseCatalog } from "./gateway.mjs";
import plugin from "./server.mjs";

const deck =
  process.env.CODEX_DECK_DIR ??
  fileURLToPath(new URL("../../..", import.meta.url));
const { createTestHarness } = await import(
  pathToFileURL(join(deck, "plugin-sdk/testing.mjs")).href
);
const base = "http://127.0.0.1:3425";
const one = "vendor/one",
  two = "vendor/two";
const row = {
  slug: one,
  display_name: "First",
  context_window: 64000,
  supported_reasoning_levels: [{ effort: "low" }, { effort: "medium" }],
  default_reasoning_level: "medium",
};
const values = {
  model: "old",
  model_provider: "other",
  model_reasoning_effort: "high",
};
const tuple = JSON.stringify(["magpie", one]);
const prefixed = "magpie/" + two;
const origin = "agent:work";

function view() {
  return {
    agentId: "work",
    key: "work/s",
    epoch: "epoch",
    status: "idle",
    configOptions: [
      {
        id: "engine",
        type: "select",
        category: "model",
        value: "native",
        options: [
          { id: one },
          { id: tuple },
          { id: prefixed },
          { id: "native" },
        ],
      },
    ],
  };
}

// A real loopback HTTP server and Deck host. No running Magpie or credentials.
async function setup(t, { codex, agents, home } = {}) {
  const traffic = [];
  const gateway = createServer((req, res) => {
    traffic.push({ path: req.url, auth: req.headers.authorization });
    const body =
      req.url === "/v1/codex/models"
        ? { models: [row, { slug: two }] }
        : { data: [{ id: one }, { id: two }] };
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  });
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");
  t.after(() => {
    gateway.close();
    gateway.closeAllConnections();
  });
  const harness = await createTestHarness(plugin, {
    id: "magpie",
    config: { port: gateway.address().port },
    home,
    services: {
      codex: codex ?? {
        async getConfigDiagnostics() {
          const config = {
            ...values,
            model_providers: {
              other: { experimental_bearer_token: "private-fixture" },
            },
          };
          return {
            config,
            layers: [{ name: { type: "user" }, version: "v1", config }],
          };
        },
      },
      bridge: {
        async homes() {
          return ["work", "lab"].map((id) => ({
            id: "agent:" + id,
            kind: "agent",
            label: id,
          }));
        },
      },
      ...(agents ? { "codex-deck.agents": agents } : {}),
    },
  });
  t.after(() => harness.dispose());
  assert.equal(await harness.state(), "active");
  const call = (name, params) => harness.callExposed("magpie", name, params);
  return { harness, call, traffic, gateway };
}

test("catalog uses Codex slugs and reasoning levels, filters hidden or invalid models and deduplicates", () => {
  const models = parseCatalog(
    {
      models: [
        row,
        { slug: one },
        { id: two },
        null,
        { slug: "hidden", visibility: "hide" },
        { slug: "bad\nname" },
        { slug: "private", supported_in_api: false },
      ],
    },
    "codex",
  );
  assert.deepEqual(models, [
    {
      id: one,
      label: "First",
      provider: "vendor",
      context: 64000,
      efforts: ["low", "medium"],
      effort: "medium",
    },
  ]);
  assert.throws(() => parseCatalog({ models: [{ id: two }] }, "codex"), {
    code: "upstream",
  });
  assert.throws(() => parseCatalog({ models: [] }, "agent"), {
    code: "upstream",
  });
  assert.equal(parseCatalog({ data: [{ id: two }] }, "agent")[0].id, two);
});

test("only a configured loopback Magpie endpoint counts as connected", () => {
  assert.deepEqual(gatewayConfig({ url: "https://elsewhere.invalid" }), {
    base,
  });
  for (const port of [0, 65536, -1, "3425", 3.5])
    assert.throws(() => gatewayConfig({ port }), { code: "invalid-input" });
  assert(
    usesGateway(
      { openai_base_url: "http://localhost:3425/backend-api/codex/" },
      base,
    ),
  );
  assert(
    usesGateway(
      {
        model_provider: "custom",
        model_providers: { custom: { base_url: base + "/v1" } },
      },
      base,
    ),
  );
  for (const raw of [
    "https://elsewhere.invalid/v1",
    base + "/wrong",
    "http://127.0.0.1:1234/v1",
    "bad",
  ])
    assert(!usesGateway({ openai_base_url: raw }, base));
  assert(
    !usesGateway(
      { model_provider: "other", openai_base_url: base + "/v1" },
      base,
    ),
  );
});

test("selection preserves unrelated providers and the original defaults across multiple changes", () => {
  const [model] = parseCatalog({ models: [row] }, "codex");
  const first = planSelection({ config: values, values }, model, base);
  const provider = first.edits.find(
    (e) => e.keyPath === "model_providers.magpie_deck",
  ).value;
  assert.equal(provider.model_catalog_url, base + "/v1/codex/models");
  assert.equal(first.record.applied.model_reasoning_effort, "medium");
  const applied = first.record.applied;
  const next = planSelection(
    {
      values: applied,
      config: { ...applied, model_providers: { magpie_deck: provider } },
      undo: first.record,
    },
    { id: two, efforts: ["high"], effort: "high" },
    base,
  );
  assert.deepEqual(next.record.before, values);
  assert.equal(next.record.applied.model_reasoning_effort, "high");
  assert.deepEqual(
    next.edits.map((e) => e.keyPath),
    ["model", "model_reasoning_effort"],
  );
  assert.throws(
    () =>
      planSelection(
        {
          values,
          config: { model_providers: { magpie_deck: { name: "mine" } } },
        },
        model,
        base,
      ),
    { code: "conflict" },
  );
});

test("the exposed services return no config secrets, scope the origin and revalidate selections", async (t) => {
  const { call, traffic } = await setup(t);
  const home = await call("inspect", { origin: "main" });
  assert.equal(home.model, values.model);
  assert(!JSON.stringify(home).includes("private-fixture"));
  await assert.rejects(call("inspect", { origin }), {
    code: "service-unavailable",
  });
  await assert.rejects(call("inspect", { origin: "second" }), {
    code: "invalid-input",
  });
  await assert.rejects(
    call("inspect", { origin: "main", threadId: "work/s" }),
    { code: "invalid-input" },
  );
  await assert.rejects(
    call("setDefault", { origin: "main", model: one, version: "expired" }),
    { code: "conflict" },
  );
  await assert.rejects(
    call("restore", { origin: "main", version: home.version }),
    { code: "conflict" },
  );
  assert.equal(traffic.length, 0);
  assert.equal((await call("catalog", { origin: "main" })).models[0].id, one);
  await assert.rejects(
    call("setDefault", {
      origin: "main",
      model: "absent",
      version: home.version,
    }),
    { code: "conflict" },
  );
  assert.deepEqual(
    traffic.map((r) => r.path),
    ["/v1/codex/models", "/v1/codex/models"],
  );
  assert(traffic.every((r) => !r.auth));
});

test("an additional Codex home cannot address main or agent homes", async (t) => {
  const { call } = await setup(t, { home: { isMain: false, id: "second" } });
  assert.equal((await call("inspect", { origin: "second" })).origin, "second");
  await assert.rejects(call("catalog", { origin: "main" }), {
    code: "invalid-input",
  });
  await assert.rejects(call("inspect", { origin }), { code: "invalid-input" });
});

test("the picker disables session creation when the project's effective route is different", async (t) => {
  let baseUrl;
  const { call, gateway } = await setup(t, {
    codex: {
      async getConfigDiagnostics(threadId) {
        const config = {
          ...values,
          model_provider: "openai",
          openai_base_url: baseUrl,
        };
        if (threadId) return { cwd: "/project", config: values };
        return {
          config,
          layers: [{ name: { type: "user" }, version: "v1", config }],
        };
      },
    },
  });
  baseUrl = "http://127.0.0.1:" + gateway.address().port + "/v1";
  const home = await call("inspect", { origin: "main", threadId: "scoped" });
  assert.equal(home.connected, true);
  assert.equal(home.projectConnected, false);
});

test("agent preferences are independent, revision checked and broadcast", async (t) => {
  const { call, harness, traffic } = await setup(t, {
    agents: { watch: async () => view() },
  });
  const other = "agent:lab";
  await call("setDefault", { origin, model: one, version: null });
  const first = await call("inspect", { origin });
  assert.equal(first.model, one);
  assert.equal((await call("inspect", { origin: other })).model, null);
  assert.deepEqual(harness.pushes().at(-1).payload, {
    origin,
    defaultsChanged: false,
  });
  await call("restore", { origin, version: first.version });
  const cleared = await call("inspect", { origin });
  assert.equal(cleared.model, null);
  await call("setDefault", { origin, model: two, version: cleared.version });
  await assert.rejects(call("restore", { origin, version: first.version }), {
    code: "conflict",
  });
  assert.equal((await call("inspect", { origin })).model, two);
  assert(traffic.every((r) => r.path === "/v1/models" && !r.auth));
});

test("ACP selects the agent's exact model option and rejects stale, busy or unrelated sessions", async (t) => {
  const current = view();
  const selections = [];
  const { call } = await setup(t, {
    agents: {
      watch: async () => current,
      async setConfigOption(input) {
        selections.push(input);
        current.configOptions[0].value = input.value;
        return current;
      },
    },
  });
  const request = {
    origin,
    threadId: current.key,
    model: one,
    epoch: current.epoch,
    current: "native",
  };
  assert.deepEqual((await call("inspect", request)).available, [one, two]);
  await assert.rejects(
    call("useAgentModel", { ...request, threadId: "lab/s" }),
    { code: "invalid-input" },
  );
  await assert.rejects(call("useAgentModel", { ...request, epoch: "old" }), {
    code: "conflict",
  });
  current.queue = [{}];
  await assert.rejects(call("useAgentModel", request), { code: "busy" });
  current.queue = [];
  await call("useAgentModel", request);
  assert.deepEqual(selections, [
    { key: "work/s", configId: "engine", value: tuple },
  ]);
  await assert.rejects(call("useAgentModel", request), { code: "conflict" });
  assert.equal((await call("inspect", request)).currentModel, one);
});

test("legacy agent sessions require explicit Magpie routing, and unavailable models leave a new session reachable", async (t) => {
  const current = {
    ...view(),
    configOptions: [],
    models: { current: "native", available: [{ id: one }, { id: prefixed }] },
  };
  assert.deepEqual([...agentModels(current).choices], [[two, prefixed]]);
  let selection;
  const { call, harness } = await setup(t, {
    agents: {
      async newSession({ cwd }) {
        return { ...current, cwd };
      },
      async setModel(input) {
        selection = input;
        current.models.current = input.modelId;
        return current;
      },
    },
  });
  const input = { origin, create: true, cwd: harness.home.path };
  const unavailable = await call("useAgentModel", { ...input, model: one });
  assert.equal(unavailable.key, current.key);
  assert(unavailable.warning);
  assert.equal(selection, undefined);
  const opened = await call("useAgentModel", { ...input, model: two });
  assert.equal(opened.model, two);
  assert.deepEqual(selection, { key: current.key, modelId: prefixed });
  await assert.rejects(
    call("useAgentModel", { ...input, model: two, cwd: "relative" }),
    { code: "invalid-input" },
  );
});

test("two concurrent changes to one home do not both win", async (t) => {
  const { call } = await setup(t, { agents: { watch: async () => view() } });
  const results = await Promise.allSettled(
    [one, two].map((model) =>
      call("setDefault", { origin, model, version: null }),
    ),
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert(
    ["busy", "conflict"].includes(
      results.find((r) => r.status === "rejected").reason.code,
    ),
  );
});

// Optional end-to-end test. Both Codex and the fake gateway run on this machine.
test(
  "Codex's own editor preserves comments, rejects a stale version and restores offline",
  { skip: process.env.MAGPIE_TEST_CODEX !== "1" },
  async (t) => {
    const signal = AbortSignal.timeout(60000);
    const codex = {
      getConfigDiagnostics: () =>
        readProjectConfig(harness.home.path, null, signal),
    };
    const { call, harness, gateway } = await setup(t, { codex });
    const { path } = harness.home;
    const file = join(path, "config.toml");
    const project = join(await realpath(path), "project");
    await mkdir(join(project, ".git"), { recursive: true });
    await mkdir(join(project, ".codex"));
    await writeFile(
      join(project, ".codex", "config.toml"),
      'model_provider = "openai"\nmodel = "project-model"\n',
    );
    await writeFile(
      file,
      '# my config\nmodel = "original" # inline\nmodel_reasoning_effort = "high"\n[features]\nshell_tool = true\n' +
        "[projects." +
        JSON.stringify(project) +
        ']\ntrust_level = "trusted"\n',
    );
    const request = { origin: "main", model: one, cwd: path };
    const before = await call("inspect", request);
    await assert.rejects(call("prepareSession", request), { code: "conflict" });
    await call("setDefault", { ...request, version: before.version });
    const active = await call("inspect", request);
    assert.equal(active.connected, true);
    assert.equal(active.model, one);
    assert.equal(active.effort, "medium");
    assert.equal((await call("prepareSession", request)).model, one);
    const scoped = await call("prepareSession", {
      origin: "main",
      cwd: project,
    });
    assert.equal(scoped.model, "project-model");
    // Some Codex versions accept a trusted project's model but discard its
    // provider keys. Deck starts the thread with the effective config/read
    // provider. Only accept the Magpie selection when that provider is active.
    const { config } = await readProjectConfig(path, project, signal);
    const chooseInProject = () =>
      call("prepareSession", { ...request, cwd: project });
    if (config.model_provider === "magpie_deck") {
      assert.equal((await chooseInProject()).model, one);
    } else {
      assert.equal(config.model_provider, "openai");
      await assert.rejects(chooseInProject(), { code: "conflict" });
    }
    await assert.rejects(
      writeConfig(
        path,
        before.version,
        [{ keyPath: "model", value: "stale", mergeStrategy: "replace" }],
        signal,
      ),
      { code: "conflict" },
    );
    gateway.close();
    gateway.closeAllConnections();
    await call("restore", { ...request, version: active.version });
    const restored = await call("inspect", request);
    assert.equal(restored.model, before.model);
    assert.equal(restored.provider, before.provider);
    assert.equal(restored.effort, before.effort);
    assert.equal(restored.restore, null);
    const contents = await readFile(file, "utf8");
    for (const text of [
      "# my config",
      "# inline",
      "shell_tool = true",
      "[model_providers.magpie_deck]",
    ])
      assert(contents.includes(text));
  },
);
