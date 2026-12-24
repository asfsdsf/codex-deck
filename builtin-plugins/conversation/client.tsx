import OperationalNotices from "../../web/components/operational-notices";
import {
  FullscreenToggleButton,
  ThemeToggleButton,
  SessionHeader,
  SessionSearchBar,
} from "../../web/components/session-header";
import SessionView from "../../web/components/session-view";
import SideChatTabs from "../../web/components/side-chat-tabs";
import ConversationCanvas from "../../web/components/conversation-canvas";
import { DiffGuideViewer } from "../../web/components/diff-guide-viewer";
import { DeckPluginSessionTips } from "../../web/components/deck-plugin-contributions";
import { PluginHookWaitingBanner } from "../../web/components/deck-plugin-contributions";
import { HeldElsewhereNotice } from "../../web/components/held-elsewhere-notice";
import { EmptyHeader } from "./headers";
import { TerminalHeader } from "./headers";
import { WorkflowHeader } from "./headers";
import { partsClient } from "../parts";
import EmptyConversation from "./empty";

export default partsClient({
  "app.fullscreen-button": FullscreenToggleButton,
  "app.theme-button": ThemeToggleButton,
  "conversation.canvas": ConversationCanvas,
  "conversation.diff-guide": DiffGuideViewer,
  "conversation.plugin-tips": DeckPluginSessionTips,
  "conversation.hook-wait": PluginHookWaitingBanner,
  "conversation.held-notice": HeldElsewhereNotice,
  "conversation.empty-header": EmptyHeader,
  "terminal.header": TerminalHeader,
  "workflow.header": WorkflowHeader,
  "app.notices": OperationalNotices,
  "conversation.header": SessionHeader,
  "conversation.search": SessionSearchBar,
  "conversation.side-chats": SideChatTabs,
  "conversation.view": SessionView,
  "conversation.empty": EmptyConversation,
});
