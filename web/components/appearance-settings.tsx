import type { ReactNode } from "react";
import { Minus, Monitor, Moon, Plus, Sun } from "lucide-react";
import {
  ACCENT_COLORS,
  BASE_MESSAGE_TEXT_PX,
  CODE_FONTS,
  CONVERSATION_WIDTHS,
  DEFAULT_APPEARANCE_SETTINGS,
  formatTextScale,
  isDefaultAppearance,
  MAX_TEXT_SCALE,
  MIN_TEXT_SCALE,
  normalizeTextScale,
  TEXT_SCALE_STEP,
  type AccentColor,
  type CodeFont,
  type ConversationWidth,
} from "../appearance";
import { useAppearanceSettings } from "../hooks/use-appearance-settings";
import type { ResolvedTheme, ThemePreference } from "../theme";
import { SectionHeader, StatusBadge } from "./settings-fields";

export interface AppearanceThemeControl {
  preference: ThemePreference;
  resolved: ResolvedTheme;
  onChange: (preference: ThemePreference) => void;
}

const THEME_OPTIONS: Array<{
  value: ThemePreference;
  label: string;
  icon: typeof Sun;
}> = [
  { value: "system", label: "System", icon: Monitor },
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
];

/** Fixed colors: each card pictures its theme whatever the page uses. */
const THEME_PREVIEW = {
  light: {
    page: "#ffffff",
    sidebar: "#f4f4f4",
    line: "#d6d6d6",
    text: "#3e3e3e",
    bubble: "#ececec",
  },
  dark: {
    page: "#181818",
    sidebar: "#1e1e1e",
    line: "#3e3e3e",
    text: "#b8b8b8",
    bubble: "#2a2a2a",
  },
} as const;

const ACCENT_LABELS: Record<AccentColor, string> = {
  blue: "Blue",
  purple: "Purple",
  pink: "Pink",
  orange: "Orange",
  green: "Green",
  graphite: "Graphite",
};

/** The dark-theme 500 step of each accent, for its swatch. */
const ACCENT_SWATCHES: Record<AccentColor, string> = {
  blue: "#339cff",
  purple: "oklch(60.6% 0.25 292.717)",
  pink: "oklch(65.6% 0.241 354.308)",
  orange: "oklch(70.5% 0.213 47.604)",
  green: "oklch(69.6% 0.17 162.48)",
  graphite: "oklch(55.6% 0 0)",
};

const CODE_FONT_OPTIONS: Record<CodeFont, { label: string; family: string }> = {
  // The default --font-mono stack (index.css); --font-mono itself follows
  // the chosen font.
  system: {
    label: "System",
    family:
      'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
  },
  "fira-code": {
    label: "Fira Code",
    family: '"Fira Code", ui-monospace, monospace',
  },
  hack: {
    label: "Hack",
    family: '"Hack Nerd Font Mono", ui-monospace, monospace',
  },
};

const CONVERSATION_WIDTH_OPTIONS: Record<
  ConversationWidth,
  { label: string; detail: string }
> = {
  default: { label: "Default", detail: "Comfortable line length" },
  wide: { label: "Wide", detail: "More room for code and tables" },
  full: { label: "Full width", detail: "Fills the conversation pane" },
};

function SettingsBlock({
  title,
  description,
  action,
  children,
  first = false,
}: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  first?: boolean;
}) {
  return (
    <div className={first ? undefined : "mt-7"}>
      <SectionHeader title={title} action={action} />
      {description ? (
        <p className="mt-3 text-xs leading-5 text-zinc-500">{description}</p>
      ) : null}
      <div className="py-4">{children}</div>
    </div>
  );
}

function ResetButton({
  onClick,
  disabled,
  children = "Reset",
}: {
  onClick: () => void;
  disabled: boolean;
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="text-xs text-zinc-400 transition-colors hover:text-zinc-200 disabled:cursor-default disabled:opacity-40 disabled:hover:text-zinc-400"
    >
      {children}
    </button>
  );
}

