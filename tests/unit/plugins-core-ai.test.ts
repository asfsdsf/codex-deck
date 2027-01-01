import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CORE_PLUGIN_ID, createCorePlugin } from "../../api/plugins/core";
import type {
  AiReceipt,
  AiService,
  AiSessionView,
  CoreDeps,
  CoreSessionSnapshot,
} from "../../api/plugins/core/types";
import { createTestHarness, type TestHarness } from "../../api/plugins/testing";
import type { ConversationMessage, LlmTurn } from "../../api/storage";

async function fixture(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), "deck-ai-"));
  const hosts: TestHarness[] = [];
  t.after(async () => {
    for (const h of hosts) await h.dispose();
    await rm(root, { recursive: true, force: true });
  });
  const threads = new Map<string, CoreSessionSnapshot>();
  const agents = new Map<string, ConversationMessage[]>();
  const chats = new Map<string, LlmTurn[]>();
  const sends: { session: string; text: string; preset?: string }[] = [];
  const events: unknown[] = [];
  const create = async (cwd: string) => {
    const threadId = "codex-" + threads.size;
    threads.set(threadId, {
      threadId,
      cwd,
      interactive: true,
      activeTurnId: null,
      pendingInteraction: false,
      queuedMessages: false,
      turns: [],
    });
    return threadId;
  };
  const read = async (id: string) => {
    const thread = threads.get(id);
    if (!thread) throw new Error("Thread no longer exists");
    return thread;
  };
  const send = async (session: string, text: string, preset?: string) => {
    sends.push({ session, text, preset });
    const thread = await read(session);
    const turnId = String(thread.turns.length + 1);
    thread.turns.push({
      id: turnId,
      userText: text,
      assistantText: "Reply to " + text,
      completedAt: 3,
      status: "completed",
      error: null,
    });
    if (text === "drop receipt" || text.endsWith("\n\ndrop receipt"))
      throw new Error("lost connection");
    return { turnId };
  };
  const deps: CoreDeps = {
    readSession: read,
    listSessions: async () => [],
    sendMessage: async () => assert.fail("Never submit to a user thread"),
    compactThread: async () => assert.fail("Never compact a user thread"),
    isRunner: () => true,
    isToggleOn: async () => false,
    veto: async () => null,
    publish: (name, payload, options) =>
      events.push({ name, payload, options }),
    homes: () =>
      ["main", "extra"].map((id) => ({
        id,
        path: root,
        label: id,
        available: true,
        unavailableReason: null,
      })),
    codexClientForHome: () => ({
      async createThread({ cwd, readOnly }) {
        assert.equal(readOnly, true);
        return create(cwd);
      },
      readPluginSession: read,
      async sendMessage({
        threadId,
        text,
        readOnly,
        additionalContext,
        beforeSubmit,
      }) {
        assert.equal(readOnly, true);
        beforeSubmit?.();
        return send(threadId, text!, additionalContext?.["deck-assistant"]);
      },
      interruptThread: async () => {},
    }),
    llm: {
      providers: async () => [
        { id: "llm:provider", label: "Chat", apiKey: "private" },
      ],
      complete: async () => assert.fail("Use provider conversations"),
    },
    codexFacade: () => ({}),
    ai: {
      codex: {
        create: async (cwd) => ({ session: await create(cwd), cwd }),
        send,
      },
      agent: {
        homes: async () => [
          {
            id: "agent:other",
            kind: "agent",
            label: "Other",
            available: true,
            unavailableReason: null,
          },
        ],
        create: async (_, cwd) => {
          const key = "other/s%2F" + agents.size;
          agents.set(key, []);
          return { session: key, cwd };
        },
        read: async (key) => ({
          messages: agents.get(key)!,
          running: false,
          waiting: false,
        }),
        send: async (session, text, preset) => {
          sends.push({ session, text, preset });
          agents.get(session)!.push(
            { type: "user", message: { role: "user", content: text } },
            {
              type: "assistant",
              message: { role: "assistant", content: "Reply to " + text },
            },
          );
        },
      },
      chat: {
        read: async (_, id) => ({ turns: chats.get(id)! }),
        send: async (
          provider,
          id,
          { message, expectedTurns, requestId },
          preset,
        ) => {
          const turns = chats.get(id) ?? [];
          assert.equal(turns.length, expectedTurns);
          sends.push({
            session: `llm:${provider}/${id}`,
            text: message,
            preset,
          });
          turns.push({
            requestId,
            startedAt: 1,
            user: message,
            assistant: "Reply to " + message,
          });
          chats.set(id, turns);
        },
      },
    },
  };
  const boot = async () => {
    const h = await createTestHarness(createCorePlugin(deps), {
      id: CORE_PLUGIN_ID,
      builtin: true,
      home: { path: root },
    });
    hosts.push(h);
    const browser = {
      destination: (input: unknown) =>
        h.callExposed("ai", "destination", input),
      send: (input: unknown) =>
        h.callExposed("ai", "send", input) as Promise<AiReceipt>,
      get: (input: unknown) =>
        h.callExposed("ai", "get", input) as Promise<AiSessionView | null>,
      syncContext: (input: unknown) =>
        h.callExposed("ai", "syncContext", input),
      unbind: (input: unknown) => h.callExposed("ai", "unbind", input),
    };
    return { h, browser, ai: h.service<AiService>("ai", CORE_PLUGIN_ID) };
  };
  return { root, threads, sends, events, deps, boot, ...(await boot()) };
}

