import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode,
} from "react";
import { FolderOpen, KeyRound, LogIn, Plus, RotateCcw } from "lucide-react";
import type {
  CodexApprovalRequest,
  CodexApprovalResponsePayload,
  CodexHomeDescriptor,
  CodexModelOption,
} from "@codex-deck/api";
import LeftPane from "../left-pane/left-pane";
import SessionList, { type SessionListItem } from "../sessions/session-list";
import type { SessionStatusOrigin } from "../sessions/types";
import { NewSessionPopover } from "../sessions/new-session-popover";
import SessionView, {
  type SessionSearchStatus,
  type SessionViewHandle,
} from "../../web/components/session-view";
import {
  FullscreenToggleButton,
  SessionHeader,
  SessionSearchBar,
  ThemeToggleButton,
  type SessionHeaderProps,
} from "../../web/components/session-header";
import ConversationCanvas from "../../web/components/conversation-canvas";
import MessageComposer, {
  type MessageComposerSubmitPayload,
} from "../../web/components/message-composer";
import CodexValuePicker, {
  ModelPicker,
  type CodexValuePickerOption,
  type CodexValuePickerTone,
} from "../../web/components/codex-value-picker";
import type { PendingUserMessage } from "../../web/pending-user-messages";
import { copyTextToClipboard } from "../../web/clipboard";
import { usePageVisibility } from "../../web/hooks/use-page-visibility";
import { useEventSource } from "../../web/hooks/use-event-source";
import {
  DEFAULT_CONVERSATION_HOVER_SETTINGS,
  resolveConversationHoverSettings,
} from "../../api/conversation-hover-settings";
import { AgentsStore } from "./store";
import {
  ComposerCard,
  type ComposerCardHandle,
  type ToolbarControl,
} from "./composer-toolbar";
import {
  agentSlashCommands,
  ASK_CHOICE,
  AUTO_APPROVE_CHOICE,
  choiceLabel,
  closedChoiceLabel,
  modeLabel,
  sessionControls,
  type AgentSlashCommand,
} from "./controls";
import { catalogEntry } from "./catalog";
import { usePinnedListIds } from "../../web/hooks/use-pinned-list-ids";
import type { WorkspacePlugins } from "../../web/components/workspace-plugins";
import { playSessionSettleChime } from "../../web/session-settle-chime";
import {
  sortSessionsForList,
  type SessionPendingRequests,
} from "../../web/session-list-model";
import type {
  AgentChoice,
  AgentConfigOption,
  AgentSessionSummary,
  AgentSessionView,
} from "./types";

const LAST_CWD_KEY = "codex-deck.agents.last-cwd";
const NOTICE_MS = 2500;

function projectName(path: string): string {
  return (
    path
      .split(/[\\/]+/)
      .filter(Boolean)
      .at(-1) || path
  );
}

/** `data:<type>;base64,<data>` as ACP's image block wants it. */
function imageOf(url: string): { data: string; mimeType: string } | null {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(url);
  if (!match || !match[1]!.startsWith("image/")) return null;
  return { mimeType: match[1]!, data: match[2]! };
}

function readLastCwd(agentId: string): string {
  try {
    const value = JSON.parse(localStorage.getItem(LAST_CWD_KEY) ?? "{}");
    return typeof value?.[agentId] === "string" ? value[agentId] : "";
  } catch {
    return "";
  }
}

function writeLastCwd(agentId: string, cwd: string): void {
  try {
    const value = JSON.parse(localStorage.getItem(LAST_CWD_KEY) ?? "{}") ?? {};
    localStorage.setItem(
      LAST_CWD_KEY,
      JSON.stringify({ ...value, [agentId]: cwd }),
    );
  } catch {
    // Private mode: the folder is not remembered.
  }
}

function OpenById({
  defaultCwd,
  onOpen,
  onCancel,
}: {
  defaultCwd: string;
  onOpen: (sessionId: string, cwd: string) => void;
  onCancel: () => void;
}) {
  const [sessionId, setSessionId] = useState("");
  const [cwd, setCwd] = useState(defaultCwd);
  const ready = sessionId.trim() && cwd.trim();
  return (
    <form
      className="mx-2 space-y-1.5 rounded-lg border border-zinc-700/60 bg-zinc-900/60 p-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) onOpen(sessionId.trim(), cwd.trim());
      }}
    >
      <label className="block text-[11px] text-zinc-400">
        Session ID
        <input
          autoFocus
          value={sessionId}
          onChange={(event) => setSessionId(event.target.value)}
          className="mt-0.5 w-full rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1 font-mono text-xs text-zinc-100"
        />
      </label>
      <label className="block text-[11px] text-zinc-400">
        Project folder
        <input
          value={cwd}
          onChange={(event) => setCwd(event.target.value)}
          placeholder="/path/to/project"
          className="mt-0.5 w-full rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1 text-xs text-zinc-100"
        />
      </label>
      <div className="flex justify-end gap-1.5">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-md px-2 py-1 text-xs text-zinc-400 hover:bg-zinc-800"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={!ready}
          className="rounded-md bg-cyan-600 px-2 py-1 text-xs text-white hover:bg-cyan-500 disabled:opacity-50"
        >
          Open
        </button>
      </div>
    </form>
  );
}

function asModels(choices: readonly AgentChoice[]): CodexModelOption[] {
  return choices.map((choice) => ({
    id: choice.id,
    displayName: choice.name,
    description: choice.description ?? "",
    isDefault: false,
    hidden: false,
    defaultReasoningEffort: null,
    supportedReasoningEfforts: [],
  }));
}

