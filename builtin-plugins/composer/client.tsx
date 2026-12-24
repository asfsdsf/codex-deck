import MessageComposer from "../../web/components/message-composer";
import { CodexComposerCard } from "../../web/components/codex-composer-card";
import VoiceSessionBar from "../../web/components/voice-session-bar";
import { IdeContextIndicator } from "../../web/components/ide-context-indicator";
import { partsClient } from "../parts";

export default partsClient({
  "conversation.composer-card": CodexComposerCard,
  "conversation.voice": VoiceSessionBar,
  "conversation.ide-context": IdeContextIndicator,
  "conversation.composer": MessageComposer,
});
