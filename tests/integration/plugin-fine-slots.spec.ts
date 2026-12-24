import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "./helpers/codex-deck-fixture";
import { CodexDeckPage } from "./pages/codex-deck-page";
import { installPluginPackage } from "./helpers/plugin-packages";
import {
  responseItemMessageLine,
  responseItemRawLine,
  testPluginUuid,
} from "../unit/test-utils";

const SESSION = "Review the launch checklist";

function clientPackage(
  id: string,
  name: string,
  client: string,
  manifest: Record<string, unknown> = {},
) {
  return {
    "plugin.json": JSON.stringify({
      id,
      uuid: testPluginUuid(id),
      name,
      version: "1.0.0",
      description: name,
      client: "client.mjs",
      ...manifest,
    }),
    "client.mjs": client,
  };
}

test("a package uses fine-grained slots, keyed renderers, and structured menus, with safe-mode recovery", async ({
  app,
  page,
  request,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(String(error)));

  await appendFile(
    join(app.rootDir, "sessions", `${app.sessions.alpha}.jsonl`),
    `${[
      responseItemMessageLine(
        "assistant",
        [
          "Diagram preview:",
          "",
          "```mermaid",
          "graph TD",
          "  A-->B",
          "```",
          "",
          "```broken",
          "fallback-code-body",
          "```",
        ].join("\n"),
      ),
      responseItemRawLine({
        type: "function_call",
        call_id: "call_mcp_1",
        name: "mcp__github__list_issues",
        arguments: JSON.stringify({ repo: "codex-deck" }),
      }),
      responseItemRawLine({
        type: "function_call_output",
        call_id: "call_mcp_1",
        output: "issue-123",
      }),
    ].join("\n")}\n`,
    "utf-8",
  );

  await installPluginPackage(
    request,
    app.baseURL,
    clientPackage(
      "fine-hooks",
      "Fine hooks",
      `export default { apply(ctx) {
        const badge = (attr, text) => ({
          mount(el, props) {
            const node = document.createElement("span");
            node.setAttribute(attr, typeof text === "function" ? text(props) : text);
            node.textContent = typeof text === "function" ? text(props) : text;
            el.replaceChildren(node);
            return {
              update(next) {
                const value = typeof text === "function" ? text(next) : text;
                node.setAttribute(attr, value);
                node.textContent = value;
              },
              dispose() { el.replaceChildren(); },
            };
          },
        });

        ctx.slots.register("session-list.row-badges", {
          id: "row-badge",
          component: badge("data-fine-row-badge", (p) => p.sessionId),
        });
        ctx.slots.register("conversation.header.leading", {
          id: "hdr-leading",
          component: badge("data-fine-hdr-leading", (p) => "Lead:" + p.session.id.slice(0, 4)),
        });
        ctx.slots.register("conversation.header.actions", {
          id: "hdr-action",
          component: badge("data-fine-hdr-action", "HdrBtn"),
        });
        ctx.slots.register("message.actions", {
          id: "msg-action",
          component: badge("data-fine-msg-action", "Star"),
        });
        ctx.slots.register("message.footer", {
          id: "msg-footer",
          component: badge("data-fine-msg-footer", (p) => "Foot:" + p.message.type),
        });
        ctx.slots.register("composer.dock", {
          id: "dock",
          component: {
            mount(el, props) {
              let current = props;
              const btn = document.createElement("button");
              btn.type = "button";
              btn.dataset.fineDockInsert = "";
              btn.textContent = "Insert snippet";
              btn.onclick = () => current.insertText("Draft snippet");
              el.replaceChildren(btn);
              return {
                update(next) { current = next; },
                dispose() { el.replaceChildren(); },
              };
            },
          },
        });
        ctx.slots.register("composer.actions", {
          id: "composer-action",
          component: badge("data-fine-composer-action", "Snip"),
        });
        ctx.slots.register("composer.toolbar.left", {
          id: "tb-left",
          component: badge("data-fine-toolbar-left", "L-tool"),
        });
        ctx.slots.register("composer.toolbar.right", {
          id: "tb-right",
          component: badge("data-fine-toolbar-right", "R-tool"),
        });

        ctx.renderers.register("markdown-fence", {
          id: "mermaid",
          match: "mermaid",
          component: {
            mount(el, props) {
              const banner = document.createElement("div");
              banner.dataset.fineFence = props.language;
              banner.textContent = "Mermaid:" + props.code.split("\\n")[0];
              const body = document.createElement("div");
              el.replaceChildren(banner, body);
              const stop = props.renderDefault(body);
              return () => { stop(); el.replaceChildren(); };
            },
          },
        });
        ctx.renderers.register("markdown-fence", {
          id: "broken-fence",
          match: "broken",
          component: {
            mount() { throw new Error("fence boom"); },
          },
        });
        ctx.renderers.register("tool-use", {
          id: "mcp-use",
          match: "mcp__*",
          component: {
            mount(el, props) {
              const tag = document.createElement("div");
              tag.dataset.fineToolUse = props.toolName;
              tag.textContent = "ToolUse:" + props.toolName;
              const body = document.createElement("div");
              el.replaceChildren(tag, body);
              const stop = props.renderDefault(body);
              return () => { stop(); el.replaceChildren(); };
            },
          },
        });
        ctx.renderers.register("tool-result", {
          id: "mcp-res",
          match: "mcp__*",
          component: {
            mount(el, props) {
              const tag = document.createElement("div");
              tag.dataset.fineToolResult = props.toolName;
              tag.textContent = "ToolRes:" + props.toolName;
              const body = document.createElement("div");
              el.replaceChildren(tag, body);
              const stop = props.renderDefault(body);
              return () => { stop(); el.replaceChildren(); };
            },
          },
        });
        ctx.renderers.register("message", {
          id: "asst-wrap",
          match: "assistant",
          component: {
            mount(el, props) {
              const wrap = document.createElement("div");
              wrap.dataset.fineMsgWrap = props.message.type;
              el.replaceChildren(wrap);
              const stop = props.renderDefault(wrap);
              return () => { stop(); el.replaceChildren(); };
            },
          },
        });

        ctx.menus.register("session-row", {
          id: "inspect-row",
          label: "Inspect row",
          icon: "sparkles",
          run(row) {
            ctx.notify.toast({ message: "Row:" + row.sessionId.slice(0, 8) });
          },
        });
        ctx.menus.register("conversation-header", {
          id: "export-note",
          label: "Export note",
          detail: "Save markdown",
          icon: "file-text",
          run(hdr) {
            ctx.notify.toast({ message: "Hdr:" + hdr.session.id.slice(0, 8) });
          },
        });
        ctx.menus.register("project-group", {
          id: "proj-info",
          label: "Project info",
          icon: "folder",
          run(group) {
            ctx.notify.toast({ message: "Proj:" + group.label });
          },
        });
      } };`,
    ),
  );

  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);

  // Select alpha session first (or verify if already active) and check fence crash fallback immediately
  await ui.selectSession(SESSION);
  await expect(page.getByText("fence boom").first()).toBeVisible();
  await expect(page.getByText("fallback-code-body")).toBeVisible();

  // Session row badge slot, session-row menu, and project-group menu
  await expect(
    page.locator(`[data-fine-row-badge="${app.sessions.alpha}"]`),
  ).toBeVisible();
  await page
    .getByRole("button", {
      name: `Session actions ${app.sessions.alpha}`,
      exact: true,
    })
    .click();
  await page
    .getByRole("menuitem", { name: "Inspect row", exact: true })
    .click();
  await expect(page.getByText("Row:11111111").first()).toBeVisible();

  await page
    .getByRole("button", {
      name: "Project actions project-alpha",
      exact: true,
    })
    .click();
  await page
    .getByRole("menuitem", { name: "Project info", exact: true })
    .click();
  await expect(page.getByText("Proj:project-alpha").first()).toBeVisible();

  // Header slots & conversation-header overflow menu
  await expect(page.locator("[data-fine-hdr-leading]")).toContainText(
    "Lead:1111",
  );
  await expect(page.locator("[data-fine-hdr-action]")).toContainText("HdrBtn");
  await page
    .getByRole("button", { name: "More conversation actions", exact: true })
    .click();
  await page.getByRole("menuitem", { name: /Export note/ }).click();
  await expect(page.getByText("Hdr:11111111").first()).toBeVisible();

  // Message renderer wrapper, message slots, and markdown-fence renderer
  await expect(
    page.locator('[data-fine-msg-wrap="assistant"]').first(),
  ).toBeVisible();
  await expect(page.getByText("The deployment steps are ready.")).toBeVisible();
  await expect(page.locator("[data-fine-msg-footer]").first()).toContainText(
    "Foot:",
  );
  await expect(page.locator("[data-fine-msg-action]").first()).toBeAttached();
  await expect(page.locator('[data-fine-fence="mermaid"]')).toContainText(
    "Mermaid:graph TD",
  );
  await expect(page.locator("code", { hasText: "A-->B" })).toBeVisible();

  // Expand folded tool-call summary line & rail group, then verify tool-use & tool-result "mcp__*" renderers
  await page.getByRole("button", { name: /Used a tool/ }).click();
  await page
    .getByRole("button", { name: "Expand this default block group" })
    .click();
  await expect(
    page.locator('[data-fine-tool-use="mcp__github__list_issues"]'),
  ).toBeVisible();
  await expect(
    page.locator('[data-fine-tool-result="mcp__github__list_issues"]'),
  ).toBeVisible();

  // Composer slots & interactive insertText callback
  await expect(page.locator("[data-fine-toolbar-left]")).toContainText(
    "L-tool",
  );
  await expect(page.locator("[data-fine-toolbar-right]")).toContainText(
    "R-tool",
  );
  await expect(page.locator("[data-fine-composer-action]")).toContainText(
    "Snip",
  );
  await page.locator("[data-fine-dock-insert]").click();
  await expect(page.locator("textarea").first()).toHaveValue("Draft snippet");

  // Exercise light theme rendering without errors
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
  });
  await expect(page.locator('[data-fine-fence="mermaid"]')).toBeVisible();
  expect(pageErrors).toEqual([]);

  // Safe mode removes every package slot, renderer, and menu item cleanly
  await page.goto(`${app.baseURL}/?safeMode=1`);
  await ui.selectSession(SESSION);
  await expect(page.getByText("The deployment steps are ready.")).toBeVisible();
  await expect(page.locator("[data-fine-row-badge]")).toHaveCount(0);
  await expect(page.locator("[data-fine-hdr-leading]")).toHaveCount(0);
  await expect(page.locator("[data-fine-hdr-action]")).toHaveCount(0);
  await expect(page.locator("[data-fine-msg-wrap]")).toHaveCount(0);
  await expect(page.locator("[data-fine-msg-footer]")).toHaveCount(0);
  await expect(page.locator("[data-fine-fence]")).toHaveCount(0);
  await expect(page.locator("[data-fine-tool-use]")).toHaveCount(0);
  await expect(page.locator("[data-fine-tool-result]")).toHaveCount(0);
  await expect(page.locator("[data-fine-dock-insert]")).toHaveCount(0);
  await expect(page.locator("[data-fine-toolbar-left]")).toHaveCount(0);
  await expect(
    page.getByRole("button", {
      name: "More conversation actions",
      exact: true,
    }),
  ).toHaveCount(0);
});

test("plugins.patch.jsonc hides fine slots and renderers and renames menu items live", async ({
  app,
  page,
  request,
}) => {
  await appendFile(
    join(app.rootDir, "sessions", `${app.sessions.alpha}.jsonl`),
    `${responseItemMessageLine("assistant", "```mermaid\ngraph LR\n  X-->Y\n```")}\n`,
    "utf-8",
  );

  await installPluginPackage(
    request,
    app.baseURL,
    clientPackage(
      "patch-fine",
      "Patch fine",
      `export default { apply(ctx) {
        ctx.slots.register("composer.dock", {
          id: "dock",
          component: {
            mount(el) {
              el.innerHTML = "<div data-patch-dock>Patchable dock</div>";
              return () => el.replaceChildren();
            },
          },
        });
        ctx.renderers.register("markdown-fence", {
          id: "mermaid",
          match: "mermaid",
          component: {
            mount(el, props) {
              const banner = document.createElement("div");
              banner.dataset.patchFence = "";
              banner.textContent = "Custom Mermaid";
              const body = document.createElement("div");
              el.replaceChildren(banner, body);
              const stop = props.renderDefault(body);
              return () => { stop(); el.replaceChildren(); };
            },
          },
        });
        ctx.menus.register("session-row", {
          id: "tag",
          label: "Quick tag",
          run() {
            ctx.notify.toast({ message: "Tagged" });
          },
        });
      } };`,
    ),
  );

  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await ui.selectSession(SESSION);

  await expect(page.locator("[data-patch-dock]")).toBeVisible();
  await expect(page.locator("[data-patch-fence]")).toBeVisible();

  // Save a home patch hiding the dock & fence renderer and renaming the menu item.
  const readPatches = await request.get(`${app.baseURL}/api/plugins/patches`);
  expect(readPatches.ok()).toBe(true);
  const patchData = (await readPatches.json()) as {
    files: Array<{ scope: string; rev: string }>;
  };
  const homeFile = patchData.files.find((f) => f.scope === "home");
  expect(homeFile).toBeTruthy();

  const saved = await request.put(`${app.baseURL}/api/plugins/patches`, {
    data: {
      scope: "home",
      rev: homeFile!.rev,
      text: JSON.stringify({
        ui: {
          "slot.composer.dock:patch-fine/dock": { hidden: true },
          "renderer.markdown-fence:patch-fine/mermaid": { hidden: true },
          "menu.session-row:patch-fine/tag": { title: "Renamed tag" },
        },
      }),
    },
  });
  expect(saved.ok()).toBe(true);

  await expect(page.locator("[data-patch-dock]")).toHaveCount(0);
  await expect(page.locator("[data-patch-fence]")).toHaveCount(0);
  // Default code fence remains visible after the custom renderer is hidden.
  await expect(page.getByText("graph LR")).toBeVisible();

  await page
    .getByRole("button", {
      name: `Session actions ${app.sessions.alpha}`,
      exact: true,
    })
    .click();
  await expect(
    page.getByRole("menuitem", { name: "Renamed tag", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "Quick tag", exact: true }),
  ).toHaveCount(0);
});
