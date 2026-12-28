/**
 * The part of ACP (Agent Client Protocol, protocol version 1) this built-in
 * speaks, as plain types. Fields Codex Deck does not read are left out;
 * agents may send more, and newer optional fields are read defensively.
 * https://agentclientprotocol.com/protocol/schema
 */

export const ACP_PROTOCOL_VERSION = 1;

export type AcpContentBlock =
  | { type: "text"; text: string }
  | {
      type: "image";
      data: string;
      mimeType: string;
      uri?: string | null;
      /** Server-side file path for history replay (served lazily by address). */
      filePath?: string;
    }
  | { type: "audio"; data: string; mimeType: string }
  | {
      type: "resource_link";
      uri: string;
      name: string;
      title?: string | null;
    }
  | {
      type: "resource";
      resource: {
        uri: string;
        text?: string;
        blob?: string;
        mimeType?: string;
      };
    };

export type AcpToolKind =
  | "read"
  | "edit"
  | "delete"
  | "move"
  | "search"
  | "execute"
  | "think"
  | "fetch"
  | "switch_mode"
  | "other";

export type AcpToolCallStatus =
  | "pending"
  | "in_progress"
  | "completed"
  | "failed";

export type AcpToolCallContent =
  | { type: "content"; content: AcpContentBlock }
  | { type: "diff"; path: string; oldText?: string | null; newText: string }
  | { type: "terminal"; terminalId: string };

export interface AcpToolCallLocation {
  path: string;
  line?: number | null;
}

export interface AcpToolCallFields {
  toolCallId: string;
  title?: string | null;
  kind?: AcpToolKind | null;
  status?: AcpToolCallStatus | null;
  content?: AcpToolCallContent[] | null;
  locations?: AcpToolCallLocation[] | null;
  rawInput?: unknown;
  rawOutput?: unknown;
}

export interface AcpPlanEntry {
  content: string;
  priority?: string;
  status: "pending" | "in_progress" | "completed";
}

export interface AcpSessionMode {
  id: string;
  name: string;
  description?: string | null;
}

export interface AcpModeState {
  currentModeId: string;
  availableModes: AcpSessionMode[];
}

/** The unstable model selector some agents still send. */
export interface AcpModelState {
  currentModelId: string;
  availableModels: {
    modelId: string;
    name: string;
    description?: string | null;
  }[];
}

export interface AcpConfigSelectOption {
  value: string;
  name: string;
  description?: string | null;
}

export type AcpConfigOption =
  | {
      id: string;
      name: string;
      description?: string | null;
      /** "mode", "model", "thought_level" or an agent's own (`_name`). */
      category?: string | null;
      type: "select";
      currentValue: string;
      options:
        | AcpConfigSelectOption[]
        | { group: string; name: string; options: AcpConfigSelectOption[] }[];
    }
  | {
      id: string;
      name: string;
      description?: string | null;
      category?: string | null;
      type: "boolean";
      currentValue: boolean;
    };

export interface AcpAvailableCommand {
  name: string;
  description: string;
  input?: { hint?: string } | null;
}

export type AcpSessionUpdate =
  | {
      sessionUpdate:
        | "user_message_chunk"
        | "agent_message_chunk"
        | "agent_thought_chunk";
      content: AcpContentBlock;
      messageId?: string | null;
    }
  | ({ sessionUpdate: "tool_call" } & AcpToolCallFields)
  | ({ sessionUpdate: "tool_call_update" } & AcpToolCallFields)
  | { sessionUpdate: "plan"; entries: AcpPlanEntry[] }
  | {
      sessionUpdate: "available_commands_update";
      availableCommands: AcpAvailableCommand[];
    }
  | { sessionUpdate: "current_mode_update"; currentModeId: string }
  | { sessionUpdate: "config_option_update"; configOptions: AcpConfigOption[] }
  | {
      sessionUpdate: "session_info_update";
      title?: string | null;
      updatedAt?: string | null;
    }
  | { sessionUpdate: string; [key: string]: unknown };

export interface AcpSessionNotification {
  sessionId: string;
  update: AcpSessionUpdate;
}

export interface AcpAuthMethod {
  id: string;
  name: string;
  description?: string | null;
}

export interface AcpInitializeResponse {
  protocolVersion: number;
  agentCapabilities?: {
    loadSession?: boolean;
    promptCapabilities?: {
      image?: boolean;
      audio?: boolean;
      embeddedContext?: boolean;
    };
    sessionCapabilities?: {
      list?: object | null;
      resume?: object | null;
      close?: object | null;
    } | null;
  };
  authMethods?: AcpAuthMethod[];
  agentInfo?: { name?: string; title?: string | null; version?: string } | null;
}

export interface AcpSessionSetup {
  modes?: AcpModeState | null;
  models?: AcpModelState | null;
  configOptions?: AcpConfigOption[] | null;
}

export interface AcpNewSessionResponse extends AcpSessionSetup {
  sessionId: string;
}

export interface AcpSessionInfo {
  sessionId: string;
  cwd: string;
  title?: string | null;
  updatedAt?: string | null;
}

export interface AcpListSessionsResponse {
  sessions: AcpSessionInfo[];
  nextCursor?: string | null;
}

export type AcpStopReason =
  | "end_turn"
  | "max_tokens"
  | "max_turn_requests"
  | "refusal"
  | "cancelled";

export interface AcpPromptResponse {
  stopReason: AcpStopReason;
}

export interface AcpPermissionOption {
  optionId: string;
  name: string;
  kind:
    | "allow_once"
    | "allow_always"
    | "reject_once"
    | "reject_always"
    | string;
}

export interface AcpRequestPermissionRequest {
  sessionId: string;
  toolCall: AcpToolCallFields;
  options: AcpPermissionOption[];
}

export type AcpPermissionOutcome =
  | { outcome: "cancelled" }
  | { outcome: "selected"; optionId: string };

/** JSON-RPC errors ACP names. */
export const ACP_ERRORS = {
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  authRequired: -32000,
  resourceNotFound: -32002,
} as const;
