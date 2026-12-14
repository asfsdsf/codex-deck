import { parsePluginManifest } from "../api/plugins/manifest";
import { agentsPlugin } from "./agents/manifest";
import { daybreakPlugin } from "./daybreak/manifest";
import { diagnosticsPlugin } from "./diagnostics/manifest";
import { experimentalPlugin } from "./experimental/manifest";
import { exportPlugin } from "./export/manifest";
import { htmlPreviewPlugin } from "./html-preview/manifest";
import { managerPlugin } from "./manager/manifest";
import { browserUsePlugin, computerUsePlugin } from "./own/manifests";
import { memoryPlugin } from "./memory/manifest";
import { notificationsPlugin } from "./notifications/manifest";
import { panePlugins } from "./panes/manifests";
import { recapPlugin } from "./recap/manifest";
import { sessionProcessPlugin } from "./session-process/manifest";
import { spritecubbyPlugin } from "./spritecubby/manifest";
import { translationPlugin } from "./translation/manifest";
import { turnChangesPlugin } from "./turn-changes/manifest";
import type { BuiltinPluginMeta } from "./types";
import { usagePlugin } from "./usage/manifest";

/** Shared metadata only; never imports server code into the browser. */
export const DECK_BUILTIN_PLUGINS: BuiltinPluginMeta[] = [
  managerPlugin,
  ...panePlugins,
  diagnosticsPlugin,
  notificationsPlugin,
  daybreakPlugin,
  experimentalPlugin,
  exportPlugin,
  recapPlugin,
  turnChangesPlugin,
  htmlPreviewPlugin,
  sessionProcessPlugin,
  usagePlugin,
  translationPlugin,
  memoryPlugin,
  computerUsePlugin,
  browserUsePlugin,
  agentsPlugin,
  spritecubbyPlugin,
];

for (const plugin of DECK_BUILTIN_PLUGINS) {
  plugin.manifest = parsePluginManifest(plugin.manifest, { builtin: true });
  if (!plugin.canDisable && !plugin.defaultEnabled)
    throw new Error(
      `Required built-in plugin ${plugin.manifest.id} must be enabled.`,
    );
}
