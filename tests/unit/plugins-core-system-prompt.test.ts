import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type {
  CoreDeps,
  CoreProcessInput,
  SystemPromptBase,
  SystemPromptService,
} from "../../api/plugins/core/types";
import { PluginError } from "../../api/plugins/errors";
import { createTestHarness, type TestHarness } from "../../api/plugins/testing";
import { coreBuiltin } from "../../builtin-plugins/core/server";

const CALLER = "prompt.allocator";
const BASE = "You are Codex, a coding agent.";

function deps(overrides: Partial<CoreDeps> = {}): CoreDeps {
  return {
    readSession: async (threadId) => {
      throw new PluginError("not-found", `No thread ${threadId}.`);
    },
    listSessions: async () => [],
    sendMessage: async () => ({ turnId: null }),
    compactThread: async () => ({ turnId: null }),
    isRunner: () => true,
    isToggleOn: async () => false,
    veto: async () => null,
    publish: () => {},
    homes: () => [],
    codexClientForHome: () => {
      throw new Error("Not used by these tests.");
    },
    llm: {
      providers: async () => [],
      complete: async () => ({ status: 200 }),
    },
    codexFacade: () => ({}),
    ...overrides,
  };
}

type Reply = (input: CoreProcessInput) => Promise<{ stdout: string }>;

interface World {
  home: string;
  harness: TestHarness;
  prompts: SystemPromptService;
  calls: CoreProcessInput[];
  /** How the fake CLI answers each `codex debug <command>`. */
  replies: { "prompt-input"?: Reply; models?: Reply };
}

async function world(
  t: test.TestContext,
  options: { timeoutMs?: number; config?: string } = {},
): Promise<World> {
  const home = await mkdtemp(join(tmpdir(), "plugins-core-system-prompt-"));
  if (options.config !== undefined)
    await writeFile(join(home, "config.toml"), options.config);
  const calls: CoreProcessInput[] = [];
  const replies: World["replies"] = {};
  const builtin = coreBuiltin(
    deps({
      cli: {
        codexPath: () => "/opt/codex/bin/codex",
        env: () => ({ HTTPS_PROXY: "http://proxy.test:8080" }),
        timeoutMs: options.timeoutMs,
        run: async (input) => {
          calls.push(input);
          const reply = replies[input.args[1] as keyof World["replies"]];
          if (!reply) throw new Error(`unexpected codex ${input.args[1]}`);
          return reply(input);
        },
      },
    }),
  );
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
    home,
    harness,
    prompts: harness.service<SystemPromptService>("systemPrompt", CALLER),
    calls,
    replies,
  };
}

/** `codex debug prompt-input` output for a model that records its base instructions. */
function promptInput(text = BASE) {
  return JSON.stringify([
    {
      type: "message",
      role: "developer",
      content: [{ type: "input_text", text }],
      internal_chat_message_metadata_passthrough: {
        content_item_kinds: ["model.base_instructions"],
      },
    },
    {
      type: "message",
      role: "user",
      content: [{ type: "input_text", text: "." }],
    },
  ]);
}

async function rollout(
  home: string,
  day: string,
  name: string,
  base: unknown,
): Promise<void> {
  const directory = join(home, "sessions", ...day.split("/"));
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, name),
    `${JSON.stringify({
      type: "session_meta",
      payload: { id: name, base_instructions: base },
    })}\n${JSON.stringify({ type: "turn_context", payload: {} })}\n`,
  );
}

async function rejectsWith(promise: Promise<unknown>, code: string) {
  await assert.rejects(promise, (error: unknown) => {
    assert.equal((error as { code?: string }).code, code);
    return true;
  });
}

test("base renders the base instructions with the Codex CLI of the home", async (t) => {
  const w = await world(t, {
    config: 'model = "gpt-test" # default\n[profiles.fast]\nmodel = "other"\n',
  });
  w.replies["prompt-input"] = async () => ({ stdout: promptInput() });

  const result = await w.prompts.base();
  assert.deepEqual(result, {
    text: BASE,
    model: "gpt-test",
    source: "cli",
  } satisfies SystemPromptBase);
  assert.equal(w.calls.length, 1);
  const [call] = w.calls;
  assert.equal(call.command, "/opt/codex/bin/codex");
  assert.deepEqual(call.args, [
    "debug",
    "prompt-input",
    "-c",
    'model="gpt-test"',
    ".",
  ]);
  assert.equal(call.env.CODEX_HOME, w.home);
  assert.equal(call.env.HTTPS_PROXY, "http://proxy.test:8080");
  // A missing cwd runs the command in the home.
  assert.equal(call.cwd, w.home);
  assert.equal(call.signal.aborted, false);

  const project = join(w.home, "project");
  await mkdir(project);
  const explicit = await w.prompts.base({ model: "gpt-other", cwd: project });
  assert.equal(explicit.model, "gpt-other");
  assert.equal(w.calls[1].cwd, project);
  assert.deepEqual(w.calls[1].args.slice(2, 4), ["-c", 'model="gpt-other"']);

  // Browsers may call it.
  const browser = (await w.harness.callExposed("systemPrompt", "base", {
    model: "gpt-test",
  })) as SystemPromptBase;
  assert.equal(browser.text, BASE);

  await rejectsWith(w.prompts.base({ model: "bad model" }), "invalid-input");
  await rejectsWith(w.prompts.base({ cwd: 42 as never }), "invalid-input");
});

