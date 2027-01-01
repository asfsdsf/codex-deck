import { spawnSync } from "node:child_process";
import type { APIRequestContext, Locator } from "@playwright/test";
import { test, expect } from "./helpers/codex-deck-fixture";
import { provider } from "./helpers/assistant-provider";
import { addMockAgentHome } from "./helpers/mock-agent";
import { installPluginPackage, pluginPackage } from "./helpers/plugin-packages";
import { CodexDeckPage } from "./pages/codex-deck-page";

const assistantMessages =
  '.deck-ai-log [data-message-kind="assistant"] [data-search-message]';

async function delayedProvider(request: APIRequestContext, baseURL: string) {
  let finish!: (reply: string) => void;
  const pending = new Promise<string>((resolve) => {
    finish = resolve;
  });
  const chat = await provider(request, baseURL, () => pending);
  return {
    ...chat,
    finish,
    close() {
      finish("Done");
      chat.close();
    },
  };
}

async function expectApplied(
  panel: Locator,
  field: Locator,
  value: string | RegExp,
) {
  await expect(field).toHaveValue(value);
  await expect(panel).toHaveCount(0);
  await expect(field).toBeFocused();
}

/** Independently measure the expected prefix with canvas. The icon must be
 * centered above it, fully clickable, and clear of the active line. */
async function expectAboveCaret(field: Locator, prefix: string, line = 0) {
  await expect
    .poll(() =>
      field.evaluate(
        (node, { prefix, line }) => {
          const button = node.nextElementSibling!;
          const box = node.getBoundingClientRect();
          const icon = button.getBoundingClientRect();
          const css = getComputedStyle(node);
          const canvas = document.createElement("canvas").getContext("2d")!;
          canvas.font = [css.fontWeight, css.fontSize, css.fontFamily].join(
            " ",
          );
          const caretX =
            box.left +
            node.clientLeft +
            parseFloat(css.paddingLeft) +
            canvas.measureText(prefix).width -
            node.scrollLeft;
          const lineTop =
            box.top +
            node.clientTop +
            parseFloat(css.paddingTop) +
            line * parseFloat(css.lineHeight) -
            node.scrollTop;
          const center = icon.left + icon.width / 2;
          const hit = document.elementFromPoint(
            center,
            icon.top + icon.height / 2,
          );
          return {
            centered: Math.abs(center - caretX) < 2,
            above: Math.abs(icon.bottom - lineTop) < 5,
            clickable: button.contains(hit),
          };
        },
        { prefix, line },
      ),
    )
    .toEqual({ centered: true, above: true, clickable: true });
}

