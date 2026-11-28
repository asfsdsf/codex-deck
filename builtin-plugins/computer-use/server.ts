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
import { serviceInput } from "../panes/service-input";

export const COMPUTER_USE_PLUGIN_ID = "codex-deck.computer-use";

const PERMISSION_KINDS: readonly KimiPermissionKind[] = [
  "accessibility",
  "screen-recording",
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

/** How a Kimi built-in reaches Codex config for the home it serves. */
export function kimiCodexAccess(ctx: PluginContext) {
  return {
    codex: () => (ctx.get("codex") ?? null) as CodexMcpConfigAccess | null,
    configPath: join(ctx.home.path, "config.toml"),
  };
}

/**
 * The Computer use built-in: Codex operates macOS apps through Moonshot's
 * KimiCU.app. Its service (browser-callable) reports KimiCU's state, opens
 * KimiCU's native panel and permission guide on this machine, and adds or
 * removes the KimiCU MCP server in this home's Codex config.
 */
export function computerUseServer(
  host: () => KimiHost = sharedKimiHost,
): PluginDefinition {
  return {
    inject: { optional: ["codex"] },
    provides: [COMPUTER_USE_PLUGIN_ID],
    apply(ctx) {
      const kimi = host();
      const { codex, configPath } = kimiCodexAccess(ctx);
      const service = {
        status: () => kimi.status(codex(), configPath),
        check: () => kimi.healthCheck(),
        openControlPanel: () => kimi.openControlPanel(),
        openPermissionGuide: () => kimi.openPermissionGuide(),
        requestPermission: (params: unknown) =>
          kimi.requestPermission(permissionKind(params)),
        openSystemSettings: (params: unknown) =>
          kimi.openSystemSettings(permissionKind(params)),
        connectCodex: () => kimi.connectCodex(codex(), configPath),
        disconnectCodex: () => kimi.disconnectCodex(codex(), configPath),
        repairService: () => kimi.repairService(),
        install: () => kimi.install(),
      };
      ctx.provide(COMPUTER_USE_PLUGIN_ID, service as unknown as ServiceObject, {
        expose: COMPUTER_USE_METHODS,
      });
    },
  };
}
