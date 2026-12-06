import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  expandTranslationCommand,
  setMacOSTranslationBackendForTests,
  translateText,
  TranslationUnavailableError,
} from "../../builtin-plugins/translation/translation";
import { DEFAULT_TRANSLATION_PROMPT } from "../../api/translation-settings";

test("expandTranslationCommand substitutes shell-escaped values", () => {
  const expanded = expandTranslationCommand(
    "translate_cmd $PROMPT $INPUT_LANG $OUTPUT_LANG",
    { prompt: "hello world", inputLang: "en", outputLang: "zh" },
  );
  assert.equal(expanded, "translate_cmd 'hello world' 'en' 'zh'");
});

test("expandTranslationCommand escapes single quotes and supports ${} forms", () => {
  const expanded = expandTranslationCommand(
    "cmd ${PROMPT} ${INPUT_LANG} ${OUTPUT_LANG}",
    { prompt: "it's a test", inputLang: "en", outputLang: "zh" },
  );
  assert.equal(expanded, "cmd 'it'\\''s a test' 'en' 'zh'");
});

test("translateText runs the configured command and returns stdout", async () => {
  const translated = await translateText({
    text: "hello world",
    inputLang: "en",
    outputLang: "zh",
    command: "printf '%s' $PROMPT",
    platform: "linux",
  });
  assert.equal(translated, "hello world");
});

test(
  "translateText publishes accumulated stdout before the command exits",
  { timeout: 5000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "translation-stream-"));
    const gate = join(directory, "continue");
    t.after(() => rm(directory, { recursive: true, force: true }));
    const chunks: string[] = [];
    let first!: () => void;
    const received = new Promise<void>((resolve) => {
      first = resolve;
    });
    let finished = false;
    const result = translateText({
      text: gate,
      inputLang: "en",
      outputLang: "zh",
      command:
        "printf '你好'; while [ ! -f $PROMPT ]; do sleep 0.01; done; printf '世界\\n'",
      onProgress: (text) => {
        chunks.push(text);
        first();
      },
    }).then((text) => {
      finished = true;
      return text;
    });
    try {
      await received;
      assert.equal(finished, false);
      assert.equal(chunks[0], "你好");
    } finally {
      await writeFile(gate, "");
    }
    assert.equal(await result, "你好世界");
    assert.equal(chunks.at(-1), "你好世界\n");
  },
);

test("translateText preserves spaces, quotes, and newlines in the prompt", async () => {
  const text = 'it\'s a "test"\nwith a second line  and  spaces';
  const translated = await translateText({
    text,
    inputLang: "en",
    outputLang: "zh",
    command: "printf '%s' $PROMPT",
    platform: "linux",
  });
  assert.equal(translated, text);
});

test("translateText substitutes input and output languages", async () => {
  const translated = await translateText({
    text: "ignored",
    inputLang: "en",
    outputLang: "zh",
    command: "printf '%s>%s' $INPUT_LANG $OUTPUT_LANG",
    platform: "linux",
  });
  assert.equal(translated, "en>zh");
});

test("translateText rejects when the command exits non-zero", async () => {
  await assert.rejects(
    translateText({
      text: "hello",
      inputLang: "en",
      outputLang: "zh",
      command: "echo boom >&2; exit 3",
      platform: "linux",
    }),
    /boom/,
  );
});

test("translateText rejects when the command prints nothing", async () => {
  await assert.rejects(
    translateText({
      text: "hello",
      inputLang: "en",
      outputLang: "zh",
      command: "true",
      platform: "linux",
    }),
    /no output/,
  );
});

test("translateText rejects empty text", async () => {
  await assert.rejects(
    translateText({
      text: "   ",
      inputLang: "en",
      outputLang: "zh",
      command: "printf '%s' $PROMPT",
      platform: "linux",
    }),
    /non-empty/,
  );
});

test("translateText is unavailable without a command on non-macOS platforms", async () => {
  await assert.rejects(
    translateText({
      text: "hello",
      inputLang: "en",
      outputLang: "zh",
      platform: "linux",
    }),
    (error: unknown) => {
      assert.ok(error instanceof TranslationUnavailableError);
      return true;
    },
  );
});

