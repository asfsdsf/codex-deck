import assert from "node:assert/strict";
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import * as zlib from "node:zlib";
import { createTestHarness } from "../../api/plugins/testing";
import type { ConversationMessage } from "../../api/storage";
import type {
  AgentHistoryEntry,
  AgentSelectOption,
} from "../../builtin-plugins/agents/extensions";
import { sessionControls } from "../../builtin-plugins/agents/controls";
import { agentsServer } from "../../builtin-plugins/agents/server";
import {
  AGENTS_PLUGIN_ID,
  type AgentSessionList,
  type AgentSessionView,
} from "../../builtin-plugins/agents/types";
import { DECK_BUILTIN_PLUGINS } from "../../builtin-plugins/catalog";
import {
  DshHistoryBuilder,
  encodeSegment,
  findSessionFile,
  findSessionFileAsync,
  projectKey,
  readDshHistory,
} from "../../builtin-plugins/dsh-addition/history";
import { DSH_ADDITION_PLUGIN_ID } from "../../builtin-plugins/dsh-addition/manifest";
import { dshChoiceLabels } from "../../builtin-plugins/dsh-addition/models";
import {
  DSH_PERMISSION_OPTION_ID,
  describeDshSession,
  dshPermissionSupplement,
  parseAcpProfilePermission,
  parseCachePermission,
  readLogPermission,
} from "../../builtin-plugins/dsh-addition/permissions";
import {
  describeDshSessions,
  sessionCacheFolder,
} from "../../builtin-plugins/dsh-addition/sessions";
import { dshAdditionServer } from "../../builtin-plugins/dsh-addition/server";

const MOCK_AGENT = resolve("tests/helpers/mock-acp-agent.mjs");
const compress = (zlib as { zstdCompressSync?: (input: Buffer) => Buffer })
  .zstdCompressSync;
const skip = typeof compress !== "function" && "needs Node's zstd";

const T0 = 1_797_000_000_000;

/** A dsh event line. */
function event(
  seq: number,
  type: string,
  data: Record<string, unknown>,
  extra: Record<string, unknown> = {},
): string {
  return JSON.stringify({ type, seq, time: T0 + seq * 1000, data, ...extra });
}

/** The events of one turn as dsh logs them, context and rewrites included. */
function turnEvents(): string[] {
  return [
    event(0, "permission/preset", { preset: "workspace-write" }),
    event(1, "turn/start", { turn: 1 }),
    event(
      2,
      "user/message",
      {
        id: "ctx",
        role: "user",
        content: [{ type: "text", text: "<time>now</time>" }],
        source: { kind: "time-context" },
      },
      { surfaceOp: "append" },
    ),
    event(
      3,
      "user/message",
      {
        id: "u1",
        role: "user",
        content: [
          { type: "text", text: "List the files" },
          {
            type: "image",
            attachment: {
              attachmentId: `sha256:${"a".repeat(64)}`,
              mediaType: "image/png",
              bytes: 4,
            },
          },
        ],
        source: { kind: "user" },
      },
      { surfaceOp: "append" },
    ),
    event(4, "session/title", { title: "Files", messageSeqs: [3] }),
    event(
      5,
      "assistant/message",
      {
        turn: 1,
        step: 1,
        message: {
          id: "m1",
          role: "assistant",
          content: [
            { type: "reasoning", text: "I should run ls." },
            { type: "text", text: "Listing." },
            { type: "tool-call", id: "c1", name: "bash", arguments: "{}" },
          ],
        },
        stream: [],
      },
      { surfaceOp: "append" },
    ),
    event(6, "tool/call", {
      turn: 1,
      step: 1,
      callId: "c1|x",
      name: "bash",
      arguments: '{"command":"ls"}',
    }),
    event(
      7,
      "tool/result",
      {
        turn: 1,
        step: 1,
        message: {
          role: "tool",
          toolCallId: "c1|x",
          content: [{ type: "text", text: "a.txt\nb.txt" }],
        },
      },
      { surfaceOp: "append", sourceEventSeqs: [6] },
    ),
    // Pruning restates the result for the model: not a second result.
    event(8, "compaction/prune", { shadowedSeqs: [7] }),
    event(
      9,
      "tool/result",
      {
        turn: 1,
        step: 1,
        message: {
          role: "tool",
          toolCallId: "c1|x",
          content: [{ type: "text", text: "[pruned]" }],
        },
      },
      { surfaceOp: { op: "replace", startSeq: 7, endSeq: 7 } },
    ),
    event(10, "tool/call", {
      turn: 1,
      step: 2,
      callId: "c2",
      name: "read",
      arguments: "not json",
    }),
    event(11, "turn/end", {
      turn: 1,
      reason: { kind: "aborted", reason: { kind: "user" } },
    }),
    event(12, "turn/start", { turn: 2 }),
    event(
      13,
      "user/message",
      {
        id: "u2",
        role: "user",
        content: [{ type: "text", text: "Try again" }],
        source: { kind: "user", rpcId: "r" },
      },
      { surfaceOp: "append" },
    ),
    event(14, "turn/end", {
      turn: 2,
      reason: { kind: "error", error: { message: "Rate limited", code: "X" } },
    }),
  ];
}

