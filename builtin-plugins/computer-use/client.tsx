import { lazy } from "react";
import { MousePointerClick } from "lucide-react";
import type { ClientModule, ViewProps } from "../../plugin-sdk";
import type { ServerCall } from "../own/settings-ui";

const ComputerUseSettings = lazy(() => import("./computer-use-settings"));

const TITLE = "Computer use";

const client: ClientModule = {
  apply(ctx) {
    const call: ServerCall = <T,>(method: string, params?: unknown) =>
      ctx.server.call<T>(method, params, { signal: ctx.signal });
    function Settings(props: ViewProps) {
      return <ComputerUseSettings {...props} call={call} />;
    }
    ctx.settings.register({
      title: TITLE,
      description:
        "Let Codex operate macOS apps through Codex Deck Computer Use, an open source helper that holds the macOS permissions and shows Codex's pointer. Codex gets its tools through an MCP server.",
      icon: MousePointerClick,
      order: 10,
      component: Settings,
    });
    ctx.commands.register({
      id: "computer-use",
      title: TITLE,
      description: "Set up computer use for Codex",
      run: () => ctx.navigate.settings(),
    });
  },
};

export default client;
