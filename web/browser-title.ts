export type BrowserTitleMode = "app" | "session" | "project";

export const BROWSER_TITLE_MODE_STORAGE_KEY =
  "codex-deck:browser-title-mode:v1";

export function normalizeBrowserTitleMode(
  value: string | null | undefined,
): BrowserTitleMode {
  if (value === "session" || value === "project") {
    return value;
  }
  return "app";
}

export function readBrowserTitleMode(
  storage: Pick<Storage, "getItem">,
): BrowserTitleMode {
  try {
    return normalizeBrowserTitleMode(
      storage.getItem(BROWSER_TITLE_MODE_STORAGE_KEY),
    );
  } catch {
    return "app";
  }
}

export function persistBrowserTitleMode(
  storage: Pick<Storage, "setItem">,
  mode: BrowserTitleMode,
): void {
  storage.setItem(BROWSER_TITLE_MODE_STORAGE_KEY, mode);
}

export function buildBrowserTitle(input: {
  mode: BrowserTitleMode;
  /** The selected home, chat provider or agent, as its picker names it. */
  homeLabel?: string | null;
  sessionDisplay?: string | null;
  projectPath?: string | null;
  projectName?: string | null;
}): string {
  const appName = "Codex Deck";
  // Tabs on different homes are told apart by the home's name alone; the app
  // name stands in until the list of homes has loaded.
  const homeTitle = input.homeLabel?.trim() || appName;
  if (input.mode === "app") {
    return homeTitle;
  }

  const sessionDisplay = input.sessionDisplay?.trim();
  if (input.mode === "session" && sessionDisplay) {
    return `${sessionDisplay} - ${appName}`;
  }

  const projectName =
    input.projectName?.trim() || basename(input.projectPath?.trim() ?? "");
  if (projectName) {
    return `${projectName} - ${appName}`;
  }

  return homeTitle;
}

function basename(path: string): string {
  const normalized = path.replace(/[/\\]+$/u, "");
  if (!normalized) {
    return "";
  }
  return normalized.split(/[/\\]/u).pop()?.trim() ?? "";
}
