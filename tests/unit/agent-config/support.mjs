import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import plugin from "../../../builtin-plugins/agent-config/src/server.mjs";

// Every test uses a private launch environment. No inherited credentials or
// live agent directories can supply paths or defaults to these fixtures.
export async function fixture(t, type, options = {}) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "deck-agent-config-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const folder = join(root, "chosen");
  const other = join(root, "untouched");
  await mkdir(folder);
  await mkdir(other);
  const env = { ...options.env };
  const agent = {
    id: "work",
    label: "Work",
    type,
    typeName: type,
    homeEnv: options.homeEnv ?? "WORK_HOME",
    homePath: folder,
    userHome: folder,
    initial: options.initial ?? null,
    env: (name) => env[name],
  };
  const origin = "agent:work";
  const controller = new AbortController();
  const pushes = [];
  const homes = [{ kind: "agent", id: origin }];
  let service;
  const ctx = {
    signal: controller.signal,
    home: { isMain: true },
    config: plugin.config.parse(options.config),
    ui: {
      push(event, payload) {
        pushes.push({ event, payload });
      },
    },
    use(name) {
      if (name === "bridge") return { homes: async () => homes };
      assert.equal(name, "codex-deck.agents");
      return {
        withConfigHome(id, callback) {
          assert.equal(id, agent.id);
          return callback(async () => agent);
        },
      };
    },
    provide(name, value, { expose }) {
      assert.equal(name, "codex-deck.agent-config");
      assert.deepEqual(expose, ["inspect", "readFile", "save"]);
      service = value;
    },
  };
  plugin.apply(ctx);
  const write = async (file, text, directory = folder) => {
    const path = join(directory, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
    return path;
  };
  return {
    agent,
    ctx,
    env,
    root,
    folder,
    other,
    service,
    origin,
    controller,
    pushes,
    write,
    homes,
    inspect: () => service.inspect({ origin }),
    save: (info, changes) =>
      service.save({ origin, version: info.version, changes }),
    replace: (info, content) =>
      service.save({ origin, version: info.version, content }),
    read: (file) => readFile(join(folder, file), "utf8"),
  };
}
