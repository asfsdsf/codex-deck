import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { createTestHarness } from "../../api/plugins/testing";
import type {
  CodexWorktreeList,
  ContentBlock,
  ConversationMessage,
} from "../../api/storage";
import { AGENT_CATALOG } from "../../builtin-plugins/agents/catalog";
import {
  AgentsRuntime,
  agentLaunchEnvironment,
  agentProxyEnvironment,
} from "../../builtin-plugins/agents/runtime";
import type { CodexDeckProxyConfig } from "../../api/config";
import { agentsServer } from "../../builtin-plugins/agents/server";
import type {
  AgentChoiceContext,
  AgentExtension,
  AgentSelectOption,
  AgentSessionsRequest,
  AgentHistoryRequest,
} from "../../builtin-plugins/agents/extensions";
import { mergeMessages, mergeView } from "../../builtin-plugins/agents/store";
import {
  agentSlashCommands,
  applyDraftSelection,
  choiceLabel,
  closedChoiceLabel,
  modeLabel,
  sessionControls,
} from "../../builtin-plugins/agents/controls";
import {
  AcpTranscript,
  diffsToPatch,
  toolNameAndInput,
} from "../../builtin-plugins/agents/transcript";
import {
  AGENTS_PLUGIN_ID,
  AGENT_SESSION_CHANGED_EVENT,
  AGENT_SESSIONS_CHANGED_EVENT,
  AGENT_STATUS_CHANGED_EVENT,
  MAX_AGENT_IDLE_MINUTES,
  agentLaunchSpecs,
  parseAgentsSettings,
  parseSessionKey,
  sessionKey,
  type AgentSessionList,
  type AgentSessionsWatch,
  type AgentSessionView,
  type AgentWatchResult,
  type AgentWorktreeStartResult,
  type AgentsServerService,
  type AgentsSettings,
} from "../../builtin-plugins/agents/types";

const MOCK_AGENT = resolve("tests/helpers/mock-acp-agent.mjs");

function blocks(message: ConversationMessage | undefined): ContentBlock[] {
  const content = message?.message?.content;
  return Array.isArray(content) ? content : [];
}

function textOf(message: ConversationMessage | undefined): string {
  return blocks(message)
    .map((block) => block.text ?? "")
    .join("");
}

describe("Agents settings", () => {
  test("a Windows launch and its preview resolve the same folder across environment spellings", () => {
    const root = tmpdir();
    const custom = {
      id: "agent",
      type: "custom",
      command: "demo",
      homeEnv: "Demo_Home",
      env: { demo_HOME: join(root, "environment") },
    };
    for (const path of ["", join(root, "explicit")]) {
      const [spec] = agentLaunchSpecs(
        parseAgentsSettings({ homes: [{ ...custom, path }] }),
      );
      const launch = agentLaunchEnvironment(
        spec!,
        { DEMO_HOME: join(root, "inherited") },
        "win32",
      );
      const expected = path || custom.env.demo_HOME;
      assert.equal(launch.dataHome, expected);
      assert.equal(launch.read("demo_home"), expected);
      assert.equal(launch.env.DEMO_HOME, expected);
      assert.deepEqual(
        Object.keys(launch.env).filter(
          (key) => key.toUpperCase() === "DEMO_HOME",
        ),
        ["DEMO_HOME"],
      );
    }
  });

  test("config reads use the launch home without starting ACP or guessing an ambiguous path", async (t) => {
    const root = mkdtempSync(join(tmpdir(), "deck-config-homes-"));
    const inherited = join(root, "inherited");
    const explicit = join(root, "chosen");
    const variable = "DECK_TEST_AGENT_HOME";
    const before = process.env[variable];
    process.env[variable] = inherited;
    const base = {
      type: "custom",
      command: "/no/such/agent",
      homeEnv: variable,
    };
    const settings = parseAgentsSettings({
      homes: [
        { ...base, id: "path", path: explicit, env: { [variable]: root } },
        { ...base, id: "env", env: { [variable]: root } },
        { ...base, id: "inherited" },
        { ...base, id: "tilde", path: "~/agent-data" },
        ...["", "relative", "~/not-expanded", " /tmp", "/tmp "].map(
          (value, i) => ({
            id: "invalid-" + i,
            type: "claude",
            env: { CLAUDE_CONFIG_DIR: value },
          }),
        ),
        { id: "default", type: "gemini" },
      ],
    });
    const runtime = new AgentsRuntime({ settings: async () => settings });
    t.after(() => {
      runtime.dispose();
      if (before === undefined) delete process.env[variable];
      else process.env[variable] = before;
      rmSync(root, { recursive: true, force: true });
    });
    for (const [id, folder] of [
      ["path", explicit],
      ["env", root],
      ["inherited", inherited],
      ["tilde", join(homedir(), "agent-data")],
    ] as const) {
      const home = await runtime.configHome(id);
      assert.equal(home.homePath, folder);
      assert.equal(home.env(variable), folder);
      assert.equal(home.initial, null);
      assert.equal(runtime.runStatus(id).state, "down");
    }
    for (let i = 0; i < 5; i++)
      assert.equal((await runtime.configHome("invalid-" + i)).homePath, null);
    if (process.env.GEMINI_CLI_HOME === undefined)
      assert.equal((await runtime.configHome("default")).homePath, homedir());
    await assert.rejects(runtime.configHome("missing"), /no agent home/);
  });

  test("only a matching live process contributes initial choices, independent of later session edits", async (t) => {
    const root = mkdtempSync(join(tmpdir(), "deck-initial-options-"));
    const started = join(root, "started.json");
    const settings = parseAgentsSettings({
      homes: [
        {
          id: "a",
          type: "custom",
          command: process.execPath,
          args: [MOCK_AGENT],
          path: root,
          homeEnv: "MOCK_ACP_HOME",
          env: { MOCK_ACP_ENV_FILE: started },
        },
      ],
    });
    const runtime = new AgentsRuntime({ settings: async () => settings });
    t.after(() => {
      runtime.dispose();
      rmSync(root, { recursive: true, force: true });
    });
    assert.equal((await runtime.configHome("a")).initial, null);
    assert.equal(existsSync(started), false);
    const session = await runtime.newSession("a", root);
    await runtime.setConfigOption(session.key, "model", "smart");
    const initial = (await runtime.configHome("a")).initial;
    assert.deepEqual(initial, {
      current: "fast",
      models: [
        { id: "fast", name: "Fast" },
        { id: "smart", name: "Smart" },
      ],
      effort: "medium",
      efforts: ["low", "medium", "high"],
    });
    initial!.models.pop();
    assert.equal((await runtime.configHome("a")).initial?.models.length, 2);
    settings.homes[0]!.path = join(root, "other");
    assert.equal((await runtime.configHome("a")).initial, null);
    settings.homes[0]!.path = root;
    settings.homes[0]!.env.OTHER = "changed";
    assert.equal((await runtime.configHome("a")).initial, null);
  });

  test("the catalog leaves Codex to Codex Deck's own integration", () => {
    assert.ok(!AGENT_CATALOG.some((agent) => /codex/i.test(agent.id)));
    assert.ok(
      !AGENT_CATALOG.some((agent) => /codex-acp/.test(agent.args.join(" "))),
    );
  });

  test("there are no agent homes until the user adds one", () => {
    assert.deepEqual(parseAgentsSettings({}), { homes: [] });
    // Settings of the earlier shape are not agent homes.
    assert.deepEqual(parseAgentsSettings({ agents: {}, custom: [] }), {
      homes: [],
    });
  });

  test("a folder is accepted only for types with a home variable", () => {
    const settings = parseAgentsSettings({
      homes: [
        {
          id: "claude-work",
          label: "Claude work",
          type: "claude",
          path: "/tmp/cw",
        },
        { id: "claude", type: "claude" },
        { id: "oc", label: "OpenCode", type: "opencode" },
        { id: "dsh-work", type: "dsh", path: "~/dsh-work" },
      ],
    });
    assert.deepEqual(
      agentLaunchSpecs(settings).map((spec) => [
        spec.id,
        spec.label,
        spec.homeEnv,
        spec.homePath,
      ]),
      [
        ["claude-work", "Claude work", "CLAUDE_CONFIG_DIR", "/tmp/cw"],
        ["claude", "claude", "CLAUDE_CONFIG_DIR", null],
        ["oc", "OpenCode", null, null],
        ["dsh-work", "dsh-work", "DSH_HOME", "~/dsh-work"],
      ],
    );
    assert.throws(
      () =>
        parseAgentsSettings({
          homes: [{ id: "oc", type: "opencode", path: "/tmp/oc" }],
        }),
      /OpenCode has no home setting/,
    );
    assert.throws(
      () =>
        parseAgentsSettings({
          homes: [{ id: "x", type: "claude", path: "relative/path" }],
        }),
      /absolute path/,
    );
  });

  test("an agent home keeps a proxy choice only when it is not Main settings'", () => {
    const settings = parseAgentsSettings({
      homes: [
        { id: "a", type: "claude", proxyMode: "main", proxyUrl: "x:1" },
        { id: "b", type: "claude", proxyMode: "off", proxyUrl: "x:1" },
        {
          id: "c",
          type: "claude",
          proxyMode: "custom",
          proxyUrl: "127.0.0.1:7890",
        },
      ],
    });
    assert.deepEqual(
      settings.homes.map(({ id, proxyMode, proxyUrl }) => [
        id,
        proxyMode,
        proxyUrl,
      ]),
      [
        ["a", undefined, undefined],
        ["b", "off", undefined],
        ["c", "custom", "http://127.0.0.1:7890"],
      ],
    );
    assert.deepEqual(
      agentLaunchSpecs(settings).map(({ proxyMode, proxyUrl }) => [
        proxyMode,
        proxyUrl,
      ]),
      [
        ["main", null],
        ["off", null],
        ["custom", "http://127.0.0.1:7890"],
      ],
    );
    assert.throws(
      () =>
        parseAgentsSettings({
          homes: [
            {
              id: "d",
              type: "claude",
              proxyMode: "custom",
              proxyUrl: "not a url",
            },
          ],
        }),
      /Enter a proxy URL/,
    );
    assert.throws(
      () =>
        parseAgentsSettings({
          homes: [{ id: "e", type: "claude", proxyMode: "on" }],
        }),
      /the proxy is "main", "custom" or "off"/,
    );
  });

  test("an agent's proxy variables come from its choice, its Environment winning", () => {
    const main: CodexDeckProxyConfig = {
      httpProxy: "http://main:1",
      httpsProxy: "http://main:2",
      noProxy: "localhost",
      // The main Codex home's opt-out does not reach agent homes.
      disabledForHome: true,
    };
    const spec = (
      proxyMode: "main" | "custom" | "off",
      env: Record<string, string> = {},
    ) => ({
      proxyMode,
      proxyUrl: proxyMode === "custom" ? "http://own:3" : null,
      env,
    });
    assert.deepEqual(agentProxyEnvironment(spec("main"), main), {
      HTTP_PROXY: "http://main:1",
      http_proxy: "http://main:1",
      HTTPS_PROXY: "http://main:2",
      https_proxy: "http://main:2",
      NO_PROXY: "localhost",
      no_proxy: "localhost",
    });
    // Main settings without a proxy leave Codex Deck's own variables.
    assert.deepEqual(agentProxyEnvironment(spec("main"), undefined), {});
    assert.deepEqual(agentProxyEnvironment(spec("custom"), main), {
      HTTP_PROXY: "http://own:3",
      http_proxy: "http://own:3",
      HTTPS_PROXY: "http://own:3",
      https_proxy: "http://own:3",
    });
    const none = agentProxyEnvironment(spec("off"), main);
    assert.deepEqual(Object.keys(none).sort(), [
      "ALL_PROXY",
      "HTTPS_PROXY",
      "HTTP_PROXY",
      "all_proxy",
      "http_proxy",
      "https_proxy",
    ]);
    assert.ok(Object.values(none).every((value) => value === undefined));
    // A variable the Environment sets, in either case, is its own.
    assert.deepEqual(
      agentProxyEnvironment(
        spec("main", { https_proxy: "http://env:4" }),
        main,
      ),
      {
        HTTP_PROXY: "http://main:1",
        http_proxy: "http://main:1",
        NO_PROXY: "localhost",
        no_proxy: "localhost",
      },
    );
  });

  test("HOME is never set for an agent", () => {
    assert.throws(
      () =>
        parseAgentsSettings({
          homes: [{ id: "g", type: "gemini", env: { HOME: "/tmp/x" } }],
        }),
      /never sets HOME/,
    );
    assert.throws(
      () =>
        parseAgentsSettings({
          homes: [
            { id: "mine", type: "custom", command: "mine", homeEnv: "HOME" },
          ],
        }),
      /never changes HOME/,
    );
  });

  test("agent homes are validated", () => {
    assert.throws(
      () => parseAgentsSettings({ homes: [{ id: "x", type: "codex" }] }),
      /not an agent type/,
    );
    assert.throws(
      () => parseAgentsSettings({ homes: [{ id: "x", type: "custom" }] }),
      /needs a command/,
    );
    assert.throws(
      () =>
        parseAgentsSettings({
          homes: [
            { id: "x", type: "gemini" },
            { id: "x", type: "agy" },
          ],
        }),
      /used twice/,
    );
    assert.throws(
      () =>
        parseAgentsSettings({
          homes: [
            { id: "mine", type: "custom", command: "mine", path: "/tmp" },
          ],
        }),
      /no home setting/,
    );
    const parsed = parseAgentsSettings({
      homes: [
        {
          id: "mine",
          label: "Mine",
          type: "custom",
          command: "mine",
          args: ["acp"],
          homeEnv: "MINE_HOME",
          path: "~/mine",
        },
      ],
    });
    assert.deepEqual(parsed.homes[0], {
      id: "mine",
      label: "Mine",
      type: "custom",
      path: "~/mine",
      env: {},
      command: "mine",
      args: ["acp"],
      homeEnv: "MINE_HOME",
    });
  });

  test("an agent home's idle time is whole minutes, 0 for never", () => {
    const parsed = parseAgentsSettings({
      homes: [
        { id: "a", type: "claude", idleMinutes: 30 },
        { id: "b", type: "claude", idleMinutes: 0 },
        { id: "c", type: "claude" },
      ],
    });
    assert.deepEqual(
      parsed.homes.map((home) => home.idleMinutes),
      [30, 0, undefined],
    );
    assert.ok(!("idleMinutes" in parsed.homes[2]!));
    assert.deepEqual(
      agentLaunchSpecs(parsed).map((spec) => spec.idleMinutes),
      [30, 0, null],
    );
    for (const idleMinutes of [-1, 1.5, "10", MAX_AGENT_IDLE_MINUTES + 1])
      assert.throws(
        () =>
          parseAgentsSettings({
            homes: [{ id: "x", type: "claude", idleMinutes }],
          }),
        /idle time is whole minutes/,
      );
  });

  test("session keys round-trip ids with slashes", () => {
    const key = sessionKey("claude-work", "a/b c");
    assert.deepEqual(parseSessionKey(key), {
      agentId: "claude-work",
      sessionId: "a/b c",
    });
    assert.equal(parseSessionKey("nope"), null);
  });
});

