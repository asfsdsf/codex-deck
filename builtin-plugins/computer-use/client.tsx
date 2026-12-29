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
        "Let Codex read and operate Windows and macOS apps through Codex Deck’s native helper and MCP server.",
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
