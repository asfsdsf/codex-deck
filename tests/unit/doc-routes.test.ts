import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { Hono } from "hono";
import { aiInputs } from "../../api/ai-inputs";
import { PluginHost } from "../../api/plugins/host";
import { createPluginSecrets } from "../../api/plugins/secrets";
import {
  describeConfigShape,
  registerDocRoutes,
  scanPackageClientRegistrations,
} from "../../api/server/doc-routes";
import { DECK_BUILTIN_PLUGINS } from "../../builtin-plugins/catalog";
import { createTempCodexDir, testPluginUuid } from "./test-utils";

async function setupDocApp(t: test.TestContext) {
  const { rootDir, cleanup } = await createTempCodexDir("codex-deck-doc-api");
  t.after(cleanup);
  const deckDir = join(rootDir, "codex-deck");
  const pkgDir = join(deckDir, "plugins", "custom-board");
  await mkdir(pkgDir, { recursive: true });
  await writeFile(
    join(pkgDir, "plugin.json"),
    JSON.stringify({
      id: "custom-board",
      uuid: testPluginUuid("custom-board"),
      name: "Custom Board",
      version: "1.2.3",
      description: "Kanban board for workspace tasks",
      client: "client.mjs",
      server: "server.mjs",
    }),
    "utf-8",
  );
  await writeFile(
    join(pkgDir, "server.mjs"),
    `export default {
      provides: ["custom-board"],
      apply(ctx) {
        ctx.provide(
          "custom-board",
          {
            listColumns: () => ["todo", "doing", "done"],
            setColumn: (params) => ({ saved: params }),
          },
          { expose: ["listColumns", "setColumn"] },
        );
      },
    };`,
    "utf-8",
  );
  await writeFile(
    join(pkgDir, "client.mjs"),
    `export default { apply(ctx) {
      ctx.panes.register("right", { id: "board", title: "Board", order: 75, component: { mount() { return () => {}; } } });
      ctx.settings.register({ id: "board-settings", title: "Board Settings", component: { mount() { return () => {}; } } });
      ctx.slots.register("composer.dock", { id: "board-dock", component: { mount() { return () => {}; } } });
      ctx.renderers.register("markdown-fence", { id: "board-fence", match: "kanban", component: { mount() { return () => {}; } } });
      ctx.menus.register("session-row", { id: "pin-board", label: "Pin to board", run() {} });
    } };`,
    "utf-8",
  );
  await writeFile(
    join(pkgDir, "README.md"),
    "# Custom Board\n\nConfigure `columns` and `autoSync` in settings.\n",
    "utf-8",
  );
  await writeFile(
    join(pkgDir, "CONFIG.md"),
    "# Configuring Custom Board\n\nSet `columns` (string[]) and `autoSync` (boolean).\n",
    "utf-8",
  );

  const host = new PluginHost({
    home: { id: "main", label: "Main", path: rootDir, isMain: true },
    deckDir,
    builtins: [
      {
        manifest: {
          id: "codex-deck.core",
          uuid: testPluginUuid("codex-deck.core"),
          name: "Core",
          version: "1.0.0",
          description: "Core Codex Deck services",
        },
        canDisable: false,
        defaultEnabled: true,
        hasClient: false,
        definition: { apply() {} },
      },
      ...DECK_BUILTIN_PLUGINS.map((meta) => ({
        manifest: meta.manifest,
        canDisable: meta.canDisable,
        defaultEnabled: meta.defaultEnabled,
        hasClient: meta.hasClient,
        scope: meta.scope,
        definition: { apply() {} },
      })),
    ],
  });
  t.after(() => host.stop());
  await host.start();
  await host.setConfig("custom-board", {
    columns: ["todo", "doing", "done"],
    autoSync: true,
    apiToken: "TOP-SECRET-VALUE-DO-NOT-LEAK",
  });
  await createPluginSecrets(
    join(host.dataRootOf("custom-board"), "custom-board", "secrets.json"),
  ).set("BOARD_WEBHOOK_SECRET", "SUPER-PRIVATE-WEBHOOK-VALUE");

  const app = new Hono();
  registerDocRoutes(app, {
    host,
    homes: () => [
      { id: "main", label: "Main", available: true, isMain: true },
      { id: "work", label: "Work", available: true, isMain: false },
      {
        id: "agent:claude",
        label: "Claude",
        kind: "agent",
        agentId: "claude-code",
        available: true,
        isMain: false,
      },
      {
        id: "llm:openai",
        label: "OpenAI",
        kind: "llm",
        model: "gpt-5",
        available: true,
        isMain: false,
      },
    ],
  });

  const getDoc = async (
    path: string,
    headers: Record<string, string> = {},
  ): Promise<{ status: number; contentType: string; text: string }> => {
    const res = await app.request(`http://127.0.0.1:43210${path}`, {
      headers,
    });
    return {
      status: res.status,
      contentType: res.headers.get("content-type") ?? "",
      text: await res.text(),
    };
  };

  return { app, host, getDoc };
}

