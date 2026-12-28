import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import test from "node:test";
import { execFileSync } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { homedir, tmpdir } from "node:os";
import { zstdCompressSync } from "node:zlib";
import {
  CodexAppServerRpcError,
  __TEST_ONLY__ as appServerTestOnly,
  CodexAppServerTransportError,
  setCodexAppServerClientForTests,
  type CodexAppServerClientFacade,
} from "../../api/codex-app-server";
import {
  setLocalTerminalManagerForTests,
  TerminalWorkingDirectoryError,
  type LocalTerminalManager,
} from "../../api/local-terminal";
import { getTerminalBinding } from "../../api/terminal-bindings";
import { INTERNAL_REMOTE_PROXY_ACCESS_HEADER } from "../../api/remote/internal-proxy";
import { createServer } from "../../api/server";
import {
  loadStorage,
  type SessionFileContentResponse,
} from "../../api/storage";
import { syncTrackedTerminalSessionArtifacts } from "../../api/terminal-session-sync";
import { buildTerminalRestartNoticeTag } from "../../web/terminal-session-notices";
import {
  createTempCodexDir,
  eventMsgLine,
  responseItemMessageLine,
  responseItemRawLine,
  sessionMetaLine,
  writeSessionFile,
} from "./test-utils";

const SESSION_ID = "12345678-1234-1234-1234-1234567890ab";
const TASK_SESSION_ID = "22345678-1234-1234-1234-1234567890ab";

function runGit(cwd: string, args: string[]): void {
  execFileSync("git", args, {
    cwd,
    stdio: "pipe",
  });
}

