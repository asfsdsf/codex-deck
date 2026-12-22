import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { LlmTurn } from "../../api/llm-types";
import {
  bridgeMessages,
  chatMessages,
  chatTurns,
  patchChanges,
  turnsFromMessages,
} from "../../api/plugins/core/bridge-messages";
import type {
  BridgeService,
  CoreBridgeDeps,
  CoreDeps,
} from "../../api/plugins/core/types";
import { PluginError } from "../../api/plugins/errors";
import { createTestHarness } from "../../api/plugins/testing";
import type { ConversationMessage } from "../../api/storage";
import { coreBuiltin } from "../../builtin-plugins/core/server";

const PATCH = [
  "*** Begin Patch",
  "*** Add File: src/new.ts",
  "+export const x = 1;",
  "*** Update File: src/old.ts",
  "@@",
  "-a",
  "+b",
  "*** Delete File: src/gone.ts",
  "*** End Patch",
].join("\n");

/** A Codex-shaped session: two turns, a tool call, reasoning and a notice. */
function codexMessages(): ConversationMessage[] {
  return [
    {
      type: "user",
      uuid: "u1",
      turnId: "turn-a",
      timestamp: "2026-12-01T10:00:00.000Z",
      message: {
        role: "user",
        content: [
          { type: "text", text: "Fix the bug" },
          { type: "image", image_url: "data:image/png;base64,AAAA" },
        ],
      },
    },
    {
      type: "reasoning",
      uuid: "r1",
      turnId: "turn-a",
      message: {
        role: "assistant",
        content: [{ type: "reasoning", text: "Look at old.ts" }],
      },
    },
    {
      type: "assistant",
      uuid: "t1",
      turnId: "turn-a",
      message: {
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id: "call-1",
            name: "apply_patch",
            input: { raw: PATCH },
          },
          {
            type: "tool_result",
            tool_use_id: "call-1",
            content: JSON.stringify({
              output: "Success.",
              metadata: { exit_code: 0 },
            }),
          },
        ],
      },
    },
    {
      type: "assistant",
      uuid: "t2",
      turnId: "turn-a",
      message: {
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id: "call-2",
            name: "exec_command",
            input: { cmd: "pnpm test\n--watch" },
          },
        ],
      },
    },
    {
      type: "assistant",
      uuid: "t2r",
      turnId: "turn-a",
      message: {
        role: "assistant",
        content: [
          {
            type: "tool_result",
            tool_use_id: "call-2",
            content: "1 failing",
            is_error: true,
          },
        ],
      },
    },
    {
      type: "assistant",
      uuid: "a1",
      turnId: "turn-a",
      timestamp: "2026-12-01T10:00:05.000Z",
      message: { role: "assistant", content: "Fixed." },
    },
    { type: "task_complete", uuid: "x1", turnId: "turn-a" },
    {
      type: "user",
      uuid: "u2",
      turnId: "turn-b",
      message: { role: "user", content: "Again" },
    },
    {
      type: "turn_aborted",
      uuid: "ab",
      turnId: "turn-b",
      message: { role: "assistant", content: "Interrupted" },
    },
  ];
}

test("bridge messages divide a session into the five kinds", () => {
  const messages = bridgeMessages(codexMessages());
  assert.deepEqual(
    messages.map((message) => [message.id, message.kind, message.turnId]),
    [
      ["u1", "user", "turn-a"],
      ["r1", "reasoning", "turn-a"],
      ["t1", "tool", "turn-a"],
      ["t2", "tool", "turn-a"],
      ["a1", "assistant", "turn-a"],
      ["u2", "user", "turn-b"],
      ["ab", "other", "turn-b"],
    ],
  );
  const [user, , patch, command, reply, , aborted] = messages;
  assert.equal(user.text, "Fix the bug");
  assert.equal(user.images, 1);
  assert.equal(user.at, Date.parse("2026-12-01T10:00:00.000Z"));
  assert.equal(patch.tool?.output, "Success.");
  assert.equal(patch.tool?.isError, false);
  assert.deepEqual(
    patch.tool?.changes.map((change) => [change.path, change.kind]),
    [
      ["src/new.ts", "add"],
      ["src/old.ts", "update"],
      ["src/gone.ts", "delete"],
    ],
  );
  // A result in a later message joins its call.
  assert.equal(command.text, "exec_command: pnpm test");
  assert.equal(command.tool?.output, "1 failing");
  assert.equal(command.tool?.isError, true);
  assert.equal(reply.text, "Fixed.");
  assert.equal(aborted.type, "turn_aborted");
});