function header(id: string, cwd: string): string {
  return JSON.stringify({
    type: "session",
    version: 4,
    id,
    createdAt: T0,
    cwd,
    isSeeded: false,
    delegationDepth: 0,
  });
}

/** A session log as dsh writes it: a frame per batch, each ending in a newline. */
function writeLog(
  home: string,
  cwd: string,
  id: string,
  batches: string[][],
): string {
  const folder = join(home, "sessions", projectKey(cwd), encodeSegment(id));
  mkdirSync(folder, { recursive: true });
  const path = join(folder, "session.v4.jsonl.zstd");
  writeFileSync(
    path,
    Buffer.concat(
      [[header(id, cwd)], ...batches].map((lines) =>
        compress!(Buffer.from(`${lines.join("\n")}\n`)),
      ),
    ),
  );
  return path;
}

/** A session's projection cache record, as dsh writes it. */
function writeCacheRecord(
  home: string,
  id: string,
  record: {
    cwd: string;
    createdAt: number;
    title?: string | null;
    lastPromptAt?: number | null;
    version?: number;
  },
): void {
  const folder = sessionCacheFolder(home);
  mkdirSync(folder, { recursive: true });
  const row = (val: unknown) => ({ ver: 1, seq: 9, val });
  writeFileSync(
    join(folder, `${id}.json`),
    `${JSON.stringify({
      version: record.version ?? 7,
      record: {
        identity: {
          formatVersion: 4,
          createdAt: record.createdAt,
          cwd: record.cwd,
          isSeeded: false,
          inheritedEventCount: 0,
        },
        rows: {
          title: row(record.title ?? null),
          sessionListMetadata: row({
            blank: record.lastPromptAt == null,
            lastPromptAt: record.lastPromptAt ?? null,
          }),
          plan: row({ active: false }),
        },
      },
    })}\n`,
  );
}

function kinds(entries: AgentHistoryEntry[]): string[] {
  return entries.map((entry) =>
    "update" in entry
      ? entry.update.sessionUpdate
      : "turnEnd" in entry
        ? `end:${entry.turnEnd}`
        : `notice:${entry.notice.title}`,
  );
}

