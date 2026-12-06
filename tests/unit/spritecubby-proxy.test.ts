import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { WebSocket, WebSocketServer } from "ws";
import {
  createOfficeProxy,
  type OfficeProxyTarget,
} from "../../builtin-plugins/spritecubby/proxy";

async function fixture(t: test.TestContext) {
  const seen: Array<{
    url: string;
    headers: http.IncomingHttpHeaders;
    body: Buffer;
  }> = [];
  const upstream = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = Buffer.concat(chunks);
    seen.push({ url: req.url!, headers: req.headers, body });
    if (req.url?.includes("redirect")) {
      res.writeHead(302, {
        location: "/spritecubby/?town=one",
        "set-cookie": "sc_token=secret; Path=/",
      });
      res.end();
    } else if (req.method === "HEAD") {
      res.writeHead(200, { "content-length": 123 });
      res.end();
    } else {
      res.writeHead(201, {
        "content-type": "application/octet-stream",
        "set-cookie": "sc_token=secret; Path=/",
        "content-length": body.length,
      });
      res.end(body);
    }
  });
  const wss = new WebSocketServer({ noServer: true });
  upstream.on("upgrade", (req, socket, head) => {
    seen.push({ url: req.url!, headers: req.headers, body: Buffer.alloc(0) });
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.send("ready");
      ws.on("message", (data, binary) => ws.send(data, { binary }));
    });
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const upstreamPort = (upstream.address() as AddressInfo).port;
  let target: OfficeProxyTarget | null = {
    port: upstreamPort,
    token: "office-secret",
  };
  let enabled = true;
  const proxy = createOfficeProxy({
    target: async () => target,
    enabled: () => enabled,
  });
  const app = new Hono();
  proxy.register(app);
  app.get("/api/health", (c) => c.text("deck"));
  const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
  proxy.attach(server);
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t.after(async () => {
    proxy.close();
    for (const ws of wss.clients) ws.terminate();
    await Promise.all([
      new Promise<void>((r) => wss.close(() => r())),
      new Promise<void>((r) => {
        upstream.close(() => r());
        upstream.closeAllConnections();
      }),
      new Promise<void>((r) => {
        server.close(() => r());
        (server as http.Server).closeAllConnections();
      }),
    ]);
  });
  return {
    base,
    seen,
    target: (value: OfficeProxyTarget | null) => {
      target = value;
    },
    disable: () => {
      enabled = false;
    },
    upstreamPort,
  };
}

test("office HTTP proxy streams binary bodies, preserves paths, and keeps credentials internal", async (t) => {
  const f = await fixture(t);
  const bytes = Buffer.alloc(256 * 1024);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 256;
  const response = await fetch(
    `${f.base}/spritecubby/api/towns/a%20b/import?value=x%2Fy&token=untrusted`,
    {
      method: "POST",
      body: bytes,
      headers: {
        origin: f.base,
        cookie: "deck-secret=private",
        authorization: "Basic private",
        "content-type": "application/octet-stream",
        "x-forwarded-host": "evil.example",
      },
    },
  );
  assert.equal(response.status, 201);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  assert.equal(response.headers.get("set-cookie"), null);
  assert.equal(
    f.seen[0].url,
    "/spritecubby/api/towns/a%20b/import?value=x%2Fy",
  );
  assert.deepEqual(f.seen[0].body, bytes);
  assert.equal(f.seen[0].headers.authorization, "Bearer office-secret");
  assert.equal(f.seen[0].headers.cookie, undefined);
  assert.equal(f.seen[0].headers["x-forwarded-host"], undefined);
  assert.equal(await (await fetch(`${f.base}/api/health`)).text(), "deck");
  const redirect = await fetch(`${f.base}/spritecubby/redirect`, {
    redirect: "manual",
  });
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get("location"), "/spritecubby/?town=one");
  assert.equal(
    (await fetch(`${f.base}/spritecubby`, { redirect: "manual" })).headers.get(
      "location",
    ),
    "/spritecubby/",
  );
  const head = await fetch(`${f.base}/spritecubby/file`, { method: "HEAD" });
  assert.equal(head.headers.get("content-length"), "123");
  assert.equal(await head.text(), "");
});

test("office proxy refuses foreign origins and unavailable or disabled offices", async (t) => {
  const f = await fixture(t);
  assert.equal(
    (
      await fetch(`${f.base}/spritecubby/api/settings`, {
        method: "POST",
        headers: { origin: "https://evil.example" },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await fetch(`${f.base}/spritecubby/`, {
        headers: { "sec-fetch-site": "cross-site" },
      })
    ).status,
    403,
  );
  assert.equal(f.seen.length, 0);
  f.target(null);
  assert.equal((await fetch(`${f.base}/spritecubby/`)).status, 503);
  f.target({ port: f.upstreamPort, token: "new-token-after-restart" });
  assert.equal((await fetch(`${f.base}/spritecubby/`)).status, 201);
  assert.equal(
    f.seen[0].headers.authorization,
    "Bearer new-token-after-restart",
  );
  f.disable();
  assert.equal((await fetch(`${f.base}/spritecubby/`)).status, 503);
});

test("office WebSocket tunnels initial frames and binary messages, with origin checks", async (t) => {
  const f = await fixture(t);
  const ws = new WebSocket(
    `${f.base.replace("http:", "ws:")}/spritecubby/ws?town=two&patches=1`,
    { origin: f.base, headers: { cookie: "deck=private" } },
  );
  const initial = once(ws, "message");
  await once(ws, "open");
  assert.equal(String((await initial)[0]), "ready");
  const reply = once(ws, "message");
  ws.send(Buffer.from([0, 255, 1, 128]));
  assert.deepEqual((await reply)[0], Buffer.from([0, 255, 1, 128]));
  assert.equal(f.seen[0].url, "/spritecubby/ws?town=two&patches=1");
  assert.equal(f.seen[0].headers.authorization, "Bearer office-secret");
  assert.equal(f.seen[0].headers.cookie, undefined);
  ws.close();
  await once(ws, "close");
  const rejected = new WebSocket(
    `${f.base.replace("http:", "ws:")}/spritecubby/ws`,
    { origin: "https://evil.example" },
  );
  rejected.on("error", () => {});
  const [, response] = await once(rejected, "unexpected-response");
  assert.equal(response.statusCode, 403);
  response.resume();
  rejected.terminate();
});

test(
  "unhandled WebSocket upgrades close instead of leaving a socket open",
  { timeout: 5000 },
  async (t) => {
    const f = await fixture(t);
    const ws = new WebSocket(`${f.base.replace("http:", "ws:")}/unhandled`);
    const [error] = await once(ws, "error");
    assert.match(error.message, /socket hang up/);
  },
);