test("sessions without turn ids start a turn at each user message", () => {
  const messages = bridgeMessages([
    { type: "user", message: { role: "user", content: "one" } },
    { type: "assistant", message: { role: "assistant", content: "1" } },
    { type: "user", message: { role: "user", content: "two" } },
    {
      type: "assistant",
      message: {
        role: "assistant",
        content: [
          { type: "text", text: "Let me look." },
          { type: "thinking", thinking: "hmm" },
          { type: "text", text: "2" },
        ],
      },
    },
  ]);
  assert.deepEqual(
    messages.map((message) => [
      message.id,
      message.kind,
      message.turnId,
      message.text,
    ]),
    [
      ["i:0", "user", "turn-1", "one"],
      ["i:1", "assistant", "turn-1", "1"],
      ["i:2", "user", "turn-2", "two"],
      ["i:3", "assistant", "turn-2", "Let me look."],
      ["i:3#1", "reasoning", "turn-2", "hmm"],
      ["i:3#2", "assistant", "turn-2", "2"],
    ],
  );
  const turns = turnsFromMessages(messages, true);
  assert.deepEqual(
    turns.map((turn) => [
      turn.id,
      turn.status,
      turn.userText,
      turn.assistantText,
    ]),
    [
      ["turn-1", "completed", "one", "1"],
      ["turn-2", "inProgress", "two", "Let me look.\n\n2"],
    ],
  );
});

test("turns from messages read interruptions and errors", () => {
  const turns = turnsFromMessages(bridgeMessages(codexMessages()), false);
  assert.deepEqual(
    turns.map((turn) => [turn.id, turn.status]),
    [
      ["turn-a", "completed"],
      ["turn-b", "interrupted"],
    ],
  );
  const failed = turnsFromMessages(
    bridgeMessages([
      { type: "user", message: { role: "user", content: "go" } },
      {
        type: "system_error",
        summary: "Error",
        message: { role: "assistant", content: "agent crashed" },
      },
    ]),
    false,
  );
  assert.equal(failed[0].status, "failed");
  assert.equal(failed[0].error?.message, "Error: agent crashed");
});

test("patch changes follow moves", () => {
  const changes = patchChanges(
    "*** Begin Patch\n*** Update File: a.ts\n*** Move to: b.ts\n@@\n-x\n+y\n*** End Patch",
  );
  assert.equal(changes.length, 1);
  assert.equal(changes[0].path, "b.ts");
  assert.match(changes[0].diff ?? "", /\*\*\* Move to: b\.ts/);
});

const CHAT: LlmTurn[] = [
  {
    requestId: "r1",
    startedAt: 1000,
    user: "Hi",
    thinking: "greet",
    assistant: "Hello",
  },
  { requestId: "r2", startedAt: 2000, user: "Fail", error: "HTTP 500." },
  { requestId: "r3", startedAt: 3000, user: "Wait" },
];

test("chat turns and messages", () => {
  assert.deepEqual(
    chatTurns(CHAT).map((turn) => [turn.id, turn.status, turn.startedAt]),
    [
      ["turn-1", "completed", 1000],
      ["turn-2", "failed", 2000],
      ["turn-3", "inProgress", 3000],
    ],
  );
  assert.deepEqual(
    chatMessages(CHAT).map((message) => [message.id, message.kind]),
    [
      ["turn-1:user", "user"],
      ["turn-1:reasoning", "reasoning"],
      ["turn-1:assistant", "assistant"],
      ["turn-2:user", "user"],
      ["turn-2:error", "other"],
      ["turn-3:user", "user"],
    ],
  );
});

/* ------------------------------------------------------------------ */
/* The service                                                        */
/* ------------------------------------------------------------------ */

const AGENT_KEY = `${encodeURIComponent("claude")}/${encodeURIComponent("s/1")}`;
const AGENT_MESSAGES: ConversationMessage[] = [
  { type: "user", message: { role: "user", content: "list files" } },
  {
    type: "assistant",
    message: { role: "assistant", content: "Here they are." },
  },
  { type: "user", message: { role: "user", content: "more" } },
];

