// Source Control for the Git page, adapted from dsh-better-sidebar's
// GitLens.tsx (MIT, see web/components/deepseek/LICENSE.better-sidebar):
// independent Changes and Graph disclosures, the message box above the
// Merge / Staged / Changes groups, and a branch + sync footer.
import { AiInputButton } from "../../web/ai/ai-button";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import {
  Check,
  ChevronRight,
  Code,
  Copy,
  GitBranch,
  Minus,
  MoreHorizontal,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import type {
  SessionGitActionRequest,
  SessionGitStatusResponse,
} from "@codex-deck/api";
import {
  applySessionGitAction,
  applyWorkflowProjectGitAction,
  getSessionGitStatus,
  getWorkflowProjectGitStatus,
  type GitProjectScope,
} from "../../web/api";
import { FileTypeIcon } from "../../web/components/deepseek/FileTypeIcon";
import { RightPaneIcon } from "../../web/components/deepseek/right-pane-icons";
import {
  buildChangeTree,
  filePathsOf,
  splitChanges,
  sumLineCounts,
  type ChangeDirNode,
  type ChangeFileNode,
  type ChangeNode,
  type ChangeSide,
} from "./change-tree";
import GitGraph, { type SelectedCommit } from "./git-graph";
import {
  ConfirmDialog,
  IconButton,
  LineCounts,
  Notice,
  PlusMinus,
  PopupMenu,
  StatusBadge,
  copyText,
  errorText,
  type ConfirmState,
  type MenuItem,
} from "./git-ui";

/** How often a visible Git page re-reads status (the reference polls 2s). */
const STATUS_POLL_MS = 4000;

/** Commit drafts survive tab switches and pane splits for each project. */
const commitDrafts = new Map<string, string>();

function IndentGuides({ depth }: { depth: number }) {
  return (
    <>
      {Array.from({ length: depth }, (_, index) => (
        <span
          key={index}
          className="right-pane-git__guide"
          aria-hidden="true"
          style={{ left: (index + 1) * 12 + 5 }}
        />
      ))}
    </>
  );
}

const FileRow = memo(function FileRow(props: {
  node: ChangeFileNode;
  depth: number;
  side: ChangeSide;
  busy: boolean;
  selected: boolean;
  onPreview: (node: ChangeFileNode, side: ChangeSide) => void;
  onMenu: (
    event: ReactMouseEvent<HTMLElement>,
    node: ChangeFileNode,
    side: ChangeSide,
  ) => void;
  onToggleStage: (paths: string[], side: ChangeSide) => void;
}) {
  const { node, side } = props;
  const staged = side === "staged";
  const dir = node.path.slice(0, -node.name.length).replace(/[\\/]+$/, "");
  return (
    <div
      className="right-pane-git__row"
      style={{ paddingLeft: props.depth * 12 + 8 }}
      data-row={node.path}
      data-selected={props.selected || undefined}
    >
      <IndentGuides depth={props.depth} />
      <button
        type="button"
        className="right-pane-git__row-main"
        title={node.path}
        aria-current={props.selected || undefined}
        onClick={() => props.onPreview(node, side)}
        onContextMenu={(event) => props.onMenu(event, node, side)}
      >
        <span className="right-pane-git__row-icon" aria-hidden="true">
          <FileTypeIcon path={node.path} size={14} />
        </span>
        <span className="right-pane-git__row-name">{node.name}</span>
        <span className="right-pane-git__row-path">{dir || "/"}</span>
        <StatusBadge tone={node.status.tone} title={node.path}>
          {node.status.letter}
        </StatusBadge>
        <LineCounts counts={node.counts} />
      </button>
      <IconButton
        className="right-pane-git__row-action"
        label={
          side === "merge"
            ? `Stage ${node.path}`
            : staged
              ? `Unstage ${node.path}`
              : `Stage ${node.path}`
        }
        disabled={props.busy}
        icon={staged ? <Minus /> : <Plus />}
        onClick={() => props.onToggleStage([node.path], side)}
      />
    </div>
  );
});

function DirRow(props: {
  node: ChangeDirNode;
  depth: number;
  side: ChangeSide;
  open: boolean;
  busy: boolean;
  onToggle: () => void;
  onToggleStage: (paths: string[], side: ChangeSide) => void;
}) {
  const { node, side } = props;
  const staged = side === "staged";
  return (
    <div
      className="right-pane-git__row"
      style={{ paddingLeft: props.depth * 12 + 8 }}
      data-row={node.path}
    >
      <IndentGuides depth={props.depth} />
      <button
        type="button"
        className="right-pane-git__dir-row"
        aria-expanded={props.open}
        title={node.path}
        onClick={props.onToggle}
      >
        <ChevronRight
          aria-hidden="true"
          className="right-pane-git__chevron"
          data-open={props.open || undefined}
        />
        <span className="right-pane-git__row-icon" aria-hidden="true">
          <FileTypeIcon kind="folder" size={14} />
        </span>
        <span className="right-pane-git__dir-name">{node.name}</span>
      </button>
      <IconButton
        className="right-pane-git__row-action"
        label={
          staged ? `Unstage all in ${node.path}` : `Stage all in ${node.path}`
        }
        disabled={props.busy}
        icon={staged ? <Minus /> : <Plus />}
        onClick={(event) => {
          event.stopPropagation();
          props.onToggleStage(filePathsOf(node), side);
        }}
      />
    </div>
  );
}

export interface GitLensProps {
  scope: GitProjectScope;
  scopeKey: string;
  visible: boolean;
  /** Bumped by workspace changes and file-tree refreshes. */
  refreshTick: number;
  selectedFileKey: string | null;
  selectedCommit: string | null;
  onPreviewFile: (target: {
    path: string;
    staged: boolean;
    untracked: boolean;
    projectPath: string | null;
  }) => void;
  onPreviewCommit: (commit: SelectedCommit, tab?: "diff") => void;
  onClearCommit: () => void;
  onOpenFile: (projectPath: string) => void;
  /** Called when a status read finds different changes than the last one. */
  onStatusChanged?: () => void;
}

/** A repository path as a path inside the project directory, when it is one. */
export function projectPathOf(path: string, prefix: string): string | null {
  if (!prefix) return path;
  return path.startsWith(prefix) ? path.slice(prefix.length) : null;
}

export default function GitLens(props: GitLensProps) {
  const { scope, scopeKey, visible } = props;
  const [status, setStatus] = useState<SessionGitStatusResponse | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [statusTick, setStatusTick] = useState(0);
  const [graphTick, setGraphTick] = useState(0);
  const [changesOpen, setChangesOpen] = useState(true);
  const [graphOpen, setGraphOpen] = useState(true);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [draft, setDraft] = useState(() => commitDrafts.get(scopeKey) ?? "");
  const [busy, setBusy] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [fileMenu, setFileMenu] = useState<{
    node: ChangeFileNode;
    side: ChangeSide;
    x: number;
    y: number;
  } | null>(null);
  const [historyMenu, setHistoryMenu] = useState<{
    commit: SelectedCommit;
    x: number;
    y: number;
  } | null>(null);
  const [moreMenu, setMoreMenu] = useState<{ x: number; y: number } | null>(
    null,
  );
  const [branchMenu, setBranchMenu] = useState<{
    x: number;
    y: number;
    above: boolean;
  } | null>(null);
  const busyRef = useRef(false);
  const inFlight = useRef(false);
  const generation = useRef(0);
  const lastHead = useRef<string | null | undefined>(undefined);
  const lastChangesKey = useRef<string | null>(null);
  const statusChanged = useRef(props.onStatusChanged);
  statusChanged.current = props.onStatusChanged;
  const commitBox = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setDraft(commitDrafts.get(scopeKey) ?? "");
    setStatus(null);
    setStatusError(null);
    setActionError(null);
    lastHead.current = undefined;
    lastChangesKey.current = null;
    generation.current += 1;
  }, [scopeKey]);

  /** One status read at a time (each spawns several Git processes); a
   * request that arrives meanwhile runs once after it, with the latest scope. */
  const readQueued = useRef(false);
  const readStatusRef = useRef<(silent: boolean) => Promise<void>>(
    async () => {},
  );
  const readStatus = useCallback(
    async (silent: boolean) => {
      if (inFlight.current) {
        if (!silent) readQueued.current = true;
        return;
      }
      inFlight.current = true;
      const gen = generation.current;
      if (!silent) setStatusLoading(true);
      try {
        const next = scope.threadId
          ? await getSessionGitStatus(scope.threadId, false, false)
          : scope.workflowKey
            ? await getWorkflowProjectGitStatus(scope.workflowKey, false, false)
            : null;
        if (gen !== generation.current) return;
        if (!next) {
          setStatus(null);
          setStatusError("Select a project to inspect its Git status.");
          return;
        }
        setStatus(next);
        setStatusError(next.unavailableReason);
        // A commit made elsewhere (by the agent, a terminal or another
        // browser) moves HEAD; the graph re-reads its first page then.
        if (lastHead.current !== undefined && lastHead.current !== next.head)
          setGraphTick((value) => value + 1);
        lastHead.current = next.head ?? null;
        const changesKey = JSON.stringify([next.head, next.changes]);
        if (
          lastChangesKey.current !== null &&
          lastChangesKey.current !== changesKey
        )
          statusChanged.current?.();
        lastChangesKey.current = changesKey;
      } catch (reason) {
        if (gen !== generation.current) return;
        if (!silent) setStatusError(errorText(reason));
      } finally {
        inFlight.current = false;
        if (gen === generation.current) setStatusLoading(false);
        if (readQueued.current) {
          readQueued.current = false;
          void readStatusRef.current(false);
        }
      }
    },
    [scope],
  );
  readStatusRef.current = readStatus;

  useEffect(() => {
    if (visible) void readStatus(false);
  }, [visible, readStatus, statusTick, props.refreshTick]);
  useEffect(() => {
    if (!visible) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible" && !busyRef.current)
        void readStatus(true);
    }, STATUS_POLL_MS);
    return () => window.clearInterval(timer);
  }, [visible, readStatus]);

  const refresh = () => {
    setStatusTick((value) => value + 1);
    setGraphTick((value) => value + 1);
  };

  const apply = useCallback(
    (request: SessionGitActionRequest) =>
      scope.threadId
        ? applySessionGitAction(scope.threadId, request)
        : scope.workflowKey
          ? applyWorkflowProjectGitAction(scope.workflowKey, request)
          : Promise.reject(new Error("Select a project first.")),
    [scope],
  );

  /** One action at a time; status (and history when it can move) re-read
   * afterwards even when Git failed part way. */
  const runAction = async (
    requests: SessionGitActionRequest[],
    options: {
      prefix?: string;
      onSuccess?: () => void;
      history?: boolean;
    } = {},
  ) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setActionError(null);
    const gen = generation.current;
    try {
      for (const request of requests) {
        const result = await apply(request);
        if (gen === generation.current) setStatus(result.status);
      }
      options.onSuccess?.();
    } catch (reason) {
      setActionError(`${options.prefix ?? ""}${errorText(reason)}`);
    } finally {
      busyRef.current = false;
      setBusy(false);
      setCommitting(false);
      setStatusTick((value) => value + 1);
      if (options.history) setGraphTick((value) => value + 1);
    }
  };

  const runActionRef = useRef(runAction);
  runActionRef.current = runAction;

  const writeDraft = (value: string) => {
    setDraft(value);
    if (value) commitDrafts.set(scopeKey, value);
    else commitDrafts.delete(scopeKey);
  };
  useLayoutEffect(() => {
    const box = commitBox.current;
    if (!box) return;
    box.style.height = "22px";
    box.style.height = `${Math.min(132, Math.max(22, box.scrollHeight))}px`;
    box.style.overflowY = box.scrollHeight > 132 ? "auto" : "hidden";
  }, [draft, changesOpen]);

  const changes = status?.changes ?? [];
  const groups = useMemo(() => {
    const split = splitChanges(changes);
    const stagedTree = buildChangeTree(split.staged, "staged");
    const unstagedTree = buildChangeTree(split.unstaged, "unstaged");
    return {
      ...split,
      mergeTree: buildChangeTree(split.merge, "merge"),
      stagedTree,
      unstagedTree,
      stagedTotal: sumLineCounts(stagedTree),
      unstagedTotal: sumLineCounts(unstagedTree),
    };
  }, [changes]);
  const isRepo = Boolean(status?.root) && !status?.unavailableReason;
  const prefix = status?.prefix ?? "";
  const branch = status?.branch ?? "";
  const detached = status?.detached === true;
  const branchLabel = branch || "Detached HEAD";
  const markers = `${groups.unstaged.length > 0 ? "*" : ""}${groups.staged.length > 0 ? "+" : ""}${status?.operation || groups.merge.length > 0 ? "!" : ""}`;
  const shortcut = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "")
    ? "Cmd+Enter"
    : "Ctrl+Enter";
  const placeholder = `Message (${shortcut} to commit on "${branchLabel}")`;
  const canCommit =
    isRepo &&
    !busy &&
    groups.merge.length === 0 &&
    groups.staged.length > 0 &&
    draft.trim() !== "";
  const hasUpstream = Boolean(status?.upstream);
  const canSync =
    isRepo &&
    !busy &&
    !detached &&
    branch !== "" &&
    hasUpstream &&
    !status?.operation &&
    groups.merge.length === 0;
  const syncLabel =
    detached || branch === ""
      ? "Detached HEAD"
      : !hasUpstream
        ? "No upstream"
        : `Sync Changes: ${status?.upstream} · ${status?.behind ?? 0}↓ ${status?.ahead ?? 0}↑`;

  const commit = () => {
    if (!canCommit) return;
    setCommitting(true);
    void runAction([{ action: "commit", message: draft.trim() }], {
      onSuccess: () => writeDraft(""),
      history: true,
    });
  };
  const toggleStage = useCallback((paths: string[], side: ChangeSide) => {
    if (paths.length === 0) return;
    void runActionRef.current(
      [{ action: side === "staged" ? "unstage" : "stage", paths }],
      { prefix: "Staging failed: " },
    );
  }, []);
  const toggleCollapsed = (key: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const { onPreviewFile } = props;
  const previewFile = useCallback(
    (node: ChangeFileNode, side: ChangeSide) =>
      onPreviewFile({
        path: node.path,
        staged: side === "staged",
        untracked: node.untracked,
        projectPath: projectPathOf(node.path, prefix),
      }),
    [onPreviewFile, prefix],
  );
  const openFileMenu = useCallback(
    (
      event: ReactMouseEvent<HTMLElement>,
      node: ChangeFileNode,
      side: ChangeSide,
    ) => {
      event.preventDefault();
      event.stopPropagation();
      setFileMenu({ node, side, x: event.clientX, y: event.clientY });
    },
    [],
  );

  const renderNodes = (
    nodes: ChangeNode[],
    side: ChangeSide,
    depth: number,
  ): ReactNode =>
    nodes.map((node) => {
      if (node.kind === "file")
        return (
          <FileRow
            key={`f:${node.path}`}
            node={node}
            depth={depth}
            side={side}
            busy={busy}
            selected={
              props.selectedFileKey ===
              `${side === "staged" ? "s" : "u"}:${node.path}`
            }
            onPreview={previewFile}
            onMenu={openFileMenu}
            onToggleStage={toggleStage}
          />
        );
      const key = `${side}:${node.path}`;
      const open = !collapsed.has(key);
      return (
        <div key={`d:${node.path}`}>
          <DirRow
            node={node}
            depth={depth}
            side={side}
            open={open}
            busy={busy}
            onToggle={() => toggleCollapsed(key)}
            onToggleStage={toggleStage}
          />
          {open ? renderNodes(node.children, side, depth + 1) : null}
        </div>
      );
    });

  const renderGroup = (
    side: ChangeSide,
    label: string,
    count: number,
    nodes: ChangeNode[],
    totals?: { additions: number; deletions: number; files: number },
  ) => {
    if (count === 0) return null;
    const key = `group:${side}`;
    const open = !collapsed.has(key);
    const staged = side === "staged";
    return (
      <div className="right-pane-git__group" data-group={side}>
        <div className="right-pane-git__scm-header right-pane-git__group-header">
          <button
            type="button"
            className="right-pane-git__disclosure"
            aria-expanded={open}
            aria-label={`${label} (${count})`}
            onClick={() => toggleCollapsed(key)}
          >
            <ChevronRight
              aria-hidden="true"
              className="right-pane-git__chevron"
              data-open={open || undefined}
            />
            {label}
            {totals && totals.files > 0 ? (
              <PlusMinus
                additions={totals.additions}
                deletions={totals.deletions}
              />
            ) : null}
          </button>
          <IconButton
            className="right-pane-git__header-action"
            label={staged ? "Unstage all" : "Stage all"}
            disabled={busy}
            icon={staged ? <Minus /> : <Plus />}
            onClick={() => toggleStage(nodes.flatMap(filePathsOf), side)}
          />
          <span className="right-pane-git__count-pill">{count}</span>
        </div>
        {open ? (
          <div className="right-pane-git__tree">
            {renderNodes(nodes, side, 0)}
          </div>
        ) : null}
      </div>
    );
  };

  const fileMenuItems: MenuItem[] = fileMenu
    ? [
        ...(projectPathOf(fileMenu.node.path, prefix) !== null &&
        fileMenu.node.status.tone !== "deleted"
          ? [{ id: "open", label: "Open in Files", icon: <Code /> }]
          : []),
        fileMenu.side === "staged"
          ? { id: "stage", label: "Unstage", icon: <Minus /> }
          : { id: "stage", label: "Stage", icon: <Plus /> },
        ...(!fileMenu.node.untracked && fileMenu.side !== "staged"
          ? [
              {
                id: "discard",
                label: "Discard changes",
                icon: <Trash2 />,
                danger: true,
              },
            ]
          : []),
        { id: "sep", label: "", separator: true },
        { id: "relative", label: "Copy relative path", icon: <Copy /> },
        { id: "absolute", label: "Copy absolute path", icon: <Copy /> },
      ]
    : [];
  const historyItems: MenuItem[] = [
    { id: "view", label: "View commit diff" },
    { id: "copyShort", label: "Copy short hash", icon: <Copy /> },
    { id: "copyFull", label: "Copy full hash", icon: <Copy /> },
    { id: "copySubject", label: "Copy subject", icon: <Copy /> },
    { id: "sep", label: "", separator: true },
    { id: "revert", label: "Revert commit", danger: true, disabled: busy },
    {
      id: "cherryPick",
      label: "Cherry-pick commit",
      danger: true,
      disabled: busy,
    },
  ];
  const absolutePath = (path: string) =>
    `${(status?.root ?? "").replace(/[\\/]+$/, "")}/${path}`;

  return (
    <div className="right-pane-git__lens-git" data-git-root="">
      <div className="right-pane-git__scroll" data-git-scroll="">
        {status === null && statusLoading ? (
          <Notice page kind="loading" role="status">
            Loading…
          </Notice>
        ) : null}
        {statusError ? <Notice page>{statusError}</Notice> : null}
        {isRepo ? (
          <section className="right-pane-git__changes-section">
            <div className="right-pane-git__scm-header">
              <button
                type="button"
                className="right-pane-git__disclosure"
                aria-expanded={changesOpen}
                onClick={() => setChangesOpen((open) => !open)}
              >
                <ChevronRight
                  aria-hidden="true"
                  className="right-pane-git__chevron"
                  data-open={changesOpen || undefined}
                />
                Changes
              </button>
              <div className="right-pane-git__scm-actions">
                <IconButton
                  label="Commit"
                  icon={<Check />}
                  disabled={!canCommit}
                  onClick={commit}
                />
                <IconButton
                  label="Refresh"
                  icon={<RightPaneIcon name="refresh" />}
                  disabled={busy}
                  onClick={refresh}
                />
                <IconButton
                  label="More Actions"
                  icon={<MoreHorizontal />}
                  hasPopup
                  expanded={moreMenu !== null}
                  active={moreMenu !== null}
                  onClick={(event) => {
                    const rect = event.currentTarget.getBoundingClientRect();
                    setMoreMenu(
                      moreMenu
                        ? null
                        : { x: rect.right - 176, y: rect.bottom + 4 },
                    );
                  }}
                />
              </div>
            </div>
            {changesOpen ? (
              <div data-scm-changes="">
                <div className="right-pane-git__message-box">
                  <span className="right-pane-git__commit-wrap">
                    <textarea
                      ref={commitBox}
                      className="right-pane-git__commit-input"
                      placeholder={busy ? "" : placeholder}
                      aria-label={placeholder}
                      value={draft}
                      rows={1}
                      disabled={busy}
                      data-busy={committing || undefined}
                      onChange={(event) => {
                        writeDraft(event.currentTarget.value);
                        setActionError(null);
                      }}
                      onKeyDown={(event) => {
                        if (event.nativeEvent.isComposing) return;
                        if (
                          (event.metaKey || event.ctrlKey) &&
                          event.key === "Enter"
                        ) {
                          event.preventDefault();
                          commit();
                        }
                      }}
                    />
                    <AiInputButton
                      field="commit-message"
                      className="right-pane-git__suggest"
                      targetKey={JSON.stringify([
                        scopeKey,
                        status?.root,
                        branch,
                        status?.head,
                      ])}
                      context={{
                        cwd: status?.root ?? status?.projectPath ?? null,
                      }}
                      replace={(text) => {
                        writeDraft(text);
                        setActionError(null);
                      }}
                    />
                    {committing ? (
                      <span
                        className="right-pane-git__commit-busy"
                        role="status"
                        aria-live="polite"
                      >
                        Committing…
                      </span>
                    ) : null}
                  </span>
                </div>
                {changes.length === 0 ? (
                  <Notice>No changes in the working tree</Notice>
                ) : null}
                {renderGroup(
                  "merge",
                  "Merge Changes",
                  groups.merge.length,
                  groups.mergeTree,
                )}
                {renderGroup(
                  "staged",
                  "Staged Changes",
                  groups.staged.length,
                  groups.stagedTree,
                  groups.stagedTotal,
                )}
                {renderGroup(
                  "unstaged",
                  "Changes",
                  groups.unstaged.length,
                  groups.unstagedTree,
                  groups.unstagedTotal,
                )}
              </div>
            ) : null}
          </section>
        ) : null}
        {isRepo ? (
          <section
            className="right-pane-git__graph-section"
            data-open={graphOpen || undefined}
          >
            <div className="right-pane-git__scm-header">
              <button
                type="button"
                className="right-pane-git__disclosure"
                aria-expanded={graphOpen}
                onClick={() => setGraphOpen((open) => !open)}
              >
                <ChevronRight
                  aria-hidden="true"
                  className="right-pane-git__chevron"
                  data-open={graphOpen || undefined}
                />
                Graph
              </button>
            </div>
            {graphOpen ? (
              <GitGraph
                scope={scope}
                scopeKey={scopeKey}
                visible={visible}
                refreshTick={graphTick}
                selectedHash={props.selectedCommit}
                onSelect={(selected) => props.onPreviewCommit(selected)}
                onSelectionGone={props.onClearCommit}
                onContextMenu={(event, selected) => {
                  event.preventDefault();
                  event.stopPropagation();
                  setHistoryMenu({
                    commit: selected,
                    x: event.clientX,
                    y: event.clientY,
                  });
                }}
              />
            ) : null}
          </section>
        ) : null}
      </div>
      {isRepo ? (
        <div className="right-pane-git__footer" data-git-footer="">
          {actionError ? (
            <div className="right-pane-git__action-error" role="alert">
              <span>{actionError}</span>
              <IconButton
                label="Dismiss"
                icon={<X />}
                onClick={() => setActionError(null)}
              />
            </div>
          ) : null}
          <div className="right-pane-git__footer-row">
            <button
              type="button"
              className="right-pane-git__branch-button"
              aria-haspopup="menu"
              aria-expanded={branchMenu !== null}
              title={`Branch: ${branchLabel}${markers}`}
              disabled={busy}
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                setBranchMenu(
                  branchMenu
                    ? null
                    : { x: rect.left, y: rect.top, above: true },
                );
              }}
            >
              <GitBranch aria-hidden="true" />
              <span>
                {branchLabel}
                {markers}
              </span>
            </button>
            <button
              type="button"
              className="right-pane-git__sync-button"
              aria-label={syncLabel}
              title={syncLabel}
              disabled={!canSync}
              onClick={() =>
                void runAction([{ action: "pull" }, { action: "push" }], {
                  history: true,
                })
              }
            >
              <RightPaneIcon name="refresh" />
              <span>
                {hasUpstream && !detached
                  ? `${status?.behind ?? 0}↓ ${status?.ahead ?? 0}↑`
                  : syncLabel}
              </span>
            </button>
          </div>
        </div>
      ) : null}
      <PopupMenu
        at={moreMenu}
        label="More Actions"
        items={[
          { id: "pull", label: "Pull", disabled: busy || detached },
          { id: "push", label: "Push", disabled: busy || detached },
        ]}
        onClose={() => setMoreMenu(null)}
        onSelect={(id) =>
          void runAction([{ action: id === "pull" ? "pull" : "push" }], {
            prefix: id === "pull" ? "Pull failed: " : "Push failed: ",
            history: true,
          })
        }
      />
      <PopupMenu
        at={branchMenu}
        label="Branch"
        items={
          (status?.branches ?? []).length === 0
            ? [{ id: "", label: "No branches available", disabled: true }]
            : (status?.branches ?? []).map((name) => ({
                id: name,
                label: name,
                icon: name === branch ? <Check /> : undefined,
                selected: name === branch,
                disabled: busy,
              }))
        }
        onClose={() => setBranchMenu(null)}
        onSelect={(name) => {
          if (!name || name === branch) return;
          void runAction([{ action: "checkout", branch: name }], {
            prefix: "Branch switch failed: ",
            history: true,
          });
        }}
      />
      <PopupMenu
        at={fileMenu}
        label="File actions"
        items={fileMenuItems}
        onClose={() => setFileMenu(null)}
        onSelect={(id) => {
          const target = fileMenu;
          if (!target) return;
          const path = target.node.path;
          if (id === "open") {
            const inProject = projectPathOf(path, prefix);
            if (inProject !== null) props.onOpenFile(inProject);
          } else if (id === "stage") toggleStage([path], target.side);
          else if (id === "discard")
            setConfirm({
              title: "Discard changes",
              description: `This discards the worktree changes of "${path}" (not recoverable).`,
              confirmLabel: "Discard changes",
              onConfirm: () =>
                void runAction([{ action: "discard", paths: [path] }]),
            });
          else if (id === "relative") void copyText(path);
          else if (id === "absolute") void copyText(absolutePath(path));
        }}
      />
      <PopupMenu
        at={historyMenu}
        label="Commit actions"
        items={historyItems}
        onClose={() => setHistoryMenu(null)}
        onSelect={(id) => {
          const target = historyMenu?.commit;
          if (!target) return;
          const { entry } = target;
          if (id === "view") props.onPreviewCommit(target, "diff");
          else if (id === "copyShort") void copyText(entry.hash);
          else if (id === "copyFull") void copyText(entry.hashFull);
          else if (id === "copySubject") void copyText(entry.subject);
          else if (id === "revert")
            setConfirm({
              title: "Revert commit",
              description: `Create a new commit on the current branch that reverts "${entry.subject}".`,
              confirmLabel: "Revert commit",
              onConfirm: () =>
                void runAction([{ action: "revert", hash: entry.hashFull }], {
                  history: true,
                }),
            });
          else if (id === "cherryPick")
            setConfirm({
              title: "Cherry-pick commit",
              description: `Apply the changes of "${entry.subject}" to the current branch.`,
              confirmLabel: "Cherry-pick commit",
              onConfirm: () =>
                void runAction(
                  [{ action: "cherry-pick", hash: entry.hashFull }],
                  { history: true },
                ),
            });
        }}
      />
      <ConfirmDialog state={confirm} onClose={() => setConfirm(null)} />
    </div>
  );
}