const first = {
  key: "files",
  text: "Hello",
  preset: "Help with files.",
  expectedSession: null,
  requestId: "first",
};

test("AI destinations are safe descriptors, and opening an icon has no side effects", async (t) => {
  const { ai, browser, sends, threads, h } = await fixture(t);
  const homes = await ai.homes();
  assert.deepEqual(
    homes.map((item) => item.id),
    ["main", "extra", "agent:other", "llm:provider"],
  );
  assert.doesNotMatch(JSON.stringify(homes), /apiKey|private|path/);
  assert.equal(await browser.get(first), null);
  assert.equal(threads.size, 0);
  assert.equal(sends.length, 0);
  await assert.rejects(h.callExposed("ai", "complete", first), {
    code: "not-permitted",
  });
  for (const bad of [
    { preset: " " },
    { text: " " },
    { cwd: "relative" },
    { expectedSession: undefined },
    { homeId: "unknown" },
  ]) {
    await assert.rejects(browser.send({ ...first, ...bad }));
  }
  assert.equal(threads.size, 0);
});

test("the source host restores an icon's destination across hosts without sharing callers or starting a session", async (t) => {
  const { browser, ai, boot, sends, threads } = await fixture(t);
  const key = "files";
  assert.equal(await browser.destination({ key }), null);
  await browser.destination({ key, homeId: "agent:other" });
  assert.equal(await ai.destination({ key }), null);
  await ai.destination({ key, homeId: "extra" });
  const next = await boot();
  assert.equal(await next.browser.destination({ key }), "agent:other");
  assert.equal(await next.browser.destination({ key: "settings" }), null);
  assert.equal(await next.ai.destination({ key }), "extra");
  await next.browser.destination({ key, homeId: "llm:provider" });
  assert.equal(await browser.destination({ key }), "llm:provider");
  await assert.rejects(browser.destination({ key, homeId: " " }), {
    code: "invalid-input",
  });
  assert.equal(await browser.destination({ key }), "llm:provider");
  assert.equal(threads.size, 0);
  assert.equal(sends.length, 0);
});

