import { existsSync } from "node:fs";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "./helpers/codex-deck-fixture";

// A fresh Deck home ships this feature enabled, without installing a package.
test.beforeEach(async ({ app, request }) => {
  await expect
    .poll(async () => {
      const response = await request.get(app.baseURL + "/api/plugins");
      const data = await response.json();
      return data.plugins.find(
        (item: { info: { id: string } }) =>
          item.info.id === "codex-deck.agent-config",
      );
    })
    .toMatchObject({
      info: { source: "builtin" },
      enabled: true,
      state: { kind: "active" },
    });
  expect(
    existsSync(
      join(app.rootDir, "codex-deck", "plugins", "codex-deck.agent-config"),
    ),
  ).toBe(false);
});

test("the built-in isolates two Kimi homes, concurrent saves and a moved folder without starting ACP", async ({
  app,
  request,
}) => {
  const root = await realpath(app.rootDir);
  const selected = join(root, "kimi-selected");
  const other = join(root, "kimi-environment");
  const original = 'default_model = "first"\n[thinking]\neffort = "low"\n';
  for (const dir of [selected, other]) {
    await mkdir(dir);
    await writeFile(join(dir, "config.toml"), original);
  }
  const post = (method: string, params: unknown) =>
    request.post(app.baseURL + "/api/plugins/services/" + method, {
      data: { params },
    });
  const call = async (method: string, params: unknown) => {
    const response = await post(method, params);
    expect(response.status(), await response.text()).toBe(200);
    return (await response.json()).result;
  };
  const env = {
    KIMI_CODE_HOME: other,
    KIMI_MODEL_NAME: "",
    KIMI_MODEL_THINKING_EFFORT: "",
  };
  const move = (path: string) =>
    call("codex-deck.agents/saveSettings", {
      settings: {
        homes: [
          { id: "primary", type: "kimi", env, path },
          { id: "secondary", type: "kimi", env },
        ],
      },
    });
  await move(selected);
  const origin = "agent:primary";
  const initial = await call("codex-deck.agent-config/inspect", { origin });
  const second = await call("codex-deck.agent-config/inspect", {
    origin: "agent:secondary",
  });
  expect(initial).toMatchObject({
    path: join(selected, "config.toml"),
    model: "first",
    effort: "low",
  });
  expect(second.path).toBe(join(other, "config.toml"));
  expect(second.version).not.toBe(initial.version);
  const save = (version: string, model: string) =>
    post("codex-deck.agent-config/save", {
      origin,
      version,
      changes: { model },
    });
  expect((await save(second.version, "wrong-home")).status()).toBe(409);
  const attempts = await Promise.all([
    save(initial.version, "one"),
    save(initial.version, "two"),
  ]);
  expect(attempts.map((result) => result.status()).sort()).toEqual([200, 409]);
  const saved = await call("codex-deck.agent-config/inspect", { origin });
  expect(saved.model).toBe(attempts[0].ok() ? "one" : "two");
  // Point the same ID at the other folder while the old editor is open.
  await move(other);
  expect((await save(saved.version, "stale")).status()).toBe(409);
  expect(
    (
      await post("codex-deck.agent-config/readFile", {
        origin,
        version: saved.version,
      })
    ).status(),
  ).toBe(409);
  expect((await call("codex-deck.agent-config/inspect", { origin })).path).toBe(
    second.path,
  );
  expect(await readFile(second.path, "utf8")).toBe(original);
  expect(await readFile(initial.path, "utf8")).toBe(
    original.replace("first", saved.model),
  );
  for (const agentId of ["primary", "secondary"]) {
    expect(await call("codex-deck.agents/status", { agentId })).toMatchObject({
      state: "down",
    });
  }
});

