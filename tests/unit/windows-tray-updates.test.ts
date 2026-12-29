import assert from "node:assert/strict";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { WindowsTrayUpdates } from "../../api/windows-tray-updates";
import { DaemonUpdater } from "../../api/daemon-updater";

const supported = "CODEX_DECK_WINDOWS_UPDATE_DIR CODEX_DECK_READY";
test("tray source builds are isolated and become active only on successful startup", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "deck tray test "));
  t.after(() => rm(root, { recursive: true, force: true }));
  const src = join(root, "source & shared");
  const state = join(root, "state");
  await mkdir(join(src, "api", "node_modules"), { recursive: true });
  await mkdir(join(src, "native", "windows-computer-use"), { recursive: true });
  await writeFile(
    join(src, "package.json"),
    JSON.stringify({
      name: "codex-deck",
      version: "0.2.2",
      scripts: { build: "build" },
    }),
  );
  await writeFile(
    join(src, "native", "windows-computer-use", "Program.cs"),
    "helper",
  );
  for (const path of [
    ".env",
    "api/config.toml",
    "api/.env.local",
    "api/node_modules/host",
    "private.txt",
  ])
    await writeFile(join(src, path), "excluded");
  const tray = new WindowsTrayUpdates(state, null);
  let restarts = 0;
  const updater = new DaemonUpdater({
    currentVersion: "0.2.1",
    managed: true,
    windowsTray: tray,
    startDirectory: src,
    scheduleRestart: () => restarts++,
    runCommand: async (cmd, args, { cwd }) => {
      assert.equal(cmd, "pnpm");
      assert.ok(cwd && cwd.startsWith(join(state, "releases")));
      if (args.includes("install")) {
        assert.ok(args.includes("--frozen-lockfile"));
        for (const path of [
          ".env",
          "api/config.toml",
          "api/.env.local",
          "api/node_modules",
          "private.txt",
        ])
          await assert.rejects(access(join(cwd, path)));
        assert.equal(
          await readFile(
            join(cwd, "native", "windows-computer-use", "Program.cs"),
            "utf8",
          ),
          "helper",
        );
      } else {
        assert.deepEqual(args, ["build"]);
        await mkdir(join(cwd, "dist", "web"), { recursive: true });
        await writeFile(join(cwd, "dist", "index.js"), supported);
        await writeFile(join(cwd, "dist", "web", "index.html"), "ok");
      }
      return { stdout: "", stderr: "" };
    },
  });
  assert.equal((await updater.getStatus()).restartSupported, true);
  const response = await updater.update({ method: "source", sourceRoot: src });
  assert.equal(restarts, 1);
  await assert.rejects(
    updater.update({ method: "source", sourceRoot: src }),
    /already in progress/,
  );
  const id = (await readFile(join(state, "pending-release"), "utf8")).trim();
  assert.equal(response.windowsReleaseId, id);
  await assert.rejects(access(join(state, "active-release")));
  await assert.rejects(access(join(src, "dist")));
  const next = new WindowsTrayUpdates(state, id);
  await next.markReady();
  assert.equal(
    (await readFile(join(state, "active-release"), "utf8")).trim(),
    id,
  );
  const running = new DaemonUpdater({
    managed: true,
    currentVersion: "0.2.2",
    windowsTray: next,
  });
  assert.equal((await running.getStatus()).sourceRoot, await realpath(src));
  await next.prepare("npm-" + "a".repeat(32));
  await access(next.settingsPath);
});

test("tray refuses missing or incompatible builds and keeps the last good release", async (t) => {
  const state = await mkdtemp(join(tmpdir(), "deck tray rollback "));
  t.after(() => rm(state, { recursive: true, force: true }));
  const active = "source-" + "a".repeat(32),
    id = "npm-" + "b".repeat(32);
  const tray = new WindowsTrayUpdates(state, active);
  await tray.markReady();
  await assert.rejects(tray.prepare("../unsafe"));
  await assert.rejects(tray.prepare(active));
  const root = await tray.prepare(id);
  const project = join(root, "node_modules", "codex-deck");
  const stage = () =>
    tray.stage(id, project, { method: "npm", sourceRoot: "" });
  await assert.rejects(stage());
  await mkdir(join(project, "dist", "web"), { recursive: true });
  await writeFile(join(project, "dist", "index.js"), "old package");
  await assert.rejects(stage(), /does not support/);
  await writeFile(join(project, "dist", "index.js"), supported);
  await assert.rejects(stage());
  await assert.rejects(access(join(state, "pending-release")));
  await writeFile(join(project, "dist", "web", "index.html"), "ok");
  await stage();
  assert.equal(
    (await readFile(join(state, "active-release"), "utf8")).trim(),
    active,
  );
  await new WindowsTrayUpdates(state, null).markReady();
  await assert.rejects(access(join(state, "active-release")));
});
