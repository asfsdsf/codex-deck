import { lazy } from "react";
import ConversationRewindDialog from "../../web/components/conversation-rewind-dialog";
import SessionDeleteDialog from "../../web/components/session-delete-dialog";
import { NewSessionPopover } from "../sessions/new-session-popover";
import ThreadAttachments from "../../web/components/thread-attachments";
import { AutoReviewDenials } from "../../web/components/auto-review";
import { DiffSkillInstallDialog } from "../../web/components/diff-guide-viewer";
import ExtensionDialogs from "../../web/components/extension-dialogs";
import McpAdmin from "../../web/components/mcp-admin";
import OrganizationDialogBody from "../../web/components/organization-dialog";
import PermissionsPanel from "../../web/components/permissions-panel";
import VoiceSettings from "../../web/components/voice-settings";
import WorktreePanel from "../../web/components/worktree-panel";
import NativeDialog from "../../web/components/native-dialog";
import { partsClient } from "../parts";
import AgentsDialog from "./agents";
import CollaborationModeDialog from "./collaboration-mode";
import DeleteTerminalDialog from "./delete-terminal";
import DeleteWorkflowDialog from "./delete-workflow";
import NewWorkflowDialog from "./new-workflow";
import RenameSessionDialog from "./rename-session";
import SessionStatusDialog from "./session-status";
import TerminalSkillDialog from "./terminal-skill";
import WorkflowConfirmDialog from "./workflow-confirm";
import WorkflowSkillDialog from "./workflow-skill";

export default partsClient({
  "app.dialog-frame": NativeDialog,
  "app.new-session": NewSessionPopover,
  "dialog.attachments": ThreadAttachments,
  "dialog.auto-review": AutoReviewDenials,
  "dialog.diff-skill": DiffSkillInstallDialog,
  "dialog.extensions": ExtensionDialogs,
  "dialog.mcp": McpAdmin,
  "dialog.organization": OrganizationDialogBody,
  "dialog.permissions": PermissionsPanel,
  "dialog.voice-settings": VoiceSettings,
  "dialog.worktree": WorktreePanel,
  "dialog.agents": AgentsDialog,
  "dialog.collaboration-mode": CollaborationModeDialog,
  "dialog.delete-session": SessionDeleteDialog,
  "dialog.delete-terminal": DeleteTerminalDialog,
  "dialog.delete-workflow": DeleteWorkflowDialog,
  "dialog.memories": lazy(() => import("../../web/components/memories-modal")),
  "dialog.new-workflow": NewWorkflowDialog,
  "dialog.rename-session": RenameSessionDialog,
  "dialog.review": lazy(() => import("../../web/components/review-modal")),
  "dialog.rewind": ConversationRewindDialog,
  "dialog.session-status": SessionStatusDialog,
  "dialog.terminal-skill": TerminalSkillDialog,
  "dialog.workflow-confirm": WorkflowConfirmDialog,
  "dialog.workflow-skill": WorkflowSkillDialog,
});
