import test from "node:test";
import assert from "node:assert/strict";
import React, { createElement, type ComponentProps } from "react";
import { prerender } from "react-dom/static";
import DiffPane from "../../builtin-plugins/right-pane/right-pane";
import { applyBuiltinClients } from "../helpers/builtin-clients";

(globalThis as { React?: typeof React }).React = React;

type DiffPaneProps = ComponentProps<typeof DiffPane>;

// The right panes the built-in client modules register, in their order. Their
// pieces are lazy, so rendering waits for them (prerender resolves Suspense).
const registry = await applyBuiltinClients();
const RIGHT_PANES = registry.stores.sortedPanes.right.getSnapshot();

test("built-in right panes register with their ids, titles, order and icons", () => {
  assert.deepEqual(
    RIGHT_PANES.map(({ key, title, order, pluginId }) => ({
      key,
      title,
      order,
      pluginId,
    })),
    [
      { key: "files", title: "Files", order: 10, pluginId: "codex-deck.files" },
      { key: "git", title: "Git", order: 20, pluginId: "codex-deck.git" },
      {
        key: "changes",
        title: "Changes",
        order: 21,
        pluginId: "codex-deck.turn-changes",
      },
      { key: "tasks", title: "Tasks", order: 30, pluginId: "codex-deck.tasks" },
      {
        key: "running",
        title: "Running sessions",
        order: 35,
        pluginId: "codex-deck.running-sessions",
      },
      {
        key: "skills",
        title: "Skills",
        order: 40,
        pluginId: "codex-deck.skills",
      },
      { key: "hooks", title: "Hooks", order: 50, pluginId: "codex-deck.hooks" },
      {
        key: "process",
        title: "Process",
        order: 60,
        pluginId: "codex-deck.process",
      },
    ],
  );
  assert.ok(RIGHT_PANES.every((entry) => entry.icon));
  assert.deepEqual(
    registry.stores.sortedPanes.left
      .getSnapshot()
      .map(({ key, title }) => [key, title]),
    [
      ["sessions", "Codex"],
      ["terminal", "Terminal"],
      ["running", "Running"],
      ["workflow", "Workflow"],
      ["spritecubby", "SpriteCubby"],
    ],
  );
  // SpriteCubby is a left pane with a center view, like Terminal and Workflow.
  const spritecubby = registry.stores.sortedPanes.left
    .getSnapshot()
    .find((entry) => entry.key === "spritecubby");
  assert.ok(spritecubby?.main);
  assert.equal(
    registry.stores.layout.left.getSnapshot()?.pluginId,
    "codex-deck.left-pane",
  );
  assert.equal(
    registry.stores.layout.right.getSnapshot()?.pluginId,
    "codex-deck.right-pane",
  );
});

