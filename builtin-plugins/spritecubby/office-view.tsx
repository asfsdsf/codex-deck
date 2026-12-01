import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  ExternalLink,
  Hammer,
  Loader2,
  Play,
  Plus,
  RotateCw,
  Settings,
  Square,
  TriangleAlert,
} from "lucide-react";
import type { DeckContext, ViewProps } from "../../plugin-sdk";
import { SourceFields } from "./source-fields";
import type { SpriteCubbyStore } from "./store";
import type {
  OfficeEmbedInfo,
  OfficeStatus,
  SpriteCubbySettings,
  SpriteCubbySource,
} from "./types";
import {
  Button,
  LogBlock,
  PHASE_LABEL,
  PhaseDot,
  SpriteIcon,
  errorText,
  useFrame,
  useStore,
} from "./ui-parts";

export const SETTINGS_ID = "spritecubby";
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** A centered card for every state that is not the running office. */
function Card({
  title,
  children,
  tone = "plain",
}: {
  title: string;
  children: React.ReactNode;
  tone?: "plain" | "error";
}) {
  return (
    <div className="flex h-full min-h-0 items-start justify-center overflow-auto px-4 py-8 sm:items-center">
      <div
        className={`w-full max-w-xl min-w-0 rounded-2xl border p-5 sm:p-6 ${tone === "error" ? "border-rose-500/30 bg-rose-500/[0.04]" : "border-zinc-800 bg-zinc-900/60"}`}
      >
        <div className="mb-3 flex items-center gap-2.5">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-violet-500/15 text-violet-300">
            <SpriteIcon size={20} />
          </span>
          <h2 className="min-w-0 text-base font-semibold text-zinc-100">
            {title}
          </h2>
        </div>
        <div className="space-y-3 text-sm leading-6 text-zinc-400">
          {children}
        </div>
      </div>
    </div>
  );
}