test("input icon follows typing, selections, wrapping, resizing and scrolling", async ({
  page,
  app,
}) => {
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await ui.selectSession("Review the launch checklist");
  const draft = page.getByPlaceholder("Ask Codex anything...");
  const button = page.locator(".deck-ai-composer-button");
  await draft.focus();
  await expectAboveCaret(draft, "");
  await draft.pressSequentially("Wide iii");
  await expectAboveCaret(draft, "Wide iii");
  await draft.press("ArrowLeft");
  await expectAboveCaret(draft, "Wide ii");
  await draft.press("Shift+ArrowLeft");
  await expectAboveCaret(draft, "Wide i");
  await draft.click({ position: { x: 16, y: 12 } });
  await expectAboveCaret(draft, "");
  await draft.fill("/re");
  await expect(
    page.getByRole("listbox", { name: "Slash commands" }),
  ).toBeVisible();
  await expectAboveCaret(draft, "/re");
  await draft.press("Escape");
  await draft.fill("Fix 🧭 列表");
  await expectAboveCaret(draft, "Fix 🧭 列表");
  await draft.fill("مرحبا بالعالم");
  await expectAboveCaret(draft, "مرحبا بالعالم");
  await draft.fill("Title שלום");
  await draft.evaluate((node: HTMLTextAreaElement) =>
    node.setSelectionRange(6, 6),
  );
  await expectAboveCaret(draft, "Title ");
  await expect(draft).toHaveValue("Title שלום");
  await draft.fill("First\n\nThird\n");
  await expectAboveCaret(draft, "", 3);
  await draft.evaluate((node: HTMLTextAreaElement) => {
    node.setSelectionRange(6, 6);
    node.scrollTop = 0;
  });
  await expectAboveCaret(draft, "", 1);

  // Fit two words, then only one, without changing the selection.
  await draft.fill("abcdef ghijkl");
  await draft.evaluate((node) => {
    Object.assign(node.style, {
      width: "16ch",
      boxSizing: "content-box",
      fontFamily: "monospace",
      height: "60px",
    });
  });
  await expectAboveCaret(draft, "abcdef ghijkl");
  await draft.evaluate((node) => {
    node.style.width = "10ch";
  });
  await expectAboveCaret(draft, "ghijkl", 1);
  await draft.evaluate((node: HTMLTextAreaElement) =>
    node.setSelectionRange(9, 9),
  );
  await expectAboveCaret(draft, "gh", 1);
  // Spaces beyond a full line hang at its edge until a new word starts.
  await draft.fill("abcdefghij   ");
  await expectAboveCaret(draft, "abcdefghij");
  await draft.fill("abcdefghijk");
  await draft.evaluate((node: HTMLTextAreaElement) =>
    node.setSelectionRange(10, 10),
  );
  await expectAboveCaret(draft, "", 1);
  await draft.fill("one\ntwo\nthree\nfour\nfive\nsix");
  await expectAboveCaret(draft, "six", 5);
  await draft.evaluate((node) => {
    node.scrollTop = 0;
  });
  await expect(button).toBeHidden();
  await draft.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  await expectAboveCaret(draft, "six", 5);
});

