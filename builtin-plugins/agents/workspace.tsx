import {
  MessageComposer,
  SessionHeader,
  SessionSearchBar,
  SessionView,
  NewSessionPopover,
  ConversationCanvas,
  FullscreenToggleButton,
  ThemeToggleButton,
  NativeDialog,
  WorktreePanel,
} from "../../web/shell-parts";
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
} from "@codex-deck/api";
import LeftPane from "../left-pane/left-pane";
import SessionList, { type SessionListItem } from "../sessions/session-list";
import type { SessionListActivity } from "../../web/home-activity";
import type { SessionStatusOrigin } from "../sessions/types";
import {
  type SessionSearchStatus,
  type SessionViewHandle,
} from "../../web/components/session-view";
import { type SessionHeaderProps } from "../../web/components/session-header";
import {
  composerShellClass,
  type MessageComposerSubmitPayload,
} from "../../web/components/message-composer";

import { copyTextToClipboard } from "../../web/clipboard";
import type { AgentDraftControls, AgentDraftSelection } from "../../plugin-sdk";
import { DeckSlot } from "../../web/plugin-host/slot";
import { getSessionBranches } from "../../web/api";
import { useNewSessionCheckout } from "../../web/hooks/use-new-session-checkout";
import { usePageVisibility } from "../../web/hooks/use-page-visibility";
import { projectFilterShowing } from "../../web/left-pane-list-items";
import {
  newSessionDraft,
  type NewSessionDraft,
} from "../../web/new-session-checkout";
import NewSessionCanvas from "../../web/components/new-session-canvas";
import { AgentsStore } from "./store";
import {
  ComposerCard,
  type ComposerCardHandle,
} from "../../web/components/composer-card";
import {
  imageOf,
  agentPendingMessages,
  agentSlashCommands,
  type AgentSlashCommand,
} from "./controls";
import {
  agentDraftToolbarControls,
  useAgentComposer,
} from "./use-agent-composer";
import { usePinnedListIds } from "../../web/hooks/use-pinned-list-ids";
import type { WorkspacePlugins } from "../../web/components/workspace-plugins";
import { playSessionSettleChime } from "../../web/session-settle-chime";
import {
  matchesSessionProjectFilter,
  sortSessionsForList,
  type SessionPendingRequests,
} from "../../web/session-list-model";
import {
  sessionKey,
  type AgentSessionSummary,
  type AgentSessionView,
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

/**
 * A session row. Its ID is the agent's own session ID (what "Copy session
 * ID" copies, and what the agent's CLI resumes); rows are of one agent home.
 */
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
    ...(session.worktreeParent
      ? { worktreeParent: session.worktreeParent }
      : {}),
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
  listActivity,
  leftPane,
  header,
  composerSize,
  expandRightPane,
  viewMode,
  onViewModeChange,
  onOpenSettings,
  remote: _remote,
  onOpenSessionChange,
  onFilePathLinkClick,
  pluginCommands = [],
  getRowExtensions,
  plugins,
  openRequest = null,
  onOpenRequestHandled,
}: {
  origin: CodexHomeDescriptor;
  listActivity?: SessionListActivity;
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
  /** Plugin toggles and statuses use the full key, even for an unopened row. */
  getRowExtensions?: ComponentProps<typeof SessionList>["getRowExtensions"];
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
  const rowExtensions = useMemo(
    () =>
      getRowExtensions
        ? (id: string) => getRowExtensions(sessionKey(agentId, id))
        : undefined,
    [agentId, getRowExtensions],
  );
  const store = useMemo(() => new AgentsStore(agentId), [agentId]);
  useEffect(() => {
    void store.start();
    return () => store.stop();
  }, [store]);
  const visible = usePageVisibility();
  useEffect(() => store.setVisible(visible), [store, visible]);
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const { agent, open, list } = snapshot;
  const view = open?.view ?? null;
  const sessions = list?.sessions ?? [];
  const name = agent?.label ?? origin.label;

  const [newCwd, setNewCwd] = useState(() => readLastCwd(agentId));
  const [creating, setCreating] = useState(false);
  const [sessionDraft, setSessionDraft] = useState<NewSessionDraft | null>(
    null,
  );
  const [worktreeDialog, setWorktreeDialog] = useState<{
    sessionId: string | null;
    cwd: string | null;
  } | null>(null);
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
  const activeDraft = open ? null : sessionDraft;
  const draftWorkspace = useNewSessionCheckout(activeDraft, origin.id);
  const draftStarting = useRef(false);
  const draftChoice = useRef<AgentDraftSelection | null>(null);
  const [draftControls, setDraftControls] = useState<AgentDraftControls | null>(
    null,
  );
  const draftNumber = useRef(0);
  const setDraftChoice = useCallback((choice: AgentDraftSelection | null) => {
    draftChoice.current = choice
      ? { model: choice.model, effort: choice.effort }
      : null;
  }, []);
  const startedFromDraft = useRef<{ key: string; composerKey: string } | null>(
    null,
  );
  const worktreeCheckRequest = useRef(0);
  useEffect(() => {
    if (open) setSessionDraft(null);
  }, [open]);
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
        ? items.filter((item) =>
            matchesSessionProjectFilter(item, projectFilter),
          )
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
    worktreeCheckRequest.current += 1;
    startedFromDraft.current = null;
    setSessionDraft(null);
    setWorktreeDialog(null);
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
    if (target && !open && !activeDraft && !creating && !byId)
      void store.openSession(target);
  }, [listLoaded, items, sessions, open, activeDraft, creating, byId, store]);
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
    () => [
      ...new Set(
        sessions
          .flatMap((item) => [item.cwd, item.worktreeParent])
          .filter((value): value is string => Boolean(value)),
      ),
    ],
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
  const {
    controls,
    modelChoices,
    currentModeName,
    usage,
    meter,
    enterPlan,
    plan,
    toolbarControls,
  } = useAgentComposer(view, store);
  const queue = view?.queue;
  const pendingUserMessages = useMemo(
    () => agentPendingMessages(queue),
    [queue],
  );

  function reset() {
    if (leftPane.isMobilePhone) leftPane.onCollapse();
    setSearchOpen(false);
    setQuery("");
    onViewModeChange(false);
  }

  function beginDraft(cwdOverride?: string): boolean {
    const cwd =
      cwdOverride?.trim() ||
      projectFilter?.trim() ||
      open?.cwd ||
      activeDraft?.cwd ||
      newCwd.trim() ||
      projects[0] ||
      "";
    autoOpened.current = true;
    worktreeCheckRequest.current += 1;
    startedFromDraft.current = null;
    setById(false);
    setShowStatus(false);
    setWorktreeDialog(null);
    reset();
    store.closeView();
    draftChoice.current = null;
    setDraftControls(null);
    draftNumber.current += 1;
    setSessionDraft(newSessionDraft(cwd));
    return true;
  }

  async function startDraftSession(
    checkout = draftWorkspace.checkout,
  ): Promise<AgentSessionView | null> {
    if (!activeDraft || creating) return null;
    setCreating(true);
    try {
      const created = await store.newSession(
        activeDraft.cwd,
        checkout,
        ({ key }) => {
          startedFromDraft.current = {
            key,
            composerKey: activeDraft.composerKey,
          };
        },
      );
      if (!created) return null;
      setNewCwd(activeDraft.cwd);
      writeLastCwd(agentId, activeDraft.cwd);
      setProjectFilter((current) =>
        projectFilterShowing(current, created.cwd, created.worktreeParent),
      );
      setSessionDraft(null);
      return created;
    } finally {
      setCreating(false);
    }
  }

  /**
   * Send as Codex does: Enter steers a running turn (`steer`), the Queue
   * action (Tab) keeps it for after the turn (`prompt`). The queued
   * message's id, null when it went to the agent now, false on failure.
   */
  async function submit(
    { text, images }: MessageComposerSubmitPayload,
    how: "steer" | "queue",
  ): Promise<string | null | false> {
    const attached = images.map(imageOf).filter((image) => image !== null);
    if (activeDraft) {
      if (
        draftStarting.current ||
        creating ||
        sending ||
        (!text.trim() && attached.length === 0)
      )
        return false;
      if (draftWorkspace.error) {
        store.reportError(draftWorkspace.error);
        return false;
      }
      draftStarting.current = true;
      setSending(true);
      try {
        const selection = draftChoice.current;
        const created = await startDraftSession(draftWorkspace.checkout);
        if (!created) return false;
        if (selection && !(await store.configureDraft(created, selection)))
          return false;
        const result =
          how === "steer"
            ? await store.steer(text, attached)
            : await store.prompt(text, attached);
        return result ? result.queued : false;
      } finally {
        draftStarting.current = false;
        setSending(false);
      }
    }
    if (!live || sending) return false;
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

  // Codex's own page commands that fit an agent session; the agent's
  // commands of the same name win.
  const pageCommands: AgentSlashCommand[] = [
    ...(modelChoices.length > 0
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
    {
      name: "/worktree",
      description: "Manage Git worktrees for this project",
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
  const draftSlashCommands: AgentSlashCommand[] = [
    {
      name: "/worktree",
      description: "Manage Git worktrees for this project",
    },
    { name: "/new", description: "Start a new chat during a conversation" },
    { name: "/pwd", description: "Show the current working directory" },
  ];
  const { list: slashCommands, agent: agentCommandNames } = agentSlashCommands(
    view?.commands ?? [],
    pageCommands,
  );

  async function runSlashCommand(command: string, args: string) {
    if (!activeDraft && agentCommandNames.has(command))
      return live
        ? send({ text: `${command} ${args}`.trim(), images: [] })
        : false;
    const plugin = !activeDraft
      ? pluginCommands.find((item) => item.name === command)
      : undefined;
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
        if (!open) return false;
        setShowStatus(true);
        return true;
      case "/worktree": {
        const sessionId = open?.sessionId ?? null;
        const cwd = open?.cwd || activeDraft?.cwd || null;
        if (!sessionId && !cwd) {
          store.reportError("Choose a Git project before using /worktree.");
          return false;
        }
        if (
          sessionId &&
          (running ||
            (view?.queue.length ?? 0) > 0 ||
            (view?.permissions.length ?? 0) > 0)
        ) {
          store.reportError(
            "Creating a worktree requires an idle primary session without queued input.",
          );
          return false;
        }
        const requestId = ++worktreeCheckRequest.current;
        if (cwd) {
          try {
            const repo =
              (activeDraft ? draftWorkspace.repository : null) ??
              (await getSessionBranches(cwd));
            if (!repo)
              throw new Error(
                "Managed worktrees require a local Git repository.",
              );
          } catch (error) {
            if (requestId === worktreeCheckRequest.current)
              store.reportError(
                error instanceof Error ? error.message : String(error),
              );
            return false;
          }
        }
        if (requestId !== worktreeCheckRequest.current) return false;
        setWorktreeDialog({ sessionId, cwd });
        return true;
      }
      case "/new":
        return beginDraft(open?.cwd || activeDraft?.cwd || undefined);
      case "/pwd": {
        const cwd = open?.cwd || activeDraft?.cwd;
        if (!cwd) return false;
        setNotice(`Current working directory: ${cwd}`);
        return true;
      }
      case "/copy": {
        if (!open) return false;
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
            worktreeCheckRequest.current += 1;
            startedFromDraft.current = null;
            setSessionDraft(null);
            setWorktreeDialog(null);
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

  const handleForceSendPendingUserMessage = useCallback(
    async (_session: string, id: string) =>
      (await store.sendQueuedNow(id)) !== null,
    [store],
  );
  const handleCancelPendingUserMessage = useCallback(
    (_session: string, id: string) => {
      void store.cancelQueued(id);
    },
    [store],
  );
  const handleEditPendingUserMessage = useCallback(
    (_session: string, id: string, text: string) => store.editQueued(id, text),
    [store],
  );
  const handleMovePendingUserMessage = useCallback(
    (_session: string, id: string, direction: "up" | "down") => {
      void store.moveQueued(id, direction);
    },
    [store],
  );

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
                beginDraft();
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
              listActivity={listActivity}
              sessions={shownItems}
              selectedSession={open?.sessionId ?? null}
              onSelectSession={(sessionId) => {
                const target = sessions.find(
                  (item) => item.sessionId === sessionId,
                );
                if (!target) return;
                worktreeCheckRequest.current += 1;
                startedFromDraft.current = null;
                setSessionDraft(null);
                setWorktreeDialog(null);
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
              getRowExtensions={rowExtensions}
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
              onCreateSessionInProject={(project) => {
                beginDraft(project);
              }}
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
                    onBeginDraft={() => {
                      beginDraft();
                    }}
                    cwd={newCwd}
                    placeholder={placeholder}
                    onCwdChange={setNewCwd}
                    onCreate={async (cwd) => beginDraft(cwd)}
                    creating={creating}
                    projects={projects}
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

        {worktreeDialog && (
          <NativeDialog
            title="Worktrees"
            onClose={() => setWorktreeDialog(null)}
          >
            <WorktreePanel
              key={`${origin.id}:${worktreeDialog.sessionId}`}
              allowFork={false}
              threadId={worktreeDialog.sessionId}
              cwd={worktreeDialog.cwd}
              loadWorktrees={() =>
                store.listWorktrees(
                  worktreeDialog.sessionId,
                  worktreeDialog.cwd,
                )
              }
              removeWorktree={(root) =>
                store.removeWorktree(
                  worktreeDialog.sessionId,
                  root,
                  worktreeDialog.cwd,
                )
              }
              onStartEmpty={async () => {
                const cwd = worktreeDialog.cwd;
                if (!cwd)
                  throw new Error(
                    "Choose a Git project before creating a worktree.",
                  );
                const created = await store.newSession(cwd, {
                  mode: "worktree",
                  ref: "HEAD",
                  includeChanges: false,
                });
                if (!created)
                  throw new Error(
                    store.getSnapshot().actionError ||
                      store.getSnapshot().listError ||
                      "Could not create worktree session.",
                  );
                setNewCwd(cwd);
                writeLastCwd(agentId, cwd);
                setProjectFilter((current) =>
                  projectFilterShowing(
                    current,
                    created.cwd,
                    created.worktreeParent,
                  ),
                );
                setSessionDraft(null);
                setWorktreeDialog((current) =>
                  current === worktreeDialog ? null : current,
                );
                setNotice(`Working directory changed to: ${created.cwd}`);
              }}
              startWorktree={async () => {
                const result = await store.startWorktree(
                  worktreeDialog.sessionId!,
                  worktreeDialog.cwd,
                );
                setNewCwd(result.checkout.sourceCwd);
                writeLastCwd(agentId, result.checkout.sourceCwd);
                setProjectFilter((current) =>
                  projectFilterShowing(
                    current,
                    result.checkout.cwd,
                    result.checkout.sourceRoot,
                  ),
                );
                setSessionDraft(null);
                setWorktreeDialog((current) =>
                  current === worktreeDialog ? null : current,
                );
                setNotice(
                  `Working directory changed to: ${result.checkout.cwd}`,
                );
              }}
              onResume={(ownerSessionId, ownerCwd) => {
                worktreeCheckRequest.current += 1;
                startedFromDraft.current = null;
                setSessionDraft(null);
                setProjectFilter(null);
                setWorktreeDialog(null);
                reset();
                void store.openSession({
                  sessionId: ownerSessionId,
                  cwd: ownerCwd,
                });
              }}
            />
          </NativeDialog>
        )}

        <div className="flex-1 overflow-hidden">
          {open || activeDraft ? (
            <div className="h-full flex flex-col">
              <ConversationCanvas
                viewMode={viewMode}
                onViewModeChange={onViewModeChange}
              >
                {activeDraft && (
                  <NewSessionCanvas
                    draft={activeDraft}
                    onChange={(next) => {
                      setSessionDraft(next);
                      store.clearError();
                    }}
                    projects={projects}
                    workspace={draftWorkspace}
                    busy={creating}
                  >
                    <DeckSlot
                      key={agentId + "/" + draftNumber.current}
                      name="agent.draft"
                      props={{
                        agentId,
                        cwd: activeDraft.cwd,
                        busy: creating,
                        setSelection: setDraftChoice,
                        setControls: setDraftControls,
                      }}
                    />
                  </NewSessionCanvas>
                )}
                {open &&
                  (view ? (
                    <SessionView
                      key={open.key + ":" + view.epoch}
                      ref={sessionView}
                      sessionId={open.key}
                      suppliedMessages={view.messages}
                      suppliedTotalMessages={view.totalMessages}
                      suppliedApprovalRequests={view.permissions}
                      onRespondSuppliedApproval={respondApproval}
                      projectPath={open.cwd}
                      pendingUserMessages={pendingUserMessages}
                      onForceSendPendingUserMessage={
                        handleForceSendPendingUserMessage
                      }
                      onCancelPendingUserMessage={
                        handleCancelPendingUserMessage
                      }
                      onEditPendingUserMessage={handleEditPendingUserMessage}
                      onMovePendingUserMessage={handleMovePendingUserMessage}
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
                  ))}
              </ConversationCanvas>

              <div className={composerShellClass}>
                <div className="composer-card relative mx-auto w-full max-w-(--app-conversation-max-width)">
                  <ComposerCard
                    ref={toolbarCard}
                    sessionId={open?.key ?? null}
                    plan={plan}
                    controls={
                      activeDraft
                        ? agentDraftToolbarControls(draftControls, creating)
                        : toolbarControls
                    }
                    meter={meter}
                    renderComposer={(layout) => (
                      <MessageComposer
                        {...composerSize}
                        {...layout}
                        imageInput={
                          open ? !!view?.images : !!snapshot.connection?.images
                        }
                        skillSelector={false}
                        placeholder={`Ask ${name} anything...`}
                        sessionId={open?.key ?? null}
                        draftResetKey={
                          activeDraft?.composerKey ?? open?.sessionId
                        }
                        adoptDraftKey={
                          open && startedFromDraft.current?.key === open.key
                            ? startedFromDraft.current.composerKey
                            : undefined
                        }
                        draftCwd={activeDraft?.cwd}
                        history={open ? history : []}
                        slashCommands={
                          activeDraft ? draftSlashCommands : slashCommands
                        }
                        isGeneratingForSelectedSession={running}
                        isSendingLocked={activeDraft ? creating : !live}
                        sendingMessage={sending || (!!activeDraft && creating)}
                        stoppingTurn={stopping}
                        onSendMessage={send}
                        onQueueMessage={queueMessage}
                        onInterruptAndSend={interruptAndSend}
                        onRunSlashCommand={runSlashCommand}
                        onStopConversation={async () => {
                          if (!open) return;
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
