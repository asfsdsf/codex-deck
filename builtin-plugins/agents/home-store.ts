/**
 * Agent homes on disk, one folder each, as chat providers have theirs:
 * `<main home>/codex-deck/agents/<agent home id>/agent.json`. The folder is
 * Codex Deck's data about the home (never the agent's own home folder,
 * which the user chooses). Writes hold `agents.lock`, so the daemon and a
 * dev server never mix two saves.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { withDirectoryLock, writeFileAtomic } from "../../api/plugins/fs-lock";
import {
  EMPTY_AGENTS_SETTINGS,
  parseAgentsSettings,
  type AgentHomeSetting,
  type AgentsSettings,
} from "./types";

const HOME_ID = /^[A-Za-z0-9_-]{1,40}$/;
const FILE = "agent.json";

/** What each agent.json holds: the home and its place in the list. */
type StoredAgentHome = AgentHomeSetting & { position: number };

function hasCode(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException)?.code === code;
}

export class AgentHomeStore {
  constructor(
    /** `<main home>/codex-deck/agents`. */
    readonly dir: string,
    private readonly warn: (message: string) => void = () => {},
  ) {}

  /** Keep a home from being moved or removed during an addition's file edit. */
  lock<T>(work: () => Promise<T>): Promise<T> {
    return withDirectoryLock(join(dirname(this.dir), "agents.lock"), work);
  }

  /** The folder of one agent home's data. */
  homeDir(id: string): string {
    if (!HOME_ID.test(id)) throw new Error(`"${id}" is not an agent home ID.`);
    return join(this.dir, id);
  }

  async read(): Promise<AgentsSettings> {
    let names: string[];
    try {
      names = (await readdir(this.dir, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory() && HOME_ID.test(entry.name))
        .map((entry) => entry.name);
    } catch (error) {
      if (hasCode(error, "ENOENT")) return EMPTY_AGENTS_SETTINGS;
      throw error;
    }
    const stored: StoredAgentHome[] = [];
    for (const name of names) {
      try {
        const value = JSON.parse(
          await readFile(join(this.dir, name, FILE), "utf8"),
        ) as StoredAgentHome;
        // The folder names the home.
        stored.push({ ...value, id: name });
      } catch (error) {
        if (!hasCode(error, "ENOENT"))
          this.warn(
            `The agent home ${name} could not be read and was skipped: ${error instanceof Error ? error.message : String(error)}`,
          );
      }
    }
    stored.sort(
      (left, right) =>
        (Number.isFinite(left.position) ? left.position : Infinity) -
          (Number.isFinite(right.position) ? right.position : Infinity) ||
        left.id.localeCompare(right.id),
    );
    const homes: AgentHomeSetting[] = [];
    for (const { position: _position, ...home } of stored) {
      try {
        homes.push(...parseAgentsSettings({ homes: [home] }).homes);
      } catch (error) {
        this.warn(
          `The agent home ${home.id} is not valid and was skipped: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return { homes };
  }

  /** Save the whole list: write each home, remove the folders of the others. */
  async write(settings: AgentsSettings): Promise<void> {
    await this.lock(() => this.writeLocked(settings));
  }

  private async writeLocked(settings: AgentsSettings): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const keep = new Set<string>();
    for (const [position, home] of settings.homes.entries()) {
      const folder = this.homeDir(home.id);
      keep.add(home.id);
      await mkdir(folder, { recursive: true, mode: 0o700 });
      // Environment values may hold keys: readable by the user only.
      await writeFileAtomic(
        join(folder, FILE),
        JSON.stringify(
          { ...home, position } satisfies StoredAgentHome,
          null,
          2,
        ),
        0o600,
      );
    }
    for (const entry of await readdir(this.dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !HOME_ID.test(entry.name)) continue;
      if (keep.has(entry.name)) continue;
      // Gone from the list at once, then deleted.
      const removed = join(this.dir, `.removed-${entry.name}-${randomUUID()}`);
      await rename(join(this.dir, entry.name), removed);
      await rm(removed, { recursive: true, force: true });
    }
  }

  /** Change the saved list in one step (another process cannot interleave). */
  async update(
    change: (settings: AgentsSettings) => AgentsSettings,
  ): Promise<AgentsSettings> {
    return this.lock(async () => {
      const next = change(await this.read());
      await this.writeLocked(next);
      return next;
    });
  }

  /**
   * Move the list from the plugin's storage entry, where Codex Deck kept
   * it before agent homes had folders, unless folders exist already.
   * `remove` deletes the entry once the files are written.
   */
  async migrate(
    legacy: () => Promise<unknown>,
    remove: () => Promise<void>,
  ): Promise<void> {
    const stored = await legacy();
    if (stored === undefined || stored === null) return;
    await this.lock(async () => {
      if ((await this.read()).homes.length === 0) {
        let settings: AgentsSettings;
        try {
          settings = parseAgentsSettings(stored);
        } catch (error) {
          this.warn(
            `The saved Agents settings are not valid and were not moved: ${error instanceof Error ? error.message : String(error)}`,
          );
          return;
        }
        await this.writeLocked(settings);
      }
      await remove();
    });
  }
}
