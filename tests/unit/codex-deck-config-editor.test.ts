import assert from "node:assert/strict";
import test from "node:test";
import {
  applyCodexDeckConfigFormChanges,
  emptyTranslationConfig,
  parseCodexDeckConfigContent,
  readCodexDeckConfigForm,
  readCodexHomeConfigForm,
  updateCodexDeckConfigContent,
  updateCodexHomeConfigContent,
} from "../../web/codex-deck-config";

test("settings form shows effective file values, including overrides and explicit false", () => {
  const form = readCodexDeckConfigForm({
    path: "/home/codex-deck/config.toml",
    content: 'port = 13000\nopen = true\n[remote]\nusername = "home-user"\n',
    revision: "revision",
    effectiveConfig: {
      port: 14000,
      dir: "/configured/home",
      dev: false,
      open: false,
      translationCommand: "printf local",
      proxy: {
        httpProxy: "http://127.0.0.1:7890",
        httpsProxy: "http://127.0.0.1:7890",
        noProxy: "localhost,127.0.0.1,::1",
      },
      remote: { username: "local-user", password: "inherited-password" },
      conversationHover: { model: true, timestamp: false },
      codexHomes: { work: { path: "/work", label: "Work" } },
    },
  });
  assert.equal(form.port, "14000");
  // Settings shows the main home read-only; the form never writes dir.
  assert.equal("dir" in form, false);
  assert.equal(form.dev, false);
  assert.equal(form.open, false);
  assert.equal(form.translationCommand, "printf local");
  assert.deepEqual(form.proxy, {
    httpProxy: "http://127.0.0.1:7890",
    httpsProxy: "http://127.0.0.1:7890",
    noProxy: "localhost,127.0.0.1,::1",
  });
  assert.equal(form.remote.username, "local-user");
  assert.equal(form.remote.password, "inherited-password");
  assert.deepEqual(form.conversationHover, { model: true, timestamp: false });
  assert.deepEqual(form.codexHomes, [
    { id: "work", label: "Work", path: "/work" },
  ]);
});

