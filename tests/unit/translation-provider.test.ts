import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createServer } from "../../api/server";
import { LlmConversations } from "../../api/llm-conversations";
import type { TranslateTextProgress } from "../../api/storage";
import { DEFAULT_TRANSLATION_PROMPT } from "../../api/translation-settings";

const ROUTES = "/api/plugins/codex-deck.translation/routes";

interface UpstreamRequest {
  auth?: string;
  body: {
    model: string;
    stream: boolean;
    messages: { role: string; content: string }[];
  };
}

async function readProgress(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  until: (progress: TranslateTextProgress) => boolean,
) {
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const chunk = await reader.read();
    assert.equal(chunk.done, false, "stream ended before expected progress");
    buffer += decoder.decode(chunk.value, { stream: true });
    let boundary: number;
    while ((boundary = buffer.indexOf("\n\n")) >= 0) {
      const event = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const data = event.split("\n").find((line) => line.startsWith("data: "));
      if (data) {
        const progress = JSON.parse(data.slice(6)) as TranslateTextProgress;
        if (until(progress)) return progress;
      }
    }
  }
}

test(
  "a home runtime translates with a main-home chat provider, streams the reply without thinking, and keeps no history",
  { timeout: 15_000 },
  async () => {
    const root = await mkdtemp(
      join(tmpdir(), "codex-deck-provider-translation-"),
    );
    const mainHome = join(root, "main");
    const workHome = join(root, "work");
    const mainPath = join(mainHome, "codex-deck", "config.toml");
    const workPath = join(workHome, "codex-deck", "config.toml");
    await mkdir(join(mainHome, "codex-deck"), { recursive: true });
    await mkdir(join(workHome, "codex-deck"), { recursive: true });

    const requests: UpstreamRequest[] = [];
    // While set, the upstream holds the rest of its reply.
    let hold: Promise<void> | null = null;
    let status = 200;
    const upstream = createHttpServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      requests.push({ auth: req.headers.authorization, body });
      if (status !== 200) {
        res.writeHead(status);
        res.end();
        return;
      }
      const delta = (content: string, finish?: string) =>
        `data: ${JSON.stringify({
          choices: [
            { index: 0, delta: { content }, finish_reason: finish ?? null },
          ],
        })}\n\n`;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(delta("<think>Detect the language.</think>"));
      res.write(delta("你好"));
      if (hold) await hold;
      res.write(delta("，世界", "stop"));
      res.end("data: [DONE]\n\n");
    });
    upstream.listen(0, "127.0.0.1");
    await once(upstream, "listening");
    const address = upstream.address();
    assert.ok(address && typeof address === "object");

    // Chat providers live in the main home.
    const provider = await new LlmConversations(mainHome).addProvider({
      label: "Translator",
      url: `http://127.0.0.1:${address.port}/v1`,
      model: "translate-mini",
      apiKey: "mock-key",
    });
    // Without translation_backend, a chosen provider selects the backend.
    await writeFile(mainPath, `translation_provider = "${provider.id}"\n`);

    // Serves the work home the way a forked home runtime does.
    const server = createServer({
      port: 0,
      codexDir: workHome,
      conversationHoverCodexHome: mainHome,
      open: false,
    });
    const translate = (body: Record<string, unknown>) =>
      server.app.request(`${ROUTES}/translate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    try {
      await server.initialize();

      const response = await translate({ text: "Hello, world" });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { translatedText: "你好，世界" });
      assert.deepEqual(requests.at(-1), {
        auth: "Bearer mock-key",
        body: {
          model: "translate-mini",
          stream: true,
          messages: [
            { role: "system", content: DEFAULT_TRANSLATION_PROMPT },
            { role: "user", content: "Hello, world" },
          ],
        },
      });

      // Streamed jobs publish the reply so far, without the thinking.
      let release!: () => void;
      hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      const initial = (await (
        await translate({ text: "Hello, world", stream: true })
      ).json()) as TranslateTextProgress;
      const reader = (
        await server.app.request(
          `${ROUTES}/translations/${initial.translationId}/stream`,
        )
      ).body!.getReader();
      try {
        const partial = await readProgress(
          reader,
          (progress) => progress.translatedText === "你好",
        );
        assert.equal(partial.done, false);
        release();
        const final = await readProgress(reader, (progress) => progress.done);
        assert.equal(final.translatedText, "你好，世界");
        assert.equal(final.error, undefined);
      } finally {
        release();
        hold = null;
        await reader.cancel();
      }

      // The home's own prompt replaces the default; the provider still
      // comes from Main settings.
      await writeFile(
        workPath,
        'translation_prompt = "Translate into French."\n',
      );
      await translate({ text: "Hello" });
      assert.equal(
        requests.at(-1)?.body.messages[0]?.content,
        "Translate into French.",
      );

      // A home that chooses another backend no longer uses the provider.
      const count = requests.length;
      await writeFile(
        workPath,
        'translation_backend = "command"\ntranslation_command = "printf work"\n',
      );
      assert.deepEqual(await (await translate({ text: "Hello" })).json(), {
        translatedText: "work",
      });
      assert.equal(requests.length, count);
      await writeFile(workPath, "");

      // Provider errors reach the caller without secrets.
      status = 401;
      const failed = await translate({ text: "Hello" });
      assert.equal(failed.status, 500);
      const { error } = (await failed.json()) as { error: string };
      assert.match(error, /HTTP 401/);
      assert.doesNotMatch(error, /mock-key/);
      status = 200;

      await writeFile(
        mainPath,
        `translation_backend = "provider"\ntranslation_provider = "llm:${randomUUID()}"\n`,
      );
      const missing = await translate({ text: "Hello" });
      assert.match(
        ((await missing.json()) as { error: string }).error,
        /no longer exists/,
      );
      await writeFile(mainPath, 'translation_backend = "provider"\n');
      const unchosen = await translate({ text: "Hello" });
      assert.equal(unchosen.status, 503);

      // Translations are not saved as provider conversations.
      await assert.rejects(
        readdir(join(mainHome, "codex-deck", "conversation")),
        { code: "ENOENT" },
      );
    } finally {
      await server.stop();
      upstream.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);
