import { useEffect, useMemo, useRef, useState } from "react";
import { GripVertical } from "lucide-react";
import {
  getSessionFileContent,
  getWorkflowProjectFileContent,
} from "../../web/api";
import type { SessionFileContentResponse } from "@codex-deck/api";
import type { DeckContext, UiPiece } from "../../plugin-sdk";
import RightPaneTab from "../../web/components/right-pane-tab";
import { isAbsoluteFilePath } from "../../web/path-utils";
import { FileTypeIcon } from "../../web/components/deepseek/FileTypeIcon";
import { RightPaneIcon } from "../../web/components/deepseek/right-pane-icons";
import { PluginMount } from "../../web/plugin-host/mount";
import { useDeckContext } from "../../web/plugin-host/react";
import type { PluginPaneEntry } from "../../web/plugin-host/contributions";
import { PluginIcon } from "../../web/plugins/plugin-icon";
import { AiButton, PaneAiButton } from "../../web/ai/ai-button";
import RightPaneGuide from "./guide";
import EmptyState from "./empty-state";
import type {
  BuiltinRightPaneProps,
  RightPaneProps as DiffPaneProps,
  RightPaneMode,
} from "./types";
type PaneTabKey = RightPaneMode | `file:${string}`;

/** Built-in panes keep their state (and scroll) while another tab is open. */
const RETAINED_PANES = ["files", "git"];

/** Built-in panes read the shell's prop bag; package panes get ViewProps. */
function builtinPiece(entry: PluginPaneEntry) {
  return entry.component as unknown as UiPiece<BuiltinRightPaneProps>;
}

interface PaneContentProps extends DiffPaneProps {
  dock?: "primary" | "secondary";
  fullscreen?: boolean;
  onToggleFullscreen?: () => void;
  onSplitPane?: () => void;
  onEmptyPane?: () => void;
  hideChrome?: boolean;
  canSplit?: boolean;
}

