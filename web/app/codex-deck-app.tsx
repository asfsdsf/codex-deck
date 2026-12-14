import { DECK_BUILTIN_PLUGINS } from "../../builtin-plugins/catalog";
import {
  builtinClientModules,
  PLUGIN_MANAGER_VIEW_KEY,
} from "../../builtin-plugins/client";
import { Puzzle } from "lucide-react";
import { createPluginApi } from "../deck-plugins-api";
import type { FirstMessageJobResponse } from "../../api/plugins/http-types";
import type { DeckNavigator } from "../plugin-host/context";
import type {
  PluginPaneEntry,
  SessionUiSnapshot,
} from "../plugin-host/contributions";
import { PluginMount } from "../plugin-host/mount";
import type { WorkspacePlugins } from "../components/workspace-plugins";
import {
  PluginRegistryProvider,
  useCommands,
  useDeckContext,
  useLayout,
  usePaneEntries,
  usePluginClients,
  useReadable,
  useSessionToggles,
  useSettingsPages,
  useViews,
} from "../plugin-host/react";
import type {
  PluginClientRegistry,
  PluginReconcileSnapshot,
} from "../plugin-host/registry";
import { DeckSlot } from "../plugin-host/slot";
import type { DeckContext, PluginHomeKind } from "../../plugin-sdk";
import type { TurnEndAnchor } from "../turn-end-anchors";
import type { Readable } from "../plugin-host/store";
import { PluginToastHost } from "../plugin-host/toasts";
import { createPluginHost } from "../plugin-host";
import { setBuiltinShellActions } from "../plugins/builtin-shell";
import {
  DeckPluginSessionTips,
  buildDeckPluginSessionRowExtensions,
  describeFirstMessageWait,
  PluginHookWaitingBanner,
  type FirstMessageWait,
  type PluginHookWaitBannerProps,
} from "../components/deck-plugin-contributions";
import type { PlanProposalAction } from "../components/message-block";
import PermissionsPanel from "../components/permissions-panel";
import WorktreePanel from "../components/worktree-panel";
import { AutoReviewDenials } from "../components/auto-review";
import {
  FULL_ACCESS_CONFIRMATION,
  parsePermissionArgs,
} from "../permission-args";
import VoiceSessionBar from "../components/voice-session-bar";
import { ContextUsageMeter } from "../components/context-usage-meter";
import { copyTextToClipboard } from "../clipboard";
import VoiceSettings from "../components/voice-settings";
import { getVoiceController } from "../voice/voice-controller";
import {
  audioAttachmentUnavailableReason,
  isAudioDataUrl,
  parseVoiceCommandArgs,
  VOICE_USAGE,
} from "../voice/voice-support";
import NativeDialog from "../components/native-dialog";
import ExtensionDialogs, {
  type ExtensionDialogState,
} from "../components/extension-dialogs";
import ThreadAttachments from "../components/thread-attachments";
import McpAdmin from "../components/mcp-admin";
import OrganizationDialogBody, {
  getOrganizationDialogForCommand,
  getOrganizationDialogTitle,
  isOrganizationDialogKind,
  type OrganizationDialogKind,
} from "../components/organization-dialog";
import OperationalNotices from "../components/operational-notices";
import ConversationCanvas from "../components/conversation-canvas";
import SideChatTabs from "../components/side-chat-tabs";
import { publishCodexRuntimeEvent } from "../codex-runtime-events";
import { useNativeSnapshot } from "../hooks/use-native-snapshot";
import { useThreadWriter } from "../hooks/use-thread-writer";
import { HeldElsewhereNotice } from "../components/held-elsewhere-notice";
import {
  mergeSharedQueueIntoPending,
  sharedQueueItemIdFromPendingId,
  shouldUseSharedQueue,
} from "../shared-message-queue";
import ServiceTierSelect from "../components/service-tier-select";
import { serviceTierOverride } from "../../api/service-tiers";
import {
  lazy,
  memo,
  Suspense,
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
  type ComponentProps,
  type ComponentType,
  type FormEvent as ReactFormEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type {
  DiffGuideSummary,
  DiffGuideStartResponse,
  CodexAppServerEvent,
  CodexQueuedMessage,
  SendCodexMessageInputItem,
  CodexAgentAction,
  CodexAgentWaitConfig,
  CodexCollaborationModeOption,
  CodexConfigDefaultsResponse,
  CodexHomeDescriptor,
  CodexModelOption,
  CodexPermissionSelection,
  CodexReasoningEffort,
  CodexThreadStatusDetails,
  CodexThreadSummary,
  ConversationMessage,
  Session,
  SessionDiffResponse,
  SessionFileContentResponse,
  SessionFileTreeNodesResponse,
  SessionSkillsResponse,
  SessionTerminalRunSummary,
  TerminalSessionRoleSummary,
  TerminalSummary,
  WorkflowDaemonStatusResponse,
  WorkflowDetailResponse,
  WorkflowLogResponse,
  WorkflowSessionLookupResponse,
  WorkflowSessionRole,
  WorkflowSummary,
  WorkflowTaskSummary,
} from "@codex-deck/api";
import {
  Circle,
  CircleDot,
  Search,
  Plus,
  ChevronLeft,
  Send,
  Clock3,
  OctagonX,
  Activity,
  ExternalLink,
} from "lucide-react";
import { reconcilePendingTurnWithThreadState } from "../utils";
import {
  isKnownSessionSelection,
  normalizeSessionSelectionId,
  resolveSessionSelection,
} from "../session-selection";
import { NewSessionPopover } from "../../builtin-plugins/sessions/new-session-popover";
import type SessionListComponent from "../../builtin-plugins/sessions/session-list";
import type { SessionStatusOrigin } from "../../builtin-plugins/sessions/types";
import SessionDeleteDialog, {
  type SessionDeleteMode,
} from "../components/session-delete-dialog";
import SessionView, {
  getConversationActivityDetails,
  type SessionSearchStatus,
  type SessionViewHandle,
} from "../components/session-view";
import {
  DiffGuideViewer,
  DiffSkillInstallDialog,
} from "../components/diff-guide-viewer";
import LatestSessionMessageBox from "../components/latest-session-message-box";
import type { LeftPaneProps } from "../../builtin-plugins/left-pane/left-pane";
import PackagePane from "../plugins/package-pane";
import PluginMainPane from "../plugins/plugin-main-pane";
import RightPaneView from "../../builtin-plugins/right-pane/right-pane";
import type {
  RightPaneMode,
  RightPaneProps,
} from "../../builtin-plugins/right-pane/types";
import type TerminalViewComponent from "../../builtin-plugins/terminal/terminal-view";
import type WorkflowViewComponent from "../../builtin-plugins/workflow/workflow-view";
import CodexHomeSelector, {
  type HomeRunStatus,
} from "../components/codex-home-selector";
import { LlmWorkspace } from "../components/llm-workspace";
import { AgentWorkspace } from "../../builtin-plugins/agents/workspace";
import { useAgentRunStatus } from "../../builtin-plugins/agents/run-status";
import {
  FullscreenToggleButton,
  SessionHeader,
  SessionSearchBar,
  ThemeToggleButton,
} from "../components/session-header";
import { REASONING_EFFORTS } from "../reasoning-efforts";
import { useEventSource } from "../hooks/use-event-source";
import { createPollingSubscription } from "../transport/shared";
import CodexValuePicker, {
  CODEX_VALUE_PICKER_MEASURE_CLASS,
  ModelPicker,
  type CodexValuePickerHandle,
  type CodexValuePickerOption,
} from "../components/codex-value-picker";
import CenteredConfirmDialog from "../components/centered-confirm-dialog";
import {
  getTurnPromptText,
  type ConversationTurnAction,
} from "../conversation-turn-actions";
import ConversationRewindDialog from "../components/conversation-rewind-dialog";
import { requestComposerDraft } from "../composer-draft-requests";
import { PetCompanion, PetPicker } from "../components/pet-companion";
import {
  EMPTY_NEW_SESSION_CWD_STATE,
  clearNewSessionCwdForProjectSelection,
  resolveNewSessionCwdForCreate,
  type NewSessionCwdState,
  setNewSessionCwdFromUserInput,
} from "../new-session-cwd-state";
import { usePageVisibility } from "../hooks/use-page-visibility";
import { useCodexMemories } from "../hooks/use-codex-memories";
import { useIdeContext } from "../hooks/use-ide-context";
import { IdeContextIndicator } from "../components/ide-context-indicator";
import { useCodexPets } from "../hooks/use-codex-pets";
import { useSessionHooksPane } from "../hooks/use-session-hooks-pane";
import {
  getPathBaseName,
  resolveProjectFileLinkTargetFromHref,
} from "../path-utils";
import { getStableSessionIds } from "../session-ids";
import {
  buildStrictTaskCreateApprovalMessage,
  getStrictTaskCreateDirectiveFromMessages,
  getLatestWorkflowCreatePreviewMessage,
  resolveStrictTaskCreateDraft,
  resolveWorkflowChatSessionPlan,
  type StrictTaskCreateImportedDraft,
} from "../workflow-chat-session";
import { areWorkflowCollectionsVisiblyEquivalent } from "../workflow-list";
import {
  buildEmptyWorkflowCreateRequest,
  isValidWorkflowIdForPrompt,
} from "../workflow-create";
import {
  buildWorkflowSkillInstallMessagePrefix,
  getWorkflowSkillAvailability,
  type WorkflowSkillInstallChoice,
} from "../workflow-skill-install";
import { type TerminalSkillInstallChoice } from "../../api/terminal-skill-install";
import type { ConversationStreamBatch } from "../transport";
import {
  resolveSelectedWorkflowSummary,
  resolveWorkflowSelection,
} from "../workflow-selection";
import {
  resolvePaneSlashCommandNavigation,
  resolveRightPaneTarget,
  type CenterViewMode,
  type RightPaneTarget,
} from "../right-pane-routing";
import {
  parseSlashCommandInvocation,
  SESSION_COMPOSER_SLASH_COMMANDS,
  pluginSlashCommands,
  withPluginSlashCommands,
  type SlashCommandDefinition,
} from "../slash-commands";
import { resolveTerminalComposerContinueText } from "../message-composer-actions";
import {
  isNonSteerableTurnError,
  resolveComposerSendRoute,
  type ComposerSendIntent,
} from "../running-turn-send";
import {
  createCodexThread,
  implementCodexPlanInFreshThread,
  deleteWorkflow as deleteWorkflowRequest,
  deleteSession as deleteSessionRequest,
  deleteTerminal as deleteTerminalRequest,
  disconnectRemoteTransport,
  fixDanglingSession,
  getRemoteMachines,
  isRemoteLatencyLoggingEnabled,
  hasSavedRemoteAccount,
  isRemoteAccountAuthenticated,
  getSelectedRemoteMachineId,
  getSessionContext,
  getSessionExists,
  getCodexThreadState,
  getWorkflowSessionRoles as getWorkflowSessionRolesRequest,
  interruptCodexThread,
  addCodexThreadQueueMessage,
  deleteCodexThreadQueueMessage,
  getCodexThreadQueue,
  moveCodexThreadQueueMessage,
  startCodexThreadQueueMessage,
  updateCodexThreadQueueMessage,
  isRemoteTransportEnabled,
  listCodexCollaborationModes,
  listCodexModels,
  fetchCodexModels,
  listCodexHomes,
  getWorkflowBySession as getWorkflowBySessionRequest,
  getWorkflowLog as getWorkflowLogRequest,
  getWorkflowDetail as getWorkflowDetailRequest,
  listWorkflows as listWorkflowsRequest,
  createWorkflow as createWorkflowRequest,
  launchWorkflowTask as launchWorkflowTaskRequest,
  bindWorkflowSession as bindWorkflowSessionRequest,
  sendWorkflowControlMessage as sendWorkflowControlMessageRequest,
  startWorkflowDaemon as startWorkflowDaemonRequest,
  stopWorkflowProcesses as stopWorkflowProcessesRequest,
  stopWorkflowDaemon as stopWorkflowDaemonRequest,
  listActiveTerminals,
  createTerminal,
  loginRemoteWithCredentials,
  refreshRemoteMachines,
  restoreSavedRemoteAccount,
  sendCodexMessage,
  getCodexThreadWriter,
  sendTerminalChatAction as sendTerminalChatActionRequest,
  setSelectedRemoteMachineId,
  setRemoteLatencyLoggingEnabled,
  notifyWorkflowMutation,
  subscribeConversationStream,
  subscribeRemoteTransport,
  subscribeSessionsStream,
  subscribeTerminalsStream,
  subscribeWorkflowDaemonStatusStream,
  subscribeWorkflowDetailStream,
  subscribeWorkflowsStream,
  type RemoteMachineDescription,
  getConversation,
  getCodexConfigDefaults,
  preloadCodexDeckConfig,
  getCodexAgentWaitConfig,
  getSessionFileContent,
  getWorkflowProjectFileContent,
  searchSessionFiles,
  searchSessionContent,
  getSessionFileTreeNodes,
  getWorkflowProjectFileTreeNodes,
  getSessionDiff,
  getWorkflowProjectDiff,
  getSessionTerminalRuns,
  getSessionTerminalRunOutput,
  getSessionSkills,
  getWorkflowProjectSkills,
  setSessionSkillEnabled,
  setWorkflowProjectSkillEnabled,
  cleanSessionBackgroundTerminalRuns,
  claimTerminalWrite as claimTerminalWriteRequest,
  persistTerminalMessageAction as persistTerminalMessageActionRequest,
  releaseTerminalWrite as releaseTerminalWriteRequest,
  sendTerminalInput as sendTerminalInputRequest,
  setCodexThreadName,
  forkCodexThread,
  changeCodexWorkingDirectory,
  getCodexPermissions,
  setCodexPermissions,
  forkCodexThreadAtTurn,
  startDiffGuide,
  getDiffGuides,
  startCodexSideThread,
  compactCodexThread,
  archiveCodexThread,
  listCodexPendingRequests,
  getCodexThreadGoal,
  clearCodexThreadGoal,
  setCodexThreadGoal,
  listCodexAgentThreads,
  sendCodexAgentAction,
  getCodexThreadSummaries,
  bindTerminalSession,
  getTerminalSessionRoles as getTerminalSessionRolesRequest,
} from "../api";
import {
  MAIN_CODEX_HOME_ID,
  codexHomeIdFromHash,
  hrefWithCodexHome,
  isNonCodexOriginId,
  setActiveCodexHomeId,
} from "../codex-home-scope";
import {
  buildAiTerminalRejectionFeedback,
  extractConversationMessageText,
  parseAiTerminalMessage,
  type AiTerminalStepDirective,
} from "../ai-terminal";
import {
  getCollaborationModeRequestValue,
  getEffectiveModelId,
  getEffectiveReasoningEffort,
  getEffortControlLabel,
  getEffortValueLabel,
  getModelControlLabel,
  getModelDisplayName,
  getModelValueLabel,
  mergeCodexModels,
} from "../session-config-utils";
import {
  deriveTerminalEmbeddedMessagesState,
  EMPTY_TERMINAL_EMBEDDED_MESSAGES_STATE,
  type TerminalEmbeddedMessagesState,
} from "../terminal-embedded-messages";
import {
  appendPendingUserMessage,
  consumeConfirmedPendingUserMessages,
  getPendingUserMessage,
  nextQueuedPendingUserMessage,
  markPendingUserMessageSteered,
  movePendingUserMessages,
  removePendingUserMessage,
  updatePendingUserMessageStatus,
  updatePendingUserMessageText,
  type PendingUserMessage,
  type PendingUserMessagesBySession,
} from "../pending-user-messages";
import { replaceSessionId } from "../session-replacement";
import { mergeDisplayConversationMessages } from "../conversation-message-merge";
import { runApprovedAiTerminalStepInTerminal } from "../ai-terminal-runtime";
import {
  applyResolvedTheme,
  getNextThemePreference,
  getSystemPrefersDark,
  persistThemePreference,
  readStoredThemePreference,
  resolveThemePreference,
  THEME_STORAGE_KEY,
  type ThemePreference,
} from "../theme";
import { applyAppearance } from "../appearance";
import { useAppearanceSettings } from "../hooks/use-appearance-settings";
import {
  BROWSER_TITLE_MODE_STORAGE_KEY,
  buildBrowserTitle,
  persistBrowserTitleMode,
  readBrowserTitleMode,
  type BrowserTitleMode,
} from "../browser-title";
import { useThreadReadStates } from "../hooks/use-thread-read-states";
import { useCodexProjects } from "../hooks/use-codex-projects";
import { usePinnedListIds } from "../hooks/use-pinned-list-ids";
import {
  buildTerminalListItem,
  buildWorkflowListItem,
  getProjectsByActivity,
  projectFilterShowing,
} from "../left-pane-list-items";
import { getThreadOrganizationLabel } from "../codex-projects-view";
import { getReadReceipt, resolveSessionReadStatus } from "../thread-read-state";
import {
  getSessionStatusStorageKey,
  getSessionStatus,
  markTrackedSessionReviewed,
  persistTrackedSessionStatuses,
  readTrackedSessionStatuses,
  removeTrackedSessionStatus,
  settleTrackedSession,
  trackSessionRunning,
  type TrackedSessionStatusMap,
} from "../session-status";
import {
  applyPendingRequestChange,
  countPendingRequests,
  getSessionActivityTime,
  withoutBrowserContext,
  type PendingRequestIdsByThread,
} from "../session-list-model";
import {
  createSettleChimeTracker,
  playSessionSettleChime,
} from "../session-settle-chime";
import MessageComposer, {
  type MessageComposerSubmitPayload,
} from "../components/message-composer";
import RemoteAdminApp from "../components/remote-admin-app";
import PasswordField from "../components/password-field";
import { detectMobilePhone } from "../detect-mobile-phone";
import {
  SIDE_PANES_COVER_PAGE_QUERY,
  useMediaQuery,
} from "../hooks/use-media-query";
import {
  resolveVisualViewportOffsets,
  shouldUseTopSafeAreaInset,
} from "../viewport-insets";
import { watchFullscreenOrientation } from "../fullscreen-orientation";
import {
  COMPOSER_TOOLBAR_TOGGLE_WIDTH,
  resolveComposerToolbarLayout,
} from "../composer-toolbar-layout";
import { isBrowserSidePanel } from "../browser-embed";
import { settingsLinkFrom } from "../settings-link";
import {
  loadRemoteBootstrapConfig,
  rawInputIncludesBootstrapPinHints,
  resolveRemoteLoginTarget,
  buildRemoteAdminUrl,
} from "../remote-login";

const ConfigModal = lazy(() => import("../components/config-modal"));
const DeckPluginsDirectory = lazy(
  () => import("../components/deck-plugins-directory"),
);
const MemoriesModal = lazy(() => import("../components/memories-modal"));
const ReviewModal = lazy(() => import("../components/review-modal"));

type LeftPaneComponent = ComponentType<LeftPaneProps<PluginPaneEntry>>;
type RightPaneComponent = ComponentType<RightPaneProps>;
type SessionListProps = ComponentProps<typeof SessionListComponent>;
type TerminalViewProps = ComponentProps<typeof TerminalViewComponent>;
type WorkflowViewProps = ComponentProps<typeof WorkflowViewComponent>;

/** The chat or agent workspace's own list, first in its left pane switcher. */
const WORKSPACE_LIST_KEY = "workspace-list";

interface AgentPaneSession {
  originId: string;
  key: string;
  cwd: string;
  title: string | null;
  /** Bumped when the session changes, to refresh the panes. */
  revision: number;
}
const NOT_LOADED: Readable<boolean> = {
  subscribe: () => () => {},
  getSnapshot: () => false,
};
// One object for every read: useSyncExternalStore needs a stable snapshot.
const EMPTY_SESSION_UI: SessionUiSnapshot = {};
const NO_SESSION_UI: Readable<SessionUiSnapshot> = {
  subscribe: () => () => {},
  getSnapshot: () => EMPTY_SESSION_UI,
};

/**
 * Required built-ins and the built-in left layout, applied before the plugin
 * snapshot arrives so the session list and home selection stay reachable
 * while it loads (or when it fails). The snapshot then keeps or drops them.
 */
function initialBuiltinSnapshot(): PluginReconcileSnapshot {
  return {
    plugins: DECK_BUILTIN_PLUGINS.filter(
      (plugin) =>
        plugin.hasClient &&
        (!plugin.canDisable || plugin.manifest.id === "codex-deck.left-pane"),
    ).map(({ manifest, canDisable, scope }) => ({
      info: {
        id: manifest.id,
        uuid: manifest.uuid,
        name: manifest.name,
        version: manifest.version,
        description: manifest.description,
        source: "builtin",
        scope: scope ?? "home",
        hash: "builtin",
      },
      enabled: true,
      canDisable,
      state: { kind: "activating" },
      provides: [],
      inject: { required: [], optional: [] },
      hasClient: true,
      clientRev: null,
      lastError: null,
      dependencies: [],
      origin: null,
      homes: manifest.homes ?? ["codex", "agent", "chat"],
      disabledHomes: [],
    })),
  };
}

/** A built-in pane or layout rendered with the shell's prop bag. */
function shellComponent<P>(
  entry: { source: string; component: unknown } | null | undefined,
): ComponentType<P> | null {
  return entry?.source === "builtin"
    ? (entry.component as ComponentType<P>)
    : null;
}

/** The `session.turn-end` slot of one ended turn in the conversation. */
const TurnEndSlot = memo(function TurnEndSlot({
  context,
  threadId,
  turnId,
  status,
}: {
  context: DeckContext;
  threadId: string;
} & TurnEndAnchor) {
  const props = useMemo(
    () => ({ threadId, turnId, status }),
    [threadId, turnId, status],
  );
  return <DeckSlot name="session.turn-end" context={context} props={props} />;
});

function PanelLoading() {
  return (
    <div
      className="flex h-full items-center justify-center text-sm text-zinc-500"
      role="status"
    >
      Loading...
    </div>
  );
}

function getWorkflowSessionRoleLabel(
  role: WorkflowSessionRole | null | undefined,
): string | null {
  if (role === "scheduler") {
    return "scheduler";
  }
  if (role === "task") {
    return "flow task";
  }
  if (role === "bound") {
    return "flow chat";
  }
  return null;
}

function getTerminalSessionRoleLabel(
  role: TerminalSessionRoleSummary | null | undefined,
): string | null {
  if (role?.role === "terminal") {
    return "terminal chat";
  }
  return null;
}

function formatWorkflowStopHint(output: string | null | undefined): string {
  const text = output?.trim() ?? "";
  const match = /\bStopped\s+(\d+)\s+process(?:es)?\b/i.exec(text);
  if (match) {
    const count = Number.parseInt(match[1] ?? "", 10);
    if (Number.isFinite(count)) {
      return count === 1
        ? "Stopped 1 daemon process for this workflow."
        : `Stopped ${count} daemon processes for this workflow.`;
    }
  }
  return text || "Stop request sent.";
}

const FIX_DANGLING_WAIT_THRESHOLD_MS = 8_000;
const WAIT_STATE_SETTLE_DELAY_MS = 750;
const MESSAGE_BOX_MIN_HEIGHT = 36;
const MESSAGE_BOX_MAX_HEIGHT = 360;
const MESSAGE_BOX_DEFAULT_HEIGHT = 48;
const LEFT_PANE_MIN_WIDTH = 120;
const LEFT_PANE_MAX_WIDTH = 1200;
const LEFT_PANE_DEFAULT_WIDTH = 320;
const LEFT_PANE_COLLAPSED_WIDTH = 48;
/** Left pane entries the shell renders itself (the session list, Terminal, Workflow). */
const SHELL_LEFT_PANE_KEYS: ReadonlySet<string> = new Set([
  "sessions",
  "terminal",
  "workflow",
]);
const RIGHT_PANE_MIN_WIDTH = 120;
const RIGHT_PANE_MAX_WIDTH = 1400;
const RIGHT_PANE_DEFAULT_WIDTH = 520;
const RIGHT_PANE_COLLAPSED_WIDTH = 40;
const MOBILE_RIGHT_PANE_DEFAULT_RATIO = 0.9;
const MOBILE_RIGHT_PANE_MIN_OPEN_WIDTH = 280;
const PLAN_IMPLEMENTATION_MESSAGE = "Implement the plan.";
const INIT_AGENTS_PROMPT = `Generate a file named AGENTS.md that serves as a contributor guide for this repository.
Your goal is to produce a clear, concise, and well-structured document with descriptive headings and actionable explanations for each section.
Follow the outline below, but adapt as needed - add sections if relevant, and omit those that do not apply to this project.

Document Requirements

- Title the document "Repository Guidelines".
- Use Markdown headings (#, ##, etc.) for structure.
- Keep the document concise. 200-400 words is optimal.
- Keep explanations short, direct, and specific to this repository.
- Provide examples where helpful (commands, directory paths, naming patterns).
- Maintain a professional, instructional tone.

Recommended Sections

Project Structure & Module Organization

- Outline the project structure, including where the source code, tests, and assets are located.

Build, Test, and Development Commands

- List key commands for building, testing, and running locally (e.g., npm test, make build).
- Briefly explain what each command does.

Coding Style & Naming Conventions

- Specify indentation rules, language-specific style preferences, and naming patterns.
- Include any formatting or linting tools used.

Testing Guidelines

- Identify testing frameworks and coverage requirements.
- State test naming conventions and how to run tests.

Commit & Pull Request Guidelines

- Summarize commit message conventions found in the project's Git history.
- Outline pull request requirements (descriptions, linked issues, screenshots, etc.).

(Optional) Add other sections if relevant, such as Security & Configuration Tips, Architecture Overview, or Agent-Specific Instructions.`;
const DEFAULT_MODE_KEY = "default";
const SESSION_MODE_STORAGE_KEY = "codex-deck:session-plan-mode:v1";
const MESSAGE_HISTORY_STORAGE_KEY = "codex-deck:message-history:v1";
const TOKEN_COUNT_FORMATTER = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1,
});
const DAEMON_COMMAND_CONSOLE_LOG_GLOBAL_KEY =
  "__CODEX_DECK_DAEMON_COMMAND_LOG_ENABLED__";

interface CodexDeckDebugWindow extends Window {
  __CODEX_DECK_DAEMON_COMMAND_LOG_ENABLED__?: boolean;
}

function isDaemonCommandConsoleLogEnabled(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  const debugWindow = window as CodexDeckDebugWindow;
  if (
    typeof debugWindow.__CODEX_DECK_DAEMON_COMMAND_LOG_ENABLED__ !== "boolean"
  ) {
    debugWindow.__CODEX_DECK_DAEMON_COMMAND_LOG_ENABLED__ = true;
  }
  return debugWindow.__CODEX_DECK_DAEMON_COMMAND_LOG_ENABLED__ !== false;
}

function workflowHistorySignature(
  at: string | null,
  type: string,
  details: Record<string, unknown>,
): string {
  return `${at || ""}|${type}|${JSON.stringify(details)}`;
}

function daemonCommandText(details: Record<string, unknown>): string {
  const commandSummary = details.commandSummary;
  if (typeof commandSummary === "string" && commandSummary.trim()) {
    return commandSummary.trim();
  }
  const commandType = details.commandType;
  if (commandType === "exec") {
    return "codex exec <prompt>";
  }
  if (commandType === "resume") {
    return "codex resume <session-id> <prompt>";
  }
  return "(unknown command)";
}

type CollaborationModeKey = string;

interface TokenUsageSummary {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

interface PendingTurn {
  sessionId: string;
  turnId: string | null;
}

const EMPTY_PENDING_USER_MESSAGES: PendingUserMessage[] = [];
const EMPTY_SHARED_QUEUE_ITEMS: CodexQueuedMessage[] = [];

interface SideThreadState {
  parentThreadId: string;
  attached?: boolean;
}

interface AgentActivityEntry {
  id: string;
  timestamp: number;
  label: string;
  detail: string | null;
  tone: "info" | "success" | "warning";
}

interface ConnectionFailureNotice {
  sessionId: string;
  turnId: string | null;
  message: string;
  detail: string | null;
  /** Codex is retrying the response; the turn is still running. */
  willRetry: boolean;
  receivedAt: number;
}

interface WorkflowCreateChatSnapshot {
  directive: ReturnType<typeof getStrictTaskCreateDirectiveFromMessages>;
  messages: ConversationMessage[];
}

function getWorkflowCreateTurnLifecycleState(
  messages: ConversationMessage[],
  turnId: string,
): "unknown" | "started" | "completed" {
  const normalizedTurnId = turnId.trim();
  if (!normalizedTurnId) {
    return "unknown";
  }

  let sawStart = false;
  for (const message of messages) {
    if ((message.turnId ?? "").trim() !== normalizedTurnId) {
      continue;
    }
    if (message.type === "task_complete" || message.type === "turn_aborted") {
      return "completed";
    }
    if (message.type === "task_started") {
      sawStart = true;
    }
  }

  return sawStart ? "started" : "unknown";
}

interface ResizeState {
  startY: number;
  startHeight: number;
  pointerId: number;
  pointerType: string;
}

interface PaneResizeState {
  target: "left" | "right";
  startX: number;
  startWidth: number;
  pointerId: number;
}

function createPageClientId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `client-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function createPendingUserMessageId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `pending-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function isSessionUnavailableMessage(message: string): boolean {
  const normalized = message.toLowerCase();
  return (
    normalized.includes("session not found") ||
    normalized.includes("session file not found") ||
    normalized.includes("thread not found") ||
    normalized.includes("unknown thread") ||
    normalized.includes("thread not loaded") ||
    normalized.includes("no rollout found for thread id")
  );
}

function buildWorkflowChatBootstrapMessage(input: {
  workflowId: string;
  projectRoot: string;
  initialUserMessage: string;
  imageCount: number;
}): string {
  const baseMessage = `(Use skill codex-deck-flow) The workflow ID is ${input.workflowId} and the project path is ${input.projectRoot}. Please read the information of the workflow and do not do other things.`;
  const normalizedUserMessage = input.initialUserMessage.trim();
  if (!normalizedUserMessage && input.imageCount === 0) {
    return baseMessage;
  }

  const parts = [baseMessage];
  parts.push(
    "After loading workflow context, treat the next section as the user's first request in this session.",
  );
  if (input.imageCount > 0) {
    parts.push(
      `The user also attached ${input.imageCount} image${input.imageCount === 1 ? "" : "s"} in this same message. Use them as context for the first request.`,
    );
  }
  if (normalizedUserMessage) {
    parts.push(
      `User first request:\n<user-request>\n${normalizedUserMessage}\n</user-request>`,
    );
  }

  return parts.join("\n\n");
}

function extractMessageText(message: ConversationMessage): string {
  const content = message.message?.content;
  if (typeof content === "string") {
    return content.trim();
  }
  if (!Array.isArray(content)) {
    return "";
  }

  const textParts = content.flatMap((block) => {
    if (block?.type !== "text" || typeof block.text !== "string") {
      return [];
    }
    const text = block.text.trim();
    return text ? [text] : [];
  });
  return textParts.join("\n").trim();
}

function buildWorkflowCreateTasksJson(tasks: WorkflowTaskSummary[]): string {
  return JSON.stringify(
    tasks.map((task) => ({
      id: task.id,
      name: task.name,
      prompt: task.prompt,
      dependsOn: task.dependsOn,
      ...(task.branchName ? { branchName: task.branchName } : {}),
    })),
    null,
    2,
  );
}

function getThreadSummaryDisplay(thread: CodexThreadSummary): string {
  const name = thread.name?.trim();
  if (name) {
    return name;
  }

  const preview = withoutBrowserContext(thread.preview);
  if (preview) {
    return preview;
  }

  return "(no prompt text)";
}

function normalizeThreadUpdatedAt(updatedAt: number | null): number {
  if (typeof updatedAt !== "number" || !Number.isFinite(updatedAt)) {
    return Date.now();
  }
  return updatedAt >= 1e12 ? updatedAt : updatedAt * 1000;
}

function getSessionLastUserMessageAt(session: Session): number {
  return session.lastUserMessageAt ?? session.timestamp;
}

function toSessionFromThreadSummary(thread: CodexThreadSummary): Session {
  const project = thread.cwd.trim();
  const timestamp = normalizeThreadUpdatedAt(thread.updatedAt);
  return {
    id: thread.threadId,
    display: getThreadSummaryDisplay(thread),
    createdAt: timestamp,
    lastUserMessageAt: timestamp,
    timestamp,
    project,
    projectName: project ? getPathBaseName(project) : "",
  };
}

function formatThreadStatus(status: CodexThreadSummary["status"]): string {
  switch (status) {
    case "active":
      return "active";
    case "idle":
      return "idle";
    case "systemError":
      return "system error";
    case "notLoaded":
      return "not loaded";
    default:
      return "unknown";
  }
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function homeScopedStorageKey(baseKey: string, homeId: string): string {
  return homeId === MAIN_CODEX_HOME_ID
    ? baseKey
    : `${baseKey}:${encodeURIComponent(homeId)}`;
}

function loadMessageHistoryMap(
  homeId = MAIN_CODEX_HOME_ID,
): Record<string, string[]> {
  if (typeof window === "undefined") {
    return {};
  }

  try {
    const raw = window.localStorage.getItem(
      homeScopedStorageKey(MESSAGE_HISTORY_STORAGE_KEY, homeId),
    );
    if (!raw) {
      return {};
    }

    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }

    const result: Record<string, string[]> = {};
    for (const [sessionId, entries] of Object.entries(parsed)) {
      if (!Array.isArray(entries)) {
        continue;
      }

      const normalized = entries
        .filter((entry): entry is string => typeof entry === "string")
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0);
      result[sessionId] = normalized;
    }
    return result;
  } catch {
    return {};
  }
}

function persistMessageHistoryMap(
  value: Record<string, string[]>,
  homeId = MAIN_CODEX_HOME_ID,
): void {
  if (typeof window === "undefined") {
    return;
  }

  try {
    window.localStorage.setItem(
      homeScopedStorageKey(MESSAGE_HISTORY_STORAGE_KEY, homeId),
      JSON.stringify(value),
    );
  } catch {
    // Ignore storage write errors (private mode, quota, etc.)
  }
}

function loadSessionModeMap(
  homeId = MAIN_CODEX_HOME_ID,
): Record<string, CollaborationModeKey> {
  if (typeof window === "undefined") {
    return {};
  }

  try {
    const raw = window.sessionStorage.getItem(
      homeScopedStorageKey(SESSION_MODE_STORAGE_KEY, homeId),
    );
    if (!raw) {
      return {};
    }

    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }

    const result: Record<string, CollaborationModeKey> = {};
    for (const [sessionId, modeValue] of Object.entries(parsed)) {
      if (typeof modeValue === "string") {
        const normalizedMode = modeValue.trim();
        if (normalizedMode) {
          result[sessionId] = normalizedMode;
        }
      }
    }
    return result;
  } catch {
    return {};
  }
}

function persistSessionModeMap(
  value: Record<string, CollaborationModeKey>,
  homeId = MAIN_CODEX_HOME_ID,
): void {
  if (typeof window === "undefined") {
    return;
  }

  try {
    window.sessionStorage.setItem(
      homeScopedStorageKey(SESSION_MODE_STORAGE_KEY, homeId),
      JSON.stringify(value),
    );
  } catch {
    // Ignore storage write errors (private mode, quota, etc.)
  }
}

export default function CodexDeckApp() {
  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    const root = document.documentElement;
    let animationFrameId: number | null = null;
    const settleTimeoutIds = new Set<number>();
    const SETTLE_DELAYS_MS = [120, 320];

    const syncViewportMetrics = () => {
      animationFrameId = null;
      const viewport = window.visualViewport;
      const layoutViewportHeight = window.innerHeight;
      const viewportOffsets = resolveVisualViewportOffsets({
        layoutHeight: layoutViewportHeight,
        visualHeight: viewport ? viewport.height : layoutViewportHeight,
        visualOffsetTop: viewport ? viewport.offsetTop : 0,
      });

      if (Number.isFinite(layoutViewportHeight) && layoutViewportHeight > 0) {
        root.style.setProperty(
          "--app-viewport-height",
          `${Math.round(layoutViewportHeight)}px`,
        );
      }

      root.style.setProperty(
        "--app-viewport-offset-top",
        `${Math.round(viewportOffsets.top)}px`,
      );
      root.style.setProperty(
        "--app-viewport-offset-bottom",
        `${Math.round(viewportOffsets.bottom)}px`,
      );

      const useTopSafeAreaInset = shouldUseTopSafeAreaInset({
        userAgent: window.navigator.userAgent || "",
        edgeToEdgeDisplay:
          Boolean(document.fullscreenElement) ||
          (window.navigator as Navigator & { standalone?: boolean })
            .standalone === true ||
          (typeof window.matchMedia === "function" &&
            window.matchMedia(
              "(display-mode: standalone), (display-mode: fullscreen), (display-mode: minimal-ui)",
            ).matches),
        innerHeight: layoutViewportHeight,
        screenHeight: window.screen?.height ?? 0,
      });
      if (useTopSafeAreaInset) {
        root.removeAttribute("data-ignore-top-safe-area");
      } else {
        root.setAttribute("data-ignore-top-safe-area", "");
      }
    };

    const scheduleViewportSync = () => {
      if (animationFrameId !== null) {
        return;
      }
      animationFrameId = window.requestAnimationFrame(syncViewportMetrics);
    };

    const scheduleViewportSyncWithSettling = () => {
      scheduleViewportSync();
      for (const delayMs of SETTLE_DELAYS_MS) {
        const timeoutId = window.setTimeout(() => {
          settleTimeoutIds.delete(timeoutId);
          scheduleViewportSync();
        }, delayMs);
        settleTimeoutIds.add(timeoutId);
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        scheduleViewportSyncWithSettling();
      }
    };

    scheduleViewportSyncWithSettling();
    window.addEventListener("resize", scheduleViewportSyncWithSettling);
    window.addEventListener(
      "orientationchange",
      scheduleViewportSyncWithSettling,
    );
    window.addEventListener("focus", scheduleViewportSyncWithSettling);
    window.addEventListener("pageshow", scheduleViewportSyncWithSettling);
    document.addEventListener("focusin", scheduleViewportSyncWithSettling);
    document.addEventListener("focusout", scheduleViewportSyncWithSettling);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.visualViewport?.addEventListener("resize", scheduleViewportSync);
    window.visualViewport?.addEventListener("scroll", scheduleViewportSync);
    document.addEventListener("fullscreenchange", scheduleViewportSync);

    return () => {
      if (animationFrameId !== null) {
        window.cancelAnimationFrame(animationFrameId);
      }
      for (const timeoutId of settleTimeoutIds) {
        window.clearTimeout(timeoutId);
      }
      settleTimeoutIds.clear();
      window.removeEventListener("resize", scheduleViewportSyncWithSettling);
      window.removeEventListener(
        "orientationchange",
        scheduleViewportSyncWithSettling,
      );
      window.removeEventListener("focus", scheduleViewportSyncWithSettling);
      window.removeEventListener("pageshow", scheduleViewportSyncWithSettling);
      document.removeEventListener("focusin", scheduleViewportSyncWithSettling);
      document.removeEventListener(
        "focusout",
        scheduleViewportSyncWithSettling,
      );
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.visualViewport?.removeEventListener(
        "resize",
        scheduleViewportSync,
      );
      window.visualViewport?.removeEventListener(
        "scroll",
        scheduleViewportSync,
      );
      document.removeEventListener("fullscreenchange", scheduleViewportSync);
    };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    return watchFullscreenOrientation({
      document,
      orientation: window.screen?.orientation,
      now: () => performance.now(),
    });
  }, []);

  const remoteBootstrap = useMemo(() => loadRemoteBootstrapConfig(), []);
  const isAdminRoute = useMemo(() => {
    if (typeof window === "undefined") {
      return false;
    }
    return window.location.pathname.startsWith("/admin");
  }, []);
  const [themePreference, setThemePreference] = useState<ThemePreference>(() =>
    typeof window === "undefined"
      ? "system"
      : readStoredThemePreference(window.localStorage),
  );
  const [browserTitleMode, setBrowserTitleMode] = useState<BrowserTitleMode>(
    () =>
      typeof window === "undefined"
        ? "app"
        : readBrowserTitleMode(window.localStorage),
  );
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() =>
    getSystemPrefersDark(),
  );
  const resolvedTheme = useMemo(
    () => resolveThemePreference(themePreference, systemPrefersDark),
    [systemPrefersDark, themePreference],
  );

  useEffect(() => {
    applyResolvedTheme(resolvedTheme);
  }, [resolvedTheme]);

  // Text size, accent, code font, width and motion (Settings → Appearance).
  const { settings: appearanceSettings } = useAppearanceSettings();
  useEffect(() => {
    applyAppearance(appearanceSettings);
  }, [appearanceSettings]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    persistThemePreference(window.localStorage, themePreference);
  }, [themePreference]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    persistBrowserTitleMode(window.localStorage, browserTitleMode);
  }, [browserTitleMode]);

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }

    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    const handleThemeMediaChange = (
      event?: MediaQueryListEvent | MediaQueryList,
    ) => {
      setSystemPrefersDark(event ? event.matches : mediaQuery.matches);
    };

    handleThemeMediaChange(mediaQuery);
    if (typeof mediaQuery.addEventListener === "function") {
      mediaQuery.addEventListener("change", handleThemeMediaChange);
      return () => {
        mediaQuery.removeEventListener("change", handleThemeMediaChange);
      };
    }

    mediaQuery.addListener(handleThemeMediaChange);
    return () => {
      mediaQuery.removeListener(handleThemeMediaChange);
    };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    const handleStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== THEME_STORAGE_KEY) {
        return;
      }
      setThemePreference(readStoredThemePreference(window.localStorage));
    };

    window.addEventListener("storage", handleStorage);
    return () => {
      window.removeEventListener("storage", handleStorage);
    };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    const handleStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== BROWSER_TITLE_MODE_STORAGE_KEY) {
        return;
      }
      setBrowserTitleMode(readBrowserTitleMode(window.localStorage));
    };

    window.addEventListener("storage", handleStorage);
    return () => {
      window.removeEventListener("storage", handleStorage);
    };
  }, []);

  const handleToggleTheme = useCallback(() => {
    setThemePreference((currentPreference) =>
      getNextThemePreference(currentPreference, systemPrefersDark),
    );
  }, [systemPrefersDark]);

  if (isAdminRoute) {
    return (
      <RemoteAdminApp
        serverUrl={
          remoteBootstrap.serverUrl ||
          (typeof window !== "undefined" ? window.location.origin : "")
        }
      />
    );
  }

  const [connectionMode, setConnectionMode] = useState<"local" | "remote">(
    remoteBootstrap.enabled ? "remote" : "local",
  );
  const [remoteServerUrl, setRemoteServerUrl] = useState(
    remoteBootstrap.serverUrl,
  );
  const [remoteUsername, setRemoteUsername] = useState("");
  const [remotePassword, setRemotePassword] = useState("");
  const [connectingRemote, setConnectingRemote] = useState(false);
  const [restoringRemoteLogin, setRestoringRemoteLogin] = useState(false);
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const [remoteAutoRestoreServerUrl, setRemoteAutoRestoreServerUrl] = useState<
    string | null
  >(null);
  const [remoteMachines, setRemoteMachines] = useState<
    RemoteMachineDescription[]
  >([]);
  const [selectedRemoteMachine, setSelectedRemoteMachine] = useState<
    string | null
  >(null);
  const [codexHomes, setCodexHomes] = useState<CodexHomeDescriptor[]>([]);
  // The Agents built-in runs in the main home (its agents are in the list).
  const [agentsEnabled, setAgentsEnabled] = useState(false);
  // The address names the home (`/#work`), so a reload stays in it. An
  // unknown or unavailable one falls back to the main home once the list of
  // homes has loaded.
  const [initialCodexHomeId] = useState(() => {
    const homeId = codexHomeIdFromHash(window.location.hash);
    setActiveCodexHomeId(homeId);
    return homeId;
  });
  const [selectedCodexHomeId, setSelectedCodexHomeId] =
    useState(initialCodexHomeId);
  const [codexHomesLoading, setCodexHomesLoading] = useState(true);
  const [codexHomesError, setCodexHomesError] = useState<string | null>(null);
  const [remoteLatencyLoggingEnabled, setRemoteLatencyLoggingEnabledState] =
    useState<boolean>(() => isRemoteLatencyLoggingEnabled());

  const [sessions, setSessions] = useState<Session[]>([]);
  const projects = useMemo(
    () =>
      [
        ...new Set(sessions.map((session) => session.project).filter(Boolean)),
      ].sort(),
    [sessions],
  );
  const [selectedProject, setSelectedProject] = useState<string | null>(null);
  const [selectedSession, setSelectedSession] = useState<string | null>(null);
  const [terminals, setTerminals] = useState<TerminalSummary[]>([]);
  const [selectedTerminalProject, setSelectedTerminalProject] = useState<
    string | null
  >(null);
  const [pendingTerminalSelectionId, setPendingTerminalSelectionId] = useState<
    string | null
  >(null);
  const [selectedTerminalId, setSelectedTerminalId] = useState<string | null>(
    null,
  );
  const [workflows, setWorkflows] = useState<WorkflowSummary[]>([]);
  const [selectedWorkflowProject, setSelectedWorkflowProject] = useState<
    string | null
  >(null);
  const [selectedWorkflowKey, setSelectedWorkflowKey] = useState<string | null>(
    null,
  );
  const [pendingWorkflowSelectionKey, setPendingWorkflowSelectionKey] =
    useState<string | null>(null);
  const [selectedWorkflowTaskId, setSelectedWorkflowTaskId] = useState<
    string | null
  >(null);
  const [selectedSessionWorkflowMatch, setSelectedSessionWorkflowMatch] =
    useState<WorkflowSessionLookupResponse | null>(null);
  const [sessionWorkflowRolesById, setSessionWorkflowRolesById] = useState<
    Record<string, WorkflowSessionRole | null>
  >({});
  const [sessionTerminalRolesById, setSessionTerminalRolesById] = useState<
    Record<string, TerminalSessionRoleSummary | null>
  >({});
  const [diffGuidesBySession, setDiffGuidesBySession] = useState<
    Record<string, DiffGuideSummary>
  >({});
  const [diffGuideViewerSessionId, setDiffGuideViewerSessionId] = useState<
    string | null
  >(null);
  const [diffSkillInstallProject, setDiffSkillInstallProject] = useState<
    string | null
  >(null);
  const diffSkillInstallResolveRef = useRef<
    ((choice: "local" | "global" | "cancel") => void) | null
  >(null);
  const diffStartBusyRef = useRef(false);
  const diffStartRequestRef = useRef<{
    sourceSessionId: string;
    prompt: string;
    requestId: string;
  } | null>(null);
  const [workflowDetail, setWorkflowDetail] =
    useState<WorkflowDetailResponse | null>(null);
  const [workflowDetailLoading, setWorkflowDetailLoading] = useState(false);
  const [workflowDetailError, setWorkflowDetailError] = useState<string | null>(
    null,
  );
  const [workflowLog, setWorkflowLog] = useState<WorkflowLogResponse | null>(
    null,
  );
  const [workflowLogLoading, setWorkflowLogLoading] = useState(false);
  const [workflowLogError, setWorkflowLogError] = useState<string | null>(null);
  const [workflowDaemonStatus, setWorkflowDaemonStatus] =
    useState<WorkflowDaemonStatusResponse | null>(null);
  const [workflowActionBusy, setWorkflowActionBusy] = useState(false);
  const [workflowActionLabel, setWorkflowActionLabel] = useState<string | null>(
    null,
  );
  const [workflowActionResultLabel, setWorkflowActionResultLabel] = useState<
    string | null
  >(null);
  const [workflowActionResultOutput, setWorkflowActionResultOutput] = useState<
    string | null
  >(null);
  const [workflowStopHint, setWorkflowStopHint] = useState<string | null>(null);
  const [showWorkflowCreateModal, setShowWorkflowCreateModal] = useState(false);
  const [workflowSkillInstallPrompt, setWorkflowSkillInstallPrompt] = useState<{
    projectRoot: string;
  } | null>(null);
  const [terminalSkillInstallPrompt, setTerminalSkillInstallPrompt] = useState<{
    projectRoot: string;
  } | null>(null);
  const [terminalBindingBusy, setTerminalBindingBusy] = useState(false);
  const [workflowIdPromptDraft, setWorkflowIdPromptDraft] = useState("");
  const [workflowCreateProjectRoot, setWorkflowCreateProjectRoot] =
    useState("");
  const [workflowCreateTitle, setWorkflowCreateTitle] = useState("");
  const [workflowCreateRequest, setWorkflowCreateRequest] = useState("");
  const [workflowCreateId, setWorkflowCreateId] = useState("");
  const [workflowCreateTargetBranch, setWorkflowCreateTargetBranch] =
    useState("");
  const [workflowCreateTaskCount, setWorkflowCreateTaskCount] = useState("1");
  const [workflowCreateMaxParallel, setWorkflowCreateMaxParallel] =
    useState("1");
  const [workflowCreateTasksJson, setWorkflowCreateTasksJson] = useState("");
  const [workflowCreateSequential, setWorkflowCreateSequential] =
    useState(false);
  const [workflowCreateMode, setWorkflowCreateMode] = useState<
    "chat" | "manual"
  >("chat");
  const [workflowCreateChatSessionId, setWorkflowCreateChatSessionId] =
    useState<string | null>(null);
  const [workflowCreateChatProjectRoot, setWorkflowCreateChatProjectRoot] =
    useState("");
  const [workflowCreateChatInput, setWorkflowCreateChatInput] = useState("");
  const [workflowCreateWaitingDotCount, setWorkflowCreateWaitingDotCount] =
    useState(0);
  const [
    workflowCreateChatPreviewMessage,
    setWorkflowCreateChatPreviewMessage,
  ] = useState<ConversationMessage | null>(null);
  const [workflowCreateChatPendingTurnId, setWorkflowCreateChatPendingTurnId] =
    useState<string | null>(null);
  const [workflowCreateImportedDraft, setWorkflowCreateImportedDraft] =
    useState<StrictTaskCreateImportedDraft | null>(null);
  const [workflowLatestSessionPreview, setWorkflowLatestSessionPreview] =
    useState<{
      sessionId: string | null;
      message: ConversationMessage | null;
    }>({
      sessionId: null,
      message: null,
    });
  const [
    workflowLatestSessionPreviewLoading,
    setWorkflowLatestSessionPreviewLoading,
  ] = useState(false);
  const [terminalEmbeddedMessages, setTerminalEmbeddedMessages] =
    useState<TerminalEmbeddedMessagesState>(
      EMPTY_TERMINAL_EMBEDDED_MESSAGES_STATE,
    );
  const [terminalEmbeddedMessagesLoading, setTerminalEmbeddedMessagesLoading] =
    useState(false);
  const terminalEmbeddedRawMessagesRef = useRef<ConversationMessage[]>([]);
  const [centerView, setCenterView] = useState<CenterViewMode>("session");
  const [conversationViewMode, setConversationViewMode] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingTerminals, setLoadingTerminals] = useState(true);
  const [loadingWorkflows, setLoadingWorkflows] = useState(true);
  const [isMobilePhone, setIsMobilePhone] = useState(false);
  // On a phone, or below the width where the side panes cover the whole page,
  // only one side pane shows at a time and picking something in the left pane
  // closes it.
  const narrowViewport = useMediaQuery(SIDE_PANES_COVER_PAGE_QUERY);
  const sidePanesCoverPage = isMobilePhone || narrowViewport;
  // In the browser side panel the conversation gets the narrow width first.
  const [sidebarCollapsed, setSidebarCollapsed] = useState(isBrowserSidePanel);
  const [leftPaneWidth, setLeftPaneWidth] = useState(LEFT_PANE_DEFAULT_WIDTH);
  const [diffPaneCollapsed, setDiffPaneCollapsed] = useState(true);
  const [rightPaneWidth, setRightPaneWidth] = useState(
    RIGHT_PANE_DEFAULT_WIDTH,
  );
  const [selectedPaneMode, setSelectedPaneMode] =
    useState<RightPaneMode>("home");
  const [secondaryPaneMode, setSecondaryPaneMode] =
    useState<RightPaneMode | null>(null);
  const [sessionDiff, setSessionDiff] = useState<SessionDiffResponse | null>(
    null,
  );
  const [sessionFileTreeNodes, setSessionFileTreeNodes] =
    useState<SessionFileTreeNodesResponse | null>(null);
  const [sessionFileTreeLoadingMore, setSessionFileTreeLoadingMore] =
    useState(false);
  const [fileTreeRefreshVersion, setFileTreeRefreshVersion] = useState(0);
  const [sessionFileContent, setSessionFileContent] =
    useState<SessionFileContentResponse | null>(null);
  const [selectedDiffFilePath, setSelectedDiffFilePath] = useState<
    string | null
  >(null);
  const [loadingSessionDiff, setLoadingSessionDiff] = useState(false);
  const [sessionDiffError, setSessionDiffError] = useState<string | null>(null);
  const [terminalRuns, setTerminalRuns] = useState<SessionTerminalRunSummary[]>(
    [],
  );
  const [loadingTerminalRuns, setLoadingTerminalRuns] = useState(false);
  const [terminalRunsError, setTerminalRunsError] = useState<string | null>(
    null,
  );
  const [selectedTerminalRunId, setSelectedTerminalRunId] = useState<
    string | null
  >(null);
  const [terminalRunOutput, setTerminalRunOutput] = useState("");
  const [loadingTerminalRunOutput, setLoadingTerminalRunOutput] =
    useState(false);
  const [terminalRunOutputError, setTerminalRunOutputError] = useState<
    string | null
  >(null);
  const [terminalRunOutputIsRunning, setTerminalRunOutputIsRunning] =
    useState(false);
  const [terminalRunsRefreshVersion, setTerminalRunsRefreshVersion] =
    useState(0);
  const [sessionSkills, setSessionSkills] =
    useState<SessionSkillsResponse | null>(null);
  const [loadingSessionSkills, setLoadingSessionSkills] = useState(false);
  const [sessionSkillsError, setSessionSkillsError] = useState<string | null>(
    null,
  );
  const [selectedSkillPath, setSelectedSkillPath] = useState<string | null>(
    null,
  );
  const [updatingSkillPath, setUpdatingSkillPath] = useState<string | null>(
    null,
  );
  const [skillsRefreshVersion, setSkillsRefreshVersion] = useState(0);
  const [loadingSessionFileContent, setLoadingSessionFileContent] =
    useState(false);
  const [sessionFileContentError, setSessionFileContentError] = useState<
    string | null
  >(null);
  const [selectedFileContentPage, setSelectedFileContentPage] = useState(1);
  const [selectedFileTargetLine, setSelectedFileTargetLine] = useState<
    number | null
  >(null);
  const [fileLinkOpenVersion, setFileLinkOpenVersion] = useState(0);
  const [copied, setCopied] = useState(false);
  const [conversationSearchOpen, setConversationSearchOpen] = useState(false);
  const [conversationSearchQuery, setConversationSearchQuery] = useState("");
  const [conversationSearchStatus, setConversationSearchStatus] =
    useState<SessionSearchStatus>({
      totalMatches: 0,
      activeMatchIndex: null,
    });
  const [models, setModels] = useState<CodexModelOption[]>([]);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [configDefaults, setConfigDefaults] =
    useState<CodexConfigDefaultsResponse>({
      model: null,
      reasoningEffort: null,
      planModeReasoningEffort: null,
    });
  const [collaborationModes, setCollaborationModes] = useState<
    CodexCollaborationModeOption[]
  >([]);
  const [sessionModeById, setSessionModeById] = useState<
    Record<string, CollaborationModeKey>
  >(() => loadSessionModeMap(initialCodexHomeId));
  const [selectedModeKey, setSelectedModeKey] =
    useState<CollaborationModeKey>(DEFAULT_MODE_KEY);
  const [selectedModelId, setSelectedModelId] = useState("");
  const [selectedServiceTier, setSelectedServiceTier] = useState("");
  const [selectedEffort, setSelectedEffort] = useState<
    CodexReasoningEffort | ""
  >("");
  const [messageHistoryBySession, setMessageHistoryBySession] = useState<
    Record<string, string[]>
  >(() => loadMessageHistoryMap(initialCodexHomeId));
  const [pendingUserMessagesBySession, setPendingUserMessagesBySession] =
    useState<Record<string, PendingUserMessage[]>>({});
  const [newSessionCwdState, setNewSessionCwdState] =
    useState<NewSessionCwdState>(EMPTY_NEW_SESSION_CWD_STATE);
  const [sendingMessage, setSendingMessage] = useState(false);
  const [firstMessageHookWaitBySession, setFirstMessageHookWaitBySession] =
    useState<Record<string, FirstMessageWait>>({});
  const [stoppingTurn, setStoppingTurn] = useState(false);
  const [pendingTurn, setPendingTurn] = useState<PendingTurn | null>(null);
  const [trackedSessionStatuses, setTrackedSessionStatuses] =
    useState<TrackedSessionStatusMap>(() =>
      readTrackedSessionStatuses(undefined, initialCodexHomeId),
    );
  const [pinnedSessionIds, handleToggleSessionPin] = usePinnedListIds(
    "session",
    selectedCodexHomeId,
  );
  const [pinnedTerminalIds, handleToggleTerminalPin] = usePinnedListIds(
    "terminal",
    selectedCodexHomeId,
  );
  const [pinnedWorkflowKeys, handleToggleWorkflowPin] = usePinnedListIds(
    "workflow",
    selectedCodexHomeId,
  );
  const [pendingRequestIdsByThread, setPendingRequestIdsByThread] =
    useState<PendingRequestIdsByThread>({});
  const [connectionFailureNotice, setConnectionFailureNotice] =
    useState<ConnectionFailureNotice | null>(null);
  const [creatingSession, setCreatingSession] = useState(false);
  // The collapsed rail asks the sidebar's New session popover to open when it
  // has no folder to start a session in.
  const [newSessionPromptRequested, setNewSessionPromptRequested] =
    useState(false);
  const handleNewSessionPromptHandled = useCallback(
    () => setNewSessionPromptRequested(false),
    [],
  );
  const [interactionError, setInteractionError] = useState<string | null>(null);
  const [commandNotice, setCommandNotice] = useState<string | null>(null);
  const [railCollapsedByDefault, setRailCollapsedByDefault] = useState(true);
  const [threadNameOverrides, setThreadNameOverrides] = useState<
    Record<string, string>
  >({});
  const sideThreadsById = useMemo<Record<string, SideThreadState>>(() => {
    const sideThreads: Record<string, SideThreadState> = {};
    for (const session of sessions) {
      if (session.origin?.kind === "side") {
        sideThreads[session.id] = {
          parentThreadId: session.origin.parentSessionId,
          attached: session.origin.attached,
        };
      }
    }
    return sideThreads;
  }, [sessions]);
  const [fixingDangling, setFixingDangling] = useState(false);
  const [showFixDanglingConfirm, setShowFixDanglingConfirm] = useState(false);
  const [fixDanglingTargetSessionId, setFixDanglingTargetSessionId] = useState<
    string | null
  >(null);
  const [waitSilenceStartedAt, setWaitSilenceStartedAt] = useState<
    number | null
  >(null);
  const [showFixDangling, setShowFixDangling] = useState(false);
  const [sessionDeleteMode, setSessionDeleteMode] =
    useState<SessionDeleteMode>(null);
  const deletingSession = sessionDeleteMode !== null;
  const [deleteSessionTargetId, setDeleteSessionTargetId] = useState<
    string | null
  >(null);
  const [workflowDeleteMode, setWorkflowDeleteMode] = useState<
    "workflow" | "workflow-and-sessions" | null
  >(null);
  const [deleteWorkflowTargetId, setDeleteWorkflowTargetId] = useState<
    string | null
  >(null);
  const newSessionCwd = newSessionCwdState.value;
  const [terminalDeleteMode, setTerminalDeleteMode] = useState<
    "terminal" | "terminal-and-session" | null
  >(null);
  const [deleteTerminalTargetId, setDeleteTerminalTargetId] = useState<
    string | null
  >(null);
  const [messageBoxHeight, setMessageBoxHeight] = useState(
    MESSAGE_BOX_DEFAULT_HEIGHT,
  );
  const [contextLeftPercent, setContextLeftPercent] = useState<number | null>(
    null,
  );
  const [contextUsedTokens, setContextUsedTokens] = useState<number | null>(
    null,
  );
  const [contextModelWindow, setContextModelWindow] = useState<number | null>(
    null,
  );
  const isPageVisible = usePageVisibility();
  const remoteAuthenticated = isRemoteAccountAuthenticated();
  const remoteConnected = isRemoteTransportEnabled();
  const remoteLoginBusy = connectingRemote || restoringRemoteLogin;
  const deletingWorkflow = workflowDeleteMode !== null;
  const deletingTerminal = terminalDeleteMode !== null;
  const remoteLoginTarget = useMemo(
    () => resolveRemoteLoginTarget(remoteServerUrl, remoteBootstrap),
    [remoteBootstrap, remoteServerUrl],
  );
  const resolvedRemoteServerUrl = remoteLoginTarget.serverUrl;
  const remoteTrustPins = remoteLoginTarget.pins;
  const connectionReady = connectionMode === "local" || remoteConnected;
  const selectedProvider = codexHomes.find(
    (home) => home.kind === "llm" && home.id === selectedCodexHomeId,
  );
  // An agent over ACP (the Agents built-in) and one of its homes.
  const selectedAgentOrigin = codexHomes.find(
    (home) => home.kind === "agent" && home.id === selectedCodexHomeId,
  );
  // A chat provider or an agent: a workspace of its own, without Codex.
  const nonCodexOrigin = selectedProvider ?? selectedAgentOrigin;
  // Plugins declare the kinds of home they serve (plugin.json `homes`).
  const homeKind: PluginHomeKind = selectedProvider
    ? "chat"
    : selectedAgentOrigin
      ? "agent"
      : "codex";
  // Another app has the shown Codex session open (a send or Start here was
  // refused): its composer takes no input until a retry opens it here.
  const selectedThreadWriter = useThreadWriter(
    selectedSession,
    !nonCodexOrigin && centerView === "session",
  );
  const refreshThreadWriterRef = useRef(selectedThreadWriter.refresh);
  refreshThreadWriterRef.current = selectedThreadWriter.refresh;
  const agentRunStatus = useAgentRunStatus(
    selectedAgentOrigin?.agentId ?? null,
    connectionReady && isPageVisible,
  );
  // The agent session open in the agent workspace: the right pane's Files
  // and Git panes show its project folder.
  const [agentPaneSession, setAgentPaneSession] =
    useState<AgentPaneSession | null>(null);
  const agentPaneSessionForOrigin =
    selectedAgentOrigin && agentPaneSession?.originId === selectedAgentOrigin.id
      ? agentPaneSession
      : null;
  // The conversation open in the chat workspace; plugins name it
  // `llm:<provider>/<conversation>`, as the `bridge` service does.
  const [chatPaneSession, setChatPaneSession] = useState<{
    originId: string;
    conversationId: string;
  } | null>(null);
  const chatThreadId =
    selectedProvider && chatPaneSession?.originId === selectedProvider.id
      ? `${selectedProvider.id}/${chatPaneSession.conversationId}`
      : null;
  const apiReady = connectionReady && !isNonCodexOriginId(selectedCodexHomeId);
  const configScopeKey = JSON.stringify([
    connectionMode,
    remoteConnected,
    resolvedRemoteServerUrl,
    selectedRemoteMachine,
  ]);
  useEffect(() => {
    if (apiReady) {
      preloadCodexDeckConfig();
    }
  }, [apiReady, configScopeKey]);
  const threadReadStates = useThreadReadStates(
    apiReady,
    selectedCodexHomeId,
    sessions,
  );
  const [visibleProjectThreadIds, setVisibleProjectThreadIds] = useState<
    string[]
  >([]);
  const codexProjects = useCodexProjects(
    apiReady,
    selectedCodexHomeId,
    visibleProjectThreadIds,
  );
  const [contextRefreshVersion, setContextRefreshVersion] = useState(0);
  const [isTouchResizeOverlayVisible, setIsTouchResizeOverlayVisible] =
    useState(false);
  const [isToolbarCompact, setIsToolbarCompact] = useState(false);
  const [isToolbarControlsExpanded, setIsToolbarControlsExpanded] =
    useState(false);
  // On narrow composers the voice/audio/image/translate buttons move from
  // beside Send into the "Show controls" panel (this element).
  const [isComposerActionsCompact, setIsComposerActionsCompact] =
    useState(false);
  const [composerOverflowTarget, setComposerOverflowTarget] =
    useState<HTMLDivElement | null>(null);
  const composerActionsFullWidthRef = useRef(0);
  const [showCollabModePicker, setShowCollabModePicker] = useState(false);
  const [reviewDialog, setReviewDialog] = useState<{
    threadId: string;
    instructions: string;
  } | null>(null);
  // One plugin registry per Codex home and connection. It applies the
  // built-in and package client modules and holds what they registered.
  const pluginConnection = remoteConnected ? "remote" : "local";
  const [pluginRegistry, setPluginRegistry] =
    useState<PluginClientRegistry | null>(null);
  // Agent homes and chat providers use the main home's plugins: its process
  // runs the agents and bridges their sessions.
  const pluginRegistryHomeId = nonCodexOrigin
    ? MAIN_CODEX_HOME_ID
    : apiReady
      ? selectedCodexHomeId
      : null;
  useEffect(() => {
    if (!pluginRegistryHomeId) return;
    const registry = createPluginHost({
      homeId: pluginRegistryHomeId,
      connection: pluginConnection,
    });
    void registry.reconcile(initialBuiltinSnapshot(), builtinClientModules);
    void registry.start(builtinClientModules);
    setPluginRegistry(registry);
    return () => {
      setPluginRegistry((current) => (current === registry ? null : current));
      void registry.dispose();
    };
  }, [pluginRegistryHomeId, configScopeKey, pluginConnection]);
  const pluginSnapshotLoaded = useReadable(
    pluginRegistry?.snapshotLoaded ?? NOT_LOADED,
  );
  const deckContext = useDeckContext(pluginRegistry);
  const renderTurnEnd = useCallback(
    (turn: TurnEndAnchor) =>
      deckContext && selectedSession ? (
        <TurnEndSlot
          context={deckContext}
          threadId={selectedSession}
          turnId={turn.turnId}
          status={turn.status}
        />
      ) : null,
    [deckContext, selectedSession],
  );
  const pluginDisplayName = useCallback(
    (pluginId: string) => pluginRegistry?.pluginName(pluginId) ?? pluginId,
    [pluginRegistry],
  );
  // Only plugins that serve this kind of home show their panes, commands
  // and views here.
  const pluginClients = usePluginClients(pluginRegistry);
  const servedPlugins = useMemo(
    () =>
      new Set(
        pluginClients
          .filter((client) => client.serves.includes(homeKind))
          .map((client) => client.id),
      ),
    [pluginClients, homeKind],
  );
  const registeredLeftEntries = usePaneEntries("left", pluginRegistry);
  const leftEntries = useMemo(
    () =>
      registeredLeftEntries.filter((entry) =>
        servedPlugins.has(entry.pluginId),
      ),
    [registeredLeftEntries, servedPlugins],
  );
  const registeredRightEntries = usePaneEntries("right", pluginRegistry);
  const rightEntries = useMemo(
    () =>
      registeredRightEntries.filter((entry) =>
        servedPlugins.has(entry.pluginId),
      ),
    [registeredRightEntries, servedPlugins],
  );
  const leftLayout = useLayout("left", pluginRegistry);
  const rightLayout = useLayout("right", pluginRegistry);
  const LeftPane = shellComponent<LeftPaneProps<PluginPaneEntry>>(
    leftLayout,
  ) as LeftPaneComponent | null;
  const RightPane: RightPaneComponent | null = nonCodexOrigin
    ? RightPaneView
    : shellComponent<RightPaneProps>(rightLayout);
  const SessionListView = shellComponent<SessionListProps>(
    leftEntries.find((entry) => entry.key === "sessions"),
  );
  const TerminalView = shellComponent<TerminalViewProps>(
    leftEntries.find((entry) => entry.key === "terminal"),
  );
  const WorkflowView = shellComponent<WorkflowViewProps>(
    leftEntries.find((entry) => entry.key === "workflow"),
  );
  const registeredPluginCommands = useCommands(pluginRegistry);
  const pluginCommands = useMemo(
    () =>
      registeredPluginCommands.filter((command) =>
        servedPlugins.has(command.pluginId),
      ),
    [registeredPluginCommands, servedPlugins],
  );
  const agentPluginCommands = useMemo(
    () =>
      pluginCommands.map((command) => ({
        name: command.name,
        description: command.description,
        supportsInlineArgs: command.supportsInlineArgs,
        run: async (args: string) => {
          const context = pluginRegistry?.context.getSnapshot();
          if (!context) return false;
          await command.run({
            args: args.trim(),
            context: {
              ...context,
              threadId: agentPaneSessionForOrigin?.key ?? null,
              cwd: agentPaneSessionForOrigin?.cwd ?? null,
            },
          });
          return true;
        },
      })),
    [agentPaneSessionForOrigin, pluginCommands, pluginRegistry],
  );
  const pluginViews = useViews(pluginRegistry);
  const sessionToggles = useSessionToggles(pluginRegistry);
  const sessionUi = useReadable(pluginRegistry?.sessionUi ?? NO_SESSION_UI);
  const [leftPluginKey, setLeftPluginKey] = useState<string | null>(null);
  const leftPluginEntry = leftEntries.find(
    (entry) =>
      entry.key === leftPluginKey && !SHELL_LEFT_PANE_KEYS.has(entry.key),
  );
  // A left pane with a main view shows it in the center while it is open.
  // Each one stays mounted after it is first shown, so it keeps its state.
  const pluginMainEntry = leftPluginEntry?.main ? leftPluginEntry : null;
  const [mountedMainKeys, setMountedMainKeys] = useState<readonly string[]>([]);
  const pluginMainKey = pluginMainEntry?.key ?? null;
  useEffect(() => {
    if (pluginMainKey)
      setMountedMainKeys((keys) =>
        keys.includes(pluginMainKey) ? keys : [...keys, pluginMainKey],
      );
  }, [pluginMainKey]);
  const terminalEnabled = leftEntries.some((entry) => entry.key === "terminal");
  const workflowEnabled = leftEntries.some((entry) => entry.key === "workflow");
  const filesEnabled =
    !!RightPane && rightEntries.some((entry) => entry.key === "files");
  useEffect(() => {
    if (!pluginSnapshotLoaded) return;
    if (
      (centerView === "terminal" && !terminalEnabled) ||
      (centerView === "workflow" && !workflowEnabled)
    )
      setCenterView("session");
    if (leftPluginKey && !leftPluginEntry) setLeftPluginKey(null);
    if (!rightLayout && !nonCodexOrigin) setDiffPaneCollapsed(true);
    if (!RightPane) setSecondaryPaneMode(null);
    if (
      selectedPaneMode !== "home" &&
      (!RightPane || !rightEntries.some((e) => e.key === selectedPaneMode))
    )
      setSelectedPaneMode("home");
  }, [
    pluginSnapshotLoaded,
    centerView,
    terminalEnabled,
    workflowEnabled,
    leftPluginKey,
    leftPluginEntry,
    rightLayout,
    nonCodexOrigin,
    RightPane,
    selectedPaneMode,
    rightEntries,
  ]);
  // A plugin view (ctx.views) open as a dialog, by its registry key.
  const [pluginDialog, setPluginDialog] = useState<{
    key: string;
    args?: string;
  } | null>(null);
  const closePluginDialog = useCallback(() => setPluginDialog(null), []);
  const pluginDialogEntry = pluginDialog
    ? pluginViews.find((view) => view.key === pluginDialog.key)
    : undefined;
  const sessionSlashCommands = useMemo(
    () =>
      withPluginSlashCommands(
        SESSION_COMPOSER_SLASH_COMMANDS,
        pluginSlashCommands(pluginCommands),
      ),
    [pluginCommands],
  );
  useEffect(() => {
    // The view's plugin was disabled or unloaded.
    if (
      !nonCodexOrigin &&
      pluginDialog &&
      pluginSnapshotLoaded &&
      !pluginDialogEntry
    )
      setPluginDialog(null);
  }, [pluginDialog, pluginDialogEntry, pluginSnapshotLoaded, nonCodexOrigin]);
  const [nativeDialog, setNativeDialog] = useState<{
    kind: "mcp" | "voice-settings" | OrganizationDialogKind;
    model?: string | null;
    filename?: string;
    threadId: string | null;
  } | null>(null);
  const closeNativeDialog = useCallback(() => setNativeDialog(null), []);
  const [extensionDialog, setExtensionDialog] =
    useState<ExtensionDialogState | null>(null);
  const closeExtensionDialog = useCallback(() => setExtensionDialog(null), []);
  // Permissions, auto-review, and worktree dialogs (kept apart from nativeDialog).
  const [workspaceDialog, setWorkspaceDialog] = useState<{
    kind: "permissions" | "approve" | "worktree";
    threadId: string;
    cwd?: string | null;
  } | null>(null);
  const closeWorkspaceDialog = useCallback(() => setWorkspaceDialog(null), []);
  const [attachmentsThreadId, setAttachmentsThreadId] = useState<string | null>(
    null,
  );
  const closeAttachmentsDialog = useCallback(
    () => setAttachmentsThreadId(null),
    [],
  );
  const [showStatusModal, setShowStatusModal] = useState(false);
  const [configModalAction, setConfigModalAction] = useState<
    "settings" | "add-home" | "add-provider" | "agents" | "add-agent" | null
  >(null);
  const showConfigModal = configModalAction !== null;
  // A plugin settings page to open with the modal (ctx.navigate.settings).
  const [configPluginPage, setConfigPluginPage] = useState<string | null>(null);
  const [hasOpenedConfigModal, setHasOpenedConfigModal] = useState(false);
  useEffect(() => {
    if (showConfigModal) setHasOpenedConfigModal(true);
  }, [showConfigModal]);
  const [showRenameModal, setShowRenameModal] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const [renamingSession, setRenamingSession] = useState(false);
  const [showAgentPicker, setShowAgentPicker] = useState(false);
  const [showWorkflowDangerConfirm, setShowWorkflowDangerConfirm] = useState<{
    action: "merge-apply" | "daemon-stop";
    title: string;
    message: string;
    onConfirm: () => void;
  } | null>(null);
  const [loadingAgentThreads, setLoadingAgentThreads] = useState(false);
  const [agentThreadsError, setAgentThreadsError] = useState<string | null>(
    null,
  );
  const [agentThreads, setAgentThreads] = useState<CodexThreadSummary[]>([]);
  const [agentPickerRootThreadId, setAgentPickerRootThreadId] = useState<
    string | null
  >(null);
  const [selectedAgentThreadId, setSelectedAgentThreadId] = useState<
    string | null
  >(null);
  const [threadSummaryById, setThreadSummaryById] = useState<
    Map<string, CodexThreadSummary>
  >(() => new Map());
  const [agentActivityByThreadId, setAgentActivityByThreadId] = useState<
    Map<string, AgentActivityEntry[]>
  >(() => new Map());
  const [agentActionDraft, setAgentActionDraft] = useState("");
  const [agentWaitTimeoutMs, setAgentWaitTimeoutMs] = useState("30000");
  const [agentWaitConfig, setAgentWaitConfig] = useState<CodexAgentWaitConfig>({
    minTimeoutMs: 10_000,
    maxTimeoutMs: 3_600_000,
    defaultTimeoutMs: 30_000,
  });
  const [agentActionBusy, setAgentActionBusy] =
    useState<CodexAgentAction | null>(null);
  const [statusTokenUsage, setStatusTokenUsage] =
    useState<TokenUsageSummary | null>(null);
  const [threadStatusDetails, setThreadStatusDetails] =
    useState<CodexThreadStatusDetails | null>(null);
  const waitSuppressSessionsRef = useRef<Set<string>>(new Set());
  const workflowCreateChatPollTimeoutRef = useRef<number | null>(null);
  const workflowCreateChatPollResolveRef = useRef<(() => void) | null>(null);
  const workflowCreateChatAbortRequestedRef = useRef(false);
  const workflowCreateChatRequestIdRef = useRef(0);
  const workflowCreateChatActiveSessionIdRef = useRef<string | null>(null);
  const workflowSkillInstallPromptResolveRef = useRef<
    ((choice: WorkflowSkillInstallChoice) => void) | null
  >(null);
  const terminalSkillInstallPromptResolveRef = useRef<
    ((choice: TerminalSkillInstallChoice) => void) | null
  >(null);
  const resizeStateRef = useRef<ResizeState | null>(null);
  const paneResizeStateRef = useRef<PaneResizeState | null>(null);
  const leftPaneWidthRef = useRef(leftPaneWidth);
  const rightPaneWidthRef = useRef(rightPaneWidth);
  const sidebarCollapsedRef = useRef(sidebarCollapsed);
  const diffPaneCollapsedRef = useRef(diffPaneCollapsed);
  const pendingFilePathLinkTargetRef = useRef<string | null>(null);
  const resizeScrollLockRef = useRef<{
    bodyTouchAction: string;
    bodyOverflow: string;
    bodyOverscrollBehavior: string;
    htmlTouchAction: string;
    htmlOverflow: string;
    htmlOverscrollBehavior: string;
  } | null>(null);
  const sessionSelectionRequestIdRef = useRef(0);
  const activeWaitSessionRef = useRef<string | null>(null);
  const pendingTurnRef = useRef<PendingTurn | null>(null);
  const connectionFailureNoticeRef = useRef<ConnectionFailureNotice | null>(
    null,
  );
  const toolbarWidthRef = useRef<HTMLDivElement | null>(null);
  const toolbarMeasureRef = useRef<HTMLDivElement | null>(null);
  const modelSelectRef = useRef<CodexValuePickerHandle | null>(null);
  const compactModelSelectRef = useRef<CodexValuePickerHandle | null>(null);
  const sessionListSearchInputRef = useRef<HTMLInputElement | null>(null);
  const conversationSearchInputRef = useRef<HTMLInputElement | null>(null);
  const sessionViewRef = useRef<SessionViewHandle | null>(null);
  const commandNoticeTimeoutRef = useRef<number | null>(null);
  const modelFetchRequestIdRef = useRef(0);
  const waitStateSyncTimeoutRef = useRef<number | null>(null);
  const pageClientIdRef = useRef(createPageClientId());
  const confirmedComposerUserMessageCountBySessionRef = useRef<
    Record<string, number>
  >({});
  const pendingUserMessagesBySessionRef = useRef<PendingUserMessagesBySession>(
    {},
  );
  const pendingSendOptionsByIdRef = useRef<
    Map<
      string,
      {
        modeOverride?: CollaborationModeKey;
        cwdOverride?: string | null;
      }
    >
  >(new Map());
  const queueAutosendSuppressSessionsRef = useRef<Set<string>>(new Set());
  const queueDrainInFlightSessionsRef = useRef<Set<string>>(new Set());
  const freshSessionIdsRef = useRef<Set<string>>(new Set());
  const firstMessageHookDoneSessionsRef = useRef<Set<string>>(new Set());
  const firstMessageHookControlBySessionRef = useRef<
    Map<
      string,
      {
        action: "skip" | "cancel" | null;
        jobId: string | null;
        homeId: string;
        wake: () => void;
      }
    >
  >(new Map());
  const ignoredPendingConfirmationCountBySessionRef = useRef<
    Record<string, number>
  >({});
  const lastPageVisibilityRef = useRef(isPageVisible);
  const settleChimeTrackerRef = useRef(createSettleChimeTracker());
  const workflowLogRequestIdRef = useRef(0);
  const daemonCommandHistoryLoggedRef = useRef<Map<string, Set<string>>>(
    new Map(),
  );
  const codexHomeGenerationRef = useRef(0);

  const trackWebManagedSessionTurn = useCallback(
    (sessionId: string, turnId?: string | null) => {
      if (document.visibilityState === "visible") {
        settleChimeTrackerRef.current.noteRunning(sessionId);
      }
      setTrackedSessionStatuses((current) =>
        trackSessionRunning(current, sessionId, turnId),
      );
    },
    [],
  );

  const hideConversationSearch = useCallback(() => {
    setConversationSearchOpen(false);
  }, []);

  const resetConversationSearch = useCallback(() => {
    setConversationSearchOpen(false);
    setConversationSearchQuery("");
    setConversationSearchStatus({
      totalMatches: 0,
      activeMatchIndex: null,
    });
  }, []);

  useEffect(() => {
    resetConversationSearch();
  }, [centerView, resetConversationSearch, selectedSession]);

  useEffect(() => {
    if (!conversationSearchOpen) {
      return;
    }

    const animationFrameId = requestAnimationFrame(() => {
      conversationSearchInputRef.current?.focus();
      conversationSearchInputRef.current?.select();
    });

    return () => {
      cancelAnimationFrame(animationFrameId);
    };
  }, [conversationSearchOpen]);

  const handleNavigateConversationSearch = useCallback(
    (direction: "previous" | "next") => {
      sessionViewRef.current?.navigateConversationSearchMatch(direction);
    },
    [],
  );

  const handleToggleConversationSearch = useCallback(() => {
    setConversationSearchOpen((current) => !current);
  }, []);

  useEffect(() => {
    const previousVisibility = lastPageVisibilityRef.current;
    if (previousVisibility === isPageVisible) {
      return;
    }

    lastPageVisibilityRef.current = isPageVisible;
    if (!isPageVisible) {
      // Sessions that settle while hidden must stay silent, even after the
      // page becomes visible again.
      settleChimeTrackerRef.current.clear();
    }
    console.log(
      `[codex-deck] page became ${isPageVisible ? "visible" : "invisible"}`,
    );
  }, [isPageVisible]);

  useEffect(() => {
    return subscribeRemoteTransport(() => {
      setRemoteMachines(getRemoteMachines());
      setSelectedRemoteMachine(getSelectedRemoteMachineId());
      setRemoteLatencyLoggingEnabledState(isRemoteLatencyLoggingEnabled());
    });
  }, []);

  useEffect(() => {
    if (!remoteAuthenticated) {
      return;
    }
    void refreshRemoteMachines()
      .then((machines) => {
        setRemoteMachines(machines);
        setSelectedRemoteMachine(getSelectedRemoteMachineId());
      })
      .catch((error) => {
        console.error(error);
      });
  }, [remoteAuthenticated]);

  useEffect(() => {
    setRemoteAutoRestoreServerUrl(null);
  }, [remoteServerUrl]);

  const resetHomeBrowsingState = useCallback((homeId: string) => {
    const normalizedHomeId = homeId.trim() || MAIN_CODEX_HOME_ID;
    codexHomeGenerationRef.current += 1;
    setActiveCodexHomeId(normalizedHomeId);
    setSelectedCodexHomeId(normalizedHomeId);
    setSessions([]);
    setSelectedProject(null);
    setSelectedSession(null);
    setTerminals([]);
    setSelectedTerminalProject(null);
    setSelectedTerminalId(null);
    setPendingTerminalSelectionId(null);
    setLeftPluginKey(null);
    setSelectedPaneMode("home");
    setWorkflows([]);
    setSelectedWorkflowProject(null);
    setSelectedWorkflowKey(null);
    setPendingWorkflowSelectionKey(null);
    setSelectedWorkflowTaskId(null);
    setSelectedSessionWorkflowMatch(null);
    setWorkflowDetail(null);
    setWorkflowDetailLoading(false);
    setWorkflowDetailError(null);
    setWorkflowLog(null);
    setWorkflowLogLoading(false);
    setWorkflowLogError(null);
    setWorkflowDaemonStatus(null);
    setWorkflowActionBusy(false);
    setWorkflowActionLabel(null);
    setWorkflowActionResultLabel(null);
    setWorkflowActionResultOutput(null);
    setWorkflowStopHint(null);
    setShowWorkflowCreateModal(false);
    setWorkflowSkillInstallPrompt(null);
    setTerminalSkillInstallPrompt(null);
    setTerminalBindingBusy(false);
    setWorkflowIdPromptDraft("");
    setWorkflowCreateProjectRoot("");
    setWorkflowCreateTitle("");
    setWorkflowCreateRequest("");
    setWorkflowCreateId("");
    setWorkflowCreateTargetBranch("");
    setWorkflowCreateTaskCount("1");
    setWorkflowCreateMaxParallel("1");
    setWorkflowCreateTasksJson("");
    setWorkflowCreateSequential(false);
    setWorkflowCreateMode("chat");
    setWorkflowCreateChatSessionId(null);
    setWorkflowCreateChatProjectRoot("");
    setWorkflowCreateChatInput("");
    setWorkflowCreateWaitingDotCount(0);
    setWorkflowCreateChatPreviewMessage(null);
    setWorkflowCreateChatPendingTurnId(null);
    setWorkflowCreateImportedDraft(null);
    setWorkflowLatestSessionPreview({ sessionId: null, message: null });
    setWorkflowLatestSessionPreviewLoading(false);
    setSessionWorkflowRolesById({});
    setSessionTerminalRolesById({});
    setDiffGuidesBySession({});
    setDiffGuideViewerSessionId(null);
    setDiffSkillInstallProject(null);
    diffSkillInstallResolveRef.current?.("cancel");
    diffSkillInstallResolveRef.current = null;
    diffStartRequestRef.current = null;
    setTerminalEmbeddedMessages(EMPTY_TERMINAL_EMBEDDED_MESSAGES_STATE);
    setTerminalEmbeddedMessagesLoading(false);
    terminalEmbeddedRawMessagesRef.current = [];
    setSessionDiff(null);
    setSessionFileTreeNodes(null);
    setSessionFileTreeLoadingMore(false);
    setSessionFileContent(null);
    setSelectedDiffFilePath(null);
    setLoadingSessionDiff(false);
    setSessionDiffError(null);
    setLoadingSessionFileContent(false);
    setSessionFileContentError(null);
    setSelectedFileContentPage(1);
    setSelectedFileTargetLine(null);
    setTerminalRuns([]);
    setLoadingTerminalRuns(false);
    setTerminalRunsError(null);
    setSelectedTerminalRunId(null);
    setTerminalRunOutput("");
    setLoadingTerminalRunOutput(false);
    setTerminalRunOutputError(null);
    setTerminalRunOutputIsRunning(false);
    setSessionSkills(null);
    setLoadingSessionSkills(false);
    setSessionSkillsError(null);
    setSelectedSkillPath(null);
    setUpdatingSkillPath(null);
    setModels([]);
    setCollaborationModes([]);
    setConfigDefaults({
      model: null,
      reasoningEffort: null,
      planModeReasoningEffort: null,
    });
    setSelectedModeKey(DEFAULT_MODE_KEY);
    setSelectedModelId("");
    setSelectedEffort("");
    setSessionModeById(loadSessionModeMap(normalizedHomeId));
    setMessageHistoryBySession(loadMessageHistoryMap(normalizedHomeId));
    setTrackedSessionStatuses(
      readTrackedSessionStatuses(undefined, normalizedHomeId),
    );
    setPendingRequestIdsByThread({});
    setNewSessionCwdState(EMPTY_NEW_SESSION_CWD_STATE);
    setPendingUserMessagesBySession({});
    pendingUserMessagesBySessionRef.current = {};
    for (const control of firstMessageHookControlBySessionRef.current.values()) {
      control.action = "cancel";
      if (control.jobId) {
        void createPluginApi(control.homeId)
          .cancelFirstMessage(control.jobId)
          .catch(() => {});
      }
      control.wake();
    }
    firstMessageHookControlBySessionRef.current.clear();
    freshSessionIdsRef.current.clear();
    firstMessageHookDoneSessionsRef.current.clear();
    setFirstMessageHookWaitBySession({});
    setSendingMessage(false);
    setStoppingTurn(false);
    setCreatingSession(false);
    setConnectionFailureNotice(null);
    connectionFailureNoticeRef.current = null;
    setCommandNotice(null);
    setThreadNameOverrides({});
    setFixingDangling(false);
    setShowFixDanglingConfirm(false);
    setFixDanglingTargetSessionId(null);
    setWaitSilenceStartedAt(null);
    setShowFixDangling(false);
    setSessionDeleteMode(null);
    setDeleteSessionTargetId(null);
    setWorkflowDeleteMode(null);
    setDeleteWorkflowTargetId(null);
    setTerminalDeleteMode(null);
    setDeleteTerminalTargetId(null);
    setShowCollabModePicker(false);
    setNativeDialog(null);
    setPluginDialog(null);
    setExtensionDialog(null);
    setWorkspaceDialog(null);
    setAttachmentsThreadId(null);
    setReviewDialog(null);
    setShowStatusModal(false);
    setConfigModalAction(null);
    setShowRenameModal(false);
    setRenameDraft("");
    setRenamingSession(false);
    setShowAgentPicker(false);
    setShowWorkflowDangerConfirm(null);
    setLoadingAgentThreads(false);
    setAgentThreadsError(null);
    setAgentThreads([]);
    setAgentPickerRootThreadId(null);
    setSelectedAgentThreadId(null);
    setThreadSummaryById(new Map());
    setAgentActivityByThreadId(new Map());
    setAgentActionDraft("");
    setAgentActionBusy(null);
    pendingSendOptionsByIdRef.current.clear();
    waitSuppressSessionsRef.current.clear();
    queueAutosendSuppressSessionsRef.current.clear();
    queueDrainInFlightSessionsRef.current.clear();
    confirmedComposerUserMessageCountBySessionRef.current = {};
    ignoredPendingConfirmationCountBySessionRef.current = {};
    activeWaitSessionRef.current = null;
    sessionSelectionRequestIdRef.current += 1;
    workflowLogRequestIdRef.current += 1;
    daemonCommandHistoryLoggedRef.current.clear();
    pendingFilePathLinkTargetRef.current = null;
    settleChimeTrackerRef.current.clear();
    workflowCreateChatAbortRequestedRef.current = true;
    workflowCreateChatRequestIdRef.current += 1;
    workflowCreateChatActiveSessionIdRef.current = null;
    if (workflowCreateChatPollTimeoutRef.current !== null) {
      window.clearTimeout(workflowCreateChatPollTimeoutRef.current);
      workflowCreateChatPollTimeoutRef.current = null;
    }
    workflowCreateChatPollResolveRef.current?.();
    workflowCreateChatPollResolveRef.current = null;
    workflowSkillInstallPromptResolveRef.current?.("cancel");
    workflowSkillInstallPromptResolveRef.current = null;
    terminalSkillInstallPromptResolveRef.current?.("cancel");
    terminalSkillInstallPromptResolveRef.current = null;
    setPendingTurn(null);
    pendingTurnRef.current = null;
    setThreadStatusDetails(null);
    setStatusTokenUsage(null);
    setContextLeftPercent(null);
    setContextUsedTokens(null);
    setContextModelWindow(null);
    setInteractionError(null);
    setCenterView("session");
    setLoading(true);
    setLoadingTerminals(true);
    setLoadingWorkflows(true);
  }, []);

  const resetRemoteBrowsingState = useCallback(() => {
    resetHomeBrowsingState(MAIN_CODEX_HOME_ID);
  }, [resetHomeBrowsingState]);

  const refreshOrigins = useCallback(async () => {
    const generation = codexHomeGenerationRef.current;
    try {
      const response = await listCodexHomes();
      if (generation !== codexHomeGenerationRef.current) return;
      setCodexHomes(response.homes);
      setAgentsEnabled(response.agents === true);
      if (
        !response.homes.some(
          (home) => home.id === selectedCodexHomeId && home.available,
        )
      ) {
        resetHomeBrowsingState(response.mainHomeId);
      }
    } catch {
      // Keep the last catalog while the connection recovers.
    }
  }, [selectedCodexHomeId, resetHomeBrowsingState]);
  const watchOrigins =
    connectionReady &&
    isPageVisible &&
    (showConfigModal || isNonCodexOriginId(selectedCodexHomeId));
  useEventSource("/api/codex-homes/providers/stream", {
    enabled: watchOrigins && !remoteConnected,
    events: [
      { eventName: "change", onMessage: refreshOrigins },
      { eventName: "heartbeat", onMessage: () => {} },
    ],
  });
  useEffect(() => {
    if (watchOrigins && remoteConnected)
      return createPollingSubscription(refreshOrigins, 3000);
  }, [watchOrigins, remoteConnected, refreshOrigins, configScopeKey]);

  useEffect(() => {
    if (!connectionReady) {
      setCodexHomes([]);
      setCodexHomesLoading(false);
      return;
    }

    let cancelled = false;
    const generation = codexHomeGenerationRef.current;
    setCodexHomesLoading(true);
    setCodexHomesError(null);
    void listCodexHomes()
      .then((response) => {
        if (cancelled || codexHomeGenerationRef.current !== generation) {
          return;
        }
        setCodexHomes(response.homes);
        setAgentsEnabled(response.agents === true);
        const selectedHome = response.homes.find(
          (home) => home.id === selectedCodexHomeId,
        );
        if (!selectedHome?.available) {
          resetHomeBrowsingState(response.mainHomeId || MAIN_CODEX_HOME_ID);
        }
      })
      .catch((error) => {
        if (cancelled || codexHomeGenerationRef.current !== generation) {
          return;
        }
        setCodexHomesError(
          error instanceof Error ? error.message : String(error),
        );
        setCodexHomes([]);
      })
      .finally(() => {
        if (!cancelled) {
          setCodexHomesLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    connectionReady,
    connectionMode,
    resetHomeBrowsingState,
    selectedCodexHomeId,
    selectedRemoteMachine,
  ]);

  const handleSelectCodexHome = useCallback(
    (homeId: string) => {
      const target = codexHomes.find((home) => home.id === homeId);
      if (!target?.available || target.id === selectedCodexHomeId) {
        return;
      }
      resetHomeBrowsingState(target.id);
    },
    [codexHomes, resetHomeBrowsingState, selectedCodexHomeId],
  );

  // Keep the address naming the selected home. It replaces the history entry,
  // so switching homes does not fill the back button.
  useEffect(() => {
    const href = hrefWithCodexHome(window.location.href, selectedCodexHomeId);
    if (href !== window.location.href)
      window.history.replaceState(window.history.state, "", href);
  }, [selectedCodexHomeId]);
  // An address edited by hand (or a followed `#home` link) switches the home;
  // one that names no available home is put back.
  useEffect(() => {
    const handleHashChange = () => {
      const homeId = codexHomeIdFromHash(window.location.hash);
      if (homeId === selectedCodexHomeId) return;
      if (codexHomes.some((home) => home.id === homeId && home.available)) {
        resetHomeBrowsingState(homeId);
        return;
      }
      window.history.replaceState(
        window.history.state,
        "",
        hrefWithCodexHome(window.location.href, selectedCodexHomeId),
      );
    };
    window.addEventListener("hashchange", handleHashChange);
    return () => window.removeEventListener("hashchange", handleHashChange);
  }, [codexHomes, resetHomeBrowsingState, selectedCodexHomeId]);

  useEffect(() => {
    if (
      connectionMode !== "remote" ||
      remoteAuthenticated ||
      remoteLoginBusy ||
      resolvedRemoteServerUrl.trim().length === 0 ||
      !hasSavedRemoteAccount(resolvedRemoteServerUrl) ||
      remoteAutoRestoreServerUrl === resolvedRemoteServerUrl
    ) {
      return;
    }

    let cancelled = false;
    setRemoteAutoRestoreServerUrl(resolvedRemoteServerUrl);
    setRestoringRemoteLogin(true);
    setRemoteError(null);
    setInteractionError(null);

    void restoreSavedRemoteAccount(resolvedRemoteServerUrl, remoteTrustPins)
      .then((machines) => {
        if (cancelled || !machines) {
          return;
        }
        setRemoteMachines(machines);
        setSelectedRemoteMachine(getSelectedRemoteMachineId());
        // A restored login comes back to the machine it had, so the home the
        // address names is still the one to show.
        resetHomeBrowsingState(codexHomeIdFromHash(window.location.hash));
      })
      .catch((error) => {
        if (cancelled) {
          return;
        }
        const message = error instanceof Error ? error.message : String(error);
        setRemoteError(message);
        setInteractionError(message);
      })
      .finally(() => {
        if (!cancelled) {
          setRestoringRemoteLogin(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    connectionMode,
    remoteAuthenticated,
    remoteLoginBusy,
    remoteAutoRestoreServerUrl,
    resolvedRemoteServerUrl,
    remoteTrustPins,
    resetHomeBrowsingState,
  ]);

  const showCommandNoticeForDuration = useCallback(
    (message: string, durationMs: number = 2000) => {
      setCommandNotice(message);
      if (commandNoticeTimeoutRef.current !== null) {
        window.clearTimeout(commandNoticeTimeoutRef.current);
      }
      commandNoticeTimeoutRef.current = window.setTimeout(() => {
        setCommandNotice(null);
        commandNoticeTimeoutRef.current = null;
      }, durationMs);
    },
    [],
  );

  const {
    pets,
    currentPetId,
    loadingPets,
    petsError,
    showPetPicker,
    setShowPetPicker,
    refreshPets,
    selectPet,
    activePet,
  } = useCodexPets({
    apiReady,
    homeId: selectedCodexHomeId,
    onError: (message) => setInteractionError(message || null),
    onNotice: showCommandNoticeForDuration,
  });

  const handleLoginRemote = useCallback(async () => {
    if (connectingRemote) {
      return;
    }
    const isFirstLoginToServer =
      resolvedRemoteServerUrl.trim().length > 0 &&
      !hasSavedRemoteAccount(resolvedRemoteServerUrl);
    const hasRealmPin = remoteTrustPins.realmId !== null;
    const hasOpaqueServerKeyPin =
      remoteTrustPins.opaqueServerPublicKey !== null;
    const hasBootstrapPinHintsInRawInput =
      rawInputIncludesBootstrapPinHints(remoteServerUrl);
    const needsTofuConfirm =
      isFirstLoginToServer &&
      !hasRealmPin &&
      !hasOpaqueServerKeyPin &&
      !hasBootstrapPinHintsInRawInput;
    if (needsTofuConfirm) {
      const confirmed =
        typeof window === "undefined"
          ? true
          : window.confirm(
              "First login is using TOFU (no pinned Realm ID / OPAQUE Server Key).\n\nA fake server could be trusted on first contact.\n\nContinue anyway?",
            );
      if (!confirmed) {
        return;
      }
    }

    setConnectingRemote(true);
    setRemoteError(null);
    setInteractionError(null);

    try {
      const machines = await loginRemoteWithCredentials(
        resolvedRemoteServerUrl,
        remoteUsername,
        remotePassword,
        remoteTrustPins,
      );
      setConnectionMode("remote");
      setRemoteAutoRestoreServerUrl(resolvedRemoteServerUrl);
      setRemoteMachines(machines);
      setSelectedRemoteMachine(getSelectedRemoteMachineId());
      setRemotePassword("");
      resetRemoteBrowsingState();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setRemoteError(message);
      setInteractionError(message);
    } finally {
      setConnectingRemote(false);
    }
  }, [
    connectingRemote,
    remotePassword,
    resolvedRemoteServerUrl,
    remoteTrustPins,
    remoteUsername,
    resetRemoteBrowsingState,
  ]);

  const handleRemoteLoginSubmit = useCallback(
    (event: ReactFormEvent) => {
      event.preventDefault();
      void handleLoginRemote();
    },
    [handleLoginRemote],
  );

  const handleDisconnectRemote = useCallback(async () => {
    await disconnectRemoteTransport();
    setRemoteMachines([]);
    setSelectedRemoteMachine(null);
    setRemotePassword("");
    setRemoteAutoRestoreServerUrl(null);
    setRemoteError(null);
    setInteractionError(null);
    setConnectionMode("remote");
    resetRemoteBrowsingState();
  }, [resetRemoteBrowsingState]);

  const handleChooseRemoteMachine = useCallback((machineId: string | null) => {
    setSelectedRemoteMachineId(machineId);
    setSelectedRemoteMachine(machineId);
  }, []);

  const handleSelectRemoteMachine = useCallback(
    async (machineId: string | null) => {
      if (machineId === null) {
        handleChooseRemoteMachine(null);
        resetRemoteBrowsingState();
        return;
      }

      const targetMachine = remoteMachines.find(
        (machine) => machine.id === machineId,
      );
      if (!targetMachine) {
        return;
      }

      handleChooseRemoteMachine(machineId);
      resetRemoteBrowsingState();
    },
    [handleChooseRemoteMachine, remoteMachines, resetRemoteBrowsingState],
  );

  const handleToggleRemoteLatencyLogging = useCallback((enabled: boolean) => {
    setRemoteLatencyLoggingEnabled(enabled);
    setRemoteLatencyLoggingEnabledState(enabled);
  }, []);

  const cancelWorkflowCreateChatPolling = useCallback(() => {
    if (workflowCreateChatPollTimeoutRef.current !== null) {
      window.clearTimeout(workflowCreateChatPollTimeoutRef.current);
      workflowCreateChatPollTimeoutRef.current = null;
    }
    const resolve = workflowCreateChatPollResolveRef.current;
    if (resolve) {
      workflowCreateChatPollResolveRef.current = null;
      resolve();
    }
  }, []);

  const isWorkflowCreateChatRequestCurrent = useCallback(
    (requestId: number) =>
      workflowCreateChatRequestIdRef.current === requestId &&
      !workflowCreateChatAbortRequestedRef.current,
    [],
  );

  useEffect(
    () => () => {
      if (commandNoticeTimeoutRef.current !== null) {
        window.clearTimeout(commandNoticeTimeoutRef.current);
      }
      if (waitStateSyncTimeoutRef.current !== null) {
        window.clearTimeout(waitStateSyncTimeoutRef.current);
      }
      cancelWorkflowCreateChatPolling();
    },
    [cancelWorkflowCreateChatPolling],
  );

  const clearScheduledWaitStateSync = useCallback(() => {
    if (waitStateSyncTimeoutRef.current !== null) {
      window.clearTimeout(waitStateSyncTimeoutRef.current);
      waitStateSyncTimeoutRef.current = null;
    }
  }, []);

  const removeSessionFromLocalState = useCallback((sessionId: string) => {
    const normalizedSessionId = sessionId.trim();
    if (!normalizedSessionId) {
      return;
    }

    waitSuppressSessionsRef.current.delete(normalizedSessionId);
    setSessions((current) =>
      current.filter((session) => session.id !== normalizedSessionId),
    );
    setThreadNameOverrides((current) => {
      if (!(normalizedSessionId in current)) {
        return current;
      }
      const next = { ...current };
      delete next[normalizedSessionId];
      return next;
    });
    setMessageHistoryBySession((current) => {
      if (!(normalizedSessionId in current)) {
        return current;
      }
      const next = { ...current };
      delete next[normalizedSessionId];
      return next;
    });
    setPendingUserMessagesBySession((current) => {
      if (!(normalizedSessionId in current)) {
        return current;
      }
      const next = { ...current };
      delete next[normalizedSessionId];
      return next;
    });
    if (
      normalizedSessionId in
      confirmedComposerUserMessageCountBySessionRef.current
    ) {
      delete confirmedComposerUserMessageCountBySessionRef.current[
        normalizedSessionId
      ];
    }
    if (
      normalizedSessionId in ignoredPendingConfirmationCountBySessionRef.current
    ) {
      delete ignoredPendingConfirmationCountBySessionRef.current[
        normalizedSessionId
      ];
    }
    setSessionModeById((current) => {
      if (!(normalizedSessionId in current)) {
        return current;
      }
      const next = { ...current };
      delete next[normalizedSessionId];
      return next;
    });
    setPendingTurn((current) =>
      current?.sessionId === normalizedSessionId ? null : current,
    );
    setTrackedSessionStatuses((current) =>
      removeTrackedSessionStatus(current, normalizedSessionId),
    );
    setConnectionFailureNotice((current) =>
      current?.sessionId === normalizedSessionId ? null : current,
    );
    setDeleteSessionTargetId((current) =>
      current === normalizedSessionId ? null : current,
    );
    setSelectedSession((current) =>
      current === normalizedSessionId ? null : current,
    );
    setDiffGuideViewerSessionId((current) =>
      current === normalizedSessionId ? null : current,
    );
  }, []);

  const removeSessionsFromLocalState = useCallback(
    (sessionIds: string[]) => {
      const seen = new Set<string>();
      for (const sessionId of sessionIds) {
        const normalizedSessionId = sessionId.trim();
        if (!normalizedSessionId || seen.has(normalizedSessionId)) {
          continue;
        }
        seen.add(normalizedSessionId);
        removeSessionFromLocalState(normalizedSessionId);
      }
    },
    [removeSessionFromLocalState],
  );

  const notifyDeletedSessionAndCleanup = useCallback(
    (sessionId: string) => {
      if (typeof window !== "undefined") {
        window.alert(
          "This session was deleted. It will be removed from this page.",
        );
      }
      removeSessionFromLocalState(sessionId);
    },
    [removeSessionFromLocalState],
  );

  const notifySessionUnavailable = useCallback(() => {
    if (typeof window !== "undefined") {
      window.alert("This session does not exist.");
    }
  }, []);

  const ensureSessionExistsForUse = useCallback(
    async (sessionId: string): Promise<boolean> => {
      const normalizedSessionId = sessionId.trim();
      if (!normalizedSessionId) {
        return false;
      }

      try {
        const response = await getSessionExists(normalizedSessionId);
        if (response.exists) {
          return true;
        }

        notifySessionUnavailable();
        return false;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (isSessionUnavailableMessage(message)) {
          notifySessionUnavailable();
          return false;
        }
        return true;
      }
    },
    [notifySessionUnavailable],
  );

  useEffect(() => {
    const updateMobilePhoneState = () => {
      // The browser side panel is as narrow as a phone: one pane at a time.
      setIsMobilePhone(detectMobilePhone() || isBrowserSidePanel());
    };

    updateMobilePhoneState();
    window.addEventListener("resize", updateMobilePhoneState);
    window.addEventListener("orientationchange", updateMobilePhoneState);
    return () => {
      window.removeEventListener("resize", updateMobilePhoneState);
      window.removeEventListener("orientationchange", updateMobilePhoneState);
    };
  }, []);

  useEffect(() => {
    if (!sidePanesCoverPage) {
      return;
    }
    if (!sidebarCollapsed && !diffPaneCollapsed) {
      setDiffPaneCollapsed(true);
    }
  }, [sidePanesCoverPage, sidebarCollapsed, diffPaneCollapsed]);

  useEffect(() => {
    pendingTurnRef.current = pendingTurn;
  }, [pendingTurn]);

  useEffect(() => {
    pendingUserMessagesBySessionRef.current = pendingUserMessagesBySession;
  }, [pendingUserMessagesBySession]);

  useEffect(() => {
    connectionFailureNoticeRef.current = connectionFailureNotice;
  }, [connectionFailureNotice]);

  useEffect(() => {
    leftPaneWidthRef.current = leftPaneWidth;
  }, [leftPaneWidth]);

  useEffect(() => {
    rightPaneWidthRef.current = rightPaneWidth;
  }, [rightPaneWidth]);

  useEffect(() => {
    sidebarCollapsedRef.current = sidebarCollapsed;
  }, [sidebarCollapsed]);

  useEffect(() => {
    diffPaneCollapsedRef.current = diffPaneCollapsed;
  }, [diffPaneCollapsed]);

  const getMessageBoxMaxHeight = useCallback(() => {
    if (typeof window === "undefined") {
      return MESSAGE_BOX_MAX_HEIGHT;
    }

    const viewportLimited = Math.floor(window.innerHeight * 0.6);
    return Math.max(
      MESSAGE_BOX_MIN_HEIGHT,
      Math.min(MESSAGE_BOX_MAX_HEIGHT, viewportLimited),
    );
  }, []);

  const lockBodyScrollForResize = useCallback(() => {
    if (typeof document === "undefined" || resizeScrollLockRef.current) {
      return;
    }

    resizeScrollLockRef.current = {
      bodyTouchAction: document.body.style.touchAction,
      bodyOverflow: document.body.style.overflow,
      bodyOverscrollBehavior: document.body.style.overscrollBehavior,
      htmlTouchAction: document.documentElement.style.touchAction,
      htmlOverflow: document.documentElement.style.overflow,
      htmlOverscrollBehavior: document.documentElement.style.overscrollBehavior,
    };
    document.body.style.touchAction = "none";
    document.body.style.overflow = "hidden";
    document.body.style.overscrollBehavior = "none";
    document.documentElement.style.touchAction = "none";
    document.documentElement.style.overflow = "hidden";
    document.documentElement.style.overscrollBehavior = "none";
  }, []);

  const unlockBodyScrollForResize = useCallback(() => {
    if (typeof document === "undefined" || !resizeScrollLockRef.current) {
      return;
    }

    document.body.style.touchAction =
      resizeScrollLockRef.current.bodyTouchAction;
    document.body.style.overflow = resizeScrollLockRef.current.bodyOverflow;
    document.body.style.overscrollBehavior =
      resizeScrollLockRef.current.bodyOverscrollBehavior;
    document.documentElement.style.touchAction =
      resizeScrollLockRef.current.htmlTouchAction;
    document.documentElement.style.overflow =
      resizeScrollLockRef.current.htmlOverflow;
    document.documentElement.style.overscrollBehavior =
      resizeScrollLockRef.current.htmlOverscrollBehavior;
    resizeScrollLockRef.current = null;
  }, []);

  const handleResizeMessageBoxMoveByClientY = useCallback(
    (clientY: number) => {
      const state = resizeStateRef.current;
      if (!state) {
        return;
      }

      const delta = state.startY - clientY;
      const maxHeight = getMessageBoxMaxHeight();
      const nextHeight = Math.max(
        MESSAGE_BOX_MIN_HEIGHT,
        Math.min(maxHeight, state.startHeight + delta),
      );
      setMessageBoxHeight(nextHeight);
    },
    [getMessageBoxMaxHeight],
  );

  const handleResizeMessageBoxMove = useCallback(
    (event: PointerEvent) => {
      const state = resizeStateRef.current;
      if (!state) {
        return;
      }
      if (event.pointerId !== state.pointerId) {
        return;
      }

      event.preventDefault();
      handleResizeMessageBoxMoveByClientY(event.clientY);
    },
    [handleResizeMessageBoxMoveByClientY],
  );

  const handleWindowTouchMoveWhileResizing = useCallback(
    (event: TouchEvent) => {
      const state = resizeStateRef.current;
      if (!state || state.pointerType !== "touch") {
        return;
      }

      const touch = event.touches[0];
      if (!touch) {
        return;
      }

      event.preventDefault();
      handleResizeMessageBoxMoveByClientY(touch.clientY);
    },
    [handleResizeMessageBoxMoveByClientY],
  );

  const stopResizeMessageBox = useCallback(() => {
    resizeStateRef.current = null;
    setIsTouchResizeOverlayVisible(false);
    unlockBodyScrollForResize();
    window.removeEventListener("pointermove", handleResizeMessageBoxMove);
    window.removeEventListener("pointerup", stopResizeMessageBox);
    window.removeEventListener("pointercancel", stopResizeMessageBox);
    window.removeEventListener("touchmove", handleWindowTouchMoveWhileResizing);
    window.removeEventListener("touchend", stopResizeMessageBox);
    window.removeEventListener("touchcancel", stopResizeMessageBox);
  }, [
    handleResizeMessageBoxMove,
    handleWindowTouchMoveWhileResizing,
    unlockBodyScrollForResize,
  ]);

  const handleResizeMessageBoxStart = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.pointerType === "mouse" && event.button !== 0) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      if (event.pointerType !== "touch") {
        event.currentTarget.setPointerCapture(event.pointerId);
      }
      if (event.pointerType === "touch") {
        setIsTouchResizeOverlayVisible(true);
        lockBodyScrollForResize();
      }
      resizeStateRef.current = {
        startY: event.clientY,
        startHeight: messageBoxHeight,
        pointerId: event.pointerId,
        pointerType: event.pointerType,
      };
      window.addEventListener("pointermove", handleResizeMessageBoxMove);
      window.addEventListener("pointerup", stopResizeMessageBox);
      window.addEventListener("pointercancel", stopResizeMessageBox);
      window.addEventListener("touchmove", handleWindowTouchMoveWhileResizing, {
        passive: false,
      });
      window.addEventListener("touchend", stopResizeMessageBox);
      window.addEventListener("touchcancel", stopResizeMessageBox);
    },
    [
      handleResizeMessageBoxMove,
      handleWindowTouchMoveWhileResizing,
      lockBodyScrollForResize,
      messageBoxHeight,
      stopResizeMessageBox,
    ],
  );

  const handleTouchResizeOverlayPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const state = resizeStateRef.current;
      if (!state || state.pointerType !== "touch") {
        return;
      }
      if (event.pointerId !== state.pointerId) {
        return;
      }

      event.preventDefault();
      handleResizeMessageBoxMoveByClientY(event.clientY);
    },
    [handleResizeMessageBoxMoveByClientY],
  );

  const handleTouchResizeOverlayPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const state = resizeStateRef.current;
      if (!state || state.pointerType !== "touch") {
        return;
      }
      if (event.pointerId !== state.pointerId) {
        return;
      }

      event.preventDefault();
      stopResizeMessageBox();
    },
    [stopResizeMessageBox],
  );

  const handleTouchResizeOverlayPointerCancel = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const state = resizeStateRef.current;
      if (!state || state.pointerType !== "touch") {
        return;
      }
      if (event.pointerId !== state.pointerId) {
        return;
      }

      event.preventDefault();
      stopResizeMessageBox();
    },
    [stopResizeMessageBox],
  );

  useEffect(
    () => () => {
      stopResizeMessageBox();
    },
    [stopResizeMessageBox],
  );

  useEffect(() => {
    const handleViewportResize = () => {
      const nextMaxHeight = getMessageBoxMaxHeight();
      setMessageBoxHeight((current) => Math.min(current, nextMaxHeight));
    };

    handleViewportResize();
    window.addEventListener("resize", handleViewportResize);
    return () => {
      window.removeEventListener("resize", handleViewportResize);
    };
  }, [getMessageBoxMaxHeight]);

  const getLeftPaneMaxWidth = useCallback(() => {
    if (typeof window === "undefined") {
      return LEFT_PANE_MAX_WIDTH;
    }

    const reservedRight = diffPaneCollapsedRef.current
      ? RIGHT_PANE_COLLAPSED_WIDTH
      : rightPaneWidthRef.current;
    const maxByViewport = window.innerWidth - reservedRight;
    return Math.min(
      LEFT_PANE_MAX_WIDTH,
      Math.max(LEFT_PANE_MIN_WIDTH, maxByViewport),
    );
  }, []);

  const getRightPaneMaxWidth = useCallback(() => {
    if (typeof window === "undefined") {
      return RIGHT_PANE_MAX_WIDTH;
    }

    const reservedLeft = sidebarCollapsedRef.current
      ? LEFT_PANE_COLLAPSED_WIDTH
      : leftPaneWidthRef.current;
    const maxByViewport = window.innerWidth - reservedLeft;
    return Math.min(
      RIGHT_PANE_MAX_WIDTH,
      Math.max(RIGHT_PANE_MIN_WIDTH, maxByViewport),
    );
  }, []);

  const getMobileRightPaneDefaultWidth = useCallback(() => {
    if (typeof window === "undefined") {
      return RIGHT_PANE_DEFAULT_WIDTH;
    }

    const viewportWidth = window.innerWidth;
    const maxWidth = Math.min(
      RIGHT_PANE_MAX_WIDTH,
      Math.max(RIGHT_PANE_MIN_WIDTH, viewportWidth),
    );
    const preferredWidth = Math.max(
      MOBILE_RIGHT_PANE_MIN_OPEN_WIDTH,
      Math.round(viewportWidth * MOBILE_RIGHT_PANE_DEFAULT_RATIO),
    );

    return clampNumber(preferredWidth, RIGHT_PANE_MIN_WIDTH, maxWidth);
  }, []);

  const handlePaneResizeMove = useCallback(
    (event: PointerEvent) => {
      const state = paneResizeStateRef.current;
      if (!state || event.pointerId !== state.pointerId) {
        return;
      }

      event.preventDefault();
      const deltaX = event.clientX - state.startX;

      if (state.target === "left") {
        const next = clampNumber(
          state.startWidth + deltaX,
          LEFT_PANE_MIN_WIDTH,
          getLeftPaneMaxWidth(),
        );
        setLeftPaneWidth(next);
        return;
      }

      const next = clampNumber(
        state.startWidth - deltaX,
        RIGHT_PANE_MIN_WIDTH,
        getRightPaneMaxWidth(),
      );
      setRightPaneWidth(next);
    },
    [getLeftPaneMaxWidth, getRightPaneMaxWidth],
  );

  const stopPaneResize = useCallback(() => {
    paneResizeStateRef.current = null;
    window.removeEventListener("pointermove", handlePaneResizeMove);
    window.removeEventListener("pointerup", stopPaneResize);
    window.removeEventListener("pointercancel", stopPaneResize);
  }, [handlePaneResizeMove]);

  const startPaneResize = useCallback(
    (
      event: ReactPointerEvent<HTMLDivElement>,
      target: "left" | "right",
      width: number,
    ) => {
      if (event.pointerType === "mouse" && event.button !== 0) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.setPointerCapture(event.pointerId);

      paneResizeStateRef.current = {
        target,
        startX: event.clientX,
        startWidth: width,
        pointerId: event.pointerId,
      };

      window.addEventListener("pointermove", handlePaneResizeMove);
      window.addEventListener("pointerup", stopPaneResize);
      window.addEventListener("pointercancel", stopPaneResize);
    },
    [handlePaneResizeMove, stopPaneResize],
  );

  const handleLeftPaneResizeStart = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      startPaneResize(event, "left", leftPaneWidth);
    },
    [startPaneResize, leftPaneWidth],
  );

  const handleRightPaneResizeStart = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      startPaneResize(event, "right", rightPaneWidth);
    },
    [startPaneResize, rightPaneWidth],
  );

  useEffect(
    () => () => {
      stopPaneResize();
    },
    [stopPaneResize],
  );

  useEffect(() => {
    const clampPaneWidths = () => {
      setLeftPaneWidth((current) =>
        clampNumber(current, LEFT_PANE_MIN_WIDTH, getLeftPaneMaxWidth()),
      );
      setRightPaneWidth((current) =>
        clampNumber(current, RIGHT_PANE_MIN_WIDTH, getRightPaneMaxWidth()),
      );
    };

    clampPaneWidths();
    window.addEventListener("resize", clampPaneWidths);
    return () => {
      window.removeEventListener("resize", clampPaneWidths);
    };
  }, [getLeftPaneMaxWidth, getRightPaneMaxWidth]);

  useEffect(() => {
    setLeftPaneWidth((current) =>
      clampNumber(current, LEFT_PANE_MIN_WIDTH, getLeftPaneMaxWidth()),
    );
    setRightPaneWidth((current) =>
      clampNumber(current, RIGHT_PANE_MIN_WIDTH, getRightPaneMaxWidth()),
    );
  }, [
    sidebarCollapsed,
    diffPaneCollapsed,
    getLeftPaneMaxWidth,
    getRightPaneMaxWidth,
  ]);

  const openLeftPane = useCallback(() => {
    setSidebarCollapsed(false);
    if (sidePanesCoverPage) {
      setDiffPaneCollapsed(true);
    }
  }, [sidePanesCoverPage]);

  const openRightPane = useCallback(() => {
    if (isMobilePhone) {
      setRightPaneWidth((current) => {
        if (current > RIGHT_PANE_MIN_WIDTH + 8) {
          return current;
        }
        return getMobileRightPaneDefaultWidth();
      });
    }
    setDiffPaneCollapsed(false);
    if (sidePanesCoverPage) {
      setSidebarCollapsed(true);
    }
  }, [getMobileRightPaneDefaultWidth, isMobilePhone, sidePanesCoverPage]);

  const handleCopySessionId = useCallback((sessionId: string) => {
    void copyTextToClipboard(sessionId)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      })
      .catch((error) => {
        setInteractionError(
          error instanceof Error ? error.message : String(error),
        );
      });
  }, []);

  const handleCopyProjectPath = useCallback(
    (projectPath: string) => {
      const normalizedProjectPath = projectPath.trim();
      if (!normalizedProjectPath) {
        return;
      }

      void copyTextToClipboard(normalizedProjectPath)
        .then(() => {
          showCommandNoticeForDuration("Copied project path.");
        })
        .catch((error) => {
          setInteractionError(
            error instanceof Error ? error.message : String(error),
          );
        });
    },
    [showCommandNoticeForDuration],
  );

  const sessionsWithThreadNames = useMemo(
    () =>
      sessions.map((session) => {
        const override = threadNameOverrides[session.id]?.trim();
        const terminalRole = sessionTerminalRolesById[session.id] ?? null;
        return {
          ...session,
          display: override || session.display,
          sessionType: diffGuidesBySession[session.id]
            ? ("diff-guide" as const)
            : session.origin?.kind,
          workflowRoleLabel:
            getTerminalSessionRoleLabel(terminalRole) ??
            getWorkflowSessionRoleLabel(
              sessionWorkflowRolesById[session.id] ?? null,
            ),
          status: resolveSessionReadStatus(
            getSessionStatus(trackedSessionStatuses, session.id),
            getReadReceipt(threadReadStates.snapshot, session.id),
          ),
          readReceipt: getReadReceipt(threadReadStates.snapshot, session.id),
          organizationLabel: getThreadOrganizationLabel(
            codexProjects,
            session.id,
          ),
        };
      }),
    [
      codexProjects,
      threadReadStates.snapshot,
      sessionTerminalRolesById,
      sessionWorkflowRolesById,
      sessions,
      threadNameOverrides,
      trackedSessionStatuses,
      diffGuidesBySession,
    ],
  );

  const selectedSessionData = useMemo(() => {
    if (!selectedSession) {
      return null;
    }

    return (
      sessionsWithThreadNames.find((s) => s.id === selectedSession) || null
    );
  }, [sessionsWithThreadNames, selectedSession]);
  const openDeckPlugins = useCallback(
    () => setPluginDialog({ key: PLUGIN_MANAGER_VIEW_KEY }),
    [],
  );
  const sideChatParentId = selectedSession
    ? (sideThreadsById[selectedSession]?.parentThreadId ?? selectedSession)
    : null;
  const sideChatSessions = useMemo(
    () =>
      sessionsWithThreadNames.filter(
        (session) =>
          session.origin?.kind === "side" &&
          session.origin.parentSessionId === sideChatParentId,
      ),
    [sessionsWithThreadNames, sideChatParentId],
  );
  const selectedSessionOriginId = selectedSession
    ? (diffGuidesBySession[selectedSession]?.parentSessionId ??
      selectedSessionData?.origin?.parentSessionId ??
      null)
    : null;
  const selectedSessionTerminalRole = selectedSession
    ? (sessionTerminalRolesById[selectedSession] ?? null)
    : null;

  const deleteSessionTargetData = useMemo(() => {
    if (!deleteSessionTargetId) {
      return null;
    }

    return (
      sessionsWithThreadNames.find((s) => s.id === deleteSessionTargetId) ||
      null
    );
  }, [sessionsWithThreadNames, deleteSessionTargetId]);

  const deleteTerminalTargetData = useMemo(() => {
    if (!deleteTerminalTargetId) {
      return null;
    }
    return (
      terminals.find((terminal) => terminal.id === deleteTerminalTargetId) ??
      null
    );
  }, [deleteTerminalTargetId, terminals]);

  const deleteWorkflowTargetData = useMemo(() => {
    if (!deleteWorkflowTargetId) {
      return null;
    }
    return (
      workflows.find((workflow) => workflow.key === deleteWorkflowTargetId) ??
      null
    );
  }, [deleteWorkflowTargetId, workflows]);

  const selectedTerminalData = useMemo(() => {
    if (!selectedTerminalId) {
      return null;
    }
    return (
      terminals.find((terminal) => terminal.id === selectedTerminalId) ?? null
    );
  }, [selectedTerminalId, terminals]);

  const workflowProjects = useMemo(
    () =>
      [...new Set(workflows.map((workflow) => workflow.projectRoot))].sort(),
    [workflows],
  );

  const filteredWorkflows = useMemo(() => {
    if (!selectedWorkflowProject) {
      return workflows;
    }
    return workflows.filter(
      (workflow) => workflow.projectRoot === selectedWorkflowProject,
    );
  }, [selectedWorkflowProject, workflows]);

  const workflowListItems = useMemo(
    () => filteredWorkflows.map(buildWorkflowListItem),
    [filteredWorkflows],
  );

  const selectedWorkflowSummary = useMemo(() => {
    return resolveSelectedWorkflowSummary(
      workflows,
      selectedWorkflowKey,
      workflowDetail,
    );
  }, [selectedWorkflowKey, workflowDetail, workflows]);

  const selectedSessionWorkflowShortcut = useMemo(() => {
    if (!selectedSessionWorkflowMatch) {
      return null;
    }

    if (selectedSessionWorkflowMatch.role === "task") {
      return {
        label: "Task Workflow",
        title: selectedSessionWorkflowMatch.taskId
          ? `Open workflow ${selectedSessionWorkflowMatch.workflow.title} for task ${selectedSessionWorkflowMatch.taskId}`
          : `Open workflow ${selectedSessionWorkflowMatch.workflow.title} for this task session`,
      };
    }

    if (selectedSessionWorkflowMatch.role === "scheduler") {
      return {
        label: "Main Workflow",
        title: `Open workflow ${selectedSessionWorkflowMatch.workflow.title} for the scheduler session`,
      };
    }

    return {
      label: "Workflow",
      title: `Open workflow ${selectedSessionWorkflowMatch.workflow.title}`,
    };
  }, [selectedSessionWorkflowMatch]);
  const selectedSessionTerminalShortcut = useMemo(() => {
    const terminalId = selectedSessionTerminalRole?.terminalId?.trim() ?? "";
    if (!terminalId) {
      return null;
    }

    const terminal =
      terminals.find(
        (candidate) =>
          candidate.id === terminalId || candidate.terminalId === terminalId,
      ) ?? null;

    return {
      label: "Terminal",
      title: terminal?.display
        ? `Open terminal ${terminal.display}`
        : `Open terminal ${terminalId}`,
    };
  }, [selectedSessionTerminalRole, terminals]);

  const workflowRightPaneProjectPath =
    workflowDetail?.summary.projectRoot ??
    selectedWorkflowSummary?.projectRoot ??
    null;
  const workflowRightPaneWorkflowKey =
    selectedWorkflowKey ??
    workflowDetail?.summary.key ??
    selectedWorkflowSummary?.key ??
    null;

  const workflowComposerSessionId =
    workflowDetail?.boundSessionId ??
    selectedWorkflowSummary?.boundSessionId ??
    null;
  const terminalComposerSessionId =
    selectedTerminalData?.boundSessionId?.trim() || null;
  const latestTerminalPlanMessageKey = useMemo(() => {
    for (
      let index = terminalEmbeddedMessages.messages.length - 1;
      index >= 0;
      index -= 1
    ) {
      const item = terminalEmbeddedMessages.messages[index];
      const parsed = parseAiTerminalMessage(
        extractConversationMessageText(item.message),
      );
      if (parsed?.directive.kind === "plan") {
        return item.messageKey;
      }
    }
    return null;
  }, [terminalEmbeddedMessages]);
  const terminalEmbeddedMessageCards = useMemo(() => {
    return terminalEmbeddedMessages.messages.map((item) => ({
      ...item,
      isActionable: item.messageKey === latestTerminalPlanMessageKey,
      stepStates:
        terminalEmbeddedMessages.persistedStepStatesByMessageKey[
          item.messageKey
        ],
    }));
  }, [latestTerminalPlanMessageKey, terminalEmbeddedMessages]);
  const activeComposerSessionId =
    centerView === "workflow"
      ? workflowComposerSessionId
      : centerView === "terminal"
        ? terminalComposerSessionId
        : selectedSession;
  const activeWaitSessionId =
    centerView === "workflow"
      ? workflowComposerSessionId
      : centerView === "terminal"
        ? terminalComposerSessionId
        : selectedSession;
  // The toolbar's permissions picker. It reads without loading the thread on
  // the app server, which would take the thread's writer from a Codex CLI.
  const composerPermissionThreadId = apiReady ? activeComposerSessionId : null;
  const loadComposerPermissions = useCallback(
    () =>
      composerPermissionThreadId
        ? getCodexPermissions(composerPermissionThreadId, { resume: false })
        : Promise.resolve(null),
    [composerPermissionThreadId],
  );
  const {
    data: composerPermissionData,
    refresh: refreshComposerPermissions,
    setData: setComposerPermissionData,
  } = useNativeSnapshot(
    "permissions",
    composerPermissionThreadId,
    loadComposerPermissions,
  );
  const composerPermissions =
    composerPermissionThreadId &&
    composerPermissionData?.settings.threadId === composerPermissionThreadId
      ? composerPermissionData
      : null;
  const [applyingComposerPermissions, setApplyingComposerPermissions] =
    useState(false);
  const activeComposerSessionData = useMemo(() => {
    if (!activeComposerSessionId) {
      return null;
    }
    return (
      sessionsWithThreadNames.find(
        (session) => session.id === activeComposerSessionId,
      ) ?? null
    );
  }, [activeComposerSessionId, sessionsWithThreadNames]);
  const ideContext = useIdeContext({
    threadId: activeComposerSessionId,
    cwd: activeComposerSessionData?.project,
    showNotice: showCommandNoticeForDuration,
    showError: setInteractionError,
  });
  const {
    showMemoriesModal,
    setShowMemoriesModal,
    memoriesUseEnabled,
    setMemoriesUseEnabled,
    memoriesGenerateEnabled,
    setMemoriesGenerateEnabled,
    loadingMemoriesSettings,
    savingMemoriesSettings,
    resettingMemories,
    showMemoriesResetConfirm,
    setShowMemoriesResetConfirm,
    openMemoriesModalFromCommand,
    saveMemoriesSettings,
    confirmResetMemories,
  } = useCodexMemories({
    activeSessionId: activeComposerSessionId,
    homeId: selectedCodexHomeId,
    onError: (message) => setInteractionError(message || null),
    onNotice: showCommandNoticeForDuration,
  });
  const activeBrowserTitleProjectPath = selectedAgentOrigin
    ? agentPaneSessionForOrigin?.cwd
    : centerView === "workflow"
      ? workflowRightPaneProjectPath
      : centerView === "terminal"
        ? selectedTerminalData?.cwd
        : selectedSessionData?.project;
  const activeBrowserTitleProjectName = selectedAgentOrigin
    ? agentPaneSessionForOrigin?.cwd
      ? getPathBaseName(agentPaneSessionForOrigin.cwd)
      : null
    : centerView === "workflow"
      ? selectedWorkflowSummary?.projectName
      : centerView === "terminal"
        ? selectedTerminalData?.projectName
        : selectedSessionData?.project
          ? getPathBaseName(selectedSessionData.project)
          : null;
  const activeBrowserTitleSessionDisplay = selectedAgentOrigin
    ? agentPaneSessionForOrigin
      ? agentPaneSessionForOrigin.title || "Untitled session"
      : null
    : activeComposerSessionData?.display ||
      selectedWorkflowSummary?.title ||
      selectedTerminalData?.display ||
      null;

  const selectedHomeLabel =
    codexHomes.find((home) => home.id === selectedCodexHomeId)?.label ?? null;
  useEffect(() => {
    if (typeof document === "undefined") {
      return;
    }
    document.title = buildBrowserTitle({
      mode: browserTitleMode,
      homeLabel: selectedHomeLabel,
      sessionDisplay: activeBrowserTitleSessionDisplay,
      projectPath: activeBrowserTitleProjectPath,
      projectName: activeBrowserTitleProjectName,
    });
  }, [
    activeBrowserTitleProjectName,
    activeBrowserTitleProjectPath,
    activeBrowserTitleSessionDisplay,
    browserTitleMode,
    selectedHomeLabel,
  ]);
  const workflowComposerProjectRoot =
    workflowDetail?.summary.projectRoot ??
    selectedWorkflowSummary?.projectRoot ??
    null;
  const workflowComposerSlashCommands = useMemo(
    () => (workflowComposerSessionId ? sessionSlashCommands : []),
    [workflowComposerSessionId, sessionSlashCommands],
  );

  const rightPaneTarget = useMemo<RightPaneTarget>(() => {
    if (selectedAgentOrigin)
      return agentPaneSessionForOrigin
        ? { kind: "session", sessionId: agentPaneSessionForOrigin.key }
        : null;
    return resolveRightPaneTarget({
      centerView,
      selectedSessionId: selectedSession,
      terminalSessionId: terminalComposerSessionId,
      workflowProjectPath: workflowRightPaneProjectPath,
      workflowKey: workflowRightPaneWorkflowKey,
    });
  }, [
    selectedAgentOrigin,
    agentPaneSessionForOrigin,
    centerView,
    selectedSession,
    terminalComposerSessionId,
    workflowRightPaneProjectPath,
    workflowRightPaneWorkflowKey,
  ]);

  const rightPaneSessionId =
    rightPaneTarget?.kind === "session"
      ? rightPaneTarget.sessionId
      : rightPaneTarget?.kind === "workflow-project"
        ? rightPaneTarget.projectPath
        : null;

  useEffect(() => {
    activeWaitSessionRef.current = activeWaitSessionId;
  }, [activeWaitSessionId]);

  useEffect(() => {
    if (!isPageVisible) {
      return;
    }
    const viewedSessionId =
      showWorkflowCreateModal && workflowCreateChatSessionId
        ? workflowCreateChatSessionId
        : activeWaitSessionId;
    if (!viewedSessionId) {
      return;
    }
    setTrackedSessionStatuses((current) =>
      markTrackedSessionReviewed(current, viewedSessionId),
    );
  }, [
    activeWaitSessionId,
    isPageVisible,
    showWorkflowCreateModal,
    workflowCreateChatSessionId,
  ]);

  const { markViewed: markThreadReadStateViewed } = threadReadStates;
  useEffect(() => {
    markThreadReadStateViewed(
      showWorkflowCreateModal && workflowCreateChatSessionId
        ? workflowCreateChatSessionId
        : activeWaitSessionId,
      isPageVisible,
    );
  }, [
    activeWaitSessionId,
    isPageVisible,
    markThreadReadStateViewed,
    showWorkflowCreateModal,
    threadReadStates.snapshot,
    workflowCreateChatSessionId,
  ]);
  const { setUnread: setThreadUnread } = threadReadStates;
  const handleToggleReadReceipt = useCallback(
    (sessionId: string, unread: boolean) => {
      void setThreadUnread(sessionId, unread).then(
        (status) => {
          if (status === "conflict")
            showCommandNoticeForDuration(
              "Read state changed in another Codex client. Showing the latest state.",
            );
          else if (status === "unavailable")
            showCommandNoticeForDuration(
              "Shared read state is unavailable on this Codex server.",
            );
        },
        (error) =>
          setInteractionError(
            error instanceof Error ? error.message : String(error),
          ),
      );
    },
    [setThreadUnread, showCommandNoticeForDuration],
  );

  const handleCopySessionListText = useCallback(
    (text: string, description: string) => {
      void copyTextToClipboard(text).then(
        () => showCommandNoticeForDuration(`Copied ${description}.`),
        (error) =>
          setInteractionError(
            error instanceof Error ? error.message : String(error),
          ),
      );
    },
    [showCommandNoticeForDuration],
  );

  // The Codex sessions list: the Session process built-in marks who holds each.
  const codexStatusOrigin = useMemo<SessionStatusOrigin>(
    () => ({ kind: "codex", homeId: selectedCodexHomeId }),
    [selectedCodexHomeId],
  );

  const getSessionRowExtensions = useCallback(
    (threadId: string) =>
      buildDeckPluginSessionRowExtensions(
        sessionToggles,
        threadId,
        (pluginId, id) => sessionUi[pluginId]?.statuses[id],
      ),
    [sessionToggles, sessionUi],
  );

  const sessionProjectActivity = useMemo(
    () =>
      sessions.map((session) => ({
        project: session.project,
        time: getSessionActivityTime(session),
      })),
    [sessions],
  );
  const sessionProjectsByActivity = useMemo(
    () => getProjectsByActivity(sessionProjectActivity),
    [sessionProjectActivity],
  );
  // A new terminal or workflow is suggested its own recent projects and the
  // ones Codex worked in.
  const terminalProjectsByActivity = useMemo(
    () =>
      getProjectsByActivity([
        ...terminals.map((terminal) => ({
          project: terminal.project,
          time: terminal.timestamp,
        })),
        ...sessionProjectActivity,
      ]),
    [sessionProjectActivity, terminals],
  );
  const workflowProjectsByActivity = useMemo(
    () =>
      getProjectsByActivity([
        ...workflows.map((workflow) => ({
          project: workflow.projectRoot,
          time: Date.parse(workflow.updatedAt || workflow.createdAt || "") || 0,
        })),
        ...sessionProjectActivity,
      ]),
    [sessionProjectActivity, workflows],
  );

  useEffect(() => {
    if (!apiReady || !isPageVisible) {
      return;
    }

    const runningEntries = Object.entries(trackedSessionStatuses).filter(
      ([, entry]) => entry.status === "running",
    );
    if (runningEntries.length === 0) {
      return;
    }

    let cancelled = false;
    let syncInFlight = false;
    const syncTrackedTurns = async () => {
      if (syncInFlight) {
        return;
      }
      syncInFlight = true;
      try {
        const results = await Promise.all(
          runningEntries.map(async ([sessionId, entry]) => {
            try {
              const state = await getCodexThreadState(sessionId, entry.turnId);
              const settled =
                (state.requestedTurnStatus !== null &&
                  state.requestedTurnStatus !== "inProgress") ||
                !state.isGenerating;
              return { sessionId, entry, settled, confirmedRunning: !settled };
            } catch {
              return {
                sessionId,
                entry,
                settled: false,
                confirmedRunning: false,
              };
            }
          }),
        );
        if (cancelled) {
          return;
        }

        for (const { sessionId, entry, settled, confirmedRunning } of results) {
          if (!settled) {
            // Only sessions confirmed running while the page is visible are
            // eligible to chime; ones that settle while hidden stay silent.
            if (confirmedRunning && document.visibilityState === "visible") {
              settleChimeTrackerRef.current.noteRunning(sessionId);
            }
            continue;
          }
          if (
            document.visibilityState === "visible" &&
            settleChimeTrackerRef.current.consumeSettled(sessionId)
          ) {
            playSessionSettleChime();
          }
          const resultIsVisible =
            document.visibilityState === "visible" &&
            (activeWaitSessionId === sessionId ||
              (showWorkflowCreateModal &&
                workflowCreateChatSessionId === sessionId));
          setTrackedSessionStatuses((current) => {
            const latest = current[sessionId];
            if (
              latest?.status !== "running" ||
              latest.turnId !== entry.turnId
            ) {
              return current;
            }
            return settleTrackedSession(current, sessionId, resultIsVisible);
          });
          setPendingTurn((current) =>
            current?.sessionId === sessionId &&
            (entry.turnId === null || current.turnId === entry.turnId)
              ? null
              : current,
          );
        }
      } finally {
        syncInFlight = false;
      }
    };

    const initialTimeoutId = window.setTimeout(
      syncTrackedTurns,
      WAIT_STATE_SETTLE_DELAY_MS,
    );
    const intervalId = window.setInterval(syncTrackedTurns, 1000);
    return () => {
      cancelled = true;
      window.clearTimeout(initialTimeoutId);
      window.clearInterval(intervalId);
    };
  }, [
    activeWaitSessionId,
    apiReady,
    isPageVisible,
    showWorkflowCreateModal,
    trackedSessionStatuses,
    workflowCreateChatSessionId,
  ]);

  const rightPaneSessionData = useMemo((): Session | null => {
    if (!rightPaneSessionId || rightPaneTarget?.kind !== "session") {
      return null;
    }
    if (agentPaneSessionForOrigin?.key === rightPaneSessionId)
      return {
        id: agentPaneSessionForOrigin.key,
        display: agentPaneSessionForOrigin.title || "Untitled session",
        project: agentPaneSessionForOrigin.cwd,
        projectName: getPathBaseName(agentPaneSessionForOrigin.cwd),
        // Changes when a turn ends, so the panes refresh like Codex's.
        timestamp: agentPaneSessionForOrigin.revision,
      };
    return (
      sessionsWithThreadNames.find((s) => s.id === rightPaneSessionId) || null
    );
  }, [
    agentPaneSessionForOrigin,
    rightPaneSessionId,
    rightPaneTarget,
    sessionsWithThreadNames,
  ]);
  const rightPaneRefreshToken =
    rightPaneTarget?.kind === "session"
      ? rightPaneSessionData?.timestamp
      : (selectedWorkflowSummary?.updatedAt ??
        workflowDetail?.summary.updatedAt ??
        null);
  const rightPaneDataKey =
    rightPaneTarget === null
      ? null
      : `${rightPaneTarget.kind}:${
          rightPaneTarget.kind === "session"
            ? rightPaneTarget.sessionId
            : rightPaneTarget.workflowKey
        }:${selectedPaneMode}`;
  const {
    sessionHooks,
    loadingSessionHooks,
    sessionHooksError,
    selectedHookKey,
    updatingHookKey,
    refreshHooks: handleRefreshHooks,
    selectHookKey: setSelectedHookKey,
    toggleHookEnabled: handleToggleHookEnabled,
    trustHook: handleTrustHook,
    trustAllHooks: handleTrustAllHooks,
    resetHooksPane,
  } = useSessionHooksPane({
    rightPaneTarget,
    selectedPaneMode:
      secondaryPaneMode === "hooks" ? "hooks" : selectedPaneMode,
    diffPaneCollapsed,
  });
  const previousRightPaneDataKeyRef = useRef<string | null>(null);

  const selectedPaneModeRef = useRef(selectedPaneMode);
  selectedPaneModeRef.current = selectedPaneMode;
  const handleChangePaneMode = useCallback(
    (mode: RightPaneMode) => {
      pendingFilePathLinkTargetRef.current = null;
      // Picking the pane already shown (a file's tab while Files shows)
      // keeps what it shows; clearing it would leave the file unloaded.
      if (mode === selectedPaneModeRef.current) return;
      setSelectedPaneMode(mode);
      setSelectedDiffFilePath(null);
      setSelectedFileTargetLine(null);
      setSessionFileContent(null);
      setSessionFileContentError(null);
      setSelectedFileContentPage(1);

      if (mode === "tasks" || mode === "process") {
        setSessionDiff(null);
        setSessionFileTreeNodes(null);
        setSessionFileTreeLoadingMore(false);
        setSessionDiffError(null);
        setLoadingSessionDiff(false);
        setLoadingSessionFileContent(false);
        if (secondaryPaneMode !== "skills") {
          setSessionSkills(null);
          setLoadingSessionSkills(false);
          setSessionSkillsError(null);
          setSelectedSkillPath(null);
          setUpdatingSkillPath(null);
        }
      } else if (mode === "skills") {
        setSessionDiff(null);
        setSessionFileTreeNodes(null);
        setSessionFileTreeLoadingMore(false);
        setSessionDiffError(null);
        setLoadingSessionDiff(false);
        setLoadingSessionFileContent(false);

        setTerminalRuns([]);
        setLoadingTerminalRuns(false);
        setTerminalRunsError(null);
        setSelectedTerminalRunId(null);
        setTerminalRunOutput("");
        setLoadingTerminalRunOutput(false);
        setTerminalRunOutputError(null);
        setTerminalRunOutputIsRunning(false);
      } else {
        if (secondaryPaneMode !== "skills") {
          setSessionSkills(null);
          setLoadingSessionSkills(false);
          setSessionSkillsError(null);
          setSelectedSkillPath(null);
          setUpdatingSkillPath(null);
        }
        if (mode !== "hooks" && secondaryPaneMode !== "hooks") {
          resetHooksPane();
        }

        setTerminalRuns([]);
        setLoadingTerminalRuns(false);
        setTerminalRunsError(null);
        setSelectedTerminalRunId(null);
        setTerminalRunOutput("");
        setLoadingTerminalRunOutput(false);
        setTerminalRunOutputError(null);
        setTerminalRunOutputIsRunning(false);
      }
    },
    [resetHooksPane, secondaryPaneMode],
  );

  const handleSelectDiffFilePath = useCallback((path: string) => {
    pendingFilePathLinkTargetRef.current = null;
    setSelectedDiffFilePath(path);
    setSelectedFileTargetLine(null);
    setSelectedFileContentPage(1);
  }, []);

  const handleOpenFileTreeDirectory = useCallback(
    async (dirPath: string) => {
      if (!rightPaneTarget || sessionFileTreeLoadingMore) {
        return;
      }

      setSessionFileTreeLoadingMore(true);
      setSessionDiffError(null);
      try {
        const response =
          rightPaneTarget.kind === "session"
            ? await getSessionFileTreeNodes(
                rightPaneTarget.sessionId,
                dirPath,
                0,
                600,
              )
            : await getWorkflowProjectFileTreeNodes(
                rightPaneTarget.workflowKey,
                dirPath,
                0,
                600,
              );
        setSessionFileTreeNodes(response);
        setSelectedDiffFilePath((current) => {
          if (!current) {
            return current;
          }
          const stillVisible = response.nodes.some(
            (node) => !node.isDirectory && node.path === current,
          );
          return stillVisible ? current : null;
        });
      } catch (error) {
        setSessionDiffError(
          error instanceof Error ? error.message : String(error),
        );
      } finally {
        setSessionFileTreeLoadingMore(false);
      }
    },
    [rightPaneTarget, sessionFileTreeLoadingMore],
  );

  const handleLoadMoreFileTreeNodes = useCallback(async () => {
    if (
      !rightPaneTarget ||
      !sessionFileTreeNodes ||
      sessionFileTreeNodes.nextCursor === null ||
      sessionFileTreeLoadingMore
    ) {
      return;
    }

    setSessionFileTreeLoadingMore(true);
    setSessionDiffError(null);
    try {
      const response =
        rightPaneTarget.kind === "session"
          ? await getSessionFileTreeNodes(
              rightPaneTarget.sessionId,
              sessionFileTreeNodes.dir,
              sessionFileTreeNodes.nextCursor,
              600,
            )
          : await getWorkflowProjectFileTreeNodes(
              rightPaneTarget.workflowKey,
              sessionFileTreeNodes.dir,
              sessionFileTreeNodes.nextCursor,
              600,
            );
      setSessionFileTreeNodes((current) => {
        if (!current || current.dir !== response.dir) {
          return response;
        }
        return {
          ...response,
          nodes: [...current.nodes, ...response.nodes],
        };
      });
    } catch (error) {
      setSessionDiffError(
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      setSessionFileTreeLoadingMore(false);
    }
  }, [rightPaneTarget, sessionFileTreeNodes, sessionFileTreeLoadingMore]);

  const handleRefreshFiles = useCallback(() => {
    setFileTreeRefreshVersion((value) => value + 1);
  }, []);

  const handleChangeFileContentPage = useCallback((page: number) => {
    // A file:line jump should focus the line once, but manual paging must win.
    pendingFilePathLinkTargetRef.current = null;
    setSelectedFileTargetLine(null);
    setSelectedFileContentPage(page);
  }, []);

  useEffect(() => {
    pendingFilePathLinkTargetRef.current = null;
  }, [rightPaneSessionId]);

  useEffect(() => {
    if (!rightPaneTarget) {
      previousRightPaneDataKeyRef.current = null;
      setSessionDiff(null);
      setSessionFileTreeNodes(null);
      setSessionFileTreeLoadingMore(false);
      setSessionFileContent(null);
      setSelectedDiffFilePath(null);
      setSessionDiffError(null);
      setSessionFileContentError(null);
      setLoadingSessionDiff(false);
      setLoadingSessionFileContent(false);
      setSelectedFileContentPage(1);
      setSelectedFileTargetLine(null);
      setTerminalRuns([]);
      setLoadingTerminalRuns(false);
      setTerminalRunsError(null);
      setSelectedTerminalRunId(null);
      setTerminalRunOutput("");
      setLoadingTerminalRunOutput(false);
      setTerminalRunOutputError(null);
      setTerminalRunOutputIsRunning(false);
      setSessionSkills(null);
      setLoadingSessionSkills(false);
      setSessionSkillsError(null);
      setSelectedSkillPath(null);
      setUpdatingSkillPath(null);
      resetHooksPane();
      return;
    }

    if (selectedPaneMode !== "files" && selectedPaneMode !== "git") {
      previousRightPaneDataKeyRef.current = null;
      return;
    }

    if (diffPaneCollapsed) {
      previousRightPaneDataKeyRef.current = null;
      return;
    }

    const isHardRightPaneReload =
      previousRightPaneDataKeyRef.current !== rightPaneDataKey;
    previousRightPaneDataKeyRef.current = rightPaneDataKey;
    let cancelled = false;
    setLoadingSessionDiff(true);
    setSessionDiffError(null);
    if (isHardRightPaneReload) {
      setSessionFileContent(null);
      setSessionFileContentError(null);
      setSelectedFileContentPage(1);
    }
    if (isHardRightPaneReload && selectedPaneMode !== "files") {
      setSelectedFileTargetLine(null);
    }

    const loadPromise =
      selectedPaneMode === "files"
        ? (rightPaneTarget.kind === "session"
            ? getSessionFileTreeNodes(rightPaneTarget.sessionId, "", 0, 600)
            : getWorkflowProjectFileTreeNodes(
                rightPaneTarget.workflowKey,
                "",
                0,
                600,
              )
          ).then((response) => {
            if (cancelled) {
              return;
            }
            setSessionDiff(null);
            setSessionFileTreeNodes(response);
            // A root listing omits files in expanded subfolders; retain the open document.
          })
        : (rightPaneTarget.kind === "session"
            ? getSessionDiff(rightPaneTarget.sessionId, "working-tree")
            : getWorkflowProjectDiff(
                rightPaneTarget.workflowKey,
                "working-tree",
              )
          ).then((response) => {
            if (cancelled) {
              return;
            }
            setSessionFileTreeNodes(null);
            setSessionDiff(response);
            setSelectedDiffFilePath((current) => {
              if (
                current &&
                response.files.some((file) => file.path === current)
              ) {
                return current;
              }
              return response.files[0]?.path ?? null;
            });
          });

    loadPromise
      .catch((error) => {
        if (cancelled) {
          return;
        }

        if (isHardRightPaneReload) {
          setSessionDiff(null);
          setSessionFileTreeNodes(null);
          setSelectedDiffFilePath(null);
          setSessionDiffError(
            error instanceof Error ? error.message : String(error),
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingSessionDiff(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    rightPaneTarget,
    selectedPaneMode,
    diffPaneCollapsed,
    rightPaneRefreshToken,
    rightPaneDataKey,
    fileTreeRefreshVersion,
  ]);

  useEffect(() => {
    if (
      !rightPaneTarget ||
      diffPaneCollapsed ||
      selectedPaneMode !== "files" ||
      !selectedDiffFilePath
    ) {
      setSessionFileContent(null);
      setSessionFileContentError(null);
      setLoadingSessionFileContent(false);
      return;
    }

    const shouldPreserveExistingFileContent =
      sessionFileContent?.path === selectedDiffFilePath;
    let cancelled = false;
    setLoadingSessionFileContent(true);
    setSessionFileContentError(null);

    (rightPaneTarget.kind === "session"
      ? getSessionFileContent(
          rightPaneTarget.sessionId,
          selectedDiffFilePath,
          selectedFileContentPage,
        )
      : getWorkflowProjectFileContent(
          rightPaneTarget.workflowKey,
          selectedDiffFilePath,
          selectedFileContentPage,
        )
    )
      .then((response) => {
        if (cancelled) {
          return;
        }
        setSessionFileContent(response);
        // Keep a linked file selected until navigation changes. The Files page
        // snapshot may arrive after its content and omit this nested file.
        setSelectedFileContentPage(response.page);

        if (
          selectedFileTargetLine !== null &&
          response.paginationMode === "lines" &&
          typeof response.lineStart === "number" &&
          typeof response.lineEnd === "number" &&
          response.lineStart > 0 &&
          response.lineEnd >= response.lineStart
        ) {
          if (
            selectedFileTargetLine < response.lineStart ||
            selectedFileTargetLine > response.lineEnd
          ) {
            const linesPerPage = Math.max(
              1,
              response.lineEnd - response.lineStart + 1,
            );
            const expectedPage = Math.max(
              1,
              Math.floor((selectedFileTargetLine - 1) / linesPerPage) + 1,
            );
            if (expectedPage !== response.page) {
              setSelectedFileContentPage(expectedPage);
            }
          }
        }
      })
      .catch((error) => {
        if (cancelled) {
          return;
        }
        if (pendingFilePathLinkTargetRef.current === selectedDiffFilePath) {
          pendingFilePathLinkTargetRef.current = null;
        }
        if (!shouldPreserveExistingFileContent) {
          setSessionFileContent(null);
          setSessionFileContentError(
            error instanceof Error ? error.message : String(error),
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingSessionFileContent(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    rightPaneTarget,
    selectedPaneMode,
    selectedDiffFilePath,
    selectedFileContentPage,
    selectedFileTargetLine,
    diffPaneCollapsed,
    rightPaneRefreshToken,
    fileTreeRefreshVersion,
  ]);

  const handleRefreshTerminalRuns = useCallback(() => {
    setTerminalRunsRefreshVersion((value) => value + 1);
  }, []);

  const handleRefreshSkills = useCallback(() => {
    setSkillsRefreshVersion((value) => value + 1);
  }, []);

  const handleToggleSkillEnabled = useCallback(
    async (path: string, enabled: boolean) => {
      if (!rightPaneTarget) {
        return;
      }

      setUpdatingSkillPath(path);
      setSessionSkillsError(null);

      try {
        const response =
          rightPaneTarget.kind === "session"
            ? await setSessionSkillEnabled(rightPaneTarget.sessionId, {
                path,
                enabled,
              })
            : await setWorkflowProjectSkillEnabled(
                rightPaneTarget.workflowKey,
                {
                  path,
                  enabled,
                },
              );
        setSessionSkills((current) => {
          if (!current) {
            return current;
          }
          return {
            ...current,
            skills: current.skills.map((skill) =>
              skill.path === response.path
                ? { ...skill, enabled: response.effectiveEnabled }
                : skill,
            ),
          };
        });
        setSelectedSkillPath(path);
        setSkillsRefreshVersion((value) => value + 1);
      } catch (error) {
        setSessionSkillsError(
          error instanceof Error ? error.message : String(error),
        );
      } finally {
        setUpdatingSkillPath(null);
      }
    },
    [rightPaneTarget],
  );

  const syncTerminalRunStatus = useCallback(
    (processId: string, isRunning: boolean) => {
      setTerminalRuns((current) =>
        current.map((run) =>
          run.processId === processId ? { ...run, isRunning } : run,
        ),
      );
    },
    [],
  );

  useEffect(() => {
    const requiresSessionMode = selectedPaneMode === "tasks";
    const hasSessionTarget = rightPaneTarget?.kind === "session";

    if (requiresSessionMode && rightPaneTarget && !hasSessionTarget) {
      setTerminalRuns([]);
      setSelectedTerminalRunId(null);
      setTerminalRunsError(
        "Tasks are unavailable for workflow projects. Open a workflow session to inspect tasks.",
      );
      setLoadingTerminalRuns(false);
      return;
    }

    if (
      !rightPaneTarget ||
      rightPaneTarget.kind !== "session" ||
      diffPaneCollapsed ||
      selectedPaneMode !== "tasks"
    ) {
      setLoadingTerminalRuns(false);
      return;
    }

    let cancelled = false;
    setLoadingTerminalRuns(true);
    setTerminalRunsError(null);

    getSessionTerminalRuns(rightPaneTarget.sessionId)
      .then((response) => {
        if (cancelled) {
          return;
        }
        setTerminalRuns(response.runs);
        setSelectedTerminalRunId((current) => {
          if (
            current &&
            response.runs.some((run) => run.processId === current)
          ) {
            return current;
          }
          return response.runs[0]?.processId ?? null;
        });
        if (response.unavailableReason) {
          setTerminalRunsError(response.unavailableReason);
        }
      })
      .catch((error) => {
        if (cancelled) {
          return;
        }
        setTerminalRuns([]);
        setSelectedTerminalRunId(null);
        setTerminalRunsError(
          error instanceof Error ? error.message : String(error),
        );
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingTerminalRuns(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    rightPaneTarget,
    selectedPaneMode,
    diffPaneCollapsed,
    terminalRunsRefreshVersion,
  ]);

  useEffect(() => {
    if (
      !rightPaneTarget ||
      rightPaneTarget.kind !== "session" ||
      diffPaneCollapsed ||
      selectedPaneMode !== "tasks" ||
      !selectedTerminalRunId
    ) {
      setTerminalRunOutput("");
      setTerminalRunOutputError(null);
      setLoadingTerminalRunOutput(false);
      setTerminalRunOutputIsRunning(false);
      return;
    }

    let cancelled = false;
    setLoadingTerminalRunOutput(true);
    setTerminalRunOutputError(null);

    getSessionTerminalRunOutput(
      rightPaneTarget.sessionId,
      selectedTerminalRunId,
    )
      .then((response) => {
        if (cancelled) {
          return;
        }
        setTerminalRunOutput(response.output);
        setTerminalRunOutputIsRunning(response.isRunning);
        syncTerminalRunStatus(selectedTerminalRunId, response.isRunning);
        if (response.unavailableReason) {
          setTerminalRunOutputError(response.unavailableReason);
        }
      })
      .catch((error) => {
        if (cancelled) {
          return;
        }
        setTerminalRunOutput("");
        setTerminalRunOutputIsRunning(false);
        syncTerminalRunStatus(selectedTerminalRunId, false);
        setTerminalRunOutputError(
          error instanceof Error ? error.message : String(error),
        );
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingTerminalRunOutput(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    rightPaneTarget,
    selectedPaneMode,
    diffPaneCollapsed,
    selectedTerminalRunId,
    syncTerminalRunStatus,
  ]);

  useEffect(() => {
    if (
      !rightPaneTarget ||
      rightPaneTarget.kind !== "session" ||
      diffPaneCollapsed ||
      selectedPaneMode !== "tasks" ||
      !selectedTerminalRunId ||
      !terminalRunOutputIsRunning ||
      !isPageVisible
    ) {
      return;
    }

    let cancelled = false;
    let inFlight = false;

    const pollOutput = () => {
      if (inFlight) {
        return;
      }
      inFlight = true;

      getSessionTerminalRunOutput(
        rightPaneTarget.sessionId,
        selectedTerminalRunId,
      )
        .then((response) => {
          if (cancelled) {
            return;
          }
          setTerminalRunOutput(response.output);
          setTerminalRunOutputIsRunning(response.isRunning);
          syncTerminalRunStatus(selectedTerminalRunId, response.isRunning);
          setTerminalRunOutputError(response.unavailableReason);
        })
        .catch((error) => {
          if (cancelled) {
            return;
          }
          setTerminalRunOutputIsRunning(false);
          syncTerminalRunStatus(selectedTerminalRunId, false);
          setTerminalRunOutputError(
            error instanceof Error ? error.message : String(error),
          );
        })
        .finally(() => {
          inFlight = false;
        });
    };

    pollOutput();
    const timer = window.setInterval(pollOutput, 1000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [
    rightPaneTarget,
    selectedPaneMode,
    diffPaneCollapsed,
    selectedTerminalRunId,
    terminalRunOutputIsRunning,
    isPageVisible,
    syncTerminalRunStatus,
  ]);

  useEffect(() => {
    if (
      !rightPaneTarget ||
      diffPaneCollapsed ||
      (selectedPaneMode !== "skills" && secondaryPaneMode !== "skills")
    ) {
      setLoadingSessionSkills(false);
      return;
    }

    let cancelled = false;
    setLoadingSessionSkills(true);
    setSessionSkillsError(null);

    (rightPaneTarget.kind === "session"
      ? getSessionSkills(rightPaneTarget.sessionId)
      : getWorkflowProjectSkills(rightPaneTarget.workflowKey)
    )
      .then((response) => {
        if (cancelled) {
          return;
        }
        setSessionSkills(response);
        setSelectedSkillPath((current) => {
          if (
            current &&
            response.skills.some((skill) => skill.path === current)
          ) {
            return current;
          }
          return response.skills[0]?.path ?? null;
        });
        if (response.unavailableReason) {
          setSessionSkillsError(response.unavailableReason);
        }
      })
      .catch((error) => {
        if (cancelled) {
          return;
        }
        setSessionSkills(null);
        setSelectedSkillPath(null);
        setSessionSkillsError(
          error instanceof Error ? error.message : String(error),
        );
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingSessionSkills(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    rightPaneTarget,
    selectedPaneMode,
    diffPaneCollapsed,
    skillsRefreshVersion,
    secondaryPaneMode,
  ]);

  const syncSessionWaitState = useCallback(
    async (sessionId: string, requestedTurnId?: string | null) => {
      const normalizedSessionId = sessionId.trim();
      if (!normalizedSessionId) {
        return;
      }

      if (waitSuppressSessionsRef.current.has(normalizedSessionId)) {
        return;
      }

      try {
        const state = await getCodexThreadState(
          normalizedSessionId,
          requestedTurnId,
        );
        if (activeWaitSessionRef.current !== normalizedSessionId) {
          return;
        }

        setPendingTurn((current) =>
          reconcilePendingTurnWithThreadState(
            current,
            normalizedSessionId,
            requestedTurnId,
            state,
          ),
        );
      } catch {
        // Ignore transient polling errors.
      }
    },
    [],
  );

  const scheduleSettledWaitStateSync = useCallback(
    (sessionId: string, requestedTurnId?: string | null) => {
      if (typeof window === "undefined") {
        return;
      }

      const normalizedSessionId = sessionId.trim();
      if (!normalizedSessionId) {
        return;
      }

      const normalizedRequestedTurnId =
        typeof requestedTurnId === "string" && requestedTurnId.trim().length > 0
          ? requestedTurnId.trim()
          : null;

      clearScheduledWaitStateSync();
      waitStateSyncTimeoutRef.current = window.setTimeout(() => {
        waitStateSyncTimeoutRef.current = null;
        if (activeWaitSessionRef.current !== normalizedSessionId) {
          return;
        }
        if (
          typeof document !== "undefined" &&
          document.visibilityState !== "visible"
        ) {
          return;
        }
        void syncSessionWaitState(
          normalizedSessionId,
          normalizedRequestedTurnId,
        );
      }, WAIT_STATE_SETTLE_DELAY_MS);
    },
    [clearScheduledWaitStateSync, syncSessionWaitState],
  );

  useEffect(() => {
    if (!apiReady) {
      return;
    }

    const generation = codexHomeGenerationRef.current;
    listActiveTerminals()
      .then((nextTerminals) => {
        if (codexHomeGenerationRef.current !== generation) {
          return;
        }
        setTerminals(nextTerminals);
        setLoadingTerminals(false);
      })
      .catch((error) => {
        console.error(error);
        if (codexHomeGenerationRef.current === generation) {
          setLoadingTerminals(false);
        }
      });
  }, [apiReady, selectedCodexHomeId]);

  useEffect(() => {
    if (!apiReady) {
      return;
    }

    modelFetchRequestIdRef.current += 1;
    setFetchingModels(false);
    setModels([]);
    let cancelled = false;
    const generation = codexHomeGenerationRef.current;

    Promise.all([
      listCodexModels(),
      listCodexCollaborationModes(),
      getCodexConfigDefaults(),
    ])
      .then(([modelsData, collaborationModesData, configDefaultsData]) => {
        if (cancelled || codexHomeGenerationRef.current !== generation) {
          return;
        }

        setModels((currentModels) =>
          mergeCodexModels(modelsData, currentModels),
        );
        setCollaborationModes(collaborationModesData);
        setConfigDefaults(configDefaultsData);
      })
      .catch((error) => {
        if (!cancelled && codexHomeGenerationRef.current === generation) {
          setInteractionError(
            error instanceof Error ? error.message : String(error),
          );
        }
      });

    return () => {
      cancelled = true;
    };
  }, [apiReady, selectedCodexHomeId]);

  useEffect(() => {
    if (!activeComposerSessionId) {
      setContextLeftPercent(null);
      setContextUsedTokens(null);
      setContextModelWindow(null);
      setStatusTokenUsage(null);
      return;
    }

    let cancelled = false;
    const delayMs = centerView === "terminal" ? 400 : 0;
    const timer = setTimeout(() => {
      void getSessionContext(activeComposerSessionId)
        .then((context) => {
          if (cancelled) {
            return;
          }
          setContextLeftPercent(context.contextLeftPercent);
          setContextUsedTokens(context.usedTokens);
          setContextModelWindow(context.modelContextWindow);
          setStatusTokenUsage(context.tokenUsage);
        })
        .catch(() => {
          if (cancelled) {
            return;
          }
          setContextLeftPercent(null);
          setContextUsedTokens(null);
          setContextModelWindow(null);
          setStatusTokenUsage(null);
        });
    }, delayMs);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    activeComposerSessionData?.timestamp,
    activeComposerSessionId,
    centerView,
    contextRefreshVersion,
  ]);

  useEffect(() => {
    if (!showStatusModal) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      event.preventDefault();
      setShowStatusModal(false);
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [showStatusModal]);

  useEffect(() => {
    if (!showStatusModal || !activeComposerSessionId) {
      setThreadStatusDetails(null);
      return;
    }

    let cancelled = false;
    void getCodexThreadState(activeComposerSessionId, null, {
      includeStatusDetails: true,
    })
      .then((state) => {
        if (cancelled) {
          return;
        }
        setThreadStatusDetails(state.statusDetails ?? null);
      })
      .catch(() => {
        if (cancelled) {
          return;
        }
        setThreadStatusDetails(null);
      });

    return () => {
      cancelled = true;
    };
  }, [activeComposerSessionId, showStatusModal]);

  useEffect(() => {
    clearScheduledWaitStateSync();
  }, [selectedSession, clearScheduledWaitStateSync]);

  useEffect(() => {
    if (!showRenameModal) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      event.preventDefault();
      if (renamingSession) {
        return;
      }
      setShowRenameModal(false);
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [showRenameModal, renamingSession]);

  useEffect(() => {
    if (!showAgentPicker) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      event.preventDefault();
      setShowAgentPicker(false);
      setAgentPickerRootThreadId(null);
      setSelectedAgentThreadId(null);
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [showAgentPicker]);

  const handleSessionsFull = useCallback((event: MessageEvent) => {
    const data: Session[] = JSON.parse(event.data);
    setSessions((current) => {
      if (current.length === 0) {
        // A replayed list keeps updated sessions where they were.
        return [...data].sort(
          (left, right) =>
            getSessionLastUserMessageAt(right) -
            getSessionLastUserMessageAt(left),
        );
      }

      const sessionMap = new Map(
        current.map((session) => [session.id, session]),
      );
      for (const session of data) {
        sessionMap.set(session.id, session);
      }

      return Array.from(sessionMap.values()).sort(
        (left, right) =>
          getSessionLastUserMessageAt(right) -
          getSessionLastUserMessageAt(left),
      );
    });
    setLoading(false);
  }, []);

  const handleSessionsUpdate = useCallback(
    (event: MessageEvent) => {
      const updates: Session[] = JSON.parse(event.data);
      const includesSelectedSession =
        !!selectedSession &&
        updates.some((update) => update.id === selectedSession);

      setSessions((prev) => {
        const sessionMap = new Map(prev.map((s) => [s.id, s]));
        for (const update of updates) {
          sessionMap.set(update.id, update);
        }
        return Array.from(sessionMap.values()).sort(
          (a, b) =>
            getSessionLastUserMessageAt(b) - getSessionLastUserMessageAt(a),
        );
      });

      if (includesSelectedSession) {
        setContextRefreshVersion((value) => value + 1);
        if (centerView === "session" && isPageVisible && selectedSession) {
          const requestedTurnId =
            pendingTurnRef.current?.sessionId === selectedSession
              ? pendingTurnRef.current.turnId
              : null;
          void syncSessionWaitState(selectedSession, requestedTurnId);
        }
      }
    },
    [centerView, selectedSession, isPageVisible, syncSessionWaitState],
  );

  const handleSessionsRemoved = useCallback(
    (event: MessageEvent) => {
      const payload = JSON.parse(event.data) as {
        sessionIds?: unknown;
        actorClientId?: unknown;
      };
      const sessionIds = Array.isArray(payload.sessionIds)
        ? payload.sessionIds.filter(
            (sessionId): sessionId is string =>
              typeof sessionId === "string" && sessionId.trim().length > 0,
          )
        : [];

      if (sessionIds.length === 0) {
        return;
      }

      const actorClientId =
        typeof payload.actorClientId === "string"
          ? payload.actorClientId
          : null;
      if (actorClientId !== pageClientIdRef.current) {
        return;
      }

      for (const sessionId of sessionIds) {
        removeSessionFromLocalState(sessionId);
      }
    },
    [removeSessionFromLocalState],
  );

  const handleSkillsChanged = useCallback(
    (event: MessageEvent) => {
      const payload = JSON.parse(event.data) as {
        sessionId?: unknown;
      };
      const sessionId =
        typeof payload.sessionId === "string" ? payload.sessionId.trim() : "";
      if (!sessionId) {
        return;
      }

      if (
        rightPaneTarget?.kind !== "session" ||
        rightPaneTarget.sessionId !== sessionId ||
        diffPaneCollapsed ||
        (selectedPaneMode !== "skills" && secondaryPaneMode !== "skills")
      ) {
        return;
      }

      setSkillsRefreshVersion((value) => value + 1);
    },
    [rightPaneTarget, diffPaneCollapsed, selectedPaneMode, secondaryPaneMode],
  );

  const handleCodexAppServerEvent = useCallback(
    (event: CodexAppServerEvent) => {
      publishCodexRuntimeEvent(event);
      const updateThreadStatus = (
        threadId: string,
        status: CodexThreadSummary["status"],
      ) => {
        setThreadSummaryById((current) => {
          const summary = current.get(threadId);
          if (!summary || summary.status === status) {
            return current;
          }
          const next = new Map(current);
          next.set(threadId, { ...summary, status });
          return next;
        });
        setAgentThreads((current) =>
          current.map((thread) =>
            thread.threadId === threadId ? { ...thread, status } : thread,
          ),
        );
      };

      const appendAgentActivity = (
        threadId: string,
        entry: AgentActivityEntry,
      ) => {
        setAgentActivityByThreadId((current) => {
          const next = new Map(current);
          const entries = next.get(threadId) ?? [];
          next.set(threadId, [...entries, entry].slice(-40));
          return next;
        });
      };

      if (event.type === "thread_status") {
        updateThreadStatus(event.threadId, event.status);
        return;
      }

      if (event.type === "subagent_activity") {
        const label =
          event.kind === "started"
            ? "Started"
            : event.kind === "interacted"
              ? "Interacted with"
              : "Interrupted";
        appendAgentActivity(event.agentThreadId, {
          id: `${event.itemId}:${event.kind}`,
          timestamp: Date.now(),
          label,
          detail: event.agentPath,
          tone: event.kind === "interrupted" ? "warning" : "info",
        });
        updateThreadStatus(
          event.agentThreadId,
          event.kind === "interrupted" ? "idle" : "active",
        );
        return;
      }

      if (event.type === "collab_agent_tool_call") {
        const statusLabel =
          event.status === "inProgress"
            ? "started"
            : event.status === "completed"
              ? "completed"
              : "failed";
        const receiverThreadIds =
          event.receiverThreadIds.length > 0
            ? event.receiverThreadIds
            : [event.senderThreadId];
        for (const receiverThreadId of receiverThreadIds) {
          appendAgentActivity(receiverThreadId, {
            id: `${event.itemId}:${receiverThreadId}:${event.status}`,
            timestamp: Date.now(),
            label: `${event.tool} ${statusLabel}`,
            detail: event.prompt,
            tone:
              event.status === "failed"
                ? "warning"
                : event.status === "completed"
                  ? "success"
                  : "info",
          });
          updateThreadStatus(
            receiverThreadId,
            event.status === "inProgress" ? "active" : "idle",
          );
        }
        return;
      }

      if (event.type !== "error") {
        return;
      }

      if (event.willRetry) {
        setConnectionFailureNotice({
          sessionId: event.threadId,
          turnId: event.turnId,
          message: event.error?.message || "Reconnecting...",
          detail:
            event.error?.additionalDetails ?? event.error?.message ?? null,
          willRetry: true,
          receivedAt: Date.now(),
        });
        setPendingTurn({
          sessionId: event.threadId,
          turnId: event.turnId,
        });
        return;
      }

      if (event.error?.message || event.error?.additionalDetails) {
        setConnectionFailureNotice({
          sessionId: event.threadId,
          turnId: event.turnId,
          message: event.error?.message || "Codex turn failed.",
          detail:
            event.error?.additionalDetails ?? event.error?.message ?? null,
          willRetry: false,
          receivedAt: Date.now(),
        });
      } else {
        setConnectionFailureNotice((current) =>
          current?.sessionId === event.threadId ? null : current,
        );
      }

      setPendingTurn((current) =>
        current?.sessionId === event.threadId &&
        (current.turnId === null || current.turnId === event.turnId)
          ? null
          : current,
      );
    },
    [],
  );

  const clearConnectionFailureNoticeForSession = useCallback(
    (sessionId: string | null | undefined) => {
      const normalizedSessionId = sessionId?.trim() ?? "";
      if (!normalizedSessionId) {
        return;
      }
      setConnectionFailureNotice((current) =>
        current?.sessionId === normalizedSessionId ? null : current,
      );
    },
    [],
  );

  const handleSessionsError = useCallback(() => {
    setLoading(false);
  }, []);

  // Approvals and questions a session waits on, for the session list. A
  // snapshot is fetched with every full session list; stream events keep it
  // current and are replayed over a snapshot that was in flight.
  const pendingRequestsRefreshRef = useRef<{
    id: number;
    changes: Parameters<typeof applyPendingRequestChange>[1][];
  } | null>(null);
  const pendingRequestsRefreshIdRef = useRef(0);
  // The home generation whose full session list has arrived (-1: none).
  const sessionsListGenerationRef = useRef(-1);
  const refreshPendingRequests = useCallback(() => {
    const generation = codexHomeGenerationRef.current;
    const id = ++pendingRequestsRefreshIdRef.current;
    pendingRequestsRefreshRef.current = { id, changes: [] };
    void listCodexPendingRequests().then(
      (threads) => {
        const refresh = pendingRequestsRefreshRef.current;
        if (codexHomeGenerationRef.current !== generation || refresh?.id !== id)
          return;
        pendingRequestsRefreshRef.current = null;
        let next: PendingRequestIdsByThread = {};
        for (const thread of threads) {
          if (
            !thread.approvalRequestIds.length &&
            !thread.questionRequestIds.length
          )
            continue;
          next[thread.threadId] = {
            approvals: [...thread.approvalRequestIds],
            questions: [...thread.questionRequestIds],
          };
        }
        for (const change of refresh.changes)
          next = applyPendingRequestChange(next, change);
        setPendingRequestIdsByThread(next);
      },
      () => {
        if (pendingRequestsRefreshRef.current?.id === id)
          pendingRequestsRefreshRef.current = null;
      },
    );
  }, []);
  const trackPendingRequestEvent = useCallback((event: CodexAppServerEvent) => {
    if (
      event.type !== "approval_requests_changed" &&
      event.type !== "user_input_requests_changed" &&
      event.type !== "elicitation_requests_changed"
    )
      return;
    const change = {
      kind:
        event.type === "approval_requests_changed"
          ? ("approval" as const)
          : ("question" as const),
      threadId: event.threadId,
      requestId: event.requestId,
      pending: event.pending,
    };
    pendingRequestsRefreshRef.current?.changes.push(change);
    setPendingRequestIdsByThread((current) =>
      applyPendingRequestChange(current, change),
    );
  }, []);
  const pendingRequestCounts = useMemo(
    () => countPendingRequests(pendingRequestIdsByThread),
    [pendingRequestIdsByThread],
  );

  useEffect(() => {
    if (!apiReady || !isPageVisible) {
      // No updates arrive meanwhile: take the open stream's list on return.
      sessionsListGenerationRef.current = -1;
      return;
    }

    const generation = codexHomeGenerationRef.current;
    return subscribeSessionsStream({
      onSessions: (sessions, info) => {
        if (codexHomeGenerationRef.current !== generation) return;
        // A shared connection replays its list to every new subscriber;
        // after a home switch (or a hidden page) that list is the one this
        // home's spinner waits for, otherwise the list is already here.
        if (info?.replay && sessionsListGenerationRef.current === generation)
          return;
        sessionsListGenerationRef.current = generation;
        const event = new MessageEvent("sessions", {
          data: JSON.stringify(sessions),
        });
        handleSessionsFull(event);
        publishCodexRuntimeEvent(null);
        refreshPendingRequests();
      },
      onSessionsUpdate: (sessions) => {
        if (codexHomeGenerationRef.current !== generation) return;
        const event = new MessageEvent("sessionsUpdate", {
          data: JSON.stringify(sessions),
        });
        handleSessionsUpdate(event);
      },
      onSessionsRemoved: (sessionIds) => {
        if (codexHomeGenerationRef.current !== generation) return;
        const event = new MessageEvent("sessionsRemoved", {
          data: JSON.stringify({
            sessionIds,
            actorClientId: pageClientIdRef.current,
          }),
        });
        handleSessionsRemoved(event);
      },
      onSkillsChanged: ({ sessionId }) => {
        if (codexHomeGenerationRef.current !== generation) return;
        const event = new MessageEvent("skillsChanged", {
          data: JSON.stringify({ sessionId }),
        });
        handleSkillsChanged(event);
      },
      onDiffGuides: (guides) => {
        if (codexHomeGenerationRef.current !== generation) return;
        setDiffGuidesBySession(
          Object.fromEntries(guides.map((guide) => [guide.sessionId, guide])),
        );
      },
      onCodexAppServerEvent: (event) => {
        if (codexHomeGenerationRef.current === generation) {
          trackPendingRequestEvent(event);
          handleCodexAppServerEvent(event);
        }
      },
      onError: () => {
        if (codexHomeGenerationRef.current === generation) {
          handleSessionsError();
        }
      },
    });
  }, [
    apiReady,
    isPageVisible,
    handleSessionsFull,
    handleSessionsRemoved,
    handleSessionsUpdate,
    handleSkillsChanged,
    handleCodexAppServerEvent,
    handleSessionsError,
    refreshPendingRequests,
    trackPendingRequestEvent,
    selectedCodexHomeId,
  ]);

  useEffect(() => {
    if (!terminalEnabled || !apiReady || !isPageVisible) {
      return;
    }

    const generation = codexHomeGenerationRef.current;
    return subscribeTerminalsStream({
      onTerminals: (nextTerminals) => {
        if (codexHomeGenerationRef.current !== generation) return;
        setTerminals(nextTerminals);
        setLoadingTerminals(false);
      },
      onError: () => {
        if (codexHomeGenerationRef.current === generation) {
          setLoadingTerminals(false);
        }
      },
    });
  }, [terminalEnabled, apiReady, isPageVisible, selectedCodexHomeId]);

  useEffect(() => {
    if (!apiReady || !isPageVisible) return;
    let cancelled = false;
    const generation = codexHomeGenerationRef.current;
    getDiffGuides()
      .then((guides) => {
        if (!cancelled && codexHomeGenerationRef.current === generation)
          setDiffGuidesBySession(
            Object.fromEntries(guides.map((guide) => [guide.sessionId, guide])),
          );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [apiReady, isPageVisible, selectedCodexHomeId]);

  const { sessionIds, sessionIdsKey } = useMemo(
    () => getStableSessionIds(sessions),
    [sessions],
  );

  const workflowSessionRolesRefreshKey = useMemo(
    () =>
      workflows
        .map(
          (workflow) =>
            `${workflow.key}:${workflow.boundSessionId || ""}:${workflow.schedulerLastSessionId || ""}`,
        )
        .sort()
        .join("|"),
    [workflows],
  );

  useEffect(() => {
    if (sessionIds.length === 0) {
      setThreadNameOverrides({});
      return;
    }

    let cancelled = false;
    const generation = codexHomeGenerationRef.current;
    getCodexThreadSummaries({ threadIds: sessionIds })
      .then((payload) => {
        if (cancelled || codexHomeGenerationRef.current !== generation) {
          return;
        }

        setThreadSummaryById((current) => {
          const next = new Map(current);
          for (const thread of payload.threads) {
            next.set(thread.threadId, thread);
          }
          return next;
        });

        const namesById = new Map<string, string>();
        for (const thread of payload.threads) {
          const name = thread.name?.trim();
          if (!name) {
            continue;
          }
          namesById.set(thread.threadId, name);
        }

        setThreadNameOverrides((current) => {
          const next: Record<string, string> = {};
          for (const id of sessionIds) {
            const name = namesById.get(id) ?? current[id];
            if (name) {
              next[id] = name;
            }
          }
          return next;
        });
      })
      .catch(() => {
        // Ignore summary refresh failures; session list still works without names.
      });

    return () => {
      cancelled = true;
    };
  }, [sessionIdsKey]);

  useEffect(() => {
    if (sessionIdsKey.length === 0 || workflows.length === 0) {
      setSessionWorkflowRolesById({});
      return;
    }

    if (!workflowEnabled || !apiReady || !isPageVisible) {
      return;
    }

    let cancelled = false;
    const generation = codexHomeGenerationRef.current;
    getWorkflowSessionRolesRequest(sessionIds)
      .then((roles) => {
        if (cancelled || codexHomeGenerationRef.current !== generation) {
          return;
        }

        const next: Record<string, WorkflowSessionRole | null> = {};
        for (const { sessionId, role } of roles) {
          next[sessionId] = role;
        }
        setSessionWorkflowRolesById(next);
      })
      .catch(() => {
        if (cancelled) {
          return;
        }
        setSessionWorkflowRolesById({});
      });

    return () => {
      cancelled = true;
    };
  }, [
    workflowEnabled,
    apiReady,
    isPageVisible,
    sessionIdsKey,
    workflows.length,
    workflowSessionRolesRefreshKey,
  ]);

  useEffect(() => {
    if (sessionIdsKey.length === 0) {
      setSessionTerminalRolesById({});
      return;
    }

    if (!terminalEnabled || !apiReady || !isPageVisible) {
      return;
    }

    let cancelled = false;
    getTerminalSessionRolesRequest(sessionIds)
      .then((roles) => {
        if (cancelled) {
          return;
        }

        const next: Record<string, TerminalSessionRoleSummary | null> = {};
        for (const role of roles) {
          next[role.sessionId] = role;
        }
        setSessionTerminalRolesById(next);
      })
      .catch(() => {
        if (cancelled) {
          return;
        }
        setSessionTerminalRolesById({});
      });

    return () => {
      cancelled = true;
    };
  }, [
    terminalEnabled,
    apiReady,
    isPageVisible,
    sessionIds,
    sessionIdsKey,
    terminals,
  ]);

  const filteredSessions = useMemo(() => {
    if (!selectedProject) {
      return sessionsWithThreadNames;
    }
    return sessionsWithThreadNames.filter((s) => s.project === selectedProject);
  }, [sessionsWithThreadNames, selectedProject]);

  useEffect(() => {
    if (centerView !== "session" || selectedSession) {
      return;
    }

    const firstSessionId =
      filteredSessions.find((session) => !session.origin?.attached)?.id ?? null;
    if (!firstSessionId) {
      return;
    }

    setSelectedSession(firstSessionId);
  }, [centerView, filteredSessions, selectedSession]);

  const terminalProjects = useMemo(
    () => [...new Set(terminals.map((terminal) => terminal.project))].sort(),
    [terminals],
  );

  const filteredTerminals = useMemo(() => {
    if (!selectedTerminalProject) {
      return terminals;
    }
    return terminals.filter(
      (terminal) => terminal.project === selectedTerminalProject,
    );
  }, [terminals, selectedTerminalProject]);

  const terminalListItems = useMemo(
    () => filteredTerminals.map(buildTerminalListItem),
    [filteredTerminals],
  );

  useEffect(() => {
    const hasPendingSelectedTerminal =
      !!pendingTerminalSelectionId &&
      terminals.some(
        (terminal) =>
          terminal.id === pendingTerminalSelectionId ||
          terminal.terminalId === pendingTerminalSelectionId,
      );

    if (pendingTerminalSelectionId && !hasPendingSelectedTerminal) {
      return;
    }

    if (terminals.length === 0) {
      setSelectedTerminalId(null);
      return;
    }

    if (pendingTerminalSelectionId && hasPendingSelectedTerminal) {
      setPendingTerminalSelectionId(null);
    }

    if (
      selectedTerminalId &&
      terminals.some((terminal) => terminal.id === selectedTerminalId)
    ) {
      return;
    }

    setSelectedTerminalId(terminals[0]?.id ?? null);
  }, [pendingTerminalSelectionId, selectedTerminalId, terminals]);

  useEffect(() => {
    if (!pendingWorkflowSelectionKey) {
      return;
    }

    if (
      selectedWorkflowKey !== pendingWorkflowSelectionKey ||
      workflows.some((workflow) => workflow.key === pendingWorkflowSelectionKey)
    ) {
      setPendingWorkflowSelectionKey(null);
    }
  }, [pendingWorkflowSelectionKey, selectedWorkflowKey, workflows]);

  useEffect(() => {
    const nextSelection = resolveWorkflowSelection({
      workflows,
      selectedWorkflowKey,
      pendingWorkflowKey: pendingWorkflowSelectionKey,
      workflowDetail,
      actionBusy: workflowActionBusy,
    });

    if (nextSelection.shouldClearWorkflowDetail) {
      setSelectedWorkflowKey(null);
      setWorkflowDetail(null);
      return;
    }

    if (nextSelection.nextSelectedWorkflowKey === selectedWorkflowKey) {
      return;
    }

    setSelectedWorkflowKey(nextSelection.nextSelectedWorkflowKey);
  }, [
    pendingWorkflowSelectionKey,
    selectedWorkflowKey,
    workflowActionBusy,
    workflowDetail,
    workflows,
  ]);

  const modelFetchCwd =
    activeComposerSessionData?.project?.trim() ||
    selectedTerminalData?.cwd?.trim() ||
    workflowRightPaneProjectPath?.trim() ||
    selectedProject?.trim() ||
    null;
  const handleFetchModels = useCallback(async () => {
    if (fetchingModels) {
      return;
    }

    const requestId = modelFetchRequestIdRef.current + 1;
    modelFetchRequestIdRef.current = requestId;
    const generation = codexHomeGenerationRef.current;
    setFetchingModels(true);
    setInteractionError(null);
    try {
      const fetchedModels = await fetchCodexModels(modelFetchCwd);
      if (
        modelFetchRequestIdRef.current !== requestId ||
        codexHomeGenerationRef.current !== generation
      ) {
        return;
      }
      setModels((currentModels) => {
        return mergeCodexModels(currentModels, fetchedModels);
      });
      showCommandNoticeForDuration(
        `Fetched ${fetchedModels.length} models and merged them with the existing list.`,
      );
    } catch (error) {
      if (
        modelFetchRequestIdRef.current !== requestId ||
        codexHomeGenerationRef.current !== generation
      ) {
        return;
      }
      setInteractionError(
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      if (modelFetchRequestIdRef.current === requestId) {
        setFetchingModels(false);
      }
    }
  }, [fetchingModels, modelFetchCwd, showCommandNoticeForDuration]);

  const filteredModels = useMemo(
    () => models.filter((model) => !model.hidden),
    [models],
  );
  const availableModeKeys = useMemo(
    () =>
      new Set(
        collaborationModes
          .map((mode) => mode.mode.trim())
          .filter((mode) => mode.length > 0),
      ),
    [collaborationModes],
  );
  const hasPlanMode = useMemo(
    () => collaborationModes.length === 0 || availableModeKeys.has("plan"),
    [collaborationModes.length, availableModeKeys],
  );
  const normalizeModeKey = useCallback(
    (mode: string | null | undefined): CollaborationModeKey => {
      const normalizedMode = typeof mode === "string" ? mode.trim() : "";
      if (!normalizedMode) {
        return DEFAULT_MODE_KEY;
      }

      if (normalizedMode === "plan" && !hasPlanMode) {
        return DEFAULT_MODE_KEY;
      }

      if (
        collaborationModes.length > 0 &&
        normalizedMode !== DEFAULT_MODE_KEY &&
        !availableModeKeys.has(normalizedMode)
      ) {
        return DEFAULT_MODE_KEY;
      }

      return normalizedMode;
    },
    [availableModeKeys, collaborationModes.length, hasPlanMode],
  );
  const isPlanModeEnabled = selectedModeKey === "plan";
  const isNonDefaultModeEnabled = selectedModeKey !== DEFAULT_MODE_KEY;
  const isCustomModeEnabled = isNonDefaultModeEnabled && !isPlanModeEnabled;
  const selectedModeOption = useMemo(
    () =>
      collaborationModes.find((mode) => mode.mode === selectedModeKey) ?? null,
    [collaborationModes, selectedModeKey],
  );
  const selectedSessionAudioInput = useMemo(() => {
    const modelId = selectedModeOption?.model || selectedModelId;
    const model =
      models.find((entry) => entry.id === modelId) ??
      (modelId ? null : (models.find((entry) => entry.isDefault) ?? null));
    return { unavailableReason: audioAttachmentUnavailableReason(model) };
  }, [models, selectedModeOption?.model, selectedModelId]);
  const selectedModeLabel = useMemo(() => {
    if (selectedModeOption?.name.trim()) {
      return selectedModeOption.name.trim();
    }
    if (selectedModeKey === "plan") {
      return "Plan";
    }
    if (selectedModeKey === DEFAULT_MODE_KEY) {
      return "Default";
    }
    return selectedModeKey;
  }, [selectedModeKey, selectedModeOption]);
  const modePickerOptions = useMemo(() => {
    const options = new Map<
      string,
      {
        mode: string;
        label: string;
      }
    >();
    options.set(DEFAULT_MODE_KEY, {
      mode: DEFAULT_MODE_KEY,
      label: "Default",
    });
    for (const mode of collaborationModes) {
      const modeKey = mode.mode.trim();
      if (!modeKey || options.has(modeKey)) {
        continue;
      }
      options.set(modeKey, {
        mode: modeKey,
        label: mode.name.trim() || modeKey,
      });
    }
    return [...options.values()];
  }, [collaborationModes]);
  const modeToggleClassName = isPlanModeEnabled
    ? "border-blue-500/50 bg-blue-500/20 text-blue-200 hover:bg-blue-500/25"
    : isCustomModeEnabled
      ? "border-amber-500/50 bg-amber-500/20 text-amber-200 hover:bg-amber-500/25"
      : "border-transparent text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100";
  const modeToggleTitle = !hasPlanMode
    ? "Plan mode is unavailable for this session"
    : isCustomModeEnabled
      ? `Current mode: ${selectedModeLabel}`
      : "Toggle Plan mode";

  const getSessionMode = useCallback(
    (sessionId: string | null): CollaborationModeKey => {
      if (!sessionId) {
        return DEFAULT_MODE_KEY;
      }

      return normalizeModeKey(sessionModeById[sessionId] ?? DEFAULT_MODE_KEY);
    },
    [normalizeModeKey, sessionModeById],
  );

  const setSessionMode = useCallback(
    (sessionId: string, mode: CollaborationModeKey) => {
      const normalizedMode = normalizeModeKey(mode);

      setSessionModeById((current) => {
        if (current[sessionId] === normalizedMode) {
          return current;
        }
        return {
          ...current,
          [sessionId]: normalizedMode,
        };
      });

      if (selectedSession === sessionId) {
        setSelectedModeKey(normalizedMode);
      }
    },
    [normalizeModeKey, selectedSession],
  );

  const effortOptions = useMemo(() => {
    const selectedModel =
      filteredModels.find((model) => model.id === selectedModelId) ?? null;

    const effortSet = new Set<CodexReasoningEffort>();

    // Max and ultra are app-server capabilities. Older model catalogs may not
    // advertise them even though the current Codex runtime accepts both.
    effortSet.add("max");
    effortSet.add("ultra");

    if (selectedModel && selectedModel.supportedReasoningEfforts.length > 0) {
      for (const effort of selectedModel.supportedReasoningEfforts) {
        effortSet.add(effort);
      }
    } else {
      for (const model of filteredModels) {
        for (const effort of model.supportedReasoningEfforts) {
          effortSet.add(effort);
        }
      }
    }

    if (selectedEffort) {
      effortSet.add(selectedEffort);
    }

    const knownEfforts = REASONING_EFFORTS.filter((effort) =>
      effortSet.has(effort),
    );
    const customEfforts = [...effortSet].filter(
      (effort) => !REASONING_EFFORTS.includes(effort),
    );
    return [...knownEfforts, ...customEfforts];
  }, [filteredModels, selectedModelId, selectedEffort]);
  const effortPickerOptions = useMemo<CodexValuePickerOption[]>(
    () =>
      effortOptions.map((effort) => ({
        value: effort,
        label: effort,
        description:
          effort === "max"
            ? "Maximum reasoning depth for the hardest problems"
            : effort === "ultra"
              ? "Maximum reasoning with automatic task delegation"
              : undefined,
      })),
    [effortOptions],
  );
  const effectiveModelId = useMemo(
    () =>
      getEffectiveModelId({
        selectedModelId,
        selectedModeOption,
        configDefaults,
        models,
      }),
    [configDefaults, models, selectedModeOption, selectedModelId],
  );
  const selectedTierModel = models.find(
    (model) => model.id === effectiveModelId,
  );
  const availableServiceTiers = selectedTierModel?.serviceTiers ?? [];
  useEffect(() => {
    setSelectedServiceTier("");
  }, [effectiveModelId, selectedCodexHomeId]);
  const serviceTierInput = useCallback(
    (modelId?: string | null) => {
      const model = models.find(
        (entry) => entry.id === (modelId || effectiveModelId),
      );
      return { serviceTier: serviceTierOverride(model, selectedServiceTier) };
    },
    [effectiveModelId, models, selectedServiceTier],
  );
  const tierControl = (
    <ServiceTierSelect
      tiers={availableServiceTiers}
      value={selectedServiceTier}
      onChange={setSelectedServiceTier}
    />
  );

  const effectiveModelLabel = useMemo(
    () => getModelDisplayName(models, effectiveModelId),
    [effectiveModelId, models],
  );
  const effectiveReasoningEffort = useMemo(
    () =>
      getEffectiveReasoningEffort({
        selectedEffort,
        selectedModeKey,
        selectedModeOption,
        configDefaults,
        models,
        effectiveModelId,
      }),
    [
      configDefaults,
      effectiveModelId,
      models,
      selectedEffort,
      selectedModeKey,
      selectedModeOption,
    ],
  );
  const modelControlLabel = useMemo(
    () => getModelControlLabel(models, effectiveModelId),
    [effectiveModelId, models],
  );
  const effortControlLabel = useMemo(
    () => getEffortControlLabel(effectiveReasoningEffort),
    [effectiveReasoningEffort],
  );
  const modelValueLabel = useMemo(
    () => getModelValueLabel(models, effectiveModelId),
    [effectiveModelId, models],
  );
  const effortValueLabel = getEffortValueLabel(effectiveReasoningEffort);
  const statusFastModeLabel = useMemo(() => {
    if (!threadStatusDetails) {
      return "Unavailable";
    }
    const tier = threadStatusDetails.serviceTier;
    return (
      models
        .flatMap((model) => model.serviceTiers ?? [])
        .find((entry) => entry.id === tier)?.name ??
      tier ??
      "Default"
    );
  }, [threadStatusDetails, models]);
  const statusProviderRows = useMemo(() => {
    if (!threadStatusDetails) {
      return [];
    }

    if (
      threadStatusDetails.authMode === "chatgpt" ||
      threadStatusDetails.authMode === "chatgptAuthTokens" ||
      threadStatusDetails.authMode === "agentIdentity"
    ) {
      return [];
    }

    const provider = threadStatusDetails.provider;
    const providerId = provider?.id || null;
    const apiKeyMasked = provider?.apiKeyMasked || null;
    const providerValue = provider?.url
      ? `${providerId ?? "Unavailable"} - ${provider.url}`
      : providerId || "Unavailable";

    return [
      {
        label: "Provider",
        value: providerValue,
      },
      {
        label: "API key",
        value: apiKeyMasked || "Unavailable",
      },
    ];
  }, [threadStatusDetails]);
  useEffect(() => {
    if (!selectedEffort) {
      return;
    }

    if (!effortOptions.includes(selectedEffort)) {
      setSelectedEffort("");
    }
  }, [effortOptions, selectedEffort]);

  useEffect(() => {
    setSelectedModeKey((current) => normalizeModeKey(current));
    setSessionModeById((current) => {
      let hasChanges = false;
      const next: Record<string, CollaborationModeKey> = {};
      for (const [sessionId, mode] of Object.entries(current)) {
        const normalizedMode = normalizeModeKey(mode);
        next[sessionId] = normalizedMode;
        if (normalizedMode !== mode) {
          hasChanges = true;
        }
      }
      return hasChanges ? next : current;
    });
  }, [normalizeModeKey]);

  useEffect(() => {
    persistSessionModeMap(sessionModeById, selectedCodexHomeId);
  }, [selectedCodexHomeId, sessionModeById]);

  useEffect(() => {
    persistMessageHistoryMap(messageHistoryBySession, selectedCodexHomeId);
  }, [messageHistoryBySession, selectedCodexHomeId]);

  useEffect(() => {
    persistTrackedSessionStatuses(
      trackedSessionStatuses,
      undefined,
      selectedCodexHomeId,
    );
  }, [selectedCodexHomeId, trackedSessionStatuses]);

  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      if (
        event.key !== null &&
        event.key !== getSessionStatusStorageKey(selectedCodexHomeId)
      ) {
        return;
      }
      setTrackedSessionStatuses(
        readTrackedSessionStatuses(undefined, selectedCodexHomeId),
      );
    };

    window.addEventListener("storage", handleStorage);
    return () => {
      window.removeEventListener("storage", handleStorage);
    };
  }, [selectedCodexHomeId]);

  useEffect(() => {
    if (!activeComposerSessionId) {
      return;
    }
    setSelectedModeKey(getSessionMode(activeComposerSessionId));
  }, [activeComposerSessionId, getSessionMode]);

  const selectSessionIfAvailable = useCallback(
    (sessionId: string) => {
      const normalizedSessionId = normalizeSessionSelectionId(sessionId);
      if (!normalizedSessionId) {
        return;
      }

      const requestId = sessionSelectionRequestIdRef.current + 1;
      sessionSelectionRequestIdRef.current = requestId;

      if (
        isKnownSessionSelection(normalizedSessionId, sessionsWithThreadNames)
      ) {
        setSelectedSession(normalizedSessionId);
        setCenterView("session");
        setInteractionError(null);
        if (sidePanesCoverPage) {
          setSidebarCollapsed(true);
        }
        return;
      }

      void (async () => {
        const exists = await ensureSessionExistsForUse(normalizedSessionId);
        if (!exists || sessionSelectionRequestIdRef.current !== requestId) {
          return;
        }

        setSelectedSession(normalizedSessionId);
        setCenterView("session");
        setInteractionError(null);
        if (sidePanesCoverPage) {
          setSidebarCollapsed(true);
        }
      })();
    },
    [ensureSessionExistsForUse, sidePanesCoverPage, sessionsWithThreadNames],
  );

  const handleSelectSession = useCallback(
    (sessionId: string) => {
      selectSessionIfAvailable(sessionId);
    },
    [selectSessionIfAvailable],
  );

  const handleSelectCodex = useCallback(() => {
    sessionSelectionRequestIdRef.current += 1;
    setCenterView("session");
    setInteractionError(null);
    if (sidePanesCoverPage) {
      setSidebarCollapsed(true);
    }
  }, [sidePanesCoverPage]);

  const handleSelectWorkflow = useCallback(
    (workflowKey?: string) => {
      sessionSelectionRequestIdRef.current += 1;
      if (workflowKey) {
        setSelectedWorkflowKey(workflowKey);
      } else if (!selectedWorkflowKey && workflows.length > 0) {
        setSelectedWorkflowKey(workflows[0]?.key ?? null);
      }
      setCenterView("workflow");
      setInteractionError(null);
      setDiffPaneCollapsed(true);
      if (sidePanesCoverPage) {
        setSidebarCollapsed(true);
      }
    },
    [sidePanesCoverPage, selectedWorkflowKey, workflows],
  );

  const handleOpenWorkflowForSession = useCallback(() => {
    if (!selectedSessionWorkflowMatch) {
      return;
    }
    setSelectedWorkflowProject((current) =>
      projectFilterShowing(
        current,
        selectedSessionWorkflowMatch.workflow.projectRoot,
      ),
    );
    setSelectedWorkflowTaskId(
      selectedSessionWorkflowMatch.role === "task"
        ? selectedSessionWorkflowMatch.taskId
        : null,
    );
    handleSelectWorkflow(selectedSessionWorkflowMatch.workflow.key);
  }, [handleSelectWorkflow, selectedSessionWorkflowMatch]);

  const handleSelectTerminal = useCallback(
    (terminalId?: string) => {
      setPendingTerminalSelectionId(null);
      if (terminalId) {
        setSelectedTerminalId(terminalId);
      } else if (!selectedTerminalId && terminals.length > 0) {
        setSelectedTerminalId(terminals[0]?.id ?? null);
      }
      setCenterView("terminal");
      setInteractionError(null);
      if (sidePanesCoverPage) {
        setSidebarCollapsed(true);
      }
    },
    [sidePanesCoverPage, selectedTerminalId, terminals],
  );

  const handleOpenTerminalForSession = useCallback(() => {
    const terminalId = selectedSessionTerminalRole?.terminalId?.trim() ?? "";
    if (!terminalId) {
      return;
    }

    const terminal =
      terminals.find(
        (candidate) =>
          candidate.id === terminalId || candidate.terminalId === terminalId,
      ) ?? null;
    if (terminal?.project) {
      setSelectedTerminalProject((current) =>
        projectFilterShowing(current, terminal.project),
      );
    }
    handleSelectTerminal(terminalId);
  }, [handleSelectTerminal, selectedSessionTerminalRole, terminals]);

  const handleSelectLeftPaneItem = useCallback(
    (id: string) => {
      if (centerView === "terminal") {
        handleSelectTerminal(id);
        return;
      }
      if (centerView === "workflow") {
        handleSelectWorkflow(id);
        return;
      }
      handleSelectSession(id);
    },
    [
      centerView,
      handleSelectSession,
      handleSelectTerminal,
      handleSelectWorkflow,
    ],
  );

  const terminalCurrentCwd =
    selectedTerminalProject?.trim() ||
    selectedTerminalData?.cwd?.trim() ||
    selectedProject?.trim() ||
    selectedSessionData?.project?.trim() ||
    "";

  const sessionCurrentCwd =
    selectedProject?.trim() || selectedSessionData?.project?.trim() || "";

  const handleCreateTerminal = useCallback(
    async (cwdOverride?: string): Promise<boolean> => {
      const normalizedOverride =
        typeof cwdOverride === "string" ? cwdOverride.trim() : "";
      const cwd =
        normalizedOverride ||
        resolveNewSessionCwdForCreate(newSessionCwd, terminalCurrentCwd);

      if (!cwd) {
        setInteractionError(
          "Set a project path before creating a new terminal.",
        );
        return false;
      }

      setCreatingSession(true);
      setInteractionError(null);

      try {
        const created = await createTerminal({ cwd });
        setPendingTerminalSelectionId(created.terminalId);
        setSelectedTerminalProject((current) =>
          projectFilterShowing(current, created.cwd),
        );
        setSelectedTerminalId(created.terminalId);
        setCenterView("terminal");
        if (sidePanesCoverPage) {
          setSidebarCollapsed(true);
        }
        return true;
      } catch (error) {
        setInteractionError(
          error instanceof Error ? error.message : String(error),
        );
        return false;
      } finally {
        setCreatingSession(false);
      }
    },
    [sidePanesCoverPage, newSessionCwd, terminalCurrentCwd],
  );

  const handleCreateSession = useCallback(
    async (cwdOverride?: string, initialDraft?: string): Promise<boolean> => {
      const normalizedOverride =
        typeof cwdOverride === "string" ? cwdOverride.trim() : "";
      const cwd =
        normalizedOverride ||
        resolveNewSessionCwdForCreate(newSessionCwd, sessionCurrentCwd);

      if (!cwd) {
        setInteractionError(
          "Set a project path before creating a new session.",
        );
        return false;
      }

      const generation = codexHomeGenerationRef.current;
      setCreatingSession(true);
      setInteractionError(null);

      try {
        const created = await createCodexThread({
          cwd,
          ...(selectedModelId ? { model: selectedModelId } : {}),
          ...(selectedEffort ? { effort: selectedEffort } : {}),
        });
        if (codexHomeGenerationRef.current !== generation) {
          return false;
        }

        // A rollout may not exist until the first turn. Show the session and
        // its project immediately, without overwriting an earlier stream update.
        const createdAt = Date.now();
        const session: Session = {
          id: created.threadId,
          display: "(new session)",
          createdAt,
          lastUserMessageAt: createdAt,
          timestamp: createdAt,
          project: cwd,
          projectName: getPathBaseName(cwd),
        };
        setSessions((current) =>
          current.some((item) => item.id === session.id)
            ? current
            : [session, ...current].sort(
                (left, right) =>
                  getSessionLastUserMessageAt(right) -
                  getSessionLastUserMessageAt(left),
              ),
        );

        // A brand-new thread may not have a materialized rollout yet.
        // Suppress wait-state polling until the first user message is sent.
        waitSuppressSessionsRef.current.add(created.threadId);
        freshSessionIdsRef.current.add(created.threadId);
        firstMessageHookDoneSessionsRef.current.delete(created.threadId);
        if (initialDraft) requestComposerDraft(created.threadId, initialDraft);
        setSelectedSession(created.threadId);
        setCenterView("session");
        if (sidePanesCoverPage) {
          setSidebarCollapsed(true);
        }
        return true;
      } catch (error) {
        if (codexHomeGenerationRef.current === generation) {
          setInteractionError(
            error instanceof Error ? error.message : String(error),
          );
        }
        return false;
      } finally {
        if (codexHomeGenerationRef.current === generation) {
          setCreatingSession(false);
        }
      }
    },
    [
      newSessionCwd,
      selectedModelId,
      selectedEffort,
      sidePanesCoverPage,
      sessionCurrentCwd,
    ],
  );

  const selectLeftEntry = useCallback(
    (entry: PluginPaneEntry) => {
      const shell = SHELL_LEFT_PANE_KEYS.has(entry.key);
      setLeftPluginKey(shell ? null : entry.key);
      if (!shell) {
        // On a phone the center view is the point; the drawer gets out of the way.
        if (entry.main && sidePanesCoverPage) setSidebarCollapsed(true);
        else openLeftPane();
      } else if (entry.key === "workflow") handleSelectWorkflow();
      else if (entry.key === "terminal") handleSelectTerminal();
      else handleSelectCodex();
      if (pluginRegistry) void entry.open(pluginRegistry.context.getSnapshot());
    },
    [
      openLeftPane,
      handleSelectWorkflow,
      handleSelectTerminal,
      handleSelectCodex,
      pluginRegistry,
      sidePanesCoverPage,
    ],
  );

  function createPanePlugin(side: "left" | "right") {
    if (creatingSession) return;
    const cwd =
      newSessionCwd.trim() ||
      activeComposerSessionData?.project ||
      selectedProject ||
      workflowRightPaneProjectPath ||
      terminalCurrentCwd;
    const draft = `Help me create a Codex Deck plugin for the ${side} pane. Ask what I want it to do, then build an installable plugin folder with plugin.json and a self-contained client.mjs whose default export { apply(ctx) } calls ctx.panes.register("${side}", { id, title, component }) with a { mount(el, props) } component styled with the --deck-* theme tokens.`;
    setLeftPluginKey(null);
    void handleCreateSession(cwd, draft).then((created) => {
      if (created && sidePanesCoverPage) setDiffPaneCollapsed(true);
    });
  }

  const upsertSessionInLocalState = useCallback((session: Session) => {
    setSessions((current) => {
      const sessionMap = new Map(current.map((item) => [item.id, item]));
      const existing = sessionMap.get(session.id);
      sessionMap.set(
        session.id,
        existing
          ? {
              ...session,
              origin: session.origin ?? existing.origin,
              createdAt: existing.createdAt,
              lastUserMessageAt: existing.lastUserMessageAt,
              timestamp: existing.timestamp,
            }
          : session,
      );
      return Array.from(sessionMap.values()).sort(
        (left, right) =>
          getSessionLastUserMessageAt(right) -
          getSessionLastUserMessageAt(left),
      );
    });
  }, []);

  const ensureSessionVisibleInLocalState = useCallback(
    async (sessionId: string, projectRoot: string): Promise<void> => {
      const normalizedSessionId = sessionId.trim();
      const normalizedProjectRoot = projectRoot.trim();
      if (!normalizedSessionId) {
        return;
      }

      try {
        const payload = await getCodexThreadSummaries({
          threadIds: [normalizedSessionId],
        });
        const thread = payload.threads.find(
          (item) => item.threadId === normalizedSessionId,
        );
        if (thread) {
          upsertSessionInLocalState(toSessionFromThreadSummary(thread));
          return;
        }
      } catch {
        // Fall back to a minimal local entry so the new session is selectable immediately.
      }

      const createdAt = Date.now();
      upsertSessionInLocalState({
        id: normalizedSessionId,
        display: "(new session)",
        createdAt,
        lastUserMessageAt: createdAt,
        timestamp: createdAt,
        project: normalizedProjectRoot,
        projectName: normalizedProjectRoot
          ? getPathBaseName(normalizedProjectRoot)
          : "",
      });
    },
    [upsertSessionInLocalState],
  );

  const refreshWorkflowSidebar = useCallback(
    async (workflowKey: string | null = selectedWorkflowKey) => {
      setInteractionError(null);
      notifyWorkflowMutation(workflowKey);
    },
    [selectedWorkflowKey],
  );

  const refreshSelectedWorkflow = useCallback(
    async (workflowKey: string | null = selectedWorkflowKey) => {
      setInteractionError(null);
      notifyWorkflowMutation(workflowKey);
      return null;
    },
    [selectedWorkflowKey],
  );

  const resolveWorkflowCreateProjectRoot = useCallback(() => {
    return (
      workflowCreateProjectRoot.trim() ||
      workflowCreateImportedDraft?.projectRoot ||
      workflowCreateChatProjectRoot.trim() ||
      selectedWorkflowSummary?.projectRoot ||
      selectedWorkflowProject ||
      selectedProject ||
      selectedSessionData?.project ||
      ""
    );
  }, [
    selectedProject,
    selectedSessionData?.project,
    selectedWorkflowProject,
    selectedWorkflowSummary?.projectRoot,
    workflowCreateChatProjectRoot,
    workflowCreateImportedDraft?.projectRoot,
    workflowCreateProjectRoot,
  ]);

  const resetWorkflowCreateFields = useCallback(() => {
    setWorkflowCreateTitle("");
    setWorkflowCreateRequest("");
    setWorkflowCreateId("");
    setWorkflowCreateTargetBranch("");
    setWorkflowCreateTaskCount("1");
    setWorkflowCreateMaxParallel("1");
    setWorkflowCreateTasksJson("");
    setWorkflowCreateSequential(false);
  }, []);

  const resetWorkflowCreateChatState = useCallback(() => {
    workflowCreateChatAbortRequestedRef.current = true;
    workflowCreateChatRequestIdRef.current += 1;
    workflowCreateChatActiveSessionIdRef.current = null;
    cancelWorkflowCreateChatPolling();
    setWorkflowCreateMode("chat");
    setWorkflowCreateChatSessionId(null);
    setWorkflowCreateChatProjectRoot("");
    setWorkflowCreateChatInput("");
    setWorkflowCreateChatPreviewMessage(null);
    setWorkflowCreateChatPendingTurnId(null);
    setWorkflowCreateImportedDraft(null);
  }, [cancelWorkflowCreateChatPolling]);

  const closeWorkflowCreateModal = useCallback(
    (options?: { resetFields?: boolean }) => {
      setShowWorkflowCreateModal(false);
      resetWorkflowCreateChatState();
      if (options?.resetFields) {
        resetWorkflowCreateFields();
      }
    },
    [resetWorkflowCreateChatState, resetWorkflowCreateFields],
  );

  const applyWorkflowCreateImportedDraft = useCallback(
    (
      draft: StrictTaskCreateImportedDraft,
      detail: WorkflowDetailResponse,
    ): void => {
      setWorkflowCreateImportedDraft(draft);
      setWorkflowCreateProjectRoot(
        detail.summary.projectRoot || draft.projectRoot,
      );
      setWorkflowCreateTitle(detail.summary.title || draft.workflowId);
      setWorkflowCreateRequest(detail.summary.request || "");
      setWorkflowCreateId(detail.summary.id || draft.workflowId);
      setWorkflowCreateTargetBranch(detail.summary.targetBranch || "");
      setWorkflowCreateTaskCount(String(Math.max(detail.tasks.length, 1)));
      setWorkflowCreateMaxParallel(
        String(
          Math.max(
            1,
            detail.settings.maxParallel ?? detail.summary.maxParallel ?? 1,
          ),
        ),
      );
      setWorkflowCreateTasksJson(buildWorkflowCreateTasksJson(detail.tasks));
      setWorkflowCreateSequential(false);
      setWorkflowCreateMode("manual");
    },
    [],
  );

  const resolveWorkflowCreateImportedDraft = useCallback(
    async (
      projectRoot: string,
      workflowFileName: string,
      requestId?: number,
    ) => {
      const normalizedProjectRoot = projectRoot.trim().replace(/[/\\]+$/, "");
      const workflowList = await listWorkflowsRequest();
      if (
        requestId !== undefined &&
        !isWorkflowCreateChatRequestCurrent(requestId)
      ) {
        return null;
      }
      const importedDraft = resolveStrictTaskCreateDraft(
        workflowList,
        normalizedProjectRoot,
        workflowFileName,
      );
      if (!importedDraft) {
        throw new Error(
          `Could not find workflow draft ${workflowFileName} in ${projectRoot}.`,
        );
      }
      const detail = await getWorkflowDetailRequest(importedDraft.workflowKey);
      if (
        requestId !== undefined &&
        !isWorkflowCreateChatRequestCurrent(requestId)
      ) {
        return null;
      }
      const hydratedDraft: StrictTaskCreateImportedDraft = {
        ...importedDraft,
        boundSessionId: detail.boundSessionId,
      };
      applyWorkflowCreateImportedDraft(hydratedDraft, detail);
      return hydratedDraft;
    },
    [applyWorkflowCreateImportedDraft, isWorkflowCreateChatRequestCurrent],
  );

  const refreshWorkflowCreateChatSnapshot = useCallback(
    async (
      sessionId: string,
      projectRoot: string,
      turnId?: string | null,
      requestId?: number,
    ): Promise<WorkflowCreateChatSnapshot | null> => {
      const messages = await getConversation(sessionId);
      if (
        requestId !== undefined &&
        !isWorkflowCreateChatRequestCurrent(requestId)
      ) {
        return null;
      }
      setWorkflowCreateChatPreviewMessage(
        getLatestWorkflowCreatePreviewMessage(messages),
      );

      const directive = getStrictTaskCreateDirectiveFromMessages(
        messages,
        turnId,
      );
      const snapshot: WorkflowCreateChatSnapshot = { directive, messages };
      if (directive.kind === "request-approve") {
        try {
          await resolveWorkflowCreateImportedDraft(
            projectRoot,
            directive.workflowFileName,
            requestId,
          );
        } catch (error) {
          if (
            requestId !== undefined &&
            !isWorkflowCreateChatRequestCurrent(requestId)
          ) {
            return snapshot;
          }
          setInteractionError(
            error instanceof Error ? error.message : String(error),
          );
        }
      } else {
        if (
          requestId !== undefined &&
          !isWorkflowCreateChatRequestCurrent(requestId)
        ) {
          return snapshot;
        }
        setWorkflowCreateImportedDraft(null);
      }
      return snapshot;
    },
    [isWorkflowCreateChatRequestCurrent, resolveWorkflowCreateImportedDraft],
  );

  const waitForWorkflowCreateChatTurnToSettle = useCallback(
    async (
      sessionId: string,
      projectRoot: string,
      turnId: string,
      requestId: number,
    ) => {
      const normalizedSessionId = sessionId.trim();
      const normalizedProjectRoot = projectRoot.trim();
      const normalizedTurnId = turnId.trim();
      if (!normalizedSessionId || !normalizedProjectRoot || !normalizedTurnId) {
        return;
      }

      let pendingTurnState: PendingTurn | null = {
        sessionId: normalizedSessionId,
        turnId: normalizedTurnId,
      };
      let observedTurnStart = false;

      for (let attempt = 0; attempt < 120; attempt += 1) {
        if (!isWorkflowCreateChatRequestCurrent(requestId)) {
          return;
        }
        try {
          const snapshot = await refreshWorkflowCreateChatSnapshot(
            normalizedSessionId,
            normalizedProjectRoot,
            normalizedTurnId,
            requestId,
          );
          const lifecycleState = snapshot
            ? getWorkflowCreateTurnLifecycleState(
                snapshot.messages,
                normalizedTurnId,
              )
            : "unknown";
          if (lifecycleState === "completed") {
            return;
          }
          if (lifecycleState === "started") {
            observedTurnStart = true;
          }
        } catch {
          // Ignore transient polling errors and keep waiting.
        }

        try {
          const state = await getCodexThreadState(
            normalizedSessionId,
            normalizedTurnId,
          );
          if (
            state.activeTurnId === normalizedTurnId ||
            (state.requestedTurnId === normalizedTurnId &&
              state.requestedTurnStatus === "inProgress")
          ) {
            observedTurnStart = true;
          }
          pendingTurnState = reconcilePendingTurnWithThreadState(
            pendingTurnState,
            normalizedSessionId,
            normalizedTurnId,
            state,
          );
          if (
            state.requestedTurnId === normalizedTurnId &&
            state.requestedTurnStatus !== null &&
            state.requestedTurnStatus !== "inProgress"
          ) {
            return;
          }
          if (observedTurnStart && pendingTurnState === null) {
            return;
          }
        } catch {
          // Ignore transient polling errors and retry.
        }

        await new Promise<void>((resolve) => {
          workflowCreateChatPollResolveRef.current = resolve;
          workflowCreateChatPollTimeoutRef.current = window.setTimeout(() => {
            workflowCreateChatPollTimeoutRef.current = null;
            workflowCreateChatPollResolveRef.current = null;
            resolve();
          }, 1000);
        });
      }

      throw new Error(
        "Timed out while waiting for codex-deck to finish the workflow creation reply.",
      );
    },
    [isWorkflowCreateChatRequestCurrent, refreshWorkflowCreateChatSnapshot],
  );

  const handleSendWorkflowCreateChatMessage = useCallback(async () => {
    const message = workflowCreateChatInput.trim();
    const projectRoot = resolveWorkflowCreateProjectRoot();
    const existingSessionId = workflowCreateChatSessionId?.trim() ?? "";
    const requestId = workflowCreateChatRequestIdRef.current + 1;

    if (!message) {
      setInteractionError("Type a message before sending it to codex-deck.");
      return false;
    }
    if (!projectRoot) {
      setInteractionError(
        "Set a project path before creating a workflow chat.",
      );
      return false;
    }

    workflowCreateChatRequestIdRef.current = requestId;
    workflowCreateChatAbortRequestedRef.current = false;
    workflowCreateChatActiveSessionIdRef.current = existingSessionId || null;
    setWorkflowActionBusy(true);
    setWorkflowActionLabel(
      existingSessionId
        ? "Sending workflow creation message..."
        : "Creating workflow creation chat session...",
    );
    setInteractionError(null);

    try {
      let sessionId = existingSessionId;
      if (!sessionId) {
        const created = await createCodexThread({
          cwd: projectRoot,
          ...(selectedModelId ? { model: selectedModelId } : {}),
          ...(selectedEffort ? { effort: selectedEffort } : {}),
        });
        if (!isWorkflowCreateChatRequestCurrent(requestId)) {
          return false;
        }
        sessionId = created.threadId;
        workflowCreateChatActiveSessionIdRef.current = sessionId;
        setWorkflowCreateChatSessionId(sessionId);
        setWorkflowCreateChatProjectRoot(projectRoot);
        await ensureSessionVisibleInLocalState(sessionId, projectRoot);
        if (!isWorkflowCreateChatRequestCurrent(requestId)) {
          return false;
        }
      }

      const promptText = existingSessionId
        ? message
        : `$codex-deck-flow Strict task creating mode: Please do following tasks: ${message}`;
      const response = await sendCodexMessage(sessionId, {
        ...serviceTierInput(selectedModelId),
        input: [{ type: "text", text: promptText }],
        cwd: projectRoot,
        ...(selectedModelId ? { model: selectedModelId } : {}),
        ...(selectedEffort ? { effort: selectedEffort } : {}),
      });
      trackWebManagedSessionTurn(sessionId, response.turnId);
      if (!isWorkflowCreateChatRequestCurrent(requestId)) {
        return false;
      }
      waitSuppressSessionsRef.current.delete(sessionId);
      setWorkflowCreateChatInput("");
      const turnId = response.turnId?.trim() ?? "";
      await refreshWorkflowCreateChatSnapshot(
        sessionId,
        projectRoot,
        turnId || null,
        requestId,
      );
      if (!isWorkflowCreateChatRequestCurrent(requestId)) {
        return false;
      }

      if (turnId) {
        setWorkflowCreateChatPendingTurnId(turnId);
        setWorkflowActionLabel("Waiting for workflow creation reply...");
        await waitForWorkflowCreateChatTurnToSettle(
          sessionId,
          projectRoot,
          turnId,
          requestId,
        );
        if (!isWorkflowCreateChatRequestCurrent(requestId)) {
          return false;
        }
        setWorkflowCreateChatPendingTurnId(null);
        await refreshWorkflowCreateChatSnapshot(
          sessionId,
          projectRoot,
          turnId,
          requestId,
        );
      }
      return true;
    } catch (error) {
      if (!isWorkflowCreateChatRequestCurrent(requestId)) {
        return false;
      }
      setInteractionError(
        error instanceof Error ? error.message : String(error),
      );
      return false;
    } finally {
      if (workflowCreateChatRequestIdRef.current === requestId) {
        setWorkflowActionBusy(false);
        setWorkflowActionLabel(null);
        setWorkflowCreateChatPendingTurnId(null);
      }
    }
  }, [
    ensureSessionVisibleInLocalState,
    isWorkflowCreateChatRequestCurrent,
    refreshWorkflowCreateChatSnapshot,
    resolveWorkflowCreateProjectRoot,
    selectedEffort,
    selectedModelId,
    serviceTierInput,
    trackWebManagedSessionTurn,
    waitForWorkflowCreateChatTurnToSettle,
    workflowCreateChatInput,
    workflowCreateChatSessionId,
  ]);

  const handleAbortWorkflowCreateChat = useCallback(async () => {
    const sessionId =
      workflowCreateChatActiveSessionIdRef.current?.trim() ??
      workflowCreateChatSessionId?.trim() ??
      "";

    workflowCreateChatAbortRequestedRef.current = true;
    workflowCreateChatRequestIdRef.current += 1;
    cancelWorkflowCreateChatPolling();
    setWorkflowActionBusy(false);
    setWorkflowActionLabel(null);
    setWorkflowCreateChatPendingTurnId(null);
    closeWorkflowCreateModal({ resetFields: true });

    if (!sessionId) {
      return;
    }

    waitSuppressSessionsRef.current.add(sessionId);
    setTimeout(() => {
      waitSuppressSessionsRef.current.delete(sessionId);
    }, 3000);

    try {
      await interruptCodexThread(sessionId);
    } catch (error) {
      setInteractionError(
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      if (workflowCreateChatActiveSessionIdRef.current === sessionId) {
        workflowCreateChatActiveSessionIdRef.current = null;
      }
    }
  }, [
    cancelWorkflowCreateChatPolling,
    closeWorkflowCreateModal,
    workflowCreateChatSessionId,
  ]);

  const isWorkflowCreateImportedDraftReview =
    workflowCreateMode === "manual" && !!workflowCreateImportedDraft;
  const isWorkflowCreateChatWaiting =
    workflowCreateMode === "chat" && workflowActionBusy;

  useEffect(() => {
    if (!isWorkflowCreateChatWaiting) {
      setWorkflowCreateWaitingDotCount(0);
      return;
    }

    const timer = window.setInterval(() => {
      setWorkflowCreateWaitingDotCount((current) => (current + 1) % 4);
    }, 420);

    return () => {
      window.clearInterval(timer);
    };
  }, [isWorkflowCreateChatWaiting]);

  useEffect(() => {
    if (!workflowEnabled || !apiReady || !isPageVisible) {
      return;
    }

    let cancelled = false;
    const generation = codexHomeGenerationRef.current;
    setLoadingWorkflows(true);

    const unsubscribe = subscribeWorkflowsStream({
      onWorkflows: (nextWorkflows) => {
        if (cancelled || codexHomeGenerationRef.current !== generation) {
          return;
        }
        setWorkflows((current) =>
          areWorkflowCollectionsVisiblyEquivalent(current, nextWorkflows)
            ? current
            : nextWorkflows,
        );
        setLoadingWorkflows(false);
      },
      onError: () => {
        if (cancelled || codexHomeGenerationRef.current !== generation) {
          return;
        }
        setLoadingWorkflows(false);
      },
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [workflowEnabled, apiReady, isPageVisible, selectedCodexHomeId]);

  useEffect(() => {
    if (!workflowEnabled || !apiReady || !isPageVisible) {
      return;
    }

    let cancelled = false;
    const generation = codexHomeGenerationRef.current;

    const unsubscribe = subscribeWorkflowDaemonStatusStream({
      onDaemonStatus: (status) => {
        if (cancelled || codexHomeGenerationRef.current !== generation) {
          return;
        }
        setWorkflowDaemonStatus(status);
      },
      onError: () => {
        if (cancelled || codexHomeGenerationRef.current !== generation) {
          return;
        }
        setWorkflowDaemonStatus(null);
      },
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [
    workflowEnabled,
    apiReady,
    centerView,
    isPageVisible,
    selectedCodexHomeId,
  ]);

  useEffect(() => {
    if (!selectedSession) {
      setSelectedSessionWorkflowMatch(null);
      return;
    }

    if (
      !workflowEnabled ||
      !apiReady ||
      !isPageVisible ||
      centerView !== "session"
    ) {
      return;
    }

    let cancelled = false;

    void getWorkflowBySessionRequest(selectedSession)
      .then((match) => {
        if (cancelled) {
          return;
        }
        setSelectedSessionWorkflowMatch(match);
      })
      .catch(() => {
        if (cancelled) {
          return;
        }
        setSelectedSessionWorkflowMatch(null);
      });

    return () => {
      cancelled = true;
    };
  }, [
    workflowEnabled,
    apiReady,
    centerView,
    isPageVisible,
    selectedSession,
    workflowSessionRolesRefreshKey,
  ]);

  useEffect(() => {
    if (!selectedWorkflowKey) {
      workflowLogRequestIdRef.current += 1;
      setWorkflowDetailError(null);
      setWorkflowDetailLoading(false);
      setSelectedWorkflowTaskId(null);
      setWorkflowDetail(null);
      setWorkflowLog(null);
      setWorkflowLogError(null);
      setWorkflowLogLoading(false);
      return;
    }

    if (!apiReady || !isPageVisible || centerView !== "workflow") {
      return;
    }

    let cancelled = false;
    setWorkflowDetailLoading(true);
    setWorkflowDetailError(null);

    const unsubscribe = subscribeWorkflowDetailStream(selectedWorkflowKey, {
      onWorkflowDetail: (detail) => {
        if (cancelled) {
          return;
        }
        setWorkflowDetail(detail);
        setSelectedWorkflowTaskId((current) =>
          current && detail.tasks.some((task) => task.id === current)
            ? current
            : (detail.tasks[0]?.id ?? null),
        );
        setWorkflowDetailLoading(false);
      },
      onError: () => {
        if (cancelled) {
          return;
        }
        setWorkflowDetailLoading(false);
        setWorkflowDetailError("Failed to load workflow details.");
      },
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [apiReady, centerView, isPageVisible, selectedWorkflowKey]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    const debugWindow = window as CodexDeckDebugWindow;
    if (
      typeof debugWindow.__CODEX_DECK_DAEMON_COMMAND_LOG_ENABLED__ !== "boolean"
    ) {
      debugWindow.__CODEX_DECK_DAEMON_COMMAND_LOG_ENABLED__ = true;
    }
  }, []);

  const logDaemonCommandHistoryEntries = useCallback(
    (
      workflowKey: string,
      history: Array<{
        at: string | null;
        type: string;
        details: Record<string, unknown>;
      }>,
    ) => {
      const loggedByWorkflow = daemonCommandHistoryLoggedRef.current;
      const seenForWorkflow =
        loggedByWorkflow.get(workflowKey) ?? new Set<string>();
      loggedByWorkflow.set(workflowKey, seenForWorkflow);

      for (const entry of history) {
        if (entry.type !== "daemon_command_executed") {
          continue;
        }
        const commandType = entry.details.commandType;
        const commandSummary = entry.details.commandSummary;
        const shouldLogCommand =
          (commandType === "exec" || commandType === "resume") &&
          typeof commandSummary === "string" &&
          commandSummary.trim().length > 0;
        if (!shouldLogCommand) {
          continue;
        }
        const signature = workflowHistorySignature(
          entry.at,
          entry.type,
          entry.details,
        );
        if (seenForWorkflow.has(signature)) {
          continue;
        }
        seenForWorkflow.add(signature);

        if (!isDaemonCommandConsoleLogEnabled()) {
          continue;
        }

        const source =
          typeof entry.details.source === "string" &&
          entry.details.source.trim()
            ? entry.details.source.trim()
            : "daemon";
        const commandText = daemonCommandText(entry.details);
        console.info(
          `[codex-deck-flow daemon command] ${source}: ${commandText}`,
          {
            workflowKey,
            at: entry.at,
            details: entry.details,
            toggle: `window.${DAEMON_COMMAND_CONSOLE_LOG_GLOBAL_KEY}`,
          },
        );
      }
    },
    [],
  );

  useEffect(() => {
    if (!selectedWorkflowKey || !workflowDetail) {
      return;
    }
    logDaemonCommandHistoryEntries(selectedWorkflowKey, workflowDetail.history);
  }, [logDaemonCommandHistoryEntries, selectedWorkflowKey, workflowDetail]);

  useEffect(() => {
    if (!apiReady || !isPageVisible || workflows.length === 0) {
      return;
    }

    let cancelled = false;
    let intervalId: number | null = null;
    let running = false;

    const candidateKeys = Array.from(
      new Set(
        workflows
          .filter(
            (workflow) =>
              workflow.schedulerRunning ||
              workflow.schedulerPendingTrigger ||
              workflow.key === selectedWorkflowKey,
          )
          .map((workflow) => workflow.key),
      ),
    );

    const poll = async () => {
      if (running || cancelled || candidateKeys.length === 0) {
        return;
      }
      running = true;
      try {
        const details = await Promise.all(
          candidateKeys.map(async (workflowKey) => {
            try {
              return await getWorkflowDetailRequest(workflowKey);
            } catch {
              return null;
            }
          }),
        );
        if (cancelled) {
          return;
        }
        for (const detail of details) {
          if (!detail) {
            continue;
          }
          logDaemonCommandHistoryEntries(detail.summary.key, detail.history);
        }
      } finally {
        running = false;
      }
    };

    void poll();
    intervalId = window.setInterval(() => {
      void poll();
    }, 3000);

    return () => {
      cancelled = true;
      if (intervalId !== null) {
        window.clearInterval(intervalId);
      }
    };
  }, [
    apiReady,
    isPageVisible,
    logDaemonCommandHistoryEntries,
    selectedWorkflowKey,
    workflows,
  ]);

  useEffect(() => {
    setWorkflowActionResultLabel(null);
    setWorkflowActionResultOutput(null);
    setWorkflowStopHint(null);
  }, [centerView, selectedWorkflowKey]);

  const handleLoadWorkflowLog = useCallback(
    async (scope: "scheduler" | "task" | "daemon", taskId?: string | null) => {
      if (!selectedWorkflowKey) {
        workflowLogRequestIdRef.current += 1;
        setWorkflowLog(null);
        setWorkflowLogError(null);
        setWorkflowLogLoading(false);
        return;
      }
      const requestId = workflowLogRequestIdRef.current + 1;
      workflowLogRequestIdRef.current = requestId;
      setWorkflowLogLoading(true);
      setWorkflowLogError(null);
      try {
        const log = await getWorkflowLogRequest(selectedWorkflowKey, {
          scope,
          taskId: taskId ?? null,
        });
        if (workflowLogRequestIdRef.current !== requestId) {
          return;
        }
        setWorkflowLog(log);
      } catch (error) {
        if (workflowLogRequestIdRef.current !== requestId) {
          return;
        }
        const message = error instanceof Error ? error.message : String(error);
        setWorkflowLogError(message);
      } finally {
        if (workflowLogRequestIdRef.current === requestId) {
          setWorkflowLogLoading(false);
        }
      }
    },
    [selectedWorkflowKey],
  );

  const handleWorkflowAction = useCallback(
    async (
      label: string,
      action: () => Promise<{ output?: string | null } | unknown>,
      options?: {
        refreshLog?: {
          scope: "scheduler" | "task" | "daemon";
          taskId?: string | null;
        };
      },
    ) => {
      setWorkflowActionBusy(true);
      setWorkflowActionLabel(label);
      setWorkflowActionResultLabel(null);
      setWorkflowActionResultOutput(null);
      setWorkflowStopHint(null);
      setInteractionError(null);
      try {
        const result = await action();
        const output =
          result && typeof result === "object" && "output" in result
            ? ((result as { output?: string | null }).output ?? null)
            : null;
        if (options?.refreshLog) {
          await handleLoadWorkflowLog(
            options.refreshLog.scope,
            options.refreshLog.taskId,
          );
        }
        setWorkflowActionResultLabel(label.replace(/\.\.\.$/, ""));
        setWorkflowActionResultOutput(output);
      } catch (error) {
        setInteractionError(
          error instanceof Error ? error.message : String(error),
        );
      } finally {
        setWorkflowActionBusy(false);
        setWorkflowActionLabel(null);
      }
    },
    [handleLoadWorkflowLog],
  );

  const resolveWorkflowSkillInstallPrompt = useCallback(
    (choice: WorkflowSkillInstallChoice) => {
      const resolve = workflowSkillInstallPromptResolveRef.current;
      workflowSkillInstallPromptResolveRef.current = null;
      setWorkflowSkillInstallPrompt(null);
      resolve?.(choice);
    },
    [],
  );

  useEffect(() => {
    return () => {
      const resolve = workflowSkillInstallPromptResolveRef.current;
      workflowSkillInstallPromptResolveRef.current = null;
      resolve?.("cancel");
    };
  }, []);

  const promptForWorkflowSkillInstall = useCallback(
    (projectRoot: string): Promise<WorkflowSkillInstallChoice> =>
      new Promise((resolve) => {
        workflowSkillInstallPromptResolveRef.current?.("cancel");
        workflowSkillInstallPromptResolveRef.current = resolve;
        setWorkflowSkillInstallPrompt({
          projectRoot,
        });
      }),
    [],
  );

  const resolveWorkflowSkillInstallMessagePrefix = useCallback(
    async (
      workflowKey: string,
      projectRoot: string,
    ): Promise<string | null> => {
      const response = await getWorkflowProjectSkills(workflowKey);
      if (response.unavailableReason) {
        throw new Error(response.unavailableReason);
      }

      const availability = getWorkflowSkillAvailability(
        response.skills,
        projectRoot,
      );
      if (availability.isInstalled) {
        return "";
      }

      const choice = await promptForWorkflowSkillInstall(projectRoot);
      if (choice === "cancel") {
        return null;
      }
      return buildWorkflowSkillInstallMessagePrefix(choice);
    },
    [promptForWorkflowSkillInstall],
  );

  const resolveTerminalSkillInstallPrompt = useCallback(
    (choice: TerminalSkillInstallChoice) => {
      const resolve = terminalSkillInstallPromptResolveRef.current;
      terminalSkillInstallPromptResolveRef.current = null;
      setTerminalSkillInstallPrompt(null);
      resolve?.(choice);
    },
    [],
  );

  useEffect(() => {
    return () => {
      const resolve = terminalSkillInstallPromptResolveRef.current;
      terminalSkillInstallPromptResolveRef.current = null;
      resolve?.("cancel");
    };
  }, []);

  const promptForTerminalSkillInstall = useCallback(
    (projectRoot: string): Promise<TerminalSkillInstallChoice> =>
      new Promise((resolve) => {
        terminalSkillInstallPromptResolveRef.current?.("cancel");
        terminalSkillInstallPromptResolveRef.current = resolve;
        setTerminalSkillInstallPrompt({
          projectRoot,
        });
      }),
    [],
  );

  const initializeWorkflowChatSession = useCallback(
    async (options?: {
      openInSessionView?: boolean;
      initialMessagePayload?: MessageComposerSubmitPayload;
    }): Promise<string | null> => {
      if (!selectedWorkflowKey || !workflowDetail) {
        return null;
      }

      const chatPlan = resolveWorkflowChatSessionPlan(workflowDetail);
      const openWorkflowSession = (sessionId: string) => {
        selectSessionIfAvailable(sessionId);
      };

      setInteractionError(null);

      if (chatPlan.kind === "error") {
        setInteractionError(chatPlan.message);
        return null;
      }

      if (chatPlan.kind === "open-bound-session") {
        await ensureSessionVisibleInLocalState(
          chatPlan.sessionId,
          chatPlan.projectRoot,
        );
        if (options?.openInSessionView) {
          openWorkflowSession(chatPlan.sessionId);
        }
        return chatPlan.sessionId;
      }

      const projectRoot = chatPlan.projectRoot;
      const workflowId = chatPlan.workflowId;
      const initialMessagePayload = options?.initialMessagePayload;
      const normalizedUserFirstMessage =
        initialMessagePayload?.text.trim() ?? "";
      const normalizedImages = (initialMessagePayload?.images ?? []).filter(
        (imageUrl) => imageUrl.trim().length > 0,
      );

      const bootstrapMessage = buildWorkflowChatBootstrapMessage({
        workflowId,
        projectRoot,
        initialUserMessage: normalizedUserFirstMessage,
        imageCount: normalizedImages.length,
      });
      const workflowSkillInstallPrefix =
        await resolveWorkflowSkillInstallMessagePrefix(
          selectedWorkflowKey,
          projectRoot,
        );
      if (workflowSkillInstallPrefix === null) {
        return null;
      }
      const bootstrapMessageWithSkillInstall = `${workflowSkillInstallPrefix}${bootstrapMessage}`;

      setWorkflowActionBusy(true);
      setWorkflowActionLabel("Creating workflow chat session...");
      setWorkflowActionResultLabel(null);
      setWorkflowActionResultOutput(null);

      try {
        const created = await createCodexThread({
          cwd: projectRoot,
          ...(selectedModelId ? { model: selectedModelId } : {}),
          ...(selectedEffort ? { effort: selectedEffort } : {}),
        });
        await ensureSessionVisibleInLocalState(created.threadId, projectRoot);

        setWorkflowActionLabel("Sending workflow chat bootstrap message...");
        const response = await sendCodexMessage(created.threadId, {
          ...serviceTierInput(selectedModelId),
          input: [
            {
              type: "text",
              text: bootstrapMessageWithSkillInstall,
            },
            ...normalizedImages.map((url) => ({ type: "image", url }) as const),
          ],
          cwd: projectRoot,
          ...(selectedModelId ? { model: selectedModelId } : {}),
          ...(selectedEffort ? { effort: selectedEffort } : {}),
        });
        trackWebManagedSessionTurn(created.threadId, response.turnId);
        waitSuppressSessionsRef.current.delete(created.threadId);
        clearConnectionFailureNoticeForSession(created.threadId);
        if (response.turnId) {
          setPendingTurn({
            sessionId: created.threadId,
            turnId: response.turnId,
          });
        }

        setWorkflowActionLabel("Binding workflow session...");
        await bindWorkflowSessionRequest(selectedWorkflowKey, {
          sessionId: created.threadId,
        });
        setSessionMode(created.threadId, normalizeModeKey(selectedModeKey));

        await Promise.all([
          refreshWorkflowSidebar(),
          refreshSelectedWorkflow(selectedWorkflowKey),
        ]);
        if (options?.openInSessionView) {
          openWorkflowSession(created.threadId);
        }
        return created.threadId;
      } catch (error) {
        setInteractionError(
          error instanceof Error ? error.message : String(error),
        );
        return null;
      } finally {
        setWorkflowActionBusy(false);
        setWorkflowActionLabel(null);
      }
    },
    [
      clearConnectionFailureNoticeForSession,
      ensureSessionVisibleInLocalState,
      normalizeModeKey,
      refreshSelectedWorkflow,
      refreshWorkflowSidebar,
      selectSessionIfAvailable,
      selectedEffort,
      selectedModelId,
      serviceTierInput,
      selectedModeKey,
      selectedWorkflowKey,
      setSessionMode,
      trackWebManagedSessionTurn,
      resolveWorkflowSkillInstallMessagePrefix,
      workflowDetail,
    ],
  );

  const handleChatInWorkflowSession = useCallback(async () => {
    await initializeWorkflowChatSession({
      openInSessionView: true,
    });
  }, [initializeWorkflowChatSession]);

  const runTerminalChatAction = useCallback(
    async (input: {
      action: "send" | "init" | "chat-in-session";
      payload?: MessageComposerSubmitPayload;
      collaborationMode?: ReturnType<typeof getCollaborationModeRequestValue>;
    }) => {
      if (!selectedTerminalData) {
        return null;
      }

      const terminalId = selectedTerminalData.terminalId;
      const normalizedImages = (input.payload?.images ?? []).filter(
        (imageUrl) => imageUrl.trim().length > 0,
      );
      let skillInstallChoice: Exclude<
        TerminalSkillInstallChoice,
        "cancel"
      > | null = null;

      while (true) {
        const response = await sendTerminalChatActionRequest(terminalId, {
          action: input.action,
          text: input.payload?.text ?? "",
          images: normalizedImages,
          ...(selectedModelId ? { model: selectedModelId } : {}),
          ...(selectedEffort ? { effort: selectedEffort } : {}),
          ...(input.collaborationMode !== undefined
            ? { collaborationMode: input.collaborationMode }
            : {}),
          ...(skillInstallChoice ? { skillInstallChoice } : {}),
        });
        if (response.status === "completed") {
          return response;
        }

        const choice = await promptForTerminalSkillInstall(
          response.projectRoot,
        );
        if (choice === "cancel") {
          return null;
        }
        skillInstallChoice = choice;
      }
    },
    [
      promptForTerminalSkillInstall,
      selectedEffort,
      selectedModelId,
      selectedTerminalData,
    ],
  );

  const initializeTerminalChatSession = useCallback(
    async (options?: {
      action?: "init" | "chat-in-session";
      openInSessionView?: boolean;
      initialMessagePayload?: MessageComposerSubmitPayload;
    }): Promise<string | null> => {
      if (!selectedTerminalData) {
        return null;
      }

      const action = options?.action ?? "init";
      const terminalId = selectedTerminalData.terminalId;
      const projectRoot = selectedTerminalData.cwd.trim();
      const existingSessionId =
        selectedTerminalData.boundSessionId?.trim() || null;

      const openTerminalSession = (sessionId: string) => {
        selectSessionIfAvailable(sessionId);
      };

      setInteractionError(null);

      if (existingSessionId) {
        await ensureSessionVisibleInLocalState(existingSessionId, projectRoot);
        if (options?.openInSessionView) {
          openTerminalSession(existingSessionId);
        }
        return existingSessionId;
      }

      setTerminalBindingBusy(true);
      try {
        const response = await runTerminalChatAction({
          action,
          payload: options?.initialMessagePayload,
        });
        if (!response) {
          return null;
        }

        trackWebManagedSessionTurn(response.sessionId, response.turnId);
        if (response.turnId) {
          clearConnectionFailureNoticeForSession(response.sessionId);
          setPendingTurn({
            sessionId: response.sessionId,
            turnId: response.turnId,
          });
        }
        waitSuppressSessionsRef.current.delete(response.sessionId);
        await ensureSessionVisibleInLocalState(response.sessionId, projectRoot);

        if (response.boundSessionId) {
          setSessionMode(
            response.boundSessionId,
            normalizeModeKey(selectedModeKey),
          );
        }

        setTerminals((current) =>
          current.map((terminal) =>
            terminal.terminalId === terminalId
              ? { ...terminal, boundSessionId: response.boundSessionId }
              : terminal,
          ),
        );

        if (options?.openInSessionView) {
          openTerminalSession(response.sessionId);
        }
        return response.sessionId;
      } catch (error) {
        setInteractionError(
          error instanceof Error ? error.message : String(error),
        );
        return null;
      } finally {
        setTerminalBindingBusy(false);
      }
    },
    [
      clearConnectionFailureNoticeForSession,
      ensureSessionVisibleInLocalState,
      normalizeModeKey,
      runTerminalChatAction,
      selectedEffort,
      selectedModeKey,
      selectedTerminalData,
      selectSessionIfAvailable,
      setSessionMode,
      trackWebManagedSessionTurn,
    ],
  );

  const handleChatInTerminalSession = useCallback(async () => {
    await initializeTerminalChatSession({
      action: "chat-in-session",
      openInSessionView: true,
    });
  }, [initializeTerminalChatSession]);

  const handleCreateEmptyWorkflow = useCallback(
    async (projectOverride?: string): Promise<boolean> => {
      const workflowId = workflowIdPromptDraft.trim();
      if (!isValidWorkflowIdForPrompt(workflowId)) {
        setInteractionError(
          "Workflow ID must contain only letters, numbers, '-' or '_' (no spaces or special characters).",
        );
        return false;
      }

      const projectRoot =
        projectOverride?.trim() || resolveWorkflowCreateProjectRoot();
      if (!projectRoot) {
        setInteractionError(
          "Set a project path before creating a new workflow.",
        );
        return false;
      }

      setWorkflowActionBusy(true);
      setWorkflowActionLabel("Creating workflow...");
      setInteractionError(null);
      try {
        const response = await createWorkflowRequest(
          buildEmptyWorkflowCreateRequest(workflowId, projectRoot),
        );
        setWorkflowIdPromptDraft("");
        setSelectedWorkflowProject((current) =>
          projectFilterShowing(current, projectRoot),
        );
        setPendingWorkflowSelectionKey(response.workflowKey);
        await refreshWorkflowSidebar(response.workflowKey);
        setSelectedWorkflowKey(response.workflowKey);
        setCenterView("workflow");
        if (sidePanesCoverPage) {
          setSidebarCollapsed(true);
        }
        return true;
      } catch (error) {
        setInteractionError(
          error instanceof Error ? error.message : String(error),
        );
        return false;
      } finally {
        setWorkflowActionBusy(false);
        setWorkflowActionLabel(null);
      }
    },
    [
      refreshWorkflowSidebar,
      resolveWorkflowCreateProjectRoot,
      sidePanesCoverPage,
      workflowIdPromptDraft,
    ],
  );

  const handleCreateWorkflow = useCallback(async (): Promise<boolean> => {
    const projectRoot = resolveWorkflowCreateProjectRoot();
    const importedDraft = workflowCreateImportedDraft;

    if (importedDraft) {
      const sessionId = workflowCreateChatSessionId?.trim() ?? "";
      if (!sessionId) {
        setInteractionError(
          "Create a workflow chat session before approving an imported draft.",
        );
        return false;
      }

      setWorkflowActionBusy(true);
      setWorkflowActionLabel("Binding imported workflow draft...");
      setInteractionError(null);
      try {
        const workflowProjectRoot = importedDraft.projectRoot
          .trim()
          .replace(/[/\\]+$/, "");
        const sessionProjectRoot = workflowCreateChatProjectRoot
          .trim()
          .replace(/[/\\]+$/, "");
        if (
          workflowProjectRoot &&
          sessionProjectRoot &&
          workflowProjectRoot !== sessionProjectRoot
        ) {
          throw new Error(
            "The workflow draft project path does not match the workflow chat session project path.",
          );
        }

        await bindWorkflowSessionRequest(importedDraft.workflowKey, {
          sessionId,
        });
        try {
          const response = await sendCodexMessage(sessionId, {
            ...serviceTierInput(selectedModelId),
            input: [
              {
                type: "text",
                text: buildStrictTaskCreateApprovalMessage(
                  importedDraft,
                  sessionId,
                ),
              },
            ],
            cwd: importedDraft.projectRoot,
            ...(selectedModelId ? { model: selectedModelId } : {}),
            ...(selectedEffort ? { effort: selectedEffort } : {}),
          });
          trackWebManagedSessionTurn(sessionId, response.turnId);
        } catch (error) {
          try {
            await bindWorkflowSessionRequest(importedDraft.workflowKey, {
              sessionId: importedDraft.boundSessionId ?? null,
            });
          } catch {
            throw new Error(
              `Failed to send the workflow approval message, and restoring the previous workflow binding also failed. Original error: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
          throw error;
        }
        waitSuppressSessionsRef.current.delete(sessionId);
        setSelectedWorkflowProject((current) =>
          projectFilterShowing(current, importedDraft.projectRoot),
        );
        await Promise.all([
          refreshWorkflowSidebar(importedDraft.workflowKey),
          refreshSelectedWorkflow(importedDraft.workflowKey),
        ]);
        setSelectedWorkflowKey(importedDraft.workflowKey);
        setCenterView("workflow");
        closeWorkflowCreateModal({ resetFields: true });
        return true;
      } catch (error) {
        setInteractionError(
          error instanceof Error ? error.message : String(error),
        );
        return false;
      } finally {
        setWorkflowActionBusy(false);
        setWorkflowActionLabel(null);
      }
    }

    const title = workflowCreateTitle.trim();
    const request = workflowCreateRequest.trim();
    if (!title) {
      setInteractionError("Set a workflow title before creating a workflow.");
      return false;
    }
    if (!request) {
      setInteractionError("Set a workflow request before creating a workflow.");
      return false;
    }
    if (!projectRoot) {
      setInteractionError("Set a project path before creating a new workflow.");
      return false;
    }

    setWorkflowActionBusy(true);
    setWorkflowActionLabel("Creating workflow...");
    setInteractionError(null);
    try {
      const response = await createWorkflowRequest({
        title,
        request,
        projectRoot,
        workflowId: workflowCreateId.trim() || null,
        targetBranch: workflowCreateTargetBranch.trim() || null,
        taskCount: workflowCreateTasksJson.trim()
          ? null
          : Math.max(
              1,
              Number.parseInt(workflowCreateTaskCount || "1", 10) || 1,
            ),
        tasksJson: workflowCreateTasksJson.trim() || null,
        sequential: workflowCreateSequential,
        maxParallel: Math.max(
          1,
          Number.parseInt(workflowCreateMaxParallel || "1", 10) || 1,
        ),
      });
      closeWorkflowCreateModal({ resetFields: true });
      setSelectedWorkflowProject((current) =>
        projectFilterShowing(current, projectRoot),
      );
      setPendingWorkflowSelectionKey(response.workflowKey);
      await refreshWorkflowSidebar(response.workflowKey);
      setSelectedWorkflowKey(response.workflowKey);
      setCenterView("workflow");
      return true;
    } catch (error) {
      setInteractionError(
        error instanceof Error ? error.message : String(error),
      );
      return false;
    } finally {
      setWorkflowActionBusy(false);
      setWorkflowActionLabel(null);
    }
  }, [
    closeWorkflowCreateModal,
    refreshSelectedWorkflow,
    refreshWorkflowSidebar,
    resolveWorkflowCreateProjectRoot,
    selectedEffort,
    selectedModelId,
    serviceTierInput,
    trackWebManagedSessionTurn,
    workflowCreateChatSessionId,
    workflowCreateId,
    workflowCreateImportedDraft,
    workflowCreateMaxParallel,
    workflowCreateRequest,
    workflowCreateSequential,
    workflowCreateTargetBranch,
    workflowCreateTaskCount,
    workflowCreateTasksJson,
    workflowCreateTitle,
  ]);

  // Server-side shared queue for the selected session (thread/queue/*). It
  // refetches on thread/queue/changed, reconnect snapshots, and visibility.
  const sharedQueueSupportedRef = useRef<boolean | null>(null);
  const loadSelectedSharedQueue = useCallback(async () => {
    const threadId = selectedSession;
    if (!threadId) {
      return { threadId: null, supported: false, items: [] };
    }
    const snapshot = await getCodexThreadQueue(threadId);
    sharedQueueSupportedRef.current = snapshot.supported;
    return { threadId, ...snapshot };
  }, [selectedSession]);
  const {
    data: sharedQueueData,
    refresh: refreshSharedQueue,
    setData: setSharedQueueData,
  } = useNativeSnapshot("queue", selectedSession, loadSelectedSharedQueue);
  const selectedSharedQueueItems =
    sharedQueueData && sharedQueueData.threadId === selectedSession
      ? sharedQueueData.items
      : EMPTY_SHARED_QUEUE_ITEMS;
  const selectedSessionPendingUserMessages = useMemo(
    () =>
      selectedSession
        ? mergeSharedQueueIntoPending(
            pendingUserMessagesBySession[selectedSession] ??
              EMPTY_PENDING_USER_MESSAGES,
            selectedSharedQueueItems,
          )
        : EMPTY_PENDING_USER_MESSAGES,
    [pendingUserMessagesBySession, selectedSession, selectedSharedQueueItems],
  );

  // Adds to the app-server queue; false means "use the local queue".
  const enqueueSharedQueueMessage = useCallback(
    async (
      sessionId: string,
      input: SendCodexMessageInputItem[],
    ): Promise<boolean> => {
      if (sharedQueueSupportedRef.current === false) {
        return false;
      }
      try {
        const response = await addCodexThreadQueueMessage(
          sessionId,
          input,
          createPendingUserMessageId(),
        );
        const item = response.item;
        if (!response.supported || !item) {
          sharedQueueSupportedRef.current = false;
          return false;
        }
        sharedQueueSupportedRef.current = true;
        setSharedQueueData((current) =>
          current &&
          current.threadId === sessionId &&
          !current.items.some((entry) => entry.id === item.id)
            ? { ...current, items: [...current.items, item] }
            : current,
        );
        refreshSharedQueue();
        return true;
      } catch {
        return false;
      }
    },
    [refreshSharedQueue, setSharedQueueData],
  );

  const enqueuePendingUserMessage = useCallback(
    (
      sessionId: string,
      payload: MessageComposerSubmitPayload,
      status: PendingUserMessage["status"] = "sending",
    ): PendingUserMessage["pendingId"] => {
      const pendingId = createPendingUserMessageId();
      const text = payload.text.trim();
      const images = payload.images.filter(
        (imageUrl) =>
          typeof imageUrl === "string" && imageUrl.trim().length > 0,
      );

      setPendingUserMessagesBySession((current) =>
        appendPendingUserMessage(current, sessionId, {
          pendingId,
          text,
          images,
          status,
        }),
      );

      return pendingId;
    },
    [],
  );

  const markPendingUserMessageAwaitingConfirmation = useCallback(
    (sessionId: string, pendingId: string, turnId: string | null) => {
      setPendingUserMessagesBySession((current) =>
        updatePendingUserMessageStatus(
          current,
          sessionId,
          pendingId,
          "awaiting_confirmation",
          turnId,
        ),
      );
    },
    [],
  );

  const removePendingUserMessageById = useCallback(
    (sessionId: string, pendingId: string) => {
      setPendingUserMessagesBySession((current) =>
        removePendingUserMessage(current, sessionId, pendingId),
      );
    },
    [],
  );

  const markSessionUserMessagedAt = useCallback(
    (sessionId: string, timestamp: number) => {
      setSessions((current) => {
        let found = false;
        const next = current.map((session) => {
          if (session.id !== sessionId) {
            return session;
          }
          found = true;
          return {
            ...session,
            lastUserMessageAt: timestamp,
            timestamp,
          };
        });
        return found
          ? next.sort(
              (left, right) =>
                getSessionLastUserMessageAt(right) -
                getSessionLastUserMessageAt(left),
            )
          : current;
      });
    },
    [],
  );

  const requestFirstMessageHookControl = useCallback(
    (sessionId: string, action: "skip" | "cancel") => {
      const control =
        firstMessageHookControlBySessionRef.current.get(sessionId);
      if (!control || control.action) return;
      control.action = action;
      if (control.jobId) {
        void createPluginApi(control.homeId)
          .cancelFirstMessage(control.jobId)
          .catch(() => {});
      }
      control.wake();
    },
    [],
  );

  const getPluginHookWaitForSession = useCallback(
    (
      sessionId: string | null,
    ): Omit<PluginHookWaitBannerProps, "variant"> | null => {
      if (!sessionId) return null;
      const wait = firstMessageHookWaitBySession[sessionId];
      if (!wait) return null;
      return {
        ...describeFirstMessageWait(wait, pluginDisplayName),
        onSkip: () => requestFirstMessageHookControl(sessionId, "skip"),
        onCancel: () => requestFirstMessageHookControl(sessionId, "cancel"),
      };
    },
    [
      firstMessageHookWaitBySession,
      pluginDisplayName,
      requestFirstMessageHookControl,
    ],
  );

  /**
   * A first-message hook that sets a system prompt makes the server start the
   * session on a new thread. Move the empty session's local state there.
   */
  const adoptReplacementSession = useCallback(
    (fromSessionId: string, toSessionId: string) => {
      setSessions((current) =>
        replaceSessionId(current, fromSessionId, toSessionId),
      );
      setPendingUserMessagesBySession((current) =>
        movePendingUserMessages(current, fromSessionId, toSessionId),
      );
      freshSessionIdsRef.current.delete(fromSessionId);
      waitSuppressSessionsRef.current.delete(fromSessionId);
      firstMessageHookDoneSessionsRef.current.add(toSessionId);
      const confirmed = confirmedComposerUserMessageCountBySessionRef.current;
      if (fromSessionId in confirmed) {
        confirmed[toSessionId] = confirmed[fromSessionId];
        delete confirmed[fromSessionId];
      }
      setSelectedSession((current) =>
        current === fromSessionId ? toSessionId : current,
      );
    },
    [],
  );

  const sendMessageText = useCallback(
    async (
      payload: MessageComposerSubmitPayload,
      options?: {
        modeOverride?: CollaborationModeKey;
        sessionIdOverride?: string | null;
        cwdOverride?: string | null;
        /**
         * Reuse an already-enqueued pending message (queued → sending)
         * instead of appending a new one. Used when draining the queue.
         */
        pendingIdOverride?: string;
        /** Skip the queued-while-generating check (used by force-send). */
        bypassQueue?: boolean;
        /**
         * Deliver into the running turn (turn/steer) instead of starting a
         * new one. Used for async question answers, as Codex CLI does.
         */
        steerActiveTurn?: boolean;
        /** "queue" holds the message for after the running turn (Tab). */
        intent?: ComposerSendIntent;
      },
    ): Promise<boolean> => {
      const sessionId = options?.sessionIdOverride ?? activeComposerSessionId;
      if (!sessionId || sendingMessage) {
        return false;
      }

      if (threadSummaryById.get(sessionId)?.canAcceptDirectInput === false) {
        setInteractionError(
          "This sub-agent is controlled by its parent. Direct input is disabled.",
        );
        return false;
      }

      const normalizedText = payload.text.trim();
      const normalizedImages = payload.images.filter(
        (imageUrl) =>
          typeof imageUrl === "string" && imageUrl.trim().length > 0,
      );
      const input: Array<
        | { type: "text"; text: string }
        | { type: "image"; url: string }
        | { type: "audio"; url: string }
      > = [
        ...(normalizedText.length > 0
          ? ([{ type: "text", text: normalizedText }] as const)
          : []),
        ...normalizedImages.map(
          (url) =>
            ({ type: isAudioDataUrl(url) ? "audio" : "image", url }) as const,
        ),
      ];
      if (input.length === 0) {
        return false;
      }

      // Mirror Codex CLI: while a turn runs, a plain send steers it
      // (turn/steer) and an explicit queue request (Tab) holds the message
      // as "queued" until the turn settles. Queued messages auto-send one at
      // a time; older queued messages keep their order.
      let steerRunningTurn = options?.steerActiveTurn === true;
      if (!options?.pendingIdOverride && !options?.bypassQueue) {
        const hasLocalBacklog =
          nextQueuedPendingUserMessage(
            pendingUserMessagesBySessionRef.current,
            sessionId,
          ) !== null;
        const route = resolveComposerSendRoute({
          turnActive: pendingTurnRef.current?.sessionId === sessionId,
          hasQueuedBacklog: hasLocalBacklog,
          intent: options?.intent ?? "default",
        });
        steerRunningTurn = steerRunningTurn || route === "steer";
        // The app-server drains its shared queue itself; a local backlog
        // keeps using the local queue so the two never interleave.
        if (
          route === "queue" &&
          !hasLocalBacklog &&
          pendingTurnRef.current?.sessionId === sessionId &&
          shouldUseSharedQueue({
            supported: sharedQueueSupportedRef.current,
            hasSendOverrides:
              options?.modeOverride !== undefined ||
              options?.cwdOverride !== undefined,
          })
        ) {
          setSendingMessage(true);
          try {
            if (await enqueueSharedQueueMessage(sessionId, input)) {
              setInteractionError(null);
              return true;
            }
          } finally {
            setSendingMessage(false);
          }
        }
        if (route === "queue") {
          const pendingId = enqueuePendingUserMessage(
            sessionId,
            payload,
            "queued",
          );
          pendingSendOptionsByIdRef.current.set(pendingId, {
            ...(options?.modeOverride !== undefined
              ? { modeOverride: options.modeOverride }
              : {}),
            ...(options?.cwdOverride !== undefined
              ? { cwdOverride: options.cwdOverride }
              : {}),
          });
          queueAutosendSuppressSessionsRef.current.delete(sessionId);
          setInteractionError(null);
          return true;
        }
      }

      const requestedMode = options?.modeOverride ?? getSessionMode(sessionId);
      const modeToUse = normalizeModeKey(requestedMode);
      const modeOption =
        collaborationModes.find((mode) => mode.mode === modeToUse) ?? null;
      const effectiveModelIdForRequest = getEffectiveModelId({
        selectedModelId,
        selectedModeOption: modeOption,
        configDefaults,
        models,
      });
      const effectiveReasoningEffortForRequest = getEffectiveReasoningEffort({
        selectedEffort,
        selectedModeKey: modeToUse,
        selectedModeOption: modeOption,
        configDefaults,
        models,
        effectiveModelId: effectiveModelIdForRequest,
      });
      const collaborationMode = getCollaborationModeRequestValue({
        selectedModeKey: modeToUse,
        selectedModeOption: modeOption,
        effectiveModelId: effectiveModelIdForRequest,
        effectiveReasoningEffort: effectiveReasoningEffortForRequest,
      });
      if (modeToUse !== DEFAULT_MODE_KEY && !collaborationMode) {
        setInteractionError(
          "Selected collaboration mode is not ready yet. Wait for model info to load and try again.",
        );
        return false;
      }

      let pendingId: string;
      if (options?.pendingIdOverride) {
        pendingId = options.pendingIdOverride;
        setPendingUserMessagesBySession((current) =>
          updatePendingUserMessageStatus(
            current,
            sessionId,
            pendingId,
            "sending",
          ),
        );
      } else {
        pendingId = enqueuePendingUserMessage(sessionId, payload);
      }

      setSendingMessage(true);
      setInteractionError(null);
      clearConnectionFailureNoticeForSession(sessionId);
      waitSuppressSessionsRef.current.delete(sessionId);

      try {
        const cwd =
          options?.cwdOverride ??
          (sessionId === activeComposerSessionId
            ? activeComposerSessionData?.project
            : (sessionsWithThreadNames.find(
                (session) => session.id === sessionId,
              )?.project ?? null));
        let finalInput = input;
        // Set when a first-message job finished; the server claims its
        // developer context and base instructions when the message is sent.
        let hookContextJobId: string | null = null;
        const targetSessionData =
          sessionId === activeComposerSessionId
            ? activeComposerSessionData
            : (sessionsWithThreadNames.find(
                (session) => session.id === sessionId,
              ) ?? null);
        const confirmedUserCount =
          confirmedComposerUserMessageCountBySessionRef.current[sessionId] ?? 0;
        const isFirstMessageOfNewSession =
          !steerRunningTurn &&
          !options?.pendingIdOverride &&
          !options?.bypassQueue &&
          normalizedText.length > 0 &&
          !firstMessageHookDoneSessionsRef.current.has(sessionId) &&
          (freshSessionIdsRef.current.has(sessionId) ||
            (confirmedUserCount === 0 &&
              targetSessionData?.display === "(new session)"));

        if (isFirstMessageOfNewSession) {
          // Plugins transform a new session's first message
          // ("session/before-first-message"); the server runs the chain as a
          // job that the composer waits for (skip and cancel stop it).
          const hookHomeId = selectedCodexHomeId;
          const hookGeneration = codexHomeGenerationRef.current;
          const hookApi = createPluginApi(hookHomeId);
          const control = {
            action: null as "skip" | "cancel" | null,
            jobId: null as string | null,
            homeId: hookHomeId,
            wake: () => {},
          };
          firstMessageHookControlBySessionRef.current.set(sessionId, control);
          const clearHookWait = () => {
            firstMessageHookControlBySessionRef.current.delete(sessionId);
            setFirstMessageHookWaitBySession((current) => {
              if (!current[sessionId]) return current;
              const next = { ...current };
              delete next[sessionId];
              return next;
            });
          };
          const dropPending = (draft: boolean) => {
            pendingSendOptionsByIdRef.current.delete(pendingId);
            removePendingUserMessageById(sessionId, pendingId);
            if (draft) requestComposerDraft(sessionId, payload.text);
          };
          try {
            const imageCount = normalizedImages.filter(
              (url) => !isAudioDataUrl(url),
            ).length;
            const audioCount = normalizedImages.length - imageCount;
            const started = await hookApi.startFirstMessage({
              threadId: sessionId,
              cwd: cwd ?? null,
              text: normalizedText,
              model: effectiveModelIdForRequest ?? null,
              effort: effectiveReasoningEffortForRequest ?? null,
              mode: modeToUse,
              imageCount,
              audioCount,
            });
            const jobId = started.jobId;
            if (jobId) {
              control.jobId = jobId;
              if (control.action) {
                void hookApi.cancelFirstMessage(jobId).catch(() => {});
              }
              const startedAt = Date.now();
              let job: FirstMessageJobResponse = {
                state: "running",
                step: started.chain[0] ?? null,
                progress: null,
                result: null,
                error: null,
              };
              const deadline = Date.now() + 135_000;
              while (
                job.state === "running" &&
                !control.action &&
                codexHomeGenerationRef.current === hookGeneration &&
                Date.now() < deadline
              ) {
                const { step, progress } = job;
                setFirstMessageHookWaitBySession((current) => ({
                  ...current,
                  [sessionId]: {
                    jobId,
                    homeId: hookHomeId,
                    startedAt: current[sessionId]?.startedAt ?? startedAt,
                    chain: started.chain,
                    step,
                    progress,
                  },
                }));
                await new Promise<void>((resolve) => {
                  const timer = window.setTimeout(() => {
                    control.wake = () => {};
                    resolve();
                  }, 250);
                  control.wake = () => {
                    window.clearTimeout(timer);
                    control.wake = () => {};
                    resolve();
                  };
                });
                if (
                  control.action ||
                  codexHomeGenerationRef.current !== hookGeneration
                ) {
                  break;
                }
                job = await hookApi.readFirstMessage(jobId);
              }

              if (codexHomeGenerationRef.current !== hookGeneration) {
                dropPending(false);
                return false;
              }
              if (control.action === "cancel") {
                dropPending(true);
                return false;
              }
              if (control.action !== "skip") {
                if (job.state === "running") {
                  void hookApi.cancelFirstMessage(jobId).catch(() => {});
                  dropPending(true);
                  setInteractionError(
                    "Timed out waiting for plugin prompt preparation.",
                  );
                  return false;
                }
                if (job.state !== "done") {
                  dropPending(true);
                  setInteractionError(
                    job.error ?? "Plugin prompt preparation was canceled.",
                  );
                  return false;
                }
                hookContextJobId = jobId;
                const transformedText = job.result?.text;
                if (
                  typeof transformedText === "string" &&
                  transformedText.trim() &&
                  transformedText !== normalizedText
                ) {
                  finalInput = [
                    { type: "text", text: transformedText },
                    ...input.filter((item) => item.type !== "text"),
                  ];
                  setPendingUserMessagesBySession((current) =>
                    updatePendingUserMessageText(
                      current,
                      sessionId,
                      pendingId,
                      transformedText,
                    ),
                  );
                }
              }
            }
          } finally {
            clearHookWait();
          }
        }

        const response = await sendCodexMessage(sessionId, {
          input: finalInput,
          ...(cwd ? { cwd } : {}),
          ...(effectiveModelIdForRequest
            ? { model: effectiveModelIdForRequest }
            : {}),
          ...(effectiveReasoningEffortForRequest
            ? { effort: effectiveReasoningEffortForRequest }
            : {}),
          collaborationMode,
          ...serviceTierInput(effectiveModelIdForRequest),
          ...(steerRunningTurn
            ? {
                steerActiveTurn: true,
                ...(pendingTurnRef.current?.sessionId === sessionId &&
                pendingTurnRef.current.turnId
                  ? { expectedTurnId: pendingTurnRef.current.turnId }
                  : {}),
              }
            : {}),
          ...(ideContext.enabledRef.current ? { ideContext: true } : {}),
          ...(hookContextJobId
            ? { beforeFirstMessageHookJobId: hookContextJobId }
            : {}),
        });
        ideContext.handleSendResult(response.ideContext);

        // The message may have gone to a replacement thread (see
        // adoptReplacementSession); continue with the session that has it.
        const deliveredSessionId = response.threadId?.trim() || sessionId;
        if (deliveredSessionId !== sessionId) {
          adoptReplacementSession(sessionId, deliveredSessionId);
        }
        markSessionUserMessagedAt(deliveredSessionId, Date.now());
        freshSessionIdsRef.current.delete(deliveredSessionId);
        firstMessageHookDoneSessionsRef.current.add(deliveredSessionId);
        setSessionMode(deliveredSessionId, modeToUse);
        pendingSendOptionsByIdRef.current.delete(pendingId);
        // A steered message joins a turn that already has a confirmed user
        // message, so keep it unattached to stay visible until it is saved.
        markPendingUserMessageAwaitingConfirmation(
          deliveredSessionId,
          pendingId,
          response.steered ? null : response.turnId,
        );
        if (response.steered) {
          setPendingUserMessagesBySession((current) =>
            markPendingUserMessageSteered(
              current,
              deliveredSessionId,
              pendingId,
            ),
          );
        }
        trackWebManagedSessionTurn(deliveredSessionId, response.turnId);
        setPendingTurn({
          sessionId: deliveredSessionId,
          turnId: response.turnId,
        });
        return true;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (
          steerRunningTurn &&
          isNonSteerableTurnError(message) &&
          shouldUseSharedQueue({
            supported: sharedQueueSupportedRef.current,
            hasSendOverrides:
              options?.modeOverride !== undefined ||
              options?.cwdOverride !== undefined,
          }) &&
          (await enqueueSharedQueueMessage(sessionId, input))
        ) {
          // The app-server submits it when the review/compact turn ends.
          pendingSendOptionsByIdRef.current.delete(pendingId);
          removePendingUserMessageById(sessionId, pendingId);
          return true;
        }
        if (steerRunningTurn && isNonSteerableTurnError(message)) {
          // Like Codex CLI, a rejected steer waits in the queue for the turn
          // to finish instead of being dropped.
          queueAutosendSuppressSessionsRef.current.delete(sessionId);
          setPendingUserMessagesBySession((current) =>
            updatePendingUserMessageStatus(
              current,
              sessionId,
              pendingId,
              "queued",
            ),
          );
          return true;
        }
        pendingSendOptionsByIdRef.current.delete(pendingId);
        removePendingUserMessageById(sessionId, pendingId);
        if (isSessionUnavailableMessage(message)) {
          notifySessionUnavailable();
          return false;
        }
        // Another app has the session open: the composer shows Codex CLI's
        // notice (and keeps the draft) instead of an error.
        const writer = await getCodexThreadWriter(sessionId).catch(() => null);
        if (writer?.heldElsewhere) {
          void refreshThreadWriterRef.current();
          return false;
        }

        setInteractionError(message);
        return false;
      } finally {
        setSendingMessage(false);
      }
    },
    [
      activeComposerSessionData,
      activeComposerSessionId,
      adoptReplacementSession,
      clearConnectionFailureNoticeForSession,
      collaborationModes,
      configDefaults,
      getSessionMode,
      models,
      sendingMessage,
      normalizeModeKey,
      notifySessionUnavailable,
      selectedCodexHomeId,
      selectedModelId,
      serviceTierInput,
      selectedEffort,
      threadSummaryById,
      enqueuePendingUserMessage,
      enqueueSharedQueueMessage,
      ideContext.enabledRef,
      ideContext.handleSendResult,
      markPendingUserMessageAwaitingConfirmation,
      markSessionUserMessagedAt,
      removePendingUserMessageById,
      sessionsWithThreadNames,
      setSessionMode,
      trackWebManagedSessionTurn,
    ],
  );

  const maybeSendNextQueuedUserMessage = useCallback(
    async (sessionId: string): Promise<boolean> => {
      const normalizedSessionId = sessionId.trim();
      if (!normalizedSessionId) {
        return false;
      }
      if (queueAutosendSuppressSessionsRef.current.has(normalizedSessionId)) {
        return false;
      }
      if (queueDrainInFlightSessionsRef.current.has(normalizedSessionId)) {
        return false;
      }
      if (pendingTurnRef.current?.sessionId === normalizedSessionId) {
        return false;
      }

      const next = nextQueuedPendingUserMessage(
        pendingUserMessagesBySessionRef.current,
        normalizedSessionId,
      );
      if (!next) {
        return false;
      }

      queueDrainInFlightSessionsRef.current.add(normalizedSessionId);
      try {
        const sendOptions =
          pendingSendOptionsByIdRef.current.get(next.pendingId) ?? {};
        return await sendMessageText(
          { text: next.text, images: next.images },
          {
            sessionIdOverride: normalizedSessionId,
            pendingIdOverride: next.pendingId,
            ...sendOptions,
          },
        );
      } finally {
        queueDrainInFlightSessionsRef.current.delete(normalizedSessionId);
      }
    },
    [sendMessageText],
  );

  // Auto-drain: when no turn is running, submit exactly one queued message to
  // start the next turn (mirrors Codex CLI's maybe_send_next_queued_input).
  useEffect(() => {
    if (sendingMessage || stoppingTurn) {
      return;
    }
    for (const sessionId of Object.keys(pendingUserMessagesBySession)) {
      if (pendingTurn?.sessionId === sessionId) {
        continue;
      }
      if (
        pendingUserMessagesBySession[sessionId]?.some(
          (entry) => entry.status === "queued",
        )
      ) {
        void maybeSendNextQueuedUserMessage(sessionId);
        break;
      }
    }
  }, [
    pendingTurn,
    sendingMessage,
    stoppingTurn,
    pendingUserMessagesBySession,
    maybeSendNextQueuedUserMessage,
  ]);

  // Interrupt the running turn and wait briefly for it to settle, so an
  // explicit "interrupt and send" starts a fresh turn (Codex CLI Esc).
  const interruptRunningTurnForSession = useCallback(
    async (sessionId: string): Promise<boolean> => {
      if (pendingTurnRef.current?.sessionId !== sessionId) {
        return true;
      }
      setStoppingTurn(true);
      try {
        await interruptCodexThread(sessionId);
      } catch (error) {
        setInteractionError(
          error instanceof Error ? error.message : String(error),
        );
        return false;
      } finally {
        setStoppingTurn(false);
      }

      // interruptCodexThread resolves once turn/interrupt is acknowledged;
      // poll briefly in case the app-server still reports the turn active.
      for (let attempt = 0; attempt < 10; attempt += 1) {
        try {
          const state = await getCodexThreadState(sessionId);
          if (!state.isGenerating) {
            break;
          }
        } catch {
          // Ignore transient polling errors.
        }
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
      setPendingTurn((current) =>
        current?.sessionId === sessionId ? null : current,
      );
      return true;
    },
    [],
  );

  // "Send now" for a shared-queue item: interrupt a running turn (the
  // server does not drain after an interrupt), then start that item.
  const sendSharedQueueItemNow = useCallback(
    async (sessionId: string, itemId: string): Promise<boolean> => {
      const item = selectedSharedQueueItems.find(
        (entry) => entry.id === itemId,
      );
      setInteractionError(null);
      if (!(await interruptRunningTurnForSession(sessionId))) {
        return false;
      }
      setSendingMessage(true);
      try {
        const { turnId } = await startCodexThreadQueueMessage(
          sessionId,
          itemId,
        );
        if (item) {
          // Keep the prompt visible until Codex records it.
          const pendingId = enqueuePendingUserMessage(sessionId, {
            text: item.text,
            images: item.images,
          });
          markPendingUserMessageAwaitingConfirmation(
            sessionId,
            pendingId,
            turnId,
          );
        }
        markSessionUserMessagedAt(sessionId, Date.now());
        trackWebManagedSessionTurn(sessionId, turnId);
        setPendingTurn({ sessionId, turnId });
        return true;
      } catch (error) {
        setInteractionError(
          error instanceof Error ? error.message : String(error),
        );
        return false;
      } finally {
        setSendingMessage(false);
        refreshSharedQueue();
      }
    },
    [
      enqueuePendingUserMessage,
      interruptRunningTurnForSession,
      markPendingUserMessageAwaitingConfirmation,
      markSessionUserMessagedAt,
      refreshSharedQueue,
      selectedSharedQueueItems,
      trackWebManagedSessionTurn,
    ],
  );

  const editPendingUserMessage = useCallback(
    async (sessionId: string, pendingId: string, text: string) => {
      const itemId = sharedQueueItemIdFromPendingId(pendingId);
      if (!itemId) {
        return false;
      }
      try {
        const { item } = await updateCodexThreadQueueMessage(
          sessionId,
          itemId,
          text,
        );
        setSharedQueueData((current) =>
          current && current.threadId === sessionId
            ? {
                ...current,
                items: current.items.map((entry) =>
                  entry.id === item.id ? item : entry,
                ),
              }
            : current,
        );
        return true;
      } catch (error) {
        setInteractionError(
          error instanceof Error ? error.message : String(error),
        );
        return false;
      } finally {
        refreshSharedQueue();
      }
    },
    [refreshSharedQueue, setSharedQueueData],
  );

  const movePendingUserMessage = useCallback(
    (sessionId: string, pendingId: string, direction: "up" | "down") => {
      const itemId = sharedQueueItemIdFromPendingId(pendingId);
      if (!itemId) {
        return;
      }
      void moveCodexThreadQueueMessage(sessionId, itemId, direction)
        .catch((error: unknown) =>
          setInteractionError(
            error instanceof Error ? error.message : String(error),
          ),
        )
        .finally(refreshSharedQueue);
    },
    [refreshSharedQueue],
  );

  const forceSendPendingUserMessage = useCallback(
    async (sessionId: string, pendingId: string): Promise<boolean> => {
      const normalizedSessionId = sessionId.trim();
      if (!normalizedSessionId || sendingMessage || stoppingTurn) {
        return false;
      }
      const sharedItemId = sharedQueueItemIdFromPendingId(pendingId);
      if (sharedItemId) {
        return sendSharedQueueItemNow(normalizedSessionId, sharedItemId);
      }
      const message = getPendingUserMessage(
        pendingUserMessagesBySessionRef.current,
        normalizedSessionId,
        pendingId,
      );
      if (!message || message.status !== "queued") {
        return false;
      }
      if (queueDrainInFlightSessionsRef.current.has(normalizedSessionId)) {
        return false;
      }

      queueAutosendSuppressSessionsRef.current.delete(normalizedSessionId);
      // Block auto-drain from racing this send with a different queued entry.
      queueDrainInFlightSessionsRef.current.add(normalizedSessionId);
      setInteractionError(null);

      try {
        if (!(await interruptRunningTurnForSession(normalizedSessionId))) {
          return false;
        }

        const sendOptions =
          pendingSendOptionsByIdRef.current.get(pendingId) ?? {};
        return await sendMessageText(
          { text: message.text, images: message.images },
          {
            sessionIdOverride: normalizedSessionId,
            pendingIdOverride: pendingId,
            ...sendOptions,
          },
        );
      } finally {
        queueDrainInFlightSessionsRef.current.delete(normalizedSessionId);
      }
    },
    [
      interruptRunningTurnForSession,
      sendMessageText,
      sendSharedQueueItemNow,
      sendingMessage,
      stoppingTurn,
    ],
  );

  const cancelPendingUserMessage = useCallback(
    (sessionId: string, pendingId: string) => {
      const normalizedSessionId = sessionId.trim();
      if (!normalizedSessionId) {
        return;
      }
      const sharedItemId = sharedQueueItemIdFromPendingId(pendingId);
      if (sharedItemId) {
        setSharedQueueData((current) =>
          current && current.threadId === normalizedSessionId
            ? {
                ...current,
                items: current.items.filter(
                  (entry) => entry.id !== sharedItemId,
                ),
              }
            : current,
        );
        void deleteCodexThreadQueueMessage(normalizedSessionId, sharedItemId)
          .catch((error: unknown) =>
            setInteractionError(
              error instanceof Error ? error.message : String(error),
            ),
          )
          .finally(refreshSharedQueue);
        return;
      }
      const message = getPendingUserMessage(
        pendingUserMessagesBySessionRef.current,
        normalizedSessionId,
        pendingId,
      );
      // Only locally queued messages can be cancelled; anything already sent
      // to the server cannot be un-sent.
      if (!message || message.status !== "queued") {
        return;
      }
      pendingSendOptionsByIdRef.current.delete(pendingId);
      removePendingUserMessageById(normalizedSessionId, pendingId);
    },
    [refreshSharedQueue, removePendingUserMessageById, setSharedQueueData],
  );

  const submitSelectedSessionMessage = useCallback(
    async (
      payload: MessageComposerSubmitPayload,
      mode: "default" | "queue" | "interrupt" = "default",
    ): Promise<boolean> => {
      const sessionId = selectedSession;
      const normalizedText = payload.text.trim();
      if (mode === "interrupt") {
        if (!sessionId || sendingMessage || stoppingTurn) {
          return false;
        }
        if (!(await interruptRunningTurnForSession(sessionId))) {
          return false;
        }
      }
      const sent = await sendMessageText(
        payload,
        mode === "interrupt"
          ? { bypassQueue: true }
          : mode === "queue"
            ? { intent: "queue" }
            : undefined,
      );
      if (!sent || !sessionId) {
        return sent;
      }

      if (!normalizedText) {
        return true;
      }

      setMessageHistoryBySession((current) => {
        const sessionHistory = current[sessionId] ?? [];
        return {
          ...current,
          [sessionId]: [...sessionHistory, normalizedText],
        };
      });
      return true;
    },
    [
      interruptRunningTurnForSession,
      selectedSession,
      sendMessageText,
      sendingMessage,
      stoppingTurn,
    ],
  );
  const handleSendMessage = useCallback(
    (payload: MessageComposerSubmitPayload) =>
      submitSelectedSessionMessage(payload),
    [submitSelectedSessionMessage],
  );
  const handleQueueMessage = useCallback(
    (payload: MessageComposerSubmitPayload) =>
      submitSelectedSessionMessage(payload, "queue"),
    [submitSelectedSessionMessage],
  );
  const handleInterruptAndSendMessage = useCallback(
    (payload: MessageComposerSubmitPayload) =>
      submitSelectedSessionMessage(payload, "interrupt"),
    [submitSelectedSessionMessage],
  );

  // Mirror Codex CLI: an async answer is delivered right away, steering the
  // running turn when there is one, rather than waiting in the message queue.
  const handleAnswerAsyncQuestion = useCallback(
    (sessionId: string, text: string) =>
      sendMessageText(
        { text, images: [] },
        {
          sessionIdOverride: sessionId,
          bypassQueue: true,
          steerActiveTurn: true,
        },
      ),
    [sendMessageText],
  );

  const upsertSessionFromThreadSummary = useCallback(
    (thread: CodexThreadSummary, origin?: Session["origin"]) => {
      setThreadSummaryById((current) => {
        const previous = current.get(thread.threadId);
        if (previous && JSON.stringify(previous) === JSON.stringify(thread)) {
          return current;
        }
        const next = new Map(current);
        next.set(thread.threadId, thread);
        return next;
      });

      const nextSession = toSessionFromThreadSummary(thread);
      nextSession.origin =
        origin ??
        (thread.attachedToThreadId && thread.source === "tui_side_chat"
          ? {
              kind: "side",
              parentSessionId: thread.attachedToThreadId,
              attached: true,
            }
          : undefined);
      setSessions((current) => {
        const sessionMap = new Map(
          current.map((session) => [session.id, session]),
        );
        const existing = sessionMap.get(nextSession.id);
        sessionMap.set(
          nextSession.id,
          existing
            ? {
                ...nextSession,
                origin: nextSession.origin ?? existing.origin,
                createdAt: existing.createdAt,
                lastUserMessageAt: existing.lastUserMessageAt,
                timestamp: existing.timestamp,
              }
            : nextSession,
        );
        return Array.from(sessionMap.values()).sort(
          (left, right) =>
            getSessionLastUserMessageAt(right) -
            getSessionLastUserMessageAt(left),
        );
      });

      const name = thread.name?.trim();
      if (name) {
        setThreadNameOverrides((current) => ({
          ...current,
          [thread.threadId]: name,
        }));
      }
    },
    [],
  );

  const selectSideChat = useCallback(
    (id: string, thread?: CodexThreadSummary) => {
      if (!thread) {
        handleSelectSession(id);
        return;
      }
      sessionSelectionRequestIdRef.current += 1;
      upsertSessionFromThreadSummary(thread);
      setSelectedSession(id);
      setCenterView("session");
      setInteractionError(null);
      if (sidePanesCoverPage) setSidebarCollapsed(true);
    },
    [handleSelectSession, sidePanesCoverPage, upsertSessionFromThreadSummary],
  );

  const createSideChat = useCallback(
    async (parentThreadId: string) => {
      const requestId = sessionSelectionRequestIdRef.current;
      const result = await startCodexSideThread(parentThreadId);
      if (requestId === sessionSelectionRequestIdRef.current) {
        upsertSessionFromThreadSummary(result.thread, {
          kind: "side",
          parentSessionId: result.parentThreadId,
          attached: Boolean(result.thread.attachedToThreadId),
        });
        setSelectedSession(result.thread.threadId);
        setCenterView("session");
        if (sidePanesCoverPage) setSidebarCollapsed(true);
        showCommandNoticeForDuration("Started side conversation.");
      }
      return result.thread;
    },
    [
      sidePanesCoverPage,
      showCommandNoticeForDuration,
      upsertSessionFromThreadSummary,
    ],
  );

  const handleRenameThread = useCallback(
    async (threadId: string, rawName: string): Promise<boolean> => {
      if (sideThreadsById[threadId] && !sideThreadsById[threadId].attached) {
        setInteractionError("This side conversation cannot be renamed.");
        return false;
      }

      const name = rawName.trim();
      if (!name) {
        setInteractionError("Thread name cannot be empty.");
        return false;
      }

      setRenamingSession(true);
      setInteractionError(null);
      try {
        await setCodexThreadName(threadId, { name });
        setThreadNameOverrides((current) => ({
          ...current,
          [threadId]: name,
        }));
        showCommandNoticeForDuration("Renamed session.");
        return true;
      } catch (error) {
        setInteractionError(
          error instanceof Error ? error.message : String(error),
        );
        return false;
      } finally {
        setRenamingSession(false);
      }
    },
    [showCommandNoticeForDuration, sideThreadsById],
  );

  const handleArchiveThread = useCallback(
    async (threadId: string): Promise<boolean> => {
      const normalizedThreadId = threadId.trim();
      if (!normalizedThreadId) {
        setInteractionError("Select a session before using /archive.");
        return false;
      }

      const confirmed =
        typeof window === "undefined"
          ? true
          : window.confirm(
              "Archive this session? This will remove it from the active session list.",
            );
      if (!confirmed) {
        return true;
      }

      setInteractionError(null);

      try {
        await archiveCodexThread(normalizedThreadId);

        if (
          workflowComposerSessionId === normalizedThreadId &&
          selectedWorkflowKey
        ) {
          await bindWorkflowSessionRequest(selectedWorkflowKey, {
            sessionId: null,
          });
          await refreshSelectedWorkflow(selectedWorkflowKey);
        }

        if (
          selectedTerminalData?.boundSessionId?.trim() === normalizedThreadId
        ) {
          await bindTerminalSession(selectedTerminalData.terminalId, {
            sessionId: null,
          });
          setTerminals((current) =>
            current.map((terminal) =>
              terminal.terminalId === selectedTerminalData.terminalId
                ? { ...terminal, boundSessionId: null }
                : terminal,
            ),
          );
        }

        removeSessionFromLocalState(normalizedThreadId);
        showCommandNoticeForDuration("Archived session.");
        return true;
      } catch (error) {
        setInteractionError(
          error instanceof Error ? error.message : String(error),
        );
        return false;
      }
    },
    [
      workflowComposerSessionId,
      selectedWorkflowKey,
      selectedTerminalData,
      removeSessionFromLocalState,
      showCommandNoticeForDuration,
      refreshSelectedWorkflow,
    ],
  );

  const refreshAgentThreads = useCallback(
    async (rootThreadId: string): Promise<CodexThreadSummary[]> => {
      const normalizedRootThreadId = rootThreadId.trim();
      if (!normalizedRootThreadId) {
        return [];
      }

      const threads = (
        await listCodexAgentThreads(normalizedRootThreadId)
      ).filter((thread) => thread.threadId !== normalizedRootThreadId);
      setAgentThreads(threads);
      for (const thread of threads) {
        upsertSessionFromThreadSummary(thread);
      }
      return threads;
    },
    [upsertSessionFromThreadSummary],
  );

  const rightPaneAgentRootThreadId =
    rightPaneTarget?.kind === "session" ? rightPaneTarget.sessionId : null;
  const refreshRightPaneAgentThreads = useCallback(() => {
    if (!rightPaneAgentRootThreadId || !isPageVisible) return;
    void refreshAgentThreads(rightPaneAgentRootThreadId)
      .then(() => setAgentThreadsError(null))
      .catch((error: unknown) =>
        setAgentThreadsError(
          error instanceof Error ? error.message : String(error),
        ),
      )
      .finally(() => setLoadingAgentThreads(false));
  }, [isPageVisible, refreshAgentThreads, rightPaneAgentRootThreadId]);

  useEffect(() => {
    if (
      !apiReady ||
      !isPageVisible ||
      diffPaneCollapsed ||
      selectedPaneMode !== "tasks" ||
      !rightPaneAgentRootThreadId
    ) {
      return;
    }
    setLoadingAgentThreads(true);
    setAgentThreadsError(null);
    refreshRightPaneAgentThreads();
    const intervalId = window.setInterval(refreshRightPaneAgentThreads, 5_000);
    return () => window.clearInterval(intervalId);
  }, [
    apiReady,
    diffPaneCollapsed,
    isPageVisible,
    refreshRightPaneAgentThreads,
    rightPaneAgentRootThreadId,
    selectedPaneMode,
  ]);

  const openAgentPickerFromCommand = useCallback(
    async (threadId: string): Promise<boolean> => {
      const normalizedThreadId = threadId.trim();
      if (!normalizedThreadId) {
        return false;
      }

      setAgentPickerRootThreadId(normalizedThreadId);
      setSelectedAgentThreadId(null);
      setShowAgentPicker(true);
      setLoadingAgentThreads(true);
      setAgentThreadsError(null);

      try {
        await refreshAgentThreads(normalizedThreadId);
        try {
          const waitConfig = await getCodexAgentWaitConfig(normalizedThreadId);
          setAgentWaitConfig(waitConfig);
          setAgentWaitTimeoutMs(String(waitConfig.defaultTimeoutMs));
        } catch {
          // Agent listing remains useful when the optional config read is unavailable.
        }
        return true;
      } catch (error) {
        setAgentThreads([]);
        setAgentThreadsError(
          error instanceof Error ? error.message : String(error),
        );
        return false;
      } finally {
        setLoadingAgentThreads(false);
      }
    },
    [refreshAgentThreads],
  );

  useEffect(() => {
    if (
      !showAgentPicker ||
      !agentPickerRootThreadId ||
      !apiReady ||
      !isPageVisible
    ) {
      return;
    }

    let cancelled = false;
    const refresh = async () => {
      try {
        await refreshAgentThreads(agentPickerRootThreadId);
        if (!cancelled) {
          setAgentThreadsError(null);
        }
      } catch (error) {
        if (!cancelled && agentThreads.length === 0) {
          setAgentThreadsError(
            error instanceof Error ? error.message : String(error),
          );
        }
      }
    };

    const intervalId = window.setInterval(() => {
      void refresh();
    }, 2_000);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [
    apiReady,
    agentPickerRootThreadId,
    agentThreads.length,
    isPageVisible,
    refreshAgentThreads,
    showAgentPicker,
  ]);

  const selectedThreadSummary = selectedSession
    ? (threadSummaryById.get(selectedSession) ?? null)
    : null;
  const selectedAgentThread = selectedAgentThreadId
    ? (threadSummaryById.get(selectedAgentThreadId) ??
      agentThreads.find(
        (thread) => thread.threadId === selectedAgentThreadId,
      ) ??
      null)
    : null;
  const selectedAgentActivity = selectedAgentThread
    ? (agentActivityByThreadId.get(selectedAgentThread.threadId) ?? [])
    : [];

  useEffect(() => {
    if (
      !apiReady ||
      !isPageVisible ||
      centerView !== "session" ||
      !selectedSession
    ) {
      return;
    }

    const missingIds = new Set<string>();
    const selectedSummary = threadSummaryById.get(selectedSession);
    if (!selectedSummary) {
      missingIds.add(selectedSession);
    }
    if (
      selectedSummary?.parentThreadId &&
      !threadSummaryById.has(selectedSummary.parentThreadId)
    ) {
      missingIds.add(selectedSummary.parentThreadId);
    }
    if (missingIds.size === 0) {
      return;
    }

    let cancelled = false;
    void getCodexThreadSummaries({ threadIds: Array.from(missingIds) })
      .then((payload) => {
        if (cancelled) {
          return;
        }
        for (const thread of payload.threads) {
          upsertSessionFromThreadSummary(thread);
        }
      })
      .catch(() => {
        // A persisted unloaded thread can still be opened read-only without metadata.
      });

    return () => {
      cancelled = true;
    };
  }, [
    apiReady,
    centerView,
    isPageVisible,
    selectedSession,
    threadSummaryById,
    upsertSessionFromThreadSummary,
  ]);

  const resolveAgentControllerThreadId = useCallback(
    async (target: CodexThreadSummary): Promise<string | null> => {
      let parentThreadId = target.parentThreadId?.trim() ?? "";
      const visited = new Set<string>();
      while (parentThreadId && !visited.has(parentThreadId)) {
        visited.add(parentThreadId);
        let parent = threadSummaryById.get(parentThreadId) ?? null;
        if (!parent) {
          try {
            const payload = await getCodexThreadSummaries({
              threadIds: [parentThreadId],
            });
            parent =
              payload.threads.find(
                (thread) => thread.threadId === parentThreadId,
              ) ?? null;
            if (parent) {
              upsertSessionFromThreadSummary(parent);
            }
          } catch {
            // Let the server perform the final strict validation.
          }
        }

        if (!parent || parent.canAcceptDirectInput !== false) {
          return parentThreadId;
        }
        parentThreadId = parent.parentThreadId?.trim() ?? "";
      }
      return null;
    },
    [threadSummaryById, upsertSessionFromThreadSummary],
  );

  const handleAgentAction = useCallback(
    async (action: CodexAgentAction): Promise<boolean> => {
      const targetThreadId = selectedAgentThreadId?.trim() ?? "";
      const target = targetThreadId
        ? (threadSummaryById.get(targetThreadId) ??
          agentThreads.find((thread) => thread.threadId === targetThreadId) ??
          null)
        : null;
      if (!target) {
        setInteractionError("Select a sub-agent first.");
        return false;
      }

      const message = agentActionDraft.trim();
      if (
        (action === "send_message" || action === "followup_task") &&
        !message
      ) {
        setInteractionError("Enter a message for the selected sub-agent.");
        return false;
      }

      const parsedTimeout = Number(agentWaitTimeoutMs.trim());
      if (
        action === "wait" &&
        (!Number.isInteger(parsedTimeout) ||
          parsedTimeout < agentWaitConfig.minTimeoutMs ||
          parsedTimeout > agentWaitConfig.maxTimeoutMs)
      ) {
        setInteractionError(
          `Wait timeout must be an integer from ${agentWaitConfig.minTimeoutMs} to ${agentWaitConfig.maxTimeoutMs} ms.`,
        );
        return false;
      }

      const controllerThreadId = await resolveAgentControllerThreadId(target);
      if (!controllerThreadId) {
        setInteractionError(
          "The selected sub-agent has no controllable parent.",
        );
        return false;
      }

      setAgentActionBusy(action);
      setInteractionError(null);
      try {
        await sendCodexAgentAction(controllerThreadId, {
          action,
          targetThreadId: target.threadId,
          ...(message ? { message } : {}),
          ...(action === "wait" ? { timeoutMs: parsedTimeout } : {}),
        });
        if (action !== "wait") {
          setAgentActionDraft("");
        }
        showCommandNoticeForDuration(
          action === "wait"
            ? "Waiting for sub-agent activity."
            : "Sub-agent action sent.",
        );
        return true;
      } catch (error) {
        setInteractionError(
          error instanceof Error ? error.message : String(error),
        );
        return false;
      } finally {
        setAgentActionBusy(null);
      }
    },
    [
      agentActionDraft,
      agentThreads,
      agentWaitConfig,
      agentWaitTimeoutMs,
      resolveAgentControllerThreadId,
      selectedAgentThreadId,
      showCommandNoticeForDuration,
      threadSummaryById,
    ],
  );

  const focusSessionSearchInput = useCallback(() => {
    const focusSearchInput = () => {
      const input = sessionListSearchInputRef.current;
      if (!input) {
        return false;
      }
      input.focus();
      input.select();
      return true;
    };

    if (focusSearchInput()) {
      return;
    }

    window.requestAnimationFrame(() => {
      if (focusSearchInput()) {
        return;
      }
      window.setTimeout(() => {
        focusSearchInput();
      }, 40);
    });
  }, []);

  const openModelSelectorFromCommand = useCallback((): boolean => {
    const openFromRef = (picker: CodexValuePickerHandle | null): boolean => {
      if (!picker) {
        return false;
      }
      picker.open();
      return true;
    };

    if (isToolbarCompact) {
      if (!isToolbarControlsExpanded) {
        setIsToolbarControlsExpanded(true);
      }

      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          const opened = openFromRef(compactModelSelectRef.current);
          if (opened) {
            return;
          }
          window.setTimeout(() => {
            openFromRef(compactModelSelectRef.current);
          }, 50);
        });
      });
      return true;
    }

    if (openFromRef(modelSelectRef.current)) {
      return true;
    }

    window.requestAnimationFrame(() => {
      openFromRef(modelSelectRef.current);
    });
    return true;
  }, [isToolbarCompact, isToolbarControlsExpanded]);

  const applyModeSelection = useCallback(
    (mode: CollaborationModeKey): void => {
      const normalizedMode = normalizeModeKey(mode);
      if (activeComposerSessionId) {
        setSessionMode(activeComposerSessionId, normalizedMode);
        return;
      }
      setSelectedModeKey(normalizedMode);
    },
    [activeComposerSessionId, normalizeModeKey, setSessionMode],
  );

  const currentPermissionOption =
    composerPermissions?.options.find((option) => option.isCurrent) ?? null;
  const permissionValueLabel =
    currentPermissionOption?.label ??
    composerPermissions?.settings.activePermissionProfile?.id ??
    (composerPermissions?.settings.approvalPolicy ||
    composerPermissions?.settings.sandboxPolicy
      ? "Custom permissions"
      : "Permissions");
  const permissionPickerOptions = useMemo<CodexValuePickerOption[]>(
    () =>
      (composerPermissions?.options ?? []).map((option) => ({
        value: option.key,
        label: option.label,
        description: option.disabledReason
          ? `${option.description} (${option.disabledReason})`
          : option.description,
        disabled: !!option.disabledReason,
      })),
    [composerPermissions],
  );
  const handleSelectComposerPermission = useCallback(
    async (value: string): Promise<void> => {
      const threadId = composerPermissionThreadId;
      if (!threadId || !value) {
        return;
      }
      const option = composerPermissions?.options.find(
        (entry) => entry.key === value,
      );
      let selection: CodexPermissionSelection;
      if (option) {
        if (option.isCurrent || option.disabledReason) {
          return;
        }
        selection = {
          profileId: option.profileId,
          approvalPolicy: option.approvalPolicy,
          approvalsReviewer: option.approvalsReviewer,
        };
      } else {
        // A custom value takes `/permissions` arguments.
        try {
          selection = parsePermissionArgs(value);
        } catch (error) {
          setInteractionError(
            error instanceof Error ? error.message : String(error),
          );
          return;
        }
      }
      if (
        (option?.requiresConfirmation ||
          selection.profileId === ":danger-full-access") &&
        !window.confirm(FULL_ACCESS_CONFIRMATION)
      ) {
        return;
      }
      setApplyingComposerPermissions(true);
      try {
        setComposerPermissionData(
          await setCodexPermissions(threadId, selection),
        );
      } catch (error) {
        setInteractionError(
          error instanceof Error ? error.message : String(error),
        );
        refreshComposerPermissions();
      } finally {
        setApplyingComposerPermissions(false);
      }
    },
    [
      composerPermissionThreadId,
      composerPermissions,
      refreshComposerPermissions,
      setComposerPermissionData,
    ],
  );
  const permissionPicker =
    permissionPickerOptions.length > 0 ? (
      <CodexValuePicker
        value={currentPermissionOption?.key ?? ""}
        defaultLabel={permissionValueLabel}
        options={permissionPickerOptions}
        onChange={(value) => void handleSelectComposerPermission(value)}
        noDefaultOption
        tone="strong"
        disabled={applyingComposerPermissions}
        inputAriaLabel="Permissions"
        inputPlaceholder="Search or enter a permission profile"
      />
    ) : null;

  const handleTogglePlanMode = useCallback(() => {
    if (!hasPlanMode) {
      return;
    }

    if (!activeComposerSessionId) {
      setSelectedModeKey((current) =>
        normalizeModeKey(current === "plan" ? DEFAULT_MODE_KEY : "plan"),
      );
      return;
    }

    setSessionMode(
      activeComposerSessionId,
      selectedModeKey === "plan" ? DEFAULT_MODE_KEY : "plan",
    );
  }, [
    activeComposerSessionId,
    hasPlanMode,
    normalizeModeKey,
    selectedModeKey,
    setSessionMode,
  ]);

  const closeDiffGuideViewer = useCallback(
    () => setDiffGuideViewerSessionId(null),
    [],
  );
  const updateDiffGuide = useCallback((guide: DiffGuideSummary) => {
    setDiffGuidesBySession((current) => ({
      ...current,
      [guide.sessionId]: guide,
    }));
  }, []);
  const resolveDiffSkillInstall = useCallback(
    (choice: "local" | "global" | "cancel") => {
      const resolve = diffSkillInstallResolveRef.current;
      diffSkillInstallResolveRef.current = null;
      setDiffSkillInstallProject(null);
      resolve?.(choice);
    },
    [],
  );
  useEffect(
    () => () => {
      diffSkillInstallResolveRef.current?.("cancel");
    },
    [],
  );

  const applyDiffGuideStart = useCallback(
    (response: DiffGuideStartResponse) => {
      if (response.status === "needs_skill_install") return;
      upsertSessionFromThreadSummary(response.thread);
      setDiffGuidesBySession((current) => ({
        ...current,
        [response.guide.sessionId]: response.guide,
      }));
      setSessionMode(response.guide.sessionId, DEFAULT_MODE_KEY);
      if (response.turnId && response.guide.status === "generating") {
        trackWebManagedSessionTurn(response.guide.sessionId, response.turnId);
        clearConnectionFailureNoticeForSession(response.guide.sessionId);
        waitSuppressSessionsRef.current.delete(response.guide.sessionId);
        setPendingTurn({
          sessionId: response.guide.sessionId,
          turnId: response.turnId,
        });
      }
      if (response.status === "failed")
        setInteractionError(response.guide.error);
    },
    [
      upsertSessionFromThreadSummary,
      setSessionMode,
      trackWebManagedSessionTurn,
      clearConnectionFailureNoticeForSession,
    ],
  );

  const runDiffGuideCommand = useCallback(
    async (sourceSessionId: string, prompt: string): Promise<boolean> => {
      if (diffStartBusyRef.current) return false;
      diffStartBusyRef.current = true;
      const generation = codexHomeGenerationRef.current;
      let request = diffStartRequestRef.current;
      if (
        !request ||
        request.sourceSessionId !== sourceSessionId ||
        request.prompt !== prompt
      ) {
        request = { sourceSessionId, prompt, requestId: crypto.randomUUID() };
        diffStartRequestRef.current = request;
      }
      const defaultMode =
        collaborationModes.find((mode) => mode.mode === DEFAULT_MODE_KEY) ??
        null;
      const model = getEffectiveModelId({
        selectedModelId,
        selectedModeOption: defaultMode,
        configDefaults,
        models,
      });
      const effort = getEffectiveReasoningEffort({
        selectedEffort,
        selectedModeKey: DEFAULT_MODE_KEY,
        selectedModeOption: defaultMode,
        configDefaults,
        models,
        effectiveModelId: model,
      });
      const input = {
        ...request,
        model,
        effort,
      };
      try {
        let response = await startDiffGuide(input);
        if (codexHomeGenerationRef.current !== generation) return false;
        if (response.status === "needs_skill_install") {
          const projectRoot = response.projectRoot;
          const choice = await new Promise<"local" | "global" | "cancel">(
            (resolve) => {
              diffSkillInstallResolveRef.current = resolve;
              setDiffSkillInstallProject(projectRoot);
            },
          );
          if (
            choice === "cancel" ||
            codexHomeGenerationRef.current !== generation
          ) {
            diffStartRequestRef.current = null;
            return false;
          }
          response = await startDiffGuide({
            ...input,
            skillInstallChoice: choice,
          });
        }
        if (
          codexHomeGenerationRef.current !== generation ||
          response.status === "needs_skill_install"
        )
          return false;
        applyDiffGuideStart(response);
        setSelectedSession(response.guide.sessionId);
        setCenterView("session");
        if (sidePanesCoverPage) setSidebarCollapsed(true);
        diffStartRequestRef.current = null;
        showCommandNoticeForDuration(
          response.status === "failed"
            ? "Diff session created. Check the error and retry in the guide viewer."
            : "Generating a diff guide in the forked session.",
        );
        return true;
      } catch (error) {
        if (codexHomeGenerationRef.current === generation)
          setInteractionError(
            error instanceof Error ? error.message : String(error),
          );
        // Retain the request ID for a retry after an uncertain network response.
        return false;
      } finally {
        diffStartBusyRef.current = false;
      }
    },
    [
      selectedModelId,
      selectedEffort,
      applyDiffGuideStart,
      collaborationModes,
      configDefaults,
      models,
      sidePanesCoverPage,
      showCommandNoticeForDuration,
    ],
  );

  const openPaneForCommand = useCallback(
    (mode: RightPaneMode, refresh?: () => void) => {
      const commandSessionId = activeComposerSessionId;
      const navigation = resolvePaneSlashCommandNavigation({
        centerView,
        commandSessionId,
        paneSessionId: activeComposerSessionId,
      });

      if (navigation.preserveCenterView) {
        if (navigation.shouldClearWorkflowTaskSelection) {
          setSelectedWorkflowTaskId(null);
        }
        openRightPane();
        setSelectedPaneMode(mode);
        if (refresh && typeof window !== "undefined") {
          window.setTimeout(() => {
            refresh();
          }, 0);
        }
        return;
      }

      if (navigation.shouldSelectCommandSession && commandSessionId) {
        setSelectedSession(commandSessionId);
      }
      setCenterView("session");
      openRightPane();
      setSelectedPaneMode(mode);
      refresh?.();
    },
    [activeComposerSessionId, centerView, openRightPane],
  );

  const handleRunSlashCommand = useCallback(
    async (commandName: string, args: string): Promise<boolean> => {
      const normalizedArgs = args.trim();
      const commandSessionId = activeComposerSessionId;
      const commandSessionData = activeComposerSessionData;
      setInteractionError(null);
      // The app's own commands keep their names; the rest may be a plugin's.
      const pluginCommand = SESSION_COMPOSER_SLASH_COMMANDS.some(
        (command) => command.name === commandName,
      )
        ? undefined
        : pluginCommands.find((command) => command.name === commandName);
      if (pluginCommand) {
        if (pluginCommand.requiresSession && !commandSessionId) {
          setInteractionError(`Select a session before using ${commandName}.`);
          return false;
        }
        const context = pluginRegistry?.context.getSnapshot();
        if (!context) return false;
        // Failures are reported by the registry as toasts.
        await pluginCommand.run({
          args: normalizedArgs,
          context: {
            ...context,
            threadId: commandSessionId,
            cwd: commandSessionData?.project ?? null,
          },
        });
        return true;
      }

      if (commandName === "/codex-deck-diff") {
        if (!commandSessionId) {
          setInteractionError(
            "Select a session before using /codex-deck-diff.",
          );
          return false;
        }
        return runDiffGuideCommand(commandSessionId, args);
      }

      if (commandName === "/model") {
        return openModelSelectorFromCommand();
      }

      if (commandName === "/plan") {
        const normalizedLower = normalizedArgs.toLowerCase();
        if (!normalizedLower) {
          if (!hasPlanMode) {
            setInteractionError("Plan mode is unavailable for this session.");
            return false;
          }
          handleTogglePlanMode();
          return true;
        }

        if (normalizedLower === "on" || normalizedLower === "off") {
          if (normalizedLower === "on" && !hasPlanMode) {
            setInteractionError("Plan mode is unavailable for this session.");
            return false;
          }

          applyModeSelection(
            normalizedLower === "on" ? "plan" : DEFAULT_MODE_KEY,
          );
          return true;
        }

        if (!commandSessionId) {
          setInteractionError(
            "Select a session before using /plan with a prompt.",
          );
          return false;
        }

        if (!hasPlanMode) {
          setInteractionError("Plan mode is unavailable for this session.");
          return false;
        }

        const sent = await sendMessageText(
          {
            text: normalizedArgs,
            images: [],
          },
          {
            sessionIdOverride: commandSessionId,
            cwdOverride: commandSessionData?.project ?? null,
            modeOverride: "plan",
          },
        );
        return sent;
      }

      if (commandName === "/goal") {
        if (!commandSessionId) {
          setInteractionError("Select a session before using /goal.");
          return false;
        }

        const normalizedLower = normalizedArgs.toLowerCase();
        try {
          if (!normalizedArgs) {
            const response = await getCodexThreadGoal(commandSessionId);
            const goal = response.goal;
            if (!goal) {
              setInteractionError(
                "No current goal. Usage: /goal <objective> | /goal clear | /goal pause | /goal resume",
              );
              return false;
            }

            showCommandNoticeForDuration(
              `Goal ${goal.status}: ${goal.objective}`,
            );
            return true;
          }

          if (normalizedLower === "edit") {
            const response = await getCodexThreadGoal(commandSessionId);
            const currentObjective = response.goal?.objective ?? "";
            const nextObjective = window.prompt(
              "Edit current goal",
              currentObjective,
            );
            if (nextObjective === null) {
              return true;
            }
            const trimmedObjective = nextObjective.trim();
            if (!trimmedObjective) {
              setInteractionError("Goal objective must not be empty.");
              return false;
            }
            if (trimmedObjective.length > 4000) {
              setInteractionError(
                "Goal objective is too long. Limit: 4,000 characters.",
              );
              return false;
            }

            await setCodexThreadGoal(commandSessionId, {
              objective: trimmedObjective,
              status: "active",
            });
            showCommandNoticeForDuration("Updated current goal.");
            return true;
          }

          if (normalizedLower === "clear") {
            await clearCodexThreadGoal(commandSessionId);
            showCommandNoticeForDuration("Cleared current goal.");
            return true;
          }

          if (normalizedLower === "pause" || normalizedLower === "resume") {
            await setCodexThreadGoal(commandSessionId, {
              status: normalizedLower === "pause" ? "paused" : "active",
            });
            showCommandNoticeForDuration(
              normalizedLower === "pause"
                ? "Paused current goal."
                : "Resumed current goal.",
            );
            return true;
          }

          if (normalizedArgs.length > 4000) {
            setInteractionError(
              "Goal objective is too long. Limit: 4,000 characters.",
            );
            return false;
          }

          await setCodexThreadGoal(commandSessionId, {
            objective: normalizedArgs,
            status: "active",
          });
          showCommandNoticeForDuration("Set current goal.");
          return true;
        } catch (error) {
          setInteractionError(
            error instanceof Error ? error.message : String(error),
          );
          return false;
        }
      }

      if (commandName === "/collab") {
        if (collaborationModes.length === 0) {
          setInteractionError(
            "No collaboration modes are available right now.",
          );
          return false;
        }
        setShowCollabModePicker(true);
        return true;
      }

      if (commandName === "/voice") {
        const action = parseVoiceCommandArgs(normalizedArgs);
        const voice = getVoiceController();
        if (!action) {
          setInteractionError(VOICE_USAGE);
          return false;
        }
        if (action === "settings") {
          setNativeDialog({
            kind: "voice-settings",
            threadId: commandSessionId,
          });
          return true;
        }
        if (action === "mute") {
          if (!voice.toggleMute()) {
            setInteractionError("Voice is not running on this page.");
            return false;
          }
          return true;
        }
        if (action === "stop" || voice.getState().status !== "idle") {
          await (commandSessionId && action === "stop"
            ? voice.stopThread(commandSessionId)
            : voice.stop());
          return true;
        }
        if (!commandSessionId) {
          setInteractionError("Start a conversation before using voice mode.");
          return false;
        }
        if (sideThreadsById[commandSessionId]) {
          setInteractionError(
            "Voice mode is unavailable in side conversations. Return to the main thread first.",
          );
          return false;
        }
        if (
          threadSummaryById.get(commandSessionId)?.canAcceptDirectInput ===
          false
        ) {
          setInteractionError(
            "This sub-agent is controlled by its parent. Voice is disabled.",
          );
          return false;
        }
        // Not awaited: progress and errors appear in the voice bar.
        void voice.start(commandSessionId);
        return true;
      }
      if (commandName === "/attachments") {
        if (!commandSessionId) {
          setInteractionError("Select a session before using /attachments.");
          return false;
        }
        setAttachmentsThreadId(commandSessionId);
        return true;
      }
      if (commandName === "/presets") {
        setExtensionDialog({
          kind: "presets",
          threadId: commandSessionId,
          cwd: commandSessionData?.project ?? null,
          draft: normalizedArgs,
        });
        return true;
      }
      if (commandName === "/login" || commandName === "/logout") {
        setExtensionDialog({
          kind: "account",
          threadId: commandSessionId,
          confirmLogout: commandName === "/logout",
        });
        return true;
      }
      if (commandName === "/import") {
        setExtensionDialog({
          kind: "import",
          threadId: commandSessionId,
          cwd: commandSessionData?.project ?? null,
        });
        return true;
      }
      if (commandName === "/apps") {
        setExtensionDialog({ kind: "apps", threadId: commandSessionId });
        return true;
      }
      if (commandName === "/ide") {
        return ideContext.runCommand(normalizedArgs);
      }
      const organizationDialog = getOrganizationDialogForCommand(commandName);
      if (organizationDialog) {
        setNativeDialog({
          kind: organizationDialog,
          threadId: commandSessionId,
        });
        return true;
      }
      if (commandName === "/mcp") {
        setNativeDialog({
          kind: "mcp",
          threadId: commandSessionId,
        });
        return true;
      }

      if (commandName === "/status") {
        if (!commandSessionId) {
          setInteractionError("Select a session before using /status.");
          return false;
        }
        setShowStatusModal(true);
        return true;
      }

      if (commandName === "/worktree") {
        if (!commandSessionId) {
          setInteractionError("Select a session before using /worktree.");
          return false;
        }
        if (
          sideThreadsById[commandSessionId] ||
          pendingTurn?.sessionId === commandSessionId ||
          pendingUserMessagesBySessionRef.current[commandSessionId]?.some(
            (entry) => entry.status === "queued",
          )
        ) {
          setInteractionError(
            "Creating a worktree requires an idle primary session without queued input.",
          );
          return false;
        }
        setWorkspaceDialog({
          kind: "worktree",
          threadId: commandSessionId,
          cwd: commandSessionData?.project ?? null,
        });
        return true;
      }

      if (commandName === "/approve") {
        if (!commandSessionId) {
          setInteractionError("Select a session before using /approve.");
          return false;
        }
        setWorkspaceDialog({ kind: "approve", threadId: commandSessionId });
        return true;
      }

      if (commandName === "/permissions") {
        if (!commandSessionId) {
          setInteractionError("Select a session before using /permissions.");
          return false;
        }
        if (!normalizedArgs) {
          setWorkspaceDialog({
            kind: "permissions",
            threadId: commandSessionId,
          });
          return true;
        }
        try {
          const selection = parsePermissionArgs(normalizedArgs);
          if (
            selection.profileId === ":danger-full-access" &&
            !window.confirm(FULL_ACCESS_CONFIRMATION)
          )
            return false;
          await setCodexPermissions(commandSessionId, selection);
          showCommandNoticeForDuration(
            `Permission selection requested: ${selection.profileId}`,
          );
          return true;
        } catch (error) {
          setInteractionError(
            error instanceof Error ? error.message : String(error),
          );
          return false;
        }
      }

      if (commandName === "/memories") {
        if (!commandSessionId) {
          setInteractionError("Select a session before using /memories.");
          return false;
        }
        void openMemoriesModalFromCommand(
          commandSessionId,
          commandSessionData?.project ?? null,
        );
        return true;
      }

      if (commandName === "/title") {
        setBrowserTitleMode((current) => {
          const next =
            current === "app"
              ? "session"
              : current === "session"
                ? "project"
                : "app";
          const label =
            next === "app"
              ? "Current home"
              : next === "session"
                ? "Current session"
                : "Current project";
          showCommandNoticeForDuration(`Browser tab title: ${label}.`);
          return next;
        });
        return true;
      }

      if (commandName === "/pets") {
        if (!normalizedArgs) {
          setShowPetPicker(true);
          void refreshPets();
          return true;
        }
        return selectPet(normalizedArgs);
      }

      if (commandName === "/rename") {
        if (!commandSessionId) {
          setInteractionError("Select a session before using /rename.");
          return false;
        }

        if (normalizedArgs) {
          return handleRenameThread(commandSessionId, normalizedArgs);
        }

        setRenameDraft(commandSessionData?.display ?? "");
        setShowRenameModal(true);
        return true;
      }

      if (commandName === "/archive") {
        if (!commandSessionId) {
          setInteractionError("Select a session before using /archive.");
          return false;
        }
        if (sideThreadsById[commandSessionId]) {
          setInteractionError(
            "'/archive' is unavailable in side conversations. Return to the main thread first.",
          );
          return false;
        }
        if (
          pendingTurnRef.current?.sessionId === commandSessionId &&
          pendingTurnRef.current
        ) {
          setInteractionError(
            "'/archive' is disabled while a task is in progress.",
          );
          return false;
        }

        return handleArchiveThread(commandSessionId);
      }

      if (commandName === "/new" || commandName === "/clear") {
        const preferredCwd =
          selectedTerminalData?.cwd?.trim() ||
          commandSessionData?.project?.trim() ||
          selectedTerminalProject?.trim() ||
          selectedProject?.trim() ||
          newSessionCwd.trim();
        return centerView === "terminal"
          ? handleCreateTerminal(preferredCwd || undefined)
          : handleCreateSession(preferredCwd || undefined);
      }

      if (commandName === "/resume") {
        if (normalizedArgs) {
          const resolvedSession = resolveSessionSelection(
            normalizedArgs,
            sessionsWithThreadNames,
          );
          if (resolvedSession) {
            setSelectedSession(resolvedSession.id);
            setCenterView("session");
            setInteractionError(null);
            if (sidePanesCoverPage) {
              setSidebarCollapsed(true);
            }
            return true;
          }

          const normalizedSessionId =
            normalizeSessionSelectionId(normalizedArgs);
          const exists = await ensureSessionExistsForUse(normalizedSessionId);
          if (!exists) {
            setInteractionError(`No saved chat matches "${normalizedArgs}".`);
            return false;
          }

          setSelectedSession(normalizedSessionId);
          setCenterView("session");
          setInteractionError(null);
          if (sidePanesCoverPage) {
            setSidebarCollapsed(true);
          }
          return true;
        }

        setCenterView("session");
        openLeftPane();
        focusSessionSearchInput();
        return true;
      }

      if (commandName === "/pwd") {
        if (normalizedArgs) {
          setInteractionError("Usage: /pwd");
          return false;
        }
        const cwd = commandSessionData?.project?.trim();
        if (!commandSessionId || !cwd) {
          setInteractionError("Select a session before using /pwd.");
          return false;
        }
        showCommandNoticeForDuration(`Current working directory: ${cwd}`);
        return true;
      }

      if (commandName === "/cd") {
        if (!commandSessionId) {
          setInteractionError("Select a session before using /cd.");
          return false;
        }
        if (
          sideThreadsById[commandSessionId] ||
          pendingTurn?.sessionId === commandSessionId ||
          pendingUserMessagesBySessionRef.current[commandSessionId]?.some(
            (entry) => entry.status === "queued",
          )
        ) {
          setInteractionError(
            "Changing directories requires an idle primary session without queued input.",
          );
          return false;
        }
        try {
          const result = await changeCodexWorkingDirectory(
            commandSessionId,
            normalizedArgs || "~",
            commandSessionData?.project ?? null,
          );
          upsertSessionFromThreadSummary(result.thread);
          setSelectedSession(result.thread.threadId);
          setCenterView("session");
          showCommandNoticeForDuration(
            `Working directory changed to: ${result.cwd}`,
          );
          return true;
        } catch (error) {
          setInteractionError(
            error instanceof Error ? error.message : String(error),
          );
          return false;
        }
      }

      if (commandName === "/fork") {
        if (!commandSessionId) {
          setInteractionError("Select a session before using /fork.");
          return false;
        }

        try {
          const result = await forkCodexThread(commandSessionId);
          upsertSessionFromThreadSummary(result.thread);
          setSelectedSession(result.thread.threadId);
          setCenterView("session");
          showCommandNoticeForDuration("Forked current thread.");
          return true;
        } catch (error) {
          setInteractionError(
            error instanceof Error ? error.message : String(error),
          );
          return false;
        }
      }

      if (commandName === "/side") {
        if (!commandSessionId) {
          setInteractionError("Select a session before using /side.");
          return false;
        }
        if (sideThreadsById[commandSessionId]) {
          setInteractionError(
            "'/side' is unavailable in side conversations. Return to the main thread first.",
          );
          return false;
        }

        try {
          const thread = await createSideChat(commandSessionId);

          if (normalizedArgs) {
            const sent = await sendMessageText(
              {
                text: normalizedArgs,
                images: [],
              },
              {
                sessionIdOverride: thread.threadId,
                cwdOverride: thread.cwd || commandSessionData?.project,
              },
            );
            return sent;
          }

          return true;
        } catch (error) {
          setInteractionError(
            error instanceof Error ? error.message : String(error),
          );
          return false;
        }
      }

      if (commandName === "/init") {
        if (!commandSessionId) {
          setInteractionError("Select a session before using /init.");
          return false;
        }

        try {
          const searchResult = await searchSessionFiles(
            commandSessionId,
            "AGENTS.md",
            10,
          );
          const hasAgentsFile = searchResult.files.some(
            (path) => path === "AGENTS.md",
          );
          if (hasAgentsFile) {
            showCommandNoticeForDuration(
              "AGENTS.md already exists here. Skipping /init.",
            );
            return true;
          }

          return sendMessageText(
            {
              text: INIT_AGENTS_PROMPT,
              images: [],
            },
            {
              sessionIdOverride: commandSessionId,
              cwdOverride: commandSessionData?.project ?? null,
            },
          );
        } catch (error) {
          setInteractionError(
            error instanceof Error ? error.message : String(error),
          );
          return false;
        }
      }

      if (commandName === "/compact") {
        if (!commandSessionId) {
          setInteractionError("Select a session before using /compact.");
          return false;
        }

        if (
          pendingTurnRef.current?.sessionId === commandSessionId &&
          pendingTurnRef.current
        ) {
          setInteractionError(
            "'/compact' is disabled while a task is in progress.",
          );
          return false;
        }

        try {
          // Mirror Codex CLI behavior: clear token usage immediately on /compact.
          setContextLeftPercent(null);
          setContextUsedTokens(null);
          setStatusTokenUsage(null);

          await compactCodexThread(commandSessionId);
          trackWebManagedSessionTurn(commandSessionId, null);
          setPendingTurn((current) => {
            if (current?.sessionId === commandSessionId) {
              return current;
            }
            return {
              sessionId: commandSessionId,
              turnId: null,
            };
          });
          showCommandNoticeForDuration("Compaction started.");
          void syncSessionWaitState(commandSessionId);
          return true;
        } catch (error) {
          setInteractionError(
            error instanceof Error ? error.message : String(error),
          );
          return false;
        }
      }

      if (commandName === "/agent") {
        if (!commandSessionId) {
          setInteractionError("Select a session before using /agent.");
          return false;
        }
        return openAgentPickerFromCommand(commandSessionId);
      }

      if (commandName === "/review") {
        if (!commandSessionId) {
          setInteractionError("Select a session before using /review.");
          return false;
        }

        setReviewDialog({
          threadId: commandSessionId,
          instructions: normalizedArgs,
        });
        return true;
      }

      if (commandName === "/stop") {
        if (!commandSessionId) {
          setInteractionError("Select a session before using /stop.");
          return false;
        }

        try {
          await cleanSessionBackgroundTerminalRuns(commandSessionId);
          if (RightPane && rightEntries.some((e) => e.key === "tasks"))
            openPaneForCommand("tasks", handleRefreshTerminalRuns);
          showCommandNoticeForDuration("Stopping all background terminals.");
          return true;
        } catch (error) {
          setInteractionError(
            error instanceof Error ? error.message : String(error),
          );
          return false;
        }
      }

      if (commandName === "/copy") {
        if (!commandSessionId) {
          setInteractionError("Select a session before using /copy.");
          return false;
        }

        try {
          const messages = await getConversation(commandSessionId);
          let latestAssistantText = "";
          for (let index = messages.length - 1; index >= 0; index -= 1) {
            const message = messages[index];
            if (message?.type !== "assistant") {
              continue;
            }
            const text = extractMessageText(message);
            if (text) {
              latestAssistantText = text;
              break;
            }
          }

          if (!latestAssistantText) {
            setInteractionError("No assistant message available to copy.");
            return false;
          }

          await copyTextToClipboard(latestAssistantText);
          showCommandNoticeForDuration("Copied latest assistant message.");
          return true;
        } catch (error) {
          setInteractionError(
            error instanceof Error ? error.message : String(error),
          );
          return false;
        }
      }

      return false;
    },
    [
      ideContext.runCommand,
      selectedSessionData?.project,
      selectedSessionData?.display,
      selectedTerminalData?.cwd,
      selectedTerminalProject,
      selectedProject,
      newSessionCwd,
      centerView,
      activeComposerSessionData,
      activeComposerSessionId,
      runDiffGuideCommand,
      sessionsWithThreadNames,
      ensureSessionExistsForUse,
      openModelSelectorFromCommand,
      pluginCommands,
      pluginRegistry,
      openPaneForCommand,
      RightPane,
      rightEntries,
      hasPlanMode,
      handleTogglePlanMode,
      applyModeSelection,
      openLeftPane,
      openRightPane,
      showCommandNoticeForDuration,
      refreshPets,
      selectPet,
      collaborationModes.length,
      handleCreateTerminal,
      handleCreateSession,
      focusSessionSearchInput,
      handleRefreshTerminalRuns,
      handleRefreshSkills,
      handleRefreshHooks,
      handleRenameThread,
      openMemoriesModalFromCommand,
      openAgentPickerFromCommand,
      upsertSessionFromThreadSummary,
      createSideChat,
      syncSessionWaitState,
      sendMessageText,
      trackWebManagedSessionTurn,
      sideThreadsById,
      pendingTurn?.sessionId,
      sidePanesCoverPage,
      threadSummaryById,
    ],
  );

  // What plugins see through `ctx.context`. The session is named as the
  // `bridge` service names it, whatever kind of home shows it.
  const pluginThreadId = selectedAgentOrigin
    ? (agentPaneSessionForOrigin?.key ?? null)
    : selectedProvider
      ? chatThreadId
      : activeComposerSessionId;
  const pluginCwd = selectedAgentOrigin
    ? (agentPaneSessionForOrigin?.cwd ?? null)
    : selectedProvider
      ? null
      : (activeComposerSessionData?.project ?? null);
  useEffect(() => {
    pluginRegistry?.setContext({
      homeKind,
      origin: selectedCodexHomeId,
      threadId: pluginThreadId,
      cwd: pluginCwd,
      model: nonCodexOrigin
        ? null
        : selectedModeOption?.model || selectedModelId || null,
      theme: resolvedTheme,
      mobile: isMobilePhone,
      visible: isPageVisible,
      connection: pluginConnection,
    });
  }, [
    pluginRegistry,
    homeKind,
    selectedCodexHomeId,
    pluginThreadId,
    pluginCwd,
    nonCodexOrigin,
    selectedModeOption?.model,
    selectedModelId,
    resolvedTheme,
    isMobilePhone,
    isPageVisible,
    pluginConnection,
  ]);

  // `ctx.navigate`: the latest app state behind a stable navigator.
  const pluginNavigationRef = useRef<DeckNavigator | null>(null);
  pluginNavigationRef.current = {
    session: (threadId, options) => {
      closePluginDialog();
      // Opening a session leaves a plugin's center view for the conversation.
      if (pluginMainEntry) setLeftPluginKey(null);
      // A global plugin's session can live in another Codex home.
      const homeId = options?.homeId;
      if (homeId && homeId !== selectedCodexHomeId) {
        const home = codexHomes.find((item) => item.id === homeId);
        if (!home?.available) {
          setInteractionError(
            `The Codex home of this session (${home?.label ?? homeId}) is unavailable.`,
          );
          return;
        }
        handleSelectCodexHome(home.id);
      }
      handleSelectSession(threadId);
    },
    pane: (side, key) => {
      if (side === "right") {
        if (!RightPane) {
          setInteractionError(
            "Enable the Right pane plugin to open this view.",
          );
          return false;
        }
        const entry = rightEntries.find((item) => item.key === key);
        if (!entry) return false;
        closePluginDialog();
        openPaneForCommand(entry.key, () => {
          if (pluginRegistry)
            void entry.open(pluginRegistry.context.getSnapshot());
        });
        return true;
      }
      const entry = leftEntries.find((item) => item.key === key);
      if (!entry || !LeftPane) return false;
      closePluginDialog();
      selectLeftEntry(entry);
      openLeftPane();
      return true;
    },
    view: (key, args) => setPluginDialog({ key, args }),
    settings: (id) => {
      closePluginDialog();
      setConfigPluginPage(id);
      setConfigModalAction("settings");
    },
  };
  useEffect(() => {
    if (!pluginRegistry) return;
    const navigation = pluginNavigationRef;
    pluginRegistry.setNavigator({
      session: (threadId, options) =>
        navigation.current?.session(threadId, options),
      pane: (side, key) => navigation.current?.pane(side, key) ?? false,
      view: (key, args) => navigation.current?.view(key, args),
      settings: (id) => navigation.current?.settings(id),
    });
    return () => pluginRegistry.setNavigator(null);
  }, [pluginRegistry]);

  // `?settings=<plugin id>` (the Computer Use helper's settings button) opens
  // that plugin's settings once its page is registered; the request leaves
  // the address so a reload does not open it again.
  const [settingsLinkId, setSettingsLinkId] = useState<string | null>(
    () => settingsLinkFrom(window.location.href).pluginId,
  );
  useEffect(() => {
    const { pluginId, cleaned } = settingsLinkFrom(window.location.href);
    if (pluginId !== null || cleaned !== window.location.href)
      window.history.replaceState(window.history.state, "", cleaned);
  }, []);
  const linkableSettingsPages = useSettingsPages(pluginRegistry);
  useEffect(() => {
    if (!settingsLinkId) return;
    if (!linkableSettingsPages.some((page) => page.id === settingsLinkId))
      return;
    setSettingsLinkId(null);
    pluginNavigationRef.current?.settings(settingsLinkId);
  }, [linkableSettingsPages, settingsLinkId]);

  // Built-in panes refresh the shell's data when they open (onOpen).
  useEffect(
    () =>
      setBuiltinShellActions({
        refreshHooks: handleRefreshHooks,
        refreshSkills: handleRefreshSkills,
        refreshTerminalRuns: handleRefreshTerminalRuns,
      }),
    [handleRefreshHooks, handleRefreshSkills, handleRefreshTerminalRuns],
  );

  // Presets submit through the normal composer path; slash-command presets
  // dispatch that command, as upstream `QueuedInputAction::ParseSlash` does.
  const handleRunPreset = useCallback(
    async (threadId: string, input: string): Promise<boolean> => {
      const invocation = parseSlashCommandInvocation(
        input,
        sessionSlashCommands,
      );
      if (invocation)
        return handleRunSlashCommand(invocation.command.name, invocation.args);
      return sendMessageText(
        { text: input, images: [] },
        { sessionIdOverride: threadId },
      );
    },
    [handleRunSlashCommand, sendMessageText, sessionSlashCommands],
  );

  const handleConfirmRename = useCallback(async () => {
    if (!activeComposerSessionId) {
      return;
    }

    const renamed = await handleRenameThread(
      activeComposerSessionId,
      renameDraft,
    );
    if (!renamed) {
      return;
    }

    setShowRenameModal(false);
  }, [activeComposerSessionId, handleRenameThread, renameDraft]);

  const handleInspectAgentThread = useCallback((thread: CodexThreadSummary) => {
    setSelectedAgentThreadId(thread.threadId);
    setAgentThreadsError(null);
  }, []);

  const handleOpenAgentTranscript = useCallback(
    (thread: CodexThreadSummary) => {
      upsertSessionFromThreadSummary(thread);
      setSelectedSession(thread.threadId);
      setCenterView("session");
      setShowAgentPicker(false);
      setAgentPickerRootThreadId(null);
      setSelectedAgentThreadId(null);
      setAgentThreadsError(null);
    },
    [upsertSessionFromThreadSummary],
  );

  const handlePlanProposalAction = useCallback(
    async (sessionId: string, action: PlanProposalAction, markdown: string) => {
      if (sessionId !== activeComposerSessionId) {
        return false;
      }

      if (action === "implement-fresh") {
        const selectionRequestId = sessionSelectionRequestIdRef.current;
        const stillSelected = () =>
          selectionRequestId === sessionSelectionRequestIdRef.current &&
          activeWaitSessionRef.current === sessionId;
        setInteractionError(null);
        try {
          const { thread, turnId } = await implementCodexPlanInFreshThread(
            sessionId,
            markdown,
          );
          if (selectionRequestId !== sessionSelectionRequestIdRef.current)
            return true;
          upsertSessionFromThreadSummary(thread);
          trackWebManagedSessionTurn(thread.threadId, turnId);
          if (stillSelected()) {
            setSessionMode(thread.threadId, DEFAULT_MODE_KEY);
            setSelectedSession(thread.threadId);
            setCenterView("session");
            if (sidePanesCoverPage) setSidebarCollapsed(true);
            setPendingTurn({ sessionId: thread.threadId, turnId });
            void syncSessionWaitState(thread.threadId, turnId);
          }
          return true;
        } catch (error) {
          if (stillSelected()) {
            setInteractionError(
              error instanceof Error ? error.message : String(error),
            );
          }
          return false;
        }
      }

      if (action === "stay") {
        const nextMode = hasPlanMode ? "plan" : DEFAULT_MODE_KEY;
        setSessionMode(sessionId, nextMode);
        if (nextMode === "plan") {
          showCommandNoticeForDuration(
            "Staying in Plan mode. Continue by typing your next planning prompt.",
          );
        } else {
          showCommandNoticeForDuration(
            "Plan mode unavailable. Continue in Default mode.",
          );
        }
        return true;
      }

      return sendMessageText(
        {
          text: PLAN_IMPLEMENTATION_MESSAGE,
          images: [],
        },
        {
          sessionIdOverride: sessionId,
          modeOverride: DEFAULT_MODE_KEY,
        },
      );
    },
    [
      activeComposerSessionId,
      hasPlanMode,
      sidePanesCoverPage,
      syncSessionWaitState,
      trackWebManagedSessionTurn,
      upsertSessionFromThreadSummary,
      sendMessageText,
      setSessionMode,
      showCommandNoticeForDuration,
    ],
  );

  const handleFilePathLinkClick = useCallback(
    (href: string): boolean => {
      const projectCandidates: string[] = [];
      const seenProjects = new Set<string>();
      const registerProjectCandidate = (value: string | null | undefined) => {
        const normalized = value?.trim() ?? "";
        if (!normalized || seenProjects.has(normalized)) {
          return;
        }
        seenProjects.add(normalized);
        projectCandidates.push(normalized);
      };

      registerProjectCandidate(agentPaneSessionForOrigin?.cwd);
      registerProjectCandidate(selectedSessionData?.project);
      registerProjectCandidate(selectedProject);
      for (const session of sessions) {
        registerProjectCandidate(session.project);
      }

      let target = null;
      for (const projectPath of projectCandidates) {
        const resolved = resolveProjectFileLinkTargetFromHref(
          href,
          projectPath,
        );
        if (resolved) {
          target = resolved;
          break;
        }
      }

      if (!target) {
        return false;
      }

      if (!filesEnabled) return false;
      pendingFilePathLinkTargetRef.current = target.path;
      setFileLinkOpenVersion((current) => current + 1);
      openRightPane();
      setSelectedPaneMode("files");
      setSelectedDiffFilePath(target.path);
      setSelectedFileTargetLine(target.line);
      setSelectedFileContentPage(1);
      setSessionDiffError(null);
      setSessionFileContentError(null);
      return true;
    },
    [
      agentPaneSessionForOrigin?.cwd,
      filesEnabled,
      openRightPane,
      selectedSessionData?.project,
      selectedProject,
      sessions,
    ],
  );

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    const listener = (event: Event) => {
      const customEvent = event as CustomEvent<{ href?: unknown }>;
      const hrefValue = customEvent.detail?.href;
      if (typeof hrefValue !== "string" || hrefValue.trim().length === 0) {
        return;
      }
      handleFilePathLinkClick(hrefValue);
    };

    window.addEventListener("codex-deck:file-path-link-click", listener);
    return () => {
      window.removeEventListener("codex-deck:file-path-link-click", listener);
    };
  }, [handleFilePathLinkClick]);

  const handleToolbarTogglePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      if (event.pointerType === "mouse") {
        // Keep focus on the composer textarea so Enter submits the message.
        event.preventDefault();
      }
    },
    [],
  );

  const stopConversationForSession = useCallback(
    async (sessionId: string | null) => {
      if (!sessionId || pendingTurn?.sessionId !== sessionId || stoppingTurn) {
        return;
      }

      const targetSessionId = sessionId;
      waitSuppressSessionsRef.current.add(targetSessionId);
      setTimeout(() => {
        waitSuppressSessionsRef.current.delete(targetSessionId);
      }, 3000);
      // Keep locally queued messages (the user can still force-send or cancel
      // them), but stop auto-drain so the stop doesn't instantly start a new
      // turn. Messages already sent to the server are dropped from the
      // pending list as before.
      queueAutosendSuppressSessionsRef.current.add(targetSessionId);
      setPendingUserMessagesBySession((current) => {
        const existing = current[targetSessionId] ?? [];
        const sentMessages = existing.filter(
          (entry) => entry.status !== "queued",
        );
        if (sentMessages.length > 0) {
          ignoredPendingConfirmationCountBySessionRef.current[targetSessionId] =
            (ignoredPendingConfirmationCountBySessionRef.current[
              targetSessionId
            ] ?? 0) + sentMessages.length;
        }
        if (!(targetSessionId in current)) {
          return current;
        }
        const queuedMessages = existing.filter(
          (entry) => entry.status === "queued",
        );
        const next = { ...current };
        if (queuedMessages.length > 0) {
          next[targetSessionId] = queuedMessages;
        } else {
          delete next[targetSessionId];
        }
        return next;
      });
      // Always unlock UI immediately on manual stop, even if interrupt request is slow.
      setPendingTurn(null);
      setConnectionFailureNotice((current) =>
        current?.sessionId === targetSessionId ? null : current,
      );
      setStoppingTurn(true);
      setInteractionError(null);

      void (async () => {
        try {
          await interruptCodexThread(targetSessionId);
        } catch (error) {
          setInteractionError(
            error instanceof Error ? error.message : String(error),
          );
        } finally {
          setStoppingTurn(false);
        }
      })();
    },
    [pendingTurn, stoppingTurn],
  );

  const handleStopConversation = useCallback(async () => {
    if (!selectedSession) {
      return;
    }
    await stopConversationForSession(selectedSession);
  }, [selectedSession, stopConversationForSession]);

  useEffect(() => {
    if (!selectedSession || !isPageVisible || centerView !== "session") {
      return;
    }

    const requestedTurnId =
      pendingTurnRef.current?.sessionId === selectedSession
        ? pendingTurnRef.current.turnId
        : null;

    void syncSessionWaitState(selectedSession, requestedTurnId);
  }, [centerView, selectedSession, isPageVisible, syncSessionWaitState]);

  const isGeneratingForSelectedSession =
    !!selectedSession && pendingTurn?.sessionId === selectedSession;
  const turnActionInFlightRef = useRef(false);
  const [rewindTarget, setRewindTarget] = useState<{
    sessionId: string;
    turnId: string;
    promptPreview: string;
  } | null>(null);
  const handleTurnAction = useCallback(
    (
      sessionId: string,
      message: ConversationMessage,
      action: ConversationTurnAction,
    ) => {
      const turnId = message.turnId?.trim();
      if (!turnId || turnActionInFlightRef.current) return;
      if (action === "rewind") {
        if (sideThreadsById[sessionId]) {
          setInteractionError(
            "Editing previous prompts is unavailable in side conversations.",
          );
          return;
        }
        setRewindTarget({
          sessionId,
          turnId,
          promptPreview: getTurnPromptText(message),
        });
        return;
      }
      turnActionInFlightRef.current = true;
      void (async () => {
        try {
          const result = await forkCodexThreadAtTurn(
            sessionId,
            action === "fork-through"
              ? { lastTurnId: turnId }
              : { beforeTurnId: turnId },
          );
          upsertSessionFromThreadSummary(result.thread);
          setSelectedSession(result.thread.threadId);
          setCenterView("session");
          setInteractionError(null);
          showCommandNoticeForDuration(
            action === "fork-through"
              ? "Forked from the selected turn."
              : "Forked before the selected turn.",
          );
        } catch (error) {
          setInteractionError(
            error instanceof Error ? error.message : String(error),
          );
        } finally {
          turnActionInFlightRef.current = false;
        }
      })();
    },
    [
      showCommandNoticeForDuration,
      sideThreadsById,
      upsertSessionFromThreadSummary,
    ],
  );
  const selectedSessionConnectionFailureNotice =
    selectedSession && connectionFailureNotice?.sessionId === selectedSession
      ? connectionFailureNotice
      : null;
  const selectedSessionTurnError = useMemo(
    () =>
      selectedSessionConnectionFailureNotice
        ? {
            message: selectedSessionConnectionFailureNotice.message,
            detail: selectedSessionConnectionFailureNotice.detail,
            retrying: selectedSessionConnectionFailureNotice.willRetry,
            turnId: selectedSessionConnectionFailureNotice.turnId,
            receivedAt: selectedSessionConnectionFailureNotice.receivedAt,
            onDismiss: selectedSessionConnectionFailureNotice.willRetry
              ? undefined
              : () =>
                  clearConnectionFailureNoticeForSession(
                    selectedSessionConnectionFailureNotice.sessionId,
                  ),
          }
        : null,
    [
      selectedSessionConnectionFailureNotice,
      clearConnectionFailureNoticeForSession,
    ],
  );
  const isSendingLocked = sendingMessage;
  const isGeneratingForWorkflowComposer =
    !!workflowComposerSessionId &&
    pendingTurn?.sessionId === workflowComposerSessionId;
  const isWorkflowComposerLocked = sendingMessage || workflowActionBusy;
  const isGeneratingForTerminalComposer =
    !!terminalComposerSessionId &&
    pendingTurn?.sessionId === terminalComposerSessionId;
  const isGeneratingForActiveWaitSession =
    !!activeWaitSessionId && pendingTurn?.sessionId === activeWaitSessionId;
  const isTerminalComposerLocked = sendingMessage || terminalBindingBusy;

  const handleWorkflowComposerSendMessage = useCallback(
    async (payload: MessageComposerSubmitPayload): Promise<boolean> => {
      if (!workflowComposerSessionId) {
        return false;
      }

      const sent = await sendMessageText(payload, {
        sessionIdOverride: workflowComposerSessionId,
        cwdOverride: workflowComposerProjectRoot,
      });
      if (!sent) {
        return false;
      }

      const normalizedText = payload.text.trim();
      if (!normalizedText) {
        return true;
      }

      setMessageHistoryBySession((current) => {
        const sessionHistory = current[workflowComposerSessionId] ?? [];
        return {
          ...current,
          [workflowComposerSessionId]: [...sessionHistory, normalizedText],
        };
      });
      return true;
    },
    [sendMessageText, workflowComposerProjectRoot, workflowComposerSessionId],
  );

  const handleTerminalComposerSendMessage = useCallback(
    async (payload: MessageComposerSubmitPayload): Promise<boolean> => {
      if (!terminalComposerSessionId || !selectedTerminalData) {
        return false;
      }

      const normalizedText = payload.text.trim();
      const normalizedImages = payload.images.filter(
        (imageUrl) =>
          typeof imageUrl === "string" && imageUrl.trim().length > 0,
      );
      if (!normalizedText && normalizedImages.length === 0) {
        return false;
      }

      const requestedMode = getSessionMode(terminalComposerSessionId);
      const modeToUse = normalizeModeKey(requestedMode);
      const modeOption =
        collaborationModes.find((mode) => mode.mode === modeToUse) ?? null;
      const effectiveModelIdForRequest = getEffectiveModelId({
        selectedModelId,
        selectedModeOption: modeOption,
        configDefaults,
        models,
      });
      const effectiveReasoningEffortForRequest = getEffectiveReasoningEffort({
        selectedEffort,
        selectedModeKey: modeToUse,
        selectedModeOption: modeOption,
        configDefaults,
        models,
        effectiveModelId: effectiveModelIdForRequest,
      });
      const collaborationMode = getCollaborationModeRequestValue({
        selectedModeKey: modeToUse,
        selectedModeOption: modeOption,
        effectiveModelId: effectiveModelIdForRequest,
        effectiveReasoningEffort: effectiveReasoningEffortForRequest,
      });
      if (modeToUse !== DEFAULT_MODE_KEY && !collaborationMode) {
        setInteractionError(
          "Selected collaboration mode is not ready yet. Wait for model info to load and try again.",
        );
        return false;
      }

      const pendingId = enqueuePendingUserMessage(
        terminalComposerSessionId,
        payload,
      );
      setSendingMessage(true);
      setInteractionError(null);
      clearConnectionFailureNoticeForSession(terminalComposerSessionId);
      waitSuppressSessionsRef.current.delete(terminalComposerSessionId);

      try {
        const response = await runTerminalChatAction({
          action: "send",
          payload,
          ...(effectiveModelIdForRequest
            ? { model: effectiveModelIdForRequest }
            : {}),
          ...(effectiveReasoningEffortForRequest
            ? { effort: effectiveReasoningEffortForRequest }
            : {}),
          collaborationMode,
        });
        if (!response) {
          removePendingUserMessageById(terminalComposerSessionId, pendingId);
          return false;
        }

        setSessionMode(terminalComposerSessionId, modeToUse);
        markPendingUserMessageAwaitingConfirmation(
          terminalComposerSessionId,
          pendingId,
          response.turnId,
        );
        trackWebManagedSessionTurn(terminalComposerSessionId, response.turnId);
        if (response.turnId) {
          setPendingTurn({
            sessionId: terminalComposerSessionId,
            turnId: response.turnId,
          });
        }

        if (normalizedText) {
          setMessageHistoryBySession((current) => {
            const sessionHistory = current[terminalComposerSessionId] ?? [];
            return {
              ...current,
              [terminalComposerSessionId]: [...sessionHistory, normalizedText],
            };
          });
        }
        return true;
      } catch (error) {
        removePendingUserMessageById(terminalComposerSessionId, pendingId);
        const message = error instanceof Error ? error.message : String(error);
        if (isSessionUnavailableMessage(message)) {
          notifySessionUnavailable();
          return false;
        }
        setInteractionError(message);
        return false;
      } finally {
        setSendingMessage(false);
      }
    },
    [
      collaborationModes,
      configDefaults,
      clearConnectionFailureNoticeForSession,
      enqueuePendingUserMessage,
      getSessionMode,
      markPendingUserMessageAwaitingConfirmation,
      models,
      normalizeModeKey,
      notifySessionUnavailable,
      removePendingUserMessageById,
      runTerminalChatAction,
      selectedTerminalData,
      selectedEffort,
      selectedModelId,
      setSessionMode,
      terminalComposerSessionId,
      trackWebManagedSessionTurn,
    ],
  );

  const handleTerminalComposerContinue = useCallback(
    async (payload: MessageComposerSubmitPayload): Promise<boolean> =>
      handleTerminalComposerSendMessage({
        ...payload,
        text: resolveTerminalComposerContinueText(payload.text),
      }),
    [handleTerminalComposerSendMessage],
  );

  const handleWorkflowComposerInit = useCallback(
    async (payload: MessageComposerSubmitPayload): Promise<boolean> => {
      const sessionId = await initializeWorkflowChatSession({
        openInSessionView: false,
        initialMessagePayload: payload,
      });
      return Boolean(sessionId);
    },
    [initializeWorkflowChatSession],
  );

  const handleTerminalComposerInit = useCallback(
    async (payload: MessageComposerSubmitPayload): Promise<boolean> => {
      const sessionId = await initializeTerminalChatSession({
        action: "init",
        openInSessionView: false,
        initialMessagePayload: payload,
      });
      return Boolean(sessionId);
    },
    [initializeTerminalChatSession],
  );

  const handleStopWorkflowComposerConversation = useCallback(async () => {
    await stopConversationForSession(workflowComposerSessionId);
  }, [stopConversationForSession, workflowComposerSessionId]);

  const handleStopTerminalComposerConversation = useCallback(async () => {
    await stopConversationForSession(terminalComposerSessionId);
  }, [stopConversationForSession, terminalComposerSessionId]);

  const handleApproveAiTerminalStep = useCallback(
    async (input: {
      sessionId: string;
      terminalId: string;
      messageKey: string;
      clientId?: string;
      bracketedPasteMode?: boolean | null;
      step: AiTerminalStepDirective;
    }): Promise<boolean> => {
      setInteractionError(null);

      try {
        const { actionPersistError } =
          await runApprovedAiTerminalStepInTerminal(input, {
            claimTerminalWrite: claimTerminalWriteRequest,
            persistTerminalMessageAction: persistTerminalMessageActionRequest,
            releaseTerminalWrite: releaseTerminalWriteRequest,
            sendTerminalInput: sendTerminalInputRequest,
          });

        if (actionPersistError) {
          setInteractionError(
            `Command was approved, but the approval was not saved: ${actionPersistError}`,
          );
        }
        return true;
      } catch (error) {
        setInteractionError(
          error instanceof Error ? error.message : String(error),
        );
        return false;
      }
    },
    [
      claimTerminalWriteRequest,
      persistTerminalMessageActionRequest,
      releaseTerminalWriteRequest,
      sendTerminalInputRequest,
    ],
  );

  const handleRejectAiTerminalStep = useCallback(
    async (input: {
      sessionId: string;
      terminalId: string;
      messageKey: string;
      step: AiTerminalStepDirective;
      reason: string;
    }): Promise<boolean> => {
      setInteractionError(null);

      let actionPersistError: string | null = null;
      try {
        await persistTerminalMessageActionRequest(input.terminalId, {
          sessionId: input.sessionId,
          messageKey: input.messageKey,
          stepId: input.step.stepId,
          decision: "rejected",
          reason: input.reason,
        });
      } catch (persistError) {
        actionPersistError =
          persistError instanceof Error
            ? persistError.message
            : String(persistError);
      }

      const sent = await sendMessageText(
        {
          text: buildAiTerminalRejectionFeedback({
            stepId: input.step.stepId,
            reason: input.reason,
          }),
          images: [],
        },
        {
          sessionIdOverride: input.sessionId,
          cwdOverride:
            input.step.cwd?.trim() || selectedSessionData?.project || null,
        },
      );
      if (!sent) {
        setInteractionError(
          "Failed to send the terminal step rejection back to the session.",
        );
        return false;
      } else if (actionPersistError) {
        setInteractionError(
          `Step was rejected, but the rejection was not saved: ${actionPersistError}`,
        );
      }
      return true;
    },
    [
      persistTerminalMessageActionRequest,
      selectedSessionData?.project,
      sendMessageText,
    ],
  );

  useEffect(() => {
    if (!activeWaitSessionId || !isGeneratingForActiveWaitSession) {
      setWaitSilenceStartedAt(null);
      setShowFixDangling(false);
      setShowFixDanglingConfirm(false);
      setFixDanglingTargetSessionId(null);
      setFixingDangling(false);
      return;
    }

    setWaitSilenceStartedAt(Date.now());
    setShowFixDangling(false);
  }, [activeWaitSessionId, isGeneratingForActiveWaitSession]);

  useEffect(() => {
    if (!isGeneratingForActiveWaitSession || waitSilenceStartedAt === null) {
      return;
    }

    const elapsed = Date.now() - waitSilenceStartedAt;
    if (elapsed >= FIX_DANGLING_WAIT_THRESHOLD_MS) {
      setShowFixDangling(true);
      return;
    }

    const timeout = setTimeout(() => {
      setShowFixDangling(true);
    }, FIX_DANGLING_WAIT_THRESHOLD_MS - elapsed);

    return () => {
      clearTimeout(timeout);
    };
  }, [isGeneratingForActiveWaitSession, waitSilenceStartedAt]);

  const handleConversationActivity = useCallback(
    (
      sessionId: string,
      details?: {
        hasVisibleMessageIncrease: boolean;
        phase: "bootstrap" | "incremental";
        done: boolean;
        turnLifecycleEvents?: Array<{
          type: "task_started" | "task_complete" | "turn_aborted";
          turnId: string | null;
        }>;
      },
    ) => {
      if (!activeWaitSessionId || sessionId !== activeWaitSessionId) {
        return;
      }

      const turnLifecycleEvents = details?.turnLifecycleEvents ?? [];

      // Process turn lifecycle events — this is the primary signal
      if (turnLifecycleEvents.length > 0) {
        for (const event of turnLifecycleEvents) {
          if (event.type === "task_started") {
            setPendingTurn(() => {
              return { sessionId, turnId: event.turnId };
            });
          } else if (
            event.type === "task_complete" ||
            event.type === "turn_aborted"
          ) {
            setPendingTurn((current) =>
              current?.sessionId === sessionId ? null : current,
            );
          }
        }
      }

      if (
        details?.phase === "incremental" &&
        details.done &&
        (details.hasVisibleMessageIncrease || turnLifecycleEvents.length > 0)
      ) {
        const requestedTurnId =
          pendingTurnRef.current?.sessionId === sessionId
            ? pendingTurnRef.current.turnId
            : (turnLifecycleEvents[turnLifecycleEvents.length - 1]?.turnId ??
              null);
        scheduleSettledWaitStateSync(sessionId, requestedTurnId);
      }

      // Reset wait silence timer on visible message activity
      if (
        activeWaitSessionId === sessionId &&
        pendingTurnRef.current?.sessionId === sessionId &&
        details?.hasVisibleMessageIncrease
      ) {
        setWaitSilenceStartedAt(Date.now());
        setShowFixDangling(false);
      }
    },
    [activeWaitSessionId, scheduleSettledWaitStateSync],
  );

  const handleTerminalEmbeddedMessagesBatch = useCallback(
    (
      sessionId: string,
      newMessages: ConversationMessage[],
      batch?: ConversationStreamBatch,
    ) => {
      terminalEmbeddedRawMessagesRef.current = mergeDisplayConversationMessages(
        terminalEmbeddedRawMessagesRef.current,
        newMessages,
        batch?.insertion ?? "append",
      );
      setTerminalEmbeddedMessages((current) =>
        deriveTerminalEmbeddedMessagesState({
          current,
          sessionId,
          mergedMessages: terminalEmbeddedRawMessagesRef.current,
        }),
      );
      setTerminalEmbeddedMessagesLoading(false);
      handleConversationActivity(sessionId, {
        ...getConversationActivityDetails(
          newMessages,
          batch?.phase ?? "incremental",
          batch?.insertion ?? "append",
        ),
        phase: batch?.phase ?? "incremental",
        done: batch?.done ?? true,
      });
    },
    [handleConversationActivity],
  );

  const handleTerminalEmbeddedMessagesHeartbeat = useCallback(() => {
    setTerminalEmbeddedMessagesLoading(false);
  }, []);

  useEffect(() => {
    const normalizedSessionId = workflowComposerSessionId?.trim() ?? "";
    if (centerView !== "workflow" || !normalizedSessionId) {
      setWorkflowLatestSessionPreview({
        sessionId: null,
        message: null,
      });
      setWorkflowLatestSessionPreviewLoading(false);
      return;
    }

    if (!isPageVisible) {
      setWorkflowLatestSessionPreviewLoading(false);
      return;
    }

    let mergedMessages: ConversationMessage[] = [];
    setWorkflowLatestSessionPreviewLoading(true);
    setWorkflowLatestSessionPreview((current) =>
      current.sessionId === normalizedSessionId
        ? current
        : {
            sessionId: normalizedSessionId,
            message: null,
          },
    );

    const requestedTurnId =
      pendingTurnRef.current?.sessionId === normalizedSessionId
        ? pendingTurnRef.current.turnId
        : null;
    void syncSessionWaitState(normalizedSessionId, requestedTurnId);

    return subscribeConversationStream(
      normalizedSessionId,
      {
        onMessages: (newMessages, batch) => {
          mergedMessages = mergeDisplayConversationMessages(
            mergedMessages,
            newMessages,
            batch?.insertion ?? "append",
          );
          setWorkflowLatestSessionPreview({
            sessionId: normalizedSessionId,
            message: getLatestWorkflowCreatePreviewMessage(mergedMessages),
          });
          setWorkflowLatestSessionPreviewLoading(false);
          handleConversationActivity(normalizedSessionId, {
            ...getConversationActivityDetails(
              newMessages,
              batch?.phase ?? "incremental",
              batch?.insertion ?? "append",
            ),
            phase: batch?.phase ?? "incremental",
            done: batch?.done ?? true,
          });
        },
        onHeartbeat: () => {
          setWorkflowLatestSessionPreviewLoading(false);
        },
        onError: () => {
          setWorkflowLatestSessionPreviewLoading(false);
        },
      },
      {
        initialOffset: 0,
      },
    );
  }, [
    centerView,
    handleConversationActivity,
    isPageVisible,
    syncSessionWaitState,
    workflowComposerSessionId,
  ]);

  useEffect(() => {
    const normalizedSessionId = terminalComposerSessionId?.trim() ?? "";
    if (centerView !== "terminal" || !normalizedSessionId) {
      terminalEmbeddedRawMessagesRef.current = [];
      setTerminalEmbeddedMessages(EMPTY_TERMINAL_EMBEDDED_MESSAGES_STATE);
      setTerminalEmbeddedMessagesLoading(false);
      return;
    }

    if (!isPageVisible) {
      setTerminalEmbeddedMessagesLoading(false);
      return;
    }

    terminalEmbeddedRawMessagesRef.current = [];
    setTerminalEmbeddedMessagesLoading(true);
    setTerminalEmbeddedMessages((current) =>
      current.sessionId === normalizedSessionId
        ? current
        : {
            ...EMPTY_TERMINAL_EMBEDDED_MESSAGES_STATE,
            sessionId: normalizedSessionId,
          },
    );

    const requestedTurnId =
      pendingTurnRef.current?.sessionId === normalizedSessionId
        ? pendingTurnRef.current.turnId
        : null;
    const timer = setTimeout(() => {
      void syncSessionWaitState(normalizedSessionId, requestedTurnId);
    }, 400);

    const unsubscribe = subscribeConversationStream(
      normalizedSessionId,
      {
        onMessages: (newMessages, batch) => {
          handleTerminalEmbeddedMessagesBatch(
            normalizedSessionId,
            newMessages,
            batch,
          );
        },
        onHeartbeat: handleTerminalEmbeddedMessagesHeartbeat,
        onError: handleTerminalEmbeddedMessagesHeartbeat,
      },
      {
        initialOffset: 0,
      },
    );

    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [
    centerView,
    handleTerminalEmbeddedMessagesBatch,
    handleTerminalEmbeddedMessagesHeartbeat,
    isPageVisible,
    syncSessionWaitState,
    terminalComposerSessionId,
  ]);

  const handleMessageHistoryChange = useCallback(
    (
      sessionId: string,
      history: string[],
      confirmedUserMessageCount: number,
    ) => {
      setMessageHistoryBySession((current) => {
        const existing = current[sessionId] ?? [];
        if (
          existing.length === history.length &&
          existing.every((value, index) => value === history[index])
        ) {
          return current;
        }

        return {
          ...current,
          [sessionId]: history,
        };
      });

      const previousCount =
        confirmedComposerUserMessageCountBySessionRef.current[sessionId] ?? 0;
      const normalizedCount =
        Number.isFinite(confirmedUserMessageCount) &&
        confirmedUserMessageCount >= 0
          ? Math.floor(confirmedUserMessageCount)
          : previousCount;
      confirmedComposerUserMessageCountBySessionRef.current[sessionId] =
        normalizedCount;

      const confirmedDelta = normalizedCount - previousCount;
      let pendingDeltaToConsume = confirmedDelta;
      const ignoredPendingConfirmations =
        ignoredPendingConfirmationCountBySessionRef.current[sessionId] ?? 0;
      if (ignoredPendingConfirmations > 0 && pendingDeltaToConsume > 0) {
        const ignoredNow = Math.min(
          ignoredPendingConfirmations,
          pendingDeltaToConsume,
        );
        const remainingIgnored = ignoredPendingConfirmations - ignoredNow;
        if (remainingIgnored > 0) {
          ignoredPendingConfirmationCountBySessionRef.current[sessionId] =
            remainingIgnored;
        } else {
          delete ignoredPendingConfirmationCountBySessionRef.current[sessionId];
        }
        pendingDeltaToConsume -= ignoredNow;
      }

      if (pendingDeltaToConsume > 0) {
        setPendingUserMessagesBySession((current) =>
          consumeConfirmedPendingUserMessages(
            current,
            sessionId,
            pendingDeltaToConsume,
          ),
        );
      }
    },
    [],
  );

  const handleStreamConnect = useCallback(
    (sessionId: string) => {
      if (!selectedSession || sessionId !== selectedSession) {
        return;
      }
      const requestedTurnId =
        pendingTurnRef.current?.sessionId === sessionId
          ? pendingTurnRef.current.turnId
          : null;
      void syncSessionWaitState(sessionId, requestedTurnId);
    },
    [selectedSession, syncSessionWaitState],
  );

  const handleFixDangling = useCallback(() => {
    if (!activeWaitSessionId || fixingDangling) {
      return;
    }

    setFixDanglingTargetSessionId(activeWaitSessionId);
    setShowFixDanglingConfirm(true);
  }, [activeWaitSessionId, fixingDangling]);

  const handleRequestDeleteSession = useCallback((sessionId: string) => {
    setDeleteSessionTargetId(sessionId);
    setInteractionError(null);
  }, []);

  const handleRequestDeleteTerminal = useCallback((terminalId: string) => {
    setDeleteTerminalTargetId(terminalId);
    setInteractionError(null);
  }, []);

  const handleRequestDeleteWorkflow = useCallback((workflowKey: string) => {
    setDeleteWorkflowTargetId(workflowKey);
    setInteractionError(null);
  }, []);

  const handleRequestDeleteLeftPaneItem = useMemo(() => {
    if (centerView === "terminal") {
      return handleRequestDeleteTerminal;
    }
    if (centerView === "workflow") {
      return handleRequestDeleteWorkflow;
    }
    return handleRequestDeleteSession;
  }, [
    centerView,
    handleRequestDeleteSession,
    handleRequestDeleteTerminal,
    handleRequestDeleteWorkflow,
  ]);

  const handleConfirmDeleteSession = useCallback(
    async (deleteDiffGuide = true) => {
      if (!deleteSessionTargetId || deletingSession) {
        return;
      }

      const sessionId = deleteSessionTargetId;
      const hasDiffGuide = !!diffGuidesBySession[sessionId];
      const generation = codexHomeGenerationRef.current;
      setSessionDeleteMode(
        hasDiffGuide && deleteDiffGuide ? "session-and-diff-guide" : "session",
      );
      setInteractionError(null);

      try {
        const response = await deleteSessionRequest(
          sessionId,
          pageClientIdRef.current,
          { deleteDiffGuide },
        );
        if (codexHomeGenerationRef.current !== generation) return;
        removeSessionFromLocalState(response.sessionId);
        if (deleteDiffGuide) {
          setDiffGuidesBySession((current) => {
            const next = { ...current };
            delete next[response.sessionId];
            return next;
          });
        }
        setDeleteSessionTargetId(null);
        showCommandNoticeForDuration(
          hasDiffGuide
            ? deleteDiffGuide
              ? "Deleted session and diff guide files."
              : "Deleted session; kept diff guide files."
            : "Deleted session.",
        );
      } catch (error) {
        if (codexHomeGenerationRef.current !== generation) return;
        const message = error instanceof Error ? error.message : String(error);
        if (isSessionUnavailableMessage(message)) {
          notifyDeletedSessionAndCleanup(deleteSessionTargetId);
          setDeleteSessionTargetId(null);
        } else {
          setInteractionError(message);
        }
      } finally {
        if (codexHomeGenerationRef.current === generation)
          setSessionDeleteMode(null);
      }
    },
    [
      deleteSessionTargetId,
      deletingSession,
      diffGuidesBySession,
      removeSessionFromLocalState,
      showCommandNoticeForDuration,
      notifyDeletedSessionAndCleanup,
    ],
  );

  const handleConfirmDeleteTerminal = useCallback(
    async (options?: { deleteBoundSession?: boolean }) => {
      if (!deleteTerminalTargetId || deletingTerminal) {
        return;
      }

      const deleteBoundSession = options?.deleteBoundSession === true;
      setTerminalDeleteMode(
        deleteBoundSession ? "terminal-and-session" : "terminal",
      );
      setInteractionError(null);

      try {
        const response = await deleteTerminalRequest(deleteTerminalTargetId, {
          deleteBoundSession,
        });
        removeSessionsFromLocalState(response.deletedSessionIds ?? []);
        setTerminals((current) =>
          current.filter((terminal) => terminal.id !== deleteTerminalTargetId),
        );
        if (selectedTerminalId === deleteTerminalTargetId) {
          setSelectedTerminalId(null);
        }
        setDeleteTerminalTargetId(null);
        showCommandNoticeForDuration(
          (response.deletedSessionIds?.length ?? 0) > 0
            ? "Terminated terminal and deleted bound session."
            : "Terminated terminal.",
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes("terminal not found")) {
          setTerminals((current) =>
            current.filter(
              (terminal) => terminal.id !== deleteTerminalTargetId,
            ),
          );
          if (selectedTerminalId === deleteTerminalTargetId) {
            setSelectedTerminalId(null);
          }
          setDeleteTerminalTargetId(null);
        } else {
          setInteractionError(message);
        }
      } finally {
        setTerminalDeleteMode(null);
      }
    },
    [
      deleteTerminalTargetId,
      deletingTerminal,
      removeSessionsFromLocalState,
      selectedTerminalId,
      showCommandNoticeForDuration,
    ],
  );

  const handleConfirmDeleteWorkflow = useCallback(
    async (options?: { deleteSessions?: boolean }) => {
      if (!deleteWorkflowTargetId || deletingWorkflow || workflowActionBusy) {
        return;
      }

      const deleteSessions = options?.deleteSessions === true;
      setWorkflowDeleteMode(
        deleteSessions ? "workflow-and-sessions" : "workflow",
      );
      setInteractionError(null);

      try {
        const response = await deleteWorkflowRequest(deleteWorkflowTargetId, {
          deleteSessions,
        });
        removeSessionsFromLocalState(response.deletedSessionIds ?? []);
        setWorkflows((current) =>
          current.filter((workflow) => workflow.key !== deleteWorkflowTargetId),
        );
        if (selectedWorkflowKey === deleteWorkflowTargetId) {
          setSelectedWorkflowKey(null);
        }
        setDeleteWorkflowTargetId(null);
        showCommandNoticeForDuration(
          (response.deletedSessionIds?.length ?? 0) > 0
            ? "Deleted workflow and linked sessions."
            : "Deleted workflow.",
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message.toLowerCase().includes("workflow not found")) {
          setWorkflows((current) =>
            current.filter(
              (workflow) => workflow.key !== deleteWorkflowTargetId,
            ),
          );
          if (selectedWorkflowKey === deleteWorkflowTargetId) {
            setSelectedWorkflowKey(null);
          }
          setDeleteWorkflowTargetId(null);
        } else {
          setInteractionError(message);
        }
      } finally {
        setWorkflowDeleteMode(null);
      }
    },
    [
      deleteWorkflowTargetId,
      deletingWorkflow,
      removeSessionsFromLocalState,
      selectedWorkflowKey,
      showCommandNoticeForDuration,
      workflowActionBusy,
    ],
  );

  // Fix dangling: triggered ONLY by the user clicking the "Fix dangling"
  // confirmation button. Must never be called automatically.
  const handleConfirmFixDangling = useCallback(async () => {
    if (!fixDanglingTargetSessionId || fixingDangling) {
      return;
    }
    const targetSessionId = fixDanglingTargetSessionId;

    setShowFixDanglingConfirm(false);
    setFixingDangling(true);
    setInteractionError(null);
    try {
      await fixDanglingSession(targetSessionId);
      setWaitSilenceStartedAt(Date.now());
      setShowFixDangling(false);
      setPendingTurn((current) =>
        current?.sessionId === targetSessionId ? null : current,
      );
      waitSuppressSessionsRef.current.delete(targetSessionId);
    } catch (error) {
      setInteractionError(
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      setFixingDangling(false);
      setFixDanglingTargetSessionId(null);
    }
  }, [fixDanglingTargetSessionId, fixingDangling]);

  const newSessionPlaceholder =
    (centerView === "terminal" ? terminalCurrentCwd : sessionCurrentCwd) ||
    "Project path";
  /** What the left pane lists: "session", "terminal" or "workflow". */
  const leftListNoun = centerView;
  const contextWindowText =
    typeof contextLeftPercent === "number"
      ? `${Math.max(0, Math.min(100, Math.round(contextLeftPercent)))}% context left`
      : typeof contextUsedTokens === "number"
        ? `${TOKEN_COUNT_FORMATTER.format(Math.max(0, Math.round(contextUsedTokens)))} used`
        : "100% context left";

  const updateToolbarCompactState = useCallback(() => {
    if (typeof window === "undefined") {
      return;
    }
    const toolbarWidthElement = toolbarWidthRef.current;
    const toolbarMeasureElement = toolbarMeasureRef.current;
    if (!toolbarWidthElement || !toolbarMeasureElement) {
      return;
    }

    const measuredChildren = Array.from(toolbarMeasureElement.children).filter(
      (child): child is HTMLElement => child instanceof HTMLElement,
    );
    if (measuredChildren.length === 0) {
      return;
    }

    const style = window.getComputedStyle(toolbarMeasureElement);
    const gapText =
      style.columnGap && style.columnGap !== "normal" ? style.columnGap : "0";
    const gap = Number.parseFloat(gapText) || 0;
    const fullRowWidth =
      measuredChildren.reduce(
        (sum, child) => sum + child.getBoundingClientRect().width,
        0,
      ) +
      gap * Math.max(0, measuredChildren.length - 1);
    // The measured row starts with Plan and ends with the context meter.
    const compactRowWidth =
      COMPOSER_TOOLBAR_TOGGLE_WIDTH +
      gap +
      measuredChildren[0].getBoundingClientRect().width +
      (measuredChildren.length > 1
        ? gap +
          measuredChildren[measuredChildren.length - 1].getBoundingClientRect()
            .width
        : 0);

    // The toolbar reserves room for the buttons in the composer's corner.
    // Judge the fit as if all of them were there, also while some have moved
    // into the "Show controls" panel.
    const cornerWidth = Number.parseFloat(
      toolbarWidthElement
        .closest<HTMLElement>(".composer-card")
        ?.style.getPropertyValue("--composer-actions-width") ?? "",
    );
    const movedActionsWidth = Number.isFinite(cornerWidth)
      ? Math.max(0, composerActionsFullWidthRef.current - cornerWidth)
      : 0;
    const measurements = {
      availableWidth: toolbarWidthElement.clientWidth - movedActionsWidth,
      fullRowWidth,
      compactRowWidth,
    };
    const { toolbarCompact: shouldBeCompact } = resolveComposerToolbarLayout(
      measurements,
      { actionsCompact: false },
    );

    setIsToolbarCompact((current) =>
      current === shouldBeCompact ? current : shouldBeCompact,
    );
    setIsComposerActionsCompact(
      (current) =>
        resolveComposerToolbarLayout(measurements, { actionsCompact: current })
          .actionsCompact,
    );
    if (!shouldBeCompact) {
      setIsToolbarControlsExpanded(false);
    }
  }, []);

  const handleComposerActionsFullWidthChange = useCallback(
    (width: number) => {
      if (Math.abs(composerActionsFullWidthRef.current - width) < 0.5) {
        return;
      }
      composerActionsFullWidthRef.current = width;
      updateToolbarCompactState();
    },
    [updateToolbarCompactState],
  );

  useEffect(() => {
    if (!selectedSession) {
      setIsToolbarCompact(false);
      setIsToolbarControlsExpanded(false);
      setIsComposerActionsCompact(false);
      return;
    }

    const frame = window.requestAnimationFrame(updateToolbarCompactState);
    if (typeof ResizeObserver === "undefined") {
      return () => {
        window.cancelAnimationFrame(frame);
      };
    }

    const observer = new ResizeObserver(() => {
      updateToolbarCompactState();
    });
    if (toolbarWidthRef.current) {
      observer.observe(toolbarWidthRef.current);
    }
    if (toolbarMeasureRef.current) {
      observer.observe(toolbarMeasureRef.current);
    }

    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [
    selectedSession,
    contextWindowText,
    filteredModels,
    effectiveModelId,
    effectiveReasoningEffort,
    selectedModelId,
    effortOptions,
    selectedEffort,
    hasPlanMode,
    isPlanModeEnabled,
    updateToolbarCompactState,
  ]);

  useEffect(() => {
    setIsToolbarControlsExpanded(false);
  }, [selectedSession]);

  // View mode (the Codex canvas double-click, or a terminal's full-page
  // button) belongs to what was on screen when it was turned on. The terminal
  // selection also changes in the background (the first terminal is picked as
  // terminals come and go), so it only counts while terminals are shown.
  const viewModeTerminalId =
    centerView === "terminal" ? selectedTerminalId : null;
  useEffect(() => {
    setConversationViewMode(false);
  }, [selectedSession, selectedCodexHomeId, centerView, viewModeTerminalId]);

  useEffect(() => {
    setShowCollabModePicker(false);
    setShowStatusModal(false);
    setStatusTokenUsage(null);
  }, [selectedSession]);

  const handleSelectCollaborationMode = useCallback(
    (mode: CollaborationModeKey) => {
      applyModeSelection(mode);
      setShowCollabModePicker(false);
    },
    [applyModeSelection],
  );

  const remoteHasSavedBrowserLogin =
    resolvedRemoteServerUrl.trim().length > 0 &&
    hasSavedRemoteAccount(resolvedRemoteServerUrl);
  const remoteAdminUrl = buildRemoteAdminUrl(resolvedRemoteServerUrl);

  if (connectionMode === "remote" && !remoteConnected) {
    return (
      <div className="app-viewport-min-height app-viewport-safe-area flex items-center justify-center bg-zinc-950 px-6 text-zinc-100">
        <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-900/80 p-6 shadow-2xl">
          <div className="text-xs uppercase tracking-[0.2em] text-zinc-500">
            codex-deck
          </div>
          <h1 className="mt-3 text-2xl font-semibold text-zinc-50">
            Remote Mode
          </h1>
          {!remoteAuthenticated ? (
            <form id="remote-login-form" onSubmit={handleRemoteLoginSubmit}>
              <p className="mt-2 text-sm text-zinc-400">
                Log in with the same username and password that the target CLI
                uses when it registers with this server.
              </p>

              <div className="mt-6 space-y-3">
                <label className="block space-y-1">
                  <span className="text-xs text-zinc-500">Server URL</span>
                  <input
                    value={remoteServerUrl}
                    onChange={(event) => setRemoteServerUrl(event.target.value)}
                    placeholder="https://server.example.com"
                    className="w-full rounded border border-zinc-800 bg-zinc-950/80 px-3 py-2 text-sm text-zinc-100 focus:outline-none"
                  />
                  <span className="text-[11px] text-zinc-500">
                    You can paste the first-login URL printed by the CLI.
                  </span>
                </label>
                <label className="block space-y-1">
                  <span className="text-xs text-zinc-500">Username</span>
                  <input
                    value={remoteUsername}
                    onChange={(event) => setRemoteUsername(event.target.value)}
                    placeholder="CLI login username"
                    className="w-full rounded border border-zinc-800 bg-zinc-950/80 px-3 py-2 text-sm text-zinc-100 focus:outline-none"
                  />
                </label>
                <PasswordField
                  label="Password"
                  value={remotePassword}
                  onChange={setRemotePassword}
                  placeholder="CLI login password"
                  autoComplete="current-password"
                />
              </div>

              <label className="mt-4 inline-flex items-center gap-2 text-xs text-zinc-400">
                <input
                  type="checkbox"
                  checked={remoteLatencyLoggingEnabled}
                  onChange={(event) =>
                    handleToggleRemoteLatencyLogging(event.target.checked)
                  }
                  className="h-3.5 w-3.5 rounded border border-zinc-700 bg-zinc-950"
                />
                Browser remote latency logs
              </label>

              {remoteHasSavedBrowserLogin && (
                <div className="mt-4 rounded border border-zinc-800 bg-zinc-950/40 px-3 py-2 text-xs text-zinc-400">
                  Saved remote credentials exist for this server and will be
                  reused automatically if still valid.
                </div>
              )}
            </form>
          ) : (
            <div className="mt-6 rounded border border-zinc-800 bg-zinc-950/40 px-3 py-3 text-sm text-zinc-400">
              No CLIs are registered for this remote login yet. Start the CLI
              with `--remote-setup-token`, `--remote-username`, and
              `--remote-password`.
            </div>
          )}

          {remoteError && (
            <div className="mt-4 rounded border border-red-900/50 bg-red-950/30 px-3 py-2 text-xs text-red-200">
              {remoteError}
            </div>
          )}

          <div className="mt-6 flex items-center justify-between gap-3">
            <a
              href={remoteAdminUrl ?? undefined}
              aria-disabled={remoteAdminUrl ? undefined : true}
              className={`inline-flex h-10 items-center rounded border px-4 text-sm transition-colors ${
                remoteAdminUrl
                  ? "border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800"
                  : "cursor-not-allowed border-zinc-900 bg-zinc-950 text-zinc-600 pointer-events-none"
              }`}
            >
              Open Admin
            </a>
            {!remoteAuthenticated ? (
              <div className="flex items-center gap-3">
                <button
                  type="submit"
                  form="remote-login-form"
                  disabled={
                    connectingRemote ||
                    resolvedRemoteServerUrl.trim().length === 0 ||
                    remoteUsername.trim().length === 0 ||
                    remotePassword.length === 0
                  }
                  className="h-10 rounded border border-cyan-700/60 bg-cyan-700/30 px-4 text-sm text-cyan-50 transition-colors hover:bg-cyan-700/40 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {connectingRemote ? "Working..." : "Login"}
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  void handleDisconnectRemote();
                }}
                className="h-10 rounded border border-zinc-700 bg-zinc-800/80 px-4 text-sm text-zinc-200 transition-colors hover:bg-zinc-700/80"
              >
                Logout
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  const renderComposerFooter = (input: {
    sessionId: string | null;
    draftResetKey?: string;
    history: string[];
    slashCommands: SlashCommandDefinition[];
    isGeneratingForSession: boolean;
    isSendingLocked: boolean;
    sendingMessage: boolean;
    stoppingTurn: boolean;
    onSendMessage: (payload: MessageComposerSubmitPayload) => Promise<boolean>;
    onQueueMessage?:
      | ((payload: MessageComposerSubmitPayload) => Promise<boolean>)
      | null;
    onInterruptAndSend?:
      | ((payload: MessageComposerSubmitPayload) => Promise<boolean>)
      | null;
    onRunSlashCommand: (commandName: string, args: string) => Promise<boolean>;
    onStopConversation: () => Promise<void>;
    idlePrimaryActionLabel?: string;
    idlePrimaryActionBusy?: boolean;
    idlePrimaryActionBusyLabel?: string;
    allowIdlePrimaryActionWithoutContent?: boolean;
    idlePrimaryActionOnlyWithoutContent?: boolean;
    onIdlePrimaryAction?:
      | ((payload: MessageComposerSubmitPayload) => Promise<boolean>)
      | null;
    composerDisabledReason?: string | null;
    /** Another app has the session open: Codex CLI's notice, no input. */
    heldElsewhere?: {
      retrying: boolean;
      retryError: string | null;
      onRetry: () => void;
    } | null;
    audioInput?: { unavailableReason: string | null };
  }) => (
    <div className="composer-shell shrink-0 bg-zinc-950 px-3 pb-3 pt-1 md:px-5">
      <VoiceSessionBar
        threadId={input.sessionId}
        working={input.isGeneratingForSession}
        onOpenSettings={(threadId) =>
          setNativeDialog({ kind: "voice-settings", threadId })
        }
        onStartVoice={() => void input.onRunSlashCommand("/voice", "")}
        describeThread={(threadId) =>
          sessionsWithThreadNames.find((entry) => entry.id === threadId)
            ?.display ?? null
        }
        onOpenThread={handleSelectSession}
      />
      <div className="composer-card relative mx-auto w-full max-w-(--app-conversation-max-width)">
        {input.heldElsewhere && !input.composerDisabledReason ? (
          <HeldElsewhereNotice {...input.heldElsewhere} />
        ) : null}
        {(() => {
          const hookWait = getPluginHookWaitForSession(input.sessionId);
          return hookWait && !input.composerDisabledReason ? (
            <PluginHookWaitingBanner {...hookWait} variant="composer" />
          ) : null;
        })()}
        {ideContext.enabled && !input.composerDisabledReason ? (
          <IdeContextIndicator
            summary={ideContext.summary}
            checking={ideContext.checking}
            onRefresh={() => void ideContext.refresh()}
            onDisable={ideContext.disable}
          />
        ) : null}
        {input.composerDisabledReason ? (
          <div className="px-4 pt-3 pb-1 text-xs text-amber-200">
            {input.composerDisabledReason}
          </div>
        ) : (
          <MessageComposer
            sessionId={input.sessionId}
            draftResetKey={input.draftResetKey}
            history={input.history}
            slashCommands={input.slashCommands}
            isGeneratingForSelectedSession={input.isGeneratingForSession}
            isSendingLocked={input.isSendingLocked || !!input.heldElsewhere}
            inputDisabled={!!input.heldElsewhere}
            sendingMessage={input.sendingMessage}
            stoppingTurn={input.stoppingTurn}
            idlePrimaryActionLabel={input.idlePrimaryActionLabel}
            idlePrimaryActionBusy={input.idlePrimaryActionBusy}
            idlePrimaryActionBusyLabel={input.idlePrimaryActionBusyLabel}
            allowIdlePrimaryActionWithoutContent={
              input.allowIdlePrimaryActionWithoutContent
            }
            idlePrimaryActionOnlyWithoutContent={
              input.idlePrimaryActionOnlyWithoutContent
            }
            onIdlePrimaryAction={input.onIdlePrimaryAction}
            messageBoxHeight={messageBoxHeight}
            onResizeMessageBoxStart={handleResizeMessageBoxStart}
            onSendMessage={input.onSendMessage}
            onQueueMessage={input.onQueueMessage}
            onInterruptAndSend={input.onInterruptAndSend}
            onRunSlashCommand={input.onRunSlashCommand}
            onStopConversation={input.onStopConversation}
            audioInput={input.audioInput}
            overflowActionsTarget={
              isToolbarCompact && isComposerActionsCompact
                ? composerOverflowTarget
                : null
            }
            onActionsFullWidthChange={handleComposerActionsFullWidthChange}
          />
        )}
        <div
          className={`composer-toolbar px-2 pb-2 pt-1 ${
            input.composerDisabledReason
              ? ""
              : "pr-[calc(var(--composer-actions-width,6.5rem)+1rem)]"
          }`}
        >
          <div ref={toolbarWidthRef} className="relative">
            <div
              ref={toolbarMeasureRef}
              aria-hidden="true"
              className="pointer-events-none invisible absolute left-0 top-0 flex items-center gap-1 whitespace-nowrap"
            >
              <button
                type="button"
                disabled
                tabIndex={-1}
                className={`h-7 px-2.5 text-xs rounded-full border transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${modeToggleClassName}`}
              >
                <span className="inline-flex items-center gap-1.5">
                  {isNonDefaultModeEnabled ? (
                    <CircleDot className="h-3.5 w-3.5" />
                  ) : (
                    <Circle className="h-3.5 w-3.5" />
                  )}
                  Plan
                </span>
              </button>
              <span className={CODEX_VALUE_PICKER_MEASURE_CLASS}>
                {selectedModelId
                  ? (filteredModels.find(
                      (model) => model.id === selectedModelId,
                    )?.displayName ?? selectedModelId)
                  : modelValueLabel}
              </span>
              <span className={CODEX_VALUE_PICKER_MEASURE_CLASS}>
                {selectedEffort || effortValueLabel}
              </span>
              {permissionPicker && (
                <span className={CODEX_VALUE_PICKER_MEASURE_CLASS}>
                  {currentPermissionOption?.label ?? permissionValueLabel}
                </span>
              )}
              <ContextUsageMeter
                contextLeftPercent={contextLeftPercent}
                usedTokens={contextUsedTokens}
                modelContextWindow={contextModelWindow}
                tokenUsage={statusTokenUsage}
                measureOnly
              />
            </div>

            {isToolbarCompact ? (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() =>
                    setIsToolbarControlsExpanded((current) => !current)
                  }
                  className="inline-flex h-7 w-7 items-center justify-center rounded-full text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
                  aria-label={
                    isToolbarControlsExpanded
                      ? "Hide controls"
                      : "Show controls"
                  }
                  aria-expanded={isToolbarControlsExpanded}
                >
                  <svg
                    viewBox="0 0 20 20"
                    aria-hidden="true"
                    className={`h-3.5 w-3.5 transition-transform ${
                      isToolbarControlsExpanded ? "rotate-180" : ""
                    }`}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M4 12l6-6 6 6" />
                  </svg>
                </button>
                <button
                  type="button"
                  onPointerDown={handleToolbarTogglePointerDown}
                  onClick={handleTogglePlanMode}
                  disabled={!hasPlanMode}
                  className={`h-7 px-2.5 text-xs rounded-full border transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${modeToggleClassName}`}
                  title={modeToggleTitle}
                >
                  <span className="inline-flex items-center gap-1.5">
                    {isNonDefaultModeEnabled ? (
                      <CircleDot className="h-3.5 w-3.5" />
                    ) : (
                      <Circle className="h-3.5 w-3.5" />
                    )}
                    Plan
                  </span>
                </button>
                <div className="ml-auto">
                  <ContextUsageMeter
                    contextLeftPercent={contextLeftPercent}
                    usedTokens={contextUsedTokens}
                    modelContextWindow={contextModelWindow}
                    tokenUsage={statusTokenUsage}
                  />
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  onPointerDown={handleToolbarTogglePointerDown}
                  onClick={handleTogglePlanMode}
                  disabled={!hasPlanMode}
                  className={`h-7 px-2.5 text-xs rounded-full border transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${modeToggleClassName}`}
                  title={modeToggleTitle}
                >
                  <span className="inline-flex items-center gap-1.5">
                    {isNonDefaultModeEnabled ? (
                      <CircleDot className="h-3.5 w-3.5" />
                    ) : (
                      <Circle className="h-3.5 w-3.5" />
                    )}
                    Plan
                  </span>
                </button>
                <ModelPicker
                  ref={modelSelectRef}
                  value={selectedModelId}
                  defaultLabel={modelControlLabel}
                  defaultValueLabel={modelValueLabel}
                  models={filteredModels}
                  onChange={setSelectedModelId}
                  onRefresh={handleFetchModels}
                  refreshing={fetchingModels}
                  tone="strong"
                />
                <CodexValuePicker
                  value={selectedEffort}
                  defaultLabel={effortControlLabel}
                  defaultValueLabel={effortValueLabel}
                  options={effortPickerOptions}
                  onChange={setSelectedEffort}
                  inputAriaLabel="Reasoning effort"
                  inputPlaceholder="Search or enter a reasoning mode"
                  tone="muted"
                />
                {permissionPicker}
                {tierControl}
                <div className="ml-auto">
                  <ContextUsageMeter
                    contextLeftPercent={contextLeftPercent}
                    usedTokens={contextUsedTokens}
                    modelContextWindow={contextModelWindow}
                    tokenUsage={statusTokenUsage}
                  />
                </div>
              </div>
            )}
          </div>

          {isToolbarCompact && (
            // Stays mounted while closed: the composer's buttons render in
            // the target below and keep their state (a recording, a menu).
            <div
              className={
                isToolbarControlsExpanded
                  ? "mt-1 flex flex-wrap items-center gap-1"
                  : "hidden"
              }
            >
              {isToolbarControlsExpanded && (
                <>
                  <ModelPicker
                    ref={compactModelSelectRef}
                    value={selectedModelId}
                    defaultLabel={modelControlLabel}
                    defaultValueLabel={modelValueLabel}
                    models={filteredModels}
                    onChange={setSelectedModelId}
                    onRefresh={handleFetchModels}
                    refreshing={fetchingModels}
                    tone="strong"
                  />
                  <CodexValuePicker
                    value={selectedEffort}
                    defaultLabel={effortControlLabel}
                    defaultValueLabel={effortValueLabel}
                    options={effortPickerOptions}
                    onChange={setSelectedEffort}
                    inputAriaLabel="Reasoning effort"
                    inputPlaceholder="Search or enter a reasoning mode"
                    tone="muted"
                  />
                  {permissionPicker}
                  {tierControl}
                </>
              )}
              <div
                ref={setComposerOverflowTarget}
                className="ml-auto flex items-center"
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );

  // Left of the picker: whether what the selected entry runs is up. An
  // agent home's process is asked for; a chat provider has nothing to start,
  // and a Codex home's Codex starts by itself when a session needs it.
  const selectedOrigin = codexHomes.find(
    (home) => home.id === selectedCodexHomeId,
  );
  let originRunStatus: HomeRunStatus | null = null;
  if (selectedAgentOrigin) {
    const name = selectedAgentOrigin.label;
    if (!selectedAgentOrigin.available)
      originRunStatus = {
        state: "down",
        title: `${name} cannot start: ${selectedAgentOrigin.unavailableReason || "it is unavailable"}`,
      };
    else if (agentRunStatus.state === "up")
      originRunStatus = { state: "up", title: `${name} is running` };
    else if (agentRunStatus.state === "starting")
      originRunStatus = { state: "starting", title: `Starting ${name}…` };
    // Up, yet not ready: some agents start a program of their own for each
    // session, which takes a while and can fail.
    else if (agentRunStatus.state === "opening")
      originRunStatus = {
        state: "starting",
        title: `${name} is opening a session…`,
      };
    else if (agentRunStatus.state === "failing")
      originRunStatus = {
        state: "down",
        title: `${name} is running, but the last session did not open: ${agentRunStatus.error ?? "unknown reason"}`,
      };
    else if (agentRunStatus.state === "down")
      originRunStatus = {
        state: "down",
        title: agentRunStatus.error
          ? `${name} is not running: ${agentRunStatus.error} Click to start it.`
          : `${name} is not running. Click to start it.`,
        onStart: agentRunStatus.start,
      };
  } else if (selectedOrigin) {
    originRunStatus = selectedOrigin.available
      ? { state: "up", title: `${selectedOrigin.label} is ready` }
      : {
          state: "down",
          title: `${selectedOrigin.label} is unavailable: ${selectedOrigin.unavailableReason || "unknown reason"}`,
        };
  }
  const originSelector = (
    <CodexHomeSelector
      status={originRunStatus}
      homes={codexHomes}
      selectedHomeId={selectedCodexHomeId}
      loading={codexHomesLoading}
      onSelectHome={handleSelectCodexHome}
      onAddHome={() => setConfigModalAction("add-home")}
      onAddProvider={() => setConfigModalAction("add-provider")}
      onAddAgent={
        agentsEnabled ? () => setConfigModalAction("add-agent") : undefined
      }
      onOpen={refreshOrigins}
    />
  );
  const leftPaneChrome = {
    collapsed: sidebarCollapsed,
    onBrowse: openDeckPlugins,
    width: sidebarCollapsed ? LEFT_PANE_COLLAPSED_WIDTH : leftPaneWidth,
    isMobilePhone,
    onExpand: openLeftPane,
    onCollapse: () => setSidebarCollapsed(true),
    onResize: handleLeftPaneResizeStart,
    onSettings: () => setConfigModalAction("settings"),
    connection: (
      <div className="flex min-w-0 flex-1 items-center justify-between gap-2 overflow-hidden pl-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[15px] font-semibold tracking-[-0.01em] text-zinc-100">
            Codex Deck
          </span>
          <span className="shrink-0 rounded-md bg-zinc-800/80 px-1.5 py-0.5 text-[10px] font-medium text-zinc-400">
            {remoteConnected ? "Remote" : "Local"}
          </span>
        </div>
        <div className="flex min-w-0 items-center justify-end gap-1.5 overflow-hidden">
          {remoteConnected && (
            <button
              type="button"
              onClick={() => {
                void handleDisconnectRemote();
              }}
              className="h-7 min-w-0 max-w-full shrink truncate rounded-lg px-2 text-[12px] text-zinc-400 transition-colors hover:bg-zinc-800/70 hover:text-zinc-100"
              title="Log out from remote mode"
            >
              Logout
            </button>
          )}
          {!remoteConnected && (
            <button
              type="button"
              onClick={() => {
                setConnectionMode("remote");
                setRemoteError(null);
                setRemoteAutoRestoreServerUrl(null);
              }}
              className="h-7 min-w-0 max-w-full shrink truncate rounded-lg px-2 text-[12px] text-zinc-400 transition-colors hover:bg-zinc-800/70 hover:text-zinc-100"
              title="Remote Login"
            >
              Remote Login
            </button>
          )}
        </div>
      </div>
    ),
    home: (
      <div className="px-2 pb-1">
        {originSelector}
        {codexHomesError ? (
          <p className="mt-1 truncate text-[10px] text-red-400" role="alert">
            {codexHomesError}
          </p>
        ) : null}
      </div>
    ),
    machine: remoteConnected && remoteMachines.length > 0 && (
      <label className="block">
        <select
          value={selectedRemoteMachine || ""}
          onChange={(event) =>
            handleSelectRemoteMachine(event.target.value || null)
          }
          className="h-8 w-full cursor-pointer rounded-lg border-0 bg-transparent px-2 text-[13px] text-zinc-300 transition-colors hover:bg-zinc-800/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500/40"
        >
          {remoteMachines.map((machine) => (
            <option key={machine.id} value={machine.id}>
              {machine.metadata
                ? `${machine.metadata.label} · ${machine.metadata.host}`
                : machine.id}
            </option>
          ))}
        </select>
      </label>
    ),
  };
  const settingsModal = (showConfigModal || hasOpenedConfigModal) && (
    <ConfigModal
      key={configScopeKey}
      theme={{
        preference: themePreference,
        resolved: resolvedTheme,
        onChange: setThemePreference,
      }}
      pluginPageOnOpen={configPluginPage}
      open={showConfigModal}
      addHomeOnOpen={configModalAction === "add-home"}
      addProviderOnOpen={configModalAction === "add-provider"}
      agentsOnOpen={
        configModalAction === "agents" || configModalAction === "add-agent"
      }
      addAgentOnOpen={configModalAction === "add-agent"}
      agentsEnabled={agentsEnabled}
      onAgentsSaved={() => void refreshOrigins()}
      currentCodexHome={
        codexHomes.find(
          (home) =>
            home.id === selectedCodexHomeId &&
            (home.kind === "llm" || home.kind === "agent" || home.available),
        ) ?? null
      }
      providers={codexHomes}
      onProviderSaved={(provider) =>
        setCodexHomes((current) => [
          ...current.filter((home) => home.id !== provider.id),
          provider,
        ])
      }
      onProviderRemoved={(id) => {
        setCodexHomes((current) => current.filter((home) => home.id !== id));
        if (id === selectedCodexHomeId)
          resetHomeBrowsingState(MAIN_CODEX_HOME_ID);
      }}
      onClose={() => {
        setConfigModalAction(null);
        setConfigPluginPage(null);
      }}
      onApplied={(response) => {
        setCodexHomes(response.homes);
        const selectedHome = response.homes.find(
          (home) => home.id === selectedCodexHomeId,
        );
        if (!selectedHome?.available)
          resetHomeBrowsingState(response.mainHomeId || MAIN_CODEX_HOME_ID);
        showCommandNoticeForDuration("Applied Codex Deck config.");
      }}
    />
  );
  const expandRightPane = (nonCodexOrigin || rightLayout) &&
    diffPaneCollapsed && (
      <button
        type="button"
        onClick={openRightPane}
        className="h-8 w-8 shrink-0 rounded-lg text-zinc-400 transition-colors hover:bg-zinc-800/70 hover:text-zinc-100"
        aria-label="Expand right pane"
        title="Expand right pane"
      >
        <ChevronLeft className="mx-auto h-4 w-4" />
      </button>
    );
  // Each left pane's center view, mounted once first shown.
  const pluginMainPanes =
    deckContext &&
    mountedMainKeys.map((key) => {
      const entry = leftEntries.find((item) => item.key === key);
      if (!entry?.main) return null;
      return (
        <PluginMainPane
          key={selectedCodexHomeId + ":" + key}
          entry={entry}
          context={deckContext}
          shown={pluginMainEntry?.key === key}
          onClose={() => setLeftPluginKey(null)}
          controls={
            <>
              <ThemeToggleButton
                resolvedTheme={resolvedTheme}
                onToggleTheme={handleToggleTheme}
              />
              <FullscreenToggleButton />
              {expandRightPane}
            </>
          }
        />
      );
    });
  // Plugin left panes that serve chat providers or agent homes, after the
  // workspace's own list in the switcher.
  const workspacePluginEntries = leftEntries.filter(
    (entry) => !SHELL_LEFT_PANE_KEYS.has(entry.key),
  );
  const workspacePlugins: WorkspacePlugins | null =
    nonCodexOrigin && workspacePluginEntries.length > 0
      ? {
          entries: [
            {
              key: WORKSPACE_LIST_KEY,
              title: selectedProvider ? "Conversations" : "Sessions",
              icon: selectedProvider ? "message-square" : "list",
            },
            ...workspacePluginEntries,
          ],
          activeKey: leftPluginEntry?.key ?? WORKSPACE_LIST_KEY,
          onSelect: (entry) => {
            const pane = workspacePluginEntries.find(
              (item) => item.key === entry.key,
            );
            if (pane) selectLeftEntry(pane);
            else setLeftPluginKey(null);
          },
          pane:
            leftPluginEntry && deckContext ? (
              <PluginMount
                key={selectedCodexHomeId + ":" + leftPluginEntry.key}
                piece={leftPluginEntry.component}
                props={{
                  context: deckContext,
                  active: !sidebarCollapsed,
                  close: () => setLeftPluginKey(null),
                }}
                isolation={leftPluginEntry.isolation}
                pluginId={leftPluginEntry.pluginId}
                className="h-full min-h-0 overflow-auto"
              />
            ) : null,
          overlay: pluginMainPanes,
        }
      : null;
  const workspace = selectedProvider ? (
    <LlmWorkspace
      key={configScopeKey + selectedProvider.id}
      provider={selectedProvider}
      leftPane={leftPaneChrome}
      plugins={workspacePlugins}
      onOpenConversationChange={(conversationId) =>
        setChatPaneSession(
          conversationId
            ? { originId: selectedProvider.id, conversationId }
            : null,
        )
      }
      expandRightPane={expandRightPane}
      viewMode={conversationViewMode}
      onViewModeChange={setConversationViewMode}
      remote={remoteConnected}
      header={{
        copied,
        onCopySessionId: handleCopySessionId,
        isMobilePhone,
        resolvedTheme,
        onToggleTheme: handleToggleTheme,
        railCollapsedByDefault,
        onToggleRailCollapsedByDefault: () =>
          setRailCollapsedByDefault((current) => !current),
      }}
      composerSize={{
        messageBoxHeight,
        onResizeMessageBoxStart: handleResizeMessageBoxStart,
      }}
    />
  ) : selectedAgentOrigin ? (
    <AgentWorkspace
      key={configScopeKey + selectedAgentOrigin.id}
      origin={selectedAgentOrigin}
      leftPane={leftPaneChrome}
      plugins={workspacePlugins}
      expandRightPane={expandRightPane}
      viewMode={conversationViewMode}
      onViewModeChange={setConversationViewMode}
      header={{
        copied,
        onCopySessionId: handleCopySessionId,
        isMobilePhone,
        resolvedTheme,
        onToggleTheme: handleToggleTheme,
        railCollapsedByDefault,
        onToggleRailCollapsedByDefault: () =>
          setRailCollapsedByDefault((current) => !current),
      }}
      composerSize={{
        messageBoxHeight,
        onResizeMessageBoxStart: handleResizeMessageBoxStart,
      }}
      onOpenSettings={() => setConfigModalAction("agents")}
      remote={remoteConnected}
      onOpenSessionChange={(session) =>
        setAgentPaneSession(
          session ? { ...session, originId: selectedAgentOrigin.id } : null,
        )
      }
      onFilePathLinkClick={handleFilePathLinkClick}
      pluginCommands={agentPluginCommands}
    />
  ) : (
    <>
      <DeckPluginSessionTips
        key={selectedCodexHomeId}
        threadId={centerView === "session" ? selectedSession : null}
        pluginName={pluginDisplayName}
      />
      {leftLayout && leftLayout.source !== "builtin" && deckContext && (
        <PackagePane
          side="left"
          layout={leftLayout}
          title={pluginDisplayName(leftLayout.pluginId)}
          context={deckContext}
          collapsed={sidebarCollapsed}
          width={sidebarCollapsed ? LEFT_PANE_COLLAPSED_WIDTH : leftPaneWidth}
          onToggle={() =>
            sidebarCollapsed ? openLeftPane() : setSidebarCollapsed(true)
          }
          onBrowse={openDeckPlugins}
          onCreate={() => createPanePlugin("left")}
          onResize={handleLeftPaneResizeStart}
        />
      )}
      {LeftPane && (
        <LeftPane
          {...leftPaneChrome}
          entries={leftEntries}
          activeKey={
            leftPluginEntry?.key ??
            (centerView === "session" ? "sessions" : centerView)
          }
          onSelect={selectLeftEntry}
          onCreate={() => createPanePlugin("left")}
          railActions={
            !leftPluginEntry && (
              <>
                {" "}
                <button
                  type="button"
                  disabled={
                    creatingSession ||
                    (centerView === "workflow" && workflowActionBusy)
                  }
                  onClick={() => {
                    if (
                      // A workflow always needs an ID first; otherwise ask
                      // only when there is no folder to start in yet, where
                      // the sidebar does, instead of failing.
                      centerView === "workflow" ||
                      !resolveNewSessionCwdForCreate(
                        newSessionCwd,
                        centerView === "terminal"
                          ? terminalCurrentCwd
                          : sessionCurrentCwd,
                      )
                    ) {
                      setInteractionError(null);
                      setNewSessionPromptRequested(true);
                      openLeftPane();
                    } else {
                      void (centerView === "terminal"
                        ? handleCreateTerminal()
                        : handleCreateSession());
                    }
                  }}
                  className="flex h-9 w-full items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-zinc-800/70 hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-400/60 disabled:cursor-not-allowed disabled:opacity-50"
                  aria-label={`New ${leftListNoun}`}
                  title={`New ${leftListNoun}`}
                >
                  <Plus className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    openLeftPane();
                    focusSessionSearchInput();
                  }}
                  className="flex h-9 w-full items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-zinc-800/70 hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-400/60"
                  aria-label={`Search ${leftListNoun}s`}
                  title={`Search ${leftListNoun}s`}
                >
                  <Search className="h-4 w-4" />
                </button>
              </>
            )
          }
          footer={
            deckContext && <DeckSlot name="app.sidebar" context={deckContext} />
          }
        >
          {leftPluginEntry ? (
            deckContext && (
              <PluginMount
                key={selectedCodexHomeId + ":" + leftPluginEntry.key}
                piece={leftPluginEntry.component}
                props={{
                  context: deckContext,
                  active: !sidebarCollapsed,
                  close: () => setLeftPluginKey(null),
                }}
                isolation={leftPluginEntry.isolation}
                pluginId={leftPluginEntry.pluginId}
                className="h-full min-h-0 overflow-auto"
              />
            )
          ) : SessionListView ? (
            <Suspense fallback={<PanelLoading />}>
              <SessionListView
                // Each list keeps its own view options, collapsed groups and
                // search, so switching lists starts a fresh instance.
                key={centerView}
                kind={centerView}
                sessions={
                  centerView === "terminal"
                    ? terminalListItems
                    : centerView === "workflow"
                      ? workflowListItems
                      : filteredSessions
                }
                selectedSession={
                  centerView === "terminal"
                    ? selectedTerminalId
                    : centerView === "workflow"
                      ? selectedWorkflowKey
                      : selectedSession
                }
                onSelectSession={handleSelectLeftPaneItem}
                onRequestDeleteSession={handleRequestDeleteLeftPaneItem}
                enableViewOptions
                toolbarActions={
                  centerView === "workflow" ? (
                    <NewSessionPopover
                      noun="workflow"
                      nameField={{
                        label: "Workflow ID",
                        value: workflowIdPromptDraft,
                        onChange: setWorkflowIdPromptDraft,
                        placeholder: "feature-delivery",
                        hint: 'Letters, numbers, "-" and "_".',
                        validate: (value) =>
                          !value.trim()
                            ? "Enter a workflow ID."
                            : isValidWorkflowIdForPrompt(value)
                              ? null
                              : 'Use only letters, numbers, "-" and "_".',
                      }}
                      cwd={workflowCreateProjectRoot}
                      placeholder={
                        resolveWorkflowCreateProjectRoot() || "Project path"
                      }
                      onCwdChange={setWorkflowCreateProjectRoot}
                      onCreate={(cwd) => handleCreateEmptyWorkflow(cwd)}
                      creating={workflowActionBusy}
                      projects={workflowProjectsByActivity}
                      openRequested={newSessionPromptRequested}
                      onOpenRequestHandled={handleNewSessionPromptHandled}
                    />
                  ) : (
                    <NewSessionPopover
                      noun={centerView}
                      cwd={newSessionCwd}
                      placeholder={newSessionPlaceholder}
                      onCwdChange={(value) =>
                        setNewSessionCwdState(
                          setNewSessionCwdFromUserInput(value),
                        )
                      }
                      onCreate={(cwd) =>
                        centerView === "terminal"
                          ? handleCreateTerminal(cwd)
                          : handleCreateSession(cwd)
                      }
                      creating={creatingSession}
                      projects={
                        centerView === "terminal"
                          ? terminalProjectsByActivity
                          : sessionProjectsByActivity
                      }
                      openRequested={newSessionPromptRequested}
                      onOpenRequestHandled={handleNewSessionPromptHandled}
                    />
                  )
                }
                pinnedSessionIds={
                  centerView === "terminal"
                    ? pinnedTerminalIds
                    : centerView === "workflow"
                      ? pinnedWorkflowKeys
                      : pinnedSessionIds
                }
                onTogglePin={
                  centerView === "terminal"
                    ? handleToggleTerminalPin
                    : centerView === "workflow"
                      ? handleToggleWorkflowPin
                      : handleToggleSessionPin
                }
                onRenameSession={
                  centerView === "session" ? handleRenameThread : undefined
                }
                onArchiveSession={
                  centerView === "session"
                    ? (threadId) => void handleArchiveThread(threadId)
                    : undefined
                }
                onCreateSessionInProject={(project) => {
                  if (centerView === "terminal") {
                    void handleCreateTerminal(project);
                  } else if (centerView === "workflow") {
                    // A workflow needs an ID: open New workflow in this project.
                    setWorkflowCreateProjectRoot(project);
                    setNewSessionPromptRequested(true);
                  } else {
                    void handleCreateSession(project);
                  }
                }}
                pendingRequests={
                  centerView === "session" ? pendingRequestCounts : undefined
                }
                statusOrigin={
                  centerView === "session" ? codexStatusOrigin : undefined
                }
                getRowExtensions={
                  centerView === "session" && sessionToggles.length
                    ? getSessionRowExtensions
                    : undefined
                }
                projectOptions={
                  centerView === "terminal"
                    ? terminalProjects
                    : centerView === "workflow"
                      ? workflowProjects
                      : projects
                }
                projectFilter={
                  centerView === "terminal"
                    ? selectedTerminalProject
                    : centerView === "workflow"
                      ? selectedWorkflowProject
                      : selectedProject
                }
                onProjectFilterChange={(project) => {
                  if (centerView === "workflow") {
                    setSelectedWorkflowProject(project);
                    return;
                  }
                  if (centerView === "terminal") {
                    setSelectedTerminalProject(project);
                  } else {
                    setSelectedProject(project);
                  }
                  setNewSessionCwdState(
                    clearNewSessionCwdForProjectSelection(),
                  );
                }}
                onCopyText={handleCopySessionListText}
                copyIdLabel={
                  centerView === "terminal"
                    ? "Copy terminal ID"
                    : centerView === "workflow"
                      ? "Copy workflow ID"
                      : "Copy session ID"
                }
                onToggleReadReceipt={
                  centerView === "session" ? handleToggleReadReceipt : undefined
                }
                onVisibleSessionIdsChange={
                  centerView === "session"
                    ? setVisibleProjectThreadIds
                    : undefined
                }
                loading={
                  centerView === "terminal"
                    ? loadingTerminals
                    : centerView === "workflow"
                      ? loadingWorkflows
                      : loading
                }
                searchInputRef={sessionListSearchInputRef}
                emptyLabel={
                  centerView === "terminal"
                    ? "No active terminals found"
                    : centerView === "workflow"
                      ? "No workflows found"
                      : "No sessions found"
                }
                noMatchLabel={
                  centerView === "terminal"
                    ? "No terminals match"
                    : centerView === "workflow"
                      ? "No workflows match"
                      : "No sessions match"
                }
                countLabel={centerView}
                deleteButtonLabel={
                  centerView === "terminal"
                    ? "Terminate terminal"
                    : centerView === "workflow"
                      ? "Delete workflow"
                      : "Delete session"
                }
                onDeepSearch={
                  centerView === "session" ? searchSessionContent : undefined
                }
              />
            </Suspense>
          ) : (
            <PanelLoading />
          )}
        </LeftPane>
      )}

      <main
        className="pane-main relative flex-1 overflow-hidden bg-zinc-950 flex flex-col"
        data-plugin-main={pluginMainEntry ? "" : undefined}
      >
        {/* A left pane's center view covers the conversation, which stays
            laid out underneath (hidden by CSS) and keeps its scroll. */}
        {pluginMainPanes}
        {apiReady && (
          <OperationalNotices
            key={`${selectedCodexHomeId}:${activeComposerSessionId}`}
            threadId={activeComposerSessionId}
          />
        )}
        {deckContext && (
          <DeckSlot name="session.toolbar" context={deckContext} />
        )}
        <div className="pane-header-center border-b border-zinc-800/60 px-4 py-2">
          <div className="flex min-h-[34px] items-center gap-3">
            {centerView === "terminal" ? (
              <>
                <div className="min-w-0 flex-1 text-sm text-zinc-300">
                  {selectedTerminalData?.cwd?.trim() ? (
                    <button
                      type="button"
                      onClick={() =>
                        handleCopyProjectPath(selectedTerminalData.cwd)
                      }
                      className="max-w-full truncate text-left text-sm text-zinc-300 transition-colors hover:text-zinc-100"
                      title={`Copy project path: ${selectedTerminalData.cwd}`}
                      aria-label="Copy project path"
                    >
                      {selectedTerminalData.display || "Terminal"}
                    </button>
                  ) : (
                    selectedTerminalData?.display || "Terminal"
                  )}
                </div>
                <ThemeToggleButton
                  resolvedTheme={resolvedTheme}
                  onToggleTheme={handleToggleTheme}
                />
                <FullscreenToggleButton />
              </>
            ) : centerView === "workflow" ? (
              <>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm text-zinc-100">
                    {selectedWorkflowSummary?.title || "Workflow"}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-zinc-500">
                    {workflowRightPaneProjectPath ? (
                      <button
                        type="button"
                        onClick={() =>
                          handleCopyProjectPath(workflowRightPaneProjectPath)
                        }
                        className="max-w-[18rem] truncate text-left transition-colors hover:text-zinc-300"
                        title={`Copy project path: ${workflowRightPaneProjectPath}`}
                        aria-label="Copy project path"
                      >
                        {selectedWorkflowSummary?.projectName ||
                          getPathBaseName(workflowRightPaneProjectPath)}
                      </button>
                    ) : (
                      <span>
                        {selectedWorkflowSummary?.projectName ||
                          "No workflow selected"}
                      </span>
                    )}
                    {selectedWorkflowSummary ? (
                      <span>{selectedWorkflowSummary.status}</span>
                    ) : null}
                    {workflowDaemonStatus?.state ? (
                      <span>{`daemon ${workflowDaemonStatus.state}`}</span>
                    ) : null}
                  </div>
                </div>
                <ThemeToggleButton
                  resolvedTheme={resolvedTheme}
                  onToggleTheme={handleToggleTheme}
                />
                <FullscreenToggleButton />
              </>
            ) : selectedSessionData ? (
              <SessionHeader
                session={selectedSessionData}
                copied={copied}
                isMobilePhone={isMobilePhone}
                railCollapsedByDefault={railCollapsedByDefault}
                conversationSearchOpen={conversationSearchOpen}
                resolvedTheme={resolvedTheme}
                onCopySessionId={handleCopySessionId}
                onCopyProjectPath={handleCopyProjectPath}
                onToggleConversationSearch={handleToggleConversationSearch}
                onToggleRailCollapsedByDefault={() =>
                  setRailCollapsedByDefault((current) => !current)
                }
                onToggleTheme={handleToggleTheme}
              />
            ) : (
              <>
                <div className="flex-1" />
                <ThemeToggleButton
                  resolvedTheme={resolvedTheme}
                  onToggleTheme={handleToggleTheme}
                />
                <FullscreenToggleButton />
              </>
            )}
            {!leftLayout && (
              <button
                type="button"
                aria-label="plugins"
                title="Plugins"
                className="h-8 w-8 text-zinc-400"
                onClick={openDeckPlugins}
              >
                <Puzzle className="mx-auto h-4 w-4" />
              </button>
            )}
            {expandRightPane}
          </div>
          {centerView === "session" &&
            selectedSessionData &&
            conversationSearchOpen && (
              <div className="pt-2">
                <SessionSearchBar
                  query={conversationSearchQuery}
                  status={conversationSearchStatus}
                  inputRef={conversationSearchInputRef}
                  onChangeQuery={setConversationSearchQuery}
                  onClose={hideConversationSearch}
                  onNavigate={handleNavigateConversationSearch}
                />
              </div>
            )}
        </div>

        {interactionError && (
          <div
            data-conversation-chrome
            className="px-4 py-2 text-xs text-red-300 bg-red-950/40 border-b border-red-900/50"
          >
            {interactionError}
          </div>
        )}
        {commandNotice && (
          <div
            data-conversation-chrome
            className="px-4 py-2 text-xs text-emerald-200 bg-emerald-950/40 border-b border-emerald-900/50"
          >
            {commandNotice}
          </div>
        )}

        {showCollabModePicker && (
          <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/55 p-4 sm:items-center">
            <div className="w-full max-w-md rounded-xl border border-zinc-700 bg-zinc-900/95 shadow-2xl backdrop-blur">
              <div className="border-b border-zinc-800 px-4 py-3">
                <div className="text-sm font-semibold text-zinc-100">
                  Collaboration Mode
                </div>
                <div className="mt-1 text-xs text-zinc-400">
                  Choose the mode used for the next message.
                </div>
              </div>
              <div className="max-h-72 space-y-2 overflow-y-auto p-4">
                {modePickerOptions.map((option) => {
                  const isSelected = selectedModeKey === option.mode;
                  return (
                    <button
                      key={option.mode}
                      type="button"
                      onClick={() => handleSelectCollaborationMode(option.mode)}
                      className={`flex w-full items-center justify-between rounded border px-3 py-2 text-left text-sm transition-colors ${
                        isSelected
                          ? "border-blue-500/50 bg-blue-500/20 text-blue-100"
                          : "border-zinc-800 bg-zinc-900/70 text-zinc-300 hover:bg-zinc-800/80"
                      }`}
                    >
                      <span>{option.label}</span>
                      {isSelected ? (
                        <CircleDot className="h-4 w-4" />
                      ) : (
                        <Circle className="h-4 w-4 text-zinc-600" />
                      )}
                    </button>
                  );
                })}
              </div>
              <div className="flex justify-end border-t border-zinc-800 px-4 py-3">
                <button
                  type="button"
                  onClick={() => setShowCollabModePicker(false)}
                  className="h-8 rounded border border-zinc-700 bg-zinc-800/80 px-3 text-xs text-zinc-200 transition-colors hover:bg-zinc-700/80"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        )}

        {showStatusModal && (
          <div
            className="fixed inset-0 z-40 flex items-end justify-center bg-black/55 p-4 sm:items-center"
            onClick={(event) => {
              if (event.target === event.currentTarget) {
                setShowStatusModal(false);
              }
            }}
          >
            <div className="w-full max-w-lg rounded-xl border border-zinc-700 bg-zinc-900/95 shadow-2xl backdrop-blur">
              <div className="border-b border-zinc-800 px-4 py-3">
                <div className="text-sm font-semibold text-zinc-100">
                  Session Status
                </div>
              </div>
              <div className="space-y-2 p-4 text-xs text-zinc-300">
                <div className="flex justify-between gap-3">
                  <span className="text-zinc-500">Model</span>
                  <span className="text-right">
                    {effectiveModelLabel || "Unavailable"}
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-zinc-500">Reasoning effort</span>
                  <span className="text-right">
                    {effectiveReasoningEffort || "Unavailable"}
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-zinc-500">Collaboration mode</span>
                  <span className="text-right">{selectedModeLabel}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-zinc-500">Service tier</span>
                  <span className="text-right">{statusFastModeLabel}</span>
                </div>
                {statusProviderRows.map((row) => (
                  <div key={row.label} className="flex justify-between gap-3">
                    <span className="text-zinc-500">{row.label}</span>
                    <span className="max-w-[70%] break-all text-right">
                      {row.value}
                    </span>
                  </div>
                ))}
                <div className="flex justify-between gap-3">
                  <span className="text-zinc-500">Context</span>
                  <span className="text-right">{contextWindowText}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-zinc-500">Model context window</span>
                  <span className="text-right">
                    {typeof contextModelWindow === "number"
                      ? TOKEN_COUNT_FORMATTER.format(contextModelWindow)
                      : "Unavailable"}
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-zinc-500">Token usage</span>
                  <span className="text-right">
                    {statusTokenUsage
                      ? `${TOKEN_COUNT_FORMATTER.format(statusTokenUsage.totalTokens)} total (${TOKEN_COUNT_FORMATTER.format(statusTokenUsage.inputTokens)} input + ${TOKEN_COUNT_FORMATTER.format(statusTokenUsage.outputTokens)} output)`
                      : "Unavailable"}
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-zinc-500">Project path</span>
                  <span className="max-w-[70%] break-all text-right">
                    {activeComposerSessionData?.project || "Unavailable"}
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-zinc-500">Thread ID</span>
                  <span className="max-w-[70%] break-all text-right">
                    {activeComposerSessionId || "Unavailable"}
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-zinc-500">Session ID</span>
                  <span className="max-w-[70%] break-all text-right">
                    {activeComposerSessionId || "Unavailable"}
                  </span>
                </div>
              </div>
              <div className="flex justify-end border-t border-zinc-800 px-4 py-3">
                <button
                  type="button"
                  onClick={() => setShowStatusModal(false)}
                  className="h-8 rounded border border-zinc-700 bg-zinc-800/80 px-3 text-xs text-zinc-200 transition-colors hover:bg-zinc-700/80"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        )}

        {extensionDialog && (
          <ExtensionDialogs
            dialog={extensionDialog}
            homeId={selectedCodexHomeId}
            onClose={closeExtensionDialog}
            onRunPreset={handleRunPreset}
          />
        )}
        {nativeDialog && (
          <NativeDialog
            title={
              nativeDialog.kind === "voice-settings"
                ? "Voice settings"
                : (getOrganizationDialogTitle(nativeDialog.kind) ??
                  "MCP administration")
            }
            onClose={closeNativeDialog}
          >
            {nativeDialog.kind === "voice-settings" ? (
              <VoiceSettings
                key={`${selectedCodexHomeId}:${nativeDialog.threadId}`}
                threadId={nativeDialog.threadId}
              />
            ) : isOrganizationDialogKind(nativeDialog.kind) ? (
              <OrganizationDialogBody
                key={`${selectedCodexHomeId}:${nativeDialog.threadId}`}
                kind={nativeDialog.kind}
                threadId={nativeDialog.threadId}
              />
            ) : (
              <McpAdmin
                key={`${selectedCodexHomeId}:${nativeDialog.threadId}`}
                threadId={nativeDialog.threadId}
              />
            )}
          </NativeDialog>
        )}
        {workspaceDialog && (
          <NativeDialog
            title={
              workspaceDialog.kind === "approve"
                ? "Auto-review Denials"
                : workspaceDialog.kind === "worktree"
                  ? "Worktrees"
                  : "Permissions"
            }
            onClose={closeWorkspaceDialog}
          >
            {workspaceDialog.kind === "worktree" ? (
              <WorktreePanel
                key={`${selectedCodexHomeId}:${workspaceDialog.threadId}`}
                threadId={workspaceDialog.threadId}
                cwd={workspaceDialog.cwd ?? null}
                onStarted={(result) => {
                  upsertSessionFromThreadSummary(result.thread);
                  setSelectedSession(result.thread.threadId);
                  setCenterView("session");
                  setWorkspaceDialog(null);
                  showCommandNoticeForDuration(
                    `Working directory changed to: ${result.checkout.cwd}`,
                  );
                }}
                onResume={(threadId) => {
                  setSelectedSession(threadId);
                  setCenterView("session");
                  setWorkspaceDialog(null);
                }}
              />
            ) : workspaceDialog.kind === "approve" ? (
              <AutoReviewDenials
                key={`${selectedCodexHomeId}:${workspaceDialog.threadId}`}
                threadId={workspaceDialog.threadId}
              />
            ) : (
              <PermissionsPanel
                key={`${selectedCodexHomeId}:${workspaceDialog.threadId}`}
                threadId={workspaceDialog.threadId}
              />
            )}
          </NativeDialog>
        )}
        {attachmentsThreadId && (
          <NativeDialog
            title="Conversation attachments"
            onClose={closeAttachmentsDialog}
          >
            <ThreadAttachments
              key={`${selectedCodexHomeId}:${attachmentsThreadId}`}
              threadId={attachmentsThreadId}
            />
          </NativeDialog>
        )}
        {reviewDialog && (
          <Suspense fallback={null}>
            <ReviewModal
              key={reviewDialog.threadId}
              {...reviewDialog}
              onClose={() => setReviewDialog(null)}
              onStarted={({ threadId, turnId }) => {
                if (threadId !== reviewDialog.threadId) {
                  const parent = sessions.find(
                    (session) => session.id === reviewDialog.threadId,
                  );
                  const createdAt = Date.now();
                  upsertSessionInLocalState({
                    id: threadId,
                    display: `Review: ${parent?.display || reviewDialog.threadId}`,
                    createdAt,
                    lastUserMessageAt: createdAt,
                    timestamp: createdAt,
                    project: parent?.project ?? "",
                    projectName: parent?.projectName ?? "",
                  });
                  setSelectedSession(threadId);
                  setCenterView("session");
                  if (sidePanesCoverPage) setSidebarCollapsed(true);
                }
                trackWebManagedSessionTurn(threadId, turnId);
                setPendingTurn({ sessionId: threadId, turnId });
                showCommandNoticeForDuration("Review started.");
                void syncSessionWaitState(threadId);
              }}
            />
          </Suspense>
        )}
        <Suspense fallback={null}>
          {showMemoriesModal && (
            <MemoriesModal
              threadId={activeComposerSessionId}
              homeId={selectedCodexHomeId}
              open={showMemoriesModal}
              useEnabled={memoriesUseEnabled}
              generateEnabled={memoriesGenerateEnabled}
              loading={loadingMemoriesSettings}
              saving={savingMemoriesSettings}
              resetting={resettingMemories}
              showResetConfirm={showMemoriesResetConfirm}
              onClose={() => setShowMemoriesModal(false)}
              onChangeUseEnabled={setMemoriesUseEnabled}
              onChangeGenerateEnabled={setMemoriesGenerateEnabled}
              onSave={() => {
                void saveMemoriesSettings();
              }}
              onShowResetConfirm={() => setShowMemoriesResetConfirm(true)}
              onHideResetConfirm={() => setShowMemoriesResetConfirm(false)}
              onConfirmReset={() => {
                void confirmResetMemories();
              }}
            />
          )}
        </Suspense>

        {showRenameModal && (
          <div
            className="fixed inset-0 z-40 flex items-end justify-center bg-black/55 p-4 sm:items-center"
            onClick={(event) => {
              if (event.target !== event.currentTarget || renamingSession) {
                return;
              }
              setShowRenameModal(false);
            }}
          >
            <div className="w-full max-w-md rounded-xl border border-zinc-700 bg-zinc-900/95 shadow-2xl backdrop-blur">
              <div className="border-b border-zinc-800 px-4 py-3">
                <div className="text-sm font-semibold text-zinc-100">
                  Rename Thread
                </div>
              </div>
              <div className="space-y-3 p-4">
                <input
                  value={renameDraft}
                  onChange={(event) => {
                    setRenameDraft(event.target.value);
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" || renamingSession) {
                      return;
                    }
                    event.preventDefault();
                    void handleConfirmRename();
                  }}
                  disabled={renamingSession}
                  autoFocus
                  placeholder="Enter a new thread name"
                  className="w-full rounded border border-zinc-700 bg-zinc-900/70 px-3 py-2 text-sm text-zinc-100 focus:outline-none"
                />
              </div>
              <div className="flex justify-end gap-2 border-t border-zinc-800 px-4 py-3">
                <button
                  type="button"
                  onClick={() => {
                    setShowRenameModal(false);
                  }}
                  disabled={renamingSession}
                  className="h-8 rounded border border-zinc-700 bg-zinc-800/80 px-3 text-xs text-zinc-200 transition-colors hover:bg-zinc-700/80 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void handleConfirmRename();
                  }}
                  disabled={renamingSession}
                  className="h-8 rounded border border-blue-600/70 bg-blue-600/30 px-3 text-xs text-blue-100 transition-colors hover:bg-blue-600/40 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {renamingSession ? "Renaming..." : "Rename"}
                </button>
              </div>
            </div>
          </div>
        )}

        {showAgentPicker && (
          <div
            className="fixed inset-0 z-40 flex items-end justify-center bg-black/55 p-4 sm:items-center"
            onClick={(event) => {
              if (event.target === event.currentTarget) {
                setShowAgentPicker(false);
                setAgentPickerRootThreadId(null);
                setSelectedAgentThreadId(null);
              }
            }}
          >
            <div className="w-full max-w-4xl rounded-xl border border-zinc-700 bg-zinc-900/95 shadow-2xl backdrop-blur">
              <div className="border-b border-zinc-800 px-4 py-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="text-sm font-semibold text-zinc-100">
                    Multi-agents
                  </div>
                  <Activity className="h-4 w-4 text-cyan-300" />
                </div>
                <div className="mt-1 text-xs text-zinc-400">
                  Descendants of{" "}
                  {agentPickerRootThreadId || "the selected thread"}.
                </div>
              </div>
              <div className="grid max-h-[min(70vh,44rem)] min-h-0 gap-4 overflow-y-auto p-4 md:grid-cols-[minmax(0,1fr)_minmax(18rem,0.85fr)]">
                <div className="min-w-0 space-y-2">
                  {loadingAgentThreads ? (
                    <div className="rounded border border-zinc-800 bg-zinc-900/70 px-3 py-2 text-xs text-zinc-400">
                      Loading agent threads...
                    </div>
                  ) : agentThreads.length === 0 ? (
                    <div className="rounded border border-zinc-800 bg-zinc-900/70 px-3 py-2 text-xs text-zinc-400">
                      {agentThreadsError || "No agents available yet."}
                    </div>
                  ) : (
                    agentThreads.map((thread) => {
                      const label =
                        thread.name?.trim() ||
                        thread.agentNickname?.trim() ||
                        thread.preview.trim() ||
                        thread.threadId;
                      const subtitleParts = [
                        thread.agentRole?.trim() || null,
                        thread.agentNickname?.trim() || null,
                        formatThreadStatus(thread.status),
                        thread.canAcceptDirectInput === false
                          ? "parent-controlled"
                          : null,
                      ].filter((value): value is string => !!value);
                      const isCurrent =
                        selectedAgentThreadId === thread.threadId;

                      return (
                        <button
                          key={thread.threadId}
                          type="button"
                          onClick={() => handleInspectAgentThread(thread)}
                          className={`w-full rounded border px-3 py-2 text-left transition-colors ${
                            isCurrent
                              ? "border-blue-500/50 bg-blue-500/20 text-blue-100"
                              : "border-zinc-800 bg-zinc-900/70 text-zinc-300 hover:bg-zinc-800/80"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-3">
                            <span className="min-w-0 truncate text-sm">
                              {label}
                            </span>
                            {isCurrent ? (
                              <CircleDot className="h-4 w-4 shrink-0" />
                            ) : (
                              <Circle className="h-4 w-4 shrink-0 text-zinc-600" />
                            )}
                          </div>
                          <div className="mt-1 text-[11px] text-zinc-400">
                            {subtitleParts.join(" | ")}
                          </div>
                          <div className="mt-1 break-all text-[11px] text-zinc-500">
                            {thread.agentPath || thread.threadId}
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>

                <div className="min-w-0 rounded border border-zinc-800 bg-zinc-950/45 p-3">
                  {!selectedAgentThread ? (
                    <div className="flex min-h-48 items-center justify-center text-center text-xs text-zinc-500">
                      Select an agent to inspect activity or send a
                      parent-mediated action.
                    </div>
                  ) : (
                    <>
                      <div className="border-b border-zinc-800 pb-3">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="truncate text-sm font-medium text-zinc-100">
                              {selectedAgentThread.name?.trim() ||
                                selectedAgentThread.agentNickname?.trim() ||
                                "Sub-agent"}
                            </div>
                            <div className="mt-1 break-all font-mono text-[11px] text-cyan-300">
                              {selectedAgentThread.agentPath ||
                                selectedAgentThread.threadId}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            <span className="text-[11px] text-zinc-400">
                              {formatThreadStatus(selectedAgentThread.status)}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                handleOpenAgentTranscript(selectedAgentThread)
                              }
                              className="inline-flex h-7 items-center gap-1 rounded border border-cyan-700/60 bg-cyan-700/20 px-2 text-[11px] text-cyan-100 transition-colors hover:bg-cyan-700/30"
                              title="Open the sub-agent transcript"
                            >
                              <ExternalLink
                                aria-hidden="true"
                                className="h-3.5 w-3.5"
                              />
                              Open transcript
                            </button>
                          </div>
                        </div>
                        <div className="mt-2 text-[11px] text-zinc-500">
                          Parent:{" "}
                          {selectedAgentThread.parentThreadId || "unknown"}
                        </div>
                        {selectedAgentThread.canAcceptDirectInput === false && (
                          <div className="mt-2 text-[11px] text-amber-300">
                            Parent-controlled. Direct input is disabled.
                          </div>
                        )}
                      </div>

                      <div className="mt-3 space-y-2">
                        <textarea
                          value={agentActionDraft}
                          onChange={(event) =>
                            setAgentActionDraft(event.target.value)
                          }
                          rows={3}
                          placeholder="Message or follow-up task for this agent"
                          className="w-full resize-y rounded border border-zinc-700 bg-zinc-900 px-2.5 py-2 text-xs text-zinc-100 outline-none placeholder:text-zinc-500 focus:border-cyan-500/70"
                        />
                        <div className="grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            disabled={agentActionBusy !== null}
                            onClick={() =>
                              void handleAgentAction("send_message")
                            }
                            className="inline-flex h-8 items-center justify-center gap-1.5 rounded border border-cyan-700/60 bg-cyan-700/25 px-2 text-xs text-cyan-100 hover:bg-cyan-700/35 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <Send className="h-3.5 w-3.5" />
                            Send message
                          </button>
                          <button
                            type="button"
                            disabled={agentActionBusy !== null}
                            onClick={() =>
                              void handleAgentAction("followup_task")
                            }
                            className="inline-flex h-8 items-center justify-center gap-1.5 rounded border border-blue-700/60 bg-blue-700/25 px-2 text-xs text-blue-100 hover:bg-blue-700/35 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <Send className="h-3.5 w-3.5" />
                            Follow up
                          </button>
                        </div>
                        <div className="flex items-center gap-2">
                          <Clock3 className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                          <input
                            type="number"
                            min={agentWaitConfig.minTimeoutMs}
                            max={agentWaitConfig.maxTimeoutMs}
                            step={1000}
                            value={agentWaitTimeoutMs}
                            onChange={(event) =>
                              setAgentWaitTimeoutMs(event.target.value)
                            }
                            aria-label="Wait timeout in milliseconds"
                            className="h-8 min-w-0 flex-1 rounded border border-zinc-700 bg-zinc-900 px-2 text-xs text-zinc-100 outline-none focus:border-cyan-500/70"
                          />
                          <button
                            type="button"
                            disabled={agentActionBusy !== null}
                            onClick={() => void handleAgentAction("wait")}
                            className="inline-flex h-8 items-center gap-1.5 rounded border border-zinc-700 bg-zinc-800 px-2.5 text-xs text-zinc-200 hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <Clock3 className="h-3.5 w-3.5" />
                            Wait
                          </button>
                          <button
                            type="button"
                            disabled={agentActionBusy !== null}
                            onClick={() =>
                              void handleAgentAction("interrupt_agent")
                            }
                            className="inline-flex h-8 items-center gap-1.5 rounded border border-amber-700/60 bg-amber-700/20 px-2.5 text-xs text-amber-100 hover:bg-amber-700/30 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <OctagonX className="h-3.5 w-3.5" />
                            Interrupt
                          </button>
                        </div>
                      </div>

                      <div className="mt-4">
                        <div className="mb-2 text-[11px] font-medium uppercase tracking-[0.12em] text-zinc-500">
                          Recent activity
                        </div>
                        {selectedAgentActivity.length === 0 ? (
                          <div className="text-xs text-zinc-600">
                            No live activity received yet.
                          </div>
                        ) : (
                          <div className="max-h-36 space-y-1.5 overflow-y-auto">
                            {[...selectedAgentActivity]
                              .reverse()
                              .map((entry) => (
                                <div
                                  key={entry.id}
                                  className="text-[11px] text-zinc-400"
                                >
                                  <span
                                    className={
                                      entry.tone === "warning"
                                        ? "text-amber-300"
                                        : entry.tone === "success"
                                          ? "text-emerald-300"
                                          : "text-cyan-300"
                                    }
                                  >
                                    {entry.label}
                                  </span>
                                  {entry.detail ? ` · ${entry.detail}` : ""}
                                </div>
                              ))}
                          </div>
                        )}
                      </div>
                    </>
                  )}
                </div>
              </div>
              <div className="flex justify-end border-t border-zinc-800 px-4 py-3">
                <button
                  type="button"
                  onClick={() => {
                    setShowAgentPicker(false);
                    setAgentPickerRootThreadId(null);
                    setSelectedAgentThreadId(null);
                  }}
                  className="h-8 rounded border border-zinc-700 bg-zinc-800/80 px-3 text-xs text-zinc-200 transition-colors hover:bg-zinc-700/80"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        )}

        {deleteSessionTargetId && (
          <SessionDeleteDialog
            sessionLabel={
              deleteSessionTargetData?.display ?? deleteSessionTargetId
            }
            hasDiffGuide={!!diffGuidesBySession[deleteSessionTargetId]}
            deleteMode={sessionDeleteMode}
            onCancel={() => setDeleteSessionTargetId(null)}
            onConfirm={(deleteDiffGuide) => {
              void handleConfirmDeleteSession(deleteDiffGuide);
            }}
          />
        )}

        {rewindTarget && (
          <ConversationRewindDialog
            key={`${rewindTarget.sessionId}:${rewindTarget.turnId}`}
            sessionId={rewindTarget.sessionId}
            turnId={rewindTarget.turnId}
            promptPreview={rewindTarget.promptPreview}
            onCancel={() => setRewindTarget(null)}
            onRewound={(result) => {
              setRewindTarget(null);
              setInteractionError(null);
              const text = result.prompt?.text ?? rewindTarget.promptPreview;
              if (text) requestComposerDraft(result.threadId, text);
              const omitted = result.prompt?.omittedInputCount ?? 0;
              showCommandNoticeForDuration(
                omitted > 0
                  ? `Rewound conversation; workspace files were not changed. Reattach ${omitted} image or file input${omitted === 1 ? "" : "s"} before resending.`
                  : "Rewound conversation; workspace files were not changed.",
              );
            }}
          />
        )}

        {deleteWorkflowTargetId && (
          <CenteredConfirmDialog
            tone="danger"
            title="Delete this workflow?"
            message="This will delete the workflow file, remove mirrored registry and session-index entries, and clean up related codex-deck task worktrees and branches when they belong to this workflow. You can also delete the bound session, scheduler session, and task sessions in the same action."
          >
            <p className="mt-2 break-all text-[11px] text-zinc-500">
              {deleteWorkflowTargetData?.title ?? deleteWorkflowTargetId}
            </p>
            <div className="mt-3 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteWorkflowTargetId(null)}
                disabled={deletingWorkflow || workflowActionBusy}
                className="h-8 rounded border border-zinc-700 bg-zinc-800/80 px-3 text-xs text-zinc-200 transition-colors hover:bg-zinc-700/80 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  void handleConfirmDeleteWorkflow();
                }}
                disabled={deletingWorkflow || workflowActionBusy}
                className="h-8 rounded border border-red-600/70 bg-red-700/25 px-3 text-xs text-red-100 transition-colors hover:bg-red-700/35 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {workflowDeleteMode === "workflow"
                  ? "Deleting..."
                  : "Delete workflow only"}
              </button>
              <button
                type="button"
                onClick={() => {
                  void handleConfirmDeleteWorkflow({ deleteSessions: true });
                }}
                disabled={deletingWorkflow || workflowActionBusy}
                className="h-8 rounded border border-red-600/70 bg-red-700/25 px-3 text-xs text-red-100 transition-colors hover:bg-red-700/35 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {workflowDeleteMode === "workflow-and-sessions"
                  ? "Deleting..."
                  : "Delete workflow + sessions"}
              </button>
            </div>
          </CenteredConfirmDialog>
        )}

        {deleteTerminalTargetId && (
          <CenteredConfirmDialog
            tone="danger"
            title="Terminate this terminal?"
            message={
              deleteTerminalTargetData?.boundSessionId?.trim()
                ? "This will terminate the terminal process and remove it from the shared terminal list. You can also delete its bound session in the same action."
                : "This will terminate the terminal process and remove it from the shared terminal list."
            }
          >
            <p className="mt-2 break-all text-[11px] text-zinc-500">
              {deleteTerminalTargetData?.cwd ?? deleteTerminalTargetId}
            </p>
            {deleteTerminalTargetData?.boundSessionId?.trim() ? (
              <p className="mt-2 break-all text-[11px] text-zinc-500">
                Bound session: {deleteTerminalTargetData.boundSessionId.trim()}
              </p>
            ) : null}
            <div className="mt-3 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTerminalTargetId(null)}
                disabled={deletingTerminal}
                className="h-8 rounded border border-zinc-700 bg-zinc-800/80 px-3 text-xs text-zinc-200 transition-colors hover:bg-zinc-700/80 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  void handleConfirmDeleteTerminal();
                }}
                disabled={deletingTerminal}
                className="h-8 rounded border border-red-600/70 bg-red-700/25 px-3 text-xs text-red-100 transition-colors hover:bg-red-700/35 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {terminalDeleteMode === "terminal"
                  ? "Terminating..."
                  : deleteTerminalTargetData?.boundSessionId?.trim()
                    ? "Terminate only"
                    : "Terminate"}
              </button>
              {deleteTerminalTargetData?.boundSessionId?.trim() ? (
                <button
                  type="button"
                  onClick={() => {
                    void handleConfirmDeleteTerminal({
                      deleteBoundSession: true,
                    });
                  }}
                  disabled={deletingTerminal}
                  className="h-8 rounded border border-red-600/70 bg-red-700/25 px-3 text-xs text-red-100 transition-colors hover:bg-red-700/35 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {terminalDeleteMode === "terminal-and-session"
                    ? "Terminating..."
                    : "Terminate + delete bound session"}
                </button>
              ) : null}
            </div>
          </CenteredConfirmDialog>
        )}

        {showFixDanglingConfirm && fixDanglingTargetSessionId && (
          <CenteredConfirmDialog
            tone="warning"
            title="Fix dangling turns?"
            message="Warning: this will modify the session file by appending synthetic ended-turn events."
          >
            <p className="mt-2 text-xs leading-relaxed text-zinc-300">
              Proceed only if no other Codex instance is interacting with this
              session.
            </p>
            <div className="mt-3 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setShowFixDanglingConfirm(false);
                  setFixDanglingTargetSessionId(null);
                }}
                disabled={fixingDangling}
                className="h-8 rounded border border-zinc-700 bg-zinc-800/80 px-3 text-xs text-zinc-200 transition-colors hover:bg-zinc-700/80 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  void handleConfirmFixDangling();
                }}
                disabled={fixingDangling}
                className="h-8 rounded border border-amber-600/70 bg-amber-700/25 px-3 text-xs text-amber-100 transition-colors hover:bg-amber-700/35 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {fixingDangling ? "Fixing..." : "Proceed"}
              </button>
            </div>
          </CenteredConfirmDialog>
        )}

        {showWorkflowDangerConfirm && (
          <CenteredConfirmDialog
            tone="danger"
            title={showWorkflowDangerConfirm.title}
            message={showWorkflowDangerConfirm.message}
          >
            <div className="mt-3 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowWorkflowDangerConfirm(null)}
                disabled={workflowActionBusy}
                className="h-8 rounded border border-zinc-700 bg-zinc-800/80 px-3 text-xs text-zinc-200 transition-colors hover:bg-zinc-700/80 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const confirm = showWorkflowDangerConfirm;
                  setShowWorkflowDangerConfirm(null);
                  confirm?.onConfirm();
                }}
                disabled={workflowActionBusy}
                className="h-8 rounded border border-red-600/70 bg-red-700/25 px-3 text-xs text-red-100 transition-colors hover:bg-red-700/35 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {workflowActionBusy ? "Working..." : "Proceed"}
              </button>
            </div>
          </CenteredConfirmDialog>
        )}

        {diffSkillInstallProject && (
          <DiffSkillInstallDialog
            projectRoot={diffSkillInstallProject}
            onChoice={resolveDiffSkillInstall}
          />
        )}
        {diffGuideViewerSessionId &&
          diffGuidesBySession[diffGuideViewerSessionId] && (
            <DiffGuideViewer
              key={`${selectedCodexHomeId}:${diffGuideViewerSessionId}`}
              guide={diffGuidesBySession[diffGuideViewerSessionId]}
              onClose={closeDiffGuideViewer}
              onStarted={applyDiffGuideStart}
              onGuideChange={updateDiffGuide}
              theme={resolvedTheme}
            />
          )}

        {workflowSkillInstallPrompt && (
          <div
            className="fixed inset-0 z-40 flex items-end justify-center bg-black/55 p-4 sm:items-center"
            onClick={(event) => {
              if (event.target !== event.currentTarget) {
                return;
              }
              resolveWorkflowSkillInstallPrompt("cancel");
            }}
          >
            <div className="w-full max-w-md rounded-xl border border-zinc-700 bg-zinc-900/95 shadow-2xl backdrop-blur">
              <div className="border-b border-zinc-800 px-4 py-3">
                <div className="text-sm font-semibold text-zinc-100">
                  Install codex-deck-flow skill?
                </div>
                <div className="mt-1 text-xs text-zinc-400">
                  This workflow needs the `codex-deck-flow` skill before
                  creating and binding its first chat session.
                </div>
              </div>
              <div className="space-y-3 p-4">
                <label className="space-y-1 text-xs text-zinc-400">
                  <span>Project Path</span>
                  <textarea
                    value={workflowSkillInstallPrompt.projectRoot}
                    readOnly
                    rows={1}
                    wrap="off"
                    className="w-full resize-none overflow-x-auto overflow-y-hidden rounded border border-dashed border-zinc-800/70 bg-zinc-950/40 px-3 py-1.5 text-xs text-zinc-400 focus:outline-none font-mono cursor-default caret-transparent"
                  />
                </label>
                <div className="text-xs leading-relaxed text-zinc-300">
                  Choose where to install the skill before sending the workflow
                  bootstrap message.
                </div>
              </div>
              <div className="flex flex-wrap justify-end gap-2 border-t border-zinc-800 px-4 py-3">
                <button
                  type="button"
                  onClick={() => resolveWorkflowSkillInstallPrompt("cancel")}
                  className="h-8 rounded border border-zinc-700 bg-zinc-800/80 px-3 text-xs text-zinc-200 transition-colors hover:bg-zinc-700/80"
                >
                  Cancel init
                </button>
                <button
                  type="button"
                  onClick={() => resolveWorkflowSkillInstallPrompt("global")}
                  className="h-8 rounded border border-amber-600/70 bg-amber-600/15 px-3 text-xs text-amber-100 transition-colors hover:bg-amber-600/25"
                >
                  Install globally
                </button>
                <button
                  type="button"
                  onClick={() => resolveWorkflowSkillInstallPrompt("local")}
                  className="h-8 rounded border border-cyan-600/70 bg-cyan-600/20 px-3 text-xs text-cyan-100 transition-colors hover:bg-cyan-600/30"
                >
                  Install locally
                </button>
              </div>
            </div>
          </div>
        )}

        {terminalSkillInstallPrompt && (
          <div
            className="fixed inset-0 z-40 flex items-end justify-center bg-black/55 p-4 sm:items-center"
            onClick={(event) => {
              if (event.target !== event.currentTarget) {
                return;
              }
              resolveTerminalSkillInstallPrompt("cancel");
            }}
          >
            <div className="w-full max-w-md rounded-xl border border-zinc-700 bg-zinc-900/95 shadow-2xl backdrop-blur">
              <div className="border-b border-zinc-800 px-4 py-3">
                <div className="text-sm font-semibold text-zinc-100">
                  Install codex-deck-terminal skill?
                </div>
                <div className="mt-1 text-xs text-zinc-400">
                  Terminal chat init needs the `codex-deck-terminal` skill
                  before sending the first bound-session message.
                </div>
              </div>
              <div className="space-y-3 p-4">
                <label className="space-y-1 text-xs text-zinc-400">
                  <span>Project Path</span>
                  <textarea
                    value={terminalSkillInstallPrompt.projectRoot}
                    readOnly
                    rows={1}
                    wrap="off"
                    className="w-full resize-none overflow-x-auto overflow-y-hidden rounded border border-dashed border-zinc-800/70 bg-zinc-950/40 px-3 py-1.5 text-xs text-zinc-400 focus:outline-none font-mono cursor-default caret-transparent"
                  />
                </label>
                <div className="text-xs leading-relaxed text-zinc-300">
                  Choose where to install the skill before sending the terminal
                  bootstrap message.
                </div>
              </div>
              <div className="flex flex-wrap justify-end gap-2 border-t border-zinc-800 px-4 py-3">
                <button
                  type="button"
                  onClick={() => resolveTerminalSkillInstallPrompt("cancel")}
                  className="h-8 rounded border border-zinc-700 bg-zinc-800/80 px-3 text-xs text-zinc-200 transition-colors hover:bg-zinc-700/80"
                >
                  Cancel init
                </button>
                <button
                  type="button"
                  onClick={() => resolveTerminalSkillInstallPrompt("global")}
                  className="h-8 rounded border border-amber-600/70 bg-amber-600/15 px-3 text-xs text-amber-100 transition-colors hover:bg-amber-600/25"
                >
                  Install globally
                </button>
                <button
                  type="button"
                  onClick={() => resolveTerminalSkillInstallPrompt("local")}
                  className="h-8 rounded border border-cyan-600/70 bg-cyan-600/20 px-3 text-xs text-cyan-100 transition-colors hover:bg-cyan-600/30"
                >
                  Install locally
                </button>
              </div>
            </div>
          </div>
        )}

        {showWorkflowCreateModal && (
          <div
            className="fixed inset-0 z-40 flex items-end justify-center bg-black/55 p-4 sm:items-center"
            onClick={(event) => {
              if (
                event.target !== event.currentTarget ||
                workflowActionBusy ||
                isWorkflowCreateImportedDraftReview
              ) {
                return;
              }
              closeWorkflowCreateModal({ resetFields: true });
            }}
          >
            <div className="flex h-[min(40rem,calc(100vh-2rem))] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-zinc-700 bg-zinc-900/95 shadow-2xl backdrop-blur">
              <div className="border-b border-zinc-800 px-4 py-3">
                <div className="text-sm font-semibold text-zinc-100">
                  New Workflow
                </div>
                <div className="mt-1 text-xs text-zinc-400">
                  Create a codex-deck-flow workflow in the current repository.
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setWorkflowCreateMode("chat")}
                    disabled={workflowActionBusy}
                    className={`rounded border px-3 py-1.5 text-xs transition-colors ${
                      workflowCreateMode === "chat"
                        ? "border-cyan-500/70 bg-cyan-600/20 text-cyan-100"
                        : "border-zinc-700 bg-zinc-900/70 text-zinc-300 hover:bg-zinc-800/80"
                    } disabled:cursor-not-allowed disabled:opacity-50`}
                  >
                    Chat to create workflow
                  </button>
                  <button
                    type="button"
                    onClick={() => setWorkflowCreateMode("manual")}
                    disabled={workflowActionBusy}
                    className={`rounded border px-3 py-1.5 text-xs transition-colors ${
                      workflowCreateMode === "manual"
                        ? "border-cyan-500/70 bg-cyan-600/20 text-cyan-100"
                        : "border-zinc-700 bg-zinc-900/70 text-zinc-300 hover:bg-zinc-800/80"
                    } disabled:cursor-not-allowed disabled:opacity-50`}
                  >
                    Manually create workflow
                  </button>
                </div>
              </div>
              {workflowCreateMode === "chat" ? (
                <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
                  <div className="rounded-lg border border-zinc-800 bg-zinc-950/50 px-3 py-2 text-xs leading-relaxed text-zinc-300">
                    Chat with codex-deck-flow to draft a workflow.
                  </div>
                  <label className="space-y-1 text-xs text-zinc-400">
                    <span>Message</span>
                    {isWorkflowCreateChatWaiting ? (
                      <div
                        aria-live="polite"
                        className="flex h-28 w-full items-start rounded border border-zinc-700 bg-zinc-950/70 px-3 py-2 text-sm text-zinc-100"
                      >
                        <div className="workflow-create-waiting-content flex items-center gap-2.5 pt-0.5">
                          <span className="thinking-dot shrink-0" />
                          <span className="text-zinc-200">
                            {`Waiting for codex-deck-flow reply and creating workflow${".".repeat(workflowCreateWaitingDotCount)}`}
                          </span>
                        </div>
                      </div>
                    ) : (
                      <textarea
                        value={workflowCreateChatInput}
                        onChange={(event) =>
                          setWorkflowCreateChatInput(event.target.value)
                        }
                        rows={4}
                        className="h-28 w-full resize-none overflow-y-auto rounded border border-zinc-700 bg-zinc-950/70 px-3 py-2 text-sm text-zinc-100 focus:outline-none"
                        placeholder="Describe the workflow you want codex-deck-flow to create"
                      />
                    )}
                  </label>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        if (workflowActionBusy) {
                          void handleAbortWorkflowCreateChat();
                          return;
                        }
                        closeWorkflowCreateModal({ resetFields: true });
                      }}
                      className={`h-8 rounded border px-3 text-xs transition-colors ${
                        workflowActionBusy
                          ? "border-red-600/70 bg-red-700/25 text-red-100 hover:bg-red-700/35"
                          : "border-zinc-700 bg-zinc-800/80 text-zinc-200 hover:bg-zinc-700/80"
                      }`}
                    >
                      {workflowActionBusy ? "Abort" : "Cancel"}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void handleSendWorkflowCreateChatMessage();
                      }}
                      disabled={
                        workflowActionBusy || !workflowCreateChatInput.trim()
                      }
                      className="h-8 rounded border border-cyan-600/70 bg-cyan-600/20 px-3 text-xs text-cyan-100 transition-colors hover:bg-cyan-600/30 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {workflowActionBusy && workflowCreateMode === "chat"
                        ? "Sending..."
                        : "Send"}
                    </button>
                  </div>
                  <LatestSessionMessageBox
                    message={workflowCreateChatPreviewMessage}
                    sessionId={workflowCreateChatSessionId}
                    emptyText={
                      workflowCreateChatPendingTurnId
                        ? "Waiting for codex-deck-flow reply..."
                        : workflowCreateChatSessionId
                          ? "No assistant reply matched the current workflow-creation turn yet."
                          : "No session messages yet."
                    }
                    onFilePathLinkClick={handleFilePathLinkClick}
                  />
                </div>
              ) : (
                <div className="flex min-h-0 flex-1 flex-col">
                  <div className="min-h-0 flex-1 overflow-y-auto p-4">
                    <div className="grid gap-3 md:grid-cols-2">
                      {workflowCreateImportedDraft ? (
                        <div className="rounded-lg border border-cyan-700/40 bg-cyan-950/20 px-3 py-2 text-xs leading-relaxed text-cyan-100 md:col-span-2">
                          This workflow draft already exists at{" "}
                          {workflowCreateImportedDraft.workflowPath}. The fields
                          below are read-only for review. Create Workflow will
                          bind the chat session and approve the existing draft
                          instead of creating another workflow file.
                        </div>
                      ) : null}
                      <label className="space-y-1 text-xs text-zinc-400 md:col-span-2">
                        <span>Title</span>
                        <input
                          value={workflowCreateTitle}
                          onChange={(event) =>
                            setWorkflowCreateTitle(event.target.value)
                          }
                          disabled={!!workflowCreateImportedDraft}
                          className="w-full rounded border border-zinc-700 bg-zinc-950/70 px-3 py-2 text-sm text-zinc-100 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                          placeholder="Workflow title"
                        />
                      </label>
                      <label className="space-y-1 text-xs text-zinc-400 md:col-span-2">
                        <span>Request</span>
                        <textarea
                          value={workflowCreateRequest}
                          onChange={(event) =>
                            setWorkflowCreateRequest(event.target.value)
                          }
                          rows={5}
                          disabled={!!workflowCreateImportedDraft}
                          className="h-40 w-full resize-none overflow-y-auto rounded border border-zinc-700 bg-zinc-950/70 px-3 py-2 text-sm text-zinc-100 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                          placeholder="Describe the workflow goal"
                        />
                      </label>
                      <label className="space-y-1 text-xs text-zinc-400">
                        <span>Workflow ID</span>
                        <input
                          value={workflowCreateId}
                          onChange={(event) =>
                            setWorkflowCreateId(event.target.value)
                          }
                          disabled={!!workflowCreateImportedDraft}
                          className="w-full rounded border border-zinc-700 bg-zinc-950/70 px-3 py-2 text-sm text-zinc-100 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                          placeholder="Optional"
                        />
                      </label>
                      <label className="space-y-1 text-xs text-zinc-400">
                        <span>Target branch</span>
                        <input
                          value={workflowCreateTargetBranch}
                          onChange={(event) =>
                            setWorkflowCreateTargetBranch(event.target.value)
                          }
                          disabled={!!workflowCreateImportedDraft}
                          className="w-full rounded border border-zinc-700 bg-zinc-950/70 px-3 py-2 text-sm text-zinc-100 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                          placeholder="Optional; current branch by default"
                        />
                      </label>
                      <label className="space-y-1 text-xs text-zinc-400">
                        <span>Task count</span>
                        <input
                          value={workflowCreateTaskCount}
                          onChange={(event) =>
                            setWorkflowCreateTaskCount(event.target.value)
                          }
                          disabled={!!workflowCreateImportedDraft}
                          className="w-full rounded border border-zinc-700 bg-zinc-950/70 px-3 py-2 text-sm text-zinc-100 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                          placeholder="1"
                        />
                      </label>
                      <label className="space-y-1 text-xs text-zinc-400">
                        <span>Max parallel</span>
                        <input
                          value={workflowCreateMaxParallel}
                          onChange={(event) =>
                            setWorkflowCreateMaxParallel(event.target.value)
                          }
                          disabled={!!workflowCreateImportedDraft}
                          className="w-full rounded border border-zinc-700 bg-zinc-950/70 px-3 py-2 text-sm text-zinc-100 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                          placeholder="1"
                        />
                      </label>
                      <label className="space-y-1 text-xs text-zinc-400 md:col-span-2">
                        <span>Authored tasks JSON</span>
                        <textarea
                          value={workflowCreateTasksJson}
                          onChange={(event) =>
                            setWorkflowCreateTasksJson(event.target.value)
                          }
                          rows={8}
                          disabled={!!workflowCreateImportedDraft}
                          className="h-52 w-full resize-none overflow-y-auto rounded border border-zinc-700 bg-zinc-950/70 px-3 py-2 font-mono text-xs text-zinc-100 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                          placeholder="Optional JSON array of tasks"
                        />
                      </label>
                      <label className="inline-flex items-center gap-2 text-xs text-zinc-300 md:col-span-2">
                        <input
                          type="checkbox"
                          checked={workflowCreateSequential}
                          onChange={(event) =>
                            setWorkflowCreateSequential(event.target.checked)
                          }
                          disabled={!!workflowCreateImportedDraft}
                          className="h-4 w-4 rounded border-zinc-700 bg-zinc-950 disabled:cursor-not-allowed disabled:opacity-60"
                        />
                        Create default tasks as a sequential dependency chain
                      </label>
                    </div>
                  </div>
                  <div className="flex justify-end gap-2 border-t border-zinc-800 px-4 py-3">
                    <button
                      type="button"
                      onClick={() =>
                        closeWorkflowCreateModal({ resetFields: true })
                      }
                      disabled={workflowActionBusy}
                      className={`h-8 rounded border px-3 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                        workflowCreateImportedDraft
                          ? "border-red-600/70 bg-red-700/25 text-red-100 hover:bg-red-700/35"
                          : "border-zinc-700 bg-zinc-800/80 text-zinc-200 hover:bg-zinc-700/80"
                      }`}
                    >
                      {workflowCreateImportedDraft ? "Abort" : "Cancel"}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void handleCreateWorkflow();
                      }}
                      disabled={workflowActionBusy}
                      className="h-8 rounded border border-cyan-600/70 bg-cyan-600/20 px-3 text-xs text-cyan-100 transition-colors hover:bg-cyan-600/30 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {workflowActionBusy ? "Creating..." : "Create workflow"}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        <div className="flex-1 overflow-hidden">
          {centerView === "workflow" ? (
            <div className="h-full flex flex-col">
              <div className="relative flex-1 overflow-hidden">
                <Suspense fallback={<PanelLoading />}>
                  {WorkflowView && (
                    <WorkflowView
                      workflow={workflowDetail}
                      daemonStatus={workflowDaemonStatus}
                      selectedTaskId={selectedWorkflowTaskId}
                      latestBoundSessionMessage={
                        workflowLatestSessionPreview.sessionId ===
                        workflowComposerSessionId
                          ? workflowLatestSessionPreview.message
                          : null
                      }
                      latestBoundSessionMessageLoading={
                        workflowLatestSessionPreviewLoading
                      }
                      loading={workflowDetailLoading || loadingWorkflows}
                      error={workflowDetailError}
                      logData={workflowLog}
                      logLoading={workflowLogLoading}
                      logError={workflowLogError}
                      actionBusy={workflowActionBusy}
                      actionLabel={workflowActionLabel}
                      actionResultLabel={workflowActionResultLabel}
                      actionResultOutput={workflowActionResultOutput}
                      stopAllHint={workflowStopHint}
                      onChatInSession={() => {
                        void handleChatInWorkflowSession();
                      }}
                      onStopAllWorkflowProcesses={() => {
                        if (!selectedWorkflowKey) {
                          return;
                        }
                        void handleWorkflowAction(
                          "Stopping workflow processes...",
                          async () => {
                            if (isGeneratingForWorkflowComposer) {
                              await handleStopWorkflowComposerConversation();
                            }
                            const result =
                              await stopWorkflowProcessesRequest(
                                selectedWorkflowKey,
                              );
                            setWorkflowStopHint(
                              formatWorkflowStopHint(result.output),
                            );
                            return result;
                          },
                        );
                      }}
                      onOpenSession={(sessionId) => {
                        handleSelectSession(sessionId);
                      }}
                      onSelectTask={setSelectedWorkflowTaskId}
                      onLaunchTask={(taskId) => {
                        if (!selectedWorkflowKey) {
                          return;
                        }
                        setSelectedWorkflowTaskId(taskId);
                        void handleWorkflowAction("Launching task...", () =>
                          launchWorkflowTaskRequest(
                            selectedWorkflowKey,
                            taskId,
                          ),
                        );
                      }}
                      onLoadLog={(scope, taskId) => {
                        if (taskId) {
                          setSelectedWorkflowTaskId(taskId);
                        }
                        void handleLoadWorkflowLog(scope, taskId);
                      }}
                      onStartDaemon={() => {
                        void handleWorkflowAction("Starting daemon...", () =>
                          startWorkflowDaemonRequest(),
                        );
                      }}
                      onStopDaemon={() => {
                        setShowWorkflowDangerConfirm({
                          action: "daemon-stop",
                          title: "Stop codex-deck-flow daemon?",
                          message:
                            "This stops the shared codex-deck-flow daemon for the current CODEX_HOME.",
                          onConfirm: () => {
                            void handleWorkflowAction(
                              "Stopping daemon...",
                              () => stopWorkflowDaemonRequest(),
                            );
                          },
                        });
                      }}
                      onSendControlMessage={(input) => {
                        if (!selectedWorkflowKey) {
                          return;
                        }
                        void handleWorkflowAction(
                          "Sending control message...",
                          () =>
                            sendWorkflowControlMessageRequest(
                              selectedWorkflowKey,
                              input,
                            ),
                        );
                      }}
                      onFilePathLinkClick={handleFilePathLinkClick}
                    />
                  )}
                </Suspense>
                {isGeneratingForWorkflowComposer && (
                  <div className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex items-end justify-between gap-3 px-3">
                    <div className="inline-flex items-center gap-2 rounded border border-zinc-700/55 bg-zinc-900/72 px-2.5 py-1.5 text-sm text-zinc-200 shadow-lg">
                      <span className="thinking-dot" />
                      <span className="thinking-label">Chatting...</span>
                    </div>
                  </div>
                )}
              </div>
              {selectedWorkflowSummary || workflowDetail
                ? renderComposerFooter({
                    sessionId: workflowComposerSessionId,
                    draftResetKey: selectedWorkflowKey ?? undefined,
                    history: workflowComposerSessionId
                      ? (messageHistoryBySession[workflowComposerSessionId] ??
                        [])
                      : [],
                    slashCommands: workflowComposerSlashCommands,
                    isGeneratingForSession: isGeneratingForWorkflowComposer,
                    isSendingLocked: isWorkflowComposerLocked,
                    sendingMessage,
                    stoppingTurn,
                    idlePrimaryActionLabel: workflowComposerSessionId
                      ? undefined
                      : "Init",
                    idlePrimaryActionBusy: workflowActionBusy,
                    idlePrimaryActionBusyLabel: "Initializing...",
                    allowIdlePrimaryActionWithoutContent:
                      !workflowComposerSessionId,
                    onIdlePrimaryAction: workflowComposerSessionId
                      ? null
                      : handleWorkflowComposerInit,
                    onSendMessage: handleWorkflowComposerSendMessage,
                    onRunSlashCommand: handleRunSlashCommand,
                    onStopConversation: handleStopWorkflowComposerConversation,
                  })
                : null}
            </div>
          ) : centerView === "terminal" ? (
            <div className="h-full min-h-0 flex flex-col">
              <div className="relative flex min-h-0 flex-1 flex-col">
                {selectedTerminalId && TerminalView ? (
                  <div className="min-h-0 flex-1">
                    <Suspense fallback={<PanelLoading />}>
                      <TerminalView
                        terminalId={selectedTerminalId}
                        resolvedTheme={resolvedTheme}
                        boundSessionId={terminalComposerSessionId}
                        embeddedMessages={
                          terminalEmbeddedMessages.sessionId ===
                          terminalComposerSessionId
                            ? terminalEmbeddedMessageCards
                            : []
                        }
                        embeddedMessagesLoading={
                          terminalEmbeddedMessagesLoading
                        }
                        chatBusy={terminalBindingBusy}
                        fullPage={conversationViewMode}
                        onFullPageChange={setConversationViewMode}
                        onChatInSession={() => {
                          void handleChatInTerminalSession();
                        }}
                        onFilePathLinkClick={handleFilePathLinkClick}
                        onApproveAiTerminalStep={handleApproveAiTerminalStep}
                        onRejectAiTerminalStep={handleRejectAiTerminalStep}
                      />
                    </Suspense>
                  </div>
                ) : (
                  <div className="flex h-full items-center justify-center text-sm text-zinc-500">
                    No active terminal selected.
                  </div>
                )}
                {isGeneratingForTerminalComposer && (
                  <div
                    data-conversation-chrome
                    className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex items-end justify-between gap-3 px-3"
                  >
                    <div className="inline-flex items-center gap-2 rounded border border-zinc-700/55 bg-zinc-900/72 px-2.5 py-1.5 text-sm text-zinc-200 shadow-lg">
                      <span className="thinking-dot" />
                      <span className="thinking-label">Chatting...</span>
                    </div>
                    {showFixDangling && (
                      <div className="pointer-events-auto flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            handleFixDangling();
                          }}
                          disabled={fixingDangling}
                          className="rounded border border-amber-600/50 bg-amber-700/12 px-2.5 py-1 text-[11px] text-amber-200 shadow-lg transition-colors hover:bg-amber-700/24 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {fixingDangling ? "Fixing..." : "Fix dangling"}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
              {selectedTerminalData
                ? renderComposerFooter({
                    sessionId: terminalComposerSessionId,
                    draftResetKey: selectedTerminalId ?? undefined,
                    history: terminalComposerSessionId
                      ? (messageHistoryBySession[terminalComposerSessionId] ??
                        [])
                      : [],
                    slashCommands: sessionSlashCommands,
                    isGeneratingForSession: isGeneratingForTerminalComposer,
                    isSendingLocked: isTerminalComposerLocked,
                    sendingMessage,
                    stoppingTurn,
                    idlePrimaryActionLabel: terminalComposerSessionId
                      ? "Continue"
                      : "Init",
                    idlePrimaryActionBusy: terminalComposerSessionId
                      ? sendingMessage
                      : terminalBindingBusy,
                    idlePrimaryActionBusyLabel: terminalComposerSessionId
                      ? "Sending..."
                      : "Initializing...",
                    allowIdlePrimaryActionWithoutContent: true,
                    idlePrimaryActionOnlyWithoutContent: Boolean(
                      terminalComposerSessionId,
                    ),
                    onIdlePrimaryAction: terminalComposerSessionId
                      ? handleTerminalComposerContinue
                      : handleTerminalComposerInit,
                    onSendMessage: handleTerminalComposerSendMessage,
                    onRunSlashCommand: handleRunSlashCommand,
                    onStopConversation: handleStopTerminalComposerConversation,
                  })
                : null}
            </div>
          ) : selectedSession ? (
            <div className="h-full flex flex-col">
              {apiReady && sideChatParentId && (
                <SideChatTabs
                  key={`${selectedCodexHomeId}:${sideChatParentId}`}
                  parentId={sideChatParentId}
                  activeId={selectedSession}
                  sessions={sideChatSessions}
                  onSelect={selectSideChat}
                  onStart={async () => {
                    try {
                      await createSideChat(sideChatParentId);
                    } catch (error) {
                      setInteractionError(
                        error instanceof Error ? error.message : String(error),
                      );
                    }
                  }}
                  onDelete={(id, thread) => {
                    if (thread) upsertSessionFromThreadSummary(thread);
                    handleRequestDeleteSession(id);
                  }}
                />
              )}
              <ConversationCanvas
                viewMode={conversationViewMode}
                onViewModeChange={setConversationViewMode}
              >
                <SessionView
                  // A new instance per session: memoized callbacks keep the
                  // render that made them, so a reused instance would keep
                  // every earlier session's messages alive.
                  key={selectedSession}
                  ref={sessionViewRef}
                  sessionId={selectedSession}
                  projectPath={selectedSessionData?.project ?? null}
                  pendingUserMessages={selectedSessionPendingUserMessages}
                  pluginHookWait={getPluginHookWaitForSession(selectedSession)}
                  onForceSendPendingUserMessage={forceSendPendingUserMessage}
                  onCancelPendingUserMessage={cancelPendingUserMessage}
                  onEditPendingUserMessage={editPendingUserMessage}
                  onMovePendingUserMessage={movePendingUserMessage}
                  turnActive={isGeneratingForSelectedSession}
                  onAnswerAsyncQuestion={handleAnswerAsyncQuestion}
                  railCollapsedByDefault={railCollapsedByDefault}
                  conversationSearchOpen={conversationSearchOpen}
                  conversationSearchQuery={conversationSearchQuery}
                  workflowShortcut={
                    workflowEnabled && selectedSessionWorkflowShortcut
                      ? {
                          label: selectedSessionWorkflowShortcut.label,
                          title: selectedSessionWorkflowShortcut.title,
                          onClick: handleOpenWorkflowForSession,
                        }
                      : null
                  }
                  diffGuideShortcut={
                    diffGuidesBySession[selectedSession]
                      ? {
                          label:
                            diffGuidesBySession[selectedSession].status ===
                            "ready"
                              ? "Diff guide"
                              : diffGuidesBySession[selectedSession].status ===
                                    "generating" ||
                                  diffGuidesBySession[selectedSession]
                                    .status === "starting"
                                ? "Diff guide · generating…"
                                : "Diff guide · unavailable",
                          title: "Open this session's Git diff guide",
                          onClick: () =>
                            setDiffGuideViewerSessionId(selectedSession),
                        }
                      : null
                  }
                  originSessionShortcut={
                    selectedSessionOriginId
                      ? {
                          label: "Origin session",
                          title:
                            "Open the session this conversation was started from",
                          onClick: () =>
                            handleSelectSession(selectedSessionOriginId),
                        }
                      : null
                  }
                  terminalShortcut={
                    terminalEnabled && selectedSessionTerminalShortcut
                      ? {
                          label: selectedSessionTerminalShortcut.label,
                          title: selectedSessionTerminalShortcut.title,
                          onClick: handleOpenTerminalForSession,
                        }
                      : null
                  }
                  latestButtonBottomOffsetPx={
                    isGeneratingForSelectedSession && showFixDangling
                      ? 56
                      : undefined
                  }
                  turnError={selectedSessionTurnError}
                  onPlanAction={handlePlanProposalAction}
                  onFilePathLinkClick={handleFilePathLinkClick}
                  onMessageHistoryChange={handleMessageHistoryChange}
                  onConversationActivity={handleConversationActivity}
                  onConversationSearchStatusChange={setConversationSearchStatus}
                  onStreamConnect={handleStreamConnect}
                  aiTerminalTerminalId={
                    selectedSessionTerminalRole?.terminalId ?? null
                  }
                  onApproveAiTerminalStep={handleApproveAiTerminalStep}
                  onRejectAiTerminalStep={handleRejectAiTerminalStep}
                  turnActionsRunning={isGeneratingForSelectedSession}
                  onTurnAction={handleTurnAction}
                  renderTurnEnd={renderTurnEnd}
                />
                {/* The conversation shows the turn working; this corner
                    keeps only a retry notice and Fix dangling. */}
                {isGeneratingForSelectedSession &&
                  (selectedSessionConnectionFailureNotice?.willRetry ||
                    showFixDangling) && (
                    <div
                      data-conversation-chrome
                      className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex items-end justify-between gap-3 px-3"
                    >
                      {selectedSessionConnectionFailureNotice?.willRetry ? (
                        <div className="inline-flex max-w-[min(20rem,calc(100%-7rem))] items-center gap-2 rounded border border-amber-500/45 bg-amber-950/82 px-2.5 py-1.5 text-sm text-amber-100 shadow-lg">
                          <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-amber-300" />
                          <span className="truncate">
                            {selectedSessionConnectionFailureNotice.message}
                          </span>
                        </div>
                      ) : (
                        <span />
                      )}
                      {showFixDangling && (
                        <div className="pointer-events-auto flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              handleFixDangling();
                            }}
                            disabled={fixingDangling}
                            className="rounded border border-amber-600/50 bg-amber-700/12 px-2.5 py-1 text-[11px] text-amber-200 shadow-lg transition-colors hover:bg-amber-700/24 disabled:cursor-not-allowed disabled:opacity-60"
                          >
                            {fixingDangling ? "Fixing..." : "Fix dangling"}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
              </ConversationCanvas>

              {renderComposerFooter({
                sessionId: selectedSession,
                audioInput: selectedSessionAudioInput,
                history: messageHistoryBySession[selectedSession] ?? [],
                slashCommands: sessionSlashCommands,
                isGeneratingForSession: isGeneratingForSelectedSession,
                isSendingLocked,
                sendingMessage,
                stoppingTurn,
                onSendMessage: handleSendMessage,
                onQueueMessage: handleQueueMessage,
                onInterruptAndSend: handleInterruptAndSendMessage,
                onRunSlashCommand: handleRunSlashCommand,
                onStopConversation: handleStopConversation,
                composerDisabledReason:
                  selectedThreadSummary?.canAcceptDirectInput === false
                    ? "This sub-agent is controlled by its parent. Direct input is disabled."
                    : null,
                heldElsewhere: selectedThreadWriter.heldElsewhere
                  ? {
                      retrying: selectedThreadWriter.retrying,
                      retryError: selectedThreadWriter.retryError,
                      onRetry: () => void selectedThreadWriter.retry(),
                    }
                  : null,
              })}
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
        {deckContext && (
          <DeckSlot name="session.footer" context={deckContext} />
        )}
      </main>
    </>
  );
  const rightPackageContext = deckContext && {
    ...deckContext,
    threadId:
      rightPaneTarget?.kind === "session" ? rightPaneTarget.sessionId : null,
    cwd:
      rightPaneTarget?.kind === "workflow-project"
        ? rightPaneTarget.projectPath
        : (rightPaneSessionData?.project ?? null),
  };
  return (
    <PluginRegistryProvider registry={pluginRegistry}>
      <div
        className="app-viewport-height app-viewport-safe-area flex bg-zinc-950 text-zinc-100"
        data-conversation-view-mode={conversationViewMode || undefined}
      >
        {workspace}
        {!nonCodexOrigin &&
          rightLayout &&
          rightLayout.source !== "builtin" &&
          rightPackageContext && (
            <PackagePane
              side="right"
              layout={rightLayout}
              title={pluginDisplayName(rightLayout.pluginId)}
              context={rightPackageContext}
              collapsed={diffPaneCollapsed}
              width={rightPaneWidth}
              onToggle={() => setDiffPaneCollapsed(true)}
              onBrowse={openDeckPlugins}
              onCreate={() => createPanePlugin("right")}
              onResize={handleRightPaneResizeStart}
            />
          )}
        {RightPane && (
          <RightPane
            entries={rightEntries}
            homeId={selectedCodexHomeId}
            onBrowsePlugins={openDeckPlugins}
            onCreatePlugin={
              nonCodexOrigin ? undefined : () => createPanePlugin("right")
            }
            runtimeScopeKey={selectedCodexHomeId}
            connectionMode={connectionMode}
            collapsed={diffPaneCollapsed}
            fileLinkOpenVersion={fileLinkOpenVersion}
            isMobilePhone={isMobilePhone}
            mode={selectedPaneMode}
            sessionId={
              nonCodexOrigin && !selectedAgentOrigin ? null : rightPaneSessionId
            }
            threadId={
              rightPaneTarget?.kind === "session"
                ? rightPaneTarget.sessionId
                : chatThreadId
            }
            width={rightPaneWidth}
            loading={loadingSessionDiff}
            error={sessionDiffError}
            diffData={sessionDiff}
            fileTreeNodesData={sessionFileTreeNodes}
            fileTreeLoadingMore={sessionFileTreeLoadingMore}
            fileContent={sessionFileContent}
            fileContentLoading={loadingSessionFileContent}
            fileContentError={sessionFileContentError}
            fileContentPage={selectedFileContentPage}
            selectedFilePath={selectedDiffFilePath}
            targetLineNumber={selectedFileTargetLine}
            terminalRuns={terminalRuns}
            terminalRunsLoading={loadingTerminalRuns}
            terminalRunsError={terminalRunsError}
            selectedTerminalRunId={selectedTerminalRunId}
            terminalRunOutput={terminalRunOutput}
            terminalRunOutputLoading={loadingTerminalRunOutput}
            terminalRunOutputError={terminalRunOutputError}
            hooksData={sessionHooks}
            hooksLoading={loadingSessionHooks}
            hooksError={sessionHooksError}
            selectedHookKey={selectedHookKey}
            updatingHookKey={updatingHookKey}
            skillsData={sessionSkills}
            onSecondaryModeChange={setSecondaryPaneMode}
            skillsLoading={loadingSessionSkills}
            skillsError={sessionSkillsError}
            selectedSkillPath={selectedSkillPath}
            updatingSkillPath={updatingSkillPath}
            onToggleCollapsed={() =>
              setDiffPaneCollapsed((current) => !current)
            }
            onResizeStart={handleRightPaneResizeStart}
            onChangeMode={handleChangePaneMode}
            onSelectFilePath={handleSelectDiffFilePath}
            onOpenFileTreeDirectory={handleOpenFileTreeDirectory}
            onLoadMoreFileTreeNodes={handleLoadMoreFileTreeNodes}
            onRefreshFiles={handleRefreshFiles}
            onChangeFileContentPage={handleChangeFileContentPage}
            onSelectTerminalRun={setSelectedTerminalRunId}
            onRefreshTerminalRuns={handleRefreshTerminalRuns}
            onSelectHookKey={setSelectedHookKey}
            onToggleHookEnabled={handleToggleHookEnabled}
            onTrustHook={handleTrustHook}
            onTrustAllHooks={handleTrustAllHooks}
            onRefreshHooks={handleRefreshHooks}
            onSelectSkillPath={setSelectedSkillPath}
            onToggleSkillEnabled={handleToggleSkillEnabled}
            onRefreshSkills={handleRefreshSkills}
            agentThreads={agentThreads}
            agentThreadsLoading={loadingAgentThreads}
            agentThreadsError={agentThreadsError}
            onRefreshAgentThreads={refreshRightPaneAgentThreads}
            onOpenAgentThread={(threadId) => handleSelectSession(threadId)}
            workspacePath={
              rightPaneTarget?.kind === "session"
                ? rightPaneSessionData?.project
                : rightPaneTarget?.kind === "workflow-project"
                  ? rightPaneTarget.projectPath
                  : null
            }
            workflowKey={
              rightPaneTarget?.kind === "workflow-project"
                ? rightPaneTarget.workflowKey
                : null
            }
          />
        )}
        {isTouchResizeOverlayVisible && (
          <div
            className="fixed inset-0 z-[70] touch-none"
            onPointerMove={handleTouchResizeOverlayPointerMove}
            onPointerUp={handleTouchResizeOverlayPointerUp}
            onPointerCancel={handleTouchResizeOverlayPointerCancel}
          />
        )}
        <Suspense fallback={null}>{settingsModal}</Suspense>
        {pluginDialog && (
          <NativeDialog
            title={pluginDialogEntry?.title ?? "Plugins"}
            onClose={closePluginDialog}
          >
            {nonCodexOrigin ? (
              <Suspense fallback={<p role="status">Loading plugins...</p>}>
                <DeckPluginsDirectory homeId={MAIN_CODEX_HOME_ID} />
              </Suspense>
            ) : pluginDialogEntry && deckContext ? (
              <PluginMount
                key={`${selectedCodexHomeId}:${pluginDialogEntry.key}`}
                piece={pluginDialogEntry.component}
                props={{
                  context: deckContext,
                  args: pluginDialog.args,
                  active: true,
                  close: closePluginDialog,
                }}
                isolation={pluginDialogEntry.isolation}
                pluginId={pluginDialogEntry.pluginId}
              />
            ) : (
              <p role="status" className="text-sm text-zinc-400">
                Loading plugins...
              </p>
            )}
          </NativeDialog>
        )}
        <PluginToastHost />
        {!nonCodexOrigin && (
          <>
            <PetPicker
              open={showPetPicker}
              pets={pets}
              currentPetId={currentPetId}
              loading={loadingPets}
              error={petsError}
              onClose={() => setShowPetPicker(false)}
              onSelect={(petId) => {
                void selectPet(petId);
              }}
            />
            <PetCompanion
              pet={activePet}
              onClose={() => {
                void selectPet("disabled");
              }}
            />
          </>
        )}
      </div>
    </PluginRegistryProvider>
  );
}
