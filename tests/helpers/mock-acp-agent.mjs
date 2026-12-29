#!/usr/bin/env node
/**
 * A scripted ACP agent for tests and manual QA: newline-delimited JSON-RPC
 * on stdio, no model. What a prompt does depends on its words:
 *
 * - always: a thought, then "Echo: <prompt>" in two chunks
 * - "tool": a command tool call that completes with output
 * - "edit": a file edit with a diff
 * - "plan": a two-step plan
 * - "permission": asks for permission and reports the answer
 * - "slow": waits until cancelled
 * - "fail": the prompt fails with a JSON-RPC error
 *
 * Environment:
 * - MOCK_ACP_HOME: the agent's home; sessions persist in <home>/sessions.json
 *   (otherwise they live only in this process)
 * - MOCK_ACP_NO_LOAD=1: no session/load (resume only)
 * - MOCK_ACP_NO_LIST=1: no session/list
 * - MOCK_ACP_AUTH=1: requires `authenticate` (method "mock-login") first
 * - MOCK_ACP_STEER=reject: a prompt sent while one runs is refused ("another
 *   turn is already in progress"); otherwise it ends the running work, which
 *   answers end_turn, and runs next (as Antigravity does)
 * - MOCK_ACP_NEW_FAIL_FILE: while this file exists, session/new takes 300 ms
 *   and fails with "Internal error", the file's text as `data.details`
 * - MOCK_ACP_ENV_FILE: on start, the process id and proxy variables it got
 *   are written here
 * - MOCK_ACP_MODEL_GROUPS=1: models listed by provider, as DeepSeek harness
 *   lists them (two providers serving one model of the same name)
 * - MOCK_ACP_LIST_BARE=1: session/list gives only ids and folders, as
 *   DeepSeek harness lists them (no titles or times)
 * - MOCK_ACP_NO_MODES=1: omit ACP modes from session/new, session/load, and
 *   session/resume, as DeepSeek harness does
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

if (process.env.MOCK_ACP_ENV_FILE)
  writeFileSync(
    process.env.MOCK_ACP_ENV_FILE,
    JSON.stringify({
      pid: process.pid,
      HTTP_PROXY: process.env.HTTP_PROXY ?? null,
      HTTPS_PROXY: process.env.HTTPS_PROXY ?? null,
      NO_PROXY: process.env.NO_PROXY ?? null,
      ALL_PROXY: process.env.ALL_PROXY ?? null,
    }),
  );

const home = process.env.MOCK_ACP_HOME || null;
const storeFile = home ? join(home, "sessions.json") : null;
const canLoad = process.env.MOCK_ACP_NO_LOAD !== "1";
const canList = process.env.MOCK_ACP_NO_LIST !== "1";
const bareList = process.env.MOCK_ACP_LIST_BARE === "1";
const noModes = process.env.MOCK_ACP_NO_MODES === "1";
let authed = process.env.MOCK_ACP_AUTH !== "1";

/** sessionId -> { sessionId, cwd, title, updatedAt, history: update[] , mode, model } */
const sessions = new Map();
if (storeFile && existsSync(storeFile))
  for (const session of JSON.parse(readFileSync(storeFile, "utf8")))
    sessions.set(session.sessionId, session);

function save() {
  if (storeFile)
    writeFileSync(storeFile, JSON.stringify([...sessions.values()], null, 2));
}

function send(message) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
}

function update(sessionId, payload, record = true) {
  send({ method: "session/update", params: { sessionId, update: payload } });
  const session = sessions.get(sessionId);
  if (record && session) session.history.push(payload);
}

