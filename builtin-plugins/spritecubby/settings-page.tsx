import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Loader2, Play, RotateCw, Square } from "lucide-react";
import type { ViewProps } from "../../plugin-sdk";
import { SourceFields } from "./source-fields";
import type { SpriteCubbyStore } from "./store";
import { UpdatesSection } from "./updates-section";
import {
  describeSource,
  type OfficeAction,
  type SpriteCubbySettings,
} from "./types";
import {
  Button,
  Field,
  LogBlock,
  PHASE_LABEL,
  PhaseDot,
  errorText,
  fieldClass,
  useStore,
} from "./ui-parts";

function Section({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="min-w-0 border-t border-zinc-800 pt-4">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-400">
        {title}
      </h3>
      {description ? (
        <p className="mt-1 text-xs leading-5 text-zinc-500">{description}</p>
      ) : null}
      <div className="mt-3 space-y-3">{children}</div>
    </section>
  );
}

function Toggle({
  checked,
  onChange,
  label,
  hint,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
  hint: string;
}) {
  return (
    <label className="flex min-w-0 cursor-pointer items-start gap-3">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="mt-0.5 size-4 shrink-0 accent-cyan-500"
      />
      <span className="min-w-0">
        <span className="block text-sm text-zinc-100">{label}</span>
        <span className="mt-0.5 block text-xs leading-5 text-zinc-500 [overflow-wrap:anywhere]">
          {hint}
        </span>
      </span>
    </label>
  );
}

