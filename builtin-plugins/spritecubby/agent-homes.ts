/**
 * Which of Codex Deck's agent homes keeps an office agent's session. The
 * office runs other coding agents with their own CLIs (`dsh`, `agy -p`, …),
 * which keep their sessions in the agent's home folder; Codex Deck's agent
 * home of the same agent type, on the same folder, lists those sessions
 * under the same IDs and can open them.
 *
 * Server-only (reads the environment and the filesystem).
 */
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { catalogEntry } from "../agents/catalog";
import { agentOriginId, type AgentDescriptor } from "../agents/types";

/**
 * Office providers and the agent type (Codex Deck's catalog id) that runs the
 * same CLI on the same session store.
 */
export const OFFICE_PROVIDER_AGENT_TYPES: Readonly<Record<string, string>> = {
  claude: "claude",
  antigravity: "agy",
  dsh: "dsh",
  kimi: "kimi",
  gemini: "gemini",
  opencode: "opencode",
  copilot: "copilot",
  codebuddy: "codebuddy",
};

/** The agent home an office provider's sessions open in. */
export interface OfficeAgentHome {
  /** The home's picker id (`agent:<id>`), which `navigate.session` takes. */
  homeId: string;
  /** The agent home's id, the first part of its session keys. */
  agentId: string;
  label: string;
}

function expandHome(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/") || path.startsWith("~\\"))
    return join(homedir(), path.slice(2));
  return path;
}

/** The same folder reached through a symlink compares equal. */
function canonical(path: string): string {
  const expanded = expandHome(path);
  try {
    return realpathSync.native(expanded);
  } catch {
    return resolve(expanded);
  }
}

/**
 * The folder an agent home's agent keeps its data in, as its launch sets it:
 * the chosen folder, else the home's own variable, else the one Codex Deck
 * has, else the type's default. Null when it cannot be told.
 */
function homeFolder(home: AgentDescriptor): string | null {
  if (!home.homeEnv) return null;
  const folder =
    home.homePath || home.env[home.homeEnv] || home.defaultHome || "";
  return folder ? canonical(folder) : null;
}

/**
 * For each office provider that one of `homes` serves, that home. The office
 * runs with Codex Deck's environment (`env`), so its agents keep their data
 * where the variable it sets says, else in the agent's default folder. A
 * home of the provider's own type comes first; a custom home matches only
 * through the same home variable on the same folder. Homes that cannot run
 * (their command is missing) are left out.
 */
export function officeAgentHomes(
  homes: readonly AgentDescriptor[],
  env: NodeJS.ProcessEnv = process.env,
): Map<string, OfficeAgentHome> {
  const result = new Map<string, OfficeAgentHome>();
  const available = homes.filter((home) => home.available);
  for (const [provider, type] of Object.entries(OFFICE_PROVIDER_AGENT_TYPES)) {
    const entry = catalogEntry(type);
    if (!entry) continue;
    const variable = entry.homeEnv ?? null;
    const officePath = variable ? env[variable] || entry.defaultHome : "";
    if (variable && !officePath) continue;
    const officeFolder = officePath ? canonical(officePath) : null;
    const sameFolder = (home: AgentDescriptor) =>
      variable === null ? true : homeFolder(home) === officeFolder;
    const match =
      available.find(
        (home) => !home.custom && home.type === type && sameFolder(home),
      ) ??
      (variable
        ? available.find(
            (home) =>
              home.custom && home.homeEnv === variable && sameFolder(home),
          )
        : undefined);
    if (match)
      result.set(provider, {
        homeId: agentOriginId(match.id),
        agentId: match.id,
        label: match.label,
      });
  }
  return result;
}
