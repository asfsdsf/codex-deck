import { PluginHookWaitingBanner } from "../shell-parts";
import {
  useEffect,
  useState,
  useRef,
  useCallback,
  memo,
  useMemo,
  useLayoutEffect,
  useImperativeHandle,
  forwardRef,
  Fragment,
} from "react";
import { recordPerformance } from "../../builtin-plugins/performance/performance";
import type { SessionSearchTarget } from "../../builtin-plugins/sessions/types";
import type { MouseEvent, ReactNode, UIEvent } from "react";
import {
  defaultRangeExtractor,
  useVirtualizer,
  type Virtualizer,
} from "@tanstack/react-virtual";
import type {
  ConversationMessage,
  CodexApprovalRequest,
  CodexApprovalResponsePayload,
  CodexUserInputRequest,
  CodexUserInputResponsePayload,
} from "@codex-deck/api";
import MessageBlock, { type PlanProposalAction } from "./message-block";
import { useConversationHome } from "./conversation-canvas";
import { type PluginHookWaitBannerProps } from "./deck-plugin-contributions";
import { PendingElicitations } from "./pending-elicitations";
import { PendingUserInputRequests } from "./pending-user-input-requests";
import { PendingApprovalRequests } from "./pending-approval-requests";
import { AutoReviewActivity } from "./auto-review";
import { UserInputResizeContainer } from "./user-input-textarea";
import {
  buildAsyncUserInputMessage,
  buildUserInputResponsePayload,
  getAsyncUserInputState,
  getUnattachedUserInputRequests,
  isMessageUserInputRequest,
  isUserInputQuestionAnswered,
  isUserInputToolName,
} from "../user-input";
import ScrollToBottomButton from "./scroll-to-bottom-button";
import TurnErrorCard, { type TurnErrorCardProps } from "./turn-error-card";
import {
  findTurnErrorAnchorIndex,
  isTurnErrorInTranscript,
} from "../turn-error-notice";
import ConversationPager from "./conversation-pager";
import ConversationNavigator from "./conversation-navigator";
import ConversationMessageHover from "./conversation-message-hover";
import { getConversationHoverMetadata } from "../conversation-hover-metadata";
import { useConversationHoverSettings } from "../hooks/use-conversation-hover-settings";
import {
  editConversationMessage as editConversationHistoryMessage,
  listCodexApprovalRequests,
  listCodexUserInputRequests,
  respondCodexApprovalRequest,
  respondCodexUserInputRequest,
  subscribeConversationStream,
  type ConversationStreamPhase,
} from "../api";
import { usePageVisibility } from "../hooks/use-page-visibility";
import { useRendererEntries } from "../plugin-host/react";
import {
  clampPage,
  formatLocalTimestamp,
  localTimeZoneFormatter,
  getTotalPages,
  parseResolvedUserInputAnswers,
  sanitizeText,
  USER_INPUT_OTHER_OPTION_LABEL,
  type UserInputAnswerDraft,
} from "../utils";
import { normalizeToolUse } from "../tool-use-normalization";
import { ChevronRight } from "lucide-react";
import {
  getCollapsedViewportLine,
  getDefaultRunActivity,
  getDefaultRunSummary,
  getViewportMessageGroup,
  type DefaultRunSummary,
  type ViewportTextTone,
} from "../message-viewport-groups";
import { buildDefaultRuns, formatRunElapsed } from "../default-message-runs";
import { mergeDisplayConversationMessages } from "../conversation-message-merge";
import { computeRailScrollDelta } from "../rail-scroll-utils";
import { shouldToggleCollapsedSegmentFromContentClick } from "../segment-toggle-click";
import {
  countConversationSearchMatches,
  findConversationSearchAnchor,
  getConversationSearchMatchIndex,
  getConversationSearchTotal,
  normalizeConversationSearchQuery,
  resolveConversationSearchPosition,
  stepConversationSearchPosition,
  type ConversationSearchDirection,
  type ConversationSearchPosition,
} from "../conversation-search";
import {
  buildConversationSearchUnits,
  type ConversationSearchUnit,
} from "../conversation-search-units";
import {
  clearConversationSearchHighlights,
  collectConversationSearchMessageRoots,
  createConversationSearchRange,
  createConversationSearchScanCache,
  scanConversationSearchUnit,
  setConversationSearchHighlights,
  type ConversationSearchDomMatch,
} from "../conversation-search-dom";
import { isVisibleConversationMessage } from "../../api/conversation-pagination";
import {
  deriveAiTerminalStepStatesByMessageKey,
  extractConversationMessageText,
  getAiTerminalMessageKey,
  parseAiTerminalMessage,
  type AiTerminalStepDirective,
} from "../ai-terminal";
import { CollapsedViewportSummary } from "./collapsed-viewport-summary";
import type { PendingUserMessage } from "../pending-user-messages";
import { STEERED_MESSAGE_CAPTION } from "../running-turn-send";
import QueuedMessageActions from "./queued-message-actions";
import { mergePendingConversationMessages } from "../pending-conversation-messages";
import { getCompletedTaskAnswers } from "../task-answer";
import { TaskAnswerActions } from "./task-answer-actions";
import { getTurnEndAnchors, type TurnEndAnchor } from "../turn-end-anchors";
import {
  collectTurnPrompts,
  getMessageTurnRole,
  latestTurnId,
  messageTurnId,
  type ConversationTurnAction,
} from "../conversation-turn-actions";
import {
  captureConversationScrollAnchor,
  getTopVisibleMessageNumber,
  restoreConversationScrollAnchor,
  type ConversationScrollAnchor,
} from "../conversation-scroll-position";

const SCROLL_THRESHOLD_PX = 1;
const USER_INPUT_POLL_INTERVAL_MS = 1200;
const APPROVAL_POLL_INTERVAL_MS = 1200;
const MESSAGES_PER_PAGE = 100;

type SearchDirection = ConversationSearchDirection;

export interface SessionSearchStatus {
  totalMatches: number;
  activeMatchIndex: number | null;
}

export interface SessionViewHandle {
  navigateConversationSearchMatch: (direction: SearchDirection) => void;
}

interface PagedMessageEntry {
  entryKey: string;
  page: number;
  visibleIndex: number;
  message: ConversationMessage;
  usesUserInputState: boolean;
  timestampText: string | null;
  timestampAlignment: string;
  group: "default" | "important";
  pendingUserMessage: PendingUserMessage | null;
}

export interface TurnLifecycleEvent {
  type: "task_started" | "task_complete" | "turn_aborted";
  turnId: string | null;
}

type MessageViewportChunk =
  | {
      kind: "important";
      entry: PagedMessageEntry;
    }
  | {
      kind: "turn-error";
      entry: PagedMessageEntry;
    }
  | {
      kind: "default-segment";
      segmentKey: string;
      entries: PagedMessageEntry[];
    };

function getConversationEntryKey(
  message: ConversationMessage,
  visibleIndex: number,
): string {
  return (
    (message.sequence === undefined
      ? undefined
      : `message:${message.sequence}`) ??
    message.uuid ??
    `${visibleIndex}:${message.type}:${message.turnId ?? ""}:${message.timestamp ?? ""}`
  );
}

interface SearchScrollTarget {
  getBoundingClientRect(): DOMRect;
}

function scrollSearchMatchWithinAncestor(
  ancestor: HTMLElement,
  target: SearchScrollTarget,
): void {
  const ancestorRect = ancestor.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();

  if (ancestor.scrollHeight > ancestor.clientHeight) {
    ancestor.scrollTop +=
      targetRect.top -
      ancestorRect.top -
      ancestor.clientHeight / 2 +
      targetRect.height / 2;
  }

  if (ancestor.scrollWidth > ancestor.clientWidth) {
    ancestor.scrollLeft +=
      targetRect.left -
      ancestorRect.left -
      ancestor.clientWidth / 2 +
      targetRect.width / 2;
  }
}

function scrollSearchMatchWithinNestedContainers(
  container: HTMLElement,
  startElement: HTMLElement | null,
  target: SearchScrollTarget,
): void {
  let currentAncestor = startElement;

  while (currentAncestor && currentAncestor !== container) {
    if (
      currentAncestor.scrollHeight > currentAncestor.clientHeight ||
      currentAncestor.scrollWidth > currentAncestor.clientWidth
    ) {
      scrollSearchMatchWithinAncestor(currentAncestor, target);
    }

    currentAncestor = currentAncestor.parentElement;
  }
}

function getCollapsedLineToneClasses(tone: ViewportTextTone): string {
  if (tone === "user") {
    return "text-zinc-200";
  }
  if (tone === "assistant") {
    return "text-zinc-300";
  }
  if (tone === "tool") {
    return "text-zinc-400";
  }
  if (tone === "plan") {
    return "text-zinc-300";
  }
  if (tone === "goal") {
    return "text-emerald-200";
  }
  return "text-rose-200";
}

interface SessionViewProps {
  sessionId: string;
  /** Present a structured message inline without modifying the transcript. */
  presentMessage?: (
    message: ConversationMessage,
  ) => { message: ConversationMessage; after: ReactNode } | undefined;
  /**
   * A transcript supplied by a chat provider's or agent's own subscription.
   * It may begin past the first message while earlier ones load, when its
   * messages carry `messageNumber` and `suppliedTotalMessages` is given.
   */
  suppliedMessages?: ConversationMessage[];
  /** How many messages the supplied transcript shows in all (its pager). */
  suppliedTotalMessages?: number;
  suppliedHoverSettings?: ReturnType<typeof useConversationHoverSettings>;
  projectPath?: string | null;
  pendingUserMessages?: PendingUserMessage[];
  /**
   * Approval requests supplied by a non-Codex session (an agent over ACP),
   * shown where Codex's own show; answers go to `onRespondSuppliedApproval`.
   */
  suppliedApprovalRequests?: CodexApprovalRequest[];
  onRespondSuppliedApproval?: (
    request: CodexApprovalRequest,
    response: CodexApprovalResponsePayload,
  ) => Promise<void>;
  pluginHookWait?: Omit<PluginHookWaitBannerProps, "variant"> | null;
  /** The latest Codex turn error, placed after its turn in the transcript. */
  turnError?:
    | (Omit<TurnErrorCardProps, "messageInTranscript"> & {
        turnId?: string | null;
      })
    | null;
  onForceSendPendingUserMessage?: (
    sessionId: string,
    pendingId: string,
  ) => Promise<boolean>;
  onCancelPendingUserMessage?: (sessionId: string, pendingId: string) => void;
  /** Edit a shared-queue message's text. */
  onEditPendingUserMessage?: (
    sessionId: string,
    pendingId: string,
    text: string,
  ) => Promise<boolean>;
  /** Move a shared-queue message within the server queue. */
  onMovePendingUserMessage?: (
    sessionId: string,
    pendingId: string,
    direction: "up" | "down",
  ) => void;
  /** A turn is running for this session (queued items wait for it). */
  turnActive?: boolean;
  onAnswerAsyncQuestion?: (sessionId: string, text: string) => Promise<boolean>;
  railCollapsedByDefault?: boolean;
  latestButtonBottomOffsetPx?: number;
  conversationSearchOpen?: boolean;
  conversationSearchQuery?: string;
  conversationSearchTarget?: SessionSearchTarget;
  workflowShortcut?: {
    label: string;
    title?: string;
    onClick: () => void;
  } | null;
  terminalShortcut?: {
    label: string;
    title?: string;
    onClick: () => void;
  } | null;
  diffGuideShortcut?: {
    label: string;
    title?: string;
    onClick: () => void;
  } | null;
  originSessionShortcut?: {
    label: string;
    title?: string;
    onClick: () => void;
  } | null;
  onPlanAction?: (
    sessionId: string,
    action: PlanProposalAction,
    markdown: string,
  ) => Promise<boolean>;
  onFilePathLinkClick?: (href: string) => boolean;
  onMessageHistoryChange?: (
    sessionId: string,
    history: string[],
    confirmedUserMessageCount: number,
  ) => void;
  onConversationActivity?: (
    sessionId: string,
    details?: {
      hasVisibleMessageIncrease: boolean;
      phase: ConversationStreamPhase;
      done: boolean;
      turnLifecycleEvents?: TurnLifecycleEvent[];
    },
  ) => void;
  onConversationSearchStatusChange?: (status: SessionSearchStatus) => void;
  onStreamConnect?: (sessionId: string) => void;
  aiTerminalTerminalId?: string | null;
  onApproveAiTerminalStep?: (input: {
    sessionId: string;
    terminalId: string;
    messageKey: string;
    clientId?: string;
    step: AiTerminalStepDirective;
  }) => Promise<boolean>;
  onRejectAiTerminalStep?: (input: {
    sessionId: string;
    terminalId: string;
    messageKey: string;
    step: AiTerminalStepDirective;
    reason: string;
  }) => Promise<boolean>;
  /** Whether the session has a running turn, which limits history actions. */
  turnActionsRunning?: boolean;
  /** Enables per-message fork/rewind actions for messages with turn IDs. */
  onTurnAction?: (
    sessionId: string,
    message: ConversationMessage,
    action: ConversationTurnAction,
  ) => void;
  /** Content after the last message of each ended turn (the `session.turn-end` slot). */
  renderTurnEnd?: (turn: TurnEndAnchor) => ReactNode;
  /** Pause live streaming and polling while covered by another main-area view. */
  paused?: boolean;
}

function areUserInputRequestsEqual(
  previous: CodexUserInputRequest[],
  next: CodexUserInputRequest[],
): boolean {
  if (previous === next) {
    return true;
  }
  if (previous.length !== next.length) {
    return false;
  }

  for (let requestIndex = 0; requestIndex < previous.length; requestIndex++) {
    const left = previous[requestIndex];
    const right = next[requestIndex];

    if (
      left.requestId !== right.requestId ||
      left.threadId !== right.threadId ||
      left.turnId !== right.turnId ||
      left.itemId !== right.itemId ||
      left.isBlocking !== right.isBlocking ||
      left.questions.length !== right.questions.length
    ) {
      return false;
    }

    for (
      let questionIndex = 0;
      questionIndex < left.questions.length;
      questionIndex++
    ) {
      const leftQuestion = left.questions[questionIndex];
      const rightQuestion = right.questions[questionIndex];

      if (
        leftQuestion.id !== rightQuestion.id ||
        leftQuestion.header !== rightQuestion.header ||
        leftQuestion.question !== rightQuestion.question ||
        leftQuestion.isOther !== rightQuestion.isOther ||
        leftQuestion.isSecret !== rightQuestion.isSecret ||
        leftQuestion.options.length !== rightQuestion.options.length
      ) {
        return false;
      }

      for (
        let optionIndex = 0;
        optionIndex < leftQuestion.options.length;
        optionIndex++
      ) {
        const leftOption = leftQuestion.options[optionIndex];
        const rightOption = rightQuestion.options[optionIndex];
        if (
          leftOption.label !== rightOption.label ||
          leftOption.description !== rightOption.description
        ) {
          return false;
        }
      }
    }
  }

  return true;
}

function pruneSelectedAnswers(
  previous: Record<string, Record<string, UserInputAnswerDraft>>,
  activeIds: Set<string>,
): Record<string, Record<string, UserInputAnswerDraft>> {
  let removedAny = false;
  const next: Record<string, Record<string, UserInputAnswerDraft>> = {};

  for (const [requestId, answers] of Object.entries(previous)) {
    if (activeIds.has(requestId)) {
      next[requestId] = answers;
      continue;
    }
    removedAny = true;
  }

  return removedAny ? next : previous;
}

function pruneSubmittingIds(
  previous: string[],
  activeIds: Set<string>,
): string[] {
  if (previous.length === 0) {
    return previous;
  }

  let removedAny = false;
  const next = previous.filter((requestId) => {
    const keep = activeIds.has(requestId);
    if (!keep) {
      removedAny = true;
    }
    return keep;
  });

  return removedAny ? next : previous;
}

function messageUsesUserInputState(message: ConversationMessage): boolean {
  const content = message.message?.content;
  if (!Array.isArray(content)) {
    return false;
  }

  return content.some(
    (block) =>
      block.type === "tool_use" &&
      typeof block.name === "string" &&
      isUserInputToolName(block.name),
  );
}

function buildPendingApprovalByItemId(
  pendingApprovalRequests: readonly CodexApprovalRequest[],
): Map<string, CodexApprovalRequest> {
  const next = new Map<string, CodexApprovalRequest>();

  for (const request of pendingApprovalRequests) {
    if (request.kind === "humanCommand") continue;
    const itemId = request.itemId.trim();
    if (!itemId) {
      continue;
    }

    next.set(itemId, request);
  }

  return next;
}

/** How long a running run has been going, ticking on its own. */
function RunElapsed({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <span className="shrink-0 tabular-nums text-zinc-500">
      {formatRunElapsed(now - startedAt)}
    </span>
  );
}

function messageHasPendingExecApproval(
  message: ConversationMessage,
  pendingApprovalByItemId: ReadonlyMap<string, CodexApprovalRequest>,
): boolean {
  const content = message.message?.content;
  if (!Array.isArray(content)) {
    return false;
  }

  return content.some((block) => {
    if (block.type !== "tool_use" || typeof block.name !== "string") {
      return false;
    }

    if (block.name.toLowerCase() !== "exec_command") {
      return false;
    }

    const blockId = typeof block.id === "string" ? block.id.trim() : "";
    if (!blockId) {
      return false;
    }

    return pendingApprovalByItemId.has(blockId);
  });
}

export function getDefaultSegmentFooterEntry<T>(
  runEntries: readonly T[],
  chunkEntries: readonly T[],
  runFolded: boolean,
): T | undefined {
  return runFolded
    ? runEntries[runEntries.length - 1]
    : chunkEntries[chunkEntries.length - 1];
}