test("GET /doc uses dynamic request origins and propagates codexHome query", async (t) => {
  const { getDoc } = await setupDocApp(t);

  const direct = await getDoc("/doc");
  assert.equal(direct.status, 200);
  assert.match(direct.contentType, /^text\/markdown/i);
  assert.match(direct.text, /http:\/\/127\.0\.0\.1:43210\/doc\/panes\/right/);
  assert.doesNotMatch(direct.text, /127\.0\.0\.1:12001/);

  const proxied = await getDoc("/doc/panes/right?codexHome=work", {
    "x-forwarded-proto": "https",
    "x-forwarded-host": "deck.example.test:8443",
  });
  assert.equal(proxied.status, 200);
  assert.match(
    proxied.text,
    /Parent: https:\/\/deck\.example\.test:8443\/doc\/panes\?codexHome=work — .+/,
  );
  assert.match(
    proxied.text,
    /https:\/\/deck\.example\.test:8443\/doc\/plugins\/custom-board\?codexHome=work/,
  );
});

test("documentation uses the public port from the first proxy hop", async (t) => {
  const { getDoc } = await setupDocApp(t);
  for (const [host, port, expected] of [
    ["deck.test, inner.test", "8443, 80", "deck.test:8443"],
    ["[::1]", "8443", "[::1]:8443"],
    ["deck.test:9443", "8443", "deck.test:9443"],
    ["deck.test:443", "8443", "deck.test"],
    ["deck.test", "443", "deck.test"],
    ["deck.test", "70000", "deck.test"],
    ["deck.test", "1234/path", "deck.test"],
    ["deck.test", "0", "deck.test"],
  ]) {
    const { text } = await getDoc("/doc/panes/right", {
      host: "internal:12001",
      "x-forwarded-host": host,
      "x-forwarded-proto": "https, http",
      "x-forwarded-port": port,
    });
    assert.ok(text.includes(`Parent: https://${expected}/doc/panes `), port);
    assert.ok(text.includes(`https://${expected}/api/plugins`), port);
  }
  const { text } = await getDoc("/doc", {
    host: "deck.test:12001",
    "x-forwarded-port": "8080",
  });
  assert.ok(text.includes("http://deck.test:8080/doc/panes"));
});

test("every /doc sub-page includes a Parent link with one-line description leading back to /doc", async (t) => {
  const { getDoc } = await setupDocApp(t);
  const subPages = [
    "/doc/panes",
    "/doc/panes/right",
    "/doc/panes/left",
    "/doc/plugins",
    "/doc/plugins/authoring",
    "/doc/plugins/codex-deck.files",
    "/doc/plugins/codex-deck.files/config",
    "/doc/plugins/codex-deck.files/readme",
    "/doc/plugins/custom-board",
    "/doc/plugins/custom-board/config",
    "/doc/plugins/custom-board/readme",
    "/doc/settings",
    "/doc/settings/config-toml",
    "/doc/settings/proxy",
    "/doc/settings/translation",
    "/doc/settings/appearance",
    "/doc/settings/codex",
    "/doc/homes",
    "/doc/homes/codex",
    "/doc/homes/agents",
    "/doc/homes/chat",
    "/doc/inputs",
    ...Object.keys(aiInputs).map((key) => "/doc/inputs/" + key),
    "/doc/conversation",
    "/doc/conversation/api",
    "/doc/conversation/tools",
    "/doc/extending",
    "/doc/extending/slots",
    "/doc/extending/renderers",
    "/doc/extending/menus",
    "/doc/extending/patches",
    "/doc/extending/cli",
    "/doc/api",
    "/doc/guides",
    "/doc/guides/deck-plugins",
  ];

  for (const path of subPages) {
    let current = path;
    let hops = 0;
    while (current !== "/doc") {
      hops++;
      assert.ok(hops <= 5, `Parent chain from ${path} exceeded 5 hops`);
      const res = await getDoc(current);
      assert.equal(res.status, 200, `Expected 200 for ${current}`);
      assert.match(res.contentType, /^text\/markdown/i);
      const match =
        /^Parent: (http:\/\/127\.0\.0\.1:43210(\/doc[^\s]*)) — (.+)$/m.exec(
          res.text,
        );
      assert.ok(
        match,
        `Sub-page ${current} is missing 'Parent: <url> — <description>' line:\n${res.text.slice(0, 300)}`,
      );
      assert.ok(
        match[3].trim().length >= 10,
        `Parent description too short on ${current}`,
      );
      current = match[2];
    }
  }
});

