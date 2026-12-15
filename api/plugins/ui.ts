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

/** For each plugin, the plugins whose session toggle also turns its toggle on. */
export type ToggleFollowers = () => ReadonlyMap<string, readonly string[]>;

const NO_FOLLOWERS: ToggleFollowers = () => new Map();

/**
 * Per-plugin UI state shared by every Codex Deck process of a home (of every
 * home, for a global plugin): session toggles and status tips live on disk,
 * while toasts and pushes are events that reach browsers through the plugin
 * stream.
 *
 * A session toggle is on by the session's own choice; without one, it is on
 * where a plugin that follows it (a dependent declared with `toggle: true`)
 * is on, or by the plugin's default.
 */
export class PluginUiStore {
  private stores = new Map<string, PluginStorage>();
  private dataRootOf: (pluginId: string) => string;
  constructor(
    /** `plugin-data`, or the `plugin-data` of each plugin's scope. */
    dataRoot: string | ((pluginId: string) => string),
    private bus: PluginEventBus,
    private followers: ToggleFollowers = NO_FOLLOWERS,
  ) {
    this.dataRootOf = typeof dataRoot === "string" ? () => dataRoot : dataRoot;
  }

  private followersOf(pluginId: string): readonly string[] {
    return this.followers().get(pluginId) ?? [];
  }

  /** Plugins whose toggle follows this one's, directly or through others. */
  private followedBy(pluginId: string): string[] {
    const found: string[] = [];
    const visit = (follower: string) => {
      for (const [target, followers] of this.followers())
        if (
          followers.includes(follower) &&
          target !== pluginId &&
          !found.includes(target)
        ) {
          found.push(target);
          visit(target);
        }
    };
    visit(pluginId);
    return found;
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

  /** A session's choice wins; else a follower that is on, or the default. */
  async isOn(
    pluginId: string,
    threadId: string,
    seen: ReadonlySet<string> = new Set(),
  ): Promise<boolean> {
    const choice = await this.choice(pluginId, threadId);
    if (choice !== null) return choice;
    if (await this.defaultOn(pluginId)) return true;
    const path = new Set(seen).add(pluginId);
    for (const follower of this.followersOf(pluginId))
      if (!path.has(follower) && (await this.isOn(follower, threadId, path)))
        return true;
    return false;
  }

  /**
   * Sessions turned on by the user or through a follower turned on, unless
   * switched off for this plugin. Sessions on only by a default are not
   * listed.
   */
  async listEffective(
    pluginId: string,
    seen: ReadonlySet<string> = new Set(),
  ): Promise<string[]> {
    const threads = new Set(await this.listOn(pluginId));
    const path = new Set(seen).add(pluginId);
    const off = new Set(await this.listOff(pluginId));
    for (const follower of this.followersOf(pluginId))
      if (!path.has(follower))
        for (const threadId of await this.listEffective(follower, path))
          if (!off.has(threadId)) threads.add(threadId);
    return [...threads];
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

  /**
   * Record the user's choice for a session; it outlasts default changes.
   * Plugins this one's toggle turns on follow it, reported with `via`.
   */
  async setToggle(
    pluginId: string,
    threadId: string,
    enabled: boolean,
  ): Promise<void> {
    const followed = this.followedBy(pluginId);
    const before = new Map<string, boolean>();
    for (const target of followed)
      before.set(target, await this.isOn(target, threadId));
    await this.store(pluginId).set(TOGGLE + threadId, enabled);
    if (!enabled) await this.setStatus(pluginId, threadId, null);
    this.bus.publish(
      "plugin/toggle-changed",
      { pluginId, threadId, enabled },
      { threadId, client: true },
    );
    for (const target of followed) {
      const now = await this.isOn(target, threadId);
      if (now === before.get(target)) continue;
      // As when its own toggle is turned off, the plugin's status goes.
      if (!now) await this.setStatus(target, threadId, null);
      this.bus.publish(
        "plugin/toggle-changed",
        { pluginId: target, threadId, enabled: now, via: pluginId },
        { threadId, client: true },
      );
    }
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
    // As when one toggle is turned off, sessions now off lose their status,
    // also for the plugins that follow this one's toggle.
    if (!enabled)
      for (const target of [pluginId, ...this.followedBy(pluginId)])
        for (const threadId of Object.keys(await this.statuses(target)))
          if (!(await this.isOn(target, threadId)))
            await this.setStatus(target, threadId, null);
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
        list: () => this.listEffective(pluginId),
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
