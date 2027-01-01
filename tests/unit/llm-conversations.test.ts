import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import { once } from "node:events";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { createServer } from "../../api/server";
import {
  LlmConversations,
  providerHttpRequest,
} from "../../api/llm-conversations";
import { readChatCompletion } from "../../api/llm-completion";
import type { CodexDeckProxyConfig } from "../../api/config";
import { createTempCodexDir } from "./test-utils";

test("chat completions keep visible thinking separate from the answer", async () => {
  const cases = [
    [{ content: "Answer only" }, "", "Answer only"],
    [
      { content: "Final", reasoning_content: "First step" },
      "First step",
      "Final",
    ],
    [
      {
        content: "Final",
        reasoning: "Summary",
        reasoning_details: [{ type: "reasoning.summary", summary: "Summary" }],
      },
      "Summary",
      "Final",
    ],
    [
      {
        content: "Final",
        reasoning_details: [
          { type: "reasoning.encrypted", data: "opaque" },
          { type: "reasoning.summary", summary: "Summary" },
        ],
      },
      "Summary",
      "Final",
    ],
    [
      {
        content: [
          { type: "thinking", thinking: "Considering" },
          { type: "text", text: "Conclusion" },
        ],
      },
      "Considering",
      "Conclusion",
    ],
    [
      { content: "<think>Working through it.</think>\nFinal" },
      "Working through it.",
      "Final",
    ],
    [
      { content: "Example: <think>literal markup</think>" },
      "",
      "Example: <think>literal markup</think>",
    ],
  ] as const;
  for (const [message, thinking, content] of cases) {
    const reply = await readChatCompletion(
      Response.json({ choices: [{ message }] }),
      async () => {},
    );
    assert.deepEqual(reply, { thinking, content });
  }
});

test("stream decoding handles split UTF-8 and reports unfinished replies", async () => {
  const wire =
    ': heartbeat\r\n\r\ndata: {"choices":[{"delta":{"reasoning_content":"café"}}]}\r\n\r\ndata: {"choices":[{"delta":{"content":"Final"}}]}\r\n\r\n';
  const streamed = (suffix: string) => {
    const bytes = new TextEncoder().encode(wire + suffix);
    return new Response(
      new ReadableStream({
        start(controller) {
          for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
          controller.close();
        },
      }),
      { headers: { "Content-Type": "text/event-stream" } },
    );
  };
  const seen: string[] = [];
  assert.deepEqual(
    await readChatCompletion(streamed("data: [DONE]\r\n\r\n"), async (text) => {
      seen.push(text);
    }),
    { thinking: "café", content: "Final" },
  );
  assert.deepEqual(seen, ["café"]);
  await assert.rejects(
    readChatCompletion(streamed(""), async () => {}),
    /Incomplete/,
  );
});

