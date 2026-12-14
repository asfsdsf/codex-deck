import type { BuiltinPluginMeta } from "../types";

export const NOTIFICATIONS = "codex-deck.notifications";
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
