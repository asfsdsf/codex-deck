import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Hono } from "hono";
import type { CodexAppServerClientFacade } from "../../api/codex-app-server";
import { LlmConversations } from "../../api/llm-conversations";
import { FirstMessageJobs } from "../../api/plugins/first-message";
import { PluginHost } from "../../api/plugins/host";
import { createPluginIngest } from "../../api/plugins/ingest";
import { registerSessionApiRoutes } from "../../api/server/session-api-routes";
import {
  normalizeSessionSendInput,
  parseSessionSendMode,
  parseSessionSlashCommand,
  parseUserInputAnswersPayload,
} from "../../api/server/session-api-helpers";
import {
  initStorage,
  type CodexAppServerEvent,
  type CodexApprovalRequest,
  type CodexUserInputRequest,
  type ConversationMessage,
} from "../../api/storage";
import type {
  AgentSessionView,
  AgentsServerService,
} from "../../builtin-plugins/agents/types";

const TINY_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex",
);

// Minimal valid 44-byte RIFF/WAVE header
const TINY_WAV = Buffer.concat([
  Buffer.from("RIFF"),
  Buffer.from([36, 0, 0, 0]),
  Buffer.from("WAVEfmt "),
  Buffer.from([
    16, 0, 0, 0, 1, 0, 1, 0, 0x40, 0x1f, 0, 0, 0x80, 0x3e, 0, 0, 2, 0, 16, 0,
  ]),
  Buffer.from("data"),
  Buffer.from([0, 0, 0, 0]),
]);

