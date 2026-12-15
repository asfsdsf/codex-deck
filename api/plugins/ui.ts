import { join } from "node:path";
import { PluginError } from "./errors";
import type { PluginEventBus } from "./events";
import { createPluginStorage } from "./storage";
import type {
  Json,
  PluginSessionStatus,
  PluginStorage,
  PluginToast,
  PluginUi,
} from "./types";

/** `toggle/<thread>`: the user's choice for a session, on (`true`) or off (`false`). */
const TOGGLE = "toggle/";
/** Whether sessions without a choice are on (absent: off). */
const TOGGLE_DEFAULT = "toggle-default";
const STATUS = "status/";

function validStatus(status: PluginSessionStatus): PluginSessionStatus {
  if (
    !status ||
    typeof status.phase !== "string" ||
    !status.phase.trim() ||
    typeof status.reason !== "string"
  )
    throw new PluginError(
      "invalid-input",
      "A session status needs a phase and a reason.",
    );
  for (const action of status.actions ?? [])
    if (
      typeof action?.id !== "string" ||
      !action.id ||
      typeof action.label !== "string" ||
      !action.label
    )
      throw new PluginError(
        "invalid-input",
        "Status actions need an id and a label.",
      );
  return {
    phase: status.phase,
    reason: status.reason,
    nextAt: status.nextAt ?? null,
    deadline: status.deadline ?? null,
    actions: status.actions ?? [],
  };
}

/**
 * Per-plugin UI state shared by every Codex Deck process of a home (of every
 * home, for a global plugin): session toggles and status tips live on disk,
 * while toasts and pushes are events that reach browsers through the plugin
 * stream.
 */
export class PluginUiStore {
  private stores = new Map<string, PluginStorage>();
  private dataRootOf: (pluginId: string) => string;
  constructor(
    /** `plugin-data`, or the `plugin-data` of each plugin's scope. */
    dataRoot: string | ((pluginId: string) => string),
    private bus: PluginEventBus,
  ) {
    this.dataRootOf = typeof dataRoot === "string" ? () => dataRoot : dataRoot;
  }

  private store(pluginId: string): PluginStorage {
    const dir = join(this.dataRootOf(pluginId), pluginId, "ui");
    let store = this.stores.get(dir);
    if (!store) {
      store = createPluginStorage(dir);
      this.stores.set(dir, store);
    }
    return store;
  }

  /** Whether sessions the user made no choice for are on. */
  async defaultOn(pluginId: string): Promise<boolean> {
    return (
      (await this.store(pluginId).get<boolean>(TOGGLE_DEFAULT))?.value === true
    );
  }

  /** The user's choice for a session, or null when it follows the default. */
  async choice(pluginId: string, threadId: string): Promise<boolean | null> {
    const value = (await this.store(pluginId).get<boolean>(TOGGLE + threadId))
      ?.value;
    return typeof value === "boolean" ? value : null;
  }

  /** A session's choice wins over the plugin's default. */
  async isOn(pluginId: string, threadId: string): Promise<boolean> {
    return (
      (await this.choice(pluginId, threadId)) ??
      (await this.defaultOn(pluginId))
    );
  }

  private async listChoice(
    pluginId: string,
    enabled: boolean,
  ): Promise<string[]> {
    const store = this.store(pluginId);
    const threads: string[] = [];
    for (const key of await store.list(TOGGLE))
      if ((await store.get<boolean>(key))?.value === enabled)
        threads.push(key.slice(TOGGLE.length));
    return threads;
  }

  /** Sessions the user turned on. */
  listOn(pluginId: string): Promise<string[]> {
    return this.listChoice(pluginId, true);
  }

  /** Sessions the user turned off. */
  listOff(pluginId: string): Promise<string[]> {
    return this.listChoice(pluginId, false);
  }

