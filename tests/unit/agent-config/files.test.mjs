import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, link, readdir, rename, stat, symlink } from "node:fs/promises";
import { join } from "node:path";
import {
  readFileAt,
  replace,
} from "../../../builtin-plugins/agent-config/src/files.mjs";
import { parseConfig } from "../../../builtin-plugins/agent-config/src/targets.mjs";
import { fixture } from "./support.mjs";

const file = "settings.json";
const original =
  '{"model":"fast","env":{"ANTHROPIC_AUTH_TOKEN":"keep-private"},"effortLevel":"low"}\n';

test("a preview and change event expose only model metadata, full text requires the current version", async (t) => {
  const f = await fixture(t, "claude");
  const path = await f.write(file, original);
  const info = await f.inspect();
  assert.equal(info.path, path);
  assert.equal(info.model, "fast");
  assert.equal(info.effort, "low");
  assert.doesNotMatch(JSON.stringify(info), /TOKEN|keep-private/);
  await assert.rejects(f.service.readFile({ origin: f.origin }), /Reload/);
  assert.deepEqual(
    await f.service.readFile({ origin: f.origin, version: info.version }),
    { content: original },
  );
  const result = await f.save(info, { effort: "high" });
  assert.equal(result.effort, "high");
  assert.notEqual(result.version, info.version);
  assert.equal(await f.read(file), original.replace('"low"', '"high"'));
  assert.deepEqual(f.pushes, [
    { event: "changed", payload: { origin: f.origin } },
  ]);
  if (process.platform !== "win32")
    assert.equal((await stat(path)).mode & 0o777, 0o600);
  await assert.rejects(f.save(info, { model: "old" }), /Reload/);
  await assert.rejects(
    f.service.readFile({ origin: f.origin, version: info.version }),
    /Reload/,
  );
});

test("agent path, custom mapping and current file are bound to an inspected version", async (t) => {
  const f = await fixture(t, "claude");
  await f.write(file, original);
  await f.write(file, original, f.other);
  const info = await f.inspect();
  f.agent.homePath = f.other;
  await assert.rejects(f.save(info, { model: "new" }), /Reload/);
  assert.equal(await f.read(file), original);
  f.agent.homePath = f.folder;
  await f.write(file, "{}\n");
  await assert.rejects(f.save(info, { model: "old" }), /Reload/);
  const next = await f.inspect();
  await f.service.save({
    origin: f.origin,
    version: next.version,
    changes: { model: "new" },
    path: join(f.other, file),
    homePath: f.other,
  });
  assert.equal(JSON.parse(await f.read(file)).model, "new");
  await rename(f.folder, join(f.root, "before"));
  await mkdir(f.folder);
  await f.write(file, original);
  await assert.rejects(f.replace(info, "{}"), /Reload/);
  f.agent.homePath = f.other;
  assert.equal((await f.inspect()).model, "fast");
});

test("refuses stale origins, wrong home kinds, extra settings and ambiguous requests", async (t) => {
  const f = await fixture(t, "claude");
  await f.write(file, original);
  const info = await f.inspect();
  for (const origin of [
    "agent:missing",
    "agent:../work",
    "main",
    "agent:",
    null,
  ])
    await assert.rejects(f.service.inspect({ origin }), /agent home/);
  await assert.rejects(f.save(info, { apiKey: "new" }), /cannot be changed/);
  await assert.rejects(f.save(info, { model: "bad\ntext" }), /single-line/);
  await assert.rejects(
    f.service.save({ ...info, changes: { model: "bad" }, content: "{}" }),
    /one editing mode/,
  );
  f.ctx.home.isMain = false;
  await assert.rejects(f.save(info, { model: "new" }), /agent home/);
  f.ctx.home.isMain = true;
  f.homes.pop();
  await assert.rejects(f.save(info, { model: "new" }), /unavailable/);
  assert.equal(await f.read(file), original);
});

test("a missing file is only created on save and cannot overwrite a concurrently created file", async (t) => {
  const f = await fixture(t, "claude");
  const info = await f.inspect();
  assert.equal(info.exists, false);
  assert.deepEqual(await readdir(f.folder), []);
  const absent = await readFileAt(f.folder, file);
  await assert.rejects(
    replace(absent, "{}", async () => {
      await f.write(file, original);
    }),
    /Reload/,
  );
  assert.equal(await f.read(file), original);
  await assert.rejects(f.save(info, { model: "new" }), /Reload/);
  f.agent.homePath = f.other;
  const saved = await f.save(await f.inspect(), { model: "created" });
  assert.equal(saved.model, "created");
  assert.equal(saved.exists, true);
  assert.deepEqual(await readdir(f.other), [file]);
});