test("input assistant uses the live draft on each send and only changes the originating composer", async ({
  page,
  app,
  request,
}) => {
  const ui = new CodexDeckPage(page);
  const chat = await provider(request, app.baseURL, (messages) =>
    messages.at(-1)?.content.includes("Start over")
      ? "A fresh start"
      : "Check retries.\r\nReport failures.",
  );
  try {
    await page.emulateMedia({ colorScheme: "light" });
    await ui.goto(app.baseURL);
    await ui.selectSession("Review the launch checklist");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    const draft = page.getByPlaceholder("Ask Codex anything...");
    const button = page.locator(".deck-ai-composer-button");
    await draft.hover();
    await expect(button).toHaveCSS("opacity", "0");
    await draft.fill("check retry");
    await expect(button).toHaveCSS("opacity", "1");
    await expect(button).toBeInViewport({ ratio: 1 });
    await expectAboveCaret(draft, "check retry");
    await draft.press("Tab");
    await expect(button).toBeFocused();
    await button.press("Enter");
    const panel = page.getByRole("dialog", { name: "Message draft assistant" });
    await panel.getByLabel("AI destination").selectOption(chat.id);
    await expect(panel.locator(".deck-ai-input-button")).toHaveCount(0);
    await expect(button).toHaveAttribute("aria-expanded", "true");
    await expect(panel.getByText(/Your first message/)).toBeVisible();
    await panel.getByLabel("Assistant instructions").click();
    await expect(panel).toContainText(app.baseURL + "/doc/inputs/message");
    await expect(panel).toContainText("check retry");
    expect(chat.received).toHaveLength(0);
    await draft.fill('check "retry"\ncarefully');
    await expect(panel.locator(".deck-ai-info")).toContainText(
      'check "retry"\ncarefully',
    );
    await panel.getByLabel("Assistant instructions").click();
    const ask = panel.getByLabel("Message assistant");
    await ask.fill("Make it clearer");
    await ask.press("Enter");
    await expectApplied(panel, draft, "Check retries.\nReport failures.");
    await expect(button).toHaveAttribute("aria-expanded", "false");
    await expectAboveCaret(draft, "Report failures.", 1);
    expect(chat.received[0][0].content).toContain("complete replacement text");
    expect(chat.received[0].at(-1)?.content).toContain(
      JSON.stringify('check "retry"\ncarefully'),
    );
    await button.click();
    const log = panel.locator(".deck-ai-log");
    await expect(log).not.toContainText("Input field data");
    await expect(log.getByText("Make it clearer")).toBeVisible();
    const shared = log.locator("details").filter({ hasText: "Shared draft" });
    await expect(shared.locator("pre")).toBeHidden();
    await shared.locator("summary").click();
    await expect(shared.locator("pre")).toHaveText('check "retry"\ncarefully');
    await shared.locator("summary").click();
    await ask.press("ArrowUp");
    await expect(ask).toHaveValue("Make it clearer");
    await ask.press("ArrowDown");
    await expect(ask).toHaveValue("");
    await panel.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(draft).toHaveValue('check "retry"\ncarefully');
    await draft.fill("private revision");
    await panel.getByLabel("Include current text").uncheck();
    await ask.fill("Start over");
    await ask.press("Enter");
    await expectApplied(panel, draft, "A fresh start");
    expect(chat.received[1].at(-1)?.content).not.toContain("private revision");
    expect(chat.received[1].at(-1)?.content).not.toContain("currentText");
    await button.click();
    await expect(shared).toHaveCount(1);
    await panel.getByLabel("Include current text").check();
    await ask.fill("Make concise");
    await ask.press("Enter");
    await expectApplied(panel, draft, "Check retries.\nReport failures.");
    expect(chat.received[2].at(-1)?.content).toContain("A fresh start");
    await draft.fill("Keep this on reopen");
    await button.click();
    await expect(panel.locator(assistantMessages).last()).toContainText(
      "Check retries.",
    );
    await expect(draft).toHaveValue("Keep this on reopen");
    await expect(
      panel.getByRole("button", { name: "Undo", exact: true }),
    ).toHaveCount(0);
    await panel.getByLabel("Close assistant").click();
    await draft.blur();
    await expect(button).toHaveCSS("opacity", "0");
    expect(await app.readSessionFile("alpha")).not.toContain("Check retries.");
  } finally {
    chat.close();
  }
});

test("input assistant protects edits made during generation and never commits", async ({
  page,
  app,
  request,
}) => {
  const cwd = app.projects.alpha;
  expect(spawnSync("git", ["init", "-q"], { cwd }).status).toBe(0);
  expect(spawnSync("git", ["add", "src/main.ts"], { cwd }).status).toBe(0);
  const chat = await delayedProvider(request, app.baseURL);
  try {
    const ui = new CodexDeckPage(page);
    await ui.goto(app.baseURL);
    await ui.selectSession("Review the launch checklist");
    await page.getByRole("button", { name: "Expand right pane" }).click();
    await page.locator('[data-right-pane-guide-entry="git"]').click();
    const draft = page.locator(".right-pane-git__commit-input");
    const button = page.locator(".right-pane-git__suggest");
    await draft.hover();
    await expect(button).toHaveCSS("opacity", "0");
    await draft.fill("WIP");
    await expectAboveCaret(draft, "WIP");
    await button.click();
    const panel = page.getByRole("dialog", {
      name: "Commit message assistant",
    });
    await panel.getByLabel("AI destination").selectOption(chat.id);
    await expect(panel.getByText(/Your first message/)).toBeVisible();
    const ask = panel.getByLabel("Message assistant");
    await ask.fill("Summarize the change");
    await ask.press("Enter");
    await expect.poll(() => chat.received.length).toBe(1);
    await expect(panel).toBeVisible();
    await expect(draft).toHaveValue("WIP");
    expect(chat.received[0][0].content).toContain(
      app.baseURL + "/doc/inputs/commit-message",
    );
    await draft.fill("My own edit");
    chat.finish("Add launch checklist");
    await expect(panel).toContainText("Your edits were kept.");
    await expect(draft).toHaveValue("My own edit");
    await ask.fill("Shorten this");
    await ask.press("Enter");
    await expectApplied(panel, draft, "Add launch checklist");
    await expect(
      page
        .locator(".pane-right")
        .getByRole("button", { name: "Commit", exact: true }),
    ).toBeEnabled();
    expect(
      spawnSync("git", ["rev-parse", "--verify", "HEAD"], { cwd }).status,
    ).not.toBe(0);
  } finally {
    chat.close();
  }
});