test("interactive composer options are destination-specific and part of the request identity", async (t) => {
  const { browser, ai, sends, threads } = await fixture(t);
  const image = "data:image/png;base64,AA==";
  const composer = { model: "chosen", effort: "high", attachments: [image] };
  const input = { ...first, text: "", composer };
  await assert.rejects(ai.send(input), { code: "not-permitted" });
  for (const options of [
    {
      homeId: "llm:provider",
      composer: { attachments: ["data:audio/wav;base64,AQ=="] },
    },
    { homeId: "agent:other", composer: { model: "chosen" } },
    {
      homeId: "agent:other",
      composer: { attachments: ["data:audio/wav;base64,AQ=="] },
    },
    { homeId: "llm:provider", composer: { permissionKey: "choice" } },
    { composer: { attachments: ["file:///tmp/photo.png"] } },
  ]) {
    await assert.rejects(browser.send({ ...first, ...options }), {
      code: "invalid-input",
    });
  }
  assert.equal(threads.size, 0);
  const receipt = await browser.send(input);
  assert.deepEqual(await browser.send(input), receipt);
  for (const change of [
    { model: "other" },
    { attachments: ["data:image/png;base64,AQ=="] },
  ]) {
    await assert.rejects(
      browser.send({ ...input, composer: { ...composer, ...change } }),
      { code: "conflict" },
    );
  }
  assert.equal(sends.length, 1);
});

test("assistant checkout is interactive, creation-only and bound to the resolved folder", async (t) => {
  const { browser, ai, deps, root, threads, sends } = await fixture(t);
  const checkout = {
    mode: "worktree",
    ref: "refs/heads/main",
    includeChanges: false,
  };
  const input = {
    ...first,
    cwd: root,
    composer: { checkout, permissionKey: "read" },
  };
  await assert.rejects(ai.send(input), { code: "not-permitted" });
  for (const invalid of [
    { ...first, composer: { checkout } },
    { ...first, cwd: root, homeId: "llm:provider", composer: { checkout } },
    {
      ...first,
      cwd: root,
      composer: { checkout: { mode: "local", ref: "missing-expected-ref" } },
    },
    { ...first, composer: { agentSelection: { model: "agent-model" } } },
    {
      ...first,
      homeId: "agent:other",
      composer: { agentSelection: { effort: 1 } },
    },
  ]) {
    await assert.rejects(browser.send(invalid), { code: "invalid-input" });
  }
  assert.equal(threads.size, 0);
  assert.equal(sends.length, 0);
  const resolved = join(root, "worktree");
  const create = deps.ai!.codex.create;
  deps.ai!.codex.create = async (cwd, options) => {
    assert.equal(cwd, root);
    assert.deepEqual(options, input.composer);
    return create(resolved, options);
  };
  const receipt = await browser.send(input);
  assert.equal(receipt.cwd, resolved);
  assert.deepEqual(await browser.send(input), receipt);
  assert.equal((await browser.get(first))?.cwd, resolved);
  await assert.rejects(
    browser.send({
      ...input,
      composer: { checkout: { ...checkout, includeChanges: true } },
    }),
    { code: "conflict" },
  );
  await assert.rejects(
    browser.send({
      ...input,
      requestId: "next",
      expectedSession: receipt.session,
    }),
    { code: "conflict" },
  );
  const next = await browser.send({
    ...first,
    requestId: "next",
    expectedSession: receipt.session,
  });
  assert.equal(next.cwd, resolved);
  assert.equal(threads.size, 1);
  assert.equal(sends.length, 2);
});

test("assistant forwards agent draft overrides only on creation, including provider-default effort", async (t) => {
  const { browser, deps, root } = await fixture(t);
  const homeId = "agent:other";
  const checkout = {
    mode: "local",
    ref: "refs/heads/release",
    expectedRef: "refs/heads/main",
  };
  const agentSelection = { model: "smart", effort: "" };
  const create = deps.ai!.agent!.create;
  deps.ai!.agent!.create = (id, cwd, options) => {
    assert.equal(id, "other");
    assert.equal(cwd, root);
    assert.deepEqual(options, { checkout, agentSelection });
    return create(id, cwd, options);
  };
  const receipt = await browser.send({
    ...first,
    cwd: root,
    homeId,
    composer: { checkout, agentSelection },
  });
  await assert.rejects(
    browser.send({
      ...first,
      homeId,
      requestId: "next",
      expectedSession: receipt.session,
      composer: { agentSelection },
    }),
    { code: "conflict" },
  );
});

