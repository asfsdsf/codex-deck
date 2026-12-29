import assert from "node:assert/strict";
import test from "node:test";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  describeIgnoredHomeConfigKeys,
  getIgnoredHomeConfigKeys,
  loadCodexDeckHomeConfig,
  loadCodexDeckConfig,
  loadCodexDeckStartupConfig,
  parseConfigToml,
  readCodexDeckHomeConfigFile,
  readCodexHomeProxy,
  resolveCodexDeckRuntimeConfig,
  resolveCodexDeckOptions,
  resolveMainCodexHome,
  writeCodexDeckHomeConfigFile,
} from "../../api/config";
import { parseCodexDeckConfigContent } from "../../web/codex-deck-config";
import {
  DEFAULT_TRANSLATION_PROMPT,
  resolveTranslationSettings,
} from "../../api/translation-settings";

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), "codex-deck-config-test-"));
}

test("parseConfigToml parses top-level values and the remote table", () => {
  const config = parseConfigToml(
    [
      "# codex-deck config",
      "port = 13000 # trailing content is tolerated",
      'dir = "/data/codex home"',
      "dev = true",
      "open = false",
      "",
      "[proxy]",
      'http_proxy = "http://127.0.0.1:7890"',
      'https_proxy = "http://127.0.0.1:7890"',
      'no_proxy = "localhost,127.0.0.1,::1"',
      "",
      "[remote]",
      'server_url = "https://deck.example.com"',
      'username = "alice"',
      'password = "s3\\"cret"',
      'setup_token = "tok\\n123"',
      'machine_id = "machine-1"',
      'pinned_realm_id = "realm-1"',
      'pinned_opaque_server_key = "key-1"',
    ].join("\n"),
  );

  assert.equal(config.port, 13000);
  assert.equal(config.dir, "/data/codex home");
  assert.equal(config.dev, true);
  assert.equal(config.open, false);
  assert.deepEqual(config.proxy, {
    httpProxy: "http://127.0.0.1:7890",
    httpsProxy: "http://127.0.0.1:7890",
    noProxy: "localhost,127.0.0.1,::1",
  });
  assert.deepEqual(config.remote, {
    serverUrl: "https://deck.example.com",
    username: "alice",
    password: 's3"cret',
    setupToken: "tok\n123",
    machineId: "machine-1",
    pinnedRealmId: "realm-1",
    pinnedOpaqueServerKey: "key-1",
  });
});

test("parseConfigToml ignores unknown keys, tables, and malformed lines", () => {
  const config = parseConfigToml(
    [
      "port = 13000",
      "unknown_key = 42",
      "not-a-key-value-line",
      "dir = /missing/quotes",
      "",
      "[unrelated]",
      'server_url = "https://wrong-table.example.com"',
      "port = 9999",
      "",
      "[remote]",
      "unknown_remote_key = 1",
      "username = 42",
    ].join("\n"),
  );

  assert.equal(config.port, 13000);
  assert.equal(config.dir, undefined);
  assert.equal(config.remote, undefined);
});

test("floating tip TOML supports partial per-field preferences", () => {
  const home = parseConfigToml(
    '[conversation_hover]\nenabled = false # hide it\nmodel = true\ntimestamp = false\ninput_tokens = "false"\nunknown = true\n',
  );
  assert.deepEqual(home.conversationHover, {
    enabled: false,
    model: true,
    timestamp: false,
  });
});

test("parseConfigToml rejects out-of-range and non-integer ports", () => {
  assert.equal(parseConfigToml("port = 0").port, undefined);
  assert.equal(parseConfigToml("port = 70000").port, undefined);
  assert.equal(parseConfigToml('port = "abc"').port, undefined);
  assert.equal(parseConfigToml("port = -5").port, undefined);
});

test("parseConfigToml parses translation_command", () => {
  const config = parseConfigToml(
    'translation_command = "translate_cmd $PROMPT $INPUT_LANG $OUTPUT_LANG"',
  );
  assert.equal(
    config.translationCommand,
    "translate_cmd $PROMPT $INPUT_LANG $OUTPUT_LANG",
  );

  // Empty or unquoted values are ignored.
  assert.equal(
    parseConfigToml('translation_command = ""').translationCommand,
    undefined,
  );
  assert.equal(
    parseConfigToml("translation_command = nope").translationCommand,
    undefined,
  );
});

