// The Git page's shared bottom preview pane, adapted from dsh-better-sidebar's
// DiffPane.tsx and ChangesTab.tsx (MIT, see
// web/components/deepseek/LICENSE.better-sidebar). One selected target — a
// changed file, a commit, or a file the session changed — shown in Details,
// Content and Diff tabs, resizable by drag or keyboard.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ExternalLink, X } from "lucide-react";
import type {
  SessionFileContentResponse,
  SessionGitPatchResponse,
} from "@codex-deck/api";
import {
  getGitCommitPatch,
  getGitFilePatch,
  getSessionFileContent,
  getWorkflowProjectFileContent,
  type GitProjectScope,
} from "../../web/api";
import { SourceCodeRenderer } from "../../web/components/patch-text-renderer";
import { RightPaneIcon } from "../../web/components/deepseek/right-pane-icons";
import CommitDetails from "./commit-details";
import { ParsedDiffFiles } from "./diff-view";
import { diffTotals, parseUnifiedDiff } from "./diff-parse";
import type { SelectedCommit } from "./git-graph";
import {
  IconButton,
  Notice,
  PlusMinus,
  StatusBadge,
  errorText,
} from "./git-ui";

export type PreviewTarget =
  | {
      kind: "worktree";
      path: string;
      staged: boolean;
      untracked: boolean;
      /** The path inside the project directory, or null outside it. */
      projectPath: string | null;
    }
  | { kind: "commit"; commit: SelectedCommit }
  | {
      kind: "session";
      path: string;
      status: string;
      diff: string;
      projectPath: string | null;
    };

export type PreviewTab = "details" | "content" | "diff";

export function previewKey(target: PreviewTarget): string {
  return target.kind === "worktree"
    ? `w:${target.staged ? "s" : "u"}:${target.path}`
    : target.kind === "commit"
      ? `c:${target.commit.entry.hashFull}`
      : `s:${target.path}`;
}

const HEIGHT_MIN = 140;
const HEIGHT_STEP = 24;

export function clampPaneHeight(value: number): number {
  const max =
    typeof window === "undefined" ? 600 : Math.round(window.innerHeight * 0.7);
  return Math.min(Math.max(value, HEIGHT_MIN), Math.max(HEIGHT_MIN, max));
}

type Loaded<T> =
  | { status: "idle" }
  | { status: "loading"; previous?: T }
  | { status: "ready"; value: T }
  | { status: "error"; error: string };