/** Radio buttons that look like cards or a segmented control. */
function RadioCard({
  name,
  checked,
  onSelect,
  className = "",
  children,
}: {
  name: string;
  checked: boolean;
  onSelect: () => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <label
      className={`relative flex min-w-0 cursor-pointer rounded-md border transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-cyan-500/60 ${
        checked
          ? "border-cyan-500/60 bg-cyan-500/10 ring-1 ring-inset ring-cyan-500/25"
          : "border-zinc-800 bg-zinc-900/45 hover:border-zinc-700 hover:bg-zinc-900/70"
      } ${className}`}
    >
      <input
        type="radio"
        name={name}
        checked={checked}
        onChange={onSelect}
        className="sr-only"
      />
      {children}
    </label>
  );
}

function ThemePreviewPicture({ theme }: { theme: ThemePreference }) {
  const half = (resolved: ResolvedTheme) => {
    const colors = THEME_PREVIEW[resolved];
    return (
      <div
        className="flex h-full min-w-0 flex-1"
        style={{ background: colors.page }}
      >
        <div
          className="w-1/4 shrink-0 border-r"
          style={{ background: colors.sidebar, borderColor: colors.line }}
        />
        <div className="flex flex-1 flex-col gap-1.5 p-2">
          <div
            className="ml-auto h-2 w-1/2 rounded-full"
            style={{ background: colors.bubble }}
          />
          <div
            className="h-1.5 w-4/5 rounded-full"
            style={{ background: colors.text, opacity: 0.55 }}
          />
          <div
            className="h-1.5 w-3/5 rounded-full"
            style={{ background: colors.text, opacity: 0.55 }}
          />
          <div className="mt-auto h-2 w-1/3 rounded-full bg-cyan-500" />
        </div>
      </div>
    );
  };
  return (
    <div
      aria-hidden="true"
      className="flex h-16 overflow-hidden rounded border border-zinc-700/70"
    >
      {theme === "system" ? (
        <>
          {half("light")}
          {half("dark")}
        </>
      ) : (
        half(theme)
      )}
    </div>
  );
}

