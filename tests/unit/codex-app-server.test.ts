import type { CodexAppServerEvent } from "../../api/storage";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  __TEST_ONLY__,
  CodexAppServerRpcError,
  CodexAppServerTransportError,
  closeCodexAppServerClient,
  getCodexAppServerClient,
  restartCodexAppServerClient,
  isCodexReasoningEffort,
} from "../../api/codex-app-server";

test("isCodexReasoningEffort accepts known and custom values", () => {
  assert.equal(isCodexReasoningEffort("none"), true);
  assert.equal(isCodexReasoningEffort("minimal"), true);
  assert.equal(isCodexReasoningEffort("low"), true);
  assert.equal(isCodexReasoningEffort("medium"), true);
  assert.equal(isCodexReasoningEffort("high"), true);
  assert.equal(isCodexReasoningEffort("xhigh"), true);
  assert.equal(isCodexReasoningEffort("max"), true);
  assert.equal(isCodexReasoningEffort("ultra"), true);
  assert.equal(isCodexReasoningEffort("future-effort"), true);

  assert.equal(isCodexReasoningEffort(""), false);
  assert.equal(isCodexReasoningEffort("  "), false);
  assert.equal(isCodexReasoningEffort(null), false);
  assert.equal(isCodexReasoningEffort(undefined), false);
});

test("plugin session reads expose home and paths and only final assistant answers", async () => {
  const client = new __TEST_ONLY__.CodexAppServerClient({
    env: { CODEX_HOME: "/target-home" },
  });
  const internals = client as unknown as {
    readThreadWithTurns: () => Promise<unknown>;
    listThreadQueue: () => Promise<unknown>;
  };
  internals.readThreadWithTurns = async () => ({
    thread: {
      id: "target",
      cwd: "/workspace",
      path: "/target-home/sessions/target.jsonl",
      turns: [
        {
          id: "turn",
          status: "completed",
          completedAt: 1_800_000_000,
          items: [
            {
              type: "userMessage",
              content: [{ type: "text", text: "diagnose" }],
            },
            {
              type: "agentMessage",
              phase: "commentary",
              text: "Inspecting files",
            },
            {
              type: "agentMessage",
              phase: "final_answer",
              text: '{"decision":"wait","reason":"Outage"}',
            },
          ],
        },
        {
          id: "compact",
          status: "completed",
          completedAt: 1_800_000_001,
          items: [{ type: "contextCompaction", id: "item-1" }],
        },
      ],
    },
  });
  internals.listThreadQueue = async () => ({ supported: true, items: [] });
  try {
    const state = await client.readPluginSession("target");
    assert.deepEqual(
      state.turns.map((turn) => turn.compaction),
      [false, true],
    );
    assert.equal(state.codexHome, "/target-home");
    assert.equal(state.path, "/target-home/sessions/target.jsonl");
    assert.equal(state.cwd, "/workspace");
    assert.equal(
      state.turns[0].assistantText,
      '{"decision":"wait","reason":"Outage"}',
    );
    assert.equal(state.turns[0].completedAt, 1_800_000_000_000);
  } finally {
    await client.close();
  }
});

test("read-only plugin threads use the selected home's defaults and disable external tools", async () => {
  const client = new __TEST_ONLY__.CodexAppServerClient();
  const internals = client as unknown as {
    reloadAuthIfChanged: () => Promise<void>;
    reloadProviderIfChanged: () => Promise<void>;
    request: (
      method: string,
      params: Record<string, unknown>,
    ) => Promise<unknown>;
  };
  const starts: Record<string, unknown>[] = [];
  internals.reloadAuthIfChanged = internals.reloadProviderIfChanged =
    async () => {};
  internals.request = async (method, params) => {
    if (method === "config/read")
      return {
        config: {
          model: "home-model",
          model_reasoning_effort: "high",
          mcp_servers: { remote: { enabled: true } },
        },
      };
    assert.equal(method, "thread/start");
    starts.push(params);
    return { thread: { id: "diagnostic" } };
  };
  try {
    assert.equal(
      await client.createThread({ cwd: "/workspace", readOnly: true }),
      "diagnostic",
    );
    assert.equal(starts[0].model, "home-model");
    assert.equal(starts[0].sandbox, "read-only");
    assert.equal(starts[0].approvalPolicy, "never");
    assert.deepEqual(starts[0].dynamicTools, []);
    assert.deepEqual(starts[0].config, {
      model_reasoning_effort: "high",
      default_permissions: ":read-only",
      mcp_servers: { remote: { enabled: false } },
    });
  } finally {
    await client.close();
  }
});

test("dedicated read-only clients reapply restrictions when resuming a diagnostic thread", async () => {
  const client = new __TEST_ONLY__.CodexAppServerClient({ readOnly: true });
  const internals = client as unknown as {
    request: (
      method: string,
      params: Record<string, unknown>,
    ) => Promise<unknown>;
    resumeThread: (id: string) => Promise<void>;
  };
  let resumed: Record<string, unknown> | undefined;
  internals.request = async (method, params) => {
    if (method === "config/read")
      return { config: { mcp_servers: { remote: {} } } };
    assert.equal(method, "thread/resume");
    resumed = params;
    return { thread: { id: "diagnosis" } };
  };
  try {
    await internals.resumeThread("diagnosis");
    assert.equal(resumed?.sandbox, "read-only");
    assert.equal(resumed?.approvalPolicy, "never");
    assert.deepEqual(resumed?.dynamicTools, []);
    assert.deepEqual(resumed?.config, {
      default_permissions: ":read-only",
      mcp_servers: { remote: { enabled: false } },
    });
  } finally {
    await client.close();
  }
});