  /** Record the user's choice for a session; it outlasts default changes. */
  async setToggle(
    pluginId: string,
    threadId: string,
    enabled: boolean,
  ): Promise<void> {
    await this.store(pluginId).set(TOGGLE + threadId, enabled);
    if (!enabled) await this.setStatus(pluginId, threadId, null);
    this.bus.publish(
      "plugin/toggle-changed",
      { pluginId, threadId, enabled },
      { threadId, client: true },
    );
  }

  /** Turn the toggle on or off for every session without a choice. */
  async setToggleDefault(pluginId: string, enabled: boolean): Promise<void> {
    if (typeof enabled !== "boolean")
      throw new PluginError("invalid-input", "enabled must be true or false.");
    if ((await this.defaultOn(pluginId)) === enabled) return;
    const store = this.store(pluginId);
    if (enabled) await store.set(TOGGLE_DEFAULT, true);
    else await store.delete(TOGGLE_DEFAULT);
    this.bus.publish(
      "plugin/toggle-default-changed",
      { pluginId, enabled },
      { client: true },
    );
    // As when one toggle is turned off, sessions now off lose their status.
    if (!enabled)
      for (const threadId of Object.keys(await this.statuses(pluginId)))
        if (!(await this.isOn(pluginId, threadId)))
          await this.setStatus(pluginId, threadId, null);
  }

  async statuses(
    pluginId: string,
  ): Promise<Record<string, PluginSessionStatus>> {
    const store = this.store(pluginId);
    const result: Record<string, PluginSessionStatus> = {};
    for (const key of await store.list(STATUS)) {
      const value = (await store.get<PluginSessionStatus>(key))?.value;
      if (value) result[key.slice(STATUS.length)] = value;
    }
    return result;
  }

  async setStatus(
    pluginId: string,
    threadId: string,
    status: PluginSessionStatus | null,
  ): Promise<void> {
    const store = this.store(pluginId);
    const value = status ? validStatus(status) : null;
    if (value) await store.set(STATUS + threadId, value as unknown as Json);
    else await store.delete(STATUS + threadId);
    this.bus.publish(
      "ui/status-changed",
      { pluginId, threadId, status: value as unknown as Json },
      { threadId, client: true },
    );
  }

  /** Clear every status of a plugin (its tips vanish when it stops). */
  async clearStatuses(pluginId: string): Promise<void> {
    for (const threadId of Object.keys(await this.statuses(pluginId)))
      await this.setStatus(pluginId, threadId, null);
  }

  toast(pluginId: string, toast: PluginToast): void {
    if (!toast || typeof toast.title !== "string" || !toast.title.trim())
      throw new PluginError("invalid-input", "A toast needs a title.");
    this.bus.publish(
      "ui/toast",
      {
        pluginId,
        level: toast.level ?? "info",
        title: toast.title,
        body: toast.body ?? null,
        threadId: toast.threadId ?? null,
      },
      { threadId: toast.threadId ?? null, client: true },
    );
  }

  push(
    pluginId: string,
    topic: string,
    payload: Json,
    threadId?: string,
  ): void {
    if (typeof topic !== "string" || !topic.trim())
      throw new PluginError("invalid-input", "A push needs a topic.");
    this.bus.publish(
      "ui/push",
      { pluginId, topic, payload },
      { threadId: threadId ?? null, client: true },
    );
  }

  /** The `ctx.ui` facade of one plugin. */
  forPlugin(pluginId: string): PluginUi {
    return {
      toggles: {
        isOn: (threadId) => this.isOn(pluginId, threadId),
        list: () => this.listOn(pluginId),
        defaultOn: () => this.defaultOn(pluginId),
        setDefault: (enabled) => this.setToggleDefault(pluginId, enabled),
      },
      status: {
        set: (threadId, status) => this.setStatus(pluginId, threadId, status),
      },
      toast: (toast) => this.toast(pluginId, toast),
      push: (topic, payload, options) =>
        this.push(pluginId, topic, payload, options?.threadId),
    };
  }
}
