export const DEFAULT_TERMINAL_FONT_SIZE = 13;
export const MIN_TERMINAL_FONT_SIZE = 10;
export const MAX_TERMINAL_FONT_SIZE = 20;

/** The live terminal's height (px) while chat cards share its pane. */
export const DEFAULT_TERMINAL_HEIGHT = 256;
export const MIN_TERMINAL_HEIGHT = 160;

const TERMINAL_FONT_SIZE_STORAGE_KEY = "codex-deck:terminal-font-size";
const TERMINAL_HEIGHT_STORAGE_KEY = "codex-deck:terminal-height";

interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

function getDefaultStorage(): StorageLike | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

function readStoredNumber(
  storage: StorageLike | null,
  key: string,
  clamp: (value: number) => number,
  fallback: number,
): number {
  try {
    const raw = storage?.getItem(key);
    return raw ? clamp(Number(raw)) : fallback;
  } catch {
    return fallback;
  }
}

function writeStoredNumber(
  storage: StorageLike | null,
  key: string,
  value: number,
): void {
  try {
    storage?.setItem(key, String(value));
  } catch {
    // Storage can be unavailable (private mode, blocked site data).
  }
}

export function clampTerminalFontSize(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_TERMINAL_FONT_SIZE;
  }
  return Math.min(
    MAX_TERMINAL_FONT_SIZE,
    Math.max(MIN_TERMINAL_FONT_SIZE, Math.round(value)),
  );
}

export function readStoredTerminalFontSize(
  storage: StorageLike | null = getDefaultStorage(),
): number {
  return readStoredNumber(
    storage,
    TERMINAL_FONT_SIZE_STORAGE_KEY,
    clampTerminalFontSize,
    DEFAULT_TERMINAL_FONT_SIZE,
  );
}

export function writeStoredTerminalFontSize(
  value: number,
  storage: StorageLike | null = getDefaultStorage(),
): void {
  writeStoredNumber(
    storage,
    TERMINAL_FONT_SIZE_STORAGE_KEY,
    clampTerminalFontSize(value),
  );
}

/**
 * A terminal height in whole pixels, at least the minimum and, when the
 * available height is known, no taller than that (or the minimum, if that is
 * larger).
 */
export function clampTerminalHeight(
  value: number,
  maxHeight?: number | null,
): number {
  const height = Number.isFinite(value)
    ? Math.round(value)
    : DEFAULT_TERMINAL_HEIGHT;
  const max =
    typeof maxHeight === "number" && Number.isFinite(maxHeight)
      ? Math.max(MIN_TERMINAL_HEIGHT, Math.floor(maxHeight))
      : Number.POSITIVE_INFINITY;
  return Math.min(max, Math.max(MIN_TERMINAL_HEIGHT, height));
}

export function readStoredTerminalHeight(
  storage: StorageLike | null = getDefaultStorage(),
): number {
  return readStoredNumber(
    storage,
    TERMINAL_HEIGHT_STORAGE_KEY,
    (value) => clampTerminalHeight(value),
    DEFAULT_TERMINAL_HEIGHT,
  );
}

export function writeStoredTerminalHeight(
  value: number,
  storage: StorageLike | null = getDefaultStorage(),
): void {
  writeStoredNumber(
    storage,
    TERMINAL_HEIGHT_STORAGE_KEY,
    clampTerminalHeight(value),
  );
}
