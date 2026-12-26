import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test, expect } from "./helpers/codex-deck-fixture";
import { CodexDeckPage } from "./pages/codex-deck-page";

test.use({ channel: process.env.PLAYWRIGHT_CHANNEL });

test("selecting another file cancels a pending preview", async ({
  page,
  app,
}) => {
  await app.appendSessionMessage(
    "alpha",
    "assistant",
    "[Slow preview](slow.ts) and [Ready preview](src/main.ts)",
  );
  await page.addInitScript(() => {
    const fetch = window.fetch;
    window.fetch = (input, init) => {
      if (!String(input).includes("/file-content?path=slow.ts"))
        return fetch(input, init);
      document.body.dataset.preview = "loading";
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => {
          document.body.dataset.preview = "cancelled";
          reject(new DOMException("Cancelled", "AbortError"));
        });
      });
    };
  });
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await ui.selectSession("Review the launch checklist");
  await page.getByRole("link", { name: "Slow preview" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-preview", "loading");
  await page.getByRole("link", { name: "Ready preview" }).click();
  await expect(page.locator("body")).toHaveAttribute(
    "data-preview",
    "cancelled",
  );
  await expect(page.locator(".pane-right pre")).toContainText(
    "review launch notes",
  );
});

test("Git loads the selected patch without fetching a second full workspace diff", async ({
  page,
  app,
}) => {
  const cwd = app.projects.alpha;
  execFileSync("git", ["init", "-q"], { cwd });
  execFileSync("git", ["add", "src/main.ts"], { cwd });
  const diffs: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.endsWith("/diff"))
      diffs.push(url.searchParams.get("mode") ?? "");
  });
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await ui.selectSession("Review the launch checklist");
  await page.getByRole("button", { name: "Expand right pane" }).click();
  const pane = page.locator(".pane-right");
  await pane.locator('[data-right-pane-guide-entry="git"]').click();
  await pane
    .locator('[data-row="src/main.ts"] .right-pane-git__row-main')
    .click();
  await expect(pane.locator(".right-pane-git__pane-body")).toContainText(
    "review launch notes",
  );
  await pane.getByRole("tab", { name: "Content", exact: true }).click();
  await expect(pane.locator("pre")).toContainText("review launch notes");
  await pane.getByRole("tab", { name: "Diff", exact: true }).click();
  await expect(pane.locator(".right-pane-git__diff-rows")).toContainText(
    "review launch notes",
  );
  await pane.getByRole("tab", { name: "Session", exact: true }).click();
  await expect.poll(() => diffs).toContain("last-turn");
  expect(diffs).not.toContain("working-tree");
});

test("commit details skip the patch until Diff is selected and a long patch highlights on scroll", async ({
  page,
  app,
}) => {
  const cwd = app.projects.alpha;
  const lines = Array.from(
    { length: 300 },
    (_, index) => "export const n" + index + " = 42;",
  );
  await writeFile(join(cwd, "src/main.ts"), lines.join("\n") + "\n");
  execFileSync("git", ["init", "-q"], { cwd });
  execFileSync("git", ["add", "src/main.ts"], { cwd });
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "--no-gpg-sign",
      "-qm",
      "Add example",
    ],
    { cwd },
  );
  let patches = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.endsWith("/git/commit")) patches++;
  });
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await ui.selectSession("Review the launch checklist");
  await page.getByRole("button", { name: "Expand right pane" }).click();
  const pane = page.locator(".pane-right");
  await pane.locator('[data-right-pane-guide-entry="git"]').click();
  await pane.locator(".right-pane-git__graph-row").click();
  await expect(
    pane.getByRole("region", { name: "Commit details" }),
  ).toContainText("Add example");
  expect(patches).toBe(0);
  await pane.getByRole("tab", { name: "Diff", exact: true }).click();
  const rows = pane.locator(".right-pane-git__diff-text.patch-syntax");
  await expect(rows).toHaveCount(lines.length);
  expect(patches).toBe(1);
  expect(await rows.allTextContents()).toEqual(lines);
  const last = rows.last();
  await expect(last.locator(".hljs-keyword")).toHaveCount(0);
  await last.scrollIntoViewIfNeeded();
  await expect(last.locator(".hljs-keyword").first()).toHaveText("export");
  expect(await rows.allTextContents()).toEqual(lines);
});

