import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { Check, RefreshCw } from "lucide-react";
import type { CodexModelOption } from "@codex-deck/api";

export interface CodexValuePickerOption {
  value: string;
  label: string;
  description?: string;
  /** Listed but not choosable (a permission the requirements forbid). */
  disabled?: boolean;
}

/**
 * How prominent the closed picker is: the toolbar's model and permissions are
 * `strong`, its reasoning effort `muted`.
 */
export type CodexValuePickerTone = "default" | "strong" | "muted";

const TONE_CLASSES: Record<CodexValuePickerTone, string> = {
  default: "text-zinc-400",
  strong: "text-zinc-100",
  muted: "text-zinc-500",
};

/** A closed picker's box, for toolbars that measure whether they fit. */
export const CODEX_VALUE_PICKER_MEASURE_CLASS =
  "block h-7 max-w-[16rem] truncate px-1.5 text-xs leading-7";

export interface CodexValuePickerHandle {
  focus: () => void;
  open: () => void;
}

interface CodexValuePickerProps {
  value: string;
  /** The list's row for no value, such as "gpt-5.5(Default)". */
  defaultLabel: string;
  /**
   * What the closed picker shows while no value is chosen, such as
   * "gpt-5.5"; `defaultLabel` when unset.
   */
  defaultValueLabel?: string;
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
  /** No "default" row, while a custom value stays possible. */
  noDefaultOption?: boolean;
  tone?: CodexValuePickerTone;
}

const CodexValuePicker = forwardRef<
  CodexValuePickerHandle,
  CodexValuePickerProps
>(function CodexValuePicker(props, ref) {
  const {
    value,
    defaultLabel,
    defaultValueLabel = defaultLabel,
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
    noDefaultOption = false,
    tone = "default",
  } = props;
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listboxRef = useRef<HTMLDivElement | null>(null);
  // How far left the open list moves to stay on screen (a picker near the
  // right edge of a narrow composer).
  const [listShift, setListShift] = useState(0);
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

  useLayoutEffect(() => {
    const trigger = triggerRef.current;
    const list = listboxRef.current;
    if (!isOpen || !trigger || !list) {
      setListShift(0);
      return;
    }
    const margin = 8;
    const boundary = trigger.closest<HTMLElement>("[data-picker-boundary]");
    const fit = () => {
      const bounds = boundary?.getBoundingClientRect();
      const { left, top } = trigger.getBoundingClientRect();
      const start = (bounds?.left ?? 0) + margin;
      const end = (bounds?.right ?? window.innerWidth) - margin;
      if (bounds) {
        list.style.maxWidth = end - start + "px";
        list.style.maxHeight =
          Math.max(80, top - bounds.top - 2 * margin) + "px";
      }
      setListShift(
        Math.min(0, Math.max(start - left, end - left - list.offsetWidth)),
      );
    };
    fit();
    if (!boundary || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(fit);
    observer.observe(boundary);
    observer.observe(trigger);
    return () => observer.disconnect();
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
      const first = filteredOptions.find((option) => !option.disabled);
      if (first) selectValue(first.value);
      return;
    }
    selectValue(customValue);
  };

  const selectedOption = options.find((option) => option.value === value);
  const triggerLabel = value
    ? (selectedOption?.label ?? value)
    : defaultValueLabel;

  return (
    <div
      ref={rootRef}
      className="relative min-w-0"
      onKeyDown={(event) => {
        // Dismiss the menu before its parent dialog, including from a
        // keyboard-focused option or refresh button.
        if (!isOpen || event.key !== "Escape" || event.nativeEvent.isComposing)
          return;
        event.preventDefault();
        event.stopPropagation();
        setIsOpen(false);
        triggerRef.current?.focus();
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-label={triggerLabel}
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        aria-controls={listboxId}
        onClick={openPicker}
        className={`inline-flex h-7 max-w-[min(16rem,100%)] items-center rounded-full px-1.5 text-left text-xs ${TONE_CLASSES[tone]} transition-colors hover:bg-zinc-800 hover:text-zinc-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500/50 disabled:cursor-not-allowed disabled:opacity-50 ${
          isOpen ? "bg-zinc-800" : ""
        } ${className}`}
        title={value || defaultValueLabel}
      >
        <span className="min-w-0 truncate">{triggerLabel}</span>
      </button>

      {isOpen && (
        <div
          ref={listboxRef}
          id={listboxId}
          role="listbox"
          aria-label={inputAriaLabel}
          style={listShift ? { left: listShift } : undefined}
          className="absolute bottom-full left-0 z-50 mb-2 flex w-[min(20rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border border-zinc-700/70 bg-zinc-900 shadow-2xl"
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
            {!choicesOnly && !noDefaultOption && (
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
                  aria-disabled={option.disabled || undefined}
                  disabled={option.disabled}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => selectValue(option.value)}
                  className={`flex w-full items-start gap-2 px-3 py-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                    isSelected
                      ? "bg-zinc-800"
                      : "hover:bg-zinc-800/60 disabled:hover:bg-transparent"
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
