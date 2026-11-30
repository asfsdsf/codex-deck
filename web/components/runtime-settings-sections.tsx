import type { EditableProxyConfig } from "../codex-deck-config";
import {
  Field,
  INPUT_CLASS,
  SectionHeader,
  StatusBadge,
  type SettingScopeWarning,
} from "./settings-fields";

const PROXY_FIELDS: ReadonlyArray<{
  label: string;
  property: keyof EditableProxyConfig;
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

/** The Translation section, shared by Main and Current home settings. */
export function TranslationSettingsSection({
  value,
  onChange,
  disabled,
  placeholder = "translate-command $PROMPT",
  scopeWarning,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  placeholder?: string;
  scopeWarning?: SettingScopeWarning | null;
}) {
  return (
    <div>
      <SectionHeader
        title="Translation"
        scopeWarning={scopeWarning}
        badge={<StatusBadge tone="live">Applies now</StatusBadge>}
      />
      <div className="py-5">
        <Field
          label="Translation command"
          badge={<StatusBadge tone="live">Applies now</StatusBadge>}
        >
          <textarea
            value={value}
            onChange={(event) => onChange(event.target.value)}
            disabled={disabled}
            placeholder={placeholder}
            rows={5}
            spellCheck={false}
            className="w-full resize-y rounded border border-zinc-700 bg-zinc-950 px-3 py-2.5 font-mono text-xs leading-5 text-zinc-100 outline-none transition-colors placeholder:text-zinc-500 focus:border-cyan-500 disabled:cursor-not-allowed disabled:opacity-60"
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
    </div>
  );
}

/** The Proxy section, shared by Main and Current home settings. */
export function ProxySettingsSection({
  value,
  onChange,
  disabled,
  placeholders,
  scopeWarning,
}: {
  value: EditableProxyConfig;
  onChange: (value: EditableProxyConfig) => void;
  disabled: boolean;
  /** Per-field placeholders; the examples are used where none is given. */
  placeholders?: Partial<EditableProxyConfig>;
  scopeWarning?: SettingScopeWarning | null;
}) {
  return (
    <div>
      <SectionHeader
        title="Proxy"
        scopeWarning={scopeWarning}
        badge={<StatusBadge tone="restart">Restart</StatusBadge>}
      />
      <p className="py-4 text-xs leading-5 text-zinc-500">
        These values are passed to the Codex app-server as environment
        variables. Restart codex-deck to apply changes.
      </p>
      <div className="grid gap-4 pb-5">
        {PROXY_FIELDS.map(({ label, property, placeholder }) => (
          <Field key={label} label={label}>
            <input
              type="text"
              value={value[property]}
              onChange={(event) =>
                onChange({ ...value, [property]: event.target.value })
              }
              disabled={disabled}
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
