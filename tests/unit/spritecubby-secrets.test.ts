import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createPluginSecrets } from "../../api/plugins/secrets";
import { createTestHarness } from "../../api/plugins/testing";
import { stopOffice } from "../../builtin-plugins/spritecubby/office";
import {
  newSecret,
  spritecubbyServer,
} from "../../builtin-plugins/spritecubby/server";
import {
  SPRITECUBBY_PLUGIN_ID,
  type OfficeEmbedInfo,
  type SpriteCubbyState,
} from "../../builtin-plugins/spritecubby/types";

/*
 * The office takes its access token and embed key as `--token <value>` and
 * `--embed-key <value>`, and SpriteCubby reads a value that starts with "-"
 * as a missing one and exits. New secrets never start with "-", and a saved
 * one that does is replaced when the office starts, so a home that got one
 * can start its office again.
 */

test("new secrets never start with a dash", () => {
  // base64url text starts with "-" once in 64; 20 000 draws all miss it
  // with odds of about e^-312.
  for (let i = 0; i < 20_000; i++) {
    const value = newSecret();
    assert.ok(!value.startsWith("-"), `secret ${value} starts with "-"`);
    assert.match(value, /^[A-Za-z0-9_-]{32}$/);
  }
});

/** A port nothing listens on, away from the office's default range. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

/**
 * A stand-in SpriteCubby: reads its flags the way SpriteCubby does (a value
 * that starts with "-" is missing), records what it was given, and answers
 * the office's health check on --host:--port.
 */
const STAND_IN_OFFICE = `
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
const args = process.argv.slice(2);
const flag = (name) => {
  const value = args[args.indexOf(name) + 1];
  if (!value || value.startsWith("-")) {
    console.error(name + " expects a value");
    process.exit(1);
  }
  return value;
};
const port = Number(flag("--port"));
const host = flag("--host");
const dataDir = flag("--data-dir");
const token = flag("--token");
const embedKey = flag("--embed-key");
writeFileSync(join(dataDir, "flags.json"), JSON.stringify({ token, embedKey }));
const server = createServer((request, response) => {
  response.setHeader("content-type", "application/json");
  if (request.headers.authorization !== "Bearer " + token) {
    response.statusCode = 401;
    return response.end(JSON.stringify({ error: "wrong token" }));
  }
  if (request.url === "/api/health")
    return response.end(JSON.stringify({ ok: true, version: "1.0.0", embed: true, basePath: "/spritecubby/" }));
  if (request.url === "/api/towns/default/plugins/api")
    return response.end(JSON.stringify({ features: ["embed", "providers.override"] }));
  if (request.url?.startsWith("/api/towns/default/plugins")) return response.end("{}");
  response.statusCode = 404;
  response.end("{}");
});
server.listen(port, host, () =>
  writeFileSync(join(dataDir, "server.json"), JSON.stringify({ port, pid: process.pid })),
);
`;

test(
  "a saved office token or embed key that starts with a dash is replaced when the office starts, and kept after that",
  { timeout: 120_000 },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), "spritecubby-secrets-"));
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

    // Keys an earlier Codex Deck saved, which SpriteCubby cannot take as flags.
    const secrets = createPluginSecrets(
      join(
        harness.host.dataRootOf(SPRITECUBBY_PLUGIN_ID),
        SPRITECUBBY_PLUGIN_ID,
        "secrets.json",
      ),
    );
    await secrets.set("office-token", "-savedOfficeTokenThatStartsWithADash");
    await secrets.set("embed-key", "-savedEmbedKeyThatStartsWithADash");

    const dataDir = join(root, "office");
    await call("saveSettings", {
      settings: {
        source: { kind: "path", path: sourceDir },
        dataDir,
        port: await freePort(),
        network: "local",
        autoStart: true,
        bridgeCodex: false,
      },
    });

    const running = await waitFor(
      "the office to start",
      (s) => s.status.phase === "running" || s.status.phase === "failed",
    );
    assert.equal(
      running.status.phase,
      "running",
      `the office started: ${running.status.message}\n${running.status.log.join("\n")}`,
    );

    const token = await secrets.get("office-token");
    const embedKey = await secrets.get("embed-key");
    assert.ok(token && !token.startsWith("-"), "the office token was replaced");
    assert.ok(
      embedKey && !embedKey.startsWith("-"),
      "the embed key was replaced",
    );
    const flags = JSON.parse(readFileSync(join(dataDir, "flags.json"), "utf8"));
    assert.deepEqual(flags, { token, embedKey }, "the office got the new keys");
    const embed = await call<OfficeEmbedInfo | null>("embed");
    assert.deepEqual(
      embed && { url: embed.url, error: embed.error, embedKey: embed.embedKey },
      { url: "/spritecubby/", error: null, embedKey },
      "the page embeds through Deck with the matching handshake key",
    );

    assert.ok(
      embed && !("token" in embed),
      "the office token stays on the server",
    );

    // A key that works is kept: restarting does not change it.
    await call("control", { action: "stop" });
    await waitFor("the office to stop", (s) => s.status.phase === "stopped");
    await call("control", { action: "start" });
    await waitFor("the office to restart", (s) => s.status.phase === "running");
    assert.equal(await secrets.get("office-token"), token);
    assert.equal(await secrets.get("embed-key"), embedKey);

    await call("control", { action: "stop" });
    await waitFor("the office to stop", (s) => s.status.phase === "stopped");
  },
);
