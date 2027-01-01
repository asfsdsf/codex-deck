import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Folder, GitFork, Pin } from "lucide-react";
import {
  abbreviateHomePath,
  formatAbsoluteSessionTime,
  formatCompactRelativeTime,
  getSessionActivityTime,
  getSessionCreatedTime,
  type SessionRowState,
} from "../../web/session-list-model";
import { getRowStateLabel, Spinner, StateDot } from "./session-row";
import type { SessionListItem, SessionRowExtension } from "./types";

const CARD_WIDTH = 300;
const GAP = 8;
const EDGE = 8;

const SESSION_TYPE_LABELS: Record<
  NonNullable<SessionListItem["sessionType"]>,
  string
> = {
  "diff-guide": "Diff guide session",
  review: "Review session",
  side: "Side session",
};

function TimeLine({
  label,
  time,
  now,
}: {
  label: string;
  time: number;
  now: number;
}) {
  const relative = formatCompactRelativeTime(time, now);
  return (
    <div className="flex gap-2">
      <dt className="w-[5.5rem] shrink-0 text-zinc-500">{label}</dt>
      <dd className="min-w-0 text-zinc-300">
        {formatAbsoluteSessionTime(time)}
        {relative && relative !== "now" ? (
          <span className="whitespace-nowrap text-zinc-500">
            {" "}
            · {relative} ago
          </span>
        ) : relative === "now" ? (
          <span className="whitespace-nowrap text-zinc-500"> · just now</span>
        ) : null}
      </dd>
    </div>
  );
}

/**
 * Read-only details for the hovered row. Use the opposite side in the
 * right pane and hide the card when neither side has room.
 */
export function SessionHoverCard({
  session,
  state,
  anchor,
  pinned,
  extensions,
  now,
  showActivityTime = true,
}: {
  session: SessionListItem;
  state: SessionRowState;
  anchor: DOMRect;
  pinned: boolean;
  extensions: SessionRowExtension[];
  now: number;
  /** Off for rows that only know when they were created, like terminals. */
  showActivityTime?: boolean;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(anchor.top);
  const left =
    anchor.right + GAP + CARD_WIDTH + EDGE <= window.innerWidth
      ? anchor.right + GAP
      : anchor.left - GAP - CARD_WIDTH;

  useLayoutEffect(() => {
    const height = cardRef.current?.getBoundingClientRect().height ?? 0;
    setTop(
      Math.max(
        EDGE,
        Math.min(anchor.top - 6, window.innerHeight - height - EDGE),
      ),
    );
  }, [anchor, session.id]);

  if (left < EDGE) return null;
  const stateLabel = getRowStateLabel(state);
  const details = [
    session.worktreeParent
      ? `Worktree of ${abbreviateHomePath(session.worktreeParent)}`
      : null,
    session.sessionType ? SESSION_TYPE_LABELS[session.sessionType] : null,
    session.workflowRoleLabel
      ? `Workflow role: ${session.workflowRoleLabel}`
      : null,
    session.organizationLabel
      ? `Codex project: ${session.organizationLabel}`
      : null,
    ...(session.hoverDetails ?? []),
  ].filter((value): value is string => Boolean(value));

  return createPortal(
    <div
      ref={cardRef}
      role="tooltip"
      className="pointer-events-none fixed z-[900] rounded-lg border border-[var(--app-border-composer)] bg-[var(--app-surface-composer)] p-3 text-[12px] leading-[18px] text-zinc-300 shadow-lg shadow-black/20"
      style={{ left, top, width: CARD_WIDTH }}
    >
      <p className="line-clamp-6 text-[13px] font-medium break-words text-zinc-100">
        {session.display}
      </p>
      {session.project ? (
        <p className="mt-1 flex min-w-0 items-start gap-1.5 font-mono text-[11px] break-all text-zinc-400">
          {session.worktreeParent ? (
            <GitFork
              className="mt-[3px] h-3 w-3 shrink-0"
              strokeWidth={1.75}
              aria-hidden="true"
            />
          ) : (
            <Folder
              className="mt-[3px] h-3 w-3 shrink-0"
              strokeWidth={1.75}
              aria-hidden="true"
            />
          )}
          {abbreviateHomePath(session.project)}
        </p>
      ) : null}
      <dl className="mt-2 space-y-0.5 text-[11px]">
        {showActivityTime ? (
          <TimeLine
            label="Last activity"
            time={getSessionActivityTime(session)}
            now={now}
          />
        ) : null}
        {session.createdAt ? (
          <TimeLine
            label="Created"
            time={getSessionCreatedTime(session)}
            now={now}
          />
        ) : null}
      </dl>
      {stateLabel || pinned || details.length ? (
        <div className="mt-2 space-y-1 border-t border-[var(--app-border-subtle)] pt-2 text-[11px]">
          {stateLabel ? (
            <p
              className={`flex items-center gap-1.5 ${state.kind === "waiting" ? "text-amber-400" : "text-zinc-300"}`}
            >
              {state.kind === "running" ? (
                <Spinner className="h-3 w-3 text-cyan-400" />
              ) : (
                <span className="mx-0.5 inline-flex">
                  <StateDot state={state} />
                </span>
              )}
              {stateLabel}
            </p>
          ) : null}
          {pinned ? (
            <p className="flex items-center gap-1.5 text-zinc-400">
              <Pin className="h-3 w-3" strokeWidth={2} aria-hidden="true" />
              Pinned
            </p>
          ) : null}
          {details.map((detail) => (
            <p key={detail} className="break-words text-zinc-400">
              {detail}
            </p>
          ))}
        </div>
      ) : null}
      {extensions.length ? (
        <div className="mt-2 space-y-1 border-t border-[var(--app-border-subtle)] pt-2 text-[11px]">
          {extensions.map((extension) => (
            <div key={extension.id} className="flex items-start gap-1.5">
              <extension.icon
                className={`mt-[2px] h-3 w-3 shrink-0 ${extension.active ? "text-cyan-400" : "text-zinc-500"}`}
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span className="min-w-0">
                <span className="text-zinc-300">{extension.label}</span>
                <span className="text-zinc-500">
                  {" "}
                  · {extension.active ? "On" : "Off"}
                </span>
                {extension.detail ? (
                  <span className="block break-words text-zinc-500">
                    {extension.detail}
                  </span>
                ) : null}
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </div>,
    document.body,
  );
}