function hasCommand(command: string, args: string[] = ["--version"]): boolean {
  try {
    execFileSync(command, args, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function hasWorkflowCommandTooling(): boolean {
  const hasPython =
    hasCommand("python3") ||
    hasCommand("python") ||
    hasCommand("py", ["-3", "--version"]);
  if (!hasPython) {
    return false;
  }
  if (process.platform === "win32" && !hasCommand("bash", ["--version"])) {
    return false;
  }
  return existsSync(
    join(
      process.cwd(),
      ".claude",
      "skills",
      "codex-deck-flow",
      "scripts",
      "run.sh",
    ),
  );
}

async function symlinkOrCopy(sourcePath: string, targetPath: string) {
  try {
    await symlink(sourcePath, targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") {
      throw error;
    }
    await copyFile(sourcePath, targetPath);
  }
}

async function assertSamePath(actualPath: string, expectedPath: string) {
  assert.equal(await realpath(actualPath), await realpath(expectedPath));
}

/** Plugin routes (the pane built-ins) exist once the plugin host started. */
async function requestApp(
  server: ReturnType<typeof createServer>,
  path: string,
  init?: RequestInit,
): Promise<Response> {
  if (path.startsWith("/api/plugins/")) {
    await server.initialize();
  }
  return server.app.request(path, init);
}

async function requestJson(
  server: ReturnType<typeof createServer>,
  path: string,
  init?: RequestInit,
): Promise<{ status: number; body: unknown }> {
  const response = await requestApp(server, path, init);
  const body = await response.json();
  return {
    status: response.status,
    body,
  };
}

interface SseEventRecord {
  event: string;
  data: string;
}

async function readSseEvents(
  response: Response,
  expectedEvents: string[],
  timeoutMs: number = 200,
): Promise<SseEventRecord[]> {
  const reader = response.body?.getReader();
  assert.ok(reader, "expected response body reader");
  const decoder = new TextDecoder();
  const events: SseEventRecord[] = [];
  const expectedSet = new Set(expectedEvents);
  const seenExpected = new Set<string>();
  let buffer = "";

  const parseBuffer = () => {
    let separatorIndex = buffer.indexOf("\n\n");
    while (separatorIndex >= 0) {
      const rawEvent = buffer.slice(0, separatorIndex);
      buffer = buffer.slice(separatorIndex + 2);
      const lines = rawEvent.split("\n");
      let eventName = "message";
      const dataLines: string[] = [];
      for (const line of lines) {
        if (line.startsWith("event:")) {
          eventName = line.slice("event:".length).trim();
          continue;
        }
        if (line.startsWith("data:")) {
          dataLines.push(line.slice("data:".length).trimStart());
        }
      }
      if (dataLines.length > 0) {
        events.push({
          event: eventName,
          data: dataLines.join("\n"),
        });
        if (expectedSet.has(eventName)) {
          seenExpected.add(eventName);
        }
      }
      separatorIndex = buffer.indexOf("\n\n");
    }
  };

  try {
    while (seenExpected.size < expectedSet.size) {
      const nextChunk = (await Promise.race([
        reader.read(),
        new Promise<{ timedOut: true }>((resolve) => {
          setTimeout(() => resolve({ timedOut: true }), timeoutMs);
        }),
      ])) as ReadableStreamReadResult<Uint8Array> | { timedOut: true };

      if ("timedOut" in nextChunk) {
        break;
      }
      if (nextChunk.done) {
        break;
      }

      buffer += decoder.decode(nextChunk.value, { stream: true });
      parseBuffer();
    }
  } finally {
    await reader.cancel().catch(() => {});
  }

  return events;
}

test("server routes return sessions/projects/conversation/context and fix dangling", async () => {
  const { rootDir, sessionsDir, cleanup } =
    await createTempCodexDir("server-core");
  const server = createServer({ port: 13001, codexDir: rootDir, open: false });

  try {
    await writeSessionFile(sessionsDir, `${SESSION_ID}.jsonl`, [
      sessionMetaLine(SESSION_ID, "/repo/app", Date.now()),
      responseItemMessageLine("user", "hello server"),
      eventMsgLine({ type: "task_started", turn_id: "turn-1" }),
    ]);

    await loadStorage();

    const sessions = await requestJson(server, "/api/sessions");
    assert.equal(sessions.status, 200);
    assert.equal(
      (sessions.body as Array<{ id: string }>).some(
        (session) => session.id === SESSION_ID,
      ),
      true,
    );

    const sessionsDelta = await requestJson(server, "/api/sessions/delta");
    assert.equal(sessionsDelta.status, 200);
    assert.equal(
      (sessionsDelta.body as { isFullSnapshot?: boolean }).isFullSnapshot,
      true,
    );
    assert.equal(
      (
        sessionsDelta.body as { sessions?: Array<{ id: string }> }
      ).sessions?.some((session) => session.id === SESSION_ID),
      true,
    );

    const deepSearch = await requestJson(
      server,
      "/api/sessions/search?query=HELLO%20SERVER",
    );
    assert.equal(deepSearch.status, 200);
    assert.equal(
      (deepSearch.body as { sessionIds?: string[] }).sessionIds?.includes(
        SESSION_ID,
      ),
      true,
    );
    assert.ok(
      ["rg", "ag", "ack", "grep"].includes(
        (deepSearch.body as { command?: string }).command ?? "",
      ),
    );

    const emptyDeepSearch = await requestJson(server, "/api/sessions/search");
    assert.equal(emptyDeepSearch.status, 400);

    const projects = await requestJson(server, "/api/projects");
    assert.equal(projects.status, 200);
    assert.deepEqual(projects.body, ["/repo/app"]);

    await writeFile(
      join(rootDir, "config.toml"),
      ['model = "gpt-5.4"', 'model_reasoning_effort = "xhigh"'].join("\n"),
      "utf-8",
    );

    const defaults = await requestJson(server, "/api/codex/defaults");
    assert.equal(defaults.status, 200);
    assert.deepEqual(defaults.body, {
      model: "gpt-5.4",
      reasoningEffort: "xhigh",
      planModeReasoningEffort: null,
    });

    const conversation = await requestJson(
      server,
      `/api/conversation/${SESSION_ID}`,
    );
    assert.equal(conversation.status, 200);
    assert.equal(
      Array.isArray(conversation.body) &&
        conversation.body.some(
          (message: { type?: string }) => message.type === "user",
        ),
      true,
    );

    const context = await requestJson(
      server,
      `/api/sessions/${SESSION_ID}/context`,
    );
    assert.equal(context.status, 200);
    assert.equal(
      (context.body as { sessionId?: string }).sessionId,
      SESSION_ID,
    );

    const fix = await requestJson(
      server,
      `/api/sessions/${SESSION_ID}/fix-dangling`,
      {
        method: "POST",
      },
    );
    assert.equal(fix.status, 200);
    assert.deepEqual(
      (fix.body as { danglingTurnIds?: string[] }).danglingTurnIds,
      ["turn-1"],
    );
  } finally {
    await server.stop();
    await cleanup();
  }
});

test("deep search skips sessions whose only match is a hidden answer", async () => {
  const { rootDir, sessionsDir, cleanup } = await createTempCodexDir(
    "server-deep-search-moderation",
  );
  const server = createServer({ port: 13002, codexDir: rootDir, open: false });
  const hidden = {
    moderated: true,
    display: {
      version: 1,
      mode: "hide",
      replacement: { kind: "wellbeingPromptHelpline" },
    },
  };
  const sessionLines = (
    id: string,
    userText: string,
    answerText: string,
    moderation?: unknown,
  ) => [
    sessionMetaLine(id, "/repo/app", Date.now()),
    responseItemMessageLine("user", userText),
    eventMsgLine({ type: "task_started", turn_id: "turn1" }),
    eventMsgLine({
      type: "item_completed",
      turn_id: "turn1",
      item: {
        type: "AgentMessage",
        id: "answer",
        phase: "final_answer",
        content: [{ type: "Text", text: answerText }],
        ...(moderation ? { moderation } : {}),
      },
    }),
    responseItemMessageLine("assistant", answerText),
    eventMsgLine({ type: "task_complete", turn_id: "turn1" }),
  ];
  const plainHiddenId = "32345678-1234-1234-1234-1234567890ab";
  const compressedHiddenId = "42345678-1234-1234-1234-1234567890ab";
  const visibleId = "52345678-1234-1234-1234-1234567890ab";

  try {
    await writeSessionFile(
      sessionsDir,
      `${plainHiddenId}.jsonl`,
      sessionLines(plainHiddenId, "plain visible", "secret bravo", hidden),
    );
    await writeFile(
      join(sessionsDir, `${compressedHiddenId}.jsonl.zst`),
      zstdCompressSync(
        sessionLines(
          compressedHiddenId,
          "compressed visible",
          "secret bravo",
          hidden,
        ).join("\n") + "\n",
      ),
    );
    await writeFile(
      join(sessionsDir, `${visibleId}.jsonl.zst`),
      zstdCompressSync(
        sessionLines(visibleId, "secret bravo asked", "fine").join("\n") + "\n",
      ),
    );
    await loadStorage();

    const search = async (query: string) => {
      const response = await requestJson(
        server,
        `/api/sessions/search?query=${encodeURIComponent(query)}`,
      );
      assert.equal(response.status, 200);
      const body = response.body as {
        sessionIds: string[];
        moderatedSessionIds?: unknown;
      };
      assert.equal(body.moderatedSessionIds, undefined);
      return [...body.sessionIds].sort();
    };

    assert.deepEqual(await search("SECRET BRAVO"), [visibleId]);
    assert.deepEqual(await search("plain visible"), [plainHiddenId]);
    assert.deepEqual(await search("compressed visible"), [compressedHiddenId]);
  } finally {
    await server.stop();
    await cleanup();
  }
});

test("provider model fetch route delegates discovery to the Codex app-server client", async () => {
  const { rootDir, cleanup } = await createTempCodexDir(
    "server-provider-model-fetch",
  );
  const server = createServer({ port: 13035, codexDir: rootDir, open: false });
  const requestedCwds: Array<string | null | undefined> = [];
  const mockClient: CodexAppServerClientFacade = {
    listModels: async () => [],
    fetchProviderModels: async (cwd) => {
      requestedCwds.push(cwd);
      return [
        {
          id: "provider-model",
          displayName: "Provider model",
          description: "",
          isDefault: false,
          hidden: false,
          defaultReasoningEffort: null,
          supportedReasoningEfforts: [],
        },
      ];
    },
    listCollaborationModes: async () => [],
    createThread: async () => "thread-id",
    sendMessage: async () => ({ turnId: null }),
    getThreadState: async () => ({
      threadId: SESSION_ID,
      activeTurnId: null,
      isGenerating: false,
      requestedTurnId: null,
      requestedTurnStatus: null,
    }),
    getLastTurnDiff: async () => ({
      threadId: SESSION_ID,
      turnId: null,
      files: [],
    }),
    interruptThread: async () => undefined,
    listPendingUserInputRequests: () => [],
    submitUserInput: async () => undefined,
  };

  try {
    setCodexAppServerClientForTests(mockClient);
    const response = await requestJson(server, "/api/codex/models/fetch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: " /repo/app " }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(requestedCwds, ["/repo/app"]);
    assert.deepEqual(response.body, {
      models: [
        {
          id: "provider-model",
          displayName: "Provider model",
          description: "",
          isDefault: false,
          hidden: false,
          defaultReasoningEffort: null,
          supportedReasoningEfforts: [],
        },
      ],
    });
  } finally {
    setCodexAppServerClientForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("conversation message edit route updates paired user history records", async () => {
  const { rootDir, sessionsDir, cleanup } = await createTempCodexDir(
    "server-edit-conversation-message",
  );
  const server = createServer({ port: 13034, codexDir: rootDir, open: false });
  const timestamp = "2026-07-22T01:31:24.357Z";
  let restartCount = 0;
  const mockClient: CodexAppServerClientFacade = {
    restartAppServer: async () => {
      restartCount += 1;
      return true;
    },
    listModels: async () => [],
    listCollaborationModes: async () => [],
    createThread: async () => "thread-id",
    sendMessage: async () => ({ turnId: null }),
    getThreadState: async () => ({
      threadId: SESSION_ID,
      activeTurnId: null,
      isGenerating: false,
      requestedTurnId: null,
      requestedTurnStatus: null,
    }),
    getLastTurnDiff: async () => ({
      threadId: SESSION_ID,
      turnId: null,
      files: [],
    }),
    interruptThread: async () => undefined,
    listPendingUserInputRequests: () => [],
    submitUserInput: async () => undefined,
  };

  try {
    const sessionFilePath = await writeSessionFile(
      sessionsDir,
      `${SESSION_ID}.jsonl`,
      [
        sessionMetaLine(SESSION_ID, "/repo/app", Date.now()),
        JSON.stringify({
          timestamp,
          type: "response_item",
          payload: {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "Before edit" }],
            internal_chat_message_metadata_passthrough: {
              turn_id: "turn-edit",
            },
          },
        }),
        JSON.stringify({
          timestamp,
          type: "event_msg",
          payload: { type: "user_message", message: "Before edit" },
        }),
      ],
    );
    await loadStorage();
    setCodexAppServerClientForTests(mockClient);

    const result = await requestJson(
      server,
      `/api/conversation/${SESSION_ID}/messages/${encodeURIComponent("turn:turn-edit")}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expectedText: "Before edit",
          text: "After edit",
        }),
      },
    );
    assert.equal(result.status, 200);
    assert.equal(
      (result.body as { sessionRecordsUpdated?: number }).sessionRecordsUpdated,
      2,
    );
    assert.equal(
      (result.body as { appServerRestarted?: boolean }).appServerRestarted,
      true,
    );
    assert.equal(restartCount, 1);

    const content = await readFile(sessionFilePath, "utf-8");
    assert.equal(content.includes("Before edit"), false);
    assert.equal(content.match(/After edit/g)?.length, 2);

    const staleEdit = await requestJson(
      server,
      `/api/conversation/${SESSION_ID}/messages/${encodeURIComponent("turn:turn-edit")}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expectedText: "Before edit",
          text: "Conflicting edit",
        }),
      },
    );
    assert.equal(staleEdit.status, 409);
    assert.equal(restartCount, 1);
  } finally {
    setCodexAppServerClientForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("conversation chunk route returns bounded chunks with offsets", async () => {
  const { rootDir, sessionsDir, cleanup } = await createTempCodexDir(
    "server-conversation-chunk",
  );
  const server = createServer({ port: 13017, codexDir: rootDir, open: false });

  try {
    await writeSessionFile(sessionsDir, `${SESSION_ID}.jsonl`, [
      responseItemMessageLine("user", "first chunk message ".repeat(80)),
      responseItemMessageLine("assistant", "second chunk message ".repeat(80)),
      responseItemMessageLine("assistant", "third chunk message ".repeat(80)),
    ]);

    await loadStorage();

    const firstChunk = await requestJson(
      server,
      `/api/conversation/${SESSION_ID}/chunk?offset=0&maxPayloadBytes=256`,
    );
    assert.equal(firstChunk.status, 200);
    assert.equal(
      Array.isArray((firstChunk.body as { messages?: unknown[] }).messages),
      true,
    );
    assert.equal(
      ((firstChunk.body as { messages?: unknown[] }).messages?.length ?? 0) > 0,
      true,
    );
    assert.equal(
      ((firstChunk.body as { nextOffset?: number }).nextOffset ?? 0) > 0,
      true,
    );
    assert.equal((firstChunk.body as { done?: boolean }).done, false);

    const firstOffset =
      (firstChunk.body as { nextOffset?: number }).nextOffset ?? 0;
    const secondChunk = await requestJson(
      server,
      `/api/conversation/${SESSION_ID}/chunk?offset=${firstOffset}&maxPayloadBytes=256`,
    );
    assert.equal(secondChunk.status, 200);
    assert.equal(
      ((secondChunk.body as { nextOffset?: number }).nextOffset ?? 0) >
        firstOffset,
      true,
    );

    const rawChunk = await requestJson(
      server,
      `/api/conversation/${SESSION_ID}/raw-chunk?offset=0&maxBytes=64`,
    );
    assert.equal(rawChunk.status, 200);
    assert.equal(
      typeof (rawChunk.body as { chunkBase64?: unknown }).chunkBase64,
      "string",
    );
    assert.equal(
      Buffer.from(
        (rawChunk.body as { chunkBase64: string }).chunkBase64,
        "base64",
      ).length <= 64,
      true,
    );
    assert.equal(
      ((rawChunk.body as { nextOffset?: number }).nextOffset ?? 0) > 0,
      true,
    );
  } finally {
    await server.stop();
    await cleanup();
  }
});

test("conversation stream emits bounded bootstrap batches", async () => {
  const { rootDir, sessionsDir, cleanup } = await createTempCodexDir(
    "server-conversation-stream-bounded",
  );
  const server = createServer({ port: 13001, codexDir: rootDir, open: false });

  try {
    await writeSessionFile(sessionsDir, `${SESSION_ID}.jsonl`, [
      sessionMetaLine(SESSION_ID, "/repo/app", Date.now()),
      responseItemMessageLine("user", "first message ".repeat(5000)),
      responseItemMessageLine("assistant", "second message ".repeat(5000)),
      responseItemMessageLine("assistant", "third message ".repeat(5000)),
    ]);

    await loadStorage();

    const response = await server.app.request(
      `/api/conversation/${SESSION_ID}/stream?offset=0`,
    );
    assert.equal(response.status, 200);

    const events = await readSseEvents(response, ["messages"]);
    assert.equal(events.length > 0, true);
    const payload = JSON.parse(events[0]?.data ?? "{}") as {
      messages?: unknown[];
      nextOffset?: number;
      done?: boolean;
    };

    assert.equal(Array.isArray(payload.messages), true);
    assert.equal(typeof payload.nextOffset, "number");
    assert.equal(payload.done, false);
  } finally {
    await server.stop();
    await cleanup();
  }
});

test("conversation SSE resets when a tail bootstrap refers to a replaced file", async () => {
  const { rootDir, sessionsDir, cleanup } = await createTempCodexDir(
    "server-conversation-tail-reset",
  );
  const server = createServer({ port: 13001, codexDir: rootDir, open: false });
  try {
    await writeSessionFile(sessionsDir, `${SESSION_ID}.jsonl`, [
      responseItemMessageLine("user", "New history"),
    ]);
    await loadStorage();
    const response = await server.app.request(
      `/api/conversation/${SESSION_ID}/stream?offset=9999&fileId=old-file`,
    );
    const events = await readSseEvents(response, ["reset"]);
    assert.equal(events[0]?.event, "reset");
  } finally {
    await server.stop();
    await cleanup();
  }
});

test("sessions stream carries sessions, terminals, and workflows snapshots", async () => {
  const { rootDir, sessionsDir, cleanup } = await createTempCodexDir(
    "server-global-stream",
  );
  const server = createServer({ port: 13018, codexDir: rootDir, open: false });
  const terminalId = "terminal-global-1";
  const manager: LocalTerminalManager = {
    listTerminals: () => [
      {
        id: terminalId,
        terminalId,
        display: "repo",
        firstCommand: null,
        timestamp: 1,
        project: "/repo/app",
        projectName: "app",
        cwd: "/repo/app",
        shell: "zsh",
        running: true,
      },
    ],
    createTerminal: () => {
      throw new Error("not implemented");
    },
    closeTerminal: async () => false,
    getSnapshot: () => null,
    writeInput: () => undefined,
    resize: () => undefined,
    interrupt: () => undefined,
    restart: () => null,
    subscribeTerminal: () => () => {},
    subscribeTerminals: () => () => {},
    getEventsSince: () => ({ events: [], requiresReset: false }),
    claimWrite: () => undefined,
    releaseWrite: () => undefined,
    isWriteOwner: () => false,
    consumeFrozenBlock: async () => null,
  };

  try {
    setLocalTerminalManagerForTests(manager);
    await writeSessionFile(sessionsDir, `${SESSION_ID}.jsonl`, [
      sessionMetaLine(SESSION_ID, "/repo/app", Date.now()),
      responseItemMessageLine("user", "global stream"),
    ]);

    await loadStorage();

    const response = await server.app.request("/api/sessions/stream");
    assert.equal(response.status, 200);

    const events = await readSseEvents(response, [
      "sessions",
      "terminals",
      "workflows",
    ]);
    const eventMap = new Map(events.map((event) => [event.event, event.data]));

    assert.ok(eventMap.has("sessions"));
    assert.ok(eventMap.has("terminals"));
    assert.ok(eventMap.has("workflows"));

    const sessions = JSON.parse(eventMap.get("sessions") ?? "[]") as Array<{
      id: string;
    }>;
    const terminals = JSON.parse(eventMap.get("terminals") ?? "[]") as Array<{
      terminalId: string;
    }>;
    const workflows = JSON.parse(
      eventMap.get("workflows") ?? "[]",
    ) as unknown[];

    assert.equal(
      sessions.some((session) => session.id === SESSION_ID),
      true,
    );
    assert.equal(
      terminals.some((terminal) => terminal.terminalId === terminalId),
      true,
    );
    assert.deepEqual(workflows, []);
  } finally {
    setLocalTerminalManagerForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("sessions stream sends a heartbeat first, then a long list in pages, newest first", async () => {
  const { rootDir, sessionsDir, cleanup } = await createTempCodexDir(
    "server-paged-stream",
  );
  const server = createServer({ port: 13192, codexDir: rootDir, open: false });
  const count = 350;
  const base = Date.parse("2026-06-01T00:00:00.000Z");
  const idAt = (index: number) =>
    `12345678-1234-1234-1234-${String(index).padStart(12, "0")}`;
  try {
    for (let index = 0; index < count; index++) {
      const at = base + index * 60_000;
      await writeSessionFile(sessionsDir, `${idAt(index)}.jsonl`, [
        sessionMetaLine(idAt(index), "/repo/app", at),
        responseItemMessageLine(
          "user",
          `task ${index}`,
          new Date(at).toISOString(),
        ),
      ]);
    }
    await loadStorage();

    const response = await server.app.request("/api/sessions/stream");
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const events: Array<{ event: string; data: string }> = [];
    let buffer = "";
    // The oldest session comes in the last page.
    let sawOldest = false;
    const deadline = Date.now() + 10_000;
    while (!sawOldest && Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let split = buffer.indexOf("\n\n");
      while (split >= 0) {
        const raw = buffer.slice(0, split);
        buffer = buffer.slice(split + 2);
        const event = /^event: ?(.*)$/m.exec(raw)?.[1] ?? "message";
        const data = raw
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n");
        events.push({ event, data });
        if (event === "sessionsUpdate" && data.includes(idAt(0)))
          sawOldest = true;
        split = buffer.indexOf("\n\n");
      }
    }
    await reader.cancel();

    assert.equal(events[0]?.event, "heartbeat");
    const newestFirst = Array.from({ length: count }, (_, index) =>
      idAt(count - 1 - index),
    );
    const idsOf = (data: string) =>
      (JSON.parse(data) as Array<{ id: string }>).map((session) => session.id);
    const sessionsEvents = events.filter((event) => event.event === "sessions");
    assert.equal(sessionsEvents.length, 1);
    assert.deepEqual(idsOf(sessionsEvents[0]!.data), newestFirst.slice(0, 100));
    // The rest follows the small lists in pages (live updates may come too).
    const updateIndex = (ids: string[]) =>
      events.findIndex(
        (event) =>
          event.event === "sessionsUpdate" &&
          isDeepStrictEqual(idsOf(event.data), ids),
      );
    const second = updateIndex(newestFirst.slice(100, 300));
    const third = updateIndex(newestFirst.slice(300));
    const workflows = events.findIndex((event) => event.event === "workflows");
    assert.ok(workflows >= 0 && second > workflows && third > second);
  } finally {
    await server.stop();
    await cleanup();
  }
});

test("sessions stream forwards codex app-server retry events", async () => {
  const { rootDir, cleanup } = await createTempCodexDir(
    "server-codex-app-server-stream",
  );
  const server = createServer({ port: 13025, codexDir: rootDir, open: false });
  let eventListener: ((event: unknown) => void) | null = null;
  const mockClient: CodexAppServerClientFacade = {
    listModels: async () => [],
    listCollaborationModes: async () => [],
    createThread: async () => "thread-id",
    sendMessage: async () => ({ turnId: null }),
    getThreadState: async () => ({
      threadId: SESSION_ID,
      activeTurnId: null,
      isGenerating: false,
      requestedTurnId: null,
      requestedTurnStatus: null,
    }),
    getLastTurnDiff: async () => ({
      threadId: "thread-id",
      turnId: null,
      files: [],
    }),
    interruptThread: async () => undefined,
    listPendingUserInputRequests: () => [],
    submitUserInput: async () => undefined,
    subscribeAppServerEvents: (listener) => {
      eventListener = listener;
      return () => {
        if (eventListener === listener) {
          eventListener = null;
        }
      };
    },
  };

  try {
    await loadStorage();
    setCodexAppServerClientForTests(mockClient);

    const responsePromise = server.app.request("/api/sessions/stream");
    await Promise.resolve();
    assert.ok(eventListener);
    eventListener({
      type: "error",
      threadId: SESSION_ID,
      turnId: "turn-retry",
      willRetry: true,
      error: {
        message: "Reconnecting... 3/5",
        additionalDetails:
          "Stream disconnected before completion: error sending request for url",
      },
    });

    const response = await responsePromise;
    assert.equal(response.status, 200);
    const events = await readSseEvents(response, ["codexAppServerEvent"]);
    const event = events.find(
      (record) => record.event === "codexAppServerEvent",
    );
    assert.ok(event, "expected remaining stream to receive retry notification");
    assert.deepEqual(JSON.parse(event.data), {
      type: "error",
      threadId: SESSION_ID,
      turnId: "turn-retry",
      willRetry: true,
      error: {
        message: "Reconnecting... 3/5",
        additionalDetails:
          "Stream disconnected before completion: error sending request for url",
      },
    });
  } finally {
    setCodexAppServerClientForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("sessions stream forwards codex app-server live delta events", async () => {
  const { rootDir, cleanup } = await createTempCodexDir(
    "server-codex-app-server-delta-stream",
  );
  const server = createServer({ port: 13026, codexDir: rootDir, open: false });
  let eventListener: ((event: unknown) => void) | null = null;
  const mockClient: CodexAppServerClientFacade = {
    listModels: async () => [],
    listCollaborationModes: async () => [],
    createThread: async () => "thread-id",
    sendMessage: async () => ({ turnId: null }),
    getThreadState: async () => ({
      threadId: SESSION_ID,
      activeTurnId: null,
      isGenerating: false,
      requestedTurnId: null,
      requestedTurnStatus: null,
    }),
    getLastTurnDiff: async () => ({
      threadId: "thread-id",
      turnId: null,
      files: [],
    }),
    interruptThread: async () => undefined,
    listPendingUserInputRequests: () => [],
    submitUserInput: async () => undefined,
    subscribeAppServerEvents: (listener) => {
      eventListener = listener;
      return () => {
        if (eventListener === listener) {
          eventListener = null;
        }
      };
    },
  };

  try {
    await loadStorage();
    setCodexAppServerClientForTests(mockClient);

    const responsePromise = server.app.request("/api/sessions/stream");
    await Promise.resolve();
    assert.ok(eventListener);
    eventListener({
      type: "assistant_delta",
      threadId: SESSION_ID,
      turnId: "turn-stream",
      itemId: "item-stream",
      delta: "hello",
    });

    const response = await responsePromise;
    assert.equal(response.status, 200);
    const events = await readSseEvents(response, ["codexAppServerEvent"]);
    const event = events.find(
      (record) => record.event === "codexAppServerEvent",
    );
    assert.ok(event, "expected stream to receive live delta notification");
    assert.deepEqual(JSON.parse(event.data), {
      type: "assistant_delta",
      threadId: SESSION_ID,
      turnId: "turn-stream",
      itemId: "item-stream",
      delta: "hello",
    });
  } finally {
    setCodexAppServerClientForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("terminal stream accepts terminal-only subscriptions", async () => {
  const { rootDir, cleanup } = await createTempCodexDir(
    "server-terminal-bound-session-stream",
  );
  const server = createServer({ port: 13019, codexDir: rootDir, open: false });
  const terminalId = "terminal-bound-1";
  const manager: LocalTerminalManager = {
    listTerminals: () => [],
    createTerminal: () => {
      throw new Error("not implemented");
    },
    closeTerminal: async () => false,
    getSnapshot: (requestedTerminalId: string) =>
      requestedTerminalId === terminalId
        ? {
            id: terminalId,
            terminalId,
            running: true,
            cwd: "/repo/app",
            shell: "zsh",
            output: "",
            seq: 7,
            writeOwnerId: null,
          }
        : null,
    writeInput: () => undefined,
    resize: () => undefined,
    interrupt: () => undefined,
    restart: () => null,
    subscribeTerminal: () => () => {},
    subscribeTerminals: () => () => {},
    getEventsSince: () => ({ events: [], requiresReset: false }),
    claimWrite: () => undefined,
    releaseWrite: () => undefined,
    isWriteOwner: () => false,
    consumeFrozenBlock: async () => null,
  };

  try {
    setLocalTerminalManagerForTests(manager);
    await loadStorage();

    const response = await requestApp(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/stream?fromSeq=0`,
    );
    assert.equal(response.status, 200);

    const events = await readSseEvents(response, ["heartbeat"]);
    assert.equal(
      events.some((event) => event.event === "heartbeat"),
      true,
    );
  } finally {
    setLocalTerminalManagerForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("server returns 404 when fixing dangling for unknown session", async () => {
  const { rootDir, cleanup } = await createTempCodexDir("server-fix-404");
  const server = createServer({ port: 13002, codexDir: rootDir, open: false });

  try {
    await loadStorage();

    const response = await requestJson(
      server,
      "/api/sessions/deadbeef-dead-beef-dead-beefdeadbeef/fix-dangling",
      { method: "POST" },
    );

    assert.equal(response.status, 404);
    assert.match(
      (response.body as { error?: string }).error ?? "",
      /session file not found/i,
    );
  } finally {
    await server.stop();
    await cleanup();
  }
});

test("server delete and exists routes remove a session", async () => {
  const { rootDir, sessionsDir, cleanup } = await createTempCodexDir(
    "server-delete-session",
  );
  const server = createServer({ port: 13003, codexDir: rootDir, open: false });

  try {
    await writeSessionFile(sessionsDir, `${SESSION_ID}.jsonl`, [
      sessionMetaLine(SESSION_ID, "/repo/app", Date.now()),
      responseItemMessageLine("user", "delete from server"),
    ]);

    await loadStorage();

    const existsBefore = await requestJson(
      server,
      `/api/sessions/${SESSION_ID}/exists`,
    );
    assert.equal(existsBefore.status, 200);
    assert.equal((existsBefore.body as { exists?: boolean }).exists, true);

    const deleted = await requestJson(
      server,
      `/api/sessions/${SESSION_ID}?clientId=test-client`,
      {
        method: "DELETE",
      },
    );
    assert.equal(deleted.status, 200);
    assert.equal(
      (deleted.body as { sessionId?: string }).sessionId,
      SESSION_ID,
    );

    const existsAfter = await requestJson(
      server,
      `/api/sessions/${SESSION_ID}/exists`,
    );
    assert.equal(existsAfter.status, 200);
    assert.equal((existsAfter.body as { exists?: boolean }).exists, false);

    const sessions = await requestJson(server, "/api/sessions");
    assert.equal(
      Array.isArray(sessions.body) &&
        sessions.body.some(
          (session: { id?: string }) => session.id === SESSION_ID,
        ),
      false,
    );
  } finally {
    await server.stop();
    await cleanup();
  }
});

test("server delete route returns 404 when session does not exist", async () => {
  const { rootDir, cleanup } = await createTempCodexDir("server-delete-404");
  const server = createServer({ port: 13016, codexDir: rootDir, open: false });

  try {
    await loadStorage();

    const response = await requestJson(
      server,
      "/api/sessions/deadbeef-dead-beef-dead-beefdeadbeef",
      {
        method: "DELETE",
      },
    );

    assert.equal(response.status, 404);
    assert.match(
      (response.body as { error?: string }).error ?? "",
      /session not found/i,
    );
  } finally {
    await server.stop();
    await cleanup();
  }
});

test("workflow create route creates an empty workflow without requiring the codex-deck-flow skill", async () => {
  const { rootDir, cleanup } = await createTempCodexDir(
    "server-workflow-create-empty",
  );
  const projectDir = join(rootDir, "repo");
  const server = createServer({ port: 13024, codexDir: rootDir, open: false });

  try {
    await mkdir(projectDir, { recursive: true });
    runGit(projectDir, ["init", "-b", "main"]);
    runGit(projectDir, ["config", "user.name", "Test User"]);
    runGit(projectDir, ["config", "user.email", "test@example.com"]);
    await writeFile(join(projectDir, "README.md"), "base\n", "utf-8");
    runGit(projectDir, ["add", "README.md"]);
    runGit(projectDir, ["commit", "-m", "base"]);

    const createResponse = await requestJson(
      server,
      "/api/plugins/codex-deck.workflow/routes/workflows/create",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          title: "feature-delivery",
          request: "Empty workflow scaffold",
          projectRoot: projectDir,
          workflowId: "feature-delivery",
          tasksJson: "[]",
        }),
      },
    );
    assert.equal(createResponse.status, 200);

    const created = createResponse.body as {
      ok?: boolean;
      workflowKey?: string;
      workflowPath?: string;
    };
    assert.equal(created.ok, true);
    assert.match(created.workflowKey ?? "", /^[0-9a-f]{12}--feature-delivery$/);
    assert.equal(
      created.workflowPath,
      join(projectDir, ".codex-deck", "feature-delivery.json"),
    );

    const workflowPayload = JSON.parse(
      await readFile(created.workflowPath as string, "utf-8"),
    ) as {
      workflow: {
        id?: string;
        title?: string;
        request?: string;
        projectRoot?: string;
        status?: string;
        targetBranch?: string;
      };
      scheduler?: {
        builtInPrompt?: string;
      };
      settings?: {
        codexHome?: string;
        maxParallel?: number;
      };
      tasks?: unknown[];
      history?: Array<{ type?: string; details?: { taskCount?: number } }>;
    };
    assert.equal(workflowPayload.workflow.id, "feature-delivery");
    assert.equal(workflowPayload.workflow.title, "feature-delivery");
    assert.equal(workflowPayload.workflow.request, "Empty workflow scaffold");
    assert.equal(workflowPayload.workflow.projectRoot, projectDir);
    assert.equal(workflowPayload.workflow.status, "draft");
    assert.equal(workflowPayload.workflow.targetBranch, "main");
    assert.equal(workflowPayload.settings?.codexHome, rootDir);
    assert.equal(workflowPayload.settings?.maxParallel, 1);
    assert.equal(Array.isArray(workflowPayload.tasks), true);
    assert.equal(workflowPayload.tasks?.length, 0);
    assert.equal(workflowPayload.history?.[0]?.type, "workflow_created");
    assert.equal(workflowPayload.history?.[0]?.details?.taskCount, 0);
    assert.match(
      workflowPayload.scheduler?.builtInPrompt ?? "",
      /You are the runtime scheduler for this workflow\./,
    );

    const registryPath = join(
      rootDir,
      "codex-deck",
      "workflows",
      `${created.workflowKey as string}.json`,
    );
    const registryPayload = JSON.parse(
      await readFile(registryPath, "utf-8"),
    ) as {
      workflow?: {
        id?: string;
        title?: string;
      };
      taskCounts?: {
        total?: number;
      };
    };
    assert.equal(registryPayload.workflow?.id, "feature-delivery");
    assert.equal(registryPayload.workflow?.title, "feature-delivery");
    assert.equal(registryPayload.taskCounts?.total, 0);

    const listResponse = await requestJson(
      server,
      "/api/plugins/codex-deck.workflow/routes/workflows",
    );
    assert.equal(listResponse.status, 200);
    assert.equal(
      (
        (listResponse.body as { workflows?: Array<{ key?: string }> })
          .workflows ?? []
      ).some((workflow) => workflow.key === created.workflowKey),
      true,
    );
  } finally {
    await server.stop();
    await cleanup();
  }
});

test("workflow routes list detail logs and preview using registry data", async () => {
  const { rootDir, sessionsDir, cleanup } =
    await createTempCodexDir("server-workflows");
  const projectDir = join(rootDir, "repo");
  const workflowDir = join(projectDir, ".codex-deck");
  const workflowLogsDir = join(workflowDir, "logs");
  const workflowWorktreesDir = join(workflowDir, "worktrees");
  const workflowPath = join(workflowDir, "demo-flow.json");
  const workflowLockPath = join(workflowDir, "demo-flow.lock");
  const taskWorktreePath = join(workflowWorktreesDir, "task-a");
  const registryDir = join(rootDir, "codex-deck", "workflows");
  const sessionIndexDir = join(registryDir, "session-index");
  const daemonDir = join(rootDir, "codex-deck", "workflows", "daemon-state");
  const server = createServer({
    port: 13019,
    codexDir: rootDir,
    open: false,
  });

  try {
    await mkdir(projectDir, { recursive: true });
    await mkdir(workflowLogsDir, { recursive: true });
    await mkdir(workflowWorktreesDir, { recursive: true });
    await mkdir(registryDir, { recursive: true });
    await mkdir(daemonDir, { recursive: true });
    await writeSessionFile(sessionsDir, `${SESSION_ID}.jsonl`, [
      sessionMetaLine(SESSION_ID, projectDir, Date.now()),
      responseItemMessageLine("user", "workflow routes please"),
    ]);

    runGit(projectDir, ["init", "-b", "main"]);
    runGit(projectDir, ["config", "user.name", "Test User"]);
    runGit(projectDir, ["config", "user.email", "test@example.com"]);
    await writeFile(join(projectDir, "README.md"), "base\n", "utf-8");
    runGit(projectDir, ["add", "README.md"]);
    runGit(projectDir, ["commit", "-m", "base"]);
    runGit(projectDir, ["checkout", "-b", "flow/demo-flow/task-a"]);
    await writeFile(join(projectDir, "feature.txt"), "feature\n", "utf-8");
    runGit(projectDir, ["add", "feature.txt"]);
    runGit(projectDir, ["commit", "-m", "task a"]);
    runGit(projectDir, ["checkout", "main"]);
    runGit(projectDir, ["branch", "flow/demo-flow/task-b"]);
    runGit(projectDir, ["branch", "flow/demo-flow/integration"]);
    runGit(projectDir, [
      "worktree",
      "add",
      taskWorktreePath,
      "flow/demo-flow/task-a",
    ]);

    const workflowPayload = {
      workflow: {
        id: "demo-flow",
        title: "Demo Flow",
        createdAt: "2026-03-25T00:00:00Z",
        updatedAt: "2026-03-25T00:05:00Z",
        status: "running",
        targetBranch: "main",
        projectRoot: projectDir,
        request: "test workflow route coverage",
      },
      scheduler: {
        running: false,
        pendingTrigger: false,
        lastRunAt: "2026-03-25T00:05:00Z",
        lastSessionId: SESSION_ID,
        threadId: SESSION_ID,
        lastTurnId: "turn-123",
        lastTurnStatus: "completed",
        lastReason: "manual",
        controllerMode: "daemon",
        controller: { daemonId: "daemon-1" },
        builtInPrompt: "prompt",
        lastComposedPrompt: "composed",
        controlMessages: [],
      },
      settings: {
        codexHome: rootDir,
        codexCliPath: "codex",
        maxParallel: 2,
        mergePolicy: "integration-branch",
        stopSignal: "[codex-deck:stop-pending]",
      },
      tasks: [
        {
          id: "task-a",
          name: "Task A",
          prompt: "Do task A",
          dependsOn: [],
          status: "success",
          sessionId: TASK_SESSION_ID,
          branchName: "flow/demo-flow/task-a",
          worktreePath: taskWorktreePath,
          baseCommit: "abc123",
          resultCommit: "def456",
          startedAt: "2026-03-25T00:01:00Z",
          finishedAt: "2026-03-25T00:02:00Z",
          summary: "Task A complete",
          failureReason: null,
          noOp: false,
          stopPending: false,
          runnerPid: null,
        },
        {
          id: "task-b",
          name: "Task B",
          prompt: "Do task B",
          dependsOn: ["task-a"],
          status: "pending",
          sessionId: null,
          branchName: "flow/demo-flow/task-b",
          worktreePath: null,
          baseCommit: null,
          resultCommit: null,
          startedAt: null,
          finishedAt: null,
          summary: null,
          failureReason: null,
          noOp: false,
          stopPending: false,
          runnerPid: null,
        },
      ],
      history: [
        {
          at: "2026-03-25T00:00:00Z",
          type: "workflow_created",
          details: { taskCount: 2 },
        },
      ],
    };

    await writeFile(
      workflowPath,
      `${JSON.stringify(workflowPayload, null, 2)}\n`,
      "utf-8",
    );
    await writeFile(workflowLockPath, "", "utf-8");
    await writeFile(
      join(workflowLogsDir, "scheduler.log"),
      "main log\n",
      "utf-8",
    );
    await writeFile(
      join(workflowLogsDir, "task-a.log"),
      "task a log\n",
      "utf-8",
    );
    await writeFile(
      join(daemonDir, "state.json"),
      `${JSON.stringify(
        {
          state: "running",
          pid: 123,
          port: 456,
          startedAt: "2026-03-25T00:00:00Z",
          lastHeartbeatAt: "2026-03-25T00:05:00Z",
          lastRequestAt: "2026-03-25T00:05:01Z",
          queueDepth: 1,
          activeProjects: [projectDir],
          activeWorkflows: [workflowPath],
          daemonId: "daemon-1",
          daemonLogPath: join(daemonDir, "daemon.log"),
        },
        null,
        2,
      )}\n`,
      "utf-8",
    );
    await writeFile(join(daemonDir, "daemon.log"), "daemon log\n", "utf-8");
    await writeFile(
      join(registryDir, "demo-key.json"),
      `${JSON.stringify(
        {
          key: "demo-key",
          workflowPath,
        },
        null,
        2,
      )}\n`,
      "utf-8",
    );

    await loadStorage();

    const listResponse = await requestJson(
      server,
      "/api/plugins/codex-deck.workflow/routes/workflows",
    );
    assert.equal(listResponse.status, 200);
    const listed =
      (
        listResponse.body as {
          workflows?: Array<{ key: string; title: string }>;
        }
      ).workflows ?? [];
    const listedWorkflowKeys = new Set(listed.map((workflow) => workflow.key));
    assert.equal(listed.length > 0, true);
    const demoFlow =
      listed.find((workflow) => workflow.key === "demo-key") ??
      listed.find((workflow) => workflow.title === "Demo Flow");
    assert.ok(demoFlow);
    const workflowKey = demoFlow?.key;
    assert.ok(workflowKey);
    const registryPath = join(registryDir, `${workflowKey as string}.json`);
    const mainSessionIndexPath = join(sessionIndexDir, `${SESSION_ID}.json`);
    const boundSessionIndexPath = join(sessionIndexDir, "bound-session-1.json");

    const initialMainSessionIndexText = await readFile(
      mainSessionIndexPath,
      "utf-8",
    );
    const initialMainSessionIndex = JSON.parse(initialMainSessionIndexText) as {
      sessionId: string;
      type: string;
      workflowKey: string;
      workflowId: string;
      workflowTitle: string;
      workflowPath: string;
      projectRoot: string;
      taskId: string | null;
      updatedAt: string | null;
    };
    assert.deepEqual(
      {
        ...initialMainSessionIndex,
        workflowPath: await realpath(initialMainSessionIndex.workflowPath),
        projectRoot: await realpath(initialMainSessionIndex.projectRoot),
      },
      {
        sessionId: SESSION_ID,
        type: "scheduler",
        workflowKey,
        workflowId: "demo-flow",
        workflowTitle: "Demo Flow",
        workflowPath: await realpath(workflowPath),
        projectRoot: await realpath(projectDir),
        taskId: null,
        updatedAt: "2026-03-25T00:05:00Z",
      },
    );
    await assertSamePath(initialMainSessionIndex.workflowPath, workflowPath);
    await assertSamePath(initialMainSessionIndex.projectRoot, projectDir);

    const detailResponse = await requestJson(
      server,
      `/api/plugins/codex-deck.workflow/routes/workflows/${encodeURIComponent(workflowKey as string)}`,
    );
    assert.equal(detailResponse.status, 200);
    assert.equal(
      (detailResponse.body as { summary?: { id?: string } }).summary?.id,
      "demo-flow",
    );
    assert.equal(
      (detailResponse.body as { boundSessionId?: string | null })
        .boundSessionId ?? null,
      null,
    );
    assert.equal(
      (
        detailResponse.body as {
          tasks?: Array<{ id?: string; ready?: boolean }>;
        }
      ).tasks?.some((task) => task.id === "task-b" && task.ready === true),
      true,
    );
    const mainSessionWorkflowResponse = await requestJson(
      server,
      `/api/plugins/codex-deck.workflow/routes/workflows/by-session/${encodeURIComponent(SESSION_ID)}`,
    );
    assert.equal(mainSessionWorkflowResponse.status, 200);
    assert.equal(
      (
        mainSessionWorkflowResponse.body as {
          match?: {
            role?: string;
            taskId?: string | null;
            workflow?: { key?: string };
          } | null;
        }
      ).match?.role,
      "scheduler",
    );
    assert.equal(
      (
        mainSessionWorkflowResponse.body as {
          match?: {
            role?: string;
            taskId?: string | null;
            workflow?: { key?: string };
          } | null;
        }
      ).match?.taskId,
      null,
    );
    const mainSessionWorkflowKey =
      (
        mainSessionWorkflowResponse.body as {
          match?: {
            role?: string;
            taskId?: string | null;
            workflow?: { key?: string };
          } | null;
        }
      ).match?.workflow?.key ?? null;
    assert.equal(typeof mainSessionWorkflowKey, "string");
    assert.equal(
      listedWorkflowKeys.has(mainSessionWorkflowKey as string),
      true,
    );
    const taskSessionWorkflowResponse = await requestJson(
      server,
      `/api/plugins/codex-deck.workflow/routes/workflows/by-session/${encodeURIComponent(TASK_SESSION_ID)}`,
    );
    assert.equal(taskSessionWorkflowResponse.status, 200);
    assert.equal(
      (
        taskSessionWorkflowResponse.body as {
          match?: {
            role?: string;
            taskId?: string | null;
            workflow?: { key?: string };
          } | null;
        }
      ).match?.role,
      "task",
    );
    assert.equal(
      (
        taskSessionWorkflowResponse.body as {
          match?: {
            role?: string;
            taskId?: string | null;
            workflow?: { key?: string };
          } | null;
        }
      ).match?.taskId,
      "task-a",
    );

    const bindResponse = await requestJson(
      server,
      `/api/plugins/codex-deck.workflow/routes/workflows/${encodeURIComponent(workflowKey as string)}/bound-session`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ sessionId: "bound-session-1" }),
      },
    );
    assert.equal(bindResponse.status, 200);
    assert.equal(
      (bindResponse.body as { command?: string }).command,
      "bind-session",
    );

    const reboundDetailResponse = await requestJson(
      server,
      `/api/plugins/codex-deck.workflow/routes/workflows/${encodeURIComponent(workflowKey as string)}`,
    );
    assert.equal(reboundDetailResponse.status, 200);
    assert.equal(
      (reboundDetailResponse.body as { boundSessionId?: string | null })
        .boundSessionId,
      "bound-session-1",
    );

    const reboundWorkflowText = await readFile(workflowPath, "utf-8");
    assert.equal(
      (
        JSON.parse(reboundWorkflowText) as {
          workflow?: { boundSession?: string | null };
        }
      ).workflow?.boundSession,
      "bound-session-1",
    );
    const reboundRegistryText = await readFile(registryPath, "utf-8");
    assert.equal(
      (
        JSON.parse(reboundRegistryText) as {
          workflow?: { boundSession?: string | null };
        }
      ).workflow?.boundSession,
      "bound-session-1",
    );
    const reboundBoundSessionIndexText = await readFile(
      boundSessionIndexPath,
      "utf-8",
    );
    const reboundBoundSessionIndex = JSON.parse(
      reboundBoundSessionIndexText,
    ) as {
      sessionId: string;
      type: string;
      workflowKey: string;
      workflowId: string;
      workflowTitle: string;
      workflowPath: string;
      projectRoot: string;
      taskId: string | null;
      updatedAt: string | null;
    };
    assert.deepEqual(
      {
        ...reboundBoundSessionIndex,
        workflowPath: await realpath(reboundBoundSessionIndex.workflowPath),
        projectRoot: await realpath(reboundBoundSessionIndex.projectRoot),
      },
      {
        sessionId: "bound-session-1",
        type: "bound",
        workflowKey,
        workflowId: "demo-flow",
        workflowTitle: "Demo Flow",
        workflowPath: await realpath(workflowPath),
        projectRoot: await realpath(projectDir),
        taskId: null,
        updatedAt: "2026-03-25T00:05:00Z",
      },
    );
    await assertSamePath(reboundBoundSessionIndex.workflowPath, workflowPath);
    await assertSamePath(reboundBoundSessionIndex.projectRoot, projectDir);
    const reboundMainSessionIndexText = await readFile(
      mainSessionIndexPath,
      "utf-8",
    );
    assert.equal(
      (
        JSON.parse(reboundMainSessionIndexText) as {
          type?: string;
          workflowKey?: string;
        }
      ).type,
      "scheduler",
    );
    assert.equal(
      (
        JSON.parse(reboundMainSessionIndexText) as {
          type?: string;
          workflowKey?: string;
        }
      ).workflowKey,
      workflowKey,
    );
    const boundSessionWorkflowResponse = await requestJson(
      server,
      "/api/plugins/codex-deck.workflow/routes/workflows/by-session/bound-session-1",
    );
    assert.equal(boundSessionWorkflowResponse.status, 200);
    assert.equal(
      (
        boundSessionWorkflowResponse.body as {
          match?: {
            role?: string;
            taskId?: string | null;
          } | null;
        }
      ).match?.role,
      "bound",
    );
    assert.equal(
      (
        boundSessionWorkflowResponse.body as {
          match?: {
            role?: string;
            taskId?: string | null;
          } | null;
        }
      ).match?.taskId,
      null,
    );
    const missingSessionWorkflowResponse = await requestJson(
      server,
      "/api/plugins/codex-deck.workflow/routes/workflows/by-session/missing-session",
    );
    assert.equal(missingSessionWorkflowResponse.status, 200);
    assert.equal(
      (
        missingSessionWorkflowResponse.body as {
          match?: unknown;
        }
      ).match ?? null,
      null,
    );
    const sessionRolesResponse = await requestJson(
      server,
      "/api/plugins/codex-deck.workflow/routes/workflows/session-roles",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          sessionIds: [
            SESSION_ID,
            TASK_SESSION_ID,
            "bound-session-1",
            "missing",
          ],
        }),
      },
    );
    assert.equal(sessionRolesResponse.status, 200);
    assert.deepEqual(
      (
        sessionRolesResponse.body as {
          sessions?: Array<{
            sessionId?: string;
            role?: string;
            taskId?: string | null;
          }>;
        }
      ).sessions,
      [
        {
          sessionId: SESSION_ID,
          role: "scheduler",
          taskId: null,
        },
        {
          sessionId: TASK_SESSION_ID,
          role: "task",
          taskId: "task-a",
        },
        {
          sessionId: "bound-session-1",
          role: "bound",
          taskId: null,
        },
      ],
    );

    const clearBindResponse = await requestJson(
      server,
      `/api/plugins/codex-deck.workflow/routes/workflows/${encodeURIComponent(workflowKey as string)}/bound-session`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ sessionId: null }),
      },
    );
    assert.equal(clearBindResponse.status, 200);

    const clearedWorkflowText = await readFile(workflowPath, "utf-8");
    assert.equal(
      Object.prototype.hasOwnProperty.call(
        (
          JSON.parse(clearedWorkflowText) as {
            workflow?: Record<string, unknown>;
          }
        ).workflow ?? {},
        "boundSession",
      ),
      false,
    );
    const clearedRegistryText = await readFile(registryPath, "utf-8");
    assert.equal(
      Object.prototype.hasOwnProperty.call(
        (
          JSON.parse(clearedRegistryText) as {
            workflow?: Record<string, unknown>;
          }
        ).workflow ?? {},
        "boundSession",
      ),
      false,
    );
    assert.equal(
      await readFile(boundSessionIndexPath, "utf-8").catch(() => null),
      null,
    );
    assert.equal(
      (
        JSON.parse(await readFile(mainSessionIndexPath, "utf-8")) as {
          type?: string;
        }
      ).type,
      "scheduler",
    );

    const mainLogResponse = await requestJson(
      server,
      `/api/plugins/codex-deck.workflow/routes/workflows/${encodeURIComponent(workflowKey as string)}/log?scope=scheduler`,
    );
    assert.equal(mainLogResponse.status, 200);
    assert.equal(
      (mainLogResponse.body as { content?: string }).content,
      "main log\n",
    );

    const daemonStatusResponse = await requestJson(
      server,
      "/api/plugins/codex-deck.workflow/routes/workflows/daemon-status",
    );
    assert.equal(daemonStatusResponse.status, 200);
    assert.equal(
      (daemonStatusResponse.body as { state?: string }).state,
      "running",
    );

    if (hasWorkflowCommandTooling()) {
      const previewResponse = await requestJson(
        server,
        `/api/plugins/codex-deck.workflow/routes/workflows/${encodeURIComponent(workflowKey as string)}/merge-preview`,
        { method: "POST" },
      );
      assert.equal(
        previewResponse.status,
        200,
        JSON.stringify(previewResponse.body, null, 2),
      );
      assert.equal(
        (previewResponse.body as { command?: string }).command,
        "merge-preview",
      );
      assert.match(
        (previewResponse.body as { output?: string }).output ?? "",
        /preview target:/i,
      );
    }

    const deleteResponse = await requestJson(
      server,
      `/api/plugins/codex-deck.workflow/routes/workflows/${encodeURIComponent(workflowKey as string)}`,
      { method: "DELETE" },
    );
    assert.equal(
      deleteResponse.status,
      200,
      JSON.stringify(deleteResponse.body, null, 2),
    );
    assert.equal(
      (deleteResponse.body as { command?: string }).command,
      "delete",
    );
    assert.equal(await readFile(workflowPath, "utf-8").catch(() => null), null);
    assert.equal(
      await readFile(workflowLockPath, "utf-8").catch(() => null),
      null,
    );
    assert.equal(await readFile(registryPath, "utf-8").catch(() => null), null);
    assert.equal(
      await readFile(mainSessionIndexPath, "utf-8").catch(() => null),
      null,
    );
    assert.equal(
      await readFile(
        join(sessionIndexDir, `${TASK_SESSION_ID}.json`),
        "utf-8",
      ).catch(() => null),
      null,
    );
    assert.equal(
      await readFile(taskWorktreePath, "utf-8").catch(() => null),
      null,
    );
    assert.equal(
      execFileSync("git", ["branch", "--list", "flow/demo-flow/task-a"], {
        cwd: projectDir,
        stdio: "pipe",
      })
        .toString()
        .trim(),
      "",
    );
    assert.equal(
      execFileSync("git", ["branch", "--list", "flow/demo-flow/task-b"], {
        cwd: projectDir,
        stdio: "pipe",
      })
        .toString()
        .trim(),
      "",
    );
    assert.equal(
      execFileSync("git", ["branch", "--list", "flow/demo-flow/integration"], {
        cwd: projectDir,
        stdio: "pipe",
      })
        .toString()
        .trim(),
      "",
    );
    const deletedListResponse = await requestJson(
      server,
      "/api/plugins/codex-deck.workflow/routes/workflows",
    );
    assert.equal(deletedListResponse.status, 200);
    assert.deepEqual(
      (deletedListResponse.body as { workflows?: unknown[] }).workflows ?? [],
      [],
    );
  } finally {
    await server.stop();
    await cleanup();
  }
});

test("workflow list refreshes stale registry bound session from canonical workflow", async () => {
  const { rootDir, cleanup } = await createTempCodexDir(
    "server-workflows-stale-registry",
  );
  const previousCwd = process.cwd();
  const previousCodexHome = process.env.CODEX_HOME;
  const projectDir = join(rootDir, "repo");
  const workflowDir = join(projectDir, ".codex-deck");
  const workflowPath = join(workflowDir, "demo-flow.json");
  const registryDir = join(rootDir, "codex-deck", "workflows");
  const sessionIndexDir = join(registryDir, "session-index");
  const server = createServer({ port: 13020, codexDir: rootDir, open: false });

  try {
    await mkdir(workflowDir, { recursive: true });
    await mkdir(registryDir, { recursive: true });

    const workflowPayload = {
      workflow: {
        id: "demo-flow",
        title: "Demo Flow",
        createdAt: "2026-03-25T00:00:00Z",
        updatedAt: "2026-03-25T00:05:00Z",
        status: "completed",
        targetBranch: "main",
        projectRoot: projectDir,
        request: "test stale registry refresh",
        boundSession: "bound-session-from-canonical",
      },
      scheduler: {
        running: false,
        pendingTrigger: false,
        lastRunAt: "2026-03-25T00:05:00Z",
        lastSessionId: SESSION_ID,
        threadId: SESSION_ID,
        lastTurnStatus: "completed",
        lastReason: "manual",
      },
      settings: {
        codexHome: rootDir,
        maxParallel: 2,
        mergePolicy: "integration-branch",
      },
      tasks: [],
      history: [],
    };

    await writeFile(
      workflowPath,
      `${JSON.stringify(workflowPayload, null, 2)}\n`,
      "utf-8",
    );

    const staleRegistryPath = join(registryDir, "demo-key.json");
    await writeFile(
      staleRegistryPath,
      `${JSON.stringify(
        {
          key: "demo-key",
          workflowPath,
          workflow: {
            id: "demo-flow",
            title: "Demo Flow",
            status: "completed",
            projectRoot: projectDir,
            targetBranch: "main",
            updatedAt: "2026-03-25T00:05:00Z",
            createdAt: "2026-03-25T00:00:00Z",
            request: "test stale registry refresh",
          },
          scheduler: {
            running: false,
            pendingTrigger: false,
            lastSessionId: SESSION_ID,
            threadId: SESSION_ID,
            lastReason: "manual",
            lastRunAt: "2026-03-25T00:05:00Z",
            lastTurnStatus: "completed",
          },
          settings: {
            codexHome: rootDir,
            maxParallel: 2,
            mergePolicy: "integration-branch",
          },
          taskCounts: {
            total: 0,
            cancelled: 0,
            failed: 0,
            pending: 0,
            running: 0,
            success: 0,
          },
          recentOutcomes: [],
        },
        null,
        2,
      )}\n`,
      "utf-8",
    );

    process.env.CODEX_HOME = rootDir;
    process.chdir(projectDir);
    await mkdir(
      join(projectDir, ".claude", "skills", "codex-deck-flow", "scripts"),
      {
        recursive: true,
      },
    );
    await symlinkOrCopy(
      join(
        previousCwd,
        ".claude",
        "skills",
        "codex-deck-flow",
        "scripts",
        "run.sh",
      ),
      join(
        projectDir,
        ".claude",
        "skills",
        "codex-deck-flow",
        "scripts",
        "run.sh",
      ),
    );

    await loadStorage();

    const listResponse = await requestJson(
      server,
      "/api/plugins/codex-deck.workflow/routes/workflows",
    );
    assert.equal(listResponse.status, 200);
    assert.equal(
      (
        listResponse.body as {
          workflows?: Array<{ key?: string; boundSessionId?: string | null }>;
        }
      ).workflows?.[0]?.boundSessionId,
      "bound-session-from-canonical",
    );

    const detailResponse = await requestJson(
      server,
      "/api/plugins/codex-deck.workflow/routes/workflows/demo-key",
    );
    assert.equal(detailResponse.status, 200);
    assert.equal(
      (detailResponse.body as { boundSessionId?: string | null })
        .boundSessionId,
      "bound-session-from-canonical",
    );

    const refreshedRegistryText = await readFile(staleRegistryPath, "utf-8");
    assert.equal(
      (
        JSON.parse(refreshedRegistryText) as {
          workflow?: { boundSession?: string | null };
        }
      ).workflow?.boundSession,
      "bound-session-from-canonical",
    );
    assert.equal(
      (
        JSON.parse(
          await readFile(join(sessionIndexDir, `${SESSION_ID}.json`), "utf-8"),
        ) as {
          type?: string;
          workflowId?: string;
        }
      ).type,
      "scheduler",
    );
    assert.equal(
      (
        JSON.parse(
          await readFile(
            join(sessionIndexDir, "bound-session-from-canonical.json"),
            "utf-8",
          ),
        ) as {
          type?: string;
          workflowId?: string;
        }
      ).type,
      "bound",
    );
  } finally {
    process.chdir(previousCwd);
    if (previousCodexHome === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = previousCodexHome;
    }
    await server.stop();
    await cleanup();
  }
});

test("workflow delete route can remove bound, scheduler, and task sessions together", async () => {
  const { rootDir, sessionsDir, cleanup } = await createTempCodexDir(
    "server-workflow-delete-sessions",
  );
  const projectDir = join(rootDir, "repo");
  const workflowDir = join(projectDir, ".codex-deck");
  const workflowPath = join(workflowDir, "delete-flow.json");
  const registryDir = join(rootDir, "codex-deck", "workflows");
  const sessionIndexDir = join(registryDir, "session-index");
  const boundSessionId = "bound-session-1";
  const schedulerSessionId = "scheduler-session-1";
  const taskSessionId = "task-session-1";
  const server = createServer({ port: 13020, codexDir: rootDir, open: false });

  try {
    await mkdir(projectDir, { recursive: true });
    await mkdir(workflowDir, { recursive: true });
    await mkdir(sessionIndexDir, { recursive: true });
    await writeSessionFile(sessionsDir, `${boundSessionId}.jsonl`, [
      sessionMetaLine(boundSessionId, projectDir, Date.now()),
    ]);
    await writeSessionFile(sessionsDir, `${schedulerSessionId}.jsonl`, [
      sessionMetaLine(schedulerSessionId, projectDir, Date.now()),
    ]);
    await writeSessionFile(sessionsDir, `${taskSessionId}.jsonl`, [
      sessionMetaLine(taskSessionId, projectDir, Date.now()),
    ]);
    await writeFile(
      workflowPath,
      `${JSON.stringify(
        {
          workflow: {
            id: "delete-flow",
            title: "Delete Flow",
            status: "running",
            projectRoot: projectDir,
            updatedAt: "2026-03-25T00:05:00Z",
            createdAt: "2026-03-25T00:00:00Z",
            request: "Delete everything",
            boundSession: boundSessionId,
          },
          scheduler: {
            running: false,
            pendingTrigger: false,
            lastSessionId: schedulerSessionId,
            threadId: schedulerSessionId,
          },
          tasks: [
            {
              id: "task-a",
              name: "Task A",
              prompt: "Do task A",
              dependsOn: [],
              status: "success",
              sessionId: taskSessionId,
              branchName: "flow/delete-flow/task-a",
              worktreePath: null,
              baseCommit: null,
              resultCommit: null,
              startedAt: null,
              finishedAt: null,
              summary: null,
              failureReason: null,
              noOp: false,
              stopPending: false,
              runnerPid: null,
            },
          ],
          history: [],
          settings: {
            codexHome: rootDir,
            maxParallel: 1,
            mergePolicy: "integration-branch",
          },
        },
        null,
        2,
      )}\n`,
      "utf-8",
    );
    await writeFile(
      join(registryDir, "delete-flow.json"),
      `${JSON.stringify(
        {
          key: "delete-flow",
          workflowPath,
        },
        null,
        2,
      )}\n`,
      "utf-8",
    );

    await loadStorage();

    const deleteResponse = await requestJson(
      server,
      "/api/plugins/codex-deck.workflow/routes/workflows/delete-flow?deleteSessions=true",
      { method: "DELETE" },
    );
    assert.equal(deleteResponse.status, 200);
    assert.deepEqual(
      (deleteResponse.body as { deletedSessionIds?: string[] })
        .deletedSessionIds,
      [boundSessionId, schedulerSessionId, taskSessionId],
    );
    assert.equal(
      existsSync(join(sessionsDir, `${boundSessionId}.jsonl`)),
      false,
    );
    assert.equal(
      existsSync(join(sessionsDir, `${schedulerSessionId}.jsonl`)),
      false,
    );
    assert.equal(
      existsSync(join(sessionsDir, `${taskSessionId}.jsonl`)),
      false,
    );
  } finally {
    await server.stop();
    await cleanup();
  }
});

test("workflow session endpoints ignore malformed session index files for other projects", async () => {
  const { rootDir, cleanup } = await createTempCodexDir(
    "server-workflows-malformed-session-index",
  );
  const projectDir = await mkdtemp(join(tmpdir(), "workflow-project-"));
  const workflowDir = join(projectDir, ".codex-deck");
  const workflowPath = join(workflowDir, "demo-flow.json");
  const registryDir = join(rootDir, "codex-deck", "workflows");
  const sessionIndexDir = join(registryDir, "session-index");
  const sessionIndexPath = join(sessionIndexDir, "foreign-session.json");
  const previousCwd = process.cwd();
  const server = createServer({ port: 13001, codexDir: rootDir, open: false });

  try {
    await mkdir(workflowDir, { recursive: true });
    await mkdir(sessionIndexDir, { recursive: true });

    const workflowPayload = {
      workflow: {
        id: "demo-flow",
        title: "Demo Flow",
        status: "running",
        projectRoot: projectDir,
        targetBranch: "main",
        updatedAt: "2026-03-25T00:05:00Z",
        createdAt: "2026-03-25T00:00:00Z",
      },
      tasks: [],
      settings: {
        codexHome: rootDir,
      },
    };

    await writeFile(
      workflowPath,
      `${JSON.stringify(workflowPayload, null, 2)}\n`,
      "utf-8",
    );
    await writeFile(
      join(registryDir, "demo-key.json"),
      `${JSON.stringify(
        {
          key: "demo-key",
          workflowPath,
          workflow: workflowPayload.workflow,
          settings: workflowPayload.settings,
          sessionIndex: [],
          taskCounts: {
            total: 0,
            cancelled: 0,
            failed: 0,
            pending: 0,
            running: 0,
            success: 0,
          },
          recentOutcomes: [],
        },
        null,
        2,
      )}\n`,
      "utf-8",
    );
    await writeFile(sessionIndexPath, "{\n", "utf-8");

    process.chdir(previousCwd);

    const bySessionResponse = await requestJson(
      server,
      "/api/plugins/codex-deck.workflow/routes/workflows/by-session/foreign-session",
    );
    assert.equal(bySessionResponse.status, 200);
    assert.equal(
      (
        bySessionResponse.body as {
          match?: unknown;
        }
      ).match ?? null,
      null,
    );

    const sessionRolesResponse = await requestJson(
      server,
      "/api/plugins/codex-deck.workflow/routes/workflows/session-roles",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          sessionIds: ["foreign-session"],
        }),
      },
    );
    assert.equal(sessionRolesResponse.status, 200);
    assert.deepEqual(
      (
        sessionRolesResponse.body as {
          sessions?: Array<unknown>;
        }
      ).sessions ?? [],
      [],
    );
  } finally {
    process.chdir(previousCwd);
    await server.stop();
    await rm(projectDir, { recursive: true, force: true });
    await cleanup();
  }
});

test("workflow read routes tolerate unavailable backfill tooling", async () => {
  const { rootDir, cleanup } = await createTempCodexDir(
    "server-workflows-unavailable-backfill",
  );
  const projectDir = await mkdtemp(join(tmpdir(), "workflow-project-"));
  const workflowDir = join(projectDir, ".codex-deck");
  const workflowPath = join(workflowDir, "demo-flow.json");
  const registryDir = join(rootDir, "codex-deck", "workflows");
  const sessionIndexDir = join(registryDir, "session-index");
  const previousPythonBin = process.env.PYTHON_BIN;
  const sessionId = "bound-session-unavailable-backfill";
  const server = createServer({ port: 13023, codexDir: rootDir, open: false });

  try {
    await mkdir(workflowDir, { recursive: true });
    await mkdir(sessionIndexDir, { recursive: true });

    const workflowPayload = {
      workflow: {
        id: "demo-flow",
        title: "Demo Flow",
        status: "running",
        projectRoot: projectDir,
        targetBranch: "main",
        boundSession: sessionId,
        updatedAt: "2026-03-25T00:05:00Z",
        createdAt: "2026-03-25T00:00:00Z",
      },
      tasks: [],
      settings: {
        codexHome: rootDir,
      },
    };

    await writeFile(
      workflowPath,
      `${JSON.stringify(workflowPayload, null, 2)}\n`,
      "utf-8",
    );
    await writeFile(
      join(registryDir, "demo-key.json"),
      `${JSON.stringify(
        {
          key: "demo-key",
          workflowPath,
          workflow: workflowPayload.workflow,
          settings: workflowPayload.settings,
          sessionIndex: [
            {
              sessionId,
              type: "bound",
              taskId: null,
            },
          ],
          taskCounts: {
            total: 0,
            cancelled: 0,
            failed: 0,
            pending: 0,
            running: 0,
            success: 0,
          },
          recentOutcomes: [],
        },
        null,
        2,
      )}\n`,
      "utf-8",
    );
    await writeFile(
      join(sessionIndexDir, `${sessionId}.json`),
      `${JSON.stringify(
        {
          sessionId,
          type: "bound",
          workflowKey: "demo-key",
          workflowId: "demo-flow",
          workflowTitle: "Demo Flow",
          workflowPath,
          projectRoot: projectDir,
          taskId: null,
          updatedAt: "2026-03-25T00:05:00Z",
        },
        null,
        2,
      )}\n`,
      "utf-8",
    );

    process.env.PYTHON_BIN = "definitely-not-a-python-binary";

    const listResponse = await requestJson(
      server,
      "/api/plugins/codex-deck.workflow/routes/workflows",
    );
    assert.equal(listResponse.status, 200);
    assert.equal(
      (
        listResponse.body as {
          workflows?: Array<{ key?: string; boundSessionId?: string | null }>;
        }
      ).workflows?.[0]?.key,
      "demo-key",
    );
    assert.equal(
      (
        listResponse.body as {
          workflows?: Array<{ key?: string; boundSessionId?: string | null }>;
        }
      ).workflows?.[0]?.boundSessionId,
      sessionId,
    );

    const bySessionResponse = await requestJson(
      server,
      `/api/plugins/codex-deck.workflow/routes/workflows/by-session/${encodeURIComponent(sessionId)}`,
    );
    assert.equal(bySessionResponse.status, 200);
    assert.equal(
      (
        bySessionResponse.body as {
          match?: { workflow?: { key?: string } | null } | null;
        }
      ).match?.workflow?.key,
      "demo-key",
    );
  } finally {
    if (previousPythonBin === undefined) {
      delete process.env.PYTHON_BIN;
    } else {
      process.env.PYTHON_BIN = previousPythonBin;
    }
    await server.stop();
    await rm(projectDir, { recursive: true, force: true });
    await cleanup();
  }
});

test("workflow session index keeps the first workflow for a shared session", async () => {
  const { rootDir, cleanup } = await createTempCodexDir(
    "server-workflows-session-index-conflict",
  );
  const previousCwd = process.cwd();
  const previousCodexHome = process.env.CODEX_HOME;
  const projectDir = join(rootDir, "repo");
  const workflowDir = join(projectDir, ".codex-deck");
  const registryDir = join(rootDir, "codex-deck", "workflows");
  const sessionIndexDir = join(registryDir, "session-index");
  const server = createServer({ port: 13022, codexDir: rootDir, open: false });
  const sharedSessionId = "shared-session-1";

  try {
    await mkdir(workflowDir, { recursive: true });
    await mkdir(registryDir, { recursive: true });
    await writeFile(
      join(workflowDir, "a-flow.json"),
      `${JSON.stringify(
        {
          workflow: {
            id: "a-flow",
            title: "A Flow",
            createdAt: "2026-03-25T00:00:00Z",
            updatedAt: "2026-03-25T00:05:00Z",
            status: "running",
            targetBranch: "main",
            projectRoot: projectDir,
            request: "first flow",
          },
          scheduler: {
            running: false,
            pendingTrigger: false,
            lastRunAt: "2026-03-25T00:05:00Z",
            lastSessionId: sharedSessionId,
            threadId: sharedSessionId,
            lastTurnStatus: "completed",
            lastReason: "manual",
          },
          settings: {
            codexHome: rootDir,
            maxParallel: 1,
            mergePolicy: "integration-branch",
          },
          tasks: [],
          history: [],
        },
        null,
        2,
      )}\n`,
      "utf-8",
    );
    await writeFile(
      join(workflowDir, "b-flow.json"),
      `${JSON.stringify(
        {
          workflow: {
            id: "b-flow",
            title: "B Flow",
            createdAt: "2026-03-25T00:00:00Z",
            updatedAt: "2026-03-25T00:06:00Z",
            status: "running",
            targetBranch: "main",
            projectRoot: projectDir,
            request: "second flow",
          },
          scheduler: {
            running: false,
            pendingTrigger: false,
            lastRunAt: "2026-03-25T00:06:00Z",
            lastSessionId: sharedSessionId,
            threadId: sharedSessionId,
            lastTurnStatus: "completed",
            lastReason: "manual",
          },
          settings: {
            codexHome: rootDir,
            maxParallel: 1,
            mergePolicy: "integration-branch",
          },
          tasks: [],
          history: [],
        },
        null,
        2,
      )}\n`,
      "utf-8",
    );
    await writeFile(
      join(registryDir, "a-key.json"),
      `${JSON.stringify(
        {
          key: "a-key",
          workflowPath: join(workflowDir, "a-flow.json"),
          workflow: {
            id: "a-flow",
            title: "A Flow",
            createdAt: "2026-03-25T00:00:00Z",
            updatedAt: "2026-03-25T00:05:00Z",
            status: "running",
            targetBranch: "main",
            projectRoot: projectDir,
            request: "first flow",
          },
          settings: {
            codexHome: rootDir,
            maxParallel: 1,
            mergePolicy: "integration-branch",
          },
          sessionIndex: [],
          taskCounts: {
            total: 0,
            cancelled: 0,
            failed: 0,
            pending: 0,
            running: 0,
            success: 0,
          },
          recentOutcomes: [],
        },
        null,
        2,
      )}\n`,
      "utf-8",
    );
    await writeFile(
      join(registryDir, "b-key.json"),
      `${JSON.stringify(
        {
          key: "b-key",
          workflowPath: join(workflowDir, "b-flow.json"),
          workflow: {
            id: "b-flow",
            title: "B Flow",
            createdAt: "2026-03-25T00:00:00Z",
            updatedAt: "2026-03-25T00:06:00Z",
            status: "running",
            targetBranch: "main",
            projectRoot: projectDir,
            request: "second flow",
          },
          settings: {
            codexHome: rootDir,
            maxParallel: 1,
            mergePolicy: "integration-branch",
          },
          sessionIndex: [],
          taskCounts: {
            total: 0,
            cancelled: 0,
            failed: 0,
            pending: 0,
            running: 0,
            success: 0,
          },
          recentOutcomes: [],
        },
        null,
        2,
      )}\n`,
      "utf-8",
    );

    process.env.CODEX_HOME = rootDir;
    process.chdir(projectDir);
    await mkdir(
      join(projectDir, ".claude", "skills", "codex-deck-flow", "scripts"),
      {
        recursive: true,
      },
    );
    await symlinkOrCopy(
      join(
        previousCwd,
        ".claude",
        "skills",
        "codex-deck-flow",
        "scripts",
        "run.sh",
      ),
      join(
        projectDir,
        ".claude",
        "skills",
        "codex-deck-flow",
        "scripts",
        "run.sh",
      ),
    );

    await loadStorage();

    const listResponse = await requestJson(
      server,
      "/api/plugins/codex-deck.workflow/routes/workflows",
    );
    assert.equal(listResponse.status, 200);

    const sessionIndexText = await readFile(
      join(sessionIndexDir, `${sharedSessionId}.json`),
      "utf-8",
    );
    assert.equal(
      (
        JSON.parse(sessionIndexText) as {
          workflowId?: string;
          workflowTitle?: string;
        }
      ).workflowId,
      "a-flow",
    );
    assert.equal(
      (
        JSON.parse(sessionIndexText) as {
          workflowId?: string;
          workflowTitle?: string;
        }
      ).workflowTitle,
      "A Flow",
    );
  } finally {
    process.chdir(previousCwd);
    if (previousCodexHome === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = previousCodexHome;
    }
    await server.stop();
    await cleanup();
  }
});

test("workflow routes stay available to the CLI internal proxy in remote mode", async () => {
  const { rootDir, cleanup } = await createTempCodexDir(
    "server-workflows-remote-proxy",
  );
  const previousCodexHome = process.env.CODEX_HOME;
  const projectDir = join(rootDir, "repo");
  const workflowDir = join(projectDir, ".codex-deck");
  const workflowPath = join(workflowDir, "demo-flow.json");
  const registryDir = join(rootDir, "codex-deck", "workflows");
  const proxyAccessToken = "remote-proxy-token";
  const server = createServer({
    port: 13021,
    codexDir: rootDir,
    open: false,
    remoteServerUrl: "https://server.example.com",
    remoteProxyAccessToken: proxyAccessToken,
  });

  try {
    await mkdir(workflowDir, { recursive: true });
    await mkdir(registryDir, { recursive: true });
    await writeFile(
      workflowPath,
      `${JSON.stringify(
        {
          workflow: {
            id: "demo-flow",
            title: "Demo Flow",
            createdAt: "2026-03-25T00:00:00Z",
            updatedAt: "2026-03-25T00:05:00Z",
            status: "running",
            targetBranch: "main",
            projectRoot: projectDir,
            request: "remote workflow proxy test",
          },
          scheduler: {
            running: true,
            pendingTrigger: false,
          },
          settings: {
            codexHome: rootDir,
            maxParallel: 1,
            mergePolicy: "integration-branch",
          },
          tasks: [],
          history: [],
        },
        null,
        2,
      )}\n`,
      "utf-8",
    );
    await writeFile(
      join(registryDir, "demo-key.json"),
      `${JSON.stringify(
        {
          key: "demo-key",
          workflowPath,
          workflow: {
            id: "demo-flow",
            title: "Demo Flow",
            status: "running",
            projectRoot: projectDir,
            targetBranch: "main",
            updatedAt: "2026-03-25T00:05:00Z",
            createdAt: "2026-03-25T00:00:00Z",
            request: "remote workflow proxy test",
          },
          scheduler: {
            running: true,
            pendingTrigger: false,
          },
          settings: {
            codexHome: rootDir,
            maxParallel: 1,
            mergePolicy: "integration-branch",
          },
          taskCounts: {
            total: 0,
            cancelled: 0,
            failed: 0,
            pending: 0,
            running: 0,
            success: 0,
          },
          recentOutcomes: [],
        },
        null,
        2,
      )}\n`,
      "utf-8",
    );

    process.env.CODEX_HOME = rootDir;
    await loadStorage();

    const directResponse = await requestJson(
      server,
      "/api/plugins/codex-deck.workflow/routes/workflows",
    );
    assert.equal(directResponse.status, 501);
    assert.equal(
      (directResponse.body as { error?: string }).error,
      "Workflow pane is unavailable in remote mode.",
    );

    const proxiedResponse = await requestJson(
      server,
      "/api/plugins/codex-deck.workflow/routes/workflows",
      {
        headers: {
          [INTERNAL_REMOTE_PROXY_ACCESS_HEADER]: proxyAccessToken,
        },
      },
    );
    assert.equal(proxiedResponse.status, 200);
    assert.equal(
      (
        proxiedResponse.body as {
          workflows?: Array<{ key?: string; title?: string }>;
        }
      ).workflows?.[0]?.key,
      "demo-key",
    );
    assert.equal(
      (
        proxiedResponse.body as {
          workflows?: Array<{ key?: string; title?: string }>;
        }
      ).workflows?.[0]?.title,
      "Demo Flow",
    );

    const proxiedDetailResponse = await requestJson(
      server,
      "/api/plugins/codex-deck.workflow/routes/workflows/demo-key",
      {
        headers: {
          [INTERNAL_REMOTE_PROXY_ACCESS_HEADER]: proxyAccessToken,
        },
      },
    );
    assert.equal(proxiedDetailResponse.status, 200);
    assert.equal(
      (proxiedDetailResponse.body as { summary?: { id?: string } }).summary?.id,
      "demo-flow",
    );
  } finally {
    if (previousCodexHome === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = previousCodexHome;
    }
    await server.stop();
    await cleanup();
  }
});

test("server file-tree and file-content endpoints return project files safely", async () => {
  const { rootDir, sessionsDir, cleanup } =
    await createTempCodexDir("server-file-tree");
  const server = createServer({ port: 13004, codexDir: rootDir, open: false });
  const projectDir = join(rootDir, "repo");
  const linked = join(rootDir, "outside #1.txt").replaceAll("\\", "/");
  const other = join(rootDir, "other.txt").replaceAll("\\", "/");
  const image = join(projectDir, "diagram.png").replaceAll("\\", "/");
  const alias = join(rootDir, "alias.png").replaceAll("\\", "/");
  const unlinked = join(rootDir, "other.png").replaceAll("\\", "/");
  const workflowKey = "workflow-file-tree";
  const workflowPath = join(projectDir, ".codex-deck", `${workflowKey}.json`);
  const workflowRegistryPath = join(
    rootDir,
    "codex-deck",
    "workflows",
    `${workflowKey}.json`,
  );

  try {
    await mkdir(join(projectDir, "src"), { recursive: true });
    await mkdir(join(projectDir, ".git"), { recursive: true });
    await mkdir(join(projectDir, ".codex-deck"), { recursive: true });
    await mkdir(join(rootDir, "codex-deck", "workflows"), { recursive: true });
    await writeFile(join(projectDir, "src", "app.ts"), "export const n = 1;\n");
    await writeFile(join(projectDir, "README.md"), "# hello\n");
    await writeFile(linked, "page one\n".repeat(1000) + "page two\n");
    await writeFile(other, "unlinked");
    await writeFile(
      join(projectDir, "src", "large.ts"),
      "const a = 1;\n".repeat(30000),
    );
    await writeFile(
      join(projectDir, "src", "long-line.ts"),
      `${"x".repeat(10001)}\n`,
    );
    await writeFile(
      image,
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO2pWuoAAAAASUVORK5CYII=",
        "base64",
      ),
    );
    if (process.platform !== "win32") await symlink(other, alias);
    await writeFile(
      join(projectDir, "guide.pdf"),
      Buffer.from(
        "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n",
        "utf-8",
      ),
    );
    await writeFile(join(projectDir, ".git", "config"), "[core]\n");
    await writeFile(
      join(projectDir, "bin.dat"),
      Buffer.from([0, 255, 1, 2, 3, 4]),
    );
    await writeFile(
      workflowPath,
      JSON.stringify(
        {
          workflow: {
            id: "workflow-file-tree",
            title: "Workflow File Tree",
            status: "draft",
            projectRoot: projectDir,
          },
          settings: {
            codexHome: rootDir,
          },
          scheduler: { lastReason: `[Result](${pathToFileURL(linked).href})` },
          tasks: [],
          history: [],
        },
        null,
        2,
      ),
      "utf-8",
    );
    await writeFile(
      workflowRegistryPath,
      JSON.stringify(
        {
          key: workflowKey,
          workflowPath,
        },
        null,
        2,
      ),
      "utf-8",
    );

    await writeSessionFile(sessionsDir, `${SESSION_ID}.jsonl`, [
      sessionMetaLine(SESSION_ID, projectDir, Date.now()),
      responseItemMessageLine("user", "tree please"),
      responseItemMessageLine(
        "assistant",
        [
          `[Result][ref]\n\n[ref]: ${pathToFileURL(linked).href}#L1001`,
          `![Image](${pathToFileURL(image).href})`,
          `![Not an image](${other}) and ![Alias](${alias})`,
          `\`![Example](${unlinked})\`\n\n[unused]: ${unlinked}`,
        ].join("\n\n"),
      ),
    ]);

    await loadStorage();

    const fileTree = await requestJson(
      server,
      `/api/sessions/${SESSION_ID}/file-tree`,
    );
    assert.equal(fileTree.status, 200);
    const files = (fileTree.body as { files?: string[] }).files ?? [];
    assert.equal(files.includes("src/app.ts"), true);
    assert.equal(files.includes("README.md"), true);
    assert.equal(
      files.some((path) => path.startsWith(".git/")),
      false,
    );

    const fileContent = await requestJson(
      server,
      `/api/sessions/${SESSION_ID}/file-content?path=${encodeURIComponent("src/app.ts")}`,
    );
    assert.equal(fileContent.status, 200);
    assert.equal(
      (fileContent.body as { content?: string }).content,
      "export const n = 1;\n",
    );
    assert.equal((fileContent.body as { page?: number }).page, 1);
    assert.equal((fileContent.body as { totalPages?: number }).totalPages, 1);
    assert.equal(
      (fileContent.body as { paginationMode?: string }).paginationMode,
      "lines",
    );
    assert.equal((fileContent.body as { lineStart?: number }).lineStart, 1);
    assert.equal((fileContent.body as { lineEnd?: number }).lineEnd, 1);
    assert.equal((fileContent.body as { isBinary?: boolean }).isBinary, false);
    assert.equal(
      (fileContent.body as { previewKind?: string | null }).previewKind,
      null,
    );

    const fileSearch = await requestJson(
      server,
      `/api/sessions/${SESSION_ID}/file-search?query=app&limit=5`,
    );
    assert.equal(fileSearch.status, 200);
    assert.deepEqual((fileSearch.body as { files?: string[] }).files, [
      "src/app.ts",
    ]);

    const binaryContent = await requestJson(
      server,
      `/api/sessions/${SESSION_ID}/file-content?path=${encodeURIComponent("bin.dat")}`,
    );
    assert.equal(binaryContent.status, 200);
    assert.equal((binaryContent.body as { isBinary?: boolean }).isBinary, true);
    assert.equal((binaryContent.body as { page?: number }).page, 1);
    assert.equal((binaryContent.body as { totalPages?: number }).totalPages, 1);
    assert.equal(
      (binaryContent.body as { paginationMode?: string }).paginationMode,
      "bytes",
    );
    assert.equal(
      (binaryContent.body as { previewKind?: string | null }).previewKind,
      null,
    );

    const imageContent = await requestJson(
      server,
      `/api/sessions/${SESSION_ID}/file-content?path=${encodeURIComponent("diagram.png")}`,
    );
    assert.equal(imageContent.status, 200);
    assert.equal((imageContent.body as { isBinary?: boolean }).isBinary, true);
    assert.equal(
      (imageContent.body as { previewKind?: string | null }).previewKind,
      "image",
    );
    assert.equal(
      (imageContent.body as { previewMediaType?: string | null })
        .previewMediaType,
      "image/png",
    );
    assert.equal(
      (
        imageContent.body as {
          previewDataUrl?: string | null;
        }
      ).previewDataUrl?.startsWith("data:image/png;base64,"),
      true,
    );

    const pdfContent = await requestJson(
      server,
      `/api/sessions/${SESSION_ID}/file-content?path=${encodeURIComponent("guide.pdf")}`,
    );
    assert.equal(pdfContent.status, 200);
    assert.equal((pdfContent.body as { isBinary?: boolean }).isBinary, true);
    assert.equal(
      (pdfContent.body as { previewKind?: string | null }).previewKind,
      "pdf",
    );
    assert.equal(
      (pdfContent.body as { previewMediaType?: string | null })
        .previewMediaType,
      "application/pdf",
    );
    assert.equal(
      (
        pdfContent.body as {
          previewDataUrl?: string | null;
        }
      ).previewDataUrl?.startsWith("data:application/pdf;base64,"),
      true,
    );

    const traversal = await requestJson(
      server,
      `/api/sessions/${SESSION_ID}/file-content?path=${encodeURIComponent("../secret.txt")}`,
    );
    assert.equal(traversal.status, 400);

    const readImage = (linkedPath: string) =>
      requestJson(
        server,
        `/api/sessions/${SESSION_ID}/file-content?${new URLSearchParams({ linkedPath })}`,
      );
    const preview = await readImage(image);
    assert.equal(preview.status, 200);
    assert.equal(
      (preview.body as SessionFileContentResponse).previewDataUrl,
      (imageContent.body as SessionFileContentResponse).previewDataUrl,
    );
    assert.equal((await readImage(unlinked)).status, 403);
    if (process.platform !== "win32")
      assert.equal((await readImage(alias)).status, 403);

    for (const scope of [
      `sessions/${SESSION_ID}`,
      `workflow-project/${workflowKey}`,
    ]) {
      const read = (params: Record<string, string>) =>
        requestJson(
          server,
          `/api/${scope}/file-content?${new URLSearchParams(params)}`,
        );
      const preview = await read({ linkedPath: linked, page: "2" });
      assert.equal(preview.status, 200);
      const body = preview.body as SessionFileContentResponse;
      assert.equal(body.path, linked);
      assert.equal(body.projectPath, projectDir);
      assert.equal(body.page, 2);
      assert.equal(body.content, "page two\n");
      assert.equal((await read({ path: linked })).status, 400);
      assert.equal((await read({ linkedPath: other })).status, 403);
      assert.equal((await read({ linkedPath: "../other.txt" })).status, 400);
      assert.equal(
        (await read({ linkedPath: linked, path: "README.md" })).status,
        400,
      );
      assert.equal(
        (await read({ linkedPath: join(projectDir, ".git", "config") })).status,
        403,
      );
    }

    const pagedContent = await requestJson(
      server,
      `/api/sessions/${SESSION_ID}/file-content?path=${encodeURIComponent("src/large.ts")}&page=2`,
    );
    assert.equal(pagedContent.status, 200);
    assert.equal((pagedContent.body as { page?: number }).page, 2);
    assert.equal(
      ((pagedContent.body as { totalPages?: number }).totalPages ?? 0) > 1,
      true,
    );
    assert.equal(
      (pagedContent.body as { paginationMode?: string }).paginationMode,
      "lines",
    );
    assert.equal((pagedContent.body as { lineStart?: number }).lineStart, 1001);
    assert.equal((pagedContent.body as { lineEnd?: number }).lineEnd, 2000);

    const longLineContent = await requestJson(
      server,
      `/api/sessions/${SESSION_ID}/file-content?path=${encodeURIComponent("src/long-line.ts")}`,
    );
    assert.equal(longLineContent.status, 200);
    assert.equal(
      (longLineContent.body as { paginationMode?: string }).paginationMode,
      "bytes",
    );
    assert.equal(
      (longLineContent.body as { lineStart?: number | null }).lineStart,
      null,
    );
    assert.equal(
      (longLineContent.body as { lineEnd?: number | null }).lineEnd,
      null,
    );

    const workflowTree = await requestJson(
      server,
      `/api/workflow-project/${workflowKey}/file-tree/nodes?dir=&cursor=0&limit=200`,
    );
    assert.equal(workflowTree.status, 200);
    const workflowNodes =
      (workflowTree.body as { nodes?: Array<{ path?: string }> }).nodes ?? [];
    assert.equal(
      workflowNodes.some((node) => node.path === "src"),
      true,
    );

    const workflowSrcTree = await requestJson(
      server,
      `/api/workflow-project/${workflowKey}/file-tree/nodes?dir=${encodeURIComponent("src")}&cursor=0&limit=200`,
    );
    assert.equal(workflowSrcTree.status, 200);
    const workflowSrcNodes =
      (workflowSrcTree.body as { nodes?: Array<{ path?: string }> }).nodes ??
      [];
    assert.equal(
      workflowSrcNodes.some((node) => node.path === "src/app.ts"),
      true,
    );

    const workflowContent = await requestJson(
      server,
      `/api/workflow-project/${workflowKey}/file-content?path=${encodeURIComponent("src/app.ts")}`,
    );
    assert.equal(workflowContent.status, 200);
    assert.equal(
      (workflowContent.body as { content?: string }).content,
      "export const n = 1;\n",
    );

    const workflowLastTurnDiff = await requestJson(
      server,
      `/api/workflow-project/${workflowKey}/diff?mode=last-turn`,
    );
    assert.equal(workflowLastTurnDiff.status, 200);
    assert.equal(
      (workflowLastTurnDiff.body as { unavailableReason?: string })
        .unavailableReason,
      "Last-turn diff is unavailable without a session.",
    );
  } finally {
    await server.stop();
    await cleanup();
  }
});

test("server file routes resolve project path from thread summary before session indexing", async () => {
  const { rootDir, cleanup } = await createTempCodexDir(
    "server-file-tree-summary-fallback",
  );
  const server = createServer({ port: 13018, codexDir: rootDir, open: false });
  const projectDir = join(rootDir, "repo-fallback");
  const threadId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";

  const mockClient: CodexAppServerClientFacade = {
    listModels: async () => [],
    listCollaborationModes: async () => [],
    createThread: async () => threadId,
    getThreadSummary: async (requestedThreadId: string) => {
      if (requestedThreadId !== threadId) {
        throw new Error("thread not found");
      }
      return {
        threadId,
        name: "Fallback Thread",
        preview: "fallback preview",
        cwd: projectDir,
        agentNickname: null,
        agentRole: null,
        status: "active",
        updatedAt: Date.now(),
      };
    },
    sendMessage: async () => ({ turnId: null }),
    getThreadState: async () => ({
      threadId,
      activeTurnId: null,
      isGenerating: false,
      requestedTurnId: null,
      requestedTurnStatus: null,
    }),
    getLastTurnDiff: async () => ({
      threadId,
      turnId: null,
      files: [],
    }),
    interruptThread: async () => undefined,
    listPendingUserInputRequests: () => [],
    submitUserInput: async () => undefined,
  };

  try {
    await mkdir(join(projectDir, "src"), { recursive: true });
    await writeFile(
      join(projectDir, "src", "index.ts"),
      "export const v = 1;\n",
    );

    await loadStorage();
    setCodexAppServerClientForTests(mockClient);

    const fileTree = await requestJson(
      server,
      `/api/sessions/${threadId}/file-tree`,
    );
    assert.equal(fileTree.status, 200);
    const files = (fileTree.body as { files?: string[] }).files ?? [];
    assert.equal(files.includes("src/index.ts"), true);

    const fileContent = await requestJson(
      server,
      `/api/sessions/${threadId}/file-content?path=${encodeURIComponent("src/index.ts")}`,
    );
    assert.equal(fileContent.status, 200);
    assert.equal(
      (fileContent.body as { content?: string }).content,
      "export const v = 1;\n",
    );
  } finally {
    setCodexAppServerClientForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("terminal routes return snapshot, control responses, and stream events", async () => {
  const { rootDir, cleanup } = await createTempCodexDir("server-terminal");
  const server = createServer({ port: 13015, codexDir: rootDir, open: false });

  let running = false;
  let seq = 3;
  let output = "boot line\\n";
  let writeInputCalls = 0;
  let resizeCalls = 0;
  let restartCalls = 0;
  let closeCalls = 0;
  let writeOwnerId: string | null = null;
  let terminalCreated = false;
  const terminalId = "terminal-1";

  const makeSnapshot = () => ({
    id: terminalId,
    terminalId,
    running,
    cwd: "/repo/app",
    shell: "zsh",
    output,
    seq,
    writeOwnerId,
  });

  const manager: LocalTerminalManager = {
    listTerminals: () =>
      terminalCreated
        ? [
            {
              id: terminalId,
              terminalId,
              display: "app",
              firstCommand: null,
              timestamp: 1,
              project: "/repo/app",
              projectName: "app",
              cwd: "/repo/app",
              shell: "zsh",
              running,
            },
          ]
        : [],
    createTerminal: () => {
      terminalCreated = true;
      running = true;
      seq += 1;
      return makeSnapshot();
    },
    closeTerminal: async (requestedTerminalId: string) => {
      if (requestedTerminalId !== terminalId || !terminalCreated) {
        return false;
      }
      closeCalls += 1;
      terminalCreated = false;
      running = false;
      writeOwnerId = null;
      return true;
    },
    getSnapshot: (requestedTerminalId: string) =>
      terminalCreated && requestedTerminalId === terminalId
        ? makeSnapshot()
        : null,
    writeInput: (requestedTerminalId: string, _input: string) => {
      if (requestedTerminalId !== terminalId || !terminalCreated) {
        return;
      }
      writeInputCalls += 1;
      seq += 1;
    },
    resize: (requestedTerminalId: string, _cols: number, _rows: number) => {
      if (requestedTerminalId !== terminalId || !terminalCreated) {
        return;
      }
      resizeCalls += 1;
      seq += 1;
    },
    interrupt: () => undefined,
    restart: (requestedTerminalId: string) => {
      if (requestedTerminalId !== terminalId || !terminalCreated) {
        return null;
      }
      restartCalls += 1;
      running = true;
      output = "";
      seq += 1;
      return makeSnapshot();
    },
    getEventsSince: (requestedTerminalId: string, fromSeq: number) =>
      requestedTerminalId !== terminalId || !terminalCreated
        ? null
        : {
            events:
              fromSeq <= 0
                ? [
                    {
                      terminalId,
                      seq: 2,
                      type: "output" as const,
                      chunk: "history\\n",
                    },
                  ]
                : fromSeq === 999
                  ? []
                  : [],
            requiresReset: fromSeq === 999,
          },
    subscribeTerminal: () => () => undefined,
    subscribeTerminals: () => () => undefined,
    dispose: async () => undefined,
    getWriteOwnerId: (requestedTerminalId: string) =>
      requestedTerminalId === terminalId && terminalCreated
        ? writeOwnerId
        : null,
    claimWrite: (requestedTerminalId: string, clientId: string) => {
      if (requestedTerminalId !== terminalId || !terminalCreated) {
        return;
      }
      writeOwnerId = clientId;
    },
    releaseWrite: (requestedTerminalId: string, clientId: string) => {
      if (
        requestedTerminalId === terminalId &&
        terminalCreated &&
        writeOwnerId === clientId
      ) {
        writeOwnerId = null;
      }
    },
    isWriteOwner: (requestedTerminalId: string, clientId: string) =>
      requestedTerminalId === terminalId && writeOwnerId === clientId,
    consumeFrozenBlock: async () => null,
  };

  try {
    setLocalTerminalManagerForTests(manager);
    await loadStorage();

    const initialList = await requestJson(
      server,
      "/api/plugins/codex-deck.terminal/routes/terminals",
    );
    assert.equal(initialList.status, 200);
    assert.deepEqual(initialList.body, { terminals: [] });

    const started = await requestJson(
      server,
      "/api/plugins/codex-deck.terminal/routes/terminals",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: "/repo/app" }),
      },
    );
    assert.equal(started.status, 200);
    assert.equal(
      (started.body as { terminalId?: string }).terminalId,
      terminalId,
    );

    const inputMissing = await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/input`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      },
    );
    assert.equal(inputMissing.status, 400);

    const inputResponse = await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/input`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ input: "pwd\\n" }),
      },
    );
    assert.equal(inputResponse.status, 200);
    assert.equal(writeInputCalls, 1);
    assert.equal((inputResponse.body as { startSeq?: number }).startSeq, 4);
    assert.equal(
      (inputResponse.body as { startOffset?: number }).startOffset,
      "boot line\\n".length,
    );

    const resizeInvalid = await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/resize`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cols: 1, rows: 20 }),
      },
    );
    assert.equal(resizeInvalid.status, 400);

    const resizeResponse = await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/resize`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cols: 120, rows: 40 }),
      },
    );
    assert.equal(resizeResponse.status, 403);
    assert.equal(resizeCalls, 0);

    const restartResponse = await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/restart`,
      {
        method: "POST",
      },
    );
    assert.equal(restartResponse.status, 200);
    assert.equal((restartResponse.body as { output?: string }).output, "");
    assert.equal(restartCalls, 1);

    const invalidStream = await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/stream?fromSeq=-1`,
    );
    assert.equal(invalidStream.status, 400);

    const invalidEvents = await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/events?fromSeq=-1`,
    );
    assert.equal(invalidEvents.status, 400);

    const invalidEventsWait = await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/events?fromSeq=0&waitMs=-1`,
    );
    assert.equal(invalidEventsWait.status, 400);

    const eventBatch = await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/events?fromSeq=0`,
    );
    assert.equal(eventBatch.status, 200);
    assert.deepEqual(eventBatch.body, {
      events: [{ terminalId, seq: 2, type: "output", chunk: "history\\n" }],
      requiresReset: false,
      snapshot: null,
      bootstrap: null,
    });

    const resetBatch = await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/events?fromSeq=999`,
    );
    assert.equal(resetBatch.status, 200);
    assert.deepEqual(resetBatch.body, {
      events: [],
      requiresReset: true,
      snapshot: {
        id: terminalId,
        terminalId,
        running,
        cwd: "/repo/app",
        shell: "zsh",
        output,
        seq,
        writeOwnerId,
      },
      bootstrap: null,
    });

    const claimResponse = await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/claim-write`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientId: "client-a" }),
      },
    );
    assert.equal(claimResponse.status, 200);
    assert.equal(
      (claimResponse.body as { writeOwnerId?: string | null }).writeOwnerId,
      "client-a",
    );

    const blockedInput = await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/input?clientId=client-b`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ input: "blocked\\n" }),
      },
    );
    assert.equal(blockedInput.status, 403);

    const blockedResize = await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/resize?clientId=client-b`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cols: 120, rows: 40 }),
      },
    );
    assert.equal(blockedResize.status, 403);

    const ownerResize = await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/resize?clientId=client-a`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cols: 120, rows: 40 }),
      },
    );
    assert.equal(ownerResize.status, 200);
    assert.equal(resizeCalls, 1);

    const blockedRestart = await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/restart?clientId=client-b`,
      { method: "POST" },
    );
    assert.equal(blockedRestart.status, 403);

    const ownerInput = await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/input?clientId=client-a`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ input: "allowed\\n" }),
      },
    );
    assert.equal(ownerInput.status, 200);

    const releaseResponse = await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/release-write`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientId: "client-a" }),
      },
    );
    assert.equal(releaseResponse.status, 200);
    assert.equal(
      (releaseResponse.body as { writeOwnerId?: string | null }).writeOwnerId,
      null,
    );

    const afterReleaseInput = await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/input?clientId=client-b`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ input: "now allowed\\n" }),
      },
    );
    assert.equal(afterReleaseInput.status, 200);

    const closeResponse = await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}`,
      { method: "DELETE" },
    );
    assert.equal(closeResponse.status, 200);
    assert.deepEqual(closeResponse.body, {
      ok: true,
      deletedSessionIds: [],
    });
    assert.equal(closeCalls, 1);
  } finally {
    setLocalTerminalManagerForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("terminal binding routes persist bindings and expose terminal session roles", async () => {
  const { rootDir, cleanup } = await createTempCodexDir(
    "server-terminal-binding",
  );
  const server = createServer({ port: 13016, codexDir: rootDir, open: false });

  const terminalId = "terminal-binding-1";
  let terminalExists = true;

  const manager: LocalTerminalManager = {
    listTerminals: () =>
      terminalExists
        ? [
            {
              id: terminalId,
              terminalId,
              display: "repo",
              firstCommand: null,
              timestamp: 1,
              project: "/repo/app",
              projectName: "app",
              cwd: "/repo/app",
              shell: "zsh",
              running: true,
            },
          ]
        : [],
    createTerminal: () => ({
      id: terminalId,
      terminalId,
      running: true,
      cwd: "/repo/app",
      shell: "zsh",
      output: "",
      seq: 1,
      writeOwnerId: null,
    }),
    closeTerminal: async (requestedTerminalId: string) => {
      if (requestedTerminalId !== terminalId || !terminalExists) {
        return false;
      }
      terminalExists = false;
      return true;
    },
    getSnapshot: (requestedTerminalId: string) =>
      requestedTerminalId === terminalId && terminalExists
        ? {
            id: terminalId,
            terminalId,
            running: true,
            cwd: "/repo/app",
            shell: "zsh",
            output: "",
            seq: 1,
            writeOwnerId: null,
          }
        : null,
    restart: () => null,
    writeInput: () => undefined,
    resize: () => undefined,
    interrupt: () => undefined,
    getEventsSince: () => ({ events: [], requiresReset: false }),
    subscribeTerminal: () => () => undefined,
    subscribeTerminals: () => () => undefined,
    dispose: async () => undefined,
    getWriteOwnerId: () => null,
    claimWrite: () => undefined,
    releaseWrite: () => undefined,
    isWriteOwner: () => false,
    consumeFrozenBlock: async () => null,
  };

  const workflowSessionId = "workflow-session-1";
  const terminalSessionId = "terminal-session-1";

  try {
    setLocalTerminalManagerForTests(manager);
    await loadStorage();

    const bindResponse = await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/binding`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: terminalSessionId }),
      },
    );
    assert.equal(bindResponse.status, 200);
    assert.equal(
      (bindResponse.body as { boundSessionId?: string | null }).boundSessionId,
      terminalSessionId,
    );

    const listResponse = await requestJson(
      server,
      "/api/plugins/codex-deck.terminal/routes/terminals",
    );
    assert.equal(listResponse.status, 200);
    assert.equal(
      (
        listResponse.body as {
          terminals?: Array<{ boundSessionId?: string | null }>;
        }
      ).terminals?.[0]?.boundSessionId,
      terminalSessionId,
    );

    const roleResponse = await requestJson(
      server,
      "/api/plugins/codex-deck.terminal/routes/terminals/session-roles",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionIds: [terminalSessionId, "missing-session"],
        }),
      },
    );
    assert.equal(roleResponse.status, 200);
    assert.deepEqual((roleResponse.body as { sessions?: unknown[] }).sessions, [
      {
        sessionId: terminalSessionId,
        role: "terminal",
        terminalId,
      },
    ]);

    const workflowSessionIndexDir = join(
      rootDir,
      "codex-deck",
      "workflows",
      "session-index",
    );
    await mkdir(workflowSessionIndexDir, { recursive: true });
    await writeFile(
      join(workflowSessionIndexDir, `${workflowSessionId}.json`),
      JSON.stringify({
        sessionId: workflowSessionId,
        type: "bound",
      }),
      "utf-8",
    );

    const conflictResponse = await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/binding`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: workflowSessionId }),
      },
    );
    assert.equal(conflictResponse.status, 409);

    const storedBindingText = await readFile(
      join(rootDir, "codex-deck", "terminal", "bindings", `${terminalId}.json`),
      "utf-8",
    );
    assert.match(storedBindingText, /terminal-session-1/);
  } finally {
    setLocalTerminalManagerForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("terminal delete route can remove the bound session together", async () => {
  const { rootDir, sessionsDir, cleanup } = await createTempCodexDir(
    "server-terminal-delete-bound-session",
  );
  const server = createServer({ port: 13020, codexDir: rootDir, open: false });
  const terminalId = "terminal-delete-1";
  const terminalSessionId = "terminal-session-1";
  let terminalExists = true;
  const manager: LocalTerminalManager = {
    listTerminals: () =>
      terminalExists
        ? [
            {
              id: terminalId,
              terminalId,
              display: "app",
              firstCommand: null,
              timestamp: 1,
              project: "/repo/app",
              projectName: "app",
              cwd: "/repo/app",
              shell: "zsh",
              running: true,
            },
          ]
        : [],
    createTerminal: () => ({
      id: terminalId,
      terminalId,
      running: true,
      cwd: "/repo/app",
      shell: "zsh",
      output: "",
      seq: 1,
      writeOwnerId: null,
    }),
    closeTerminal: async (requestedTerminalId: string) => {
      if (requestedTerminalId !== terminalId || !terminalExists) {
        return false;
      }
      terminalExists = false;
      return true;
    },
    getSnapshot: (requestedTerminalId: string) =>
      requestedTerminalId === terminalId && terminalExists
        ? {
            id: terminalId,
            terminalId,
            running: true,
            cwd: "/repo/app",
            shell: "zsh",
            output: "",
            seq: 1,
            writeOwnerId: null,
          }
        : null,
    restart: () => null,
    writeInput: () => undefined,
    resize: () => undefined,
    interrupt: () => undefined,
    getEventsSince: () => ({ events: [], requiresReset: false }),
    subscribeTerminal: () => () => undefined,
    subscribeTerminals: () => () => undefined,
    dispose: async () => undefined,
    getWriteOwnerId: () => null,
    claimWrite: () => undefined,
    releaseWrite: () => undefined,
    isWriteOwner: () => false,
    consumeFrozenBlock: async () => null,
  };

  try {
    await writeSessionFile(sessionsDir, `${terminalSessionId}.jsonl`, [
      sessionMetaLine(terminalSessionId, "/repo/app", Date.now()),
    ]);
    setLocalTerminalManagerForTests(manager);
    await loadStorage();

    const bindResponse = await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/binding`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: terminalSessionId }),
      },
    );
    assert.equal(bindResponse.status, 200);

    const deleteResponse = await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}?deleteBoundSession=true`,
      { method: "DELETE" },
    );
    assert.equal(deleteResponse.status, 200);
    assert.deepEqual(
      (deleteResponse.body as { deletedSessionIds?: string[] })
        .deletedSessionIds,
      [terminalSessionId],
    );
    assert.equal(
      existsSync(join(sessionsDir, `${terminalSessionId}.jsonl`)),
      false,
    );
  } finally {
    setLocalTerminalManagerForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("terminal message action route derives artifacts under codex home and deletes them with the terminal", async () => {
  const { rootDir, sessionsDir, cleanup } = await createTempCodexDir(
    "server-terminal-frozen-blocks",
  );
  const server = createServer({ port: 13017, codexDir: rootDir, open: false });

  const terminalId = "terminal-frozen-1";
  let terminalExists = true;
  let terminalOutput = "plan-output\n";

  const planMessage = [
    "<ai-terminal-plan>",
    "<ai-terminal-step>",
    "<step_id>check-status</step_id>",
    "<command><![CDATA[pwd]]></command>",
    "<cwd>/repo/app</cwd>",
    "<shell>zsh</shell>",
    "<risk>low</risk>",
    "<next_action>approve</next_action>",
    "</ai-terminal-step>",
    "</ai-terminal-plan>",
  ].join("\n");
  const finishedMessage = "<requirement_finished>done</requirement_finished>";

  const manager: LocalTerminalManager = {
    listTerminals: () => [],
    createTerminal: () => ({
      id: terminalId,
      terminalId,
      running: true,
      cwd: "/repo/app",
      shell: "zsh",
      output: terminalOutput,
      seq: 1,
      writeOwnerId: null,
    }),
    closeTerminal: async (requestedTerminalId: string) => {
      if (requestedTerminalId !== terminalId || !terminalExists) {
        return false;
      }
      terminalExists = false;
      return true;
    },
    getSnapshot: (requestedTerminalId: string) =>
      requestedTerminalId === terminalId && terminalExists
        ? {
            id: terminalId,
            terminalId,
            running: true,
            cwd: "/repo/app",
            shell: "zsh",
            output: terminalOutput,
            seq: 1,
            writeOwnerId: null,
          }
        : null,
    restart: () => null,
    writeInput: () => undefined,
    resize: () => undefined,
    interrupt: () => undefined,
    getEventsSince: () => ({ events: [], requiresReset: false }),
    subscribeTerminal: () => () => undefined,
    subscribeTerminals: () => () => undefined,
    dispose: async () => undefined,
    getWriteOwnerId: () => null,
    claimWrite: () => undefined,
    releaseWrite: () => undefined,
    isWriteOwner: () => false,
    consumeFrozenBlock: async () => null,
  };

  try {
    setLocalTerminalManagerForTests(manager);
    await loadStorage();

    await writeSessionFile(sessionsDir, "session-1.jsonl", [
      sessionMetaLine("session-1", "/repo/app", Date.now()),
      responseItemMessageLine(
        "assistant",
        planMessage,
        "2026-01-01T00:00:00.000Z",
      ),
    ]);

    const manifestPath = join(
      rootDir,
      "codex-deck",
      "terminal",
      "sessions",
      terminalId,
      "session.json",
    );

    terminalOutput = "plan-output\nfinal-output\n";
    await writeSessionFile(sessionsDir, "session-1.jsonl", [
      sessionMetaLine("session-1", "/repo/app", Date.now()),
      responseItemMessageLine(
        "assistant",
        planMessage,
        "2026-01-01T00:00:00.000Z",
      ),
      responseItemMessageLine(
        "assistant",
        finishedMessage,
        "2026-01-01T00:00:01.000Z",
      ),
    ]);

    const syncedArtifacts = await syncTrackedTerminalSessionArtifacts({
      terminalId,
      sessionId: "session-1",
    });
    const planMessageKey = syncedArtifacts.artifacts.blocks.find(
      (block) => block.type === "ai_terminal_plan",
    )?.messageKey;
    const completionMessageKey = syncedArtifacts.artifacts.blocks.find(
      (block) => block.type === "ai_terminal_complete",
    )?.messageKey;
    assert.equal(typeof planMessageKey, "string");
    assert.equal(typeof completionMessageKey, "string");

    const actionPersisted = await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/message-action`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId: "session-1",
          messageKey: planMessageKey,
          stepId: "check-status",
          decision: "rejected",
          reason: "Use a read-only command.",
        }),
      },
    );
    assert.equal(actionPersisted.status, 200);
    assert.equal(existsSync(manifestPath), true);
    const actionManifest = JSON.parse(readFileSync(manifestPath, "utf-8")) as {
      blocks: Array<{
        type?: string;
        messageKey?: string;
        stepActions?: Array<{
          stepId?: string;
          decision?: string;
          reason?: string | null;
          updatedAt?: string;
        }> | null;
      }>;
    };
    const actionBlock = actionManifest.blocks.find(
      (block) =>
        block.type === "ai_terminal_complete" &&
        block.messageKey === completionMessageKey,
    );
    assert.equal(actionBlock?.type, "ai_terminal_complete");
    assert.equal(actionBlock?.stepActions, null);
    const planActionBlock = actionManifest.blocks.find(
      (block) =>
        block.type === "ai_terminal_plan" &&
        block.messageKey === planMessageKey,
    );
    assert.equal(planActionBlock?.type, "ai_terminal_plan");
    assert.deepEqual(planActionBlock?.stepActions?.[0], {
      stepId: "check-status",
      decision: "rejected",
      reason: "Use a read-only command.",
      updatedAt: planActionBlock?.stepActions?.[0]?.updatedAt,
    });

    const deleted = await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}`,
      {
        method: "DELETE",
      },
    );
    assert.equal(deleted.status, 200);
    assert.equal(existsSync(manifestPath), false);
  } finally {
    setLocalTerminalManagerForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("terminal message action route does not create frozen blocks while approving a plan step", async () => {
  const { rootDir, sessionsDir, cleanup } = await createTempCodexDir(
    "server-terminal-message-action-no-frozen-block",
  );
  const server = createServer({ port: 13022, codexDir: rootDir, open: false });

  const terminalId = "terminal-message-action-no-frozen";

  const manager: LocalTerminalManager = {
    listTerminals: () => [],
    createTerminal: () => ({
      id: terminalId,
      terminalId,
      running: true,
      cwd: "/repo/app",
      shell: "zsh",
      output: "plan-output\n",
      seq: 1,
      writeOwnerId: null,
    }),
    closeTerminal: async () => false,
    getSnapshot: (requestedTerminalId: string) =>
      requestedTerminalId === terminalId
        ? {
            id: terminalId,
            terminalId,
            running: true,
            cwd: "/repo/app",
            shell: "zsh",
            output: "plan-output\n",
            seq: 1,
            writeOwnerId: null,
          }
        : null,
    restart: () => null,
    writeInput: () => undefined,
    resize: () => undefined,
    interrupt: () => undefined,
    getEventsSince: () => ({ events: [], requiresReset: false }),
    subscribeTerminal: () => () => undefined,
    subscribeTerminals: () => () => undefined,
    dispose: async () => undefined,
    getWriteOwnerId: () => null,
    claimWrite: () => undefined,
    releaseWrite: () => undefined,
    isWriteOwner: () => false,
    consumeFrozenBlock: async () => null,
  };

  const planMessage = [
    "<ai-terminal-plan>",
    "<ai-terminal-step>",
    "<step_id>check-status</step_id>",
    "<command><![CDATA[pwd]]></command>",
    "<cwd>/repo/app</cwd>",
    "<shell>zsh</shell>",
    "<risk>low</risk>",
    "<next_action>approve</next_action>",
    "</ai-terminal-step>",
    "</ai-terminal-plan>",
  ].join("\n");

  try {
    setLocalTerminalManagerForTests(manager);
    await writeSessionFile(sessionsDir, "session-1.jsonl", [
      sessionMetaLine("session-1", "/repo/app", Date.now()),
      responseItemMessageLine(
        "assistant",
        planMessage,
        "2026-01-01T00:00:00.000Z",
      ),
    ]);
    await loadStorage();

    const initialArtifacts = await syncTrackedTerminalSessionArtifacts({
      terminalId,
      sessionId: "session-1",
    });
    const planMessageKey = initialArtifacts.artifacts.blocks.find(
      (block) => block.type === "ai_terminal_plan",
    )?.messageKey;
    assert.equal(typeof planMessageKey, "string");
    assert.equal(
      initialArtifacts.artifacts.blocks.some(
        (block) => block.type === "terminal_snapshot",
      ),
      false,
    );

    const actionPersisted = await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/message-action`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId: "session-1",
          messageKey: planMessageKey,
          stepId: "check-status",
          decision: "approved",
          reason: null,
        }),
      },
    );
    assert.equal(actionPersisted.status, 200);

    const manifestPath = join(
      rootDir,
      "codex-deck",
      "terminal",
      "sessions",
      terminalId,
      "session.json",
    );
    const actionManifest = JSON.parse(readFileSync(manifestPath, "utf-8")) as {
      blocks: Array<{
        type?: string;
        messageKey?: string;
        stepActions?: Array<{
          stepId?: string;
          decision?: string;
        }> | null;
      }>;
    };
    assert.equal(
      actionManifest.blocks.some((block) => block.type === "terminal_snapshot"),
      false,
    );
    const planActionBlock = actionManifest.blocks.find(
      (block) =>
        block.type === "ai_terminal_plan" &&
        block.messageKey === planMessageKey,
    );
    assert.equal(planActionBlock?.stepActions?.[0]?.stepId, "check-status");
    assert.equal(planActionBlock?.stepActions?.[0]?.decision, "approved");
  } finally {
    setLocalTerminalManagerForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("terminal chat action send route freezes terminal output and forwards the embedded transcript", async () => {
  const { rootDir, cleanup } = await createTempCodexDir(
    "server-terminal-chat-action-send",
  );
  const server = createServer({ port: 13019, codexDir: rootDir, open: false });

  const terminalId = "terminal-chat-send-1";
  const sessionId = "session-send-1";
  let consumeCalls = 0;
  let sendMessageInput:
    | Parameters<CodexAppServerClientFacade["sendMessage"]>[0]
    | null = null;

  const manager: LocalTerminalManager = {
    listTerminals: () => [],
    createTerminal: () => ({
      id: terminalId,
      terminalId,
      running: true,
      cwd: "/repo/app",
      shell: "zsh",
      output: "$ pnpm test\nFAIL src/example.test.ts\n",
      seq: 1,
      writeOwnerId: null,
    }),
    closeTerminal: async () => false,
    getSnapshot: (requestedTerminalId: string) =>
      requestedTerminalId === terminalId
        ? {
            id: terminalId,
            terminalId,
            running: true,
            cwd: "/repo/app",
            shell: "zsh",
            output: "$ pnpm test\nFAIL src/example.test.ts\n",
            seq: 1,
            writeOwnerId: null,
          }
        : null,
    restart: () => null,
    writeInput: () => undefined,
    resize: () => undefined,
    interrupt: () => undefined,
    getEventsSince: () => ({ events: [], requiresReset: false }),
    subscribeTerminal: () => () => undefined,
    subscribeTerminals: () => () => undefined,
    dispose: async () => undefined,
    getWriteOwnerId: () => null,
    claimWrite: () => undefined,
    releaseWrite: () => undefined,
    isWriteOwner: () => false,
    consumeFrozenBlock: async () => {
      consumeCalls += 1;
      return {
        snapshot: {
          format: "xterm-serialize-v1",
          cols: 80,
          rows: 24,
          data: "serialized terminal snapshot",
        },
        transcript: [
          "\u001b]2;pnpm test\u0007",
          "$ pnpm test",
          "FAIL src/example.test.ts",
          "\u001b[1m\u001b[7m%\u001b[27m\u001b[1m\u001b[0m",
          '\u001b[?2004h_\u0008__CODEX_DECK_AI_CWD="$(pwd)"',
        ].join("\n"),
      };
    },
  };

  const mockClient: CodexAppServerClientFacade = {
    listModels: async () => [],
    listCollaborationModes: async () => [],
    createThread: async () => "unused-thread",
    sendMessage: async (input) => {
      sendMessageInput = input;
      return { turnId: "turn-send-1" };
    },
    getThreadState: async () => ({
      threadId: sessionId,
      activeTurnId: null,
      isGenerating: false,
      requestedTurnId: null,
      requestedTurnStatus: null,
    }),
    getLastTurnDiff: async () => ({
      threadId: sessionId,
      turnId: null,
      files: [],
    }),
    interruptThread: async () => undefined,
    listPendingUserInputRequests: () => [],
    submitUserInput: async () => undefined,
  };

  try {
    setLocalTerminalManagerForTests(manager);
    setCodexAppServerClientForTests(mockClient);
    await loadStorage();

    await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/binding`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId }),
      },
    );

    const response = await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/chat-action`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "send",
          text: "Please explain the failure.",
          images: ["data:image/png;base64,abc"],
          collaborationMode: {
            mode: "plan",
            settings: {
              developerInstructions: "Use read-only commands.",
            },
          },
        }),
      },
    );

    assert.equal(response.status, 200);
    assert.deepEqual(response.body, {
      status: "completed",
      action: "send",
      terminalId,
      sessionId,
      boundSessionId: sessionId,
      turnId: "turn-send-1",
      createdSession: false,
    });
    assert.equal(consumeCalls, 1);
    assert.equal(sendMessageInput?.threadId, sessionId);
    assert.equal(sendMessageInput?.collaborationMode?.mode, "plan");
    assert.equal(sendMessageInput?.input[1]?.type, "image");
    assert.match(
      sendMessageInput?.input[0]?.type === "text"
        ? sendMessageInput.input[0].text
        : "",
      /Please explain the failure\./,
    );
    assert.match(
      sendMessageInput?.input[0]?.type === "text"
        ? sendMessageInput.input[0].text
        : "",
      /<terminal-command-output>/,
    );
    assert.match(
      sendMessageInput?.input[0]?.type === "text"
        ? sendMessageInput.input[0].text
        : "",
      /FAIL src\/example\.test\.ts/,
    );
    assert.match(
      sendMessageInput?.input[0]?.type === "text"
        ? sendMessageInput.input[0].text
        : "",
      /__CODEX_DECK_AI_CWD="\$\(pwd\)"/,
    );
    assert.doesNotMatch(
      sendMessageInput?.input[0]?.type === "text"
        ? sendMessageInput.input[0].text
        : "",
      /\u001b|\n%\n|\]2;pnpm test/,
    );
  } finally {
    setCodexAppServerClientForTests(null);
    setLocalTerminalManagerForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("terminal restart route sends the restart notice immediately for default restarts", async () => {
  const { rootDir, cleanup } = await createTempCodexDir(
    "server-terminal-restart-notice-immediate",
  );
  const server = createServer({ port: 13020, codexDir: rootDir, open: false });

  const terminalId = "terminal-restart-notice-1";
  const sessionId = "session-restart-notice-1";
  const sendMessageCalls: Array<
    Parameters<CodexAppServerClientFacade["sendMessage"]>[0]
  > = [];

  const manager: LocalTerminalManager = {
    listTerminals: () => [],
    createTerminal: () => ({
      id: terminalId,
      terminalId,
      running: false,
      cwd: "/repo/app",
      shell: "zsh",
      output: "",
      seq: 0,
      writeOwnerId: null,
    }),
    closeTerminal: async () => false,
    getSnapshot: (requestedTerminalId: string) =>
      requestedTerminalId === terminalId
        ? {
            id: terminalId,
            terminalId,
            running: false,
            cwd: "/repo/app",
            shell: "zsh",
            output: "",
            seq: 0,
            writeOwnerId: null,
          }
        : null,
    restart: (requestedTerminalId: string) =>
      requestedTerminalId === terminalId
        ? {
            id: terminalId,
            terminalId,
            running: true,
            cwd: "/repo/app",
            shell: "zsh",
            output: "",
            seq: 1,
            writeOwnerId: null,
          }
        : null,
    writeInput: () => undefined,
    resize: () => undefined,
    interrupt: () => undefined,
    getEventsSince: () => ({ events: [], requiresReset: false }),
    subscribeTerminal: () => () => undefined,
    subscribeTerminals: () => () => undefined,
    dispose: async () => undefined,
    getWriteOwnerId: () => null,
    claimWrite: () => undefined,
    releaseWrite: () => undefined,
    isWriteOwner: () => false,
    consumeFrozenBlock: async () => null,
  };

  const mockClient: CodexAppServerClientFacade = {
    listModels: async () => [],
    listCollaborationModes: async () => [],
    createThread: async () => "unused-thread",
    sendMessage: async (input) => {
      sendMessageCalls.push(input);
      return { turnId: "turn-restart-1" };
    },
    getThreadState: async () => ({
      threadId: sessionId,
      activeTurnId: null,
      isGenerating: false,
      requestedTurnId: null,
      requestedTurnStatus: null,
    }),
    getLastTurnDiff: async () => ({
      threadId: sessionId,
      turnId: null,
      files: [],
    }),
    interruptThread: async () => undefined,
    listPendingUserInputRequests: () => [],
    submitUserInput: async () => undefined,
  };

  try {
    setLocalTerminalManagerForTests(manager);
    setCodexAppServerClientForTests(mockClient);
    await loadStorage();

    await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/binding`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId }),
      },
    );

    const restartResponse = await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/restart`,
      { method: "POST" },
    );

    assert.equal(restartResponse.status, 200);
    assert.equal(sendMessageCalls.length, 1);
    assert.equal(sendMessageCalls[0]?.threadId, sessionId);
    assert.equal(
      sendMessageCalls[0]?.input[0]?.type === "text"
        ? sendMessageCalls[0].input[0].text
        : "",
      buildTerminalRestartNoticeTag(),
    );
  } finally {
    setLocalTerminalManagerForTests(null);
    setCodexAppServerClientForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("terminal activate restart defers the restart notice until the next send and prefixes it once", async () => {
  const { rootDir, cleanup } = await createTempCodexDir(
    "server-terminal-restart-notice-deferred",
  );
  const server = createServer({ port: 13021, codexDir: rootDir, open: false });

  const terminalId = "terminal-restart-notice-deferred-1";
  const sessionId = "session-restart-notice-deferred-1";
  const sendMessageCalls: Array<
    Parameters<CodexAppServerClientFacade["sendMessage"]>[0]
  > = [];

  const manager: LocalTerminalManager = {
    listTerminals: () => [],
    createTerminal: () => ({
      id: terminalId,
      terminalId,
      running: false,
      cwd: "/repo/app",
      shell: "zsh",
      output: "",
      seq: 0,
      writeOwnerId: null,
    }),
    closeTerminal: async () => false,
    getSnapshot: (requestedTerminalId: string) =>
      requestedTerminalId === terminalId
        ? {
            id: terminalId,
            terminalId,
            running: false,
            cwd: "/repo/app",
            shell: "zsh",
            output: "",
            seq: 0,
            writeOwnerId: null,
          }
        : null,
    restart: (requestedTerminalId: string) =>
      requestedTerminalId === terminalId
        ? {
            id: terminalId,
            terminalId,
            running: true,
            cwd: "/repo/app",
            shell: "zsh",
            output: "",
            seq: 1,
            writeOwnerId: null,
          }
        : null,
    writeInput: () => undefined,
    resize: () => undefined,
    interrupt: () => undefined,
    getEventsSince: () => ({ events: [], requiresReset: false }),
    subscribeTerminal: () => () => undefined,
    subscribeTerminals: () => () => undefined,
    dispose: async () => undefined,
    getWriteOwnerId: () => null,
    claimWrite: () => undefined,
    releaseWrite: () => undefined,
    isWriteOwner: () => false,
    consumeFrozenBlock: async () => null,
  };

  const mockClient: CodexAppServerClientFacade = {
    listModels: async () => [],
    listCollaborationModes: async () => [],
    createThread: async () => "unused-thread",
    sendMessage: async (input) => {
      sendMessageCalls.push(input);
      return { turnId: `turn-restart-${sendMessageCalls.length}` };
    },
    getThreadState: async () => ({
      threadId: sessionId,
      activeTurnId: null,
      isGenerating: false,
      requestedTurnId: null,
      requestedTurnStatus: null,
    }),
    getLastTurnDiff: async () => ({
      threadId: sessionId,
      turnId: null,
      files: [],
    }),
    interruptThread: async () => undefined,
    listPendingUserInputRequests: () => [],
    submitUserInput: async () => undefined,
  };

  try {
    setLocalTerminalManagerForTests(manager);
    setCodexAppServerClientForTests(mockClient);
    await loadStorage();

    await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/binding`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId }),
      },
    );

    const activateResponse = await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/restart?source=activate`,
      { method: "POST" },
    );

    assert.equal(activateResponse.status, 200);
    assert.equal(sendMessageCalls.length, 0);

    const firstSendResponse = await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/chat-action`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "send",
          text: "Please continue from the previous output.",
        }),
      },
    );

    assert.equal(firstSendResponse.status, 200);
    assert.equal(sendMessageCalls.length, 1);
    assert.match(
      sendMessageCalls[0]?.input[0]?.type === "text"
        ? sendMessageCalls[0].input[0].text
        : "",
      /^<terminal-restart-message>[\s\S]*<\/terminal-restart-message>\n\nPlease continue from the previous output\.$/,
    );

    const secondSendResponse = await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/chat-action`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "send",
          text: "Summarize the next failure.",
        }),
      },
    );

    assert.equal(secondSendResponse.status, 200);
    assert.equal(sendMessageCalls.length, 2);
    assert.doesNotMatch(
      sendMessageCalls[1]?.input[0]?.type === "text"
        ? sendMessageCalls[1].input[0].text
        : "",
      /<terminal-restart-message>/,
    );
  } finally {
    setLocalTerminalManagerForTests(null);
    setCodexAppServerClientForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("terminal chat action send route appends immutable frozen blocks for successive sends", async () => {
  const { rootDir, cleanup } = await createTempCodexDir(
    "server-terminal-chat-action-send-immutable-snapshots",
  );
  const server = createServer({ port: 13029, codexDir: rootDir, open: false });

  const terminalId = "terminal-chat-send-immutable";
  const sessionId = "session-send-immutable";
  const captures = [
    {
      snapshot: {
        format: "xterm-serialize-v1" as const,
        cols: 80,
        rows: 24,
        data: "serialized terminal snapshot 1",
      },
      transcript: "$ pwd\n/repo/app\n",
    },
    {
      snapshot: {
        format: "xterm-serialize-v1" as const,
        cols: 100,
        rows: 30,
        data: "serialized terminal snapshot 2",
      },
      transcript: "$ pnpm test\nFAIL src/example.test.ts\n",
    },
  ];
  let consumeCalls = 0;

  const manager: LocalTerminalManager = {
    listTerminals: () => [],
    createTerminal: () => ({
      id: terminalId,
      terminalId,
      running: true,
      cwd: "/repo/app",
      shell: "zsh",
      output: "$ ",
      seq: 1,
      writeOwnerId: null,
    }),
    closeTerminal: async () => false,
    getSnapshot: (requestedTerminalId: string) =>
      requestedTerminalId === terminalId
        ? {
            id: terminalId,
            terminalId,
            running: true,
            cwd: "/repo/app",
            shell: "zsh",
            output: "$ ",
            seq: 1,
            writeOwnerId: null,
          }
        : null,
    restart: () => null,
    writeInput: () => undefined,
    resize: () => undefined,
    interrupt: () => undefined,
    getEventsSince: () => ({ events: [], requiresReset: false }),
    subscribeTerminal: () => () => undefined,
    subscribeTerminals: () => () => undefined,
    dispose: async () => undefined,
    getWriteOwnerId: () => null,
    claimWrite: () => undefined,
    releaseWrite: () => undefined,
    isWriteOwner: () => false,
    consumeFrozenBlock: async () => captures[consumeCalls++] ?? null,
  };

  const mockClient: CodexAppServerClientFacade = {
    listModels: async () => [],
    listCollaborationModes: async () => [],
    createThread: async () => "unused-thread",
    sendMessage: async () => ({ turnId: `turn-send-${consumeCalls}` }),
    getThreadState: async () => ({
      threadId: sessionId,
      activeTurnId: null,
      isGenerating: false,
      requestedTurnId: null,
      requestedTurnStatus: null,
    }),
    getLastTurnDiff: async () => ({
      threadId: sessionId,
      turnId: null,
      files: [],
    }),
    interruptThread: async () => undefined,
    listPendingUserInputRequests: () => [],
    submitUserInput: async () => undefined,
  };

  try {
    setLocalTerminalManagerForTests(manager);
    setCodexAppServerClientForTests(mockClient);
    await loadStorage();

    await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/binding`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId }),
      },
    );

    for (const text of [
      "Describe the current directory.",
      "Explain the failure.",
    ]) {
      const response = await requestJson(
        server,
        `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/chat-action`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "send",
            text,
          }),
        },
      );
      assert.equal(response.status, 200);
    }

    assert.equal(consumeCalls, 2);

    const manifestPath = join(
      rootDir,
      "codex-deck",
      "terminal",
      "sessions",
      terminalId,
      "session.json",
    );
    const manifest = JSON.parse(readFileSync(manifestPath, "utf-8")) as {
      blocks: Array<{
        type?: string;
        sequence?: number;
        snapshotLength?: number;
        cols?: number;
      }>;
    };
    const snapshotBlocks = manifest.blocks.filter(
      (block) => block.type === "terminal_snapshot",
    );

    assert.equal(snapshotBlocks.length, 2);
    assert.deepEqual(
      snapshotBlocks.map((block) => ({
        sequence: block.sequence,
        cols: block.cols,
        snapshotLength: block.snapshotLength,
      })),
      [
        {
          sequence: 1,
          cols: 80,
          snapshotLength: "serialized terminal snapshot 1".length,
        },
        {
          sequence: 2,
          cols: 100,
          snapshotLength: "serialized terminal snapshot 2".length,
        },
      ],
    );
  } finally {
    setCodexAppServerClientForTests(null);
    setLocalTerminalManagerForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("terminal chat action init route requests skill installation before creating a session", async () => {
  const { rootDir, cleanup } = await createTempCodexDir(
    "server-terminal-chat-action-init-skill",
  );
  const server = createServer({ port: 13020, codexDir: rootDir, open: false });

  const terminalId = "terminal-chat-init-1";
  let createThreadCalls = 0;

  const manager: LocalTerminalManager = {
    listTerminals: () => [],
    createTerminal: () => ({
      id: terminalId,
      terminalId,
      running: true,
      cwd: "/repo/app",
      shell: "zsh",
      output: "$ ",
      seq: 1,
      writeOwnerId: null,
    }),
    closeTerminal: async () => false,
    getSnapshot: (requestedTerminalId: string) =>
      requestedTerminalId === terminalId
        ? {
            id: terminalId,
            terminalId,
            running: true,
            cwd: "/repo/app",
            shell: "zsh",
            output: "$ ",
            seq: 1,
            writeOwnerId: null,
          }
        : null,
    restart: () => null,
    writeInput: () => undefined,
    resize: () => undefined,
    interrupt: () => undefined,
    getEventsSince: () => ({ events: [], requiresReset: false }),
    subscribeTerminal: () => () => undefined,
    subscribeTerminals: () => () => undefined,
    dispose: async () => undefined,
    getWriteOwnerId: () => null,
    claimWrite: () => undefined,
    releaseWrite: () => undefined,
    isWriteOwner: () => false,
    consumeFrozenBlock: async () => null,
  };

  const mockClient: CodexAppServerClientFacade = {
    listModels: async () => [],
    listCollaborationModes: async () => [],
    listSkills: async () => [
      {
        cwd: "/repo/app",
        skills: [],
        errors: [],
      },
    ],
    createThread: async () => {
      createThreadCalls += 1;
      return "thread-should-not-be-created";
    },
    sendMessage: async () => ({ turnId: null }),
    getThreadState: async () => ({
      threadId: "thread-should-not-be-created",
      activeTurnId: null,
      isGenerating: false,
      requestedTurnId: null,
      requestedTurnStatus: null,
    }),
    getLastTurnDiff: async () => ({
      threadId: "thread-should-not-be-created",
      turnId: null,
      files: [],
    }),
    interruptThread: async () => undefined,
    listPendingUserInputRequests: () => [],
    submitUserInput: async () => undefined,
  };

  try {
    setLocalTerminalManagerForTests(manager);
    setCodexAppServerClientForTests(mockClient);
    await loadStorage();

    const response = await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/chat-action`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "init",
          text: "Find the failing test.",
        }),
      },
    );

    assert.equal(response.status, 200);
    assert.deepEqual(response.body, {
      status: "needs_skill_install",
      action: "init",
      terminalId,
      projectRoot: "/repo/app",
    });
    assert.equal(createThreadCalls, 0);
  } finally {
    setCodexAppServerClientForTests(null);
    setLocalTerminalManagerForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("terminal chat action init route creates, boots, and binds a session after skill choice is provided", async () => {
  const { rootDir, cleanup } = await createTempCodexDir(
    "server-terminal-chat-action-init-complete",
  );
  const server = createServer({ port: 13021, codexDir: rootDir, open: false });

  const terminalId = "terminal-chat-init-2";
  let createThreadInput:
    | Parameters<CodexAppServerClientFacade["createThread"]>[0]
    | null = null;
  let sendMessageInput:
    | Parameters<CodexAppServerClientFacade["sendMessage"]>[0]
    | null = null;

  const manager: LocalTerminalManager = {
    listTerminals: () => [],
    createTerminal: () => ({
      id: terminalId,
      terminalId,
      running: true,
      cwd: "/repo/app",
      shell: "zsh",
      output: "$ pwd\n/repo/app\n",
      seq: 1,
      writeOwnerId: null,
    }),
    closeTerminal: async () => false,
    getSnapshot: (requestedTerminalId: string) =>
      requestedTerminalId === terminalId
        ? {
            id: terminalId,
            terminalId,
            running: true,
            cwd: "/repo/app",
            shell: "zsh",
            output: "$ pwd\n/repo/app\n",
            seq: 1,
            writeOwnerId: null,
          }
        : null,
    restart: () => null,
    writeInput: () => undefined,
    resize: () => undefined,
    interrupt: () => undefined,
    getEventsSince: () => ({ events: [], requiresReset: false }),
    subscribeTerminal: () => () => undefined,
    subscribeTerminals: () => () => undefined,
    dispose: async () => undefined,
    getWriteOwnerId: () => null,
    claimWrite: () => undefined,
    releaseWrite: () => undefined,
    isWriteOwner: () => false,
    consumeFrozenBlock: async () => ({
      snapshot: {
        format: "xterm-serialize-v1",
        cols: 80,
        rows: 24,
        data: "serialized terminal snapshot",
      },
      transcript: [
        "\u001b]2;pwd\u0007",
        "$ pwd",
        "/repo/app",
        "\u001b[1m\u001b[7m%\u001b[27m\u001b[1m\u001b[0m",
      ].join("\n"),
    }),
  };

  const mockClient: CodexAppServerClientFacade = {
    listModels: async () => [],
    listCollaborationModes: async () => [],
    listSkills: async () => [
      {
        cwd: "/repo/app",
        skills: [],
        errors: [],
      },
    ],
    createThread: async (input) => {
      createThreadInput = input;
      return "thread-init-1";
    },
    sendMessage: async (input) => {
      sendMessageInput = input;
      return { turnId: "turn-init-1" };
    },
    getThreadState: async () => ({
      threadId: "thread-init-1",
      activeTurnId: null,
      isGenerating: false,
      requestedTurnId: null,
      requestedTurnStatus: null,
    }),
    getLastTurnDiff: async () => ({
      threadId: "thread-init-1",
      turnId: null,
      files: [],
    }),
    interruptThread: async () => undefined,
    listPendingUserInputRequests: () => [],
    submitUserInput: async () => undefined,
  };

  try {
    setLocalTerminalManagerForTests(manager);
    setCodexAppServerClientForTests(mockClient);
    await loadStorage();

    const response = await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/chat-action`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "init",
          text: "Find the failing test.",
          images: ["data:image/png;base64,abc"],
          skillInstallChoice: "local",
          model: "gpt-5.4",
          effort: "high",
        }),
      },
    );

    assert.equal(response.status, 200);
    assert.deepEqual(response.body, {
      status: "completed",
      action: "init",
      terminalId,
      sessionId: "thread-init-1",
      boundSessionId: "thread-init-1",
      turnId: "turn-init-1",
      createdSession: true,
    });
    assert.equal(createThreadInput?.cwd, "/repo/app");
    assert.equal(createThreadInput?.model, "gpt-5.4");
    assert.equal(createThreadInput?.effort, "high");
    assert.equal(sendMessageInput?.threadId, "thread-init-1");
    assert.equal(sendMessageInput?.input[1]?.type, "image");
    assert.match(
      sendMessageInput?.input[0]?.type === "text"
        ? sendMessageInput.input[0].text
        : "",
      /\$skill-installer install the codex-deck-terminal skill/,
    );
    assert.match(
      sendMessageInput?.input[0]?.type === "text"
        ? sendMessageInput.input[0].text
        : "",
      /<ai-terminal-controller-context>/,
    );
    assert.match(
      sendMessageInput?.input[0]?.type === "text"
        ? sendMessageInput.input[0].text
        : "",
      /<terminal-command-output>/,
    );
    assert.match(
      sendMessageInput?.input[0]?.type === "text"
        ? sendMessageInput.input[0].text
        : "",
      /\$ pwd\n\/repo\/app/,
    );
    assert.doesNotMatch(
      sendMessageInput?.input[0]?.type === "text"
        ? sendMessageInput.input[0].text
        : "",
      /\u001b|\n%\n|\]2;pwd/,
    );

    const binding = await getTerminalBinding(terminalId, rootDir);
    assert.equal(binding.boundSessionId, "thread-init-1");
  } finally {
    setCodexAppServerClientForTests(null);
    setLocalTerminalManagerForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("system context route returns host release metadata", async () => {
  const { rootDir, cleanup } = await createTempCodexDir(
    "server-system-context",
  );
  const server = createServer({ port: 13007, codexDir: rootDir, open: false });

  try {
    await loadStorage();
    const response = await requestJson(server, "/api/system/context");
    assert.equal(response.status, 200);
    assert.equal(
      typeof (response.body as { osName?: unknown }).osName,
      "string",
    );
    assert.equal(
      typeof (response.body as { osRelease?: unknown }).osRelease,
      "string",
    );
    assert.equal(
      typeof (response.body as { architecture?: unknown }).architecture,
      "string",
    );
    assert.equal(
      typeof (response.body as { platform?: unknown }).platform,
      "string",
    );
    assert.equal(
      typeof (response.body as { hostname?: unknown }).hostname,
      "string",
    );
  } finally {
    await server.stop();
    await cleanup();
  }
});

test("codex thread creation and message endpoints validate payloads", async () => {
  const { rootDir, cleanup } = await createTempCodexDir("server-validation");
  const server = createServer({ port: 13003, codexDir: rootDir, open: false });

  const tempDir = await mkdtemp(join(tmpdir(), "server-validation-path-"));
  const tempFile = join(tempDir, "not-a-dir.txt");
  await writeFile(tempFile, "file", "utf-8");

  try {
    await loadStorage();

    const missingCwd = await requestJson(server, "/api/codex/threads", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(missingCwd.status, 400);

    const missingPath = await requestJson(server, "/api/codex/threads", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: join(tempDir, "missing") }),
    });
    assert.equal(missingPath.status, 400);

    const notDirectory = await requestJson(server, "/api/codex/threads", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: tempFile }),
    });
    assert.equal(notDirectory.status, 400);

    const invalidModel = await requestJson(server, "/api/codex/threads", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: tempDir, model: 123 }),
    });
    assert.equal(invalidModel.status, 400);

    const invalidEffort = await requestJson(server, "/api/codex/threads", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: tempDir, effort: "" }),
    });
    assert.equal(invalidEffort.status, 400);

    const missingThreadId = await requestJson(
      server,
      "/api/codex/threads/%20/messages",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "hello" }),
      },
    );
    assert.equal(missingThreadId.status, 400);

    const missingText = await requestJson(
      server,
      "/api/codex/threads/thread/messages",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      },
    );
    assert.equal(missingText.status, 400);

    const invalidInputShape = await requestJson(
      server,
      "/api/codex/threads/thread/messages",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ input: "bad" }),
      },
    );
    assert.equal(invalidInputShape.status, 400);

    const invalidInputItem = await requestJson(
      server,
      "/api/codex/threads/thread/messages",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          input: [{ type: "image", missingUrl: "https://example.com/a.png" }],
        }),
      },
    );
    assert.equal(invalidInputItem.status, 400);

    const invalidCwd = await requestJson(
      server,
      "/api/codex/threads/thread/messages",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "hello", cwd: 123 }),
      },
    );
    assert.equal(invalidCwd.status, 400);

    const invalidMsgModel = await requestJson(
      server,
      "/api/codex/threads/thread/messages",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "hello", model: 123 }),
      },
    );
    assert.equal(invalidMsgModel.status, 400);

    const invalidMsgEffort = await requestJson(
      server,
      "/api/codex/threads/thread/messages",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "hello", effort: "" }),
      },
    );
    assert.equal(invalidMsgEffort.status, 400);

    const invalidOutputSchema = await requestJson(
      server,
      "/api/codex/threads/thread/messages",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "hello", outputSchema: ["object"] }),
      },
    );
    assert.equal(invalidOutputSchema.status, 400);

    const invalidServiceTier = await requestJson(
      server,
      "/api/codex/threads/thread/messages",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "hello", serviceTier: "turbo" }),
      },
    );
    assert.equal(invalidServiceTier.status, 400);

    const invalidCollaboration = await requestJson(
      server,
      "/api/codex/threads/thread/messages",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: "hello",
          collaborationMode: {
            mode: "plan",
            settings: { reasoningEffort: "" },
          },
        }),
      },
    );
    assert.equal(invalidCollaboration.status, 400);
  } finally {
    await server.stop();
    await rm(tempDir, { recursive: true, force: true });
    await cleanup();
  }
});

test("codex thread creation expands home shorthand cwd", async () => {
  const { rootDir, cleanup } = await createTempCodexDir(
    "server-thread-create-home-cwd",
  );
  const server = createServer({ port: 13019, codexDir: rootDir, open: false });
  let capturedCwd: string | null = null;

  const mockClient: CodexAppServerClientFacade = {
    listModels: async () => [],
    listCollaborationModes: async () => [],
    createThread: async (input) => {
      capturedCwd = input.cwd;
      return "thread-home";
    },
    sendMessage: async () => ({ turnId: null }),
    getThreadState: async () => ({
      threadId: "thread-home",
      activeTurnId: null,
      isGenerating: false,
      requestedTurnId: null,
      requestedTurnStatus: null,
    }),
    getLastTurnDiff: async () => ({
      threadId: "thread-home",
      turnId: null,
      files: [],
    }),
    interruptThread: async () => undefined,
    listPendingUserInputRequests: () => [],
    submitUserInput: async () => undefined,
  };

  try {
    await loadStorage();
    setCodexAppServerClientForTests(mockClient);

    const response = await requestJson(server, "/api/codex/threads", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: "~" }),
    });

    assert.equal(response.status, 200);
    assert.equal(
      (response.body as { threadId?: string }).threadId,
      "thread-home",
    );
    assert.equal(capturedCwd, homedir());
  } finally {
    setCodexAppServerClientForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("state/interrupt/user-input routes validate ids and payload shapes", async () => {
  const { rootDir, cleanup } = await createTempCodexDir(
    "server-more-validation",
  );
  const server = createServer({ port: 13004, codexDir: rootDir, open: false });

  try {
    await loadStorage();

    const stateMissingThread = await requestJson(
      server,
      "/api/codex/threads/%20/state",
    );
    assert.equal(stateMissingThread.status, 400);

    const interruptMissingThread = await requestJson(
      server,
      "/api/codex/threads/%20/interrupt",
      { method: "POST" },
    );
    assert.equal(interruptMissingThread.status, 400);

    const listMissingThread = await requestJson(
      server,
      "/api/codex/threads/%20/requests/user-input",
    );
    assert.equal(listMissingThread.status, 400);

    const approvalsListMissingThread = await requestJson(
      server,
      "/api/codex/threads/%20/requests/approvals",
    );
    assert.equal(approvalsListMissingThread.status, 400);

    const renameMissingThread = await requestJson(
      server,
      "/api/codex/threads/%20/name",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "renamed" }),
      },
    );
    assert.equal(renameMissingThread.status, 400);

    const renameMissingName = await requestJson(
      server,
      "/api/codex/threads/thread/name",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      },
    );
    assert.equal(renameMissingName.status, 400);

    const forkMissingThread = await requestJson(
      server,
      "/api/codex/threads/%20/fork",
      { method: "POST" },
    );
    assert.equal(forkMissingThread.status, 400);

    const compactMissingThread = await requestJson(
      server,
      "/api/codex/threads/%20/compact",
      { method: "POST" },
    );
    assert.equal(compactMissingThread.status, 400);

    const archiveMissingThread = await requestJson(
      server,
      "/api/codex/threads/%20/archive",
      { method: "POST" },
    );
    assert.equal(archiveMissingThread.status, 400);

    const agentMissingThread = await requestJson(
      server,
      "/api/codex/threads/%20/agent-threads",
    );
    assert.equal(agentMissingThread.status, 400);

    const missingRequestId = await requestJson(
      server,
      "/api/codex/threads/thread/requests/user-input/%20/respond",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answers: {} }),
      },
    );
    assert.equal(missingRequestId.status, 400);

    const invalidAnswers = await requestJson(
      server,
      "/api/codex/threads/thread/requests/user-input/request-1/respond",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answers: [] }),
      },
    );
    assert.equal(invalidAnswers.status, 400);

    const missingApprovalRequestId = await requestJson(
      server,
      "/api/codex/threads/thread/requests/approvals/%20/respond",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decisionId: "accept" }),
      },
    );
    assert.equal(missingApprovalRequestId.status, 400);

    const invalidApprovalBody = await requestJson(
      server,
      "/api/codex/threads/thread/requests/approvals/request-1/respond",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify([]),
      },
    );
    assert.equal(invalidApprovalBody.status, 400);

    const invalidJson = await requestJson(server, "/api/codex/threads", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{",
    });
    assert.equal(invalidJson.status, 400);

    const invalidThreadSummaryBody = await requestJson(
      server,
      "/api/codex/threads/summaries",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ threadIds: "thread-1" }),
      },
    );
    assert.equal(invalidThreadSummaryBody.status, 400);
  } finally {
    await server.stop();
    await cleanup();
  }
});

test("session routes validate missing session ids", async () => {
  const { rootDir, cleanup } = await createTempCodexDir(
    "server-session-id-validation",
  );
  const server = createServer({ port: 13005, codexDir: rootDir, open: false });

  try {
    await loadStorage();

    const missingContextId = await requestJson(
      server,
      "/api/sessions/%20/context",
    );
    assert.equal(missingContextId.status, 400);
    assert.match(
      (missingContextId.body as { error?: string }).error ?? "",
      /session id is required/i,
    );

    const missingFixId = await requestJson(
      server,
      "/api/sessions/%20/fix-dangling",
      {
        method: "POST",
      },
    );
    assert.equal(missingFixId.status, 400);
    assert.match(
      (missingFixId.body as { error?: string }).error ?? "",
      /session id is required/i,
    );

    const missingDiffId = await requestJson(
      server,
      "/api/sessions/%20/diff?mode=unstaged",
    );
    assert.equal(missingDiffId.status, 400);
    assert.match(
      (missingDiffId.body as { error?: string }).error ?? "",
      /session id is required/i,
    );

    const invalidDiffMode = await requestJson(
      server,
      `/api/sessions/${SESSION_ID}/diff?mode=invalid`,
    );
    assert.equal(invalidDiffMode.status, 400);
    assert.match(
      (invalidDiffMode.body as { error?: string }).error ?? "",
      /mode must be one of/i,
    );

    const missingTerminalCleanId = await requestJson(
      server,
      "/api/sessions/%20/terminal-runs/clean",
      {
        method: "POST",
      },
    );
    assert.equal(missingTerminalCleanId.status, 400);
    assert.match(
      (missingTerminalCleanId.body as { error?: string }).error ?? "",
      /session id is required/i,
    );
  } finally {
    await server.stop();
    await cleanup();
  }
});

test("session diff route returns git unstaged and staged file changes", async () => {
  const { rootDir, sessionsDir, cleanup } =
    await createTempCodexDir("server-diff-route");
  const server = createServer({ port: 13009, codexDir: rootDir, open: false });
  const repoDir = await mkdtemp(join(tmpdir(), "server-diff-repo-"));

  try {
    runGit(repoDir, ["init"]);
    runGit(repoDir, ["config", "user.email", "test@example.com"]);
    runGit(repoDir, ["config", "user.name", "Test User"]);

    await writeFile(join(repoDir, "tracked.txt"), "line one\n", "utf-8");
    runGit(repoDir, ["add", "tracked.txt"]);
    runGit(repoDir, ["commit", "-m", "initial commit"]);

    await writeFile(
      join(repoDir, "tracked.txt"),
      "line one\nline two\n",
      "utf-8",
    );
    await writeFile(join(repoDir, "staged.txt"), "new file\n", "utf-8");
    runGit(repoDir, ["add", "staged.txt"]);
    await writeFile(
      join(repoDir, "untracked.txt"),
      "untracked line\n",
      "utf-8",
    );

    await writeSessionFile(sessionsDir, `${SESSION_ID}.jsonl`, [
      sessionMetaLine(SESSION_ID, repoDir, Date.now()),
      responseItemMessageLine("user", "show diff"),
    ]);

    await loadStorage();

    const unstaged = await requestJson(
      server,
      `/api/sessions/${SESSION_ID}/diff?mode=unstaged`,
    );
    assert.equal(unstaged.status, 200);
    assert.equal(
      (unstaged.body as { files?: Array<{ path: string }> }).files?.some(
        (file) => file.path === "tracked.txt",
      ),
      true,
    );

    const staged = await requestJson(
      server,
      `/api/sessions/${SESSION_ID}/diff?mode=staged`,
    );
    assert.equal(staged.status, 200);
    assert.equal(
      (staged.body as { files?: Array<{ path: string }> }).files?.some(
        (file) => file.path === "staged.txt",
      ),
      true,
    );

    const workingTree = await requestJson(
      server,
      `/api/sessions/${SESSION_ID}/diff?mode=working-tree`,
    );
    assert.equal(workingTree.status, 200);
    const workingTreeFiles =
      (
        workingTree.body as {
          files?: Array<{ path: string; status: string; diff: string }>;
        }
      ).files ?? [];
    assert.deepEqual(
      workingTreeFiles.map((file) => file.path),
      ["staged.txt", "tracked.txt", "untracked.txt"],
    );
    assert.equal(
      workingTreeFiles.find((file) => file.path === "untracked.txt")?.status,
      "A",
    );
    assert.match(
      workingTreeFiles.find((file) => file.path === "untracked.txt")?.diff ??
        "",
      /untracked line/,
    );
  } finally {
    await server.stop();
    await rm(repoDir, { recursive: true, force: true });
    await cleanup();
  }
});

test("workspace Git routes report branch and staging state and validate Git actions", async () => {
  const { rootDir, sessionsDir, cleanup } = await createTempCodexDir(
    "server-git-workspace",
  );
  const server = createServer({ port: 13011, codexDir: rootDir, open: false });
  const repoDir = await mkdtemp(join(tmpdir(), "server-git-workspace-repo-"));

  try {
    runGit(repoDir, ["init"]);
    runGit(repoDir, ["config", "user.email", "test@example.com"]);
    runGit(repoDir, ["config", "user.name", "Test User"]);
    await writeFile(join(repoDir, "tracked.txt"), "base\n", "utf-8");
    runGit(repoDir, ["add", "tracked.txt"]);
    runGit(repoDir, ["commit", "-m", "initial commit"]);
    await writeFile(join(repoDir, "tracked.txt"), "base\nchange\n", "utf-8");
    await writeFile(join(repoDir, "staged.txt"), "staged\n", "utf-8");
    runGit(repoDir, ["add", "staged.txt"]);
    await writeFile(join(repoDir, "untracked.txt"), "untracked\n", "utf-8");
    await writeSessionFile(sessionsDir, `${SESSION_ID}.jsonl`, [
      sessionMetaLine(SESSION_ID, repoDir, Date.now()),
      responseItemMessageLine("user", "show status"),
    ]);
    await loadStorage();

    const status = await requestJson(
      server,
      `/api/plugins/codex-deck.git/routes/sessions/${SESSION_ID}/git/status`,
    );
    assert.equal(status.status, 200);
    const statusBody = status.body as {
      branch: string;
      upstream: string | null;
      changes: Array<{
        path: string;
        indexStatus: string;
        worktreeStatus: string;
        untracked: boolean;
      }>;
      graph: string[];
    };
    assert.ok(statusBody.branch);
    assert.equal(statusBody.upstream, null);
    assert.ok(statusBody.graph.some((line) => line.includes("initial commit")));
    assert.deepEqual(
      statusBody.changes.map((change) => change.path),
      ["staged.txt", "tracked.txt", "untracked.txt"],
    );
    assert.equal(statusBody.changes[0]?.indexStatus, "A");
    assert.equal(statusBody.changes[2]?.untracked, true);

    const unsafeStage = await requestJson(
      server,
      `/api/plugins/codex-deck.git/routes/sessions/${SESSION_ID}/git/action`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "stage", paths: ["outside.txt"] }),
      },
    );
    assert.equal(unsafeStage.status, 409);

    const stage = await requestJson(
      server,
      `/api/plugins/codex-deck.git/routes/sessions/${SESSION_ID}/git/action`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "stage", paths: ["untracked.txt"] }),
      },
    );
    assert.equal(stage.status, 200);
    assert.equal(
      (
        stage.body as { status: { changes: Array<{ indexStatus: string }> } }
      ).status.changes.find((change) => change.indexStatus === "A")
        ?.indexStatus,
      "A",
    );

    const commit = await requestJson(
      server,
      `/api/plugins/codex-deck.git/routes/sessions/${SESSION_ID}/git/action`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "commit",
          message: "commit staged workspace change",
        }),
      },
    );
    assert.equal(commit.status, 200);
    assert.match(
      execFileSync("git", ["log", "-1", "--pretty=%s"], {
        cwd: repoDir,
        encoding: "utf-8",
      }),
      /commit staged workspace change/,
    );
  } finally {
    await server.stop();
    await rm(repoDir, { recursive: true, force: true });
    await cleanup();
  }
});

test("workspace Git routes page the commit graph, read patches and run history actions", async () => {
  const { rootDir, sessionsDir, cleanup } =
    await createTempCodexDir("server-git-graph");
  const server = createServer({ port: 13190, codexDir: rootDir, open: false });
  const repoDir = await mkdtemp(join(tmpdir(), "server-git-graph-repo-"));
  const git = (args: string[]) =>
    execFileSync("git", args, { cwd: repoDir, encoding: "utf-8" }).trim();
  const base = `/api/plugins/codex-deck.git/routes/sessions/${SESSION_ID}/git`;

  try {
    runGit(repoDir, ["init"]);
    runGit(repoDir, ["symbolic-ref", "HEAD", "refs/heads/main"]);
    runGit(repoDir, ["config", "user.email", "test@example.com"]);
    runGit(repoDir, ["config", "user.name", "Test User"]);
    runGit(repoDir, ["config", "commit.gpgsign", "false"]);
    runGit(repoDir, ["config", "tag.gpgsign", "false"]);
    await writeFile(join(repoDir, "a.txt"), "one\n", "utf-8");
    runGit(repoDir, ["add", "a.txt"]);
    runGit(repoDir, ["commit", "-m", "first commit"]);
    runGit(repoDir, ["checkout", "-b", "feature"]);
    await writeFile(join(repoDir, "b.txt"), "bee\n", "utf-8");
    runGit(repoDir, ["add", "b.txt"]);
    runGit(repoDir, ["commit", "-m", "feature work", "-m", "Body line"]);
    const featureCommit = git(["rev-parse", "HEAD"]);
    runGit(repoDir, ["checkout", "main"]);
    await writeFile(join(repoDir, "a.txt"), "one\ntwo\n", "utf-8");
    runGit(repoDir, ["commit", "-am", "second on main"]);
    const secondCommit = git(["rev-parse", "HEAD"]);
    runGit(repoDir, ["merge", "--no-ff", "feature", "-m", "merge feature"]);
    runGit(repoDir, ["tag", "-a", "v2", "-m", "annotated"]);
    await writeFile(join(repoDir, "a.txt"), "one\ntwo\nthree\n", "utf-8");
    await writeFile(join(repoDir, "staged.txt"), "s\n", "utf-8");
    runGit(repoDir, ["add", "staged.txt"]);
    await writeFile(join(repoDir, "new.txt"), "fresh\n", "utf-8");
    await writeSessionFile(sessionsDir, `${SESSION_ID}.jsonl`, [
      sessionMetaLine(SESSION_ID, repoDir, Date.now()),
      responseItemMessageLine("user", "show history"),
    ]);
    await loadStorage();

    const status = await requestJson(server, `${base}/status?graph=none`);
    assert.equal(status.status, 200);
    const statusBody = status.body as {
      head: string;
      branch: string;
      branches: string[];
      graph: string[];
      changes: Array<{
        path: string;
        untracked: boolean;
        stagedCounts?: unknown;
        unstagedCounts?: unknown;
      }>;
    };
    assert.match(statusBody.head, /^[a-f0-9]{40}$/);
    assert.equal(statusBody.branch, "main");
    assert.deepEqual(statusBody.branches.slice(0, 1), ["main"]);
    assert.ok(statusBody.branches.includes("feature"));
    assert.deepEqual(statusBody.graph, []);
    const byPath = new Map(statusBody.changes.map((c) => [c.path, c]));
    assert.deepEqual(byPath.get("a.txt")?.unstagedCounts, {
      additions: 1,
      deletions: 0,
    });
    assert.deepEqual(byPath.get("staged.txt")?.stagedCounts, {
      additions: 1,
      deletions: 0,
    });
    assert.equal(byPath.get("new.txt")?.untracked, true);
    assert.equal(byPath.get("new.txt")?.unstagedCounts, undefined);

    type GraphBody = {
      entries: Array<{
        hashFull: string;
        subject: string;
        message: string;
        parents: string[];
        refs: string[];
      }>;
      branches: Array<{ ref: string; name: string }>;
      hasMore: boolean;
      nextCursor: string | null;
      linear: boolean;
    };
    const graph = await requestJson(server, `${base}/graph`);
    assert.equal(graph.status, 200);
    const graphBody = graph.body as GraphBody;
    assert.equal(graphBody.linear, false);
    assert.equal(graphBody.hasMore, false);
    assert.equal(graphBody.entries[0]?.subject, "merge feature");
    assert.equal(graphBody.entries[0]?.parents.length, 2);
    assert.deepEqual(graphBody.entries[0]?.refs, ["HEAD", "main", "tag: v2"]);
    assert.match(
      graphBody.entries.find((entry) => entry.subject === "feature work")
        ?.message ?? "",
      /Body line/,
    );
    assert.deepEqual(graphBody.branches.map((branch) => branch.name).sort(), [
      "feature",
      "main",
    ]);

    const firstPage = (await requestJson(server, `${base}/graph?count=1`))
      .body as GraphBody;
    assert.equal(firstPage.entries.length, 1);
    assert.equal(firstPage.hasMore, true);
    assert.ok(firstPage.nextCursor);
    const secondPage = (
      await requestJson(
        server,
        `${base}/graph?count=1&cursor=${firstPage.nextCursor}`,
      )
    ).body as GraphBody;
    assert.equal(secondPage.entries.length, 1);
    assert.notEqual(
      secondPage.entries[0]?.hashFull,
      firstPage.entries[0]?.hashFull,
    );

    const featureOnly = (
      await requestJson(
        server,
        `${base}/graph?branch=${encodeURIComponent("refs/heads/feature")}`,
      )
    ).body as GraphBody;
    assert.deepEqual(
      featureOnly.entries.map((entry) => entry.subject),
      ["feature work", "first commit"],
    );
    assert.equal(
      (await requestJson(server, `${base}/graph?branch=feature`)).status,
      400,
    );

    const patch = await requestJson(
      server,
      `${base}/commit?hash=${featureCommit}`,
    );
    assert.equal(patch.status, 200);
    assert.match((patch.body as { diff: string }).diff, /\+\+\+ b\/b\.txt/);
    assert.equal(
      (await requestJson(server, `${base}/commit?hash=--output=x`)).status,
      400,
    );

    const fileDiff = async (path: string, staged: boolean) =>
      requestJson(
        server,
        `${base}/file-diff?path=${encodeURIComponent(path)}&staged=${staged ? 1 : 0}`,
      );
    assert.match(
      ((await fileDiff("a.txt", false)).body as { diff: string }).diff,
      /^\+three$/m,
    );
    assert.match(
      ((await fileDiff("staged.txt", true)).body as { diff: string }).diff,
      /^\+s$/m,
    );
    const untracked = (await fileDiff("new.txt", false)).body as {
      diff: string;
    };
    assert.match(untracked.diff, /new file mode/);
    assert.match(untracked.diff, /^\+fresh$/m);
    assert.equal((await fileDiff("../outside.txt", false)).status, 409);

    const action = (body: unknown) =>
      requestJson(server, `${base}/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    assert.equal(
      (await action({ action: "discard", paths: ["new.txt"] })).status,
      400,
    );
    assert.equal(
      (await action({ action: "discard", paths: ["a.txt"] })).status,
      200,
    );
    assert.equal(await readFile(join(repoDir, "a.txt"), "utf-8"), "one\ntwo\n");
    const unstaged = await action({ action: "unstage", paths: ["staged.txt"] });
    assert.equal(unstaged.status, 200);
    assert.equal(
      (
        unstaged.body as {
          status: { changes: Array<{ path: string; untracked: boolean }> };
        }
      ).status.changes.find((change) => change.path === "staged.txt")
        ?.untracked,
      true,
    );
    assert.equal(
      (await action({ action: "checkout", branch: "missing" })).status,
      400,
    );
    assert.equal(
      (await action({ action: "checkout", branch: "feature" })).status,
      200,
    );
    assert.equal(git(["branch", "--show-current"]), "feature");
    assert.equal(
      (await action({ action: "checkout", branch: "main" })).status,
      200,
    );

    const before = (await requestJson(server, `${base}/graph?count=1`))
      .body as GraphBody;
    assert.equal(
      (await action({ action: "revert", hash: secondCommit })).status,
      200,
    );
    assert.match(git(["log", "-1", "--pretty=%s"]), /^Revert "second on main"/);
    const stale = await requestJson(
      server,
      `${base}/graph?count=1&cursor=${before.nextCursor}`,
    );
    assert.equal(stale.status, 409);
    assert.match((stale.body as { error: string }).error, /changed; refresh/);
    assert.equal(
      (await action({ action: "revert", hash: "deadbeef" })).status,
      400,
    );
  } finally {
    await server.stop();
    await rm(repoDir, { recursive: true, force: true });
    await cleanup();
  }
});

test("session diff last-turn mode falls back to changes since last user input", async () => {
  const { rootDir, sessionsDir, cleanup } = await createTempCodexDir(
    "server-last-turn-fallback",
  );
  const server = createServer({ port: 13010, codexDir: rootDir, open: false });

  try {
    await writeSessionFile(sessionsDir, `${SESSION_ID}.jsonl`, [
      sessionMetaLine(SESSION_ID, "/repo/app", Date.now()),
      responseItemMessageLine("user", "first user input"),
      responseItemRawLine({
        type: "function_call",
        call_id: "call_old",
        name: "edit",
        arguments: {
          file_path: "old-file.ts",
          old_string: "const oldValue = 1;\n",
          new_string: "const oldValue = 2;\n",
        },
      }),
      responseItemMessageLine("user", "latest user input"),
      responseItemRawLine({
        type: "function_call",
        call_id: "call_new",
        name: "edit",
        arguments: {
          file_path: "new-file.ts",
          old_string: "const value = 1;\n",
          new_string: "const value = 2;\n",
        },
      }),
    ]);

    await loadStorage();

    const response = await requestJson(
      server,
      `/api/sessions/${SESSION_ID}/diff?mode=last-turn`,
    );
    assert.equal(response.status, 200);

    const files = (response.body as { files?: Array<{ path: string }> }).files;
    assert.equal(Array.isArray(files), true);
    assert.equal(
      files?.some((file) => file.path === "new-file.ts"),
      true,
    );
    assert.equal(
      files?.some((file) => file.path === "old-file.ts"),
      false,
    );
  } finally {
    await server.stop();
    await cleanup();
  }
});

test("terminal run routes return run list and run output", async () => {
  const { rootDir, sessionsDir, cleanup } = await createTempCodexDir(
    "server-terminal-runs",
  );
  const server = createServer({ port: 13011, codexDir: rootDir, open: false });

  try {
    await writeSessionFile(sessionsDir, `${SESSION_ID}.jsonl`, [
      sessionMetaLine(SESSION_ID, "/repo/app", Date.now()),
      eventMsgLine({
        type: "exec_command_begin",
        source: "unified_exec_startup",
        call_id: "call_bg_1",
        process_id: "1000",
        command: ["bash", "-lc", "echo one"],
      }),
      eventMsgLine({
        type: "exec_command_output_delta",
        call_id: "call_bg_1",
        chunk: Buffer.from("line one\n", "utf-8").toString("base64"),
      }),
      eventMsgLine({
        type: "terminal_interaction",
        call_id: "call_bg_1",
        process_id: "1000",
        stdin: "pwd\n",
      }),
    ]);

    await loadStorage();

    const runsResponse = await requestJson(
      server,
      `/api/sessions/${SESSION_ID}/terminal-runs`,
    );
    assert.equal(runsResponse.status, 200);
    const runs = (runsResponse.body as { runs?: Array<{ processId: string }> })
      .runs;
    assert.equal(Array.isArray(runs), true);
    assert.equal(runs?.[0]?.processId, "1000");

    const outputResponse = await requestJson(
      server,
      `/api/sessions/${SESSION_ID}/terminal-runs/1000`,
    );
    assert.equal(outputResponse.status, 200);
    const output = (outputResponse.body as { output?: string }).output ?? "";
    assert.match(output, /line one/);
    assert.match(output, /\$ pwd/);
  } finally {
    await server.stop();
    await cleanup();
  }
});

test("terminal run output route returns 404 for unknown process id", async () => {
  const { rootDir, sessionsDir, cleanup } = await createTempCodexDir(
    "server-terminal-run-404",
  );
  const server = createServer({ port: 13012, codexDir: rootDir, open: false });

  try {
    await writeSessionFile(sessionsDir, `${SESSION_ID}.jsonl`, [
      sessionMetaLine(SESSION_ID, "/repo/app", Date.now()),
      responseItemMessageLine("user", "hello"),
    ]);

    await loadStorage();

    const response = await requestJson(
      server,
      `/api/sessions/${SESSION_ID}/terminal-runs/4040`,
    );
    assert.equal(response.status, 404);
    assert.match(
      (response.body as { error?: string }).error ?? "",
      /not found/i,
    );
  } finally {
    await server.stop();
    await cleanup();
  }
});

test("terminal run output route merges live app-server deltas", async () => {
  const { rootDir, sessionsDir, cleanup } = await createTempCodexDir(
    "server-terminal-runs-live-merge",
  );
  const server = createServer({ port: 13014, codexDir: rootDir, open: false });

  const mockClient: CodexAppServerClientFacade = {
    listModels: async () => [],
    listCollaborationModes: async () => [],
    createThread: async () => "thread-id",
    sendMessage: async () => ({ turnId: null }),
    getThreadState: async () => ({
      threadId: "thread-id",
      activeTurnId: null,
      isGenerating: false,
      requestedTurnId: null,
      requestedTurnStatus: null,
    }),
    getLastTurnDiff: async () => ({
      threadId: "thread-id",
      turnId: null,
      files: [],
    }),
    interruptThread: async () => undefined,
    listPendingUserInputRequests: () => [],
    submitUserInput: async () => undefined,
    listLiveTerminalRuns: () => [
      {
        threadId: SESSION_ID,
        processId: "1000",
        callId: "call_bg_1",
        command: "bash -lc ./slow_print.sh",
        output: "0\n1\n2\n",
        isRunning: true,
        updatedAt: Date.now(),
      },
    ],
    getLiveTerminalRun: () => ({
      threadId: SESSION_ID,
      processId: "1000",
      callId: "call_bg_1",
      command: "bash -lc ./slow_print.sh",
      output: "0\n1\n2\n",
      isRunning: true,
      updatedAt: Date.now(),
    }),
  };

  try {
    await writeSessionFile(sessionsDir, `${SESSION_ID}.jsonl`, [
      sessionMetaLine(SESSION_ID, "/repo/app", Date.now()),
      responseItemRawLine({
        type: "function_call_output",
        call_id: "call_bg_1",
        output:
          "Chunk ID: x\nProcess running with session ID 1000\nOutput:\n0\n",
      }),
    ]);

    await loadStorage();
    setCodexAppServerClientForTests(mockClient);

    const outputResponse = await requestJson(
      server,
      `/api/sessions/${SESSION_ID}/terminal-runs/1000`,
    );
    assert.equal(outputResponse.status, 200);
    const output = (outputResponse.body as { output?: string }).output ?? "";
    assert.equal(output, "0\n1\n2\n");
    assert.equal(
      (outputResponse.body as { isRunning?: boolean }).isRunning,
      true,
    );
  } finally {
    setCodexAppServerClientForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("terminal runs clean route calls app-server cleanup operation", async () => {
  const { rootDir, sessionsDir, cleanup } = await createTempCodexDir(
    "server-terminal-runs-clean",
  );
  const server = createServer({ port: 13015, codexDir: rootDir, open: false });
  const cleanedThreads: string[] = [];

  const mockClient: CodexAppServerClientFacade = {
    listModels: async () => [],
    listCollaborationModes: async () => [],
    createThread: async () => "thread-id",
    sendMessage: async () => ({ turnId: null }),
    getThreadState: async () => ({
      threadId: "thread-id",
      activeTurnId: null,
      isGenerating: false,
      requestedTurnId: null,
      requestedTurnStatus: null,
    }),
    getLastTurnDiff: async () => ({
      threadId: "thread-id",
      turnId: null,
      files: [],
    }),
    interruptThread: async () => undefined,
    cleanBackgroundTerminals: async (threadId: string) => {
      cleanedThreads.push(threadId);
    },
    listPendingUserInputRequests: () => [],
    submitUserInput: async () => undefined,
  };

  try {
    await writeSessionFile(sessionsDir, `${SESSION_ID}.jsonl`, [
      sessionMetaLine(SESSION_ID, "/repo/app", Date.now()),
      responseItemMessageLine("user", "clean"),
    ]);

    await loadStorage();
    setCodexAppServerClientForTests(mockClient);

    const response = await requestJson(
      server,
      `/api/sessions/${SESSION_ID}/terminal-runs/clean`,
      {
        method: "POST",
      },
    );

    assert.equal(response.status, 200);
    assert.equal((response.body as { ok?: boolean }).ok, true);
    assert.deepEqual(cleanedThreads, [SESSION_ID]);
  } finally {
    setCodexAppServerClientForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("terminal run routes parse exec_command_end-only records", async () => {
  const { rootDir, sessionsDir, cleanup } = await createTempCodexDir(
    "server-terminal-runs-end-only",
  );
  const server = createServer({ port: 13013, codexDir: rootDir, open: false });

  try {
    await writeSessionFile(sessionsDir, `${SESSION_ID}.jsonl`, [
      sessionMetaLine(SESSION_ID, "/repo/app", Date.now()),
      eventMsgLine({
        type: "exec_command_end",
        source: "unified_exec_startup",
        call_id: "call_bg_end_only",
        process_id: "7000",
        command: ["bash", "-lc", "echo done"],
        aggregated_output: "done\n",
      }),
    ]);

    await loadStorage();

    const runsResponse = await requestJson(
      server,
      `/api/sessions/${SESSION_ID}/terminal-runs`,
    );
    assert.equal(runsResponse.status, 200);
    const runs = (runsResponse.body as { runs?: Array<{ processId: string }> })
      .runs;
    assert.equal(runs?.length, 0);

    const outputResponse = await requestJson(
      server,
      `/api/sessions/${SESSION_ID}/terminal-runs/7000`,
    );
    assert.equal(outputResponse.status, 404);
  } finally {
    await server.stop();
    await cleanup();
  }
});

test("skills routes list session-scoped skills and update enabled state", async () => {
  const { rootDir, sessionsDir, cleanup } = await createTempCodexDir(
    "server-skills-routes",
  );
  const server = createServer({ port: 13017, codexDir: rootDir, open: false });
  const projectDir = join(rootDir, "repo");
  await mkdir(projectDir, { recursive: true });

  const listSkillsCalls: Array<{ cwd: string; forceReload?: boolean }> = [];
  const writeSkillCalls: Array<{ path: string; enabled: boolean }> = [];

  const mockClient: CodexAppServerClientFacade = {
    listModels: async () => [],
    listCollaborationModes: async () => [],
    createThread: async () => "thread-id",
    sendMessage: async () => ({ turnId: null }),
    getThreadState: async () => ({
      threadId: "thread-id",
      activeTurnId: null,
      isGenerating: false,
      requestedTurnId: null,
      requestedTurnStatus: null,
    }),
    getLastTurnDiff: async () => ({
      threadId: "thread-id",
      turnId: null,
      files: [],
    }),
    interruptThread: async () => undefined,
    listPendingUserInputRequests: () => [],
    submitUserInput: async () => undefined,
    listSkills: async (input) => {
      listSkillsCalls.push(input);
      return [
        {
          cwd: input.cwd,
          skills: [
            {
              name: "openai-docs",
              description: "Use OpenAI docs.",
              shortDescription: "Docs",
              interface: {
                displayName: "OpenAI Docs",
                shortDescription: "Official docs",
                iconSmall: null,
                iconLarge: null,
                brandColor: null,
                defaultPrompt: null,
              },
              dependencies: null,
              path: `${input.cwd}/.codex/skills/openai-docs/SKILL.md`,
              scope: "repo",
              enabled: true,
            },
          ],
          errors: [],
        },
      ];
    },
    writeSkillConfig: async (path, enabled) => {
      writeSkillCalls.push({ path, enabled });
      return {
        effectiveEnabled: enabled,
      };
    },
  };

  try {
    await writeSessionFile(sessionsDir, `${SESSION_ID}.jsonl`, [
      sessionMetaLine(SESSION_ID, projectDir, Date.now()),
      responseItemMessageLine("user", "skills"),
    ]);

    await loadStorage();
    setCodexAppServerClientForTests(mockClient);

    const listResponse = await requestJson(
      server,
      `/api/sessions/${SESSION_ID}/skills`,
    );
    assert.equal(listResponse.status, 200);
    assert.equal(
      (listResponse.body as { skills?: Array<{ name?: string }> }).skills?.[0]
        ?.name,
      "openai-docs",
    );
    assert.deepEqual(listSkillsCalls, [{ cwd: projectDir }]);

    const configResponse = await requestJson(
      server,
      `/api/sessions/${SESSION_ID}/skills/config`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path: `${projectDir}/.codex/skills/openai-docs/SKILL.md`,
          enabled: false,
        }),
      },
    );
    assert.equal(configResponse.status, 200);
    assert.equal(
      (configResponse.body as { effectiveEnabled?: boolean }).effectiveEnabled,
      false,
    );
    assert.deepEqual(writeSkillCalls, [
      {
        path: `${projectDir}/.codex/skills/openai-docs/SKILL.md`,
        enabled: false,
      },
    ]);
  } finally {
    setCodexAppServerClientForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("message route rejects invalid collaboration mode payload shapes", async () => {
  const { rootDir, cleanup } = await createTempCodexDir(
    "server-collab-validation",
  );
  const server = createServer({ port: 13006, codexDir: rootDir, open: false });

  try {
    await loadStorage();

    const invalidSettings = await requestJson(
      server,
      "/api/codex/threads/thread/messages",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: "hello",
          collaborationMode: { mode: "plan", settings: "bad" },
        }),
      },
    );
    assert.equal(invalidSettings.status, 400);

    const invalidModelType = await requestJson(
      server,
      "/api/codex/threads/thread/messages",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: "hello",
          collaborationMode: { mode: "plan", settings: { model: 123 } },
        }),
      },
    );
    assert.equal(invalidModelType.status, 400);

    const invalidDeveloperInstructions = await requestJson(
      server,
      "/api/codex/threads/thread/messages",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: "hello",
          collaborationMode: {
            mode: "plan",
            settings: { developerInstructions: 123 },
          },
        }),
      },
    );
    assert.equal(invalidDeveloperInstructions.status, 400);
  } finally {
    await server.stop();
    await cleanup();
  }
});

