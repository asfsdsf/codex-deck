import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import type {
  AiAssistantOptions,
  AiInputTarget,
  AiPreset,
  DeckContext,
  PluginSource,
} from "../../plugin-sdk";
import { aiInputs, aiInputDocPath, type AiInputId } from "../../api/ai-inputs";
import { editableInput } from "./input-assistant";
import { followInputCaret } from "./input-caret";
import type { PluginPaneEntry } from "../plugin-host/contributions";
import { usePluginRegistry } from "../plugin-host/react";
import { assistantContext, type AiLaunch } from "./assistant";
import type { AiNavigationGuard } from "./assistant-store";

/** Covers shell buttons and a client module calling ctx.ai.open itself. */
export function useAssistantNavigationGuard(
  open: boolean,
  guard: AiNavigationGuard,
) {
  const registry = usePluginRegistry();
  const current = useRef(guard);
  current.current = guard;
  useLayoutEffect(() => {
    if (open && registry)
      return registry.assistant.guardNavigation((next) =>
        current.current(next),
      );
  }, [open, registry]);
}

/** An open conversation bubble with a four-point star at its opening. */
export function AiIcon({ size = 18 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M11.5 3.6H9a6.5 6.5 0 0 0-6.5 6.5v2.4c0 2 .9 3.8 2.3 5L4 21.2l4.6-2.3H13a6.5 6.5 0 0 0 6.5-6.5" />
      <path
        d="M17.7 1.8c.6 3.5 1.6 4.5 5 5-3.4.6-4.4 1.6-5 5-.6-3.4-1.6-4.4-5-5 3.4-.5 4.4-1.5 5-5Z"
        fill="currentColor"
        strokeWidth="1.2"
      />
      <path d="M7 11h.2m3.3 0h.2M7 14.4h6.4" strokeWidth="2" />
    </svg>
  );
}

type InputBinding = Omit<AiInputTarget, "element">;

export type AiButtonProps = Omit<AiAssistantOptions, "input"> & {
  bind?: InputBinding;
  pluginId?: string;
  source?: PluginSource;
  pluginUuid?: string;
  pluginScope?: AiLaunch["pluginScope"];
  context?: Partial<DeckContext> | null;
  className?: string;
};

const noSubscription = () => () => {};

/** Render immediately after the control. A new targetKey retires a pending
 * edit even when React reuses the same textarea for another draft. */
export function AiInputButton({
  field,
  targetKey,
  context,
  replace,
  validate,
  className,
}: InputBinding & {
  field: AiInputId;
  targetKey?: string;
  context?: AiButtonProps["context"];
  className?: string;
}) {
  const { title, guidance, suggestions } = aiInputs[field];
  return (
    <AiButton
      key={JSON.stringify([field, targetKey])}
      id={"input/" + field}
      title={title}
      preset={guidance}
      suggestions={suggestions}
      docPath={aiInputDocPath(field)}
      context={context}
      className={className}
      bind={{ replace, validate }}
    />
  );
}

export function AiButton({
  context,
  className,
  bind,
  ...options
}: AiButtonProps) {
  const registry = usePluginRegistry();
  const button = useRef<HTMLButtonElement>(null);
  const binding = useRef(bind);
  useLayoutEffect(() => {
    binding.current = bind;
  }, [bind]);
  const isInput = !!bind;
  useLayoutEffect(() => {
    const trigger = button.current;
    if (!isInput || !registry || !trigger) return;
    const field = trigger.previousElementSibling;
    if (
      !(
        field instanceof HTMLInputElement ||
        field instanceof HTMLTextAreaElement
      )
    )
      return;
    const stop = followInputCaret(field, trigger);
    return () => {
      stop();
      if (registry.assistant.getSnapshot()?.trigger === trigger)
        registry.assistant.set(null);
    };
  }, [registry, isInput]);
  const expanded = useSyncExternalStore(
    registry?.assistant.subscribe ?? noSubscription,
    () => {
      const active = registry?.assistant.getSnapshot();
      return (
        !!active &&
        active.trigger === button.current &&
        active.id === options.id &&
        active.pluginId === options.pluginId
      );
    },
    () => false,
  );
  if (!registry) return null;
  const label = isInput
    ? "Edit " + options.title.toLowerCase() + " with AI"
    : "Ask AI about " + options.title;
  return (
    <button
      type="button"
      ref={button}
      className={`${isInput ? "deck-ai-input-button" : "deck-ai-button"} ${className ?? ""}`}
      aria-label={label}
      aria-haspopup="dialog"
      aria-expanded={expanded}
      title={label}
      onMouseDown={isInput ? (event) => event.preventDefault() : undefined}
      onClick={(event) => {
        event.stopPropagation();
        let input: AiInputTarget | undefined;
        if (isInput) {
          const element = event.currentTarget.previousElementSibling;
          if (!editableInput(element)) return;
          input = {
            element,
            replace: (text) => binding.current?.replace(text),
            validate: (text) => binding.current?.validate?.(text) ?? null,
          };
        }
        const plugin = options.pluginId
          ? registry.contextOf(options.pluginId)?.plugin
          : undefined;
        const baseContext = registry.context.getSnapshot();
        registry.assistant.toggle({
          ...options,
          input,
          pluginUuid: options.pluginUuid ?? plugin?.uuid,
          pluginScope: options.pluginScope ?? plugin?.scope,
          trigger: event.currentTarget,
          openedDeckContext: baseContext,
          context: assistantContext({ ...baseContext, ...context }),
        });
      }}
    >
      <AiIcon />
    </button>
  );
}

export function pluginPreset(
  title: string,
  description?: string | null,
): AiPreset {
  return {
    preset: `Help the user understand, use and configure the ${title} plugin in Codex Deck. ${description ?? ""} Curl the plugin and configuration documentation URLs below to inspect its current capabilities, supported settings, HTTP APIs and README before suggesting changes. Explain specific steps and do not edit registry files directly.`,
    suggestions: ["What can I do here?", "Help me set this up"],
  };
}

/** Shared by built-in and installed panes, including split and replacement layouts. */
export function PaneAiButton({
  entry,
  context,
  detail,
  variant,
}: {
  entry: Pick<
    PluginPaneEntry,
    "id" | "pluginId" | "title" | "side" | "description" | "source" | "ai"
  >;
  context?: Partial<DeckContext> | null;
  detail?: string;
  variant?: string;
}) {
  const spec = entry.ai ?? pluginPreset(entry.title, entry.description);
  const docPath =
    spec.docPath ??
    (entry.pluginId
      ? `/doc/plugins/${encodeURIComponent(entry.pluginId)}`
      : `/doc/panes/${entry.side}`);
  return (
    <AiButton
      {...spec}
      id={JSON.stringify(["pane", entry.side, entry.id, variant])}
      title={entry.title}
      pluginId={entry.pluginId}
      source={entry.source}
      docPath={docPath}
      preset={[spec.preset, detail].filter(Boolean).join("\n")}
      context={context}
    />
  );
}
