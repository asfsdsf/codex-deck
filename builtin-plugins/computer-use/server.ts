import { join } from "node:path";
import { PluginError } from "../../api/plugins/errors";
import type {
  PluginContext,
  PluginDefinition,
  ServiceObject,
} from "../../api/plugins/types";
import { sharedHelper, type ComputerUseHelper } from "../own/helper";
import type { CodexMcpConfigAccess } from "../own/system";
import {
  OWN_COMPUTER_USE_METHODS,
  type HelperSwitches,
  type PermissionKind,
} from "../own/types";
import { serviceInput } from "../panes/service-input";

export const COMPUTER_USE_PLUGIN_ID = "codex-deck.computer-use";

const PERMISSION_KINDS: readonly PermissionKind[] = [
  "accessibility",
  "screen-recording",
];
const SWITCHES: ReadonlyArray<keyof HelperSwitches> = [
  "computerUse",
  "browser",
  "showCursor",
  "livePreviews",
];

export function permissionKind(params: unknown): PermissionKind {
  const kind = serviceInput(params).kind;
  if (!PERMISSION_KINDS.includes(kind as PermissionKind))
    throw new PluginError(
      "invalid-input",
      `kind must be one of ${PERMISSION_KINDS.join(", ")}.`,
    );
  return kind as PermissionKind;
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
export function codexAccess(ctx: PluginContext) {
  return {
    codex: () => (ctx.get("codex") ?? null) as CodexMcpConfigAccess | null,
    configPath: join(ctx.home.path, "config.toml"),
  };
}

export interface ComputerUseServerOptions {
  helper?: () => ComputerUseHelper;
  /** This Codex Deck's address, for the helper panel's Settings button. */
  deckUrl?: () => string | null;
}

/**
 * The Computer use built-in. Codex operates Windows and macOS apps through Codex Deck's
 * own open source helper (native/computer-use, installed as "Codex Deck
 * Computer Use.app").
 */
export function computerUseServer(
  options: ComputerUseServerOptions = {},
): PluginDefinition {
  return {
    inject: { optional: ["codex"] },
    provides: [COMPUTER_USE_PLUGIN_ID],
    apply(ctx) {
      const helper = (options.helper ?? sharedHelper)();
      const { codex, configPath } = codexAccess(ctx);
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
        revokeAppPermission: (params: unknown) => {
          const { id } = serviceInput(params);
          if (typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id))
            throw new PluginError(
              "invalid-input",
              "id must be an application permission id.",
            );
          return helper.revokeAppPermission(id);
        },
        revokeAllAppPermissions: () => helper.revokeAppPermission("all"),
      };
      ctx.provide(COMPUTER_USE_PLUGIN_ID, service as unknown as ServiceObject, {
        expose: [...OWN_COMPUTER_USE_METHODS],
      });
    },
  };
}