test("message route forwards serviceTier to app-server", async () => {
  const { rootDir, cleanup } = await createTempCodexDir(
    "server-service-tier-forwarding",
  );
  const server = createServer({ port: 13015, codexDir: rootDir, open: false });
  let capturedServiceTier: string | null | undefined;
  let capturedModel: string | null | undefined;
  let capturedEffort: string | null | undefined;

  const mockClient: CodexAppServerClientFacade = {
    listModels: async () => [],
    listCollaborationModes: async () => [],
    createThread: async () => "thread-id",
    sendMessage: async (input) => {
      capturedServiceTier = input.serviceTier;
      capturedModel = input.model;
      capturedEffort = input.effort;
      return { turnId: "turn-fast" };
    },
    getThreadState: async () => ({
      threadId: "thread-id",
      activeTurnId: null,
      isGenerating: false,
      requestedTurnId: null,
      requestedTurnStatus: null,
    }),
    getLastTurnDiff: async () => ({
      threadId: "thread-id",
      turnId: null,
      files: [],
    }),
    interruptThread: async () => undefined,
    listPendingUserInputRequests: () => [],
    submitUserInput: async () => undefined,
  };

  try {
    await loadStorage();
    setCodexAppServerClientForTests(mockClient);

    const response = await requestJson(
      server,
      "/api/codex/threads/thread/messages",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: "hello",
          model: "custom/provider-model",
          serviceTier: "fast",
          effort: "ultra",
        }),
      },
    );

    assert.equal(response.status, 200);
    assert.equal(
      (response.body as { turnId?: string | null }).turnId,
      "turn-fast",
    );
    assert.equal(capturedServiceTier, "fast");
    assert.equal(capturedModel, "custom/provider-model");
    assert.equal(capturedEffort, "ultra");
  } finally {
    setCodexAppServerClientForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("message route strips null collaboration mode overrides before forwarding", async () => {
  const { rootDir, cleanup } = await createTempCodexDir(
    "server-collab-forwarding",
  );
  const server = createServer({ port: 13018, codexDir: rootDir, open: false });
  const capturedCollaborationModes: Array<unknown> = [];

  const mockClient: CodexAppServerClientFacade = {
    listModels: async () => [],
    listCollaborationModes: async () => [],
    createThread: async () => "thread-id",
    sendMessage: async (input) => {
      capturedCollaborationModes.push(input.collaborationMode);
      return { turnId: `turn-${capturedCollaborationModes.length}` };
    },
    getThreadState: async () => ({
      threadId: "thread-id",
      activeTurnId: null,
      isGenerating: false,
      requestedTurnId: null,
      requestedTurnStatus: null,
    }),
    getLastTurnDiff: async () => ({
      threadId: "thread-id",
      turnId: null,
      files: [],
    }),
    interruptThread: async () => undefined,
    listPendingUserInputRequests: () => [],
    submitUserInput: async () => undefined,
  };

  try {
    await loadStorage();
    setCodexAppServerClientForTests(mockClient);

    const allNullResponse = await requestJson(
      server,
      "/api/codex/threads/thread/messages",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: "hello",
          collaborationMode: {
            mode: "plan",
            settings: {
              model: null,
              reasoningEffort: null,
              developerInstructions: null,
            },
          },
        }),
      },
    );

    const mixedResponse = await requestJson(
      server,
      "/api/codex/threads/thread/messages",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: "hello again",
          collaborationMode: {
            mode: "plan",
            settings: {
              model: null,
              reasoningEffort: "future-effort",
              developerInstructions: null,
            },
          },
        }),
      },
    );

    assert.equal(allNullResponse.status, 200);
    assert.equal(mixedResponse.status, 200);
    assert.deepEqual(capturedCollaborationModes, [
      { mode: "plan" },
      {
        mode: "plan",
        settings: {
          reasoningEffort: "future-effort",
        },
      },
    ]);
  } finally {
    setCodexAppServerClientForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("thread management routes forward rename/fork/archive/compact/agent requests", async () => {
  const { rootDir, cleanup } = await createTempCodexDir(
    "server-thread-management",
  );
  const server = createServer({ port: 13016, codexDir: rootDir, open: false });
  const renamedThreads: Array<{ threadId: string; name: string }> = [];
  const threadManagementCalls: string[] = [];
  const injectedThreadItems: Array<{
    threadId: string;
    items: Record<string, unknown>[];
  }> = [];
  const compactedThreads: string[] = [];
  const archivedThreads: string[] = [];
  const goalUpdates: Array<{
    threadId: string;
    objective?: string | null;
    status?: string | null;
    tokenBudget?: number | null;
  }> = [];
  const clearedGoals: string[] = [];

  const threadMain = {
    threadId: "thread-main",
    name: "Main Thread",
    preview: "main preview",
    cwd: "/repo/main",
    agentNickname: null,
    agentRole: null,
    status: "active" as const,
    updatedAt: Date.now(),
  };
  const threadAgent = {
    threadId: "thread-agent",
    name: "Agent Thread",
    preview: "agent preview",
    cwd: "/repo/main",
    agentNickname: "atlas",
    agentRole: "explorer",
    parentThreadId: "thread-main",
    canAcceptDirectInput: false,
    agentPath: "/root/agent",
    source: "subagent_thread_spawn",
    status: "idle" as const,
    updatedAt: Date.now() - 1000,
  };

  const mockClient: CodexAppServerClientFacade = {
    listModels: async () => [],
    listCollaborationModes: async () => [],
    createThread: async () => "thread-id",
    setThreadName: async (threadId: string, name: string) => {
      threadManagementCalls.push(`rename:${threadId}`);
      renamedThreads.push({ threadId, name });
    },
    forkThread: async (threadId: string) => {
      threadManagementCalls.push(`fork:${threadId}`);
      return {
        ...threadAgent,
        threadId: `thread-forked-${threadManagementCalls.length}`,
        name: "Forked Thread",
      };
    },
    injectThreadItems: async (
      threadId: string,
      items: Record<string, unknown>[],
    ) => {
      threadManagementCalls.push(`inject:${threadId}`);
      injectedThreadItems.push({ threadId, items });
    },
    compactThread: async (threadId: string) => {
      threadManagementCalls.push(`compact:${threadId}`);
      compactedThreads.push(threadId);
    },
    archiveThread: async (threadId: string) => {
      threadManagementCalls.push(`archive:${threadId}`);
      archivedThreads.push(threadId);
    },
    getThreadGoal: async (threadId: string) => ({
      threadId,
      objective: "Improve benchmark coverage",
      status: "active",
      tokenBudget: null,
      tokensUsed: 0,
      timeUsedSeconds: 0,
      createdAt: 100,
      updatedAt: 100,
    }),
    setThreadGoal: async (input) => {
      goalUpdates.push(input);
      return {
        threadId: input.threadId,
        objective: input.objective ?? "Improve benchmark coverage",
        status: input.status ?? "active",
        tokenBudget: input.tokenBudget ?? null,
        tokensUsed: 0,
        timeUsedSeconds: 0,
        createdAt: 100,
        updatedAt: 101,
      };
    },
    clearThreadGoal: async (threadId: string) => {
      clearedGoals.push(threadId);
      return true;
    },
    getThreadSummary: async (threadId: string) => {
      if (threadId === threadMain.threadId) {
        return threadMain;
      }
      if (threadId === threadAgent.threadId) {
        return threadAgent;
      }
      throw new Error("thread not found");
    },
    listLoadedThreadIds: async () => [
      threadMain.threadId,
      threadAgent.threadId,
    ],
    sendMessage: async () => ({ turnId: null }),
    getThreadState: async () => ({
      threadId: "thread-id",
      activeTurnId: null,
      isGenerating: false,
      requestedTurnId: null,
      requestedTurnStatus: null,
    }),
    getLastTurnDiff: async () => ({
      threadId: "thread-id",
      turnId: null,
      files: [],
    }),
    interruptThread: async () => undefined,
    listPendingUserInputRequests: () => [],
    submitUserInput: async () => undefined,
  };

  try {
    await loadStorage();
    setCodexAppServerClientForTests(mockClient);

    const renameResponse = await requestJson(
      server,
      "/api/codex/threads/thread-main/name",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Renamed Thread" }),
      },
    );
    assert.equal(renameResponse.status, 200);
    assert.deepEqual(renamedThreads, [
      { threadId: "thread-main", name: "Renamed Thread" },
    ]);

    const forkResponse = await requestJson(
      server,
      "/api/codex/threads/thread-main/fork",
      {
        method: "POST",
      },
    );
    assert.equal(forkResponse.status, 200);
    assert.equal(
      (forkResponse.body as { thread?: { threadId?: string } }).thread
        ?.threadId,
      "thread-forked-2",
    );

    const sideResponse = await requestJson(
      server,
      "/api/codex/threads/thread-main/side",
      {
        method: "POST",
      },
    );
    assert.equal(sideResponse.status, 200);
    assert.equal(
      (sideResponse.body as { thread?: { threadId?: string } }).thread
        ?.threadId,
      "thread-forked-3",
    );
    assert.equal(
      (sideResponse.body as { parentThreadId?: string }).parentThreadId,
      "thread-main",
    );
    assert.equal(
      existsSync(join(rootDir, "codex-deck", "session-origins")),
      false,
    );
    assert.deepEqual(threadManagementCalls.slice(1, 3), [
      "fork:thread-main",
      "fork:thread-main",
    ]);
    assert.equal(threadManagementCalls[3], "inject:thread-forked-3");
    assert.equal(injectedThreadItems.length, 1);
    assert.equal(injectedThreadItems[0]?.threadId, "thread-forked-3");
    const boundaryItem = injectedThreadItems[0]?.items[0] as
      | {
          type?: unknown;
          role?: unknown;
          content?: Array<{ type?: unknown; text?: unknown }>;
        }
      | undefined;
    assert.equal(boundaryItem?.type, "message");
    assert.equal(boundaryItem?.role, "user");
    assert.equal(boundaryItem?.content?.[0]?.type, "input_text");
    assert.match(
      String(boundaryItem?.content?.[0]?.text ?? ""),
      /Side conversation boundary/,
    );

    const compactResponse = await requestJson(
      server,
      "/api/codex/threads/thread-main/compact",
      {
        method: "POST",
      },
    );
    assert.equal(compactResponse.status, 200);
    assert.deepEqual(compactedThreads, ["thread-main"]);

    const archiveResponse = await requestJson(
      server,
      "/api/codex/threads/thread-main/archive",
      {
        method: "POST",
      },
    );
    assert.equal(archiveResponse.status, 200);
    assert.deepEqual(archivedThreads, ["thread-main"]);
    const archivePayload = archiveResponse.body as { ok?: boolean };
    assert.equal(archivePayload.ok, true);

    const goalGetResponse = await requestJson(
      server,
      "/api/codex/threads/thread-main/goal",
    );
    assert.equal(goalGetResponse.status, 200);
    assert.equal(
      (goalGetResponse.body as { goal?: { objective?: string } }).goal
        ?.objective,
      "Improve benchmark coverage",
    );

    const goalSetResponse = await requestJson(
      server,
      "/api/codex/threads/thread-main/goal",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          objective: "Ship /goal support",
          status: "active",
        }),
      },
    );
    assert.equal(goalSetResponse.status, 200);
    assert.deepEqual(goalUpdates, [
      {
        threadId: "thread-main",
        objective: "Ship /goal support",
        status: "active",
      },
    ]);

    const goalClearResponse = await requestJson(
      server,
      "/api/codex/threads/thread-main/goal",
      {
        method: "DELETE",
      },
    );
    assert.equal(goalClearResponse.status, 200);
    assert.deepEqual(clearedGoals, ["thread-main"]);

    const agentThreadsResponse = await requestJson(
      server,
      "/api/codex/threads/thread-main/agent-threads",
    );
    assert.equal(agentThreadsResponse.status, 200);
    const agentThreads =
      (agentThreadsResponse.body as { threads?: Array<{ threadId: string }> })
        .threads ?? [];
    assert.deepEqual(
      agentThreads.map((thread) => thread.threadId),
      ["thread-agent"],
    );

    const summariesResponse = await requestJson(
      server,
      "/api/codex/threads/summaries",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          threadIds: ["thread-main", "thread-agent", "unknown-thread"],
        }),
      },
    );
    assert.equal(summariesResponse.status, 200);
    const summaries =
      (summariesResponse.body as { threads?: Array<{ threadId: string }> })
        .threads ?? [];
    assert.deepEqual(summaries.map((thread) => thread.threadId).sort(), [
      "thread-agent",
      "thread-main",
    ]);
  } finally {
    setCodexAppServerClientForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("agent routes enforce descendants and forward parent-mediated actions", async () => {
  const { rootDir, cleanup } = await createTempCodexDir("server-agent-actions");
  const server = createServer({ port: 13017, codexDir: rootDir, open: false });
  const sentMessages: Array<{ threadId: string; text?: string }> = [];
  const waitConfigCwds: Array<string | null> = [];
  const makeSummary = (
    threadId: string,
    parentThreadId: string | null,
    canAcceptDirectInput: boolean,
    agentPath: string | null,
    updatedAt: number,
  ) => ({
    threadId,
    name: threadId,
    preview: `${threadId} preview`,
    cwd: "/repo",
    agentNickname: null,
    agentRole: null,
    parentThreadId,
    canAcceptDirectInput,
    agentPath,
    source: parentThreadId ? "subagent_thread_spawn" : "cli",
    status: "idle" as const,
    updatedAt,
  });
  const summaries = [
    makeSummary("root-thread", null, true, null, 10),
    makeSummary("child-thread", "root-thread", false, "/root/child", 30),
    makeSummary(
      "grandchild-thread",
      "child-thread",
      false,
      "/root/child/grandchild",
      20,
    ),
    makeSummary("unrelated-thread", "other-root", false, "/other/agent", 40),
    makeSummary("other-root", null, true, null, 50),
  ];
  const summariesById = new Map(
    summaries.map((summary) => [summary.threadId, summary]),
  );

  const mockClient: CodexAppServerClientFacade = {
    listModels: async () => [],
    listCollaborationModes: async () => [],
    createThread: async () => "unused-thread",
    listAgentThreads: async () => summaries,
    getThreadSummary: async (threadId: string) => {
      const summary = summariesById.get(threadId);
      if (!summary) {
        throw new Error("thread not found");
      }
      return summary;
    },
    getAgentWaitConfig: async (cwd) => {
      waitConfigCwds.push(cwd ?? null);
      return {
        minTimeoutMs: 500,
        maxTimeoutMs: 1_000,
        defaultTimeoutMs: 750,
      };
    },
    sendMessage: async (input) => {
      sentMessages.push(input);
      return { turnId: "turn-agent-action" };
    },
    getThreadState: async () => ({
      threadId: "root-thread",
      activeTurnId: null,
      isGenerating: false,
      requestedTurnId: null,
      requestedTurnStatus: null,
    }),
    getLastTurnDiff: async () => ({
      threadId: "root-thread",
      turnId: null,
      files: [],
    }),
    interruptThread: async () => undefined,
    listPendingUserInputRequests: () => [],
    submitUserInput: async () => undefined,
  };

  try {
    await loadStorage();
    setCodexAppServerClientForTests(mockClient);

    const descendantsResponse = await requestJson(
      server,
      "/api/codex/threads/root-thread/agent-threads",
    );
    assert.equal(descendantsResponse.status, 200);
    assert.deepEqual(
      (
        descendantsResponse.body as {
          threads?: Array<{ threadId: string }>;
        }
      ).threads?.map((thread) => thread.threadId),
      ["child-thread", "grandchild-thread"],
    );

    const waitConfigResponse = await requestJson(
      server,
      "/api/codex/threads/root-thread/agent-wait-config",
    );
    assert.equal(waitConfigResponse.status, 200);
    assert.deepEqual(waitConfigResponse.body, {
      minTimeoutMs: 500,
      maxTimeoutMs: 1_000,
      defaultTimeoutMs: 750,
    });

    const unrelatedResponse = await requestJson(
      server,
      "/api/codex/threads/root-thread/agent-actions",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "send_message",
          targetThreadId: "unrelated-thread",
          message: "should be rejected",
        }),
      },
    );
    assert.equal(unrelatedResponse.status, 404);
    assert.equal(sentMessages.length, 0);

    const sendResponse = await requestJson(
      server,
      "/api/codex/threads/root-thread/agent-actions",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "send_message",
          targetThreadId: "grandchild-thread",
          message: "Inspect the failing test",
        }),
      },
    );
    assert.equal(sendResponse.status, 200);
    assert.match(
      sentMessages[0]?.text ?? "",
      /Invoke the collaboration tool `send_message` now/,
    );
    assert.match(
      sentMessages[0]?.text ?? "",
      /"target":"\/root\/child\/grandchild"/,
    );
    assert.match(sentMessages[0]?.text ?? "", /Inspect the failing test/);

    const followupResponse = await requestJson(
      server,
      "/api/codex/threads/root-thread/agent-actions",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "followup_task",
          targetThreadId: "child-thread",
          message: "Run the focused test",
        }),
      },
    );
    assert.equal(followupResponse.status, 200);
    assert.match(
      sentMessages[1]?.text ?? "",
      /Invoke the collaboration tool `followup_task` now/,
    );

    const waitResponse = await requestJson(
      server,
      "/api/codex/threads/root-thread/agent-actions",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "wait",
          targetThreadId: "child-thread",
          timeoutMs: 750,
        }),
      },
    );
    assert.equal(waitResponse.status, 200);
    assert.match(
      sentMessages[2]?.text ?? "",
      /Invoke the collaboration tool `wait_agent` now/,
    );
    assert.match(sentMessages[2]?.text ?? "", /\{"timeout_ms":750\}/);

    const shortWaitResponse = await requestJson(
      server,
      "/api/codex/threads/root-thread/agent-actions",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "wait",
          targetThreadId: "child-thread",
          timeoutMs: 499,
        }),
      },
    );
    assert.equal(shortWaitResponse.status, 400);
    assert.match(
      String((shortWaitResponse.body as { error?: unknown }).error),
      /between 500 and 1000/,
    );
    assert.equal(sentMessages.length, 3);

    const interruptResponse = await requestJson(
      server,
      "/api/codex/threads/root-thread/agent-actions",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "interrupt_agent",
          targetThreadId: "child-thread",
        }),
      },
    );
    assert.equal(interruptResponse.status, 200);
    assert.match(
      sentMessages[3]?.text ?? "",
      /Invoke the collaboration tool `interrupt_agent` now/,
    );

    const directChildResponse = await requestJson(
      server,
      "/api/codex/threads/child-thread/messages",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "direct child input" }),
      },
    );
    assert.equal(directChildResponse.status, 403);
    assert.equal(sentMessages.length, 4);
    assert.deepEqual(waitConfigCwds, ["/repo", "/repo", "/repo"]);
  } finally {
    setCodexAppServerClientForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("conversation route returns empty list for unknown session", async () => {
  const { rootDir, cleanup } = await createTempCodexDir(
    "server-conversation-missing",
  );
  const server = createServer({ port: 13007, codexDir: rootDir, open: false });

  try {
    await loadStorage();
    const response = await requestJson(
      server,
      "/api/conversation/unknown-session",
    );
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, []);
  } finally {
    await server.stop();
    await cleanup();
  }
});