test("base is cached per model until config.toml changes", async (t) => {
  const w = await world(t, { config: 'model = "gpt-test"\n' });
  let version = 0;
  w.replies["prompt-input"] = async () => ({
    stdout: promptInput(`${BASE} v${++version}`),
  });

  const first = await w.prompts.base();
  const second = await w.prompts.base({ model: "gpt-test" });
  assert.equal(first.text, `${BASE} v1`);
  assert.deepEqual(second, first);
  assert.equal(w.calls.length, 1);

  // Concurrent callers share one CLI run.
  const [a, b] = await Promise.all([
    w.prompts.base({ model: "gpt-new" }),
    w.prompts.base({ model: "gpt-new" }),
  ]);
  assert.equal(a.text, b.text);
  assert.equal(w.calls.length, 2);

  // A config change invalidates the cache.
  const later = new Date(Date.now() + 60_000);
  await utimes(join(w.home, "config.toml"), later, later);
  const third = await w.prompts.base();
  assert.equal(w.calls.length, 3);
  assert.notEqual(third.text, first.text);
});

test("base falls back to the newest rollout recorded from the model's catalog", async (t) => {
  const w = await world(t);
  w.replies["prompt-input"] = async () => {
    throw new Error("error: unrecognized subcommand 'prompt-input'");
  };
  w.replies.models = async () => {
    throw new Error("should not be needed");
  };
  await rollout(w.home, "2026/11/27", "rollout-2026-11-27T09-00-00-a.jsonl", {
    text: "Old base.",
    provenance: { type: "model", model: "gpt-test" },
  });
  // Newer, but replaced by a plugin or recorded for another model.
  await rollout(w.home, "2026/11/28", "rollout-2026-11-28T09-00-00-b.jsonl", {
    text: "Replaced base.",
    provenance: { type: "override" },
  });
  await rollout(w.home, "2026/11/28", "rollout-2026-11-28T10-00-00-c.jsonl", {
    text: "Other model.",
    provenance: { type: "model", model: "gpt-other" },
  });

  const result = await w.prompts.base({ model: "gpt-test" });
  assert.deepEqual(result, {
    text: "Old base.",
    model: "gpt-test",
    source: "rollout",
  });
  assert.deepEqual(
    w.calls.map((call) => call.args[1]),
    ["prompt-input"],
  );

  // Without a model, the newest catalog-recorded rollout wins.
  const any = await w.prompts.base();
  assert.deepEqual(any, {
    text: "Other model.",
    model: "gpt-other",
    source: "rollout",
  });
});

test("base uses the model catalog when nothing else has the instructions", async (t) => {
  const w = await world(t);
  w.replies["prompt-input"] = async () => ({ stdout: "[]" });
  w.replies.models = async () => ({
    stdout: JSON.stringify({
      models: [
        {
          slug: "gpt-template",
          base_instructions: "Hello {{name}}",
          model_messages: { instructions_variables: { name: "x" } },
        },
        { slug: "gpt-test", base_instructions: "Catalog base." },
      ],
    }),
  });
  assert.deepEqual(await w.prompts.base({ model: "gpt-test" }), {
    text: "Catalog base.",
    model: "gpt-test",
    source: "cli",
  });
  await rejectsWith(w.prompts.base({ model: "gpt-template" }), "not-found");
  await rejectsWith(w.prompts.base({ model: "gpt-unknown" }), "not-found");

  w.replies["prompt-input"] = async () => {
    throw new Error("codex: command not found");
  };
  w.replies.models = async () => ({ stdout: "not json" });
  await rejectsWith(w.prompts.base({ model: "gpt-failing" }), "upstream");
});

test("a hanging CLI times out with the timeout code and is killed", async (t) => {
  const w = await world(t, { timeoutMs: 50 });
  const signals: AbortSignal[] = [];
  const hang: (input: CoreProcessInput) => Promise<{ stdout: string }> = (
    input,
  ) => {
    signals.push(input.signal);
    // Ignores the signal on purpose: the core must still give up.
    return new Promise(() => {});
  };
  w.replies["prompt-input"] = hang;
  w.replies.models = hang;

  const started = Date.now();
  await assert.rejects(w.prompts.base({ model: "gpt-test" }), (error) => {
    assert.equal((error as PluginError).code, "timeout");
    assert.match((error as Error).message, /prompt-input did not finish/);
    return true;
  });
  assert.ok(Date.now() - started < 5000);
  // The process was told to stop, and the catalog command was not tried.
  assert.equal(signals.length, 1);
  assert.equal(signals[0].aborted, true);

  // A rollout still answers when the CLI hangs.
  await rollout(w.home, "2026/11/28", "rollout-2026-11-28T09-00-00-a.jsonl", {
    text: "Recorded base.",
    provenance: { type: "model", model: "gpt-test" },
  });
  const recovered = await w.prompts.base({ model: "gpt-test" });
  assert.equal(recovered.source, "rollout");
});