export function shouldAutoForceBlockModeForMessages(
  messages: readonly ConversationMessage[],
  pendingApprovalRequests: readonly CodexApprovalRequest[],
): boolean {
  if (messages.length === 0 || pendingApprovalRequests.length === 0) {
    return false;
  }

  const pendingApprovalByItemId = buildPendingApprovalByItemId(
    pendingApprovalRequests,
  );
  if (pendingApprovalByItemId.size === 0) {
    return false;
  }

  return messages.some((message) =>
    messageHasPendingExecApproval(message, pendingApprovalByItemId),
  );
}

export function getConversationActivityDetails(
  newMessages: ConversationMessage[],
  phase: ConversationStreamPhase,
  insertion: "append" | "prepend" = "append",
): {
  hasVisibleMessageIncrease: boolean;
  turnLifecycleEvents?: TurnLifecycleEvent[];
} {
  const isLiveAppend = phase === "incremental" && insertion === "append";
  const turnLifecycleEvents = isLiveAppend
    ? newMessages
        .filter(
          (message) =>
            message.type === "task_started" ||
            message.type === "task_complete" ||
            message.type === "turn_aborted",
        )
        .map((message) => ({
          type: message.type as TurnLifecycleEvent["type"],
          turnId: message.turnId ?? null,
        }))
    : [];

  const visibleMessageCount = newMessages.filter(
    isVisibleConversationMessage,
  ).length;

  return {
    hasVisibleMessageIncrease: isLiveAppend && visibleMessageCount > 0,
    turnLifecycleEvents:
      turnLifecycleEvents.length > 0 ? turnLifecycleEvents : undefined,
  };
}

/** Text for input recall, and the count including image-only prompts. */
function extractUserInputHistory(
  messages: ConversationMessage[],
  codexBootstrap: boolean,
) {
  // A Codex transcript starting with two user messages has an AGENTS.md
  // bootstrap message before the first prompt. Agent transcripts do not.
  let skipFirstUser = false;
  if (codexBootstrap) {
    let firstIsUser = false;
    for (const { type } of messages) {
      if (type === "task_started" || type === "task_complete") continue;
      if (type !== "user") break;
      if (firstIsUser) {
        skipFirstUser = true;
        break;
      }
      firstIsUser = true;
    }
  }

  const history: string[] = [];
  let confirmedUserMessageCount = 0;
  for (const message of messages) {
    if (message.type !== "user") continue;
    if (skipFirstUser) {
      skipFirstUser = false;
      continue;
    }
    confirmedUserMessageCount++;
    const text = extractConversationMessageText(message);
    if (text) history.push(text);
  }
  return { history, confirmedUserMessageCount };
}

