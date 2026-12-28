import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CodexAppServerRpcError } from "../../api/codex-app-server";
import { CORE_PLUGIN_ID, hostDeps } from "../../api/plugins/core";
import { coreCodexClient } from "../../api/plugins/core/app-server";
import type {
  ChatService,
  CodexFacadeService,
  CodexSessionsService,
  CoreCodexEvent,
  CoreCodexHome,
  CoreDeps,
  CoreSessionSnapshot,
} from "../../api/plugins/core/types";
import { PluginError } from "../../api/plugins/errors";
import { createTestHarness, type TestHarness } from "../../api/plugins/testing";
import type { PluginEventMap } from "../../api/plugins/types";
import { coreBuiltin } from "../../builtin-plugins/core/server";

type TurnEnded = PluginEventMap["codexSession/turn-ended"];
const OWNER = "owner.plugin";
const OTHER = "other.plugin";

interface World {
  root: string;
  homes: CoreCodexHome[];
  threads: Map<string, CoreSessionSnapshot>;
  created: string[];
  createdInputs: Array<{
    homeId: string;
    clientReadOnly: boolean;
    readOnly?: boolean;
    approvalPolicy?: string;
    sandbox?: string;
    model?: string | null;
    effort?: string | null;
  }>;
  sent: Array<{
    threadId: string;
    text: string;
    outputSchema: unknown;
    readOnly?: boolean;
    approvalPolicy?: string;
    sandbox?: string;
    model?: string | null;
    effort?: string | null;
  }>;
  interrupted: Array<{ threadId: string; turnId: string | undefined }>;
  listeners: Set<(event: CoreCodexEvent) => void>;
  closed: number;
  sendMode: "accept" | "lost-after" | "lost-before";
  published: Array<{ name: string; payload: unknown; to: string | null }>;
  completions: unknown[];
  /** Mark a turn ended in history and emit the app-server event. */
  finish(threadId: string, turnId: string, text: string, emit?: boolean): void;
  boot(): Promise<Booted>;
}

interface Booted {
  h: TestHarness;
  received: Record<string, TurnEnded[]>;
  codex(caller?: string): CodexSessionsService;
  /** Wait until the background catch-up of missed turn ends finished. */
  caughtUp(): Promise<void>;
}

async function waitFor(check: () => boolean, label: string, ms = 3000) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function rejectsWith(promise: Promise<unknown>, code: string) {
  await assert.rejects(promise, (error: unknown) => {
    assert.equal((error as { code?: string }).code, code);
    return true;
  });
}

