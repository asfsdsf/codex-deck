import { AiInputButton } from "../ai/ai-button";
import type {
  CodexDeckHomeSettings,
  CodexHomeDescriptor,
} from "@codex-deck/api";
import {
  Bot,
  Link2,
  Monitor,
  Pencil,
  RotateCcw,
  SquareTerminal,
  type LucideIcon,
} from "lucide-react";
import {
  emptyTranslationConfig,
  type EditableProxyConfig,
  type EditableTranslationConfig,
} from "../codex-deck-config";
import {
  configuredTranslationBackend,
  DEFAULT_TRANSLATION_PROMPT,
  type TranslationBackend,
} from "../../api/translation-settings";
import {
  Field,
  INPUT_CLASS,
  SectionHeader,
  StatusBadge,
  type SettingScopeWarning,
} from "./settings-fields";

const PROXY_FIELDS: ReadonlyArray<{
  label: string;
  property: Exclude<keyof EditableProxyConfig, "disabledForHome">;
  placeholder: string;
}> = [
  {
    label: "HTTP_PROXY",
    property: "httpProxy",
    placeholder: "http://127.0.0.1:7890",
  },
  {
    label: "HTTPS_PROXY",
    property: "httpsProxy",
    placeholder: "http://127.0.0.1:7890",
  },
  {
    label: "NO_PROXY",
    property: "noProxy",
    placeholder: "localhost,127.0.0.1,::1",
  },
];

export const NOT_SET_IN_MAIN_SETTINGS = "Not set in Main settings";

const TEXTAREA_CLASS =
  "w-full resize-y rounded border border-zinc-700 bg-zinc-950 px-3 py-2.5 font-mono text-xs leading-5 text-zinc-100 outline-none transition-colors placeholder:text-zinc-500 focus:border-cyan-500 disabled:cursor-not-allowed disabled:opacity-60";

const TEXT_BUTTON_CLASS =
  "inline-flex h-7 items-center gap-1.5 rounded px-2 text-xs font-medium text-cyan-300 transition-colors hover:bg-cyan-500/10 disabled:cursor-not-allowed disabled:opacity-50";

/** "inherit" is a home that sets no translation keys and so uses Main settings. */
type TranslationChoice = TranslationBackend | "inherit";

const TRANSLATION_CHOICES: ReadonlyArray<{
  value: TranslationChoice;
  label: string;
  icon: LucideIcon;
  description: string;
}> = [
  {
    value: "inherit",
    label: "Main settings",
    icon: Link2,
    description: "This home translates with Main settings.",
  },
  {
    value: "macos",
    label: "macOS",
    icon: Monitor,
    description:
      "The macOS built-in Translation framework (macOS 15 or later); download languages in System Settings → General → Translation. On other platforms, choose a command or a chat provider.",
  },
  {
    value: "command",
    label: "Command",
    icon: SquareTerminal,
    description:
      "Runs a shell command and uses what it prints as the translation.",
  },
  {
    value: "provider",
    label: "Chat provider",
    icon: Bot,
    description:
      "Sends the text to a Codex Deck chat provider, with a system prompt, using the provider's model and reasoning effort. Translations are not saved to the provider's conversations.",
  },
];

function selectedBackend(
  config: EditableTranslationConfig | CodexDeckHomeSettings,
): TranslationBackend | undefined {
  return configuredTranslationBackend({
    translationBackend: config.translationBackend || undefined,
    translationCommand: config.translationCommand,
    translationProvider: config.translationProvider,
  });
}

/**
 * The Translation section, shared by Main and Current home settings. With
 * `mainSettings`, it edits a home's own file: an empty field uses Main
 * settings, whose value is the placeholder.
 */
