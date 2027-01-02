import { OperationalNotices } from "../shell-parts";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowUpRight,
  ChevronDown,
  Folder,
  Info,
  Link2Off,
  LoaderCircle,
  MessagesSquare,
  Monitor,
  RotateCw,
  X,
  Bot,
} from "lucide-react";
import type { CodexHomeDescriptor } from "@codex-deck/api";
import type {
  AiComposerOptions,
  BridgeTurn,
  DeckContext,
} from "../../plugin-sdk";
import {
  type MessageComposerHandle,
  type MessageComposerSubmitPayload,
} from "../components/message-composer";
import { parseSessionKey } from "../../builtin-plugins/agents/types";
import { useConversationSearch } from "../app/use-conversation-search";
import { usePageFullscreen } from "../hooks/use-page-fullscreen";
import {
  CompactConversationActions,
  type ConversationActions,
} from "../components/session-header";
import { sessionActions, type SendAction } from "./session-actions";
import { AiComposer } from "./ai-composer";
import {
  ConversationSearch,
  SessionFrame,
  SessionPage,
} from "../components/session-page";
import { useAssistantTranscript } from "./ai-transcript";
import { useAiDraft, type AssistantDraft } from "./use-ai-draft";
import { getSystemContext } from "../api";
import { apiCodexHomeId } from "../codex-home-scope";
import { EmbeddedDeckContext } from "../plugin-host/react";
import { createPluginApi } from "../deck-plugins-api";
import type { PluginClientRegistry } from "../plugin-host/registry";
import { AiIcon } from "./ai-button";
import { assistantActions } from "./actions";
import {
  assistantKey,
  assistantPreset,
  buildAiSourceContext,
  messageOf,
  resolveAssistantDocBaseUrl,
  resolveCurrentAssistantContext,
  type AiLaunch,
} from "./assistant";
import { WindowFrame } from "./window-frame";
import { useAiDestination } from "./use-ai-destination";
import { InputPreview, useInputEdit } from "./use-input-edit";
import { useAiSession } from "./use-ai-session";

interface WindowProps {
  header: ConversationActions;
  registry: PluginClientRegistry;
  homes: CodexHomeDescriptor[];
  connectionKey: string;
  refreshHomes(): Promise<void>;
}

export function AiWindowHost(props: WindowProps) {
  const { assistant } = props.registry;
  const launch = useSyncExternalStore(
    assistant.subscribe,
    assistant.getSnapshot,
  );
  if (!launch) return null;
  return createPortal(
    <AiWindow
      key={JSON.stringify([
        props.connectionKey,
        launch.pluginId,
        assistantKey(launch),
      ])}
      {...props}
      launch={launch}
    />,
    document.body,
  );
}

function AiWindow({
  header,
  registry,
  homes,
  launch,
  refreshHomes,
}: WindowProps & { launch: AiLaunch }) {
  const destination = useAiDestination(registry, launch, homes, refreshHomes);
  const { homeId, error, restoring } = destination;
  // Start alongside destination restoration. The window is keyed by the
  // connection, so changing the destination cannot change Deck's address.
  const [docOrigin, setDocOrigin] = useState<string | null>();
  useEffect(() => {
    if (docOrigin !== undefined) return;
    let cancelled = false;
    void getSystemContext()
      .then(({ localOrigin }) => {
        if (!cancelled) setDocOrigin(localOrigin ?? null);
      })
      .catch(() => {
        if (!cancelled) setDocOrigin(null);
      });
    return () => {
      cancelled = true;
    };
  }, [docOrigin]);
  const liveDeckContext = useSyncExternalStore(
    registry.context.subscribe,
    registry.context.getSnapshot,
  );
  const currentContext = useMemo(
    () => resolveCurrentAssistantContext(launch, liveDeckContext),
    [launch, liveDeckContext],
  );
  const currentLaunch = useMemo(
    () =>
      currentContext === launch.context
        ? launch
        : { ...launch, context: currentContext },
    [launch, currentContext],
  );
  const [includeText, setIncludeText] = useState(true);
  const [drafts] = useState(() => new Map<string, AssistantDraft>());
  const close = () => registry.assistant.set(null);

  return (
    <WindowFrame
      launch={launch}
      close={close}
      sizes={registry.assistant.windowSizes}
    >
      {restoring && (
        <header className="deck-ai-heading">
          <AiIcon />
          <h2>{launch.title}</h2>
          <button type="button" aria-label="Close assistant" onClick={close}>
            <X size={17} />
          </button>
        </header>
      )}
      {error && (
        <div role="alert" className="deck-ai-error">
          <span>{error}</span>
          <button type="button" onClick={destination.retry}>
            Retry
          </button>
        </div>
      )}
      {restoring ? (
        !error && (
          <p role="status" className="deck-ai-pending">
            <LoaderCircle size={16} className="animate-spin" /> Restoring
            destination…
          </p>
        )
      ) : (
        <AiChat
          header={header}
          key={homeId}
          registry={registry}
          launch={currentLaunch}
          docOrigin={docOrigin}
          retryDocOrigin={() => setDocOrigin(undefined)}
          liveDeckContext={liveDeckContext}
          homes={homes}
          homeId={homeId}
          drafts={drafts}
          includeText={includeText}
          onIncludeText={setIncludeText}
          onChoose={destination.choose}
          onRememberDestination={destination.remember}
          onClose={close}
        />
      )}
    </WindowFrame>
  );
}

