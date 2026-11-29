import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  AlertTriangle,
  CheckCircle2,
  CircleHelp,
  Loader2,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import type { KimiActionResult, KimiStatus } from "./types";

/** `ctx.server.call` of the built-in that renders the page. */
export type ServerCall = <T = unknown>(
  method: string,
  params?: unknown,
) => Promise<T>;

/** Permissions change in System Settings, so the page re-reads while shown. */
const POLL_MS = 4_000;

export const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export function useKimiStatus<T>(call: ServerCall, active: boolean) {
  const [status, setStatus] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const refresh = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      setStatus(await call<T>("status"));
      setError(null);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      inFlight.current = false;
    }
  }, [call]);
  useEffect(() => {
    if (!active) return;
    void refresh();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [active, refresh]);
  return { status, error, refresh };
}

export interface KimiNotice {
  tone: "ok" | "error";
  text: string;
}

/** Runs one action at a time and keeps its outcome for the page to show. */
export function useKimiActions(call: ServerCall, refresh: () => unknown) {
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<KimiNotice | null>(null);
  const run = useCallback(
    async (key: string, method: string, params?: unknown) => {
      setBusy(key);
      setNotice(null);
      try {
        const result = await call<KimiActionResult>(method, params);
        setNotice({ tone: "ok", text: result?.message || "Done." });
        return true;
      } catch (reason) {
        setNotice({ tone: "error", text: errorMessage(reason) });
        return false;
      } finally {
        setBusy(null);
        void refresh();
      }
    },
    [call, refresh],
  );
  return { busy, notice, run, setNotice };
}

export type KimiActions = ReturnType<typeof useKimiActions>;

/* ------------------------------------------------------------------ */
/* Pieces                                                             */
/* ------------------------------------------------------------------ */

export type PillTone = "ok" | "warn" | "error" | "muted";

const PILL_CLASS: Record<PillTone, string> = {
  ok: "border-emerald-500/35 bg-emerald-500/10 text-emerald-300",
  warn: "border-amber-500/35 bg-amber-500/10 text-amber-300",
  error: "border-rose-500/35 bg-rose-500/10 text-rose-300",
  muted: "border-zinc-700 bg-zinc-900 text-zinc-400",
};

const PILL_ICON: Record<PillTone, LucideIcon> = {
  ok: CheckCircle2,
  warn: AlertTriangle,
  error: XCircle,
  muted: CircleHelp,
};