export default function AppearanceSettings({
  theme,
}: {
  theme?: AppearanceThemeControl;
}) {
  const { settings, updateSettings } = useAppearanceSettings();
  const setTextScale = (value: number) =>
    updateSettings({ ...settings, textScale: normalizeTextScale(value) });
  const messagePx =
    Math.round(BASE_MESSAGE_TEXT_PX * settings.textScale * 10) / 10;

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-center gap-2 text-xs leading-5 text-zinc-500">
        <StatusBadge tone="live">Applies now</StatusBadge>
        <span>
          Saved in this browser, so each device and browser keeps its own look.
        </span>
      </div>

      {theme ? (
        <SettingsBlock title="Theme" first>
          <div
            role="radiogroup"
            aria-label="Theme"
            className="grid grid-cols-3 gap-2 sm:gap-3"
          >
            {THEME_OPTIONS.map((option) => {
              const Icon = option.icon;
              return (
                <RadioCard
                  key={option.value}
                  name="appearance-theme"
                  checked={theme.preference === option.value}
                  onSelect={() => theme.onChange(option.value)}
                  className="flex-col gap-2 p-2 sm:p-2.5"
                >
                  <ThemePreviewPicture theme={option.value} />
                  <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-zinc-200">
                    <Icon className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                    <span className="truncate">{option.label}</span>
                  </span>
                </RadioCard>
              );
            })}
          </div>
          <p className="mt-2.5 text-[11px] leading-4 text-zinc-500">
            {theme.preference === "system"
              ? `Follows your device, now ${theme.resolved}.`
              : "The sun and moon button in the header switches between light and dark."}
          </p>
        </SettingsBlock>
      ) : null}

      <SettingsBlock
        title="Text size"
        first={!theme}
        description="Scales the text throughout Codex Deck, including plugin pages that use the app's styles. Icons and spacing keep their size. The terminal has its own text size."
        action={
          <ResetButton
            onClick={() => setTextScale(DEFAULT_APPEARANCE_SETTINGS.textScale)}
            disabled={
              settings.textScale === DEFAULT_APPEARANCE_SETTINGS.textScale
            }
          />
        }
      >
        <div className="flex items-center gap-2 sm:gap-3">
          <button
            type="button"
            onClick={() => setTextScale(settings.textScale - TEXT_SCALE_STEP)}
            disabled={settings.textScale <= MIN_TEXT_SCALE}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded border border-zinc-700 bg-zinc-900 text-zinc-300 transition-colors hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40"
            title="Smaller text"
            aria-label="Smaller text"
          >
            <Minus className="h-4 w-4" />
          </button>
          <input
            type="range"
            min={Math.round(MIN_TEXT_SCALE * 100)}
            max={Math.round(MAX_TEXT_SCALE * 100)}
            step={Math.round(TEXT_SCALE_STEP * 100)}
            value={Math.round(settings.textScale * 100)}
            onChange={(event) => setTextScale(Number(event.target.value) / 100)}
            aria-label="Text size"
            aria-valuetext={formatTextScale(settings.textScale)}
            list="appearance-text-size-marks"
            className="h-9 min-w-0 flex-1 cursor-pointer accent-cyan-500"
          />
          <datalist id="appearance-text-size-marks">
            <option value={100} />
          </datalist>
          <button
            type="button"
            onClick={() => setTextScale(settings.textScale + TEXT_SCALE_STEP)}
            disabled={settings.textScale >= MAX_TEXT_SCALE}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded border border-zinc-700 bg-zinc-900 text-zinc-300 transition-colors hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40"
            title="Larger text"
            aria-label="Larger text"
          >
            <Plus className="h-4 w-4" />
          </button>
          <output
            aria-live="polite"
            className="w-12 shrink-0 text-right font-mono text-sm tabular-nums text-zinc-100"
          >
            {formatTextScale(settings.textScale)}
          </output>
        </div>
        <div className="mt-4 rounded-md border border-zinc-800 bg-zinc-900/45 p-3 sm:p-4">
          <div className="flex justify-end">
            <div className="max-w-[85%] rounded-2xl bg-[var(--app-user-bubble)] px-3.5 py-2 text-[13px] leading-relaxed text-zinc-100">
              Can you tidy up the settings page?
            </div>
          </div>
          <p className="mt-3 text-[13px] leading-relaxed text-zinc-200">
            Sure. I moved the theme switch into{" "}
            <code className="rounded bg-[var(--app-markdown-code-background)] px-1 py-0.5 text-[var(--app-markdown-code-color)]">
              appearance-settings.tsx
            </code>{" "}
            and kept the header button.
          </p>
          <div className="mt-2 text-[11px] text-zinc-500">
            Message text {messagePx}px · small labels like this one scale too
          </div>
        </div>
      </SettingsBlock>

      <SettingsBlock
        title="Accent color"
        description="Colors selected items, focus outlines, links and primary buttons."
        action={
          <ResetButton
            onClick={() =>
              updateSettings({
                ...settings,
                accent: DEFAULT_APPEARANCE_SETTINGS.accent,
              })
            }
            disabled={settings.accent === DEFAULT_APPEARANCE_SETTINGS.accent}
          />
        }
      >
        <div
          role="radiogroup"
          aria-label="Accent color"
          className="grid grid-cols-3 gap-2 sm:grid-cols-6"
        >
          {ACCENT_COLORS.map((accent) => (
            <RadioCard
              key={accent}
              name="appearance-accent"
              checked={settings.accent === accent}
              onSelect={() => updateSettings({ ...settings, accent })}
              className="flex-col items-center gap-1.5 px-2 py-2.5"
            >
              <span
                aria-hidden="true"
                className="h-6 w-6 rounded-full ring-1 ring-inset ring-black/15"
                style={{ background: ACCENT_SWATCHES[accent] }}
              />
              <span className="max-w-full truncate text-[11px] font-medium text-zinc-300">
                {ACCENT_LABELS[accent]}
              </span>
            </RadioCard>
          ))}
        </div>
      </SettingsBlock>

      <SettingsBlock
        title="Code font"
        description="Used for code blocks, commands, diffs and file paths. The terminal keeps its own font."
        action={
          <ResetButton
            onClick={() =>
              updateSettings({
                ...settings,
                codeFont: DEFAULT_APPEARANCE_SETTINGS.codeFont,
              })
            }
            disabled={
              settings.codeFont === DEFAULT_APPEARANCE_SETTINGS.codeFont
            }
          />
        }
      >
        <div
          role="radiogroup"
          aria-label="Code font"
          className="grid gap-2 sm:grid-cols-3"
        >
          {CODE_FONTS.map((font) => (
            <RadioCard
              key={font}
              name="appearance-code-font"
              checked={settings.codeFont === font}
              onSelect={() => updateSettings({ ...settings, codeFont: font })}
              className="flex-col gap-1 px-3 py-2.5"
            >
              <span className="text-xs font-medium text-zinc-200">
                {CODE_FONT_OPTIONS[font].label}
              </span>
              <span
                className="truncate text-xs text-zinc-400"
                style={{ fontFamily: CODE_FONT_OPTIONS[font].family }}
              >
                {"x => x !== 0"}
              </span>
            </RadioCard>
          ))}
        </div>
      </SettingsBlock>

      <SettingsBlock
        title="Conversation width"
        description="How wide messages and the composer may grow on large screens."
        action={
          <ResetButton
            onClick={() =>
              updateSettings({
                ...settings,
                conversationWidth:
                  DEFAULT_APPEARANCE_SETTINGS.conversationWidth,
              })
            }
            disabled={
              settings.conversationWidth ===
              DEFAULT_APPEARANCE_SETTINGS.conversationWidth
            }
          />
        }
      >
        <div
          role="radiogroup"
          aria-label="Conversation width"
          className="grid gap-2 sm:grid-cols-3"
        >
          {CONVERSATION_WIDTHS.map((width) => (
            <RadioCard
              key={width}
              name="appearance-conversation-width"
              checked={settings.conversationWidth === width}
              onSelect={() =>
                updateSettings({ ...settings, conversationWidth: width })
              }
              className="items-center gap-3 px-3 py-2.5"
            >
              <span
                aria-hidden="true"
                className="flex h-7 w-10 shrink-0 items-center justify-center rounded-sm border border-zinc-700 bg-zinc-950"
              >
                <span
                  className={`h-4 rounded-[2px] bg-zinc-600 ${
                    width === "default"
                      ? "w-3.5"
                      : width === "wide"
                        ? "w-6"
                        : "w-8"
                  }`}
                />
              </span>
              <span className="min-w-0">
                <span className="block text-xs font-medium text-zinc-200">
                  {CONVERSATION_WIDTH_OPTIONS[width].label}
                </span>
                <span className="block truncate text-[11px] text-zinc-500">
                  {CONVERSATION_WIDTH_OPTIONS[width].detail}
                </span>
              </span>
            </RadioCard>
          ))}
        </div>
      </SettingsBlock>

      <SettingsBlock title="Motion">
        <label className="flex cursor-pointer items-start gap-3 text-sm text-zinc-200">
          <input
            type="checkbox"
            checked={settings.reduceMotion}
            onChange={(event) =>
              updateSettings({
                ...settings,
                reduceMotion: event.target.checked,
              })
            }
            className="mt-0.5 h-4 w-4 shrink-0 accent-cyan-600"
          />
          <span>
            Reduce motion
            <span className="mt-0.5 block text-xs leading-5 text-zinc-500">
              Turns off animations and transitions, including spinners.
            </span>
          </span>
        </label>
      </SettingsBlock>

      <div className="mt-2 flex justify-end border-t border-zinc-800 pt-4">
        <ResetButton
          onClick={() => {
            updateSettings({ ...DEFAULT_APPEARANCE_SETTINGS });
            theme?.onChange("system");
          }}
          disabled={
            isDefaultAppearance(settings) &&
            (!theme || theme.preference === "system")
          }
        >
          Reset all appearance settings
        </ResetButton>
      </div>
    </div>
  );
}