for (const homeId of ["main", "agent:other"]) {
  test(`a rejected setting in ${homeId} keeps the checkout and applies the preset once on retry`, async (t) => {
    const { browser, deps, root, sends } = await fixture(t);
    let creations = 0;
    const setupError = "Setting unavailable.";
    const { codex, agent } = deps.ai!;
    const createCodex = codex.create;
    const createAgent = agent!.create;
    codex.create = async (...args) => {
      creations++;
      return { ...(await createCodex(...args)), setupError };
    };
    agent!.create = async (...args) => {
      creations++;
      return { ...(await createAgent(...args)), setupError };
    };
    await assert.rejects(
      browser.send({
        ...first,
        cwd: root,
        homeId,
        composer: {
          ...(homeId === "main"
            ? { permissionKey: "read" }
            : { agentSelection: { model: "missing" } }),
          checkout: { mode: "worktree", ref: "HEAD", includeChanges: false },
        },
      }),
      /Setting unavailable.*message was not sent/,
    );
    assert.equal(sends.length, 0);
    const view = await browser.get({ ...first, homeId });
    assert.ok(view?.needsPreset);
    const retry = {
      ...first,
      requestId: "retry",
      expectedSession: view.session,
      homeId,
    };
    await assert.rejects(browser.send({ ...retry, preset: undefined }), {
      code: "invalid-input",
    });
    await browser.send(retry);
    await browser.send({ ...retry, requestId: "next" });
    assert.equal(creations, 1);
    assert.deepEqual(
      sends.map((send) => send.preset),
      [first.preset, undefined],
    );
    assert.equal((await browser.get(retry))?.needsPreset, undefined);
  });
}

test("one preset per binding, switching homes and reopening recover native history", async (t) => {
  const { browser, sends, root, boot, events } = await fixture(t);
  const sessions = new Set<string>();
  for (const homeId of ["main", "llm:provider", "agent:other"]) {
    const input = { ...first, homeId, cwd: root };
    const result = await browser.send(input);
    sessions.add(result.session);
    assert.equal(result.cwd, homeId === "llm:provider" ? null : root);
    const { browser: reopened } = await boot();
    const second = await reopened.send({
      ...input,
      expectedSession: result.session,
      requestId: "second",
      text: "Again",
      preset: "must be ignored",
    });
    assert.equal(second.session, result.session);
    assert.equal(second.turnIndex, 1);
    const view = await browser.get(input);
    assert.deepEqual(
      view?.turns.map((turn) => turn.assistantText),
      ["Reply to Hello", "Reply to Again"],
    );
    assert.equal(view?.error, null);
    assert.equal(view?.running, false);
    assert.equal(view?.messages, undefined);
    const native = await reopened.get({ ...input, includeMessages: true });
    if (homeId === "main") {
      assert.equal(
        native?.messages,
        undefined,
        "Codex uses the regular conversation stream",
      );
    } else {
      assert.deepEqual(
        native?.messages?.map((message) => [
          message.turnId,
          message.type,
          message.message?.content,
        ]),
        native?.turns.flatMap((turn) => [
          [turn.id, "user", turn.userText],
          [turn.id, "assistant", turn.assistantText],
        ]),
      );
    }
  }
  assert.equal(sessions.size, 3);
  assert.deepEqual(
    sends.map((item) => item.preset),
    [first.preset, undefined, first.preset, undefined, first.preset, undefined],
  );
  assert.match(JSON.stringify(events), /"ai\/changed"/);
  assert.doesNotMatch(JSON.stringify(events), /Help with files/);
  assert.equal((await browser.get(first))?.session, sends[0].session);
});

