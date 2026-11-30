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

const TOGGLE = "toggle/";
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

  async isOn(pluginId: string, threadId: string): Promise<boolean> {
    return (
      (await this.store(pluginId).get<boolean>(TOGGLE + threadId))?.value ===
      true
    );
  }

  async listOn(pluginId: string): Promise<string[]> {
    const store = this.store(pluginId);
    const threads: string[] = [];
    for (const key of await store.list(TOGGLE))
      if ((await store.get<boolean>(key))?.value === true)
        threads.push(key.slice(TOGGLE.length));
    return threads;
  }

  async setToggle(
    pluginId: string,
    threadId: string,
    enabled: boolean,
  ): Promise<void> {
    const store = this.store(pluginId);
    if (enabled) await store.set(TOGGLE + threadId, true);
    else {
      await store.delete(TOGGLE + threadId);
      await this.setStatus(pluginId, threadId, null);
    }
    this.bus.publish(
      "plugin/toggle-changed",
      { pluginId, threadId, enabled },
      { threadId, client: true },
    );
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
