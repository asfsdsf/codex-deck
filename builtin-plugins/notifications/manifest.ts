import type { BuiltinPluginMeta } from "../types";

export const NOTIFICATIONS = "codex-deck.notifications";
/** Emitted (server-side) when a device of this home opts in or out. */
export const NOTIFICATIONS_DEVICES_CHANGED = `${NOTIFICATIONS}/devices-changed`;
export const notificationsPlugin: BuiltinPluginMeta = {
  manifest: {
    id: NOTIFICATIONS,
    uuid: "ff890543-f413-44ae-98a5-a80edd49e689",
    name: "Notifications",
    version: "1.0.0",
    description:
      "Send optional browser notifications when Codex finishes work or needs a response.",
    author: "Codex Deck",
    homes: ["codex"],
  },
  canDisable: true,
  defaultEnabled: true,
  hasClient: true,
};

export const categories = {
  approval: "Approval requests",
  question: "Questions and forms",
  completed: "Completed turns and workflows",
  failed: "Failed turns and workflows",
};
export type Category = keyof typeof categories;
export type Preferences = Record<Category, boolean>;
export const defaults: Preferences = {
  approval: true,
  question: true,
  completed: true,
  failed: true,
};
export type NotificationTarget = {
  home: string;
  machine: string | null;
  session?: string;
  workflow?: string;
};

/** The `codex-deck.notifications` service. */
export interface NotificationsService {
  publicKey(): Promise<string>;
  /** Send an alert to every device of this home that chose its category. */
  notify(input: {
    category: Category;
    session?: string;
    workflow?: string;
  }): Promise<boolean>;
  /** Whether any device of this home receives notifications. */
  hasDevices(): Promise<boolean>;
}

declare module "../../api/plugins/types" {
  interface PluginServiceMap {
    "codex-deck.notifications": NotificationsService;
  }
}