let nextRequestId = 1;
const waiting = new Map();
function ask(method, params) {
  const id = `agent-${nextRequestId++}`;
  send({ id, method, params });
  return new Promise((resolve) => waiting.set(id, resolve));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const cancelled = new Set();
/** Sessions with a prompt running, and those whose prompt a newer one ended. */
const running = new Set();
const superseded = new Set();
const rejectSteer = process.env.MOCK_ACP_STEER === "reject";

function modes(session) {
  if (noModes) return undefined;
  return {
    currentModeId: session.mode,
    availableModes: [
      { id: "default", name: "Default" },
      { id: "plan", name: "Plan" },
    ],
  };
}

// DeepSeek harness's model option: groups by provider, values naming both.
const modelGroups =
  process.env.MOCK_ACP_MODEL_GROUPS === "1"
    ? [
        ["zhanlu", "glm-5.3"],
        ["pxy", "deepseek-v4.1-flash"],
        ["zky", "deepseek-v4.1-flash"],
      ].map(([provider, model]) => ({
        group: provider,
        name: provider,
        options: [{ value: JSON.stringify([provider, model]), name: model }],
      }))
    : null;

function configOptions(session) {
  return [
    {
      id: "model",
      name: "Model",
      type: "select",
      currentValue: session.model,
      options: modelGroups ?? [
        { value: "fast", name: "Fast" },
        { value: "smart", name: "Smart" },
      ],
    },
    {
      id: "effort",
      name: "Thinking",
      category: "thought_level",
      type: "select",
      currentValue: session.effort ?? "medium",
      options: [
        { value: "low", name: "low" },
        { value: "medium", name: "medium" },
        { value: "high", name: "high" },
      ],
    },
  ];
}

function needAuth() {
  if (!authed) {
    const error = new Error("Authentication required");
    error.code = -32000;
    throw error;
  }
}

function notFound(sessionId) {
  const error = new Error(`Session ${sessionId} not found`);
  error.code = -32002;
  return error;
}

async function prompt(params) {
  const { sessionId } = params;
  if (running.has(sessionId)) {
    if (rejectSteer) {
      const error = new Error(
        "Invalid request: another turn is already in progress",
      );
      error.code = -32600;
      throw error;
    }
    superseded.add(sessionId);
    while (running.has(sessionId)) await sleep(5);
  }
  running.add(sessionId);
  try {
    return await runPrompt(params);
  } finally {
    running.delete(sessionId);
    superseded.delete(sessionId);
  }
}

async function runPrompt({ sessionId, prompt: blocks }) {
  const session = sessions.get(sessionId);
  if (!session) throw notFound(sessionId);
  const text = blocks
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("");
  session.history.push({
    sessionUpdate: "user_message_chunk",
    content: { type: "text", text },
  });
  if (text.includes("fail")) {
    if (text.includes("partial"))
      update(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "A partial reply" },
      });
    const error = new Error("The mock agent failed on purpose.");
    error.code = -32603;
    throw error;
  }
  update(sessionId, {
    sessionUpdate: "agent_thought_chunk",
    content: { type: "text", text: "Thinking about it." },
  });
  update(sessionId, {
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: "Echo: " },
  });
  await sleep(5);
  update(sessionId, {
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text },
  });
  if (text.includes("plan"))
    update(sessionId, {
      sessionUpdate: "plan",
      entries: [
        { content: "Look around", priority: "high", status: "completed" },
        { content: "Change things", priority: "medium", status: "in_progress" },
      ],
    });
  if (text.includes("tool")) {
    update(sessionId, {
      sessionUpdate: "tool_call",
      toolCallId: "call-ls",
      title: "List files",
      kind: "execute",
      status: "in_progress",
      rawInput: { command: "ls -1" },
    });
    update(sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: "call-ls",
      status: "completed",
      content: [
        { type: "content", content: { type: "text", text: "a.txt\nb.txt" } },
      ],
    });
  }
  if (text.includes("edit")) {
    update(sessionId, {
      sessionUpdate: "tool_call",
      toolCallId: "call-edit",
      title: "Edit notes.md",
      kind: "edit",
      status: "completed",
      locations: [{ path: `${session.cwd}/notes.md` }],
      content: [
        {
          type: "diff",
          path: `${session.cwd}/notes.md`,
          oldText: "one\ntwo\n",
          newText: "one\nTWO\nthree\n",
        },
      ],
    });
  }
  if (text.includes("permission")) {
    update(sessionId, {
      sessionUpdate: "tool_call",
      toolCallId: "call-rm",
      title: "Remove build",
      kind: "execute",
      status: "pending",
      rawInput: { command: "rm -rf build" },
    });
    const answer = await ask("session/request_permission", {
      sessionId,
      toolCall: {
        toolCallId: "call-rm",
        title: "Remove build",
        kind: "execute",
      },
      options: [
        { optionId: "yes", name: "Allow", kind: "allow_once" },
        { optionId: "no", name: "Deny", kind: "reject_once" },
      ],
    });
    const outcome = answer?.outcome;
    const allowed =
      outcome?.outcome === "selected" && outcome.optionId === "yes";
    update(sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: "call-rm",
      status: allowed ? "completed" : "failed",
      content: [
        {
          type: "content",
          content: {
            type: "text",
            text:
              outcome?.outcome === "cancelled"
                ? "Cancelled."
                : allowed
                  ? "Removed."
                  : "Denied.",
          },
        },
      ],
    });
  }
  if (text.includes("slow")) {
    while (!cancelled.has(sessionId) && !superseded.has(sessionId))
      await sleep(20);
  }
  if (cancelled.delete(sessionId)) {
    save();
    return { stopReason: "cancelled" };
  }
  if (!session.title) {
    session.title = text.slice(0, 40);
    update(
      sessionId,
      { sessionUpdate: "session_info_update", title: session.title },
      false,
    );
  }
  session.updatedAt = new Date().toISOString();
  session.used = (session.used ?? 12_000) + 1_500 + text.length * 4;
  update(
    sessionId,
    { sessionUpdate: "usage_update", used: session.used, size: 200_000 },
    false,
  );
  save();
  return { stopReason: "end_turn" };
}

