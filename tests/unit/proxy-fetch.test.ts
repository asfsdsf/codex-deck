import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import test from "node:test";
import { getGlobalDispatcher, MockAgent, setGlobalDispatcher } from "undici";
import {
  codexProxyEnvironment,
  proxyConfigFromEnvironment,
} from "../../api/codex-proxy";
import { createProxyFetch } from "../../api/plugins/fetch";
import { proxiedFetch } from "../../api/proxy-fetch";

const PROXY_VARIABLES = [
  "HTTP_PROXY",
  "http_proxy",
  "HTTPS_PROXY",
  "https_proxy",
  "NO_PROXY",
  "no_proxy",
];

async function recordingServer(name: string, seen: string[]) {
  const server = createServer((req, res) => {
    seen.push(`${name} ${req.url}`);
    res.end("ok");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return { server, port: address.port };
}

function close(server: Server) {
  return new Promise<void>((resolve) => server.close(() => resolve()));
}

test("No proxy bypasses configured and global proxies for model and plugin requests", async (t) => {
  const seen: string[] = [];
  const upstream = await recordingServer("upstream", seen);
  t.after(() => close(upstream.server));
  const base = "http://127.0.0.1:" + upstream.port;
  const proxy = { disabledForHome: true, httpProxy: "http://127.0.0.1:9" };
  const original = getGlobalDispatcher();
  const blocked = new MockAgent();
  blocked.disableNetConnect();
  setGlobalDispatcher(blocked);
  t.after(async () => {
    setGlobalDispatcher(original);
    await blocked.close();
  });

  const route = proxyConfigFromEnvironment(codexProxyEnvironment(proxy));
  await (await proxiedFetch(route, base + "/models")).text();
  const fetchPlugin = createProxyFetch(() => proxy)();
  await (await fetchPlugin(base + "/plugin")).text();
  await (await fetchPlugin(new Request(base + "/native"))).text();
  assert.deepEqual(seen, [
    "upstream /models",
    "upstream /plugin",
    "upstream /native",
  ]);
});

test("proxied fetch uses only the route's proxies, never inherited variables", async (t) => {
  const seen: string[] = [];
  const proxy = await recordingServer("proxy", seen);
  const upstream = await recordingServer("upstream", seen);
  const saved = Object.fromEntries(
    PROXY_VARIABLES.map((name) => [name, process.env[name]]),
  );
  // Variables the daemon inherited: a dead proxy, and NO_PROXY for the
  // upstream. A route must never pick up either.
  for (const name of PROXY_VARIABLES)
    process.env[name] = /no_proxy/i.test(name)
      ? "127.0.0.1,localhost"
      : "http://127.0.0.1:9";
  t.after(async () => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await Promise.all([close(proxy.server), close(upstream.server)]);
  });
  const target = (path: string) => `http://127.0.0.1:${upstream.port}${path}`;
  const proxyUrl = `http://127.0.0.1:${proxy.port}`;

  const fetchText = async (...args: Parameters<typeof proxiedFetch>) =>
    (await proxiedFetch(...args)).text();
  assert.equal(await fetchText({ httpProxy: proxyUrl }, target("/a")), "ok");
  assert.equal(await fetchText({ httpsProxy: proxyUrl }, target("/b")), "ok");
  assert.equal(
    await fetchText(
      { httpProxy: proxyUrl, noProxy: "127.0.0.1" },
      target("/c"),
    ),
    "ok",
  );
  assert.equal(await fetchText("direct", target("/d")), "ok");
  // A proxy written without a scheme is HTTP.
  assert.equal(
    await fetchText({ httpProxy: `127.0.0.1:${proxy.port}` }, target("/e")),
    "ok",
  );
  assert.deepEqual(seen, [
    // An HTTP request through an HTTP proxy is forwarded, not tunneled.
    `proxy ${target("/a")}`,
    // An HTTPS-only route sends plain HTTP directly.
    "upstream /b",
    "upstream /c",
    "upstream /d",
    `proxy ${target("/e")}`,
  ]);
});
