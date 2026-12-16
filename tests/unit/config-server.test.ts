import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "../../api/server";
import { __TEST_ONLY__ as APP_SERVER_TEST_ONLY } from "../../api/codex-app-server";
import { buildCodexHomeRegistry } from "../../api/codex-home-registry";
import { Hono } from "hono";
import { registerConfigRoutes } from "../../api/server/config-routes";
import type {
  CodexDeckConfigFileResponse,
  CodexDeckConfigWriteResponse,
  CodexHomeConfigFileResponse,
  CodexHomeConfigWriteResponse,
} from "../../api/storage";
import type { CodexDeckConfig } from "../../api/config";
import type { ResolvedCodexHome } from "../../api/codex-home-registry";

test("config routes read only the main home's file, not the working directory", async () => {
  const root = await mkdtemp(join(tmpdir(), "codex-deck-config-sources-"));
  const cwd = process.cwd();
  const codexHome = join(root, "home");
  const homePath = join(codexHome, "codex-deck", "config.toml");
  const localPath = join(root, "config.toml");
  const homeContent =
    'port = 13000\nopen = true\n[remote]\nusername = "home-user"\npassword = "home-password"\n[proxy]\nhttp_proxy = "http://home-proxy:7890"\n';
  const localContent =
    'port = 14000\nopen = false\ntranslation_command = "printf local"\n[remote]\nusername = "local-user"\n[conversation_hover]\nmodel = true\n[proxy]\nhttps_proxy = "http://local-proxy:7890"\n';
  try {
    await mkdir(join(codexHome, "codex-deck"), { recursive: true });
    await writeFile(homePath, homeContent);
    await writeFile(localPath, localContent);
    process.chdir(root);
    const app = new Hono();
    registerConfigRoutes(app, {
      codexHome,
      applyConfig: async () => ({
        appliedKeys: [],
        restartRequiredKeys: [],
        homes: [],
        mainHomeId: "main",
      }),
    });

    const response = await app.request("/api/codex-deck/config");
    assert.equal(response.status, 200);
    const loaded = (await response.json()) as CodexDeckConfigFileResponse;
    assert.equal(loaded.path, homePath);
    assert.equal(loaded.content, homeContent);
    // The config.toml in the working directory is ignored.
    assert.deepEqual(loaded.effectiveConfig, {
      port: 13000,
      open: true,
      proxy: { httpProxy: "http://home-proxy:7890" },
      remote: { username: "home-user", password: "home-password" },
    });

    const savedContent =
      homeContent + "\n[conversation_hover]\ntimestamp = false\n";
    const saveResponse = await app.request("/api/codex-deck/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        content: savedContent,
        revision: loaded.revision,
      }),
    });
    assert.equal(saveResponse.status, 200);
    const saved = (await saveResponse.json()) as CodexDeckConfigWriteResponse;
    assert.equal(saved.content, savedContent);
    assert.equal(saved.effectiveConfig?.port, 13000);
    assert.deepEqual(saved.effectiveConfig?.conversationHover, {
      timestamp: false,
    });
    assert.equal(saved.hoverSettings?.timestamp, false);
    assert.equal(await readFile(homePath, "utf-8"), savedContent);
    assert.equal(await readFile(localPath, "utf-8"), localContent);
  } finally {
    process.chdir(cwd);
    await rm(root, { recursive: true, force: true });
  }
});