test("input docs cover each bound field, keep home scope and never echo draft values", async (t) => {
  const { getDoc } = await setupDocApp(t);
  const headers = {
    "x-forwarded-host": "deck.example",
    "x-forwarded-proto": "https",
  };
  const suffix = "?codexHome=work";
  const root = await getDoc("/doc" + suffix, headers);
  const index = "https://deck.example/doc/inputs";
  assert.ok(root.text.includes(index + suffix));
  const list = await getDoc("/doc/inputs/" + suffix, headers);
  for (const [key, field] of Object.entries(aiInputs)) {
    assert.ok(list.text.includes(index + "/" + key + suffix));
    const page = await getDoc(
      "/doc/inputs/" + key + "/" + suffix + "&currentText=private-draft",
      headers,
    );
    assert.equal(page.status, 200);
    assert.ok(page.text.includes("Parent: " + index + suffix));
    assert.ok(
      page.text.includes("https://deck.example" + field.related + suffix),
    );
    assert.ok(page.text.includes(field.guidance));
    assert.ok(page.text.includes(field.example));
    assert.ok(!page.text.includes("private-draft"));
  }
  for (const name of ["missing", "constructor", "__proto__", "missing/field"]) {
    const page = await getDoc("/doc/inputs/" + name, headers);
    assert.equal(page.status, 404);
    assert.ok(page.text.includes("Parent: " + index + " —"));
  }
});

test("/doc/panes/right lists both built-in and installed right-pane plugins", async (t) => {
  const { getDoc } = await setupDocApp(t);
  const res = await getDoc("/doc/panes/right");
  assert.equal(res.status, 200);
  assert.match(res.text, /`codex-deck\.files`/);
  assert.match(res.text, /`codex-deck\.git`/);
  assert.match(res.text, /`codex-deck\.turn-changes`/);
  assert.match(res.text, /`codex-deck\.running-sessions`/);
  assert.match(
    (await getDoc("/doc/panes/left")).text,
    /`codex-deck\.running-sessions`/,
  );
  assert.match(res.text, /`custom-board`/);
  assert.match(res.text, /\| Board \| `custom-board` \| `board` \| package \|/);
  assert.match(
    res.text,
    /http:\/\/127\.0\.0\.1:43210\/doc\/plugins\/custom-board/,
  );
});