test("model-specific effort follows untouched defaults and preserves deliberate edits", async ({
  app,
  page,
  request,
}) => {
  const root = await realpath(app.rootDir);
  const selected = join(root, "kiro-selected");
  const file = join(selected, "settings", "cli.json");
  const first = "claude-sonnet-4.6";
  const second = "gpt-5.6-sol";
  const initial = {
    "chat.defaultModel": first,
    "chat.modelDefaults": {
      [first]: { output_config: { effort: "high", max_tokens: 8192 } },
      [second]: { reasoning: { effort: "medium" }, temperature: 0.5 },
    },
    "other.setting": true,
  };
  await mkdir(join(selected, "settings"), { recursive: true });
  await writeFile(file, JSON.stringify(initial));
  const call = async (method: string, params: unknown) => {
    const response = await request.post(
      app.baseURL + "/api/plugins/services/" + method,
      { data: { params } },
    );
    expect(response.ok(), await response.text()).toBeTruthy();
    return (await response.json()).result;
  };
  await call("codex-deck.agents/saveSettings", {
    settings: {
      homes: [{ id: "kiro", type: "kiro", env: { KIRO_HOME: selected } }],
    },
  });
  // This editor test needs no installed Kiro binary or ACP process.
  await page.route("**/api/codex-homes", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    for (const home of data.homes)
      if (home.id === "agent:kiro") home.available = true;
    await route.fulfill({ response, json: data });
  });
  await page.goto(app.baseURL + "/#agent:kiro", {
    waitUntil: "domcontentloaded",
  });
  await page
    .getByRole("button", { name: "New session", exact: true })
    .first()
    .click();
  await page
    .getByRole("region", { name: "Agent defaults" })
    .getByRole("button", { name: "Edit defaults" })
    .click();
  const editor = page.getByRole("region", { name: "Agent configuration" });
  const model = editor.getByLabel("Model ID");
  const effort = editor.getByLabel("Reasoning effort");
  await expect(model).toHaveValue(first);
  await expect(effort).toHaveValue("high");
  await model.fill(second);
  await expect(effort).toHaveValue("medium");
  await model.fill(first);
  await expect(effort).toHaveValue("high");
  await expect(
    editor.getByRole("button", { name: "Review changes" }),
  ).toBeHidden();
  // An explicit edit survives a model whose saved default happens to match it.
  await effort.fill("medium");
  await model.fill(second);
  await model.fill(first);
  await expect(effort).toHaveValue("medium");
  await editor.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(effort).toHaveValue("high");
  await model.fill(second);
  await editor.getByRole("button", { name: "Review changes" }).click();
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual(initial);
  const saveRequest = page.waitForRequest(
    (req) =>
      new URL(req.url()).pathname.endsWith("/codex-deck.agent-config/save") &&
      req.method() === "POST",
  );
  await editor.getByRole("button", { name: "Save changes" }).click();
  expect((await saveRequest).postDataJSON().params.changes).toEqual({
    model: second,
  });
  await expect(editor.getByRole("status")).toContainText("Saved");
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
    ...initial,
    "chat.defaultModel": second,
  });
  // Clearing effort is also deliberate, and only clears the selected model.
  await effort.fill("");
  await model.fill(first);
  await expect(effort).toHaveValue("");
  await editor.getByRole("button", { name: "Review changes" }).click();
  await editor.getByRole("button", { name: "Save changes" }).click();
  await expect(editor.getByRole("status")).toContainText("Saved");
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
    ...initial,
    "chat.modelDefaults": {
      ...initial["chat.modelDefaults"],
      [first]: { output_config: { max_tokens: 8192 } },
    },
  });
  expect(
    await call("codex-deck.agents/status", { agentId: "kiro" }),
  ).toMatchObject({
    state: "down",
  });
});