test("direct chat sends completed rounds, persists isolated history and handles concurrent retries", async () => {
  const { rootDir, sessionsDir, cleanup } =
    await createTempCodexDir("deck-direct-chat");
  const requests: {
    path?: string;
    auth?: string;
    body: { model: string; messages: { role: string; content: string }[] };
  }[] = [];
  let finishFirst!: () => void;
  const first = new Promise<void>((resolve) => {
    finishFirst = resolve;
  });
  const upstream = createHttpServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({
      path: req.url,
      auth: req.headers.authorization,
      body: JSON.parse(Buffer.concat(chunks).toString()),
    });
    if (requests.length === 1) await first;
    if (requests.length === 3) {
      res.writeHead(401);
      res.end();
      return;
    }
    res.end(
      JSON.stringify({
        choices: [{ message: { content: "Reply " + requests.length } }],
      }),
    );
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const address = upstream.address();
  assert.ok(address && typeof address === "object");
  const server = createServer({ port: 0, codexDir: rootDir, open: false });
  const root = "/api/codex-homes/providers";
  const post = (path: string, body: unknown) =>
    server.app.request(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  try {
    const input = {
      label: "Example",
      model: "test-model",
      url: "http://127.0.0.1:" + address.port + "/v1",
      apiKey: "mock-key",
    };
    assert.equal(
      (await post(root, { ...input, url: "file:///tmp/example" })).status,
      400,
    );
    const added = await post(root, input);
    assert.equal(added.status, 201);
    const descriptor = await added.json();
    const catalog = await (await server.app.request("/api/codex-homes")).json();
    assert.deepEqual(catalog.homes[1], descriptor);
    assert.equal(JSON.stringify(catalog).includes("mock-key"), false);
    assert.equal(catalog.homes[0].id, "main");
    const providerId = descriptor.id.slice(4);
    const id = randomUUID();
    const path = root + "/" + providerId + "/conversations/" + id;
    const credentials = join(
      rootDir,
      "codex-deck",
      "providers",
      providerId,
      "provider.json",
    );
    if (process.platform !== "win32")
      assert.equal((await stat(credentials)).mode & 0o777, 0o600);
    const send = (
      message: string,
      expectedTurns: number,
      requestId = randomUUID(),
      model?: string,
    ) => post(path, { message, expectedTurns, requestId, model });
    const key = randomUUID();
    for (const images of [
      ["https://example.org/image.png"],
      ["file:///tmp/image"],
      ["data:audio/wav;base64,AAAA"],
      [null],
      [],
    ]) {
      assert.equal(
        (
          await post(path, {
            message: "",
            images,
            expectedTurns: 0,
            requestId: key,
          })
        ).status,
        400,
      );
    }
    assert.deepEqual(
      (await Promise.all([send("Hello", 0, key), send("Hello", 0, key)])).map(
        (r) => r.status,
      ),
      [202, 202],
    );
    assert.equal(
      (
        await post(path, {
          message: "Hello",
          images: ["data:image/png;base64,AA=="],
          expectedTurns: 0,
          requestId: key,
        })
      ).status,
      409,
    );
    assert.equal((await send("Racing writer", 0)).status, 409);
    assert.equal((await send("Too early", 1)).status, 409);
    const activity = async () =>
      (await (await server.app.request("/api/codex-homes/activity")).json())
        .activity;
    const expectIdle = async () => {
      // The atomic rename is visible to another reader just before writeJson
      // returns and the server retires the in-flight request.
      for (let i = 0; i < 100 && (await activity())[descriptor.id]; i++)
        await delay(10);
      assert.equal((await activity())[descriptor.id], undefined);
    };
    assert.deepEqual((await activity())[descriptor.id], {
      open: 1,
      idle: 0,
      running: [id],
      waiting: [],
    });
    const detailed = await server.app.request(
      "/api/codex-homes/activity?details=running",
    );
    assert.deepEqual(
      (await detailed.json()).activity[descriptor.id].runningDetails,
      [{ id, title: "Hello", model: "test-model" }],
    );
    const open = await server.app.request(
      "/api/codex-homes/activity?details=open",
    );
    const summary = (await open.json()).activity[descriptor.id];
    const started = (await new LlmConversations(rootDir).read(providerId, id))
      .turns[0].startedAt;
    assert.deepEqual(summary, {
      open: 1,
      idle: 0,
      running: [id],
      waiting: [],
      openDetails: [
        {
          id,
          title: "Hello",
          model: "test-model",
          status: "running",
          createdAt: started,
          lastUserMessageAt: started,
        },
      ],
    });
    finishFirst();
    const store = new LlmConversations(rootDir);
    async function settled(index: number) {
      for (let attempt = 0; attempt < 200; attempt++) {
        const turn = (await store.read(providerId, id)).turns[index];
        if (turn.assistant || turn.error) return turn;
        await delay(10);
      }
      throw Error("Turn did not settle");
    }
    assert.equal((await settled(0)).assistant, "Reply 1");
    await expectIdle();
    const followupKey = randomUUID();
    assert.equal(
      (await send("Follow up", 1, followupKey, "custom/fast")).status,
      202,
    );
    assert.equal((await settled(1)).model, "custom/fast");
    assert.equal(
      (await send("Follow up", 1, followupKey, "custom/other")).status,
      409,
    );
    assert.deepEqual(requests[1], {
      path: "/v1/chat/completions",
      auth: "Bearer mock-key",
      body: {
        model: "custom/fast",
        stream: true,
        messages: [
          { role: "user", content: "Hello" },
          { role: "assistant", content: "Reply 1" },
          { role: "user", content: "Follow up" },
        ],
      },
    });
    assert.equal((await send("Failure", 2)).status, 202);
    assert.match((await settled(2)).error!, /401/);
    await expectIdle();
    assert.equal((await send("Retry", 3)).status, 202);
    assert.equal((await settled(3)).assistant, "Reply 4");
    assert.equal(requests[3].body.model, "test-model");
    assert.equal(
      requests[3].body.messages.some((m) => m.content === "Failure"),
      false,
    );
    assert.equal((await store.list(providerId))[0].id, id);
    const other = await store.addProvider({ ...input, label: "Other" });
    assert.deepEqual(await store.list(other.id.slice(4)), []);
    assert.equal(
      (await server.app.request(path.replace(providerId, other.id.slice(4))))
        .status,
      404,
    );
    const saved = await readFile(
      join(
        rootDir,
        "codex-deck",
        "providers",
        providerId,
        "conversations",
        id,
        "1.json",
      ),
      "utf8",
    );
    assert.equal(JSON.parse(saved).assistant, "Reply 2");
    const providerPath = root + "/" + providerId;
    // A provider saved before editing shipped has no revision field.
    const oldProvider = JSON.parse(await readFile(credentials, "utf8"));
    delete oldProvider.revision;
    await writeFile(credentials, JSON.stringify(oldProvider));
    const settings = await (await server.app.request(providerPath)).json();
    assert.equal(settings.hasApiKey, true);
    assert.equal(settings.revision, "initial");
    assert.ok(!JSON.stringify(settings).includes("mock-key"));
    const edit = {
      label: "Renamed",
      model: "new-model",
      url: settings.url,
      revision: settings.revision,
    };
    const saves = await Promise.all([
      post(providerPath, edit),
      post(providerPath, edit),
    ]);
    assert.deepEqual(saves.map((r) => r.status).sort(), [200, 409]);
    const updated = await saves.find((r) => r.ok)!.json();
    assert.equal(updated.id, descriptor.id);
    assert.equal((await send("After editing", 4)).status, 202);
    assert.equal((await settled(4)).assistant, "Reply 5");
    assert.equal(requests[4].auth, "Bearer mock-key");
    assert.equal(requests[4].body.model, "new-model");
    assert.equal(
      (
        await post(providerPath, {
          ...edit,
          revision: updated.providerRevision,
          apiKey: "replacement-key",
        })
      ).status,
      200,
    );
    assert.equal(
      JSON.parse(await readFile(credentials, "utf8")).apiKey,
      "replacement-key",
    );
    const rotated = await store.settings(providerId);
    const changedOrigin = await (
      await post(providerPath, {
        ...edit,
        revision: rotated.revision,
        url: "https://example.invalid/v1",
      })
    ).json();
    assert.equal((await store.settings(providerId)).hasApiKey, false);
    const restored = await (
      await post(providerPath, {
        ...edit,
        revision: changedOrigin.providerRevision,
        apiKey: "replacement-key",
      })
    ).json();
    const cleared = await (
      await post(providerPath, {
        ...edit,
        revision: restored.providerRevision,
        apiKey: "",
      })
    ).json();
    assert.equal((await store.settings(providerId)).hasApiKey, false);
    const remove = (revision: string) =>
      server.app.request(providerPath + "?revision=" + revision, {
        method: "DELETE",
      });
    assert.equal((await remove(updated.providerRevision)).status, 409);
    assert.equal((await remove(cleared.providerRevision)).status, 200);
    assert.equal((await server.app.request(providerPath)).status, 404);
    assert.equal((await send("Removed", 5)).status, 404);
    assert.ok(!(await store.providers()).some((p) => p.id === descriptor.id));
    // Its conversations went with it: the whole folder is gone.
    await assert.rejects(store.read(providerId, id), /Conversation not found/);
    assert.deepEqual(
      (await readdir(join(rootDir, "codex-deck", "providers"))).sort(),
      [other.id.slice(4)],
    );
    assert.deepEqual(await readdir(sessionsDir), []);
  } finally {
    finishFirst();
    await server.stop();
    upstream.closeAllConnections();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
    await cleanup();
  }
});

test("providers saved in the first layout move into one folder each", async (t) => {
  const { rootDir, cleanup } = await createTempCodexDir("llm-layout");
  t.after(cleanup);
  const deck = join(rootDir, "codex-deck");
  const kept = randomUUID();
  const orphan = randomUUID();
  const conversation = randomUUID();
  await mkdir(join(deck, "providers"), { recursive: true });
  await writeFile(
    join(deck, "providers", kept + ".json"),
    JSON.stringify({
      label: "Old",
      url: "https://example.invalid/v1/chat/completions",
      model: "m",
    }),
  );
  const turn = (n: number) => ({
    requestId: "r" + n,
    startedAt: 1000 + n,
    user: "Q" + n,
    assistant: "A" + n,
  });
  await mkdir(join(deck, "conversation", kept, conversation), {
    recursive: true,
  });
  await writeFile(
    join(deck, "conversation", kept, conversation, "0.json"),
    JSON.stringify(turn(0)),
  );
  // An interrupted move left one turn in the new place already.
  await mkdir(join(deck, "providers", kept, "conversations", conversation), {
    recursive: true,
  });
  await writeFile(
    join(deck, "providers", kept, "conversations", conversation, "1.json"),
    JSON.stringify(turn(1)),
  );
  // Conversations of a provider removed before stay where they were.
  await mkdir(join(deck, "conversation", orphan, conversation), {
    recursive: true,
  });
  await writeFile(
    join(deck, "conversation", orphan, conversation, "0.json"),
    JSON.stringify(turn(0)),
  );

  const stores = [new LlmConversations(rootDir), new LlmConversations(rootDir)];
  const [first, second] = await Promise.all(
    stores.map((store) => store.providers()),
  );
  assert.deepEqual(
    first.map((provider) => provider.id),
    ["llm:" + kept],
  );
  assert.deepEqual(second, first);
  assert.deepEqual(
    (await stores[0].read(kept, conversation)).turns.map((t) => t.user),
    ["Q0", "Q1"],
  );
  assert.deepEqual((await readdir(join(deck, "providers"))).sort(), [kept]);
  assert.deepEqual((await readdir(join(deck, "providers", kept))).sort(), [
    "conversations",
    "provider.json",
  ]);
  assert.deepEqual(await readdir(join(deck, "conversation")), [orphan]);
});

test("provider requests go through their proxy route and preserve non-streaming payloads", async (t) => {
  let target = "";
  let body = "";
  let authorization = "";
  const proxy = createHttpServer(async (req, res) => {
    target = req.url!;
    authorization = req.headers.authorization!;
    for await (const chunk of req) body += chunk;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end('{"status":"completed"}');
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  t.after(() => new Promise<void>((resolve) => proxy.close(() => resolve())));
  const address = proxy.address();
  assert.ok(address && typeof address === "object");
  const result = await providerHttpRequest(
    {
      url: "http://provider.invalid/v1/responses",
      headers: {
        Authorization: "Bearer mock-only",
        "Content-Type": "application/json",
      },
      body: { stream: false, model: "mock" },
    },
    {
      httpProxy: `http://127.0.0.1:${address.port}`,
      noProxy: "unrelated.test",
    },
  );
  assert.equal(result.status, 200);
  assert.equal(result.body, '{"status":"completed"}');
  assert.equal(target, "http://provider.invalid/v1/responses");
  assert.equal(authorization, "Bearer mock-only");
  assert.deepEqual(JSON.parse(body), { stream: false, model: "mock" });
});

test("provider requests reject credentials in URLs and abort without exposing secrets", async () => {
  assert.throws(
    () => providerHttpRequest({ url: "https://user:secret@example.test" }),
    /without credentials/,
  );
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(
    providerHttpRequest(
      {
        url: "http://provider.invalid/responses",
        headers: { Authorization: "Bearer mock-never-exposed" },
      },
      undefined,
      abort.signal,
    ),
    (error: Error) => !error.message.includes("mock-never-exposed"),
  );
});

test("provider requests stop reading a reply larger than 4 MiB", async (t) => {
  const server = createHttpServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end("x".repeat(4 * 1024 * 1024 + 1));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  await assert.rejects(
    providerHttpRequest({ url: `http://127.0.0.1:${address.port}/v1` }),
    /Provider network request failed/,
  );
});

test("each chat provider reaches its server through its own proxy setting", async (t) => {
  const { rootDir, cleanup } = await createTempCodexDir("deck-provider-proxy");
  const seen: string[] = [];
  // Each server answers as the provider itself, so a proxy that forwards a
  // request answers it too.
  const serve = async (name: string) => {
    const server = createHttpServer(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      seen.push(`${name} ${req.url}`);
      res.writeHead(200, { "Content-Type": "application/json" });
      if (req.url!.endsWith("/models")) {
        res.end(JSON.stringify({ data: [{ id: name + "-model" }] }));
        return;
      }
      const content = JSON.parse(raw).response_format
        ? JSON.stringify({ via: name })
        : "Reply from " + name;
      res.end(
        JSON.stringify({
          choices: [{ finish_reason: "stop", message: { content } }],
        }),
      );
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    t.after(
      () => new Promise<void>((resolve) => server.close(() => resolve())),
    );
    return address.port;
  };
  const [mainPort, customPort, upstreamPort] = await Promise.all([
    serve("main"),
    serve("custom"),
    serve("upstream"),
  ]);
  t.after(cleanup);
  // The main Codex home's opt-out leaves the shared proxy available.
  let mainProxy: CodexDeckProxyConfig = {
    httpProxy: `http://127.0.0.1:${mainPort}`,
    disabledForHome: true,
  };
  const store = new LlmConversations(rootDir, { mainProxy: () => mainProxy });
  const unreachable = "http://provider.invalid/v1";
  const base = { label: "Provider", model: "test-model", url: unreachable };
  const viaMain = await store.addProvider(base);
  const viaCustom = await store.addProvider({
    ...base,
    proxyMode: "custom",
    proxyUrl: `127.0.0.1:${customPort}`,
  });
  const direct = await store.addProvider({
    ...base,
    url: `http://127.0.0.1:${upstreamPort}/v1`,
    proxyMode: "off",
  });

  for (const [provider, name] of [
    [viaMain, "main"],
    [viaCustom, "custom"],
    [direct, "upstream"],
  ] as const) {
    const id = provider.id.slice(4);
    assert.deepEqual(
      (await store.listModels(id)).map((model) => model.id),
      [name + "-model"],
    );
    assert.equal(
      await store.translate({
        providerId: provider.id,
        instructions: "",
        text: "Hello",
      }),
      "Reply from " + name,
    );
    assert.deepEqual(
      await store.completeForPlugin(
        {
          providerId: provider.id,
          instructions: "",
          prompt: "Hello",
          schema: { type: "object" },
        },
        new AbortController().signal,
      ),
      { status: 200, content: JSON.stringify({ via: name }) },
    );
    const conversation = randomUUID();
    await store.send(id, conversation, {
      message: "Hello",
      requestId: randomUUID(),
      expectedTurns: 0,
    });
    let turn = (await store.read(id, conversation)).turns[0];
    for (let attempt = 0; !turn.assistant && !turn.error && attempt < 200; ) {
      await delay(10);
      attempt++;
      turn = (await store.read(id, conversation)).turns[0];
    }
    assert.equal(turn.assistant, "Reply from " + name);
  }
  // The two proxies were asked for the unreachable host; the provider set
  // to no proxy was reached directly, not through Main settings' proxy.
  const paths = ["/models", "/chat/completions", "/chat/completions"];
  assert.deepEqual(
    seen.sort(),
    [
      ...[...paths, "/chat/completions"].map(
        (path) => `custom ${unreachable}${path}`,
      ),
      ...[...paths, "/chat/completions"].map(
        (path) => `main ${unreachable}${path}`,
      ),
      ...[...paths, "/chat/completions"].map((path) => `upstream /v1${path}`),
    ].sort(),
  );

  // A change to Main settings' proxy applies from the next request.
  mainProxy = { httpProxy: `http://127.0.0.1:${upstreamPort}` };
  seen.length = 0;
  assert.deepEqual(
    (await store.listModels(viaMain.id.slice(4))).map((model) => model.id),
    ["upstream-model"],
  );
  assert.deepEqual(seen, [`upstream ${unreachable}/models`]);

  const customId = viaCustom.id.slice(4);
  const custom = await store.settings(customId);
  assert.equal(custom.proxyMode, "custom");
  assert.equal(custom.proxyUrl, `http://127.0.0.1:${customPort}`);
  const main = await store.settings(viaMain.id.slice(4));
  assert.equal(main.proxyMode, "main");
  assert.equal("proxyUrl" in main, false);
  // A client that does not send the proxy setting keeps the saved one.
  const kept = await store.updateProvider(customId, {
    ...base,
    label: "Renamed",
    revision: custom.revision,
  });
  assert.equal((await store.settings(customId)).proxyMode, "custom");
  await store.updateProvider(customId, {
    ...base,
    proxyMode: "main",
    proxyUrl: "http://ignored.test:1",
    revision: kept.providerRevision,
  });
  const saved = JSON.parse(
    await readFile(
      join(rootDir, "codex-deck", "providers", customId, "provider.json"),
      "utf8",
    ),
  );
  assert.equal("proxyMode" in saved || "proxyUrl" in saved, false);
  for (const invalid of [
    { proxyMode: "custom", proxyUrl: "" },
    { proxyMode: "custom", proxyUrl: "ftp://127.0.0.1:21" },
    { proxyMode: "custom", proxyUrl: "http://" },
    { proxyMode: "sometimes" },
  ])
    await assert.rejects(
      store.addProvider({ ...base, ...invalid } as never),
      (error: { status?: number }) => error.status === 400,
    );
});
