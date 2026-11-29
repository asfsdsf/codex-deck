/** Reading of a session's context occupancy for the composer meter. */

/** Codex CLI leaves this fixed share (prompts, tools, room to compact) out of its context percentages. */
export const CONTEXT_BASELINE_TOKENS = 12_000;

/** At or above this share used, the meter switches to its warning tint. */
export const CONTEXT_HIGH_USAGE_PERCENT = 90;

const TOKEN_COUNT_FORMATTER = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1,
});

export function formatTokenCount(value: number): string {
  return TOKEN_COUNT_FORMATTER.format(Math.max(0, Math.round(value)));
}

export interface ContextUsageInput {
  contextLeftPercent: number | null;
  usedTokens: number | null;
}

export interface ContextUsageSummary {
  /** Share of the context window used, 0–100; null when the window is unknown. */
  usedPercent: number | null;
  leftPercent: number | null;
  /** Short reading shown beside the ring. */
  label: string;
  /** Sentence for screen readers and the details headline. */
  description: string;
}

export function summarizeContextUsage(
  input: ContextUsageInput,
): ContextUsageSummary {
  if (
    typeof input.contextLeftPercent === "number" &&
    Number.isFinite(input.contextLeftPercent)
  ) {
    const leftPercent = Math.max(
      0,
      Math.min(100, Math.round(input.contextLeftPercent)),
    );
    const usedPercent = 100 - leftPercent;
    return {
      usedPercent,
      leftPercent,
      label: `${usedPercent}%`,
      description: `${usedPercent}% of context used`,
    };
  }

  if (
    typeof input.usedTokens === "number" &&
    Number.isFinite(input.usedTokens)
  ) {
    const tokens = formatTokenCount(input.usedTokens);
    return {
      usedPercent: null,
      leftPercent: null,
      label: tokens,
      description: `${tokens} tokens in context`,
    };
  }

  // Nothing reported yet: a fresh thread, like Codex CLI's "100% context left".
  return {
    usedPercent: 0,
    leftPercent: 100,
    label: "0%",
    description: "0% of context used",
  };
}