test("parseConfigToml parses the translation backend, provider and prompt", () => {
  const config = parseConfigToml(
    [
      'translation_backend = "provider"',
      'translation_provider = " llm:0f6c8c4e-62d4-4b8f-9b0b-3f5b0b0e7a11 "',
      'translation_prompt = "Translate.\\nKeep Markdown."',
    ].join("\n"),
  );
  assert.equal(config.translationBackend, "provider");
  assert.equal(
    config.translationProvider,
    "llm:0f6c8c4e-62d4-4b8f-9b0b-3f5b0b0e7a11",
  );
  assert.equal(config.translationPrompt, "Translate.\nKeep Markdown.");

  // Unknown backends and blank values are ignored.
  const ignored = parseConfigToml(
    'translation_backend = "deepl"\ntranslation_provider = " "\ntranslation_prompt = ""',
  );
  assert.equal(ignored.translationBackend, undefined);
  assert.equal(ignored.translationProvider, undefined);
  assert.equal(ignored.translationPrompt, undefined);
});

test("translation settings pick a home's backend, else the main one, else macOS", () => {
  const provider = "llm:0f6c8c4e-62d4-4b8f-9b0b-3f5b0b0e7a11";
  assert.deepEqual(resolveTranslationSettings({}), {
    backend: "macos",
    prompt: DEFAULT_TRANSLATION_PROMPT,
  });
  // Without translation_backend, a provider wins over a command.
  assert.equal(
    resolveTranslationSettings({ translationCommand: "cmd" }).backend,
    "command",
  );
  assert.equal(
    resolveTranslationSettings({
      translationCommand: "cmd",
      translationProvider: provider,
    }).backend,
    "provider",
  );
  assert.equal(
    resolveTranslationSettings({
      translationBackend: "macos",
      translationCommand: "cmd",
      translationProvider: provider,
    }).backend,
    "macos",
  );

  const main = {
    translationBackend: "provider",
    translationProvider: provider,
    translationPrompt: "Main prompt",
  } as const;
  // A home that only sets a command (as before backends existed) uses it.
  assert.deepEqual(
    resolveTranslationSettings(main, { translationCommand: "home $PROMPT" }),
    {
      backend: "command",
      command: "home $PROMPT",
      provider,
      prompt: "Main prompt",
    },
  );
  // A home that selects no backend uses Main settings' backend; its other
  // keys still replace the main values one by one.
  assert.deepEqual(
    resolveTranslationSettings(main, { translationPrompt: "Home prompt" }),
    { backend: "provider", provider, prompt: "Home prompt" },
  );
});

test("TOML literal Windows paths survive both the backend and settings editor", () => {
  const path = "C:\\Users\\nina\\测试 files\\.codex";
  const content = "[codex_homes.work]\r\npath = '" + path + "' # Windows\r\n";
  assert.equal(parseConfigToml(content).codexHomes?.work?.path, path);
  assert.equal(parseCodexDeckConfigContent(content).codexHomes[0]?.path, path);
});

test("parseConfigToml parses named Codex home tables", () => {
  const config = parseConfigToml(
    [
      "[codex_homes.work]",
      'path = "/data/codex-work"',
      'label = "Work"',
      "unknown = true",
      "",
      "[codex_homes.personal]",
      'path = "/data/codex-personal"',
      "",
      "[codex_homes.invalid.nested]",
      'path = "/ignored"',
    ].join("\n"),
  );

  assert.deepEqual(config.codexHomes, {
    work: { path: "/data/codex-work", label: "Work" },
    personal: { path: "/data/codex-personal" },
  });
});

test("loadCodexDeckConfig reads only the home's codex-deck/config.toml", () => {
  const root = makeTempDir();
  const codexHome = join(root, "codex-home");
  const homeConfig = join(codexHome, "codex-deck", "config.toml");
  mkdirSync(join(codexHome, "codex-deck"), { recursive: true });
  writeFileSync(homeConfig, "port = 13001\nopen = false\n");
  // A config.toml in the working directory is never read.
  const cwd = process.cwd();
  writeFileSync(join(root, "config.toml"), "port = 13000\n");
  process.chdir(root);
  try {
    assert.deepEqual(loadCodexDeckConfig(codexHome), {
      path: homeConfig,
      config: { port: 13001, open: false },
      warnings: [],
    });
  } finally {
    process.chdir(cwd);
  }
});

