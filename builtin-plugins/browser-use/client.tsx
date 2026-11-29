import { lazy } from "react";
import { Globe } from "lucide-react";
import type { ClientModule, ViewProps } from "../../plugin-sdk";
import type { ServerCall } from "../kimi/kimi-ui";

const BrowserUseSettings = lazy(() => import("./browser-use-settings"));

const TITLE = "Browser use";

const client: ClientModule = {
  apply(ctx) {
    const call: ServerCall = <T,>(method: string, params?: unknown) =>
      ctx.server.call<T>(method, params, { signal: ctx.signal });
    const openComputerUse = () =>
      ctx.navigate.settings("codex-deck.computer-use");
    function Settings(props: ViewProps) {
      return (
        <BrowserUseSettings
          {...props}
          call={call}
          openComputerUse={openComputerUse}
        />
      );
    }
    ctx.settings.register({
      title: TITLE,
      description:
        "Let Codex read and operate pages in your Chrome or Edge through the Codex Deck Browser extension, and chat with Codex in the browser side panel.",
      icon: Globe,
      order: 11,
      component: Settings,
    });
    ctx.commands.register({
      id: "browser-use",
      title: TITLE,
      description: "Set up browser control for Codex",
      run: () => ctx.navigate.settings(),
    });
  },
};

export default client;