test("a shared reply closes only the sending assistant and respects focus outside it", async ({
  app,
  browser,
  page,
  request,
}) => {
  const chat = await delayedProvider(request, app.baseURL);
  const other = await browser.newPage();
  try {
    for (const tab of [other, page]) {
      const ui = new CodexDeckPage(tab);
      await ui.goto(app.baseURL);
      await ui.selectSession("Review the launch checklist");
      await tab.getByPlaceholder("Ask Codex anything...").fill("Same draft");
      await tab
        .getByRole("button", { name: "Edit message draft with AI" })
        .click();
      await tab.getByLabel("AI destination").selectOption(chat.id);
      await expect(tab.getByText(/Your first message starts/)).toBeVisible();
    }
    const ask = page.getByLabel("Message assistant");
    await ask.fill("Rewrite");
    await ask.press("Enter");
    await expect.poll(() => chat.received.length).toBe(1);
    const settings = page.getByRole("button", {
      name: "Codex Deck settings",
      exact: true,
    });
    await settings.focus();
    await expect(settings).toBeFocused();
    chat.finish("Rewritten draft");
    await expect(page.getByPlaceholder("Ask Codex anything...")).toHaveValue(
      "Rewritten draft",
    );
    await expect(
      page.getByRole("dialog", { name: "Message draft assistant" }),
    ).toHaveCount(0);
    await expect(settings).toBeFocused();

    const observer = other.getByRole("dialog", {
      name: "Message draft assistant",
    });
    await expect(observer.locator(assistantMessages)).toContainText(
      "Rewritten draft",
    );
    await expect(other.getByPlaceholder("Ask Codex anything...")).toHaveValue(
      "Same draft",
    );
    await expect(
      observer.getByRole("button", { name: "Undo", exact: true }),
    ).toHaveCount(0);
  } finally {
    chat.close();
    await other.close();
  }
});

for (const change of [
  "switching drafts",
  "switching destinations",
  "closing the assistant",
]) {
  test(`${change} detaches the input while a shared reply is pending`, async ({
    page,
    app,
    request,
  }) => {
    const chat = await delayedProvider(request, app.baseURL);
    try {
      const ui = new CodexDeckPage(page);
      await ui.goto(app.baseURL);
      await ui.selectSession("Review the launch checklist");
      const draft = page.getByPlaceholder("Ask Codex anything...");
      await draft.fill("Original");
      const icon = page.getByRole("button", {
        name: "Edit message draft with AI",
      });
      await icon.click();
      const panel = page.getByRole("dialog", {
        name: "Message draft assistant",
      });
      await panel.getByLabel("AI destination").selectOption(chat.id);
      await expect(panel.getByText(/Your first message/)).toBeVisible();
      await panel.getByLabel("Message assistant").fill("Rewrite");
      await panel.getByLabel("Message assistant").press("Enter");
      await expect.poll(() => chat.received.length).toBe(1);
      if (change === "switching destinations") {
        const destination = panel.getByLabel("AI destination");
        await destination.selectOption("main");
        await expect(panel.getByText(/Your first message/)).toBeVisible();
        await destination.selectOption(chat.id);
      } else {
        if (change === "switching drafts")
          await ui.selectSession("Summarize the beta release notes");
        else await panel.getByLabel("Close assistant").click();
        await expect(panel).toHaveCount(0);
        // A different draft may even have identical text.
        await draft.fill("Original");
        await icon.click();
      }
      chat.finish("A different reply");
      await expect(panel.locator(assistantMessages)).toContainText(
        "A different reply",
      );
      await expect(draft).toHaveValue("Original");
    } finally {
      chat.close();
    }
  });
}

