// The Git page, adapted from dsh-better-sidebar's ChangesTab.tsx (MIT, see
// web/components/deepseek/LICENSE.better-sidebar): two lenses on "what
// changed?" — Git (repository truth: changes, commit box, history) and Session
// (the files Codex changed in its last turn) — previewed in one shared,
// resizable bottom pane. Commits open their details and diff there.
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import type { SessionDiffResponse } from "@codex-deck/api";
import { getSessionDiff, type GitProjectScope } from "../../web/api";
import { subscribeCodexRuntimeEvents } from "../../web/codex-runtime-events";
import { FileTypeIcon } from "../../web/components/deepseek/FileTypeIcon";
import { RightPaneIcon } from "../../web/components/deepseek/right-pane-icons";
import type { RightPaneToolProps } from "../right-pane/types";
import { statusOfXY } from "./change-tree";
import { parseUnifiedDiff } from "./diff-parse";
import type { SelectedCommit } from "./git-graph";
import GitLens from "./git-lens";
import {
  IconButton,
  Notice,
  PlusMinus,
  StatusBadge,
  errorText,
} from "./git-ui";
import PreviewPane, {
  clampPaneHeight,
  previewKey,
  type PreviewTab,
  type PreviewTarget,
} from "./preview-pane";

const PANE_HEIGHT_KEY = "codex-deck:git-preview-height";
const PANE_HEIGHT_DEFAULT = 300;

function readPaneHeight(): number {
  try {
    const stored = Number(window.localStorage.getItem(PANE_HEIGHT_KEY));
    return Number.isFinite(stored) && stored > 0 ? stored : PANE_HEIGHT_DEFAULT;
  } catch {
    return PANE_HEIGHT_DEFAULT;
  }
}