test("structured edits save only changed fields without copying inherited settings", () => {
  const content =
    '# keep\nopen = true\n[remote]\nusername = "home-user"\n[conversation_hover]\nmodel = false\n';
  const effective = parseCodexDeckConfigContent(
    'port = 14000\nopen = false\ntranslation_command = "printf local"\n[remote]\nusername = "local-user"\npassword = "local-password"\n[conversation_hover]\nmodel = true\n[codex_homes.work]\npath = "/work"\nlabel = "Work"\n',
  );
  const next = {
    ...effective,
    dev: true,
    remote: { ...effective.remote, machineId: "new-machine" },
    conversationHover: { ...effective.conversationHover, timestamp: false },
  };
  const fileConfig = applyCodexDeckConfigFormChanges(
    parseCodexDeckConfigContent(content),
    effective,
    next,
  );
  const updated = updateCodexDeckConfigContent(content, fileConfig);
  assert.match(updated, /^# keep/m);
  assert.match(updated, /dev = true/);
  assert.match(updated, /open = true/);
  assert.match(updated, /username = "home-user"/);
  assert.match(updated, /machine_id = "new-machine"/);
  assert.match(updated, /model = false/);
  assert.match(updated, /timestamp = false/);
  assert.doesNotMatch(
    updated,
    /port =|translation_command =|password =|codex_homes/,
  );
  assert.deepEqual(effective.conversationHover, { model: true });
});

test("TOML edits preserve inherited form values and clear removed fields", () => {
  const content = 'dev = true\n[remote]\nmachine_id = "old-machine"\n';
  const form = parseCodexDeckConfigContent(
    'port = 14000\ndev = true\n[remote]\nusername = "inherited-user"\nmachine_id = "old-machine"\n',
  );
  const updated = applyCodexDeckConfigFormChanges(
    form,
    parseCodexDeckConfigContent(content),
    parseCodexDeckConfigContent(
      'open = false\n[remote]\nmachine_id = "new-machine"\n',
    ),
  );
  assert.equal(updated.port, "14000");
  assert.equal(updated.dev, null);
  assert.equal(updated.open, false);
  assert.equal(updated.remote.username, "inherited-user");
  assert.equal(updated.remote.machineId, "new-machine");
});

test("home edits preserve inherited fields and support adding, renaming, and removing homes", () => {
  const base = parseCodexDeckConfigContent(
    '[codex_homes.work]\nlabel = "Old"\n',
  );
  const previous = parseCodexDeckConfigContent(
    '[codex_homes.work]\npath = "/work"\nlabel = "Old"\n',
  );
  const next = {
    ...previous,
    codexHomes: [{ id: "work", path: "/work", label: "New" }],
  };
  const edited = applyCodexDeckConfigFormChanges(base, previous, next);
  assert.deepEqual(edited.codexHomes, [{ id: "work", path: "", label: "New" }]);
  const renamed = applyCodexDeckConfigFormChanges(edited, next, {
    ...next,
    codexHomes: [{ ...next.codexHomes[0]!, id: "renamed" }],
  });
  assert.deepEqual(renamed.codexHomes, [
    { id: "renamed", path: "/work", label: "New" },
  ]);
  const removed = applyCodexDeckConfigFormChanges(renamed, renamed, {
    ...renamed,
    codexHomes: [],
  });
  assert.deepEqual(removed.codexHomes, []);
});

test("settings form falls back to file content when effective settings are unavailable", () => {
  const content = "port = 13000\nopen = false\n";
  assert.deepEqual(
    readCodexDeckConfigForm({
      path: "/config.toml",
      content,
      revision: "revision",
    }),
    parseCodexDeckConfigContent(content),
  );
});

test("config editor parses every supported Codex Deck setting", () => {
  const parsed = parseCodexDeckConfigContent(
    [
      "port = 13000",
      'dir = "/data/main"',
      "dev = true",
      "open = false",
      'translation_backend = "command"',
      'translation_command = "translate $PROMPT"',
      'translation_provider = "llm:provider"',
      'translation_prompt = "Translate."',
      "",
      "[proxy]",
      'http_proxy = "http://127.0.0.1:7890"',
      'https_proxy = "http://127.0.0.1:7890"',
      'no_proxy = "localhost,127.0.0.1,::1"',
      "",
      "[codex_homes.work]",
      'path = "/data/work"',
      'label = "Work"',
      "",
      "[remote]",
      'server_url = "https://deck.example.com"',
      'username = "alice"',
      'password = "s3\\"cret"',
      'setup_token = "token"',
      'machine_id = "machine-1"',
      'pinned_realm_id = "realm-1"',
      'pinned_opaque_server_key = "public-key"',
    ].join("\n"),
  );

  assert.deepEqual(parsed, {
    port: "13000",
    dev: true,
    open: false,
    translationBackend: "command",
    translationCommand: "translate $PROMPT",
    translationProvider: "llm:provider",
    translationPrompt: "Translate.",
    proxy: {
      httpProxy: "http://127.0.0.1:7890",
      httpsProxy: "http://127.0.0.1:7890",
      noProxy: "localhost,127.0.0.1,::1",
    },
    conversationHover: {},
    codexHomes: [{ id: "work", path: "/data/work", label: "Work" }],
    remote: {
      serverUrl: "https://deck.example.com",
      username: "alice",
      password: 's3"cret',
      setupToken: "token",
      machineId: "machine-1",
      pinnedRealmId: "realm-1",
      pinnedOpaqueServerKey: "public-key",
    },
  });
});

test("floating tip controls round-trip false values and preserve unknown TOML", () => {
  const original =
    '# keep\n[conversation_hover]\nenabled = true\nmodel = false\nfuture_field = true\n\n[remote]\nusername = "alice"\n';
  const config = parseCodexDeckConfigContent(original);
  config.conversationHover = { enabled: false, model: true, timestamp: false };
  const updated = updateCodexDeckConfigContent(original, config);
  assert.deepEqual(
    parseCodexDeckConfigContent(updated).conversationHover,
    config.conversationHover,
  );
  assert.match(updated, /future_field = true/);
  assert.match(updated, /username = "alice"/);
  config.conversationHover = {};
  const reset = updateCodexDeckConfigContent(updated, config);
  assert.deepEqual(parseCodexDeckConfigContent(reset).conversationHover, {});
  assert.doesNotMatch(reset, /(?:enabled|model|timestamp) =/);
  assert.match(reset, /future_field = true/);
});

test("structured config edits preserve comments and unrelated tables", () => {
  const original = [
    "# keep this comment",
    "port = 12001",
    'translation_command = "old command"',
    "",
    "[proxy]",
    'http_proxy = "http://old-proxy:7890"',
    'no_proxy = "localhost"',
    "",
    "[unrelated]",
    'custom = "keep me"',
    "",
    "[codex_homes.unknown.nested]",
    'custom = "keep nested table"',
    "",
    "[remote]",
    'username = "old-user"',
    'password = "remove-me"',
  ].join("\n");
  const config = parseCodexDeckConfigContent(original);
  config.port = "14000";
  config.translationCommand = "new \\ command\nnext";
  config.proxy = {
    httpProxy: "http://new-proxy:7890",
    httpsProxy: "http://new-proxy:7890",
    noProxy: "localhost,127.0.0.1,::1",
  };
  config.remote.username = "new-user";
  config.remote.password = "";

  const updated = updateCodexDeckConfigContent(original, config);

  assert.match(updated, /^# keep this comment/m);
  assert.match(updated, /port = 14000/);
  assert.match(updated, /translation_command = "new \\\\ command\\nnext"/);
  assert.match(updated, /\[proxy\]\nhttp_proxy = "http:\/\/new-proxy:7890"/);
  assert.match(updated, /https_proxy = "http:\/\/new-proxy:7890"/);
  assert.match(updated, /no_proxy = "localhost,127.0.0.1,::1"/);
  assert.match(updated, /\[unrelated\]\ncustom = "keep me"/);
  assert.match(
    updated,
    /\[codex_homes\.unknown\.nested\]\ncustom = "keep nested table"/,
  );
  assert.match(updated, /\[remote\]\nusername = "new-user"/);
  assert.doesNotMatch(updated, /remove-me|password\s*=/);
  assert.deepEqual(parseCodexDeckConfigContent(updated), config);
});

test("structured config edits add, update, and remove Codex homes", () => {
  const original = [
    "[codex_homes.work]",
    'path = "/old/work"',
    'label = "Old work"',
    "",
    "[codex_homes.remove]",
    'path = "/remove"',
  ].join("\n");
  const config = parseCodexDeckConfigContent(original);
  config.codexHomes = [
    { id: "work", path: "/new/work", label: "Work" },
    { id: "personal", path: "/data/personal", label: "Personal" },
  ];

  const updated = updateCodexDeckConfigContent(original, config);

  assert.match(updated, /\[codex_homes\.work\]\npath = "\/new\/work"/);
  assert.match(updated, /label = "Work"/);
  assert.doesNotMatch(updated, /codex_homes\.remove/);
  assert.match(
    updated,
    /\[codex_homes\.personal\]\npath = "\/data\/personal"\nlabel = "Personal"/,
  );
});

test("current home settings edit only translation and proxy in the home file", () => {
  const content = [
    "# work home",
    "port = 1234",
    'translation_command = "old"',
    "",
    "[proxy]",
    'http_proxy = "http://old:1"',
    'no_proxy = "localhost"',
    "",
  ].join("\n");
  assert.deepEqual(readCodexHomeConfigForm(content), {
    ...emptyTranslationConfig(),
    translationCommand: "old",
    proxy: { httpProxy: "http://old:1", httpsProxy: "", noProxy: "localhost" },
  });

  const next = updateCodexHomeConfigContent(content, {
    ...emptyTranslationConfig(),
    proxy: { httpProxy: "http://new:2", httpsProxy: "", noProxy: "localhost" },
  });
  assert.match(next, /^# work home$/m);
  assert.match(next, /^port = 1234$/m);
  assert.doesNotMatch(next, /translation_command/);
  assert.deepEqual(readCodexHomeConfigForm(next), {
    ...emptyTranslationConfig(),
    proxy: { httpProxy: "http://new:2", httpsProxy: "", noProxy: "localhost" },
  });
  assert.equal(
    updateCodexHomeConfigContent(content, readCodexHomeConfigForm(content)),
    content,
  );
});

test("No proxy can be set and cleared without copying defaults or leaving an empty table", () => {
  for (const content of ["", "[proxy]\n# Keep this comment\nother = true\n"]) {
    const initial = readCodexHomeConfigForm(content);
    const direct = updateCodexHomeConfigContent(content, {
      ...initial,
      proxy: { ...initial.proxy, disabledForHome: true },
    });
    assert.equal(readCodexHomeConfigForm(direct).proxy.disabledForHome, true);
    assert.doesNotMatch(direct, /http_proxy|https_proxy|no_proxy/);
    assert.equal(updateCodexHomeConfigContent(direct, initial), content);
  }
});

test("translation settings round-trip the backend, provider and a multi-line prompt", () => {
  const content = 'port = 13000\ntranslation_command = "cmd $PROMPT"\n';
  const previous = parseCodexDeckConfigContent(content);
  assert.equal(previous.translationBackend, "");
  const next = {
    ...previous,
    translationBackend: "provider" as const,
    translationProvider: "llm:0f6c8c4e-62d4-4b8f-9b0b-3f5b0b0e7a11",
    translationPrompt: 'Translate "this".\n\tKeep Markdown.',
  };
  const updated = updateCodexDeckConfigContent(
    content,
    applyCodexDeckConfigFormChanges(previous, previous, next),
  );
  assert.equal(
    updated,
    [
      "port = 13000",
      'translation_command = "cmd $PROMPT"',
      'translation_backend = "provider"',
      'translation_provider = "llm:0f6c8c4e-62d4-4b8f-9b0b-3f5b0b0e7a11"',
      'translation_prompt = "Translate \\"this\\".\\n\\tKeep Markdown."',
      "",
    ].join("\n"),
  );
  assert.deepEqual(parseCodexDeckConfigContent(updated), next);

  // A home that goes back to Main settings drops every translation key.
  const home = updateCodexHomeConfigContent(updated, {
    ...readCodexHomeConfigForm(updated),
    ...emptyTranslationConfig(),
  });
  assert.equal(home, "port = 13000\n");
});