test("single-line input rejects multiline output and waits for an explicit Rename", async ({
  page,
  app,
  request,
}) => {
  const replacement =
    "Checkout coverage for failed payments, duplicate orders and interrupted refunds";
  const chat = await provider(request, app.baseURL, (messages) =>
    messages.at(-1)?.content.includes("one line") ? replacement : "Title\nBody",
  );
  try {
    const ui = new CodexDeckPage(page);
    await ui.goto(app.baseURL);
    await ui.selectSession("Review the launch checklist");
    const composer = page.getByPlaceholder("Ask Codex anything...");
    await composer.fill("/rename");
    await composer.press("Escape"); // Dismiss inline argument completion.
    await composer.press("Enter");
    const name = page.getByLabel("Thread name", { exact: true });
    const longTitle = "Long title ".repeat(12);
    await name.fill(longTitle);
    await expectAboveCaret(name, longTitle);
    const edit = page.getByRole("button", { name: "Edit thread name with AI" });
    const position = await edit.boundingBox();
    await name.press("Tab");
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await expect(edit).toBeFocused();
    expect(await edit.boundingBox()).toEqual(position);
    await name.fill("Tests");
    await expectAboveCaret(name, "Tests");
    await edit.click();
    const panel = page.getByRole("dialog", { name: "Thread name assistant" });
    await panel.getByLabel("AI destination").selectOption(chat.id);
    await expect(panel.getByText(/Your first message/)).toBeVisible();
    const ask = panel.getByLabel("Message assistant");
    await ask.fill("Expand this");
    await ask.press("Enter");
    await expect(panel).toContainText("This field needs a single line");
    await expect(name).toHaveValue("Tests");
    await ask.fill("Use one line");
    await ask.press("Enter");
    await expectApplied(panel, name, replacement);
    await expectAboveCaret(name, replacement);
    await edit.click();
    await panel.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(name).toHaveValue("Tests");
    await panel.getByLabel("Close assistant").click();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(
      page.getByRole("button", { name: /Review the launch checklist/ }),
    ).toBeVisible();
  } finally {
    chat.close();
  }
});

