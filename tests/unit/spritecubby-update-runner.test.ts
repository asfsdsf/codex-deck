import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { createTestHarness } from "../../api/plugins/testing";
import {
  processAlive,
  stopOffice,
} from "../../builtin-plugins/spritecubby/office";
import { spritecubbyServer } from "../../builtin-plugins/spritecubby/server";
import {
  SPRITECUBBY_PLUGIN_ID,
  type SourceUpdateCheck,
  type SpriteCubbyState,
} from "../../builtin-plugins/spritecubby/types";

/*
 * The runner's Update, end to end, with a stand-in SpriteCubby: a repository
 * whose build writes a small server that answers the office's health check
 * with its package version. A running office keeps running while the new
 * code builds, restarts on it once built, and survives a failed or canceled
 * build.
 */

const OFFICE_SERVER = `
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
    return response.end(JSON.stringify({ ok: true, version: __VERSION__, embed: true }));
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

const BUILD_SCRIPT = `
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
const { version } = JSON.parse(readFileSync("package.json", "utf8"));
if (existsSync("FAIL")) {
  console.error("This build fails on purpose.");
  process.exit(1);
}
if (existsSync("SLOW"))
  await new Promise((resolve) => setTimeout(resolve, Number(readFileSync("SLOW", "utf8"))));
mkdirSync("dist/server", { recursive: true });
mkdirSync("dist/web", { recursive: true });
writeFileSync("dist/web/index.html", "<!doctype html><title>office</title>");
writeFileSync(
  "dist/server/index.js",
  ${JSON.stringify(OFFICE_SERVER)}.replace("__VERSION__", JSON.stringify(version)),
);
console.log("built " + version);
`;

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  }).trim();
}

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

async function health(port: number): Promise<string> {
  const response = await fetch(`http://127.0.0.1:${port}/api/health`);
  return ((await response.json()) as { version: string }).version;
}