/** First run: say where SpriteCubby is, and start. */
function Onboarding({
  store,
  settings,
  openSettings,
}: {
  store: SpriteCubbyStore;
  settings: SpriteCubbySettings;
  openSettings: () => void;
}) {
  const [source, setSource] = useState<SpriteCubbySource | null>(
    settings.source ?? { kind: "path", path: "" },
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await store.saveSettings({ ...settings, source });
      await store.control("start");
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="Bring your SpriteCubby office into Codex Deck">
      <p>
        SpriteCubby is a pixel office where coding agents sit at desks, talk to
        each other and pick up scheduled work. Codex Deck runs it from its code
        and shows it here; its Codex agents share their sessions with the Codex
        pane, so you can jump between an agent and its conversation either way.
      </p>
      <form onSubmit={submit} className="space-y-3 pt-1">
        <SourceFields value={source} onChange={setSource} />
        {error ? (
          <p
            role="alert"
            className="text-xs text-rose-300 [overflow-wrap:anywhere]"
          >
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" icon={Play} busy={busy}>
            Start office
          </Button>
          <Button icon={Settings} onClick={openSettings}>
            More settings
          </Button>
        </div>
      </form>
    </Card>
  );
}

function Progress({
  status,
  store,
}: {
  status: OfficeStatus;
  store: SpriteCubbyStore;
}) {
  return (
    <Card title={`${PHASE_LABEL[status.phase]} SpriteCubby…`}>
      <p className="flex items-center gap-2 text-zinc-300">
        <Loader2
          className="size-4 shrink-0 animate-spin text-cyan-300"
          aria-hidden
        />
        <span className="min-w-0 [overflow-wrap:anywhere]">
          {status.message}
        </span>
      </p>
      {status.phase === "building" ? (
        <p className="text-xs">
          The first build installs SpriteCubby's dependencies and can take a few
          minutes.
        </p>
      ) : null}
      <LogBlock lines={status.log.slice(-14)} />
      <Button
        icon={Square}
        variant="danger"
        onClick={() => void store.control("stop")}
      >
        Cancel
      </Button>
    </Card>
  );
}

function Stopped({
  status,
  store,
  openSettings,
}: {
  status: OfficeStatus;
  store: SpriteCubbyStore;
  openSettings: () => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Card title="The office is stopped">
      <p>{status.message}</p>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          icon={Play}
          busy={busy}
          onClick={() => {
            setBusy(true);
            void store.control("start").finally(() => setBusy(false));
          }}
        >
          Start office
        </Button>
        <Button icon={Settings} onClick={openSettings}>
          Settings
        </Button>
      </div>
    </Card>
  );
}

function Failed({
  status,
  store,
  openSettings,
}: {
  status: OfficeStatus;
  store: SpriteCubbyStore;
  openSettings: () => void;
}) {
  const needsBuild = status.missingFeatures.includes("build");
  const foreign = status.missingFeatures.includes("takeover");
  return (
    <Card
      title={
        needsBuild
          ? "This checkout is not built yet"
          : foreign
            ? "Another office uses this data folder"
            : "The office needs attention"
      }
      tone="error"
    >
      <p className="text-zinc-300 [overflow-wrap:anywhere]">{status.message}</p>
      <LogBlock lines={status.log.slice(-12)} />
      <div className="flex flex-wrap gap-2">
        {needsBuild ? (
          <Button
            variant="primary"
            icon={Hammer}
            onClick={() => void store.control("rebuild")}
          >
            Build and start
          </Button>
        ) : foreign ? (
          <Button
            variant="primary"
            icon={Play}
            onClick={() => void store.control("start")}
            title="Stops the other office, then starts one Codex Deck can show"
          >
            Replace it
          </Button>
        ) : (
          <Button
            variant="primary"
            icon={RotateCw}
            onClick={() => void store.control("restart")}
          >
            Try again
          </Button>
        )}
        <Button icon={Settings} onClick={openSettings}>
          Settings
        </Button>
      </div>
    </Card>
  );
}

/** Why this browser cannot show the frame, when it cannot. */
function frameBlocker(
  context: DeckContext,
  status: OfficeStatus,
  settings: SpriteCubbySettings,
): string | null {
  if (context.connection === "remote")
    return "Codex Deck is open through its remote server, which cannot carry the office. Open Codex Deck directly (on its machine or network) to see SpriteCubby.";
  if (location.protocol === "https:")
    return `Codex Deck is served over HTTPS here, and the office on port ${status.port} speaks plain HTTP, which a secure page cannot frame. Open it in a new tab instead.`;
  if (settings.network === "local" && !LOOPBACK.has(location.hostname))
    return "The office listens on Codex Deck's machine only. To open it from this device, set “Who can open it” to every device in SpriteCubby's settings.";
  return null;
}

function Running({
  store,
  context,
  status,
  settings,
  embed,
  active,
  openSettings,
}: {
  store: SpriteCubbyStore;
  context: DeckContext;
  status: OfficeStatus;
  settings: SpriteCubbySettings;
  embed: OfficeEmbedInfo;
  active: boolean;
  openSettings: () => void;
}) {
  const snapshot = useStore(store);
  const frameState = useFrame(store);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [generation, setGeneration] = useState(0);
  const origin = `${location.protocol}//${location.hostname}:${embed.port}`;
  const src = `${origin}/?token=${encodeURIComponent(embed.token)}`;
  const blocker = frameBlocker(context, status, settings);
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || blocker) return;
    return store.frame.attach(frame, origin, embed.embedKey);
  }, [store, origin, embed.embedKey, generation, blocker]);

  const agents = snapshot.agents;
  const working = agents.filter((agent) => agent.status === "busy").length;
  const waiting = agents.filter((agent) => agent.status === "waiting").length;
  const town =
    snapshot.agents.find((agent) => agent.town === frameState.town)?.townName ??
    frameState.town;
  const missing = status.missingFeatures.filter(
    (feature) => feature !== "build" && feature !== "takeover",
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-zinc-800/60 px-3 py-1.5 text-xs text-zinc-400">
        <span className="flex min-w-0 items-center gap-1.5">
          <PhaseDot phase={status.phase} />
          <span className="text-zinc-200">{town ?? "Office"}</span>
        </span>
        <span>
          {agents.length} agent{agents.length === 1 ? "" : "s"}
        </span>
        {working ? (
          <span className="text-emerald-300">{working} working</span>
        ) : null}
        {waiting ? (
          <span className="text-amber-300">{waiting} waiting for you</span>
        ) : null}
        {status.update?.state === "running" ? (
          <span
            className="flex min-w-0 items-center gap-1 text-cyan-300"
            title={status.update.message}
          >
            <Loader2 className="size-3 shrink-0 animate-spin" aria-hidden />
            <span className="truncate">
              Updating · restarts when the build is ready
            </span>
          </span>
        ) : null}
        {status.bridge.connected && settings.bridgeCodex ? (
          <span
            className="hidden sm:inline"
            title="The office's Codex agents run their turns through this Codex Deck"
          >
            Codex shared with the Codex pane
          </span>
        ) : null}
        <span className="ml-auto flex items-center gap-1">
          <Button
            variant="quiet"
            icon={Plus}
            disabled={frameState.state !== "connected"}
            onClick={() => store.frame.command("agents.create")}
            title="New agent"
          />
          <Button
            variant="quiet"
            icon={RotateCw}
            onClick={() => setGeneration((value) => value + 1)}
            title="Reload the office view"
          />
          <a
            href={src}
            target="_blank"
            rel="noopener noreferrer"
            title="Open the office in a new tab"
            aria-label="Open the office in a new tab"
            className="inline-flex size-9 items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-100 sm:size-8"
          >
            <ExternalLink className="size-3.5" aria-hidden />
          </a>
          <Button
            variant="quiet"
            icon={Settings}
            onClick={openSettings}
            title="SpriteCubby settings"
          />
        </span>
      </div>
      {missing.length ? (
        <p className="flex items-start gap-2 border-b border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            This SpriteCubby is older than Codex Deck expects (missing:{" "}
            {missing.join(", ")}). The office runs, but jumping between agents
            and sessions
            {missing.includes("providers.override")
              ? " and sharing Codex sessions"
              : ""}{" "}
            needs a newer SpriteCubby.
          </span>
        </p>
      ) : null}
      {/* The office is pixel art on a dark stage in both themes, like a terminal. */}
      <div className="relative min-h-0 flex-1 bg-[#14101a]">
        {blocker ? (
          <div className="flex h-full items-center justify-center p-6">
            <div className="max-w-md space-y-3 text-center text-sm leading-6 text-[#b6a6c4]">
              <p>{blocker}</p>
              <a
                href={src}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-[#7cc4e8] hover:underline"
              >
                Open the office in a new tab{" "}
                <ExternalLink className="size-3.5" aria-hidden />
              </a>
            </div>
          </div>
        ) : (
          <iframe
            key={generation}
            ref={frameRef}
            src={src}
            title="SpriteCubby office"
            className="absolute inset-0 size-full border-0"
            allow="clipboard-write"
            // A hidden view stays mounted; the office keeps its connection.
            aria-hidden={!active || undefined}
          />
        )}
        {!blocker && frameState.state !== "connected" ? (
          <div className="pointer-events-none absolute bottom-3 left-3 flex max-w-[calc(100%-1.5rem)] items-center gap-2 rounded-lg border border-[#4d3b5e] bg-[#211a2b]/95 px-3 py-1.5 text-xs text-[#b6a6c4]">
            {frameState.error ? (
              <TriangleAlert
                className="size-3.5 shrink-0 text-amber-300"
                aria-hidden
              />
            ) : (
              <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden />
            )}
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {frameState.error ?? "Connecting to the office…"}
            </span>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** The center view: the office itself, or what stands in its way. */
export function createOfficeView(
  store: SpriteCubbyStore,
  openSettings: () => void,
) {
  return function SpriteCubbyOffice({ context, active }: ViewProps) {
    const snapshot = useStore(store);
    const state = snapshot.state;
    if (!state) {
      return (
        <div className="flex h-full items-center justify-center text-xs text-zinc-500">
          {snapshot.error ?? (
            <Loader2 className="size-4 animate-spin" aria-label="Loading" />
          )}
        </div>
      );
    }
    const { status, settings } = state;
    if (!settings.source || status.phase === "unconfigured")
      return (
        <Onboarding
          store={store}
          settings={settings}
          openSettings={openSettings}
        />
      );
    if (status.phase === "running" && snapshot.embed)
      return (
        <Running
          store={store}
          context={context}
          status={status}
          settings={settings}
          embed={snapshot.embed}
          active={active}
          openSettings={openSettings}
        />
      );
    if (status.phase === "running")
      return (
        <Progress
          status={{
            ...status,
            phase: "starting",
            message: "Connecting to the office…",
          }}
          store={store}
        />
      );
    if (status.phase === "failed")
      return (
        <Failed status={status} store={store} openSettings={openSettings} />
      );
    if (status.phase === "stopped")
      return (
        <Stopped status={status} store={store} openSettings={openSettings} />
      );
    return <Progress status={status} store={store} />;
  };
}
