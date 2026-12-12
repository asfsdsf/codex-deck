import assert from "node:assert/strict";
import test from "node:test";
import type { CodexAppServerEvent } from "../../api/storage";
import {
  __TEST_ONLY__,
  CodexAppServerRpcError,
  setCodexAppServerClientForTests,
  type CodexAppServerClientFacade,
} from "../../api/codex-app-server";
import { CodexThreadHeldElsewhereError } from "../../api/codex-input-error";
import { createServer } from "../../api/server";
import { createTempCodexDir } from "./test-utils";

type Rpc = (method: string, params: Record<string, unknown>) => unknown;

/** A client with a stand-in app-server process answering through `rpc`. */
function standaloneClient(rpc: Rpc) {
  const client = new __TEST_ONLY__.CodexAppServerClient();
  const internals = client as unknown as {
    process: unknown;
    ensureConnected(): Promise<void>;
    ensureInitialized(): Promise<void>;
    requestRaw(method: string, params: unknown): Promise<unknown>;
    resumeThread(threadId: string): Promise<void>;
  };
  internals.process = { killed: false };
  internals.ensureConnected = async () => {};
  internals.ensureInitialized = async () => {};
  internals.requestRaw = async (method, params) =>
    method === "config/read"
      ? { config: {} }
      : rpc(method, (params ?? {}) as Record<string, unknown>);
  const writerEvents: Array<string | null> = [];
  client.subscribeAppServerEvents((event: CodexAppServerEvent) => {
    if (event.type === "native_state_changed" && event.scope === "writer")
      writerEvents.push(event.threadId);
  });
  return {
    client,
    writerEvents,
    resume: (threadId: string) => internals.resumeThread(threadId),
    detach: () => {
      internals.process = null;
    },
  };
}

const refuse = () => {
  throw new CodexAppServerRpcError(
    -32600,
    "thread t1 already has an active writer",
  );
};

test("a refused send or Start marks the session open in another app until it opens here", async () => {
  let otherAppHasIt = true;
  const { client, writerEvents, resume, detach } = standaloneClient(
    (method, params) => {
      if (method === "thread/resume") {
        if (otherAppHasIt) refuse();
        return { thread: { id: params.threadId, status: { type: "idle" } } };
      }
      if (method === "thread/read") return { thread: { id: params.threadId } };
      if (method === "turn/start")
        throw new CodexAppServerRpcError(-32600, "thread not loaded: t1");
      throw new Error(`unexpected ${method}`);
    },
  );
  try {
    // Opening it for a read (recap, permissions) does not count.
    await assert.rejects(resume("t1"), CodexThreadHeldElsewhereError);
    assert.equal(client.isThreadHeldElsewhere("t1"), false);
    assert.deepEqual(writerEvents, []);

    await assert.rejects(
      client.sendMessage({
        threadId: "t1",
        input: [{ type: "text", text: "hello" }],
      }),
      (error: unknown) => {
        assert.ok(error instanceof CodexThreadHeldElsewhereError);
        assert.match(error.message, /open in another app/);
        return true;
      },
    );
    assert.equal(client.isThreadHeldElsewhere("t1"), true);
    assert.deepEqual(writerEvents, ["t1"]);

    // Start (or Retry) refused again: still marked, no new announcement.
    await assert.rejects(
      client.holdThread("t1"),
      CodexThreadHeldElsewhereError,
    );
    assert.deepEqual(writerEvents, ["t1"]);

    otherAppHasIt = false;
    await client.holdThread("t1");
    assert.equal(client.isThreadHeldElsewhere("t1"), false);
    assert.deepEqual(writerEvents, ["t1", "t1"]);
  } finally {
    detach();
    await client.close();
  }
});

function facade(
  overrides: Partial<CodexAppServerClientFacade>,
): CodexAppServerClientFacade {
  return {
    listModels: async () => [],
    listCollaborationModes: async () => [],
    createThread: async () => "thread-id",
    sendMessage: async () => ({ turnId: null }),
    getThreadState: async () => ({
      threadId: "t1",
      activeTurnId: null,
      isGenerating: false,
      requestedTurnId: null,
      requestedTurnStatus: null,
    }),
    getLastTurnDiff: async () => ({ threadId: "t1", turnId: null, files: [] }),
    interruptThread: async () => undefined,
    listPendingUserInputRequests: () => [],
    submitUserInput: async () => undefined,
    ...overrides,
  };
}

test("the writer routes report a refusal and retry opening the session", async () => {
  const { rootDir, cleanup } = await createTempCodexDir("thread-writer");
  const server = createServer({ port: 13091, codexDir: rootDir, open: false });
  const heldElsewhere = new Set(["t1"]);
  let otherAppHasIt = true;
  const opened: string[] = [];
  try {
    setCodexAppServerClientForTests(
      facade({
        isThreadHeldElsewhere: (id) => heldElsewhere.has(id),
        holdThread: async (id) => {
          opened.push(id);
          if (otherAppHasIt) throw new CodexThreadHeldElsewhereError(id);
          heldElsewhere.delete(id);
        },
        sendMessage: async (input) => {
          throw new CodexThreadHeldElsewhereError(input.threadId);
        },
      }),
    );
    const call = async (path: string, init?: RequestInit) => {
      const response = await server.app.request(path, init);
      return { status: response.status, body: await response.json() };
    };

    assert.deepEqual(await call("/api/codex/threads/t1/writer"), {
      status: 200,
      body: { threadId: "t1", heldElsewhere: true },
    });
    assert.deepEqual(await call("/api/codex/threads/t2/writer"), {
      status: 200,
      body: { threadId: "t2", heldElsewhere: false },
    });

    // A refused send is a conflict with Codex CLI's words.
    const sent = await call("/api/codex/threads/t1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "hello" }),
    });
    assert.equal(sent.status, 409);
    assert.match((sent.body as { error: string }).error, /open in another app/);

    const refused = await call("/api/codex/threads/t1/writer/retry", {
      method: "POST",
    });
    assert.equal(refused.status, 409);

    otherAppHasIt = false;
    assert.deepEqual(
      await call("/api/codex/threads/t1/writer/retry", { method: "POST" }),
      { status: 200, body: { threadId: "t1", heldElsewhere: false } },
    );
    assert.deepEqual(opened, ["t1", "t1"]);
  } finally {
    setCodexAppServerClientForTests(null);
    await server.stop();
    await cleanup();
  }
});
