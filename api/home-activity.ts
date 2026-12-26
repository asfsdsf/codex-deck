import type { HomeActivity } from "./storage";

export const HOME_ACTIVITY_CHANGED = "codex-deck.home-picker/activity-changed";
export const HOME_ACTIVITY_PATH = "/api/codex-homes/activity";
export const STOP_IDLE_PATH = "/api/codex/home/stop-idle";
export const RESTART_CODEX_PATH = "/api/codex/home/restart";

export function emptyHomeActivity(state?: HomeActivity["state"]): HomeActivity {
  return {
    open: 0,
    idle: 0,
    running: [],
    waiting: [],
    ...(state && { state }),
  };
}
