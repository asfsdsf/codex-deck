/**
 * Structured plugin errors. Codes, not message text, decide behaviour.
 * Errors are recognised by shape so package plugins (which cannot share this
 * class) may throw `{ code, message }`-shaped errors too.
 */
export const PLUGIN_ERROR_CODES = [
  "invalid-input",
  "not-found",
  "conflict",
  "busy",
  "not-permitted",
  "not-runner",
  "service-unavailable",
  "timeout",
  "canceled",
  "upstream",
  "internal",
] as const;

export type PluginErrorCode = (typeof PLUGIN_ERROR_CODES)[number];

const STATUS: Record<PluginErrorCode, number> = {
  "invalid-input": 400,
  "not-found": 404,
  conflict: 409,
  busy: 409,
  "not-permitted": 403,
  "not-runner": 409,
  "service-unavailable": 503,
  timeout: 504,
  canceled: 499,
  upstream: 502,
  internal: 500,
};

export class PluginError extends Error {
  readonly code: PluginErrorCode;
  readonly details: unknown;
  constructor(code: PluginErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "PluginError";
    this.code = code;
    this.details = details;
  }
}

export function isPluginErrorCode(value: unknown): value is PluginErrorCode {
  return (
    typeof value === "string" &&
    (PLUGIN_ERROR_CODES as readonly string[]).includes(value)
  );
}

/** Any `{ code, message }` error with a known code counts as a plugin error. */
export function isPluginError(
  value: unknown,
): value is Error & { code: PluginErrorCode; details?: unknown } {
  return (
    value instanceof Error &&
    isPluginErrorCode((value as { code?: unknown }).code)
  );
}

export function toPluginError(
  error: unknown,
  fallback: PluginErrorCode = "internal",
): PluginError {
  if (error instanceof PluginError) return error;
  if (isPluginError(error))
    return new PluginError(error.code, error.message, error.details);
  if (error instanceof Error) {
    if (error.name === "AbortError")
      return new PluginError("canceled", error.message || "Canceled.");
    return new PluginError(fallback, error.message);
  }
  return new PluginError(fallback, String(error));
}

export function pluginErrorStatus(error: unknown): number {
  return STATUS[toPluginError(error).code];
}

/** JSON body for HTTP responses. */
export function pluginErrorBody(error: unknown): {
  error: string;
  code: PluginErrorCode;
  details?: unknown;
} {
  const value = toPluginError(error);
  return {
    error: value.message,
    code: value.code,
    ...(value.details === undefined ? {} : { details: value.details }),
  };
}
