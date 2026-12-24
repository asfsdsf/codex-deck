import assert from "node:assert/strict";
import test from "node:test";
import type { AiAction, DeckContext } from "../../plugin-sdk";
import { assistantActions } from "../../web/ai/actions";
import { AssistantStore } from "../../web/ai/assistant-store";
import { needsCatalogRefreshForDestination } from "../../web/ai/use-ai-destination";
import {
  assistantContext,
  assistantKey,
  assistantPreset,
  chooseAiHome,
  readAiPreset,
  readProposal,
  resolveAssistantDocPath,
  resolveAssistantDocUrls,
  type AiLaunch,
} from "../../web/ai/assistant";

const context: DeckContext = {
  origin: "main",
  homeId: "main",
  homeKind: "codex",
  threadId: "a",
  cwd: "/project",
  model: "example",
  connection: "local",
  mobile: false,
  visible: true,
  theme: "dark",
};
const launch: AiLaunch = {
  id: "notes",
  title: "Notes",
  pluginId: "com.example.notes",
  source: "package",
  preset: "Help with notes",
  context,
};
const action: AiAction = {
  id: "save",
  label: "Save note",
  description: "Save a note",
  run() {
    assert.fail("Reading a proposal must never execute code");
  },
};

test("source home, plugin, surface, session and workflow scope the binding independently", () => {
  const key = assistantKey(launch);
  for (const patch of [
    { homeId: "work" },
    { origin: "agent:demo" },
    { threadId: "b" },
    { cwd: "/elsewhere" },
    { workflowKey: "build" },
  ])
    assert.notEqual(
      assistantKey({ ...launch, context: { ...context, ...patch } }),
      key,
    );
  assert.notEqual(assistantKey({ ...launch, id: "other" }), key);
  assert.notEqual(assistantKey({ ...launch, pluginUuid: "other" }), key);
  assert.equal(
    assistantKey({ ...launch, title: "Renamed", preset: "New instructions" }),
    key,
  );
  const home = { ...launch, scope: "home" as const };
  assert.equal(
    assistantKey(home),
    assistantKey({
      ...home,
      context: { ...context, threadId: "b", cwd: null },
    }),
  );
  const scoped = assistantContext(context, "home");
  assert.equal(scoped.cwd, null);
  assert.equal(scoped.threadId, null);
  assert.equal(scoped.model, null);
  assert.doesNotMatch(assistantPreset(home, []), /\/project|session":/);
  assert.match(assistantPreset(launch, [action]), /\/project/);
  assert.match(assistantPreset(launch, [action]), /save: Save a note/);
});

test("a different button switches assistants, repeating the same button closes it", () => {
  const store = new AssistantStore();
  const first = { ...launch, trigger: {} as HTMLElement };
  const second = { ...launch, trigger: {} as HTMLElement };
  store.toggle(first);
  assert.equal(store.getSnapshot(), first);
  store.toggle(second);
  assert.equal(store.getSnapshot(), second);
  const differentSession = {
    ...second,
    context: { ...context, threadId: "next" },
  };
  store.toggle(differentSession);
  assert.equal(store.getSnapshot(), differentSession);
  store.toggle({ ...differentSession });
  assert.equal(store.getSnapshot(), null);
});

test("reopening waits for pending destination writes, including after a failed write", async () => {
  const store = new AssistantStore();
  let value = "main";
  let complete!: () => void;
  const saved = new Promise<void>((resolve) => {
    complete = resolve;
  });
  const write = store.destination("notes", async () => {
    await saved;
    return (value = "work");
  });
  const failed = store.destination("notes", async () => {
    throw new Error("unavailable");
  });
  const read = store.destination("notes", async () => value);
  assert.equal(await store.destination("other", async () => value), "main");
  complete();
  assert.equal(await write, "work");
  await assert.rejects(failed, /unavailable/);
  assert.equal(await read, "work");
  value = "another tab";
  assert.equal(
    await store.destination("notes", async () => value),
    "another tab",
  );
});

test("assistantPreset injects dynamic /doc URLs for surfaces, plugins, settings, and secondary Codex homes", () => {
  assert.throws(
    () => readAiPreset({ preset: "Help", docPath: "/not-doc" }),
    /docPath/,
  );
  assert.equal(
    readAiPreset({ preset: "Help", docPath: "/doc/panes/right" }).docPath,
    "/doc/panes/right",
  );

  const pluginUrls = resolveAssistantDocUrls(launch, "http://127.0.0.1:45678");
  assert.equal(pluginUrls.root, "http://127.0.0.1:45678/doc");
  assert.equal(
    pluginUrls.topic,
    "http://127.0.0.1:45678/doc/plugins/com.example.notes",
  );
  assert.equal(
    pluginUrls.config,
    "http://127.0.0.1:45678/doc/plugins/com.example.notes/config",
  );

  const rightPaneLaunch: AiLaunch = {
    id: "right-pane",
    title: "Workspace tools",
    preset: "Help with right pane",
    context: { ...context, homeId: "work", origin: "work" },
  };
  const rightPreset = assistantPreset(
    rightPaneLaunch,
    [],
    undefined,
    "https://deck.example.test",
  );
  assert.match(
    rightPreset,
    /https:\/\/deck\.example\.test\/doc\/panes\/right\?codexHome=work/,
  );
  assert.match(
    rightPreset,
    /https:\/\/deck\.example\.test\/doc\?codexHome=work/,
  );
  assert.match(
    rightPreset,
    /POST \/api\/plugins\/services\/<service>\/<method>/,
  );
  assert.match(rightPreset, /browser control|browser automation/i);

  assert.equal(
    resolveAssistantDocPath({
      id: "settings/main/proxy",
      context,
    }),
    "/doc/settings/proxy",
  );
  assert.equal(
    resolveAssistantDocPath({
      id: "settings/main/plugin-x",
      pluginId: "my-plugin",
      context,
    }),
    "/doc/plugins/my-plugin/config",
  );
  assert.equal(
    resolveAssistantDocPath({
      id: "origin",
      context: { ...context, homeKind: "agent" },
    }),
    "/doc/homes/agents",
  );
});

test("choose a usable destination from the user's selection, preset, origin and fallback", () => {
  const homes = [
    { id: "llm:demo", available: true },
    { id: "main", available: true },
    { id: "unavailable", available: false },
    { id: "agent:local", available: true },
  ];
  assert.equal(
    chooseAiHome(homes, "llm:demo", "agent:local", "main"),
    "llm:demo",
  );
  assert.equal(
    chooseAiHome(homes, "unavailable", "agent:local", "main"),
    "agent:local",
  );
  assert.equal(chooseAiHome(homes, undefined, null, "llm:demo"), "llm:demo");
  assert.equal(chooseAiHome(homes, "gone"), "main");
  assert.equal(chooseAiHome(homes.slice(0, 1)), "llm:demo");
  assert.equal(chooseAiHome([]), "");
});

test("only a final well-formed proposal for a registered action can be reviewed", () => {
  assert.throws(() => readAiPreset({ preset: "  " }), /instructions/);
  assert.throws(
    () => readAiPreset({ ...launch, actions: [action, action] }),
    /unique/,
  );
  assert.throws(
    () => readAiPreset({ ...launch, suggestions: [""] }),
    /suggestions/,
  );
  const block =
    '```deck-action\n{"action":"save","args":{"title":"Review"}}\n```';
  const proposal = readProposal("A note\n" + block, [action]);
  assert.equal(proposal?.action, action);
  assert.deepEqual(proposal?.args, { title: "Review" });
  assert.equal(proposal?.message, "A note");
  for (const malformed of [
    block + "\nMore text",
    block + "\n" + block,
    block.replace("save", "other"),
    block.replace("deck-action", "json"),
    block.replace("args", "arguments"),
    block.replace('{"title":"Review"}', "[]"),
    block.replace('{"title":"Review"}', "null"),
    block.replace("Review", "x".repeat(128_000)),
  ])
    assert.equal(readProposal(malformed, [action]), null);
});

test("configuration stays with the package, can use its own service, and rejects credential fields before calling an API", async () => {
  assert.deepEqual(assistantActions({ ...launch, source: "builtin" }), []);
  const [configure] = assistantActions(launch);
  assert.equal(configure.id, "configure");
  for (const args of [
    { nested: { api_key: "private" } },
    { password: "secret" },
    { tokens: [{ accessToken: "secret" }] },
    JSON.parse('{"__proto__":{"name":"example"}}'),
  ])
    await assert.rejects(
      async () => configure.run(args, context),
      /credentials/,
    );
  const custom = { ...action, id: "configure" };
  assert.deepEqual(assistantActions({ ...launch, actions: [custom] }), [
    custom,
  ]);
});

test("assistant navigation checks current dialogs in reverse order and respects canceled navigation", () => {
  const assistant = new AssistantStore();
  const seen: string[] = [];
  const settings = assistant.guardNavigation((next) => {
    seen.push("settings");
    next();
  });
  assistant.set(launch);
  const stop = assistant.guardNavigation(() => seen.push("cancel"));
  assistant.navigate(() => seen.push("unexpected"));
  assert.equal(assistant.getSnapshot(), null);
  assert.deepEqual(seen, ["cancel"]);
  stop();
  assistant.navigate(() => seen.push("navigate"));
  settings();
  assistant.navigate(() => seen.push("again"));
  assert.deepEqual(seen, ["cancel", "settings", "navigate", "again"]);
});

test("the same review can retry a failure but cannot duplicate a pending or successful write", async () => {
  const assistant = new AssistantStore();
  let calls = 0;
  const proposal = {
    action: {
      ...action,
      async run() {
        if (++calls === 1) throw new Error("Retry");
        return "Saved";
      },
    },
    args: {},
    message: "Review this note",
  };
  const confirm = () => assistant.apply("one", proposal, launch);
  await confirm();
  assert.equal(assistant.reviews.getSnapshot().get("one")?.status, "failed");
  const pending = confirm();
  assert.equal(assistant.reviews.getSnapshot().get("one")?.status, "applying");
  await Promise.all([pending, confirm()]);
  await confirm();
  assert.deepEqual(assistant.reviews.getSnapshot().get("one"), {
    status: "applied",
    message: "Saved",
  });
  assert.equal(calls, 2);
});

test("needsCatalogRefreshForDestination only blocks when the target home is missing from the current catalog", () => {
  const homes = [
    { id: "main", available: true },
    { id: "agent:dsh", available: true },
    { id: "llm:offline", available: false },
  ];
  assert.equal(
    needsCatalogRefreshForDestination(homes, "main", undefined, "agent:dsh"),
    false,
  );
  assert.equal(
    needsCatalogRefreshForDestination(homes, null, undefined, "agent:dsh"),
    false,
  );
  assert.equal(
    needsCatalogRefreshForDestination(
      homes,
      "llm:new-provider",
      undefined,
      "agent:dsh",
    ),
    true,
  );
  assert.equal(
    needsCatalogRefreshForDestination(
      homes,
      "llm:offline",
      undefined,
      "agent:dsh",
    ),
    true,
  );
  assert.equal(
    needsCatalogRefreshForDestination(
      homes,
      null,
      "llm:new-default",
      "agent:dsh",
    ),
    true,
  );
  assert.equal(
    needsCatalogRefreshForDestination([], null, undefined, "agent:dsh"),
    true,
  );
});
