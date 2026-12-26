import { currentPrefixedToken } from "./composer-token";

export interface SkillSelectorOption {
  name: string;
  displayName?: string | null;
  description?: string | null;
}

export interface ActiveSkillSelectorToken {
  query: string;
  start: number;
  end: number;
}

const DEFAULT_SKILL_SELECTOR_LIMIT = 24;

function normalizeSkillQuery(query: string): string {
  return query
    .trim()
    .replace(/^["']+/, "")
    .toLowerCase();
}

function normalizeSkillLabel(option: SkillSelectorOption): string {
  return option.displayName?.trim().toLowerCase() ?? "";
}

function scoreSkillOption(
  option: SkillSelectorOption,
  query: string,
): [number, number] | null {
  const normalizedName = option.name.toLowerCase();
  const normalizedLabel = normalizeSkillLabel(option);

  if (normalizedName === query) {
    return [0, 0];
  }

  if (normalizedName.startsWith(query)) {
    return [1, normalizedName.length];
  }

  if (normalizedLabel === query) {
    return [2, 0];
  }

  if (normalizedLabel.startsWith(query)) {
    return [3, normalizedLabel.length];
  }

  const nameContainsIndex = normalizedName.indexOf(query);
  if (nameContainsIndex >= 0) {
    return [4, nameContainsIndex];
  }

  const labelContainsIndex = normalizedLabel.indexOf(query);
  if (labelContainsIndex >= 0) {
    return [5, labelContainsIndex];
  }

  return null;
}

export function findActiveSkillSelectorToken(
  text: string,
  cursor: number,
): ActiveSkillSelectorToken | null {
  return currentPrefixedToken(text, cursor, "$", true);
}

export function getSkillSelectorSuggestions(
  query: string,
  skills: SkillSelectorOption[],
  limit: number = DEFAULT_SKILL_SELECTOR_LIMIT,
): SkillSelectorOption[] {
  const max = Math.max(0, limit);
  if (max === 0 || skills.length === 0) {
    return [];
  }

  const normalizedQuery = normalizeSkillQuery(query);
  if (!normalizedQuery) {
    return skills.slice(0, max);
  }

  return skills
    .map((option) => ({
      option,
      score: scoreSkillOption(option, normalizedQuery),
    }))
    .filter(
      (
        entry,
      ): entry is { option: SkillSelectorOption; score: [number, number] } =>
        entry.score !== null,
    )
    .sort((a, b) => {
      if (a.score[0] !== b.score[0]) {
        return a.score[0] - b.score[0];
      }
      if (a.score[1] !== b.score[1]) {
        return a.score[1] - b.score[1];
      }
      return a.option.name.localeCompare(b.option.name);
    })
    .slice(0, max)
    .map((entry) => entry.option);
}
