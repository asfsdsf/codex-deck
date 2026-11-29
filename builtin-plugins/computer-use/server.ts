import { join } from "node:path";
import { PluginError } from "../../api/plugins/errors";
import type {
  PluginContext,
  PluginDefinition,
  ServiceObject,
} from "../../api/plugins/types";
import {
  sharedKimiHost,
  type CodexMcpConfigAccess,
  type KimiHost,
} from "../kimi/kimi-cu";
import { COMPUTER_USE_METHODS, type KimiPermissionKind } from "../kimi/types";
import { sharedHelper, type ComputerUseHelper } from "../own/helper";
import { OWN_COMPUTER_USE_METHODS, type HelperSwitches } from "../own/types";
import { serviceInput } from "../panes/service-input";

export const COMPUTER_USE_PLUGIN_ID = "codex-deck.computer-use";

const PERMISSION_KINDS: readonly KimiPermissionKind[] = [
  "accessibility",
  "screen-recording",
];
const SWITCHES: ReadonlyArray<keyof HelperSwitches> = [
  "computerUse",
  "browser",
  "showCursor",
];

export function permissionKind(params: unknown): KimiPermissionKind {
  const kind = serviceInput(params).kind;
  if (!PERMISSION_KINDS.includes(kind as KimiPermissionKind))
    throw new PluginError(
      "invalid-input",
      `kind must be one of ${PERMISSION_KINDS.join(", ")}.`,
    );
  return kind as KimiPermissionKind;
}

function switchInput(params: unknown): {
  name: keyof HelperSwitches;
  value: boolean;
} {
  const input = serviceInput(params);
  if (
    !SWITCHES.includes(input.name as keyof HelperSwitches) ||
    typeof input.value !== "boolean"
  )
    throw new PluginError(
      "invalid-input",
      `name must be one of ${SWITCHES.join(", ")} and value a boolean.`,
    );
  return { name: input.name as keyof HelperSwitches, value: input.value };
}

/** How a built-in reaches Codex config for the home it serves. */
export function kimiCodexAccess(ctx: PluginContext) {
  return {
    codex: () => (ctx.get("codex") ?? null) as CodexMcpConfigAccess | null,
    configPath: join(ctx.home.path, "config.toml"),
  };
}

/** The Kimi Computer Use methods, offered as an alternative engine (`kimi_<method>`). */
export function kimiMethods(
  kimi: KimiHost,
  codex: () => CodexMcpConfigAccess | null,
  configPath: string,
) {
  return {
    kimi_status: () => kimi.status(codex(), configPath),
    kimi_check: () => kimi.healthCheck(),
    kimi_openControlPanel: () => kimi.openControlPanel(),
    kimi_openPermissionGuide: () => kimi.openPermissionGuide(),
    kimi_requestPermission: (params: unknown) =>
      kimi.requestPermission(permissionKind(params)),
    kimi_openSystemSettings: (params: unknown) =>
      kimi.openSystemSettings(permissionKind(params)),
    kimi_connectCodex: () => kimi.connectCodex(codex(), configPath),
    kimi_disconnectCodex: () => kimi.disconnectCodex(codex(), configPath),
    kimi_repairService: () => kimi.repairService(),
    kimi_install: () => kimi.install(),
  };
}

export interface ComputerUseServerOptions {
  kimi?: () => KimiHost;
  helper?: () => ComputerUseHelper;
  /** This Codex Deck's address, for the helper panel's Settings button. */
  deckUrl?: () => string | null;
}

/**
 * The Computer use built-in. Codex operates macOS apps through Codex Deck's
 * own open source helper (native/computer-use, installed as "Codex Deck
 * Computer Use.app"), or, as an alternative, through Moonshot's KimiCU.app.
 */
export function computerUseServer(
  options: ComputerUseServerOptions = {},
): PluginDefinition {
  return {
    inject: { optional: ["codex"] },
    provides: [COMPUTER_USE_PLUGIN_ID],
    apply(ctx) {
      const kimi = (options.kimi ?? sharedKimiHost)();
      const helper = (options.helper ?? sharedHelper)();
      const { codex, configPath } = kimiCodexAccess(ctx);
      const service = {
        status: () => helper.status(codex(), configPath),
        check: () => helper.check(),
        install: () => helper.install(),
        installCommandLineTools: () => helper.installCommandLineTools(),
        setUpSigning: () => helper.setUpSigning(),
        openPanel: () =>
          helper.openPanel({
            deckUrl: options.deckUrl?.() ?? null,
            extensionDir: join(helper.root, "dist", "browser-extension"),
          }),
        openGuide: () => helper.openGuide(),
        previewCursor: () => helper.previewCursor(),
        requestPermission: (params: unknown) =>
          helper.requestPermission(permissionKind(params)),
        openSystemSettings: (params: unknown) =>
          helper.openSystemSettings(permissionKind(params)),
        setSwitch: (params: unknown) => {
          const { name, value } = switchInput(params);
          return helper.setSwitch(name, value);
        },
        connectCodex: () => helper.connectCodex(codex(), configPath),
        disconnectCodex: () => helper.disconnectCodex(codex(), configPath),
        ...kimiMethods(kimi, codex, configPath),
      };
      ctx.provide(COMPUTER_USE_PLUGIN_ID, service as unknown as ServiceObject, {
        expose: [
          ...OWN_COMPUTER_USE_METHODS,
          ...COMPUTER_USE_METHODS.map((method) => `kimi_${method}`),
        ],
      });
    },
  };
}
