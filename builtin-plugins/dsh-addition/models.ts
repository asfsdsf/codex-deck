/**
 * Model names for DeepSeek harness sessions. dsh's ACP bridge offers every
 * configured provider's models as one "Model" option grouped by provider
 * (`@deepseek-ai/dsh-acp`, `model-control.ts`: a group per provider, named
 * with its display name, each value the JSON of `[provider, model]`). Codex
 * Deck lists choices without groups, so a model several providers serve
 * (`deepseek-v4.1-flash` from pxy, zky and jimizhou) would show the same name
 * once per provider. Those choices get their provider after the name; a name
 * only one provider uses stays as dsh sends it.
 */
import type { AgentChoiceLabel, AgentSelectOption } from "../agents/extensions";

/** dsh's model option: the "model" category, or its id `model`. */
function isModelOption(option: AgentSelectOption): boolean {
  return option.category === "model" || option.id === "model";
}

/**
 * Names for the model choices that more than one provider offers under the
 * same name, as "deepseek-v4.1-flash (pxy)"; null when no name repeats, or
 * for any other option.
 */
export function dshChoiceLabels(
  option: AgentSelectOption,
): Record<string, AgentChoiceLabel> | null {
  if (!isModelOption(option)) return null;
  const choices: { value: string; name: string; provider: string }[] = [];
  for (const item of option.options ?? []) {
    // Without groups the provider is not known.
    if (!("group" in item)) continue;
    const provider = item.name?.trim() || item.group;
    for (const choice of item.options ?? [])
      choices.push({ value: choice.value, name: choice.name, provider });
  }
  const providers = new Map<string, Set<string>>();
  const key = (name: string) => name.trim().toLowerCase();
  for (const choice of choices) {
    const known = providers.get(key(choice.name)) ?? new Set<string>();
    known.add(choice.provider);
    providers.set(key(choice.name), known);
  }
  const labels: Record<string, AgentChoiceLabel> = {};
  for (const choice of choices)
    if ((providers.get(key(choice.name))?.size ?? 0) > 1)
      labels[choice.value] = {
        name: `${choice.name.trim()} (${choice.provider})`,
      };
  return Object.keys(labels).length > 0 ? labels : null;
}