/**
 * A session row. Its ID is the agent's own session ID (what "Copy session
 * ID" copies, and what the agent's CLI resumes); rows are of one agent home.
 */
function modelChoicesOf(
  controls: ReturnType<typeof sessionControls>,
  view: AgentSessionView | null,
): AgentChoice[] {
  return controls.modelOption
    ? controls.modelOption.options
    : (view?.models.available ?? []);
}

function listItem(
  session: AgentSessionSummary,
  unread: boolean,
  order: number,
): SessionListItem {
  const time = session.updatedAt ? Date.parse(session.updatedAt) : NaN;
  return {
    id: session.sessionId,
    // Agents that give no times list newest first: keep their order.
    listOrder: order,
    display: session.title || "Untitled session",
    project: session.cwd,
    projectName: projectName(session.cwd),
    timestamp: Number.isFinite(time) ? time : 0,
    ...(Number.isFinite(time) ? { lastUserMessageAt: time } : {}),
    readReceipt: unread ? "unread" : "read",
    // Open in this Codex Deck's agent process (the Session process mark).
    held: session.open,
    ...(session.running
      ? { status: "running" as const }
      : unread
        ? { status: "unreviewed" as const }
        : {}),
  };
}

function latestAgentText(view: AgentSessionView | null): string {
  for (const message of [...(view?.messages ?? [])].reverse()) {
    if (message.type !== "assistant") continue;
    const content = message.message?.content;
    const text =
      typeof content === "string"
        ? content
        : (content ?? [])
            .map((block) =>
              block.type === "text" && typeof block.text === "string"
                ? block.text
                : "",
            )
            .join("");
    if (text.trim()) return text.trim();
  }
  return "";
}

/**
 * An agent over ACP and one of its homes, chosen in the home picker. It is
 * Codex's own UI (session list with its New popover, header, conversation
 * with its approval cards and queued messages, Working indicator, composer
 * with its message history, and the toolbar with Plan, model, reasoning
 * effort and context use); only what answers is different: the agent over
 * ACP instead of Codex's app-server.
 */
