import { parsePluginManifest } from "../api/plugins/manifest";
import { agentsPlugin } from "./agents/manifest";
import { agentConfigPlugin } from "./agent-config/manifest";
import {
  builtinDependencyProblems,
  linkBuiltinDependencies,
} from "./dependency-graph";
import { daybreakPlugin } from "./daybreak/manifest";
import { deepSearchPlugin } from "./deep-search/manifest";
import { diagnosticsPlugin } from "./diagnostics/manifest";
import { draftsPlugin } from "./drafts/manifest";
import { dshAdditionPlugin } from "./dsh-addition/manifest";
import { experimentalPlugin } from "./experimental/manifest";
import { exportPlugin } from "./export/manifest";
import { htmlPreviewPlugin } from "./html-preview/manifest";
import { managerPlugin } from "./manager/manifest";
import { browserUsePlugin, computerUsePlugin } from "./own/manifests";
import { memoryPlugin } from "./memory/manifest";
import { notificationsPlugin } from "./notifications/manifest";
import { panePlugins } from "./panes/manifests";
import { performancePlugin } from "./performance/manifest";
import { recapPlugin } from "./recap/manifest";
import { sessionProcessPlugin } from "./session-process/manifest";
import { shellPartPlugins } from "./shell-parts";
import { spritecubbyPlugin } from "./spritecubby/manifest";
import { translationPlugin } from "./translation/manifest";
import { turnChangesPlugin } from "./turn-changes/manifest";
import type { BuiltinPluginMeta } from "./types";
import { usagePlugin } from "./usage/manifest";
import { warningsPlugin } from "./warnings/manifest";
import { workflowNotificationsPlugin } from "./workflow-notifications/manifest";
import { workspacesPlugin } from "./workspaces/manifest";

/** Shared metadata only; never imports server code into the browser. */
export const DECK_BUILTIN_PLUGINS: BuiltinPluginMeta[] = [
  managerPlugin,
  ...shellPartPlugins,
  ...panePlugins,
  draftsPlugin,
  deepSearchPlugin,
  workspacesPlugin,
  diagnosticsPlugin,
  warningsPlugin,
  performancePlugin,
  notificationsPlugin,
  workflowNotificationsPlugin,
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
  agentConfigPlugin,
  dshAdditionPlugin,
  spritecubbyPlugin,
];

const dependencyProblems = builtinDependencyProblems(DECK_BUILTIN_PLUGINS);
if (dependencyProblems.length)
  throw new Error(
    `Built-in plugin dependencies are invalid: ${dependencyProblems.join("; ")}.`,
  );
linkBuiltinDependencies(DECK_BUILTIN_PLUGINS);

for (const plugin of DECK_BUILTIN_PLUGINS) {
  plugin.manifest = parsePluginManifest(plugin.manifest, { builtin: true });
  if (!plugin.canDisable && !plugin.defaultEnabled)
    throw new Error(
      `Required built-in plugin ${plugin.manifest.id} must be enabled.`,
    );
}