test("DeepSeek ACP defaults appear in the normal composer toolbar before session creation", async ({
  app,
  page,
  request,
}) => {
  const root = await realpath(app.rootDir);
  const selected = join(root, "dsh-selected");
  const other = join(root, "dsh-ignored");
  await mkdir(join(selected, "profiles", "acp"), { recursive: true });
  await mkdir(other);
  const file = join(selected, "profiles", "acp", "cordis.patch.yml");
  const patch = `- id: llm-pi-ai
  config:
    providers:
      one:
        reasoning: max
        models:
          - id: same
            reasoningEfforts: {low: low, high: high, max: max}
      two:
        reasoning: high
        models:
          - id: same
            reasoningEfforts: {low: low, high: high, max: max}
- id: agent-default-model
  config: {provider: one, model: interactive-only}
- id: acp
  config: {provider: two, model: same}
`;
  await writeFile(file, patch);
  const saved = await request.post(
    app.baseURL + "/api/plugins/services/codex-deck.agents/saveSettings",
    {
      data: {
        params: {
          settings: {
            homes: [
              {
                id: "native",
                label: "Native ACP",
                type: "custom",
                command: process.execPath,
                args: [join(process.cwd(), "tests/helpers/mock-acp-agent.mjs")],
                path: selected,
                homeEnv: "DSH_HOME",
                env: { DSH_HOME: other, MOCK_ACP_HOME: selected },
              },
            ],
          },
        },
      },
    },
  );
  expect(saved.ok(), await saved.text()).toBeTruthy();
  await page.addInitScript(
    (cwd) =>
      localStorage.setItem(
        "codex-deck.agents.last-cwd",
        JSON.stringify({ native: cwd }),
      ),
    app.projects.alpha,
  );
  let createdSessions = 0;
  page.on("request", (pending) => {
    if (pending.url().endsWith("/codex-deck.agents/newSession"))
      createdSessions += 1;
  });
  await page.goto(app.baseURL + "/#agent:native", {
    waitUntil: "domcontentloaded",
  });
  await page
    .getByRole("button", { name: "New session", exact: true })
    .first()
    .click();
  const toolbar = page.locator(".composer-card");
  const model = toolbar.getByRole("button", {
    name: "same (two)",
    exact: true,
  });
  const effort = toolbar.getByRole("button", { name: "high", exact: true });
  await expect(model).toBeVisible();
  await expect(effort).toBeVisible();
  await expect(
    page.getByRole("combobox", { name: /Model|Reasoning effort/ }),
  ).toHaveCount(0);
  const composer = page.getByPlaceholder("Ask Native ACP anything...");
  expect((await model.boundingBox())!.y).toBeGreaterThan(
    (await composer.boundingBox())!.y,
  );
  await model.click();
  await page
    .getByRole("listbox", { name: "Model", exact: true })
    .getByRole("option", { name: "same (one)", exact: true })
    .click();
  await expect(
    toolbar.getByRole("button", { name: "max", exact: true }),
  ).toBeVisible();
  expect(createdSessions).toBe(0);
  expect(existsSync(join(selected, "sessions.json"))).toBe(false);
  expect(await readFile(file, "utf8")).toBe(patch);
});

