import { AiWindowHost } from "../../web/ai/ai-window";
import { PluginToastHost } from "../../web/plugin-host/toasts";
import { partsClient } from "../parts";

export default partsClient({
  "app.assistant": AiWindowHost,
  "app.toasts": PluginToastHost,
});