async function renderDiffPane(
  overrides: Partial<DiffPaneProps> = {},
): Promise<string> {
  const props: DiffPaneProps = {
    homeId: "default",
    onBrowsePlugins: () => {},
    onCreatePlugin: () => {},
    entries: RIGHT_PANES,
    collapsed: false,
    fileLinkOpenVersion: 0,
    isMobilePhone: false,
    mode: "files",
    sessionId: "session-1",
    threadId: "session-1",
    width: 420,
    loading: false,
    error: null,
    fileTreeNodesData: {
      sessionId: "session-1",
      projectPath: "/repo",
      dir: "",
      nodes: [
        {
          name: "app.ts",
          path: "src/app.ts",
          isDirectory: false,
        },
      ],
      nextCursor: null,
      unavailableReason: null,
    },
    fileTreeLoadingMore: false,
    fileContent: {
      sessionId: "session-1",
      projectPath: "/repo",
      path: "src/app.ts",
      content: 'export const answer = 42;\nconsole.log("ready");',
      page: 1,
      totalPages: 1,
      paginationMode: "lines",
      lineStart: 1,
      lineEnd: 2,
      isBinary: false,
      previewKind: null,
      previewMediaType: null,
      previewDataUrl: null,
      previewUnavailableReason: null,
      unavailableReason: null,
    },
    fileContentLoading: false,
    fileContentError: null,
    fileContentPage: 1,
    selectedFilePath: "src/app.ts",
    targetLineNumber: null,
    terminalRuns: [],
    terminalRunsLoading: false,
    terminalRunsError: null,
    selectedTerminalRunId: null,
    terminalRunOutput: "",
    terminalRunOutputLoading: false,
    terminalRunOutputError: null,
    hooksData: null,
    hooksLoading: false,
    hooksError: null,
    selectedHookKey: null,
    updatingHookKey: null,
    skillsData: null,
    skillsLoading: false,
    skillsError: null,
    selectedSkillPath: null,
    updatingSkillPath: null,
    onToggleCollapsed: () => {},
    onResizeStart: () => {},
    onChangeMode: () => {},
    onSelectFilePath: () => {},
    onLoadMoreFileTreeNodes: () => {},
    onChangeFileContentPage: () => {},
    onRefreshFiles: () => {},
    onSelectTerminalRun: () => {},
    onRefreshTerminalRuns: () => {},
    onSelectHookKey: () => {},
    onToggleHookEnabled: () => {},
    onTrustHook: () => {},
    onTrustAllHooks: () => {},
    onRefreshHooks: () => {},
    onSelectSkillPath: () => {},
    onToggleSkillEnabled: () => {},
    onRefreshSkills: () => {},
    ...overrides,
  };

  const { prelude } = await prerender(createElement(DiffPane, props));
  return new Response(prelude).text();
}

test("DiffPane keeps the current file preview visible while the file tree refreshes", async () => {
  const html = await renderDiffPane({
    loading: true,
  });

  assert.match(html, /answer =/);
  assert.doesNotMatch(html, /Loading file tree/);
});

test("DiffPane keeps the current file preview visible while the file content refreshes", async () => {
  const html = await renderDiffPane({
    fileContentLoading: true,
  });

  assert.match(html, /ready/);
  assert.doesNotMatch(html, /Loading file content/);
});

test("DiffPane still shows a blocking loading state before the first file tree payload arrives", async () => {
  const html = await renderDiffPane({
    loading: true,
    fileTreeNodesData: null,
    fileContent: null,
    selectedFilePath: null,
  });

  assert.match(html, /Loading files/);
});

test("right sidebar start page offers all built-in tools", async () => {
  const html = await renderDiffPane({ mode: "home" });

  assert.match(html, /data-right-pane-guide-entry="files"/);
  assert.match(html, /data-right-pane-guide-entry="git"/);
  assert.match(html, /data-right-pane-guide-entry="tasks"/);
  assert.match(html, /data-right-pane-guide-entry="running"/);
  assert.match(html, /data-right-pane-guide-entry="skills"/);
  assert.match(html, /data-right-pane-guide-entry="hooks"/);
  assert.match(html, /data-right-pane-guide-entry="process"/);
  assert.doesNotMatch(
    html,
    /data-right-pane-guide-entry="(?:staged|last-turn)/,
  );
  assert.doesNotMatch(html, /Terminal run|Last turn|Staged/);
});

test("Running sessions opens without a target while project tools still need one", async () => {
  const empty = { sessionId: null, threadId: null };
  assert.match(
    await renderDiffPane({ ...empty, mode: "running" }),
    /aria-label="Running sessions"/,
  );
  assert.match(
    await renderDiffPane({ ...empty, mode: "files" }),
    /Select a session to view this pane/,
  );
});

test("Process pane uses mode-specific refresh rates and handles workflow projects", async () => {
  assert.match(
    await renderDiffPane({ mode: "process" }),
    /Local.*Refresh every.*0\.5/,
  );
  assert.match(
    await renderDiffPane({ mode: "process", connectionMode: "remote" }),
    /Remote.*Refresh every.*2/,
  );
  assert.match(
    await renderDiffPane({ mode: "process", threadId: null }),
    /Open a session to inspect its background processes and output/,
  );
});

