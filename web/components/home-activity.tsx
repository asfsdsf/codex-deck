import { useRef, useState } from "react";
import {
  ChevronRight,
  LoaderCircle,
  Play,
  RotateCw,
  Square,
  X,
} from "lucide-react";
import type { CodexHomeDescriptor, StopIdleResult } from "@codex-deck/api";
import { RESTART_CODEX_PATH, STOP_IDLE_PATH } from "../../api/home-activity";
import { callAgents, startAgentHome } from "../../builtin-plugins/agents/store";
import {
  FloatingPanel,
  anchorBelow,
  type PopoverAnchor,
} from "../../builtin-plugins/sessions/popover";
import { isNonCodexOriginId, pinCodexHomeToApiUrl } from "../codex-home-scope";
import type {
  ActivityFilter,
  ActivityLook,
  HomeActivityView,
} from "../home-activity";
import { requestJson } from "../transport";

export function ActivityMark({ look }: { look: ActivityLook }) {
  return (
    <span
      data-activity={look}
      aria-hidden="true"
      className="inline-flex h-4 w-4 shrink-0 items-center justify-center"
    >
      {look === "running" || look === "starting" ? (
        <LoaderCircle
          className={
            "h-3.5 w-3.5 motion-safe:animate-spin " +
            (look === "starting" ? "text-amber-500" : "text-cyan-400")
          }
        />
      ) : look === "waiting" ? (
        <span className="relative flex h-2.5 w-2.5">
          <span className="absolute h-full w-full rounded-full bg-amber-400/60 motion-safe:animate-ping" />
          <span className="relative h-2.5 w-2.5 rounded-full bg-amber-400" />
        </span>
      ) : (
        <span
          className={
            "h-2.5 w-2.5 rounded-full " +
            (look === "idle"
              ? "bg-emerald-500"
              : look === "error"
                ? "bg-red-500"
                : look === "unknown"
                  ? "border border-zinc-500"
                  : "bg-zinc-500")
          }
        />
      )}
    </span>
  );
}

type Action = "start" | "stop" | "restart";