test("conversation file links open the preview with the file tree closed", async ({
  page,
  app,
}) => {
  await app.appendSessionMessage(
    "alpha",
    "assistant",
    "[Open the launch checklist source](src/main.ts#L2)",
  );

  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await ui.selectSession("Review the launch checklist");

  const link = page.getByRole("link", {
    name: "Open the launch checklist source",
  });
  await link.click();

  const pane = page.locator(".pane-right");
  const tree = pane.getByRole("tree", { name: "Workspace files" });
  const toggle = pane.getByRole("button", { name: "File tree panel" });
  await expect(
    pane.getByRole("tab", { name: "main.ts Close" }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(
    pane.getByText("review launch notes", { exact: false }),
  ).toBeVisible();
  await expect(tree).toBeHidden();

  const keyword = pane.locator(".patch-syntax .hljs-keyword").first();
  await expect(keyword).toHaveText("export");
  const token = await keyword.evaluateHandle((node) => node);
  await app.appendSessionMessage("alpha", "assistant", "New checklist reply");
  await expect(page.getByText("New checklist reply")).toBeVisible();
  await toggle.click();
  await expect(tree).toBeVisible();
  // A live reply or a tree toggle should leave the highlighted source intact.
  expect(await token.evaluate((node) => node.isConnected)).toBe(true);
  await token.dispose();

  await link.click();
  await expect(tree).toBeHidden();
});

test("large source previews keep every line searchable and highlight lines as they come into view", async ({
  page,
  app,
}) => {
  const lines = Array.from(
    { length: 400 },
    (_, i) => "export const row" + (i + 1) + ' = "<b>text</b>";',
  );
  await writeFile(
    join(app.projects.alpha, "src", "rows.ts"),
    lines.join("\r\n"),
  );
  await app.appendSessionMessage(
    "alpha",
    "assistant",
    "[Jump to row 210](src/rows.ts#L210)",
  );
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await ui.selectSession("Review the launch checklist");
  await page.getByRole("link", { name: "Jump to row 210" }).click();
  const rows = page.locator(".pane-right pre .patch-syntax");
  const target = rows.nth(209);
  await expect(target).toBeInViewport();
  await expect(target.locator(".hljs-keyword").first()).toHaveText("export");
  expect(await rows.allTextContents()).toEqual(lines);
  const last = rows.last();
  await expect(last.locator(".hljs-keyword")).toHaveCount(0);
  await last.evaluate((node) => {
    const selection = document.getSelection()!;
    const range = document.createRange();
    range.selectNodeContents(node.firstChild!);
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await last.scrollIntoViewIfNeeded();
  await expect(rows.nth(361).locator(".hljs-keyword").first()).toHaveText(
    "export",
  );
  expect(await page.evaluate(() => document.getSelection()?.toString())).toBe(
    lines.at(-1),
  );
  await page.evaluate(() => document.getSelection()?.removeAllRanges());
  await expect(last.locator(".hljs-keyword").first()).toHaveText("export");
  expect(await rows.allTextContents()).toEqual(lines);
  await expect(rows.locator("b")).toHaveCount(0);
});

test("absolute message links preview the exact file while Files stays rooted at the session", async ({
  page,
  context,
  app,
}) => {
  const outside = join(app.rootDir, "linked file.txt").replaceAll("\\", "/");
  const otherProject = join(app.projects.beta, "docs", "notes.md").replaceAll(
    "\\",
    "/",
  );
  const inside = join(app.projects.alpha, "src", "main.ts").replaceAll(
    "\\",
    "/",
  );
  await writeFile(outside, "first page\n".repeat(1000) + "linked line\n");
  await app.appendSessionMessage(
    "alpha",
    "assistant",
    [
      `[Outside](${encodeURI(outside)}:1001:2)`,
      `[Other project](${pathToFileURL(otherProject).href})`,
      `[Inside](${encodeURI(inside)}#L2)`,
    ].join("\n\n"),
  );
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await ui.selectSession("Review the launch checklist");
  const pane = page.locator(".pane-right");
  const path = pane.locator(".right-pane__path-form input");
  const edit = pane.getByRole("button", { name: "Edit", exact: true });
  await page.getByRole("link", { name: "Outside", exact: true }).click();
  await expect(path).toHaveValue(outside);
  await expect(pane.getByText("linked line")).toBeVisible();
  await expect(pane.getByLabel("Current page")).toHaveValue("2");
  await expect(edit).toBeDisabled();
  await pane.getByRole("button", { name: "File tree panel" }).click();
  await expect(pane.getByRole("treeitem", { name: "src" })).toBeVisible();
  await expect(
    pane.getByRole("treeitem", { name: "linked file.txt" }),
  ).toHaveCount(0);

  await page.getByRole("link", { name: "Other project" }).click();
  await expect(path).toHaveValue(otherProject);
  await expect(pane.getByRole("heading", { name: "Beta notes" })).toBeVisible();
  await expect(edit).toBeDisabled();
  await page.getByRole("link", { name: "Inside", exact: true }).click();
  await expect(path).toHaveValue("src/main.ts");
  await expect(pane.getByText("review launch notes")).toBeVisible();
  await expect(edit).toBeEnabled();
  // Even a previously clicked link does not make its folder browsable.
  await path.fill(otherProject);
  await path.press("Enter");
  await expect(
    pane.getByRole("tab", { name: "main.ts Close" }),
  ).toHaveAttribute("aria-selected", "true");
  await pane.getByRole("tab", { name: "notes.md Close" }).click();
  await expect(pane.getByRole("heading", { name: "Beta notes" })).toBeVisible();
  await expect(edit).toBeDisabled();
  await writeFile(otherProject, "# Revised notes\n");
  await page.getByRole("link", { name: "Other project" }).click();
  await expect(
    pane.getByRole("heading", { name: "Revised notes" }),
  ).toBeVisible();
  await ui.selectSession("Investigate the stalled turn");
  await expect(pane.getByRole("tab", { name: "notes.md Close" })).toHaveCount(
    0,
  );
  await expect(
    pane.getByRole("tree", { name: "Workspace files" }),
  ).toBeVisible();
  expect(context.pages()).toHaveLength(1);
});

test("a missing linked file can be opened again on mobile after it appears", async ({
  page,
  app,
}) => {
  const outside = join(app.rootDir, "report.md");
  await page.setViewportSize({ width: 390, height: 844 });
  await app.appendSessionMessage(
    "alpha",
    "assistant",
    `[Report](${pathToFileURL(outside).href})`,
  );
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await ui.selectSession("Review the launch checklist");
  await ui.collapseLeftPane();
  const link = page.getByRole("link", { name: "Report", exact: true });
  await link.click();
  await expect(
    ui.rightPane.getByText("file not found", { exact: true }),
  ).toBeVisible();
  await ui.rightPane
    .getByRole("button", { name: "Collapse right sidebar" })
    .click();
  await writeFile(outside, "# A new report\n");
  await link.click();
  await expect(
    ui.rightPane.getByRole("heading", { name: "A new report" }),
  ).toBeVisible();
  await expect(
    ui.rightPane.getByRole("button", { name: "File tree panel" }),
  ).toBeInViewport();
});

for (const theme of ["light", "dark"] as const) {
  test(`right pane renders documents and keeps native tab controls usable in ${theme} mode`, async ({
    page,
    app,
  }) => {
    await page.emulateMedia({ colorScheme: theme });
    await mkdir(join(app.projects.alpha, "documents"), { recursive: true });
    await writeFile(
      join(app.projects.alpha, "documents", "guide.md"),
      `# Workspace guide

<p align="center"><strong>HTML content</strong></p>

| Feature | State |
| --- | --- |
| Markdown | Ready |

- [x] Tested

\`\`\`ts
const answer = 42;
\`\`\`

[Next document](next.md)

<script>window.untrustedMarkdown = true</script>
`,
    );
    await writeFile(
      join(app.projects.alpha, "documents", "next.md"),
      "# Second document\n\nOpened from a relative link.\n",
    );
    const ui = new CodexDeckPage(page);
    await ui.goto(app.baseURL);
    await ui.selectSession("Review the launch checklist");
    await page
      .getByRole("button", { name: "Expand right pane", exact: true })
      .click();
    const pane = page.locator(".pane-right");
    await pane.evaluate((element) => (element.style.width = "648px"));
    await pane.locator('[data-right-pane-guide-entry="files"]').click();
    await pane
      .getByRole("treeitem", { name: "documents", exact: true })
      .click();
    await pane.getByRole("treeitem", { name: "guide.md", exact: true }).click();
    await expect(
      pane.getByRole("heading", { name: "Workspace guide", exact: true }),
    ).toBeVisible();
    await expect(pane.locator("table")).toBeVisible();
    await expect(pane.getByText("HTML content", { exact: true })).toBeVisible();
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { untrustedMarkdown?: boolean })
            .untrustedMarkdown,
      ),
    ).toBeUndefined();
    await pane.getByRole("button", { name: "Wrap lines", exact: true }).click();
    await expect(
      pane.locator(".right-pane-document__code-block pre"),
    ).toHaveAttribute("data-wrap", "false");
    await pane
      .getByRole("link", { name: "Next document", exact: true })
      .click();
    await expect(
      pane.getByRole("heading", { name: "Second document", exact: true }),
    ).toBeVisible();
    await expect(
      pane.getByRole("tab", { name: "guide.md Close", exact: true }),
    ).toBeVisible();
    await pane
      .getByRole("tab", { name: "guide.md Close", exact: true })
      .hover();
    await pane
      .getByRole("tab", { name: "guide.md Close", exact: true })
      .getByRole("button", { name: "Close", exact: true })
      .click();
    await expect(
      pane.getByRole("heading", { name: "Second document", exact: true }),
    ).toBeVisible();
    await pane.getByRole("button", { name: "New tab", exact: true }).click();
    await expect(
      pane.locator('[data-right-pane-guide-entry="tasks"]'),
    ).toBeVisible();
    await pane.locator('[data-right-pane-guide-entry="tasks"]').click();
    await pane.getByRole("button", { name: "Split", exact: true }).click();
    await expect(pane.locator(".right-pane__dock")).toHaveCount(2);
    await pane
      .locator(".right-pane__dock")
      .last()
      .locator('[data-right-pane-guide-entry="files"]')
      .click();
    await expect(
      pane
        .locator(".right-pane__dock")
        .first()
        .getByText("No subagents", { exact: true }),
    ).toBeVisible();
    await expect(
      pane
        .locator(".right-pane__dock")
        .last()
        .getByRole("tree", { name: "Workspace files" }),
    ).toBeVisible();
    await pane.getByRole("button", { name: "Fullscreen", exact: true }).click();
    await expect(pane).toHaveAttribute("data-fullscreen", "true");
    await pane
      .getByRole("button", { name: "Exit fullscreen", exact: true })
      .click();
    await expect(pane).toHaveAttribute("data-fullscreen", "false");
  });
}

test("file edits save explicitly, detect conflicting disk changes, and reload safely", async ({
  page,
  app,
}) => {
  const path = join(app.projects.alpha, "editable.md");
  await writeFile(path, "# Original\n");
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await ui.selectSession("Review the launch checklist");
  await page
    .getByRole("button", { name: "Expand right pane", exact: true })
    .click();
  const pane = page.locator(".pane-right");
  await pane.locator('[data-right-pane-guide-entry="files"]').click();
  await pane
    .getByRole("treeitem", { name: "editable.md", exact: true })
    .click();
  await expect(
    pane.getByRole("heading", { name: "Original", exact: true }),
  ).toBeVisible();
  await pane.getByRole("button", { name: "Edit", exact: true }).click();
  await pane
    .getByRole("textbox", { name: "Edit file", exact: true })
    .fill("# Saved from editor\n");
  expect(await readFile(path, "utf8")).toBe("# Original\n");
  await pane.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => readFile(path, "utf8")).toBe("# Saved from editor\n");
  await pane
    .getByRole("textbox", { name: "Edit file", exact: true })
    .fill("# Local draft\n");
  await writeFile(path, "# Changed externally\n");
  await pane.getByRole("button", { name: "Save", exact: true }).click();
  await expect(pane.getByRole("alert")).toContainText("changed on disk");
  expect(await readFile(path, "utf8")).toBe("# Changed externally\n");
  page.once("dialog", (dialog) => dialog.accept());
  await pane.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(
    pane.getByRole("textbox", { name: "Edit file", exact: true }),
  ).toHaveValue("# Changed externally\n");
});

