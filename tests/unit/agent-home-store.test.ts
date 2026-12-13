import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AgentHomeStore } from "../../builtin-plugins/agents/home-store";
import type { AgentHomeSetting } from "../../builtin-plugins/agents/types";

function home(id: string, extra: Partial<AgentHomeSetting> = {}) {
  return {
    id,
    label: id.toUpperCase(),
    type: "custom",
    path: "",
    env: {},
    command: "agent-" + id,
    args: [],
    homeEnv: "",
    ...extra,
  } satisfies AgentHomeSetting;
}

test("agent homes keep one folder each, in list order", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "agent-home-store-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, "codex-deck", "agents");
  const store = new AgentHomeStore(dir);
  assert.deepEqual(await store.read(), { homes: [] });

  await store.write({
    homes: [home("zeta", { env: { API_KEY: "k" } }), home("alpha")],
  });
  assert.deepEqual(
    (await store.read()).homes.map((entry) => entry.id),
    ["zeta", "alpha"],
  );
  const file = join(dir, "zeta", "agent.json");
  assert.equal(JSON.parse(await readFile(file, "utf8")).env.API_KEY, "k");
  if (process.platform !== "win32")
    assert.equal((await stat(file)).mode & 0o777, 0o600);

  // A home left out of the list loses its folder.
  await store.write({ homes: [home("alpha")] });
  assert.deepEqual(await readdir(dir), ["alpha"]);

  const updated = await store.update((settings) => ({
    homes: settings.homes.map((entry) => ({ ...entry, authMethod: "oauth" })),
  }));
  assert.equal(updated.homes[0].authMethod, "oauth");
  assert.equal((await store.read()).homes[0].authMethod, "oauth");
});

test("agent homes move from the plugin's storage entry once", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "agent-home-store-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new AgentHomeStore(join(root, "agents"));
  let legacy: unknown = { homes: [home("one"), home("two")] };
  const remove = async () => {
    legacy = undefined;
  };
  await Promise.all([
    store.migrate(async () => legacy, remove),
    store.migrate(async () => legacy, remove),
  ]);
  assert.equal(legacy, undefined);
  assert.deepEqual(
    (await store.read()).homes.map((entry) => entry.id),
    ["one", "two"],
  );
  // Folders that exist win over an entry an older Codex Deck wrote again.
  legacy = { homes: [home("other")] };
  await store.migrate(async () => legacy, remove);
  assert.equal(legacy, undefined);
  assert.deepEqual(
    (await store.read()).homes.map((entry) => entry.id),
    ["one", "two"],
  );
});
