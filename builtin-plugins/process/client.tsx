import { lazy } from "react";
import { Terminal } from "lucide-react";
import type { ClientModule } from "../../plugin-sdk";
import {
  readProcessRefreshSettings,
  updateProcessRefreshSettings,
} from "../../web/hooks/use-process-refresh-settings";
import { isProcessRefreshInterval } from "../../web/process-refresh-settings";
import { shellPiece } from "../client-types";

const ProcessView = lazy(() => import("./process-view"));

const TITLE = "Process";
const DESCRIPTION = "Background processes and live output";

const client: ClientModule = {
  apply(ctx) {
    ctx.panes.register("right", {
      id: "process",
      title: TITLE,
      description: DESCRIPTION,
      ai: {
        docPath: "/doc/plugins/codex-deck.process",
        preset:
          "Help diagnose the background processes shown by Codex Deck. Ask for the relevant command and output if unavailable. Curl the live Process documentation URL below if you need Codex Deck process endpoints or pane settings. Explain likely causes and safe checks before suggesting any restart or stop.",
        suggestions: [
          "Why might a process be stuck?",
          "Refresh local processes every second",
        ],
        actions: [
          {
            id: "refresh-interval",
            label: "Change refresh interval",
            description:
              'Change how often this browser refreshes the Process pane. Use args {"mode":"local","seconds":1}. Mode is local or remote. Seconds must be between 0.1 and 60. Keep the other mode unchanged.',
            run({ mode, seconds }) {
              if (
                (mode !== "local" && mode !== "remote") ||
                typeof seconds !== "number" ||
                !isProcessRefreshInterval(seconds * 1000)
              )
                throw new Error(
                  "Choose local or remote and an interval of 0.1 to 60 seconds.",
                );
              updateProcessRefreshSettings({
                ...readProcessRefreshSettings(),
                [mode]: Math.round(seconds * 1000),
              });
              return `This browser refreshes ${mode} processes every ${seconds} s.`;
            },
          },
        ],
      },
      icon: Terminal,
      order: 60,
      component: shellPiece(ProcessView),
    });
    ctx.commands.register({
      id: "ps",
      title: TITLE,
      description: DESCRIPTION,
      requiresSession: true,
      run: () => {
        ctx.navigate.pane("right", "process");
      },
    });
  },
};

export default client;
