import { expect, test } from "./helpers/codex-deck-fixture";
import { CodexDeckPage } from "./pages/codex-deck-page";
import { installPluginPackage } from "./helpers/plugin-packages";
import { testPluginUuid } from "../unit/test-utils";

test("GET /doc serves dynamic live Markdown with Parent links, right-pane plugins, and safe plugin config docs", async ({
  app,
  page,
  request,
}) => {
  await installPluginPackage(request, app.baseURL, {
    "plugin.json": JSON.stringify({
      id: "custom-inspector",
      uuid: testPluginUuid("custom-inspector"),
      name: "Custom Inspector",
      version: "1.0.0",
      description: "Inspects custom project metadata",
      client: "client.mjs",
      server: "server.mjs",
    }),
    "server.mjs": `let note = "initial";
    export default {
      provides: ["custom-inspector"],
      apply(ctx) {
        ctx.provide(
          "custom-inspector",
          {
            getNote: () => ({ note }),
            setNote: (params) => {
              note = String(params?.text ?? "");
              return { note };
            },
          },
          { expose: ["getNote", "setNote"] },
        );
      },
    };`,
    "client.mjs": `export default { apply(ctx) {
      ctx.panes.register("right", {
        id: "inspector",
        title: "Inspector",
        order: 80,
        component: {
          mount(el) {
            el.textContent = "Inspector body";
            return () => el.replaceChildren();
          },
        },
      });
    } };`,
    "README.md":
      "# Custom Inspector\n\nSet `refreshSeconds` to tune refresh frequency.\n",
    "CONFIG.md":
      "# Configuring Custom Inspector\n\n- `refreshSeconds` (`number`, default `30`): polling interval in seconds.\n",
  });

  const savedConfig = await request.put(
    `${app.baseURL}/api/plugins/custom-inspector/config`,
    {
      data: {
        config: {
          refreshSeconds: 15,
          apiToken: "do-not-leak-token-value",
        },
      },
    },
  );
  expect(savedConfig.ok()).toBe(true);

  // Root /doc uses the server's dynamic baseURL
  const rootRes = await request.get(`${app.baseURL}/doc`);
  expect(rootRes.status()).toBe(200);
  expect(rootRes.headers()["content-type"]).toContain("text/markdown");
  const rootText = await rootRes.text();
  expect(rootText).toContain(`${app.baseURL}/doc/panes/right`);
  expect(rootText).toContain(`${app.baseURL}/doc/plugins`);

  // /doc/panes/right has Parent link and lists both built-in and installed right-pane plugins
  const rightRes = await request.get(`${app.baseURL}/doc/panes/right`);
  expect(rightRes.status()).toBe(200);
  const rightText = await rightRes.text();
  expect(rightText).toMatch(
    new RegExp(
      `^Parent: ${app.baseURL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/doc/panes — .+`,
      "m",
    ),
  );
  expect(rightText).toContain("`codex-deck.files`");
  expect(rightText).toContain("`custom-inspector`");
  expect(rightText).toContain("Inspector");

  // /doc/plugins/custom-inspector/config has Parent link and redacts raw values
  const cfgRes = await request.get(
    `${app.baseURL}/doc/plugins/custom-inspector/config`,
  );
  expect(cfgRes.status()).toBe(200);
  const cfgText = await cfgRes.text();
  expect(cfgText).toContain(
    `Parent: ${app.baseURL}/doc/plugins/custom-inspector — `,
  );
  expect(cfgText).toContain("_Source file: `CONFIG.md`_");
  expect(cfgText).toContain("polling interval in seconds.");
  expect(cfgText).toContain("- `refreshSeconds`: number");
  expect(cfgText).toContain("- `apiToken`: string");
  expect(cfgText).not.toContain("do-not-leak-token-value");
  expect(cfgText).toContain(
    "## Exposed RPC service methods (callable via HTTP)",
  );
  expect(cfgText).toContain(
    `POST ${app.baseURL}/api/plugins/services/custom-inspector/setNote`,
  );

  // Calling the documented RPC endpoint directly over HTTP works end-to-end
  const setNoteRes = await request.post(
    `${app.baseURL}/api/plugins/services/custom-inspector/setNote`,
    { data: { params: { text: "updated via rpc" } } },
  );
  expect(setNoteRes.status()).toBe(200);
  expect(await setNoteRes.json()).toEqual({
    done: true,
    result: { note: "updated via rpc" },
  });
  const getNoteRes = await request.post(
    `${app.baseURL}/api/plugins/services/custom-inspector/getNote`,
    { data: { params: {} } },
  );
  expect(getNoteRes.status()).toBe(200);
  expect(await getNoteRes.json()).toEqual({
    done: true,
    result: { note: "updated via rpc" },
  });

  // Built-in plugin README.md and CONFIG.md are also served via /doc
  const builtinCfgRes = await request.get(
    `${app.baseURL}/doc/plugins/codex-deck.files/config`,
  );
  expect(builtinCfgRes.status()).toBe(200);
  expect(await builtinCfgRes.text()).toContain("_Source file: `CONFIG.md`_");
  const builtinReadmeRes = await request.get(
    `${app.baseURL}/doc/plugins/codex-deck.files/readme`,
  );
  expect(builtinReadmeRes.status()).toBe(200);
  expect(await builtinReadmeRes.text()).toContain("_Source file: `README.md`_");

  // /doc/plugins/custom-inspector/readme serves the package README
  const readmeRes = await request.get(
    `${app.baseURL}/doc/plugins/custom-inspector/readme`,
  );
  expect(readmeRes.status()).toBe(200);
  const readmeText = await readmeRes.text();
  expect(readmeText).toContain(
    `Parent: ${app.baseURL}/doc/plugins/custom-inspector — `,
  );
  expect(readmeText).toContain(
    "Set `refreshSeconds` to tune refresh frequency.",
  );

  // Unknown sub-path returns 404 Markdown with nearest valid Parent link (not HTML)
  const missingRes = await request.get(`${app.baseURL}/doc/panes/missing`);
  expect(missingRes.status()).toBe(404);
  expect(missingRes.headers()["content-type"]).toContain("text/markdown");
  const missingText = await missingRes.text();
  expect(missingText).toContain(`Parent: ${app.baseURL}/doc/panes — `);

  // Verify live AI assistant instructions in the browser contain dynamic /doc URLs
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await page
    .getByRole("button", { name: "Expand right pane", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Ask AI about Workspace tools", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByRole("button", { name: /Assistant instructions|Info/i })
    .click();
  await expect(dialog).toContainText(`${app.baseURL}/doc/panes/right`);
  await expect(dialog).toContainText(`${app.baseURL}/doc`);

  // Close workspace assistant, open installed right-pane plugin, verify its plugin + config doc URLs
  await dialog
    .getByRole("button", { name: "Close assistant", exact: true })
    .click();
  await page
    .locator(".pane-right")
    .getByRole("button", { name: "Inspector", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Ask AI about Inspector", exact: true })
    .click();
  const pluginDialog = page.getByRole("dialog");
  await pluginDialog
    .getByRole("button", { name: /Assistant instructions|Info/i })
    .click();
  await expect(pluginDialog).toContainText(
    `${app.baseURL}/doc/plugins/custom-inspector`,
  );
  await expect(pluginDialog).toContainText(
    `${app.baseURL}/doc/plugins/custom-inspector/config`,
  );
  await expect(pluginDialog).toContainText(
    "/api/plugins/services/<service>/<method>",
  );
});