test("touch editing a review draft uses the agent's accepted turn without starting a review", async ({
  browser,
  app,
  request,
}, testInfo) => {
  const page = await browser.newPage({
    hasTouch: true,
    colorScheme: "dark",
    viewport: { width: 1440, height: 960 },
  });
  try {
    await addMockAgentHome(request, app.baseURL, app.rootDir);
    const ui = new CodexDeckPage(page);
    await ui.goto(app.baseURL);
    await ui.selectSession("Review the launch checklist");
    await ui.collapseLeftPane();
    const composer = page.getByPlaceholder("Ask Codex anything...");
    await composer.fill("/review inspect retry logic");
    await composer.press("Enter");
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    const draft = page.getByRole("textbox", { name: "Review instructions" });
    const icon = page.getByRole("button", {
      name: "Edit review instructions with AI",
    });
    await expect(draft).toHaveValue("inspect retry logic");
    await expect(icon).toHaveCSS("opacity", "0");
    await draft.tap();
    await expect(icon).toHaveCSS("opacity", "1");
    await expectAboveCaret(draft, "inspect retry logic");
    await page.screenshot({ path: testInfo.outputPath("focused-review.png") });
    await icon.tap();
    const panel = page.getByRole("dialog", {
      name: "Review instructions assistant",
    });
    await panel.getByLabel("AI destination").selectOption("agent:demo");
    await expect(panel.getByText(/Your first message/)).toBeVisible();
    await expect(panel).toBeInViewport({ ratio: 1 });
    const input = panel.getByLabel("Message assistant");
    await expect(input).toBeInViewport({ ratio: 1 });
    await input.fill("Focus on retries");
    await input.press("Enter");
    await expectApplied(panel, draft, /Echo: .*Focus on retries/s);
    await expect(icon).toBeInViewport({ ratio: 1 });
    await icon.tap();
    await expect(panel).toContainText("Draft updated");
    await expect(
      panel.getByRole("button", { name: "Undo", exact: true }),
    ).toBeInViewport({ ratio: 1 });
    expect(
      await panel.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBeTruthy();
    await page.screenshot({ path: testInfo.outputPath("mobile-editor.png") });
    await input.press("ArrowUp");
    await expect(input).toHaveValue("Focus on retries");
    await draft.fill("Keep these instructions");
    await input.fill("partial fail");
    await input.press("Enter");
    await expect(panel).toContainText("The mock agent failed on purpose.");
    await expect(draft).toHaveValue("Keep these instructions");
    await panel.getByLabel("Close assistant").tap();
    await expect(
      page.getByRole("button", { name: "Start review" }),
    ).toBeEnabled();
  } finally {
    await page.close();
  }
});

test("translation prompt edits leave settings unsaved", async ({
  page,
  app,
  request,
}, testInfo) => {
  const chat = await provider(
    request,
    app.baseURL,
    () => "Translate to Spanish. Preserve code.",
  );
  try {
    const ui = new CodexDeckPage(page);
    await ui.goto(app.baseURL);
    await page
      .getByRole("button", { name: "Codex Deck settings", exact: true })
      .click();
    const settings = page.getByRole("dialog", {
      name: "Settings",
      exact: true,
    });
    await settings
      .getByRole("button", { name: "Translation", exact: true })
      .click();
    await settings.getByRole("radio", { name: "Chat provider" }).click();
    await settings
      .getByRole("combobox", { name: "Chat provider" })
      .selectOption(chat.id);
    const draft = settings.getByRole("textbox", { name: "System prompt" });
    await draft.focus();
    await expectAboveCaret(draft, "");
    await settings
      .getByRole("button", { name: "Edit translation system prompt with AI" })
      .click();
    const panel = page.getByRole("dialog", {
      name: "Translation system prompt assistant",
    });
    await panel.getByLabel("AI destination").selectOption(chat.id);
    await expect(panel.getByText(/Your first message/)).toBeVisible();
    await panel
      .getByRole("button", { name: "Preserve Markdown and code" })
      .click();
    await panel.getByLabel("Message assistant").press("Enter");
    await expectApplied(panel, draft, "Translate to Spanish. Preserve code.");
    await page.screenshot({
      path: testInfo.outputPath("translation-editor.png"),
    });
    await expect(
      settings.getByRole("button", { name: "Apply changes" }),
    ).toBeEnabled();
    const config = await request.get(app.baseURL + "/api/codex-deck/config");
    expect(await config.text()).not.toContain("Translate to Spanish.");
  } finally {
    chat.close();
  }
});

test("preset assistant respects preset input validation", async ({
  page,
  app,
  request,
}) => {
  const chat = await provider(request, app.baseURL, (messages) =>
    messages.at(-1)?.content.includes("Try again")
      ? "Audit tests for gaps"
      : "!echo invalid",
  );
  try {
    const ui = new CodexDeckPage(page);
    await ui.goto(app.baseURL);
    await ui.selectSession("Review the launch checklist");
    const composer = page.getByPlaceholder("Ask Codex anything...");
    await composer.fill("/presets");
    await composer.press("Enter");
    await page.getByRole("button", { name: "New preset", exact: true }).click();
    const draft = page.getByLabel("Preset input", { exact: true });
    await draft.fill("Audit tests");
    await expectAboveCaret(draft, "Audit tests");
    await page
      .getByRole("button", { name: "Edit preset input with AI" })
      .click();
    const panel = page.getByRole("dialog", { name: "Preset input assistant" });
    await panel.getByLabel("AI destination").selectOption(chat.id);
    await expect(panel.getByText(/Your first message/)).toBeVisible();
    await panel.getByLabel("Message assistant").fill("Simplify");
    await panel.getByLabel("Message assistant").press("Enter");
    await expect(panel).toContainText(
      "Presets support prompts and slash commands",
    );
    await expect(draft).toHaveValue("Audit tests");
    await panel.getByLabel("Message assistant").fill("Try again");
    await panel.getByLabel("Message assistant").press("Enter");
    await expectApplied(panel, draft, "Audit tests for gaps");
  } finally {
    chat.close();
  }
});

test("plugin input assistants validate replies and leave subsequent typing alone", async ({
  page,
  app,
  request,
}) => {
  const replies = [
    'Proposal\n  ```deck-action\n{"action":"configure","args":{}}\n```',
    "A book title that is too long",
    "Reserved",
    "My first title",
    "Ignored",
    "Failed",
    "New title",
  ];
  const chat = await provider(request, app.baseURL, () => replies.shift()!);
  try {
    await installPluginPackage(
      request,
      app.baseURL,
      pluginPackage(
        { id: "example.books", name: "Books", client: "client.mjs" },
        {
          "client.mjs": `export default { apply(ctx) {
            ctx.settings.register({ title: "Books settings", component: {
              mount(el) {
                const field = document.createElement("input");
                field.placeholder = "Book title";
                field.maxLength = 16;
                const edit = document.createElement("button");
                edit.type = "button";
                edit.textContent = "Edit book title";
                edit.onclick = () => ctx.ai.toggle({
                  id: "title", title: "Book title", preset: "Write a short book title.",
                  defaultHomeId: "${chat.id}",
                  input: {
                    element: field,
                    validate: text => text === "Reserved" ? "Choose another title." : null,
                    replace: text => {
                      if (text === "Failed") throw new Error("Cannot update book");
                      if (text !== "Ignored") field.value = text;
                    }
                  }
                }, edit);
                el.append(field, edit);
                return () => el.replaceChildren();
              }
            }});
          }}`,
        },
      ),
    );
    await new CodexDeckPage(page).goto(app.baseURL);
    await page.getByRole("button", { name: "Codex Deck settings" }).click();
    await page.getByRole("button", { name: "Books settings" }).click();
    const draft = page.getByPlaceholder("Book title");
    await draft.fill("My first title");
    await page.getByRole("button", { name: "Edit book title" }).click();
    const panel = page.getByRole("dialog", { name: "Book title assistant" });
    await expect(panel.getByText(/Your first message/)).toBeVisible();
    const ask = panel.getByLabel("Message assistant");
    for (const error of [
      "The reply contained an action",
      "This field accepts up to 16 characters",
      "Choose another title.",
      "No changes to the draft.",
      "The field did not accept the reply.",
      "Cannot update book",
    ]) {
      await ask.fill("Suggest a title");
      await ask.press("Enter");
      await expect(panel).toContainText(error);
      await expect(draft).toHaveValue("My first title");
    }
    expect(chat.received[0][0].content).toContain("/doc/plugins/example.books");
    expect(chat.received[0][0].content).not.toContain("Apply settings");
    await expect(
      panel.getByRole("button", { name: "Apply settings" }),
    ).toHaveCount(0);
    await ask.fill("Try again");
    await ask.press("Enter");
    await expectApplied(panel, draft, "New title");
    await page.getByRole("button", { name: "Edit book title" }).click();
    await expect(
      panel.getByRole("button", { name: "Undo", exact: true }),
    ).toBeVisible();
    await draft.fill("My final title");
    await panel.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(panel).toContainText("Your edits were kept.");
    await expect(draft).toHaveValue("My final title");
  } finally {
    chat.close();
  }
});
