import { useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import {
  ActionButton,
  Pill,
  Row,
  Section,
  type KimiActions,
} from "../kimi/kimi-ui";
import type { CodexConnection } from "./types";

/** An accessible on/off switch in the settings style. */
export function Toggle({
  checked,
  disabled = false,
  onChange,
  label,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-10 shrink-0 items-center rounded-full border transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
        checked
          ? "border-cyan-600/70 bg-cyan-500"
          : "border-zinc-700 bg-zinc-800"
      }`}
    >
      <span
        className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${
          checked ? "translate-x-[18px]" : "translate-x-[3px]"
        }`}
      />
    </button>
  );
}

/** The `[mcp_servers]` entry that gives Codex an engine's tools. */
export function McpConnectionSection({
  connection,
  actions,
  serverName,
  description,
  canConnect,
  blockedReason,
  warning,
}: {
  connection: CodexConnection;
  actions: KimiActions;
  serverName: string;
  description: string;
  canConnect: boolean;
  blockedReason?: string;
  warning?: string | null;
}) {
  const pill = connection.connected ? (
    <Pill tone="ok">Connected</Pill>
  ) : connection.disabled ? (
    <Pill tone="warn">Disabled</Pill>
  ) : (
    <Pill tone="muted">Not connected</Pill>
  );
  return (
    <Section title="Codex" description={description}>
      <Row
        title="MCP server"
        status={pill}
        description={
          connection.error ? (
            <span className="text-rose-300">{connection.error}</span>
          ) : (
            <>
              <code className="font-mono">
                [mcp_servers.{connection.serverName ?? serverName}]
              </code>{" "}
              in <code className="font-mono">{connection.configPath}</code>
              {connection.connected
                ? ". New sessions get the tools; running ones keep theirs."
                : "."}
            </>
          )
        }
      >
        {connection.connected ? (
          <ActionButton
            variant="danger"
            busy={actions.busy === "disconnect"}
            disabled={!connection.available || actions.busy !== null}
            onClick={() => void actions.run("disconnect", "disconnectCodex")}
          >
            Disconnect
          </ActionButton>
        ) : (
          <ActionButton
            variant="primary"
            busy={actions.busy === "connect"}
            disabled={
              !connection.available || !canConnect || actions.busy !== null
            }
            title={canConnect ? undefined : blockedReason}
            onClick={() => void actions.run("connect", "connectCodex")}
          >
            Connect to Codex
          </ActionButton>
        )}
      </Row>
      {warning ? (
        <p className="py-2 text-xs leading-5 text-amber-300">{warning}</p>
      ) : null}
    </Section>
  );
}

/** A section whose content mounts only while expanded. */
export function Collapsible({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: () => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <section className="min-w-0 border-t border-zinc-800 pt-4">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-3 rounded text-left"
      >
        <span className="min-w-0">
          <span className="block text-xs font-semibold uppercase tracking-wide text-zinc-400">
            {title}
          </span>
          <span className="mt-1 block text-xs leading-5 text-zinc-500">
            {description}
          </span>
        </span>
        <ChevronDown
          className={`h-4 w-4 shrink-0 text-zinc-500 transition-transform ${open ? "rotate-180" : ""}`}
          aria-hidden
        />
      </button>
      {open ? (
        <div className="mt-3 rounded-md border border-zinc-800 bg-zinc-900/30 p-3">
          {children()}
        </div>
      ) : null}
    </section>
  );
}

/** The output of a build or install job. */
export function JobLog({
  running,
  failed,
  exitCode,
  log,
  runningText,
}: {
  running: boolean;
  failed: boolean;
  exitCode: number | null;
  log: string;
  runningText: string;
}) {
  if (!running && !failed) return null;
  return (
    <div className="space-y-2 py-3">
      <p className={`text-xs ${failed ? "text-rose-300" : "text-zinc-400"}`}>
        {failed
          ? `It stopped with exit code ${exitCode ?? "unknown"}.`
          : runningText}
      </p>
      {log ? (
        <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded border border-zinc-800 bg-zinc-900/45 px-3 py-2 font-mono text-[11px] leading-5 text-zinc-300 [overflow-wrap:anywhere]">
          {log.trim()}
        </pre>
      ) : null}
    </div>
  );
}