test("translateText sends each chunk to the chosen chat provider with the prompt", async () => {
  const calls: { providerId: string; instructions: string; text: string }[] =
    [];
  const progress: string[] = [];
  const translated = await translateText({
    text: "hello",
    inputLang: "en",
    outputLang: "zh",
    backend: "provider",
    // A command is kept but not used once a provider is chosen.
    command: "printf command",
    provider: "llm:provider",
    prompt: "Translate.",
    platform: "linux",
    translateWithProvider: async ({ onProgress, ...input }) => {
      calls.push(input as (typeof calls)[number]);
      onProgress?.("你");
      return "你好";
    },
    onProgress: (text) => progress.push(text),
  });
  assert.equal(translated, "你好");
  assert.deepEqual(calls, [
    {
      providerId: "llm:provider",
      instructions: "Translate.",
      text: "hello",
      signal: undefined,
    },
  ]);
  assert.deepEqual(progress, ["你"]);

  // A blank prompt uses the default one.
  await translateText({
    text: "hello",
    inputLang: "en",
    outputLang: "zh",
    backend: "provider",
    provider: "llm:provider",
    prompt: "  ",
    translateWithProvider: async (input) => {
      assert.equal(input.instructions, DEFAULT_TRANSLATION_PROMPT);
      return "ok";
    },
  });
});

test("translateText reports a chosen backend that is not set up", async () => {
  const unavailable = (error: unknown) =>
    error instanceof TranslationUnavailableError;
  const base = { text: "hello", inputLang: "en", outputLang: "zh" };
  await assert.rejects(
    translateText({ ...base, backend: "command", command: " " }),
    (error) =>
      unavailable(error) && /translation_command is empty/.test(`${error}`),
  );
  await assert.rejects(
    translateText({
      ...base,
      backend: "provider",
      translateWithProvider: async () => "unused",
    }),
    (error) => unavailable(error) && /none is chosen/.test(`${error}`),
  );
  await assert.rejects(
    translateText({ ...base, backend: "provider", provider: "llm:provider" }),
    unavailable,
  );
  // macOS built-in ignores a configured command when it is chosen.
  await assert.rejects(
    translateText({
      ...base,
      backend: "macos",
      command: "printf command",
      platform: "linux",
    }),
    (error) => unavailable(error) && /Settings → Translation/.test(`${error}`),
  );
});

test("macOS translation rebuilds a cached helper removed from the temp directory", async (t) => {
  let binaryExists = false;
  let compileCount = 0;
  setMacOSTranslationBackendForTests({
    binaryExists: () => binaryExists,
    compileBinary: async () => {
      compileCount += 1;
      binaryExists = true;
      return "/tmp/codex-deck-translate-test";
    },
    runProcess: async () => ({ stdout: "translated", stderr: "" }),
  });
  t.after(() => setMacOSTranslationBackendForTests(null));

  const options = {
    text: "hello",
    inputLang: "en",
    outputLang: "zh",
    platform: "darwin" as const,
  };
  assert.equal(await translateText(options), "translated");
  binaryExists = false;
  assert.equal(await translateText(options), "translated");
  assert.equal(compileCount, 2);
});

test("macOS translation retries when the helper disappears before spawn", async (t) => {
  let compileCount = 0;
  let runCount = 0;
  setMacOSTranslationBackendForTests({
    binaryExists: () => true,
    compileBinary: async () => {
      compileCount += 1;
      return "/tmp/codex-deck-translate-test";
    },
    runProcess: async () => {
      runCount += 1;
      if (runCount === 1) {
        const error = new Error("spawn helper ENOENT") as NodeJS.ErrnoException;
        error.code = "ENOENT";
        throw error;
      }
      return { stdout: "translated", stderr: "" };
    },
  });
  t.after(() => setMacOSTranslationBackendForTests(null));

  assert.equal(
    await translateText({
      text: "hello",
      inputLang: "en",
      outputLang: "zh",
      platform: "darwin",
    }),
    "translated",
  );
  assert.equal(compileCount, 2);
  assert.equal(runCount, 2);
});

test("macOS receives bounded chunks while the caller receives the complete long translation", async (t) => {
  const chunks: string[] = [];
  const updates: string[] = [];
  const text = `# Codex conversation\n\n${"Unicode 中文 😀 and the full original paragraph.\n\n".repeat(5000)}End.\n`;
  assert.ok(text.length > 200_000);
  setMacOSTranslationBackendForTests({
    binaryExists: () => true,
    compileBinary: async () => "/tmp/codex-deck-translate-test",
    runProcess: async (_file, _args, options) => {
      assert.ok(options.input!.length <= 16_000);
      chunks.push(options.input!);
      options.onStdout?.(options.input!);
      return { stdout: options.input!, stderr: "" };
    },
  });
  t.after(() => setMacOSTranslationBackendForTests(null));
  const translated = await translateText({
    text,
    inputLang: "en",
    outputLang: "zh",
    platform: "darwin",
    onProgress: (value) => updates.push(value),
  });
  assert.ok(chunks.length > 1);
  assert.equal(translated, text);
  assert.equal(updates.at(-1), text);
});
