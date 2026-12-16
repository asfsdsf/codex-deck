import type { ProxyMode } from "../../api/proxy-url";
import { INPUT_CLASS } from "./settings-fields";

const PROXY_LABELS: { value: ProxyMode; label: string }[] = [
  { value: "main", label: "Main settings" },
  { value: "custom", label: "Custom" },
  { value: "off", label: "No proxy" },
];

/**
 * Main settings' proxy, an own proxy URL, or none: the choice chat providers
 * and agent homes make. `descriptions` says what each choice does there.
 */
export function ProxyChoice({
  mode,
  url,
  descriptions,
  onModeChange,
  onUrlChange,
}: {
  mode: ProxyMode;
  url: string;
  descriptions: Record<ProxyMode, string>;
  onModeChange: (mode: ProxyMode) => void;
  onUrlChange: (url: string) => void;
}) {
  return (
    <div className="sm:col-span-2">
      <div className="mb-1.5 text-xs font-medium text-zinc-300">Proxy</div>
      <div
        role="radiogroup"
        aria-label="Proxy"
        className="grid grid-cols-3 gap-0.5 rounded border border-zinc-700 bg-zinc-950 p-0.5"
      >
        {PROXY_LABELS.map((choice) => {
          const checked = choice.value === mode;
          return (
            <button
              key={choice.value}
              type="button"
              role="radio"
              aria-checked={checked}
              onClick={() => onModeChange(choice.value)}
              className={`flex min-h-8 items-center justify-center rounded-sm px-2 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                checked
                  ? "bg-zinc-700 text-zinc-100 shadow-sm"
                  : "text-zinc-500 hover:bg-zinc-800/70 hover:text-zinc-300"
              }`}
            >
              <span className="truncate">{choice.label}</span>
            </button>
          );
        })}
      </div>
      {mode === "custom" && (
        <input
          required
          name="proxyUrl"
          aria-label="Proxy URL"
          value={url}
          onChange={(event) => onUrlChange(event.target.value)}
          placeholder="http://127.0.0.1:7890"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          className={`${INPUT_CLASS} mt-2 font-mono text-xs`}
        />
      )}
      <p className="mt-2 text-xs leading-5 text-zinc-500">
        {descriptions[mode] ?? descriptions.main}
      </p>
    </div>
  );
}
