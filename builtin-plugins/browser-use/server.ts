import { PluginError } from "../../api/plugins/errors";
import type { PluginDefinition, ServiceObject } from "../../api/plugins/types";
import { kimiCodexAccess } from "../computer-use/server";
import { sharedKimiHost, type KimiHost } from "../kimi/kimi-cu";
import {
  BROWSER_USE_METHODS,
  type KimiBrowser,
  type KimiBrowserStatus,
} from "../kimi/types";
import { serviceInput } from "../panes/service-input";

export const BROWSER_USE_PLUGIN_ID = "codex-deck.browser-use";

const BROWSERS: readonly KimiBrowser[] = ["chrome", "edge"];

function browserOf(params: unknown): KimiBrowser {
  const browser = serviceInput(params).browser;
  if (!BROWSERS.includes(browser as KimiBrowser))
    throw new PluginError(
      "invalid-input",
      `browser must be one of ${BROWSERS.join(", ")}.`,
    );
  return browser as KimiBrowser;
}

/**
 * The Browser use built-in: Codex reads and operates pages in the user's
 * Chrome or Edge through the Kimi browser extension, its local bridge daemon
 * (kimi-webbridge) and the same KimiCU MCP server as Computer use.
 */
export function browserUseServer(
  host: () => KimiHost = sharedKimiHost,
): PluginDefinition {
  return {
    inject: { optional: ["codex"] },
    provides: [BROWSER_USE_PLUGIN_ID],
    apply(ctx) {
      const kimi = host();
      const { codex, configPath } = kimiCodexAccess(ctx);
      const service = {
        status: async (): Promise<KimiBrowserStatus> => {
          const [status, bridge, browsers] = await Promise.all([
            kimi.status(codex(), configPath),
            kimi.bridgeStatus(),
            kimi.browsers(),
          ]);
          return { ...status, bridge, browsers };
        },
        openControlPanel: () => kimi.openControlPanel(),
        openExtensionStore: (params: unknown) =>
          kimi.openExtensionStore(browserOf(params)),
        startBridge: () => kimi.startBridge(false),
        restartBridge: () => kimi.startBridge(true),
        connectCodex: () => kimi.connectCodex(codex(), configPath),
        disconnectCodex: () => kimi.disconnectCodex(codex(), configPath),
      };
      ctx.provide(BROWSER_USE_PLUGIN_ID, service as unknown as ServiceObject, {
        expose: BROWSER_USE_METHODS,
      });
    },
  };
}