test("workflow project panes keep configuration and unavailable states without thread runtime panels", async () => {
  const project = { sessionId: "/repo/project", threadId: null };
  const terminalHtml = await renderDiffPane({
    ...project,
    mode: "tasks",
    terminalRunsError: "Tasks are unavailable for workflow projects.",
  });
  assert.match(terminalHtml, /Tasks are unavailable for workflow projects/);
  assert.doesNotMatch(
    terminalHtml,
    /Codex background commands|Loading active commands/,
  );
  const hookHtml = await renderDiffPane({ ...project, mode: "hooks" });
  assert.match(hookHtml, /No hooks available/);
  assert.doesNotMatch(
    hookHtml,
    /Hook executions|Recent hook executions|Refresh executions/,
  );
});

test("session panes offer background commands and a separate hook execution view", async () => {
  assert.match(
    await renderDiffPane({ mode: "tasks" }),
    /Codex background commands/,
  );
  assert.match(
    await renderDiffPane({ mode: "hooks" }),
    /aria-label="Hooks view"/,
  );
  assert.match(
    await renderDiffPane({ mode: "hooks" }),
    />Executions<\/button>/,
  );
  assert.doesNotMatch(
    await renderDiffPane({ mode: "hooks", collapsed: true }),
    /aria-label="Hooks view"/,
  );
});

test("capability panes do not show configuration from a previous session", async () => {
  const skillsData: NonNullable<DiffPaneProps["skillsData"]> = {
    sessionId: "previous-session",
    projectPath: "/previous-project",
    cwd: "/previous-project",
    skills: [
      {
        name: "previous-workspace-skill",
        description: "Previous workspace",
        shortDescription: null,
        interface: null,
        dependencies: null,
        path: "/previous-project/SKILL.md",
        scope: "repo",
        enabled: true,
      },
    ],
    errors: [],
    unavailableReason: null,
  };
  const hooksData: NonNullable<DiffPaneProps["hooksData"]> = {
    sessionId: "previous-session",
    projectPath: "/previous-project",
    cwd: "/previous-project",
    hooks: [
      {
        key: "old-hook",
        eventName: "stop",
        handlerType: "command",
        matcher: null,
        command: "previous-workspace-command",
        timeoutSec: 30,
        statusMessage: null,
        sourcePath: "/previous-project/hooks.json",
        source: "project",
        pluginId: null,
        displayOrder: 0,
        enabled: true,
        isManaged: false,
        currentHash: "hash",
        trustStatus: "trusted",
      },
    ],
    warnings: [],
    errors: [],
    unavailableReason: null,
  };
  assert.doesNotMatch(
    await renderDiffPane({ mode: "skills", skillsData }),
    /previous-workspace-skill/,
  );
  assert.doesNotMatch(
    await renderDiffPane({ mode: "hooks", hooksData }),
    /previous-workspace-command/,
  );
  assert.match(
    await renderDiffPane({
      mode: "skills",
      skillsData: { ...skillsData, sessionId: "session-1" },
    }),
    /previous-workspace-skill/,
  );
  assert.match(
    await renderDiffPane({
      mode: "hooks",
      hooksData: { ...hooksData, sessionId: "session-1" },
    }),
    /previous-workspace-command/,
  );
});

test("Git page shows the Git and Session lenses and hides when another tab is active", async () => {
  const html = await renderDiffPane({ mode: "git" });

  assert.match(html, /aria-label="Git view"/);
  assert.match(html, /role="tab"[^>]*aria-selected="true"[^>]*>Git</);
  assert.match(html, />Session</);
  assert.match(html, /data-git-root=""/);

  const hidden = await renderDiffPane({ mode: "files" });
  assert.doesNotMatch(hidden, /aria-label="Git view"/);
});