describe("ACP transcript", () => {
  test("chunks stream into one message per kind and close at the turn's end", () => {
    const transcript = new AcpTranscript("s", () => "2026-12-07T00:00:00.000Z");
    transcript.addUserPrompt("hi");
    transcript.apply({
      sessionUpdate: "agent_thought_chunk",
      content: { type: "text", text: "Hm" },
    });
    transcript.apply({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "Hel" },
    });
    transcript.apply({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "lo" },
    });
    assert.equal(transcript.messages.length, 3);
    assert.equal(transcript.messages[1]?.type, "reasoning");
    assert.equal(textOf(transcript.messages[2]), "Hello");
    assert.equal(transcript.messages[2]?.streaming, true);
    const before = transcript.revision;
    transcript.endTurn("end_turn");
    assert.equal(transcript.messages[2]?.streaming, false);
    assert.deepEqual(
      transcript.changedSince(before).map((message) => message.sequence),
      [3],
    );
  });

  test("user echoes are skipped while a prompt runs", () => {
    const transcript = new AcpTranscript("s");
    transcript.addUserPrompt("hi");
    transcript.apply(
      {
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text: "hi" },
      },
      { ignoreUserEcho: true },
    );
    assert.equal(transcript.messages.length, 1);
  });

  test("tool calls use Codex's renderers", () => {
    assert.deepEqual(
      toolNameAndInput({
        toolCallId: "1",
        kind: "execute",
        title: "List",
        rawInput: { command: ["ls", "-1"] },
      }),
      { name: "bash", input: { command: "ls -1", description: "List" } },
    );
    assert.deepEqual(
      toolNameAndInput({
        toolCallId: "2",
        kind: "read",
        title: "Read a",
        locations: [{ path: "/a", line: 3 }],
      }),
      { name: "read", input: { file_path: "/a", offset: 3 } },
    );
    assert.equal(
      toolNameAndInput({
        toolCallId: "3",
        kind: "other",
        title: "read",
        rawInput: {},
      }).name,
      "other: read",
    );
    const patch = diffsToPatch([
      {
        type: "diff",
        path: "/a.txt",
        oldText: "one\ntwo\n",
        newText: "one\nTWO\n",
      },
    ]);
    assert.match(
      patch,
      /^\*\*\* Begin Patch\n\*\*\* Update File: \/a\.txt\n@@ -1,2 \+1,2 @@\n one\n-two\n\+TWO\n\*\*\* End Patch$/,
    );
    assert.match(
      diffsToPatch([{ type: "diff", path: "/new.txt", newText: "x\ny\n" }]),
      /\*\*\* Add File: \/new\.txt\n\+x\n\+y\n\*\*\* End Patch/,
    );
  });

  test("a tool call is one message updated in place", () => {
    const transcript = new AcpTranscript("s");
    transcript.apply({
      sessionUpdate: "tool_call",
      toolCallId: "t",
      title: "Run",
      kind: "execute",
      status: "in_progress",
      rawInput: { command: "ls" },
    });
    transcript.apply({
      sessionUpdate: "tool_call_update",
      toolCallId: "t",
      status: "failed",
      content: [{ type: "content", content: { type: "text", text: "boom" } }],
    });
    assert.equal(transcript.messages.length, 1);
    const [use, result] = blocks(transcript.messages[0]);
    assert.equal(use?.name, "bash");
    assert.equal(result?.type, "tool_result");
    assert.equal(result?.is_error, true);
    assert.equal(result?.content, "boom");
  });

  test("messages are numbered and the newest window starts a page", () => {
    const transcript = new AcpTranscript("s");
    for (let i = 1; i <= 250; i++) transcript.addUserPrompt(`m${i}`);
    assert.equal(transcript.visibleCount, 250);
    assert.equal(transcript.messages[249]?.messageNumber, 250);
    const latest = transcript.latestWindow();
    assert.equal(latest.historyStart, 201);
    assert.deepEqual(
      [latest.messages[0]?.sequence, latest.messages.at(-1)?.sequence],
      [201, 250],
    );
    const earlier = transcript.windowBefore(latest.historyStart);
    assert.equal(earlier.historyStart, 0);
    assert.equal(earlier.messages.length, 200);
    assert.equal(earlier.messages[0]?.sequence, 1);
    // A message keeps its number when it changes.
    transcript.endTurn("cancelled");
    assert.equal(transcript.messages[250]?.messageNumber, 251);
    assert.deepEqual(transcript.windowBefore(1), {
      messages: [],
      historyStart: 0,
    });
  });

  test("windows and updates stay within their size", () => {
    const transcript = new AcpTranscript("s");
    const big = "x".repeat(60 * 1024);
    for (let i = 0; i < 5; i++) transcript.addUserPrompt(big);
    // 128 KB holds two 60 KB messages; the newest one always comes.
    const latest = transcript.latestWindow();
    assert.deepEqual(
      latest.messages.map((message) => message.sequence),
      [4, 5],
    );
    assert.equal(latest.historyStart, 4);
    const first = transcript.changesSince(0);
    assert.deepEqual(
      first.messages.map((message) => message.sequence),
      [1, 2],
    );
    assert.equal(first.revision, transcript.messages[1]?.revision);
    const rest = transcript.changesSince(first.revision);
    assert.deepEqual(
      rest.messages.map((message) => message.sequence),
      [3, 4],
    );
    const last = transcript.changesSince(rest.revision);
    assert.deepEqual(
      last.messages.map((message) => message.sequence),
      [5],
    );
    assert.equal(last.revision, transcript.revision);
    // Changes come in the order they happened, then shown by sequence.
    const mark = transcript.revision;
    transcript.addUserPrompt("small");
    transcript.endTurn("cancelled");
    assert.deepEqual(
      transcript.changesSince(mark).messages.map((message) => message.sequence),
      [6, 7],
    );
  });

  test("plans update the last plan card and a stop leaves a card", () => {
    const transcript = new AcpTranscript("s");
    transcript.apply({
      sessionUpdate: "plan",
      entries: [{ content: "a", status: "pending" }],
    });
    transcript.apply({
      sessionUpdate: "plan",
      entries: [{ content: "a", status: "completed" }],
    });
    assert.equal(transcript.messages.length, 1);
    assert.deepEqual(
      (blocks(transcript.messages[0])[0]?.input as { plan: unknown }).plan,
      [{ step: "a", status: "completed" }],
    );
    transcript.endTurn("cancelled");
    assert.equal(transcript.messages.at(-1)?.type, "turn_aborted");
  });

  test("large and file-backed images use media addresses, tool results truncate, and completed tool payloads release", () => {
    const transcript = new AcpTranscript("dsh/s1");
    const bigBytes = Buffer.alloc(4096, 7);
    const bigBase64 = bigBytes.toString("base64");
    transcript.addUserPrompt("look", [
      { data: bigBase64, mimeType: "image/png" },
      { data: "AQIDBA==", mimeType: "image/png" },
    ]);
    const userBlocks = blocks(transcript.messages[0]);
    const largeImg = userBlocks.find(
      (block) =>
        block.type === "image" &&
        typeof block.image_url === "string" &&
        block.image_url.startsWith("/api/conversation/"),
    );
    const smallImg = userBlocks.find(
      (block) =>
        block.type === "image" &&
        block.image_url === "data:image/png;base64,AQIDBA==",
    );
    assert.ok(largeImg && typeof largeImg.image_url === "string");
    assert.ok(smallImg);
    const match = /\/media\/([0-9a-f]{32})\?sequence=(\d+)$/.exec(
      largeImg.image_url,
    );
    assert.ok(match);
    const resolved = transcript.media(Number(match[2]), match[1]!);
    assert.ok(resolved && "bytes" in resolved);
    assert.equal(resolved.mimeType, "image/png");
    assert.deepEqual(resolved.bytes, bigBytes);

    // File-backed history images keep only the path in memory.
    transcript.apply({
      sessionUpdate: "agent_message_chunk",
      content: {
        type: "image",
        data: "",
        mimeType: "image/jpeg",
        filePath: "/tmp/example-attachment.jpg",
      },
    });
    const fileImg = blocks(transcript.messages[1]).find(
      (block) => block.type === "image",
    );
    assert.ok(fileImg && typeof fileImg.image_url === "string");
    const fileMatch = /\/media\/([0-9a-f]{32})\?sequence=(\d+)$/.exec(
      fileImg.image_url,
    );
    assert.ok(fileMatch);
    assert.deepEqual(transcript.media(Number(fileMatch[2]), fileMatch[1]!), {
      mimeType: "image/jpeg",
      filePath: "/tmp/example-attachment.jpg",
    });

    // Huge tool output is truncated to 200k chars and released from `tools`.
    transcript.apply({
      sessionUpdate: "tool_call",
      toolCallId: "huge-1",
      title: "bash",
      kind: "execute",
      status: "in_progress",
      rawInput: { command: "cat huge.log" },
    });
    transcript.apply({
      sessionUpdate: "tool_call_update",
      toolCallId: "huge-1",
      status: "completed",
      rawOutput: "z".repeat(250_000),
    });
    const toolMsg = transcript.messages[2];
    const toolResult = blocks(toolMsg).find(
      (block) => block.type === "tool_result",
    );
    assert.equal(typeof toolResult?.content, "string");
    assert.match(
      toolResult!.content as string,
      /\.\.\. \[truncated 50000 chars\]$/,
    );
    assert.equal(transcript.tool("huge-1")?.rawOutput, undefined);
    assert.equal(transcript.tool("huge-1")?.rawInput, undefined);
    assert.equal(transcript.tool("huge-1")?.content, undefined);

    // A later metadata-only update preserves the rendered tool input and output.
    transcript.apply({
      sessionUpdate: "tool_call_update",
      toolCallId: "huge-1",
      status: "completed",
    });
    const refreshedResult = blocks(transcript.messages[2]).find(
      (block) => block.type === "tool_result",
    );
    assert.equal(refreshedResult?.content, toolResult?.content);
  });
});

