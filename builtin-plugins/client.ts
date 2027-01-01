import type { BuiltinClientModules } from "../web/plugin-host/loader";

/**
 * Client modules of the built-ins, by plugin id. Each default-exports a
 * `ClientModule` whose `apply(ctx)` registers that built-in's UI; the plugin
 * registry applies them like package client modules. Built-ins without UI
 * (translation, workflow notifications) have no entry.
 */
export const builtinClientModules: BuiltinClientModules = {
  "codex-deck.manager": () => import("./manager/client"),
  "codex-deck.conversation": () => import("./conversation/client"),
  "codex-deck.composer": () => import("./composer/client"),
  "codex-deck.home-picker": () => import("./home-picker/client"),
  "codex-deck.settings": () => import("./settings/client"),
  "codex-deck.dialogs": () => import("./dialogs/client"),
  "codex-deck.assistant": () => import("./assistant/client"),
  "codex-deck.workspace-views": () => import("./workspace-views/client"),
  "codex-deck.pets": () => import("./pets/client"),
  "codex-deck.transport": () => import("./transport/client"),
  "codex-deck.state": () => import("./state/client"),
  "codex-deck.left-pane": () => import("./left-pane/client"),
  "codex-deck.right-pane": () => import("./right-pane/client"),
  "codex-deck.terminal": () => import("./terminal/client"),
  "codex-deck.sessions": () => import("./sessions/client"),
  "codex-deck.running-sessions": () => import("./running-sessions/client"),
  "codex-deck.drafts": () => import("./drafts/client"),
  "codex-deck.deep-search": () => import("./deep-search/client"),
  "codex-deck.workspaces": () => import("./workspaces/client"),
  "codex-deck.workflow": () => import("./workflow/client"),
  "codex-deck.files": () => import("./files/client"),
  "codex-deck.git": () => import("./git/client"),
  "codex-deck.tasks": () => import("./tasks/client"),
  "codex-deck.skills": () => import("./skills/client"),
  "codex-deck.hooks": () => import("./hooks/client"),
  "codex-deck.process": () => import("./process/client"),
  "codex-deck.notifications": () => import("./notifications/client"),
  "codex-deck.diagnostics": () => import("./diagnostics/client"),
  "codex-deck.warnings": () => import("./warnings/client"),
  "codex-deck.performance": () => import("./performance/client"),
  "codex-deck.daybreak": () => import("./daybreak/client"),
  "codex-deck.experimental": () => import("./experimental/client"),
  "codex-deck.export": () => import("./export/client"),
  "codex-deck.recap": () => import("./recap/client"),
  "codex-deck.turn-changes": () => import("./turn-changes/client"),
  "codex-deck.html-preview": () => import("./html-preview/client"),
  "codex-deck.session-process": () => import("./session-process/client"),
  "codex-deck.usage": () => import("./usage/client"),
  "codex-deck.memory": () => import("./memory/client"),
  "codex-deck.computer-use": () => import("./computer-use/client"),
  "codex-deck.browser-use": () => import("./browser-use/client"),
  "codex-deck.agent-config": () => import("./agent-config/client.mjs"),
  "codex-deck.spritecubby": () => import("./spritecubby/client"),
};

/** The plugin manager's view key, opened by the app's Plugins buttons. */
export const PLUGIN_MANAGER_VIEW_KEY = "codex-deck.manager/plugins";