test("config routes report the main home source and ignored keys", async () => {
  const root = await mkdtemp(join(tmpdir(), "codex-deck-config-home-source-"));
  const codexHome = join(root, "home");
  const homePath = join(codexHome, "codex-deck", "config.toml");
  try {
    await mkdir(join(codexHome, "codex-deck"), { recursive: true });
    await writeFile(homePath, 'dir = "/elsewhere"\nport = 13000\n');
    const app = new Hono();
    registerConfigRoutes(app, {
      codexHome,
      codexHomeSource: "env",
      applyConfig: async () => ({
        appliedKeys: [],
        restartRequiredKeys: [],
        homes: [],
        mainHomeId: "main",
      }),
    });

    const response = await app.request("/api/codex-deck/config");
    assert.equal(response.status, 200);
    const loaded = (await response.json()) as CodexDeckConfigFileResponse;
    assert.deepEqual(loaded.mainCodexHome, { path: codexHome, source: "env" });
    assert.deepEqual(loaded.effectiveConfig, { port: 13000 });
    assert.equal(loaded.warnings?.length, 1);
    assert.match(loaded.warnings?.[0] ?? "", /^Ignoring dir in /);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("home config routes read and save an additional home's own file", async () => {
  const root = await mkdtemp(join(tmpdir(), "codex-deck-home-config-"));
  const mainHome = join(root, "main");
  const workHome = join(root, "work");
  const workPath = join(workHome, "codex-deck", "config.toml");
  try {
    await mkdir(join(mainHome, "codex-deck"), { recursive: true });
    await mkdir(join(workHome, "codex-deck"), { recursive: true });
    await writeFile(
      join(mainHome, "codex-deck", "config.toml"),
      'translation_command = "main-cmd"\n[proxy]\nhttp_proxy = "http://main:1"\n',
    );
    const workContent = 'port = 1234\ntranslation_command = "work-cmd"\n';
    await writeFile(workPath, workContent);

    const work: ResolvedCodexHome = {
      id: "work",
      label: "Work",
      path: workHome,
      isMain: false,
      available: true,
      unavailableReason: null,
    };
    const gone: ResolvedCodexHome = {
      ...work,
      id: "gone",
      available: false,
      unavailableReason: "Directory does not exist",
    };
    const applied: Array<[string, CodexDeckConfig, CodexDeckConfig]> = [];
    const app = new Hono();
    registerConfigRoutes(app, {
      codexHome: mainHome,
      applyConfig: async () => {
        throw new Error("Saving a home file must not apply Main settings");
      },
      homes: {
        get: (homeId) =>
          [work, gone].find((home) => home.id === homeId) ?? null,
        apply: async (homeId, previousConfig, nextConfig) => {
          applied.push([homeId, previousConfig, nextConfig]);
          return {
            appliedKeys: ["translation_command"],
            restartRequiredKeys: [],
            homes: [],
            mainHomeId: "main",
          };
        },
      },
    });

    const response = await app.request("/api/codex-deck/config/homes/work");
    assert.equal(response.status, 200);
    const loaded = (await response.json()) as CodexHomeConfigFileResponse;
    assert.equal(loaded.homeId, "work");
    assert.equal(loaded.label, "Work");
    assert.equal(loaded.path, workPath);
    assert.equal(loaded.content, workContent);
    assert.deepEqual(loaded.mainSettings, {
      translationCommand: "main-cmd",
      proxy: { httpProxy: "http://main:1" },
    });
    assert.deepEqual(loaded.warnings, [
      `Ignoring port in ${workPath}. An additional Codex home's file only sets the translation_* keys and [proxy].`,
    ]);

    const savedContent = 'port = 1234\ntranslation_command = "work-cmd-2"\n';
    const saveResponse = await app.request(
      "/api/codex-deck/config/homes/work",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: savedContent,
          revision: loaded.revision,
        }),
      },
    );
    assert.equal(saveResponse.status, 200);
    const saved = (await saveResponse.json()) as CodexHomeConfigWriteResponse;
    assert.equal(saved.content, savedContent);
    assert.deepEqual(saved.appliedKeys, ["translation_command"]);
    assert.equal(await readFile(workPath, "utf-8"), savedContent);
    assert.deepEqual(
      applied.map(([homeId, previous, next]) => [
        homeId,
        previous.translationCommand,
        next.translationCommand,
      ]),
      [["work", "work-cmd", "work-cmd-2"]],
    );

    const stale = await app.request("/api/codex-deck/config/homes/work", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "", revision: loaded.revision }),
    });
    assert.equal(stale.status, 409);
    assert.equal(await readFile(workPath, "utf-8"), savedContent);

    for (const [homeId, status] of [
      ["main", 400],
      ["unknown", 404],
      ["gone", 409],
    ] as const) {
      const rejected = await app.request(
        `/api/codex-deck/config/homes/${homeId}`,
      );
      assert.equal(rejected.status, status, homeId);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("config routes save the main home file and apply runtime settings", async () => {
  const root = await mkdtemp(join(tmpdir(), "codex-deck-config-server-"));
  const mainHome = join(root, "main");
  const workHome = join(root, "work");
  await mkdir(mainHome, { recursive: true });
  await mkdir(workHome, { recursive: true });
  const server = createServer({ port: 0, codexDir: mainHome, open: false });

  try {
    // Starts the plugin host, which serves the translation built-in's routes.
    await server.initialize();
    const initialResponse = await server.app.request("/api/codex-deck/config");
    assert.equal(initialResponse.status, 200);
    const initial = (await initialResponse.json()) as {
      path: string;
      content: string;
      revision: string;
    };
    assert.equal(initial.content, "");
    assert.equal(initial.path, join(mainHome, "codex-deck", "config.toml"));

    const content = [
      "# config edited from the web UI",
      'translation_command = "printf applied"',
      "",
      "[proxy]",
      'http_proxy = "http://127.0.0.1:7890"',
      'https_proxy = "http://127.0.0.1:7890"',
      'no_proxy = "localhost,127.0.0.1,::1"',
      "",
      "[codex_homes.work]",
      `path = ${JSON.stringify(workHome)}`,
      'label = "Work"',
      "",
    ].join("\n");
    const applyResponse = await server.app.request(
      "/api/codex-deck/config?codexHome=work",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content, revision: initial.revision }),
      },
    );
    assert.equal(applyResponse.status, 200);
    const applied = (await applyResponse.json()) as {
      revision: string;
      appliedKeys: string[];
      restartRequiredKeys: string[];
      homes: Array<{ id: string; label: string }>;
    };
    assert.deepEqual(applied.appliedKeys, [
      "translation_command",
      "codex_homes",
      "proxy",
    ]);
    assert.deepEqual(applied.restartRequiredKeys, []);
    assert.deepEqual(
      applied.homes
        // Agents (the Agents built-in) depend on what is installed here.
        .filter((home) => home.kind !== "agent")
        .map((home) => [home.id, home.label]),
      [
        ["main", "Main"],
        ["work", "Work"],
      ],
    );
    assert.equal(await readFile(initial.path, "utf-8"), content);
    assert.equal(
      (await server.app.request("/api/projects?codexHome=work")).status,
      503,
    );

    const translateResponse = await server.app.request(
      "/api/plugins/codex-deck.translation/routes/translate",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "hello" }),
      },
    );
    assert.equal(translateResponse.status, 200);
    assert.deepEqual(await translateResponse.json(), {
      translatedText: "applied",
    });

    const staleResponse = await server.app.request("/api/codex-deck/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        content: "port = 13000\n",
        revision: initial.revision,
      }),
    });
    assert.equal(staleResponse.status, 409);

    const restartResponse = await server.app.request("/api/codex-deck/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        content: `port = 13000\n${content}`,
        revision: applied.revision,
      }),
    });
    assert.equal(restartResponse.status, 200);
    const restartResult = (await restartResponse.json()) as {
      appliedKeys: string[];
      restartRequiredKeys: string[];
    };
    assert.deepEqual(restartResult.appliedKeys, []);
    assert.deepEqual(restartResult.restartRequiredKeys, ["port"]);

    const updateStatusResponse = await server.app.request(
      "/api/codex-deck/update?codexHome=work",
    );
    assert.equal(updateStatusResponse.status, 200);
    const updateStatus = (await updateStatusResponse.json()) as {
      daemonManaged: boolean;
      restartSupported: boolean;
    };
    assert.equal(updateStatus.daemonManaged, false);
    assert.equal(updateStatus.restartSupported, false);

    const unmanagedUpdateResponse = await server.app.request(
      "/api/codex-deck/update",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ method: "source", sourceRoot: root }),
      },
    );
    assert.equal(unmanagedUpdateResponse.status, 503);
  } finally {
    await server.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test("proxy edits apply without restarting the main or additional runtimes", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "codex-deck-proxy-live-"));
  const mainHome = join(root, "main");
  const workHome = join(root, "work");
  await mkdir(join(mainHome, "codex-deck"), { recursive: true });
  await mkdir(join(workHome, "codex-deck"), { recursive: true });
  const config = { codexHomes: { work: { path: workHome, label: "Work" } } };
  const content = `[proxy]\nhttp_proxy = "http://startup-proxy:7890"\n[codex_homes.work]\npath = ${JSON.stringify(workHome)}\nlabel = "Work"\n`;
  await writeFile(join(mainHome, "codex-deck", "config.toml"), content);
  await writeFile(
    join(workHome, "codex-deck", "config.toml"),
    '[proxy]\nhttps_proxy = "http://work-proxy:7890"\n',
  );
  const entryPath = join(root, "runtime.mjs");
  await writeFile(
    entryPath,
    `
    process.on("message", (message) => {
      if (message.type !== "codex-home-runtime-request") return;
      process.send({ type: "codex-home-runtime-response-start", requestId: message.requestId, status: 200, statusText: "OK", headers: [], hasBody: true });
      process.send({ type: "codex-home-runtime-response-chunk", requestId: message.requestId, chunkBase64: Buffer.from(JSON.stringify({ pid: process.pid })).toString("base64") });
      process.send({ type: "codex-home-runtime-response-end", requestId: message.requestId });
    });
    process.send({ type: "codex-home-runtime-ready" });
  `,
  );
  // The environment a new app-server of the main home would start with.
  const mainEnvironments: NodeJS.ProcessEnv[] = [];
  t.mock.method(
    APP_SERVER_TEST_ONLY.CodexAppServerClient.prototype,
    "listModels",
    async function (this: { appServerEnvironment(): NodeJS.ProcessEnv }) {
      mainEnvironments.push(this.appServerEnvironment());
      return [];
    },
  );
  const server = createServer({
    port: 0,
    codexDir: mainHome,
    open: false,
    runtimeEntryPath: entryPath,
    additionalCodexHomes: buildCodexHomeRegistry({
      mainCodexHome: mainHome,
      mainConfig: config,
    }).filter((home) => !home.isMain),
  });
  const readWork = async () =>
    (await server.app.request("/api/projects?codexHome=work")).json();
  const save = async (path: string, nextContent: string, revision: string) => {
    const response = await server.app.request(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: nextContent, revision }),
    });
    assert.equal(response.status, 200);
    return (await response.json()) as CodexDeckConfigWriteResponse;
  };
  try {
    const initial = (await (
      await server.app.request("/api/codex-deck/config")
    ).json()) as CodexDeckConfigFileResponse;
    assert.equal((await server.app.request("/api/codex/models")).status, 200);
    assert.equal(mainEnvironments[0]?.HTTP_PROXY, "http://startup-proxy:7890");
    const work = await readWork();

    const edited = content.replace("startup-proxy", "saved-proxy");
    const saved = await save(
      "/api/codex-deck/config",
      edited,
      initial.revision,
    );
    assert.deepEqual(saved.appliedKeys, ["proxy"]);
    assert.deepEqual(saved.restartRequiredKeys, []);
    await server.app.request("/api/codex/models");
    assert.equal(mainEnvironments[1]?.HTTP_PROXY, "http://saved-proxy:7890");
    // The work runtime keeps running; it reads its proxy on each use.
    assert.deepEqual(await readWork(), work);

    // A home's own [proxy] applies the same way.
    const homeFile = (await (
      await server.app.request("/api/codex-deck/config/homes/work")
    ).json()) as CodexHomeConfigFileResponse;
    const homeSaved = (await save(
      "/api/codex-deck/config/homes/work",
      "[proxy]\ndisabled_for_home = true\n",
      homeFile.revision,
    )) as unknown as CodexHomeConfigWriteResponse;
    assert.deepEqual(homeSaved.appliedKeys, ["proxy"]);
    assert.deepEqual(homeSaved.restartRequiredKeys, []);
    assert.deepEqual(await readWork(), work);

    // Runtimes read translation_command on each use: no restart.
    const translated = await save(
      "/api/codex-deck/config",
      `translation_command = "printf main"\n${edited}`,
      saved.revision,
    );
    assert.deepEqual(translated.appliedKeys, ["translation_command"]);
    assert.deepEqual(await readWork(), work);
  } finally {
    server.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test("a home runtime reads translation_command from the config files on each use", async () => {
  const root = await mkdtemp(join(tmpdir(), "codex-deck-live-translation-"));
  const mainHome = join(root, "main");
  const workHome = join(root, "work");
  const mainPath = join(mainHome, "codex-deck", "config.toml");
  const workPath = join(workHome, "codex-deck", "config.toml");
  await mkdir(join(mainHome, "codex-deck"), { recursive: true });
  await mkdir(join(workHome, "codex-deck"), { recursive: true });
  await writeFile(mainPath, 'translation_command = "printf main"\n');
  // Serves the work home the way a forked home runtime does.
  const server = createServer({
    port: 0,
    codexDir: workHome,
    conversationHoverCodexHome: mainHome,
    open: false,
  });
  const translate = async () =>
    (
      await server.app.request(
        "/api/plugins/codex-deck.translation/routes/translate",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: "hello" }),
        },
      )
    ).json();
  try {
    await server.initialize();
    assert.deepEqual(await translate(), { translatedText: "main" });

    await writeFile(workPath, 'translation_command = "printf work"\n');
    assert.deepEqual(await translate(), { translatedText: "work" });

    // The home's own value still wins after a Main settings edit.
    await writeFile(mainPath, 'translation_command = "printf main-2"\n');
    assert.deepEqual(await translate(), { translatedText: "work" });

    await writeFile(workPath, "");
    assert.deepEqual(await translate(), { translatedText: "main-2" });
  } finally {
    await server.stop();
    await rm(root, { recursive: true, force: true });
  }
});
