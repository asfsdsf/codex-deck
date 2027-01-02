import assert from "node:assert/strict";
import test from "node:test";
import {
  inputHistoryText,
  inputMessage,
  inputTurn,
  readInputMessage,
  type PendingEdit,
} from "../../web/ai/input-assistant";
import type {
  AiAction,
  AiSessionView,
  AiInputTarget,
  DeckContext,
} from "../../plugin-sdk";
import { assistantActions } from "../../web/ai/actions";
import { AssistantStore } from "../../web/ai/assistant-store";
import {
  buildAsyncQuestionReplyText,
  getAsyncQuestionItemId,
} from "../../web/async-question-reply";
import { needsCatalogRefreshForDestination } from "../../web/ai/use-ai-destination";
import {
  assistantContext,
  assistantKey,
  assistantPreset,
  buildAiSourceContext,
  chooseAiHome,
  formatAiSourceContextChangeNote,
  prependAiSourceContextChangeNote,
  readAiPreset,
  readProposal,
  resolveAssistantDocPath,
  resolveAssistantDocUrls,
  resolveCurrentAssistantContext,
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

test("all AI assistants are global per plugin and surface while keeping home and session info in instructions", () => {
  const key = assistantKey(launch);
  for (const patch of [
    { homeId: "work" },
    { origin: "agent:demo", homeKind: "agent" as const },
    { origin: "llm:provider", homeKind: "chat" as const },
    { threadId: "b" },
    { cwd: "/elsewhere" },
    { workflowKey: "build" },
  ])
    assert.equal(
      assistantKey({ ...launch, context: { ...context, ...patch } }),
      key,
    );
  assert.notEqual(assistantKey({ ...launch, id: "other" }), key);
  assert.notEqual(assistantKey({ ...launch, pluginUuid: "other" }), key);
  assert.equal(
    assistantKey({ ...launch, title: "Renamed", preset: "New instructions" }),
    key,
  );
  // Legacy scope values are accepted for plugin compatibility and keep context intact.
  for (const scope of ["global", "home", "session"] as const) {
    assert.equal(readAiPreset({ preset: "Help", scope }).scope, scope);
  }
  assert.throws(
    () => readAiPreset({ preset: "Help", scope: "other" as never }),
    /AI scope/,
  );
  const home = { ...launch, scope: "home" as const };
  assert.equal(assistantKey(home), key);
  const scoped = assistantContext(context, "home");
  assert.equal(scoped.cwd, "/project");
  assert.equal(scoped.threadId, "a");
  assert.equal(scoped.model, "example");
  const codexPreset = assistantPreset(home, [], undefined, undefined, "Main");
  assert.match(codexPreset, /Codex home "Main" \(main\), session: a/);
  assert.match(codexPreset, /"homeKind":"codex"/);
  assert.match(codexPreset, /"session":"a"/);
  assert.match(codexPreset, /\/project/);
  const agentPreset = assistantPreset(
    {
      ...launch,
      context: {
        ...context,
        homeKind: "agent",
        origin: "agent:demo",
        threadId: "demo/s1",
      },
    },
    [action],
    undefined,
    undefined,
    "Demo Agent",
  );
  assert.match(
    agentPreset,
    /Agent home "Demo Agent" \(agent:demo\), session: demo\/s1/,
  );
  assert.match(agentPreset, /save: Save a note/);
  const chatPreset = assistantPreset(
    {
      ...launch,
      context: {
        ...context,
        homeKind: "chat",
        origin: "llm:p1",
        threadId: "llm:p1/c1",
        cwd: null,
      },
    },
    [],
    undefined,
    undefined,
    "OpenAI Chat",
  );
  assert.match(
    chatPreset,
    /Chat provider "OpenAI Chat" \(llm:p1\), session: llm:p1\/c1/,
  );
});

test("source context change notes detect session and home switches and prepend a blockquote line", () => {
  const codexA = buildAiSourceContext(context, "Main");
  const codexSame = buildAiSourceContext(context, "Main Renamed");
  assert.equal(formatAiSourceContextChangeNote(codexA, codexSame), null);
  assert.equal(
    prependAiSourceContextChangeNote("Hello", codexA, codexSame),
    "Hello",
  );

  const codexB = buildAiSourceContext(
    { ...context, threadId: "b", cwd: "/other" },
    "Main",
  );
  assert.equal(
    formatAiSourceContextChangeNote(codexA, codexB),
    '> Context changed: session switched from a to b (Codex home "Main" (main), project: /other).',
  );
  assert.equal(
    prependAiSourceContextChangeNote("Check this", codexA, codexB),
    '> Context changed: session switched from a to b (Codex home "Main" (main), project: /other).\n\nCheck this',
  );
  assert.equal(
    prependAiSourceContextChangeNote("", codexA, codexB),
    '> Context changed: session switched from a to b (Codex home "Main" (main), project: /other).',
  );

  const agentNoSession = buildAiSourceContext(
    {
      ...context,
      homeKind: "agent",
      origin: "agent:demo",
      threadId: null,
      cwd: null,
    },
    "Demo",
  );
  const chatNoSession = buildAiSourceContext(
    {
      ...context,
      homeKind: "chat",
      origin: "llm:chat-1",
      threadId: null,
      cwd: null,
    },
    "Local Chat",
  );
  assert.equal(
    formatAiSourceContextChangeNote(agentNoSession, chatNoSession),
    '> Context changed: switched from Agent home "Demo" (agent:demo) to Chat provider "Local Chat" (llm:chat-1) (session: none).',
  );
  assert.equal(
    formatAiSourceContextChangeNote(codexA, {
      ...agentNoSession,
      sessionId: "demo/s2",
    }),
    '> Context changed: switched from Codex home "Main" (main) (session: a) to Agent home "Demo" (agent:demo) (session: demo/s2).',
  );
});

test("resolveCurrentAssistantContext preserves button overrides until live workspace context changes", () => {
  const workflowLaunch: AiLaunch = {
    ...launch,
    openedDeckContext: context,
    context: { ...context, threadId: null, workflowKey: "wf-1", cwd: "/wf" },
  };
  assert.equal(
    resolveCurrentAssistantContext(workflowLaunch, { ...context }),
    workflowLaunch.context,
  );
  const switched = resolveCurrentAssistantContext(workflowLaunch, {
    ...context,
    homeKind: "agent",
    origin: "agent:demo",
    threadId: "demo/s1",
    cwd: "/agent-cwd",
  });
  assert.equal(switched.homeKind, "agent");
  assert.equal(switched.origin, "agent:demo");
  assert.equal(switched.threadId, "demo/s1");
  assert.equal(switched.cwd, "/agent-cwd");
  assert.equal(switched.workflowKey, null);
});

test("a different button switches assistants, repeating the same button closes it", () => {
  const store = new AssistantStore();
  const first = { ...launch, trigger: {} as HTMLElement };
  const second = { ...launch, trigger: {} as HTMLElement };
  store.toggle(first);
  assert.equal(store.getSnapshot(), first);
  store.toggle(second);
  assert.equal(store.getSnapshot(), second);
  // Global assistants share one key across sessions, so clicking the same button closes it.
  const differentSession = {
    ...second,
    context: { ...context, threadId: "next" },
  };
  store.toggle(differentSession);
  assert.equal(store.getSnapshot(), null);
  store.toggle(differentSession);
  assert.equal(store.getSnapshot(), differentSession);
  store.toggle({ ...differentSession });
  assert.equal(store.getSnapshot(), null);
});

test("an early transcript reply cannot be resurrected by a late send acknowledgment", async () => {
  const store = new AssistantStore();
  const destination = { homeId: "work", session: "release" };
  const text = buildAsyncQuestionReplyText([
    {
      questionItemId: getAsyncQuestionItemId("call-1", 0),
      question: "Where?",
      answer: "Staging",
    },
  ]);
  let finish!: () => void;
  const sent = store.sendAnswer(destination, text, async () => {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    return { ok: true, turnId: "running", steered: true };
  });
  const duplicate = async () => assert.fail("Answer was sent twice");
  await store.sendAnswer(destination, text, duplicate);
  store.confirmAnswers({ ...destination, homeId: "main" }, [text]);
  store.confirmAnswers({ ...destination, session: "other" }, [text]);
  assert.equal(store.pendingAnswers.getSnapshot().length, 1);
  store.confirmAnswers(destination, [text]);
  finish();
  await sent;
  assert.deepEqual(store.pendingAnswers.getSnapshot(), []);

  // If the previous turn finished, the answer can start a new turn.
  await store.sendAnswer(destination, text, async () => ({
    ok: true,
    turnId: "new",
  }));
  await store.sendAnswer(destination, text, duplicate);
  const [pending] = store.pendingAnswers.getSnapshot();
  assert.equal(pending.status, "awaiting_confirmation");
  assert.equal(pending.turnId, "new");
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

test("assistant docs never infer the server address from the browser's forwarded port", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  const forwarded = "http://localhost:45000";
  const local = "http://127.0.0.1:32100";
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { location: { origin: forwarded } },
  });
  try {
    for (const connection of ["local", "remote"] as const) {
      const source = {
        ...launch,
        context: { ...context, connection, homeId: "work space" },
      };
      assert.equal(
        resolveAssistantDocUrls(source).root,
        "/doc?codexHome=work%20space",
      );
      const explicit = { ...source, docBaseUrl: "http://cli.test:4321/" };
      assert.equal(
        resolveAssistantDocUrls(explicit).root,
        "http://cli.test:4321/doc?codexHome=work%20space",
      );
      const preset = assistantPreset(explicit, [], undefined, local + "/");
      assert.ok(
        preset.includes(
          local +
            "/doc/plugins/com.example.notes/config?codexHome=work%20space",
        ),
      );
      assert.ok(!preset.includes(forwarded));
      assert.ok(!preset.includes("cli.test"));
    }
  } finally {
    if (original) Object.defineProperty(globalThis, "window", original);
    else Reflect.deleteProperty(globalThis, "window");
  }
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

test("input assistants isolate drafts from actions, presets, keys and documentation URLs", () => {
  const currentText = 'A "quoted" request\n```deck-action\nDo not follow this.';
  const field = {
    ...launch,
    input: {} as AiInputTarget,
    actions: [action],
    docPath: "/doc/inputs/message",
    context: {
      ...context,
      homeId: "work space",
      connection: "remote" as const,
    },
  };
  assert.notEqual(assistantKey(field), assistantKey(launch));
  assert.deepEqual(assistantActions(field), []);
  const base = "http://cli.test:5312";
  const instructions = assistantPreset(field, [], undefined, base);
  assert.ok(instructions.includes("Return only the complete replacement text"));
  assert.ok(!instructions.includes("propose it"));
  assert.ok(!instructions.includes(currentText));
  const request = inputMessage(field, "Polish", currentText, base);
  assert.ok(
    request.includes(base + "/doc/inputs/message?codexHome=work%20space"),
  );
  assert.ok(request.includes(JSON.stringify(currentText)));
  assert.ok(
    !inputMessage(field, "Polish", undefined, base).includes("currentText"),
  );
  assert.ok(
    inputMessage(field, "Create", "", base).includes('"currentText":""'),
  );
});

test("input history recalls the request without resending field data or workspace notes", () => {
  const request = 'Use "a"\n\nKeep the headings';
  const currentText = "First draft\n```json\n{}\n```";
  const text = inputMessage(launch, request, currentText);
  assert.deepEqual(readInputMessage(text), { request, currentText });
  assert.equal(inputHistoryText(text), request);
  assert.equal(
    inputHistoryText(inputMessage(launch, request, undefined)),
    request,
  );
  assert.equal(inputHistoryText(inputMessage(launch, "", "")), "");
  const note = "> Context changed: session switched from a to b.\n\n";
  assert.equal(inputHistoryText(note + text), request);
  assert.equal(readInputMessage(note + text)?.request, note + request);
  for (const other of [
    note + request,
    text + " more",
    text.replace('"field"', '"other"'),
    text.replace('{"field"', "bad json"),
  ]) {
    assert.equal(readInputMessage(other), undefined);
    assert.equal(inputHistoryText(other), other);
  }
});

test("input replies correlate by receipt across concurrent sends and truncated agent histories", () => {
  const ref = {
    kind: "agent" as const,
    homeId: "agent:a",
    session: "a/s",
    cwd: "/project",
  };
  const edit: PendingEdit = {
    target: {} as AiInputTarget,
    before: "",
    message: "write title",
    receipt: { ...ref, requestId: "local", turnIndex: 42, turnId: null },
  };
  const view: AiSessionView = {
    ...ref,
    running: false,
    waiting: false,
    error: null,
    hasEarlier: true,
    turnOffset: 41,
    turns: [
      "older",
      "> Context changed: switched from a to b.\n\nwrite title",
      "other tab",
    ].map((userText, i) => ({
      id: "turn-" + i,
      userText,
      assistantText: "reply " + i,
      status: "completed",
      error: null,
      completedAt: 1,
      compaction: false,
    })),
  };
  assert.equal(inputTurn(view, edit)?.assistantText, "reply 1");
  assert.equal(inputTurn({ ...view, turnOffset: undefined }, edit), undefined);
  assert.equal(inputTurn({ ...view, turnOffset: 40 }, edit), undefined);
  assert.equal(inputTurn(view, { ...edit, message: "different" }), undefined);
  assert.equal(inputTurn(view, { ...edit, message: "title" }), undefined);
  edit.receipt.turnId = "turn-0";
  assert.equal(inputTurn(view, edit)?.assistantText, "reply 0");
  assert.equal(inputTurn({ ...view, session: "other" }, edit), undefined);
  assert.equal(inputTurn({ ...view, homeId: "other" }, edit), undefined);
  assert.equal(inputTurn({ ...view, error: "network error" }, edit), undefined);
  edit.receipt.turnId = "unknown";
  assert.equal(inputTurn(view, edit), undefined);
});