function deps(
  published: Array<{ name: string; payload: unknown; options: unknown }>,
  chatListeners: Array<
    Parameters<NonNullable<CoreBridgeDeps["chat"]>["onTurnEnded"]>[0]
  >,
  enabled: (pluginId: string, kind: string) => boolean = () => true,
): CoreDeps {
  return {
    readSession: async (threadId) => ({
      threadId,
      cwd: "/work",
      interactive: true,
      activeTurnId: null,
      pendingInteraction: false,
      queuedMessages: false,
      turns: [
        {
          id: "turn-a",
          status: "completed",
          error: null,
          userText: "Fix the bug",
          assistantText: "Fixed.",
          completedAt: 5,
        },
      ],
    }),
    listSessions: async () => [
      {
        threadId: "thread-1",
        title: "Fix",
        cwd: "/work",
        createdAt: 1,
        updatedAt: 2,
      },
    ],
    sendMessage: async () => ({ turnId: null }),
    compactThread: async () => ({ turnId: null }),
    isRunner: () => true,
    isToggleOn: async () => false,
    veto: async () => null,
    publish: (name, payload, options) =>
      published.push({ name, payload, options }),
    homes: () => [],
    codexClientForHome: () => {
      throw new Error("Not used by these tests.");
    },
    llm: {
      providers: async () => [],
      complete: async () => ({ status: 200 }),
    },
    codexFacade: () => ({}),
    bridge: {
      codexMessages: async () => codexMessages(),
      origins: async () => [
        { id: "llm:p1", kind: "chat", label: "Provider" },
        { id: "agent:claude", kind: "agent", label: "Claude" },
      ],
      agent: {
        sessions: async (agentId) => [
          {
            session: AGENT_KEY,
            home: `agent:${agentId}`,
            kind: "agent",
            title: "list files",
            cwd: "/proj",
            updatedAt: 9,
          },
        ],
        messages: async (key) =>
          key === AGENT_KEY ? AGENT_MESSAGES : undefined,
        state: async (key) =>
          key === AGENT_KEY ? { cwd: "/proj", running: true } : undefined,
      },
      chat: {
        conversations: async () => [{ id: "c1", title: "Hi", updatedAt: 3000 }],
        read: async (providerId, conversationId) => {
          if (providerId !== "p1" || conversationId !== "c1")
            throw new PluginError("not-found", "Conversation not found");
          return { turns: CHAT };
        },
        onTurnEnded: (listener) => {
          chatListeners.push(listener);
          return () => {};
        },
      },
      enabledFor: enabled,
    },
  };
}

async function world(
  t: test.TestContext,
  enabled?: (pluginId: string, kind: string) => boolean,
) {
  const home = await mkdtemp(join(tmpdir(), "plugins-core-bridge-"));
  const published: Array<{ name: string; payload: unknown; options: unknown }> =
    [];
  const chatListeners: Parameters<
    NonNullable<CoreBridgeDeps["chat"]>["onTurnEnded"]
  >[0][] = [];
  const builtin = coreBuiltin(deps(published, chatListeners, enabled));
  const harness = await createTestHarness(builtin.definition!, {
    id: builtin.manifest.id,
    builtin: true,
    home: { path: home },
  });
  t.after(async () => {
    await harness.flush();
    await harness.dispose();
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  });
  return {
    harness,
    published,
    chatListeners,
    bridge: harness.service<BridgeService>("bridge", "outline"),
  };
}

