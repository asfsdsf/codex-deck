import type { PluginLogEntry, PluginLogger } from "./types";

export interface PluginLogRecord extends PluginLogEntry {
  seq: number;
}

const LEVELS = ["debug", "info", "warn", "error"] as const;

function describe(message: string, data: unknown): string {
  if (data === undefined) return message;
  if (data instanceof Error) return `${message}: ${data.stack ?? data.message}`;
  try {
    return `${message} ${JSON.stringify(data)}`;
  } catch {
    return `${message} ${String(data)}`;
  }
}

/** Bounded per-plugin log ring, exposed in the plugin manager. */
export class PluginLogs {
  private entries = new Map<string, PluginLogRecord[]>();
  private seq = 0;
  constructor(
    private options: {
      limit?: number;
      maxMessage?: number;
      now?: () => number;
      /** Mirror warnings and errors to the daemon console (default true). */
      console?: boolean;
    } = {},
  ) {}

  add(
    pluginId: string,
    level: PluginLogEntry["level"],
    source: string,
    message: string,
    data?: unknown,
  ): void {
    const limit = this.options.limit ?? 500;
    const maxMessage = this.options.maxMessage ?? 4096;
    let text = describe(message, data);
    if (text.length > maxMessage) text = `${text.slice(0, maxMessage - 1)}…`;
    const record: PluginLogRecord = {
      seq: ++this.seq,
      at: (this.options.now ?? Date.now)(),
      level,
      source,
      message: text,
    };
    const list = this.entries.get(pluginId) ?? [];
    list.push(record);
    if (list.length > limit) list.splice(0, list.length - limit);
    this.entries.set(pluginId, list);
    if (
      this.options.console !== false &&
      (level === "warn" || level === "error")
    )
      console[level](`[plugin ${pluginId}] ${source}: ${text}`);
  }

  list(
    pluginId: string,
    after = 0,
  ): { entries: PluginLogRecord[]; cursor: number } {
    const entries = (this.entries.get(pluginId) ?? []).filter(
      (entry) => entry.seq > after,
    );
    return { entries, cursor: entries.at(-1)?.seq ?? after };
  }

  lastError(pluginId: string): PluginLogEntry | null {
    const list = this.entries.get(pluginId) ?? [];
    for (let index = list.length - 1; index >= 0; index--)
      if (list[index].level === "error") {
        const { seq: _seq, ...entry } = list[index];
        return entry;
      }
    return null;
  }

  clear(pluginId: string): void {
    this.entries.delete(pluginId);
  }

  logger(pluginId: string, source = "plugin"): PluginLogger {
    const logger = {} as PluginLogger;
    for (const level of LEVELS)
      logger[level] = (message: string, data?: unknown) =>
        this.add(pluginId, level, source, message, data);
    return logger;
  }
}