test("loadCodexDeckConfig returns empty results when no config file exists", () => {
  const root = makeTempDir();
  assert.deepEqual(loadCodexDeckConfig(join(root, "home")), {
    path: null,
    config: {},
    warnings: [],
  });
});

test("Codex Deck home config files are read and written atomically", async () => {
  const codexHome = makeTempDir();
  const missing = await readCodexDeckHomeConfigFile(codexHome);
  assert.equal(missing.content, "");
  assert.equal(missing.revision.length, 64);

  const content = [
    "# kept comment",
    'translation_command = "printf translated"',
    "",
  ].join("\n");
  const written = await writeCodexDeckHomeConfigFile(codexHome, content);

  assert.equal(readFileSync(written.path, "utf-8"), content);
  assert.equal(written.revision.length, 64);
  if (process.platform !== "win32")
    assert.equal(statSync(written.path).mode & 0o777, 0o600);
  assert.deepEqual(await readCodexDeckHomeConfigFile(codexHome), written);
});

test("loadCodexDeckConfig reports and drops a dir set in the home's file", () => {
  const root = makeTempDir();
  const codexHome = join(root, "codex-home");
  const homeConfig = join(codexHome, "codex-deck", "config.toml");
  mkdirSync(join(codexHome, "codex-deck"), { recursive: true });
  writeFileSync(homeConfig, 'dir = "/elsewhere"\nport = 13001\n');

  const loaded = loadCodexDeckConfig(codexHome);
  assert.equal(loaded.config.dir, undefined);
  assert.equal(loaded.config.port, 13001);
  assert.deepEqual(loaded.warnings, [
    `Ignoring dir in ${homeConfig}. Set the main Codex home with --dir or CODEX_HOME.`,
  ]);
});

test("resolveMainCodexHome prioritizes --dir > CODEX_HOME > ~/.codex", () => {
  const env = { CODEX_HOME: "/from/env" };
  assert.deepEqual(resolveMainCodexHome({ cliDir: "/from/cli", env }), {
    path: "/from/cli",
    source: "cli",
  });
  assert.deepEqual(resolveMainCodexHome({ env }), {
    path: "/from/env",
    source: "env",
  });
  assert.deepEqual(resolveMainCodexHome({ env: { CODEX_HOME: "  " } }), {
    path: join(homedir(), ".codex"),
    source: "default",
  });
});

test("startup config loads the selected home's file and ignores its dir", () => {
  const root = makeTempDir();
  const defaultHome = join(root, "default-home");
  const otherHome = join(root, "other-home");
  mkdirSync(join(defaultHome, "codex-deck"), { recursive: true });
  mkdirSync(join(otherHome, "codex-deck"), { recursive: true });
  writeFileSync(
    join(defaultHome, "codex-deck", "config.toml"),
    `dir = "${otherHome}"\nport = 13001\n`,
  );
  writeFileSync(join(otherHome, "codex-deck", "config.toml"), "port = 13002\n");

  const loaded = loadCodexDeckStartupConfig({
    env: { CODEX_HOME: defaultHome },
  });
  assert.deepEqual(loaded.mainCodexHome, { path: defaultHome, source: "env" });
  assert.equal(loaded.path, join(defaultHome, "codex-deck", "config.toml"));
  assert.equal(loaded.config.port, 13001);
  assert.equal(loaded.warnings.length, 1);

  const fromCli = loadCodexDeckStartupConfig({
    cliDir: otherHome,
    env: { CODEX_HOME: defaultHome },
  });
  assert.deepEqual(fromCli.mainCodexHome, { path: otherHome, source: "cli" });
  assert.equal(fromCli.config.port, 13002);
});

test("an additional home's file only sets the translation_* keys and [proxy]", () => {
  const config = parseConfigToml(
    [
      'dir = "/x"',
      "port = 13000",
      "dev = true",
      "open = false",
      'translation_backend = "provider"',
      'translation_command = "cmd"',
      'translation_provider = "llm:provider"',
      'translation_prompt = "Translate."',
      "[proxy]",
      'http_proxy = "http://proxy:7890"',
      "[remote]",
      'username = "user"',
      "[conversation_hover]",
      "model = true",
      "[codex_homes.work]",
      'path = "/work"',
    ].join("\n"),
  );
  assert.deepEqual(getIgnoredHomeConfigKeys(config, "main"), ["dir"]);
  assert.deepEqual(getIgnoredHomeConfigKeys(config, "additional"), [
    "dir",
    "port",
    "dev",
    "open",
    "[conversation_hover]",
    "[codex_homes]",
    "[remote]",
  ]);
  assert.equal(
    describeIgnoredHomeConfigKeys(
      "/work/codex-deck/config.toml",
      parseConfigToml(
        'translation_backend = "command"\ntranslation_command = "cmd"\ntranslation_provider = "llm:provider"\ntranslation_prompt = "Translate."',
      ),
      "additional",
    ),
    null,
  );
});

