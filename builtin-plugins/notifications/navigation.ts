import { useEffect, useRef } from "react";
import type { NotificationTarget } from "./manifest";

const prefix = "#deck-notification=";
export function notificationTarget(hash: string): NotificationTarget | null {
  if (!hash.startsWith(prefix)) return null;
  try {
    const target = JSON.parse(decodeURIComponent(hash.slice(prefix.length)));
    if (
      !target ||
      typeof target.home !== "string" ||
      !target.home ||
      target.home.length > 256 ||
      ![target.machine, target.session, target.workflow].every(
        (value) =>
          value == null || (typeof value === "string" && value.length <= 1024),
      )
    )
      return null;
    return target;
  } catch {
    return null;
  }
}

/** Only navigate after the target machine and home have loaded their own lists. */
export function useNotificationNavigation(input: {
  initial: NotificationTarget | null;
  ready: boolean;
  machine: string | null;
  machines: readonly { id: string }[];
  chooseMachine(id: string): void;
  home: string;
  homes: readonly { id: string; available: boolean }[];
  chooseHome(id: string): void;
  sessions: readonly { id: string }[];
  workflows: readonly { key: string }[];
  loading: boolean;
  loadingWorkflows: boolean;
  openSession(id: string): void;
  openWorkflow(key: string): void;
  error(message: string): void;
}) {
  const pending = useRef(input.initial);
  useEffect(() => {
    const target = pending.current;
    if (!target || !input.ready) return;
    if (target.machine && target.machine !== input.machine) {
      if (input.machines.some((row) => row.id === target.machine)) {
        input.chooseMachine(target.machine);
        return;
      }
      pending.current = null;
      return input.error("The notification's machine is unavailable.");
    }
    if (target.home !== input.home) {
      if (input.homes.some((row) => row.id === target.home && row.available)) {
        input.chooseHome(target.home);
        return;
      }
      pending.current = null;
      return input.error("The notification's home is unavailable.");
    }
    if (target.workflow ? input.loadingWorkflows : input.loading) return;
    pending.current = null;
    if (
      target.session &&
      input.sessions.some((row) => row.id === target.session)
    )
      input.openSession(target.session);
    else if (
      target.workflow &&
      input.workflows.some((row) => row.key === target.workflow)
    )
      input.openWorkflow(target.workflow);
    else if (target.session || target.workflow)
      input.error("The item in this notification is no longer available.");
  }, [input]);
}