const handlers = {
  initialize: () => ({
    protocolVersion: 1,
    agentCapabilities: {
      loadSession: canLoad,
      promptCapabilities: { image: true },
      sessionCapabilities: {
        ...(canList ? { list: {} } : {}),
        resume: {},
        close: {},
      },
    },
    authMethods: [
      { id: "mock-login", name: "Mock sign-in", description: null },
    ],
    agentInfo: {
      name: "mock-acp-agent",
      title: "Mock agent",
      version: "1.0.0",
    },
  }),
  authenticate: ({ methodId }) => {
    if (methodId !== "mock-login")
      throw Object.assign(new Error("Unknown method"), { code: -32602 });
    authed = true;
    return {};
  },
  "session/new": async ({ cwd }) => {
    needAuth();
    const failFile = process.env.MOCK_ACP_NEW_FAIL_FILE;
    if (failFile && existsSync(failFile)) {
      await sleep(300);
      throw Object.assign(new Error("Internal error"), {
        data: { details: readFileSync(failFile, "utf8") },
      });
    }
    const sessionId = `mock-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const session = {
      sessionId,
      cwd,
      title: null,
      updatedAt: new Date().toISOString(),
      history: [],
      mode: "default",
      model: modelGroups ? modelGroups[1].options[0].value : "fast",
    };
    sessions.set(sessionId, session);
    save();
    setTimeout(
      () =>
        update(
          sessionId,
          {
            sessionUpdate: "available_commands_update",
            availableCommands: [
              { name: "review", description: "Review the changes" },
            ],
          },
          false,
        ),
      1,
    );
    const sessionModes = modes(session);
    return {
      sessionId,
      ...(sessionModes ? { modes: sessionModes } : {}),
      configOptions: configOptions(session),
    };
  },
  "session/list": ({ cwd, cursor }) => {
    needAuth();
    if (!canList)
      throw Object.assign(new Error("Method not found"), { code: -32601 });
    const all = [...sessions.values()]
      .filter((session) => !cwd || session.cwd === cwd)
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    const start = cursor ? Number(cursor) : 0;
    const page = all.slice(start, start + 50);
    return {
      sessions: page.map(({ sessionId, cwd: folder, title, updatedAt }) =>
        bareList
          ? { sessionId, cwd: folder }
          : { sessionId, cwd: folder, title, updatedAt },
      ),
      nextCursor: start + 50 < all.length ? String(start + 50) : null,
    };
  },
  "session/load": async ({ sessionId }) => {
    needAuth();
    if (!canLoad)
      throw Object.assign(new Error("Method not found"), { code: -32601 });
    const session = sessions.get(sessionId);
    if (!session) throw notFound(sessionId);
    for (const item of session.history)
      send({ method: "session/update", params: { sessionId, update: item } });
    if (session.title)
      send({
        method: "session/update",
        params: {
          sessionId,
          update: {
            sessionUpdate: "session_info_update",
            title: session.title,
          },
        },
      });
    const sessionModes = modes(session);
    return {
      ...(sessionModes ? { modes: sessionModes } : {}),
      configOptions: configOptions(session),
    };
  },
  "session/resume": ({ sessionId }) => {
    needAuth();
    const session = sessions.get(sessionId);
    if (!session) throw notFound(sessionId);
    const sessionModes = modes(session);
    return {
      ...(sessionModes ? { modes: sessionModes } : {}),
      configOptions: configOptions(session),
    };
  },
  "session/prompt": prompt,
  "session/set_mode": ({ sessionId, modeId }) => {
    const session = sessions.get(sessionId);
    if (!session) throw notFound(sessionId);
    session.mode = modeId;
    save();
    return {};
  },
  "session/set_config_option": ({ sessionId, configId, value }) => {
    const session = sessions.get(sessionId);
    if (!session) throw notFound(sessionId);
    if (configId === "model") session.model = value;
    if (configId === "effort") session.effort = value;
    save();
    return { configOptions: configOptions(session) };
  },
  "session/close": () => ({}),
};

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline;
  while ((newline = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (!line) continue;
    const message = JSON.parse(line);
    if (message.method === "session/cancel") {
      cancelled.add(message.params?.sessionId);
      continue;
    }
    if (message.method === undefined && waiting.has(message.id)) {
      waiting.get(message.id)(message.result);
      waiting.delete(message.id);
      continue;
    }
    const handler = handlers[message.method];
    if (message.id === undefined) continue;
    if (!handler) {
      send({
        id: message.id,
        error: { code: -32601, message: `Unknown method ${message.method}` },
      });
      continue;
    }
    Promise.resolve()
      .then(() => handler(message.params ?? {}))
      .then(
        (result) => send({ id: message.id, result: result ?? {} }),
        (error) =>
          send({
            id: message.id,
            error: {
              code: error.code ?? -32603,
              message: error.message,
              ...(error.data ? { data: error.data } : {}),
            },
          }),
      );
  }
});
process.stdin.on("end", () => process.exit(0));
