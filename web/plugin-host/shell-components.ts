/**
 * The parts of the app that built-ins implement and plugins can replace
 * (`ctx.components.register`), with the props the app gives each. Types only:
 * the shell never imports an implementation. The SDK's `DeckComponentPropsMap`
 * documents the subset of these props that plugins can rely on.
 */
import type { ComponentProps, ComponentType } from "react";
import type AgentsDialog from "../../builtin-plugins/dialogs/agents";
import type CollaborationModeDialog from "../../builtin-plugins/dialogs/collaboration-mode";
import type DeleteTerminalDialog from "../../builtin-plugins/dialogs/delete-terminal";
import type DeleteWorkflowDialog from "../../builtin-plugins/dialogs/delete-workflow";
import type NewWorkflowDialog from "../../builtin-plugins/dialogs/new-workflow";
import type RenameSessionDialog from "../../builtin-plugins/dialogs/rename-session";
import type SessionStatusDialog from "../../builtin-plugins/dialogs/session-status";
import type TerminalSkillDialog from "../../builtin-plugins/dialogs/terminal-skill";
import type WorkflowConfirmDialog from "../../builtin-plugins/dialogs/workflow-confirm";
import type WorkflowSkillDialog from "../../builtin-plugins/dialogs/workflow-skill";
import type EmptyConversation from "../../builtin-plugins/conversation/empty";
import type CodexHomeSelector from "../components/codex-home-selector";
import type ConfigModal from "../components/config-modal";
import type ConversationRewindDialog from "../components/conversation-rewind-dialog";
import type MemoriesModal from "../components/memories-modal";
import type MessageComposer from "../components/message-composer";
import type OperationalNotices from "../components/operational-notices";
import type { PetCompanion, PetPicker } from "../components/pet-companion";
import type ReviewModal from "../components/review-modal";
import type SessionDeleteDialog from "../components/session-delete-dialog";
import type {
  FullscreenToggleButton,
  SessionHeader,
  SessionSearchBar,
  ThemeToggleButton,
} from "../components/session-header";
import type SessionView from "../components/session-view";
import type SideChatTabs from "../components/side-chat-tabs";
import type { AgentWorkspace } from "../../builtin-plugins/agents/workspace";
import type { LlmWorkspace } from "../components/llm-workspace";
import type { AiWindowHost } from "../ai/ai-window";
import type { PluginToastHost } from "./toasts";
import type { NewSessionPopover } from "../../builtin-plugins/sessions/new-session-popover";
import type ConversationCanvas from "../components/conversation-canvas";
import type { DiffGuideViewer } from "../components/diff-guide-viewer";
import type { DeckPluginSessionTips } from "../components/deck-plugin-contributions";
import type { PluginHookWaitingBanner } from "../components/deck-plugin-contributions";
import type { HeldElsewhereNotice } from "../components/held-elsewhere-notice";
import type { CodexComposerCard } from "../components/codex-composer-card";
import type VoiceSessionBar from "../components/voice-session-bar";
import type { IdeContextIndicator } from "../components/ide-context-indicator";
import type ThreadAttachments from "../components/thread-attachments";
import type { AutoReviewDenials } from "../components/auto-review";
import type { DiffSkillInstallDialog } from "../components/diff-guide-viewer";
import type ExtensionDialogs from "../components/extension-dialogs";
import type McpAdmin from "../components/mcp-admin";
import type OrganizationDialogBody from "../components/organization-dialog";
import type PermissionsPanel from "../components/permissions-panel";
import type VoiceSettings from "../components/voice-settings";
import type WorktreePanel from "../components/worktree-panel";
import type { EmptyHeader } from "../../builtin-plugins/conversation/headers";
import type { TerminalHeader } from "../../builtin-plugins/conversation/headers";
import type { WorkflowHeader } from "../../builtin-plugins/conversation/headers";
import type NativeDialog from "../components/native-dialog";