function SessionLens(props: {
  visible: boolean;
  threadId: string | null;
  sessionId: string | null;
  refreshTick: number;
  selectedPath: string | null;
  onPreview: (file: SessionDiffResponse["files"][number]) => void;
}) {
  const { visible, threadId, sessionId, refreshTick } = props;
  const [diff, setDiff] = useState<SessionDiffResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!visible) return;
    if (!threadId || threadId !== sessionId) {
      setDiff(null);
      setError(
        "Session changes are available when this pane is linked to a Codex thread.",
      );
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setError(null);
    getSessionDiff(threadId, "last-turn", signal)
      .then((result) => {
        if (!signal.aborted) setDiff(result);
      })
      .catch((reason: unknown) => {
        if (!signal.aborted) {
          setDiff(null);
          setError(errorText(reason));
        }
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [visible, threadId, sessionId, refreshTick]);
  const files = diff?.files ?? [];
  return (
    <div className="right-pane-git__session" aria-busy={loading}>
      {error ? (
        <Notice page>{error}</Notice>
      ) : loading && !diff ? (
        <Notice page kind="loading" role="status">
          Loading session changes…
        </Notice>
      ) : diff?.unavailableReason ? (
        <Notice page>{diff.unavailableReason}</Notice>
      ) : files.length === 0 ? (
        <Notice page>No file changes in the last turn</Notice>
      ) : (
        <div className="right-pane-git__session-list">
          {files.map((file) => {
            const parsed = parseUnifiedDiff(file.diff)[0];
            const status = statusOfXY(`${file.status.slice(0, 1)} `);
            return (
              <button
                key={file.path}
                type="button"
                className="right-pane-git__op-row"
                data-selected={props.selectedPath === file.path || undefined}
                aria-current={props.selectedPath === file.path || undefined}
                title={file.path}
                onClick={() => props.onPreview(file)}
              >
                <FileTypeIcon path={file.path} size={14} />
                <StatusBadge tone={status?.tone ?? "modified"}>
                  {status?.letter ?? file.status.slice(0, 1)}
                </StatusBadge>
                <span className="right-pane-git__file-path">{file.path}</span>
                {parsed ? (
                  <PlusMinus
                    additions={parsed.additions}
                    deletions={parsed.deletions}
                  />
                ) : null}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function GitView(props: RightPaneToolProps) {
  const {
    sessionId,
    threadId,
    workflowKey,
    onChangeMode,
    onSelectFilePath,
    fileTreeNodesData,
  } = props;
  const isGitMode = props.mode === "git";
  const lensId = useId();
  const scope = useMemo<GitProjectScope>(
    () => ({
      threadId: threadId ?? null,
      workflowKey: threadId ? null : (workflowKey ?? null),
    }),
    [threadId, workflowKey],
  );
  const scopeKey = threadId
    ? `thread:${threadId}`
    : `workflow:${workflowKey ?? ""}`;
  const [lens, setLens] = useState<"git" | "session">("git");
  const [target, setTarget] = useState<PreviewTarget | null>(null);
  const [bottomTab, setBottomTab] = useState<PreviewTab | null>(null);
  const [paneHeight, setPaneHeight] = useState(readPaneHeight);
  const [workspaceTick, setWorkspaceTick] = useState(0);
  const [statusTick, setStatusTick] = useState(0);
  const [sessionTick, setSessionTick] = useState(0);
  const onStatusChanged = useCallback(
    () => setStatusTick((value) => value + 1),
    [],
  );

  useEffect(
    () =>
      subscribeCodexRuntimeEvents((event) => {
        if (
          !event ||
          (event.type === "workspace_files_changed" &&
            event.projectPath === props.workspacePath)
        )
          setWorkspaceTick((value) => value + 1);
      }),
    [props.workspacePath],
  );
  // The app re-reads the file tree when the session's files change. The first
  // tree is not a change: the Git page reads its own state when it opens.
  const seenTree = useRef(fileTreeNodesData);
  useEffect(() => {
    if (seenTree.current === fileTreeNodesData) return;
    seenTree.current = fileTreeNodesData;
    setWorkspaceTick((value) => value + 1);
  }, [fileTreeNodesData]);
  useEffect(() => {
    setTarget(null);
  }, [scopeKey]);

  const previewFile = useCallback(
    (file: {
      path: string;
      staged: boolean;
      untracked: boolean;
      projectPath: string | null;
    }) => {
      setTarget({ kind: "worktree", ...file });
      setBottomTab("diff");
    },
    [],
  );
  const previewCommit = useCallback((commit: SelectedCommit, tab?: "diff") => {
    setTarget({ kind: "commit", commit });
    // The first commit of the page lands on its details; afterwards the
    // pane keeps whichever tab the user chose.
    setBottomTab((current) => tab ?? current ?? "details");
  }, []);
  const clearCommit = useCallback(() => {
    setTarget((current) => (current?.kind === "commit" ? null : current));
  }, []);
  const openFile = useCallback(
    (projectPath: string) => {
      onChangeMode("files");
      onSelectFilePath(projectPath);
    },
    [onChangeMode, onSelectFilePath],
  );

  const selectedFileKey =
    target?.kind === "worktree"
      ? `${target.staged ? "s" : "u"}:${target.path}`
      : null;
  const selectedCommit =
    target?.kind === "commit" ? target.commit.entry.hashFull : null;

  return (
    <div className="right-pane-git" hidden={!isGitMode} data-git-lens={lens}>
      <div className="right-pane__subtabs right-pane-git__head">
        <div
          className="right-pane-git__lens-tabs"
          role="tablist"
          aria-label="Git view"
        >
          {(["git", "session"] as const).map((value) => (
            <button
              key={value}
              id={`${lensId}-${value}`}
              type="button"
              role="tab"
              aria-selected={lens === value}
              aria-controls={`${lensId}-${value}-panel`}
              tabIndex={lens === value ? 0 : -1}
              className="right-pane__subtab"
              onClick={() => setLens(value)}
              onKeyDown={(event) => {
                if (
                  !["ArrowLeft", "ArrowRight", "Home", "End"].includes(
                    event.key,
                  )
                )
                  return;
                event.preventDefault();
                const next =
                  event.key === "Home"
                    ? "git"
                    : event.key === "End"
                      ? "session"
                      : value === "git"
                        ? "session"
                        : "git";
                setLens(next);
                document.getElementById(`${lensId}-${next}`)?.focus();
              }}
            >
              {value === "git" ? "Git" : "Session"}
            </button>
          ))}
        </div>
        {lens === "session" ? (
          <IconButton
            className="right-pane-git__head-action"
            label="Refresh"
            icon={<RightPaneIcon name="refresh" />}
            onClick={() => setSessionTick((value) => value + 1)}
          />
        ) : null}
      </div>
      <div
        className="right-pane-git__lens"
        id={`${lensId}-git-panel`}
        role="tabpanel"
        aria-labelledby={`${lensId}-git`}
        hidden={lens !== "git"}
      >
        {sessionId ? (
          <GitLens
            scope={scope}
            scopeKey={scopeKey}
            visible={isGitMode && lens === "git"}
            refreshTick={workspaceTick}
            selectedFileKey={selectedFileKey}
            selectedCommit={selectedCommit}
            onPreviewFile={previewFile}
            onPreviewCommit={previewCommit}
            onClearCommit={clearCommit}
            onOpenFile={openFile}
            onStatusChanged={onStatusChanged}
          />
        ) : null}
      </div>
      <div
        className="right-pane-git__lens"
        id={`${lensId}-session-panel`}
        role="tabpanel"
        aria-labelledby={`${lensId}-session`}
        hidden={lens !== "session"}
      >
        <SessionLens
          visible={isGitMode && lens === "session"}
          threadId={threadId}
          sessionId={sessionId}
          refreshTick={sessionTick + workspaceTick}
          selectedPath={target?.kind === "session" ? target.path : null}
          onPreview={(file) => {
            setTarget({
              kind: "session",
              path: file.path,
              status: file.status,
              diff: file.diff,
              projectPath: file.path,
            });
            setBottomTab("diff");
          }}
        />
      </div>
      {target ? (
        <PreviewPane
          key={previewKey(target)}
          target={target}
          scope={scope}
          height={paneHeight}
          onHeightCommit={(height) => {
            const next = clampPaneHeight(height);
            setPaneHeight(next);
            try {
              window.localStorage.setItem(PANE_HEIGHT_KEY, String(next));
            } catch {
              // Private windows may refuse storage; the height still applies.
            }
          }}
          activeTab={bottomTab ?? "diff"}
          onSelectTab={setBottomTab}
          onClose={() => setTarget(null)}
          onOpenFile={openFile}
          refreshTick={workspaceTick + statusTick}
        />
      ) : null}
    </div>
  );
}