const SessionView = memo(
  forwardRef<SessionViewHandle, SessionViewProps>(
    function SessionView(props, ref) {
      const {
        sessionId,
        projectPath,
        pendingUserMessages = [],
        pluginHookWait = null,
        turnError = null,
        onForceSendPendingUserMessage,
        onCancelPendingUserMessage,
        onEditPendingUserMessage,
        onMovePendingUserMessage,
        turnActive = false,
        onAnswerAsyncQuestion,
        railCollapsedByDefault = false,
        latestButtonBottomOffsetPx,
        conversationSearchOpen = false,
        conversationSearchQuery = "",
        conversationSearchTarget,
        workflowShortcut = null,
        terminalShortcut = null,
        diffGuideShortcut = null,
        originSessionShortcut = null,
        onPlanAction,
        onFilePathLinkClick,
        onMessageHistoryChange,
        onConversationActivity,
        onConversationSearchStatusChange,
        onStreamConnect,
        aiTerminalTerminalId = null,
        onApproveAiTerminalStep,
        onRejectAiTerminalStep,
        turnActionsRunning = false,
        onTurnAction,
        renderTurnEnd,
        presentMessage,
        paused = false,
      } = props;

      const [streamMessages, setMessages] = useState<ConversationMessage[]>([]);
      const messages = props.suppliedMessages ?? streamMessages;
      const isCodexSession = props.suppliedMessages === undefined;
      const embeddedHomeId = useConversationHome();
      const [elicitationRevision, setElicitationRevision] = useState(0);
      const [pendingUserInputRequests, setPendingUserInputRequests] = useState<
        CodexUserInputRequest[]
      >([]);
      const [userInputErrors, setUserInputErrors] = useState<
        Record<string, string>
      >({});
      const [polledApprovalRequests, setPendingApprovalRequests] = useState<
        CodexApprovalRequest[]
      >([]);
      const pendingApprovalRequests =
        props.suppliedApprovalRequests ?? polledApprovalRequests;
      const onRespondSuppliedApprovalRef = useRef(
        props.onRespondSuppliedApproval,
      );
      onRespondSuppliedApprovalRef.current = props.onRespondSuppliedApproval;
      const [approvalErrors, setApprovalErrors] = useState<
        Record<string, string>
      >({});
      const [selectedUserInputAnswers, setSelectedUserInputAnswers] = useState<
        Record<string, Record<string, UserInputAnswerDraft>>
      >({});
      const [submittingUserInputRequestIds, setSubmittingUserInputRequestIds] =
        useState<string[]>([]);
      const asyncUserInputState = useMemo(
        () => getAsyncUserInputState(messages, sessionId, pendingUserMessages),
        [messages, sessionId, pendingUserMessages],
      );
      const answerableUserInputRequests = useMemo(() => {
        const liveItemIds = new Set(
          pendingUserInputRequests.map((request) => request.itemId),
        );
        return [
          ...pendingUserInputRequests,
          ...(onAnswerAsyncQuestion
            ? asyncUserInputState.requests.filter(
                (request) =>
                  !liveItemIds.has(request.itemId) &&
                  !asyncUserInputState.resolvedAnswersByItemId.has(
                    request.itemId,
                  ),
              )
            : []),
        ];
      }, [
        pendingUserInputRequests,
        asyncUserInputState,
        onAnswerAsyncQuestion,
      ]);
      const [submittingApprovalRequestIds, setSubmittingApprovalRequestIds] =
        useState<string[]>([]);
      const sharedQueuePendingIds = useMemo(
        () =>
          pendingUserMessages
            .filter((entry) => entry.sharedQueueId)
            .map((entry) => entry.pendingId),
        [pendingUserMessages],
      );
      const [forceSendingPendingId, setForceSendingPendingId] = useState<
        string | null
      >(null);
      const [streamLoading, setLoading] = useState(true);
      const loading = isCodexSession && streamLoading;
      const loadingSince = useRef<number | null>(null);
      const receivedAt = useRef<number | null>(null);
      useLayoutEffect(() => {
        if (loading || receivedAt.current === null) return;
        const now = performance.now();
        recordPerformance("render", now - receivedAt.current);
        receivedAt.current = null;
        if (loadingSince.current !== null) {
          recordPerformance("conversation", now - loadingSince.current);
          loadingSince.current = null;
        }
      }, [loading, streamMessages]);
      const [autoScroll, setAutoScrollState] = useState(true);
      const [initialTailPage, setInitialTailPage] = useState<number | null>(
        null,
      );
      const [resizingAnswer, setResizingAnswer] = useState(false);
      const answerResizeCleanupRef = useRef<(() => void) | null>(null);
      const answerResizeAnchorRef = useRef<(() => void) | null>(null);
      const answerResizeSpaceCleanupRef = useRef<(() => void) | null>(null);
      const [currentPage, setCurrentPage] = useState(1);
      const [messageJumpTarget, setMessageJumpTarget] = useState<number | null>(
        null,
      );
      const messageJumpToStartRef = useRef(false);
      const [searchPosition, setSearchPosition] =
        useState<ConversationSearchPosition | null>(null);
      // Bumped when a rendered unit's match count differs from what we knew.
      const [searchDomRevision, setSearchDomRevision] = useState(0);
      // Bumped for every navigation, even one that keeps the same match.
      const [searchFollowRequest, setSearchFollowRequest] = useState(0);
      const [collapsedDefaultSegmentKeys, setCollapsedDefaultSegmentKeys] =
        useState<Record<string, boolean>>({});
      // Runs of default messages are folded under their summary line until
      // the reader unfolds them.
      const [unfoldedRunKeys, setUnfoldedRunKeys] = useState<
        Record<string, true>
      >({});
      const pendingApprovalByItemId = useMemo(
        () => buildPendingApprovalByItemId(pendingApprovalRequests),
        [pendingApprovalRequests],
      );
      const isPageVisible = usePageVisibility();
      const isStreamActive = isPageVisible && !paused;
      const isStreamActiveRef = useRef(isStreamActive);
      isStreamActiveRef.current = isStreamActive;
      const containerRef = useRef<HTMLDivElement>(null);
      const subscribedHoverSettings = useConversationHoverSettings(
        !props.suppliedHoverSettings,
      );
      const hoverSettings =
        props.suppliedHoverSettings ?? subscribedHoverSettings;
      const contentRef = useRef<HTMLDivElement>(null);
      const pendingUserInputRef = useRef<HTMLDivElement>(null);
      const pagesRef = useRef<HTMLDivElement>(null);
      const pageVirtualizerRef = useRef<Virtualizer<
        HTMLDivElement,
        HTMLDivElement
      > | null>(null);
      const [pagesScrollMargin, setPagesScrollMargin] = useState(0);
      const offsetRef = useRef(0);
      const historyStartSequenceRef = useRef<number | undefined>(undefined);
      const conversationFileIdRef = useRef<string | undefined>(undefined);
      const [streamMessageCount, setServerMessageCount] = useState<
        number | undefined
      >(undefined);
      const serverMessageCount = isCodexSession
        ? streamMessageCount
        : props.suppliedTotalMessages;
      const serverMessageCountRef = useRef<number | undefined>(undefined);
      const isScrollingProgrammaticallyRef = useRef(false);
      const readingAnchorRef = useRef<ConversationScrollAnchor | null>(null);
      const readingScrollTopRef = useRef(0);
      const programmaticScrollTopRef = useRef<number | null>(null);
      const streamCleanupRef = useRef<(() => void) | null>(null);
      const lastEventAtRef = useRef(0);
      const mountedRef = useRef(true);
      const messagesRef = useRef<ConversationMessage[]>([]);
      const submittingRequestIdsRef = useRef<Set<string>>(new Set());
      const onConversationActivityRef = useRef(onConversationActivity);
      const onMessageHistoryChangeRef = useRef(onMessageHistoryChange);
      const onStreamConnectRef = useRef(onStreamConnect);
      const totalPagesRef = useRef(1);
      const autoScrollRef = useRef(autoScroll);
      const setAutoScroll = useCallback((enabled: boolean) => {
        autoScrollRef.current = enabled;
        setAutoScrollState(enabled);
      }, []);
      const remoteBootstrapInProgressRef = useRef(false);
      const refreshUserInputRequestsRef = useRef<() => void>(() => {});
      const userInputPollInFlightRef = useRef(false);
      const userInputPollRerunRequestedRef = useRef(false);
      const approvalPollInFlightRef = useRef(false);
      const approvalGenerationRef = useRef(0);
      const approvalPollRerunRequestedRef = useRef(false);
      const submittingApprovalRequestIdsRef = useRef<Set<string>>(new Set());
      const railButtonRefsRef = useRef<Map<string, HTMLButtonElement>>(
        new Map(),
      );
      const collapsedDefaultSegmentKeysRef = useRef<Record<string, boolean>>(
        {},
      );
      const railAlignmentEpochRef = useRef(0);
      const railCollapsedByDefaultRef = useRef(railCollapsedByDefault);
      const onConversationSearchStatusChangeRef = useRef(
        onConversationSearchStatusChange,
      );
      const shouldFollowActiveSearchMatchRef = useRef(false);
      // Matches are counted per unit (message part). A unit's rendered count
      // replaces the data estimate once it has been seen fully rendered, and
      // is kept while its page is unmounted so the total stays stable.
      const searchDomCountsRef = useRef<{
        query: string;
        counts: Map<string, { text: string; count: number }>;
      }>({ query: "", counts: new Map() });
      const searchDomMatchesRef = useRef<
        Map<string, ConversationSearchDomMatch[]>
      >(new Map());
      const searchViewRef = useRef<{
        query: string;
        units: ConversationSearchUnit[];
        unitsByKey: Map<string, ConversationSearchUnit>;
        counts: { key: string; count: number; messageNumber: number }[];
        position: ConversationSearchPosition | null;
      }>({
        query: "",
        units: [],
        unitsByKey: new Map(),
        counts: [],
        position: null,
      });
      const searchDirectionRef = useRef<SearchDirection>("next");
      const searchIndexRef = useRef<number | null>(null);
      // Whether the active match was scrolled to since it became active.
      const searchRevealedRef = useRef(false);
      const searchAnchorQueryRef = useRef("");
      const followedTarget = useRef<SessionSearchTarget | undefined>(undefined);
      const searchFollowIncompleteRef = useRef<{
        key: string | null;
        ready: boolean;
      }>({ key: null, ready: false });
      const searchHighlightOwnerRef = useRef(
        `session-view:${Math.random().toString(36).slice(2)}`,
      );

      useEffect(() => {
        onConversationActivityRef.current = onConversationActivity;
        onMessageHistoryChangeRef.current = onMessageHistoryChange;
        onConversationSearchStatusChangeRef.current =
          onConversationSearchStatusChange;
        onStreamConnectRef.current = onStreamConnect;
      }, [
        onConversationActivity,
        onConversationSearchStatusChange,
        onMessageHistoryChange,
        onStreamConnect,
      ]);

      useEffect(() => {
        collapsedDefaultSegmentKeysRef.current = collapsedDefaultSegmentKeys;
      }, [collapsedDefaultSegmentKeys]);

      const appendDisplayMessages = useCallback(
        (
          displayMessages: ConversationMessage[],
          options?: {
            phase?: ConversationStreamPhase;
            done?: boolean;
            insertion?: "append" | "prepend";
            totalMessages?: number;
          },
        ) => {
          const phase = options?.phase ?? "incremental";
          const insertion = options?.insertion ?? "append";
          const previousMessages = messagesRef.current;
          const nextMessages = mergeDisplayConversationMessages(
            previousMessages,
            displayMessages,
            insertion,
          );

          if (nextMessages !== previousMessages) {
            messagesRef.current = nextMessages;
            setMessages(nextMessages);
          }

          if (options?.totalMessages !== undefined) {
            const previousCount = serverMessageCountRef.current;
            const nextCount = Math.max(
              options.totalMessages,
              previousCount ?? 0,
            );
            serverMessageCountRef.current = nextCount;
            setServerMessageCount(nextCount);
            const previousPages = getTotalPages(
              previousCount ?? 0,
              MESSAGES_PER_PAGE,
            );
            const nextPages = getTotalPages(nextCount, MESSAGES_PER_PAGE);
            if (previousCount === undefined && nextPages > 1) {
              setInitialTailPage(nextPages);
            }
            // Select the final page in the same render as its first messages.
            setCurrentPage((page) =>
              autoScrollRef.current &&
              (phase === "bootstrap" || page >= previousPages)
                ? nextPages
                : page,
            );
          }

          if (phase === "bootstrap" && options?.done) {
            remoteBootstrapInProgressRef.current = false;
            if (autoScrollRef.current && options?.totalMessages === undefined) {
              const nextVisibleCount = nextMessages.filter(
                isVisibleConversationMessage,
              ).length;
              setCurrentPage(
                getTotalPages(nextVisibleCount, MESSAGES_PER_PAGE),
              );
            }
          }
        },
        [],
      );

      const connect = useCallback(() => {
        if (!isCodexSession || !mountedRef.current) {
          return;
        }

        if (streamCleanupRef.current) {
          streamCleanupRef.current();
          streamCleanupRef.current = null;
        }

        if (
          !isStreamActiveRef.current ||
          (typeof document !== "undefined" &&
            document.visibilityState !== "visible")
        ) {
          return;
        }

        if (offsetRef.current === 0) loadingSince.current = performance.now();
        receivedAt.current = null;
        remoteBootstrapInProgressRef.current = offsetRef.current === 0;
        lastEventAtRef.current = Date.now();
        onStreamConnectRef.current?.(sessionId);

        streamCleanupRef.current = subscribeConversationStream(
          sessionId,
          {
            onMessages: (newMessages, batch) => {
              receivedAt.current = performance.now();
              lastEventAtRef.current = Date.now();
              const phase = batch?.phase ?? "incremental";
              if (batch && Number.isFinite(batch.nextOffset)) {
                offsetRef.current = batch.nextOffset;
              }
              if (batch?.historyStartSequence !== undefined) {
                historyStartSequenceRef.current = batch.historyStartSequence;
              }
              if (batch?.fileId) {
                conversationFileIdRef.current = batch.fileId;
              }

              onConversationActivityRef.current?.(sessionId, {
                ...getConversationActivityDetails(
                  newMessages,
                  phase,
                  batch?.insertion ?? "append",
                ),
                phase,
                done: batch?.done ?? true,
              });

              setLoading(false);
              appendDisplayMessages(newMessages, {
                phase,
                done: batch?.done,
                insertion: batch?.insertion,
                totalMessages: batch?.totalMessages,
              });
            },
            onHeartbeat: () => {
              lastEventAtRef.current = Date.now();
              setLoading(false);
            },
            onReset: () => {
              offsetRef.current = 0;
              historyStartSequenceRef.current = undefined;
              conversationFileIdRef.current = undefined;
              serverMessageCountRef.current = undefined;
              setServerMessageCount(undefined);

              messagesRef.current = [];
              setMessages([]);
              setLoading(true);
            },
            onError: () => {
              if (messagesRef.current.length > 0) {
                setLoading(false);
              }
            },
          },
          {
            homeId: embeddedHomeId,
            onCodexAppServerEvent: embeddedHomeId
              ? undefined
              : (event) => {
                  if (event.type === "elicitation_requests_changed")
                    setElicitationRevision((current) => current + 1);
                  if (event.type === "approval_requests_changed")
                    refreshApprovalRequestsRef.current();
                  if (event.type === "user_input_requests_changed") {
                    refreshUserInputRequestsRef.current();
                  }
                },
            initialOffset: offsetRef.current,
            initialHistoryStartSequence: historyStartSequenceRef.current,
            initialFileId: conversationFileIdRef.current,
          },
        );
      }, [appendDisplayMessages, sessionId, isCodexSession, embeddedHomeId]);

      const handleEditMessage = useCallback(
        async (message: ConversationMessage, text: string) => {
          const editId = message.editId?.trim() ?? "";
          const expectedText = message.editText ?? "";
          if (!editId || !expectedText) {
            throw new Error("This message is no longer editable.");
          }

          await editConversationHistoryMessage(
            sessionId,
            editId,
            expectedText,
            text,
            embeddedHomeId,
          );
          if (!mountedRef.current) {
            return;
          }

          streamCleanupRef.current?.();
          streamCleanupRef.current = null;
          offsetRef.current = 0;
          historyStartSequenceRef.current = undefined;
          conversationFileIdRef.current = undefined;
          serverMessageCountRef.current = undefined;
          setServerMessageCount(undefined);

          messagesRef.current = [];
          setMessages([]);
          setLoading(true);
          connect();
        },
        [connect, sessionId, embeddedHomeId],
      );

      useEffect(() => {
        mountedRef.current = true;
        railAlignmentEpochRef.current += 1;
        setLoading(true);
        setAutoScroll(true);
        setInitialTailPage(null);
        readingAnchorRef.current = null;
        programmaticScrollTopRef.current = null;

        messagesRef.current = [];
        setMessages([]);
        setPendingUserInputRequests([]);
        setUserInputErrors({});
        setPendingApprovalRequests([]);
        setApprovalErrors({});
        setSelectedUserInputAnswers({});
        setSubmittingUserInputRequestIds([]);
        setSubmittingApprovalRequestIds([]);
        setCollapsedDefaultSegmentKeys({});
        setUnfoldedRunKeys({});
        setCurrentPage(1);
        setMessageJumpTarget(null);
        setSearchPosition(null);
        submittingRequestIdsRef.current.clear();
        offsetRef.current = 0;
        historyStartSequenceRef.current = undefined;
        conversationFileIdRef.current = undefined;
        serverMessageCountRef.current = undefined;
        setServerMessageCount(undefined);
        totalPagesRef.current = 1;
        remoteBootstrapInProgressRef.current = false;
        userInputPollInFlightRef.current = false;
        userInputPollRerunRequestedRef.current = false;
        approvalPollInFlightRef.current = false;
        approvalGenerationRef.current += 1;
        approvalPollRerunRequestedRef.current = false;
        submittingApprovalRequestIdsRef.current.clear();
        railButtonRefsRef.current.clear();
        collapsedDefaultSegmentKeysRef.current = {};
        isScrollingProgrammaticallyRef.current = false;
        shouldFollowActiveSearchMatchRef.current = false;
        searchRevealedRef.current = false;
        searchIndexRef.current = null;
        searchAnchorQueryRef.current = "";
        followedTarget.current = undefined;
        searchDomCountsRef.current = { query: "", counts: new Map() };
        searchDomMatchesRef.current = new Map();
        if (containerRef.current) {
          containerRef.current.style.overflowAnchor = "none";
        }

        connect();

        return () => {
          mountedRef.current = false;
          if (streamCleanupRef.current) {
            streamCleanupRef.current();
            streamCleanupRef.current = null;
          }
        };
      }, [connect]);

      useEffect(() => {
        if (!mountedRef.current) {
          return;
        }

        if (!isStreamActive) {
          if (streamCleanupRef.current) {
            streamCleanupRef.current();
            streamCleanupRef.current = null;
          }
          return;
        }

        if (streamCleanupRef.current) {
          return;
        }
        connect();
      }, [connect, isStreamActive]);

      useEffect(() => {
        if (!isCodexSession || !isStreamActive) {
          return;
        }

        const reconnectIfNeeded = () => {
          if (!mountedRef.current || !isStreamActiveRef.current) {
            return;
          }
          if (
            typeof document !== "undefined" &&
            document.visibilityState !== "visible"
          ) {
            return;
          }

          const current = streamCleanupRef.current;
          const now = Date.now();
          const staleThresholdMs = 45000;
          if (!current || now - lastEventAtRef.current > staleThresholdMs) {
            connect();
          }
        };

        const interval = setInterval(reconnectIfNeeded, 15000);
        if (typeof window !== "undefined") {
          window.addEventListener("focus", reconnectIfNeeded);
          window.addEventListener("pageshow", reconnectIfNeeded);
          window.addEventListener("online", reconnectIfNeeded);
        }

        return () => {
          clearInterval(interval);
          if (typeof window !== "undefined") {
            window.removeEventListener("focus", reconnectIfNeeded);
            window.removeEventListener("pageshow", reconnectIfNeeded);
            window.removeEventListener("online", reconnectIfNeeded);
          }
        };
      }, [connect, isStreamActive, isCodexSession]);

      const pollPendingUserInputRequests = useCallback(async () => {
        if (userInputPollInFlightRef.current) {
          userInputPollRerunRequestedRef.current = true;
          return;
        }
        userInputPollInFlightRef.current = true;
        try {
          const requests = await listCodexUserInputRequests(
            sessionId,
            embeddedHomeId,
          );
          if (!mountedRef.current) {
            return;
          }

          setPendingUserInputRequests((previous) =>
            areUserInputRequestsEqual(previous, requests) ? previous : requests,
          );
          const activeIds = new Set(
            [
              ...requests,
              ...getAsyncUserInputState(messagesRef.current, sessionId)
                .requests,
            ].map((request) => request.requestId),
          );
          setUserInputErrors((previous) => {
            if (Object.keys(previous).every((id) => activeIds.has(id)))
              return previous;
            return Object.fromEntries(
              Object.entries(previous).filter(([id]) => activeIds.has(id)),
            );
          });

          setSelectedUserInputAnswers((previous) =>
            pruneSelectedAnswers(previous, activeIds),
          );

          setSubmittingUserInputRequestIds((previous) =>
            pruneSubmittingIds(previous, activeIds),
          );
          const nextSubmittingRequestIds = new Set(
            [...submittingRequestIdsRef.current].filter((requestId) =>
              activeIds.has(requestId),
            ),
          );
          if (
            nextSubmittingRequestIds.size !==
            submittingRequestIdsRef.current.size
          ) {
            submittingRequestIdsRef.current = nextSubmittingRequestIds;
          }
        } catch {
          // Keep UI state as-is on transient polling failures.
        } finally {
          userInputPollInFlightRef.current = false;
          if (
            userInputPollRerunRequestedRef.current &&
            mountedRef.current &&
            isStreamActive
          ) {
            userInputPollRerunRequestedRef.current = false;
            void pollPendingUserInputRequests();
          } else {
            userInputPollRerunRequestedRef.current = false;
          }
        }
      }, [isStreamActive, sessionId, embeddedHomeId]);

      useEffect(() => {
        refreshUserInputRequestsRef.current = () => {
          void pollPendingUserInputRequests();
        };
      }, [pollPendingUserInputRequests]);

      const refreshApprovalRequestsRef = useRef<() => void>(() => {});
      const pollPendingApprovalRequests = useCallback(async () => {
        if (approvalPollInFlightRef.current) {
          approvalPollRerunRequestedRef.current = true;
          return;
        }

        approvalPollInFlightRef.current = true;
        const generation = approvalGenerationRef.current;
        try {
          const requests = await listCodexApprovalRequests(
            sessionId,
            embeddedHomeId,
          );
          if (
            !mountedRef.current ||
            generation !== approvalGenerationRef.current
          ) {
            return;
          }

          setPendingApprovalRequests((previous) => {
            if (previous.length !== requests.length) {
              return requests;
            }
            for (let index = 0; index < requests.length; index += 1) {
              if (
                JSON.stringify(previous[index]) !==
                JSON.stringify(requests[index])
              ) {
                return requests;
              }
            }
            return previous;
          });

          const activeIds = new Set(
            requests.map((request) => request.requestId),
          );
          setApprovalErrors((previous) => {
            if (Object.keys(previous).every((id) => activeIds.has(id)))
              return previous;
            return Object.fromEntries(
              Object.entries(previous).filter(([id]) => activeIds.has(id)),
            );
          });
          setSubmittingApprovalRequestIds((previous) =>
            pruneSubmittingIds(previous, activeIds),
          );

          const nextSubmittingIds = new Set(
            [...submittingApprovalRequestIdsRef.current].filter((requestId) =>
              activeIds.has(requestId),
            ),
          );
          if (
            nextSubmittingIds.size !==
            submittingApprovalRequestIdsRef.current.size
          ) {
            submittingApprovalRequestIdsRef.current = nextSubmittingIds;
          }
        } catch {
          // Keep UI state as-is on transient polling failures.
        } finally {
          if (generation !== approvalGenerationRef.current) return;
          approvalPollInFlightRef.current = false;
          if (
            approvalPollRerunRequestedRef.current &&
            mountedRef.current &&
            isStreamActive
          ) {
            approvalPollRerunRequestedRef.current = false;
            void pollPendingApprovalRequests();
          } else {
            approvalPollRerunRequestedRef.current = false;
          }
        }
      }, [isStreamActive, sessionId, embeddedHomeId]);

      refreshApprovalRequestsRef.current = () => {
        void pollPendingApprovalRequests();
      };

      useEffect(() => {
        if (!isCodexSession || !isStreamActive) {
          return;
        }

        void pollPendingUserInputRequests();
        const interval = setInterval(() => {
          void pollPendingUserInputRequests();
        }, USER_INPUT_POLL_INTERVAL_MS);
        return () => clearInterval(interval);
      }, [pollPendingUserInputRequests, isStreamActive, isCodexSession]);

      useEffect(() => {
        if (!isCodexSession || !isStreamActive) {
          return;
        }

        void pollPendingApprovalRequests();
        const interval = setInterval(() => {
          void pollPendingApprovalRequests();
        }, APPROVAL_POLL_INTERVAL_MS);
        return () => clearInterval(interval);
      }, [pollPendingApprovalRequests, isStreamActive, isCodexSession]);

      const submitUserInputResponse = useCallback(
        async (
          request: CodexUserInputRequest,
          response: CodexUserInputResponsePayload,
        ) => {
          const requestId = request.requestId;
          if (submittingRequestIdsRef.current.has(requestId)) {
            return;
          }
          submittingRequestIdsRef.current.add(requestId);
          setUserInputErrors((previous) => {
            const next = { ...previous };
            delete next[requestId];
            return next;
          });
          setSubmittingUserInputRequestIds((previous) =>
            previous.includes(requestId) ? previous : [...previous, requestId],
          );

          try {
            if (isMessageUserInputRequest(request)) {
              const sent = await onAnswerAsyncQuestion?.(
                sessionId,
                buildAsyncUserInputMessage(request, response),
              );
              if (!sent) throw new Error("Could not send async answer");
            } else {
              await respondCodexUserInputRequest(
                sessionId,
                requestId,
                response,
                embeddedHomeId,
              );
            }
          } catch {
            setUserInputErrors((previous) => ({
              ...previous,
              [requestId]: "Could not send your answer. Try again.",
            }));
          } finally {
            submittingRequestIdsRef.current.delete(requestId);
            setSubmittingUserInputRequestIds((previous) =>
              previous.filter((id) => id !== requestId),
            );
            void pollPendingUserInputRequests();
          }
        },
        [
          onAnswerAsyncQuestion,
          pollPendingUserInputRequests,
          sessionId,
          embeddedHomeId,
        ],
      );

      const submitApprovalResponse = useCallback(
        async (
          request: CodexApprovalRequest,
          response: CodexApprovalResponsePayload,
        ) => {
          const requestId = request.requestId;
          if (submittingApprovalRequestIdsRef.current.has(requestId)) {
            return;
          }

          const generation = approvalGenerationRef.current;
          submittingApprovalRequestIdsRef.current.add(requestId);
          setApprovalErrors((previous) => {
            const next = { ...previous };
            delete next[requestId];
            return next;
          });
          setSubmittingApprovalRequestIds((previous) =>
            previous.includes(requestId) ? previous : [...previous, requestId],
          );

          try {
            if (onRespondSuppliedApprovalRef.current)
              await onRespondSuppliedApprovalRef.current(request, response);
            else
              await respondCodexApprovalRequest(
                sessionId,
                requestId,
                response,
                embeddedHomeId,
              );
          } catch (error) {
            if (
              mountedRef.current &&
              generation === approvalGenerationRef.current
            ) {
              setApprovalErrors((previous) => ({
                ...previous,
                [requestId]: `Could not send your approval response: ${
                  error instanceof Error ? error.message : String(error)
                }. Try again.`,
              }));
            }
          } finally {
            if (
              !mountedRef.current ||
              generation !== approvalGenerationRef.current
            )
              return;
            submittingApprovalRequestIdsRef.current.delete(requestId);
            setSubmittingApprovalRequestIds((previous) =>
              previous.filter((id) => id !== requestId),
            );
            if (!onRespondSuppliedApprovalRef.current)
              void pollPendingApprovalRequests();
          }
        },
        [pollPendingApprovalRequests, sessionId, embeddedHomeId],
      );

      const handleSelectUserInputOption = useCallback(
        (
          request: CodexUserInputRequest,
          questionId: string,
          optionLabel: string,
        ) => {
          if (!request.requestId || !questionId || !optionLabel) {
            return;
          }

          if (submittingRequestIdsRef.current.has(request.requestId)) {
            return;
          }

          setSelectedUserInputAnswers((previous) => {
            const currentAnswers = previous[request.requestId] ?? {};
            const currentDraft = currentAnswers[questionId] ?? {
              optionLabel: "",
              otherText: "",
            };
            const nextAnswers = {
              ...currentAnswers,
              [questionId]: {
                optionLabel,
                otherText:
                  optionLabel === USER_INPUT_OTHER_OPTION_LABEL
                    ? currentDraft.otherText
                    : "",
              },
            };

            const allAnswered = request.questions.every((question) =>
              isUserInputQuestionAnswered(question, nextAnswers[question.id]),
            );
            const hasOtherSelection = request.questions.some(
              (question) =>
                nextAnswers[question.id]?.optionLabel ===
                USER_INPUT_OTHER_OPTION_LABEL,
            );
            const selectedQuestion = request.questions.find(
              (question) => question.id === questionId,
            );
            const shouldAutoSubmitSingle =
              request.questions.length <= 1 &&
              !(
                !!selectedQuestion &&
                optionLabel === USER_INPUT_OTHER_OPTION_LABEL
              );

            if (shouldAutoSubmitSingle || (allAnswered && !hasOtherSelection)) {
              const payload = buildUserInputResponsePayload(
                request,
                nextAnswers,
              );
              if (Object.keys(payload.answers).length > 0) {
                void submitUserInputResponse(request, payload);
              }
            }

            return {
              ...previous,
              [request.requestId]: nextAnswers,
            };
          });
        },
        [submitUserInputResponse],
      );

      const handleChangeUserInputOtherText = useCallback(
        (request: CodexUserInputRequest, questionId: string, text: string) => {
          if (!request.requestId || !questionId) {
            return;
          }

          if (submittingRequestIdsRef.current.has(request.requestId)) {
            return;
          }

          setSelectedUserInputAnswers((previous) => {
            const currentAnswers = previous[request.requestId] ?? {};
            const currentDraft = currentAnswers[questionId] ?? {
              optionLabel: "",
              otherText: "",
            };

            return {
              ...previous,
              [request.requestId]: {
                ...currentAnswers,
                [questionId]: {
                  ...currentDraft,
                  optionLabel: USER_INPUT_OTHER_OPTION_LABEL,
                  otherText: text,
                },
              },
            };
          });
        },
        [],
      );

      const handleSubmitUserInputAnswers = useCallback(
        (request: CodexUserInputRequest) => {
          if (!request.requestId) {
            return;
          }
          if (submittingRequestIdsRef.current.has(request.requestId)) {
            return;
          }

          const drafts = selectedUserInputAnswers[request.requestId] ?? {};
          if (
            !request.questions.every((question) =>
              isUserInputQuestionAnswered(question, drafts[question.id]),
            )
          )
            return;
          const payload = buildUserInputResponsePayload(request, drafts);
          if (Object.keys(payload.answers).length === 0) {
            return;
          }
          void submitUserInputResponse(request, payload);
        },
        [selectedUserInputAnswers, submitUserInputResponse],
      );

      const scrollToBottom = useCallback(() => {
        if (!containerRef.current || answerResizeCleanupRef.current) {
          return;
        }
        answerResizeSpaceCleanupRef.current?.();
        const tailElement =
          pendingUserInputRef.current?.lastElementChild ??
          pagesRef.current?.lastElementChild;
        const bottomOffset = tailElement
          ? containerRef.current.scrollTop +
            tailElement.getBoundingClientRect().bottom -
            containerRef.current.getBoundingClientRect().top +
            Number.parseFloat(
              getComputedStyle(contentRef.current!).paddingBottom,
            )
          : containerRef.current.scrollHeight;
        const target = Math.max(
          0,
          bottomOffset - containerRef.current.clientHeight,
        );
        if (Math.abs(containerRef.current.scrollTop - target) <= 0.5) return;
        isScrollingProgrammaticallyRef.current = true;
        pageVirtualizerRef.current?.scrollToOffset(target);
        programmaticScrollTopRef.current = containerRef.current.scrollTop;
        requestAnimationFrame(() => {
          isScrollingProgrammaticallyRef.current = false;
        });
      }, []);

      const navigateConversationSearchMatch = useCallback(
        (direction: SearchDirection) => {
          const { counts, position } = searchViewRef.current;
          if (getConversationSearchTotal(counts) === 0) {
            return;
          }

          answerResizeSpaceCleanupRef.current?.();
          setMessageJumpTarget(null);
          setAutoScroll(false);
          // An active match that was never scrolled to (it became active as
          // history loaded, or its message changed) is shown first instead
          // of being skipped.
          const nextPosition =
            position && !searchRevealedRef.current
              ? position
              : stepConversationSearchPosition(counts, position, direction);
          searchDirectionRef.current = direction;
          searchRevealedRef.current = true;
          searchFollowIncompleteRef.current = { key: null, ready: false };
          shouldFollowActiveSearchMatchRef.current = true;
          setSearchPosition(nextPosition);
          setSearchFollowRequest((request) => request + 1);
        },
        [setAutoScroll],
      );

      useImperativeHandle(
        ref,
        () => ({
          navigateConversationSearchMatch,
        }),
        [navigateConversationSearchMatch],
      );

      useEffect(() => {
        if (railCollapsedByDefaultRef.current === railCollapsedByDefault) {
          return;
        }

        railCollapsedByDefaultRef.current = railCollapsedByDefault;
        shouldFollowActiveSearchMatchRef.current = false;
        collapsedDefaultSegmentKeysRef.current = {};
        setCollapsedDefaultSegmentKeys({});
        setMessageJumpTarget(null);
        setCurrentPage(totalPagesRef.current);
        setAutoScroll(true);
        requestAnimationFrame(() => {
          scrollToBottom();
        });
      }, [railCollapsedByDefault, scrollToBottom]);

      const registerRailButtonRef = useCallback(
        (segmentKey: string, node: HTMLButtonElement | null) => {
          if (node) {
            railButtonRefsRef.current.set(segmentKey, node);
          } else {
            railButtonRefsRef.current.delete(segmentKey);
          }
        },
        [],
      );

      const scheduleCollapsedRailAlignment = useCallback(
        (segmentKey: string, pointerY: number | null) => {
          const alignmentEpoch = railAlignmentEpochRef.current;
          requestAnimationFrame(() => {
            if (
              alignmentEpoch !== railAlignmentEpochRef.current ||
              !mountedRef.current
            ) {
              return;
            }

            const container = containerRef.current;
            const railButton = railButtonRefsRef.current.get(segmentKey);
            if (!container || !railButton) {
              return;
            }

            const previousOverflowAnchor = container.style.overflowAnchor;
            container.style.overflowAnchor = "none";
            let didProgrammaticScroll = false;

            const applyAlignmentPass = (): void => {
              if (
                alignmentEpoch !== railAlignmentEpochRef.current ||
                !mountedRef.current
              ) {
                return;
              }

              const currentContainer = containerRef.current;
              const currentRailButton =
                railButtonRefsRef.current.get(segmentKey);
              if (!currentContainer || !currentRailButton) {
                return;
              }

              const containerRect = currentContainer.getBoundingClientRect();
              const railRect = currentRailButton.getBoundingClientRect();
              const delta = computeRailScrollDelta({
                railTop: railRect.top,
                railBottom: railRect.bottom,
                pointerY,
                viewportCenterY: containerRect.top + containerRect.height / 2,
              });
              if (delta === null) {
                return;
              }

              if (!didProgrammaticScroll) {
                isScrollingProgrammaticallyRef.current = true;
                didProgrammaticScroll = true;
              }

              currentContainer.scrollTop -= delta;
              programmaticScrollTopRef.current = currentContainer.scrollTop;
            };

            const finalizeAlignment = () => {
              container.style.overflowAnchor = previousOverflowAnchor;
              if (didProgrammaticScroll) {
                requestAnimationFrame(() => {
                  if (
                    alignmentEpoch === railAlignmentEpochRef.current &&
                    mountedRef.current
                  ) {
                    isScrollingProgrammaticallyRef.current = false;
                  }
                });
              }
            };

            applyAlignmentPass();
            requestAnimationFrame(() => {
              if (
                alignmentEpoch !== railAlignmentEpochRef.current ||
                !mountedRef.current
              ) {
                finalizeAlignment();
                return;
              }
              applyAlignmentPass();
              requestAnimationFrame(() => {
                if (
                  alignmentEpoch !== railAlignmentEpochRef.current ||
                  !mountedRef.current
                ) {
                  finalizeAlignment();
                  return;
                }
                applyAlignmentPass();
                finalizeAlignment();
              });
            });
          });
        },
        [],
      );

      // Capture before the virtualizer's scroll listener can render a new
      // window, so that a user's scroll replaces the previous reading anchor.
      const handleScroll = (event: UIEvent<HTMLDivElement>) => {
        if (event.target !== event.currentTarget) return;
        if (answerResizeAnchorRef.current) {
          answerResizeAnchorRef.current();
          return;
        }
        const container = containerRef.current;
        if (!container || answerResizeCleanupRef.current) {
          return;
        }
        if (
          messageJumpTarget !== null ||
          shouldFollowActiveSearchMatchRef.current
        ) {
          return;
        }

        readingAnchorRef.current = captureConversationScrollAnchor(container);
        readingScrollTopRef.current = container.scrollTop;
        const programmaticScrollTop = programmaticScrollTopRef.current;
        programmaticScrollTopRef.current = null;
        // Navigation can clamp again while pages are measured. While following
        // the bottom, ignore only the offset we wrote so users can scroll away.
        if (
          (programmaticScrollTop !== null &&
            Math.abs(container.scrollTop - programmaticScrollTop) <= 0.5) ||
          (!autoScrollRef.current && isScrollingProgrammaticallyRef.current)
        ) {
          return;
        }

        isScrollingProgrammaticallyRef.current = false;
        const { scrollTop, scrollHeight, clientHeight } = container;
        const isAtBottom =
          scrollHeight - scrollTop - clientHeight <= SCROLL_THRESHOLD_PX;
        setAutoScroll(isAtBottom);
      };

      const handleAnswerResizeStart = useCallback(
        (textarea: HTMLTextAreaElement) => {
          const content = contentRef.current;
          const container = containerRef.current;
          if (!content || !container) return () => {};
          answerResizeCleanupRef.current?.();
          if (!answerResizeSpaceCleanupRef.current) {
            const previousMinHeight = content.style.minHeight;
            answerResizeSpaceCleanupRef.current = () => {
              content.style.minHeight = previousMinHeight;
              answerResizeSpaceCleanupRef.current = null;
            };
          }
          // Retain the scroll range when shrinking, including after release.
          // The next explicit scroll/navigation can reclaim the trailing space.
          content.style.minHeight = `${content.getBoundingClientRect().height}px`;
          const top = textarea.getBoundingClientRect().top;
          const anchor = () => {
            if (!textarea.isConnected) return;
            const delta = textarea.getBoundingClientRect().top - top;
            if (Math.abs(delta) > 0.5) container.scrollTop += delta;
          };
          answerResizeAnchorRef.current = anchor;
          const observer = new ResizeObserver(anchor);
          observer.observe(content);
          if (pagesRef.current) observer.observe(pagesRef.current);
          const virtualizer = pageVirtualizerRef.current;
          // Apply synchronously, before the first height change is measured.
          if (virtualizer)
            virtualizer.shouldAdjustScrollPositionOnItemSizeChange = () =>
              false;
          const finish = () => {
            if (answerResizeCleanupRef.current !== finish) return;
            window.removeEventListener("blur", finish);
            // Flush the final page size while compensation is still disabled.
            for (const page of pagesRef.current?.querySelectorAll<HTMLDivElement>(
              "[data-conversation-page]",
            ) ?? []) {
              virtualizer?.resizeItem(
                Number(page.dataset.index),
                page.offsetHeight,
              );
            }
            anchor();
            observer.disconnect();
            answerResizeAnchorRef.current = null;
            answerResizeCleanupRef.current = null;
            setResizingAnswer(false);
          };
          answerResizeCleanupRef.current = finish;
          window.addEventListener("blur", finish);
          setAutoScroll(false);
          setResizingAnswer(true);
          return finish;
        },
        [],
      );

      useEffect(
        () => () => {
          answerResizeCleanupRef.current?.();
          answerResizeSpaceCleanupRef.current?.();
        },
        [sessionId],
      );

      const {
        resolvedUserInputAnswersByItemId,
        suppressedRequestUserInputResultIds,
        toolMapByCallId,
        toolInputMapByCallId,
        toolTimestampMapByCallId,
      } = useMemo(() => {
        const toolNameByCallId = new Map<string, string>();
        const toolInputByCallId = new Map<string, Record<string, unknown>>();
        const toolTimestampByCallId = new Map<string, string>();
        const resolvedAnswersByItemId = new Map(
          asyncUserInputState.resolvedAnswersByItemId,
        );
        const suppressedResultIds = new Set<string>();

        for (const message of messages) {
          const content = message.message?.content;
          if (!Array.isArray(content)) {
            continue;
          }

          for (const block of content) {
            if (block.type === "tool_use" && block.id && block.name) {
              if (
                block.input &&
                typeof block.input === "object" &&
                !Array.isArray(block.input)
              ) {
                const normalized = normalizeToolUse(
                  block.name,
                  block.input as Record<string, unknown>,
                );
                toolNameByCallId.set(block.id, normalized.name);
                toolInputByCallId.set(block.id, normalized.input);
              } else {
                toolNameByCallId.set(block.id, block.name);
              }
              if (
                typeof block.timestamp === "string" &&
                block.timestamp.trim().length > 0
              ) {
                toolTimestampByCallId.set(block.id, block.timestamp);
              }
              continue;
            }

            if (block.type !== "tool_result" || !block.tool_use_id) {
              continue;
            }

            const toolName = (
              block.name ||
              toolNameByCallId.get(block.tool_use_id) ||
              ""
            ).toLowerCase();
            if (!isUserInputToolName(toolName) || block.is_error === true) {
              continue;
            }

            const parsed = parseResolvedUserInputAnswers(block.content);
            if (!parsed) {
              continue;
            }

            resolvedAnswersByItemId.set(block.tool_use_id, parsed);
            suppressedResultIds.add(block.tool_use_id);
          }
        }

        return {
          resolvedUserInputAnswersByItemId: resolvedAnswersByItemId,
          suppressedRequestUserInputResultIds: suppressedResultIds,
          toolMapByCallId: toolNameByCallId,
          toolInputMapByCallId: toolInputByCallId,
          toolTimestampMapByCallId: toolTimestampByCallId,
        };
      }, [messages, asyncUserInputState]);

      const unattachedUserInputRequests = useMemo(
        () =>
          getUnattachedUserInputRequests(messages, answerableUserInputRequests),
        [messages, answerableUserInputRequests],
      );
      const summary = messages.find((m) => m.type === "summary");
      const displayConversationMessages = useMemo(
        () => mergePendingConversationMessages(messages, pendingUserMessages),
        [messages, pendingUserMessages],
      );
      const visibleConversationMessages = useMemo(
        () =>
          displayConversationMessages.filter((entry) =>
            isVisibleConversationMessage(entry.message),
          ),
        [displayConversationMessages],
      );
      const visibleMessages = useMemo(
        () => visibleConversationMessages.map((entry) => entry.message),
        [visibleConversationMessages],
      );
      const turnErrorMessage = turnError?.message ?? null;
      const turnErrorInTranscript = useMemo(
        () =>
          turnErrorMessage !== null &&
          isTurnErrorInTranscript(messages, turnErrorMessage),
        [messages, turnErrorMessage],
      );
      // Follow the card to the bottom when it appears or its text changes.
      const turnErrorKey = turnError
        ? `${turnError.retrying}:${turnError.message}:${turnError.detail ?? ""}`
        : null;
      const completedTaskAnswers = useMemo(
        () => getCompletedTaskAnswers(messages),
        [messages],
      );
      const turnEndAnchors = useMemo(
        () => (renderTurnEnd ? getTurnEndAnchors(messages) : null),
        [messages, renderTurnEnd !== undefined],
      );
      const visibleMessageEntries = useMemo<PagedMessageEntry[]>(() => {
        let transientCount = 0;
        // Share Intl's native locale data across a history batch while
        // retaining date-specific daylight saving abbreviations.
        const timeZone = localTimeZoneFormatter();
        return visibleConversationMessages.map((displayEntry, visibleIndex) => {
          const { message, pendingUserMessage } = displayEntry;
          if (message.sequence === undefined) transientCount += 1;
          const messageNumber =
            message.messageNumber ??
            (serverMessageCount === undefined
              ? visibleIndex + 1
              : serverMessageCount + transientCount);
          const usesUserInputState = messageUsesUserInputState(message);
          const isLastVisibleMessage =
            visibleIndex === visibleConversationMessages.length - 1;
          const shouldShowTimestamp =
            message.type === "user" ||
            message.type === "system_error" ||
            message.type === "token_limit_notice" ||
            message.type === "turn_aborted" ||
            message.type === "thread_goal" ||
            isLastVisibleMessage;
          const timestampText = shouldShowTimestamp
            ? formatLocalTimestamp(message.timestamp, timeZone)
            : null;
          const timestampAlignment =
            message.type === "user" ? "justify-end pr-2" : "justify-start pl-2";

          return {
            entryKey: getConversationEntryKey(message, visibleIndex),
            page: Math.floor((messageNumber - 1) / MESSAGES_PER_PAGE) + 1,
            visibleIndex: messageNumber - 1,
            message,
            usesUserInputState,
            timestampText,
            timestampAlignment,
            group: getViewportMessageGroup(message),
            pendingUserMessage,
          };
        });
      }, [visibleConversationMessages, serverMessageCount]);
      const turnErrorAnchorEntryKey = useMemo(() => {
        if (!turnError) return null;
        const index = findTurnErrorAnchorIndex(
          visibleMessageEntries.map((entry) => entry.message),
          turnError.turnId,
          turnError.receivedAt,
        );
        return index === null
          ? null
          : (visibleMessageEntries[index]?.entryKey ?? null);
      }, [visibleMessageEntries, turnError]);
      const committedDefaultRunsRef = useRef<{
        sessionId: string;
        runKeyByEntry: Map<string, string>;
      }>({ sessionId, runKeyByEntry: new Map() });
      const defaultRuns = useMemo(
        () =>
          buildDefaultRuns(
            visibleMessageEntries,
            committedDefaultRunsRef.current.sessionId === sessionId
              ? committedDefaultRunsRef.current.runKeyByEntry
              : undefined,
          ),
        [visibleMessageEntries, sessionId],
      );
      useLayoutEffect(() => {
        committedDefaultRunsRef.current = {
          sessionId,
          runKeyByEntry: defaultRuns.runKeyByEntry,
        };
      }, [defaultRuns, sessionId]);
      useEffect(() => {
        setUnfoldedRunKeys((previous) => {
          const kept = Object.keys(previous).filter((key) =>
            defaultRuns.entriesByRun.has(key),
          );
          if (kept.length === Object.keys(previous).length) return previous;
          return Object.fromEntries(kept.map((key) => [key, true as const]));
        });
      }, [defaultRuns]);
      const foldedRunKeys = useMemo(() => {
        const folded = new Set<string>();
        for (const [runKey, entries] of defaultRuns.entriesByRun) {
          if (unfoldedRunKeys[runKey]) continue;
          // An approval waiting in the run keeps it open (its group shows
          // blocks for the same reason).
          if (
            pendingApprovalByItemId.size > 0 &&
            entries.some((entry) =>
              messageHasPendingExecApproval(
                entry.message,
                pendingApprovalByItemId,
              ),
            )
          )
            continue;
          folded.add(runKey);
        }
        return folded;
      }, [defaultRuns, unfoldedRunKeys, pendingApprovalByItemId]);
      /** Unfold the run holding an entry; false when it is not folded. */
      const unfoldRunOfEntry = useCallback(
        (entryKey: string): boolean => {
          const runKey = defaultRuns.runKeyByEntry.get(entryKey);
          if (!runKey || !foldedRunKeys.has(runKey)) return false;
          setUnfoldedRunKeys((previous) => ({ ...previous, [runKey]: true }));
          return true;
        },
        [defaultRuns, foldedRunKeys],
      );
      const toggleRunFold = useCallback((runKey: string) => {
        setUnfoldedRunKeys((previous) => {
          if (!previous[runKey]) return { ...previous, [runKey]: true };
          const next = { ...previous };
          delete next[runKey];
          return next;
        });
      }, []);
      const latestAiTerminalPlanEntryKey = useMemo(() => {
        if (!aiTerminalTerminalId) return null;
        for (
          let index = visibleMessageEntries.length - 1;
          index >= 0;
          index -= 1
        ) {
          const entry = visibleMessageEntries[index];
          const parsed = parseAiTerminalMessage(
            extractConversationMessageText(entry.message),
          );
          if (parsed?.directive.kind === "plan") {
            return entry.entryKey;
          }
        }
        return null;
      }, [visibleMessageEntries, aiTerminalTerminalId]);
      const persistedAiTerminalStepStatesByMessageKey = useMemo(
        () =>
          latestAiTerminalPlanEntryKey !== null
            ? deriveAiTerminalStepStatesByMessageKey(visibleMessageEntries, {
                getMessage: (entry) => entry.message,
                getMessageKey: (entry) =>
                  getAiTerminalMessageKey(entry.message) ?? entry.entryKey,
              })
            : undefined,
        [visibleMessageEntries, latestAiTerminalPlanEntryKey],
      );
      const chatMessages = useMemo(
        () =>
          visibleMessages.filter(
            (m) => m.type === "user" || m.type === "assistant",
          ),
        [visibleMessages],
      );
      const totalMessageCount =
        serverMessageCount === undefined
          ? visibleMessages.length
          : serverMessageCount +
            visibleMessages.filter((message) => message.sequence === undefined)
              .length;
      const totalPages = getTotalPages(totalMessageCount, MESSAGES_PER_PAGE);
      // Follow page growth synchronously; effects run after a stale page could paint.
      const followingLatest =
        autoScroll && currentPage >= totalPagesRef.current;
      const safeCurrentPage = clampPage(
        followingLatest ? totalPages : currentPage,
        totalPages,
      );
      const isLatestPage = safeCurrentPage === totalPages;
      // A freshly opened thread often has many screens of messages on its
      // last page alone. Start there and measure it before rendering another
      // hundred messages. Once the reader browses, keep normal overscan.
      const startAtTail =
        initialTailPage === totalPages &&
        autoScroll &&
        isLatestPage &&
        !conversationSearchOpen;
      const getPageKey = useCallback(
        (index: number) => `${sessionId}:${railCollapsedByDefault}:${index}`,
        [sessionId, railCollapsedByDefault],
      );
      const extractPageRange = useCallback<typeof defaultRangeExtractor>(
        (range) => {
          // As the pages before a jump are measured, the estimated viewport
          // can drift several pages away. Keep the destination and its two
          // neighbors mounted until we can align the actual message.
          if (messageJumpTarget !== null) {
            const index = Math.min(
              Math.floor((messageJumpTarget - 1) / MESSAGES_PER_PAGE),
              range.count - 1,
            );
            return defaultRangeExtractor({
              ...range,
              startIndex: index,
              endIndex: index,
            });
          }
          if (startAtTail && range.count > 1) return [range.count - 1];
          // Estimated offsets may still point at an earlier page while the
          // tail is being measured. Keep its blocks mounted during that gap.
          if (autoScroll && isLatestPage && range.endIndex < range.count - 1) {
            return Array.from(
              { length: Math.min(2, range.count) },
              (_, index) => Math.max(0, range.count - 2) + index,
            );
          }
          return defaultRangeExtractor(range);
        },
        [autoScroll, isLatestPage, messageJumpTarget, startAtTail],
      );
      // After opening, keep every intersecting page plus one on either side.
      // Only numeric height measurements survive after a page is unmounted.
      const pageVirtualizer = useVirtualizer<HTMLDivElement, HTMLDivElement>({
        count: totalMessageCount > 0 ? totalPages : 0,
        getScrollElement: () => containerRef.current,
        getItemKey: getPageKey,
        estimateSize: () =>
          MESSAGES_PER_PAGE * (railCollapsedByDefault ? 24 : 120),
        overscan: 1,
        rangeExtractor: extractPageRange,
        scrollMargin: pagesScrollMargin,
        enabled: !loading,
      });
      // A page can contain both the reading position and growing blocks below
      // it. Compensating for its whole height moves the reader unnecessarily.
      // Restore the top visible message after the page layout commits instead.
      pageVirtualizer.shouldAdjustScrollPositionOnItemSizeChange = () => false;
      useLayoutEffect(() => {
        pageVirtualizerRef.current = pageVirtualizer;
        return () => {
          pageVirtualizerRef.current = null;
        };
      }, [pageVirtualizer]);
      const virtualPages = pageVirtualizer.getVirtualItems();
      const firstCachedPage =
        (virtualPages[0]?.index ?? safeCurrentPage - 1) + 1;
      const lastCachedPage =
        (virtualPages[virtualPages.length - 1]?.index ?? safeCurrentPage - 1) +
        1;
      const firstVisiblePage =
        (pageVirtualizer.range?.startIndex ?? safeCurrentPage - 1) + 1;
      const pagesHeight = pageVirtualizer.getTotalSize();
      useLayoutEffect(() => {
        pageVirtualizer.measure();
      }, [pageVirtualizer, sessionId, railCollapsedByDefault]);
      const pagedMessageEntries = useMemo(
        () =>
          visibleMessageEntries.filter(
            (entry) =>
              entry.page >= firstCachedPage && entry.page <= lastCachedPage,
          ),
        [visibleMessageEntries, firstCachedPage, lastCachedPage],
      );
      const committedMessageChunksRef = useRef<{
        sessionId: string;
        chunks: MessageViewportChunk[];
      }>({ sessionId, chunks: [] });
      const pagedMessageChunks = useMemo<MessageViewportChunk[]>(() => {
        const chunks: MessageViewportChunk[] = [];
        let defaultRun: PagedMessageEntry[] = [];
        const previousSegmentByEntry = new Map<string, string>();
        const retainedSegmentKeys = new Set<string>();
        if (committedMessageChunksRef.current.sessionId === sessionId) {
          for (const chunk of committedMessageChunksRef.current.chunks) {
            if (chunk.kind !== "default-segment") continue;
            for (const entry of chunk.entries) {
              previousSegmentByEntry.set(entry.entryKey, chunk.segmentKey);
            }
          }
        }

        const flushDefaultRun = () => {
          if (defaultRun.length === 0) {
            return;
          }

          const firstEntry = defaultRun[0];
          // A byte-limited history window can begin inside a page/group.
          // Reuse its committed identity when earlier entries arrive, keeping
          // the visible MessageBlocks and their local state mounted.
          const retainedKey = defaultRun
            .map((entry) => previousSegmentByEntry.get(entry.entryKey))
            .find((key) => key !== undefined && !retainedSegmentKeys.has(key));
          const segmentKey = retainedKey ?? `default:${firstEntry.entryKey}`;
          retainedSegmentKeys.add(segmentKey);
          chunks.push({
            kind: "default-segment",
            segmentKey,
            entries: defaultRun,
          });
          defaultRun = [];
        };

        for (const entry of pagedMessageEntries) {
          if (defaultRun.length > 0 && defaultRun[0].page !== entry.page) {
            flushDefaultRun();
          }
          if (entry.group === "default") {
            defaultRun.push(entry);
          } else {
            flushDefaultRun();
            chunks.push({
              kind: "important",
              entry,
            });
          }

          if (entry.entryKey === turnErrorAnchorEntryKey) {
            flushDefaultRun();
            chunks.push({ kind: "turn-error", entry });
          }
        }

        flushDefaultRun();
        return chunks;
      }, [pagedMessageEntries, sessionId, turnErrorAnchorEntryKey]);
      useLayoutEffect(() => {
        committedMessageChunksRef.current = {
          sessionId,
          chunks: pagedMessageChunks,
        };
      }, [pagedMessageChunks, sessionId]);
      const chunksByPage = useMemo(() => {
        const pages = new Map<number, MessageViewportChunk[]>();
        for (const chunk of pagedMessageChunks) {
          const page =
            chunk.kind === "important" || chunk.kind === "turn-error"
              ? chunk.entry.page
              : chunk.entries[0].page;
          const chunks = pages.get(page) ?? [];
          chunks.push(chunk);
          pages.set(page, chunks);
        }
        return pages;
      }, [pagedMessageChunks]);
      const pagedEntrySegmentKeys = useMemo(() => {
        const next = new Map<string, string>();

        for (const chunk of pagedMessageChunks) {
          if (chunk.kind !== "default-segment") {
            continue;
          }

          for (const entry of chunk.entries) {
            next.set(entry.entryKey, chunk.segmentKey);
          }
        }

        return next;
      }, [pagedMessageChunks]);
      // The summary line of each run that starts on a mounted page.
      // The run the turn is working in: the newest message (queued ones
      // aside) is a default one. Its line shows what that message is doing.
      const liveRun = useMemo(() => {
        if (!turnActive) return null;
        let last: PagedMessageEntry | undefined;
        for (
          let index = visibleMessageEntries.length - 1;
          index >= 0;
          index--
        ) {
          if (!visibleMessageEntries[index].pendingUserMessage) {
            last = visibleMessageEntries[index];
            break;
          }
        }
        if (!last || last.group !== "default") return null;
        const runKey = defaultRuns.runKeyByEntry.get(last.entryKey);
        const entries = runKey && defaultRuns.entriesByRun.get(runKey);
        if (!runKey || !entries) return null;
        const startedAt = entries
          .map((entry) => Date.parse(entry.message.timestamp ?? ""))
          .find((time) => Number.isFinite(time));
        return {
          runKey,
          startedAt: startedAt ?? null,
          activity: getDefaultRunActivity(last.message, {
            projectPath,
            toolMapByCallId,
            toolInputMapByCallId,
          }),
        };
      }, [
        turnActive,
        visibleMessageEntries,
        defaultRuns,
        projectPath,
        toolMapByCallId,
        toolInputMapByCallId,
      ]);
      // A run seen running without timestamps counts from when it was seen.
      const liveRunSeenAtRef = useRef<{ runKey: string; at: number } | null>(
        null,
      );
      if (liveRun && liveRunSeenAtRef.current?.runKey !== liveRun.runKey)
        liveRunSeenAtRef.current = { runKey: liveRun.runKey, at: Date.now() };
      const liveRunStartedAt = liveRun
        ? (liveRun.startedAt ?? liveRunSeenAtRef.current?.at ?? Date.now())
        : null;
      // When the turn's newest message is an important one, a "Working" line
      // (the running line's style, nothing to fold) follows it instead. It
      // counts from the turn's request, the newest message of yours.
      const working = useMemo(() => {
        if (!turnActive || liveRun) return null;
        if (pendingUserInputRequests.length > 0) return null;
        let anchor: PagedMessageEntry | undefined;
        let startedAt: number | null = null;
        for (
          let index = visibleMessageEntries.length - 1;
          index >= 0;
          index--
        ) {
          const entry = visibleMessageEntries[index];
          if (entry.pendingUserMessage) continue;
          anchor ??= entry;
          if (entry.message.type === "user") {
            const time = Date.parse(entry.message.timestamp ?? "");
            startedAt = Number.isFinite(time) ? time : null;
            break;
          }
        }
        // Before the request is recorded, only queued messages show.
        anchor ??= visibleMessageEntries[visibleMessageEntries.length - 1];
        return anchor ? { entryKey: anchor.entryKey, startedAt } : null;
      }, [
        turnActive,
        liveRun,
        pendingUserInputRequests.length,
        visibleMessageEntries,
      ]);
      const workingSeenAtRef = useRef<{ entryKey: string; at: number } | null>(
        null,
      );
      if (working && workingSeenAtRef.current?.entryKey !== working.entryKey)
        workingSeenAtRef.current = {
          entryKey: working.entryKey,
          at: Date.now(),
        };
      const workingLine = working ? (
        <div
          role="status"
          className="flex min-w-0 items-center gap-1.5 self-start text-[13px] leading-relaxed text-zinc-400"
        >
          <span aria-hidden="true" className="run-activity-dots shrink-0">
            <span />
            <span />
            <span />
          </span>
          <span className="font-medium text-zinc-200">Working</span>
          <RunElapsed
            startedAt={
              working.startedAt ?? workingSeenAtRef.current?.at ?? Date.now()
            }
          />
        </div>
      ) : null;
      const runSummaries = useMemo(() => {
        const summaries = new Map<string, DefaultRunSummary>();
        for (const chunk of pagedMessageChunks) {
          if (chunk.kind !== "default-segment") continue;
          const firstKey = chunk.entries[0].entryKey;
          const runKey = defaultRuns.runKeyByEntry.get(firstKey);
          const entries = runKey && defaultRuns.entriesByRun.get(runKey);
          if (!runKey || !entries || entries[0].entryKey !== firstKey) continue;
          summaries.set(
            runKey,
            getDefaultRunSummary(
              entries.map((entry) => entry.message),
              { projectPath, toolMapByCallId, toolInputMapByCallId },
            ),
          );
        }
        return summaries;
      }, [
        pagedMessageChunks,
        defaultRuns,
        projectPath,
        toolMapByCallId,
        toolInputMapByCallId,
      ]);
      const jumpToMessage = useCallback(
        (messageNumber: number, alignToStart = false) => {
          readingAnchorRef.current = null;
          answerResizeSpaceCleanupRef.current?.();
          const target = Math.max(
            1,
            Math.min(totalMessageCount, messageNumber),
          );
          const page = Math.floor((target - 1) / MESSAGES_PER_PAGE) + 1;
          shouldFollowActiveSearchMatchRef.current = false;
          setAutoScroll(false);
          setCurrentPage(page);
          messageJumpToStartRef.current = alignToStart;
          setMessageJumpTarget(target);
          if (!chunksByPage.has(page)) {
            pageVirtualizer.scrollToIndex(page - 1, { align: "start" });
            programmaticScrollTopRef.current =
              containerRef.current?.scrollTop ?? null;
          }
        },
        [chunksByPage, pageVirtualizer, totalMessageCount],
      );
      const jumpToLatest = useCallback(() => {
        readingAnchorRef.current = null;
        shouldFollowActiveSearchMatchRef.current = false;
        setMessageJumpTarget(null);
        setCurrentPage(totalPages);
        setAutoScroll(true);
        requestAnimationFrame(scrollToBottom);
      }, [scrollToBottom, totalPages]);
      const agentsBootstrapMessage =
        isCodexSession &&
        chatMessages.length >= 2 &&
        chatMessages[0].type === "user" &&
        chatMessages[1].type === "user"
          ? chatMessages[0]
          : null;
      const navigationItems = useMemo(
        () =>
          visibleMessageEntries
            .filter((entry) => entry.message.type === "user")
            .map((entry) => ({
              messageNumber: entry.visibleIndex + 1,
              preview:
                sanitizeText(extractConversationMessageText(entry.message))
                  .replace(/\s+/g, " ")
                  .trim()
                  .slice(0, 500) || "Image or attachment",
            })),
        [visibleMessageEntries],
      );
      const turnPrompts = useMemo(
        () => collectTurnPrompts(chatMessages, agentsBootstrapMessage),
        [chatMessages, agentsBootstrapMessage],
      );
      const inProgressTurnId = turnActionsRunning
        ? latestTurnId(chatMessages)
        : null;
      const handleTurnAction = useCallback(
        (message: ConversationMessage, action: ConversationTurnAction) =>
          onTurnAction?.(sessionId, message, action),
        [onTurnAction, sessionId],
      );
      const normalizedSearchQuery = conversationSearchOpen
        ? normalizeConversationSearchQuery(conversationSearchQuery)
        : "";
      const conversationSearchUnits = useMemo(
        () =>
          conversationSearchOpen
            ? buildConversationSearchUnits(
                visibleMessageEntries.map((entry) => ({
                  entryKey: entry.entryKey,
                  page: entry.page,
                  messageNumber: entry.visibleIndex + 1,
                  message: entry.message,
                })),
                { suppressedResultIds: suppressedRequestUserInputResultIds },
              )
            : [],
        [
          conversationSearchOpen,
          suppressedRequestUserInputResultIds,
          visibleMessageEntries,
        ],
      );
      const conversationSearchDataCounts = useMemo(
        () =>
          conversationSearchUnits.map((unit) =>
            countConversationSearchMatches(
              unit.foldedText,
              normalizedSearchQuery,
            ),
          ),
        [conversationSearchUnits, normalizedSearchQuery],
      );
      const conversationSearchUnitCounts = useMemo(() => {
        const observed =
          searchDomCountsRef.current.query === normalizedSearchQuery
            ? searchDomCountsRef.current.counts
            : null;
        return conversationSearchUnits.map((unit, index) => {
          const rendered = observed?.get(unit.key);
          return {
            key: unit.key,
            messageNumber: unit.messageNumber,
            count:
              rendered && rendered.text === unit.text
                ? rendered.count
                : conversationSearchDataCounts[index],
          };
        });
        // searchDomRevision marks a change in the rendered counts read above.
      }, [
        conversationSearchUnits,
        conversationSearchDataCounts,
        normalizedSearchQuery,
        searchDomRevision,
      ]);
      const conversationSearchUnitsByKey = useMemo(
        () => new Map(conversationSearchUnits.map((unit) => [unit.key, unit])),
        [conversationSearchUnits],
      );
      const totalSearchMatches = useMemo(
        () => getConversationSearchTotal(conversationSearchUnitCounts),
        [conversationSearchUnitCounts],
      );
      const resolvedSearchPosition = useMemo(
        () =>
          resolveConversationSearchPosition(
            conversationSearchUnitCounts,
            searchPosition,
            {
              direction: searchDirectionRef.current,
              fallbackIndex: searchIndexRef.current,
            },
          ),
        [conversationSearchUnitCounts, searchPosition],
      );
      const activeSearchIndex = getConversationSearchMatchIndex(
        conversationSearchUnitCounts,
        resolvedSearchPosition,
      );
      const activeSearchUnit = resolvedSearchPosition
        ? (conversationSearchUnitsByKey.get(resolvedSearchPosition.unitKey) ??
          null)
        : null;
      const activeSearchEntryKey = activeSearchUnit?.entryKey ?? null;
      const activeSearchBlockIndex = activeSearchUnit?.blockIndex ?? null;
      const activeSearchPage = activeSearchUnit?.page ?? null;
      const handlePlanAction = useCallback(
        (action: PlanProposalAction, markdown: string) =>
          onPlanAction?.(sessionId, action, markdown) ?? Promise.resolve(false),
        [onPlanAction, sessionId],
      );
      const toggleDefaultSegment = useCallback(
        (segmentKey: string, pointerY: number | null) => {
          const currentCollapsed = Object.prototype.hasOwnProperty.call(
            collapsedDefaultSegmentKeysRef.current,
            segmentKey,
          )
            ? collapsedDefaultSegmentKeysRef.current[segmentKey] === true
            : railCollapsedByDefault;
          const nextCollapsed = !currentCollapsed;
          setCollapsedDefaultSegmentKeys((previous) => {
            if (nextCollapsed === railCollapsedByDefault) {
              const next = { ...previous };
              delete next[segmentKey];
              return next;
            }

            return {
              ...previous,
              [segmentKey]: nextCollapsed,
            };
          });

          if (nextCollapsed) {
            scheduleCollapsedRailAlignment(segmentKey, pointerY);
          }
        },
        [railCollapsedByDefault, scheduleCollapsedRailAlignment],
      );
      const expandDefaultSegmentForSearch = useCallback(
        (segmentKey: string) => {
          setCollapsedDefaultSegmentKeys((previous) => {
            const currentCollapsed = Object.prototype.hasOwnProperty.call(
              previous,
              segmentKey,
            )
              ? previous[segmentKey] === true
              : railCollapsedByDefault;

            if (!currentCollapsed) {
              return previous;
            }

            if (railCollapsedByDefault) {
              return {
                ...previous,
                [segmentKey]: false,
              };
            }

            const next = { ...previous };
            delete next[segmentKey];
            return next;
          });
        },
        [railCollapsedByDefault],
      );
      useLayoutEffect(() => {
        if (messageJumpTarget === null) return;
        const container = containerRef.current;
        if (!container) return;
        const pageIndex = Math.floor(
          (messageJumpTarget - 1) / MESSAGES_PER_PAGE,
        );
        // A folded run's line carries its first message's number; unfold
        // the run so the jump lands on the message itself.
        const jumpEntry = pagedMessageEntries.find(
          (entry) => entry.visibleIndex + 1 === messageJumpTarget,
        );
        if (jumpEntry && unfoldRunOfEntry(jumpEntry.entryKey)) return;
        const target = container.querySelector<HTMLElement>(
          `[data-conversation-message="${messageJumpTarget}"]`,
        );
        if (!target) {
          const entry = pagedMessageEntries.find(
            (entry) => entry.visibleIndex + 1 === messageJumpTarget,
          );
          const segmentKey = entry && pagedEntrySegmentKeys.get(entry.entryKey);
          if (segmentKey) expandDefaultSegmentForSearch(segmentKey);
          return;
        }

        for (const page of container.querySelectorAll<HTMLDivElement>(
          "[data-conversation-page]",
        )) {
          // measureElement defers reads during scrolling. The jump must use
          // the committed heights before releasing the pinned range.
          pageVirtualizer.resizeItem(
            Number(page.dataset.index),
            page.offsetHeight,
          );
        }
        const renderedPage = virtualPages.find(
          (page) => page.index === pageIndex,
        );
        const measuredPage = pageVirtualizer
          .getVirtualItems()
          .find((page) => page.index === pageIndex);
        if (
          !renderedPage ||
          !measuredPage ||
          renderedPage.start !== measuredPage.start ||
          renderedPage.size !== measuredPage.size
        ) {
          return;
        }

        const targetTop =
          container.scrollTop +
          target.getBoundingClientRect().top -
          container.getBoundingClientRect().top -
          container.clientTop;
        // Stop at the natural bottom instead of adding space below the final message.
        const maxScrollTop = Math.max(
          0,
          container.scrollHeight - container.clientHeight,
        );
        isScrollingProgrammaticallyRef.current = true;
        pageVirtualizer.scrollToOffset(
          messageJumpTarget >= totalMessageCount &&
            !messageJumpToStartRef.current
            ? maxScrollTop
            : Math.max(0, Math.min(targetTop, maxScrollTop)),
        );
        programmaticScrollTopRef.current = container.scrollTop;
        // Scroll events arrive after layout. Releasing the range while the
        // virtualizer still sees the previous viewport can mount and measure
        // unrelated pages above the target, displacing it again.
        const range = pageVirtualizer.range;
        if (
          range &&
          (pageIndex < range.startIndex || pageIndex > range.endIndex)
        )
          return;
        setMessageJumpTarget(null);
        requestAnimationFrame(() => {
          isScrollingProgrammaticallyRef.current = false;
        });
      }, [
        messageJumpTarget,
        pagedMessageEntries,
        pagedEntrySegmentKeys,
        collapsedDefaultSegmentKeys,
        expandDefaultSegmentForSearch,
        unfoldRunOfEntry,
        pageVirtualizer,
        virtualPages,
        totalMessageCount,
      ]);
      const cachedMessagesByNumber = useMemo(
        () =>
          new Map(
            pagedMessageEntries.map((entry) => [
              entry.visibleIndex + 1,
              entry.message,
            ]),
          ),
        [pagedMessageEntries],
      );
      const getHoverMetadata = useCallback(
        (messageNumber: number, blockIndex: number | null) => {
          if (!hoverSettings.enabled) return null;
          const message = cachedMessagesByNumber.get(messageNumber);
          return message
            ? getConversationHoverMetadata(
                message,
                blockIndex,
                toolTimestampMapByCallId,
                hoverSettings,
              )
            : null;
        },
        [cachedMessagesByNumber, toolTimestampMapByCallId, hoverSettings],
      );
      const hasMessageRenderers = useRendererEntries("message").length > 0;
      const renderMessageEntry = (
        entry: PagedMessageEntry,
        options?: { omitTurnFooter?: boolean },
      ) => {
        const {
          message,
          usesUserInputState,
          timestampText,
          timestampAlignment,
        } = entry;
        const isActiveSearchEntry = activeSearchEntryKey === entry.entryKey;
        const aiTerminalMessageKey =
          aiTerminalTerminalId &&
          entry.entryKey === latestAiTerminalPlanEntryKey
            ? (getAiTerminalMessageKey(message) ?? entry.entryKey)
            : null;
        const aiTerminalContext =
          message.type === "assistant" &&
          aiTerminalTerminalId &&
          aiTerminalMessageKey
            ? {
                sessionId,
                terminalId: aiTerminalTerminalId,
                messageKey: aiTerminalMessageKey,
                isActionable: true,
                showStepActions: false,
                stepStates:
                  persistedAiTerminalStepStatesByMessageKey?.[
                    aiTerminalMessageKey
                  ],
                onApproveStep: onApproveAiTerminalStep,
                onRejectStep: onRejectAiTerminalStep,
              }
            : undefined;

        const presentation = presentMessage?.(message);
        const displayedMessage = presentation?.message ?? message;
        if (entry.pendingUserMessage) {
          const pendingMessage = entry.pendingUserMessage;
          const sharedQueueIndex = sharedQueuePendingIds.indexOf(
            pendingMessage.pendingId,
          );
          return (
            <div
              key={entry.entryKey}
              data-search-entry={entry.entryKey}
              data-conversation-message={entry.visibleIndex + 1}
              data-message-hover
            >
              <div data-search-message>
                <MessageBlock message={displayedMessage} userTone="pending" />
              </div>
              {presentation?.after}
              {pendingMessage.steered && pendingMessage.status !== "queued" ? (
                <div className="mt-1 text-right text-[11px] text-zinc-500">
                  {STEERED_MESSAGE_CAPTION}
                </div>
              ) : null}
              {pendingMessage.status === "queued" ? (
                <QueuedMessageActions
                  message={pendingMessage}
                  turnActive={turnActive}
                  sendingNow={
                    forceSendingPendingId === pendingMessage.pendingId
                  }
                  busy={forceSendingPendingId !== null}
                  canMoveUp={sharedQueueIndex > 0}
                  canMoveDown={
                    sharedQueueIndex >= 0 &&
                    sharedQueueIndex < sharedQueuePendingIds.length - 1
                  }
                  onSendNow={
                    onForceSendPendingUserMessage
                      ? () => {
                          setForceSendingPendingId(pendingMessage.pendingId);
                          void onForceSendPendingUserMessage(
                            sessionId,
                            pendingMessage.pendingId,
                          ).finally(() => {
                            setForceSendingPendingId((current) =>
                              current === pendingMessage.pendingId
                                ? null
                                : current,
                            );
                          });
                        }
                      : null
                  }
                  onCancel={
                    onCancelPendingUserMessage
                      ? () =>
                          onCancelPendingUserMessage(
                            sessionId,
                            pendingMessage.pendingId,
                          )
                      : null
                  }
                  onEdit={
                    pendingMessage.sharedQueueId && onEditPendingUserMessage
                      ? (text) =>
                          onEditPendingUserMessage(
                            sessionId,
                            pendingMessage.pendingId,
                            text,
                          )
                      : null
                  }
                  onMove={
                    pendingMessage.sharedQueueId &&
                    onMovePendingUserMessage &&
                    sharedQueuePendingIds.length > 1
                      ? (direction) =>
                          onMovePendingUserMessage(
                            sessionId,
                            pendingMessage.pendingId,
                            direction,
                          )
                      : null
                  }
                />
              ) : null}
            </div>
          );
        }

        const taskCompletion = completedTaskAnswers.get(message);
        const turnEnd = turnEndAnchors?.get(message);
        const content = displayedMessage.message?.content;
        // Lookup maps change on each append. Keep ordinary text rows stable,
        // but allow a plugin renderer to substitute a message containing tools.
        const needsToolData =
          hasMessageRenderers ||
          (Array.isArray(content) &&
            content.some(
              (block) =>
                block.type === "tool_use" || block.type === "tool_result",
            ));
        return (
          <div
            key={entry.entryKey}
            data-search-entry={entry.entryKey}
            data-conversation-message={entry.visibleIndex + 1}
            data-message-kind={message.type}
            data-message-hover
          >
            <div data-search-message>
              <MessageBlock
                message={displayedMessage}
                sessionId={sessionId}
                aiTerminalContext={aiTerminalContext}
                isAgentsBootstrap={message === agentsBootstrapMessage}
                searchForcePrimaryExpanded={
                  isActiveSearchEntry && activeSearchBlockIndex === null
                }
                searchForceBlockIndex={
                  isActiveSearchEntry ? activeSearchBlockIndex : null
                }
                fallbackToolMap={needsToolData ? toolMapByCallId : undefined}
                fallbackToolInputMap={
                  needsToolData ? toolInputMapByCallId : undefined
                }
                fallbackToolTimestampMap={
                  needsToolData ? toolTimestampMapByCallId : undefined
                }
                onPlanAction={onPlanAction ? handlePlanAction : undefined}
                onFilePathLinkClick={onFilePathLinkClick}
                onEditMessage={handleEditMessage}
                turnActionRole={
                  onTurnAction ? getMessageTurnRole(message, turnPrompts) : null
                }
                turnActionBusy={
                  !turnActionsRunning
                    ? "idle"
                    : messageTurnId(message) === inProgressTurnId
                      ? "turn"
                      : "thread"
                }
                onTurnAction={onTurnAction ? handleTurnAction : undefined}
                pendingUserInputRequests={
                  usesUserInputState ? answerableUserInputRequests : undefined
                }
                selectedUserInputAnswers={
                  usesUserInputState ? selectedUserInputAnswers : undefined
                }
                submittingUserInputRequestIds={
                  usesUserInputState ? submittingUserInputRequestIds : undefined
                }
                onSelectUserInputOption={
                  usesUserInputState ? handleSelectUserInputOption : undefined
                }
                onChangeUserInputOtherText={
                  usesUserInputState
                    ? handleChangeUserInputOtherText
                    : undefined
                }
                onSubmitUserInputAnswers={
                  usesUserInputState ? handleSubmitUserInputAnswers : undefined
                }
                resolvedUserInputAnswersByItemId={
                  needsToolData ? resolvedUserInputAnswersByItemId : undefined
                }
                suppressedRequestUserInputResultIds={
                  needsToolData
                    ? suppressedRequestUserInputResultIds
                    : undefined
                }
              />
            </div>
            {presentation?.after}
            {!options?.omitTurnFooter && taskCompletion && (
              <TaskAnswerActions
                key={`${sessionId}:${taskCompletion.sequence ?? taskCompletion.uuid ?? taskCompletion.turnId}`}
                sessionId={sessionId}
                completion={taskCompletion}
                onFilePathLinkClick={onFilePathLinkClick}
              />
            )}
            {!options?.omitTurnFooter && turnEnd && renderTurnEnd
              ? renderTurnEnd(turnEnd)
              : null}
            {timestampText && (
              <div
                className={`mt-1 flex ${timestampAlignment} text-[10px] font-mono leading-none text-zinc-500/90`}
              >
                {timestampText}
              </div>
            )}
          </div>
        );
      };
      const shouldAutoForceBlockModeForEntries = useCallback(
        (entries: readonly PagedMessageEntry[]) => {
          if (entries.length === 0 || pendingApprovalByItemId.size === 0) {
            return false;
          }

          return entries.some((entry) =>
            messageHasPendingExecApproval(
              entry.message,
              pendingApprovalByItemId,
            ),
          );
        },
        [pendingApprovalByItemId],
      );

      useEffect(() => {
        const activeSegmentKeys = new Set(
          pagedMessageChunks
            .filter(
              (
                chunk,
              ): chunk is Extract<
                MessageViewportChunk,
                { kind: "default-segment" }
              > => chunk.kind === "default-segment",
            )
            .map((chunk) => chunk.segmentKey),
        );

        setCollapsedDefaultSegmentKeys((previous) => {
          let changed = false;
          const next: Record<string, boolean> = {};
          for (const [segmentKey, isCollapsed] of Object.entries(previous)) {
            if (activeSegmentKeys.has(segmentKey)) {
              next[segmentKey] = isCollapsed;
            } else {
              changed = true;
            }
          }
          return changed ? next : previous;
        });
      }, [pagedMessageChunks]);

      useEffect(() => {
        if (safeCurrentPage !== currentPage) {
          setCurrentPage(safeCurrentPage);
        }
      }, [currentPage, safeCurrentPage]);

      useEffect(() => {
        if (!autoScroll) {
          setCurrentPage(firstVisiblePage);
        }
      }, [autoScroll, firstVisiblePage]);

      useEffect(() => {
        const reportHistory = onMessageHistoryChangeRef.current;
        if (!reportHistory) return;
        const { history, confirmedUserMessageCount } = extractUserInputHistory(
          messages,
          isCodexSession,
        );
        reportHistory(sessionId, history, confirmedUserMessageCount);
      }, [isCodexSession, messages, sessionId]);

      useEffect(() => {
        const previousTotalPages = totalPagesRef.current;
        if (previousTotalPages === totalPages) {
          return;
        }

        if (remoteBootstrapInProgressRef.current) {
          totalPagesRef.current = totalPages;
          return;
        }

        const wasOnLatestPage = autoScroll && currentPage >= previousTotalPages;
        if (totalPages > previousTotalPages && wasOnLatestPage) {
          setCurrentPage(totalPages);
          setAutoScroll(true);
        } else if (currentPage > totalPages) {
          setCurrentPage(totalPages);
        }

        totalPagesRef.current = totalPages;
      }, [autoScroll, currentPage, totalPages]);

      useLayoutEffect(() => {
        if (autoScroll && isLatestPage) {
          // Backfill can change an already mounted page. Measure it before
          // painting instead of waiting for ResizeObserver. Follow the actual
          // tail element while React commits the newly measured offsets.
          for (const page of pagesRef.current?.querySelectorAll<HTMLDivElement>(
            "[data-conversation-page]",
          ) ?? []) {
            pageVirtualizer.resizeItem(
              Number(page.dataset.index),
              page.offsetHeight,
            );
          }
          scrollToBottom();
        }
      }, [
        messages,
        pendingUserMessages,
        pendingUserInputRequests,
        pendingApprovalRequests,
        approvalErrors,
        turnErrorKey,
        autoScroll,
        isLatestPage,
        pagesHeight,
        pageVirtualizer,
        virtualPages,
        loading,
        scrollToBottom,
      ]);

      const renderedVirtualPagesRef = useRef(virtualPages);
      const searchIncompleteRegionsRef = useRef<Map<string, HTMLElement>>(
        new Map(),
      );
      const searchMutationObserverRef = useRef<MutationObserver | null>(null);

      useLayoutEffect(() => {
        renderedVirtualPagesRef.current = virtualPages;
        searchViewRef.current = {
          query: normalizedSearchQuery,
          units: conversationSearchUnits,
          unitsByKey: conversationSearchUnitsByKey,
          counts: conversationSearchUnitCounts,
          position: resolvedSearchPosition,
        };
        if (activeSearchIndex !== null) {
          searchIndexRef.current = activeSearchIndex;
        }
      });

      // Store the occurrence the counts resolved to, so the active match stays
      // on the same text while messages stream in or older history loads.
      useLayoutEffect(() => {
        if (resolvedSearchPosition === searchPosition) {
          return;
        }
        if (resolvedSearchPosition === null) {
          shouldFollowActiveSearchMatchRef.current = false;
        }
        if (!shouldFollowActiveSearchMatchRef.current) {
          searchRevealedRef.current = false;
        }
        setSearchPosition(resolvedSearchPosition);
      }, [resolvedSearchPosition, searchPosition]);

      // A new query (or reopening the search) starts at the first match at or
      // after the reading position, like a browser find.
      useLayoutEffect(() => {
        // A clicked sidebar snippet may arrive before its history page. Keep
        // waiting for that exact message and block, then follow it only once.
        if (
          conversationSearchTarget &&
          followedTarget.current !== conversationSearchTarget &&
          normalizedSearchQuery
        ) {
          const target = conversationSearchUnits.find(
            (unit, index) =>
              unit.messageNumber === conversationSearchTarget.messageNumber &&
              unit.blockIndex === conversationSearchTarget.blockIndex &&
              conversationSearchUnitCounts[index].count > 0,
          );
          if (!target && (historyStartSequenceRef.current ?? 0) > 1) return;
          if (target) {
            followedTarget.current = conversationSearchTarget;
            searchAnchorQueryRef.current = normalizedSearchQuery;
            searchDirectionRef.current = "next";
            searchFollowIncompleteRef.current = { key: null, ready: false };
            shouldFollowActiveSearchMatchRef.current = true;
            searchRevealedRef.current = true;
            setAutoScroll(false);
            setMessageJumpTarget(null);
            setSearchPosition({ unitKey: target.key, ordinal: 0 });
            setSearchFollowRequest((request) => request + 1);
            return;
          }
        }
        const findAnchor = () => {
          const container = containerRef.current;
          return findConversationSearchAnchor(
            conversationSearchUnitCounts,
            container ? getTopVisibleMessageNumber(container) : null,
          );
        };
        if (normalizedSearchQuery === searchAnchorQueryRef.current) {
          if (
            normalizedSearchQuery.length > 0 &&
            searchPosition === null &&
            totalSearchMatches > 0
          ) {
            // Matches arrived after the query, for example while history
            // loads. Select one without moving the reader.
            searchRevealedRef.current = false;
            setSearchPosition(findAnchor());
          }
          return;
        }

        searchAnchorQueryRef.current = normalizedSearchQuery;
        searchDirectionRef.current = "next";
        searchFollowIncompleteRef.current = { key: null, ready: false };
        const anchor = normalizedSearchQuery.length > 0 ? findAnchor() : null;
        shouldFollowActiveSearchMatchRef.current = anchor !== null;
        searchRevealedRef.current = anchor !== null;
        setSearchPosition(anchor);
        if (anchor) {
          setSearchFollowRequest((request) => request + 1);
        }
      }, [
        conversationSearchUnitCounts,
        conversationSearchTarget,
        conversationSearchUnits,
        setAutoScroll,
        normalizedSearchQuery,
        searchPosition,
        totalSearchMatches,
      ]);

      // Mount the active match's page and expand its collapsed group. Its
      // block is expanded by MessageBlock through the search force props.
      useEffect(() => {
        if (
          activeSearchEntryKey === null ||
          activeSearchPage === null ||
          !shouldFollowActiveSearchMatchRef.current
        ) {
          return;
        }

        if (!chunksByPage.has(activeSearchPage)) {
          setAutoScroll(false);
          setCurrentPage(activeSearchPage);
          pageVirtualizer.scrollToIndex(activeSearchPage - 1, {
            align: "start",
          });
          programmaticScrollTopRef.current =
            containerRef.current?.scrollTop ?? null;
          return;
        }

        unfoldRunOfEntry(activeSearchEntryKey);
        const segmentKey = pagedEntrySegmentKeys.get(activeSearchEntryKey);
        if (segmentKey) {
          expandDefaultSegmentForSearch(segmentKey);
        }
      }, [
        activeSearchEntryKey,
        activeSearchPage,
        searchFollowRequest,
        chunksByPage,
        expandDefaultSegmentForSearch,
        unfoldRunOfEntry,
        pageVirtualizer,
        pagedEntrySegmentKeys,
        setAutoScroll,
      ]);

      const followActiveSearchMatch = useCallback(() => {
        if (!shouldFollowActiveSearchMatchRef.current) {
          return;
        }

        const container = containerRef.current;
        const virtualizer = pageVirtualizerRef.current;
        const { position, unitsByKey } = searchViewRef.current;
        const unit = position ? unitsByKey.get(position.unitKey) : undefined;
        // A position set in this commit is read after the next render.
        if (!position || !unit || !container || !virtualizer) {
          return;
        }

        const matches = searchDomMatchesRef.current.get(unit.key);
        const incompleteRegion = searchIncompleteRegionsRef.current.get(
          unit.key,
        );
        if (!matches && !incompleteRegion) {
          // The unit is not rendered yet.
          return;
        }

        // A newly mounted neighbor can replace an estimated height. Wait for
        // its measured offsets to paint before centering the search result.
        for (const page of container.querySelectorAll<HTMLDivElement>(
          "[data-conversation-page]",
        )) {
          virtualizer.measureElement(page);
        }
        const renderedPage = renderedVirtualPagesRef.current.find(
          (page) => page.index === unit.page - 1,
        );
        const measuredPage = virtualizer
          .getVirtualItems()
          .find((page) => page.index === unit.page - 1);
        if (
          !renderedPage ||
          !measuredPage ||
          renderedPage.start !== measuredPage.start ||
          renderedPage.size !== measuredPage.size
        ) {
          return;
        }

        let target: SearchScrollTarget;
        let startElement: HTMLElement | null;
        if (matches) {
          const match = matches[position.ordinal];
          const range = match ? createConversationSearchRange(match) : null;
          if (!match || !range) {
            // The rendered count changed; the position resolves next render.
            return;
          }
          target = range;
          startElement = match.startContainer.parentElement;
        } else {
          // Still collapsed after the forced expansion had a chance to apply
          // (a collapse the search does not control). Show the part itself.
          const pending = searchFollowIncompleteRef.current;
          if (pending.key !== unit.key) {
            searchFollowIncompleteRef.current = { key: unit.key, ready: false };
            requestAnimationFrame(() => {
              requestAnimationFrame(() => {
                if (searchFollowIncompleteRef.current.key === unit.key) {
                  searchFollowIncompleteRef.current.ready = true;
                  followActiveSearchMatch();
                }
              });
            });
            return;
          }
          if (!pending.ready || !incompleteRegion) {
            return;
          }
          target = incompleteRegion;
          startElement = incompleteRegion.parentElement;
        }

        scrollSearchMatchWithinNestedContainers(
          container,
          startElement,
          target,
        );
        const containerRect = container.getBoundingClientRect();
        const targetRect = target.getBoundingClientRect();
        const offsetFromTop =
          targetRect.height > container.clientHeight * 0.8
            ? container.clientHeight * 0.1
            : container.clientHeight / 2 - targetRect.height / 2;
        const targetScrollTop =
          container.scrollTop +
          (targetRect.top - containerRect.top) -
          offsetFromTop;

        setAutoScroll(false);
        isScrollingProgrammaticallyRef.current = true;
        // Replace the page jump's pending alignment with the match position.
        virtualizer.scrollToOffset(Math.max(targetScrollTop, 0));
        programmaticScrollTopRef.current = container.scrollTop;
        requestAnimationFrame(() => {
          isScrollingProgrammaticallyRef.current = false;
        });
        shouldFollowActiveSearchMatchRef.current = false;
      }, [setAutoScroll]);

      // A pass over the rendered units: their matches become the highlights
      // and, once a unit is fully rendered, its count replaces the estimate.
      // With `changedEntryKeys`, only those messages are scanned again.
      const runConversationSearchScan = useCallback(
        (changedEntryKeys: ReadonlySet<string> | null = null) => {
          const owner = searchHighlightOwnerRef.current;
          const pages = pagesRef.current;
          const view = searchViewRef.current;
          if (!pages || view.query.length === 0) {
            searchDomMatchesRef.current = new Map();
            searchIncompleteRegionsRef.current = new Map();
            clearConversationSearchHighlights(owner);
            return;
          }

          if (searchDomCountsRef.current.query !== view.query) {
            searchDomCountsRef.current = {
              query: view.query,
              counts: new Map(),
            };
            changedEntryKeys = null;
          }
          const renderedCounts = searchDomCountsRef.current.counts;
          const previousMatches = searchDomMatchesRef.current;
          const previousIncomplete = searchIncompleteRegionsRef.current;
          const roots = collectConversationSearchMessageRoots(pages);
          const cache = createConversationSearchScanCache();
          const matchesByUnit = new Map<string, ConversationSearchDomMatch[]>();
          const incompleteRegions = new Map<string, HTMLElement>();
          const allMatches: ConversationSearchDomMatch[] = [];
          let countsChanged = false;

          view.units.forEach((unit, index) => {
            if (changedEntryKeys && !changedEntryKeys.has(unit.entryKey)) {
              const kept = previousMatches.get(unit.key);
              if (kept) {
                matchesByUnit.set(unit.key, kept);
                for (const match of kept) {
                  allMatches.push(match);
                }
              }
              const keptRegion = previousIncomplete.get(unit.key);
              if (keptRegion) {
                incompleteRegions.set(unit.key, keptRegion);
              }
              return;
            }

            const root = roots.get(unit.entryKey);
            const scan = root
              ? scanConversationSearchUnit(root, unit, view.query, cache)
              : null;
            if (!scan) {
              return;
            }
            if (!scan.complete) {
              incompleteRegions.set(unit.key, scan.region);
              return;
            }
            matchesByUnit.set(unit.key, scan.matches);
            for (const match of scan.matches) {
              allMatches.push(match);
            }
            renderedCounts.set(unit.key, {
              text: unit.text,
              count: scan.matches.length,
            });
            if (view.counts[index]?.count !== scan.matches.length) {
              countsChanged = true;
            }
          });

          searchDomMatchesRef.current = matchesByUnit;
          searchIncompleteRegionsRef.current = incompleteRegions;
          const activeMatch = view.position
            ? (matchesByUnit.get(view.position.unitKey)?.[
                view.position.ordinal
              ] ?? null)
            : null;
          setConversationSearchHighlights(owner, allMatches, activeMatch);
          if (countsChanged) {
            setSearchDomRevision((revision) => revision + 1);
          }
          followActiveSearchMatch();
        },
        [followActiveSearchMatch],
      );

      useLayoutEffect(() => {
        runConversationSearchScan();
        // This commit's mutations are already scanned.
        searchMutationObserverRef.current?.takeRecords();
      }, [
        runConversationSearchScan,
        normalizedSearchQuery,
        conversationSearchUnits,
        resolvedSearchPosition,
        searchFollowRequest,
        loading,
      ]);

      useLayoutEffect(() => {
        if (shouldFollowActiveSearchMatchRef.current) {
          followActiveSearchMatch();
        }
      }, [followActiveSearchMatch, virtualPages]);

      // Children change the DOM without rendering this view (a block being
      // expanded, a translation, streamed text); rescan the changed messages.
      const conversationSearchActive = normalizedSearchQuery.length > 0;
      useEffect(() => {
        const pages = pagesRef.current;
        if (
          !conversationSearchActive ||
          !pages ||
          typeof MutationObserver === "undefined"
        ) {
          return;
        }

        const observer = new MutationObserver((records) => {
          const changedEntryKeys = new Set<string>();
          for (const record of records) {
            const target =
              record.target instanceof Element
                ? record.target
                : record.target.parentElement;
            const entryKey = target
              ?.closest("[data-search-entry]")
              ?.getAttribute("data-search-entry");
            if (!target || !pages.contains(target) || !entryKey) {
              // Messages were added, removed or regrouped.
              runConversationSearchScan();
              return;
            }
            changedEntryKeys.add(entryKey);
          }
          if (changedEntryKeys.size > 0) {
            runConversationSearchScan(changedEntryKeys);
          }
        });
        observer.observe(pages, {
          attributeFilter: ["open", "hidden", "data-search-collapsed"],
          attributes: true,
          characterData: true,
          childList: true,
          subtree: true,
        });
        searchMutationObserverRef.current = observer;
        return () => {
          observer.disconnect();
          if (searchMutationObserverRef.current === observer) {
            searchMutationObserverRef.current = null;
          }
        };
      }, [conversationSearchActive, loading, runConversationSearchScan]);

      useEffect(() => {
        const owner = searchHighlightOwnerRef.current;
        return () => {
          clearConversationSearchHighlights(owner);
        };
      }, []);

      useEffect(() => {
        onConversationSearchStatusChangeRef.current?.({
          totalMatches: totalSearchMatches,
          activeMatchIndex: activeSearchIndex,
        });
      }, [activeSearchIndex, totalSearchMatches]);

      const hasSessionShortcut =
        workflowShortcut !== null ||
        terminalShortcut !== null ||
        diffGuideShortcut !== null ||
        originSessionShortcut !== null;

      const stabilizeScrollPosition = useCallback(() => {
        const container = containerRef.current;
        if (!container || answerResizeCleanupRef.current) return;
        if (
          messageJumpTarget !== null ||
          shouldFollowActiveSearchMatchRef.current ||
          isScrollingProgrammaticallyRef.current
        ) {
          return;
        }
        if (autoScrollRef.current) {
          scrollToBottom();
        } else if (readingAnchorRef.current) {
          const previousScrollTop = container.scrollTop;
          // A history update can commit after a scroll but before the browser
          // dispatches its event. Don't undo that scroll with a stale anchor.
          // A smaller scroll range can still clamp the old offset on resize.
          const expected = Math.min(
            readingScrollTopRef.current,
            container.scrollHeight - container.clientHeight,
          );
          if (Math.abs(previousScrollTop - expected) > 1) return;
          restoreConversationScrollAnchor(container, readingAnchorRef.current);
          if (container.scrollTop !== previousScrollTop) {
            programmaticScrollTopRef.current = container.scrollTop;
          }
        }
        readingAnchorRef.current = captureConversationScrollAnchor(container);
        readingScrollTopRef.current = container.scrollTop;
      }, [messageJumpTarget, scrollToBottom]);

      // React updates and asynchronous block resizes both preserve the same
      // message and pixel offset; only a reader already at the bottom follows.
      useLayoutEffect(stabilizeScrollPosition);
      useLayoutEffect(() => {
        const container = containerRef.current;
        if (!container) return;
        const checkTail = () => {
          if (initialTailPage === null) return;
          const tail = pagesRef.current?.lastElementChild;
          if (
            !startAtTail ||
            (tail && tail.clientHeight < 2 * container.clientHeight)
          ) {
            setInitialTailPage(null);
          }
        };
        checkTail();
        const observer = new ResizeObserver(() => {
          checkTail();
          stabilizeScrollPosition();
        });
        observer.observe(container);
        if (contentRef.current) observer.observe(contentRef.current);
        for (const page of pagesRef.current?.children ?? []) {
          observer.observe(page);
        }
        return () => observer.disconnect();
      }, [
        loading,
        virtualPages,
        stabilizeScrollPosition,
        initialTailPage,
        startAtTail,
      ]);

      useLayoutEffect(() => {
        const container = containerRef.current;
        const pages = pagesRef.current;
        if (!container || !pages) return;
        const updateMargin = () => {
          setPagesScrollMargin(
            pages.getBoundingClientRect().top -
              container.getBoundingClientRect().top +
              container.scrollTop,
          );
        };
        updateMargin();
        const observer = new ResizeObserver(updateMargin);
        observer.observe(container);
        if (contentRef.current) observer.observe(contentRef.current);
        return () => observer.disconnect();
      }, [loading, hasSessionShortcut, summary]);

      if (loading) {
        return (
          <div className="flex h-full items-center justify-center text-zinc-500">
            Loading...
          </div>
        );
      }

      return (
        <UserInputResizeContainer
          className="conversation-navigator-host relative h-full"
          onResizeStart={handleAnswerResizeStart}
        >
          <div
            ref={containerRef}
            onScrollCapture={handleScroll}
            onWheelCapture={() => {
              if (!answerResizeCleanupRef.current)
                answerResizeSpaceCleanupRef.current?.();
            }}
            onTouchStartCapture={() => {
              if (!answerResizeCleanupRef.current)
                answerResizeSpaceCleanupRef.current?.();
            }}
            data-conversation-scroll
            style={{ overflowAnchor: "none" }}
            className="h-full overflow-y-auto bg-zinc-950"
          >
            {hasSessionShortcut ? (
              <div
                data-conversation-chrome
                className="sticky top-0 z-20 px-4 pt-3 md:px-6"
              >
                <div
                  className={`flex items-start justify-between gap-2 ${
                    diffGuideShortcut || originSessionShortcut
                      ? ""
                      : "mx-auto max-w-(--app-conversation-max-width)"
                  }`}
                >
                  <div className="flex min-w-0 flex-1 flex-wrap items-start gap-2">
                    {originSessionShortcut ? (
                      <button
                        type="button"
                        onClick={originSessionShortcut.onClick}
                        aria-label={originSessionShortcut.label}
                        title={
                          originSessionShortcut.title ??
                          originSessionShortcut.label
                        }
                        className="group inline-flex min-w-0 max-w-full items-center gap-2 rounded-full border border-cyan-400/25 bg-zinc-900/30 px-3 py-2 text-left shadow-lg shadow-black/10 ring-1 ring-black/10 transition-all hover:-translate-y-0.5 hover:border-cyan-300/40 hover:bg-zinc-900/40 sm:gap-3 sm:px-4"
                      >
                        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-cyan-400/15 text-cyan-200 sm:h-8 sm:w-8">
                          <svg
                            aria-hidden="true"
                            className="h-4 w-4"
                            fill="none"
                            viewBox="0 0 24 24"
                            stroke="currentColor"
                            strokeWidth="2"
                          >
                            <path
                              d="m12 5-7 7 7 7M5 12h14"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          </svg>
                        </span>
                        <span className="min-w-0 truncate text-xs font-medium text-zinc-100 sm:text-sm">
                          {originSessionShortcut.label}
                        </span>
                      </button>
                    ) : null}
                    {workflowShortcut ? (
                      <button
                        type="button"
                        onClick={workflowShortcut.onClick}
                        title={workflowShortcut.title ?? workflowShortcut.label}
                        className="group inline-flex max-w-full items-center gap-3 rounded-full border border-emerald-400/20 bg-zinc-900/30 px-4 py-2 text-left shadow-lg shadow-black/30 ring-1 ring-black/30 transition-all hover:-translate-y-0.5 hover:border-emerald-300/35 hover:bg-zinc-900/40"
                      >
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-400/12 text-[10px] font-semibold uppercase tracking-[0.18em] text-emerald-200">
                          WF
                        </span>
                        <span className="min-w-0 truncate text-sm font-medium text-zinc-100">
                          Workflow
                        </span>
                        <span className="shrink-0 text-sm text-emerald-200 transition-transform group-hover:translate-x-0.5">
                          &gt;
                        </span>
                      </button>
                    ) : null}
                    {terminalShortcut ? (
                      <button
                        type="button"
                        onClick={terminalShortcut.onClick}
                        title={terminalShortcut.title ?? terminalShortcut.label}
                        className="group inline-flex max-w-full items-center gap-3 rounded-full border border-cyan-400/25 bg-zinc-900/30 px-4 py-2 text-left shadow-lg shadow-black/30 ring-1 ring-black/30 transition-all hover:-translate-y-0.5 hover:border-cyan-300/40 hover:bg-zinc-900/40"
                      >
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-cyan-400/15 text-[10px] font-semibold uppercase tracking-[0.18em] text-cyan-200">
                          TM
                        </span>
                        <span className="min-w-0 truncate text-sm font-medium text-zinc-100">
                          Terminal
                        </span>
                        <span className="shrink-0 text-sm text-cyan-200 transition-transform group-hover:translate-x-0.5">
                          &gt;
                        </span>
                      </button>
                    ) : null}
                  </div>
                  {diffGuideShortcut ? (
                    <button
                      type="button"
                      onClick={diffGuideShortcut.onClick}
                      aria-label={diffGuideShortcut.label}
                      title={diffGuideShortcut.title ?? diffGuideShortcut.label}
                      className="group ml-auto inline-flex min-w-0 max-w-[55%] items-center gap-2 rounded-full border border-violet-400/35 bg-zinc-900/30 px-3 py-2 text-left shadow-lg shadow-black/10 ring-1 ring-black/10 transition-all hover:-translate-y-0.5 hover:border-violet-400/60 hover:bg-zinc-900/40 sm:gap-3 sm:px-4"
                    >
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-violet-400/15 text-[10px] font-semibold uppercase tracking-[0.18em] text-violet-200 sm:h-8 sm:w-8">
                        DF
                      </span>
                      <span className="min-w-0 truncate text-xs font-medium text-zinc-100 sm:text-sm">
                        {diffGuideShortcut.label}
                      </span>
                      <span className="shrink-0 text-sm text-violet-200 transition-transform group-hover:translate-x-0.5">
                        &gt;
                      </span>
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}
            <div
              ref={contentRef}
              className={`conversation-column mx-auto max-w-(--app-conversation-max-width) px-4 pb-12 md:px-6 ${
                hasSessionShortcut ? "pt-3" : "pt-5"
              }`}
            >
              {summary && (
                <div className="mb-6 rounded-xl border border-zinc-800/60 bg-zinc-900/50 p-4">
                  <h2 className="text-sm font-medium text-zinc-200 leading-relaxed">
                    {summary.summary}
                  </h2>
                  <p className="mt-2 text-[11px] text-zinc-500">
                    {chatMessages.length} messages
                  </p>
                </div>
              )}

              <div
                ref={pagesRef}
                className="relative"
                style={{ height: pagesHeight }}
              >
                {virtualPages.map((virtualPage) => (
                  <div
                    key={virtualPage.key}
                    ref={pageVirtualizer.measureElement}
                    data-index={virtualPage.index}
                    data-conversation-page={virtualPage.index + 1}
                    className="absolute left-0 top-0 w-full flex flex-col gap-3 pb-3"
                    style={{
                      transform: `translateY(${virtualPage.start - pagesScrollMargin}px)`,
                      minHeight: chunksByPage.has(virtualPage.index + 1)
                        ? undefined
                        : virtualPage.size,
                    }}
                  >
                    {(chunksByPage.get(virtualPage.index + 1) ?? []).map(
                      (chunk) => {
                        if (chunk.kind === "turn-error") {
                          return (
                            <div
                              key={`${chunk.entry.entryKey}:turn-error`}
                              className="min-w-0"
                            >
                              {turnError ? (
                                <TurnErrorCard
                                  {...turnError}
                                  messageInTranscript={turnErrorInTranscript}
                                />
                              ) : null}
                            </div>
                          );
                        }
                        if (chunk.kind === "important") {
                          // A fragment always, so the message does not remount
                          // when the "Working" line comes and goes.
                          return (
                            <Fragment key={chunk.entry.entryKey}>
                              {renderMessageEntry(chunk.entry)}
                              {working?.entryKey === chunk.entry.entryKey
                                ? workingLine
                                : null}
                            </Fragment>
                          );
                        }

                        // The run this segment belongs to: its line sits
                        // above the run's first segment and folds all of it.
                        // Only that segment draws it, so a page's height does
                        // not depend on whether the page before it is mounted.
                        const runKey =
                          defaultRuns.runKeyByEntry.get(
                            chunk.entries[0].entryKey,
                          ) ?? chunk.segmentKey;
                        const runEntries =
                          defaultRuns.entriesByRun.get(runKey) ?? chunk.entries;
                        const runSummary =
                          runEntries[0].entryKey === chunk.entries[0].entryKey
                            ? runSummaries.get(runKey)
                            : undefined;
                        const runFolded = foldedRunKeys.has(runKey);
                        if (runFolded && runSummary === undefined) {
                          // Folded under a line on an earlier page.
                          return null;
                        }
                        const chunkLastEntry =
                          chunk.entries[chunk.entries.length - 1];
                        const trailingEntry =
                          getDefaultSegmentFooterEntry(
                            runEntries,
                            chunk.entries,
                            runFolded,
                          ) ?? chunkLastEntry;
                        const runTimestamp = [...runEntries]
                          .reverse()
                          .find((entry) => entry.timestampText)?.timestampText;
                        const trailingTaskCompletion = completedTaskAnswers.get(
                          trailingEntry.message,
                        );
                        const trailingTurnEnd = renderTurnEnd
                          ? turnEndAnchors?.get(trailingEntry.message)
                          : undefined;
                        const runSummaryLine =
                          runSummary === undefined ? null : (
                            <button
                              type="button"
                              onClick={() => toggleRunFold(runKey)}
                              aria-expanded={!runFolded}
                              // Folded, the line stands in for the run's
                              // messages in scroll anchoring.
                              data-conversation-message={
                                runFolded
                                  ? runEntries[0].visibleIndex + 1
                                  : undefined
                              }
                              title={runSummary.fullText}
                              className="flex min-w-0 max-w-full items-center gap-1.5 self-start rounded text-left text-[13px] leading-relaxed text-zinc-400 transition-colors hover:text-zinc-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/70"
                            >
                              {liveRun?.runKey === runKey ? (
                                <>
                                  <span
                                    aria-hidden="true"
                                    className="run-activity-dots shrink-0"
                                  >
                                    <span />
                                    <span />
                                    <span />
                                  </span>
                                  <CollapsedViewportSummary
                                    line={liveRun.activity}
                                    className="min-w-0 truncate whitespace-nowrap"
                                  />
                                  {liveRunStartedAt !== null && (
                                    <RunElapsed startedAt={liveRunStartedAt} />
                                  )}
                                </>
                              ) : (
                                <span className="min-w-0 truncate">
                                  {runSummary.text}
                                </span>
                              )}
                              <ChevronRight
                                aria-hidden="true"
                                className={`h-3.5 w-3.5 shrink-0 transition-transform ${
                                  runFolded ? "" : "rotate-90"
                                }`}
                              />
                              {runFolded &&
                                runTimestamp &&
                                liveRun?.runKey !== runKey && (
                                  <span className="ml-1 shrink-0 font-mono text-[10px] text-zinc-500">
                                    {runTimestamp}
                                  </span>
                                )}
                            </button>
                          );

                        const autoForceBlockMode = runFolded
                          ? false
                          : shouldAutoForceBlockModeForEntries(chunk.entries);
                        const isCollapsedByPreference =
                          Object.prototype.hasOwnProperty.call(
                            collapsedDefaultSegmentKeys,
                            chunk.segmentKey,
                          )
                            ? collapsedDefaultSegmentKeys[chunk.segmentKey] ===
                              true
                            : railCollapsedByDefault;
                        const isCollapsed = autoForceBlockMode
                          ? false
                          : isCollapsedByPreference;
                        const collapsedEntries =
                          !runFolded && isCollapsed
                            ? chunk.entries.map((entry) => ({
                                entry,
                                line: getCollapsedViewportLine(entry.message, {
                                  projectPath,
                                  toolMapByCallId,
                                  toolInputMapByCallId,
                                }),
                              }))
                            : [];
                        const collapsedLines = collapsedEntries.filter(
                          (
                            item,
                          ): item is {
                            entry: PagedMessageEntry;
                            line: NonNullable<
                              ReturnType<typeof getCollapsedViewportLine>
                            >;
                          } => item.line !== null,
                        );
                        const hiddenTimestampEntries = collapsedEntries
                          .filter(
                            (
                              item,
                            ): item is {
                              entry: PagedMessageEntry & {
                                timestampText: string;
                              };
                              line: null;
                            } =>
                              item.line === null &&
                              typeof item.entry.timestampText === "string",
                          )
                          .map((item) => item.entry);

                        return (
                          <div
                            key={chunk.segmentKey}
                            className="flex min-w-0 flex-col gap-2"
                          >
                            {runSummaryLine}
                            {runFolded ? null : (
                              <div className="flex min-w-0 items-stretch gap-3">
                                <button
                                  type="button"
                                  ref={(node) =>
                                    registerRailButtonRef(
                                      chunk.segmentKey,
                                      node,
                                    )
                                  }
                                  onClick={(
                                    event: MouseEvent<HTMLButtonElement>,
                                  ) => {
                                    if (autoForceBlockMode) {
                                      return;
                                    }
                                    const pointerY =
                                      event.detail === 0 ? null : event.clientY;
                                    toggleDefaultSegment(
                                      chunk.segmentKey,
                                      pointerY,
                                    );
                                  }}
                                  className={`relative w-4 shrink-0 rounded transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/70 ${
                                    autoForceBlockMode
                                      ? "cursor-not-allowed opacity-70"
                                      : ""
                                  }`}
                                  disabled={autoForceBlockMode}
                                  title={
                                    autoForceBlockMode
                                      ? "Block mode is temporarily forced while a permission approval is pending"
                                      : isCollapsed
                                        ? "Expand this default block group"
                                        : "Collapse this default block group"
                                  }
                                  aria-label={
                                    autoForceBlockMode
                                      ? "Block mode is temporarily forced while a permission approval is pending"
                                      : isCollapsed
                                        ? "Expand this default block group"
                                        : "Collapse this default block group"
                                  }
                                >
                                  <span
                                    className={`absolute left-1/2 top-0 h-full w-[2px] -translate-x-1/2 rounded-full transition-colors ${
                                      isCollapsed
                                        ? "bg-zinc-600 hover:bg-zinc-400"
                                        : "bg-zinc-800 hover:bg-zinc-500"
                                    }`}
                                  />
                                </button>

                                <div
                                  className="min-w-0 flex-1"
                                  data-conversation-click-action={
                                    isCollapsed && !autoForceBlockMode
                                      ? "true"
                                      : undefined
                                  }
                                  onClick={(
                                    event: MouseEvent<HTMLDivElement>,
                                  ) => {
                                    if (autoForceBlockMode) {
                                      return;
                                    }
                                    if (
                                      !shouldToggleCollapsedSegmentFromContentClick(
                                        {
                                          isCollapsed,
                                          target: event.target,
                                          currentTarget: event.currentTarget,
                                        },
                                      )
                                    ) {
                                      return;
                                    }
                                    const pointerY =
                                      event.detail === 0 ? null : event.clientY;
                                    toggleDefaultSegment(
                                      chunk.segmentKey,
                                      pointerY,
                                    );
                                  }}
                                >
                                  {isCollapsed ? (
                                    <div className="flex flex-col gap-1.5">
                                      {collapsedLines.length > 0 ||
                                      hiddenTimestampEntries.length > 0 ? (
                                        <>
                                          {collapsedLines.map(
                                            ({ entry, line }) => (
                                              <div
                                                key={entry.entryKey}
                                                data-conversation-message={
                                                  entry.visibleIndex + 1
                                                }
                                                className={`flex min-w-0 items-center gap-2 text-[12px] leading-relaxed ${getCollapsedLineToneClasses(line.tone)}`}
                                                title={line.text}
                                              >
                                                <CollapsedViewportSummary
                                                  line={line}
                                                />
                                                {entry.timestampText && (
                                                  <span className="shrink-0 text-[10px] font-mono text-zinc-400/90">
                                                    {entry.timestampText}
                                                  </span>
                                                )}
                                              </div>
                                            ),
                                          )}
                                          {hiddenTimestampEntries.map(
                                            (entry) => (
                                              <div
                                                key={`${entry.entryKey}:hidden-timestamp`}
                                                data-conversation-message={
                                                  entry.visibleIndex + 1
                                                }
                                                className="flex min-w-0 items-center gap-2 text-[11px] leading-relaxed text-zinc-400/90"
                                              >
                                                <span className="min-w-0 flex-1 truncate text-zinc-500">
                                                  Hidden block
                                                </span>
                                                <span className="shrink-0 text-[10px] font-mono text-zinc-400/90">
                                                  {entry.timestampText}
                                                </span>
                                              </div>
                                            ),
                                          )}
                                        </>
                                      ) : (
                                        <div
                                          data-conversation-message={
                                            chunk.entries[0].visibleIndex + 1
                                          }
                                          className="text-[11px] leading-relaxed text-zinc-500"
                                        >
                                          All blocks in this group are hidden in
                                          text mode.
                                        </div>
                                      )}
                                    </div>
                                  ) : (
                                    <div className="flex flex-col gap-2">
                                      {chunk.entries.map((entry) =>
                                        renderMessageEntry(entry, {
                                          omitTurnFooter:
                                            entry === chunkLastEntry,
                                        }),
                                      )}
                                    </div>
                                  )}
                                </div>
                              </div>
                            )}
                            {trailingTaskCompletion && (
                              <TaskAnswerActions
                                key={`${sessionId}:${trailingTaskCompletion.sequence ?? trailingTaskCompletion.uuid ?? trailingTaskCompletion.turnId}`}
                                sessionId={sessionId}
                                completion={trailingTaskCompletion}
                                onFilePathLinkClick={onFilePathLinkClick}
                              />
                            )}
                            {trailingTurnEnd && renderTurnEnd
                              ? renderTurnEnd(trailingTurnEnd)
                              : null}
                          </div>
                        );
                      },
                    )}
                  </div>
                ))}
              </div>
              <div ref={pendingUserInputRef}>
                {turnError && turnErrorAnchorEntryKey === null ? (
                  <TurnErrorCard
                    {...turnError}
                    messageInTranscript={turnErrorInTranscript}
                  />
                ) : null}
                {pluginHookWait ? (
                  <PluginHookWaitingBanner
                    {...pluginHookWait}
                    variant="inline"
                  />
                ) : null}
                <PendingApprovalRequests
                  requests={pendingApprovalRequests}
                  submittingRequestIds={submittingApprovalRequestIds}
                  errors={approvalErrors}
                  onRespond={submitApprovalResponse}
                />
                {isCodexSession && (
                  <>
                    <AutoReviewActivity
                      key={`review:${sessionId}`}
                      sessionId={sessionId}
                    />
                    <PendingElicitations
                      key={`elicitations:${sessionId}`}
                      sessionId={sessionId}
                      revision={elicitationRevision}
                    />
                  </>
                )}
                <PendingUserInputRequests
                  requests={unattachedUserInputRequests}
                  selectedAnswers={selectedUserInputAnswers}
                  submittingRequestIds={submittingUserInputRequestIds}
                  onSelectOption={handleSelectUserInputOption}
                  onChangeOtherText={handleChangeUserInputOtherText}
                  onSubmitAnswers={handleSubmitUserInputAnswers}
                />
                {Object.entries(userInputErrors).map(([requestId, error]) => (
                  <p
                    key={requestId}
                    role="alert"
                    className="mt-2 text-xs text-red-400"
                  >
                    {error}
                  </p>
                ))}
              </div>
            </div>
          </div>

          <ConversationMessageHover
            key={`${sessionId}:${railCollapsedByDefault}`}
            containerRef={containerRef}
            getMetadata={getHoverMetadata}
          />

          <ConversationNavigator
            key={`navigator:${sessionId}`}
            containerRef={containerRef}
            items={navigationItems}
            onNavigate={(messageNumber) => jumpToMessage(messageNumber, true)}
          />

          {totalMessageCount > 0 && (
            <ConversationPager
              key={`pager:${sessionId}`}
              containerRef={containerRef}
              totalMessages={totalMessageCount}
              messagesPerPage={MESSAGES_PER_PAGE}
              onJumpToMessage={jumpToMessage}
            />
          )}

          {!resizingAnswer && (!isLatestPage || !autoScroll) && (
            <ScrollToBottomButton
              direction={isLatestPage ? "down" : "down-right"}
              bottomOffsetPx={latestButtonBottomOffsetPx}
              onClick={jumpToLatest}
            />
          )}
        </UserInputResizeContainer>
      );
    },
  ),
);

export default SessionView;
