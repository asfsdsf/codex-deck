import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Play, Square } from "lucide-react";
import type { SlotProps } from "../../plugin-sdk";
import {
  FloatingPanel,
  MenuItem,
  anchorBelow,
  type PopoverAnchor,
} from "../sessions/popover";
import { Spinner } from "../sessions/session-row";
import { markView, type Look, type MarkView } from "./mark-view";
import type { HeldSessionsStore, ProcessAction } from "./store";

/** Start and Stop of an agent home's session (the agents service). */
export interface AgentSessionControl {
  start(agentId: string, sessionId: string, cwd: string): Promise<void>;
  stop(agentId: string, sessionId: string): Promise<void>;
}

export interface SessionStatusMarkProps extends Omit<
  SlotProps<"session-list.status">,
  "context" | "slot" | "setDirty"
> {
  codex: HeldSessionsStore;
  agents: AgentSessionControl;
  reportError(message: string): void;
}

/** How long an agent row may show "Starting…" after the answer came. */
const AGENT_SETTLE_MS = 4_000;

function MarkIcon({ look }: { look: Look }) {
  switch (look) {
    case "running":
      return <Spinner className="h-3 w-3 text-cyan-400" />;
    case "busy":
      return <Spinner className="h-3 w-3 text-zinc-500" />;
    case "waiting":
      return (
        <span className="relative flex h-2.5 w-2.5" aria-hidden="true">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber-400/60 motion-reduce:animate-none" />
          <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-amber-400" />
        </span>
      );
    case "held":
      return (
        <span
          className="h-2 w-2 rounded-full bg-emerald-400"
          aria-hidden="true"
        />
      );
    default:
      return (
        <span className="h-2 w-2 rounded-full bg-zinc-500" aria-hidden="true" />
      );
  }
}

/** The row state alone, where the home's held sessions are not known. */
function RowStateOnly({
  state,
  stateLabel,
}: Pick<SessionStatusMarkProps, "state" | "stateLabel">) {
  if (state !== "running" && state !== "waiting") return null;
  return (
    <span
      role="img"
      aria-label={stateLabel ?? undefined}
      title={stateLabel ?? undefined}
      className="inline-flex"
    >
      <MarkIcon look={state} />
    </span>
  );
}

function useCodexHeld(store: HeldSessionsStore, sessionId: string) {
  const snapshot = useSyncExternalStore(store.subscribe, store.get);
  if (!snapshot.list?.supported) return null;
  const held =
    snapshot.list.sessions.find((item) => item.sessionId === sessionId) ?? null;
  return { held, pending: snapshot.pending.get(sessionId) ?? null };
}

function message(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * A session row's process mark: grey when Codex Deck does not have the
 * session open, green when it does and no turn runs, the spinner while its
 * turn runs. Pressing it opens a menu to start or stop the session.
 */
export function SessionStatusMark(props: SessionStatusMarkProps) {
  return props.origin.kind === "codex" ? (
    <CodexMark {...props} />
  ) : (
    <AgentMark {...props} />
  );
}

function CodexMark(props: SessionStatusMarkProps) {
  const { codex, sessionId, state, stateLabel, reportError } = props;
  const known = useCodexHeld(codex, sessionId);
  if (!known) return <RowStateOnly state={state} stateLabel={stateLabel} />;
  const view = markView({
    held: known.held !== null,
    heldStatus: known.held?.status ?? null,
    pending: known.pending,
    state,
    stateLabel,
  });
  const act = (action: ProcessAction) => {
    codex
      .run(action, sessionId)
      .catch((error: unknown) =>
        reportError(
          message(
            error,
            action === "start"
              ? "Could not start the session."
              : "Could not stop the session.",
          ),
        ),
      );
  };
  return <MarkButton view={view} sessionId={sessionId} onAct={act} />;
}

function AgentMark(props: SessionStatusMarkProps) {
  const { origin, agents, sessionId, cwd, state, stateLabel, reportError } =
    props;
  const held = props.held === true;
  const [pending, setPending] = useState<{
    action: ProcessAction;
    answered: boolean;
  } | null>(null);

  // The list says so (or the answer came long enough ago): done.
  useEffect(() => {
    if (!pending) return;
    if (held === (pending.action === "start")) {
      setPending(null);
      return;
    }
    if (!pending.answered) return;
    const timer = setTimeout(() => setPending(null), AGENT_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [pending, held]);

  if (origin.kind !== "agent") return null;
  const view = markView({
    held,
    pending: pending?.action ?? null,
    state,
    stateLabel,
  });
  const act = (action: ProcessAction) => {
    setPending({ action, answered: false });
    const asking =
      action === "start"
        ? agents.start(origin.agentId, sessionId, cwd)
        : agents.stop(origin.agentId, sessionId);
    asking.then(
      () =>
        setPending((current) =>
          current?.action === action ? { action, answered: true } : current,
        ),
      (error: unknown) => {
        setPending(null);
        reportError(
          message(
            error,
            action === "start"
              ? "Could not start the session."
              : "Could not stop the session.",
          ),
        );
      },
    );
  };
  return <MarkButton view={view} sessionId={sessionId} onAct={act} />;
}

export function MarkButton({
  view,
  sessionId,
  onAct,
  disabled,
  onOpen,
}: {
  view: MarkView;
  sessionId: string;
  onAct(action: ProcessAction): void;
  disabled?: boolean;
  onOpen?(): void;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<PopoverAnchor | null>(null);
  const busy = view.look === "busy";
  const choose = (action: ProcessAction) => {
    setAnchor(null);
    buttonRef.current?.focus({ preventScroll: true });
    onAct(action);
  };
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        data-session-process={view.look}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        aria-label={`${view.text}. Start or stop session ${sessionId}`}
        title={view.text}
        onClick={(event) => {
          event.stopPropagation();
          onOpen?.();
          // Measured now: React clears currentTarget once the event is done.
          const next = anchorBelow(event.currentTarget);
          setAnchor((current) => (current ? null : next));
        }}
        className={`flex h-full w-full items-center justify-center rounded-md transition-colors hover:bg-[var(--app-border-subtle)] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-400/50 ${anchor ? "bg-[var(--app-border-subtle)]" : ""}`}
      >
        <MarkIcon look={view.look} />
      </button>
      {anchor ? (
        <FloatingPanel
          anchor={anchor}
          role="menu"
          label="Session process"
          triggerRef={buttonRef}
          onClose={() => setAnchor(null)}
          className="w-60"
        >
          <div className="flex items-center gap-2 px-2.5 pt-1.5 pb-1 text-xs text-zinc-500">
            <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center">
              <MarkIcon look={view.look} />
            </span>
            <span className="min-w-0 flex-1 truncate">{view.text}</span>
          </div>
          {view.held ? (
            <MenuItem
              icon={Square}
              label={view.running ? "Stop (ends the running turn)" : "Stop"}
              disabled={busy}
              onSelect={() => choose("stop")}
            />
          ) : (
            <MenuItem
              icon={Play}
              label="Start"
              disabled={busy}
              onSelect={() => choose("start")}
            />
          )}
        </FloatingPanel>
      ) : null}
    </>
  );
}