test("aborting before commit cleans up the temporary file without changing the target", async (t) => {
  const f = await fixture(t, "claude");
  await f.write(file, original);
  const info = await f.inspect();
  await assert.rejects(
    f.service.save(
      { ...info, changes: { model: "new" } },
      { signal: AbortSignal.abort() },
    ),
    { name: "AbortError" },
  );
  assert.equal(await f.read(file), original);
  assert.deepEqual(await readdir(f.folder), [file]);
  assert.deepEqual(f.pushes, []);
});

test("refuses redirects, traversal, invalid data and overlarge files", async (t) => {
  const f = await fixture(t, "claude");
  const outside = await f.write(file, original, f.other);
  await symlink(outside, join(f.folder, file));
  await assert.rejects(f.inspect(), /links/);
  await link(outside, join(f.folder, "linked"));
  await assert.rejects(readFileAt(f.folder, "linked"), /links/);
  await mkdir(join(f.other, "nested"));
  await symlink(f.other, join(f.folder, "alias"), "dir");
  for (const dir of [
    join(f.folder, "alias"),
    join(f.folder, "alias", "nested"),
  ])
    await assert.rejects(readFileAt(dir, file), /link/);
  await assert.rejects(readFileAt(f.folder, "alias/settings.json"), /link/);
  await assert.rejects(readFileAt(f.folder, "../settings.json"), /filename/);
  for (const dir of [
    null,
    "",
    "~/bad",
    "relative",
    "/",
    f.folder + "/../untouched",
  ])
    await assert.rejects(readFileAt(dir, file), /absolute directory/);
  await f.write("wrong", Buffer.from([0xff]));
  await assert.rejects(readFileAt(f.folder, "wrong"), /UTF-8/);
  await f.write("large", Buffer.alloc(1024 * 1024 + 1));
  await assert.rejects(readFileAt(f.folder, "large"), /1 MiB/);
});

test("custom commands need an explicit matching mapping and an unambiguous home", async (t) => {
  const f = await fixture(t, "custom");
  const entry = {
    homeEnv: "WORK_HOME",
    file: "config.jsonc",
    model: "session.model",
    effort: "session.effort",
  };
  assert.equal((await f.inspect()).path, null);
  for (const custom of [1, false, "", [], null])
    assert.throws(() => parseConfig({ custom }), /agent home ID/);
  for (const patch of [
    { file: "../settings.json" },
    { file: ".env" },
    { model: "__proto__.id" },
    { effort: "session" },
    { effort: false },
    { effort: entry.model },
  ])
    assert.throws(() =>
      parseConfig({ custom: { work: { ...entry, ...patch } } }),
    );
  f.ctx.config = parseConfig({ custom: { work: entry } });
  await f.write(
    entry.file,
    '{\n  // preserve\n  "session": { "model": "old" },\n}\n',
  );
  const info = await f.inspect();
  assert.equal(info.model, "old");
  const saved = await f.save(info, { model: "new", effort: "strong" });
  assert.equal(saved.effort, "strong");
  assert.match(await f.read(entry.file), /preserve/);
  f.ctx.config = parseConfig({
    custom: { work: { ...entry, model: "other.model" } },
  });
  await assert.rejects(f.save(saved, { model: "new" }), /Reload/);
  f.agent.homeEnv = "OTHER_HOME";
  await assert.rejects(f.inspect(), /variable changed/);
  f.agent.homeEnv = entry.homeEnv;
  f.agent.homePath = null;
  await assert.rejects(f.inspect(), /absolute directory/);
});

test("a draft may still use ACP when no safe directory can be verified", async (t) => {
  const f = await fixture(t, "claude", {
    initial: {
      current: "early",
      models: [],
      effort: "low",
      efforts: ["low", "high"],
    },
  });
  f.agent.homePath = null;
  const result = await f.service.inspect({ origin: f.origin, draft: true });
  assert.equal(result.model, "early");
  assert.equal(result.effort, "low");
  assert.match(result.issue, /absolute/);
  assert.equal(result.path, null);
  f.env.ANTHROPIC_MODEL = "override";
  f.env.CLAUDE_CODE_EFFORT_LEVEL = "high";
  f.env.ANTHROPIC_AUTH_TOKEN = "never-send";
  const pinned = await f.service.inspect({ origin: f.origin, draft: true });
  assert.equal(pinned.model, "override");
  assert.equal(pinned.modelSource, "ANTHROPIC_MODEL");
  assert.equal(pinned.effort, "high");
  assert.equal(pinned.path, null);
  assert.equal(pinned.fields, null);
  assert.doesNotMatch(JSON.stringify(pinned), /never-send|AUTH_TOKEN/);
  await assert.rejects(
    f.service.save({ origin: f.origin, draft: true, changes: { model: "x" } }),
    /absolute/,
  );
});

test("a change of command or environment invalidates the editor even if the path stays the same", async (t) => {
  const f = await fixture(t, "claude");
  await f.write(file, original);
  const info = await f.inspect();
  f.agent.revision = "changed";
  await assert.rejects(f.save(info, { effort: "high" }), /Reload/);
  assert.equal(await f.read(file), original);
});
