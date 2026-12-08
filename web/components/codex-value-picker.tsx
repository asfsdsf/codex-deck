import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { Check, ChevronDown, RefreshCw } from "lucide-react";
import type { CodexModelOption } from "@codex-deck/api";

export interface CodexValuePickerOption {
  value: string;
  label: string;
  description?: string;
}

export interface CodexValuePickerHandle {
  focus: () => void;
  open: () => void;
}

interface CodexValuePickerProps {
  value: string;
  defaultLabel: string;
  options: CodexValuePickerOption[];
  onChange: (value: string) => void;
  inputAriaLabel: string;
  inputPlaceholder: string;
  className?: string;
  disabled?: boolean;
  onRefresh?: () => void | Promise<void>;
  onOpen?: () => void;
  error?: string;
  refreshing?: boolean;
  refreshAriaLabel?: string;
  /**
   * Only the listed options (an agent's): no "default" row and no custom
   * value; Enter picks the first match.
   */
  choicesOnly?: boolean;
}

const CodexValuePicker = forwardRef<
  CodexValuePickerHandle,
  CodexValuePickerProps
>(function CodexValuePicker(props, ref) {
  const {
    value,
    defaultLabel,
    options,
    onChange,
    inputAriaLabel,
    inputPlaceholder,
    className = "",
    disabled = false,
    onRefresh,
    onOpen,
    error,
    refreshing = false,
    refreshAriaLabel = "Refresh options",
    choicesOnly = false,
  } = props;
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listboxId = useId();

  const openPicker = useCallback(() => {
    if (disabled) {
      return;
    }
    setQuery(options.some((option) => option.value === value) ? "" : value);
    setIsOpen(true);
    onOpen?.();
    window.requestAnimationFrame(() => inputRef.current?.focus());
  }, [disabled, options, value, onOpen]);

  useImperativeHandle(
    ref,
    () => ({
      focus: () => triggerRef.current?.focus(),
      open: openPicker,
    }),
    [openPicker],
  );

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const handlePointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsOpen(false);
        triggerRef.current?.focus();
      }
    };

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen]);

  const filteredOptions = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    if (!normalizedQuery) {
      return options;
    }
    return options.filter(
      (option) =>
        option.label.toLowerCase().includes(normalizedQuery) ||
        option.value.toLowerCase().includes(normalizedQuery) ||
        option.description?.toLowerCase().includes(normalizedQuery),
    );
  }, [options, query]);

  const selectValue = useCallback(
    (nextValue: string) => {
      onChange(nextValue);
      setIsOpen(false);
      setQuery("");
      triggerRef.current?.focus();
    },
    [onChange],
  );

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter") {
      return;
    }
    const customValue = query.trim();
    if (!customValue) {
      return;
    }
    event.preventDefault();
    if (choicesOnly) {
      const first = filteredOptions[0];
      if (first) selectValue(first.value);
      return;
    }
    selectValue(customValue);
  };

  const selectedOption = options.find((option) => option.value === value);
  const triggerLabel = value ? (selectedOption?.label ?? value) : defaultLabel;

  return (
    <div ref={rootRef} className="relative min-w-0">
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-label={triggerLabel}
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        aria-controls={listboxId}
        onClick={openPicker}
        className={`inline-flex h-7 max-w-[min(16rem,100%)] items-center justify-between gap-1 rounded-full px-2.5 text-left text-xs text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500/50 disabled:cursor-not-allowed disabled:opacity-50 ${className}`}
        title={value || defaultLabel}
      >
        <span className="min-w-0 flex-1 truncate">{triggerLabel}</span>
        <ChevronDown
          aria-hidden="true"
          className={`h-3.5 w-3.5 shrink-0 text-zinc-500 transition-transform ${
            isOpen ? "rotate-180" : ""
          }`}
        />
      </button>

      {isOpen && (
        <div
          id={listboxId}
          role="listbox"
          aria-label={inputAriaLabel}
          className="absolute bottom-full left-0 z-50 mb-2 w-[min(20rem,calc(100vw-2rem))] overflow-hidden rounded-xl border border-zinc-700/70 bg-zinc-900 shadow-2xl"
        >
          <div className="flex items-center gap-2 border-b border-zinc-800 p-2">
            <input
              ref={inputRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={handleInputKeyDown}
              aria-label={inputAriaLabel}
              placeholder={inputPlaceholder}
              className="h-8 min-w-0 flex-1 rounded-lg border border-zinc-700/70 bg-zinc-950 px-2.5 text-xs text-zinc-100 outline-none placeholder:text-zinc-500 focus:border-zinc-500"
            />
            {onRefresh && (
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => void onRefresh()}
                disabled={refreshing}
                aria-label={refreshAriaLabel}
                title={refreshAriaLabel}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-zinc-700/70 bg-zinc-950 text-zinc-300 transition-colors hover:bg-zinc-800 disabled:cursor-wait disabled:opacity-60"
              >
                <RefreshCw
                  aria-hidden="true"
                  className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`}
                />
              </button>
            )}
          </div>
          {error && (
            <p role="alert" className="px-3 pt-2 text-xs text-red-400">
              {error}
            </p>
          )}
          <div className="max-h-64 overflow-y-auto py-1">
            {!choicesOnly && (
              <button
                type="button"
                role="option"
                aria-selected={!value}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => selectValue("")}
                className={`flex w-full items-center gap-2 px-3 py-2 text-left text-xs transition-colors ${
                  !value ? "bg-zinc-800" : "hover:bg-zinc-800/60"
                }`}
              >
                <span className="min-w-0 flex-1 truncate text-zinc-200">
                  {defaultLabel}
                </span>
                {!value && <Check aria-hidden="true" className="h-3.5 w-3.5" />}
              </button>
            )}

            {filteredOptions.map((option) => {
              const isSelected = option.value === value;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => selectValue(option.value)}
                  className={`flex w-full items-start gap-2 px-3 py-2 text-left transition-colors ${
                    isSelected ? "bg-zinc-800" : "hover:bg-zinc-800/60"
                  }`}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs text-zinc-100">
                      {option.label}
                    </span>
                    {option.description && (
                      <span className="mt-0.5 block text-[11px] text-zinc-400">
                        {option.description}
                      </span>
                    )}
                  </span>
                  {isSelected && (
                    <Check
                      aria-hidden="true"
                      className="mt-0.5 h-3.5 w-3.5 shrink-0"
                    />
                  )}
                </button>
              );
            })}

            {query.trim() && !choicesOnly && (
              <button
                type="button"
                role="option"
                aria-selected={query.trim() === value}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => selectValue(query.trim())}
                className="flex w-full items-center gap-2 border-t border-zinc-800 px-3 py-2 text-left text-xs text-cyan-300 transition-colors hover:bg-zinc-800/80"
              >
                <span className="min-w-0 flex-1 truncate">
                  Use custom value: {query.trim()}
                </span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
});

export default CodexValuePicker;

export const ModelPicker = forwardRef<
  CodexValuePickerHandle,
  Omit<
    CodexValuePickerProps,
    "options" | "inputAriaLabel" | "inputPlaceholder" | "refreshAriaLabel"
  > & { models: CodexModelOption[] }
>(function ModelPicker({ models, ...props }, ref) {
  const options = useMemo(
    () =>
      models.map(({ id, displayName, description }) => ({
        value: id,
        label: displayName,
        description: description || undefined,
      })),
    [models],
  );
  return (
    <CodexValuePicker
      {...props}
      ref={ref}
      options={options}
      inputAriaLabel="Model"
      inputPlaceholder="Search or enter a model ID"
      refreshAriaLabel="Fetch models from provider"
    />
  );
});
