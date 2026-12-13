/**
 * Appearance preferences kept in this browser: text size, accent color, code
 * font, conversation width and motion. The theme keeps its own storage key
 * (see `theme.ts`) so older pages still read it.
 *
 * `index.html` applies the stored values before the app loads, so it must
 * read the same storage key, attribute names and limits as this module.
 */

export const APPEARANCE_STORAGE_KEY = "codex-deck:appearance:v1";
export const APPEARANCE_CHANGE_EVENT = "codex-deck:appearance-changed";

/** Every font size in the app's CSS is multiplied by this variable. */
export const FONT_SCALE_PROPERTY = "--app-font-scale";
export const ACCENT_ATTRIBUTE = "data-accent";
export const CODE_FONT_ATTRIBUTE = "data-code-font";
export const CONVERSATION_WIDTH_ATTRIBUTE = "data-conversation-width";
export const REDUCE_MOTION_ATTRIBUTE = "data-reduce-motion";

export const MIN_TEXT_SCALE = 0.8;
export const MAX_TEXT_SCALE = 1.5;
export const TEXT_SCALE_STEP = 0.05;
/** Message text is 13px (markdown-renderer.tsx) at 100%. */
export const BASE_MESSAGE_TEXT_PX = 13;

export const ACCENT_COLORS = [
  "blue",
  "purple",
  "pink",
  "orange",
  "green",
  "graphite",
] as const;
export type AccentColor = (typeof ACCENT_COLORS)[number];

export const CODE_FONTS = ["system", "fira-code", "hack"] as const;
export type CodeFont = (typeof CODE_FONTS)[number];

export const CONVERSATION_WIDTHS = ["default", "wide", "full"] as const;
export type ConversationWidth = (typeof CONVERSATION_WIDTHS)[number];

export interface AppearanceSettings {
  /** Multiplies every font size, from MIN_TEXT_SCALE to MAX_TEXT_SCALE. */
  textScale: number;
  accent: AccentColor;
  codeFont: CodeFont;
  conversationWidth: ConversationWidth;
  reduceMotion: boolean;
}

export const DEFAULT_APPEARANCE_SETTINGS: AppearanceSettings = {
  textScale: 1,
  accent: "blue",
  codeFont: "system",
  conversationWidth: "default",
  reduceMotion: false,
};

function isOneOf<T extends string>(
  values: readonly T[],
  value: unknown,
): value is T {
  return (
    typeof value === "string" && (values as readonly string[]).includes(value)
  );
}

/** Rounds to the slider's 5% steps and keeps the value in range. */
export function normalizeTextScale(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return DEFAULT_APPEARANCE_SETTINGS.textScale;
  }
  const clamped = Math.min(MAX_TEXT_SCALE, Math.max(MIN_TEXT_SCALE, value));
  // Both limits are whole steps, so rounding stays in range.
  return Number(
    (Math.round(clamped / TEXT_SCALE_STEP) * TEXT_SCALE_STEP).toFixed(2),
  );
}

export function normalizeAppearanceSettings(
  value: unknown,
): AppearanceSettings {
  const source =
    value && typeof value === "object"
      ? (value as Partial<Record<keyof AppearanceSettings, unknown>>)
      : {};
  return {
    textScale: normalizeTextScale(source.textScale),
    accent: isOneOf(ACCENT_COLORS, source.accent)
      ? source.accent
      : DEFAULT_APPEARANCE_SETTINGS.accent,
    codeFont: isOneOf(CODE_FONTS, source.codeFont)
      ? source.codeFont
      : DEFAULT_APPEARANCE_SETTINGS.codeFont,
    conversationWidth: isOneOf(CONVERSATION_WIDTHS, source.conversationWidth)
      ? source.conversationWidth
      : DEFAULT_APPEARANCE_SETTINGS.conversationWidth,
    reduceMotion: source.reduceMotion === true,
  };
}

export function parseAppearanceSettings(
  raw: string | null | undefined,
): AppearanceSettings {
  if (!raw) {
    return { ...DEFAULT_APPEARANCE_SETTINGS };
  }
  try {
    return normalizeAppearanceSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_APPEARANCE_SETTINGS };
  }
}

export function isDefaultAppearance(settings: AppearanceSettings): boolean {
  return (
    settings.textScale === DEFAULT_APPEARANCE_SETTINGS.textScale &&
    settings.accent === DEFAULT_APPEARANCE_SETTINGS.accent &&
    settings.codeFont === DEFAULT_APPEARANCE_SETTINGS.codeFont &&
    settings.conversationWidth ===
      DEFAULT_APPEARANCE_SETTINGS.conversationWidth &&
    settings.reduceMotion === DEFAULT_APPEARANCE_SETTINGS.reduceMotion
  );
}

interface AppearanceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function readStoredAppearance(
  storage: Pick<AppearanceStorage, "getItem"> | null | undefined,
): AppearanceSettings {
  try {
    return parseAppearanceSettings(storage?.getItem(APPEARANCE_STORAGE_KEY));
  } catch {
    return { ...DEFAULT_APPEARANCE_SETTINGS };
  }
}

export function persistAppearance(
  storage: AppearanceStorage | null | undefined,
  settings: AppearanceSettings,
): void {
  if (!storage) {
    return;
  }
  try {
    if (isDefaultAppearance(settings)) {
      storage.removeItem(APPEARANCE_STORAGE_KEY);
    } else {
      storage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(settings));
    }
  } catch {
    // Storage may be full or blocked; the page still shows the change.
  }
}

interface AppearanceRoot {
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  style: {
    setProperty(name: string, value: string): void;
    removeProperty(name: string): string;
  };
}

/** Default values leave no attribute, so the stylesheet defaults apply. */
export function applyAppearance(
  settings: AppearanceSettings,
  root: AppearanceRoot | null | undefined = typeof document !== "undefined"
    ? document.documentElement
    : null,
): void {
  if (!root) {
    return;
  }
  if (settings.textScale === DEFAULT_APPEARANCE_SETTINGS.textScale) {
    root.style.removeProperty(FONT_SCALE_PROPERTY);
  } else {
    root.style.setProperty(FONT_SCALE_PROPERTY, String(settings.textScale));
  }
  const attributes: Array<[string, string, string]> = [
    [ACCENT_ATTRIBUTE, settings.accent, DEFAULT_APPEARANCE_SETTINGS.accent],
    [
      CODE_FONT_ATTRIBUTE,
      settings.codeFont,
      DEFAULT_APPEARANCE_SETTINGS.codeFont,
    ],
    [
      CONVERSATION_WIDTH_ATTRIBUTE,
      settings.conversationWidth,
      DEFAULT_APPEARANCE_SETTINGS.conversationWidth,
    ],
  ];
  for (const [name, value, defaultValue] of attributes) {
    if (value === defaultValue) {
      root.removeAttribute(name);
    } else {
      root.setAttribute(name, value);
    }
  }
  if (settings.reduceMotion) {
    root.setAttribute(REDUCE_MOTION_ATTRIBUTE, "");
  } else {
    root.removeAttribute(REDUCE_MOTION_ATTRIBUTE);
  }
}

export function formatTextScale(scale: number): string {
  return `${Math.round(scale * 100)}%`;
}