/** Settings → SpriteCubby: where the code is, how the office runs, and its controls. */
export function createSettingsPage(store: SpriteCubbyStore) {
  return function SpriteCubbySettingsPage({ setDirty }: ViewProps) {
    const snapshot = useStore(store);
    const saved = snapshot.state?.settings ?? null;
    const status = snapshot.state?.status ?? null;
    const [draft, setDraft] = useState<SpriteCubbySettings | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const [notice, setNotice] = useState<{
      tone: "ok" | "error";
      text: string;
    } | null>(null);

    useEffect(() => {
      if (saved && !draft) setDraft(saved);
    }, [saved, draft]);
    const dirty = useMemo(
      () =>
        Boolean(
          draft && saved && JSON.stringify(draft) !== JSON.stringify(saved),
        ),
      [draft, saved],
    );
    useEffect(() => setDirty?.(dirty), [dirty, setDirty]);

    if (!draft || !status) {
      return (
        <p className="py-8 text-center text-xs text-zinc-500">
          {snapshot.error ?? "Loading…"}
        </p>
      );
    }
    const update = (patch: Partial<SpriteCubbySettings>) =>
      setDraft({ ...draft, ...patch });
    const run = async (
      key: string,
      work: () => Promise<unknown>,
      done: string,
    ) => {
      setBusy(key);
      setNotice(null);
      try {
        await work();
        setNotice({ tone: "ok", text: done });
      } catch (error) {
        setNotice({ tone: "error", text: errorText(error) });
      } finally {
        setBusy(null);
      }
    };
    const save = (event: FormEvent) => {
      event.preventDefault();
      void run(
        "save",
        async () => setDraft(await store.saveSettings(draft)),
        "Saved. A running office restarts with the new settings.",
      );
    };
    const action = (name: OfficeAction, label: string) => () =>
      void run(name, () => store.control(name), label);
    const running = status.phase === "running";
    const working = ["preparing", "building", "starting"].includes(
      status.phase,
    );
    const defaultDataDir = snapshot.state
      ? `${snapshot.state.pluginDataDir}/office`
      : "";

    return (
      <form onSubmit={save} className="min-w-0 space-y-5 text-zinc-300">
        <div className="flex min-w-0 flex-col gap-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-sm text-zinc-100">
              <PhaseDot phase={status.phase} />
              {PHASE_LABEL[status.phase]}
              {running && status.port ? (
                <span className="text-xs text-zinc-500">
                  · port {status.port}
                </span>
              ) : null}
              {status.commit ? (
                <span className="font-mono text-[11px] text-zinc-500">
                  · {status.commit}
                </span>
              ) : null}
              {status.update?.state === "running" && running ? (
                <span className="flex items-center gap-1 text-xs text-cyan-300">
                  <Loader2 className="size-3 animate-spin" aria-hidden />
                  updating
                </span>
              ) : null}
            </div>
            <p className="mt-0.5 text-xs leading-5 text-zinc-500 [overflow-wrap:anywhere]">
              {status.message}{" "}
              {saved?.source ? `Code: ${describeSource(saved.source)}.` : ""}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {running || working ? (
              <Button
                icon={Square}
                variant="danger"
                busy={busy === "stop"}
                onClick={action("stop", "Stopping the office.")}
              >
                Stop
              </Button>
            ) : (
              <Button
                icon={Play}
                variant="primary"
                disabled={!saved?.source}
                busy={busy === "start"}
                onClick={action("start", "Starting the office.")}
              >
                Start
              </Button>
            )}
            <Button
              icon={RotateCw}
              disabled={!saved?.source}
              busy={busy === "restart"}
              onClick={action("restart", "Restarting the office.")}
            >
              Restart
            </Button>
          </div>
        </div>

        <Section
          title="Updates"
          description={
            !saved?.source
              ? undefined
              : saved.source.kind === "git"
                ? `Update fetches ${saved.source.ref ? `“${saved.source.ref}”` : "the default branch"} and builds it in Codex Deck's own clone while the office keeps running, then restarts the office on the new build. A failed build leaves the office running.`
                : "Build builds the code now in the folder (npm install, npm run build) while the office keeps running, then restarts the office on it. Codex Deck never pulls new commits into your folder: update the checkout yourself, then build."
          }
        >
          <UpdatesSection
            store={store}
            source={saved?.source ?? null}
            sourceDirty={
              JSON.stringify(draft.source) !== JSON.stringify(saved?.source)
            }
            status={status}
            updateCheck={snapshot.state?.updateCheck ?? null}
          />
        </Section>

        <Section
          title="SpriteCubby code"
          description="Codex Deck runs SpriteCubby from here as its own process and adds one plugin to the office; it never changes SpriteCubby's code."
        >
          <SourceFields
            value={draft.source}
            onChange={(source) => update({ source })}
          />{" "}
        </Section>

        <Section
          title="Office"
          description="Where the office keeps its towns and agents, and how browsers reach it."
        >
          <Field
            label="Data folder"
            hint={`Empty: ${defaultDataDir}. One office per folder; an office already running there is reused when Codex Deck started it.`}
          >
            <input
              className={fieldClass}
              value={draft.dataDir}
              onChange={(event) => update({ dataDir: event.target.value })}
              placeholder={defaultDataDir}
              spellCheck={false}
              autoCapitalize="off"
            />
          </Field>
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <Field
              label="Port"
              hint="Empty or 0: 41790, or the next free port."
            >
              <input
                className={fieldClass}
                inputMode="numeric"
                value={draft.port ? String(draft.port) : ""}
                onChange={(event) =>
                  update({
                    port: Number(event.target.value.replace(/\D/g, "")) || 0,
                  })
                }
                placeholder="Automatic"
              />
            </Field>
            <Field
              label="Direct office access"
              hint="The embedded office is available through Codex Deck. This controls access to the separate office port, which requires its access token."
            >
              <select
                className={fieldClass}
                value={draft.network}
                onChange={(event) =>
                  update({
                    network: event.target.value === "local" ? "local" : "deck",
                  })
                }
              >
                <option value="deck">Devices on the network</option>
                <option value="local">This machine only</option>
              </select>
            </Field>
          </div>
          <Toggle
            checked={draft.autoStart}
            onChange={(autoStart) => update({ autoStart })}
            label="Start the office with Codex Deck"
            hint="The office keeps running while Codex Deck restarts; Stop ends it."
          />
        </Section>

        <Section title="Codex agents">
          <Toggle
            checked={draft.bridgeCodex}
            onChange={(bridgeCodex) => update({ bridgeCodex })}
            label="Share Codex sessions with the Codex pane"
            hint="The office's Codex agents run their turns through this Codex Deck, so the office and the Codex pane drive one Codex app-server: either side can send, steer or stop, and approvals appear in the Codex pane. Off: the office runs codex exec itself, and Codex refuses it for a session the Codex pane has open."
          />
          {status.bridge.connected ? (
            <p className="text-xs text-emerald-300">
              The office is connected
              {status.bridge.routedSessions
                ? ` · ${status.bridge.routedSessions} turn(s) running through Codex Deck`
                : ""}
              .
            </p>
          ) : null}
        </Section>

        <div className="flex flex-wrap items-center gap-3 border-t border-zinc-800 pt-4">
          <Button
            type="submit"
            variant="primary"
            disabled={!dirty}
            busy={busy === "save"}
          >
            Save
          </Button>
          {dirty ? (
            <Button variant="quiet" onClick={() => setDraft(saved)}>
              Discard changes
            </Button>
          ) : null}
          <div
            aria-live="polite"
            className={`min-w-0 text-xs [overflow-wrap:anywhere] ${notice?.tone === "error" ? "text-rose-300" : "text-zinc-500"}`}
          >
            {notice?.text}
          </div>
        </div>

        {status.log.length > 0 ? (
          <details className="min-w-0 border-t border-zinc-800 pt-4">
            <summary className="cursor-pointer text-xs font-semibold uppercase tracking-wide text-zinc-400">
              Office log
            </summary>
            <LogBlock lines={status.log} className="mt-2" />
          </details>
        ) : null}
      </form>
    );
  };
}