export function Pill({
  tone,
  children,
}: {
  tone: PillTone;
  children: ReactNode;
}) {
  const Icon = PILL_ICON[tone];
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-medium ${PILL_CLASS[tone]}`}
    >
      <Icon className="h-3 w-3" aria-hidden />
      {children}
    </span>
  );
}

/** A pill for a yes/no/unknown state. */
export function StatePill({
  value,
  yes,
  no,
  unknown = "Unknown",
  noTone = "error",
}: {
  value: boolean | null;
  yes: string;
  no: string;
  unknown?: string;
  noTone?: PillTone;
}) {
  if (value === null) return <Pill tone="muted">{unknown}</Pill>;
  return value ? <Pill tone="ok">{yes}</Pill> : <Pill tone={noTone}>{no}</Pill>;
}

const BUTTON_BASE =
  "inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded border px-3 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 sm:h-8 sm:px-2.5";
const BUTTON_VARIANT = {
  primary:
    "border-cyan-600/60 bg-cyan-500/10 text-cyan-200 hover:bg-cyan-500/15",
  secondary:
    "border-zinc-700 bg-zinc-900 text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100",
  danger:
    "border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300",
};

export function ActionButton({
  children,
  onClick,
  busy = false,
  disabled = false,
  variant = "secondary",
  icon: Icon,
  title,
}: {
  children: ReactNode;
  onClick: () => void;
  busy?: boolean;
  disabled?: boolean;
  variant?: keyof typeof BUTTON_VARIANT;
  icon?: LucideIcon;
  title?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || busy}
      title={title}
      className={`${BUTTON_BASE} ${BUTTON_VARIANT[variant]}`}
    >
      {busy ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
      ) : Icon ? (
        <Icon className="h-3.5 w-3.5" aria-hidden />
      ) : null}
      {children}
    </button>
  );
}

export function Section({
  title,
  description,
  children,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="min-w-0 border-t border-zinc-800 pt-4">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-400">
        {title}
      </h3>
      {description ? (
        <p className="mt-1 text-xs leading-5 text-zinc-500">{description}</p>
      ) : null}
      <div className="mt-2 divide-y divide-zinc-800/70">{children}</div>
    </section>
  );
}

/** One setting: what it is and its state on the left, actions on the right. */
export function Row({
  icon: Icon,
  title,
  description,
  status,
  children,
}: {
  icon?: LucideIcon;
  title: string;
  description?: ReactNode;
  status?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      <div className="flex min-w-0 gap-2.5">
        {Icon ? (
          <Icon className="mt-0.5 h-4 w-4 shrink-0 text-zinc-500" aria-hidden />
        ) : null}
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-zinc-100">{title}</span>
            {status}
          </div>
          {description ? (
            <div className="mt-0.5 text-xs leading-5 text-zinc-500 [overflow-wrap:anywhere]">
              {description}
            </div>
          ) : null}
        </div>
      </div>
      {children ? (
        <div className="flex flex-wrap gap-2 sm:shrink-0 sm:justify-end">
          {children}
        </div>
      ) : null}
    </div>
  );
}

export function NoticeLine({ notice }: { notice: KimiNotice | null }) {
  return (
    <div aria-live="polite" className="min-h-0">
      {notice ? (
        <p
          className={`rounded border px-3 py-2 text-xs leading-5 [overflow-wrap:anywhere] ${
            notice.tone === "ok"
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
              : "border-rose-500/30 bg-rose-500/10 text-rose-300"
          }`}
          role={notice.tone === "error" ? "alert" : undefined}
        >
          {notice.text}
        </p>
      ) : null}
    </div>
  );
}

/** Read-only text such as a command or a log (the subtle surface in both themes). */
export function CodeBlock({ children }: { children: ReactNode }) {
  return (
    <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded border border-zinc-800 bg-zinc-900/45 px-3 py-2 font-mono text-[11px] leading-5 text-zinc-300 [overflow-wrap:anywhere]">
      {children}
    </pre>
  );
}

export function LoadingState({
  error,
  label = "Checking Kimi Computer Use",
}: {
  error: string | null;
  label?: string;
}) {
  return error ? (
    <NoticeLine notice={{ tone: "error", text: error }} />
  ) : (
    <div className="flex min-h-32 items-center justify-center text-xs text-zinc-500">
      <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />
      {label}
    </div>
  );
}

/** Where windows open: the machine running Codex Deck, maybe not this browser's. */
export function HostNote({ status }: { status: { host: string } }) {
  return (
    <p className="text-xs leading-5 text-zinc-500">
      Buttons act on{" "}
      <span className="font-medium text-zinc-300">{status.host}</span>, the Mac
      that runs Codex Deck; windows and System Settings open there.
    </p>
  );
}

/* ------------------------------------------------------------------ */
/* Codex connection (shared by both pages)                            */
/* ------------------------------------------------------------------ */

export function CodexConnectionSection({
  status,
  actions,
  sharedWith,
}: {
  status: KimiStatus;
  actions: KimiActions;
  /** The other built-in that uses the same MCP server. */
  sharedWith: string;
}) {
  const { codex } = status;
  const pill = codex.connected ? (
    <Pill tone="ok">Connected</Pill>
  ) : codex.disabled ? (
    <Pill tone="warn">Disabled</Pill>
  ) : (
    <Pill tone="muted">Not connected</Pill>
  );
  return (
    <Section
      title="Codex"
      description={`Codex reaches KimiCU through one MCP server, shared with ${sharedWith}. It is written to this Codex home's config, so the Codex CLI and other apps using this home get it too.`}
    >
      <Row
        title="KimiCU MCP server"
        status={pill}
        description={
          codex.error ? (
            <span className="text-rose-300">{codex.error}</span>
          ) : codex.serverName ? (
            <>
              <code className="font-mono">
                [mcp_servers.{codex.serverName}]
              </code>{" "}
              in <code className="font-mono">{codex.configPath}</code>. New
              sessions get the tools; running ones keep their current tools.
            </>
          ) : (
            <>
              Adds <code className="font-mono">[mcp_servers.kimi-cu]</code> to{" "}
              <code className="font-mono">{codex.configPath}</code>.
            </>
          )
        }
      >
        {codex.connected ? (
          <ActionButton
            variant="danger"
            busy={actions.busy === "disconnect"}
            disabled={!codex.available || actions.busy !== null}
            onClick={() => void actions.run("disconnect", "disconnectCodex")}
          >
            Disconnect
          </ActionButton>
        ) : (
          <ActionButton
            variant="primary"
            busy={actions.busy === "connect"}
            disabled={
              !codex.available || !status.app.installed || actions.busy !== null
            }
            title={status.app.installed ? undefined : "Install KimiCU first"}
            onClick={() => void actions.run("connect", "connectCodex")}
          >
            Connect to Codex
          </ActionButton>
        )}
      </Row>
    </Section>
  );
}