test("embedded provider history preserves reasoning and errors within the visible turns and omits instructions", async (t) => {
  const { browser, deps } = await fixture(t);
  const input = { ...first, homeId: "llm:provider" };
  await browser.send(input);
  deps.ai!.chat.read = async () => ({
    turns: Array.from({ length: 42 }, (_, i) => ({
      requestId: String(i),
      startedAt: i,
      user: "question " + i,
      instructions: "private instructions",
      model: "test-model",
      thinking: "thinking " + i,
      ...(i === 41
        ? { error: "request failed" }
        : { assistant: "answer " + i }),
    })),
  });
  const view = await browser.get({ ...input, includeMessages: true });
  assert.ok(view?.messages);
  assert.equal(view.hasEarlier, true);
  assert.equal(view.turnOffset, 2);
  assert.equal(view.messages.length, 120);
  assert.equal(view.messages[0].message?.content, "question 2");
  assert.equal(view.messages[1].turnId, view.turns[0].id);
  assert.equal(view.messages[1].message?.model, "test-model");
  assert.deepEqual(view.messages[1].message?.content, [
    { type: "reasoning", text: "thinking 2" },
  ]);
  assert.equal(view.messages.at(-1)?.type, "system_error");
  assert.equal(view.messages.at(-1)?.message?.content, "request failed");
  assert.doesNotMatch(JSON.stringify(view), /private instructions/);
});

test("two tabs cannot fork or double-submit an icon, detach preserves history and rejects stale operations", async (t) => {
  const { browser, boot, sends, threads } = await fixture(t);
  const other = (await boot()).browser;
  const [one, retry] = await Promise.all([
    browser.send(first),
    other.send(first),
  ]);
  assert.deepEqual(one, retry);
  assert.equal(sends.length, 1);
  await assert.rejects(other.send({ ...first, text: "changed" }), {
    code: "conflict",
  });
  await assert.rejects(other.send({ ...first, requestId: "concurrent" }), {
    code: "conflict",
  });
  assert.equal(await other.get({ key: "git" }), null);
  const old = { key: first.key, session: one.session };
  assert.deepEqual(await browser.unbind(old), { removed: true });
  assert.equal(await other.get(first), null);
  assert.equal(threads.has(one.session), true);
  const next = await other.send(first);
  assert.notEqual(next.session, one.session);
  await assert.rejects(browser.unbind(old), { code: "conflict" });
  await assert.rejects(
    browser.send({
      ...first,
      requestId: "other",
      expectedSession: one.session,
    }),
    { code: "conflict" },
  );
  assert.equal(sends.length, 2);
  assert.equal(sends[1].preset, first.preset);
});

test("lost receipts reconcile, and busy or missing threads cannot silently redirect a message", async (t) => {
  const { browser, threads, sends } = await fixture(t);
  const input = { ...first, text: "drop receipt" };
  await assert.rejects(browser.send(input), /lost connection/);
  const result = await browser.send(input);
  assert.equal(sends.length, 1);
  const session = result.session;
  threads.get(session)!.pendingInteraction = true;
  assert.equal((await browser.get(first))?.waiting, true);
  await assert.rejects(
    browser.send({ ...first, requestId: "next", expectedSession: session }),
    { code: "busy" },
  );
  threads.delete(session);
  const view = await browser.get(first);
  assert.equal(view?.session, session);
  assert.match(view?.error ?? "", /no longer exists/);
  assert.deepEqual(await browser.unbind({ key: first.key, session }), {
    removed: true,
  });
});

test("automatic callers are isolated from browser sessions and each other on all three backends", async (t) => {
  const { browser, ai, h, sends } = await fixture(t);
  const manual = await browser.send(first);
  const another = h.service<AiService>("ai", "other");
  for (const homeId of ["main", "extra", "agent:other", "llm:provider"]) {
    const input = { ...first, homeId };
    const result = await ai.complete(input);
    assert.notEqual(result.session, manual.session);
    assert.equal(result.text, "Reply to Hello");
    assert.equal((await ai.complete(input)).session, result.session);
    assert.equal(await another.get(input), null);
    assert.equal(
      (
        await ai.complete({
          ...input,
          requestId: "followup",
          expectedSession: result.session,
          text: "Another",
        })
      ).text,
      "Reply to Another",
    );
    assert.deepEqual(await ai.unbind({ ...input, session: result.session }), {
      removed: true,
    });
  }
  assert.equal(sends.length, 9);
  assert.equal((await browser.get(first))?.session, manual.session);
});

