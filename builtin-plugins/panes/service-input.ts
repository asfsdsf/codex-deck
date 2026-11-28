import { PluginError } from "../../api/plugins/errors";

/** Service parameters arrive as JSON from plugins and browsers alike. */
export function serviceInput(input: unknown): Record<string, unknown> {
  if (input === undefined || input === null) return {};
  if (typeof input !== "object" || Array.isArray(input))
    throw new PluginError("invalid-input", "Expected an object.");
  return input as Record<string, unknown>;
}

export function requiredText(
  input: Record<string, unknown>,
  key: string,
  maxLength = 4096,
): string {
  const value = input[key];
  if (typeof value !== "string" || !value.trim() || value.length > maxLength)
    throw new PluginError("invalid-input", `${key} must be non-empty text.`);
  return value.trim();
}

export function optionalText(
  input: Record<string, unknown>,
  key: string,
  maxLength = 4096,
): string | undefined {
  const value = input[key];
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || value.length > maxLength)
    throw new PluginError("invalid-input", `${key} must be text.`);
  return value;
}

export function optionalCount(
  input: Record<string, unknown>,
  key: string,
): number | undefined {
  const value = input[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new PluginError(
      "invalid-input",
      `${key} must be a non-negative integer.`,
    );
  return value;
}

/** The cwd of a session, or the reason it has none as a PluginError. */
export async function sessionCwd(
  resolve: (threadId: string) => Promise<string | null | undefined>,
  threadId: string,
): Promise<string> {
  const cwd = await resolve(threadId);
  if (cwd === undefined)
    throw new PluginError("not-found", "Session not found.");
  if (!cwd)
    throw new PluginError("conflict", "Session has no project directory.");
  return cwd;
}
