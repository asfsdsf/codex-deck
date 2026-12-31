import type { PendingUserMessage } from "../../web/pending-user-messages";
import type { AgentDraftSelection } from "../../plugin-sdk";
import type {
  AgentCommand,
  AgentConfigOption,
  AgentComposerState,
  AgentSessionView,
} from "./types";

const EFFORT_OPTION_ID =
  /^(thought_?level|reasoning(_effort)?|effort|thinking(_level)?)$/i;
const DEFAULT_MODE_ID = /^(default|build|agent|code|normal|ask)$/i;
const PLAN_MODE = /\bplan\b/i;
const PERMISSION_OPTION_ID = /permission|approval|allow_?all/i;
// A mode or permission choice that already lets the agent act without asking.
const FULL_ACCESS_CHOICE =
  /yolo|bypass|allow.?all|turbo|always.?proceed|full.?access|dangerous/i;

/**
 * The value of the permission choice Codex Deck adds when the agent has no
 * mode that runs without asking: Codex Deck then approves every permission
 * request of the session itself.
 */
export const AUTO_APPROVE_CHOICE = "codex-deck:auto-approve";
/** The value of the "ask" choice for an agent without any modes. */
export const ASK_CHOICE = "codex-deck:ask";

function isSelect(option: AgentConfigOption): boolean {
  return option.type === "select" && option.options.length > 0;
}

// Copilot names its modes with URLs ending in "#agent", "#plan".
function idTail(id: string): string {
  return id.replace(/^.*[#/]/, "");
}

/** Whether a mode is the agent's plan mode. */
export function isPlanModeChoice(choice: { id: string; name: string }) {
  return PLAN_MODE.test(idTail(choice.id)) || PLAN_MODE.test(choice.name);
}

/**
 * A choice's name without its option's name in front: Kimi's "Thinking"
 * option names its choices "Thinking Off" ... "Thinking Max".
 */
export function choiceLabel(optionName: string, choiceName: string): string {
  const name = choiceName.trim();
  const prefixes = [optionName.trim(), optionName.trim().split(/\s+/)[0]];
  for (const prefix of prefixes) {
    if (
      prefix &&
      name.length > prefix.length + 1 &&
      name.toLowerCase().startsWith(prefix.toLowerCase() + " ")
    )
      return name.slice(prefix.length + 1).trim();
  }
  return name;
}

/**
 * What a closed picker shows for a choice: a "provider default" choice with
 * no value (DeepSeek's reasoning effort) reads "Auto"; the open list keeps
 * the agent's own name for it.
 */
export function closedChoiceLabel(
  optionName: string,
  choice: { id: string; name: string },
): string {
  if (choice.id === "" && /default/i.test(choice.name)) return "Auto";
  return choiceLabel(optionName, choice.name);
}

/**
 * What the permission picker calls a mode: an agent's mode named "Default"
 * is its ask-for-approval mode, named as Codex names that permission.
 */
export function modeLabel(mode: { id: string; name: string }): string {
  return /^default$/i.test(mode.name.trim()) ||
    (/^default$/i.test(idTail(mode.id)) && !mode.name.trim())
    ? "Ask for approval"
    : mode.name;
}

/**
 * Where a session's mode, model and reasoning effort live: an ACP config
 * option of that category when the agent sends one, else its older
 * `modes`/`models` lists. An option of the "permissions" category (Copilot's
 * Manual / Assisted / Allow All) is the permission picker; the rest of the
 * options become extra pickers.
 */
export function sessionControls(view: AgentComposerState | null) {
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
  const permissionOption = options.find(
    (option) =>
      isSelect(option) &&
      option !== modeOption &&
      option !== modelOption &&
      option !== effortOption &&
      (option.category === "permissions" ||
        PERMISSION_OPTION_ID.test(option.id)),
  );
  const others = options.filter(
    (option) =>
      option !== modeOption &&
      option !== modelOption &&
      option !== effortOption &&
      option !== permissionOption &&
      (option.type === "boolean" || isSelect(option)),
  );
  const modes = modeOption ? modeOption.options : (view?.modes.available ?? []);
  const currentMode = modeOption
    ? String(modeOption.value)
    : (view?.modes.current ?? null);
  const planMode = modes.find(isPlanModeChoice);
  const defaultMode =
    modes.find(
      (mode) => mode !== planMode && DEFAULT_MODE_ID.test(idTail(mode.id)),
    ) ?? modes.find((mode) => mode !== planMode);
  // Codex Deck approves for the agent only when it has no such mode itself.
  const hasFullAccess = [...modes, ...(permissionOption?.options ?? [])].some(
    (choice) =>
      FULL_ACCESS_CHOICE.test(choice.id) ||
      FULL_ACCESS_CHOICE.test(choice.name),
  );
  return {
    modeOption,
    modelOption,
    effortOption,
    permissionOption,
    others,
    modes,
    currentMode,
    planMode,
    defaultMode,
    canAutoApprove: !hasFullAccess,
    autoApprove: view?.autoApprove ?? false,
  };
}

/** Apply only explicit choices. A model switch can replace the effort list. */
export async function applyDraftSelection(
  view: AgentSessionView,
  selection: AgentDraftSelection,
  change: (
    method: "setConfigOption" | "setModel",
    params: Record<string, string>,
  ) => Promise<AgentSessionView>,
): Promise<AgentSessionView> {
  const { model, effort } = selection;
  const currentModel = () =>
    sessionControls(view).modelOption?.value ?? view.models.current;
  if (model !== undefined && model !== currentModel()) {
    const option = sessionControls(view).modelOption;
    const choices = option?.options ?? view.models.available;
    if (!choices.some((choice) => choice.id === model))
      throw new Error("The selected model is unavailable for this session.");
    view = option
      ? await change("setConfigOption", { configId: option.id, value: model })
      : await change("setModel", { modelId: model });
    if (currentModel() !== model)
      throw new Error("The agent did not confirm the selected model.");
  }
  if (effort !== undefined) {
    const option = sessionControls(view).effortOption;
    if (!option || !option.options.some((choice) => choice.id === effort))
      throw new Error(
        "The selected reasoning effort is unavailable for this model.",
      );
    if (option.value !== effort)
      view = await change("setConfigOption", {
        configId: option.id,
        value: effort,
      });
    if (
      sessionControls(view).effortOption?.value !== effort ||
      (model !== undefined && currentModel() !== model)
    )
      throw new Error("The agent did not confirm the selected settings.");
  }
  return view;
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

export function imageOf(
  url: string,
): { data: string; mimeType: string } | null {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(url);
  if (!match || !match[1]!.startsWith("image/")) return null;
  return { mimeType: match[1]!, data: match[2]! };
}

export function agentPendingMessages(
  queue: AgentComposerState["queue"] | undefined,
): PendingUserMessage[] {
  return (queue ?? []).map((item) =>
    item.steered
      ? {
          // On its way into the running turn, as a Codex steer.
          pendingId: item.id,
          text: item.text,
          images: item.images,
          status: "sending",
          steered: true,
        }
      : {
          pendingId: item.id,
          text: item.text,
          images: item.images,
          status: "queued",
          // Queued in the agent's session: edited and moved there.
          sharedQueueId: item.id,
        },
  );
}