test("automatic calls reject partial agent failures and pending approvals but retain earlier replies", async (t) => {
  const { ai, deps, sends } = await fixture(t);
  const agent = deps.ai!.agent!;
  const read = agent.read;
  const input = { ...first, homeId: "agent:other" };
  const result = await ai.complete(input);
  const next = {
    ...input,
    expectedSession: result.session,
    requestId: "next",
    text: "Follow-up",
  };
  agent.read = async (...args) => {
    const history = await read(...args);
    return history.messages.length === 2
      ? history
      : { ...history, running: true, waiting: true };
  };
  await assert.rejects(ai.complete(next), { code: "busy" });
  // The second turn needs input, but a retry of the first has its own answer.
  assert.equal((await ai.complete(input)).text, "Reply to Hello");
  agent.read = async (...args) => {
    const history = await read(...args);
    return {
      ...history,
      messages: [
        ...history.messages,
        {
          type: "system_error",
          message: { role: "assistant", content: "Lost the agent" },
        },
      ],
    };
  };
  await assert.rejects(ai.complete(next), {
    code: "upstream",
    message: "Lost the agent",
  });
  assert.equal(sends.length, 2);
});

test("an automatic caller can stop waiting without duplicating work, even when a native read hangs", async (t) => {
  const { ai, deps, sends } = await fixture(t);
  const input = { ...first, homeId: "llm:provider" };
  const chat = deps.ai!.chat;
  const read = chat.read;
  const canceled = new AbortController();
  canceled.abort();
  await assert.rejects(ai.complete(input, { signal: canceled.signal }), {
    code: "canceled",
  });
  assert.equal(sends.length, 0);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  chat.read = async (...args) => {
    await pending;
    return read(...args);
  };
  await assert.rejects(ai.complete(input, { timeoutMs: 100 }), {
    code: "timeout",
  });
  assert.equal(sends.length, 1);
  release();
  const reply = await ai.complete(input);
  assert.equal(reply.text, "Reply to Hello");
  assert.equal(sends.length, 1);
});

test("unrelated catalogs can fail, long project keys work and browser transcripts are bounded", async (t) => {
  const { browser, deps, ai, threads } = await fixture(t);
  deps.llm.providers = async () => {
    throw new Error("broken provider");
  };
  assert.ok((await ai.homes()).some((home) => home.id === "main"));
  const key = "path/".repeat(150);
  const result = await browser.send({ ...first, key });
  assert.match(result.cwd!, /assistant-workspace$/);
  const thread = threads.get(result.session)!;
  for (let i = 2; i <= 45; i++)
    thread.turns.push({ ...thread.turns[0], id: String(i) });
  const latest = await browser.get({ key });
  assert.equal(latest?.hasEarlier, true);
  assert.equal(latest?.turns.length, 40);
  assert.equal(latest?.turns[0].id, "6");
  assert.equal(latest?.turns.at(-1)?.id, "45");
  thread.queuedMessages = true;
  thread.queue = {
    supported: true,
    items: [
      { id: "queued", text: "Next", images: [], clientUserMessageId: null },
    ],
  };
  const embedded = await browser.get({ key, includeMessages: true });
  assert.equal(embedded?.running, false);
  assert.deepEqual(embedded?.codexQueue, thread.queue);
  assert.equal((await browser.get({ key }))?.codexQueue, undefined);
  await assert.rejects(
    browser.send({
      ...first,
      key,
      requestId: "another",
      expectedSession: result.session,
    }),
    { code: "busy" },
  );
});

