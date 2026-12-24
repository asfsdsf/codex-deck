import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CodexHomeDescriptor, CodexModelOption } from "@codex-deck/api";
import { requestJson } from "../transport";
import CodexValuePicker, { ModelPicker } from "./codex-value-picker";
import { REASONING_EFFORTS } from "../reasoning-efforts";
import { useDeckContext } from "../plugin-host/react";
import { DeckSlot } from "../plugin-host/slot";

export function providerApiBase(provider: CodexHomeDescriptor) {
  return (
    "/api/codex-homes/providers/" +
    encodeURIComponent(provider.id.slice("llm:".length))
  );
}

export function LlmReplyStatus() {
  return (
    <p
      role="status"
      className="mx-auto mb-1 max-w-(--app-conversation-max-width) text-sm text-zinc-400"
    >
      Waiting for reply...
    </p>
  );
}

/** Provider model discovery and per-message overrides, shared with embedded chats. */
export function LlmComposerToolbar({
  provider,
  model,
  effort,
  onModel,
  onEffort,
  disabled,
}: {
  provider: CodexHomeDescriptor;
  model: string;
  effort: string;
  onModel(value: string): void;
  onEffort(value: string): void;
  disabled: boolean;
}) {
  const base = providerApiBase(provider);
  const [models, setModels] = useState<CodexModelOption[]>([]);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [modelsError, setModelsError] = useState("");
  const discovery = useRef<{ loaded: boolean; pending: boolean }>({
    loaded: false,
    pending: false,
  });
  useEffect(() => {
    const current = { loaded: false, pending: false };
    discovery.current = current;
    setModels([]);
    setModelsError("");
    setFetchingModels(false);
    return () => {
      discovery.current = { loaded: false, pending: false };
    };
  }, [base, provider.providerRevision]);
  const fetchModels = useCallback(async () => {
    const current = discovery.current;
    if (current.pending) return;
    current.pending = true;
    setFetchingModels(true);
    setModelsError("");
    try {
      const result = await requestJson<{ models: CodexModelOption[] }>(
        base + "/models",
      );
      if (current === discovery.current) {
        current.loaded = true;
        setModels(result.models);
      }
    } catch (e) {
      if (current === discovery.current)
        setModelsError(e instanceof Error ? e.message : String(e));
    } finally {
      current.pending = false;
      if (current === discovery.current) setFetchingModels(false);
    }
  }, [base]);
  const deckContext = useDeckContext();
  const toolbarSlotProps = useMemo(
    () => ({
      sessionId: deckContext?.threadId ?? null,
      disabled,
      compact: false,
    }),
    [deckContext?.threadId, disabled],
  );
  return (
    <div className="composer-toolbar flex min-w-0 items-center gap-2 pl-3 pb-2 pt-1 pr-[calc(var(--composer-actions-width,6.5rem)+1rem)]">
      <ModelPicker
        value={model}
        defaultLabel={`Default (${provider.model})`}
        models={models}
        onChange={onModel}
        onOpen={() => {
          if (!discovery.current.loaded) void fetchModels();
        }}
        onRefresh={fetchModels}
        refreshing={fetchingModels}
        error={modelsError}
        disabled={disabled}
        tone="strong"
      />
      <CodexValuePicker
        value={effort}
        defaultLabel={
          provider.reasoningEffort
            ? "Effort: " + provider.reasoningEffort + " (default)"
            : "Reasoning effort"
        }
        options={REASONING_EFFORTS.map((value) => ({
          value,
          label: value,
        }))}
        inputAriaLabel="Reasoning effort"
        inputPlaceholder="Search or enter a reasoning mode"
        onChange={onEffort}
        disabled={disabled}
        tone="muted"
      />
      <DeckSlot
        name="composer.toolbar.left"
        props={toolbarSlotProps}
        className="contents"
      />
      <div className="ml-auto flex items-center gap-1 empty:hidden">
        <DeckSlot
          name="composer.toolbar.right"
          props={toolbarSlotProps}
          className="contents"
        />
      </div>
    </div>
  );
}
