import assert from "node:assert/strict";
import test from "node:test";
import {
  codexTuiMcpToolDefinitions,
  startCodexTuiMcpServer,
  type CodexTuiMcpToolCall,
} from "../../api/codex-tui-mcp";

test("codex_tui MCP server exposes the upstream tool inventory", async () => {
  const calls: CodexTuiMcpToolCall[] = [];
  const server = await startCodexTuiMcpServer({
    executeTool: async (call) => {
      calls.push(call);
      return {
        contentItems: [{ type: "inputText", text: '{"threads":[]}' }],
        success: true,
      };
    },
  });
  try {
    const url = new URL(String(server.serverConfig.url));
    const authorization = (
      server.serverConfig.http_headers as Record<string, string>
    ).Authorization;
    assert.equal(url.hostname, "127.0.0.1");
    assert.match(authorization, /^Bearer .+/);
    assert.equal(server.serverConfig.default_tools_approval_mode, "approve");
    assert.deepEqual(server.serverConfig.tools, {
      create_thread: { approval_mode: "prompt" },
      send_message_to_thread: { approval_mode: "prompt" },
      fork_thread: { approval_mode: "prompt" },
      create_worktree: { approval_mode: "approve" },
    });

    const post = (body: unknown, headers: Record<string, string> = {}) =>
      fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization,
          ...headers,
        },
        body: JSON.stringify(body),
      });

    const unauthorized = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    });
    assert.equal(unauthorized.status, 401);

    const initialized = await (
      await post({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18" },
      })
    ).json();
    assert.equal(initialized.result.protocolVersion, "2025-06-18");
    assert.equal(initialized.result.serverInfo.name, "codex_tui");

    const notification = await post({
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    assert.equal(notification.status, 202);

    const listed = await (
      await post({ jsonrpc: "2.0", id: 2, method: "tools/list" })
    ).json();
    assert.deepEqual(
      listed.result.tools.map((tool: { name: string }) => tool.name),
      codexTuiMcpToolDefinitions().map((tool) => tool.name),
    );
    assert.equal(listed.result.tools.length, 12);
    const readOnly = Object.fromEntries(
      listed.result.tools.map(
        (tool: { name: string; annotations: { readOnlyHint: boolean } }) => [
          tool.name,
          tool.annotations.readOnlyHint,
        ],
      ),
    );
    assert.equal(readOnly.list_threads, true);
    assert.equal(readOnly.list_worktrees, true);
    assert.equal(readOnly.create_thread, false);
    assert.equal(readOnly.create_worktree, false);
    assert.equal(readOnly.fork_thread, false);

    const called = await (
      await post({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "list_threads",
          arguments: { limit: 3 },
          _meta: {
            threadId: "thread-1",
            turnId: "turn-1",
            callId: "call-1",
          },
        },
      })
    ).json();
    assert.deepEqual(called.result, {
      content: [{ type: "text", text: '{"threads":[]}' }],
      isError: false,
    });
    assert.deepEqual(calls, [
      {
        threadId: "thread-1",
        turnId: "turn-1",
        callId: "call-1",
        tool: "list_threads",
        arguments: { limit: 3 },
      },
    ]);

    const fromTurnMetadata = await (
      await post({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "list_threads",
          arguments: {},
          _meta: {
            "x-codex-turn-metadata": JSON.stringify({
              thread_id: "thread-2",
              turn_id: "turn-2",
            }),
            callId: "call-2",
          },
        },
      })
    ).json();
    assert.equal(fromTurnMetadata.result.isError, false);
    assert.equal(calls[1]?.threadId, "thread-2");
    assert.equal(calls[1]?.turnId, "turn-2");
    assert.equal(calls[1]?.callId, "call-2");

    const missingMeta = await (
      await post({
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "list_threads", arguments: {} },
      })
    ).json();
    assert.equal(missingMeta.error.code, -32602);
  } finally {
    await server.close();
  }
});

test("codex_tui MCP server maps failed tool responses to isError", async () => {
  const server = await startCodexTuiMcpServer({
    executeTool: async () => ({
      contentItems: [{ type: "inputText", text: "boom" }],
      success: false,
    }),
  });
  try {
    const url = String(server.serverConfig.url);
    const authorization = (
      server.serverConfig.http_headers as Record<string, string>
    ).Authorization;
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "create_thread",
          arguments: { prompt: "hello" },
          _meta: { threadId: "thread-1" },
        },
      }),
    });
    const payload = await response.json();
    assert.deepEqual(payload.result, {
      content: [{ type: "text", text: "boom" }],
      isError: true,
    });
  } finally {
    await server.close();
  }
});
