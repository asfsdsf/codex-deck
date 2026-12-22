import { createHash } from "node:crypto";
import { PluginError } from "../errors";
import type { PluginCaller } from "../types";
import type {
  CoreSessionSnapshot,
  CoreTurnError,
  CoreTurnStatus,
  SessionTurn,
} from "./types";

export const MAX_MESSAGE_LENGTH = 128_000;
const MAX_IDENTIFIER_LENGTH = 512;

export function identifier(
  value: unknown,
  name: string,
  maxLength = MAX_IDENTIFIER_LENGTH,
): string {
  if (typeof value !== "string" || !value.trim() || value.length > maxLength)
    throw new PluginError(
      "invalid-input",
      `${name} must be a nonempty string of at most ${maxLength} characters.`,
    );
  return value;
}

export function record(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new PluginError("invalid-input", `${name} must be a JSON object.`);
  return value as Record<string, unknown>;
}

/** Accept an id directly or the `{ [field]: id }` form browsers send. */
export function idFrom(value: unknown, field: string): string {
  if (value && typeof value === "object" && !Array.isArray(value))
    return identifier((value as Record<string, unknown>)[field], field);
  return identifier(value, field);
}

export function limitFrom(value: unknown, fallback = 100, max = 1000): number {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1)
    throw new PluginError("invalid-input", "limit must be a positive integer.");
  return Math.min(value, max);
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** A storage key segment: the value itself when short and plain, else a hash. */
export function keyPart(...values: string[]): string {
  if (values.length === 1 && /^[A-Za-z0-9._-]{1,80}$/.test(values[0]))
    return values[0];
  return sha256(values.join("\0")).slice(0, 40);
}

/** The calling plugin's id; browsers may only use read methods. */
export function pluginCaller(caller: PluginCaller): string {
  if (caller.kind !== "plugin")
    throw new PluginError(
      "not-permitted",
      "Only plugins may call this method.",
    );
  return caller.pluginId;
}

/** Serializes work per key (in this process). */
export class KeyedLock {
  private tails = new Map<string, Promise<unknown>>();

  run<T>(key: string, work: () => Promise<T>): Promise<T> {
    const next = (this.tails.get(key) ?? Promise.resolve())
      .catch(() => {})
      .then(work);
    this.tails.set(key, next);
    void next
      .finally(() => {
        if (this.tails.get(key) === next) this.tails.delete(key);
      })
      .catch(() => {});
    return next;
  }

  async settle(): Promise<void> {
    await Promise.allSettled([...this.tails.values()]);
  }
}

const STATUSES = new Set<CoreTurnStatus>([
  "inProgress",
  "completed",
  "failed",
  "interrupted",
]);

export function isTurnEnd(
  status: unknown,
): status is "completed" | "failed" | "interrupted" {
  return (
    status === "completed" || status === "failed" || status === "interrupted"
  );
}

function turnError(value: unknown): CoreTurnError | null {
  if (!value || typeof value !== "object") return null;
  const error = value as { message?: unknown; additionalDetails?: unknown };
  if (typeof error.message !== "string") return null;
  return {
    message: error.message,
    additionalDetails:
      typeof error.additionalDetails === "string"
        ? error.additionalDetails
        : null,
  };
}

/** Copy only the documented turn fields (never pass raw app-server objects on). */
export function sanitizeTurns(
  turns: CoreSessionSnapshot["turns"] | undefined,
): SessionTurn[] {
  return (Array.isArray(turns) ? turns : []).map((turn) => ({
    id: typeof turn?.id === "string" ? turn.id : "",
    status: STATUSES.has(turn?.status as CoreTurnStatus)
      ? (turn.status as CoreTurnStatus)
      : null,
    error: turnError(turn?.error),
    userText: typeof turn?.userText === "string" ? turn.userText : "",
    assistantText:
      typeof turn?.assistantText === "string" ? turn.assistantText : "",
    compaction: turn?.compaction === true,
    completedAt:
      typeof turn?.completedAt === "number" && Number.isFinite(turn.completedAt)
        ? turn.completedAt
        : null,
  }));
}

export type SendOutcome<T> =
  | { sent: true; value: T }
  /** `refused`: the first pre-submit check threw, so nothing reached Codex. */
  | { sent: false; refused: boolean; error: unknown };

/**
 * Validate, then run a send whose implementation calls `check` immediately
 * before it submits. When the validation or that first check throws, nothing
 * reached Codex (`refused`); any other failure leaves the outcome unknown.
 */
export async function attemptSend<T>(
  validate: () => void,
  send: (check: () => void) => Promise<T>,
): Promise<SendOutcome<T>> {
  try {
    validate();
  } catch (error) {
    return { sent: false, refused: true, error };
  }
  const first = { checked: false, error: undefined as unknown, threw: false };
  const check = () => {
    if (first.checked) return validate();
    first.checked = true;
    try {
      validate();
    } catch (error) {
      first.threw = true;
      first.error = error;
      throw error;
    }
  };
  try {
    return { sent: true, value: await send(check) };
  } catch (error) {
    return {
      sent: false,
      refused: first.threw && first.error === error,
      error,
    };
  }
}

export function canceledIfAborted(signal: AbortSignal): void {
  if (signal.aborted)
    throw new PluginError("canceled", "The core plugin stopped.");
}
