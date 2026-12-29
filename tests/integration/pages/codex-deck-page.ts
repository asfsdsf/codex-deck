import { expect, type Locator, type Page } from "@playwright/test";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export class CodexDeckPage {
  readonly page: Page;
  readonly rightPane: Locator;

  constructor(page: Page) {
    this.page = page;
    this.rightPane = page.locator("aside").last();
  }

  async goto(baseURL: string): Promise<void> {
    await this.page.goto(baseURL, { waitUntil: "domcontentloaded" });
    await expect(this.page.getByPlaceholder("Search...")).toBeVisible();
  }

  /** Opens the session list's view options and returns its project filter. */
  async openProjectFilter(): Promise<Locator> {
    await this.page
      .getByRole("button", { name: "View options", exact: true })
      .click();
    const select = this.page.getByRole("combobox", {
      name: "Project",
      exact: true,
    });
    await expect(select).toBeVisible();
    return select;
  }

  /** Project filter options, excluding "All projects". */
  projectFilterOption(select: Locator, projectName: string): Locator {
    return select
      .locator("option")
      .filter({ hasText: new RegExp(`^${escapeRegExp(projectName)} — `) });
  }

  async selectProject(projectName: string): Promise<void> {
    const select = await this.openProjectFilter();
    const value = await this.projectFilterOption(
      select,
      projectName,
    ).getAttribute("value");
    expect(value).toBeTruthy();
    await select.selectOption(value!);
    await this.page.keyboard.press("Escape");
  }

  /** Open a local draft, choose its project, and submit its first prompt. */
  async createSession(projectPath: string): Promise<void> {
    await this.page
      .getByRole("button", { name: "New session", exact: true })
      .click();
    await this.page
      .getByRole("button", { name: "Choose project", exact: true })
      .click();
    await this.page
      // The path field suggests known projects as you type.
      .getByRole("combobox", { name: "Project path", exact: true })
      .fill(projectPath);
    await this.page
      .getByRole("button", { name: "Use project", exact: true })
      .click();
    const composer = this.page.getByPlaceholder("Ask Codex anything...");
    await composer.fill("Start the session");
    await composer.press("Enter");
  }

  /** Windows stores multiline clipboard text with CRLF. Compare the text as authored. */
  async clipboardText(): Promise<string> {
    const text = await this.page.evaluate(() => navigator.clipboard.readText());
    return text.replace(/\r\n/g, "\n");
  }

  async filterSessions(query: string): Promise<void> {
    await this.page.getByPlaceholder("Search...").fill(query);
  }

  async selectSession(promptSnippet: string): Promise<void> {
    await this.page
      .getByRole("button", {
        name: new RegExp(escapeRegExp(promptSnippet), "i"),
      })
      .click();
  }

  /**
   * Leaves the left pane collapsed to its rail. On a phone, picking a session
   * already closes it, so its Collapse button may be gone.
   */
  async collapseLeftPane(): Promise<void> {
    const collapse = this.page.getByRole("button", {
      name: "Collapse left pane",
      exact: true,
    });
    if (await collapse.isVisible()) await collapse.click();
    await expect(this.page.locator(".pane-left")).toHaveAttribute(
      "aria-label",
      "Collapsed left pane",
    );
  }

  /**
   * Shrinks a loaded page to phone width and shows its right pane. The phone
   * layout folds the right pane away, and a page opened at desktop width
   * keeps its left pane open over the rest.
   */
  async showRightPaneAtPhoneWidth(): Promise<void> {
    await this.page.setViewportSize({ width: 390, height: 844 });
    await this.collapseLeftPane();
    const expand = this.page.getByRole("button", {
      name: "Expand right pane",
      exact: true,
    });
    if (await expand.isVisible()) await expand.click();
    await expect(this.page.locator(".pane-right")).toBeInViewport();
  }

  async requestDeleteSession(sessionId: string): Promise<void> {
    await this.page
      .getByRole("button", {
        name: `Session actions ${sessionId}`,
        exact: true,
      })
      .click();
    await this.page
      .getByRole("menuitem", { name: "Delete session", exact: true })
      .click();
  }

  async expectDeleteSessionConfirmVisible(): Promise<void> {
    await expect(this.page.getByText("Delete this session?")).toBeVisible();
  }

  async cancelDeleteSession(): Promise<void> {
    await this.page
      .getByRole("button", { name: "Cancel", exact: true })
      .click();
  }

  async confirmDeleteSession(): Promise<void> {
    const prompt = this.page
      .locator("div.fixed")
      .filter({ hasText: "Delete this session?" });
    await prompt.getByRole("button", { name: "Delete" }).click();
  }

  async expectDeleteSessionPrompt(displaySnippet: string): Promise<void> {
    const prompt = this.page
      .locator("div.fixed")
      .filter({ hasText: "Delete this session?" });
    await expect(prompt).toBeVisible();
    await expect(
      prompt.getByText(new RegExp(escapeRegExp(displaySnippet), "i")).first(),
    ).toBeVisible();
  }

  async expectSessionVisible(promptSnippet: string): Promise<void> {
    await expect(
      this.page.getByRole("button", {
        name: new RegExp(escapeRegExp(promptSnippet), "i"),
      }),
    ).toBeVisible();
  }

  async expectSessionHidden(promptSnippet: string): Promise<void> {
    await expect(
      this.page.getByRole("button", {
        name: new RegExp(escapeRegExp(promptSnippet), "i"),
      }),
    ).toBeHidden();
  }

  async openConversationSearch(): Promise<void> {
    await this.page
      .getByRole("button", { name: "Search this conversation" })
      .click();
    await expect(
      this.page.getByRole("searchbox", { name: "Search conversation" }),
    ).toBeVisible();
  }

  async searchConversation(query: string): Promise<void> {
    await this.page
      .getByRole("searchbox", { name: "Search conversation" })
      .fill(query);
  }

  /** Opens the right pane on a tool from its Start tab ("files", "git", …). */
  async openRightPaneTool(entry: string): Promise<void> {
    const expandRightPaneButton = this.page.getByRole("button", {
      name: "Expand right pane",
      exact: true,
    });
    // The conversation header mounts after the session list. Wait for either
    // layout before deciding whether this page needs to expand the pane.
    const tool = this.page
      .locator(".pane-right")
      .locator(`[data-right-pane-guide-entry="${entry}"]`);
    await expect(expandRightPaneButton.or(tool).first()).toBeVisible();
    if (await expandRightPaneButton.isVisible()) {
      await expandRightPaneButton.click();
    }

    await tool.click();
  }

  async openProjectDirectory(name: string): Promise<void> {
    await this.rightPane.getByRole("treeitem", { name, exact: true }).click();
  }

  async openProjectFile(name: string): Promise<void> {
    await this.rightPane.getByRole("treeitem", { name, exact: true }).click();
  }
}
