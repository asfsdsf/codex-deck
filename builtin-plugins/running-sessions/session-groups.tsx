import { useEffect, useMemo, type ReactNode } from "react";
import { copyTextToClipboard } from "../../web/clipboard";
import { usePinnedListIds } from "../../web/hooks/use-pinned-list-ids";
import { usePluginCtx, useReadable } from "../../web/plugin-host/react";
import {
  formatAbsoluteSessionTime,
  formatCompactRelativeTime,
  SESSION_GROUP_SHOW_MORE_STEP,
} from "../../web/session-list-model";
import { useAgentReadState } from "../agents/read-state";
import { DraftScope } from "../drafts/drafts";
import { SessionHoverCard } from "../sessions/session-hover-card";
import {
  SessionListMenu,
  useSessionInteractions,
} from "../sessions/session-interactions";
import {
  SessionGroupHeader,
  SessionRow,
  ShowMoreRow,
} from "../sessions/session-row";
import { buildRunningGroups, type ListRow } from "./group-model";
import { RunningSessionMenu } from "./session-menu";
import { OpenSessionMark } from "./session-mark";
import {
  type RunningSessionsState,
  type SessionRow as OpenRow,
  type SessionView,
} from "./sessions";

export function SessionGroups({
  state,
  view,
  groups,
  projects,
  update,
  onOpen,
  children,
}: {
  state: RunningSessionsState;
  view: SessionView;
  groups: ReadonlyMap<string, OpenRow[]>;
  projects: ReadonlyMap<string, string>;
  update(patch: Partial<SessionView>): void;
  onOpen(): void;
  children: ReactNode;
}) {
  const ctx = usePluginCtx();
  const [pins, togglePin] = usePinnedListIds("running", state.connectionScope);
  const agentRead = useAgentReadState();
  const stopping = useReadable(state.views.stopping);
  const {
    now,
    menu,
    openSessionMenu,
    openGroupMenu,
    closeMenu,
    renamingId,
    requestRename,
    cancelRename,
    hoverCard,
    closeHoverCard,
    handleHoverStart,
    handleHoverEnd,
  } = useSessionInteractions();
  const { sections, visible, folds } = useMemo(
    () =>
      buildRunningGroups(
        state,
        view,
        groups,
        projects,
        new Set(pins),
        agentRead.get,
      ),
    [state, view, groups, projects, pins, agentRead],
  );
  const toggle = (key: string) => {
    closeHoverCard();
    const collapsed = new Set(view[folds]);
    if (!collapsed.delete(key)) collapsed.add(key);
    const limits = new Map(view.limits);
    if (!view.query.trim()) limits.delete(key);
    update({ [folds]: collapsed, limits });
  };
  const createHere = (project: string) => {
    onOpen();
    void ctx?.app.actions.createSession({ cwd: project, draft: true });
  };

  const copyText = (text: string, description: string) => {
    void copyTextToClipboard(text).then(
      () => ctx?.notify.toast({ message: "Copied " + description + "." }),
      (error) => ctx?.notify.toast({ tone: "error", message: String(error) }),
    );
  };
  const menuRow =
    menu?.kind === "session" ? visible.get(menu.sessionId) : undefined;
  const menuGroup =
    menu?.kind === "group"
      ? sections.find((item) => item.group.key === menu.group.key)
      : undefined;
  const hovered = hoverCard && visible.get(hoverCard.id);
  const missingRename = renamingId !== null && !visible.has(renamingId);
  useEffect(() => {
    if (menu && !menuRow && !menuGroup) closeMenu();
    if (hoverCard && !hovered) closeHoverCard();
    if (missingRename) cancelRename();
  }, [
    menu,
    menuRow,
    menuGroup,
    closeMenu,
    hoverCard,
    hovered,
    closeHoverCard,
    missingRename,
    cancelRename,
  ]);

  const renderRow = ({
    row,
    session,
    state: rowState,
    selected,
    kind,
    actions,
    extensions,
    pinned,
    origin,
    local,
  }: ListRow) => (
    <li key={row.key} className="py-px" data-home-id={row.home.id}>
      <DraftScope.Provider
        value={JSON.stringify([state.connectionScope, row.home.id])}
      >
        <SessionRow
          kind={kind}
          session={session}
          state={rowState}
          selected={selected}
          density={view.density}
          showProject={!!session.projectName}
          timeLabel={formatCompactRelativeTime(row.timestamp, now)}
          timeTitle={
            row.timestamp
              ? "Last activity: " + formatAbsoluteSessionTime(row.timestamp)
              : ""
          }
          pinned={pinned}
          extensions={extensions}
          renaming={renamingId === row.key}
          menuOpen={menuRow?.row.key === row.key}
          hasMenu
          disabled={!row.home.available}
          foreignHome={!local}
          statusOrigin={origin}
          statusControl={
            <OpenSessionMark
              row={row}
              state={state}
              pending={stopping.has(row.key)}
              stateLabel={rowState.kind === "waiting" ? rowState.title : null}
              onOpen={closeHoverCard}
            />
          }
          onSelect={() => {
            closeHoverCard();
            onOpen();
            ctx?.navigate.session(row.threadId, {
              homeId: row.home.id,
              cwd: row.cwd,
            });
          }}
          onOpenMenu={(_, anchor, trigger) =>
            openSessionMenu(row.key, anchor, trigger)
          }
          onRequestRename={actions ? () => requestRename(row.key) : undefined}
          onSubmitRename={(id, name) => {
            cancelRename();
            void actions?.rename(id, name);
          }}
          onCancelRename={cancelRename}
          onHoverStart={(_, element) => handleHoverStart(row.key, element)}
          onHoverEnd={handleHoverEnd}
        />
      </DraftScope.Provider>
    </li>
  );

  return (
    <div
      onScroll={closeHoverCard}
      className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3"
    >
      {sections.map(
        ({
          group,
          collapsed,
          aggregate,
          shown,
          localProject,
          remaining,
          canShowLess,
          limit,
        }) => (
          <section
            key={group.key}
            aria-label={group.label}
            className="pt-2 first:pt-0"
          >
            <h3>
              <SessionGroupHeader
                group={group}
                collapsed={collapsed}
                count={group.sessions.length}
                aggregate={aggregate}
                timeLabel={formatCompactRelativeTime(group.time, now)}
                timeTitle={
                  group.time
                    ? "Last activity: " + formatAbsoluteSessionTime(group.time)
                    : ""
                }
                onToggle={toggle}
                onOpenMenu={group.project ? openGroupMenu : undefined}
                onCreateSession={localProject ? createHere : undefined}
              />
            </h3>
            {!collapsed && (
              <>
                <ul>{shown.map(renderRow)}</ul>
                {(remaining > 0 || canShowLess) && (
                  <ShowMoreRow
                    remaining={remaining}
                    canShowLess={canShowLess}
                    onShowMore={() =>
                      update({
                        limits: new Map(view.limits).set(
                          group.key,
                          limit + SESSION_GROUP_SHOW_MORE_STEP,
                        ),
                      })
                    }
                    onShowLess={() => {
                      const limits = new Map(view.limits);
                      limits.delete(group.key);
                      update({ limits });
                    }}
                  />
                )}
              </>
            )}
          </section>
        ),
      )}
      {children}
      {menu && menuRow && (
        <RunningSessionMenu
          key={menuRow.row.key}
          menu={menu}
          closeMenu={closeMenu}
          item={menuRow}
          onTogglePin={() => togglePin(menuRow.row.key)}
          onRequestRename={menuRow.actions ? requestRename : undefined}
          onProjectFilterChange={
            menuRow.origin ? (project) => update({ project }) : undefined
          }
          onCopyText={copyText}
        />
      )}
      {menu && menuGroup && (
        <SessionListMenu
          menu={menu}
          closeMenu={closeMenu}
          includePlugins={menuGroup.localProject}
          onProjectFilterChange={(project) => update({ project })}
          onCreateSessionInProject={
            menuGroup.localProject ? createHere : undefined
          }
          onCopyText={copyText}
        />
      )}
      {hovered && hoverCard && (
        <SessionHoverCard
          session={hovered.session}
          state={hovered.state}
          anchor={hoverCard.rect}
          pinned={hovered.pinned}
          extensions={hovered.extensions}
          now={now}
          showActivityTime={!!hovered.row.timestamp}
        />
      )}
    </div>
  );
}