test("home runtime config overrides selected values and falls back to main", () => {
  const root = makeTempDir();
  const selectedHome = join(root, "selected");
  mkdirSync(join(selectedHome, "codex-deck"), { recursive: true });
  writeFileSync(
    join(selectedHome, "codex-deck", "config.toml"),
    [
      'translation_command = "selected $PROMPT"',
      "",
      "[proxy]",
      'https_proxy = "http://selected-proxy:7890"',
    ].join("\n"),
  );

  const mainConfig = parseConfigToml(
    [
      'translation_command = "main $PROMPT"',
      "",
      "[proxy]",
      'http_proxy = "http://main-proxy:7890"',
      'no_proxy = "localhost"',
    ].join("\n"),
  );
  const selectedConfig = loadCodexDeckHomeConfig(selectedHome);

  assert.deepEqual(resolveCodexDeckRuntimeConfig(mainConfig, selectedConfig), {
    translationCommand: "selected $PROMPT",
    proxy: {
      httpProxy: "http://main-proxy:7890",
      httpsProxy: "http://selected-proxy:7890",
      noProxy: "localhost",
    },
  });
  assert.deepEqual(resolveCodexDeckRuntimeConfig(mainConfig, {}), {
    translationCommand: "main $PROMPT",
    proxy: {
      httpProxy: "http://main-proxy:7890",
      noProxy: "localhost",
    },
  });
});

test("disabling a proxy is local to the home whose file sets it", () => {
  const main = parseConfigToml(
    '[proxy]\nhttp_proxy = "http://main:7890"\ndisabled_for_home = true # this home only\n',
  );
  const work = parseConfigToml(
    '[proxy]\ndisabled_for_home = true\nhttps_proxy = "http://work:7890"\n',
  );
  assert.deepEqual(resolveCodexDeckOptions({}, main).proxy, {
    httpProxy: "http://main:7890",
    disabledForHome: true,
  });
  assert.deepEqual(resolveCodexDeckRuntimeConfig(main, {}).proxy, {
    httpProxy: "http://main:7890",
  });
  assert.deepEqual(resolveCodexDeckRuntimeConfig(main, work).proxy, {
    disabledForHome: true,
  });
  const enabled = parseConfigToml(
    '[proxy]\ndisabled_for_home = false\nhttps_proxy = "http://work:7890"\n',
  );
  assert.deepEqual(resolveCodexDeckRuntimeConfig(main, enabled).proxy, {
    httpProxy: "http://main:7890",
    httpsProxy: "http://work:7890",
  });
  assert.equal(
    parseConfigToml('[proxy]\ndisabled_for_home = "true"').proxy,
    undefined,
  );
});

test("readCodexHomeProxy follows edits to the config files", async () => {
  const mainHome = makeTempDir();
  const workHome = makeTempDir();
  assert.equal(readCodexHomeProxy(mainHome), undefined);
  await writeCodexDeckHomeConfigFile(
    mainHome,
    '[proxy]\nhttp_proxy = "http://first:7890"\n',
  );
  assert.deepEqual(readCodexHomeProxy(mainHome), {
    httpProxy: "http://first:7890",
  });
  assert.deepEqual(readCodexHomeProxy(mainHome, workHome), {
    httpProxy: "http://first:7890",
  });
  // A save replaces the file; the next read sees it without a restart.
  await writeCodexDeckHomeConfigFile(
    mainHome,
    '[proxy]\nhttp_proxy = "http://second:7890"\n',
  );
  await writeCodexDeckHomeConfigFile(
    workHome,
    "[proxy]\ndisabled_for_home = true\n",
  );
  assert.deepEqual(readCodexHomeProxy(mainHome), {
    httpProxy: "http://second:7890",
  });
  assert.deepEqual(readCodexHomeProxy(mainHome, workHome), {
    disabledForHome: true,
  });
  // An edit in place (same inode) is seen too.
  const mainPath = join(mainHome, "codex-deck", "config.toml");
  writeFileSync(mainPath, '[proxy]\nhttps_proxy = "http://third:7890"\n');
  assert.deepEqual(readCodexHomeProxy(mainHome), {
    httpsProxy: "http://third:7890",
  });
  writeFileSync(mainPath, "");
  assert.equal(readCodexHomeProxy(mainHome), undefined);
});