test("sourceContext persists on the binding, prepends blockquote change notes across switches, reconciles lost receipts, and rolls back on refusal", async (t) => {
  const { browser, boot, sends, threads, root } = await fixture(t);
  const codexA = {
    homeKind: "codex" as const,
    origin: "main",
    homeLabel: "Main",
    sessionId: "sess-1",
    cwd: root,
  };
  const codexB = {
    homeKind: "codex" as const,
    origin: "main",
    homeLabel: "Main",
    sessionId: "sess-2",
    cwd: "/other/project",
  };
  const agentC = {
    homeKind: "agent" as const,
    origin: "agent:other",
    homeLabel: "Other",
    sessionId: "other/s1",
  };
  const chatD = {
    homeKind: "chat" as const,
    origin: "llm:provider",
    homeLabel: "Chat",
    sessionId: "llm:provider/c1",
  };

  await assert.rejects(
    browser.send({
      ...first,
      sourceContext: { homeKind: "invalid", origin: "main", sessionId: null },
    }),
    { code: "invalid-input" },
  );

  // Turn 1: initial send records sourceContext without a change note.
  const turn1 = await browser.send({
    ...first,
    cwd: root,
    sourceContext: codexA,
  });
  assert.equal(sends[0].text, "Hello");
  const reopened = (await boot()).browser;
  assert.deepEqual((await reopened.get(first))?.sourceContext, codexA);

  // Turn 2: unchanged home + session sends plain user text.
  await reopened.send({
    ...first,
    requestId: "turn-2",
    expectedSession: turn1.session,
    text: "Still same session",
    sourceContext: { ...codexA, homeLabel: "Main Renamed" },
  });
  assert.equal(sends[1].text, "Still same session");

  // Turn 3: definite refusal (busy) rolls back sourceContext so retry still emits the note.
  threads.get(turn1.session)!.pendingInteraction = true;
  await assert.rejects(
    reopened.send({
      ...first,
      requestId: "turn-3-busy",
      expectedSession: turn1.session,
      text: "Switch attempt",
      sourceContext: codexB,
    }),
    { code: "busy" },
  );
  assert.deepEqual((await reopened.get(first))?.sourceContext, {
    ...codexA,
    homeLabel: "Main Renamed",
  });
  threads.get(turn1.session)!.pendingInteraction = false;

  // Turn 3 retry: session changed -> prepends "> Context changed: ...\n\n".
  await reopened.send({
    ...first,
    requestId: "turn-3",
    expectedSession: turn1.session,
    text: "Now inspect sess-2",
    cwd: "/other/project",
    sourceContext: codexB,
  });
  assert.equal(
    sends[2].text,
    '> Context changed: session switched from sess-1 to sess-2 (Codex home "Main" (main), project: /other/project).\n\nNow inspect sess-2',
  );
  assert.deepEqual((await reopened.get(first))?.sourceContext, codexB);

  // Turn 4: lost receipt on a home + session switch still reconciles on retry.
  const dropInput = {
    ...first,
    requestId: "turn-4",
    expectedSession: turn1.session,
    text: "drop receipt",
    sourceContext: agentC,
  };
  await assert.rejects(reopened.send(dropInput), /lost connection/);
  const recovered = await reopened.send(dropInput);
  assert.equal(recovered.session, turn1.session);
  assert.equal(sends.length, 4);
  assert.equal(
    sends[3].text,
    '> Context changed: switched from Codex home "Main" (main) (session: sess-2) to Agent home "Other" (agent:other) (session: other/s1).\n\ndrop receipt',
  );

  // Turn 5: image-only message after home switch sends the blockquote note cleanly.
  await reopened.send({
    ...first,
    requestId: "turn-5",
    expectedSession: turn1.session,
    text: "",
    composer: { attachments: ["data:image/png;base64,AA=="] },
    sourceContext: chatD,
  });
  assert.equal(
    sends[4].text,
    '> Context changed: switched from Agent home "Other" (agent:other) (session: other/s1) to Chat provider "Chat" (llm:provider) (session: llm:provider/c1).',
  );

  // syncContext updates recorded sourceContext (used after steering/queueing).
  assert.deepEqual(
    await reopened.syncContext({
      key: first.key,
      session: turn1.session,
      sourceContext: codexA,
    }),
    { updated: true },
  );
  assert.deepEqual((await reopened.get(first))?.sourceContext, codexA);
  await assert.rejects(
    reopened.syncContext({
      key: first.key,
      session: "wrong-session",
      sourceContext: codexB,
    }),
    { code: "conflict" },
  );
});