test("/doc/plugins/:id/config explains configuration without leaking raw config or secret values", async (t) => {
  const { getDoc } = await setupDocApp(t);
  const detail = await getDoc("/doc/plugins/custom-board");
  assert.equal(detail.status, 200);
  assert.match(detail.text, /Right pane: \*\*Board\*\*/);
  assert.match(detail.text, /Settings page: \*\*Board Settings\*\*/);
  assert.match(detail.text, /Slot: `composer\.dock`/);
  assert.match(detail.text, /Renderer: `markdown-fence` match `kanban`/);
  assert.match(detail.text, /Menu item: `session-row`/);
  assert.match(
    detail.text,
    /## Exposed RPC service methods \(callable via HTTP\)/,
  );
  assert.match(
    detail.text,
    /POST http:\/\/127\.0\.0\.1:43210\/api\/plugins\/services\/custom-board\/listColumns/,
  );
  assert.match(
    detail.text,
    /POST http:\/\/127\.0\.0\.1:43210\/api\/plugins\/services\/custom-board\/setColumn/,
  );
  assert.match(
    detail.text,
    /GET http:\/\/127\.0\.0\.1:43210\/api\/plugins\/jobs\/<jobId>/,
  );

  const cfg = await getDoc("/doc/plugins/custom-board/config");
  assert.equal(cfg.status, 200);
  assert.match(
    cfg.text,
    /Parent: http:\/\/127\.0\.0\.1:43210\/doc\/plugins\/custom-board — /,
  );
  assert.match(cfg.text, /_Source file: `CONFIG\.md`_/);
  assert.match(
    cfg.text,
    /Set `columns` \(string\[\]\) and `autoSync` \(boolean\)\./,
  );
  assert.match(
    cfg.text,
    /## Exposed RPC service methods \(callable via HTTP\)/,
  );
  assert.match(
    cfg.text,
    /POST http:\/\/127\.0\.0\.1:43210\/api\/plugins\/services\/custom-board\/setColumn/,
  );
  assert.match(cfg.text, /-d '\{"params":\{\}\}'/);

  const scopedCfg = await getDoc(
    "/doc/plugins/custom-board/config?codexHome=work",
  );
  assert.equal(scopedCfg.status, 200);
  assert.match(
    scopedCfg.text,
    /POST http:\/\/127\.0\.0\.1:43210\/api\/plugins\/services\/custom-board\/setColumn\?codexHome=work/,
  );

  const apiDoc = await getDoc("/doc/api");
  assert.equal(apiDoc.status, 200);
  assert.match(
    apiDoc.text,
    /POST http:\/\/127\.0\.0\.1:43210\/api\/plugins\/services\/<service>\/<method>/,
  );
  assert.match(
    apiDoc.text,
    /http:\/\/127\.0\.0\.1:43210\/api\/plugins\/jobs\/<jobId>/,
  );
  assert.match(cfg.text, /- `autoSync`: boolean/);
  assert.match(cfg.text, /- `columns`: array \(3 items\)/);
  assert.match(cfg.text, /- `apiToken`: string/);
  assert.match(cfg.text, /- `BOARD_WEBHOOK_SECRET`/);
  assert.match(cfg.text, /\/api\/plugins\/custom-board\/config/);
  assert.match(cfg.text, /```deck-action/);
  // Never leak raw config values or secret values.
  assert.doesNotMatch(cfg.text, /TOP-SECRET-VALUE-DO-NOT-LEAK/);
  assert.doesNotMatch(cfg.text, /SUPER-PRIVATE-WEBHOOK-VALUE/);

  const readme = await getDoc("/doc/plugins/custom-board/readme");
  assert.equal(readme.status, 200);
  assert.match(readme.text, /Configure `columns` and `autoSync` in settings\./);
});

test("all built-in plugins serve README.md and CONFIG.md via /doc", async (t) => {
  const { getDoc } = await setupDocApp(t);
  const ids = [
    "codex-deck.core",
    ...DECK_BUILTIN_PLUGINS.map((meta) => meta.manifest.id),
  ];
  assert.equal(ids.length, 48);
  for (const id of ids) {
    const [readme, cfg] = await Promise.all([
      getDoc(`/doc/plugins/${id}/readme`),
      getDoc(`/doc/plugins/${id}/config`),
    ]);
    assert.equal(readme.status, 200, `${id} readme should return 200`);
    assert.match(
      readme.text,
      /_Source file: `README\.md`_/,
      `${id} readme should embed builtin-plugins README.md`,
    );
    assert.equal(cfg.status, 200, `${id} config should return 200`);
    assert.match(
      cfg.text,
      /_Source file: `CONFIG\.md`_/,
      `${id} config should embed builtin-plugins CONFIG.md`,
    );
    for (const [label, body] of [
      ["README.md", readme.text],
      ["CONFIG.md", cfg.text],
    ] as const) {
      assert.doesNotMatch(
        body,
        /127\.0\.0\.1:12001|localhost:12001/,
        `${id} ${label} must not hardcode localhost:12001`,
      );
      assert.doesNotMatch(
        body,
        /\/api\/plugins\/codex-deck\.[a-z0-9-]+\/(?:status|state)\b/,
        `${id} ${label} must not reference nonexistent /api/plugins/<id>/status or /state`,
      );
    }
  }
});

test("unknown /doc paths return 404 Markdown with nearest valid parent link", async (t) => {
  const { getDoc } = await setupDocApp(t);

  const missingPlugin = await getDoc("/doc/plugins/does-not-exist/config");
  assert.equal(missingPlugin.status, 404);
  assert.match(missingPlugin.contentType, /^text\/markdown/i);
  assert.match(
    missingPlugin.text,
    /Parent: http:\/\/127\.0\.0\.1:43210\/doc\/plugins — /,
  );

  const missingPane = await getDoc("/doc/panes/middle");
  assert.equal(missingPane.status, 404);
  assert.match(
    missingPane.text,
    /Parent: http:\/\/127\.0\.0\.1:43210\/doc\/panes — /,
  );

  const unknownTop = await getDoc("/doc/unknown/sub");
  assert.equal(unknownTop.status, 404);
  assert.match(unknownTop.text, /Parent: http:\/\/127\.0\.0\.1:43210\/doc — /);
});

test("static client scanner and config shape helper handle edge cases cleanly", () => {
  const scanned = scanPackageClientRegistrations(
    `ctx.panes.register('right', { id: dynamicId, title: 'Dynamic' });`,
    "Fallback",
  );
  assert.equal(scanned.rightPanes.length, 1);
  assert.equal(scanned.rightPanes[0].id, "(dynamic)");
  assert.equal(scanned.rightPanes[0].title, "Dynamic");
  assert.equal(scanned.rightPanes[0].dynamic, true);

  const shape = describeConfigShape({
    nested: { deep: { secret: "never-printed" } },
    count: 3,
  });
  assert.ok(shape.some((line) => line.includes("`count`: number")));
  assert.ok(!shape.join("\n").includes("never-printed"));
});
