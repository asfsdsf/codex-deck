import type { LlmTurn } from "../../llm-types";
import type {
  ConversationMessage,
  CodexCollaborationModeInput,
  SessionCheckout,
} from "../../storage";
import type { AgentComposerState } from "../../../builtin-plugins/agents/types";
import type { BridgeHome, BridgeHomeKind, SessionTurn } from "./types";

/** A destination, using the same ids as the home picker and bridge. */
export interface AiHome extends BridgeHome {
  available: boolean;
  unavailableReason: string | null;
}

/** Each caller gets its own namespace. The key names an assistant, never an existing session. */
export interface AiBinding {
  key: string;
  /** Defaults to the plugin host's Codex home. */
  homeId?: string;
}

export interface AiSessionRef {
  homeId: string;
  kind: BridgeHomeKind;
  /** A bridge session key. Pass it to navigate.session with homeId and cwd. */
  session: string;
  cwd: string | null;
}

/** The workspace home/origin and active session the user was viewing when sending. */
export interface AiSourceContext {
  homeKind: BridgeHomeKind;
  origin: string;
  homeLabel?: string | null;
  sessionId: string | null;
  cwd?: string | null;
}

export interface AiSessionView extends AiSessionRef {
  /** Browser calls return the most recent turns. Open the session for older ones. */
  turns: SessionTurn[];
  /** On request, the original agent or provider messages for SessionView.
   * Codex transcripts use the normal paginated conversation stream. */
  messages?: ConversationMessage[];
  /** Controls advertised by an open agent, when native messages are requested. */
  agentComposer?: AgentComposerState;
  activeTurnId?: string;
  codexQueue?: import("../../codex-thread-queue").CodexThreadQueueSnapshot;
  /** Last workspace source context sent on this bound assistant session. */
  sourceContext?: AiSourceContext;

  /** A checkout or agent session was created but no prompt was accepted yet. */
  needsPreset?: boolean;
  /** First visible native turn index when older browser history is omitted. */
  turnOffset?: number;
  hasEarlier: boolean;
  running: boolean;
  /** An approval or question needs a response. */
  waiting: boolean;
  /** The binding survives a missing or unavailable session so it can be detached. */
  error: string | null;
}

export interface AiSendInput extends AiBinding {
  requestId: string;
  /** Required for a new conversation. Sent before the first user message only. */
  preset?: string;
  text: string;
  /** Absolute project directory. Ignored by chat providers. */
  cwd?: string | null;
  /** Compare before sending. null means the caller saw no binding. */
  expectedSession?: string | null;
  /** Workspace home/origin and active session at send time. */
  sourceContext?: AiSourceContext;
}

export interface AiReceipt extends AiSessionRef {
  requestId: string;
  /** Zero-based position in the native history, also for agents without turn ids. */
  turnIndex: number;
  turnId: string | null;
}

/** Native user controls. A server plugin's automatic sessions stay read-only. */
export interface AiComposerOptions {
  model?: string;
  effort?: string;
  serviceTier?: string | null;
  collaborationMode?: CodexCollaborationModeInput | null;
  /** Only used when creating the thread, and checked against the home catalog. */
  permissionKey?: string;
  /** Interactive first send only. The binding follows the resulting checkout. */
  checkout?: SessionCheckout;
  agentSelection?: import("../../../plugin-sdk").AgentDraftSelection;
  /** Image or audio data URLs supplied by the native message composer. */
  attachments?: string[];
}

export interface AiInteractiveSendInput extends AiSendInput {
  expectedSession: string | null;
  composer?: AiComposerOptions;
}

export interface AiService {
  homes(): Promise<AiHome[]>;
  /** Read the source host's last destination for a key, or save it by passing homeId. */
  destination(input: AiBinding): Promise<string | null>;
  /** Reading an unbound assistant never starts a session. */
  get(
    input: AiBinding & { includeMessages?: boolean },
  ): Promise<AiSessionView | null>;
  send(input: AiSendInput): Promise<AiReceipt>;
  /** Update the recorded workspace source context for a bound session (e.g. after steering/queueing). */
  syncContext(
    input: AiBinding & { session: string; sourceContext: AiSourceContext },
  ): Promise<{ updated: boolean }>;
  /** Detach only the session the caller saw. Its native history is kept. */
  unbind(input: AiBinding & { session: string }): Promise<{ removed: boolean }>;
  /** Server plugins only. Wait for this request's reply. Aborting stops the wait. */
  complete(
    input: AiSendInput,
    options?: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<AiReceipt & { text: string }>;
}

interface CreatedAiSession {
  session: string;
  cwd: string;
  /** The session exists, but applying the requested settings failed. */
  setupError?: string;
}

/** Native operations owned by the app. No plugin or HTTP caller chooses a thread to drive. */
export interface CoreAiDeps {
  codex: {
    create(
      cwd: string,
      options: Pick<AiComposerOptions, "permissionKey" | "checkout">,
    ): Promise<CreatedAiSession>;
    send(
      threadId: string,
      text: string,
      preset?: string,
      composer?: AiComposerOptions,
    ): Promise<{ turnId: string | null }>;
  };
  agent?: {
    homes(): Promise<AiHome[]>;
    create(
      agentId: string,
      cwd: string,
      options: Pick<AiComposerOptions, "checkout" | "agentSelection">,
    ): Promise<CreatedAiSession>;
    read(
      key: string,
      cwd: string,
    ): Promise<{
      messages: ConversationMessage[];
      running: boolean;
      waiting: boolean;
      composer?: AgentComposerState;
    }>;
    send(
      key: string,
      text: string,
      preset?: string,
      images?: { data: string; mimeType: string }[],
    ): Promise<void>;
  };
  chat: {
    read(
      providerId: string,
      conversationId: string,
    ): Promise<{ turns: LlmTurn[] }>;
    send(
      providerId: string,
      conversationId: string,
      input: {
        requestId: string;
        expectedTurns: number;
        message: string;
        images?: string[];
        model?: string;
        reasoningEffort?: string;
      },
      preset?: string,
    ): Promise<void>;
  };
}