function codexAction<T>(home: CodexHomeDescriptor, path: string) {
  if (home.kind || isNonCodexOriginId(home.id))
    throw new Error("Select a Codex home to perform this action.");
  return requestJson<T>(pinCodexHomeToApiUrl(path, home.id), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
}

async function runAction(home: CodexHomeDescriptor, action: Action) {
  if (action === "start") {
    if (!home.agentId) throw new Error("Agent unavailable.");
    await startAgentHome(home.agentId);
    return "Agent started.";
  }
  if (action === "restart") {
    await codexAction(home, RESTART_CODEX_PATH);
    return "Codex is ready.";
  }
  const { stopped, skipped, failed } =
    home.kind === "agent" && home.agentId
      ? await callAgents<StopIdleResult>("stopIdleSessions", {
          agentId: home.agentId,
        })
      : await codexAction<StopIdleResult>(home, STOP_IDLE_PATH);
  return [
    stopped + " stopped",
    skipped && skipped + " skipped",
    failed && failed + " failed",
  ]
    .filter(Boolean)
    .join(" · ");
}

const actionClass =
  "flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-[13px] text-zinc-300 pointer-coarse:min-h-11 enabled:hover:bg-[var(--app-border-subtle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-500/60 disabled:opacity-50";

export function HomeActivityButton({
  home,
  view,
  refresh,
  onShow,
}: {
  home: CodexHomeDescriptor;
  view: HomeActivityView;
  refresh: () => void;
  onShow?: (show: ActivityFilter) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<PopoverAnchor | null>(null);
  const [confirm, setConfirm] = useState<"stop" | "restart" | null>(null);
  const [busy, setBusy] = useState<Action | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { summary, look, description, detail } = view;
  const { open, idle, running, waiting, state, shared } = summary;
  const chat = home.kind === "llm";
  const agent = home.kind === "agent";
  const known = look !== "unknown" && home.available;
  const canStart = agent && state === "down" && !!home.agentId;
  const canRestart =
    known && !running.length && !waiting.length && state !== "starting";
  const restartLabel = shared
    ? "Reconnect to Codex server"
    : "Restart Codex server";
  const title = "Home activity for " + home.label + " · " + description;
  const close = () => {
    setAnchor(null);
    setConfirm(null);
  };
  const act = async (action: Action) => {
    // The confirmation buttons disappear and the action button may be
    // disabled. Keep keyboard focus inside the dialog so Escape still works.
    closeButton.current?.focus({ preventScroll: true });
    setConfirm(null);
    setNotice(null);
    setError(null);
    setBusy(action);
    try {
      setNotice(await runAction(home, action));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
      refresh();
    }
  };
  return (
    <>
      <button
        type="button"
        ref={trigger}
        data-run-state={state}
        aria-label={title}
        title={title}
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        aria-busy={!!busy || look === "starting"}
        className="flex h-8 w-6 shrink-0 items-center justify-center rounded-lg transition-colors hover:bg-zinc-800/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/50 pointer-coarse:h-10 pointer-coarse:w-9"
        onClick={(event) => {
          if (anchor) {
            close();
            return;
          }
          refresh();
          setNotice(null);
          setError(null);
          setAnchor(anchorBelow(event.currentTarget));
        }}
      >
        <ActivityMark look={busy && busy !== "stop" ? "starting" : look} />
      </button>
      {anchor && (
        <FloatingPanel
          anchor={anchor}
          role="dialog"
          label={"Home activity for " + home.label}
          triggerRef={trigger}
          onClose={close}
          className="w-64 max-h-[calc(100dvh-6.5rem)] overflow-y-auto overscroll-contain"
        >
          <div className="flex items-center gap-2 py-1 pr-1 pl-2.5">
            <span
              className="truncate text-[13px] font-semibold text-zinc-100"
              title={home.label}
            >
              {home.label}
            </span>
            <span className="shrink-0 text-[11px] text-zinc-500">
              {chat ? "Chat provider" : agent ? "Agent" : "Codex"}
            </span>
            <button
              ref={closeButton}
              type="button"
              aria-label="Close home activity"
              className="ml-auto flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-zinc-400 hover:bg-[var(--app-border-subtle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500/60"
              onClick={() => {
                close();
                trigger.current?.focus();
              }}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          {detail && (
            <p className="mx-2.5 mb-2 text-xs break-words text-zinc-400">
              {detail}
            </p>
          )}
          {known && (
            <>
              {!chat && (
                <div className="flex items-center gap-2.5 px-2.5 py-2 text-[13px]">
                  <ActivityMark look={open ? "idle" : "free"} />
                  Open sessions
                  <span className="ml-auto mr-6 tabular-nums">{open}</span>
                </div>
              )}
              {(["running", "waiting"] as const).map((filter) => {
                if (chat && filter === "waiting") return null;
                const count = summary[filter].length;
                const label =
                  filter === "waiting" ? "Waiting for you" : "Running";
                const actionable = !!onShow && count > 0;
                return (
                  <button
                    type="button"
                    key={filter}
                    disabled={!actionable}
                    className={actionClass}
                    aria-label={
                      actionable
                        ? "Show " +
                          filter +
                          (chat ? " conversations" : " sessions") +
                          " (" +
                          count +
                          ")"
                        : label + " (" + count + ")"
                    }
                    onClick={() => {
                      close();
                      trigger.current?.focus();
                      onShow?.(filter);
                    }}
                  >
                    <ActivityMark look={count ? filter : "free"} />
                    {label}
                    <span className="ml-auto tabular-nums">{count}</span>
                    <ChevronRight
                      aria-hidden="true"
                      className={
                        "h-3.5 w-3.5 text-zinc-500 " +
                        (actionable ? "" : "invisible")
                      }
                    />
                  </button>
                );
              })}
            </>
          )}
          {known && !chat && (!agent || canStart || open > 0 || confirm) && (
            <>
              <div className="mx-1 my-1 h-px bg-[var(--app-border-subtle)]" />
              {confirm ? (
                <div className="px-2.5 py-2">
                  <p className="text-xs leading-relaxed text-zinc-300">
                    {confirm === "stop"
                      ? "Close idle sessions in this home for all connected pages? Running and waiting sessions stay open."
                      : shared
                        ? "Reconnect Codex Deck to the shared server? This releases this home's open sessions without stopping the shared server."
                        : "Restart this home's Codex server? This closes idle sessions for everyone using this home. Session history is kept."}
                  </p>
                  <div className="mt-2 flex justify-end gap-1 text-xs">
                    <button
                      type="button"
                      autoFocus
                      className="rounded-md px-3 py-2 hover:bg-[var(--app-border-subtle)]"
                      onClick={() => {
                        closeButton.current?.focus({ preventScroll: true });
                        setConfirm(null);
                      }}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="rounded-md bg-cyan-600 px-3 py-2 font-medium text-white hover:bg-cyan-500 disabled:opacity-50"
                      disabled={confirm === "stop" ? !idle : !canRestart}
                      onClick={() => void act(confirm)}
                    >
                      {confirm === "stop"
                        ? "Stop idle sessions"
                        : shared
                          ? "Reconnect"
                          : "Restart"}
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  {canStart && (
                    <button
                      type="button"
                      className={actionClass}
                      disabled={!!busy}
                      onClick={() => void act("start")}
                    >
                      <Play className="h-4 w-4" />
                      Start agent
                    </button>
                  )}
                  {(!agent || open > 0) && (
                    <button
                      type="button"
                      className={actionClass}
                      disabled={!idle || !!busy}
                      aria-label={"Stop idle sessions (" + idle + ")"}
                      onClick={() => setConfirm("stop")}
                    >
                      <Square className="h-4 w-4" />
                      Stop idle sessions
                      <span className="ml-auto mr-6 tabular-nums">{idle}</span>
                    </button>
                  )}
                  {!agent && (
                    <button
                      type="button"
                      className={actionClass}
                      disabled={!canRestart || !!busy}
                      title={
                        canRestart
                          ? restartLabel
                          : "Wait until all turns finish"
                      }
                      onClick={() => setConfirm("restart")}
                    >
                      <RotateCw className="h-4 w-4" />
                      {restartLabel}
                    </button>
                  )}
                </>
              )}
            </>
          )}
          {busy && (
            <p role="status" className="px-2.5 py-2 text-xs text-zinc-400">
              {busy === "stop"
                ? "Stopping idle sessions…"
                : busy === "start"
                  ? "Starting agent…"
                  : "Reconnecting to Codex…"}
            </p>
          )}
          {notice && (
            <p role="status" className="px-2.5 py-2 text-xs text-zinc-400">
              {notice}
            </p>
          )}
          {error && (
            <p
              role="alert"
              className="px-2.5 py-2 text-xs break-words text-red-400"
            >
              {error}
            </p>
          )}
        </FloatingPanel>
      )}
    </>
  );
}