export function AgentWorkspace({
  origin,
  leftPane,
  header,
  composerSize,
  expandRightPane,
  viewMode,
  onViewModeChange,
  onOpenSettings,
  remote,
  onOpenSessionChange,
  onFilePathLinkClick,
  pluginCommands = [],
  plugins,
  openRequest = null,
  onOpenRequestHandled,
}: {
  origin: CodexHomeDescriptor;
  leftPane: Pick<
    ComponentProps<typeof LeftPane>,
    | "collapsed"
    | "width"
    | "isMobilePhone"
    | "onExpand"
    | "onCollapse"
    | "onResize"
    | "onSettings"
    | "onBrowse"
    | "connection"
    | "home"
    | "machine"
  >;
  header: Pick<
    SessionHeaderProps,
    | "copied"
    | "onCopySessionId"
    | "isMobilePhone"
    | "resolvedTheme"
    | "onToggleTheme"
    | "railCollapsedByDefault"
    | "onToggleRailCollapsedByDefault"
  >;
  composerSize: Pick<
    ComponentProps<typeof MessageComposer>,
    "messageBoxHeight" | "onResizeMessageBoxStart"
  >;
  expandRightPane: ReactNode;
  viewMode: boolean;
  onViewModeChange: (enabled: boolean) => void;
  /** Opens the agents' settings (commands and homes). */
  onOpenSettings: () => void;
  /** Connected through a remote server (no direct event streams). */
  remote: boolean;
  /**
   * The open session, for the right pane (Files and Git show its folder);
   * `revision` changes when a turn starts or ends.
   */
  onOpenSessionChange?: (
    session: {
      key: string;
      cwd: string;
      title: string | null;
      revision: number;
    } | null,
  ) => void;
  /** A file link in the conversation: opens it in the Files pane. */
  onFilePathLinkClick?: (href: string) => boolean;
  /** Codex Deck plugin commands that work here (such as /diff). */
  pluginCommands?: readonly (AgentSlashCommand & {
    run: (args: string) => Promise<boolean>;
  })[];
  /** Plugin left panes and center views that serve agent homes. */
  plugins?: WorkspacePlugins | null;
  /**
   * A session to open, asked for elsewhere (a plugin's `navigate.session`,
   * such as an office agent's in SpriteCubby). It replaces the newest
   * session shown on arrival; `cwd` is used when the list does not have it.
   */
  openRequest?: { sessionId: string; cwd: string; id: number } | null;
  /** The request `id` was opened (it is not opened again). */
  onOpenRequestHandled?: (id: number) => void;
}) {
  const agentId = origin.agentId ?? "";
  const store = useMemo(() => new AgentsStore(agentId), [agentId]);
  useEffect(() => {
    void store.start();
    return () => store.stop();
  }, [store]);
  const visible = usePageVisibility();
  useEffect(() => store.setVisible(visible), [store, visible]);
  // Conversation hover settings belong to Codex Deck, not to a home: read
  // them from their own stream, as the Codex session stream does not serve
  // an agent's origin.
  const [hoverSettings, setHoverSettings] = useState(
    DEFAULT_CONVERSATION_HOVER_SETTINGS,
  );
  useEventSource("/api/codex-deck/hover-settings/stream", {
    enabled: !remote && visible,
    events: [
      {
        eventName: "hoverSettings",
        onMessage: (event) =>
          setHoverSettings(
            resolveConversationHoverSettings(JSON.parse(event.data)),
          ),
      },
    ],
  });
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const { agent, open, list } = snapshot;
  const view = open?.view ?? null;
  const sessions = list?.sessions ?? [];
  const name = agent?.label ?? origin.label;

  const [newCwd, setNewCwd] = useState(() => readLastCwd(agentId));
  const [creating, setCreating] = useState(false);
  const [promptRequested, setPromptRequested] = useState(false);
  const [byId, setById] = useState(false);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<SessionSearchStatus>({
    totalMatches: 0,
    activeMatchIndex: null,
  });
  const sessionView = useRef<SessionViewHandle>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (searchOpen) searchInput.current?.focus();
  }, [searchOpen]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const unreviewed = snapshot.unreviewed;
  const items = useMemo(
    () =>
      sessions.map((item, index) =>
        listItem(item, unreviewed.has(item.key), index),
      ),
    [sessions, unreviewed],
  );
  const pendingRequests = useMemo(() => {
    const counts: Record<string, SessionPendingRequests> = {};
    for (const item of sessions)
      if (item.waiting)
        counts[item.sessionId] = { approvals: item.waiting, questions: 0 };
    return counts;
  }, [sessions]);
  const [pinnedIds, togglePin] = usePinnedListIds("session", origin.id);
  const statusOrigin = useMemo<SessionStatusOrigin>(
    () => ({ kind: "agent", homeId: origin.id, agentId }),
    [origin.id, agentId],
  );
  // Chime when a turn this page saw running ends, as Codex does.
  const seenRunning = useRef(new Set<string>());
  useEffect(() => {
    const running = new Set(
      sessions.filter((item) => item.running).map((item) => item.key),
    );
    let settled = false;
    for (const key of seenRunning.current)
      if (!running.has(key)) settled = true;
    seenRunning.current =
      document.visibilityState === "visible" ? running : new Set();
    if (settled) playSessionSettleChime();
  }, [sessions]);
  const [projectFilter, setProjectFilter] = useState<string | null>(null);
  const shownItems = useMemo(
    () =>
      projectFilter
        ? items.filter((item) => item.project === projectFilter)
        : items,
    [items, projectFilter],
  );
  // Choosing this home shows its newest session, as a Codex home does:
  // once, when the list first loads and nothing was opened meanwhile.
  const listLoaded = !!list;
  const autoOpened = useRef(false);
  // A requested session opens instead (declared first, so the newest is not
  // opened in the same pass), with the folder the list knows for it; without
  // a folder it waits for the list.
  const handledRequest = useRef<number | null>(null);
  useEffect(() => {
    if (!openRequest || handledRequest.current === openRequest.id) return;
    const listed = sessions.find(
      (item) => item.sessionId === openRequest.sessionId,
    );
    const cwd = listed?.cwd || openRequest.cwd;
    if (!cwd && !listLoaded) return;
    handledRequest.current = openRequest.id;
    autoOpened.current = true;
    setById(false);
    reset();
    // The open session again: only to retry one that failed, as in the list.
    if (
      open?.sessionId !== openRequest.sessionId ||
      open.error ||
      !open.view ||
      open.view.status === "closed"
    )
      void store.openSession({ sessionId: openRequest.sessionId, cwd });
    onOpenRequestHandled?.(openRequest.id);
    // `open` is read as it is when the request arrives.
  }, [openRequest, sessions, listLoaded, store, onOpenRequestHandled]);
  useEffect(() => {
    if (autoOpened.current || !listLoaded) return;
    autoOpened.current = true;
    const first = sortSessionsForList(items, "activity")[0];
    const target = first && sessions.find((s) => s.sessionId === first.id);
    if (target && !open && !creating && !byId) void store.openSession(target);
  }, [listLoaded, items, sessions, open, creating, byId, store]);
  const toolbarCard = useRef<ComposerCardHandle>(null);
  const [showStatus, setShowStatus] = useState(false);
  // Escape closes the Status dialog, as in Codex.
  useEffect(() => {
    if (!showStatus) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setShowStatus(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showStatus]);
  const copyText = (text: string, description: string) => {
    void copyTextToClipboard(text)
      .then(() => setNotice(`Copied ${description}.`))
      .catch((error) =>
        store.reportError(
          error instanceof Error ? error.message : String(error),
        ),
      );
  };
  const projects = useMemo(
    () => [...new Set(sessions.map((item) => item.cwd).filter(Boolean))],
    [sessions],
  );
  const placeholder = newCwd || projects[0] || "Project path";

  const running = view?.status === "running";
  // A stopped session takes a message too: sending opens it again first.
  const live =
    running || view?.status === "idle" || (!!open?.stopped && !!view);
  const openKey = open?.key ?? null;
  const openCwd = open?.cwd ?? null;
  const openTitle =
    view?.title ||
    sessions.find((item) => item.key === open?.key)?.title ||
    null;
  const reportOpen = useRef(onOpenSessionChange);
  reportOpen.current = onOpenSessionChange;
  useEffect(() => {
    reportOpen.current?.(
      openKey && openCwd
        ? {
            key: openKey,
            cwd: openCwd,
            title: openTitle,
            revision: Date.now(),
          }
        : null,
    );
  }, [openKey, openCwd, openTitle, running]);
  useEffect(() => () => reportOpen.current?.(null), []);
  const controls = useMemo(() => sessionControls(view), [view]);
  // The mode each session was in before Plan mode, to go back to.
  const prePlanModes = useRef(new Map<string, string | null>());
  // What the permission choice Codex Deck adds is called for this agent
  // (Antigravity's own name for approving everything is Turbo).
  const autoApproveLabel =
    (view && catalogEntry(view.agentId)?.autoApproveLabel) || "Full Access";
  const queue = view?.queue;
  const pendingUserMessages = useMemo<PendingUserMessage[]>(
    () =>
      (queue ?? []).map((item) =>
        item.steered
          ? {
              // On its way into the running turn, as a Codex steer.
              pendingId: item.id,
              text: item.text,
              images: item.images,
              status: "sending",
              steered: true,
            }
          : {
              pendingId: item.id,
              text: item.text,
              images: item.images,
              status: "queued",
              // Queued in the agent's session: edited and moved there.
              sharedQueueId: item.id,
            },
      ),
    [queue],
  );

  function reset() {
    if (leftPane.isMobilePhone) leftPane.onCollapse();
    setSearchOpen(false);
    setQuery("");
    onViewModeChange(false);
  }

  async function create(folder?: string): Promise<boolean> {
    const cwd = (folder ?? newCwd).trim() || projects[0] || "";
    if (!cwd || creating) return false;
    setCreating(true);
    try {
      reset();
      const created = await store.newSession(cwd);
      if (created) writeLastCwd(agentId, cwd);
      return created;
    } finally {
      setCreating(false);
    }
  }

  /** The queued message's id, null when it started now, false on failure. */
  /**
   * Send as Codex does: Enter steers a running turn (`steer`), the Queue
   * action (Tab) keeps it for after the turn (`prompt`). The queued
   * message's id, null when it went to the agent now, false on failure.
   */
  async function submit(
    { text, images }: MessageComposerSubmitPayload,
    how: "steer" | "queue",
  ): Promise<string | null | false> {
    if (!live || sending) return false;
    const attached = images.map(imageOf).filter((image) => image !== null);
    setSending(true);
    try {
      const result =
        how === "steer"
          ? await store.steer(text, attached)
          : await store.prompt(text, attached);
      return result ? result.queued : false;
    } finally {
      setSending(false);
    }
  }

  const send = async (payload: MessageComposerSubmitPayload) =>
    (await submit(payload, "steer")) !== false;

  const queueMessage = async (payload: MessageComposerSubmitPayload) =>
    (await submit(payload, "queue")) !== false;

  const interruptAndSend = async (payload: MessageComposerSubmitPayload) => {
    const queued = await submit(payload, "queue");
    if (queued === false) return false;
    if (queued) await store.sendQueuedNow(queued);
    return true;
  };

  function setMode(modeId: string) {
    if (controls.modeOption)
      void store.setConfigOption(controls.modeOption.id, modeId);
    else void store.setMode(modeId);
  }

  // Plan mode (the pill, `/plan`, the permission picker) remembers the mode
  // it was entered from, and leaving it goes back there rather than to the
  // agent's default mode.
  function enterPlan() {
    const { planMode } = controls;
    if (!planMode || !view) return;
    if (controls.currentMode !== planMode.id)
      prePlanModes.current.set(view.key, controls.currentMode);
    setMode(planMode.id);
  }

  function leavePlan() {
    if (!view) return;
    const saved = prePlanModes.current.get(view.key);
    prePlanModes.current.delete(view.key);
    const back =
      saved &&
      saved !== controls.planMode?.id &&
      controls.modes.some((mode) => mode.id === saved)
        ? saved
        : controls.defaultMode?.id;
    if (back) setMode(back);
  }

  /** A choice of the permission picker (see the toolbar below). */
  function choosePermission(next: string, current: string) {
    if (!next || next === current || !view) return;
    if (next === AUTO_APPROVE_CHOICE) {
      if (
        !window.confirm(
          `${autoApproveLabel}: Codex Deck will approve every action the agent asks about in this session, so it can edit files and run commands without asking you. Continue?`,
        )
      )
        return;
      // Nothing is approved for the agent while it plans.
      if (inPlan) leavePlan();
      void store.setAutoApprove(true);
      return;
    }
    if (next === ASK_CHOICE) {
      void store.setAutoApprove(false);
      return;
    }
    if (!controls.modes.some((mode) => mode.id === next)) return;
    if (controls.planMode && next === controls.planMode.id) {
      enterPlan();
      return;
    }
    prePlanModes.current.delete(view.key);
    if (controls.autoApprove) void store.setAutoApprove(false);
    setMode(next);
  }

  // Codex's own page commands that fit an agent session; the agent's
  // commands of the same name win.
  const pageCommands: AgentSlashCommand[] = [
    ...(modelChoicesOf(controls, view).length > 0
      ? [
          {
            name: "/model",
            description: "Choose what model and reasoning effort to use",
          },
        ]
      : []),
    ...(controls.planMode
      ? [
          {
            name: "/plan",
            description: "Switch to Plan mode",
            supportsInlineArgs: true,
          },
        ]
      : []),
    ...(controls.modes.length > 0
      ? [{ name: "/collab", description: "Change collaboration mode" }]
      : []),
    {
      name: "/status",
      description: "Show current session configuration and token usage",
    },
    { name: "/new", description: "Start a new chat during a conversation" },
    { name: "/pwd", description: "Show the current working directory" },
    {
      name: "/copy",
      description: `Copy the latest ${name} output to your clipboard`,
    },
    ...pluginCommands.map(({ name, description, supportsInlineArgs }) => ({
      name,
      description,
      ...(supportsInlineArgs ? { supportsInlineArgs } : {}),
    })),
  ];
  const { list: slashCommands, agent: agentCommandNames } = agentSlashCommands(
    view?.commands ?? [],
    pageCommands,
  );

  async function runSlashCommand(command: string, args: string) {
    if (agentCommandNames.has(command))
      return live
        ? send({ text: `${command} ${args}`.trim(), images: [] })
        : false;
    const plugin = pluginCommands.find((item) => item.name === command);
    if (plugin) return plugin.run(args);
    switch (command) {
      case "/model":
        return toolbarCard.current?.openControl("model") ?? false;
      case "/collab":
        return toolbarCard.current?.openControl("mode") ?? false;
      case "/plan":
        if (!controls.planMode) return false;
        enterPlan();
        return args ? send({ text: args, images: [] }) : true;
      case "/status":
        setShowStatus(true);
        return true;
      case "/new":
        return open ? create(open.cwd) : false;
      case "/pwd":
        if (!open) return false;
        setNotice(`Current working directory: ${open.cwd}`);
        return true;
      case "/copy": {
        const text = latestAgentText(view);
        if (!text) {
          store.reportError("No assistant message available to copy.");
          return false;
        }
        copyText(text, "latest assistant message");
        return true;
      }
    }
    return false;
  }

  const inPlan =
    !!controls.planMode && controls.currentMode === controls.planMode.id;
  const plan = {
    available: !!controls.planMode && !!controls.defaultMode,
    plan: inPlan,
    // The permission picker shows the agent's other modes.
    custom: false,
  };
  const currentModeName =
    controls.modes.find((mode) => mode.id === controls.currentMode)?.name ??
    controls.currentMode;
  const toolbarControls: ToolbarControl[] = [];
  const modelChoices = modelChoicesOf(controls, view);
  const currentModel = controls.modelOption
    ? String(controls.modelOption.value)
    : (view?.models.current ?? "");
  if (modelChoices.length > 0) {
    const label =
      modelChoices.find((model) => model.id === currentModel)?.name ??
      (currentModel || "Model");
    toolbarControls.push({
      key: "model",
      label,
      render: (ref) => (
        <ModelPicker
          ref={ref}
          choicesOnly
          tone="strong"
          value={currentModel}
          defaultLabel={label}
          models={asModels(modelChoices)}
          onChange={(value) => {
            if (!value || value === currentModel) return;
            if (!modelChoices.some((model) => model.id === value)) return;
            if (controls.modelOption)
              void store.setConfigOption(controls.modelOption.id, value);
            else void store.setModel(value);
          }}
        />
      ),
    });
  }
  const choiceControl = (
    key: string,
    option: AgentConfigOption,
    labels: { aria: string; placeholder: string; prefix: boolean },
    tone: CodexValuePickerTone,
  ): ToolbarControl => {
    const choices =
      option.type === "boolean"
        ? [
            { id: "true", name: "On", description: null },
            { id: "false", name: "Off", description: null },
          ]
        : option.options;
    const value = String(option.value);
    const current = choices.find((choice) => choice.id === value);
    const named = (choiceName: string) =>
      labels.prefix ? `${option.name}: ${choiceName}` : choiceName;
    const label = named(
      current ? closedChoiceLabel(option.name, current) : value || option.name,
    );
    return {
      key,
      label,
      render: (ref) => (
        <CodexValuePicker
          ref={ref}
          choicesOnly
          tone={tone}
          value={value}
          defaultLabel={label}
          options={choices.map((choice) => ({
            value: choice.id,
            label: named(choiceLabel(option.name, choice.name)),
            ...(choice.description ? { description: choice.description } : {}),
          }))}
          inputAriaLabel={labels.aria}
          inputPlaceholder={labels.placeholder}
          onChange={(next) => {
            if (next === value) return;
            if (!choices.some((choice) => choice.id === next)) return;
            void store.setConfigOption(
              option.id,
              option.type === "boolean" ? next === "true" : next,
            );
          }}
        />
      ),
    };
  };
  if (controls.effortOption)
    toolbarControls.push(
      choiceControl(
        "effort",
        controls.effortOption,
        {
          aria: "Reasoning effort",
          placeholder: "Search or enter a reasoning mode",
          prefix: false,
        },
        "muted",
      ),
    );
  // Codex's permissions picker after reasoning effort: the agent's own
  // permission option, else its modes, else Codex Deck asking or approving.
  if (controls.permissionOption)
    toolbarControls.push(
      choiceControl(
        "permissions",
        controls.permissionOption,
        {
          aria: "Permissions",
          placeholder: "Search permissions",
          prefix: false,
        },
        "strong",
      ),
    );
  {
    const modeChoices: CodexValuePickerOption[] = controls.modes.map((mode) => {
      const label = modeLabel(mode);
      return {
        value: mode.id,
        label,
        ...(mode.description
          ? { description: mode.description }
          : label !== mode.name
            ? { description: `The agent's ${mode.name} mode` }
            : {}),
      };
    });
    const choices: CodexValuePickerOption[] = [...modeChoices];
    if (controls.modes.length === 0 && !controls.permissionOption)
      choices.push({
        value: ASK_CHOICE,
        label: "Ask for approval",
        description: "Ask you about each action the agent wants approved",
      });
    if (controls.canAutoApprove && choices.length > 0)
      choices.push({
        value: AUTO_APPROVE_CHOICE,
        label: autoApproveLabel,
        description:
          "Codex Deck approves every action the agent asks about. Use with caution.",
      });
    const value =
      controls.autoApprove && !inPlan
        ? AUTO_APPROVE_CHOICE
        : controls.modes.length > 0
          ? (controls.currentMode ?? "")
          : ASK_CHOICE;
    const label =
      choices.find((choice) => choice.value === value)?.label ??
      (currentModeName || "Mode");
    // Next to the agent's own permission option, its modes stay a plain
    // picker of their own.
    const permissionSlot = !controls.permissionOption;
    if (choices.length > 0)
      toolbarControls.push({
        key: "mode",
        label,
        render: (ref) => (
          <CodexValuePicker
            ref={ref}
            choicesOnly
            tone={permissionSlot ? "strong" : "default"}
            value={value}
            defaultLabel={label}
            options={choices}
            inputAriaLabel={permissionSlot ? "Permissions" : "Mode"}
            inputPlaceholder={
              permissionSlot ? "Search permissions" : "Search modes"
            }
            onChange={(next) => choosePermission(next, value)}
          />
        ),
      });
  }
  for (const option of controls.others)
    toolbarControls.push(
      choiceControl(
        "option:" + option.id,
        option,
        {
          aria: option.name,
          placeholder: `Search ${option.name.toLowerCase()}`,
          prefix: true,
        },
        "default",
      ),
    );

  const usage = view?.usage ?? null;
  const meter =
    usage && usage.size > 0
      ? {
          contextLeftPercent: Math.max(
            0,
            Math.min(100, 100 - (usage.used / usage.size) * 100),
          ),
          usedTokens: usage.used,
          modelContextWindow: usage.size,
          tokenUsage: null,
        }
      : usage
        ? {
            contextLeftPercent: null,
            usedTokens: usage.used,
            modelContextWindow: null,
            tokenUsage: null,
          }
        : null;

  const respondApproval = useCallback(
    async (
      request: CodexApprovalRequest,
      response: CodexApprovalResponsePayload,
    ) => {
      if (!response.decisionId)
        throw new Error("Choose one of the offered answers.");
      const result = await store.respondPermission(
        request.requestId,
        response.decisionId,
      );
      if (result === null)
        throw new Error(
          store.getSnapshot().actionError ?? "The agent did not take it.",
        );
    },
    [store],
  );

  const onMessageHistoryChange = useCallback(
    (_session: string, next: string[]) =>
      setHistory((current) =>
        current.length === next.length &&
        current.every((value, index) => value === next[index])
          ? current
          : next,
      ),
    [],
  );

  const notices = (
    <>
      {snapshot.agentError && (
        <p role="alert" className="px-3 py-1 text-xs text-red-400">
          {snapshot.agentError}
        </p>
      )}
      {agent && !agent.available && (
        <div className="space-y-1 px-3 py-1 text-xs text-zinc-400">
          <p>{agent.unavailableReason}</p>
          {agent.install && <p className="text-zinc-500">{agent.install}</p>}
          <button type="button" className="underline" onClick={onOpenSettings}>
            Change its command
          </button>
        </div>
      )}
      {snapshot.needsSignIn && (
        <div className="mx-2 mb-1 space-y-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-xs text-amber-100">
          <p className="flex items-center gap-1.5 font-medium">
            <KeyRound size={13} /> {name} needs you to sign in.
          </p>
          {(snapshot.connection?.authMethods ?? []).map((method) => (
            <button
              key={method.id}
              type="button"
              disabled={snapshot.signingIn}
              onClick={() => void store.signIn(method.id)}
              title={method.description ?? undefined}
              className="flex w-full items-center gap-1.5 rounded-md border border-amber-400/30 px-2 py-1 text-left hover:bg-amber-500/15 disabled:opacity-60"
            >
              <LogIn size={12} /> {method.name}
            </button>
          ))}
          <p className="text-amber-200/70">
            Some sign-ins open a browser on the computer running Codex Deck.
          </p>
        </div>
      )}
      {snapshot.listError && !snapshot.needsSignIn && (
        <p role="alert" className="px-3 py-1 text-xs text-red-400">
          {snapshot.listError}
        </p>
      )}
      {list && !list.supported && (
        <p className="px-3 py-1 text-[11px] text-zinc-500">
          {name} cannot list its sessions. Sessions opened here show below; open
          others by their ID.
        </p>
      )}
      {byId && (
        <OpenById
          defaultCwd={newCwd || projects[0] || ""}
          onCancel={() => setById(false)}
          onOpen={(sessionId, cwd) => {
            setById(false);
            reset();
            void store.openSession({ sessionId, cwd });
          }}
        />
      )}
    </>
  );

  const errorText = open?.error || view?.error || snapshot.actionError;
  const tokens = new Intl.NumberFormat("en-US");
  const statusRows: [string, string][] = [
    [
      "Agent",
      [
        snapshot.connection?.name || agent?.typeName,
        snapshot.connection?.version,
      ]
        .filter(Boolean)
        .join(" ") || name,
    ],
    [
      "Model",
      toolbarControls.find((control) => control.key === "model")?.label ??
        "Unavailable",
    ],
    [
      "Reasoning effort",
      toolbarControls.find((control) => control.key === "effort")?.label ??
        "Unavailable",
    ],
    ["Collaboration mode", currentModeName ?? "Unavailable"],
    [
      "Context",
      usage && usage.size > 0
        ? `${Math.max(0, Math.round(100 - (usage.used / usage.size) * 100))}% context left`
        : usage
          ? `${tokens.format(usage.used)} used`
          : "Unavailable",
    ],
    [
      "Model context window",
      usage && usage.size > 0 ? tokens.format(usage.size) : "Unavailable",
    ],
    ["Project path", open?.cwd || "Unavailable"],
    ["Session ID", open?.sessionId || "Unavailable"],
  ];
  const noticeText =
    notice ??
    (open?.stopped
      ? "Stopped in Codex Deck. Send a message, or start it from its mark in the list, to open it again."
      : null) ??
    view?.historyNote ??
    null;

  return (
    <>
      <LeftPane
        {...leftPane}
        entries={plugins?.entries}
        activeKey={plugins?.activeKey}
        onSelect={plugins?.onSelect}
        railActions={
          !plugins?.pane && (
            <button
              type="button"
              disabled={creating}
              onClick={() => {
                if (newCwd || projects[0]) void create();
                else {
                  setPromptRequested(true);
                  leftPane.onExpand();
                }
              }}
              className="flex h-9 w-full items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-zinc-800/70 hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-400/60 disabled:cursor-not-allowed disabled:opacity-50"
              aria-label="New session"
              title="New session"
            >
              <Plus className="h-4 w-4" />
            </button>
          )
        }
      >
        {plugins?.pane}
        <div
          className={plugins?.pane ? "hidden" : "flex h-full min-h-0 flex-col"}
        >
          {notices}
          <div className="min-h-0 flex-1">
            <SessionList
              key={origin.id}
              kind="session"
              sessions={shownItems}
              selectedSession={open?.sessionId ?? null}
              onSelectSession={(sessionId) => {
                const target = sessions.find(
                  (item) => item.sessionId === sessionId,
                );
                if (!target) return;
                reset();
                // The open session again: only to retry one that failed.
                if (
                  open?.key !== target.key ||
                  open.error ||
                  !open.view ||
                  open.view.status === "closed"
                )
                  void store.openSession(target);
              }}
              enableViewOptions
              pinnedSessionIds={pinnedIds}
              onTogglePin={togglePin}
              pendingRequests={pendingRequests}
              statusOrigin={statusOrigin}
              projectOptions={projects}
              projectFilter={projectFilter}
              onProjectFilterChange={setProjectFilter}
              onCopyText={copyText}
              onToggleReadReceipt={(sessionId, unread) => {
                const target = sessions.find(
                  (item) => item.sessionId === sessionId,
                );
                if (target) store.markUnreviewed([target.key], unread);
              }}
              copyIdLabel="Copy session ID"
              noMatchLabel="No sessions match"
              countLabel="session"
              loading={snapshot.listLoading && !list}
              emptyLabel={
                snapshot.connecting ? `Starting ${name}…` : "No sessions found"
              }
              onCreateSessionInProject={(project) => void create(project)}
              toolbarActions={
                <>
                  {list && !list.supported && (
                    <button
                      type="button"
                      title="Open a session by its ID"
                      aria-label="Open a session by its ID"
                      aria-expanded={byId}
                      onClick={() => setById((value) => !value)}
                      className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                    >
                      <FolderOpen size={14} />
                    </button>
                  )}
                  <NewSessionPopover
                    noun="session"
                    cwd={newCwd}
                    placeholder={placeholder}
                    onCwdChange={setNewCwd}
                    onCreate={(cwd) => create(cwd)}
                    creating={creating}
                    projects={projects}
                    openRequested={promptRequested}
                    onOpenRequestHandled={() => setPromptRequested(false)}
                  />
                </>
              }
            />
          </div>
          {list?.nextCursor && (
            <button
              type="button"
              disabled={snapshot.listLoading}
              onClick={() => void store.refreshList(true)}
              className="mx-2 mb-1 rounded px-3 py-1.5 text-xs text-zinc-400 hover:bg-zinc-800"
            >
              Show more sessions
            </button>
          )}
        </div>
      </LeftPane>
      <main className="pane-main relative flex-1 overflow-hidden bg-zinc-950 flex flex-col">
        {plugins?.overlay}
        <div className="pane-header-center border-b border-zinc-800/60 px-4 py-2">
          <div className="flex min-h-[34px] items-center gap-3">
            {open ? (
              <SessionHeader
                {...header}
                session={{
                  id: open.sessionId,
                  display: openTitle || "Untitled session",
                  project: open.cwd,
                  projectName: projectName(open.cwd),
                  timestamp: Date.now(),
                }}
                conversationSearchOpen={searchOpen}
                onCopyProjectPath={(path) => {
                  const trimmed = path.trim();
                  if (!trimmed) return;
                  void copyTextToClipboard(trimmed)
                    .then(() => setNotice("Copied project path."))
                    .catch((error) =>
                      store.reportError(
                        error instanceof Error ? error.message : String(error),
                      ),
                    );
                }}
                onToggleConversationSearch={() =>
                  setSearchOpen((value) => !value)
                }
              />
            ) : (
              <>
                <div className="flex-1" />
                <ThemeToggleButton
                  resolvedTheme={header.resolvedTheme}
                  onToggleTheme={header.onToggleTheme}
                />
                <FullscreenToggleButton />
              </>
            )}
            {expandRightPane}
          </div>
          {open && searchOpen && (
            <div className="pt-2">
              <SessionSearchBar
                query={query}
                status={status}
                inputRef={searchInput}
                onChangeQuery={setQuery}
                onClose={() => setSearchOpen(false)}
                onNavigate={(direction) =>
                  sessionView.current?.navigateConversationSearchMatch(
                    direction,
                  )
                }
              />
            </div>
          )}
        </div>

        {errorText && (
          <div
            data-conversation-chrome
            role="alert"
            className="flex items-start gap-2 px-4 py-2 text-xs text-red-300 bg-red-950/40 border-b border-red-900/50"
          >
            <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">
              {errorText}
            </span>
            {open && (open.error || view?.status === "closed") && (
              <button
                type="button"
                onClick={() => void store.openSession(open)}
                className="flex shrink-0 items-center gap-1 rounded border border-red-900/60 px-2 py-0.5 hover:bg-red-900/30"
              >
                <RotateCcw size={11} /> Open again
              </button>
            )}
          </div>
        )}
        {noticeText && (
          <div
            data-conversation-chrome
            className="px-4 py-2 text-xs text-emerald-200 bg-emerald-950/40 border-b border-emerald-900/50"
          >
            {noticeText}
          </div>
        )}

        {showStatus && open && (
          <div
            className="fixed inset-0 z-40 flex items-end justify-center bg-black/55 p-4 sm:items-center"
            onClick={(event) => {
              if (event.target === event.currentTarget) setShowStatus(false);
            }}
          >
            <div className="w-full max-w-lg rounded-xl border border-zinc-700 bg-zinc-900/95 shadow-2xl backdrop-blur">
              <div className="border-b border-zinc-800 px-4 py-3">
                <div className="text-sm font-semibold text-zinc-100">
                  Session Status
                </div>
              </div>
              <div className="space-y-2 p-4 text-xs text-zinc-300">
                {statusRows.map(([label, value]) => (
                  <div key={label} className="flex justify-between gap-3">
                    <span className="text-zinc-500">{label}</span>
                    <span className="max-w-[70%] break-all text-right">
                      {value}
                    </span>
                  </div>
                ))}
              </div>
              <div className="flex justify-end border-t border-zinc-800 px-4 py-3">
                <button
                  type="button"
                  onClick={() => setShowStatus(false)}
                  className="h-8 rounded border border-zinc-700 bg-zinc-800/80 px-3 text-xs text-zinc-200 transition-colors hover:bg-zinc-700/80"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        )}

        <div className="flex-1 overflow-hidden">
          {open ? (
            <div className="h-full flex flex-col">
              <ConversationCanvas
                viewMode={viewMode}
                onViewModeChange={onViewModeChange}
              >
                {view ? (
                  <SessionView
                    key={open.key + ":" + view.epoch}
                    ref={sessionView}
                    sessionId={open.key}
                    suppliedMessages={view.messages}
                    suppliedTotalMessages={view.totalMessages}
                    suppliedHoverSettings={remote ? undefined : hoverSettings}
                    suppliedApprovalRequests={view.permissions}
                    onRespondSuppliedApproval={respondApproval}
                    projectPath={open.cwd}
                    pendingUserMessages={pendingUserMessages}
                    onForceSendPendingUserMessage={async (_session, id) =>
                      (await store.sendQueuedNow(id)) !== null
                    }
                    onCancelPendingUserMessage={(_session, id) =>
                      void store.cancelQueued(id)
                    }
                    onEditPendingUserMessage={(_session, id, text) =>
                      store.editQueued(id, text)
                    }
                    onMovePendingUserMessage={(_session, id, direction) =>
                      void store.moveQueued(id, direction)
                    }
                    turnActive={running}
                    railCollapsedByDefault={header.railCollapsedByDefault}
                    conversationSearchOpen={searchOpen}
                    conversationSearchQuery={query}
                    onMessageHistoryChange={onMessageHistoryChange}
                    onFilePathLinkClick={onFilePathLinkClick}
                    onConversationSearchStatusChange={setStatus}
                  />
                ) : (
                  <div className="flex h-full items-center justify-center text-zinc-500">
                    Loading...
                  </div>
                )}
              </ConversationCanvas>

              <div className="composer-shell shrink-0 bg-zinc-950 px-3 pb-3 pt-1 md:px-5">
                <div className="composer-card relative mx-auto w-full max-w-(--app-conversation-max-width)">
                  <ComposerCard
                    ref={toolbarCard}
                    plan={{
                      ...plan,
                      title: !plan.available
                        ? "Plan mode is unavailable for this session"
                        : "Toggle Plan mode",
                      onToggle: () => {
                        if (!plan.available) return;
                        if (plan.plan) leavePlan();
                        else enterPlan();
                      },
                    }}
                    controls={toolbarControls}
                    meter={meter}
                    renderComposer={(layout) => (
                      <MessageComposer
                        {...composerSize}
                        {...layout}
                        imageInput={!!view?.images}
                        skillSelector={false}
                        placeholder={`Ask ${name} anything...`}
                        sessionId={open.key}
                        draftResetKey={open.sessionId}
                        history={history}
                        slashCommands={slashCommands}
                        isGeneratingForSelectedSession={running}
                        isSendingLocked={!live}
                        sendingMessage={sending}
                        stoppingTurn={stopping}
                        onSendMessage={send}
                        onQueueMessage={queueMessage}
                        onInterruptAndSend={interruptAndSend}
                        onRunSlashCommand={runSlashCommand}
                        onStopConversation={async () => {
                          setStopping(true);
                          try {
                            await store.cancel();
                          } finally {
                            setStopping(false);
                          }
                        }}
                      />
                    )}
                  />
                </div>
              </div>
            </div>
          ) : (
            <div className="flex h-full items-center justify-center text-zinc-600">
              <div className="text-center">
                <div className="text-base mb-2 text-zinc-500">
                  Select a session
                </div>
                <div className="text-sm text-zinc-600">
                  Choose a session from the list to view the conversation
                </div>
              </div>
            </div>
          )}
        </div>
      </main>
    </>
  );
}