const groups = [
  { kind: undefined, label: "Codex homes", name: "Codex", icon: Monitor },
  { kind: "agent", label: "Agent homes", name: "Agent", icon: Bot },
  { kind: "llm", label: "Chat providers", name: "Chat", icon: MessagesSquare },
] as const;

function AiChat({
  liveDeckContext,
  header,
  registry,
  launch,
  docOrigin,
  retryDocOrigin,
  homes,
  homeId,
  drafts,
  includeText,
  onIncludeText,
  onChoose,
  onRememberDestination,
  onClose,
}: {
  header: ConversationActions;
  registry: PluginClientRegistry;
  launch: AiLaunch;
  docOrigin: string | null | undefined;
  retryDocOrigin(): void;
  liveDeckContext: DeckContext;
  homes: CodexHomeDescriptor[];
  homeId: string;
  drafts: Map<string, AssistantDraft>;
  includeText: boolean;
  onIncludeText(value: boolean): void;
  onChoose(id: string): void;
  onRememberDestination(id: string): void;
  onClose(): void;
}) {
  const home = homes.find((item) => item.id === homeId);
  const sourceHome = homes.find((item) => item.id === launch.context.origin);
  const sourceContext = useMemo(
    () => buildAiSourceContext(launch.context, sourceHome?.label),
    [launch.context, sourceHome?.label],
  );
  const {
    view,
    busy,
    outgoing,
    error,
    loadError,
    setError,
    send,
    unbind,
    mutate,
    refresh,
  } = useAiSession(registry, launch, home?.available ? homeId : "");
  const search = useConversationSearch(view?.session ?? null);
  const fullscreen = usePageFullscreen();
  const displayId =
    view?.kind === "agent"
      ? parseSessionKey(view.session)?.sessionId
      : view?.kind === "chat"
        ? view.session.split("/").at(-1)
        : view?.session;
  const [draftBuffer] = useState<AssistantDraft>(
    () => drafts.get(homeId) ?? { current: "", agentDraft: {} },
  );
  const [viewMode, setViewMode] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const [detach, setDetach] = useState(false);
  const [recent, setRecent] = useState("");
  const [loadingRecent, setLoadingRecent] = useState(false);
  const [recentError, setRecentError] = useState("");
  const input = useRef<MessageComposerHandle>(null);
  const actions = useMemo(() => assistantActions(launch), [launch]);
  const docBaseUrl = resolveAssistantDocBaseUrl(launch, docOrigin);
  const edit = useInputEdit(
    registry.assistant,
    launch,
    view,
    includeText,
    docBaseUrl,
  );
  const group = groups.find((item) => item.kind === home?.kind) ?? groups[0];
  const waiting = !!view?.running || !!view?.waiting;
  const unavailable = !home?.available
    ? home?.unavailableReason || "Choose an available AI destination."
    : "";
  // Presets are sent once. Field edits also include a URL on every turn.
  const needsAddress = view === null || !!view?.needsPreset || !!launch.input;
  const locked =
    busy ||
    (needsAddress && !docBaseUrl) ||
    (waiting && home?.kind === "llm") ||
    // Only ai.send produces a receipt. Never steer or queue a field edit
    // onto a different request, including one from another browser.
    (!!launch.input && (waiting || !!view?.codexQueue?.items.length)) ||
    !!unavailable ||
    view === undefined ||
    !!loadError ||
    !!view?.error ||
    loadingRecent;
  const { draft, projects, workspace, agent, onChange } = useAiDraft(
    home,
    launch.context.cwd,
    view,
    draftBuffer,
    busy,
  );
  const cwd = view?.cwd ?? draft?.cwd ?? launch.context.cwd;
  const destinationContext = useMemo<DeckContext>(
    () => ({
      ...liveDeckContext,
      homeId: apiCodexHomeId(homeId),
      origin: homeId,
      homeKind: home?.kind === "llm" ? "chat" : (home?.kind ?? "codex"),
      threadId: view?.session ?? null,
      cwd: home?.kind === "llm" ? null : cwd || null,
      workflowKey: null,
      model: null,
    }),
    [liveDeckContext, homeId, home?.kind, view?.session, cwd],
  );
  const transcript = useAssistantTranscript({
    view,
    chat: home?.kind === "llm",
    actions,
    launch,
    outgoing,
    sessionProps: {
      ...(view
        ? sessionActions(view, mutate, refresh, registry.assistant)
        : {}),
      railCollapsedByDefault: header.railCollapsedByDefault,
    },
  });
  useEffect(() => {
    drafts.set(homeId, draftBuffer);
    if (!launch.context.mobile) input.current?.focus();
  }, [homeId, drafts, draftBuffer, launch.context.mobile]);
  useEffect(() => {
    setRecent("");
    setRecentError("");
  }, [launch.context.origin, launch.context.threadId]);
  useEffect(() => {
    setDetach(false);
    setViewMode(false);
  }, [view?.session]);
  const submit = async (
    message: MessageComposerSubmitPayload,
    options: AiComposerOptions,
    action?: SendAction,
  ) => {
    if (locked || (!message.text.trim() && !message.images.length))
      return false;
    // Settings and home assistants without a project use the server's
    // isolated assistant workspace until a project is explicitly chosen.
    if (draft?.cwd && workspace.error) {
      setError(workspace.error);
      return false;
    }
    let prepared;
    try {
      prepared = edit.prepare(message.text.trim());
    } catch (error) {
      setError(messageOf(error));
      return false;
    }
    const ok = await send(
      { ...message, text: prepared.text },
      assistantPreset(launch, actions, recent, docBaseUrl, sourceHome?.label),
      {
        ...options,
        ...(draft && workspace.checkout && { checkout: workspace.checkout }),
        ...(draft &&
          agent.selection.current && {
            agentSelection: agent.selection.current,
          }),
      },
      action,
      sourceContext,
      cwd || null,
      prepared.onAccepted,
    );
    if (ok) {
      onRememberDestination(homeId);
      setRecent("");
      setShowInfo(false);
    }
    return ok;
  };
  const openSession = () => {
    if (!view) return;
    registry.assistant.navigate(() =>
      registry
        .navigator()
        .session(view.session, { homeId, cwd: view.cwd ?? undefined }),
    );
  };

  async function includeRecent() {
    if (recent) {
      setRecent("");
      return;
    }
    setLoadingRecent(true);
    setRecentError("");
    try {
      const turns = await createPluginApi(launch.context.homeId).callService<
        BridgeTurn[]
      >("bridge", "turns", {
        session: launch.context.threadId,
        limit: 3,
        latest: true,
      });
      const excerpt = turns.map((turn) => ({
        user: turn.userText.slice(-1600),
        assistant: turn.assistantText.slice(-2400),
      }));
      if (!excerpt.length) throw new Error("No turns are available to share.");
      setRecent(JSON.stringify(excerpt));
    } catch (cause) {
      setRecentError(messageOf(cause));
    } finally {
      setLoadingRecent(false);
    }
  }

  const welcome =
    view === undefined ? (
      <p role="status">
        {!unavailable && !loadError && "Loading conversation…"}
      </p>
    ) : (
      <div
        className={
          draft ? "deck-ai-empty deck-ai-setup-hints" : "deck-ai-empty"
        }
      >
        {!draft && (
          <>
            <AiIcon size={30} />
            <h3>
              {launch.input
                ? "Edit " + launch.title.toLowerCase()
                : "Ask about " + launch.title}
            </h3>
          </>
        )}
        <p>
          {view === null
            ? "Your first message starts a session with " + home?.label + "."
            : "Open the session for its full history."}
        </p>
        {!view &&
          (launch.suggestions ?? ["How do I get started?"])
            .slice(0, 3)
            .map((value, index) => (
              <button
                type="button"
                key={index}
                onClick={() => input.current?.replaceDraft(value)}
              >
                {value}
              </button>
            ))}
      </div>
    );

  const content = (
    <SessionFrame
      as="div"
      className="contents"
      data-conversation-view-mode={viewMode ? "" : undefined}
      onKeyDown={(event) => {
        if (viewMode && event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          setViewMode(false);
        }
      }}
      beforeToolbar={
        view?.kind === "codex" && (
          <OperationalNotices
            key={view.session}
            threadId={view.session}
            homeId={homeId}
          />
        )
      }
    >
      <header className="deck-ai-heading">
        <span className="deck-ai-mark">
          <AiIcon size={19} />
        </span>
        <div className="deck-ai-title">
          <h2 title={launch.title}>{launch.title}</h2>
          {cwd && (
            <span className="deck-ai-folder" title={cwd}>
              <Folder size={13} />
              <span>{cwd.split(/[\\/]/).filter(Boolean).at(-1) || cwd}</span>
            </span>
          )}
        </div>
        <label
          className="deck-ai-home"
          title={group.name + " · " + (home?.label ?? "Unavailable")}
        >
          <group.icon size={14} />
          <span>{group.name}</span>
          <strong>{home?.label ?? "Unavailable"}</strong>
          <ChevronDown size={14} />
          <select
            aria-label="AI destination"
            value={homeId}
            onChange={(event) => onChoose(event.target.value)}
            disabled={busy}
          >
            {!home && (
              <option value={homeId} disabled>
                Unavailable
              </option>
            )}
            {groups.map(({ kind, label }) => {
              const items = homes.filter((item) => item.kind === kind);
              return (
                items.length > 0 && (
                  <optgroup key={label} label={label}>
                    {items.map((item) => (
                      <option
                        key={item.id}
                        value={item.id}
                        disabled={!item.available}
                      >
                        {item.label}
                        {item.available ? "" : " (unavailable)"}
                      </option>
                    ))}
                  </optgroup>
                )
              );
            })}
          </select>
        </label>
        <button
          type="button"
          aria-label="Assistant instructions"
          title="Assistant instructions"
          aria-expanded={showInfo}
          onClick={() => setShowInfo(!showInfo)}
        >
          <Info size={15} />
        </button>
        {view && (
          <>
            <button
              type="button"
              className="deck-ai-jump"
              onClick={openSession}
              title="Open session"
              aria-label="Open session"
            >
              <ArrowUpRight size={16} />
              <span>Open session</span>
            </button>
            <button
              type="button"
              onClick={() => setDetach(!detach)}
              aria-label="Unbind session"
              title="Unbind session"
              disabled={busy}
              aria-expanded={detach}
            >
              <Link2Off size={16} />
            </button>
            <CompactConversationActions
              {...header}
              conversationSearchOpen={search.open}
              onToggleConversationSearch={search.toggle}
              session={{
                id: displayId ?? view.session,
                display: launch.title,
                project: view.cwd ?? "",
              }}
              subtitle={view.cwd ?? null}
              fullscreen={fullscreen}
            />
          </>
        )}
        <button
          type="button"
          aria-label="Close assistant"
          title="Close assistant"
          onClick={onClose}
        >
          <X size={17} />
        </button>
      </header>
      <ConversationSearch search={search} className="shrink-0 px-3 py-2" />
      {detach && view && (
        <div className="deck-ai-confirm">
          <p>
            Start fresh here? The current session stays in history.
            {waiting ? " Its current turn will continue." : ""}
          </p>
          <div>
            <button type="button" onClick={() => setDetach(false)}>
              Keep session
            </button>
            <button
              type="button"
              className="deck-ai-primary"
              disabled={busy}
              onClick={() => void unbind()}
            >
              Unbind
            </button>
          </div>
        </div>
      )}
      {showInfo && (
        <div className="deck-ai-info">
          <strong>Instructions for new sessions</strong>
          {docBaseUrl && (
            <p>
              {assistantPreset(
                launch,
                actions,
                recent,
                docBaseUrl,
                sourceHome?.label,
              )}
            </p>
          )}
          {launch.input && (
            <>
              <strong>Current text for the next edit</strong>
              <p>
                {includeText ? (
                  <InputPreview element={launch.input.element} />
                ) : (
                  "(excluded)"
                )}
              </p>
            </>
          )}
        </div>
      )}
      {view?.hasEarlier && view.kind !== "codex" && (
        <button type="button" className="deck-ai-waiting" onClick={openSession}>
          Open session for earlier messages <ArrowUpRight size={15} />
        </button>
      )}
      <SessionPage
        search={search}
        log={{ label: "Assistant conversation", className: "deck-ai-log" }}
        embeddedHomeId={homeId}
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        session={draft ? null : transcript.session}
        draft={
          draft && {
            draft,
            projects,
            workspace,
            busy,
            defaultProjectHint:
              "Choose a project or use the assistant’s own workspace.",
            onChange(next) {
              setError("");
              onChange(next);
            },
            children: (
              <>
                {agent.slot}
                {welcome}
              </>
            ),
          }
        }
        empty={<div className="deck-ai-welcome">{welcome}</div>}
      >
        {transcript.error && (
          <div role="alert" className="deck-ai-error">
            {transcript.error}
          </div>
        )}
        {!docBaseUrl &&
          (needsAddress || showInfo) &&
          (docOrigin === undefined ? (
            <p role="status" className="deck-ai-pending">
              Loading the Deck address for assistant instructions…
            </p>
          ) : (
            <div role="alert" className="deck-ai-error">
              <span>
                Could not load the Deck address for assistant instructions.
              </span>
              <button type="button" onClick={retryDocOrigin}>
                Retry
              </button>
            </div>
          ))}
        {unavailable || loadError || error || view?.error || recentError ? (
          <div role="alert" className="deck-ai-error">
            <span>
              {unavailable || loadError || error || view?.error || recentError}
            </span>
            {(loadError || view?.error) && (
              <button
                type="button"
                aria-label="Retry loading conversation"
                onClick={refresh}
              >
                <RotateCw size={15} />
              </button>
            )}
          </div>
        ) : null}
        {home && (
          <AiComposer
            draftControls={agent.controls}
            editingInput={!!launch.input}
            beforeCard={
              launch.input ? (
                <div className="deck-ai-edit">
                  <label>
                    <input
                      type="checkbox"
                      checked={includeText}
                      disabled={busy}
                      onChange={(event) => onIncludeText(event.target.checked)}
                    />
                    Include current text
                  </label>
                  {edit.status ?? <span>Closes after updating the draft</span>}
                </div>
              ) : (
                (view === null || view?.needsPreset) &&
                launch.id === "conversation" &&
                launch.context.threadId && (
                  <label className="deck-ai-recent">
                    <input
                      type="checkbox"
                      checked={!!recent || loadingRecent}
                      disabled={loadingRecent || busy}
                      onChange={() => void includeRecent()}
                    />
                    {loadingRecent
                      ? "Reading recent messages…"
                      : "Include up to 3 recent turns"}
                  </label>
                )
              )
            }
            home={home}
            view={view}
            cwd={cwd}
            busy={busy}
            locked={locked}
            draftBuffer={draftBuffer}
            input={input}
            onSend={submit}
            onRefresh={refresh}
            onJump={openSession}
          />
        )}
      </SessionPage>
    </SessionFrame>
  );
  return (
    <EmbeddedDeckContext.Provider value={destinationContext}>
      {content}
    </EmbeddedDeckContext.Provider>
  );
}