test("sendMessage maps sandbox and approvalPolicy on writable clients but stays read-only on readOnly clients", async () => {
  const writable = new __TEST_ONLY__.CodexAppServerClient();
  const writableInternals = writable as unknown as {
    reloadAuthIfChanged: () => Promise<void>;
    reloadProviderIfChanged: () => Promise<void>;
    resumeThread: (id: string) => Promise<void>;
    request: (
      method: string,
      params: Record<string, unknown>,
    ) => Promise<unknown>;
  };
  const writableStarts: Record<string, unknown>[] = [];
  writableInternals.reloadAuthIfChanged =
    writableInternals.reloadProviderIfChanged = async () => {};
  writableInternals.resumeThread = async () => {};
  writableInternals.request = async (method, params) => {
    if (method === "config/read") {
      return { config: {} };
    }
    if (method === "thread/read") {
      return { thread: { id: params.threadId } };
    }
    if (method === "turn/start") {
      writableStarts.push(params);
      return { turn: { id: `turn-${writableStarts.length}` } };
    }
    return {};
  };

  const readOnly = new __TEST_ONLY__.CodexAppServerClient({ readOnly: true });
  const readOnlyInternals = readOnly as unknown as typeof writableInternals;
  const readOnlyStarts: Record<string, unknown>[] = [];
  readOnlyInternals.reloadAuthIfChanged =
    readOnlyInternals.reloadProviderIfChanged = async () => {};
  readOnlyInternals.resumeThread = async () => {};
  readOnlyInternals.request = async (method, params) => {
    if (method === "config/read") {
      return { config: {} };
    }
    if (method === "thread/read") {
      return { thread: { id: params.threadId } };
    }
    if (method === "turn/start") {
      readOnlyStarts.push(params);
      return { turn: { id: "turn-ro" } };
    }
    return {};
  };

  try {
    await writable.sendMessage({
      threadId: "t-write",
      text: "edit file",
      approvalPolicy: "never",
      sandbox: "workspace-write",
    });
    await writable.sendMessage({
      threadId: "t-write",
      text: "full access",
      approvalPolicy: "never",
      sandbox: "danger-full-access",
    });
    await writable.sendMessage({
      threadId: "t-write",
      text: "inspect",
      sandbox: "read-only",
    });
    await readOnly.sendMessage({
      threadId: "t-ro",
      text: "cannot escalate",
      approvalPolicy: "on-request",
      sandbox: "danger-full-access",
    });

    assert.equal(writableStarts[0]?.approvalPolicy, "never");
    assert.deepEqual(writableStarts[0]?.sandboxPolicy, {
      type: "workspaceWrite",
    });
    assert.equal(writableStarts[0]?.turnTrigger, "user");
    assert.match(
      String(writableStarts[0]?.clientUserMessageId),
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    assert.equal(writableStarts[1]?.approvalPolicy, "never");
    assert.deepEqual(writableStarts[1]?.sandboxPolicy, {
      type: "dangerFullAccess",
    });
    assert.deepEqual(writableStarts[2]?.sandboxPolicy, { type: "readOnly" });

    assert.equal(readOnlyStarts[0]?.approvalPolicy, "never");
    assert.deepEqual(readOnlyStarts[0]?.sandboxPolicy, { type: "readOnly" });
  } finally {
    await writable.close();
    await readOnly.close();
  }
});

test("an expected-turn interrupt cannot stop a newer manual turn", async () => {
  const client = new __TEST_ONLY__.CodexAppServerClient();
  const internals = client as unknown as {
    getThreadState: () => Promise<unknown>;
    request: () => Promise<unknown>;
  };
  internals.getThreadState = async () => ({ activeTurnId: "manual" });
  internals.request = async () => {
    assert.fail("A newer turn must not be interrupted");
  };
  try {
    await client.interruptThread("diagnosis", "older-diagnostic-turn");
  } finally {
    await client.close();
  }
});

test("model listing preserves max, ultra, and model-defined reasoning efforts", async () => {
  const client = new __TEST_ONLY__.CodexAppServerClient();
  (
    client as unknown as {
      request: (
        method: string,
        params: Record<string, unknown>,
      ) => Promise<unknown>;
    }
  ).request = async (method, params) => {
    assert.equal(method, "model/list");
    assert.deepEqual(params, { limit: 200 });
    return {
      data: [
        {
          id: "gpt-5.6-sol",
          displayName: "GPT-5.6-Sol",
          description: "Frontier model",
          isDefault: true,
          hidden: false,
          defaultReasoningEffort: "ultra",
          supportedReasoningEfforts: [
            { reasoningEffort: "xhigh" },
            { reasoningEffort: "max" },
            { reasoningEffort: "ultra" },
            { reasoningEffort: "future-effort" },
          ],
        },
      ],
    };
  };

  try {
    assert.deepEqual(await client.listModels(), [
      {
        id: "gpt-5.6-sol",
        displayName: "GPT-5.6-Sol",
        description: "Frontier model",
        isDefault: true,
        hidden: false,
        defaultReasoningEffort: "ultra",
        supportedReasoningEfforts: ["xhigh", "max", "ultra", "future-effort"],
      },
    ]);
  } finally {
    await client.close();
  }
});

test("provider model fetching uses server-side provider config and credentials", async () => {
  const originalFetch = globalThis.fetch;
  const client = new __TEST_ONLY__.CodexAppServerClient();
  const requests: Array<{ method: string; params: Record<string, unknown> }> =
    [];
  (
    client as unknown as {
      request: (
        method: string,
        params: Record<string, unknown>,
      ) => Promise<unknown>;
    }
  ).request = async (method, params) => {
    requests.push({ method, params });
    if (method === "config/read") {
      return {
        config: {
          model_provider: "custom",
          model_providers: {
            custom: {
              base_url: "https://provider.example/v1/",
              http_headers: { "X-Client": "codex-deck" },
              query_params: { api_version: "2026-08-01" },
            },
          },
        },
      };
    }
    assert.equal(method, "getAuthStatus");
    return {
      authMethod: "apiKey",
      authToken: "secret-key",
      requiresOpenaiAuth: false,
    };
  };
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(
      url.origin + url.pathname,
      "https://provider.example/v1/models",
    );
    assert.equal(url.searchParams.get("api_version"), "2026-08-01");
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("Authorization"), "Bearer secret-key");
    assert.equal(headers.get("X-Client"), "codex-deck");
    return new Response(
      JSON.stringify({
        data: [
          { id: "provider-model", description: "Remote model" },
          { id: "provider-model" },
          { id: "provider-model-2" },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };

  try {
    assert.deepEqual(await client.fetchProviderModels(" /repo "), [
      {
        id: "provider-model",
        displayName: "provider-model",
        description: "Remote model",
        isDefault: false,
        hidden: false,
        defaultReasoningEffort: null,
        supportedReasoningEfforts: [],
      },
      {
        id: "provider-model-2",
        displayName: "provider-model-2",
        description: "",
        isDefault: false,
        hidden: false,
        defaultReasoningEffort: null,
        supportedReasoningEfforts: [],
      },
    ]);
    assert.deepEqual(requests, [
      {
        method: "config/read",
        params: { includeLayers: false, cwd: "/repo" },
      },
      {
        method: "getAuthStatus",
        params: { includeToken: true, refreshToken: false },
      },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
    await client.close();
  }
});

test("provider model fetching rejects Codex login mode before making a request", async () => {
  const originalFetch = globalThis.fetch;
  const client = new __TEST_ONLY__.CodexAppServerClient();
  (
    client as unknown as {
      request: (
        method: string,
        params: Record<string, unknown>,
      ) => Promise<unknown>;
    }
  ).request = async (method) => {
    if (method === "config/read") {
      return {
        config: {
          model_provider: "custom",
          model_providers: {
            custom: { base_url: "https://provider.example/v1" },
          },
        },
      };
    }
    return {
      authMethod: "chatgpt",
      authToken: null,
      requiresOpenaiAuth: true,
    };
  };
  globalThis.fetch = async () => {
    assert.fail("provider request must not run in login mode");
  };

  try {
    await assert.rejects(
      () => client.fetchProviderModels(),
      /unavailable in login mode/,
    );
  } finally {
    globalThis.fetch = originalFetch;
    await client.close();
  }
});

test("provider model fetching goes through the proxy this home gives its app-server", async (t) => {
  const targets: string[] = [];
  const proxy = createHttpServer((req, res) => {
    targets.push(req.url!);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ data: [{ id: "proxied-model" }] }));
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  t.after(() => new Promise<void>((resolve) => proxy.close(() => resolve())));
  const address = proxy.address();
  assert.ok(address && typeof address === "object");
  const client = new __TEST_ONLY__.CodexAppServerClient({
    env: { HTTP_PROXY: `http://127.0.0.1:${address.port}` },
  });
  (
    client as unknown as {
      request: (
        method: string,
        params: Record<string, unknown>,
      ) => Promise<unknown>;
    }
  ).request = async (method) => {
    if (method === "config/read") {
      return {
        config: {
          model_provider: "custom",
          model_providers: {
            custom: { base_url: "http://provider.invalid/v1" },
          },
        },
      };
    }
    return {
      authMethod: "apiKey",
      authToken: "secret-key",
      requiresOpenaiAuth: false,
    };
  };

  try {
    assert.equal((await client.fetchProviderModels())[0]?.id, "proxied-model");
    assert.deepEqual(targets, ["http://provider.invalid/v1/models"]);
  } finally {
    await client.close();
  }
});

test("provider model fetching uses the configured experimental bearer token", async () => {
  const originalFetch = globalThis.fetch;
  const client = new __TEST_ONLY__.CodexAppServerClient();
  (
    client as unknown as {
      request: (
        method: string,
        params: Record<string, unknown>,
      ) => Promise<unknown>;
    }
  ).request = async (method) => {
    if (method === "config/read") {
      return {
        config: {
          model_provider: "custom",
          model_providers: {
            custom: {
              base_url: "https://provider.example/v1",
              experimental_bearer_token: "config-file-key",
            },
          },
        },
      };
    }
    return {
      authMethod: "chatgpt",
      authToken: null,
      requiresOpenaiAuth: true,
    };
  };
  globalThis.fetch = async (_input, init) => {
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("Authorization"), "Bearer config-file-key");
    return new Response(JSON.stringify({ data: [{ id: "provider-model" }] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  try {
    assert.equal((await client.fetchProviderModels())[0]?.id, "provider-model");
  } finally {
    globalThis.fetch = originalFetch;
    await client.close();
  }
});

test("provider model fetching reads API-key auth from the Codex auth file", async () => {
  const originalFetch = globalThis.fetch;
  const codexHome = mkdtempSync(join(tmpdir(), "codex-model-auth-"));
  writeFileSync(
    join(codexHome, "auth.json"),
    JSON.stringify({
      auth_mode: "apikey",
      OPENAI_API_KEY: "auth-file-key",
    }),
  );
  const client = new __TEST_ONLY__.CodexAppServerClient({
    env: { CODEX_HOME: codexHome },
  });
  (
    client as unknown as {
      request: (
        method: string,
        params: Record<string, unknown>,
      ) => Promise<unknown>;
    }
  ).request = async (method) => {
    if (method === "config/read") {
      return {
        config: {
          model_provider: "custom",
          model_providers: {
            custom: { base_url: "https://provider.example/v1" },
          },
        },
      };
    }
    return {
      authMethod: null,
      authToken: null,
      requiresOpenaiAuth: false,
    };
  };
  globalThis.fetch = async (_input, init) => {
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("Authorization"), "Bearer auth-file-key");
    return new Response(JSON.stringify({ data: [{ id: "provider-model" }] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  try {
    assert.equal((await client.fetchProviderModels())[0]?.id, "provider-model");
  } finally {
    globalThis.fetch = originalFetch;
    await client.close();
    rmSync(codexHome, { recursive: true, force: true });
  }
});

test("app-server client extracts nested sub-agent thread metadata", async () => {
  const client = new __TEST_ONLY__.CodexAppServerClient();
  (
    client as unknown as {
      request: (
        method: string,
        params: Record<string, unknown>,
      ) => Promise<unknown>;
    }
  ).request = async (method, params) => {
    assert.equal(method, "thread/read");
    assert.deepEqual(params, {
      threadId: "child-thread",
      includeTurns: false,
    });
    return {
      thread: {
        id: "child-thread",
        name: "Worker",
        preview: "Inspect the repository",
        cwd: "/repo",
        status: { type: "active" },
        updatedAt: 1_730_000_000,
        canAcceptDirectInput: false,
        source: {
          subAgent: {
            thread_spawn: {
              parent_thread_id: "parent-thread",
              agent_path: "/root/worker",
              agent_nickname: "atlas",
              agent_role: "explorer",
            },
          },
        },
      },
    };
  };

  try {
    assert.deepEqual(await client.getThreadSummary("child-thread"), {
      threadId: "child-thread",
      name: "Worker",
      preview: "Inspect the repository",
      cwd: "/repo",
      agentNickname: "atlas",
      agentRole: "explorer",
      parentThreadId: "parent-thread",
      canAcceptDirectInput: false,
      agentPath: "/root/worker",
      source: "subagent_thread_spawn",
      status: "active",
      updatedAt: 1_730_000_000,
    });
  } finally {
    await client.close();
  }
});

test("app-server client lists paginated V2 sub-agent descendants", async () => {
  const client = new __TEST_ONLY__.CodexAppServerClient();
  const requests: Array<{ method: string; params: Record<string, unknown> }> =
    [];
  (
    client as unknown as {
      request: (
        method: string,
        params: Record<string, unknown>,
      ) => Promise<unknown>;
    }
  ).request = async (method, params) => {
    requests.push({ method, params });
    assert.equal(method, "thread/list");
    if (params.cursor === null) {
      return {
        data: [
          {
            id: "child-a",
            parentThreadId: "root-thread",
            preview: "first child",
            cwd: "/repo",
            source: "cli",
            status: { type: "idle" },
            updatedAt: 20,
          },
        ],
        nextCursor: "page-two",
      };
    }
    assert.equal(params.cursor, "page-two");
    return {
      data: [
        {
          id: "child-b",
          parentThreadId: "root-thread",
          preview: "second child",
          cwd: "/repo",
          source: "cli",
          status: { type: "idle" },
          updatedAt: 10,
        },
      ],
      nextCursor: null,
    };
  };

  try {
    const threads = await client.listAgentThreads("root-thread");
    assert.deepEqual(
      threads.map((thread) => thread.threadId),
      ["child-a", "child-b"],
    );
    assert.deepEqual(requests, [
      {
        method: "thread/list",
        params: {
          cursor: null,
          limit: 100,
          sortKey: "updated_at",
          sortDirection: "desc",
          modelProviders: [],
          sourceKinds: ["subAgentThreadSpawn"],
          archived: false,
          useStateDbOnly: true,
          ancestorThreadId: "root-thread",
        },
      },
      {
        method: "thread/list",
        params: {
          cursor: "page-two",
          limit: 100,
          sortKey: "updated_at",
          sortDirection: "desc",
          modelProviders: [],
          sourceKinds: ["subAgentThreadSpawn"],
          archived: false,
          useStateDbOnly: true,
          ancestorThreadId: "root-thread",
        },
      },
    ]);
  } finally {
    await client.close();
  }
});

test("app-server client reads effective multi-agent wait config", async () => {
  const client = new __TEST_ONLY__.CodexAppServerClient();
  const requests: Array<{ method: string; params: Record<string, unknown> }> =
    [];
  (
    client as unknown as {
      request: (
        method: string,
        params: Record<string, unknown>,
      ) => Promise<unknown>;
    }
  ).request = async (method, params) => {
    requests.push({ method, params });
    return {
      config: {
        features: {
          multi_agent_v2: {
            min_wait_timeout_ms: 500,
            max_wait_timeout_ms: 1_000,
            default_wait_timeout_ms: 750,
          },
        },
      },
    };
  };

  try {
    assert.deepEqual(await client.getAgentWaitConfig(" /repo "), {
      minTimeoutMs: 500,
      maxTimeoutMs: 1_000,
      defaultTimeoutMs: 750,
    });
    assert.deepEqual(requests, [
      {
        method: "config/read",
        params: {
          includeLayers: false,
          cwd: "/repo",
        },
      },
    ]);
  } finally {
    await client.close();
  }
});

test("Codex app-server error classes preserve structured fields", () => {
  const rpc = new CodexAppServerRpcError(-32000, "rpc failed", {
    requestId: 42,
  });
  const transport = new CodexAppServerTransportError("offline");

  assert.equal(rpc.name, "CodexAppServerRpcError");
  assert.equal(rpc.code, -32000);
  assert.deepEqual(rpc.data, { requestId: 42 });
  assert.equal(rpc.message, "rpc failed");

  assert.equal(transport.name, "CodexAppServerTransportError");
  assert.equal(transport.message, "offline");
});

test("API key masking preserves prefix and trailing characters for status display", () => {
  assert.equal(__TEST_ONLY__.maskApiKey("sk-2h123456jf8a7"), "sk-2h****jf8a7");
  assert.equal(__TEST_ONLY__.maskApiKey(""), null);
  assert.equal(__TEST_ONLY__.maskApiKey(null), null);
});

test("runtime provider API key resolution falls back to live OpenAI env vars", () => {
  const previousCodexApiKey = process.env.CODEX_API_KEY;
  const previousOpenAiApiKey = process.env.OPENAI_API_KEY;

  process.env.CODEX_API_KEY = "sk-2h123456jf8a7";
  delete process.env.OPENAI_API_KEY;

  try {
    assert.equal(
      __TEST_ONLY__.resolveRuntimeProviderApiKey("openai", null, null),
      "sk-2h123456jf8a7",
    );
    assert.equal(
      __TEST_ONLY__.maskApiKey(
        __TEST_ONLY__.resolveRuntimeProviderApiKey("openai", null, null),
      ),
      "sk-2h****jf8a7",
    );
  } finally {
    if (previousCodexApiKey === undefined) {
      delete process.env.CODEX_API_KEY;
    } else {
      process.env.CODEX_API_KEY = previousCodexApiKey;
    }

    if (previousOpenAiApiKey === undefined) {
      delete process.env.OPENAI_API_KEY;
    } else {
      process.env.OPENAI_API_KEY = previousOpenAiApiKey;
    }
  }
});

test("client lifecycle helpers are callable and close idempotently", async () => {
  const clientA = getCodexAppServerClient();
  const clientB = getCodexAppServerClient();

  assert.equal(typeof clientA.listModels, "function");
  assert.equal(typeof clientA.restartAppServer, "function");
  assert.equal(typeof clientA.createThread, "function");
  assert.equal(typeof clientA.sendMessage, "function");
  assert.equal(typeof clientA.getThreadState, "function");
  assert.equal(typeof clientA.listPendingUserInputRequests, "function");
  assert.equal(typeof clientA.listPendingApprovalRequests, "function");

  // Wrapper objects can differ while sharing the same underlying client.
  assert.notEqual(clientA, clientB);

  await closeCodexAppServerClient();
  await closeCodexAppServerClient();
  assert.equal(await restartCodexAppServerClient(), false);
});

test("app-server history restart is serialized and initializes a fresh process", async () => {
  const client = new __TEST_ONLY__.CodexAppServerClient();
  const internals = client as unknown as {
    process: unknown;
    close: () => Promise<void>;
    ensureStarted: () => void;
    ensureInitialized: () => Promise<void>;
  };
  let closeCount = 0;
  let startCount = 0;
  let initializeCount = 0;
  internals.process = { generation: 1 };
  internals.close = async () => {
    closeCount += 1;
    internals.process = null;
  };
  internals.ensureStarted = () => {
    startCount += 1;
    internals.process = { generation: 2 };
  };
  internals.ensureInitialized = async () => {
    initializeCount += 1;
  };

  const [first, second] = await Promise.all([
    client.restartAppServer(),
    client.restartAppServer(),
  ]);

  assert.equal(first, true);
  assert.equal(second, true);
  assert.equal(closeCount, 1);
  assert.equal(startCount, 1);
  assert.equal(initializeCount, 1);
});

test("stdout parser handles adjacent messages and escapes across arbitrary chunk boundaries", () => {
  const parser = new __TEST_ONLY__.AppServerStdoutMessageParser();
  const messages = [
    { id: 1, result: { marketplaces: [{ name: '你好 "}{\\' }] } },
    { method: "changed", params: { value: "🦀" } },
    { id: 2, result: {} },
  ];
  const bytes = Buffer.from(
    messages.map((message) => JSON.stringify(message)).join("") + "\n",
  );
  for (const size of [1, 5, 32, bytes.length]) {
    const parsed = [];
    for (let i = 0; i < bytes.length; i += size)
      parsed.push(...parser.push(bytes.subarray(i, i + size)));
    assert.deepEqual(parsed, messages);
  }
  parser.push('{"unfinished":"');
  assert.deepEqual(parser.finish(), []);
  assert.deepEqual(parser.push('{"id":3}'), [{ id: 3 }]);
});

test("stdout parser reconstructs multi-line app-server responses with utf-8 content", () => {
  const parser = new __TEST_ONLY__.AppServerStdoutMessageParser();
  const fixtureDir = join(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    "fixtures",
    "stdout-parser",
    "多语言-fixture",
  );
  const rawResponse = JSON.stringify({
    id: 3,
    result: {
      thread: {
        id: "thread-demo-001",
        turns: [
          {
            id: "turn-a",
            status: "completed",
            items: [
              {
                type: "commandExecution",
                id: "call-a",
                command: "cat report.txt",
                cwd: fixtureDir,
                processId: "123",
                status: "completed",
                commandActions: [],
                aggregatedOutput: "alpha\n示例二\nomega",
                exitCode: 0,
                durationMs: 5,
              },
            ],
          },
        ],
      },
    },
  }).replace("alpha\\n示例二\\nomega", "alpha\n示例二\nomega");
  const bytes = Buffer.from(rawResponse, "utf8");
  const chunks = [
    bytes.subarray(0, 17),
    bytes.subarray(17, 33),
    bytes.subarray(33, 34),
    bytes.subarray(34, 61),
    bytes.subarray(61),
  ];

  const parsedMessages = chunks.flatMap((chunk) => parser.push(chunk));

  assert.equal(parsedMessages.length, 1);
  assert.equal(parsedMessages[0]?.id, 3);

  const aggregatedOutput =
    (
      (
        (parsedMessages[0]?.result as Record<string, unknown>)?.thread as {
          turns?: Array<{
            items?: Array<{ aggregatedOutput?: unknown }>;
          }>;
        }
      )?.turns?.[0]?.items?.[0] as { aggregatedOutput?: unknown }
    )?.aggregatedOutput ?? null;
  const cwd =
    (
      (
        (parsedMessages[0]?.result as Record<string, unknown>)?.thread as {
          turns?: Array<{
            items?: Array<{ cwd?: unknown }>;
          }>;
        }
      )?.turns?.[0]?.items?.[0] as { cwd?: unknown }
    )?.cwd ?? null;

  assert.equal(aggregatedOutput, "alpha\n示例二\nomega");
  assert.equal(cwd, fixtureDir);
});

test("Windows command resolution prefers spawnable codex wrappers", () => {
  const resolved = __TEST_ONLY__.resolveWindowsCommandPath("codex", {
    lookupCommand: () => [
      "C:\\Users\\example\\AppData\\Roaming\\npm\\codex",
      "C:\\Users\\example\\AppData\\Roaming\\npm\\codex.cmd",
      "C:\\Users\\example\\AppData\\Roaming\\npm\\codex.ps1",
    ],
  });

  assert.equal(
    resolved,
    "C:\\Users\\example\\AppData\\Roaming\\npm\\codex.cmd",
  );
});

test("Windows path resolution upgrades extensionless codex shims to .cmd", () => {
  const resolved = __TEST_ONLY__.resolveWindowsCommandPath(
    "C:\\Users\\example\\AppData\\Roaming\\npm\\codex",
    {
      pathExists: (path) =>
        path === "C:\\Users\\example\\AppData\\Roaming\\npm\\codex.cmd",
    },
  );

  assert.equal(
    resolved,
    "C:\\Users\\example\\AppData\\Roaming\\npm\\codex.cmd",
  );
});

test("Windows spawn spec uses the shell for .cmd wrappers only", () => {
  const cmdSpec = __TEST_ONLY__.createCodexAppServerSpawnSpec(
    "C:\\Users\\example\\AppData\\Roaming\\npm\\codex.cmd",
    "win32",
  );
  assert.deepEqual(cmdSpec, {
    command:
      '"C:\\Users\\example\\AppData\\Roaming\\npm\\codex.cmd" app-server -c thread_unload_delay_secs=0',
    args: [],
    shell: true,
  });

  const exeSpec = __TEST_ONLY__.createCodexAppServerSpawnSpec(
    "C:\\Program Files\\Codex\\codex.exe",
    "win32",
  );
  assert.deepEqual(exeSpec, {
    command: "C:\\Program Files\\Codex\\codex.exe",
    args: ["app-server", "-c", "thread_unload_delay_secs=0"],
  });
});

test("read coalescer reuses one in-flight load and short-lived cached value", async () => {
  const coalescer = __TEST_ONLY__.createReadCoalescer();
  let callCount = 0;

  const [first, second] = await Promise.all([
    coalescer.getOrLoad("models:200", 1_000, async () => {
      callCount += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return { value: callCount };
    }),
    coalescer.getOrLoad("models:200", 1_000, async () => {
      callCount += 1;
      return { value: callCount };
    }),
  ]);

  assert.deepEqual(first, { value: 1 });
  assert.deepEqual(second, { value: 1 });
  assert.equal(callCount, 1);

  const cached = await coalescer.getOrLoad("models:200", 1_000, async () => {
    callCount += 1;
    return { value: callCount };
  });

  assert.deepEqual(cached, { value: 1 });
  assert.equal(callCount, 1);
});

test("read coalescer can clear matching cached keys", async () => {
  const coalescer = __TEST_ONLY__.createReadCoalescer();
  let callCount = 0;

  const load = async () => {
    callCount += 1;
    return callCount;
  };

  assert.equal(await coalescer.getOrLoad("thread-state:a:", 1_000, load), 1);
  assert.equal(await coalescer.getOrLoad("thread-state:a:", 1_000, load), 1);

  coalescer.clearMatching((key) => key.startsWith("thread-state:a:"));

  assert.equal(await coalescer.getOrLoad("thread-state:a:", 1_000, load), 2);
  assert.equal(callCount, 2);
});

test("app-server client updates loaded thread settings before starting a turn", async () => {
  const client = new __TEST_ONLY__.CodexAppServerClient();
  const requests: Array<{ method: string; params: Record<string, unknown> }> =
    [];
  (
    client as unknown as {
      request: (
        method: string,
        params: Record<string, unknown>,
      ) => Promise<unknown>;
    }
  ).request = async (method, params) => {
    requests.push({ method, params });
    if (method === "thread/read") return { thread: {} };
    if (method === "config/read") {
      return {
        config: {
          model: "gpt-5.5",
          model_provider: "aijws",
          model_reasoning_effort: "medium",
        },
      };
    }
    if (method === "thread/resume") {
      return {
        modelProvider: "aijws",
        thread: {
          id: "thread-1",
          modelProvider: "aijws",
        },
      };
    }
    if (method === "thread/settings/update") {
      return {};
    }
    if (method === "turn/start") {
      return { turn: { id: "turn-1" } };
    }
    throw new Error(`unexpected method: ${method}`);
  };

  try {
    const result = await client.sendMessage({
      threadId: "thread-1",
      input: [{ type: "text", text: "hello" }],
      model: "gpt-5.1-codex-mini",
      effort: "ultra",
      serviceTier: "fast",
      collaborationMode: {
        mode: "default",
        settings: {
          model: "gpt-5.1-codex-mini",
          reasoningEffort: "future-effort",
        },
      },
    });

    assert.deepEqual(result, { turnId: "turn-1" });
    assert.equal(requests[0]?.method, "config/read");
    assert.equal(requests[1]?.method, "thread/read");
    assert.equal(requests[2]?.method, "thread/settings/update");
    assert.deepEqual(requests[2]?.params, {
      threadId: "thread-1",
      model: "gpt-5.1-codex-mini",
      serviceTier: "fast",
      effort: "ultra",
      collaborationMode: {
        mode: "default",
        settings: {
          model: "gpt-5.1-codex-mini",
          reasoning_effort: "future-effort",
        },
      },
    });
    assert.equal(requests[3]?.method, "turn/start");
  } finally {
    await client.close();
  }
});

test("inherited model settings survive subscriptions, reconnects, and repeated continuations", async () => {
  for (const effort of [null, "none", "xhigh", "future-effort"]) {
    for (const reconnect of [false, true]) {
      const client = new __TEST_ONLY__.CodexAppServerClient();
      const rpc = client as unknown as {
        request(
          method: string,
          params: Record<string, unknown>,
        ): Promise<unknown>;
      };
      const settings = { model: "gpt-6.2-astra", effort };
      let loaded = false;
      let starts = 0;
      const submitted: (typeof settings)[] = [];
      const resumes: Record<string, unknown>[] = [];
      rpc.request = async (method, params) => {
        if (method === "config/read") {
          return {
            config: {
              model: "gpt-6.1-sol",
              model_reasoning_effort: "low",
              model_provider: "provider",
              model_service_tier: "fast",
            },
          };
        }
        if (method === "thread/read") {
          return { thread: { model: settings.model } };
        }
        if (method === "getAuthStatus") return {};
        if (method === "thread/resume") {
          const config = params.config as Record<string, unknown> | undefined;
          const hasModelOverride =
            !!config &&
            Object.keys(config).some((key) => key !== "mcp_servers.codex_tui");
          if (
            !loaded &&
            (params.modelProvider || params.serviceTier || hasModelOverride)
          ) {
            settings.model = "gpt-6.1-sol";
            settings.effort = "low";
          }
          loaded = true;
          resumes.push(params);
          if (typeof params.model === "string") settings.model = params.model;
          if (typeof config?.model_reasoning_effort === "string")
            settings.effort = config.model_reasoning_effort;
          return { thread: { id: "thread" } };
        }
        assert.ok(
          method === "thread/settings/update" || method === "turn/start",
        );
        if (!loaded)
          throw new CodexAppServerRpcError(-32602, "thread not found: thread");
        if (typeof params.model === "string") settings.model = params.model;
        if (typeof params.effort === "string") settings.effort = params.effort;
        if (method === "thread/settings/update") return {};
        submitted.push({ ...settings });
        return { turn: { id: `turn-${++starts}` } };
      };
      try {
        await client.getThreadLiveStatus("thread");
        loaded = false;
        await client.watchPluginSession("thread");
        if (reconnect) loaded = false;
        for (let attempt = 0; attempt < 2; attempt++) {
          await client.sendMessage({
            threadId: "thread",
            text: "continue",
            inheritModelSettings: true,
          });
        }
        assert.deepEqual(submitted, [
          { model: "gpt-6.2-astra", effort },
          { model: "gpt-6.2-astra", effort },
        ]);
        assert.equal(resumes.length, reconnect ? 3 : 2);
        for (const params of resumes) {
          assert.equal(params.model, undefined);
          assert.equal(params.modelProvider, undefined);
          assert.equal(params.serviceTier, undefined);
          assert.deepEqual(
            Object.keys((params.config ?? {}) as object).filter(
              (key) => key !== "mcp_servers.codex_tui",
            ),
            [],
          );
        }
      } finally {
        await client.close();
      }
    }
  }
});

test("explicit model and effort still override inherited settings", async () => {
  const client = new __TEST_ONLY__.CodexAppServerClient();
  const rpc = client as unknown as {
    request(method: string, params: Record<string, unknown>): Promise<unknown>;
  };
  rpc.request = async (method, params) => {
    if (method === "config/read")
      return {
        config: { model: "home-default", model_reasoning_effort: "low" },
      };
    if (method === "thread/read")
      return { thread: { model: "previous-model" } };
    assert.ok(method === "thread/settings/update" || method === "turn/start");
    assert.equal(params.model, "selected-model");
    assert.equal(params.effort, "high");
    return method === "turn/start" ? { turn: { id: "turn" } } : {};
  };
  try {
    await client.sendMessage({
      threadId: "thread",
      text: "continue",
      inheritModelSettings: true,
      model: "selected-model",
      effort: "high",
    });
  } finally {
    await client.close();
  }
});

test("app-server client starts first turn for new thread without pre-resume", async () => {
  const client = new __TEST_ONLY__.CodexAppServerClient();
  const requests: Array<{ method: string; params: Record<string, unknown> }> =
    [];
  (
    client as unknown as {
      request: (
        method: string,
        params: Record<string, unknown>,
      ) => Promise<unknown>;
    }
  ).request = async (method, params) => {
    requests.push({ method, params });
    if (method === "thread/read") return { thread: {} };
    if (method === "config/read") {
      return {
        config: {
          model: "gpt-5.5",
          model_provider: "aijws",
          model_reasoning_effort: "high",
        },
      };
    }
    if (method === "thread/start") {
      return {
        thread: {
          id: "new-thread-1",
        },
      };
    }
    if (method === "thread/settings/update") {
      return {};
    }
    if (method === "turn/start") {
      return { turn: { id: "turn-1" } };
    }
    throw new Error(`unexpected method: ${method}`);
  };

  try {
    const threadId = await client.createThread({
      cwd: "/repo",
    });
    const result = await client.sendMessage({
      threadId,
      input: [{ type: "text", text: "hello" }],
      cwd: "/repo",
    });

    assert.deepEqual(result, { turnId: "turn-1" });
    assert.deepEqual(
      requests.map((request) => request.method),
      [
        "config/read",
        "thread/start",
        "config/read",
        "thread/read",
        "thread/settings/update",
        "turn/start",
      ],
    );
  } finally {
    await client.close();
  }
});

test("accepted first turn stays running before startup notifications and history arrive", async () => {
  const client = new __TEST_ONLY__.CodexAppServerClient();
  const rpc = client as unknown as {
    request(method: string): Promise<unknown>;
    handleServerNotification(method: string, params: unknown): void;
  };
  let historyReadable = true;
  rpc.request = async (method) => {
    if (method === "config/read") return { config: {} };
    if (method === "thread/start") return { thread: { id: "new-thread" } };
    if (method === "thread/settings/update") return {};
    if (method === "turn/start") return { turn: { id: "first-turn" } };
    assert.equal(method, "thread/read");
    if (!historyReadable) {
      throw new CodexAppServerRpcError(-32600, "thread not materialized yet");
    }
    return { thread: { status: { type: "idle" }, turns: [] } };
  };

  try {
    const threadId = await client.createThread({ cwd: "/repo" });
    await client.sendMessage({ threadId, text: "hello", cwd: "/repo" });
    // Loading AGENTS.md can delay turn/started until after turn/start replies.
    for (historyReadable of [true, false]) {
      assert.deepEqual(await client.getThreadState(threadId, "first-turn"), {
        threadId,
        activeTurnId: "first-turn",
        isGenerating: true,
        requestedTurnId: "first-turn",
        requestedTurnStatus: "inProgress",
      });
    }
    rpc.handleServerNotification("turn/started", {
      threadId,
      turn: { id: "first-turn", status: "inProgress" },
    });
    assert.equal((await client.getThreadState(threadId)).isGenerating, true);
    historyReadable = true;
    rpc.handleServerNotification("turn/completed", {
      threadId,
      turn: { id: "first-turn", status: "completed" },
    });
    assert.equal((await client.getThreadState(threadId)).isGenerating, false);
  } finally {
    await client.close();
  }
});

test("late turn/start response does not resurrect a completed turn or replace a newer turn", async () => {
  for (const newerTurnRunning of [false, true]) {
    const client = new __TEST_ONLY__.CodexAppServerClient();
    const rpc = client as unknown as {
      request(method: string): Promise<unknown>;
      handleServerNotification(method: string, params: unknown): void;
    };
    rpc.request = async (method) => {
      if (method === "config/read") return { config: {} };
      if (method === "thread/start") return { thread: { id: "thread" } };
      if (method === "thread/settings/update") return {};
      if (method === "turn/start") {
        rpc.handleServerNotification("turn/started", {
          threadId: "thread",
          turn: { id: "turn-1", status: "inProgress" },
        });
        rpc.handleServerNotification("turn/completed", {
          threadId: "thread",
          turn: { id: "turn-1", status: "completed" },
        });
        if (newerTurnRunning) {
          rpc.handleServerNotification("turn/started", {
            threadId: "thread",
            turn: { id: "turn-2", status: "inProgress" },
          });
        }
        return { turn: { id: "turn-1" } };
      }
      assert.equal(method, "thread/read");
      return { thread: { status: { type: "idle" }, turns: [] } };
    };
    try {
      const threadId = await client.createThread({ cwd: "/repo" });
      await client.sendMessage({ threadId, text: "hello" });
      const state = await client.getThreadState(threadId);
      assert.equal(state.isGenerating, newerTurnRunning);
      assert.equal(state.activeTurnId, newerTurnRunning ? "turn-2" : null);
    } finally {
      await client.close();
    }
  }
});

test("first-turn state stays generating before its rollout is readable", async () => {
  const client = new __TEST_ONLY__.CodexAppServerClient();
  const rpc = client as unknown as {
    request(method: string): Promise<unknown>;
    handleServerNotification(method: string, params: unknown): void;
  };
  let rolloutReadable = false;
  rpc.request = async (method) => {
    if (method === "config/read") return { config: {} };
    if (method === "thread/resume") return { thread: { id: "new-thread" } };
    assert.equal(method, "thread/read");
    if (!rolloutReadable) {
      throw new CodexAppServerRpcError(-32600, "thread not materialized yet");
    }
    return { thread: { status: { type: "idle" }, turns: [] } };
  };

  try {
    rpc.handleServerNotification("turn/started", {
      threadId: "new-thread",
      turn: { id: "first-turn", status: "inProgress" },
    });
    assert.deepEqual(await client.getThreadState("new-thread", "first-turn"), {
      threadId: "new-thread",
      activeTurnId: "first-turn",
      isGenerating: true,
      requestedTurnId: "first-turn",
      requestedTurnStatus: "inProgress",
    });
    assert.equal(
      (await client.getThreadState("new-thread")).isGenerating,
      true,
    );

    // A readable but not-yet-updated rollout must also stay running.
    rolloutReadable = true;
    assert.equal(
      (await client.getThreadState("new-thread", "first-turn")).isGenerating,
      true,
    );
    rpc.handleServerNotification("turn/completed", {
      threadId: "new-thread",
      turn: { id: "first-turn", status: "completed" },
    });
    assert.equal(
      (await client.getThreadState("new-thread", "first-turn")).isGenerating,
      false,
    );
  } finally {
    await client.close();
  }
});

test("live turn notifications supersede cached idle state without clearing a newer turn", async () => {
  const client = new __TEST_ONLY__.CodexAppServerClient();
  const rpc = client as unknown as {
    request(method: string): Promise<unknown>;
    handleServerNotification(method: string, params: unknown): void;
  };
  rpc.request = async (method) => {
    assert.equal(method, "thread/read");
    return { thread: { status: { type: "idle" }, turns: [] } };
  };

  try {
    assert.equal((await client.getThreadState("thread")).isGenerating, false);
    for (const id of ["turn-1", "turn-2"]) {
      rpc.handleServerNotification("turn/started", {
        threadId: "thread",
        turn: { id, status: "inProgress" },
      });
    }
    rpc.handleServerNotification("turn/completed", {
      threadId: "thread",
      turn: { id: "turn-1", status: "completed" },
    });
    assert.equal(
      (await client.getThreadState("thread")).activeTurnId,
      "turn-2",
    );

    rpc.handleServerNotification("thread/status/changed", {
      threadId: "thread",
      status: { type: "idle" },
    });
    assert.equal((await client.getThreadState("thread")).isGenerating, false);
  } finally {
    await client.close();
  }
});

test("app-server client restarts when model provider changes and threads are idle", async () => {
  const client = new __TEST_ONLY__.CodexAppServerClient();
  const requests: Array<{ method: string; params: Record<string, unknown> }> =
    [];
  let closeCount = 0;
  const internals = client as unknown as {
    process: unknown;
    close: () => Promise<void>;
    request: (
      method: string,
      params: Record<string, unknown>,
    ) => Promise<unknown>;
    lastKnownProviderId: string | null;
  };
  internals.process = { stub: true };
  internals.lastKnownProviderId = "openai";
  internals.close = async () => {
    closeCount += 1;
    internals.process = null;
  };
  internals.request = async (method, params) => {
    requests.push({ method, params });
    if (method === "config/read") {
      return {
        config: {
          model: "gpt-5.5",
          model_provider: "aijws",
          model_reasoning_effort: "high",
        },
      };
    }
    if (method === "thread/loaded/list") {
      return { data: ["thread-1"] };
    }
    if (method === "thread/read") {
      return { thread: { id: "thread-1", status: { type: "idle" } } };
    }
    throw new Error(`unexpected method: ${method}`);
  };

  const activeConfig = {
    model: "gpt-5.5",
    modelProvider: "aijws",
    reasoningEffort: "high" as const,
    serviceTier: null as string | null,
    providerBaseUrl: null,
  };
  await internals.reloadProviderIfChanged?.(activeConfig);

  assert.equal(closeCount, 1);
  assert.equal(internals.lastKnownProviderId, null);
  assert.deepEqual(
    requests.map((r) => r.method),
    ["thread/loaded/list", "thread/read"],
  );

  await client.close();
});

test("app-server client restarts when provider base_url changes and threads are idle", async () => {
  const client = new __TEST_ONLY__.CodexAppServerClient();
  const requests: Array<{ method: string; params: Record<string, unknown> }> =
    [];
  let closeCount = 0;
  const internals = client as unknown as {
    process: unknown;
    close: () => Promise<void>;
    request: (
      method: string,
      params: Record<string, unknown>,
    ) => Promise<unknown>;
    lastKnownProviderId: string | null;
    lastKnownProviderBaseUrl: string | null;
  };
  internals.process = { stub: true };
  internals.lastKnownProviderId = "aijws";
  internals.lastKnownProviderBaseUrl = "https://old.example.com/v1";
  internals.close = async () => {
    closeCount += 1;
    internals.process = null;
  };
  internals.request = async (method, params) => {
    requests.push({ method, params });
    if (method === "thread/loaded/list") {
      return { data: ["thread-1"] };
    }
    if (method === "thread/read") {
      return { thread: { id: "thread-1", status: { type: "idle" } } };
    }
    throw new Error(`unexpected method: ${method}`);
  };

  const activeConfig = {
    model: "gpt-5.5",
    modelProvider: "aijws",
    reasoningEffort: "high" as const,
    serviceTier: null as string | null,
    providerBaseUrl: "https://new.example.com/v1",
  };
  await internals.reloadProviderIfChanged?.(activeConfig);

  assert.equal(closeCount, 1);
  assert.equal(internals.lastKnownProviderId, null);
  assert.equal(internals.lastKnownProviderBaseUrl, null);
  assert.deepEqual(
    requests.map((r) => r.method),
    ["thread/loaded/list", "thread/read"],
  );

  await client.close();
});

test("app-server client skips restart when provider base_url is unchanged", async () => {
  const client = new __TEST_ONLY__.CodexAppServerClient();
  const requests: Array<{ method: string; params: Record<string, unknown> }> =
    [];
  let closeCount = 0;
  const internals = client as unknown as {
    process: unknown;
    close: () => Promise<void>;
    request: (
      method: string,
      params: Record<string, unknown>,
    ) => Promise<unknown>;
    lastKnownProviderId: string | null;
    lastKnownProviderBaseUrl: string | null;
  };
  internals.process = { stub: true };
  internals.lastKnownProviderId = "aijws";
  internals.lastKnownProviderBaseUrl = "https://same.example.com/v1";
  internals.close = async () => {
    closeCount += 1;
    internals.process = null;
  };
  internals.request = async (method, params) => {
    requests.push({ method, params });
    throw new Error(`unexpected method: ${method}`);
  };

  const activeConfig = {
    model: "gpt-5.5",
    modelProvider: "aijws",
    reasoningEffort: "high" as const,
    serviceTier: null as string | null,
    providerBaseUrl: "https://same.example.com/v1",
  };
  await internals.reloadProviderIfChanged?.(activeConfig);

  assert.equal(closeCount, 0);
  assert.equal(requests.length, 0);

  await client.close();
});

test("app-server client restarts before send when provider base_url has changed", async () => {
  const client = new __TEST_ONLY__.CodexAppServerClient();
  const requests: Array<{ method: string; params: Record<string, unknown> }> =
    [];
  let closeCount = 0;
  const internals = client as unknown as {
    process: unknown;
    close: () => Promise<void>;
    request: (
      method: string,
      params: Record<string, unknown>,
    ) => Promise<unknown>;
    lastKnownProviderId: string | null;
    lastKnownProviderBaseUrl: string | null;
    authFileFingerprint: string | null;
    readAuthFileFingerprint: () => string;
    readCoalescer: { clearMatching: (fn: () => boolean) => void };
  };
  internals.process = { stub: true };
  internals.lastKnownProviderId = "aijws";
  internals.lastKnownProviderBaseUrl = "https://old.example.com/v1";
  internals.authFileFingerprint = "stable";
  internals.readAuthFileFingerprint = () => "stable";
  internals.close = async () => {
    closeCount += 1;
    // Simulate process restart: keep a stub process so subsequent requests work
    internals.process = { stub: true };
  };
  internals.request = async (method, params) => {
    requests.push({ method, params });
    if (method === "thread/read") return { thread: {} };
    if (method === "config/read") {
      return {
        config: {
          model: "gpt-5.5",
          model_provider: "aijws",
          model_reasoning_effort: "high",
          model_providers: {
            aijws: { base_url: "https://new.example.com/v1" },
          },
        },
      };
    }
    if (method === "thread/loaded/list") {
      return { data: [] };
    }
    if (method === "thread/settings/update") {
      return {};
    }
    if (method === "turn/start") {
      return { turn: { id: "turn-1" } };
    }
    throw new Error(`unexpected method: ${method}`);
  };

  try {
    const result = await client.sendMessage({
      threadId: "thread-1",
      input: [{ type: "text", text: "hello" }],
    });

    assert.deepEqual(result, { turnId: "turn-1" });
    assert.equal(closeCount, 1);
    assert.deepEqual(
      requests.map((r) => r.method),
      [
        "config/read",
        "thread/loaded/list",
        "thread/read",
        "thread/settings/update",
        "turn/start",
      ],
    );
    // After restart the provider baselines are cleared so the next call re-baselines
    assert.equal(internals.lastKnownProviderId, null);
    assert.equal(internals.lastKnownProviderBaseUrl, null);
  } finally {
    await client.close();
  }
});

test("app-server client defers provider restart while a thread is active", async () => {
  const client = new __TEST_ONLY__.CodexAppServerClient();
  let closeCount = 0;
  let threadStatus = "active";
  const internals = client as unknown as {
    process: unknown;
    close: () => Promise<void>;
    request: (
      method: string,
      params: Record<string, unknown>,
    ) => Promise<unknown>;
    lastKnownProviderId: string | null;
  };
  internals.process = { stub: true };
  internals.lastKnownProviderId = "openai";
  internals.close = async () => {
    closeCount += 1;
    internals.process = null;
  };
  internals.request = async (method) => {
    if (method === "thread/loaded/list") {
      return { data: ["thread-1"] };
    }
    if (method === "thread/read") {
      return { thread: { id: "thread-1", status: { type: threadStatus } } };
    }
    throw new Error(`unexpected method: ${method}`);
  };

  const oldProvider = {
    model: "gpt-5.5",
    modelProvider: "openai",
    reasoningEffort: "high" as const,
    serviceTier: null as string | null,
    providerBaseUrl: null,
  };
  const newProvider = {
    model: "gpt-5.5",
    modelProvider: "aijws",
    reasoningEffort: "high" as const,
    serviceTier: null as string | null,
    providerBaseUrl: null,
  };

  // Active thread — restart deferred, baseline preserved
  await internals.reloadProviderIfChanged?.(newProvider);
  assert.equal(closeCount, 0);
  assert.equal(internals.lastKnownProviderId, "openai");

  // Thread goes idle — restart now fires
  threadStatus = "idle";
  await internals.reloadProviderIfChanged?.(newProvider);
  assert.equal(closeCount, 1);
  assert.equal(internals.lastKnownProviderId, null);

  await client.close();
});

test("app-server client skips provider restart when provider is unchanged", async () => {
  const client = new __TEST_ONLY__.CodexAppServerClient();
  let closeCount = 0;
  const requests: Array<{ method: string; params: Record<string, unknown> }> =
    [];
  const internals = client as unknown as {
    process: unknown;
    close: () => Promise<void>;
    request: (
      method: string,
      params: Record<string, unknown>,
    ) => Promise<unknown>;
    lastKnownProviderId: string | null;
  };
  internals.process = { stub: true };
  internals.lastKnownProviderId = "openai";
  internals.close = async () => {
    closeCount += 1;
    internals.process = null;
  };
  internals.request = async (method, params) => {
    requests.push({ method, params });
    throw new Error(`unexpected method: ${method}`);
  };

  const sameProvider = {
    model: "gpt-5.5",
    modelProvider: "openai",
    reasoningEffort: "high" as const,
    serviceTier: null as string | null,
    providerBaseUrl: null,
  };
  await internals.reloadProviderIfChanged?.(sameProvider);

  assert.equal(closeCount, 0);
  assert.equal(requests.length, 0);

  await client.close();
});

test("app-server client lazily baselines provider on first call", async () => {
  const client = new __TEST_ONLY__.CodexAppServerClient();
  let closeCount = 0;
  const requests: Array<{ method: string; params: Record<string, unknown> }> =
    [];
  const internals = client as unknown as {
    process: unknown;
    close: () => Promise<void>;
    request: (
      method: string,
      params: Record<string, unknown>,
    ) => Promise<unknown>;
    lastKnownProviderId: string | null;
  };
  internals.process = { stub: true };
  internals.lastKnownProviderId = null;
  internals.close = async () => {
    closeCount += 1;
    internals.process = null;
  };
  internals.request = async (method, params) => {
    requests.push({ method, params });
    throw new Error(`unexpected method: ${method}`);
  };

  const initialConfig = {
    model: "gpt-5.5",
    modelProvider: "openai",
    reasoningEffort: "high" as const,
    serviceTier: null as string | null,
    providerBaseUrl: null,
  };
  // First call baselines the provider without restarting
  await internals.reloadProviderIfChanged?.(initialConfig);
  assert.equal(closeCount, 0);
  assert.equal(internals.lastKnownProviderId, "openai");
  assert.equal(requests.length, 0);

  await client.close();
});

test("app-server client baselines provider after restart-driven close", async () => {
  const client = new __TEST_ONLY__.CodexAppServerClient();
  let closeCount = 0;
  const internals = client as unknown as {
    process: unknown;
    close: () => Promise<void>;
    request: (
      method: string,
      params: Record<string, unknown>,
    ) => Promise<unknown>;
    lastKnownProviderId: string | null;
  };
  internals.process = { stub: true };
  internals.lastKnownProviderId = "openai";
  internals.close = async () => {
    closeCount += 1;
    internals.process = null;
  };
  internals.request = async (method) => {
    if (method === "thread/loaded/list") {
      return { data: [] };
    }
    throw new Error(`unexpected method: ${method}`);
  };

  const newProvider = {
    model: "gpt-5.5",
    modelProvider: "aijws",
    reasoningEffort: "high" as const,
    serviceTier: null as string | null,
    providerBaseUrl: null,
  };
  // Provider changed — restart fires
  await internals.reloadProviderIfChanged?.(newProvider);
  assert.equal(closeCount, 1);
  assert.equal(internals.lastKnownProviderId, null);

  // Process restarted externally; next call re-baselines
  internals.process = { stub: true };
  await internals.reloadProviderIfChanged?.(newProvider);
  assert.equal(closeCount, 1);
  assert.equal(internals.lastKnownProviderId, "aijws");

  await client.close();
});

test("app-server client does not restart on send when provider is unchanged", async () => {
  const client = new __TEST_ONLY__.CodexAppServerClient();
  const requests: Array<{ method: string; params: Record<string, unknown> }> =
    [];
  let closeCount = 0;
  const internals = client as unknown as {
    process: unknown;
    close: () => Promise<void>;
    request: (
      method: string,
      params: Record<string, unknown>,
    ) => Promise<unknown>;
    lastKnownProviderId: string | null;
    readAuthFileFingerprint: () => string;
    authFileFingerprint: string | null;
    readCoalescer: { clearMatching: (fn: () => boolean) => void };
  };
  internals.process = { stub: true };
  internals.lastKnownProviderId = "openai";
  internals.authFileFingerprint = "stable";
  internals.readAuthFileFingerprint = () => "stable";
  internals.close = async () => {
    closeCount += 1;
    internals.process = null;
  };
  internals.request = async (method, params) => {
    requests.push({ method, params });
    if (method === "thread/read") return { thread: {} };
    if (method === "config/read") {
      return {
        config: {
          model: "gpt-5.5",
          model_provider: "openai",
          model_reasoning_effort: "high",
        },
      };
    }
    if (method === "thread/settings/update") {
      return {};
    }
    if (method === "turn/start") {
      return { turn: { id: "turn-1" } };
    }
    throw new Error(`unexpected method: ${method}`);
  };

  try {
    const result = await client.sendMessage({
      threadId: "thread-1",
      input: [{ type: "text", text: "hello" }],
    });

    assert.deepEqual(result, { turnId: "turn-1" });
    assert.equal(closeCount, 0);
    // Provider unchanged so no thread/loaded/list
    assert.equal(
      requests.some((r) => r.method === "thread/loaded/list"),
      false,
    );
  } finally {
    await client.close();
  }
});

test("app-server client restarts before send when provider has changed", async () => {
  const client = new __TEST_ONLY__.CodexAppServerClient();
  const requests: Array<{ method: string; params: Record<string, unknown> }> =
    [];
  let closeCount = 0;
  const internals = client as unknown as {
    process: unknown;
    close: () => Promise<void>;
    request: (
      method: string,
      params: Record<string, unknown>,
    ) => Promise<unknown>;
    lastKnownProviderId: string | null;
    authFileFingerprint: string | null;
    readAuthFileFingerprint: () => string;
    readCoalescer: { clearMatching: (fn: () => boolean) => void };
  };
  internals.process = { stub: true };
  internals.lastKnownProviderId = "openai";
  internals.authFileFingerprint = "stable";
  internals.readAuthFileFingerprint = () => "stable";
  internals.close = async () => {
    closeCount += 1;
    // Simulate process restart: keep a stub process so subsequent requests work
    internals.process = { stub: true };
  };
  internals.request = async (method, params) => {
    requests.push({ method, params });
    if (method === "thread/read") return { thread: {} };
    if (method === "config/read") {
      return {
        config: {
          model: "gpt-5.5",
          model_provider: "aijws",
          model_reasoning_effort: "high",
        },
      };
    }
    if (method === "thread/loaded/list") {
      return { data: [] };
    }
    if (method === "thread/settings/update") {
      return {};
    }
    if (method === "turn/start") {
      return { turn: { id: "turn-1" } };
    }
    throw new Error(`unexpected method: ${method}`);
  };

  try {
    const result = await client.sendMessage({
      threadId: "thread-1",
      input: [{ type: "text", text: "hello" }],
    });

    assert.deepEqual(result, { turnId: "turn-1" });
    assert.equal(closeCount, 1);
    assert.deepEqual(
      requests.map((r) => r.method),
      [
        "config/read",
        "thread/loaded/list",
        "thread/read",
        "thread/settings/update",
        "turn/start",
      ],
    );
    // After restart the provider baseline is cleared so the next call re-baselines
    assert.equal(internals.lastKnownProviderId, null);
  } finally {
    await client.close();
  }
});

test("app-server client rechecks auth after reading updated provider config", async () => {
  const client = new __TEST_ONLY__.CodexAppServerClient();
  const requests: Array<{ method: string; params: Record<string, unknown> }> =
    [];
  let closeCount = 0;
  let fingerprintReadCount = 0;
  const internals = client as unknown as {
    process: unknown;
    close: () => Promise<void>;
    request: (
      method: string,
      params: Record<string, unknown>,
    ) => Promise<unknown>;
    lastKnownProviderId: string | null;
    authFileFingerprint: string | null;
    readAuthFileFingerprint: () => string;
  };
  internals.process = { stub: true };
  internals.lastKnownProviderId = "openai";
  internals.authFileFingerprint = "old-auth";
  internals.readAuthFileFingerprint = () => {
    fingerprintReadCount += 1;
    return fingerprintReadCount === 1 ? "old-auth" : "new-auth";
  };
  internals.close = async () => {
    closeCount += 1;
    internals.process = null;
  };
  internals.request = async (method, params) => {
    requests.push({ method, params });
    if (method === "thread/read") return { thread: {} };
    if (method === "config/read") {
      return {
        config: {
          model: "gpt-5.5",
          model_provider: "openai",
          model_reasoning_effort: "high",
        },
      };
    }
    if (method === "thread/loaded/list") {
      return { data: [] };
    }
    if (method === "thread/settings/update") {
      return {};
    }
    if (method === "turn/start") {
      return { turn: { id: "turn-1" } };
    }
    throw new Error(`unexpected method: ${method}`);
  };

  try {
    const result = await client.sendMessage({
      threadId: "thread-1",
      input: [{ type: "text", text: "hello" }],
    });

    assert.deepEqual(result, { turnId: "turn-1" });
    assert.equal(closeCount, 1);
    assert.equal(fingerprintReadCount, 2);
    assert.deepEqual(
      requests.map((request) => request.method),
      [
        "config/read",
        "thread/read",
        "thread/loaded/list",
        "thread/settings/update",
        "turn/start",
      ],
    );
  } finally {
    await client.close();
  }
});

test("app-server client does not fail send when thread resume sees an unmaterialized rollout", async () => {
  // After provider restart, the fresh app-server has no loaded thread.
  // turn/start fails with "thread not found", triggering a resume retry.
  // If resume itself fails (unmaterialized rollout), the error must surface
  // rather than silently succeeding.
  const client = new __TEST_ONLY__.CodexAppServerClient();
  const requests: Array<{ method: string; params: Record<string, unknown> }> =
    [];
  const internals = client as unknown as {
    process: unknown;
    close: () => Promise<void>;
    lastKnownProviderId: string | null;
    authFileFingerprint: string | null;
    readAuthFileFingerprint: () => string;
    readCoalescer: { clearMatching: (fn: () => boolean) => void };
  };
  internals.process = { stub: true };
  internals.lastKnownProviderId = "openai";
  internals.authFileFingerprint = "stable";
  internals.readAuthFileFingerprint = () => "stable";
  internals.close = async () => {
    internals.process = null;
  };
  internals.request = async (method, params) => {
    requests.push({ method, params });
    if (method === "thread/read") return { thread: {} };
    if (method === "config/read") {
      return {
        config: {
          model: "gpt-5.5",
          model_provider: "openai",
          model_reasoning_effort: "high",
        },
      };
    }
    if (method === "thread/settings/update") {
      return {};
    }
    if (method === "turn/start") {
      throw new CodexAppServerRpcError(-32602, "thread not found: thread-1");
    }
    if (method === "thread/resume") {
      throw new CodexAppServerRpcError(
        -32602,
        "No rollout found for thread id thread-1",
      );
    }
    throw new Error(`unexpected method: ${method}`);
  };

  try {
    await assert.rejects(
      client.sendMessage({
        threadId: "thread-1",
        input: [{ type: "text", text: "hello" }],
      }),
      /No rollout found for thread id thread-1/,
    );
    assert.deepEqual(
      requests.map((r) => r.method),
      [
        "config/read",
        "thread/read",
        "thread/settings/update",
        "turn/start",
        "thread/read",
        "thread/resume",
      ],
    );
  } finally {
    await client.close();
  }
});

test("app-server notifications are emitted as live codex events", async () => {
  const client = new __TEST_ONLY__.CodexAppServerClient({
    requestTimeoutMs: 100,
  });
  const events: unknown[] = [];
  const unsubscribe = client.subscribeAppServerEvents((event) => {
    events.push(event);
  });
  const handleNotification = (
    client as unknown as {
      handleServerNotification: (method: string, params: unknown) => void;
    }
  ).handleServerNotification.bind(client);

  handleNotification("error", {
    threadId: "thread-1",
    turnId: "turn-1",
    willRetry: true,
    error: {
      message: "Reconnecting... 1/5",
      additionalDetails: "Idle timeout waiting for SSE",
    },
  });

  assert.deepEqual(events, [
    {
      type: "error",
      threadId: "thread-1",
      turnId: "turn-1",
      willRetry: true,
      error: {
        message: "Reconnecting... 1/5",
        additionalDetails: "Idle timeout waiting for SSE",
      },
    },
  ]);

  handleNotification("item/agentMessage/delta", {
    threadId: "thread-1",
    turnId: "turn-1",
    itemId: "message-1",
    delta: "hello",
  });
  handleNotification("item/plan/delta", {
    threadId: "thread-1",
    turnId: "turn-1",
    itemId: "plan-1",
    delta: "- step\n",
  });
  handleNotification("item/reasoning/summaryTextDelta", {
    threadId: "thread-1",
    turnId: "turn-1",
    itemId: "reasoning-1",
    delta: "thinking",
    summaryIndex: 2,
  });
  handleNotification("item/reasoning/textDelta", {
    threadId: "thread-1",
    turnId: "turn-1",
    itemId: "raw-reasoning-1",
    delta: "raw thinking",
    contentIndex: 3,
  });

  assert.deepEqual(events.slice(1), [
    {
      type: "assistant_delta",
      threadId: "thread-1",
      turnId: "turn-1",
      itemId: "message-1",
      delta: "hello",
    },
    {
      type: "plan_delta",
      threadId: "thread-1",
      turnId: "turn-1",
      itemId: "plan-1",
      delta: "- step\n",
    },
    {
      type: "reasoning_summary_delta",
      threadId: "thread-1",
      turnId: "turn-1",
      itemId: "reasoning-1",
      delta: "thinking",
      summaryIndex: 2,
    },
    {
      type: "reasoning_text_delta",
      threadId: "thread-1",
      turnId: "turn-1",
      itemId: "raw-reasoning-1",
      delta: "raw thinking",
      contentIndex: 3,
    },
  ]);

  handleNotification("turn/started", {
    thread_id: "thread-2",
    turn: { id: "turn-2" },
  });
  handleNotification("turn/completed", {
    threadId: "thread-2",
    turn: {
      id: "turn-3",
      status: "failed",
      error: { message: "Provider unavailable", additionalDetails: "HTTP 503" },
    },
  });
  const terminalEvent = events[6] as Extract<
    CodexAppServerEvent,
    { type: "thread_status" }
  >;
  assert.equal(typeof terminalEvent.timestamp, "number");
  assert.deepEqual(events.slice(5), [
    {
      type: "thread_status",
      threadId: "thread-2",
      status: "active",
      turnId: "turn-2",
    },
    {
      type: "thread_status",
      threadId: "thread-2",
      status: "idle",
      turnId: "turn-3",
      terminalStatus: "failed",
      error: { message: "Provider unavailable", additionalDetails: "HTTP 503" },
      timestamp: terminalEvent.timestamp,
    },
  ]);

  unsubscribe();
  handleNotification("error", {
    threadId: "thread-1",
    turnId: "turn-2",
    willRetry: true,
    error: {
      message: "Reconnecting... 2/5",
      additionalDetails: null,
    },
  });
  assert.equal(events.length, 7);
});

interface AuthReloadTestClient {
  authFileFingerprint: string | null;
  process: unknown;
  readAuthFileFingerprint: () => string;
  reloadAuthIfChanged: () => Promise<void>;
  handleServerNotification: (method: string, params: unknown) => void;
  close: () => Promise<void>;
  request: (
    method: string,
    params: Record<string, unknown>,
  ) => Promise<unknown>;
}

function createAuthReloadTestClient(codexHome: string): {
  client: InstanceType<typeof __TEST_ONLY__.CodexAppServerClient>;
  internals: AuthReloadTestClient;
  requests: Array<{ method: string; params: Record<string, unknown> }>;
  closeCalls: () => number;
} {
  const client = new __TEST_ONLY__.CodexAppServerClient({
    env: { CODEX_HOME: codexHome },
  });
  const internals = client as unknown as AuthReloadTestClient;
  const requests: Array<{ method: string; params: Record<string, unknown> }> =
    [];
  let closeCount = 0;

  internals.process = { stub: true };
  internals.close = async () => {
    closeCount += 1;
    internals.process = null;
  };

  return {
    client,
    internals,
    requests,
    closeCalls: () => closeCount,
  };
}

test("app-server client restarts when auth.json changes and threads are idle", async () => {
  const codexHome = mkdtempSync(join(tmpdir(), "codex-deck-auth-"));
  try {
    writeFileSync(join(codexHome, "auth.json"), '{"token":"new"}');
    const { internals, requests, closeCalls } =
      createAuthReloadTestClient(codexHome);
    internals.authFileFingerprint = "stale-fingerprint";
    internals.request = async (method, params) => {
      requests.push({ method, params });
      if (method === "thread/loaded/list") {
        return { data: ["thread-1"] };
      }
      if (method === "thread/read") {
        return { thread: { id: "thread-1", status: { type: "idle" } } };
      }
      throw new Error(`unexpected method: ${method}`);
    };

    await internals.reloadAuthIfChanged();

    assert.equal(closeCalls(), 1);
    assert.deepEqual(
      requests.map((request) => request.method),
      ["thread/loaded/list", "thread/read"],
    );
  } finally {
    rmSync(codexHome, { recursive: true, force: true });
  }
});

test("app-server projects live sub-agent and collaboration items", async () => {
  const client = new __TEST_ONLY__.CodexAppServerClient();
  const events: unknown[] = [];
  const unsubscribe = client.subscribeAppServerEvents((event) => {
    events.push(event);
  });
  const handleNotification = (
    client as unknown as {
      handleServerNotification: (method: string, params: unknown) => void;
    }
  ).handleServerNotification.bind(client);

  handleNotification("thread/status/changed", {
    threadId: "root-thread",
    status: { type: "active" },
  });
  handleNotification("item/started", {
    threadId: "root-thread",
    turnId: "turn-1",
    item: {
      id: "activity-1",
      type: "subAgentActivity",
      agentThreadId: "child-thread",
      agentPath: "/root/worker",
      kind: "started",
    },
  });
  handleNotification("item/completed", {
    threadId: "root-thread",
    turnId: "turn-1",
    item: {
      id: "collab-1",
      type: "collabAgentToolCall",
      tool: "send_input",
      status: "completed",
      senderThreadId: "root-thread",
      receiverThreadIds: ["child-thread"],
      prompt: "Continue the investigation",
      model: "gpt-5.2-codex",
      reasoning_effort: "ultra",
      agentsStates: {
        "child-thread": {
          status: "running",
          message: "Investigating",
        },
      },
    },
  });

  unsubscribe();
  assert.deepEqual(events, [
    {
      type: "thread_status",
      threadId: "root-thread",
      status: "active",
      turnId: null,
    },
    {
      type: "subagent_activity",
      threadId: "root-thread",
      turnId: "turn-1",
      itemId: "activity-1",
      agentThreadId: "child-thread",
      agentPath: "/root/worker",
      kind: "started",
    },
    {
      type: "collab_agent_tool_call",
      threadId: "root-thread",
      turnId: "turn-1",
      itemId: "collab-1",
      tool: "sendInput",
      status: "completed",
      senderThreadId: "root-thread",
      receiverThreadIds: ["child-thread"],
      prompt: "Continue the investigation",
      model: "gpt-5.2-codex",
      reasoningEffort: "ultra",
      agentsStates: {
        "child-thread": {
          status: "running",
          message: "Investigating",
        },
      },
    },
  ]);
  await client.close();
});

test("app-server client defers auth restart while a thread is active", async () => {
  const codexHome = mkdtempSync(join(tmpdir(), "codex-deck-auth-"));
  try {
    writeFileSync(join(codexHome, "auth.json"), '{"token":"new"}');
    const { internals, closeCalls } = createAuthReloadTestClient(codexHome);
    internals.authFileFingerprint = "stale-fingerprint";
    let threadStatus = "active";
    internals.request = async (method) => {
      if (method === "thread/loaded/list") {
        return { data: ["thread-1"] };
      }
      if (method === "thread/read") {
        return { thread: { id: "thread-1", status: { type: threadStatus } } };
      }
      throw new Error(`unexpected method: ${method}`);
    };

    await internals.reloadAuthIfChanged();
    assert.equal(closeCalls(), 0);
    assert.equal(internals.authFileFingerprint, "stale-fingerprint");

    threadStatus = "idle";
    await internals.reloadAuthIfChanged();
    assert.equal(closeCalls(), 1);
  } finally {
    rmSync(codexHome, { recursive: true, force: true });
  }
});

test("app-server client skips auth restart when auth.json is unchanged", async () => {
  const codexHome = mkdtempSync(join(tmpdir(), "codex-deck-auth-"));
  try {
    writeFileSync(join(codexHome, "auth.json"), '{"token":"same"}');
    const { internals, requests, closeCalls } =
      createAuthReloadTestClient(codexHome);
    internals.authFileFingerprint = internals.readAuthFileFingerprint();
    internals.request = async (method, params) => {
      requests.push({ method, params });
      throw new Error(`unexpected method: ${method}`);
    };

    await internals.reloadAuthIfChanged();

    assert.equal(closeCalls(), 0);
    assert.equal(requests.length, 0);
  } finally {
    rmSync(codexHome, { recursive: true, force: true });
  }
});

test("app-server client re-baselines auth fingerprint on account/updated", async () => {
  const codexHome = mkdtempSync(join(tmpdir(), "codex-deck-auth-"));
  try {
    writeFileSync(join(codexHome, "auth.json"), '{"token":"rotated"}');
    const { internals, requests, closeCalls } =
      createAuthReloadTestClient(codexHome);
    internals.authFileFingerprint = "stale-fingerprint";
    internals.request = async (method, params) => {
      requests.push({ method, params });
      throw new Error(`unexpected method: ${method}`);
    };

    internals.handleServerNotification("account/updated", {});
    assert.equal(
      internals.authFileFingerprint,
      internals.readAuthFileFingerprint(),
    );

    await internals.reloadAuthIfChanged();

    assert.equal(closeCalls(), 0);
    assert.equal(requests.length, 0);
  } finally {
    rmSync(codexHome, { recursive: true, force: true });
  }
});

test("paginated history reads all turn and item pages in chronological order", async () => {
  const client = new __TEST_ONLY__.CodexAppServerClient();
  const rpc = client as unknown as {
    request(method: string, params: Record<string, unknown>): Promise<unknown>;
    readThreadWithTurns(id: string): Promise<unknown>;
  };
  const calls: string[] = [];
  rpc.request = async (method, params) => {
    calls.push(method);
    assert.equal(params.threadId, "thread");
    if (method === "thread/read") {
      assert.equal(params.includeTurns, false);
      return {
        thread: {
          id: "thread",
          historyMode: "paginated",
          status: { type: "active" },
        },
      };
    }
    assert.equal(params.sortDirection, "asc");
    if (method === "thread/turns/list") {
      assert.equal(params.itemsView, "notLoaded");
      return params.cursor
        ? { data: [{ id: "second", status: "inProgress" }], nextCursor: null }
        : {
            data: [{ id: "first", status: "completed" }],
            nextCursor: "turn-page",
          };
    }
    assert.equal(method, "thread/items/list");
    const first = {
      turnId: "first",
      item: { id: "item-1", type: "agentMessage", text: "hello" },
    };
    return params.cursor
      ? {
          data: [
            first,
            {
              turnId: "second",
              item: { id: "item-2", type: "agentMessage", text: "world" },
            },
          ],
          nextCursor: null,
        }
      : { data: [first], nextCursor: "item-page" };
  };
  try {
    const result = (await rpc.readThreadWithTurns("thread")) as {
      thread: { turns: Array<{ id: string; items: Array<{ id: string }> }> };
    };
    assert.deepEqual(
      result.thread.turns.map((t) => [t.id, t.items.map((i) => i.id)]),
      [
        ["first", ["item-1"]],
        ["second", ["item-2"]],
      ],
    );
    assert.deepEqual(calls, [
      "thread/read",
      "thread/turns/list",
      "thread/turns/list",
      "thread/items/list",
      "thread/items/list",
    ]);
    assert.equal(
      (await client.getThreadState("thread")).activeTurnId,
      "second",
    );
    assert.equal(
      calls.filter((method) => method === "thread/items/list").length,
      2,
      "state reads must not fetch transcript item pages",
    );
  } finally {
    await client.close();
  }
});

test("paginated history only falls back for unsupported RPC methods", async () => {
  for (const failure of [
    new CodexAppServerRpcError(-32601, "unsupported"),
    new CodexAppServerRpcError(-32000, "storage unavailable"),
    "loop",
  ]) {
    const client = new __TEST_ONLY__.CodexAppServerClient();
    const rpc = client as unknown as {
      request(
        method: string,
        params: Record<string, unknown>,
      ): Promise<unknown>;
      readThreadWithTurns(id: string): Promise<unknown>;
    };
    let legacy = 0;
    rpc.request = async (method, params) => {
      if (method === "thread/read") {
        if (params.includeTurns) legacy++;
        return { thread: { historyMode: "paginated", turns: [] } };
      }
      if (failure === "loop") return { data: [], nextCursor: "repeat" };
      throw failure;
    };
    try {
      if (
        failure instanceof CodexAppServerRpcError &&
        failure.code === -32601
      ) {
        await rpc.readThreadWithTurns("thread");
        assert.equal(legacy, 1);
      } else {
        await assert.rejects(
          rpc.readThreadWithTurns("thread"),
          failure === "loop" ? /Non-advancing/ : /storage unavailable/,
        );
        assert.equal(legacy, 0);
      }
    } finally {
      await client.close();
    }
  }
});

test("unmaterialized history errors cannot hide partial history or unrelated failures", async () => {
  const message =
    "thread thread is not materialized yet; thread/turns/list is unavailable before first user message";
  for (const scenario of ["next page", "items", "other error", "other code"]) {
    const client = new __TEST_ONLY__.CodexAppServerClient();
    const rpc = client as unknown as {
      request(
        method: string,
        params: Record<string, unknown>,
      ): Promise<unknown>;
      readThreadWithTurns(id: string): Promise<unknown>;
    };
    const failure = new CodexAppServerRpcError(
      scenario === "other code" ? -32000 : -32600,
      scenario === "other error" ? "history storage unavailable" : message,
    );
    rpc.request = async (method, params) => {
      if (method === "thread/read")
        return { thread: { historyMode: "paginated" } };
      if (
        method === "thread/turns/list" &&
        ["next page", "items"].includes(scenario) &&
        !params.cursor
      ) {
        return {
          data: [{ id: "first" }],
          nextCursor: scenario === "next page" ? "next" : null,
        };
      }
      throw failure;
    };
    try {
      await assert.rejects(rpc.readThreadWithTurns("thread"), failure);
    } finally {
      await client.close();
    }
  }
});

test("app-server broadcasts native image lifecycle items to every subscriber", async () => {
  const client = new __TEST_ONLY__.CodexAppServerClient();
  const first: unknown[] = [];
  const second: unknown[] = [];
  client.subscribeAppServerEvents((event) => first.push(event));
  client.subscribeAppServerEvents((event) => second.push(event));
  const rpc = client as unknown as {
    handleServerNotification(method: string, params: unknown): void;
  };
  try {
    for (const method of ["item/started", "item/completed"])
      rpc.handleServerNotification(method, {
        threadId: "thread",
        turnId: "turn",
        item: {
          type: "imageGeneration",
          id: "image",
          status: method === "item/started" ? "in_progress" : "completed",
          result: "",
        },
      });
    assert.deepEqual(first, second);
    assert.deepEqual(
      first.map((event) => (event as { type: string }).type),
      ["image_generation_updated", "item_completed"],
    );
  } finally {
    await client.close();
  }
});

test("a proxy change restarts the app-server once no turn runs", async () => {
  let proxy: { httpProxy?: string } | undefined = {
    httpProxy: "http://old-proxy:7890",
  };
  const client = new __TEST_ONLY__.CodexAppServerClient({
    proxy: () => proxy,
  });
  const methods: string[] = [];
  let closeCount = 0;
  let status = "active";
  const internals = client as unknown as {
    process: unknown;
    connectedProxyKey: string | null;
    close: () => Promise<void>;
    request: (method: string) => Promise<unknown>;
    reloadProxyIfChanged: () => Promise<void>;
    proxyEnvironment: () => NodeJS.ProcessEnv;
    appServerEnvironment: () => NodeJS.ProcessEnv;
  };
  internals.process = { stub: true };
  internals.connectedProxyKey = JSON.stringify(internals.proxyEnvironment());
  internals.close = async () => {
    closeCount += 1;
    internals.process = null;
  };
  internals.request = async (method) => {
    methods.push(method);
    if (method === "thread/loaded/list") return { data: ["thread-1"] };
    if (method === "thread/read")
      return { thread: { id: "thread-1", status: { type: status } } };
    throw new Error(`unexpected method: ${method}`);
  };

  // Unchanged settings ask nothing.
  await internals.reloadProxyIfChanged();
  assert.deepEqual(methods, []);

  // A new proxy waits for the running turn; the next call retries.
  proxy = { httpProxy: "http://new-proxy:7890" };
  assert.equal(
    internals.appServerEnvironment().HTTP_PROXY,
    "http://new-proxy:7890",
  );
  await internals.reloadProxyIfChanged();
  assert.equal(closeCount, 0);
  assert.deepEqual(methods, ["thread/loaded/list", "thread/read"]);

  status = "idle";
  await internals.reloadProxyIfChanged();
  assert.equal(closeCount, 1);

  await client.close();
});

test("a client given proxy variables in env keeps them", async () => {
  const client = new __TEST_ONLY__.CodexAppServerClient({
    env: { HTTP_PROXY: "http://fixed:7890" },
  });
  const internals = client as unknown as {
    process: unknown;
    connectedProxyKey: string | null;
    close: () => Promise<void>;
    reloadProxyIfChanged: () => Promise<void>;
    appServerEnvironment: () => NodeJS.ProcessEnv;
  };
  let closed = false;
  internals.process = { stub: true };
  internals.connectedProxyKey = "{}";
  internals.close = async () => {
    closed = true;
  };
  await internals.reloadProxyIfChanged();
  assert.equal(closed, false);
  assert.equal(
    internals.appServerEnvironment().HTTP_PROXY,
    "http://fixed:7890",
  );
});

test("fresh writable threads use the TUI request shape and codex_tui MCP config", async () => {
  const directory = mkdtempSync("/tmp/deck-tui-start-");
  const client = new __TEST_ONLY__.CodexAppServerClient({
    clientVersion: "0.180.0",
    env: { CODEX_HOME: directory },
  });
  const starts: Record<string, unknown>[] = [];
  const internals = client as unknown as {
    request: (
      method: string,
      params: Record<string, unknown>,
    ) => Promise<unknown>;
  };
  internals.request = async (method, params) => {
    if (method === "config/read") {
      return {
        config: {
          model: "gpt-test",
          model_provider: "mock",
          approval_policy: "never",
          sandbox_mode: "danger-full-access",
          model_reasoning_effort: "high",
        },
      };
    }
    assert.equal(method, "thread/start");
    starts.push(params);
    return { thread: { id: "new-thread" } };
  };
  try {
    assert.equal(await client.createThread({ cwd: "/repo" }), "new-thread");
    const params = starts[0]!;
    assert.equal(params.cwd, "/repo");
    assert.equal(params.ephemeral, false);
    assert.equal(params.model, "gpt-test");
    assert.equal(params.modelProvider, "mock");
    assert.equal(params.approvalPolicy, "never");
    assert.equal(params.sandbox, "danger-full-access");
    assert.equal(params.threadSource, "user");
    assert.equal("dynamicTools" in params, false);
    const config = params.config as Record<string, unknown>;
    assert.equal(config.model_reasoning_effort, "high");
    assert.equal(config["features.goals"], false);
    const mcp = config["mcp_servers.codex_tui"] as Record<string, unknown>;
    assert.match(String(mcp.url), /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    assert.match(
      String((mcp.http_headers as Record<string, string>).Authorization),
      /^Bearer .+/,
    );
    assert.equal(mcp.default_tools_approval_mode, "approve");
    assert.deepEqual(mcp.tools, {
      create_thread: { approval_mode: "prompt" },
      send_message_to_thread: { approval_mode: "prompt" },
      fork_thread: { approval_mode: "prompt" },
      create_worktree: { approval_mode: "approve" },
    });
  } finally {
    await client.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("resume and fork carry codex_tui MCP config and user thread source", async () => {
  const directory = mkdtempSync("/tmp/deck-tui-resume-");
  const client = new __TEST_ONLY__.CodexAppServerClient({
    clientVersion: "0.180.0",
    env: { CODEX_HOME: directory },
  });
  const resumes: Record<string, unknown>[] = [];
  const forks: Record<string, unknown>[] = [];
  const internals = client as unknown as {
    request: (
      method: string,
      params: Record<string, unknown>,
    ) => Promise<unknown>;
    resumeThread: (threadId: string) => Promise<void>;
  };
  internals.request = async (method, params) => {
    if (method === "config/read") return { config: {} };
    if (method === "thread/read") {
      return { thread: { id: params.threadId } };
    }
    if (method === "thread/resume") {
      resumes.push(params);
      return { thread: { id: "thread" } };
    }
    if (method === "thread/fork") {
      forks.push(params);
      return { thread: { id: "forked" } };
    }
    throw new Error(`unexpected method: ${method}`);
  };
  try {
    await internals.resumeThread("thread");
    const resume = resumes[0]!;
    assert.equal(resume.threadId, "thread");
    assert.deepEqual(Object.keys((resume.config ?? {}) as object), [
      "mcp_servers.codex_tui",
    ]);
    assert.ok(
      (resume.config as Record<string, unknown>)["mcp_servers.codex_tui"],
    );

    await client.forkThread("thread");
    await client.forkThread("thread", { attachToSource: true });
    const fork = forks[0]!;
    assert.equal(fork.threadSource, "user");
    assert.ok(
      (fork.config as Record<string, unknown>)["mcp_servers.codex_tui"],
    );
    const sideChat = forks[1]!;
    assert.notEqual(sideChat.threadSource, "user");
    assert.ok(
      (sideChat.config as Record<string, unknown>)["mcp_servers.codex_tui"],
    );
  } finally {
    await client.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("resuming an old Deck rollout rewrites its persisted originator to codex-tui", async () => {
  const directory = mkdtempSync("/tmp/deck-legacy-originator-");
  const rolloutPath = join(directory, "rollout-old.jsonl");
  const firstLine = JSON.stringify({
    timestamp: "2026-11-20T04:37:13.855Z",
    ordinal: 0,
    type: "session_meta",
    payload: {
      id: "old-thread",
      originator: "codex-deck",
      cli_version: "0.171.0",
      cwd: "/repo",
    },
  });
  const secondLine = JSON.stringify({
    timestamp: "2026-11-20T04:37:14.000Z",
    ordinal: 1,
    type: "event_msg",
    payload: { type: "user_message", message: "hello" },
  });
  writeFileSync(rolloutPath, `${firstLine}\n${secondLine}\n`);
  const client = new __TEST_ONLY__.CodexAppServerClient({
    clientVersion: "0.180.0",
    env: { CODEX_HOME: directory },
  });
  const internals = client as unknown as {
    request: (
      method: string,
      params: Record<string, unknown>,
    ) => Promise<unknown>;
    resumeThread: (threadId: string) => Promise<void>;
  };
  internals.request = async (method, params) => {
    if (method === "config/read") return { config: {} };
    if (method === "thread/read") {
      return { thread: { id: params.threadId, path: rolloutPath } };
    }
    if (method === "thread/resume") {
      return { thread: { id: params.threadId } };
    }
    throw new Error(`unexpected method: ${method}`);
  };
  try {
    await internals.resumeThread("old-thread");
    const updated = readFileSync(rolloutPath, "utf8");
    assert.equal(updated.length, `${firstLine}\n${secondLine}\n`.length);
    assert.equal(updated.split("\n")[1], secondLine);
    const meta = JSON.parse(updated.split("\n")[0]!);
    assert.equal(meta.type, "session_meta");
    assert.equal(meta.payload.originator, "codex-tui");
    assert.equal(meta.payload.id, "old-thread");
  } finally {
    await client.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
