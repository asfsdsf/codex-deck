import type {
  AgentCommand,
  AgentConfigOption,
  AgentSessionView,
} from "./types";

const EFFORT_OPTION_ID =
  /^(thought_?level|reasoning(_effort)?|effort|thinking(_level)?)$/i;
const DEFAULT_MODE_ID = /^(default|build|agent|code|normal|ask)$/i;
const PLAN_MODE = /\bplan\b/i;

function isSelect(option: AgentConfigOption): boolean {
  return option.type === "select" && option.options.length > 0;
}

/**
 * Where a session's mode, model and reasoning effort live: an ACP config
 * option of that category when the agent sends one, else its older
 * `modes`/`models` lists. The rest of its options become extra pickers.
 */
export function sessionControls(view: AgentSessionView | null) {
  const options = view?.configOptions ?? [];
  const modeOption = options.find(
    (option) =>
      isSelect(option) && (option.category === "mode" || option.id === "mode"),
  );
  const modelOption = options.find(
    (option) =>
      isSelect(option) &&
      (option.category === "model" || option.id === "model"),
  );
  const effortOption = options.find(
    (option) =>
      isSelect(option) &&
      option !== modelOption &&
      (option.category === "thought_level" || EFFORT_OPTION_ID.test(option.id)),
  );
  const others = options.filter(
    (option) =>
      option !== modeOption &&
      option !== modelOption &&
      option !== effortOption &&
      (option.type === "boolean" || isSelect(option)),
  );
  const modes = modeOption ? modeOption.options : (view?.modes.available ?? []);
  const currentMode = modeOption
    ? String(modeOption.value)
    : (view?.modes.current ?? null);
  const planMode = modes.find(
    (mode) => PLAN_MODE.test(mode.id) || PLAN_MODE.test(mode.name),
  );
  const defaultMode =
    modes.find((mode) => mode !== planMode && DEFAULT_MODE_ID.test(mode.id)) ??
    modes.find((mode) => mode !== planMode);
  return {
    modeOption,
    modelOption,
    effortOption,
    others,
    modes,
    currentMode,
    planMode,
    defaultMode,
  };
}

/** A slash command of the composer palette (names start with "/"). */
export interface AgentSlashCommand {
  name: string;
  description: string;
  supportsInlineArgs?: boolean;
}

function slashName(name: string): string {
  return "/" + name.trim().replace(/^\/+/, "").toLowerCase();
}

/**
 * The composer's slash commands for an agent session: the agent's own
 * (its skills and prompts, named with a leading "/" so the palette can match
 * what is typed; repeats dropped), then the page's Codex commands it has no
 * command for. `agent` holds the agent's names, which go to the agent.
 */
export function agentSlashCommands(
  commands: readonly AgentCommand[],
  page: readonly AgentSlashCommand[],
): { list: AgentSlashCommand[]; agent: ReadonlySet<string> } {
  const agent = new Set<string>();
  const list: AgentSlashCommand[] = [];
  for (const command of commands) {
    const name = slashName(command.name);
    if (name === "/" || agent.has(name)) continue;
    agent.add(name);
    list.push({
      name,
      description: command.description,
      ...(command.hint ? { supportsInlineArgs: true } : {}),
    });
  }
  for (const command of page) if (!agent.has(command.name)) list.push(command);
  return { list, agent };
}