test("thread state route keeps an accepted first turn running before startup notifications or its session file", async () => {
  const { rootDir, sessionsDir, cleanup } = await createTempCodexDir(
    "server-state-first-turn",
  );
  const server = createServer({ port: 13012, codexDir: rootDir, open: false });
  const client = new appServerTestOnly.CodexAppServerClient();
  const rpc = client as unknown as {
    request(method: string): Promise<unknown>;
    handleServerNotification(method: string, params: unknown): void;
  };
  rpc.request = async (method) => {
    if (method === "config/read") return { config: {} };
    if (method === "thread/settings/update") return {};
    if (method === "turn/start") return { turn: { id: "first-turn" } };
    assert.equal(method, "thread/read");
    return { thread: { status: { type: "idle" }, turns: [] } };
  };

  try {
    await loadStorage();
    setCodexAppServerClientForTests({
      listModels: () => client.listModels(),
      listCollaborationModes: () => client.listCollaborationModes(),
      createThread: (input) => client.createThread(input),
      sendMessage: (input) => client.sendMessage(input),
      getThreadState: (id, turnId) => client.getThreadState(id, turnId),
      getLastTurnDiff: (id) => client.getLastTurnDiff(id),
      interruptThread: (id) => client.interruptThread(id),
      listPendingUserInputRequests: (id) =>
        client.listPendingUserInputRequests(id),
      submitUserInput: (id, requestId, response) =>
        client.submitUserInput(id, requestId, response),
    });
    const sent = await requestJson(
      server,
      `/api/codex/threads/${SESSION_ID}/messages`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "hello" }),
      },
    );
    assert.equal(sent.status, 200);
    assert.deepEqual(sent.body, { ok: true, turnId: "first-turn" });

    const path = `/api/codex/threads/${SESSION_ID}/state?turnId=first-turn`;
    const running = await requestJson(server, path);
    assert.equal(running.status, 200);
    assert.deepEqual(running.body, {
      threadId: SESSION_ID,
      activeTurnId: "first-turn",
      isGenerating: true,
      requestedTurnId: "first-turn",
      requestedTurnStatus: "inProgress",
      statusDetails: null,
    });

    rpc.handleServerNotification("turn/completed", {
      threadId: SESSION_ID,
      turn: { id: "first-turn", status: "completed" },
    });
    const completed = await requestJson(server, path);
    assert.equal(completed.status, 200);
    assert.equal(
      (completed.body as { isGenerating: boolean }).isGenerating,
      false,
    );
    assert.equal(existsSync(join(sessionsDir, `${SESSION_ID}.jsonl`)), false);
  } finally {
    setCodexAppServerClientForTests(null);
    await client.close();
    await server.stop();
    await cleanup();
  }
});

