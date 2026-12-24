import { AgentWorkspace } from "../agents/workspace";
import { LlmWorkspace } from "../../web/components/llm-workspace";
import { partsClient } from "../parts";

export default partsClient({
  "app.agent-workspace": AgentWorkspace,
  "app.chat-workspace": LlmWorkspace,
});