describe("Agents runtime with a mock ACP agent", () => {
  let root: string;
  let project: string;
  let homeA: string;
  let homeB: string;
  let homeC: string;
  let settings: AgentsSettings;
  const runtimes: AgentsRuntime[] = [];

  const runtimeFor = (
    log?: (level: "info" | "warn" | "error", message: string) => void,
  ) => {
    const runtime = new AgentsRuntime({
      settings: async () => settings,
      clientVersion: "test",
      startTimeoutMs: 15_000,
      openTimeoutMs: 15_000,
      ...(log ? { log } : {}),
    });
    runtimes.push(runtime);
    return runtime;
  };

  async function until(
    runtime: AgentsRuntime,
    view: AgentSessionView,
    done: (view: AgentSessionView) => boolean,
  ): Promise<AgentSessionView> {
    const messages = new Map<number, ConversationMessage>();
    let current = view;
    const keep = (next: AgentSessionView) => {
      if (next.reset) messages.clear();
      for (const message of next.messages)
        messages.set(message.sequence!, message);
      current = {
        ...next,
        messages: [...messages.values()].sort(
          (a, b) => a.sequence! - b.sequence!,
        ),
      };
    };
    keep(view);
    // A missed condition fails within seconds, not after minutes of waits.
    const deadline = Date.now() + 20_000;
    while (!done(current) && Date.now() < deadline)
      keep(
        await runtime.watch(current.key, {
          epoch: current.epoch,
          revision: current.revision,
          version: current.version,
          waitMs: Math.min(2000, Math.max(1, deadline - Date.now())),
        }),
      );
    assert.ok(done(current), `condition not met; status ${current.status}`);
    return current;
  }

  before(() => {
    root = mkdtempSync(join(tmpdir(), "codex-deck-agents-"));
    project = join(root, "project");
    homeA = join(root, "home-a");
    homeB = join(root, "home-b");
    homeC = join(root, "home-c");
    for (const dir of [project, homeA, homeB, homeC]) mkdirSync(dir);
    const mock = (
      id: string,
      path: string,
      env: Record<string, string> = {},
    ) => ({
      id,
      label: id,
      type: "custom",
      path,
      env,
      command: process.execPath,
      args: [MOCK_AGENT],
      homeEnv: path ? "MOCK_ACP_HOME" : "",
    });
    settings = {
      homes: [
        mock("mock-a", homeA),
        mock("mock-b", homeB),
        mock("resume-only", homeA, { MOCK_ACP_NO_LOAD: "1" }),
        mock("bare-list", homeC, { MOCK_ACP_LIST_BARE: "1" }),
        mock("no-modes", homeC, { MOCK_ACP_NO_MODES: "1" }),
        mock("locked", "", { MOCK_ACP_AUTH: "1" }),
        mock("missing", join(root, "missing")),
        mock("busy", "", { MOCK_ACP_STEER: "reject" }),
        mock("flaky", "", {
          MOCK_ACP_NEW_FAIL_FILE: join(root, "fail-new"),
        }),
      ],
    };
  });

  after(() => {
    for (const runtime of runtimes) runtime.dispose();
    rmSync(root, { recursive: true, force: true });
  });

  test("describes each agent home with its command and folder", async () => {
    const agents = await runtimeFor().describeAgents();
    assert.deepEqual(
      agents.map((agent) => [
        agent.id,
        agent.available,
        agent.homePath !== null,
      ]),
      [
        ["mock-a", true, true],
        ["mock-b", true, true],
        ["resume-only", true, true],
        ["bare-list", true, true],
        ["no-modes", true, true],
        ["locked", true, false],
        ["missing", false, true],
        ["busy", true, false],
        ["flaky", true, false],
      ],
    );
    assert.match(
      agents.find((agent) => agent.id === "missing")?.unavailableReason ?? "",
      /does not exist/,
    );
  });

  test("run status follows an agent home's process without starting it", async () => {
    const runtime = runtimeFor();
    const down = { agentId: "mock-a", state: "down", error: null };
    assert.deepEqual(runtime.runStatus("mock-a"), down);
    const connecting = runtime.connect("mock-a");
    // The launch is worked out first; the process starts right after.
    for (
      let i = 0;
      i < 200 && runtime.runStatus("mock-a").state === "down";
      i++
    )
      await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(runtime.runStatus("mock-a").state, "starting");
    await connecting;
    assert.equal(runtime.runStatus("mock-a").state, "up");
    assert.deepEqual(runtime.runStatus("mock-b"), {
      ...down,
      agentId: "mock-b",
    });

    await assert.rejects(runtime.connect("missing"), /does not exist/);
    const failed = runtime.runStatus("missing");
    assert.equal(failed.state, "down");
    assert.match(failed.error ?? "", /does not exist/);

    runtime.dispose();
    assert.equal(runtime.runStatus("mock-a").state, "down");
  });

  test("each agent home stops after its own idle time", async () => {
    const home = (id: string, idleMinutes?: number) => ({
      ...settings.homes.find((item) => item.id === "mock-a")!,
      id,
      label: id,
      ...(idleMinutes !== undefined ? { idleMinutes } : {}),
    });
    let own: AgentsSettings = {
      homes: [home("default"), home("longer", 5), home("never", 0)],
    };
    const logs: string[] = [];
    // The default idle time is short here; homes that set one keep theirs.
    const runtime = new AgentsRuntime({
      settings: async () => own,
      clientVersion: "test",
      startTimeoutMs: 15_000,
      idleMs: 150,
      log: (_level, message) => logs.push(message),
    });
    runtimes.push(runtime);
    const state = (id: string) => runtime.runStatus(id).state;
    const waitFor = async (done: () => boolean) => {
      for (let i = 0; i < 300 && !done(); i++)
        await new Promise((resolve) => setTimeout(resolve, 10));
      assert.ok(done());
    };
    await Promise.all(
      ["default", "longer", "never"].map((id) => runtime.connect(id)),
    );
    await waitFor(() => state("default") === "down");
    assert.match(logs.join("\n"), /default stopped: It was idle for 1 second/);
    // Several reaper ticks later the others still run.
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(state("longer"), "up");
    assert.equal(state("never"), "up");

    // A change saved by another process applies on the next tick, without
    // a restart: "longer" goes back to the default and stops.
    own = { homes: [home("default"), home("longer"), home("never", 0)] };
    await waitFor(() => state("longer") === "down");
    assert.equal(state("never"), "up");
    runtime.dispose();
  });

  test("agents start with their proxy and follow a change to Main settings' proxy", async () => {
    const envFile = (id: string) => join(root, `${id}-env.json`);
    const home = (id: string, extra: Record<string, unknown> = {}) => ({
      id,
      label: id,
      type: "custom",
      path: "",
      env: { MOCK_ACP_ENV_FILE: envFile(id) },
      command: process.execPath,
      args: [MOCK_AGENT],
      homeEnv: "",
      ...extra,
    });
    const own = parseAgentsSettings({
      homes: [
        home("on-main"),
        home("own-proxy", { proxyMode: "custom", proxyUrl: "127.0.0.1:9" }),
        home("no-proxy", { proxyMode: "off" }),
      ],
    });
    let mainProxy: CodexDeckProxyConfig | undefined = {
      httpsProxy: "http://main:1",
    };
    const runtime = new AgentsRuntime({
      settings: async () => own,
      mainProxy: () => mainProxy,
      clientVersion: "test",
      startTimeoutMs: 15_000,
    });
    runtimes.push(runtime);
    const started = (id: string) =>
      JSON.parse(readFileSync(envFile(id), "utf8")) as {
        pid: number;
        HTTPS_PROXY: string | null;
        ALL_PROXY: string | null;
      };
    await Promise.all(
      ["on-main", "own-proxy", "no-proxy"].map((id) => runtime.connect(id)),
    );
    assert.equal(started("on-main").HTTPS_PROXY, "http://main:1");
    assert.equal(started("own-proxy").HTTPS_PROXY, "http://127.0.0.1:9");
    assert.equal(started("no-proxy").HTTPS_PROXY, null);
    const before = started("on-main").pid;
    const ownPid = started("own-proxy").pid;

    // A saved change restarts the agents left on Main settings only.
    mainProxy = { httpsProxy: "http://main:2" };
    await runtime.settingsChanged();
    assert.equal(runtime.runStatus("on-main").state, "down");
    assert.equal(runtime.runStatus("own-proxy").state, "up");
    await runtime.connect("on-main");
    assert.equal(started("on-main").HTTPS_PROXY, "http://main:2");
    assert.notEqual(started("on-main").pid, before);
    assert.equal(started("own-proxy").pid, ownPid);
    runtime.dispose();
  });

  test("run status tells an agent that is up from one that opens sessions", async () => {
    const runtime = runtimeFor();
    const failFile = join(root, "fail-new");
    writeFileSync(failFile, "The account check failed.");
    await runtime.connect("flaky");
    assert.equal(runtime.runStatus("flaky").state, "up");

    const failing = runtime.newSession("flaky", project);
    const rejected = assert.rejects(
      failing,
      /Internal error: The account check failed\./,
    );
    for (let i = 0; i < 200 && runtime.runStatus("flaky").state === "up"; i++)
      await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(runtime.runStatus("flaky").state, "opening");
    await rejected;
    const status = runtime.runStatus("flaky");
    assert.equal(status.state, "failing");
    assert.match(status.error ?? "", /The account check failed\./);

    // A session that is gone says nothing about the agent.
    rmSync(failFile);
    await assert.rejects(runtime.openSession("flaky", "nope", project));
    assert.equal(runtime.runStatus("flaky").state, "failing");
    await runtime.newSession("flaky", project);
    assert.deepEqual(runtime.runStatus("flaky"), {
      agentId: "flaky",
      state: "up",
      error: null,
    });
  });

  test("a prompt streams text, tools, a plan and an edit as Codex blocks", async () => {
    const runtime = runtimeFor();
    const created = await runtime.newSession("mock-a", project);
    assert.equal(created.status, "idle");
    assert.equal(created.modes.current, "default");
    assert.equal(created.configOptions[0]?.value, "fast");
    await runtime.prompt(created.key, { text: "please tool edit plan" });
    const done = await until(
      runtime,
      created,
      (view) => view.status === "idle" && view.messages.length >= 6,
    );
    const names = done.messages.flatMap((message) =>
      blocks(message)
        .filter((block) => block.type === "tool_use")
        .map((block) => block.name),
    );
    assert.deepEqual(names.sort(), ["apply_patch", "bash", "update_plan"]);
    assert.equal(done.messages[0]?.type, "user");
    assert.ok(
      done.messages.some(
        (message) => textOf(message) === "Echo: please tool edit plan",
      ),
    );
    assert.ok(done.messages.every((message) => !message.streaming));
    assert.equal(done.title, "please tool edit plan");
    assert.deepEqual(
      done.commands.map((command) => command.name),
      ["review"],
    );
  });

  test("permission requests go to the first answer", async () => {
    const runtime = runtimeFor();
    const created = await runtime.newSession("mock-a", project);
    await runtime.prompt(created.key, { text: "permission" });
    const asking = await until(
      runtime,
      created,
      (view) => view.permissions.length === 1,
    );
    const request = asking.permissions[0]!;
    assert.equal(
      runtime.readPluginSession(created.key).pendingInteraction,
      true,
    );
    assert.equal(request.kind, "commandExecution");
    assert.equal(request.command, "rm -rf build");
    assert.deepEqual(
      request.availableDecisions.map((option) => option.id),
      ["yes", "no"],
    );
    runtime.respondPermission(created.key, request.requestId, "yes");
    assert.throws(
      () => runtime.respondPermission(created.key, request.requestId, "no"),
      /already answered/,
    );
    const done = await until(runtime, asking, (view) => view.status === "idle");
    const result = done.messages
      .flatMap(blocks)
      .find(
        (block) =>
          block.type === "tool_result" && block.tool_use_id === "call-rm",
      );
    assert.equal(result?.content, "Removed.");
  });

  test("Full Access approves requests for the agent, except in plan mode", async () => {
    const runtime = runtimeFor();
    const created = await runtime.newSession("mock-a", project);
    const on = runtime.setAutoApprove(created.key, true);
    assert.equal(on.autoApprove, true);
    await runtime.prompt(created.key, { text: "permission" });
    const removed = (view: AgentSessionView) =>
      view.messages
        .flatMap(blocks)
        .find(
          (block) =>
            block.type === "tool_result" && block.tool_use_id === "call-rm",
        );
    const done = await until(
      runtime,
      created,
      (view) => view.status === "idle" && !!removed(view),
    );
    assert.equal(done.permissions.length, 0);
    assert.equal(removed(done)?.content, "Removed.");

    // While the agent plans, its requests are asked as usual.
    await runtime.setMode(created.key, "plan");
    await runtime.prompt(created.key, { text: "permission again" });
    const asking = await until(
      runtime,
      done,
      (view) => view.permissions.length === 1,
    );
    // Leaving plan mode with Full Access on approves what is waiting.
    await runtime.setMode(created.key, "default");
    runtime.setAutoApprove(created.key, true);
    const idle = await until(
      runtime,
      asking,
      (view) => view.status === "idle" && view.permissions.length === 0,
    );
    assert.equal(idle.autoApprove, true);
    assert.equal(runtime.setAutoApprove(created.key, false).autoApprove, false);
  });

  test("a running turn can be stopped", async () => {
    const runtime = runtimeFor();
    const created = await runtime.newSession("mock-a", project);
    await runtime.prompt(created.key, { text: "slow" });
    runtime.cancel(created.key);
    const done = await until(
      runtime,
      created,
      (view) =>
        view.status === "idle" &&
        view.messages.some((message) => message.type === "turn_aborted"),
    );
    assert.equal(done.messages.at(-1)?.type, "turn_aborted");
    const interrupted = runtime.readPluginSession(created.key).turns.at(-1)!;
    assert.equal(interrupted.status, "interrupted");
    assert.throws(
      () =>
        runtime.submitPluginMessage(created.key, "continue", interrupted.id),
      /changed/,
    );
  });

  test("messages sent during a turn queue and run after it, as in Codex", async () => {
    const runtime = runtimeFor();
    const created = await runtime.newSession("mock-a", project);
    await runtime.prompt(created.key, { text: "slow" });
    const again = await runtime.prompt(created.key, { text: "again" });
    const third = await runtime.prompt(created.key, { text: "third" });
    assert.ok(again.queued && third.queued);
    assert.equal(runtime.readPluginSession(created.key).queuedMessages, true);
    runtime.moveQueued(created.key, third.queued!, "up");
    let view = await runtime.watch(created.key, {});
    assert.deepEqual(
      view.queue.map((item) => item.text),
      ["third", "again"],
    );
    runtime.cancelQueued(created.key, again.queued!);
    assert.throws(
      () => runtime.cancelQueued(created.key, again.queued!),
      /already sent/,
    );
    // "Send now" stops the running turn; the message runs next.
    runtime.sendQueuedNow(created.key, third.queued!);
    view = await until(
      runtime,
      created,
      (next) =>
        next.status === "idle" &&
        next.queue.length === 0 &&
        next.messages.some((message) => textOf(message) === "Echo: third"),
    );
    const users = view.messages
      .filter((message) => message.type === "user")
      .map(textOf);
    assert.deepEqual(users, ["slow", "third"]);
    assert.ok(view.messages.some((message) => message.type === "turn_aborted"));
  });

  test("a session the agent leaves untitled is named by its first message", async () => {
    const runtime = runtimeFor();
    const created = await runtime.newSession("mock-a", project);
    assert.equal(created.title, null);
    await runtime.prompt(created.key, { text: "slow   first\nmessage" });
    const view = await runtime.watch(created.key, {});
    assert.equal(view.title, "slow first message");
    const listed = await runtime.watchSessions("mock-a", { waitMs: 0 });
    assert.equal(listed.sessions[0]?.title, "slow first message");
    runtime.cancel(created.key);
  });

  test("sending a queued message that already went is not an error", async () => {
    const runtime = runtimeFor();
    const created = await runtime.newSession("mock-a", project);
    await runtime.prompt(created.key, { text: "first" });
    await until(runtime, created, (view) => view.status === "idle");
    assert.doesNotThrow(() => runtime.sendQueuedNow(created.key, "gone"));
  });

  test("Steer sends into the running turn, as in Codex", async () => {
    const runtime = runtimeFor();
    const created = await runtime.newSession("mock-a", project);
    await runtime.prompt(created.key, { text: "slow" });
    const steer = await runtime.steer(created.key, { text: "steer now" });
    assert.ok(steer.steered && !steer.queued);
    const view = await until(
      runtime,
      created,
      (next) =>
        next.status === "idle" &&
        next.messages.some((message) => textOf(message) === "Echo: steer now"),
    );
    // The agent ended the slow work and went on with the steer; it never
    // waited in the queue.
    assert.deepEqual(
      view.messages.filter((message) => message.type === "user").map(textOf),
      ["slow", "steer now"],
    );
    assert.deepEqual(view.queue, []);
    // Idle, Steer is a plain send.
    const idle = await runtime.steer(created.key, { text: "idle send" });
    assert.ok(!idle.steered && !idle.queued);
  });

  test("a steer the agent refuses runs right after the turn", async () => {
    const runtime = runtimeFor();
    const created = await runtime.newSession("busy", project);
    await runtime.prompt(created.key, { text: "slow" });
    await runtime.prompt(created.key, { text: "queued by Tab" });
    await runtime.steer(created.key, { text: "refused steer" });
    let view = await until(
      runtime,
      created,
      (next) => next.queue.length === 2 && !next.queue[0]!.steered,
    );
    // Held ahead of the message queued with Tab.
    assert.deepEqual(
      view.queue.map((item) => item.text),
      ["refused steer", "queued by Tab"],
    );
    runtime.cancel(created.key);
    view = await until(
      runtime,
      created,
      (next) =>
        next.status === "idle" &&
        next.queue.length === 0 &&
        next.messages.some(
          (message) => textOf(message) === "Echo: queued by Tab",
        ),
    );
    assert.deepEqual(
      view.messages.filter((message) => message.type === "user").map(textOf),
      ["slow", "refused steer", "queued by Tab"],
    );
  });

  test("the home picker reports live agent activity and stops idle sessions in one home only", async () => {
    const runtime = runtimeFor();
    assert.deepEqual(runtime.homeActivity(), {});
    const idle = await runtime.newSession("mock-a", project);
    const pending = await runtime.newSession("mock-a", project);
    const other = await runtime.newSession("mock-b", project);
    await runtime.prompt(pending.key, { text: "permission" });
    assert.deepEqual(runtime.homeActivity()["agent:mock-a"].running, [
      pending.sessionId,
    ]);
    assert.deepEqual(runtime.homeActivity()["agent:mock-a"].runningDetails, [
      { id: pending.sessionId, title: "permission", cwd: project },
    ]);
    const waiting = await until(
      runtime,
      pending,
      (item) => item.permissions.length === 1,
    );
    assert.deepEqual(runtime.homeActivity()["agent:mock-a"], {
      state: "up",
      open: 2,
      idle: 1,
      waiting: [pending.sessionId],
      running: [],
    });
    const open = () => runtime.homeActivity(true)["agent:mock-a"].openDetails;
    const updated = open()?.[1].lastUserMessageAt;
    assert.ok(updated && updated > 0);
    assert.deepEqual(open(), [
      { id: idle.sessionId, status: "idle", cwd: project, title: undefined },
      {
        id: pending.sessionId,
        lastUserMessageAt: updated,
        status: "waiting",
        cwd: project,
        title: "permission",
      },
    ]);
    assert.deepEqual(await runtime.stopIdleSessions("mock-a"), {
      stopped: 1,
      skipped: 0,
      failed: 0,
    });
    assert.equal(runtime.wasStopped(idle.key), true);
    assert.deepEqual(
      open()?.map((row) => row.id),
      [pending.sessionId],
    );
    assert.equal(runtime.wasStopped(other.key), false);
    assert.equal(runtime.homeActivity()["agent:mock-b"].idle, 1);
    assert.deepEqual(runtime.homeActivity()["agent:mock-a"].waiting, [
      pending.sessionId,
    ]);
    runtime.cancel(pending.key);
    await until(runtime, waiting, (view) => view.status === "idle");
    assert.equal(open()?.[0].status, "idle");
  });

  test("an opening agent session becoming idle wakes activity readers even when its title is unchanged", async () => {
    const runtime = runtimeFor();
    let openingRevision = -1;
    let openingStatus: string | undefined;
    const remove = runtime.extend({
      name: "Observe session setup",
      agentTypes: ["custom"],
      async describeSession() {
        openingRevision = (await runtime.watchSessions("mock-a", {})).revision;
        openingStatus =
          runtime.homeActivity(true)["agent:mock-a"].openDetails?.[0].status;
        return {};
      },
    });
    try {
      await runtime.newSession("mock-a", project);
      assert.equal(openingStatus, "opening");
      assert.equal(
        runtime.homeActivity(true)["agent:mock-a"].openDetails?.[0].status,
        "idle",
      );
      assert.ok(
        (await runtime.watchSessions("mock-a", {})).revision > openingRevision,
      );
    } finally {
      remove();
    }
  });

  test("the session list follows open sessions: running, approvals, closing", async () => {
    const runtime = runtimeFor();
    const first = await runtime.watchSessions("mock-a", { waitMs: 0 });
    assert.deepEqual(first.sessions, []);
    const created = await runtime.newSession("mock-a", project);
    let watch = await runtime.watchSessions("mock-a", {
      revision: first.revision,
      waitMs: 5_000,
    });
    assert.ok(watch.revision > first.revision);
    assert.equal(watch.sessions.length, 1);
    assert.equal(watch.sessions[0]?.running, false);
    // The project folder serves the Files and Git panes.
    assert.equal(runtime.sessionCwd(created.key), project);
    assert.equal(runtime.sessionCwd("mock-a/unknown"), undefined);

    const waiting = runtime.watchSessions("mock-a", {
      revision: watch.revision,
      waitMs: 5_000,
    });
    await runtime.prompt(created.key, { text: "permission" });
    watch = await waiting;
    assert.equal(watch.sessions[0]?.running, true);
    await until(runtime, created, (view) => view.permissions.length === 1);
    watch = await runtime.watchSessions("mock-a", { waitMs: 0 });
    assert.equal(watch.sessions[0]?.waiting, 1);

    // An unchanged list waits; another agent home's sessions are not in it.
    const quiet = await runtime.watchSessions("mock-b", { waitMs: 0 });
    assert.deepEqual(quiet.sessions, []);

    runtime.cancel(created.key);
    await until(runtime, created, (view) => view.status === "idle");
    await runtime.closeSession(created.key);
    watch = await runtime.watchSessions("mock-a", { waitMs: 0 });
    assert.deepEqual(watch.sessions, []);
  });

  test("an open session's messages feed Codex's last-turn changes", async () => {
    const runtime = runtimeFor();
    const created = await runtime.newSession("mock-a", project);
    await runtime.prompt(created.key, { text: "edit" });
    await until(
      runtime,
      created,
      (view) =>
        view.status === "idle" &&
        view.messages.some((message) =>
          blocks(message).some((block) => block.name === "apply_patch"),
        ),
    );
    const messages = runtime.sessionMessages(created.key) ?? [];
    assert.ok(messages.every((message) => /^\d+:/.test(message.uuid ?? "")));
    const patch = messages
      .flatMap(blocks)
      .find(
        (block) => block.type === "tool_use" && block.name === "apply_patch",
      );
    const raw = (patch?.input as { raw?: string } | undefined)?.raw ?? "";
    assert.match(raw, /^\*\*\* Update File: notes\.md$/m);
    assert.equal(runtime.sessionMessages("mock-a/unknown"), undefined);
  });

  test("only the current live failure accepts a guarded prompt, even after a partial reply", async () => {
    const runtime = runtimeFor();
    const created = await runtime.newSession("mock-a", project);
    await runtime.prompt(created.key, { text: "partial fail" });
    const done = await until(
      runtime,
      created,
      (view) => view.status === "idle" && view.messages.length >= 2,
    );
    assert.equal(done.messages.at(-1)?.type, "system_error");
    assert.ok(done.messages.some((message) => message.type === "assistant"));
    const failed = runtime.readPluginSession(created.key);
    const last = failed.turns.at(-1)!;
    assert.equal(last.status, "failed");
    assert.match(last.error?.message ?? "", /failed on purpose/);
    assert.ok(last.completedAt);
    assert.equal(failed.interactive, true);
    assert.throws(
      () => runtime.submitPluginMessage(created.key, "continue", "stale"),
      /changed/,
    );
    const retry = runtime.submitPluginMessage(created.key, "continue", last.id);
    assert.equal(
      runtime.readPluginSession(created.key).activeTurnId,
      retry.turnId,
    );
    assert.throws(
      () => runtime.submitPluginMessage(created.key, "duplicate", last.id),
      /not idle/,
    );
    await until(
      runtime,
      done,
      (view) => view.status === "idle" && view.messages.length >= 4,
    );
    const recovered = runtime.readPluginSession(created.key);
    assert.deepEqual(
      recovered.turns.map((turn) => [turn.userText, turn.status]),
      [
        ["partial fail", "failed"],
        ["continue", "completed"],
      ],
    );
    assert.equal(recovered.queuedMessages, false);
    assert.throws(
      () => runtime.submitPluginMessage(created.key, "duplicate", last.id),
      /changed/,
    );
    await runtime.closeSession(created.key);
    assert.equal(runtime.readPluginSession(created.key).interactive, false);
    assert.throws(
      () => runtime.submitPluginMessage(created.key, "late", last.id),
      /not open/,
    );
  });

  test("history comes back from the agent's own store, per home", async () => {
    const first = runtimeFor();
    const created = await first.newSession("mock-b", project);
    await first.prompt(created.key, { text: "remember tool" });
    await until(
      first,
      created,
      (view) => view.status === "idle" && view.messages.length >= 4,
    );
    first.dispose();

    const second = runtimeFor();
    const listed = await second.listSessions("mock-b");
    assert.equal(listed.supported, true);
    assert.ok(
      listed.sessions.some((item) => item.sessionId === created.sessionId),
    );
    const other = await second.listSessions("mock-a");
    assert.ok(
      !other.sessions.some((item) => item.sessionId === created.sessionId),
    );

    const reopened = await second.openSession(
      "mock-b",
      created.sessionId,
      project,
    );
    assert.equal(reopened.historyNote, null);
    assert.equal(reopened.title, "remember tool");
    assert.equal(reopened.messages[0]?.type, "user");
    assert.equal(textOf(reopened.messages[0]), "remember tool");
    assert.ok(
      reopened.messages.some((message) =>
        blocks(message).some((block) => block.type === "tool_result"),
      ),
    );
    assert.ok(reopened.messages.every((message) => !message.streaming));
  });

  test("a long session opens with its newest messages, then earlier ones", async () => {
    const first = runtimeFor();
    const created = await first.newSession("mock-b", project);
    first.dispose();
    // 250 messages of 2 KB each in the agent's own store.
    const store = join(homeB, "sessions.json");
    const records = JSON.parse(readFileSync(store, "utf8")) as {
      sessionId: string;
      history: unknown[];
    }[];
    const record = records.find(
      (item) => item.sessionId === created.sessionId,
    )!;
    record.history = Array.from({ length: 250 }, (_, index) => ({
      sessionUpdate:
        index % 2 === 0 ? "user_message_chunk" : "agent_message_chunk",
      content: {
        type: "text",
        text: `#${index + 1} ${"y".repeat(2048)}`,
      },
    }));
    writeFileSync(store, JSON.stringify(records));

    const second = runtimeFor();
    const opened = await second.openSession(
      "mock-b",
      created.sessionId,
      project,
    );
    assert.equal(opened.reset, true);
    assert.equal(opened.totalMessages, 250);
    assert.equal(opened.historyStart, 201);
    assert.equal(opened.messages.length, 50);
    assert.match(textOf(opened.messages[0]), /^#201 /);

    const earlier = second.history(opened.key, opened.historyStart);
    assert.equal(earlier.epoch, opened.epoch);
    assert.equal(earlier.historyStart, 0);
    assert.equal(earlier.messages.length, 200);
    assert.match(textOf(earlier.messages[0]), /^#1 /);

    // A page behind on messages gets them in pieces, without waiting.
    const started = Date.now();
    const update = await second.watch(opened.key, {
      epoch: opened.epoch,
      revision: 0,
      version: opened.version,
      waitMs: 5000,
    });
    assert.ok(Date.now() - started < 2000);
    assert.equal(update.reset, false);
    assert.ok(update.messages.length > 0 && update.messages.length < 250);
    assert.ok(update.revision < opened.revision);
    assert.equal(update.hasMore, true);

    // Omitting revision (or passing -1) waits on version instead of spinning
    // against transcript.revision.
    const waitStart = Date.now();
    const waited = await second.watch(opened.key, {
      epoch: opened.epoch,
      version: opened.version,
      waitMs: 120,
    });
    assert.ok(
      Date.now() - waitStart >= 80,
      `expected watch without revision to wait, returned in ${Date.now() - waitStart}ms`,
    );
    assert.equal(waited.reset, true);
  });

  test("an agent that can only resume says why history is missing", async () => {
    const first = runtimeFor();
    const created = await first.newSession("resume-only", project);
    await first.prompt(created.key, { text: "hello" });
    await until(
      first,
      created,
      (view) => view.status === "idle" && view.messages.length >= 3,
    );
    first.dispose();
    const second = runtimeFor();
    const reopened = await second.openSession(
      "resume-only",
      created.sessionId,
      project,
    );
    assert.deepEqual(reopened.messages, []);
    assert.match(reopened.historyNote ?? "", /only new ones appear/);
  });

  test("an addition gives the history an agent that can only resume does not send", async () => {
    const first = runtimeFor();
    const created = await first.newSession("resume-only", project);
    first.dispose();

    const second = runtimeFor();
    const asked: AgentHistoryRequest[] = [];
    const controller = new AbortController();
    // Additions for other types are never asked.
    second.extend({
      name: "Other addition",
      agentTypes: ["dsh"],
      loadHistory: () => {
        throw new Error("not this type");
      },
    });
    second.extend(
      {
        name: "Mock addition",
        agentTypes: ["custom"],
        loadHistory: async (request) => {
          asked.push(request);
          return {
            entries: [
              {
                update: {
                  sessionUpdate: "user_message_chunk",
                  content: { type: "text", text: "earlier question" },
                  messageId: "u1",
                },
                at: 1_700_000_000_000,
              },
              {
                update: {
                  sessionUpdate: "agent_message_chunk",
                  content: { type: "text", text: "earlier answer" },
                  messageId: "a1",
                },
                at: "2023-11-14T22:13:21.000Z",
              },
              {
                update: {
                  sessionUpdate: "tool_call",
                  toolCallId: "t1",
                  title: "bash",
                  kind: "execute",
                  status: "in_progress",
                  rawInput: { command: "ls" },
                },
                at: 1_700_000_002_000,
              },
              {
                update: {
                  sessionUpdate: "tool_call_update",
                  toolCallId: "t1",
                  status: "completed",
                  content: [
                    {
                      type: "content",
                      content: { type: "text", text: "a.txt" },
                    },
                  ],
                },
                at: 1_700_000_003_000,
              },
              { turnEnd: "end_turn", at: 1_700_000_003_000 },
              {
                notice: { title: "Error", text: "The model failed." },
                at: 1_700_000_004_000,
              },
              { turnEnd: "cancelled", at: 1_700_000_005_000 },
            ],
            note: null,
          };
        },
      },
      "test.addition",
      { signal: controller.signal },
    );
    const reopened = await second.openSession(
      "resume-only",
      created.sessionId,
      project,
    );
    assert.equal(asked.length, 1);
    assert.deepEqual(asked[0], {
      agentId: "resume-only",
      agentType: "custom",
      sessionId: created.sessionId,
      cwd: project,
      homePath: homeA,
      homeEnv: "MOCK_ACP_HOME",
    });
    assert.equal(reopened.historyNote, null);
    assert.equal(reopened.status, "idle");
    assert.equal(reopened.title, "earlier question");
    assert.deepEqual(
      reopened.messages.map((message) => message.type),
      ["user", "assistant", "assistant", "system_error", "turn_aborted"],
    );
    const [question, answer, tool] = reopened.messages;
    assert.equal(textOf(question), "earlier question");
    assert.equal(question?.timestamp, "2023-11-14T22:13:20.000Z");
    assert.equal(textOf(answer), "earlier answer");
    assert.equal(answer?.timestamp, "2023-11-14T22:13:21.000Z");
    assert.equal(answer?.streaming, false);
    assert.equal(blocks(tool)[0]?.type, "tool_use");
    assert.equal(blocks(tool)[1]?.type, "tool_result");
    assert.equal(blocks(tool)[1]?.timestamp, "2023-11-14T22:13:23.000Z");
    assert.equal(reopened.messages[4]?.timestamp, "2023-11-14T22:13:25.000Z");

    // Gone with its plugin: the session opens as before.
    controller.abort();
    await second.closeSession(reopened.key);
    const again = await second.openSession(
      "resume-only",
      created.sessionId,
      project,
    );
    assert.equal(asked.length, 1);
    assert.deepEqual(again.messages, []);
    assert.match(again.historyNote ?? "", /only new ones appear/);
  });

  test("an addition that fails leaves the reason in the note", async () => {
    const first = runtimeFor();
    const created = await first.newSession("resume-only", project);
    first.dispose();
    const second = runtimeFor();
    const remove = second.extend({
      name: "Broken addition",
      agentTypes: ["custom"],
      loadHistory: async () => {
        throw new Error("no such file.");
      },
    });
    const reopened = await second.openSession(
      "resume-only",
      created.sessionId,
      project,
    );
    assert.equal(reopened.status, "idle");
    assert.deepEqual(reopened.messages, []);
    assert.match(
      reopened.historyNote ?? "",
      /only new ones appear here\. Broken addition could not read them: no such file\.$/,
    );
    remove();
    assert.throws(
      () =>
        second.extend({ name: "", agentTypes: ["custom"] } as AgentExtension),
      /needs a name/,
    );
    assert.throws(
      () => second.extend({ name: "x", agentTypes: [] }),
      /at least one agent type/,
    );
  });

  test("an addition gives the titles and times an agent's list leaves out", async () => {
    const logs: string[] = [];
    const runtime = runtimeFor((level, message) =>
      logs.push(`${level}: ${message}`),
    );
    const first = await runtime.newSession("bare-list", project);
    const second = await runtime.newSession("bare-list", project);
    await runtime.closeSession(first.key);
    await runtime.closeSession(second.key);
    const rowOf = (list: AgentSessionList, sessionId: string) =>
      list.sessions.find((session) => session.sessionId === sessionId);
    const plain = await runtime.listSessions("bare-list");
    assert.equal(rowOf(plain, first.sessionId)?.title, null);
    assert.equal(rowOf(plain, first.sessionId)?.updatedAt, null);
    const requests: AgentSessionsRequest[] = [];
    runtime.extend({
      name: "Nothing to say",
      agentTypes: ["custom"],
      describeSessions: () => null,
    });
    const remove = runtime.extend({
      name: "Titles",
      agentTypes: ["custom"],
      describeSessions(request) {
        requests.push(request);
        return {
          [first.sessionId]: {
            title: "  First  ",
            updatedAt: 1_797_000_000_000,
          },
          [second.sessionId]: { title: " ", updatedAt: "not a time" },
          unknown: { title: "Nobody" },
        };
      },
    });
    const listed = await runtime.listSessions("bare-list");
    assert.deepEqual(
      {
        title: rowOf(listed, first.sessionId)?.title,
        updatedAt: rowOf(listed, first.sessionId)?.updatedAt,
      },
      { title: "First", updatedAt: new Date(1_797_000_000_000).toISOString() },
    );
    assert.equal(rowOf(listed, second.sessionId)?.title, null);
    assert.equal(rowOf(listed, second.sessionId)?.updatedAt, null);
    assert.equal(listed.sessions.length, plain.sessions.length);
    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.agentId, "bare-list");
    assert.equal(requests[0]?.agentType, "custom");
    assert.equal(requests[0]?.homePath, homeC);
    assert.equal(requests[0]?.homeEnv, "MOCK_ACP_HOME");
    assert.deepEqual(
      requests[0]?.sessions.find(
        (session) => session.sessionId === first.sessionId,
      ),
      {
        sessionId: first.sessionId,
        cwd: project,
        title: null,
        updatedAt: null,
      },
    );
    // A session opened from the list keeps the title the list gave it.
    const opened = await runtime.openSession(
      "bare-list",
      first.sessionId,
      project,
    );
    assert.equal(opened.title, "First");
    remove();
    runtime.extend({
      name: "Broken titles",
      agentTypes: ["custom"],
      describeSessions: async () => {
        throw new Error("no cache");
      },
    });
    const again = await runtime.listSessions("bare-list");
    assert.equal(rowOf(again, second.sessionId)?.title, null);
    assert.equal(rowOf(again, first.sessionId)?.title, "First");
    assert.match(
      logs.join("\n"),
      /warn: Broken titles could not describe the sessions of .*: no cache/,
    );
    assert.throws(
      () =>
        runtime.extend({
          name: "x",
          agentTypes: ["custom"],
          describeSessions: "titles",
        } as unknown as AgentExtension),
      /describeSessions must be a function/,
    );
  });

  test("an addition names an agent's choices; the values stay the agent's", async () => {
    const logs: string[] = [];
    const runtime = runtimeFor((level, message) =>
      logs.push(`${level}: ${message}`),
    );
    const asked: { option: AgentSelectOption; context: AgentChoiceContext }[] =
      [];
    const broken = runtime.extend({
      name: "Broken labels",
      agentTypes: ["custom"],
      labelChoices() {
        throw new Error("no names");
      },
    });
    runtime.extend({
      name: "Late labels",
      agentTypes: ["custom"],
      labelChoices: (() => Promise.resolve({})) as never,
    });
    const remove = runtime.extend({
      name: "Labels",
      agentTypes: ["custom"],
      labelChoices(option, context) {
        asked.push({ option, context });
        if (option.id !== "model") return null;
        // A copy: changing it changes nothing the agent is sent.
        option.currentValue = "smart";
        return {
          fast: { name: "Fast (cheap)", description: "Quick answers" },
          smart: { name: "  ", description: null },
          unknown: { name: "Nothing" },
        };
      },
    });
    const modelOf = (view: AgentSessionView) =>
      view.configOptions.find((option) => option.id === "model");
    const created = await runtime.newSession("mock-a", project);
    assert.equal(modelOf(created)?.value, "fast");
    assert.deepEqual(modelOf(created)?.options, [
      { id: "fast", name: "Fast (cheap)", description: "Quick answers" },
      { id: "smart", name: "Smart", description: null },
    ]);
    assert.deepEqual(
      created.configOptions
        .find((option) => option.id === "effort")
        ?.options.map((choice) => choice.name),
      ["low", "medium", "high"],
    );
    assert.deepEqual(asked[0]?.context, {
      agentId: "mock-a",
      agentType: "custom",
      sessionId: created.sessionId,
      cwd: created.cwd,
    });
    assert.match(
      logs.join("\n"),
      /warn: Broken labels could not name the choices of Model in session .*: no names/,
    );
    assert.match(
      logs.join("\n"),
      /warn: Late labels could not name the choices of Model .*: it must answer at once/,
    );
    // Worked out once per list the agent sends, not for every view.
    const count = asked.length;
    const again = await runtime.openSession(
      "mock-a",
      created.sessionId,
      project,
    );
    assert.equal(asked.length, count);
    assert.equal(modelOf(again)?.options[0]?.name, "Fast (cheap)");
    const changed = await runtime.setConfigOption(
      created.key,
      "model",
      "smart",
    );
    assert.equal(modelOf(changed)?.value, "smart");
    assert.equal(modelOf(changed)?.options[0]?.name, "Fast (cheap)");
    // Without the addition the agent's own names come back.
    remove();
    broken();
    const plain = await runtime.openSession(
      "mock-a",
      created.sessionId,
      project,
    );
    assert.deepEqual(
      modelOf(plain)?.options.map((choice) => choice.name),
      ["Fast", "Smart"],
    );
    assert.throws(
      () =>
        runtime.extend({
          name: "x",
          agentTypes: ["custom"],
          labelChoices: "names",
        } as unknown as AgentExtension),
      /labelChoices must be a function/,
    );
  });

  test("an addition supplements session permissions and autoApprove via describeSession", async () => {
    const logs: string[] = [];
    const runtime = runtimeFor((level, message) =>
      logs.push(`${level}: ${message}`),
    );
    const broken = runtime.extend({
      name: "Broken session details",
      agentTypes: ["custom"],
      describeSession: async () => {
        throw new Error("unreadable");
      },
    });
    const remove = runtime.extend({
      name: "Permissions",
      agentTypes: ["custom"],
      describeSession() {
        return {
          autoApprove: true,
          configOptions: [
            {
              id: "dsh:permission",
              name: "Permissions",
              category: "permissions",
              type: "select",
              currentValue: "danger-full-access",
              options: [
                {
                  value: "danger-full-access",
                  name: "Full Access",
                  description: "No sandbox, no prompts.",
                },
              ],
            },
          ],
        };
      },
    });
    try {
      // Agent without ACP modes gets the supplement permission option and autoApprove.
      const created = await runtime.newSession("no-modes", project);
      assert.equal(created.autoApprove, true);
      const controls = sessionControls(created);
      assert.equal(controls.permissionOption?.id, "dsh:permission");
      assert.equal(controls.permissionOption?.value, "danger-full-access");
      assert.equal(controls.permissionOption?.options[0]?.name, "Full Access");
      assert.equal(controls.canAutoApprove, false);
      assert.match(
        logs.join("\n"),
        /warn: Broken session details could not describe session .*: unreadable/,
      );

      // Switching an agent config option keeps the supplement intact.
      const switched = await runtime.setConfigOption(
        created.key,
        "model",
        "smart",
      );
      assert.equal(
        switched.configOptions.find((option) => option.id === "model")?.value,
        "smart",
      );
      assert.equal(
        switched.configOptions.find((option) => option.id === "dsh:permission")
          ?.value,
        "danger-full-access",
      );

      // Re-selecting the current supplement value is a no-op; changing it fails cleanly.
      const same = await runtime.setConfigOption(
        created.key,
        "dsh:permission",
        "danger-full-access",
      );
      assert.equal(
        same.configOptions.find((option) => option.id === "dsh:permission")
          ?.value,
        "danger-full-access",
      );
      await assert.rejects(
        runtime.setConfigOption(created.key, "dsh:permission", "read-only"),
        /cannot be changed over ACP/,
      );

      // Reopening the session runs describeSession again.
      await runtime.closeSession(created.key);
      const reopened = await runtime.openSession(
        "no-modes",
        created.sessionId,
        project,
      );
      assert.equal(reopened.autoApprove, true);
      assert.equal(
        reopened.configOptions.find((option) => option.id === "dsh:permission")
          ?.value,
        "danger-full-access",
      );

      // An agent that already advertises ACP modes hides a supplement permissions option.
      const withModes = await runtime.newSession("mock-a", project);
      assert.equal(
        withModes.configOptions.find(
          (option) => option.id === "dsh:permission",
        ),
        undefined,
      );

      assert.throws(
        () =>
          runtime.extend({
            name: "x",
            agentTypes: ["custom"],
            describeSession: "details",
          } as unknown as AgentExtension),
        /describeSession must be a function/,
      );
    } finally {
      remove();
      broken();
    }
  });

  test("an agent that needs a sign-in asks for it", async () => {
    const runtime = runtimeFor();
    await assert.rejects(
      runtime.listSessions("locked"),
      (error: Error & { code?: string }) => {
        assert.equal(error.code, "not-permitted");
        return true;
      },
    );
    const info = await runtime.authenticate("locked", "mock-login");
    assert.deepEqual(
      info.authMethods.map((method) => method.id),
      ["mock-login"],
    );
    const listed = await runtime.listSessions("locked");
    assert.equal(listed.supported, true);
  });

  test("an agent home whose folder is missing does not start", async () => {
    const runtime = runtimeFor();
    await assert.rejects(runtime.connect("missing"), /does not exist/);
    await assert.rejects(runtime.connect("nope"), /no agent home "nope"/);
  });
});

describe("Agents service", () => {
  test("lists agents and homes for the picker and answers expected states as data", async (t) => {
    const root = mkdtempSync(join(tmpdir(), "codex-deck-agents-service-"));
    const home = join(root, "home");
    mkdirSync(home);
    const harness = await createTestHarness(agentsServer({ version: "test" }), {
      id: AGENTS_PLUGIN_ID,
      builtin: true,
    });
    t.after(async () => {
      await harness.dispose();
      rmSync(root, { recursive: true, force: true });
    });
    assert.deepEqual(
      await harness.service<AgentsServerService>(AGENTS_PLUGIN_ID).origins(),
      [],
      "no agent homes until one is added",
    );
    const settings = {
      homes: [
        {
          id: "mock-work",
          label: "Mock work",
          type: "custom",
          command: process.execPath,
          args: [MOCK_AGENT],
          homeEnv: "MOCK_ACP_HOME",
          path: home,
        },
        {
          id: "locked",
          label: "Locked",
          type: "custom",
          command: process.execPath,
          args: [MOCK_AGENT],
          env: { MOCK_ACP_AUTH: "1" },
        },
        {
          id: "gone",
          label: "Gone",
          type: "custom",
          command: "/no/such/agent",
        },
      ],
    };
    await harness.callExposed(AGENTS_PLUGIN_ID, "saveSettings", { settings });
    await assert.rejects(
      harness.callExposed(AGENTS_PLUGIN_ID, "saveSettings", {
        settings: {
          homes: [
            { id: "x", type: "custom", command: "x", env: { HOME: "/" } },
          ],
        },
      }),
      /never sets HOME/,
    );

    const origins = await harness
      .service<AgentsServerService>(AGENTS_PLUGIN_ID)
      .origins();
    assert.deepEqual(
      origins.map((origin) => [
        origin.id,
        origin.label,
        origin.kind,
        origin.agentId,
        origin.available,
      ]),
      [
        ["agent:mock-work", "Mock work", "agent", "mock-work", true],
        ["agent:locked", "Locked", "agent", "locked", true],
        ["agent:gone", "Gone", "agent", "gone", false],
      ],
    );
    assert.deepEqual(
      await harness.callExposed(AGENTS_PLUGIN_ID, "status", {
        agentId: "gone",
      }),
      { agentId: "gone", state: "down", error: null },
    );
    // `origins` is for Codex Deck's catalog, not for browsers.
    await assert.rejects(
      harness.callExposed(AGENTS_PLUGIN_ID, "origins"),
      /does not expose/,
    );
    await assert.rejects(
      harness.callExposed(AGENTS_PLUGIN_ID, "withConfigHome"),
      /does not expose/,
    );
    const agents = harness.service<AgentsServerService>(AGENTS_PLUGIN_ID);
    assert.equal(
      await agents.withConfigHome!(
        "mock-work",
        async (read) => (await read()).homePath,
      ),
      home,
    );

    const locked = (await harness.callExposed(
      AGENTS_PLUGIN_ID,
      "listSessions",
      { agentId: "locked" },
    )) as AgentSessionList;
    assert.equal(locked.needsSignIn, true);

    const blocked = (await harness.callExposed(AGENTS_PLUGIN_ID, "newSession", {
      agentId: "locked",
      cwd: root,
    })) as { needsSignIn?: boolean; error?: string };
    assert.equal(blocked.needsSignIn, true);
    await harness.callExposed(AGENTS_PLUGIN_ID, "authenticate", {
      agentId: "locked",
      methodId: "mock-login",
    });
    // The method that worked is kept for the home's next start.
    const kept = (await harness.callExposed(AGENTS_PLUGIN_ID, "state")) as {
      settings: AgentsSettings;
    };
    assert.equal(
      kept.settings.homes.find((home) => home.id === "locked")?.authMethod,
      "mock-login",
    );

    const missing = (await harness.callExposed(AGENTS_PLUGIN_ID, "watch", {
      key: sessionKey("mock-work", "nope"),
    })) as AgentWatchResult;
    assert.deepEqual(missing, { missing: true });
    assert.deepEqual(
      await harness.callExposed(AGENTS_PLUGIN_ID, "history", {
        key: sessionKey("mock-work", "nope"),
        before: 10,
      }),
      { missing: true },
    );
  });

  test("a stopped session stays closed and says so until it is opened again", async (t) => {
    const root = mkdtempSync(join(tmpdir(), "codex-deck-agents-stop-"));
    const home = join(root, "home");
    mkdirSync(home);
    const harness = await createTestHarness(agentsServer({ version: "test" }), {
      id: AGENTS_PLUGIN_ID,
      builtin: true,
    });
    t.after(async () => {
      await harness.dispose();
      rmSync(root, { recursive: true, force: true });
    });
    const call = (method: string, params?: unknown) =>
      harness.callExposed(AGENTS_PLUGIN_ID, method, params);
    await call("saveSettings", {
      settings: {
        homes: [
          {
            id: "mock-work",
            label: "Mock work",
            type: "custom",
            command: process.execPath,
            args: [MOCK_AGENT],
            homeEnv: "MOCK_ACP_HOME",
            path: home,
          },
        ],
      },
    });
    const created = (await call("newSession", {
      agentId: "mock-work",
      cwd: root,
    })) as AgentSessionView;
    const openFlag = async () =>
      (
        (await call("listSessions", {
          agentId: "mock-work",
        })) as AgentSessionList
      ).sessions.find((item) => item.sessionId === created.sessionId)?.open;
    assert.equal(await openFlag(), true);

    await call("closeSession", { key: created.key });
    assert.deepEqual(await call("watch", { key: created.key }), {
      missing: true,
      stopped: true,
    });
    assert.notEqual(await openFlag(), true);
    const live = (await call("watchSessions", {
      agentId: "mock-work",
      waitMs: 0,
    })) as AgentSessionsWatch;
    assert.deepEqual(live.sessions, []);

    await call("openSession", {
      agentId: "mock-work",
      sessionId: created.sessionId,
      cwd: root,
    });
    const watched = (await call("watch", {
      key: created.key,
      waitMs: 0,
    })) as AgentWatchResult;
    assert.ok(!("missing" in watched));
    assert.equal(await openFlag(), true);
  });

  test("watch updates merge into the list by sequence", () => {
    const first = mergeMessages(
      [],
      [
        { type: "user", sequence: 1, revision: 1 },
        { type: "assistant", sequence: 2, revision: 2, streaming: true },
      ],
    );
    const next = mergeMessages(first, [
      { type: "assistant", sequence: 2, revision: 3, streaming: false },
      { type: "assistant", sequence: 3, revision: 4 },
    ]);
    assert.deepEqual(
      next.map((message) => [message.sequence, message.revision]),
      [
        [1, 1],
        [2, 3],
        [3, 4],
      ],
    );
  });

  test("a list that starts past the first message merges in place", () => {
    // The newest window (sequences 201, 202), then a change to an earlier
    // message, then the earlier window with an older copy of it.
    const latest = mergeMessages(
      [],
      [
        { type: "user", sequence: 201, revision: 201 },
        { type: "assistant", sequence: 202, revision: 202 },
      ],
    );
    const changed = mergeMessages(latest, [
      { type: "assistant", sequence: 202, revision: 204 },
      { type: "assistant", sequence: 10, revision: 203 },
    ]);
    const full = mergeMessages(changed, [
      { type: "user", sequence: 9, revision: 9 },
      { type: "assistant", sequence: 10, revision: 10 },
    ]);
    assert.deepEqual(
      full.map((message) => [message.sequence, message.revision]),
      [
        [9, 9],
        [10, 203],
        [201, 201],
        [202, 204],
      ],
    );
  });

  test("an action's view keeps the page's place; a new transcript starts over", () => {
    const view = (patch: Partial<AgentSessionView>) =>
      ({
        epoch: "e1",
        revision: 0,
        version: 0,
        reset: false,
        historyStart: 0,
        totalMessages: 0,
        messages: [],
        ...patch,
      }) as AgentSessionView;
    const shown = mergeView(
      view({
        reset: true,
        revision: 50,
        historyStart: 101,
        totalMessages: 150,
        messages: [{ type: "user", sequence: 101, revision: 40 }],
      }),
      view({
        revision: 60,
        totalMessages: 150,
        messages: [{ type: "user", sequence: 1, revision: 1 }],
      }),
    );
    // Backfilled to the start, then an action answers with its own window.
    const backfilled = { ...shown, historyStart: 0 };
    const acted = mergeView(
      backfilled,
      view({
        reset: true,
        revision: 70,
        version: 9,
        historyStart: 101,
        totalMessages: 151,
        messages: [{ type: "assistant", sequence: 151, revision: 70 }],
      }),
    );
    assert.equal(acted.revision, 60);
    assert.equal(acted.version, 9);
    assert.equal(acted.historyStart, 0);
    assert.equal(acted.totalMessages, 151);
    assert.deepEqual(
      acted.messages.map((message) => message.sequence),
      [1, 101, 151],
    );
    const reloaded = mergeView(
      acted,
      view({
        epoch: "e2",
        reset: true,
        revision: 5,
        historyStart: 3,
        totalMessages: 4,
        messages: [{ type: "user", sequence: 3, revision: 5 }],
      }),
    );
    assert.equal(reloaded.historyStart, 3);
    assert.deepEqual(
      reloaded.messages.map((message) => message.sequence),
      [3],
    );
  });

  test("a package plugin adds history for agent homes through the service", async (t) => {
    const root = mkdtempSync(join(tmpdir(), "codex-deck-agents-addition-"));
    const home = join(root, "home");
    const project = join(root, "project");
    mkdirSync(home);
    mkdirSync(project);
    const asked: string[] = [];
    // Package rules: it may inject Agents' service like any other.
    const harness = await createTestHarness(
      {
        inject: [AGENTS_PLUGIN_ID],
        apply(ctx) {
          const agents = ctx.use(AGENTS_PLUGIN_ID) as unknown as {
            extend(extension: unknown, options?: object): () => void;
          };
          agents.extend(
            {
              name: "Package addition",
              agentTypes: ["custom"],
              loadHistory: ({ sessionId }: { sessionId: string }) => {
                asked.push(sessionId);
                return {
                  entries: [
                    {
                      update: {
                        sessionUpdate: "user_message_chunk",
                        content: { type: "text", text: "from the package" },
                      },
                    },
                  ],
                };
              },
            },
            { signal: ctx.signal },
          );
        },
      },
      {
        id: "acme-addition",
        plugins: [
          {
            id: AGENTS_PLUGIN_ID,
            definition: agentsServer({ agentsDir: join(root, "agents") }),
          },
        ],
      },
    );
    t.after(async () => {
      await harness.dispose();
      rmSync(root, { recursive: true, force: true });
    });
    await harness.callExposed(AGENTS_PLUGIN_ID, "saveSettings", {
      settings: {
        homes: [
          {
            id: "resume-only",
            label: "Resume only",
            type: "custom",
            command: process.execPath,
            args: [MOCK_AGENT],
            homeEnv: "MOCK_ACP_HOME",
            path: home,
            env: { MOCK_ACP_NO_LOAD: "1" },
          },
        ],
      },
    });
    await assert.rejects(
      harness.callExposed(AGENTS_PLUGIN_ID, "extend", {}),
      /does not expose extend/,
      "browsers cannot register additions",
    );
    const created = (await harness.callExposed(AGENTS_PLUGIN_ID, "newSession", {
      agentId: "resume-only",
      cwd: project,
    })) as AgentSessionView;
    await harness.callExposed(AGENTS_PLUGIN_ID, "closeSession", {
      key: created.key,
    });
    const opened = (await harness.callExposed(AGENTS_PLUGIN_ID, "openSession", {
      agentId: "resume-only",
      sessionId: created.sessionId,
      cwd: project,
    })) as AgentSessionView;
    assert.deepEqual(asked, [created.sessionId]);
    assert.equal(textOf(opened.messages[0]), "from the package");
    assert.equal(opened.historyNote, null);
  });
});

describe("composer controls", () => {
  function viewWith(
    patch: Partial<
      Pick<AgentSessionView, "modes" | "models" | "configOptions">
    >,
  ): AgentSessionView {
    return {
      modes: { current: null, available: [] },
      models: { current: null, available: [] },
      configOptions: [],
      ...patch,
    } as unknown as AgentSessionView;
  }
  const choice = (id: string, name = id) => ({ id, name, description: null });

  test("draft applies model before checking the model-specific effort, including provider default", async () => {
    const offered = (model: string, effort: string) =>
      viewWith({
        configOptions: [
          {
            id: "route",
            name: "Model",
            description: null,
            type: "select",
            category: "model",
            value: model,
            options: [choice("a"), choice("b")],
          },
          {
            id: "reasoning-" + model,
            name: "Level",
            description: null,
            type: "select",
            category: "thought_level",
            value: effort,
            options:
              model === "a" ? [choice("low")] : [choice("high"), choice("")],
          },
        ],
      });
    const calls: unknown[] = [];
    const view = await applyDraftSelection(
      offered("a", "low"),
      { model: "b", effort: "" },
      async (method, params) => {
        calls.push([method, params]);
        return offered("b", calls.length === 1 ? "high" : "");
      },
    );
    assert.deepEqual(calls, [
      ["setConfigOption", { configId: "route", value: "b" }],
      ["setConfigOption", { configId: "reasoning-b", value: "" }],
    ]);
    await applyDraftSelection(view, { model: "b", effort: "" }, async () =>
      assert.fail("already selected"),
    );
    await assert.rejects(
      applyDraftSelection(view, { effort: "low" }, async () => assert.fail()),
      /unavailable/,
    );
    await assert.rejects(
      applyDraftSelection(view, { model: "missing" }, async () =>
        assert.fail(),
      ),
      /unavailable/,
    );
    await assert.rejects(
      applyDraftSelection(view, { model: "a" }, async () => view),
      /did not confirm/,
    );
    await assert.rejects(
      applyDraftSelection(view, { effort: "high" }, async () => view),
      /did not confirm/,
    );
  });

  test("draft respects the legacy ACP model list", async () => {
    const legacy = (current: string) =>
      viewWith({ models: { current, available: [choice("a"), choice("b")] } });
    await applyDraftSelection(
      legacy("a"),
      { model: "b" },
      async (method, params) => {
        assert.equal(method, "setModel");
        assert.deepEqual(params, { modelId: "b" });
        return legacy("b");
      },
    );
  });

  test("the Plan pill finds the plan and default modes, the pickers their options", () => {
    const controls = sessionControls(
      viewWith({
        modes: {
          current: "acceptEdits",
          available: [
            choice("default", "Default"),
            choice("acceptEdits", "Accept Edits"),
            choice("plan", "Plan Mode"),
          ],
        },
        configOptions: [
          {
            id: "model",
            name: "Model",
            description: null,
            category: "model",
            type: "select",
            value: "a",
            options: [choice("a"), choice("b")],
          },
          {
            id: "reasoning",
            name: "Thinking",
            description: null,
            category: "thought_level",
            type: "select",
            value: "high",
            options: [choice("low"), choice("high")],
          },
          {
            id: "web",
            name: "Web search",
            description: null,
            category: null,
            type: "boolean",
            value: true,
            options: [],
          },
        ],
      }),
    );
    assert.equal(controls.planMode?.id, "plan");
    assert.equal(controls.defaultMode?.id, "default");
    assert.equal(controls.currentMode, "acceptEdits");
    assert.equal(controls.modelOption?.id, "model");
    assert.equal(controls.effortOption?.id, "reasoning");
    assert.deepEqual(
      controls.others.map((option) => option.id),
      ["web"],
    );
  });

  test("a mode config option wins over the older modes list", () => {
    const controls = sessionControls(
      viewWith({
        modes: { current: "x", available: [choice("x")] },
        configOptions: [
          {
            id: "agent-mode",
            name: "Mode",
            description: null,
            category: "mode",
            type: "select",
            value: "build",
            options: [choice("build", "Build"), choice("plan", "Plan")],
          },
        ],
      }),
    );
    assert.equal(controls.modeOption?.id, "agent-mode");
    assert.equal(controls.currentMode, "build");
    assert.equal(controls.planMode?.id, "plan");
    assert.equal(controls.defaultMode?.id, "build");
    assert.equal(controls.others.length, 0);
  });

  test("choice labels drop the option's name and closed defaults", () => {
    assert.equal(choiceLabel("Thinking", "Thinking Max"), "Max");
    assert.equal(choiceLabel("Thinking Level", "Thinking Off"), "Off");
    assert.equal(choiceLabel("Thinking", "Thinking"), "Thinking");
    assert.equal(choiceLabel("Reasoning effort", "High"), "High");
    assert.equal(
      closedChoiceLabel("Reasoning effort", choice("", "Provider default")),
      "Auto",
    );
    assert.equal(
      closedChoiceLabel("Thinking", choice("max", "Thinking Max")),
      "Max",
    );
    assert.equal(modeLabel(choice("default", "Default")), "Ask for approval");
    assert.equal(
      modeLabel(choice("accept-edits", "Accept edits")),
      "Accept edits",
    );
  });

  test("the permission slot: the agent's permission option, its modes, or Codex Deck", () => {
    const copilot = sessionControls(
      viewWith({
        configOptions: [
          {
            id: "mode",
            name: "Mode",
            description: null,
            category: "mode",
            type: "select",
            value:
              "https://agentclientprotocol.com/protocol/session-modes#agent",
            options: [
              choice(
                "https://agentclientprotocol.com/protocol/session-modes#agent",
                "Agent",
              ),
              choice(
                "https://agentclientprotocol.com/protocol/session-modes#plan",
                "Plan",
              ),
            ],
          },
          {
            id: "allow_all",
            name: "Permissions",
            description: null,
            category: "permissions",
            type: "select",
            value: "off",
            options: [choice("off", "Manual"), choice("on", "Allow All")],
          },
        ],
      }),
    );
    assert.equal(copilot.permissionOption?.id, "allow_all");
    assert.equal(copilot.others.length, 0);
    assert.equal(copilot.canAutoApprove, false);
    assert.equal(copilot.defaultMode?.name, "Agent");
    assert.equal(copilot.planMode?.name, "Plan");

    const kimi = sessionControls(
      viewWith({
        modes: {
          current: "auto",
          available: [
            choice("default"),
            choice("plan"),
            choice("yolo", "YOLO"),
          ],
        },
      }),
    );
    assert.equal(kimi.canAutoApprove, false);
    const agy = sessionControls(
      viewWith({
        modes: {
          current: "default",
          available: [
            choice("default", "Default"),
            choice("accept-edits", "Accept edits"),
            choice("auto", "Auto"),
            choice("plan", "Plan"),
          ],
        },
      }),
    );
    assert.equal(agy.canAutoApprove, true);
    const dsh = sessionControls(viewWith({}));
    assert.equal(dsh.modes.length, 0);
    assert.equal(dsh.canAutoApprove, true);
  });

  test("an agent without a plan mode has no Plan pill", () => {
    const controls = sessionControls(
      viewWith({
        modes: { current: "a", available: [choice("a"), choice("b")] },
      }),
    );
    assert.equal(controls.planMode, undefined);
  });

  test("slash commands: the agent's own with a leading slash, then the page's", () => {
    const { list, agent } = agentSlashCommands(
      [
        { name: "compact", description: "Compact", hint: null },
        { name: "skill:review", description: "Review", hint: "what" },
        { name: "compact", description: "Again", hint: null },
        { name: "/status", description: "Agent status", hint: null },
      ],
      [
        { name: "/status", description: "Codex status" },
        { name: "/copy", description: "Copy" },
      ],
    );
    assert.deepEqual(
      list.map((command) => [command.name, command.description]),
      [
        ["/compact", "Compact"],
        ["/skill:review", "Review"],
        ["/status", "Agent status"],
        ["/copy", "Copy"],
      ],
    );
    assert.equal(list[1]?.supportsInlineArgs, true);
    assert.ok(agent.has("/status") && !agent.has("/copy"));
  });
});

test("pushes client-visible session, list, and status events and resolves sessionMedia", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "codex-deck-agents-push-"));
  const home = join(root, "home");
  const project = join(root, "project");
  mkdirSync(home);
  mkdirSync(project);
  const harness = await createTestHarness(
    { apply() {} },
    {
      id: "agents-push-observer",
      plugins: [
        {
          id: AGENTS_PLUGIN_ID,
          definition: agentsServer({ agentsDir: join(root, "agents") }),
        },
      ],
    },
  );
  t.after(async () => {
    await harness.dispose();
    rmSync(root, { recursive: true, force: true });
  });
  await harness.callExposed(AGENTS_PLUGIN_ID, "saveSettings", {
    settings: {
      homes: [
        {
          id: "mock",
          label: "Mock",
          type: "custom",
          command: process.execPath,
          args: [MOCK_AGENT],
          homeEnv: "MOCK_ACP_HOME",
          path: home,
        },
      ],
    },
  });
  const beforeCursor = harness.host.bus.cursor();
  const created = (await harness.callExposed(AGENTS_PLUGIN_ID, "newSession", {
    agentId: "mock",
    cwd: project,
  })) as AgentSessionView;
  const bigBytes = Buffer.alloc(4096, 9);
  await harness.callExposed(AGENTS_PLUGIN_ID, "prompt", {
    key: created.key,
    text: "hello with image",
    images: [{ data: bigBytes.toString("base64"), mimeType: "image/png" }],
  });
  // Wait briefly for the turn to settle and push events to flush.
  const deadline = Date.now() + 5000;
  let names = new Set<string>();
  while (Date.now() < deadline) {
    const recent = harness.host.bus.recent({
      after: beforeCursor,
      clientOnly: true,
    });
    names = new Set(recent.events.map((event) => event.name));
    if (
      names.has(AGENT_STATUS_CHANGED_EVENT) &&
      names.has(AGENT_SESSIONS_CHANGED_EVENT) &&
      names.has(AGENT_SESSION_CHANGED_EVENT)
    )
      break;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  assert.ok(names.has(AGENT_STATUS_CHANGED_EVENT));
  assert.ok(names.has(AGENT_SESSIONS_CHANGED_EVENT));
  assert.ok(names.has(AGENT_SESSION_CHANGED_EVENT));

  const watched = (await harness.callExposed(AGENTS_PLUGIN_ID, "watch", {
    key: created.key,
    epoch: created.epoch,
    revision: -1,
    version: -1,
    waitMs: 0,
  })) as AgentSessionView;
  const imgBlock = watched.messages
    .flatMap((msg) => blocks(msg))
    .find(
      (block) =>
        block.type === "image" &&
        typeof block.image_url === "string" &&
        block.image_url.startsWith("/api/conversation/"),
    );
  assert.ok(imgBlock && typeof imgBlock.image_url === "string");
  const match = /\/media\/([0-9a-f]{32})\?sequence=(\d+)$/.exec(
    imgBlock.image_url,
  );
  assert.ok(match);
  const service = harness.host.services.resolve(AGENTS_PLUGIN_ID, {
    kind: "plugin",
    pluginId: "codex-deck.host",
  }) as {
    sessionMedia: (
      key: string,
      sequence: number,
      hash: string,
    ) => Promise<{ mimeType: string; bytes: Buffer } | undefined>;
  };
  const media = await service.sessionMedia(
    created.key,
    Number(match[2]),
    match[1]!,
  );
  assert.equal(media?.mimeType, "image/png");
  assert.deepEqual(media?.bytes, bigBytes);
});