export function TranslationSettingsSection({
  value,
  onChange,
  disabled,
  providers,
  mainSettings,
  scopeWarning,
}: {
  value: EditableTranslationConfig;
  onChange: (value: EditableTranslationConfig) => void;
  disabled: boolean;
  /** Chat providers; other origins in the list are ignored. */
  providers: readonly CodexHomeDescriptor[];
  /** Main settings, when this section edits a home's own file. */
  mainSettings?: CodexDeckHomeSettings;
  scopeWarning?: SettingScopeWarning | null;
}) {
  const isHome = mainSettings !== undefined;
  const mainBackend = isHome
    ? (selectedBackend(mainSettings) ?? "macos")
    : undefined;
  const choice: TranslationChoice =
    selectedBackend(value) ?? (isHome ? "inherit" : "macos");
  const choices = TRANSLATION_CHOICES.filter(
    (option) => isHome || option.value !== "inherit",
  );
  const selected = choices.find((option) => option.value === choice)!;
  const chatProviders = providers.filter((provider) => provider.kind === "llm");
  const providerLabel = (id: string | undefined) => {
    const provider = chatProviders.find((entry) => entry.id === id);
    return provider ? provider.label : id ? "Unknown provider" : undefined;
  };
  const choose = (next: TranslationChoice) => {
    if (next === choice && value.translationBackend) return;
    // A home that uses Main settings sets none of the translation keys.
    onChange(
      next === "inherit"
        ? emptyTranslationConfig()
        : { ...value, translationBackend: next },
    );
  };
  const defaultPrompt = isHome
    ? (mainSettings.translationPrompt ?? DEFAULT_TRANSLATION_PROMPT)
    : DEFAULT_TRANSLATION_PROMPT;
  const providerMissing =
    !!value.translationProvider.trim() &&
    !chatProviders.some(
      (provider) => provider.id === value.translationProvider,
    );

  return (
    <div>
      <SectionHeader
        title="Translation"
        scopeWarning={scopeWarning}
        badge={<StatusBadge tone="live">Applies now</StatusBadge>}
      />
      <div className="grid gap-5 py-5">
        <div>
          <div className="mb-1.5 text-xs font-medium text-zinc-300">
            Translate with
          </div>
          <div
            role="radiogroup"
            aria-label="Translate with"
            className={`grid gap-0.5 rounded border border-zinc-700 bg-zinc-950 p-0.5 ${
              choices.length === 4
                ? "grid-cols-2 sm:grid-cols-4"
                : "grid-cols-3"
            }`}
          >
            {choices.map((option) => {
              const Icon = option.icon;
              const checked = option.value === choice;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  onClick={() => choose(option.value)}
                  disabled={disabled}
                  className={`flex min-h-8 items-center justify-center gap-1.5 rounded-sm px-2 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                    checked
                      ? "bg-zinc-700 text-zinc-100 shadow-sm"
                      : "text-zinc-500 hover:bg-zinc-800/70 hover:text-zinc-300"
                  }`}
                >
                  <Icon className="hidden h-3.5 w-3.5 shrink-0 sm:block" />
                  <span className="truncate">{option.label}</span>
                </button>
              );
            })}
          </div>
          <p className="mt-2 text-xs leading-5 text-zinc-500">
            {choice === "inherit"
              ? `${selected.description} Main settings use ${
                  mainBackend === "provider"
                    ? `the chat provider ${
                        providerLabel(mainSettings?.translationProvider) ??
                        "(none chosen)"
                      }`
                    : mainBackend === "command"
                      ? "a command"
                      : "macOS built-in translation"
                }.`
              : selected.description}
          </p>
        </div>

        {choice === "command" ? (
          <div>
            <Field label="Translation command">
              <textarea
                value={value.translationCommand}
                onChange={(event) =>
                  onChange({ ...value, translationCommand: event.target.value })
                }
                disabled={disabled}
                placeholder={
                  isHome
                    ? (mainSettings.translationCommand ??
                      NOT_SET_IN_MAIN_SETTINGS)
                    : "translate-command $PROMPT"
                }
                rows={5}
                spellCheck={false}
                className={TEXTAREA_CLASS}
              />
            </Field>
            <div className="mt-3 flex flex-wrap gap-1.5">
              {["$PROMPT", "$INPUT_LANG", "$OUTPUT_LANG"].map((variable) => (
                <code
                  key={variable}
                  className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-1 text-[10px] text-zinc-400"
                >
                  {variable}
                </code>
              ))}
            </div>
          </div>
        ) : null}

        {choice === "provider" ? (
          <>
            <Field
              label="Chat provider"
              error={
                providerMissing
                  ? "This chat provider no longer exists. Choose another one."
                  : null
              }
            >
              <select
                value={value.translationProvider}
                onChange={(event) =>
                  onChange({
                    ...value,
                    translationProvider: event.target.value,
                  })
                }
                disabled={disabled}
                className={`${INPUT_CLASS} px-2`}
              >
                <option value="">
                  {isHome
                    ? mainSettings.translationProvider
                      ? `Main settings (${providerLabel(mainSettings.translationProvider)})`
                      : NOT_SET_IN_MAIN_SETTINGS
                    : "Choose a chat provider"}
                </option>
                {chatProviders.map((provider) => (
                  <option key={provider.id} value={provider.id}>
                    {provider.model
                      ? `${provider.label} · ${provider.model}`
                      : provider.label}
                  </option>
                ))}
                {providerMissing ? (
                  <option value={value.translationProvider}>
                    Unknown provider
                  </option>
                ) : null}
              </select>
            </Field>
            {chatProviders.length === 0 ? (
              <p className="-mt-3 text-xs leading-5 text-zinc-500">
                No chat providers yet. Add one under Codex homes → Chat
                providers.
              </p>
            ) : null}
            <div>
              <div className="mb-1.5 flex min-h-7 items-center justify-between gap-2">
                <span className="text-xs font-medium text-zinc-300">
                  System prompt
                </span>
                {value.translationPrompt ? (
                  <button
                    type="button"
                    onClick={() =>
                      onChange({ ...value, translationPrompt: "" })
                    }
                    disabled={disabled}
                    className={TEXT_BUTTON_CLASS}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    {isHome ? "Use Main settings" : "Use default"}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() =>
                      onChange({ ...value, translationPrompt: defaultPrompt })
                    }
                    disabled={disabled}
                    className={TEXT_BUTTON_CLASS}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    {isHome ? "Edit a copy" : "Edit default"}
                  </button>
                )}
              </div>
              <div className="relative">
                <textarea
                  aria-label="System prompt"
                  value={value.translationPrompt}
                  onChange={(event) =>
                    onChange({
                      ...value,
                      translationPrompt: event.target.value,
                    })
                  }
                  disabled={disabled}
                  placeholder={defaultPrompt}
                  rows={10}
                  spellCheck={false}
                  className={TEXTAREA_CLASS}
                />
                <AiInputButton
                  field="translation-prompt"
                  targetKey={JSON.stringify([
                    isHome,
                    value.translationProvider,
                  ])}
                  replace={(translationPrompt) =>
                    onChange({ ...value, translationPrompt })
                  }
                />
              </div>
              <p className="mt-1.5 text-xs leading-5 text-zinc-500">
                {isHome
                  ? "Leave empty to use the prompt from Main settings."
                  : "Leave empty to use the default prompt, shown in the field."}{" "}
                The text to translate is sent as the user message.
              </p>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}

/** The Proxy section, shared by Main and Current home settings. */
export function ProxySettingsSection({
  value,
  onChange,
  disabled,
  isHome = false,
  placeholders,
  scopeWarning,
}: {
  value: EditableProxyConfig;
  onChange: (value: EditableProxyConfig) => void;
  disabled: boolean;
  /** Current home settings: this home's proxy, not the one chat providers use. */
  isHome?: boolean;
  /** Per-field placeholders; the examples are used where none is given. */
  placeholders?: Partial<EditableProxyConfig>;
  scopeWarning?: SettingScopeWarning | null;
}) {
  return (
    <div>
      <SectionHeader
        title="Proxy"
        scopeWarning={scopeWarning}
        badge={<StatusBadge tone="live">Applies now</StatusBadge>}
      />
      <div className="py-4">
        <label className="flex cursor-pointer items-center gap-3 text-sm text-zinc-200">
          <input
            type="checkbox"
            checked={value.disabledForHome ?? false}
            onChange={(event) =>
              onChange({
                ...value,
                disabledForHome: event.target.checked || undefined,
              })
            }
            disabled={disabled}
            className="h-4 w-4 shrink-0 accent-cyan-600"
          />
          {isHome ? "No proxy for this home" : "No proxy for the main home"}
        </label>
        <p className="mt-1.5 text-xs leading-5 text-zinc-400">
          {value.disabledForHome
            ? "Codex connects directly, including when refreshing models. It ignores saved and shell proxies."
            : "Codex uses the proxy settings below, including when refreshing models."}{" "}
          {isHome
            ? value.disabledForHome
              ? "Your values are preserved."
              : "Empty fields use Main settings."
            : "Other homes, chat providers and agent homes can still use these defaults."}{" "}
          No restart is needed: Codex picks up a change when a session starts or
          sends a message, once no turn is running in this home.
          {isHome
            ? ""
            : " Chat providers and agent homes left on Main settings follow it too."}
        </p>
      </div>
      <div className="grid gap-4 pb-5">
        {PROXY_FIELDS.map(({ label, property, placeholder }) => (
          <Field key={label} label={label}>
            <input
              type="text"
              value={value[property]}
              onChange={(event) =>
                onChange({ ...value, [property]: event.target.value })
              }
              disabled={disabled || (isHome && value.disabledForHome)}
              placeholder={placeholders?.[property] ?? placeholder}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              className={`${INPUT_CLASS} font-mono text-xs`}
            />
          </Field>
        ))}
      </div>
    </div>
  );
}
