import { PluginError } from "../../api/plugins/errors";
import type { PluginDefinition, ServiceObject } from "../../api/plugins/types";
import { kimiCodexAccess } from "../computer-use/server";
import { sharedKimiHost, type KimiHost } from "../kimi/kimi-cu";
import {
  BROWSER_USE_METHODS,
  type KimiBrowser,
  type KimiBrowserStatus,
} from "../kimi/types";
import { sharedBrowserControl, type BrowserControl } from "../own/browser";
import { sharedHelper, type ComputerUseHelper } from "../own/helper";
import { OWN_BROWSER_METHODS } from "../own/types";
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

export interface BrowserUseServerOptions {
  kimi?: () => KimiHost;
  helper?: () => ComputerUseHelper;
  control?: () => BrowserControl;
  /** This Codex Deck's address, published for the extension's side panel. */
  deckUrl?: () => string | null;
}

/**
 * The Browser use built-in. Codex reads and operates pages in the user's
 * Chrome or Edge through Codex Deck's own extension, bridge and MCP server
 * (browser-control/, browser-extension/), or, as an alternative, through the
 * Kimi browser extension.
 */
export function browserUseServer(
  options: BrowserUseServerOptions = {},
): PluginDefinition {
  return {
    inject: { optional: ["codex"] },
    provides: [BROWSER_USE_PLUGIN_ID],
    apply(ctx) {
      const kimi = (options.kimi ?? sharedKimiHost)();
      const helper = (options.helper ?? sharedHelper)();
      const control = (options.control ?? sharedBrowserControl)();
      const { codex, configPath } = kimiCodexAccess(ctx);
      const deckUrl = () => options.deckUrl?.() ?? null;
      const publish = async () => {
        const url = deckUrl();
        // Only for the user's own Codex home: a dev or test server on another
        // home must not become the side panel's Codex Deck.
        if (!url || !ctx.home.isMain) return;
        if (!control.isDefaultCodexHome(ctx.home.path)) return;
        await control
          .publishDeck(url)
          .catch((error) =>
            ctx.logger.warn("Could not publish deck.json", String(error)),
          );
      };
      const service = {
        status: async () => {
          await publish();
          return control.status(
            codex(),
            configPath,
            deckUrl(),
            await helper.hostName(),
          );
        },
        buildExtension: () => control.buildExtension(),
        startBridge: async () => {
          await publish();
          return control.startBridge(false);
        },
        restartBridge: async () => {
          await publish();
          return control.startBridge(true);
        },
        openExtensionsPage: (params: unknown) =>
          control.openExtensionsPage(browserOf(params)),
        revealExtension: () => control.revealExtension(),
        openSetupGuide: () => control.openSetupGuide(helper, deckUrl()),
        connectCodex: async () => {
          await publish();
          const result = await control.connectCodex(codex(), configPath);
          await control.startBridge(false).catch(() => {});
          return result;
        },
        disconnectCodex: () => control.disconnectCodex(codex(), configPath),
        // Kimi browser extension, as an alternative.
        kimi_status: async (): Promise<KimiBrowserStatus> => {
          const [status, bridge, browsers] = await Promise.all([
            kimi.status(codex(), configPath),
            kimi.bridgeStatus(),
            kimi.browsers(),
          ]);
          return { ...status, bridge, browsers };
        },
        kimi_openControlPanel: () => kimi.openControlPanel(),
        kimi_openExtensionStore: (params: unknown) =>
          kimi.openExtensionStore(browserOf(params)),
        kimi_startBridge: () => kimi.startBridge(false),
        kimi_restartBridge: () => kimi.startBridge(true),
        kimi_connectCodex: () => kimi.connectCodex(codex(), configPath),
        kimi_disconnectCodex: () => kimi.disconnectCodex(codex(), configPath),
      };
      ctx.provide(BROWSER_USE_PLUGIN_ID, service as unknown as ServiceObject, {
        expose: [
          ...OWN_BROWSER_METHODS,
          ...BROWSER_USE_METHODS.map((method) => `kimi_${method}`),
        ],
      });

      // In the runner of the main home: keep the bridge up for users who set
      // it up before (bridge.json exists), so the extension reconnects.
      if (ctx.home.isMain)
        ctx.child({
          inject: ["lease"],
          apply(run) {
            run.setTimeout(() => {
              if (!control.wasUsed()) return;
              void publish()
                .then(() => control.startBridge(false))
                .catch((error) =>
                  run.logger.warn(
                    "Browser bridge did not start",
                    String(error),
                  ),
                );
            }, 0);
          },
        });
    },
  };
}