test("workspace saves refresh every connected browser page", async ({
  page,
  context,
  app,
}) => {
  const path = join(app.projects.alpha, "shared.md");
  await writeFile(path, "# Shared original\n");
  const other = await context.newPage();
  for (const target of [page, other]) {
    const ui = new CodexDeckPage(target);
    await ui.goto(app.baseURL);
    await ui.selectSession("Review the launch checklist");
    await target
      .getByRole("button", { name: "Expand right pane", exact: true })
      .click();
    await target.locator('[data-right-pane-guide-entry="files"]').click();
    await target
      .getByRole("treeitem", { name: "shared.md", exact: true })
      .click();
    await expect(
      target.getByRole("heading", { name: "Shared original", exact: true }),
    ).toBeVisible();
  }
  const pane = page.locator(".pane-right");
  await pane.getByRole("button", { name: "Edit", exact: true }).click();
  await pane
    .getByRole("textbox", { name: "Edit file", exact: true })
    .fill("# Shared update\n");
  await pane.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    other.getByRole("heading", { name: "Shared update", exact: true }),
  ).toBeVisible();
  await other.close();
});

test("narrow panes keep header buttons and upload actions inside the pane", async ({
  page,
  app,
}) => {
  const ui = new CodexDeckPage(page);
  await ui.goto(app.baseURL);
  await ui.selectSession("Review the launch checklist");
  await page
    .getByRole("button", { name: "Expand right pane", exact: true })
    .click();
  await ui.showRightPaneAtPhoneWidth();
  const pane = page.locator(".pane-right");
  await pane.locator('[data-right-pane-guide-entry="files"]').click();
  for (const label of [
    "New tab",
    "Fullscreen",
    "Collapse right sidebar",
    "Upload files",
    "Upload folder",
    "Sort",
  ]) {
    const control = pane.getByRole("button", { name: label, exact: true });
    await expect(control).toBeVisible();
    const [bounds, container] = await Promise.all([
      control.boundingBox(),
      pane.boundingBox(),
    ]);
    expect(bounds!.x).toBeGreaterThanOrEqual(container!.x);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(
      container!.x + container!.width + 1,
    );
  }
  await pane
    .getByLabel("Upload file selection", { exact: true })
    .setInputFiles({
      name: "uploaded.md",
      mimeType: "text/markdown",
      buffer: Buffer.from("# Uploaded from browser\n"),
    });
  await expect(
    pane.getByRole("treeitem", { name: "uploaded.md", exact: true }),
  ).toBeVisible();
  expect(await readFile(join(app.projects.alpha, "uploaded.md"), "utf8")).toBe(
    "# Uploaded from browser\n",
  );
});