describe("DeepSeek harness addition", () => {
  let root: string;

  before(() => {
    root = mkdtempSync(join(tmpdir(), "codex-deck-dsh-"));
  });
  after(() => rmSync(root, { recursive: true, force: true }));

  test("names folders as dsh does", () => {
    assert.equal(
      projectKey("/Users/zky/Programming/Web/Project/codex-deck"),
      "--Users-zky-Programming-Web-Project-codex-deck--",
    );
    assert.equal(projectKey("/work/C++//x"), "--work-C~002B~002B-x--");
    assert.equal(projectKey("/"), "--root--");
    assert.equal(encodeSegment("session-1a"), "session-1a");
    assert.equal(encodeSegment("a/b~"), "a~002Fb~007E");
    assert.equal(encodeSegment(".."), "~002E~002E");
  });

  test("turns a session log into what dsh's ACP bridge sends", () => {
    const builder = new DshHistoryBuilder(null);
    for (const line of turnEvents()) builder.add(JSON.parse(line));
    assert.deepEqual(kinds(builder.entries), [
      "user_message_chunk",
      "user_message_chunk",
      "session_info_update",
      "agent_thought_chunk",
      "agent_message_chunk",
      "tool_call",
      "tool_call_update",
      "tool_call",
      "tool_call_update",
      "end:cancelled",
      "user_message_chunk",
      "notice:Error",
      "end:end_turn",
    ]);
    const [prompt, image] = builder.entries as {
      update: { content: unknown; messageId: string };
      at: number;
    }[];
    assert.deepEqual(prompt!.update.content, {
      type: "text",
      text: "List the files",
    });
    assert.equal(prompt!.update.messageId, "u1");
    assert.equal(prompt!.at, T0 + 3000);
    // No attachment store here: the image shows as a placeholder.
    assert.deepEqual(image!.update.content, { type: "text", text: "[Image]" });
    const call = builder.entries[5] as { update: Record<string, unknown> };
    assert.deepEqual(call.update, {
      sessionUpdate: "tool_call",
      toolCallId: "c1|x",
      title: "bash",
      kind: "other",
      status: "in_progress",
      rawInput: { command: "ls" },
    });
    const result = builder.entries[6] as { update: Record<string, unknown> };
    assert.deepEqual(result.update.content, [
      { type: "content", content: { type: "text", text: "a.txt\nb.txt" } },
    ]);
    // The call the aborted turn never answered ends with it.
    const unanswered = builder.entries[8] as {
      update: Record<string, unknown>;
    };
    assert.equal(unanswered.update.toolCallId, "c2");
    assert.equal(unanswered.update.status, "failed");
    assert.equal(
      (builder.entries[7] as { update: { rawInput: unknown } }).update.rawInput,
      "not json",
    );
    assert.deepEqual(builder.entries[11], {
      notice: { title: "Error", text: "Rate limited" },
      at: T0 + 14_000,
    });
  });

  test(
    "reads a session's file, its images, and a tail still being written",
    {
      skip,
    },
    async () => {
      const home = join(root, "read-home");
      const project = join(root, "project");
      mkdirSync(project, { recursive: true });
      const sha = "a".repeat(64);
      mkdirSync(join(home, "attachments", "v1", "objects", "aa"), {
        recursive: true,
      });
      writeFileSync(
        join(home, "attachments", "v1", "objects", "aa", sha),
        Buffer.from([1, 2, 3, 4]),
      );
      const events = turnEvents();
      const path = writeLog(home, project, "session-read", [
        events.slice(0, 5),
        events.slice(5),
      ]);
      const request = {
        agentId: "dsh",
        agentType: "dsh",
        sessionId: "session-read",
        cwd: project,
        homePath: home,
        homeEnv: "DSH_HOME",
      };
      const signal = new AbortController().signal;
      const whole = await readDshHistory(request, { signal });
      assert.equal(whole?.note, null);
      assert.equal(whole?.entries.length, 13);
      assert.deepEqual(
        (whole?.entries[1] as { update: { content: unknown } }).update.content,
        { type: "image", data: "AQIDBA==", mimeType: "image/png" },
      );

      // A batch cut short while dsh writes it: the complete ones are shown.
      const next = compress!(
        Buffer.from(
          `${event(15, "turn/start", { turn: 3 })}\n${event(16, "turn/end", { turn: 3, reason: { kind: "completed" } })}\n`,
        ),
      );
      appendFileSync(path, next.subarray(0, next.length - 5));
      const torn = await readDshHistory(request, { signal });
      assert.equal(torn?.entries.length, 13);
      assert.match(torn?.note ?? "", /still being written/);

      // Not a dsh log at all: an error, not a cut-short file.
      const other = join(home, "sessions", projectKey(project), "not-dsh");
      mkdirSync(other, { recursive: true });
      writeFileSync(
        join(other, "session.v4.jsonl.zstd"),
        compress!(Buffer.from('{"type":"other"}\n')),
      );
      await assert.rejects(
        readDshHistory({ ...request, sessionId: "not-dsh" }, { signal }),
        /not a DeepSeek harness session log/,
      );

      // No folder known for the home: nothing to read.
      assert.equal(
        await readDshHistory({ ...request, homePath: null }, { signal }),
        null,
      );
    },
  );

  test(
    "finds a session filed under another folder, and says when it is too old",
    {
      skip,
    },
    async () => {
      const home = join(root, "find-home");
      writeLog(home, "/elsewhere/project", "moved", [turnEvents().slice(0, 4)]);
      assert.match(
        findSessionFile(home, "moved", join(root, "project")).path?.replaceAll(
          "\\",
          "/",
        ) ?? "",
        /--elsewhere-project--\/moved\/session\.v4\.jsonl\.zstd$/,
      );
      const old = join(home, "sessions", "--old--", "aged");
      mkdirSync(old, { recursive: true });
      writeFileSync(join(old, "session.v3.jsonl.zstd"), "");
      assert.deepEqual(findSessionFile(home, "aged", "/old"), {
        path: null,
        olderOnly: true,
      });
      const signal = new AbortController().signal;
      const request = {
        agentId: "dsh",
        agentType: "dsh",
        cwd: "/old",
        homePath: home,
        homeEnv: "DSH_HOME",
      };
      await assert.rejects(
        readDshHistory({ ...request, sessionId: "aged" }, { signal }),
        /older format/,
      );
      await assert.rejects(
        readDshHistory({ ...request, sessionId: "never" }, { signal }),
        /no session file/,
      );
    },
  );

  test("lists sessions with the titles and times dsh keeps in its cache", async () => {
    const home = join(root, "list-home");
    const cwd = join(root, "list-project");
    const request = (
      sessions: { sessionId: string; title?: string; updatedAt?: string }[],
    ) => ({
      agentId: "deepseek",
      agentType: "dsh",
      homePath: home,
      homeEnv: "DSH_HOME",
      sessions: sessions.map((session) => ({
        cwd,
        title: null,
        updatedAt: null,
        ...session,
      })),
    });
    writeCacheRecord(home, "titled", {
      cwd,
      createdAt: T0,
      title: "Fix the build",
      lastPromptAt: T0 + 60_000,
    });
    writeCacheRecord(home, "blank", { cwd, createdAt: T0 + 5000 });
    writeCacheRecord(home, "moved", {
      cwd: join(root, "old-project"),
      createdAt: T0,
      title: "Another lifecycle",
    });
    writeCacheRecord(home, "newer-format", {
      cwd,
      createdAt: T0,
      title: "Unknown version",
      version: 99,
    });
    // A session without a record is timed by its log's last change.
    const log = join(home, "sessions", projectKey(cwd), "moved");
    mkdirSync(log, { recursive: true });
    writeFileSync(join(log, "session.v4.jsonl"), `${header("moved", cwd)}\n`);
    utimesSync(
      join(log, "session.v4.jsonl"),
      (T0 + 90_000) / 1000,
      (T0 + 90_000) / 1000,
    );
    const answer = await describeDshSessions(
      request([
        { sessionId: "titled" },
        { sessionId: "blank" },
        { sessionId: "moved" },
        { sessionId: "newer-format" },
        { sessionId: "missing" },
        { sessionId: "../titled" },
        {
          sessionId: "own",
          title: "The agent's",
          updatedAt: new Date(T0).toISOString(),
        },
      ]),
    );
    assert.deepEqual(answer, {
      titled: { title: "Fix the build", updatedAt: T0 + 60_000 },
      blank: { updatedAt: T0 + 5000 },
      moved: { updatedAt: T0 + 90_000 },
    });
    // A record is read again once it changes.
    writeCacheRecord(home, "titled", {
      cwd,
      createdAt: T0,
      title: "Fix the build and its tests",
      lastPromptAt: T0 + 120_000,
    });
    assert.deepEqual(
      (await describeDshSessions(request([{ sessionId: "titled" }])))?.titled,
      { title: "Fix the build and its tests", updatedAt: T0 + 120_000 },
    );
    assert.equal(
      await describeDshSessions({ ...request([]), homePath: null }),
      null,
    );
  });

  test("names a model several providers serve with its provider", () => {
    const route = (provider: string, model: string) =>
      JSON.stringify([provider, model]);
    const group = (provider: string, name: string, models: string[]) => ({
      group: provider,
      name,
      options: models.map((model) => ({
        value: route(provider, model),
        name: model,
      })),
    });
    // As dsh's ACP bridge lists models: a group per provider.
    const option: AgentSelectOption = {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: route("pxy", "deepseek-v4.1-flash"),
      options: [
        group("zhanlu", "zhanlu", ["zhanlu/glm-5.3"]),
        group("jimizhou", "jimizhou", ["qwen3.8-27b", "deepseek-v4.1-flash"]),
        group("pxy", "PXY Proxy", ["deepseek-v4.1-flash"]),
        group("zky", "", ["DeepSeek-V4.1-Flash "]),
      ],
    };
    assert.deepEqual(dshChoiceLabels(option), {
      [route("jimizhou", "deepseek-v4.1-flash")]: {
        name: "deepseek-v4.1-flash (jimizhou)",
      },
      [route("pxy", "deepseek-v4.1-flash")]: {
        name: "deepseek-v4.1-flash (PXY Proxy)",
      },
      [route("zky", "DeepSeek-V4.1-Flash ")]: {
        name: "DeepSeek-V4.1-Flash (zky)",
      },
    });
    // Nothing repeats, another option, or a list without providers.
    assert.equal(
      dshChoiceLabels({ ...option, options: option.options.slice(0, 2) }),
      null,
    );
    assert.equal(
      dshChoiceLabels({
        ...option,
        id: "reasoning_effort",
        category: "thought_level",
      }),
      null,
    );
    assert.equal(
      dshChoiceLabels({
        ...option,
        options: [
          { value: "a", name: "deepseek-v4.1-flash" },
          { value: "b", name: "deepseek-v4.1-flash" },
        ],
      }),
      null,
    );
  });

  test("is a global built-in that needs Agents", () => {
    const meta = DECK_BUILTIN_PLUGINS.find(
      (plugin) => plugin.manifest.id === DSH_ADDITION_PLUGIN_ID,
    );
    assert.ok(meta);
    assert.equal(meta.scope, "global");
    assert.equal(meta.canDisable, true);
    assert.deepEqual(meta.dependsOn, [AGENTS_PLUGIN_ID]);
    const agents = DECK_BUILTIN_PLUGINS.find(
      (plugin) => plugin.manifest.id === AGENTS_PLUGIN_ID,
    );
    assert.deepEqual(
      meta.manifest.dependencies?.map((dependency) => dependency.uuid),
      [agents?.manifest.uuid],
    );
  });

  test(
    "opens a DeepSeek harness session with its history through the plugin host",
    {
      skip,
    },
    async (t) => {
      // A `dsh` that is the mock agent without session/load, as dsh's ACP
      // profile is.
      const bin = join(root, "bin");
      const home = join(root, "agent-home");
      const project = join(root, "agent-project");
      for (const dir of [bin, home, project, join(home, "profiles", "acp")])
        mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(home, "profiles", "acp", "cordis.patch.yml"),
        [
          "- id: permission",
          '  name: "@deepseek-ai/dsh-permission-presets"',
          "  config:",
          "    presets:",
          "      workspace-write:",
          "        sandbox: workspace-write",
          "        approval: ask",
          "      danger-full-access:",
          "        sandbox: danger-full-access",
          "        approval: never",
          "    defaultPreset: danger-full-access",
          "",
        ].join("\n"),
      );
      const script = join(
        bin,
        process.platform === "win32" ? "dsh.cmd" : "dsh",
      );
      writeFileSync(
        script,
        process.platform === "win32"
          ? '@"' + process.execPath + '" "' + MOCK_AGENT + '" %*\r\n'
          : `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(MOCK_AGENT)} "$@"\n`,
      );
      chmodSync(script, 0o755);
      const path = process.env.PATH;
      process.env.PATH = `${bin}${delimiter}${path ?? ""}`;
      const harness = await createTestHarness(dshAdditionServer(), {
        id: DSH_ADDITION_PLUGIN_ID,
        builtin: true,
        plugins: [
          {
            id: AGENTS_PLUGIN_ID,
            definition: agentsServer({ agentsDir: join(root, "agents") }),
          },
        ],
      });
      t.after(async () => {
        await harness.dispose();
        process.env.PATH = path;
      });
      await harness.callExposed(AGENTS_PLUGIN_ID, "saveSettings", {
        settings: {
          homes: [
            {
              id: "deepseek",
              label: "DeepSeek",
              type: "dsh",
              path: home,
              env: {
                MOCK_ACP_NO_LOAD: "1",
                MOCK_ACP_NO_MODES: "1",
                MOCK_ACP_MODEL_GROUPS: "1",
                MOCK_ACP_LIST_BARE: "1",
              },
            },
          ],
        },
      });
      const created = (await harness.callExposed(
        AGENTS_PLUGIN_ID,
        "newSession",
        { agentId: "deepseek", cwd: project },
      )) as AgentSessionView;
      const models = (view: AgentSessionView) =>
        view.configOptions
          .find((option) => option.id === "model")
          ?.options.map((choice) => choice.name);
      const named = [
        "glm-5.3",
        "deepseek-v4.1-flash (pxy)",
        "deepseek-v4.1-flash (zky)",
      ];
      assert.deepEqual(models(created), named);
      // Before any session log exists, the ACP profile's defaultPreset surfaces Full Access.
      assert.equal(created.autoApprove, true);
      const createdControls = sessionControls(created);
      assert.equal(
        createdControls.permissionOption?.id,
        DSH_PERMISSION_OPTION_ID,
      );
      assert.equal(
        createdControls.permissionOption?.value,
        "danger-full-access",
      );
      assert.equal(
        createdControls.permissionOption?.options[0]?.name,
        "Full Access",
      );
      assert.equal(createdControls.canAutoApprove, false);
      writeLog(home, project, created.sessionId, [turnEvents()]);
      await harness.callExposed(AGENTS_PLUGIN_ID, "closeSession", {
        key: created.key,
      });
      // dsh lists only ids and folders; the title and time come from its cache.
      writeCacheRecord(home, created.sessionId, {
        cwd: project,
        createdAt: T0,
        title: "Files",
        lastPromptAt: T0 + 13_000,
      });
      const list = (await harness.callExposed(
        AGENTS_PLUGIN_ID,
        "listSessions",
        { agentId: "deepseek" },
      )) as AgentSessionList;
      const row = list.sessions.find(
        (session) => session.sessionId === created.sessionId,
      );
      assert.equal(row?.title, "Files");
      assert.equal(row?.updatedAt, new Date(T0 + 13_000).toISOString());
      const opened = (await harness.callExposed(
        AGENTS_PLUGIN_ID,
        "openSession",
        { agentId: "deepseek", sessionId: created.sessionId, cwd: project },
      )) as AgentSessionView;
      assert.equal(opened.historyNote, null);
      assert.equal(opened.title, "Files");
      // The reopened session's log records workspace-write (ask), which overrides the ACP profile fallback.
      assert.equal(opened.autoApprove, false);
      assert.equal(
        opened.configOptions.find(
          (option) => option.id === DSH_PERMISSION_OPTION_ID,
        ),
        undefined,
      );
      assert.equal(sessionControls(opened).canAutoApprove, true);
      const types = opened.messages.map(
        (message: ConversationMessage) => message.type,
      );
      assert.deepEqual(types, [
        "user",
        "reasoning",
        "assistant",
        "assistant",
        "assistant",
        "turn_aborted",
        "user",
        "system_error",
      ]);
      assert.equal(
        opened.messages[0]?.timestamp,
        new Date(T0 + 3000).toISOString(),
      );
      assert.deepEqual(models(opened), named);
      const zky = JSON.stringify(["zky", "deepseek-v4.1-flash"]);
      const switched = (await harness.callExposed(
        AGENTS_PLUGIN_ID,
        "setConfigOption",
        { key: opened.key, configId: "model", value: zky },
      )) as AgentSessionView;
      const model = switched.configOptions.find(
        (option) => option.id === "model",
      );
      assert.equal(model?.value, zky);
      assert.deepEqual(models(switched), named);
    },
  );

  test("tool/result images stay placeholders and large user images keep file paths instead of inline base64", async () => {
    const home = join(root, "large-image-home");
    const bigSha = "b".repeat(64);
    const toolSha = "c".repeat(64);
    mkdirSync(join(home, "attachments", "v1", "objects", "bb"), {
      recursive: true,
    });
    const bigPath = join(home, "attachments", "v1", "objects", "bb", bigSha);
    writeFileSync(bigPath, Buffer.alloc(4096, 5));
    // Intentionally do NOT write `toolSha`: tool/result should never read it.
    const builder = new DshHistoryBuilder(home);
    builder.add(
      JSON.parse(
        event(
          1,
          "user/message",
          {
            id: "u-img",
            role: "user",
            source: { kind: "user" },
            content: [
              {
                type: "image",
                attachment: {
                  attachmentId: `sha256:${bigSha}`,
                  mediaType: "image/png",
                  bytes: 4096,
                },
              },
            ],
          },
          { surfaceOp: "append" },
        ),
      ),
    );
    builder.add(
      JSON.parse(
        event(2, "tool/call", {
          callId: "img-tool",
          name: "screenshot",
          arguments: "{}",
        }),
      ),
    );
    builder.add(
      JSON.parse(
        event(3, "tool/result", {
          message: {
            toolCallId: "img-tool",
            isError: false,
            content: [
              {
                type: "image",
                attachment: {
                  attachmentId: `sha256:${bigSha}`,
                  mediaType: "image/png",
                  bytes: 4096,
                },
              },
              {
                type: "image",
                attachment: {
                  attachmentId: `sha256:${toolSha}`,
                  mediaType: "image/png",
                  bytes: 100,
                },
              },
            ],
          },
        }),
      ),
    );
    assert.deepEqual(
      (builder.entries[0] as { update: { content: unknown } }).update.content,
      {
        type: "image",
        data: "",
        mimeType: "image/png",
        filePath: bigPath,
      },
    );
    const toolUpdate = builder.entries[2] as {
      update: { content: { type: string; content: unknown }[] };
    };
    assert.deepEqual(toolUpdate.update.content, [
      { type: "content", content: { type: "text", text: "[Image]" } },
      { type: "content", content: { type: "text", text: "[Image]" } },
    ]);

    // Async finder locates moved sessions using a shared project directory list.
    const movedDir = join(home, "sessions", "--other-project--", "async-sess");
    mkdirSync(movedDir, { recursive: true });
    writeFileSync(join(movedDir, "session.v4.jsonl"), "");
    let scans = 0;
    const projectDirs = async () => {
      scans += 1;
      return ["--other-project--"];
    };
    const found = await findSessionFileAsync(
      home,
      "async-sess",
      "/missing/cwd",
      projectDirs,
    );
    assert.equal(found.olderOnly, false);
    assert.equal(found.path, join(movedDir, "session.v4.jsonl"));
    assert.equal(scans, 1);
  });

  test(
    "reads DeepSeek harness session permissions from cache, log, and ACP profile fallback",
    { skip },
    async () => {
      const home = join(root, "perm-home");
      const project = join(root, "perm-project");
      mkdirSync(project, { recursive: true });
      mkdirSync(join(home, "profiles", "acp"), { recursive: true });

      // 1. Parse cordis.patch.yml presets, comments, overrides, and dynamic expressions.
      const patchPerm = parseAcpProfilePermission(`
# top comment
- id: sandbox-policy
  config:
    mode: !!js process.env.DSH_PERMISSION_MODE ?? 'workspace-write'
- id: permission
  name: "@deepseek-ai/dsh-permission-presets"
  config:
    presets:
      read-only:
        sandbox: read-only
        approval: ask
      custom-full:
        sandbox: danger-full-access # inline comment
        approval: never
    defaultPreset: custom-full
`);
      assert.deepEqual(patchPerm, {
        preset: "custom-full",
        sandbox: "danger-full-access",
        approval: "never",
      });
      const fullSupplement = dshPermissionSupplement(patchPerm);
      assert.equal(fullSupplement?.autoApprove, true);
      assert.equal(
        fullSupplement?.configOptions?.[0]?.currentValue,
        "danger-full-access",
      );

      // approval: "ask" keeps Codex Deck's interactive Ask/Full Access toggle.
      assert.equal(
        dshPermissionSupplement({
          preset: "workspace-write",
          sandbox: "workspace-write",
          approval: "ask",
        }),
        null,
      );
      assert.equal(
        dshPermissionSupplement({
          preset: "read-only",
          sandbox: "read-only",
          approval: "never",
        })?.configOptions?.[0]?.currentValue,
        "read-only",
      );
      assert.equal(
        dshPermissionSupplement({
          preset: "workspace-write",
          sandbox: "workspace-write",
          approval: "never",
        })?.configOptions?.[0]?.currentValue,
        "workspace-write",
      );

      // 2. Session log events: latest event wins.
      const logPath = writeLog(home, project, "sess-full", [
        [
          event(0, "permission/preset", { preset: "workspace-write" }),
          event(1, "sandbox/mode", { mode: "workspace-write" }),
          event(2, "approval/policy", { policy: "ask" }),
          event(3, "permission/preset", { preset: "danger-full-access" }),
          event(4, "sandbox/mode", { mode: "danger-full-access" }),
          event(5, "approval/policy", { policy: "never" }),
        ],
      ]);
      const fromLog = await readLogPermission(
        logPath,
        new AbortController().signal,
      );
      assert.deepEqual(fromLog, {
        preset: "danger-full-access",
        sandbox: "danger-full-access",
        approval: "never",
      });

      const describedFromLog = await describeDshSession(
        {
          agentId: "dsh",
          agentType: "dsh",
          sessionId: "sess-full",
          cwd: project,
          homePath: home,
          homeEnv: "DSH_HOME",
        },
        { signal: new AbortController().signal },
      );
      assert.equal(describedFromLog?.autoApprove, true);
      assert.equal(
        describedFromLog?.configOptions?.[0]?.id,
        DSH_PERMISSION_OPTION_ID,
      );

      // 3. Projection cache: fresh record with matching cwd is used; stale or mismatched cwd falls back to log.
      const cacheDir = sessionCacheFolder(home);
      mkdirSync(cacheDir, { recursive: true });
      const cacheFile = join(cacheDir, "sess-full.json");
      const makePermCache = (
        cwdValue: string,
        preset: string,
        sandbox: string,
        approval: string,
      ) =>
        JSON.stringify({
          version: 7,
          record: {
            identity: {
              formatVersion: 4,
              createdAt: T0,
              cwd: cwdValue,
              isSeeded: false,
              inheritedEventCount: 0,
            },
            rows: {
              permissions: {
                ver: 2,
                seq: 10,
                val: { preset, sandbox, approval, seeded: false },
              },
              sandboxMode: { ver: 1, seq: 10, val: sandbox },
              approvalState: {
                ver: 1,
                seq: 10,
                val: { policy: approval, turnOpen: false },
              },
            },
          },
        });
      assert.equal(
        parseCachePermission(
          makePermCache("/other/folder", "read-only", "read-only", "never"),
          new Set([project]),
        ),
        null,
      );
      writeFileSync(
        cacheFile,
        makePermCache(project, "read-only", "read-only", "never"),
      );
      // Make cache newer than log -> cache wins.
      const future = new Date(Date.now() + 5000);
      utimesSync(cacheFile, future, future);
      const fromFreshCache = await describeDshSession(
        {
          agentId: "dsh",
          agentType: "dsh",
          sessionId: "sess-full",
          cwd: project,
          homePath: home,
          homeEnv: "DSH_HOME",
        },
        { signal: new AbortController().signal },
      );
      assert.equal(
        fromFreshCache?.configOptions?.[0]?.currentValue,
        "read-only",
      );
      assert.equal(fromFreshCache?.autoApprove, false);

      // Make cache older than log -> log wins (danger-full-access).
      const past = new Date(Date.now() - 60_000);
      utimesSync(cacheFile, past, past);
      const fromNewerLog = await describeDshSession(
        {
          agentId: "dsh",
          agentType: "dsh",
          sessionId: "sess-full",
          cwd: project,
          homePath: home,
          homeEnv: "DSH_HOME",
        },
        { signal: new AbortController().signal },
      );
      assert.equal(
        fromNewerLog?.configOptions?.[0]?.currentValue,
        "danger-full-access",
      );
      assert.equal(fromNewerLog?.autoApprove, true);
    },
  );
});