export interface ShellComponentProps {
  "app.dialog-frame": ComponentProps<typeof NativeDialog>;
  "app.fullscreen-button": ComponentProps<typeof FullscreenToggleButton>;
  "app.theme-button": ComponentProps<typeof ThemeToggleButton>;
  "app.agent-workspace": ComponentProps<typeof AgentWorkspace>;
  "app.chat-workspace": ComponentProps<typeof LlmWorkspace>;
  "app.assistant": ComponentProps<typeof AiWindowHost>;
  "app.toasts": ComponentProps<typeof PluginToastHost>;
  "app.new-session": ComponentProps<typeof NewSessionPopover>;
  "conversation.canvas": ComponentProps<typeof ConversationCanvas>;
  "conversation.diff-guide": ComponentProps<typeof DiffGuideViewer>;
  "conversation.plugin-tips": ComponentProps<typeof DeckPluginSessionTips>;
  "conversation.hook-wait": ComponentProps<typeof PluginHookWaitingBanner>;
  "conversation.held-notice": ComponentProps<typeof HeldElsewhereNotice>;
  "conversation.composer-card": ComponentProps<typeof CodexComposerCard>;
  "conversation.voice": ComponentProps<typeof VoiceSessionBar>;
  "conversation.ide-context": ComponentProps<typeof IdeContextIndicator>;
  "dialog.attachments": ComponentProps<typeof ThreadAttachments>;
  "dialog.auto-review": ComponentProps<typeof AutoReviewDenials>;
  "dialog.diff-skill": ComponentProps<typeof DiffSkillInstallDialog>;
  "dialog.extensions": ComponentProps<typeof ExtensionDialogs>;
  "dialog.mcp": ComponentProps<typeof McpAdmin>;
  "dialog.organization": ComponentProps<typeof OrganizationDialogBody>;
  "dialog.permissions": ComponentProps<typeof PermissionsPanel>;
  "dialog.voice-settings": ComponentProps<typeof VoiceSettings>;
  "dialog.worktree": ComponentProps<typeof WorktreePanel>;
  "conversation.empty-header": ComponentProps<typeof EmptyHeader>;
  "terminal.header": ComponentProps<typeof TerminalHeader>;
  "workflow.header": ComponentProps<typeof WorkflowHeader>;
  "app.home-picker": ComponentProps<typeof CodexHomeSelector>;
  "app.settings": ComponentProps<typeof ConfigModal>;
  "app.notices": ComponentProps<typeof OperationalNotices>;
  "app.pet": ComponentProps<typeof PetCompanion>;
  "conversation.header": ComponentProps<typeof SessionHeader>;
  "conversation.search": ComponentProps<typeof SessionSearchBar>;
  "conversation.side-chats": ComponentProps<typeof SideChatTabs>;
  "conversation.view": ComponentProps<typeof SessionView>;
  "conversation.empty": ComponentProps<typeof EmptyConversation>;
  "conversation.composer": ComponentProps<typeof MessageComposer>;
  "dialog.agents": ComponentProps<typeof AgentsDialog>;
  "dialog.collaboration-mode": ComponentProps<typeof CollaborationModeDialog>;
  "dialog.delete-session": ComponentProps<typeof SessionDeleteDialog>;
  "dialog.delete-terminal": ComponentProps<typeof DeleteTerminalDialog>;
  "dialog.delete-workflow": ComponentProps<typeof DeleteWorkflowDialog>;
  "dialog.memories": ComponentProps<typeof MemoriesModal>;
  "dialog.new-workflow": ComponentProps<typeof NewWorkflowDialog>;
  "dialog.pets": ComponentProps<typeof PetPicker>;
  "dialog.rename-session": ComponentProps<typeof RenameSessionDialog>;
  "dialog.review": ComponentProps<typeof ReviewModal>;
  "dialog.rewind": ComponentProps<typeof ConversationRewindDialog>;
  "dialog.session-status": ComponentProps<typeof SessionStatusDialog>;
  "dialog.terminal-skill": ComponentProps<typeof TerminalSkillDialog>;
  "dialog.workflow-confirm": ComponentProps<typeof WorkflowConfirmDialog>;
  "dialog.workflow-skill": ComponentProps<typeof WorkflowSkillDialog>;
}

export type ShellComponentName = keyof ShellComponentProps;

/** Implementations of a built-in, checked against the props the app passes. */
export type ShellComponents = {
  [N in ShellComponentName]?: ComponentType<ShellComponentProps[N]>;
};