test("resolveCodexDeckOptions applies built-in defaults", () => {
  const opts = resolveCodexDeckOptions({}, {}, { CODEX_HOME: "/codex" });
  assert.equal(opts.port, 12001);
  assert.equal(opts.dir, "/codex");
  assert.equal(opts.dev, false);
  assert.equal(opts.open, true);
  assert.equal(opts.remoteServerUrl, undefined);
  assert.equal(opts.translationCommand, undefined);
});

test("resolveCodexDeckOptions reads CODEX_HOME only from the env it is given", () => {
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = "/process/codex-home";
  try {
    assert.equal(
      resolveCodexDeckOptions({}, {}, {}).dir,
      join(homedir(), ".codex"),
    );
  } finally {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
  }
});

test("resolveCodexDeckOptions resolves translationCommand from config file", () => {
  const config = parseConfigToml('translation_command = "cmd $PROMPT"');
  const opts = resolveCodexDeckOptions({}, config, {});
  assert.equal(opts.translationCommand, "cmd $PROMPT");
});

test("resolveCodexDeckOptions prioritizes CLI > config file > defaults", () => {
  const config = parseConfigToml(
    ["port = 13000", 'dir = "/from/config"', "dev = true", "open = false"].join(
      "\n",
    ),
  );

  const fromConfig = resolveCodexDeckOptions({}, config, {});
  assert.equal(fromConfig.port, 13000);
  // No config file sets the main Codex home.
  assert.equal(fromConfig.dir, join(homedir(), ".codex"));
  assert.equal(fromConfig.dev, true);
  assert.equal(fromConfig.open, false);

  const fromCli = resolveCodexDeckOptions(
    { port: "14000", dir: "/from/cli", dev: false, open: true },
    config,
    {},
  );
  assert.equal(fromCli.port, 14000);
  assert.equal(fromCli.dir, "/from/cli");
  assert.equal(fromCli.dev, false);
  assert.equal(fromCli.open, true);
});

test("resolveCodexDeckOptions falls back to the default port for invalid values", () => {
  assert.equal(resolveCodexDeckOptions({ port: "abc" }, {}, {}).port, 12001);
  assert.equal(resolveCodexDeckOptions({ port: "0" }, {}, {}).port, 12001);
});

test("resolveCodexDeckOptions prioritizes CLI > env > config for remote options", () => {
  const config = parseConfigToml(
    [
      "[remote]",
      'server_url = "https://from-config.example.com"',
      'username = "config-user"',
      'password = "config-pass"',
      'setup_token = "config-token"',
      'machine_id = "config-machine"',
    ].join("\n"),
  );

  const fromConfig = resolveCodexDeckOptions({}, config, {});
  assert.equal(fromConfig.remoteServerUrl, "https://from-config.example.com");
  assert.equal(fromConfig.remoteUsername, "config-user");
  assert.equal(fromConfig.remotePassword, "config-pass");
  assert.equal(fromConfig.remoteSetupToken, "config-token");
  assert.equal(fromConfig.remoteMachineId, "config-machine");

  const env = {
    CODEXDECK_REMOTE_SERVER_URL: "https://from-env.example.com",
    CODEXDECK_REMOTE_USERNAME: "env-user",
  };
  const fromEnv = resolveCodexDeckOptions({}, config, env);
  assert.equal(fromEnv.remoteServerUrl, "https://from-env.example.com");
  assert.equal(fromEnv.remoteUsername, "env-user");
  assert.equal(fromEnv.remotePassword, "config-pass");

  const fromCli = resolveCodexDeckOptions(
    { remoteServerUrl: "https://from-cli.example.com" },
    config,
    env,
  );
  assert.equal(fromCli.remoteServerUrl, "https://from-cli.example.com");
  assert.equal(fromCli.remoteUsername, "env-user");
});