test("an untitled session is not named by injected context", () => {
  const transcript = new AcpTranscript("t");
  transcript.addUserPrompt("<system-reminder>be careful</system-reminder>");
  transcript.addUserPrompt("fix the login page");
  assert.equal(transcript.firstUserText(), "fix the login page");
});

function gitAgentTest(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-c", "user.email=test@example.org", "-c", "user.name=Test", ...args],
    { cwd, encoding: "utf8" },
  ).trim();
}

test("agent homes support new-session checkout selection and /worktree management in per-agent pools", async (t) => {
  const root = realpathSync(
    mkdtempSync(join(tmpdir(), "codex-deck-agents-wt-")),
  );
  const homeA = join(root, "home-a");
  const homeB = join(root, "home-b");
  const repo = join(root, "repo");
  const sub = join(repo, "pkg");
  mkdirSync(homeA);
  mkdirSync(homeB);
  mkdirSync(sub, { recursive: true });
  writeFileSync(join(sub, "file.txt"), "initial\n");
  gitAgentTest(repo, "init", "-q", "-b", "main");
  gitAgentTest(repo, "config", "core.autocrlf", "false");
  gitAgentTest(repo, "add", ".");
  gitAgentTest(repo, "commit", "-qm", "initial");
  gitAgentTest(repo, "branch", "feature/topic");
  writeFileSync(join(sub, "file.txt"), "second\n");
  gitAgentTest(repo, "commit", "-qam", "second");

  const agentsDir = join(root, "agents");
  const harness = await createTestHarness(
    { apply() {} },
    {
      id: "agents-worktree-test",
      plugins: [
        {
          id: AGENTS_PLUGIN_ID,
          definition: agentsServer({ agentsDir }),
        },
      ],
    },
  );
  t.after(async () => {
    await harness.dispose();
    rmSync(root, { recursive: true, force: true });
  });
  await harness.callExposed(AGENTS_PLUGIN_ID, "saveSettings", {
    settings: {
      homes: [
        {
          id: "mock-a",
          label: "Mock A",
          type: "custom",
          command: process.execPath,
          args: [MOCK_AGENT],
          homeEnv: "MOCK_ACP_HOME",
          path: homeA,
        },
        {
          id: "mock-b",
          label: "Mock B",
          type: "custom",
          command: process.execPath,
          args: [MOCK_AGENT],
          homeEnv: "MOCK_ACP_HOME",
          path: homeB,
        },
      ],
    },
  });

  // 1. New session in a worktree from another branch preserves subfolder & parent repo.
  const wtFeature = (await harness.callExposed(AGENTS_PLUGIN_ID, "newSession", {
    agentId: "mock-a",
    cwd: sub,
    checkout: {
      mode: "worktree",
      ref: "refs/heads/feature/topic",
      includeChanges: false,
    },
  })) as AgentSessionView;
  assert.notEqual(wtFeature.cwd, sub);
  assert.ok(
    wtFeature.cwd.startsWith(join(agentsDir, "mock-a", "worktrees")),
    `expected worktree under agent pool, got ${wtFeature.cwd}`,
  );
  assert.equal(wtFeature.worktreeParent, repo);
  assert.equal(
    readFileSync(join(wtFeature.cwd, "file.txt"), "utf8"),
    "initial\n",
  );

  // 2. Worktree with includeChanges copies local edits without modifying source repo.
  writeFileSync(join(sub, "file.txt"), "uncommitted edit\n");
  writeFileSync(join(sub, "untracked.txt"), "local draft\n");
  const wtWithChanges = (await harness.callExposed(
    AGENTS_PLUGIN_ID,
    "newSession",
    {
      agentId: "mock-a",
      cwd: sub,
      checkout: {
        mode: "worktree",
        ref: "refs/heads/main",
        includeChanges: true,
      },
    },
  )) as AgentSessionView;
  assert.equal(
    readFileSync(join(wtWithChanges.cwd, "file.txt"), "utf8"),
    "uncommitted edit\n",
  );
  assert.equal(
    readFileSync(join(wtWithChanges.cwd, "untracked.txt"), "utf8"),
    "local draft\n",
  );

  // 3. Local branch switch refuses dirty repo, then succeeds on clean repo.
  await assert.rejects(
    harness.callExposed(AGENTS_PLUGIN_ID, "newSession", {
      agentId: "mock-a",
      cwd: sub,
      checkout: {
        mode: "local",
        ref: "refs/heads/feature/topic",
        expectedRef: "refs/heads/main",
      },
    }),
    /Save your local changes or choose Worktree/,
  );
  rmSync(join(sub, "untracked.txt"));
  gitAgentTest(repo, "checkout", "--", ".");
  const localSwitched = (await harness.callExposed(
    AGENTS_PLUGIN_ID,
    "newSession",
    {
      agentId: "mock-a",
      cwd: sub,
      checkout: {
        mode: "local",
        ref: "refs/heads/feature/topic",
        expectedRef: "refs/heads/main",
      },
    },
  )) as AgentSessionView;
  assert.equal(localSwitched.cwd, sub);
  assert.equal(
    gitAgentTest(repo, "symbolic-ref", "HEAD"),
    "refs/heads/feature/topic",
  );

  // 4. startWorktree starts a fresh session in a new checkout from an idle session.
  const started = (await harness.callExposed(
    AGENTS_PLUGIN_ID,
    "startWorktree",
    {
      agentId: "mock-a",
      sessionId: localSwitched.sessionId,
      currentCwd: sub,
    },
  )) as AgentWorktreeStartResult;
  assert.equal(started.mode, "new");
  assert.equal(started.previousSessionId, localSwitched.sessionId);
  assert.ok(
    started.checkout.root.startsWith(join(agentsDir, "mock-a", "worktrees")),
  );
  assert.equal(started.session.cwd, started.checkout.cwd);
  assert.equal(started.session.worktreeParent, repo);

  // 5. listWorktrees isolates per agent home and resolves owners + isCurrent.
  const listA = (await harness.callExposed(AGENTS_PLUGIN_ID, "listWorktrees", {
    agentId: "mock-a",
    sessionId: started.session.sessionId,
    cwd: started.session.cwd,
  })) as CodexWorktreeList;
  assert.equal(listA.root, join(agentsDir, "mock-a", "worktrees"));
  assert.equal(listA.entries.length, 3);
  assert.ok(listA.entries.every((entry) => entry.owner.status === "resumable"));
  assert.equal(listA.entries.filter((entry) => entry.isCurrent).length, 1);
  assert.equal(
    listA.entries.find((entry) => entry.isCurrent)?.ownerThreadId,
    started.session.sessionId,
  );
  // Another agent home sees an empty pool of its own.
  const listB = (await harness.callExposed(AGENTS_PLUGIN_ID, "listWorktrees", {
    agentId: "mock-b",
    cwd: repo,
  })) as CodexWorktreeList;
  assert.equal(listB.root, join(agentsDir, "mock-b", "worktrees"));
  assert.deepEqual(listB.entries, []);

  // 6. removeWorktree blocks deleting the current checkout, succeeds from the main repo.
  await assert.rejects(
    harness.callExposed(AGENTS_PLUGIN_ID, "removeWorktree", {
      agentId: "mock-a",
      sessionId: started.session.sessionId,
      root: started.checkout.root,
      currentCwd: started.session.cwd,
    }),
    /switch to another checkout/,
  );
  const removed = (await harness.callExposed(
    AGENTS_PLUGIN_ID,
    "removeWorktree",
    {
      agentId: "mock-a",
      cwd: repo,
      root: started.checkout.root,
      currentCwd: repo,
    },
  )) as { message: string };
  assert.match(removed.message, /Removed worktree/);
  assert.equal(existsSync(started.checkout.root), false);
});