function DiffPaneContent(props: PaneContentProps) {
  const {
    mode,
    sessionId,
    selectedFilePath,
    onSelectFilePath,
    onChangeMode,
    onToggleCollapsed,
    fileLinkOpenVersion,
    entries,
  } = props;
  const isFileTreeMode = mode === "files";
  const isFullscreen = props.fullscreen;
  const [isSelectedFilePreviewOpen, setIsSelectedFilePreviewOpen] = useState(
    () => selectedFilePath !== null,
  );
  const [openTabs, setOpenTabs] = useState<PaneTabKey[]>(() => [mode]);
  const entryForTab = (key: string) =>
    entries.find(
      (entry) => entry.key === (key.startsWith("file:") ? "files" : key),
    );
  const deckContext = useDeckContext();
  // The pane follows its own target (a session or a workflow project).
  const paneContext = useMemo<DeckContext | null>(
    () =>
      deckContext && {
        ...deckContext,
        threadId: props.threadId,
        workflowKey: props.workflowKey ?? null,
        cwd: props.workspacePath ?? null,
      },
    [deckContext, props.threadId, props.workspacePath, props.workflowKey],
  );
  useEffect(() => {
    if (props.entriesLoading) return;
    setOpenTabs((current) =>
      current.filter(
        (key) =>
          key === "home" ||
          entries.some(
            (entry) => entry.key === (key.startsWith("file:") ? "files" : key),
          ),
      ),
    );
    if (mode !== "home" && !entries.some((entry) => entry.key === mode))
      onChangeMode("home");
  }, [entries, mode, onChangeMode, props.entriesLoading]);
  useEffect(() => {
    setOpenTabs((current) =>
      current.includes(mode) ? current : [...current, mode],
    );
  }, [mode]);
  useEffect(() => {
    // Only the conversation that linked an outside file can reopen its tab.
    setOpenTabs((current) =>
      current.filter(
        (key) => !key.startsWith("file:") || !isAbsoluteFilePath(key.slice(5)),
      ),
    );
  }, [props.threadId, props.workflowKey]);
  useEffect(() => {
    if (!selectedFilePath) {
      setIsSelectedFilePreviewOpen(false);
      return;
    }
    if (mode !== "files") return;
    setIsSelectedFilePreviewOpen(true);
    const key: PaneTabKey = `file:${selectedFilePath}`;
    setOpenTabs((current) => [
      ...new Set([
        ...current.filter((tab) => tab !== "home"),
        "files" as const,
        key,
      ]),
    ]);
  }, [selectedFilePath, fileLinkOpenVersion]);
  const activeTabKey: PaneTabKey =
    isFileTreeMode && isSelectedFilePreviewOpen && selectedFilePath
      ? `file:${selectedFilePath}`
      : mode;
  const currentTabs = [
    ...new Set([
      ...openTabs.filter((key) => key === "home" || entryForTab(key)),
      activeTabKey,
    ]),
  ];
  function activateTab(key: PaneTabKey) {
    if (key.startsWith("file:")) {
      onChangeMode("files");
      onSelectFilePath(key.slice(5));
      setIsSelectedFilePreviewOpen(true);
    } else {
      setIsSelectedFilePreviewOpen(false);
      onChangeMode(key as RightPaneMode);
    }
  }
  const entry = entryForTab(mode);
  const closePane = () => onChangeMode("home");
  const toolProps: BuiltinRightPaneProps = {
    ...props,
    dock: props.dock ?? "primary",
    previewOpen: isSelectedFilePreviewOpen,
    setPreviewOpen: setIsSelectedFilePreviewOpen,
    context: paneContext,
    active: true,
    close: closePane,
  };
  const renderBuiltin = (pane: PluginPaneEntry, active: boolean) => (
    <PluginMount
      key={pane.key}
      piece={builtinPiece(pane)}
      props={{ ...toolProps, active }}
      pluginId={pane.pluginId}
    />
  );
  return (
    <section className="right-pane__dock" data-ai-surface="">
      <div
        className="right-pane__header"
        role="tablist"
        aria-label="Right sidebar tabs"
        data-mode={mode}
      >
        <div className="right-pane__tab-scroll">
          {currentTabs.map((key) => {
            const filePath = key.startsWith("file:") ? key.slice(5) : null;
            const tab = filePath ? "file-preview" : (key as RightPaneMode);
            const active = key === activeTabKey;
            const label = filePath
              ? (filePath.split("/").at(-1) ?? filePath)
              : tab === "home"
                ? "Start"
                : (entries.find((entry) => entry.key === tab)?.title ?? tab);
            const icon = filePath ? (
              <FileTypeIcon path={filePath} size={16} />
            ) : tab === "home" ? (
              <RightPaneIcon name="start" className="right-pane__tab-icon" />
            ) : (
              <PluginIcon
                icon={entries.find((entry) => entry.key === tab)?.icon}
                size={16}
              />
            );
            return (
              <RightPaneTab
                key={key}
                label={label}
                kind={key}
                active={active}
                quiet={tab === "home" && currentTabs.length === 1}
                icon={icon}
                onSelect={() => activateTab(key)}
                onClose={
                  tab === "home" && currentTabs.length === 1
                    ? props.onEmptyPane
                    : () => {
                        const next = currentTabs.filter(
                          (entry) => entry !== key,
                        );
                        setOpenTabs(next);
                        if (active) {
                          const fallback =
                            next[
                              Math.min(
                                currentTabs.indexOf(key),
                                next.length - 1,
                              )
                            ];
                          if (fallback) activateTab(fallback);
                          else {
                            setIsSelectedFilePreviewOpen(false);
                            props.onEmptyPane?.();
                            onChangeMode("home");
                          }
                        }
                      }
                }
              />
            );
          })}
        </div>
        {mode !== "home" ? (
          <button
            type="button"
            className="right-pane__icon-button"
            aria-label="New tab"
            title="New tab"
            onClick={() => {
              setIsSelectedFilePreviewOpen(false);
              onChangeMode("home");
            }}
          >
            <RightPaneIcon name="new-tab" />
          </button>
        ) : null}
        <div className="right-pane__fill" />
        <div className="right-pane__chrome">
          {entry ? (
            <PaneAiButton
              entry={entry}
              context={paneContext}
              detail={
                activeTabKey.startsWith("file:")
                  ? "Selected file (data): " + JSON.stringify(selectedFilePath)
                  : undefined
              }
            />
          ) : (
            <AiButton
              id="right-pane"
              title="Workspace tools"
              docPath="/doc/panes/right"
              preset={`Help choose, inspect, and customize Codex Deck's right pane tools. Curl the live right-pane documentation URL below to see all built-in and installed right-pane plugins, their states, and how to hide, rename, reorder, split, or open tabs. Tabs can be split or shown fullscreen. Currently visible tools: ${entries.map((item) => item.title).join(", ")}.`}
              suggestions={[
                "Which tool should I open?",
                "What plugins are in the right pane?",
              ]}
            />
          )}
          <button
            type="button"
            className="right-pane__icon-button"
            aria-label="Split"
            disabled={!props.canSplit}
            title={
              props.canSplit ? "Split" : "Not enough room for another pane"
            }
            onClick={props.onSplitPane}
          >
            <RightPaneIcon name="split" />
          </button>
          <button
            type="button"
            className="right-pane__icon-button"
            hidden={props.hideChrome}
            aria-label={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
            aria-pressed={isFullscreen}
            title={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
            onClick={props.onToggleFullscreen}
          >
            <RightPaneIcon name="fullscreen" />
          </button>
          <button
            type="button"
            className="right-pane__icon-button"
            onClick={onToggleCollapsed}
            hidden={props.hideChrome}
            aria-label="Collapse right sidebar"
            title="Collapse right sidebar"
          >
            <RightPaneIcon name="collapse-right-sidebar" />
          </button>
        </div>
      </div>
      {mode !== "home" && !entry && props.entriesLoading ? (
        <EmptyState text="Loading tools…" />
      ) : mode === "home" || !entry ? (
        <RightPaneGuide
          entries={entries}
          onBrowse={props.onBrowsePlugins}
          onCreate={props.onCreatePlugin}
          onOpen={(nextMode) => {
            setOpenTabs((current) => [
              ...current.filter((tab) => tab !== "home"),
              ...(current.includes(nextMode) ? [] : [nextMode]),
            ]);
            setIsSelectedFilePreviewOpen(false);
            onChangeMode(nextMode);
            const opened = entries.find((item) => item.key === nextMode);
            if (opened && paneContext) void opened.open(paneContext);
          }}
        />
      ) : entry.source !== "builtin" ? (
        paneContext ? (
          <PluginMount
            key={`${props.homeId}:${entry.key}`}
            piece={entry.component}
            props={{
              context: paneContext,
              active: true,
              close: closePane,
              ...(mode === "files"
                ? {
                    file: selectedFilePath
                      ? {
                          path: selectedFilePath,
                          line: props.targetLineNumber ?? null,
                        }
                      : null,
                  }
                : {}),
            }}
            isolation={entry.isolation}
            pluginId={entry.pluginId}
            className="right-pane__plugin"
          />
        ) : null
      ) : !sessionId && entry.requiresSession ? (
        <EmptyState text="Select a session to view this pane." />
      ) : !RETAINED_PANES.includes(mode) ? (
        renderBuiltin(entry, true)
      ) : null}
      {sessionId &&
        RETAINED_PANES.map((key) => {
          const retained = entries.find(
            (item) => item.key === key && item.source === "builtin",
          );
          return retained &&
            currentTabs.some(
              (tab) =>
                tab === key || (key === "files" && tab.startsWith("file:")),
            )
            ? renderBuiltin(retained, mode === key)
            : null;
        })}
    </section>
  );
}
/** A split pane has its own file selection and page, rather than changing its neighbour. */
function SecondaryPane(props: PaneContentProps) {
  const [mode, setMode] = useState<RightPaneMode>(
    props.splitPreset?.mode ?? "home",
  );
  useEffect(() => {
    if (props.splitPreset?.mode) setMode(props.splitPreset.mode);
  }, [props.splitPreset]);
  const onModeChange = props.onSecondaryModeChange;
  useEffect(() => {
    onModeChange?.(mode);
    return () => onModeChange?.(null);
  }, [mode, onModeChange]);
  const [path, setPath] = useState<string | null>(null);
  const [content, setContent] = useState<SessionFileContentResponse | null>(
    null,
  );
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!path || mode !== "files") {
      setContent(null);
      setLoading(false);
      setError(null);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setError(null);
    const request = props.threadId
      ? getSessionFileContent(props.threadId, path, page, signal)
      : props.workflowKey
        ? getWorkflowProjectFileContent(props.workflowKey, path, page, signal)
        : Promise.resolve(null);
    void request
      .then((result) => {
        if (!signal.aborted) setContent(result);
      })
      .catch((cause) => {
        if (!signal.aborted) setError(String(cause));
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [
    mode,
    path,
    page,
    props.threadId,
    props.workflowKey,
    props.fileTreeNodesData,
  ]);
  return (
    <DiffPaneContent
      {...props}
      dock="secondary"
      fileLinkOpenVersion={0}
      mode={mode}
      onChangeMode={setMode}
      selectedFilePath={path}
      onSelectFilePath={(next) => {
        setPath(next);
        setPage(1);
      }}
      fileContent={content}
      fileContentLoading={loading}
      fileContentError={error}
      fileContentPage={page}
      onChangeFileContentPage={setPage}
      targetLineNumber={null}
    />
  );
}

export default function DiffPane(props: DiffPaneProps) {
  const [split, setSplit] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [fraction, setFraction] = useState(0.5);
  const container = useRef<HTMLDivElement>(null);
  const [measuredWidth, setMeasuredWidth] = useState(props.width);
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) =>
      setMeasuredWidth(entry.contentRect.width),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [props.collapsed]);
  useEffect(() => {
    setSplit(false);
  }, [props.runtimeScopeKey, props.sessionId]);
  useEffect(() => {
    if (!props.splitPreset) return;
    setFullscreen(false);
    setFraction(props.splitPreset.fraction);
    setSplit(
      Boolean(props.splitPreset.mode) &&
        props.width >= 560 &&
        !props.isMobilePhone,
    );
  }, [props.splitPreset]);
  useEffect(() => {
    props.onSplitFractionChange?.(fraction);
  }, [fraction, props.onSplitFractionChange]);
  if (props.collapsed) return null;
  const contentProps: PaneContentProps = {
    ...props,
    fullscreen,
    onToggleFullscreen: () => setFullscreen((value) => !value),
    canSplit: !split && (fullscreen || measuredWidth >= 560),
    onSplitPane: () => setSplit(true),
    onEmptyPane: split ? () => setSplit(false) : undefined,
  };
  return (
    <aside
      aria-label="Right pane"
      className="pane-right relative shrink-0 flex flex-col"
      style={{ width: `${props.width}px` }}
      data-fullscreen={fullscreen}
    >
      <div
        role="separator"
        aria-label="Resize right pane"
        aria-orientation="vertical"
        onPointerDown={props.onResizeStart}
        className={
          props.isMobilePhone
            ? "absolute top-1/2 left-0 z-20 -translate-x-1/2 -translate-y-1/2 cursor-col-resize touch-none"
            : "absolute top-0 left-0 z-20 h-full w-2 -translate-x-1/2 cursor-col-resize touch-none"
        }
      >
        {props.isMobilePhone ? (
          <div className="right-pane__mobile-grip">
            <GripVertical />
          </div>
        ) : null}
      </div>
      <div
        ref={container}
        className="right-pane__dock-layout"
        data-split={split}
        style={{
          gridTemplateColumns: split
            ? `minmax(0, ${fraction}fr) 0px minmax(0, ${1 - fraction}fr)`
            : "minmax(0, 1fr)",
        }}
      >
        <DiffPaneContent
          {...contentProps}
          key={props.runtimeScopeKey ?? props.sessionId}
          hideChrome={split}
        />
        {split ? (
          <>
            <div
              role="separator"
              aria-label="Resize sidebar split"
              aria-orientation="vertical"
              tabIndex={0}
              className="right-pane__split-divider"
              onKeyDown={(event) => {
                if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                  event.preventDefault();
                  setFraction((value) =>
                    Math.max(
                      0.2,
                      Math.min(
                        0.8,
                        value + (event.key === "ArrowLeft" ? -0.05 : 0.05),
                      ),
                    ),
                  );
                }
              }}
              onPointerDown={(event) => {
                const target = event.currentTarget;
                target.setPointerCapture(event.pointerId);
                const move = (pointer: PointerEvent) => {
                  const rect = container.current?.getBoundingClientRect();
                  if (rect)
                    setFraction(
                      Math.max(
                        0.2,
                        Math.min(
                          0.8,
                          (pointer.clientX - rect.left) / rect.width,
                        ),
                      ),
                    );
                };
                const end = () => {
                  target.removeEventListener("pointermove", move);
                  target.removeEventListener("pointerup", end);
                  target.removeEventListener("pointercancel", end);
                };
                target.addEventListener("pointermove", move);
                target.addEventListener("pointerup", end);
                target.addEventListener("pointercancel", end);
              }}
            />
            <SecondaryPane
              {...contentProps}
              key={props.runtimeScopeKey ?? props.sessionId}
              canSplit={false}
            />
          </>
        ) : null}
      </div>
    </aside>
  );
}