for (const theme of ["dark", "light"] as const) {
  test(
    "Agent config previews a custom home, edits it, and applies draft choices in " +
      theme +
      " mode",
    async ({ app, page, request }, testInfo) => {
      await page.addInitScript(
        (value) => localStorage.setItem("codex-deck:theme:v1", value),
        theme,
      );
      const root = await realpath(app.rootDir);
      const selected = join(root, "chosen");
      const other = join(root, "ignored");
      const file = join(selected, "config.json");
      const sessions = join(selected, "sessions.json");
      const started = join(root, "started.json");
      const initial = { model: "fast", effort: "low", key: "keep-private" };
      await mkdir(selected);
      await mkdir(other);
      await writeFile(file, JSON.stringify(initial));
      await writeFile(join(other, "config.json"), "{}");
      const call = async (service: string, method: string, params: unknown) => {
        const response = await request.post(
          app.baseURL + "/api/plugins/services/" + service + "/" + method,
          { data: { params } },
        );
        expect(response.ok(), await response.text()).toBeTruthy();
        return (await response.json()).result;
      };
      const origin = "agent:demo";
      await call("codex-deck.agents", "saveSettings", {
        settings: {
          homes: [
            {
              id: "demo",
              label: "Demo Agent",
              type: "custom",
              command: process.execPath,
              args: [join(process.cwd(), "tests/helpers/mock-acp-agent.mjs")],
              path: selected,
              homeEnv: "MOCK_ACP_HOME",
              env: { MOCK_ACP_HOME: other, MOCK_ACP_ENV_FILE: started },
            },
          ],
        },
      });
      const config = await request.put(
        app.baseURL + "/api/plugins/codex-deck.agent-config/config",
        {
          data: {
            config: {
              custom: {
                demo: {
                  homeEnv: "MOCK_ACP_HOME",
                  file: "config.json",
                  model: "model",
                  effort: "effort",
                },
              },
            },
          },
        },
      );
      expect(config.ok(), await config.text()).toBeTruthy();
      const info = await call("codex-deck.agent-config", "inspect", { origin });
      expect(info).toMatchObject({ path: file, model: "fast", effort: "low" });
      expect(JSON.stringify(info)).not.toContain(initial.key);
      expect(existsSync(started)).toBe(false);
      expect(existsSync(sessions)).toBe(false);
      await page.addInitScript(
        (cwd) =>
          localStorage.setItem(
            "codex-deck.agents.last-cwd",
            JSON.stringify({ demo: cwd }),
          ),
        app.projects.alpha,
      );
      const stored = async () => JSON.parse(await readFile(sessions, "utf8"));
      await page.goto(app.baseURL + "/#agent:demo", {
        waitUntil: "domcontentloaded",
      });
      const composer = page.getByPlaceholder("Ask Demo Agent anything...");
      const newSession = page
        .getByRole("button", { name: "New session", exact: true })
        .first();
      await newSession.click();
      await expect(composer).toBeVisible();
      const draft = page.getByRole("region", { name: "Agent defaults" });
      const toolbar = page.locator(".composer-card");
      const model = toolbar.locator('button[aria-haspopup="listbox"]').nth(0);
      const effort = toolbar.locator('button[aria-haspopup="listbox"]').nth(1);
      const revealControls = async () => {
        await expect(async () => {
          const show = toolbar.getByRole("button", { name: "Show controls" });
          if (await show.isVisible()) await show.click();
          await expect(model).toBeVisible({ timeout: 500 });
        }).toPass({ timeout: 5000 });
      };
      const choose = async (
        picker: "Model" | "Reasoning effort",
        value: string,
      ) => {
        await revealControls();
        await (picker === "Model" ? model : effort).click();
        const input = page.getByRole("textbox", { name: picker, exact: true });
        await input.fill(value);
        await input.press("Enter");
        await revealControls();
      };
      await expect(draft.getByRole("status")).toHaveText("Home config");
      await expect(draft.getByRole("combobox")).toHaveCount(0);
      await expect(model).toHaveText("fast");
      await expect(model).toBeVisible();
      await expect(effort).toHaveText("low");
      expect((await model.boundingBox())!.y).toBeGreaterThan(
        (await composer.boundingBox())!.y,
      );
      expect(existsSync(sessions)).toBe(false);
      // The mock ignores config.json. An untouched preview leaves ACP in charge.
      await composer.fill("First message");
      await composer.press("Enter");
      await expect(composer).toHaveValue("");
      await expect(
        page.getByRole("button", { name: "medium", exact: true }),
      ).toBeVisible();
      expect((await stored())[0].effort).toBeUndefined();
      if (theme === "light") {
        await page.setViewportSize({ width: 390, height: 844 });
        const collapse = page.getByRole("button", {
          name: "Collapse left pane",
        });
        if (await collapse.isVisible()) await collapse.click();
        const showControls = toolbar.getByRole("button", {
          name: "Show controls",
        });
        if (await showControls.isVisible()) await showControls.click();
      }
      await newSession.click();
      await revealControls();
      await expect(draft.getByRole("status")).toHaveText("Home config");
      await draft.getByRole("button", { name: "Use shown defaults" }).click();
      await expect(draft.getByRole("status")).toContainText(
        "this session only",
      );
      await draft.getByRole("button", { name: "Reset" }).click();
      expect(await stored()).toHaveLength(1);
      await composer.fill("Check new settings");
      await draft.getByRole("button", { name: "Edit defaults" }).click();
      const editor = page.getByRole("region", { name: "Agent configuration" });
      await expect(editor.getByText(file, { exact: true })).toBeVisible();
      await expect(editor.getByLabel("Model ID")).toHaveValue("fast");
      await expect(editor.getByLabel("Reasoning effort")).toHaveValue("low");
      await editor.getByLabel("Reasoning effort").fill("medium");
      await editor.getByRole("button", { name: "Review changes" }).click();
      expect(JSON.parse(await readFile(file, "utf8"))).toEqual(initial);
      await page.screenshot({ path: testInfo.outputPath("editor.png") });
      await editor.getByRole("button", { name: "Save changes" }).click();
      await expect(editor.getByRole("status")).toContainText("Saved");
      const saved = { ...initial, effort: "medium" };
      expect(JSON.parse(await readFile(file, "utf8"))).toEqual(saved);
      expect(await readFile(join(other, "config.json"), "utf8")).toBe("{}");
      await page.getByRole("button", { name: "Close settings" }).click();
      await expect(composer).toHaveValue("Check new settings");
      await expect(effort).toHaveText("medium");
      await expect(
        draft.getByRole("button", { name: "Use shown defaults" }),
      ).toBeHidden();
      await choose("Model", "smart");
      await choose("Reasoning effort", "high");
      await page.screenshot({ path: testInfo.outputPath("draft.png") });
      await composer.press("Enter");
      await expect(composer).toHaveValue("");
      await expect
        .poll(async () => (await stored())[1])
        .toMatchObject({
          model: "smart",
          effort: "high",
          history: expect.arrayContaining([
            expect.objectContaining({ sessionUpdate: "user_message_chunk" }),
          ]),
        });
      expect(JSON.parse(await readFile(file, "utf8"))).toEqual(saved);
      expect(existsSync(join(other, "sessions.json"))).toBe(false);
      // A new draft starts clean, even when it uses the same project.
      await newSession.click();
      await revealControls();
      await expect(model).toHaveText("Fast");
      await choose("Model", "missing-model");
      await expect(model).toHaveText("missing-model");
      await composer.fill("Keep this text");
      await composer.press("Enter");
      await expect(
        page.getByText(/selected model is unavailable/).first(),
      ).toBeVisible();
      await expect(composer).toHaveValue("Keep this text");
      expect((await stored())[2].history).toEqual([]);
      await composer.press("Enter");
      await expect(composer).toHaveValue("");
      await expect
        .poll(async () => (await stored())[2].history)
        .toContainEqual(
          expect.objectContaining({ sessionUpdate: "user_message_chunk" }),
        );
      expect(await stored()).toHaveLength(3);

      if (theme === "dark") {
        await newSession.click();
        await draft.getByRole("button", { name: "Edit defaults" }).click();
        await editor.getByRole("button", { name: "Edit file" }).click();
        const raw = editor.getByLabel("File contents");
        await expect(raw).toHaveValue(await readFile(file, "utf8"));
        await raw.fill('{"model":');
        await editor.getByRole("button", { name: "Review changes" }).click();
        await editor.getByRole("button", { name: "Save changes" }).click();
        await expect(editor.getByRole("alert")).toContainText("Invalid JSON");
        expect(JSON.parse(await readFile(file, "utf8"))).toEqual(saved);
        await raw.fill(JSON.stringify({ ...saved, extra: true }));
        await editor.getByRole("button", { name: "Review changes" }).click();
        const secondClient = await call("codex-deck.agent-config", "inspect", {
          origin,
        });
        await call("codex-deck.agent-config", "save", {
          origin,
          version: secondClient.version,
          changes: { model: "smart" },
        });
        await editor.getByRole("button", { name: "Save changes" }).click();
        await expect(editor.getByRole("alert")).toContainText("Reload");
        await expect(raw).toHaveValue(
          JSON.stringify({ ...saved, extra: true }),
        );
        expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
          ...saved,
          model: "smart",
        });
        page.once("dialog", (dialog) => dialog.accept());
        await editor.getByRole("button", { name: "Reload" }).click();
        await expect(editor.getByLabel("Model ID")).toHaveValue("smart");
        await editor.getByRole("button", { name: "Edit file" }).click();
        await raw.fill(JSON.stringify({ ...saved, extra: true }));
        await editor.getByRole("button", { name: "Review changes" }).click();
        await editor.getByRole("button", { name: "Save changes" }).click();
        await expect(editor.getByRole("status")).toContainText("Saved");
        expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
          ...saved,
          extra: true,
        });
      }
    },
  );
}