function createFakeCodexClient() {
  const createdThreads: unknown[] = [];
  const sentMessages: Array<Record<string, unknown>> = [];
  const interrupted: string[] = [];
  const held = new Set<string>();
  const renamed: Array<{ threadId: string; name: string }> = [];
  const forked: Array<{ threadId: string; options?: unknown }> = [];
  const compacted: string[] = [];
  const reviewed: Array<{ threadId: string; target: unknown }> = [];
  const submittedUserInputs: Array<{
    threadId: string;
    requestId: string;
    response: unknown;
  }> = [];
  const submittedApprovals: Array<{
    threadId: string;
    requestId: string;
    response: unknown;
  }> = [];
  const submittedElicitations: Array<{
    threadId: string;
    requestId: string;
    response: unknown;
  }> = [];
  const queueItems = new Map<
    string,
    Array<{ id: string; text: string; images: string[] }>
  >();
  const pendingQuestions = new Map<string, CodexUserInputRequest[]>();
  const pendingApprovals = new Map<string, CodexApprovalRequest[]>();
  const activeTurnByThread = new Map<string, string | null>();
  const turnsByThread = new Map<
    string,
    Array<{
      id: string;
      status: "inProgress" | "completed" | "failed" | "interrupted";
      error: { message: string; additionalDetails: string | null } | null;
      userText: string;
      assistantText: string;
      compaction: boolean;
      completedAt: number | null;
    }>
  >();
  let failSteerWithNonSteerable = false;
  let seq = 0;

  const client: Partial<CodexAppServerClientFacade> = {
    async listModels() {
      return [
        {
          id: "gpt-5.3-codex",
          displayName: "GPT-5.3 Codex",
          description: "",
          isDefault: true,
          hidden: false,
          defaultReasoningEffort: "medium",
          supportedReasoningEfforts: [],
        },
      ];
    },
    async listCollaborationModes() {
      return [
        {
          name: "Plan",
          mode: "plan",
          model: "gpt-5.3-codex",
          reasoningEffort: "medium",
          developerInstructions: null,
        },
      ];
    },
    async createThread(input) {
      seq += 1;
      const id = `thread-${seq}`;
      createdThreads.push({ id, ...input });
      held.add(id);
      turnsByThread.set(id, []);
      activeTurnByThread.set(id, null);
      return id;
    },
    async sendMessage(input) {
      if (input.steerActiveTurn && failSteerWithNonSteerable) {
        throw new Error("cannot steer a review turn");
      }
      sentMessages.push({ ...input });
      const turnId = `turn-${sentMessages.length}`;
      if (input.steerActiveTurn && activeTurnByThread.get(input.threadId)) {
        return {
          turnId: activeTurnByThread.get(input.threadId)!,
          steered: true,
        };
      }
      activeTurnByThread.set(input.threadId, turnId);
      const turns = turnsByThread.get(input.threadId) ?? [];
      turns.push({
        id: turnId,
        status: "inProgress",
        error: null,
        userText: input.text ?? "",
        assistantText: "",
        compaction: false,
        completedAt: null,
      });
      turnsByThread.set(input.threadId, turns);
      return { turnId };
    },
    async getThreadState(threadId, requestedTurnId) {
      const activeTurnId = activeTurnByThread.get(threadId) ?? null;
      const turns = turnsByThread.get(threadId) ?? [];
      const reqTurn = requestedTurnId
        ? turns.find((t) => t.id === requestedTurnId)
        : null;
      return {
        threadId,
        activeTurnId,
        isGenerating: activeTurnId !== null,
        requestedTurnId: requestedTurnId ?? null,
        requestedTurnStatus: reqTurn?.status ?? null,
      };
    },
    async readPluginSession(threadId) {
      const activeTurnId = activeTurnByThread.get(threadId) ?? null;
      const items = (queueItems.get(threadId) ?? []).map((item, idx) => ({
        id: item.id,
        clientUserMessageId: item.id,
        text: item.text,
        images: item.images,
        createdAt: idx + 1,
      }));
      return {
        threadId,
        cwd: process.cwd(),
        path: null,
        codexHome: process.cwd(),
        interactive: true,
        activeTurnId,
        pendingInteraction:
          (pendingQuestions.get(threadId)?.length ?? 0) > 0 ||
          (pendingApprovals.get(threadId)?.length ?? 0) > 0,
        queue: { supported: true, items },
        queuedMessages: items.length > 0,
        turns: turnsByThread.get(threadId) ?? [],
      };
    },
    async interruptThread(threadId) {
      interrupted.push(threadId);
      const active = activeTurnByThread.get(threadId);
      activeTurnByThread.set(threadId, null);
      if (active) {
        const turn = (turnsByThread.get(threadId) ?? []).find(
          (t) => t.id === active,
        );
        if (turn) {
          turn.status = "interrupted";
          turn.completedAt = Date.now();
        }
      }
    },
    async holdThread(threadId) {
      held.add(threadId);
    },
    async releaseThread(threadId) {
      held.delete(threadId);
    },
    heldThreadSnapshot() {
      return [...held].map((threadId) => ({
        threadId,
        status: activeTurnByThread.get(threadId) ? "active" : "idle",
      }));
    },
    isThreadHeldElsewhere() {
      return false;
    },
    async setThreadName(threadId, name) {
      renamed.push({ threadId, name });
    },
    async forkThread(threadId, options) {
      forked.push({ threadId, options });
      return {
        threadId: `${threadId}-fork`,
        name: null,
        preview: "",
        cwd: process.cwd(),
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
    },
    async startSideChat(threadId) {
      return {
        threadId: `${threadId}-side`,
        name: null,
        preview: "",
        cwd: process.cwd(),
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
    },
    async compactThread(threadId) {
      compacted.push(threadId);
    },
    async startReview(threadId, target) {
      reviewed.push({ threadId, target });
      return { turnId: "review-turn-1", reviewThreadId: threadId };
    },
    listPendingUserInputRequests(threadId) {
      return pendingQuestions.get(threadId) ?? [];
    },
    async submitUserInput(threadId, requestId, response) {
      submittedUserInputs.push({ threadId, requestId, response });
      pendingQuestions.set(
        threadId,
        (pendingQuestions.get(threadId) ?? []).filter(
          (r) => r.requestId !== requestId,
        ),
      );
    },
    listPendingApprovalRequests(threadId) {
      return pendingApprovals.get(threadId) ?? [];
    },
    async submitApproval(threadId, requestId, response) {
      submittedApprovals.push({ threadId, requestId, response });
      pendingApprovals.set(
        threadId,
        (pendingApprovals.get(threadId) ?? []).filter(
          (r) => r.requestId !== requestId,
        ),
      );
    },
    listPendingElicitations() {
      return [];
    },
    async submitElicitation(threadId, requestId, response) {
      submittedElicitations.push({ threadId, requestId, response });
    },
    listPendingRequestIdsByThread() {
      const ids = new Set([
        ...pendingQuestions.keys(),
        ...pendingApprovals.keys(),
      ]);
      return [...ids].map((threadId) => ({
        threadId,
        approvalRequestIds: (pendingApprovals.get(threadId) ?? []).map(
          (r) => r.requestId,
        ),
        questionRequestIds: (pendingQuestions.get(threadId) ?? []).map(
          (r) => r.requestId,
        ),
      }));
    },
    async listThreadQueue(threadId) {
      return {
        supported: true,
        items: (queueItems.get(threadId) ?? []).map((item, idx) => ({
          id: item.id,
          clientUserMessageId: item.id,
          text: item.text,
          images: item.images,
          createdAt: idx + 1,
        })),
      };
    },
    async addThreadQueueMessage(threadId, input, clientUserMessageId) {
      const list = queueItems.get(threadId) ?? [];
      const text = input
        .filter((i) => i.type === "text")
        .map((i) => (i as { text: string }).text)
        .join("\n");
      const images = input
        .filter((i) => i.type === "image")
        .map((i) => (i as { url: string }).url);
      const item = {
        id: `q-${list.length + 1}`,
        clientUserMessageId,
        text,
        images,
        createdAt: Date.now(),
      };
      list.push({ id: item.id, text, images });
      queueItems.set(threadId, list);
      return item;
    },
    async updateThreadQueueMessage(threadId, itemId, text) {
      const list = queueItems.get(threadId) ?? [];
      const item = list.find((e) => e.id === itemId);
      if (!item) throw new Error("not found");
      item.text = text;
      return {
        id: item.id,
        clientUserMessageId: item.id,
        text: item.text,
        images: item.images,
        createdAt: 1,
      };
    },
    async deleteThreadQueueMessage(threadId, itemId) {
      const list = queueItems.get(threadId) ?? [];
      const next = list.filter((e) => e.id !== itemId);
      queueItems.set(threadId, next);
      return next.length !== list.length;
    },
    async startThreadQueueMessage(threadId, itemId) {
      const list = queueItems.get(threadId) ?? [];
      const item = list.find((e) => e.id === itemId);
      queueItems.set(
        threadId,
        list.filter((e) => e.id !== itemId),
      );
      sentMessages.push({ threadId, text: item?.text ?? "", fromQueue: true });
      const turnId = `turn-q-${sentMessages.length}`;
      activeTurnByThread.set(threadId, turnId);
      return { turnId };
    },
    async getThreadGoal() {
      return { objective: "Ship API", status: "active", tokenBudget: null };
    },
    async setThreadGoal({ objective, status, tokenBudget }) {
      return {
        objective: objective ?? "Ship API",
        status: status ?? "active",
        tokenBudget: tokenBudget ?? null,
      };
    },
    async clearThreadGoal() {
      return true;
    },
  };

  return {
    client: client as CodexAppServerClientFacade,
    createdThreads,
    sentMessages,
    interrupted,
    renamed,
    forked,
    compacted,
    reviewed,
    submittedUserInputs,
    submittedApprovals,
    submittedElicitations,
    pendingQuestions,
    pendingApprovals,
    setFailSteerWithNonSteerable(flag: boolean) {
      failSteerWithNonSteerable = flag;
    },
    finishTurn(
      threadId: string,
      turnId: string,
      opts: {
        status?: "completed" | "failed" | "interrupted";
        assistantText?: string;
        error?: string;
      } = {},
    ) {
      if (activeTurnByThread.get(threadId) === turnId) {
        activeTurnByThread.set(threadId, null);
      }
      const turn = (turnsByThread.get(threadId) ?? []).find(
        (t) => t.id === turnId,
      );
      if (turn) {
        turn.status = opts.status ?? "completed";
        turn.assistantText = opts.assistantText ?? "Done";
        turn.error = opts.error
          ? { message: opts.error, additionalDetails: null }
          : null;
        turn.completedAt = Date.now();
      }
    },
  };
}

function createFakeAgentsService() {
  const sessions = new Map<
    string,
    {
      key: string;
      agentId: string;
      sessionId: string;
      cwd: string;
      worktreeParent?: string;
      status: "idle" | "running" | "closed";
      autoApprove: boolean;
      mode: string;
      model: string;
      messages: ConversationMessage[];
      queue: Array<{
        id: string;
        text: string;
        images: string[];
        steered: boolean;
      }>;
      permissions: CodexApprovalRequest[];
      version: number;
    }
  >();
  const prompts: unknown[] = [];
  const steers: unknown[] = [];
  const respondedPermissions: unknown[] = [];
  const cancelled: string[] = [];
  const newSessionInputs: unknown[] = [];
  const removedWorktrees: unknown[] = [];
  let seq = 0;

  const toView = (
    s: NonNullable<ReturnType<typeof sessions.get>>,
  ): AgentSessionView => ({
    key: s.key,
    agentId: s.agentId,
    sessionId: s.sessionId,
    cwd: s.cwd,
    ...(s.worktreeParent ? { worktreeParent: s.worktreeParent } : {}),
    title: "Agent Session",
    status: s.status,
    error: null,
    epoch: "ep-1",
    revision: s.messages.length,
    version: s.version,
    messages: s.messages,
    reset: true,
    historyStart: 0,
    totalMessages: s.messages.length,
    permissions: s.permissions,
    autoApprove: s.autoApprove,
    modes: {
      current: s.mode,
      available: [
        { id: "default", name: "Default", description: null },
        { id: "plan", name: "Plan", description: null },
        { id: "yolo", name: "Turbo", description: null },
      ],
    },
    models: {
      current: s.model,
      available: [
        { id: "sonnet", name: "Sonnet", description: null },
        { id: "opus", name: "Opus", description: null },
      ],
    },
    configOptions: [],
    commands: [
      { name: "compact", description: "Compact agent context", hint: null },
    ],
    images: true,
    audio: true,
    historyNote: null,
    queue: s.queue,
    usage: { used: 420, size: 100_000 },
  });

  const service: AgentsServerService = {
    async origins() {
      return [
        {
          id: "agent:agy",
          kind: "agent",
          agentId: "agy",
          label: "Antigravity",
          isMain: false,
          available: true,
          unavailableReason: null,
        },
      ];
    },
    homeActivity() {
      return {};
    },
    async homes() {
      return [
        {
          id: "agy",
          label: "Antigravity",
          type: "agy",
          typeName: "Antigravity CLI",
          custom: false,
          command: "agy",
          args: [],
          env: {},
          homeEnv: null,
          homePath: null,
          defaultHome: null,
          install: null,
          resolvedCommand: "/usr/local/bin/agy",
          available: true,
          unavailableReason: null,
        },
      ];
    },
    async listSessions({ agentId }) {
      return {
        supported: true,
        nextCursor: null,
        sessions: [...sessions.values()]
          .filter((s) => s.agentId === agentId)
          .map((s) => ({
            key: s.key,
            sessionId: s.sessionId,
            cwd: s.cwd,
            title: "Agent Session",
            updatedAt: new Date().toISOString(),
            open: s.status !== "closed",
            running: s.status === "running",
            waiting: s.permissions.length,
          })),
      };
    },
    async newSession({ agentId, cwd, checkout }) {
      newSessionInputs.push({ agentId, cwd, checkout });
      seq += 1;
      const sessionId = `ag-${seq}`;
      const key = `${agentId}/${sessionId}`;
      const entry = {
        key,
        agentId,
        sessionId,
        cwd: checkout?.mode === "worktree" ? join(cwd, ".wt", sessionId) : cwd,
        ...(checkout?.mode === "worktree" ? { worktreeParent: cwd } : {}),
        status: "idle" as const,
        autoApprove: false,
        mode: "default",
        model: "sonnet",
        messages: [],
        queue: [],
        permissions: [],
        version: 1,
      };
      sessions.set(key, entry);
      return toView(entry);
    },
    async listWorktrees({ agentId, cwd }) {
      return {
        root: join(cwd ?? "/tmp", ".agent-worktrees", agentId),
        sourceCwd: cwd ?? "/tmp",
        entries: [],
      };
    },
    async startWorktree({ agentId, sessionId, currentCwd }) {
      const source = sessions.get(`${agentId}/${sessionId}`);
      const baseCwd = source?.cwd ?? currentCwd ?? "/tmp";
      const created = await this.newSession({
        agentId,
        cwd: baseCwd,
        checkout: { mode: "worktree", ref: "HEAD", includeChanges: false },
      });
      if ("needsSignIn" in created) return created;
      return {
        mode: "new",
        checkout: {
          root: created.cwd,
          cwd: created.cwd,
          sourceRoot: baseCwd,
          sourceCwd: baseCwd,
          headSha: "1234567890abcdef",
          branch: null,
        },
        session: created,
        previousSessionId: sessionId,
        warning: null,
      };
    },
    async removeWorktree(input) {
      removedWorktrees.push(input);
      return { message: `Removed worktree at ${input.root}.` };
    },
    async openSession({ agentId, sessionId, cwd }) {
      const key = `${agentId}/${sessionId}`;
      const existing = sessions.get(key);
      if (existing) {
        existing.status = "idle";
        return toView(existing);
      }
      return this.newSession({ agentId, cwd });
    },
    async closeSession({ key }) {
      const s = sessions.get(key);
      if (s) s.status = "closed";
      return { ok: true };
    },
    async watch({ key }) {
      const s = sessions.get(key);
      if (!s || s.status === "closed") {
        return { missing: true, stopped: s?.status === "closed" };
      }
      return toView(s);
    },
    history({ key }) {
      const s = sessions.get(key);
      if (!s) return { missing: true };
      return {
        epoch: "ep-1",
        messages: s.messages,
        historyStart: 0,
        totalMessages: s.messages.length,
      };
    },
    async prompt(input) {
      prompts.push(input);
      const s = sessions.get(input.key);
      if (!s) throw new Error("missing");
      if (s.status === "running") {
        if (input.idleOnly) throw new Error("busy");
        const id = `aq-${s.queue.length + 1}`;
        s.queue.push({
          id,
          text: input.text ?? "",
          images: [],
          steered: false,
        });
        s.version += 1;
        return { ok: true, queued: id };
      }
      s.status = "running";
      s.version += 1;
      return { ok: true, queued: null };
    },
    async steer(input) {
      steers.push(input);
      const s = sessions.get(input.key);
      if (!s) throw new Error("missing");
      if (s.status === "running") {
        const id = `as-${s.queue.length + 1}`;
        s.queue.push({ id, text: input.text ?? "", images: [], steered: true });
        s.version += 1;
        return { ok: true, queued: null, steered: id };
      }
      s.status = "running";
      s.version += 1;
      return { ok: true, queued: null, steered: null };
    },
    cancel({ key }) {
      cancelled.push(key);
      const s = sessions.get(key);
      if (s) {
        s.status = "idle";
        s.version += 1;
      }
      return { ok: true };
    },
    respondPermission(input) {
      respondedPermissions.push(input);
      const s = sessions.get(input.key);
      if (s) {
        s.permissions = s.permissions.filter(
          (p) => p.requestId !== input.requestId,
        );
        s.version += 1;
      }
      return { ok: true };
    },
    async setMode({ key, modeId }) {
      const s = sessions.get(key)!;
      s.mode = modeId;
      s.version += 1;
      return toView(s);
    },
    async setModel({ key, modelId }) {
      const s = sessions.get(key)!;
      s.model = modelId;
      s.version += 1;
      return toView(s);
    },
    async setConfigOption({ key }) {
      return toView(sessions.get(key)!);
    },
    setAutoApprove({ key, on }) {
      const s = sessions.get(key)!;
      s.autoApprove = on;
      s.version += 1;
      return toView(s);
    },
    cancelQueued({ key, id }) {
      const s = sessions.get(key)!;
      s.queue = s.queue.filter((q) => q.id !== id);
      return { ok: true };
    },
    editQueued({ key, id, text }) {
      const s = sessions.get(key)!;
      const item = s.queue.find((q) => q.id === id);
      if (item) item.text = text;
      return { ok: true };
    },
    moveQueued() {
      return { ok: true };
    },
    sendQueuedNow({ key, id }) {
      const s = sessions.get(key)!;
      s.queue = s.queue.filter((q) => q.id !== id);
      cancelled.push(key);
      s.status = "running";
      s.version += 1;
      return { ok: true };
    },
    async assistantHistory() {
      throw new Error("not used");
    },
    async promptAssistant() {},
    async sessionCwd(key) {
      return sessions.get(key)?.cwd;
    },
    async sessionMessages(key) {
      return sessions.get(key)?.messages;
    },
    async sessionMedia() {
      return undefined;
    },
    async knownSessions(agentId) {
      return [...sessions.values()]
        .filter((s) => s.agentId === agentId)
        .map((s) => ({
          key: s.key,
          sessionId: s.sessionId,
          cwd: s.cwd,
          title: "Agent Session",
          updatedAt: new Date().toISOString(),
          open: s.status !== "closed",
          running: s.status === "running",
          waiting: s.permissions.length,
        }));
    },
    async sessionState(key) {
      const s = sessions.get(key);
      return s
        ? {
            cwd: s.cwd,
            running: s.status === "running",
            open: s.status !== "closed",
          }
        : undefined;
    },
  };

  return {
    service,
    sessions,
    prompts,
    steers,
    respondedPermissions,
    cancelled,
    newSessionInputs,
    removedWorktrees,
  };
}

test("session-api-helpers normalize multimodal text, image, audio/voice files and shorthands", async () => {
  const dir = await mkdtemp(join(tmpdir(), "codex-deck-session-api-media-"));
  try {
    const pngPath = join(dir, "sample.png");
    const wavPath = join(dir, "voice.wav");
    await writeFile(pngPath, TINY_PNG);
    await writeFile(wavPath, TINY_WAV);

    const parsed = await normalizeSessionSendInput({
      text: "Check image and voice clip",
      images: [pngPath],
      voice: [{ path: wavPath }],
    });

    assert.equal(parsed.text, "Check image and voice clip");
    assert.equal(parsed.images.length, 1);
    assert.equal(parsed.images[0]!.mimeType, "image/png");
    assert.ok(parsed.images[0]!.url.startsWith("data:image/png;base64,"));
    assert.equal(parsed.audio.length, 1);
    assert.equal(parsed.audio[0]!.mimeType, "audio/wav");
    assert.ok(parsed.audio[0]!.url.startsWith("data:audio/wav;base64,"));
    assert.equal(parsed.codexInput.length, 3);
    assert.deepEqual(
      parsed.codexInput.map((i) => i.type),
      ["text", "image", "audio"],
    );

    assert.equal(parseSessionSendMode("stop-and-send"), "stop_and_send");
    assert.equal(parseSessionSendMode("interrupt_and_send"), "stop_and_send");
    assert.equal(parseSessionSendMode("queued"), "queue");
    assert.equal(parseSessionSendMode("steer"), "steer");
    assert.equal(parseSessionSendMode(undefined), "default");

    assert.deepEqual(
      parseUserInputAnswersPayload({
        answers: {
          q1: "yes",
          q2: ["a", "b"],
          q3: { answers: ["native"] },
        },
      }),
      {
        answers: {
          q1: { answers: ["yes"] },
          q2: { answers: ["a", "b"] },
          q3: { answers: ["native"] },
        },
      },
    );

    assert.deepEqual(parseSessionSlashCommand({ input: "/btw check tests" }), {
      raw: "/btw check tests",
      typedName: "/btw",
      resolvedName: "/side",
      args: "check tests",
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("unified /api/v1 session API supports Codex & Agent lifecycle, send modes, media, questions, approvals, slash commands, and wait", async () => {
  const dir = await mkdtemp(join(tmpdir(), "codex-deck-session-api-"));
  initStorage(dir);
  const workDir = join(dir, "workspace");
  const pngPath = join(dir, "pic.png");
  const wavPath = join(dir, "clip.wav");
  await writeFile(pngPath, TINY_PNG);
  await writeFile(wavPath, TINY_WAV);
  await rm(workDir, { recursive: true, force: true });
  const { mkdir } = await import("node:fs/promises");
  await mkdir(workDir, { recursive: true });

  const codex = createFakeCodexClient();
  const agents = createFakeAgentsService();
  const llm = new LlmConversations(dir);
  const host = new PluginHost({
    home: { id: "main", label: "Main", path: dir, isMain: true },
    deckDir: join(dir, "codex-deck"),
    runnerLock: false,
  });
  const firstMessage = new FirstMessageJobs(host);
  const ingest = createPluginIngest(host);
  const eventListeners = new Set<(event: CodexAppServerEvent) => void>();
  const emitEvent = (event: CodexAppServerEvent) => {
    for (const listener of eventListeners) listener(event);
  };

  const app = new Hono();
  registerSessionApiRoutes(app, {
    currentHomeId: () => "main",
    mainHomeId: "main",
    listHomes: async () => [
      {
        id: "main",
        kind: "codex",
        label: "Main",
        isMain: true,
        available: true,
        unavailableReason: null,
        path: dir,
      },
      ...(await agents.service.origins()),
    ],
    agents: () => agents.service,
    llm,
    pluginHost: host,
    firstMessage,
    ingest,
    subscribeAppServer: () => {},
    onAppServerEvent: (listener) => {
      eventListeners.add(listener);
      return () => eventListeners.delete(listener);
    },
    wakeConversation: () => {},
    emitSessionsRemoved: () => {},
    internalFetch: (request) => Promise.resolve(app.fetch(request)),
    getClient: () => codex.client,
  });

  try {
    // 1. Homes discovery
    const homesRes = await app.request("http://localhost/api/v1/homes");
    assert.equal(homesRes.status, 200);
    const homesBody = (await homesRes.json()) as {
      homes: Array<{ id: string; kind: string }>;
    };
    assert.deepEqual(
      homesBody.homes.map((h) => [h.id, h.kind]),
      [
        ["main", "codex"],
        ["agent:agy", "agent"],
      ],
    );

    // 2. Create Codex session with permission + model + effort
    const createRes = await app.request("http://localhost/api/v1/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        homeId: "main",
        cwd: workDir,
        permission: "workspace-write",
        model: "gpt-5.3-codex",
        effort: "high",
        name: "API Test Session",
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as {
      session: { sessionId: string; permission: string };
    };
    const threadId = created.session.sessionId;
    assert.equal(threadId, "thread-1");
    assert.equal(codex.renamed.length, 1);
    assert.equal(codex.renamed[0]!.name, "API Test Session");

    // 3. Send message with text + image + voice (starts turn)
    const send1 = await app.request(
      `http://localhost/api/v1/sessions/${threadId}/messages`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: "Analyze this screenshot and audio note",
          images: [pngPath],
          voice: [wavPath],
          mode: "default",
        }),
      },
    );
    assert.equal(send1.status, 200);
    const send1Body = (await send1.json()) as {
      delivery: string;
      turnId: string;
    };
    assert.equal(send1Body.delivery, "started");
    assert.equal(send1Body.turnId, "turn-1");
    const lastInput = codex.sentMessages.at(-1)!.input as Array<{
      type: string;
    }>;
    assert.deepEqual(
      lastInput.map((i) => i.type),
      ["text", "image", "audio"],
    );

    // 4. While running: `start` mode refuses with 409 busy
    const busyRes = await app.request(
      `http://localhost/api/v1/sessions/${threadId}/messages`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "Should reject", mode: "start" }),
      },
    );
    assert.equal(busyRes.status, 409);

    // 5. While running: `default` mode steers the running turn
    const steerRes = await app.request(
      `http://localhost/api/v1/sessions/${threadId}/messages`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: "Actually focus on tests",
          mode: "default",
        }),
      },
    );
    assert.equal(steerRes.status, 200);
    const steerBody = (await steerRes.json()) as {
      delivery: string;
      steered: boolean;
    };
    assert.equal(steerBody.delivery, "steered");
    assert.equal(steerBody.steered, true);

    // 6. While running: non-steerable review turn auto-falls back to queue in `default` mode
    codex.setFailSteerWithNonSteerable(true);
    const fallbackQueueRes = await app.request(
      `http://localhost/api/v1/sessions/${threadId}/messages`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: "After review finishes",
          mode: "default",
        }),
      },
    );
    codex.setFailSteerWithNonSteerable(false);
    assert.equal(fallbackQueueRes.status, 200);
    const fallbackQueueBody = (await fallbackQueueRes.json()) as {
      delivery: string;
      queuedItemId: string;
    };
    assert.equal(fallbackQueueBody.delivery, "queued");
    assert.ok(fallbackQueueBody.queuedItemId);

    // 7. Explicit `queue` mode + edit + delete
    const qRes = await app.request(
      `http://localhost/api/v1/sessions/${threadId}/messages`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "Queued follow-up", mode: "queue" }),
      },
    );
    assert.equal(qRes.status, 200);
    const qBody = (await qRes.json()) as {
      delivery: string;
      queuedItemId: string;
    };
    assert.equal(qBody.delivery, "queued");

    const editQ = await app.request(
      `http://localhost/api/v1/sessions/${threadId}/queue/${qBody.queuedItemId}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "Edited follow-up" }),
      },
    );
    assert.equal(editQ.status, 200);

    const delQ = await app.request(
      `http://localhost/api/v1/sessions/${threadId}/queue/${qBody.queuedItemId}`,
      { method: "DELETE" },
    );
    assert.equal(delQ.status, 200);

    // 8. `stop_and_send` mode interrupts active turn, waits for settle, starts new turn
    const stopSendRes = await app.request(
      `http://localhost/api/v1/sessions/${threadId}/messages`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: "Stop previous and run this instead",
          mode: "stop_and_send",
        }),
      },
    );
    assert.equal(stopSendRes.status, 200);
    const stopSendBody = (await stopSendRes.json()) as {
      delivery: string;
      turnId: string;
    };
    assert.equal(stopSendBody.delivery, "stop_and_sent");
    assert.ok(codex.interrupted.includes(threadId));

    // 9. Pending question answer submit (shorthand + Codex format) & approval submit
    codex.pendingQuestions.set(threadId, [
      {
        requestId: "req-q1",
        threadId,
        turnId: stopSendBody.turnId,
        itemId: "item-1",
        questions: [
          {
            id: "framework",
            header: "Framework",
            question: "Which test framework?",
            isOther: false,
            isSecret: false,
            options: [{ label: "node:test", description: "Built-in" }],
          },
        ],
      },
    ]);
    codex.pendingApprovals.set(threadId, [
      {
        requestId: "req-a1",
        threadId,
        turnId: stopSendBody.turnId,
        itemId: "item-2",
        kind: "command",
        reason: "Run tests",
        command: "pnpm test",
        cwd: workDir,
        permissions: null,
        availableDecisions: [
          { id: "allow", label: "Allow", description: "Allow once" },
        ],
      },
    ]);

    const interRes = await app.request(
      `http://localhost/api/v1/sessions/${threadId}/interactions`,
    );
    assert.equal(interRes.status, 200);
    const interBody = (await interRes.json()) as {
      questions: unknown[];
      approvals: unknown[];
    };
    assert.equal(interBody.questions.length, 1);
    assert.equal(interBody.approvals.length, 1);

    const answerRes = await app.request(
      `http://localhost/api/v1/sessions/${threadId}/questions/req-q1/respond`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answers: { framework: "node:test" } }),
      },
    );
    assert.equal(answerRes.status, 200);
    assert.deepEqual(codex.submittedUserInputs[0], {
      threadId,
      requestId: "req-q1",
      response: { answers: { framework: { answers: ["node:test"] } } },
    });

    const approveRes = await app.request(
      `http://localhost/api/v1/sessions/${threadId}/approvals/req-a1/respond`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ grant: "allow", scope: "turn" }),
      },
    );
    assert.equal(approveRes.status, 200);
    assert.equal(codex.submittedApprovals.length, 1);

    // 10. Wait for active turn completion (event-driven settle)
    const waitPromise = app.request(
      `http://localhost/api/v1/sessions/${threadId}/wait`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          turnId: stopSendBody.turnId,
          timeoutMs: 5000,
        }),
      },
    );
    setTimeout(() => {
      codex.finishTurn(threadId, stopSendBody.turnId, {
        status: "completed",
        assistantText: "All checks green!",
      });
      emitEvent({
        type: "thread_status",
        threadId,
        turnId: stopSendBody.turnId,
        status: "idle",
        terminalStatus: "completed",
      });
    }, 50);
    const waitRes = await waitPromise;
    assert.equal(waitRes.status, 200);
    const waitBody = (await waitRes.json()) as {
      done: boolean;
      status: string;
      assistantText: string;
    };
    assert.equal(waitBody.done, true);
    assert.equal(waitBody.status, "completed");
    assert.equal(waitBody.assistantText, "All checks green!");

    // 11. Slash commands via dedicated endpoint AND via parseSlashCommand on POST /messages
    const cmdListRes = await app.request(
      `http://localhost/api/v1/sessions/${threadId}/commands`,
    );
    assert.equal(cmdListRes.status, 200);
    const cmdList = (await cmdListRes.json()) as {
      commands: Array<{ name: string }>;
    };
    assert.ok(cmdList.commands.some((c) => c.name === "/compact"));

    const compactCmd = await app.request(
      `http://localhost/api/v1/sessions/${threadId}/commands`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command: "/compact" }),
      },
    );
    assert.equal(compactCmd.status, 200);
    assert.deepEqual(codex.compacted, [threadId]);

    const renameViaMsg = await app.request(
      `http://localhost/api/v1/sessions/${threadId}/messages`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: "/rename Renamed via composer slash",
          parseSlashCommand: true,
        }),
      },
    );
    assert.equal(renameViaMsg.status, 200);
    assert.equal(codex.renamed.at(-1)!.name, "Renamed via composer slash");

    // 12. ACP Agent session full lifecycle: create with permission+model, send text+image+audio, steer, stop_and_send, agent slash command, permission answer, close
    const createAgentRes = await app.request(
      "http://localhost/api/v1/sessions",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          homeId: "agent:agy",
          cwd: workDir,
          permission: "danger-full-access",
          model: "opus",
        }),
      },
    );
    assert.equal(createAgentRes.status, 201);
    const agentCreated = (await createAgentRes.json()) as {
      session: {
        sessionId: string;
        composer: {
          autoApprove: boolean;
          models: { current: string };
          modes: { current: string };
        };
      };
    };
    const agentKey = agentCreated.session.sessionId;
    assert.equal(agentCreated.session.composer.autoApprove, true);
    assert.equal(agentCreated.session.composer.models.current, "opus");
    assert.equal(agentCreated.session.composer.modes.current, "yolo");

    const encodedAgentKey = encodeURIComponent(agentKey);
    // Agent session creation with checkout + worktree endpoints + /worktree slash command
    const createAgentCheckoutRes = await app.request(
      "http://localhost/api/v1/sessions",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          homeId: "agent:agy",
          cwd: workDir,
          checkout: {
            mode: "worktree",
            ref: "refs/heads/main",
            includeChanges: false,
          },
        }),
      },
    );
    assert.equal(createAgentCheckoutRes.status, 201);
    assert.deepEqual(
      (agents.newSessionInputs.at(-1) as { checkout?: unknown })?.checkout,
      { mode: "worktree", ref: "refs/heads/main", includeChanges: false },
    );

    const listAgentWt = await app.request(
      `http://localhost/api/v1/sessions/${encodedAgentKey}/worktrees`,
    );
    assert.equal(listAgentWt.status, 200);
    const listAgentWtBody = (await listAgentWt.json()) as {
      entries: unknown[];
    };
    assert.deepEqual(listAgentWtBody.entries, []);

    const forkAgentWt = await app.request(
      `http://localhost/api/v1/sessions/${encodedAgentKey}/worktrees`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "fork" }),
      },
    );
    assert.equal(forkAgentWt.status, 400);

    const startAgentWt = await app.request(
      `http://localhost/api/v1/sessions/${encodedAgentKey}/worktrees`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "new" }),
      },
    );
    assert.equal(startAgentWt.status, 200);
    const startAgentWtBody = (await startAgentWt.json()) as {
      mode: string;
      checkout: { root: string };
    };
    assert.equal(startAgentWtBody.mode, "new");

    const delAgentWt = await app.request(
      `http://localhost/api/v1/sessions/${encodedAgentKey}/worktrees`,
      {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ root: startAgentWtBody.checkout.root }),
      },
    );
    assert.equal(delAgentWt.status, 200);
    assert.equal(agents.removedWorktrees.length, 1);

    const agentWtSlash = await app.request(
      `http://localhost/api/v1/sessions/${encodedAgentKey}/commands`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command: "/worktree list" }),
      },
    );
    assert.equal(agentWtSlash.status, 200);
    const agentWtSlashBad = await app.request(
      `http://localhost/api/v1/sessions/${encodedAgentKey}/commands`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command: "/worktree fork" }),
      },
    );
    assert.equal(agentWtSlashBad.status, 400);

    const agentSend = await app.request(
      `http://localhost/api/v1/sessions/${encodedAgentKey}/messages`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: "Review voice and image",
          images: [pngPath],
          audio: [wavPath],
          mode: "start",
        }),
      },
    );
    assert.equal(agentSend.status, 200);
    assert.equal(agents.prompts.length, 1);
    const firstAgentPrompt = agents.prompts[0] as {
      images: unknown[];
      audio: unknown[];
    };
    assert.equal(firstAgentPrompt.images.length, 1);
    assert.equal(firstAgentPrompt.audio.length, 1);

    // Agent steer while running
    const agentSteer = await app.request(
      `http://localhost/api/v1/sessions/${encodedAgentKey}/messages`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "Steer agent", mode: "steer" }),
      },
    );
    assert.equal(agentSteer.status, 200);
    assert.equal(agents.steers.length, 1);

    // Agent stop_and_send while running
    const agentStopSend = await app.request(
      `http://localhost/api/v1/sessions/${encodedAgentKey}/messages`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: "Stop and pivot",
          mode: "stop_and_send",
        }),
      },
    );
    assert.equal(agentStopSend.status, 200);
    assert.equal(
      ((await agentStopSend.json()) as { delivery: string }).delivery,
      "stop_and_sent",
    );
    assert.ok(agents.cancelled.includes(agentKey));

    // Agent permission respond via grant: "allow"
    agents.sessions.get(agentKey)!.permissions.push({
      requestId: "ap-1",
      threadId: agentKey,
      turnId: null,
      itemId: "tc-1",
      kind: "command",
      reason: "Edit file",
      command: null,
      cwd: workDir,
      permissions: null,
      availableDecisions: [
        { id: "allow_once", label: "Allow once", description: "" },
        { id: "reject_once", label: "Reject", description: "" },
      ],
    });
    const agentPermRes = await app.request(
      `http://localhost/api/v1/sessions/${encodedAgentKey}/approvals/ap-1/respond`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ grant: "allow" }),
      },
    );
    assert.equal(agentPermRes.status, 200);
    assert.deepEqual(agents.respondedPermissions[0], {
      key: agentKey,
      requestId: "ap-1",
      optionId: "allow_once",
    });

    // Agent-advertised slash command (`/compact`) forwards as a message
    const agentCmd = await app.request(
      `http://localhost/api/v1/sessions/${encodedAgentKey}/commands`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command: "/compact" }),
      },
    );
    assert.equal(agentCmd.status, 200);
    assert.equal(((await agentCmd.json()) as { kind: string }).kind, "message");

    // Delete / close agent session
    const agentDel = await app.request(
      `http://localhost/api/v1/sessions/${encodedAgentKey}`,
      { method: "DELETE" },
    );
    assert.equal(agentDel.status, 200);
    assert.equal(agents.sessions.get(agentKey)!.status, "closed");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("unified /api/v1 session API supports chat provider sessions and /doc/api/sessions documentation", async () => {
  const dir = await mkdtemp(join(tmpdir(), "codex-deck-session-api-chat-"));
  initStorage(dir);
  const { createServer } = await import("../../api/server/create-server");
  const server = createServer({
    port: 0,
    codexDir: dir,
    open: false,
    warmAppServer: false,
  });
  await server.initialize();
  try {
    // 1. Live /doc/api and /doc/api/sessions document the Session API
    const docApiRes = await server.app.request(
      "http://127.0.0.1:12001/doc/api",
    );
    assert.equal(docApiRes.status, 200);
    const docApiText = await docApiRes.text();
    assert.match(docApiText, /\/api\/v1\/sessions/);
    assert.match(docApiText, /\/doc\/api\/sessions/);

    const docSessRes = await server.app.request(
      "http://127.0.0.1:12001/doc/api/sessions",
    );
    assert.equal(docSessRes.status, 200);
    const docSessText = await docSessRes.text();
    assert.match(docSessText, /stop_and_send/);
    assert.match(docSessText, /\/questions\/:requestId\/respond/);
    assert.match(docSessText, /\/commands/);

    // 2. GET /api/v1/homes includes main Codex home
    const homesRes = await server.app.request(
      "http://127.0.0.1:12001/api/v1/homes",
    );
    assert.equal(homesRes.status, 200);
    const homesJson = (await homesRes.json()) as {
      homes: Array<{ id: string; kind: string }>;
      mainHomeId: string;
    };
    assert.equal(homesJson.mainHomeId, "main");
    assert.ok(
      homesJson.homes.some((h) => h.id === "main" && h.kind === "codex"),
    );

    // 3. Create a chat provider and test chat session create/list/get/slash-cmd/delete
    const addProviderRes = await server.app.request(
      "http://127.0.0.1:12001/api/codex-homes/providers",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label: "Test Chat",
          url: "http://127.0.0.1:1/v1",
          model: "test-model",
          apiKey: "test-key",
        }),
      },
    );
    assert.equal(addProviderRes.status, 201);
    const provider = (await addProviderRes.json()) as { id: string };
    const homeId = provider.id;

    const createChat = await server.app.request(
      "http://127.0.0.1:12001/api/v1/sessions",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ homeId }),
      },
    );
    assert.equal(createChat.status, 201);
    const chatCreated = (await createChat.json()) as {
      session: { sessionId: string; homeKind: string };
    };
    assert.equal(chatCreated.session.homeKind, "llm");

    const chatCmds = await server.app.request(
      `http://127.0.0.1:12001/api/v1/sessions/${chatCreated.session.sessionId}/commands?homeId=${encodeURIComponent(homeId)}`,
    );
    assert.equal(chatCmds.status, 200);
    const cmdsBody = (await chatCmds.json()) as {
      commands: Array<{ name: string }>;
    };
    assert.ok(cmdsBody.commands.some((c) => c.name === "/status"));

    // Write a synthetic turn file so read & delete can be exercised without hitting external LLM HTTP.
    const providerUuid = homeId.slice("llm:".length);
    const { mkdir } = await import("node:fs/promises");
    const convDir = join(
      dir,
      "codex-deck",
      "providers",
      providerUuid,
      "conversations",
      chatCreated.session.sessionId,
    );
    await mkdir(convDir, { recursive: true });
    await writeFile(
      join(convDir, "0.json"),
      JSON.stringify({
        requestId: "r-1",
        startedAt: Date.now(),
        user: "Hi",
        assistant: "Hello from chat!",
        model: "test-model",
      }),
    );

    const readChat = await server.app.request(
      `http://127.0.0.1:12001/api/v1/sessions/${chatCreated.session.sessionId}?homeId=${encodeURIComponent(homeId)}`,
    );
    assert.equal(readChat.status, 200);
    const chatDetail = (await readChat.json()) as {
      latestAssistantText: string;
    };
    assert.equal(chatDetail.latestAssistantText, "Hello from chat!");

    const delChat = await server.app.request(
      `http://127.0.0.1:12001/api/v1/sessions/${chatCreated.session.sessionId}?homeId=${encodeURIComponent(homeId)}`,
      { method: "DELETE" },
    );
    assert.equal(delChat.status, 200);
    const delChatBody = (await delChat.json()) as { deleted: boolean };
    assert.equal(delChatBody.deleted, true);

    const readAfterDel = await server.app.request(
      `http://127.0.0.1:12001/api/v1/sessions/${chatCreated.session.sessionId}?homeId=${encodeURIComponent(homeId)}`,
    );
    assert.equal(readAfterDel.status, 404);

    // 4. Unknown homeId fails closed with 404 (never silently falls back to main)
    const unknownHomeRes = await server.app.request(
      "http://127.0.0.1:12001/api/v1/sessions",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ homeId: "does-not-exist", cwd: dir }),
      },
    );
    assert.equal(unknownHomeRes.status, 404);
  } finally {
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("agent /wait and /events track revision and block without spinning when transcript has messages", async () => {
  const dir = await mkdtemp(join(tmpdir(), "codex-deck-session-api-watch-"));
  initStorage(dir);
  const { mkdir } = await import("node:fs/promises");
  const workDir = join(dir, "workspace");
  await mkdir(workDir, { recursive: true });

  const agents = createFakeAgentsService();
  const created = await agents.service.newSession({
    agentId: "agy",
    cwd: workDir,
  });
  assert.ok(!("needsSignIn" in created));
  const session = agents.sessions.get(created.key)!;
  session.status = "running";
  session.messages.push({
    type: "user",
    timestamp: new Date().toISOString(),
    message: {
      role: "user",
      content: [{ type: "text", text: "Existing turn" }],
    },
  });
  session.version = 5;

  const waiters = new Set<() => void>();
  const wake = () => {
    const list = [...waiters];
    waiters.clear();
    for (const fn of list) fn();
  };
  const watchCalls: Array<{
    epoch?: string | null;
    revision?: number;
    version?: number;
    waitMs?: number;
  }> = [];

  // Reproduce the exact AgentsRuntime.watch contract: if sameEpoch and revision < transcript.revision,
  // waitMs is forced to 0 and returns synchronously (which used to deadlock the event loop).
  const strictAgents: AgentsServerService = {
    ...agents.service,
    async watch(params, call) {
      watchCalls.push({
        epoch: params.epoch,
        revision: params.revision,
        version: params.version,
        waitMs: params.waitMs,
      });
      const transcriptRevision = session.messages.length;
      const sameEpoch = params.epoch === "ep-1";
      const version = sameEpoch ? (params.version ?? -1) : -1;
      const revision = sameEpoch ? (params.revision ?? -1) : -1;
      const behind = sameEpoch && revision < transcriptRevision;
      const waitMs = behind ? 0 : Math.max(0, params.waitMs ?? 0);
      if (
        !(session.version > version) &&
        waitMs > 0 &&
        !call?.signal?.aborted
      ) {
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            waiters.delete(done);
            call?.signal?.removeEventListener("abort", done);
            resolve();
          };
          const timer = setTimeout(done, waitMs);
          waiters.add(done);
          call?.signal?.addEventListener("abort", done, { once: true });
        });
      }
      return {
        key: session.key,
        agentId: session.agentId,
        sessionId: session.sessionId,
        cwd: session.cwd,
        title: "Agent Session",
        status: session.status,
        error: null,
        epoch: "ep-1",
        revision: session.messages.length,
        version: session.version,
        messages: session.messages,
        reset: revision < 0,
        historyStart: 0,
        totalMessages: session.messages.length,
        permissions: session.permissions,
        autoApprove: session.autoApprove,
        modes: { current: session.mode, available: [] },
        models: { current: session.model, available: [] },
        configOptions: [],
        commands: [],
        images: true,
        audio: true,
        historyNote: null,
        queue: session.queue,
        usage: { used: 420, size: 100_000 },
      };
    },
  };

  const codex = createFakeCodexClient();
  const llm = new LlmConversations(dir);
  const host = new PluginHost({
    home: { id: "main", label: "Main", path: dir, isMain: true },
    deckDir: join(dir, "codex-deck"),
    runnerLock: false,
  });
  const firstMessage = new FirstMessageJobs(host);
  const ingest = createPluginIngest(host);
  const app = new Hono();
  registerSessionApiRoutes(app, {
    currentHomeId: () => "main",
    mainHomeId: "main",
    listHomes: async () => [
      {
        id: "main",
        kind: "codex",
        label: "Main",
        isMain: true,
        available: true,
        unavailableReason: null,
        path: dir,
      },
      ...(await strictAgents.origins()),
    ],
    agents: () => strictAgents,
    llm,
    pluginHost: host,
    firstMessage,
    ingest,
    subscribeAppServer: () => {},
    onAppServerEvent: () => () => {},
    wakeConversation: () => {},
    emitSessionsRemoved: () => {},
    internalFetch: (request) => Promise.resolve(app.fetch(request)),
    getClient: () => codex.client,
  });

  try {
    const encodedKey = encodeURIComponent(session.key);

    // 1. /wait must pass revision on subsequent watch calls and yield to timers.
    const waitPromise = app.request(
      `http://localhost/api/v1/sessions/${encodedKey}/wait`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ timeoutMs: 2000, baseMessageCount: 1 }),
      },
    );
    setTimeout(() => {
      session.messages.push({
        type: "assistant",
        timestamp: new Date().toISOString(),
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Agent finished!" }],
        },
      });
      session.status = "idle";
      session.version += 1;
      wake();
    }, 60);

    const waitRes = await waitPromise;
    assert.equal(waitRes.status, 200);
    const waitBody = (await waitRes.json()) as {
      done: boolean;
      status: string;
      assistantText: string;
    };
    assert.equal(waitBody.done, true);
    assert.equal(waitBody.status, "completed");
    assert.equal(waitBody.assistantText, "Agent finished!");
    assert.equal(watchCalls.length, 2);
    assert.equal(watchCalls[1]!.revision, 1);
    assert.equal(watchCalls[1]!.version, 5);
    assert.ok((watchCalls[1]!.waitMs ?? 0) > 0);

    // 2. /events SSE must also pass revision and block without spinning.
    watchCalls.length = 0;
    session.status = "running";
    session.version += 1;
    const abortController = new AbortController();
    const eventsRes = await app.request(
      `http://localhost/api/v1/sessions/${encodedKey}/events`,
      { signal: abortController.signal },
    );
    assert.equal(eventsRes.status, 200);
    const reader = eventsRes.body!.getReader();
    const decoder = new TextDecoder();
    let sseText = "";

    setTimeout(() => {
      session.status = "idle";
      session.version += 1;
      wake();
    }, 50);
    setTimeout(() => abortController.abort(), 120);

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      sseText += decoder.decode(value, { stream: true });
    }
    assert.match(sseText, /event: ready/);
    assert.match(sseText, /event: session/);
    assert.ok(
      watchCalls.length <= 4,
      `expected bounded watch calls, got ${watchCalls.length}`,
    );
    assert.equal(watchCalls[1]!.revision, session.messages.length);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
