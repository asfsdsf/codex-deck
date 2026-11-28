import { PLUGIN_API_BASE } from "../../api/plugins/http-types";

/**
 * Where the pane built-ins serve their routes. Each prefix exists only while
 * its built-in is enabled; disabled built-ins answer 503.
 */
export const TERMINAL_ROUTES =
  `${PLUGIN_API_BASE}/codex-deck.terminal/routes` as const;
export const WORKFLOW_ROUTES =
  `${PLUGIN_API_BASE}/codex-deck.workflow/routes` as const;
export const GIT_ROUTES = `${PLUGIN_API_BASE}/codex-deck.git/routes` as const;
export const FILES_ROUTES =
  `${PLUGIN_API_BASE}/codex-deck.files/routes` as const;
export const HOOKS_ROUTES =
  `${PLUGIN_API_BASE}/codex-deck.hooks/routes` as const;
