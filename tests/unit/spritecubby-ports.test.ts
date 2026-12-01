import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createTestHarness } from "../../api/plugins/testing";
import {
  choosePort,
  portFree,
  stopOffice,
} from "../../builtin-plugins/spritecubby/office";
import { spritecubbyServer } from "../../builtin-plugins/spritecubby/server";
import {
  SPRITECUBBY_PLUGIN_ID,
  type SpriteCubbyState,
} from "../../builtin-plugins/spritecubby/types";

/*
 * Which ports the office may take. A port another process listens on, on
 * the office's own address or on one that would shadow it for this
 * machine's clients, is taken; a fixed port that is taken is refused
 * rather than started on.
 */

/**
 * Listen on an ephemeral port of `host`; null if this machine cannot.
 * Connections are dropped at once, so closing never waits.
 */
function hold(host: string): Promise<Server | null> {
  return new Promise((resolve) => {
    const server = createServer((socket) => socket.destroy());
    server.once("error", () => resolve(null));
    server.listen(0, host, () => resolve(server));
  });
}

function portOf(server: Server): number {
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return address.port;
}

function close(server: Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

test("a port held on the IPv4 wildcard address is taken for 127.0.0.1", async (t) => {
  const holder = await hold("0.0.0.0");
  assert.ok(holder);
  t.after(() => close(holder));
  const port = portOf(holder);
  assert.equal(await portFree(port, "127.0.0.1"), false);
  assert.notEqual(await choosePort(port, "127.0.0.1"), port);
});

test("a port held on the IPv6 wildcard address is taken for 127.0.0.1", async (t) => {
  const holder = await hold("::");
  if (!holder) return t.skip("this machine has no IPv6");
  t.after(() => close(holder));
  assert.equal(await portFree(portOf(holder), "127.0.0.1"), false);
});

test("a port held on 127.0.0.1 is taken for the wildcard address", async (t) => {
  const holder = await hold("127.0.0.1");
  assert.ok(holder);
  t.after(() => close(holder));
  assert.equal(await portFree(portOf(holder), "0.0.0.0"), false);
});

test("a port nothing listens on is free on 127.0.0.1 and the wildcard address", async () => {
  const probe = await hold("127.0.0.1");
  assert.ok(probe);
  const port = portOf(probe);
  await close(probe);
  assert.equal(await portFree(port, "127.0.0.1"), true);
  assert.equal(await portFree(port, "0.0.0.0"), true);
  assert.equal(await choosePort(port, "127.0.0.1"), port);
});

/** A stand-in SpriteCubby: answers the office's health check on --host:--port. */
const STAND_IN_OFFICE = `
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
const args = process.argv.slice(2);
const arg = (name) => args[args.indexOf(name) + 1];
const port = Number(arg("--port"));
const dataDir = arg("--data-dir");
const server = createServer((request, response) => {
  response.setHeader("content-type", "application/json");
  if (request.url === "/api/health")
    return response.end(JSON.stringify({ ok: true, version: "1.0.0", embed: true }));
  if (request.url === "/api/towns/default/plugins/api")
    return response.end(JSON.stringify({ features: ["embed", "providers.override"] }));
  if (request.url?.startsWith("/api/towns/default/plugins")) return response.end("{}");
  response.statusCode = 404;
  response.end("{}");
});
server.listen(port, arg("--host"), () =>
  writeFileSync(join(dataDir, "server.json"), JSON.stringify({ port, pid: process.pid })),
);
`;

test(
  "the runner refuses a fixed port that is taken, and starts on it once it is free",
  { timeout: 120_000 },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), "spritecubby-ports-"));
    const pids = new Set<number>();
    t.after(async () => {
      for (const pid of pids) await stopOffice(pid);
      rmSync(root, { recursive: true, force: true });
    });

    const sourceDir = join(root, "spritecubby");
    mkdirSync(join(sourceDir, "dist", "server"), { recursive: true });
    mkdirSync(join(sourceDir, "dist", "web"), { recursive: true });
    writeFileSync(
      join(sourceDir, "package.json"),
      JSON.stringify({ name: "spritecubby", version: "1.0.0", type: "module" }),
    );
    writeFileSync(
      join(sourceDir, "dist", "server", "index.js"),
      STAND_IN_OFFICE,
    );
    writeFileSync(
      join(sourceDir, "dist", "web", "index.html"),
      "<!doctype html><title>office</title>",
    );

    const holder = await hold("127.0.0.1");
    assert.ok(holder);
    let held = true;
    t.after(() => (held ? close(holder) : undefined));
    const port = portOf(holder);

    const harness = await createTestHarness(
      spritecubbyServer({ deckUrl: () => null, bindHost: () => "127.0.0.1" }),
      { id: SPRITECUBBY_PLUGIN_ID, builtin: true },
    );
    t.after(() => harness.dispose());
    const call = <T>(method: string, params?: unknown) =>
      harness.callExposed(SPRITECUBBY_PLUGIN_ID, method, params) as Promise<T>;
    const waitFor = async (
      what: string,
      predicate: (state: SpriteCubbyState) => boolean,
    ): Promise<SpriteCubbyState> => {
      const deadline = Date.now() + 60_000;
      let last: SpriteCubbyState | null = null;
      while (Date.now() < deadline) {
        last = await call<SpriteCubbyState>("state");
        if (last.status.pid) pids.add(last.status.pid);
        if (predicate(last)) return last;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error(
        `Timed out waiting for ${what}: ${JSON.stringify(last?.status, null, 2)}`,
      );
    };

    await call("saveSettings", {
      settings: {
        source: { kind: "path", path: sourceDir },
        dataDir: join(root, "office"),
        port,
        network: "local",
        autoStart: true,
        bridgeCodex: false,
      },
    });

    const refused = await waitFor(
      "the office to fail",
      (s) => s.status.phase === "failed",
    );
    assert.match(refused.status.message, new RegExp(`Port ${port} is in use`));
    assert.equal(refused.status.pid, null);
    assert.equal(
      refused.status.log.some((line) => line.startsWith("$ spritecubby")),
      false,
      "no office process was started",
    );

    await close(holder);
    held = false;
    await call("control", { action: "start" });
    const running = await waitFor(
      "the office to start",
      (s) => s.status.phase === "running",
    );
    assert.equal(running.status.port, port);
    const health = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(
      ((await health.json()) as { version: string }).version,
      "1.0.0",
    );

    await call("control", { action: "stop" });
    await waitFor("the office to stop", (s) => s.status.phase === "stopped");
  },
);