async function world(t: test.TestContext): Promise<World> {
  const root = await mkdtemp(join(tmpdir(), "plugins-core-codex-"));
  const harnesses: TestHarness[] = [];
  t.after(async () => {
    for (const harness of harnesses.reverse()) {
      await harness.flush();
      await harness.dispose();
    }
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const w: World = {
    root,
    homes: ["main", "diagnostic"].map((id) => ({
      id,
      label: id,
      path: join(root, id),
      available: true,
      unavailableReason: null,
    })),
    threads: new Map(),
    created: [],
    createdInputs: [],
    sent: [],
    interrupted: [],
    listeners: new Set(),
    closed: 0,
    sendMode: "accept",
    published: [],
    completions: [],
    finish(threadId, turnId, text, emit = true) {
      const thread = w.threads.get(threadId)!;
      const turn = thread.turns.find((value) => value.id === turnId)!;
      turn.status = "completed";
      turn.assistantText = text;
      turn.completedAt = Date.now();
      thread.activeTurnId = null;
      if (emit)
        for (const listener of [...w.listeners])
          listener({
            type: "thread_status",
            threadId,
            turnId,
            terminalStatus: "completed",
            error: null,
          });
    },
    async boot() {
      const ref: {
        current?: TestHarness;
        queued: Array<() => void>;
      } = { queued: [] };
      const platform = hostDeps(() => ref.current?.host);
      const deps: CoreDeps = {
        readSession: async () => {
          throw new Error("Not used by these tests.");
        },
        listSessions: async () => [],
        sendMessage: async () => {
          throw new Error("Not used by these tests.");
        },
        compactThread: async () => {
          throw new Error("Not used by these tests.");
        },
        isRunner: platform.isRunner,
        isToggleOn: platform.isToggleOn,
        veto: platform.veto,
        // Catch-up may publish while the harness is still starting.
        publish: (name, payload, options) => {
          w.published.push({ name, payload, to: options.to ?? null });
          const forward = () =>
            ref.current!.host.bus.publish(name, payload, {
              to: options.to ?? null,
              threadId: options.threadId ?? null,
            });
          if (ref.current) forward();
          else ref.queued.push(forward);
        },
        homes: () => w.homes,
        codexClientForHome: (home, clientOptions) => {
          const clientReadOnly = clientOptions?.readOnly !== false;
          return {
            createThread: async (input) => {
              assert.equal(input.readOnly, clientReadOnly);
              const threadId = `codex-${w.created.length + 1}`;
              w.created.push(home.id);
              w.createdInputs.push({
                homeId: home.id,
                clientReadOnly,
                readOnly: input.readOnly,
                approvalPolicy: input.approvalPolicy,
                sandbox: input.sandbox,
                model: input.model,
                effort: input.effort,
              });
              w.threads.set(threadId, {
                threadId,
                cwd: input.cwd,
                codexHome: home.path,
                interactive: true,
                activeTurnId: null,
                pendingInteraction: false,
                queuedMessages: false,
                turns: [],
              });
              return threadId;
            },
            readPluginSession: async (threadId) => {
              const thread = w.threads.get(threadId);
              if (!thread)
                throw new PluginError("not-found", `No thread ${threadId}.`);
              return structuredClone(thread);
            },
            sendMessage: async (input) => {
              input.beforeSubmit?.();
              assert.equal(input.readOnly, clientReadOnly);
              if (w.sendMode === "lost-before")
                throw new Error("connection reset");
              const thread = w.threads.get(input.threadId)!;
              const turnId = `${input.threadId}-turn-${thread.turns.length + 1}`;
              w.sent.push({
                threadId: input.threadId,
                text: input.text!,
                outputSchema: input.outputSchema,
                readOnly: input.readOnly,
                approvalPolicy: input.approvalPolicy,
                sandbox: input.sandbox,
                model: input.model,
                effort: input.effort,
              });
              thread.turns.push({
                id: turnId,
                status: "inProgress",
                error: null,
                userText: input.text!.trim(),
                assistantText: "",
                completedAt: null,
              });
              thread.activeTurnId = turnId;
              if (w.sendMode === "lost-after")
                throw new Error("connection reset");
              return { turnId };
            },
            interruptThread: async (threadId, turnId) => {
              w.interrupted.push({ threadId, turnId });
            },
            subscribeAppServerEvents: (listener) => {
              w.listeners.add(listener);
              return () => {
                w.listeners.delete(listener);
              };
            },
            close: async () => {
              w.closed += 1;
            },
          };
        },
        llm: {
          providers: async () => [
            { id: "llm:a", label: "A", model: "m-1", reasoningEffort: "low" },
          ],
          complete: async (params) => {
            w.completions.push(params);
            return params.providerId === "llm:missing"
              ? { status: 404 }
              : { status: 200, content: '{"ok":true}' };
          },
        },
        codexFacade: () => ({
          getDaybreak: async (threadId: string) => ({ threadId }) as never,
          sendMessage: async () => ({ turnId: "sent" }),
          compactThread: async () => {},
          interruptThread: async () => {},
        }),
      };
      const received: Record<string, TurnEnded[]> = {
        [OWNER]: [],
        [OTHER]: [],
      };
      const recorder = (id: string) => ({
        id,
        definition: {
          inject: ["codexSessions"],
          apply(ctx: import("../../api/plugins/types").PluginContext) {
            ctx.on("codexSession/turn-ended", (payload) => {
              received[id].push(payload);
            });
          },
        },
      });
      const builtin = coreBuiltin(deps);
      const h = await createTestHarness(builtin.definition!, {
        id: builtin.manifest.id,
        builtin: true,
        home: { path: join(root, "deck") },
        plugins: [recorder(OWNER), recorder(OTHER)],
      });
      ref.current = h;
      for (const forward of ref.queued.splice(0)) forward();
      harnesses.push(h);
      return {
        h,
        received,
        codex: (caller = OWNER) =>
          h.service<CodexSessionsService>("codexSessions", caller),
        caughtUp: () =>
          waitFor(
            () =>
              h
                .logs(CORE_PLUGIN_ID)
                .some((entry) => /catch-up finished/.test(entry.message)),
            "catch-up",
          ),
      };
    },
  };
  return w;
}

test("the core built-in is required and provides every core service", async (t) => {
  const w = await world(t);
  const { h } = await w.boot();
  const builtin = coreBuiltin({} as CoreDeps);
  assert.equal(builtin.manifest.id, "codex-deck.core");
  assert.equal(builtin.manifest.name, "Core");
  assert.equal(builtin.canDisable, false);
  assert.equal(builtin.defaultEnabled, true);
  assert.equal(builtin.hasClient, false);
  assert.equal(await h.state(CORE_PLUGIN_ID), "active");
  assert.deepEqual(
    h.host.services
      .list()
      .filter((service) => service.pluginId === CORE_PLUGIN_ID)
      .map(({ name, expose }) => [name, expose]),
    [
      ["ai", ["destination", "get", "homes", "send", "syncContext", "unbind"]],
      ["bridge", ["homes", "list", "messages", "state", "turns"]],
      ["chat", ["providers"]],
      ["codex", []],
      ["codexSessions", ["homes"]],
      ["sessionApi", []],
      ["sessions", ["items", "lastTurnEnd", "state", "tree", "turns"]],
      ["systemPrompt", ["base"]],
    ],
  );
});

test("ensure keeps one thread per owner, home and key, across restarts", async (t) => {
  const w = await world(t);
  const first = await w.boot();
  const input = { key: "judge", homeId: "diagnostic", cwd: w.root };
  const [a, b] = await Promise.all([
    first.codex().ensure(input),
    first.codex().ensure(input),
  ]);
  assert.deepEqual(a, b);
  assert.deepEqual(w.created, ["diagnostic"]);
  assert.notEqual(
    (await first.codex().ensure({ ...input, key: "other" })).threadId,
    a.threadId,
  );
  assert.notEqual(
    (await first.codex().ensure({ ...input, homeId: "main" })).threadId,
    a.threadId,
  );
  assert.notEqual(
    (await first.codex(OTHER).ensure(input)).threadId,
    a.threadId,
  );
  await rejectsWith(
    first.codex().ensure({ ...input, cwd: "relative" }),
    "invalid-input",
  );
  await rejectsWith(
    first.codex().ensure({ ...input, homeId: "nowhere" }),
    "not-found",
  );
  w.homes[1].available = false;
  await rejectsWith(first.codex().ensure(input), "service-unavailable");
  w.homes[1].available = true;
  await first.h.flush();
  await first.h.dispose();
  assert.ok(w.closed > 0, "home clients close with the plugin");

  const second = await w.boot();
  assert.deepEqual(await second.codex().ensure(input), a);
  assert.equal(w.created.length, 4);
});

test("ensure replaces an unused thread Codex lost, but never one with requests", async (t) => {
  const w = await world(t);
  const { codex } = await w.boot();
  const input = { key: "judge", homeId: "main", cwd: w.root };
  const ref = await codex().ensure(input);
  w.threads.delete(ref.threadId);
  const repaired = await codex().ensure(input);
  assert.equal(repaired.sessionId, ref.sessionId);
  assert.notEqual(repaired.threadId, ref.threadId);
  await codex().submit({
    sessionId: repaired.sessionId,
    requestId: "r1",
    text: "diagnose",
  });
  w.threads.delete(repaired.threadId);
  assert.deepEqual(await codex().ensure(input), repaired);
  await rejectsWith(
    codex().get({ sessionId: repaired.sessionId }),
    "not-found",
  );
  assert.equal(w.created.length, 2);
});

test("plugins only reach the Codex sessions they own", async (t) => {
  const w = await world(t);
  const { h, codex } = await w.boot();
  const ref = await codex().ensure({
    key: "judge",
    homeId: "main",
    cwd: w.root,
  });
  const other = codex(OTHER);
  const target = { sessionId: ref.sessionId, requestId: "r1" };
  await rejectsWith(other.get(target), "not-found");
  await rejectsWith(other.submit({ ...target, text: "hi" }), "not-found");
  await rejectsWith(other.interrupt(target), "not-found");
  await rejectsWith(other.abandon(target), "not-found");
  assert.deepEqual(await other.remove({ sessionId: ref.sessionId }), {
    removed: false,
  });
  assert.deepEqual(await other.list(), []);
  assert.deepEqual(await codex().list(), [ref]);
  // Browsers may list homes, nothing else.
  assert.deepEqual(
    ((await h.callExposed("codexSessions", "homes")) as CoreCodexHome[]).map(
      (home) => home.id,
    ),
    ["main", "diagnostic"],
  );
  await rejectsWith(
    h.callExposed("codexSessions", "ensure", {
      key: "x",
      homeId: "main",
      cwd: w.root,
    }),
    "not-permitted",
  );
  assert.deepEqual(w.sent, []);
  assert.deepEqual(await codex().remove({ sessionId: ref.sessionId }), {
    removed: true,
  });
  assert.deepEqual(await codex().list(), []);
});

test("submit, get and interrupt a plugin-owned turn", async (t) => {
  const w = await world(t);
  const { codex } = await w.boot();
  const ref = await codex().ensure({
    key: "judge",
    homeId: "main",
    cwd: w.root,
  });
  const request = {
    sessionId: ref.sessionId,
    requestId: "r1",
    text: "Diagnose the failure",
    outputSchema: { type: "object" },
  };
  const submitted = await codex().submit(request);
  assert.equal(submitted.phase, "accepted");
  assert.equal(submitted.previousTurnId, null);
  assert.deepEqual(w.sent[0].outputSchema, { type: "object" });
  assert.deepEqual(await codex().submit(request), submitted);
  await rejectsWith(codex().submit({ ...request, text: "other" }), "conflict");
  await rejectsWith(codex().submit({ ...request, requestId: "r2" }), "busy");
  await rejectsWith(
    codex().submit({ ...request, requestId: "r3", outputSchema: [] as never }),
    "invalid-input",
  );
  const view = await codex().get({ sessionId: ref.sessionId, requestId: "r1" });
  assert.equal(view.submission?.turnId, view.session.activeTurnId);
  assert.equal("path" in view.session, false);
  assert.deepEqual(
    await codex().interrupt({ sessionId: ref.sessionId, requestId: "r1" }),
    { interrupted: true },
  );
  assert.deepEqual(w.interrupted, [
    { threadId: ref.threadId, turnId: submitted.turnId! },
  ]);
  assert.equal(w.sent.length, 1);
});

test("an ambiguous submission blocks new ones and reconciles by text after a restart", async (t) => {
  const w = await world(t);
  const first = await w.boot();
  const ref = await first.codex().ensure({
    key: "judge",
    homeId: "main",
    cwd: w.root,
  });
  const request = { sessionId: ref.sessionId, requestId: "r1", text: "judge" };
  w.sendMode = "lost-after";
  assert.equal((await first.codex().submit(request)).phase, "ambiguous");
  w.sendMode = "accept";
  w.threads.get(ref.threadId)!.activeTurnId = null;
  w.threads.get(ref.threadId)!.turns = [];
  await rejectsWith(
    first.codex().submit({ ...request, requestId: "r2" }),
    "conflict",
  );
  await first.h.flush();
  await first.h.dispose();

  // The message did land after all.
  w.threads.get(ref.threadId)!.turns.push({
    id: "landed",
    status: "completed",
    error: null,
    userText: "judge",
    assistantText: "{}",
    completedAt: 1,
  });
  const second = await w.boot();
  const settled = await second.codex().submit(request);
  assert.equal(settled.phase, "accepted");
  assert.equal(settled.turnId, "landed");
  assert.equal(w.sent.length, 1);
});

test("abandon frees an ambiguous request only while the thread has not moved on", async (t) => {
  const w = await world(t);
  const { codex } = await w.boot();
  const ref = await codex().ensure({
    key: "judge",
    homeId: "main",
    cwd: w.root,
  });
  w.sendMode = "lost-before";
  const target = { sessionId: ref.sessionId, requestId: "r1" };
  assert.equal(
    (await codex().submit({ ...target, text: "judge" })).phase,
    "ambiguous",
  );
  // Someone else's turn followed: the request may have been part of it.
  w.threads.get(ref.threadId)!.turns.push({
    id: "foreign",
    status: "completed",
    error: null,
    userText: "unrelated",
    completedAt: 1,
  });
  await rejectsWith(codex().abandon(target), "conflict");
  w.threads.get(ref.threadId)!.turns = [];
  assert.equal((await codex().abandon(target)).phase, "abandoned");
  w.sendMode = "accept";
  assert.equal(
    (await codex().submit({ ...target, requestId: "r2", text: "judge" })).phase,
    "accepted",
  );
});

test("turn ends reach only the owning plugin, once", async (t) => {
  const w = await world(t);
  const { h, codex, received } = await w.boot();
  const ref = await codex().ensure({
    key: "judge",
    homeId: "main",
    cwd: w.root,
  });
  const { turnId } = await codex().submit({
    sessionId: ref.sessionId,
    requestId: "r1",
    text: "judge",
  });
  w.finish(ref.threadId, turnId!, '{"decision":"retry"}');
  await waitFor(() => received[OWNER].length === 1, "owner event");
  // A duplicate notification is not published again.
  for (const listener of [...w.listeners])
    listener({
      type: "thread_status",
      threadId: ref.threadId,
      turnId,
      terminalStatus: "completed",
    });
  // Events for threads nobody owns are ignored.
  for (const listener of [...w.listeners])
    listener({
      type: "thread_status",
      threadId: "user-thread",
      turnId: "t",
      terminalStatus: "failed",
    });
  await h.flush();
  await new Promise((resolve) => setTimeout(resolve, 30));
  await h.flush();
  assert.deepEqual(received[OWNER], [
    {
      sessionId: ref.sessionId,
      key: "judge",
      threadId: ref.threadId,
      turnId,
      requestId: "r1",
      status: "completed",
      error: null,
      finalText: '{"decision":"retry"}',
    },
  ]);
  assert.deepEqual(received[OTHER], []);
  assert.deepEqual(
    w.published.map(({ name, to }) => [name, to]),
    [["codexSession/turn-ended", OWNER]],
  );
});

test("a turn end missed while stopped is published once after a restart", async (t) => {
  const w = await world(t);
  const first = await w.boot();
  const ref = await first.codex().ensure({
    key: "judge",
    homeId: "main",
    cwd: w.root,
  });
  const { turnId } = await first.codex().submit({
    sessionId: ref.sessionId,
    requestId: "r1",
    text: "judge",
  });
  await first.h.flush();
  await first.h.dispose();
  assert.equal(w.listeners.size, 0);
  w.finish(ref.threadId, turnId!, "done", false);

  const second = await w.boot();
  await waitFor(() => second.received[OWNER].length === 1, "missed end");
  assert.equal(second.received[OWNER][0].finalText, "done");
  assert.equal(second.received[OWNER][0].requestId, "r1");
  await second.caughtUp();
  await second.h.flush();
  await second.h.dispose();

  const third = await w.boot();
  await third.caughtUp();
  await third.h.flush();
  assert.deepEqual(third.received[OWNER], []);
  assert.equal(w.published.length, 1);
});

test("chat sends blank instructions as no instructions and returns status and content", async (t) => {
  const w = await world(t);
  const { h } = await w.boot();
  const chat = h.service<ChatService>("chat", OWNER);
  assert.deepEqual(await chat.providers(), [
    { id: "llm:a", label: "A", model: "m-1", reasoningEffort: "low" },
  ]);
  assert.deepEqual(await h.callExposed("chat", "providers"), [
    { id: "llm:a", label: "A", model: "m-1", reasoningEffort: "low" },
  ]);
  const schema = { type: "object" };
  assert.deepEqual(
    await chat.complete({ providerId: "llm:a", prompt: "Judge", schema }),
    { status: 200, content: '{"ok":true}' },
  );
  await chat.complete({
    providerId: "llm:a",
    instructions: "   ",
    prompt: "Judge",
    schema,
  });
  await chat.complete({
    providerId: "llm:a",
    instructions: "Be brief.",
    prompt: "Judge",
    schema,
  });
  assert.deepEqual(
    w.completions.map(
      (params) => (params as { instructions: string }).instructions,
    ),
    ["", "", "Be brief."],
  );
  assert.deepEqual(
    await chat.complete({ providerId: "llm:missing", prompt: "x", schema }),
    { status: 404 },
  );
  await rejectsWith(
    chat.complete({ providerId: "llm:a", prompt: " ", schema }),
    "invalid-input",
  );
  await rejectsWith(
    h.callExposed("chat", "complete", { providerId: "llm:a" }),
    "not-permitted",
  );
});

test("the codex facade hides the methods that drive turns", async (t) => {
  const w = await world(t);
  const { h } = await w.boot();
  const codex = h.service<CodexFacadeService>("codex", OWNER);
  assert.deepEqual(await codex.getDaybreak!("thread", null), {
    threadId: "thread",
  });
  const raw = codex as Record<string, unknown>;
  for (const name of [
    "sendMessage",
    "compactThread",
    "compactThenQueueMessage",
    "interruptThread",
  ])
    assert.equal(raw[name], undefined, name);
  assert.equal("sendMessage" in codex, false);
});

test("the app-server adapter reports missing threads as not-found", async () => {
  const client = coreCodexClient({
    createThread: async () => "t",
    readPluginSession: async (threadId: string) => {
      throw new CodexAppServerRpcError(
        -32600,
        `no rollout found for thread id ${threadId}`,
      );
    },
    sendMessage: async () => ({ turnId: null }),
    interruptThread: async () => {},
    subscribeAppServerEvents: () => () => {},
    close: async () => {},
  } as never);
  await rejectsWith(client.readPluginSession("lost"), "not-found");
});

test("ensure and submit honor explicit workspace-write / danger-full-access permissions and model/effort overrides", async (t) => {
  const w = await world(t);
  const { codex, received } = await w.boot();

  await rejectsWith(
    codex().ensure({
      key: "bad-perm",
      homeId: "main",
      cwd: w.root,
      permission: "superuser" as never,
    }),
    "invalid-input",
  );

  const writable = await codex().ensure({
    key: "task-write",
    homeId: "diagnostic",
    cwd: w.root,
    permission: "workspace-write",
    model: "gpt-5.4",
    effort: "high",
  });
  assert.equal(writable.permission, "workspace-write");
  assert.deepEqual(w.createdInputs.at(-1), {
    homeId: "diagnostic",
    clientReadOnly: false,
    readOnly: false,
    approvalPolicy: "never",
    sandbox: "workspace-write",
    model: "gpt-5.4",
    effort: "high",
  });

  // Cannot escalate or downgrade an existing key's permission.
  await rejectsWith(
    codex().ensure({
      key: "task-write",
      homeId: "diagnostic",
      cwd: w.root,
      permission: "danger-full-access",
    }),
    "conflict",
  );

  const sub = await codex().submit({
    sessionId: writable.sessionId,
    requestId: "r-write-1",
    text: "Edit files",
  });
  assert.equal(sub.phase, "accepted");
  assert.equal(w.sent.at(-1)?.readOnly, false);
  assert.equal(w.sent.at(-1)?.approvalPolicy, "never");
  assert.equal(w.sent.at(-1)?.sandbox, "workspace-write");
  assert.equal(w.sent.at(-1)?.model, "gpt-5.4");
  assert.equal(w.sent.at(-1)?.effort, "high");

  w.finish(writable.threadId, sub.turnId!, "Updated files.");
  await waitFor(() => received[OWNER].length === 1, "writable turn end");
  assert.equal(received[OWNER][0].finalText, "Updated files.");

  // Separate danger-full-access session in main home with per-submit override.
  const full = await codex().ensure({
    key: "task-full",
    homeId: "main",
    cwd: w.root,
    permission: "danger-full-access",
  });
  assert.equal(full.permission, "danger-full-access");
  await codex().submit({
    sessionId: full.sessionId,
    requestId: "r-full-1",
    text: "Run full task",
    model: "gpt-5.4-mini",
    effort: "medium",
  });
  assert.equal(w.sent.at(-1)?.sandbox, "danger-full-access");
  assert.equal(w.sent.at(-1)?.model, "gpt-5.4-mini");
  assert.equal(w.sent.at(-1)?.effort, "medium");

  // Default omitted permission still uses read-only client.
  const ro = await codex().ensure({
    key: "task-ro",
    homeId: "main",
    cwd: w.root,
  });
  assert.equal(ro.permission, undefined);
  assert.equal(w.createdInputs.at(-1)?.clientReadOnly, true);
  assert.equal(w.createdInputs.at(-1)?.readOnly, true);
});
