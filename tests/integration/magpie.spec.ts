import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "./helpers/codex-deck-fixture";
import { installPluginPackage } from "./helpers/plugin-packages";
import { CodexDeckPage } from "./pages/codex-deck-page";

test("global Magpie picker keeps the model and effort through a draft's first send", async ({
  app,
  request,
  page,
}) => {
  const directory = "examples/deck-plugins/magpie";
  const files: Record<string, string> = {};
  for (const name of await readdir(directory)) {
    if (
      name === "plugin.json" ||
      (name.endsWith(".mjs") && !name.endsWith(".test.mjs"))
    )
      files[name] = await readFile(join(directory, name), "utf8");
  }
  await installPluginPackage(request, app.baseURL, files, "global");

  // Exercise the real pane, shell and composer with deterministic service
  // replies. No Magpie instance, Codex login or model requests are needed.
  const model = "example/second";
  const effort = "medium";
  const initial = "example/first";
  const cwd = app.projects.alpha;
  const changes: string[] = [];
  await page.route("**/api/plugins/services/magpie/*", (route) => {
    const method = new URL(route.request().url()).pathname.split("/").at(-1)!;
    const { params } = route.request().postDataJSON();
    expect(params.origin).toBe("main");
    const answer = (result: unknown) =>
      route.fulfill({ json: { done: true, result } });
    if (method === "inspect")
      return answer({
        kind: "codex",
        origin: "main",
        label: "Main",
        connected: true,
        projectConnected: true,
        provider: "magpie_deck",
        model: initial,
        effort,
        version: "original",
      });
    if (method === "catalog")
      return answer({
        gateway: "http://127.0.0.1:3425",
        models: [initial, model].map((id) => ({
          id,
          label: id,
          provider: "example",
          efforts: [effort],
          effort,
        })),
      });
    if (method === "prepareSession") {
      expect(params).toEqual({ origin: "main", cwd, model });
      return answer({ cwd, model, effort });
    }
    changes.push(method);
    return route.abort();
  });
  const threadId = "aaaaaaaa-2222-4444-8888-111111111111";
  const created: unknown[] = [];
  const sent: unknown[] = [];
  await page.route("**/api/codex/threads", (route) => {
    created.push(route.request().postDataJSON());
    return route.fulfill({ json: { threadId, cwd } });
  });
  await page.route("**/api/codex/threads/*/messages*", (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ json: { turnId: "first" } });
  });
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await ui.selectSession("Review the launch checklist");
  await page.getByRole("button", { name: "New session", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "New session setup" }),
  ).toBeVisible();
  const composer = page.getByPlaceholder("Ask Codex anything...");
  await composer.fill("Check the draft");
  await page.getByRole("button", { name: "Expand right pane" }).click();
  await expect(
    page.locator(
      '[data-right-pane-guide-entry="hooks"] + [data-right-pane-guide-entry="plugin:magpie/magpie"]',
    ),
  ).toBeVisible();
  await page.getByRole("button", { name: "Magpie", exact: true }).click();
  const pane = page.getByRole("main", { name: "Magpie" });
  const picker = pane.getByRole("combobox", { name: "Codex model" });
  await expect(picker).toHaveValue(initial);
  await pane.getByRole("searchbox").fill("second");
  await expect(picker).toHaveValue(model);
  await pane.getByRole("button", { name: "Set home default" }).click();
  await expect(pane.getByText(/config[.]toml/)).toContainText(model);
  await pane.getByRole("button", { name: "Cancel" }).click();
  await pane.getByRole("button", { name: "Use in this draft" }).click();
  await expect(pane.getByRole("status")).toContainText(model);
  await expect(composer).toHaveValue("Check the draft");
  expect(changes).toEqual([]);
  expect(created).toEqual([]);
  expect(sent).toEqual([]);
  await composer.press("Enter");
  await expect.poll(() => sent.length).toBe(1);
  expect(created).toEqual([expect.objectContaining({ cwd, model, effort })]);
  expect(sent[0]).toMatchObject({ cwd, model, effort });
});