test(
  "Update builds beside the running office, restarts on the new build, and leaves the office running when a build fails or is canceled",
  { timeout: 15 * 60_000 },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), "spritecubby-update-runner-"));
    const pids = new Set<number>();
    t.after(async () => {
      for (const pid of pids) await stopOffice(pid);
      rmSync(root, { recursive: true, force: true });
    });

    const work = join(root, "work");
    mkdirSync(work);
    git(work, "init", "-q", "-b", "main");
    writeFileSync(join(work, "build.mjs"), BUILD_SCRIPT);
    const release = (version: string, files: Record<string, string> = {}) => {
      writeFileSync(
        join(work, "package.json"),
        `${JSON.stringify(
          {
            name: "spritecubby",
            version,
            private: true,
            type: "module",
            scripts: { build: "node build.mjs" },
          },
          null,
          2,
        )}\n`,
      );
      for (const name of ["FAIL", "SLOW"])
        rmSync(join(work, name), { force: true });
      for (const [name, text] of Object.entries(files))
        writeFileSync(join(work, name), text);
      git(work, "add", "-A");
      git(work, "commit", "-q", "-m", `release ${version}`);
      return git(work, "rev-parse", "--short=10", "HEAD");
    };
    const v1 = release("1.0.0");
    const remote = join(root, "remote.git");
    git(root, "clone", "-q", "--bare", work, remote);
    git(work, "remote", "add", "origin", remote);
    const publish = (version: string, files?: Record<string, string>) => {
      const commit = release(version, files);
      git(work, "push", "-q", "origin", "main");
      return commit;
    };

    const harness = await createTestHarness(
      spritecubbyServer({ deckUrl: () => null, bindHost: () => "127.0.0.1" }),
      { id: SPRITECUBBY_PLUGIN_ID, builtin: true },
    );
    t.after(() => harness.dispose());
    const call = <T>(method: string, params?: unknown) =>
      harness.callExposed(SPRITECUBBY_PLUGIN_ID, method, params) as Promise<T>;
    const state = () => call<SpriteCubbyState>("state");
    const waitFor = async (
      what: string,
      predicate: (state: SpriteCubbyState) => boolean,
    ): Promise<SpriteCubbyState> => {
      const deadline = Date.now() + 5 * 60_000;
      let last: SpriteCubbyState | null = null;
      while (Date.now() < deadline) {
        last = await state();
        if (last.status.pid) pids.add(last.status.pid);
        if (predicate(last)) return last;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      throw new Error(
        `Timed out waiting for ${what}: ${JSON.stringify({ ...last?.status, log: last?.status.log.slice(-15) }, null, 2)}`,
      );
    };
    // An update asked for at `since` (the record of an earlier one stays until then).
    const requestUpdate = async () => {
      const since = Date.now();
      await call("control", { action: "update" });
      return since;
    };
    const finishedSince = (since: number) => (s: SpriteCubbyState) =>
      Boolean(
        s.status.update &&
        s.status.update.startedAt >= since &&
        s.status.update.state !== "running",
      );

    const port = await freePort();
    await call("saveSettings", {
      settings: {
        source: { kind: "git", url: pathToFileURL(remote).href, ref: "main" },
        dataDir: join(root, "office"),
        port,
        network: "local",
        autoStart: true,
        bridgeCodex: false,
      },
    });

    // The runner sees the new source and starts the office from a clone.
    const first = await waitFor(
      "the office to start",
      (s) => s.status.phase === "running",
    );
    assert.equal(first.status.commit, v1);
    assert.equal(first.status.officeVersion, "1.0.0");
    const pid1 = first.status.pid!;

    // A new release: the check sees it, then Update moves the office to it.
    const v2 = publish("2.0.0");
    const check = await call<SourceUpdateCheck>("checkUpdates");
    assert.equal(check.currentKind, "running");
    assert.equal(check.current, v1);
    assert.equal(check.updateAvailable, true);
    assert.equal(check.behind, 1);
    assert.equal(check.latest.version, "2.0.0");
    assert.deepEqual((await state()).updateCheck, check);

    const asked = await requestUpdate();
    const updated = await waitFor("the update to finish", finishedSince(asked));
    assert.equal(
      updated.status.update?.state,
      "done",
      updated.status.update?.message,
    );
    assert.equal(updated.status.update?.live, true);
    assert.equal(updated.status.update?.from, v1);
    assert.equal(updated.status.update?.to, v2);
    assert.equal(updated.status.phase, "running");
    assert.equal(updated.status.commit, v2);
    assert.equal(updated.status.officeVersion, "2.0.0");
    const pid2 = updated.status.pid!;
    assert.notEqual(pid2, pid1);
    assert.equal(processAlive(pid1), false);
    assert.equal(await health(port), "2.0.0");

    // A release whose build fails: the office keeps running 2.0.0.
    publish("3.0.0", { FAIL: "1" });
    const askedAgain = await requestUpdate();
    const failed = await waitFor(
      "the failed update to finish",
      finishedSince(askedAgain),
    );
    assert.equal(failed.status.update?.state, "failed");
    assert.match(failed.status.update?.message ?? "", /still runs/);
    assert.equal(failed.status.phase, "running");
    assert.equal(failed.status.pid, pid2);
    assert.equal(await health(port), "2.0.0");

    // A slow build, canceled: the office keeps running 2.0.0.
    publish("4.0.0", { SLOW: "15000" });
    const askedSlow = await requestUpdate();
    await waitFor(
      "the slow build to start",
      (s) =>
        s.status.update?.state === "running" &&
        s.status.update.startedAt >= askedSlow &&
        s.status.update.message === "Building SpriteCubby…",
    );
    await call("control", { action: "cancel" });
    const canceled = await waitFor(
      "the update to be canceled",
      finishedSince(askedSlow),
    );
    assert.equal(canceled.status.update?.state, "canceled");
    assert.equal(canceled.status.phase, "running");
    assert.equal(canceled.status.pid, pid2);
    assert.equal(await health(port), "2.0.0");

    await call("control", { action: "stop" });
    await waitFor("the office to stop", (s) => s.status.phase === "stopped");
    assert.equal(processAlive(pid2), false);

    // Other code: how the last update of the old code ended no longer shows.
    await call("saveSettings", {
      settings: {
        source: { kind: "git", url: pathToFileURL(remote).href, ref: "" },
        dataDir: join(root, "office"),
        port,
        network: "local",
        autoStart: false,
        bridgeCodex: false,
      },
    });
    await waitFor(
      "the update record to clear",
      (s) => s.status.update === null,
    );
  },
);