test("bridge reads Codex, agent and chat sessions alike", async (t) => {
  const { bridge, harness } = await world(t);
  assert.deepEqual(
    (await bridge.homes()).map((home) => [home.id, home.kind]),
    [
      [harness.home.id, "codex"],
      ["llm:p1", "chat"],
      ["agent:claude", "agent"],
    ],
  );
  assert.deepEqual(
    (await bridge.list()).map((session) => session.session),
    ["thread-1"],
  );
  assert.deepEqual(
    (await bridge.list({ home: "llm:p1" })).map((session) => session.session),
    ["llm:p1/c1"],
  );
  assert.deepEqual(
    (await bridge.list({ home: "agent:claude" })).map((s) => s.session),
    [AGENT_KEY],
  );

  const codexTurns = await bridge.turns("thread-1");
  assert.equal(codexTurns[0].assistantText, "Fixed.");
  const page = await bridge.messages({ session: "thread-1", limit: 3 });
  assert.deepEqual(
    page.messages.map((message) => message.id),
    ["u1", "r1", "t1"],
  );
  assert.equal(page.next, "t1");
  const rest = await bridge.messages("thread-1", { afterId: page.next! });
  assert.deepEqual(
    rest.messages.map((message) => message.id),
    ["t2", "a1", "u2", "ab"],
  );
  assert.equal(rest.next, null);
  const tools = await bridge.messages({
    session: "thread-1",
    kinds: ["tool"],
    turnId: "turn-a",
  });
  assert.deepEqual(
    tools.messages.map((message) => message.id),
    ["t1", "t2"],
  );

  const agentState = await bridge.state(AGENT_KEY);
  assert.equal(agentState.running, true);
  assert.equal(agentState.activeTurnId, "turn-2");
  assert.equal(agentState.home, "agent:claude");
  const agentTurns = await bridge.turns({ session: AGENT_KEY });
  assert.deepEqual(
    await bridge.turns(AGENT_KEY, { limit: 1, latest: true }),
    agentTurns.slice(-1),
  );
  assert.deepEqual(
    agentTurns.map((turn) => [turn.id, turn.status]),
    [
      ["turn-1", "completed"],
      ["turn-2", "inProgress"],
    ],
  );
  assert.deepEqual(
    (await bridge.turns(AGENT_KEY, { afterTurnId: "turn-1" })).map(
      (turn) => turn.id,
    ),
    ["turn-2"],
  );
  await assert.rejects(
    bridge.messages(`${encodeURIComponent("claude")}/other`),
    (error: unknown) =>
      error instanceof PluginError && error.code === "not-found",
  );

  const chatState = await bridge.state("llm:p1/c1");
  assert.equal(chatState.running, true);
  assert.equal(chatState.activeTurnId, "turn-3");
  assert.equal(chatState.cwd, null);
  assert.equal(
    (await bridge.messages({ session: "llm:p1/c1", kinds: ["assistant"] }))
      .messages[0].text,
    "Hello",
  );
  // Browsers call with one object, the same way.
  const viaBrowser = (await harness.callExposed("bridge", "turns", {
    session: "llm:p1/c1",
    limit: 1,
  })) as Array<{ id: string }>;
  assert.deepEqual(
    viaBrowser.map((turn) => turn.id),
    ["turn-1"],
  );
  assert.deepEqual(
    await harness.callExposed("bridge", "turns", {
      session: "llm:p1/c1",
      limit: 1,
      latest: true,
    }),
    (await bridge.turns("llm:p1/c1")).slice(-1),
  );
});

test("bridge refuses kinds of home a plugin is not enabled for", async (t) => {
  const { bridge } = await world(t, (_pluginId, kind) => kind === "codex");
  assert.deepEqual(
    (await bridge.homes()).map((home) => home.kind),
    ["codex"],
  );
  await assert.rejects(
    bridge.messages(AGENT_KEY),
    (error: unknown) =>
      error instanceof PluginError && error.code === "not-permitted",
  );
  await assert.rejects(
    bridge.list({ home: "llm:p1" }),
    (error: unknown) =>
      error instanceof PluginError && error.code === "not-permitted",
  );
  assert.equal((await bridge.turns("thread-1")).length, 1);
});

test("bridge relays every kind of turn end", async (t) => {
  const { harness, published, chatListeners } = await world(t);
  harness.publish("turn/completed", {
    threadId: "thread-1",
    turnId: "turn-a",
    at: 77,
  });
  harness.publish("codex-deck.agents/turn-ended", {
    key: AGENT_KEY,
    agentId: "claude",
    status: "interrupted",
    at: 88,
  });
  for (const listener of chatListeners)
    listener({
      providerId: "p1",
      conversationId: "c1",
      turn: 2,
      status: "failed",
      at: 99,
    });
  await harness.flush();
  const ends = published.filter((event) => event.name === "bridge/turn-ended");
  assert.deepEqual(
    ends.map((event) => event.payload),
    [
      {
        session: "llm:p1/c1",
        home: "llm:p1",
        kind: "chat",
        turnId: "turn-3",
        status: "failed",
        at: 99,
      },
      {
        session: "thread-1",
        home: harness.home.id,
        kind: "codex",
        turnId: "turn-a",
        status: "completed",
        at: 77,
      },
      {
        session: AGENT_KEY,
        home: "agent:claude",
        kind: "agent",
        turnId: "turn-2",
        status: "interrupted",
        at: 88,
      },
    ],
  );
  assert.deepEqual(ends[1].options, { threadId: "thread-1", client: true });
});