test("thread state route preserves non-generating state when session log has no dangling turn", async () => {
  const { rootDir, sessionsDir, cleanup } =
    await createTempCodexDir("server-state-idle");
  const server = createServer({ port: 13008, codexDir: rootDir, open: false });

  const mockClient: CodexAppServerClientFacade = {
    listModels: async () => [],
    listCollaborationModes: async () => [],
    createThread: async () => "thread-id",
    sendMessage: async () => ({ turnId: null }),
    getThreadState: async () => ({
      threadId: SESSION_ID,
      activeTurnId: null,
      isGenerating: false,
      requestedTurnId: "turn-done",
      requestedTurnStatus: null,
    }),
    getLastTurnDiff: async () => ({
      threadId: "thread-id",
      turnId: null,
      files: [],
    }),
    interruptThread: async () => undefined,
    listPendingUserInputRequests: () => [],
    submitUserInput: async () => undefined,
  };

  try {
    await writeSessionFile(sessionsDir, `${SESSION_ID}.jsonl`, [
      sessionMetaLine(SESSION_ID, "/repo/app", Date.now()),
      eventMsgLine({ type: "task_started", turn_id: "turn-done" }),
      eventMsgLine({ type: "task_complete", turn_id: "turn-done" }),
    ]);

    await loadStorage();
    setCodexAppServerClientForTests(mockClient);

    const response = await requestJson(
      server,
      `/api/codex/threads/${SESSION_ID}/state?turnId=turn-done`,
    );
    assert.equal(response.status, 200);
    assert.equal(
      (response.body as { isGenerating?: boolean }).isGenerating,
      false,
    );
    assert.equal(
      (response.body as { activeTurnId?: string | null }).activeTurnId,
      null,
    );
    assert.equal(
      (response.body as { requestedTurnStatus?: string | null })
        .requestedTurnStatus,
      null,
    );
  } finally {
    setCodexAppServerClientForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("thread state route includes live provider details for api key auth", async () => {
  const { rootDir, sessionsDir, cleanup } = await createTempCodexDir(
    "server-state-live-status-api-key",
  );
  const server = createServer({ port: 13030, codexDir: rootDir, open: false });

  const mockClient: CodexAppServerClientFacade = {
    listModels: async () => [],
    listCollaborationModes: async () => [],
    createThread: async () => "thread-id",
    sendMessage: async () => ({ turnId: null }),
    getThreadState: async () => ({
      threadId: SESSION_ID,
      activeTurnId: null,
      isGenerating: false,
      requestedTurnId: null,
      requestedTurnStatus: null,
    }),
    getThreadLiveStatus: async () => ({
      threadId: SESSION_ID,
      authMode: "apiKey",
      providerId: "openai",
      providerUrl: "https://api.openai.com/v1",
      apiKeyMasked: "sk-2h****jf8a7",
      showProviderDetails: true,
      serviceTier: "fast",
      fastMode: true,
    }),
    getLastTurnDiff: async () => ({
      threadId: "thread-id",
      turnId: null,
      files: [],
    }),
    interruptThread: async () => undefined,
    listPendingUserInputRequests: () => [],
    submitUserInput: async () => undefined,
  };

  try {
    await writeSessionFile(sessionsDir, `${SESSION_ID}.jsonl`, [
      sessionMetaLine(SESSION_ID, "/repo/app", Date.now()),
    ]);

    await loadStorage();
    setCodexAppServerClientForTests(mockClient);

    const response = await requestJson(
      server,
      `/api/codex/threads/${SESSION_ID}/state?includeStatusDetails=true`,
    );
    assert.equal(response.status, 200);
    assert.deepEqual(
      (response.body as { statusDetails?: unknown }).statusDetails,
      {
        authMode: "apiKey",
        fastMode: true,
        serviceTier: "fast",
        provider: {
          id: "openai",
          url: "https://api.openai.com/v1",
          apiKeyMasked: "sk-2h****jf8a7",
        },
      },
    );
  } finally {
    setCodexAppServerClientForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("thread state route hides provider details for login auth", async () => {
  const { rootDir, sessionsDir, cleanup } = await createTempCodexDir(
    "server-state-live-status-login",
  );
  const server = createServer({ port: 13031, codexDir: rootDir, open: false });

  const mockClient: CodexAppServerClientFacade = {
    listModels: async () => [],
    listCollaborationModes: async () => [],
    createThread: async () => "thread-id",
    sendMessage: async () => ({ turnId: null }),
    getThreadState: async () => ({
      threadId: SESSION_ID,
      activeTurnId: null,
      isGenerating: false,
      requestedTurnId: null,
      requestedTurnStatus: null,
    }),
    getThreadLiveStatus: async () => ({
      threadId: SESSION_ID,
      authMode: "chatgpt",
      providerId: "openai",
      providerUrl: null,
      apiKeyMasked: null,
      showProviderDetails: false,
      serviceTier: null,
      fastMode: false,
    }),
    getLastTurnDiff: async () => ({
      threadId: "thread-id",
      turnId: null,
      files: [],
    }),
    interruptThread: async () => undefined,
    listPendingUserInputRequests: () => [],
    submitUserInput: async () => undefined,
  };

  try {
    await writeSessionFile(sessionsDir, `${SESSION_ID}.jsonl`, [
      sessionMetaLine(SESSION_ID, "/repo/app", Date.now()),
    ]);

    await loadStorage();
    setCodexAppServerClientForTests(mockClient);

    const response = await requestJson(
      server,
      `/api/codex/threads/${SESSION_ID}/state?includeStatusDetails=true`,
    );
    assert.equal(response.status, 200);
    assert.deepEqual(
      (response.body as { statusDetails?: unknown }).statusDetails,
      {
        authMode: "chatgpt",
        fastMode: false,
        serviceTier: null,
        provider: null,
      },
    );
  } finally {
    setCodexAppServerClientForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("thread state route includes provider details for env-key-backed auth without apiKey mode", async () => {
  const { rootDir, sessionsDir, cleanup } = await createTempCodexDir(
    "server-state-live-status-env-key",
  );
  const server = createServer({ port: 13032, codexDir: rootDir, open: false });

  const mockClient: CodexAppServerClientFacade = {
    listModels: async () => [],
    listCollaborationModes: async () => [],
    createThread: async () => "thread-id",
    sendMessage: async () => ({ turnId: null }),
    getThreadState: async () => ({
      threadId: SESSION_ID,
      activeTurnId: null,
      isGenerating: false,
      requestedTurnId: null,
      requestedTurnStatus: null,
    }),
    getThreadLiveStatus: async () => ({
      threadId: SESSION_ID,
      authMode: null,
      providerId: "openai",
      providerUrl: "https://api.openai.com/v1",
      apiKeyMasked: "sk-2h****jf8a7",
      showProviderDetails: true,
      serviceTier: "flex",
      fastMode: false,
    }),
    getLastTurnDiff: async () => ({
      threadId: "thread-id",
      turnId: null,
      files: [],
    }),
    interruptThread: async () => undefined,
    listPendingUserInputRequests: () => [],
    submitUserInput: async () => undefined,
  };

  try {
    await writeSessionFile(sessionsDir, `${SESSION_ID}.jsonl`, [
      sessionMetaLine(SESSION_ID, "/repo/app", Date.now()),
    ]);

    await loadStorage();
    setCodexAppServerClientForTests(mockClient);

    const response = await requestJson(
      server,
      `/api/codex/threads/${SESSION_ID}/state?includeStatusDetails=true`,
    );
    assert.equal(response.status, 200);
    assert.deepEqual(
      (response.body as { statusDetails?: unknown }).statusDetails,
      {
        authMode: null,
        fastMode: false,
        serviceTier: "flex",
        provider: {
          id: "openai",
          url: "https://api.openai.com/v1",
          apiKeyMasked: "sk-2h****jf8a7",
        },
      },
    );
  } finally {
    setCodexAppServerClientForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("thread state route returns unavailable-ready provider fields for non-login auth when details are missing", async () => {
  const { rootDir, sessionsDir, cleanup } = await createTempCodexDir(
    "server-state-live-status-unavailable-provider",
  );
  const server = createServer({ port: 13033, codexDir: rootDir, open: false });

  const mockClient: CodexAppServerClientFacade = {
    listModels: async () => [],
    listCollaborationModes: async () => [],
    createThread: async () => "thread-id",
    sendMessage: async () => ({ turnId: null }),
    getThreadState: async () => ({
      threadId: SESSION_ID,
      activeTurnId: null,
      isGenerating: false,
      requestedTurnId: null,
      requestedTurnStatus: null,
    }),
    getThreadLiveStatus: async () => ({
      threadId: SESSION_ID,
      authMode: null,
      providerId: null,
      providerUrl: null,
      apiKeyMasked: null,
      showProviderDetails: true,
      serviceTier: "flex",
      fastMode: false,
    }),
    getLastTurnDiff: async () => ({
      threadId: "thread-id",
      turnId: null,
      files: [],
    }),
    interruptThread: async () => undefined,
    listPendingUserInputRequests: () => [],
    submitUserInput: async () => undefined,
  };

  try {
    await writeSessionFile(sessionsDir, `${SESSION_ID}.jsonl`, [
      sessionMetaLine(SESSION_ID, "/repo/app", Date.now()),
    ]);

    await loadStorage();
    setCodexAppServerClientForTests(mockClient);

    const response = await requestJson(
      server,
      `/api/codex/threads/${SESSION_ID}/state?includeStatusDetails=true`,
    );
    assert.equal(response.status, 200);
    assert.deepEqual(
      (response.body as { statusDetails?: unknown }).statusDetails,
      {
        authMode: null,
        fastMode: false,
        serviceTier: "flex",
        provider: {
          id: null,
          url: null,
          apiKeyMasked: null,
        },
      },
    );
  } finally {
    setCodexAppServerClientForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("thread state route clears ambiguous generating state when session log has no dangling turn", async () => {
  const { rootDir, sessionsDir, cleanup } = await createTempCodexDir(
    "server-state-ambiguous-idle",
  );
  const server = createServer({ port: 13013, codexDir: rootDir, open: false });

  const mockClient: CodexAppServerClientFacade = {
    listModels: async () => [],
    listCollaborationModes: async () => [],
    createThread: async () => "thread-id",
    sendMessage: async () => ({ turnId: null }),
    getThreadState: async () => ({
      threadId: SESSION_ID,
      activeTurnId: null,
      isGenerating: true,
      requestedTurnId: "turn-done",
      requestedTurnStatus: null,
    }),
    getLastTurnDiff: async () => ({
      threadId: "thread-id",
      turnId: null,
      files: [],
    }),
    interruptThread: async () => undefined,
    listPendingUserInputRequests: () => [],
    submitUserInput: async () => undefined,
  };

  try {
    await writeSessionFile(sessionsDir, `${SESSION_ID}.jsonl`, [
      sessionMetaLine(SESSION_ID, "/repo/app", Date.now()),
      eventMsgLine({ type: "task_started", turn_id: "turn-done" }),
      eventMsgLine({ type: "task_complete", turn_id: "turn-done" }),
    ]);

    await loadStorage();
    setCodexAppServerClientForTests(mockClient);

    const response = await requestJson(
      server,
      `/api/codex/threads/${SESSION_ID}/state?turnId=turn-done`,
    );
    assert.equal(response.status, 200);
    assert.equal(
      (response.body as { isGenerating?: boolean }).isGenerating,
      false,
    );
    assert.equal(
      (response.body as { activeTurnId?: string | null }).activeTurnId,
      null,
    );
    assert.equal(
      (response.body as { requestedTurnStatus?: string | null })
        .requestedTurnStatus,
      null,
    );
  } finally {
    setCodexAppServerClientForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("thread state route preserves ambiguous generating state when session log still dangles", async () => {
  const { rootDir, sessionsDir, cleanup } = await createTempCodexDir(
    "server-state-ambiguous-dangling",
  );
  const server = createServer({ port: 13014, codexDir: rootDir, open: false });

  const mockClient: CodexAppServerClientFacade = {
    listModels: async () => [],
    listCollaborationModes: async () => [],
    createThread: async () => "thread-id",
    sendMessage: async () => ({ turnId: null }),
    getThreadState: async () => ({
      threadId: SESSION_ID,
      activeTurnId: null,
      isGenerating: true,
      requestedTurnId: "turn-live",
      requestedTurnStatus: null,
    }),
    getLastTurnDiff: async () => ({
      threadId: "thread-id",
      turnId: null,
      files: [],
    }),
    interruptThread: async () => undefined,
    listPendingUserInputRequests: () => [],
    submitUserInput: async () => undefined,
  };

  try {
    await writeSessionFile(sessionsDir, `${SESSION_ID}.jsonl`, [
      sessionMetaLine(SESSION_ID, "/repo/app", Date.now()),
      eventMsgLine({ type: "task_started", turn_id: "turn-live" }),
    ]);

    await loadStorage();
    setCodexAppServerClientForTests(mockClient);

    const response = await requestJson(
      server,
      `/api/codex/threads/${SESSION_ID}/state?turnId=turn-live`,
    );
    assert.equal(response.status, 200);
    assert.equal(
      (response.body as { isGenerating?: boolean }).isGenerating,
      true,
    );
    assert.equal(
      (response.body as { activeTurnId?: string | null }).activeTurnId,
      "turn-live",
    );
    assert.equal(
      (response.body as { requestedTurnStatus?: string | null })
        .requestedTurnStatus,
      "inProgress",
    );
  } finally {
    setCodexAppServerClientForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("thread state route falls back to session wait state when session log shows active turn", async () => {
  const { rootDir, sessionsDir, cleanup } = await createTempCodexDir(
    "server-state-fallback",
  );
  const server = createServer({ port: 13009, codexDir: rootDir, open: false });

  try {
    await writeSessionFile(sessionsDir, `${SESSION_ID}.jsonl`, [
      sessionMetaLine(SESSION_ID, "/repo/app", Date.now()),
      eventMsgLine({ type: "task_started", turn_id: "turn-live" }),
    ]);

    await loadStorage();

    const response = await requestJson(
      server,
      `/api/codex/threads/${SESSION_ID}/state?turnId=turn-live`,
    );
    assert.equal(response.status, 200);
    assert.equal(
      (response.body as { isGenerating?: boolean }).isGenerating,
      true,
    );
    assert.equal(
      (response.body as { activeTurnId?: string | null }).activeTurnId,
      "turn-live",
    );
    assert.equal(
      (response.body as { requestedTurnStatus?: string | null })
        .requestedTurnStatus,
      "inProgress",
    );
  } finally {
    await server.stop();
    await cleanup();
  }
});

test("thread state route degrades unknown rpc errors and reports dangling state without auto-fixing", async () => {
  const { rootDir, sessionsDir, cleanup } = await createTempCodexDir(
    "server-state-rpc-fallback",
  );
  const server = createServer({ port: 13011, codexDir: rootDir, open: false });

  const mockClient: CodexAppServerClientFacade = {
    listModels: async () => [],
    listCollaborationModes: async () => [],
    createThread: async () => "thread-id",
    sendMessage: async () => ({ turnId: null }),
    getThreadState: async () => {
      throw new CodexAppServerRpcError(-32000, "unexpected backend failure");
    },
    getLastTurnDiff: async () => ({
      threadId: "thread-id",
      turnId: null,
      files: [],
    }),
    interruptThread: async () => undefined,
    listPendingUserInputRequests: () => [],
    submitUserInput: async () => undefined,
  };

  try {
    const sessionFile = await writeSessionFile(
      sessionsDir,
      `${SESSION_ID}.jsonl`,
      [
        sessionMetaLine(SESSION_ID, "/repo/app", Date.now()),
        eventMsgLine({ type: "task_started", turn_id: "turn-stale" }),
      ],
    );
    const staleDate = new Date(Date.now() - 10 * 60 * 1000);
    await utimes(sessionFile, staleDate, staleDate);

    await loadStorage();
    setCodexAppServerClientForTests(mockClient);

    const response = await requestJson(
      server,
      `/api/codex/threads/${SESSION_ID}/state?turnId=turn-stale`,
    );
    assert.equal(response.status, 200);
    // Dangling state is reported as isGenerating (session log shows active turn)
    assert.equal(
      (response.body as { isGenerating?: boolean }).isGenerating,
      true,
    );
    assert.equal(
      (response.body as { activeTurnId?: string | null }).activeTurnId,
      "turn-stale",
    );

    // Session file must NOT be modified — fix dangling is manual-only
    const fileContent = await readFile(sessionFile, "utf-8");
    assert.ok(
      !fileContent.includes("Synthetic completion generated by Fix dangling"),
    );
  } finally {
    setCodexAppServerClientForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("user-input requests route returns empty list on backend client failure", async () => {
  const { rootDir, cleanup } = await createTempCodexDir(
    "server-user-input-fallback",
  );
  const server = createServer({ port: 13012, codexDir: rootDir, open: false });

  const mockClient: CodexAppServerClientFacade = {
    listModels: async () => [],
    listCollaborationModes: async () => [],
    createThread: async () => "thread-id",
    sendMessage: async () => ({ turnId: null }),
    getThreadState: async () => ({
      threadId: "thread-id",
      activeTurnId: null,
      isGenerating: false,
      requestedTurnId: null,
      requestedTurnStatus: null,
    }),
    getLastTurnDiff: async () => ({
      threadId: "thread-id",
      turnId: null,
      files: [],
    }),
    interruptThread: async () => undefined,
    listPendingUserInputRequests: () => {
      throw new CodexAppServerTransportError("app-server unavailable");
    },
    submitUserInput: async () => undefined,
  };

  try {
    await loadStorage();
    setCodexAppServerClientForTests(mockClient);

    const response = await requestJson(
      server,
      `/api/codex/threads/${SESSION_ID}/requests/user-input`,
    );
    assert.equal(response.status, 200);
    assert.deepEqual(
      (response.body as { requests?: unknown[] }).requests ?? [],
      [],
    );
  } finally {
    setCodexAppServerClientForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("approval requests route returns empty list on backend client failure", async () => {
  const { rootDir, cleanup } = await createTempCodexDir(
    "server-approval-fallback",
  );
  const server = createServer({ port: 13013, codexDir: rootDir, open: false });

  const mockClient: CodexAppServerClientFacade = {
    listModels: async () => [],
    listCollaborationModes: async () => [],
    createThread: async () => "thread-id",
    sendMessage: async () => ({ turnId: null }),
    getThreadState: async () => ({
      threadId: "thread-id",
      activeTurnId: null,
      isGenerating: false,
      requestedTurnId: null,
      requestedTurnStatus: null,
    }),
    getLastTurnDiff: async () => ({
      threadId: "thread-id",
      turnId: null,
      files: [],
    }),
    interruptThread: async () => undefined,
    listPendingUserInputRequests: () => [],
    submitUserInput: async () => undefined,
    listPendingApprovalRequests: () => {
      throw new CodexAppServerTransportError("app-server unavailable");
    },
    submitApproval: async () => undefined,
  };

  try {
    await loadStorage();
    setCodexAppServerClientForTests(mockClient);

    const response = await requestJson(
      server,
      `/api/codex/threads/${SESSION_ID}/requests/approvals`,
    );
    assert.equal(response.status, 200);
    assert.deepEqual(
      (response.body as { requests?: unknown[] }).requests ?? [],
      [],
    );
  } finally {
    setCodexAppServerClientForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("numbered conversation SSE fans out streaming and completion under the same sequence", async () => {
  const { rootDir, sessionsDir, cleanup } = await createTempCodexDir(
    "server-numbered-live",
  );
  const server = createServer({ port: 13027, codexDir: rootDir, open: false });
  let emit: ((event: unknown) => void) | undefined;
  setCodexAppServerClientForTests({
    subscribeAppServerEvents: (listener: (event: unknown) => void) => {
      emit = listener;
      return () => {};
    },
  } as CodexAppServerClientFacade);
  const controllers = [new AbortController(), new AbortController()];
  const readers: ReadableStreamDefaultReader<Uint8Array>[] = [];
  try {
    await writeSessionFile(sessionsDir, `${SESSION_ID}.jsonl`, [
      eventMsgLine({ type: "task_started", turn_id: "turn-1" }),
    ]);
    await loadStorage();
    const initial = await requestJson(
      server,
      `/api/conversation/${SESSION_ID}/messages`,
    );
    assert.ok(
      emit,
      "remote message polling must register app-server events without a local SSE client",
    );
    const cursor = (initial.body as { nextOffset: number }).nextOffset;
    const nextMessages = await Promise.all(
      controllers.map(async (controller) => {
        const response = await server.app.request(
          `/api/conversation/${SESSION_ID}/stream?numbered=true&offset=${cursor}`,
          { signal: controller.signal },
        );
        const reader = response.body!.getReader();
        readers.push(reader);
        let buffer = "";
        const decoder = new TextDecoder();
        return async () => {
          while (true) {
            let end = buffer.indexOf("\n\n");
            while (end >= 0) {
              const event = buffer.slice(0, end);
              buffer = buffer.slice(end + 2);
              if (event.startsWith("event: messages")) {
                const payload = JSON.parse(event.split("\ndata: ")[1]);
                if (payload.messages.length) return payload;
              }
              end = buffer.indexOf("\n\n");
            }
            const result = await reader.read();
            assert.equal(result.done, false);
            buffer += decoder.decode(result.value, { stream: true });
          }
        };
      }),
    );
    assert.ok(emit);
    emit({
      type: "assistant_delta",
      threadId: SESSION_ID,
      turnId: "turn-1",
      itemId: "answer-1",
      delta: "streamed answer",
    });
    const partial = await Promise.all(nextMessages.map((next) => next()));
    assert.deepEqual(partial[0], partial[1]);
    assert.equal(partial[0].messages[0].streaming, true);
    emit({
      type: "item_completed",
      threadId: SESSION_ID,
      turnId: "turn-1",
      itemId: "answer-1",
      item: { type: "agentMessage", text: "final answer" },
    });
    const final = await Promise.all(nextMessages.map((next) => next()));
    assert.deepEqual(final[0], final[1]);
    assert.equal(
      final[0].messages[0].sequence,
      partial[0].messages[0].sequence,
    );
    assert.equal(final[0].messages[0].streaming, false);
    const remote = await requestJson(
      server,
      `/api/conversation/${SESSION_ID}/updates?offset=${partial[0].nextOffset}`,
    );
    assert.deepEqual(remote.body, final[0]);
  } finally {
    controllers.forEach((controller) => controller.abort());
    await Promise.all(readers.map((reader) => reader.cancel().catch(() => {})));
    setCodexAppServerClientForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("generated image previews use persisted item identities and support saved files", async () => {
  const { rootDir, sessionsDir, cleanup } = await createTempCodexDir(
    "generated-image-preview",
  );
  const server = createServer({ port: 13180, codexDir: rootDir, open: false });
  try {
    const saved = join(rootDir, "image.png");
    await writeFile(saved, Buffer.from("iVBORw0KGgo=", "base64"));
    await writeSessionFile(sessionsDir, `${SESSION_ID}.jsonl`, [
      sessionMetaLine(SESSION_ID, rootDir, Date.now()),
      responseItemRawLine({
        type: "image_generation_call",
        id: "inline",
        status: "completed",
        result: "aW1hZ2U=",
      }),
      eventMsgLine({
        type: "image_generation_end",
        call_id: "saved",
        status: "completed",
        fileId: "file-1",
        saved_path: saved,
      }),
    ]);
    await loadStorage();
    const prefix = `/api/sessions/${SESSION_ID}/generated-image/`;
    const inline = await requestJson(server, prefix + "inline");
    assert.equal(inline.status, 200);
    assert.equal(
      (inline.body as { dataUrl: string }).dataUrl,
      "data:image/png;base64,aW1hZ2U=",
    );
    const local = await requestJson(server, prefix + "saved");
    assert.equal(local.status, 200);
    assert.equal(
      (local.body as { dataUrl: string }).dataUrl,
      "data:image/png;base64,iVBORw0KGgo=",
    );
    assert.equal((await requestJson(server, prefix + "unknown")).status, 404);
    await rm(saved);
    assert.equal((await requestJson(server, prefix + "saved")).status, 404);
  } finally {
    await cleanup();
  }
});

test("MCP elicitation routes validate answers and synchronize remote resolution", async () => {
  const { rootDir, cleanup } = await createTempCodexDir("elicitation-routes");
  const client = new appServerTestOnly.CodexAppServerClient();
  const internal = client as unknown as {
    handleStdoutMessage(message: Record<string, unknown>): void;
    respondToServerRequest(
      id: string | number,
      response: unknown,
    ): Promise<void>;
  };
  internal.respondToServerRequest = async () => {};
  setCodexAppServerClientForTests(client);
  const server = createServer({ port: 13181, codexDir: rootDir, open: false });
  try {
    await loadStorage();
    const prefix = "/api/codex/threads/thread/requests/elicitations";
    assert.deepEqual((await requestJson(server, prefix)).body, {
      requests: [],
    });
    const before = await requestJson(server, "/api/sessions/delta");
    const cursor = (before.body as { cursor: string }).cursor;
    internal.handleStdoutMessage({
      id: 11,
      method: "mcpServer/elicitation/request",
      params: {
        threadId: "thread",
        turnId: null,
        serverName: "example",
        mode: "form",
        message: "Confirm",
        requestedSchema: {
          type: "object",
          properties: { ok: { type: "boolean" } },
          required: ["ok"],
        },
      },
    });
    const list = await requestJson(server, prefix);
    assert.equal((list.body as { requests: unknown[] }).requests.length, 1);
    assert.deepEqual(
      (
        await requestJson(
          server,
          "/api/codex/threads/other/requests/elicitations",
        )
      ).body,
      { requests: [] },
    );
    const post = (path: string, body: unknown) =>
      requestJson(server, path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    const path = prefix + "/11/respond";
    assert.equal(
      (await post(path, { action: "accept", content: { ok: "true" } })).status,
      400,
    );
    assert.equal(
      (
        await post(path.replace("threads/thread", "threads/other"), {
          action: "cancel",
        })
      ).status,
      404,
    );
    assert.equal(
      (await post(path, { action: "accept", content: { ok: false } })).status,
      200,
    );
    assert.deepEqual((await requestJson(server, prefix)).body, {
      requests: [],
    });
    assert.equal((await post(path, { action: "cancel" })).status, 404);
    const delta = await requestJson(
      server,
      `/api/sessions/delta?cursor=${encodeURIComponent(cursor)}&waitMs=0`,
    );
    const events = (
      delta.body as {
        codexAppServerEvents: Array<{ type: string; pending?: boolean }>;
      }
    ).codexAppServerEvents;
    assert.deepEqual(
      events
        .filter((e) => e.type === "elicitation_requests_changed")
        .map((e) => e.pending),
      [true, false],
    );
    const invalid = await requestJson(server, path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "invalid",
    });
    assert.equal(invalid.status, 400);
  } finally {
    await server.stop();
    setCodexAppServerClientForTests(null);
    await client.close();
    await cleanup();
  }
});

test("terminal routes report a missing working directory as a bad request", async () => {
  const { rootDir, cleanup } = await createTempCodexDir(
    "server-terminal-missing-cwd",
  );
  const server = createServer({ port: 13182, codexDir: rootDir, open: false });
  const terminalId = "terminal-missing-cwd";
  const snapshot = {
    id: terminalId,
    terminalId,
    running: false,
    cwd: "/repo/deleted",
    shell: "zsh",
    output: "",
    seq: 1,
    writeOwnerId: null,
  };

  const manager: LocalTerminalManager = {
    listTerminals: () => [],
    createTerminal: (cwd?: string) => {
      throw new TerminalWorkingDirectoryError(cwd ?? "");
    },
    closeTerminal: async () => false,
    getSnapshot: (requestedTerminalId: string) =>
      requestedTerminalId === terminalId ? snapshot : null,
    restart: () => {
      throw new TerminalWorkingDirectoryError("/repo/deleted");
    },
    writeInput: () => undefined,
    resize: () => undefined,
    interrupt: () => undefined,
    getEventsSince: () => ({ events: [], requiresReset: false }),
    subscribeTerminal: () => () => undefined,
    subscribeTerminals: () => () => undefined,
    dispose: async () => undefined,
    getWriteOwnerId: () => null,
    claimWrite: () => undefined,
    releaseWrite: () => undefined,
    isWriteOwner: () => false,
    publishArtifacts: () => undefined,
    consumeFrozenBlock: async () => null,
  };

  try {
    setLocalTerminalManagerForTests(manager);
    await loadStorage();

    const created = await requestJson(
      server,
      "/api/plugins/codex-deck.terminal/routes/terminals",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: "/repo/missing" }),
      },
    );
    assert.equal(created.status, 400);
    assert.deepEqual(created.body, {
      error: "Directory does not exist: /repo/missing",
    });

    const restarted = await requestJson(
      server,
      `/api/plugins/codex-deck.terminal/routes/terminals/${terminalId}/restart?clientId=client-a`,
      { method: "POST" },
    );
    assert.equal(restarted.status, 400);
    assert.deepEqual(restarted.body, {
      error: "Directory does not exist: /repo/deleted",
    });
  } finally {
    setLocalTerminalManagerForTests(null);
    await server.stop();
    await cleanup();
  }
});

test("conversation media goes by address and loads on its own route", async () => {
  const { rootDir, sessionsDir, cleanup } =
    await createTempCodexDir("server-media");
  const server = createServer({ port: 13191, codexDir: rootDir, open: false });
  const bytes = Buffer.alloc(30_000, 7);
  const dataUrl = `data:image/png;base64,${bytes.toString("base64")}`;
  try {
    await writeSessionFile(sessionsDir, `${SESSION_ID}.jsonl`, [
      responseItemRawLine({
        type: "function_call",
        call_id: "call-1",
        name: "exec_command",
        arguments: "{}",
      }),
      responseItemRawLine({
        type: "function_call_output",
        call_id: "call-1",
        output: [{ type: "input_image", image_url: dataUrl }],
      }),
    ]);
    await loadStorage();
    const window = await requestJson(
      server,
      `/api/conversation/${SESSION_ID}/messages`,
    );
    const text = JSON.stringify(window.body);
    assert.ok(!text.includes(dataUrl));
    const ref = text.match(/\/api\/conversation\/[^"]+\/media\/[^"]+/)?.[0];
    assert.ok(ref, "the window should carry a media address");

    const image = await requestApp(server, ref);
    assert.equal(image.status, 200);
    assert.equal(image.headers.get("content-type"), "image/png");
    assert.match(image.headers.get("cache-control") ?? "", /immutable/);
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), bytes);

    const json = await requestJson(server, `${ref}&format=json`);
    assert.deepEqual(json.body, { dataUrl });

    const inline = await requestJson(
      server,
      `/api/conversation/${SESSION_ID}/messages?inlineMedia=1`,
    );
    assert.ok(JSON.stringify(inline.body).includes(dataUrl));

    assert.equal(
      (
        await requestApp(
          server,
          `/api/conversation/${SESSION_ID}/media/${"0".repeat(32)}?sequence=1`,
        )
      ).status,
      404,
    );
    assert.equal(
      (
        await requestApp(
          server,
          `/api/conversation/${SESSION_ID}/media/not-a-hash?sequence=1`,
        )
      ).status,
      400,
    );
  } finally {
    await server.stop();
    await cleanup();
  }
});
