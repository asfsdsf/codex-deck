/**
 * Parts of the app under the names of their shipped components, resolved
 * through the plugin registry. Render these, not the components themselves,
 * wherever a plugin's version should show (see plugin-host/component.tsx).
 */
import type { ComponentType } from "react";
import { DeckComponent } from "./plugin-host/component";
import type {
  ShellComponentName,
  ShellComponentProps,
} from "./plugin-host/shell-components";

function part<N extends ShellComponentName>(
  name: N,
): ComponentType<ShellComponentProps[N]> {
  const Part = (props: ShellComponentProps[N]) => (
    <DeckComponent name={name} props={props} />
  );
  Part.displayName = `Part(${name})`;
  return Part;
}

export const CodexHomeSelector = part("app.home-picker");
export const ConfigModal = part("app.settings");
export const OperationalNotices = part("app.notices");
export const PetCompanion = part("app.pet");
export const PetPicker = part("dialog.pets");
export const SessionHeader = part("conversation.header");
export const SessionSearchBar = part("conversation.search");
export const SideChatTabs = part("conversation.side-chats");
export const SessionView = part("conversation.view");
export const EmptyConversation = part("conversation.empty");
export const MessageComposer = part("conversation.composer");
export const SessionDeleteDialog = part("dialog.delete-session");
export const ConversationRewindDialog = part("dialog.rewind");
export const MemoriesModal = part("dialog.memories");
export const ReviewModal = part("dialog.review");
export const AgentWorkspace = part("app.agent-workspace");
export const LlmWorkspace = part("app.chat-workspace");
export const AiWindowHost = part("app.assistant");
export const PluginToastHost = part("app.toasts");
export const NewSessionPopover = part("app.new-session");
export const ConversationCanvas = part("conversation.canvas");
export const DiffGuideViewer = part("conversation.diff-guide");
export const DeckPluginSessionTips = part("conversation.plugin-tips");
export const PluginHookWaitingBanner = part("conversation.hook-wait");
export const HeldElsewhereNotice = part("conversation.held-notice");
export const CodexComposerCard = part("conversation.composer-card");
export const VoiceSessionBar = part("conversation.voice");
export const IdeContextIndicator = part("conversation.ide-context");
export const ThreadAttachments = part("dialog.attachments");
export const AutoReviewDenials = part("dialog.auto-review");
export const DiffSkillInstallDialog = part("dialog.diff-skill");
export const ExtensionDialogs = part("dialog.extensions");
export const McpAdmin = part("dialog.mcp");
export const OrganizationDialogBody = part("dialog.organization");
export const PermissionsPanel = part("dialog.permissions");
export const VoiceSettings = part("dialog.voice-settings");
export const WorktreePanel = part("dialog.worktree");
export const EmptyHeader = part("conversation.empty-header");
export const TerminalHeader = part("terminal.header");
export const WorkflowHeader = part("workflow.header");
export const NativeDialog = part("app.dialog-frame");
export const FullscreenToggleButton = part("app.fullscreen-button");
export const ThemeToggleButton = part("app.theme-button");