export default function PreviewPane(props: {
  target: PreviewTarget;
  scope: GitProjectScope;
  height: number;
  onHeightCommit: (height: number) => void;
  activeTab: PreviewTab;
  onSelectTab: (tab: PreviewTab) => void;
  onClose: () => void;
  onOpenFile?: (projectPath: string) => void;
  /** Bumped when the workspace changes, so worktree previews re-read. */
  refreshTick: number;
}) {
  const { target, scope, activeTab } = props;
  const [patch, setPatch] = useState<Loaded<SessionGitPatchResponse>>({
    status: "idle",
  });
  const [content, setContent] = useState<Loaded<SessionFileContentResponse>>({
    status: "idle",
  });
  const [manualRefresh, setManualRefresh] = useState(0);
  const autoRefresh = target.kind === "worktree" ? props.refreshTick : 0;

  useEffect(() => {
    // Commit details come from the graph. Only Diff needs the patch.
    if (target.kind === "session" || activeTab !== "diff") {
      setPatch({ status: "idle" });
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    setPatch((current) => ({
      status: "loading",
      previous:
        current.status === "ready"
          ? current.value
          : current.status === "loading"
            ? current.previous
            : undefined,
    }));
    const request =
      target.kind === "commit"
        ? getGitCommitPatch(scope, target.commit.entry.hashFull, signal)
        : getGitFilePatch(scope, target.path, target.staged, signal);
    request
      .then((value) => {
        if (!signal.aborted) setPatch({ status: "ready", value });
      })
      .catch((reason: unknown) => {
        if (!signal.aborted)
          setPatch({ status: "error", error: errorText(reason) });
      });
    return () => controller.abort();
    // The target object is rebuilt on each selection; its key is the identity.
  }, [activeTab, previewKey(target), scope, manualRefresh, autoRefresh]);

  const contentPath = target.kind === "commit" ? null : target.projectPath;
  useEffect(() => {
    if (activeTab !== "content" || !contentPath) {
      setContent({ status: "idle" });
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    setContent({ status: "loading" });
    const request = scope.threadId
      ? getSessionFileContent(scope.threadId, contentPath, 1, signal)
      : scope.workflowKey
        ? getWorkflowProjectFileContent(
            scope.workflowKey,
            contentPath,
            1,
            signal,
          )
        : Promise.reject(new Error("Select a project to read this file."));
    request
      .then((value) => {
        if (!signal.aborted) setContent({ status: "ready", value });
      })
      .catch((reason: unknown) => {
        if (!signal.aborted)
          setContent({ status: "error", error: errorText(reason) });
      });
    return () => controller.abort();
  }, [activeTab, contentPath, scope, manualRefresh, autoRefresh]);

  const sessionDiff = target.kind === "session" ? target.diff : null;
  const shownPatch = useMemo(
    () =>
      sessionDiff !== null
        ? { sessionId: "", diff: sessionDiff, truncated: false }
        : patch.status === "ready"
          ? patch.value
          : patch.status === "loading"
            ? patch.previous
            : undefined,
    [sessionDiff, patch],
  );
  const files = useMemo(
    () =>
      activeTab === "diff" && shownPatch
        ? parseUnifiedDiff(shownPatch.diff)
        : null,
    [activeTab, shownPatch?.diff],
  );
  const stats = useMemo(() => files && diffTotals(files), [files]);

  // Drag the top edge to resize; the height commits on release.
  const [dragHeight, setDragHeight] = useState<number | null>(null);
  const dragOrigin = useRef<{ y: number; height: number } | null>(null);
  const paneHeight = dragHeight ?? clampPaneHeight(props.height);

  // The badge already names a commit's short hash.
  const title =
    target.kind === "commit" ? target.commit.entry.subject : target.path;
  const badge =
    target.kind === "worktree" ? (
      <StatusBadge tone="neutral">
        {target.untracked ? "Untracked" : target.staged ? "Staged" : "Unstaged"}
      </StatusBadge>
    ) : target.kind === "commit" ? (
      <StatusBadge tone="neutral">{target.commit.entry.hash}</StatusBadge>
    ) : (
      <StatusBadge tone="neutral">Session</StatusBadge>
    );
  const openablePath = target.kind === "commit" ? null : target.projectPath;

  let body: ReactNode;
  if (activeTab === "details") {
    body =
      target.kind === "commit" ? (
        <CommitDetails commit={target.commit} />
      ) : (
        <Notice page>No commit selected</Notice>
      );
  } else if (activeTab === "content") {
    body = !contentPath ? (
      <Notice page>Nothing to show here</Notice>
    ) : content.status === "loading" || content.status === "idle" ? (
      <Notice page kind="loading" role="status">
        Loading…
      </Notice>
    ) : content.status === "error" ? (
      <Notice kind="error">Failed to load file: {content.error}</Notice>
    ) : content.value.unavailableReason ? (
      <Notice page>{content.value.unavailableReason}</Notice>
    ) : content.value.isBinary ? (
      <Notice page>Binary file; open it in Files to preview.</Notice>
    ) : (
      <>
        {content.value.totalPages > 1 ? (
          <Notice kind="warn">
            Showing the start of a large file; open it in Files to read the
            rest.
          </Notice>
        ) : null}
        <div className="right-pane-git__source">
          <SourceCodeRenderer
            content={content.value.content}
            filePathHint={contentPath}
            firstLineNumber={content.value.lineStart ?? 1}
          />
        </div>
      </>
    );
  } else {
    body =
      patch.status === "error" ? (
        <Notice kind="error">Failed to load diff: {patch.error}</Notice>
      ) : shownPatch && files ? (
        <ParsedDiffFiles files={files} truncated={shownPatch.truncated} />
      ) : (
        <Notice page kind="loading" role="status">
          Loading…
        </Notice>
      );
  }

  const tabs: Array<{ id: PreviewTab; label: string }> = [
    { id: "details", label: "Commit details" },
    { id: "content", label: "Content" },
    { id: "diff", label: "Diff" },
  ];

  return (
    <div
      className="right-pane-git__preview"
      style={{ height: paneHeight }}
      data-preview={previewKey(target)}
    >
      <div
        className="right-pane-git__drag-handle"
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize preview"
        aria-valuenow={paneHeight}
        tabIndex={0}
        onPointerDown={(event) => {
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          dragOrigin.current = { y: event.clientY, height: paneHeight };
        }}
        onPointerMove={(event) => {
          const origin = dragOrigin.current;
          if (!origin) return;
          setDragHeight(
            clampPaneHeight(origin.height + origin.y - event.clientY),
          );
        }}
        onPointerUp={() => {
          dragOrigin.current = null;
          if (dragHeight !== null) props.onHeightCommit(dragHeight);
          setDragHeight(null);
        }}
        onPointerCancel={() => {
          dragOrigin.current = null;
          setDragHeight(null);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            props.onHeightCommit(
              clampPaneHeight(
                paneHeight +
                  (event.key === "ArrowUp" ? HEIGHT_STEP : -HEIGHT_STEP),
              ),
            );
          }
        }}
      />
      <div
        className="right-pane-git__pane-tabs"
        role="tablist"
        aria-label="Preview"
      >
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            data-active={activeTab === tab.id || undefined}
            className="right-pane-git__pane-tab"
            onClick={() => props.onSelectTab(tab.id)}
          >
            {tab.label}
          </button>
        ))}
        <span className="right-pane-git__fill" />
        {activeTab === "details" ? (
          <IconButton
            label="Close preview"
            icon={<X />}
            onClick={props.onClose}
          />
        ) : null}
      </div>
      {activeTab === "details" ? null : (
        <div className="right-pane-git__diff-head">
          {badge}
          <span
            className="right-pane-git__diff-path"
            data-kind={target.kind}
            title={title}
          >
            {title}
          </span>
          {activeTab === "diff" &&
          stats &&
          (stats.additions > 0 || stats.deletions > 0) ? (
            <PlusMinus
              additions={stats.additions}
              deletions={stats.deletions}
            />
          ) : null}
          {target.kind !== "session" ? (
            <IconButton
              label="Refresh"
              icon={<RightPaneIcon name="refresh" />}
              disabled={patch.status === "loading"}
              onClick={() => setManualRefresh((value) => value + 1)}
            />
          ) : null}
          {openablePath && props.onOpenFile ? (
            <IconButton
              label="Open in Files"
              icon={<ExternalLink />}
              onClick={() => props.onOpenFile?.(openablePath)}
            />
          ) : null}
          <IconButton
            label="Close preview"
            icon={<X />}
            onClick={props.onClose}
          />
        </div>
      )}
      <div
        className="right-pane-git__pane-body"
        data-loading={patch.status === "loading" || undefined}
      >
        {body}
      </div>
    </div>
  );
}
