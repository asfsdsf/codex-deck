import { useCallback, useMemo, useRef, useState } from "react";
import type { AgentDraftControls, AgentDraftSelection } from "../../plugin-sdk";
import { DeckSlot } from "../../web/plugin-host/slot";
import type { CodexModelOption } from "@codex-deck/api";
import type { ToolbarControl } from "../../web/components/composer-card";
import type {
  AgentChoice,
  AgentConfigOption,
  AgentComposerState,
} from "./types";
import type { AgentsStore } from "./store";
import CodexValuePicker, {
  ModelPicker,
  type CodexValuePickerOption,
  type CodexValuePickerTone,
} from "../../web/components/codex-value-picker";
import {
  ASK_CHOICE,
  AUTO_APPROVE_CHOICE,
  choiceLabel,
  closedChoiceLabel,
  modeLabel,
  sessionControls,
} from "./controls";
import { catalogEntry } from "./catalog";

function asModels(choices: readonly AgentChoice[]): CodexModelOption[] {
  return choices.map((choice) => ({
    id: choice.id,
    displayName: choice.name,
    description: choice.description ?? "",
    isDefault: false,
    hidden: false,
    defaultReasoningEffort: null,
    supportedReasoningEfforts: [],
  }));
}

function modelChoicesOf(
  controls: ReturnType<typeof sessionControls>,
  view: AgentComposerState | null,
): AgentChoice[] {
  return controls.modelOption
    ? controls.modelOption.options
    : (view?.models.available ?? []);
}

/** The same plugin slot owns pre-session choices in both agent surfaces. */
export function useAgentDraft(
  agentId: string,
  draft: { cwd: string } | null,
  busy: boolean,
  assistantDraft?: object,
) {
  const selection = useRef<AgentDraftSelection | null>(null);
  const [controls, setControls] = useState<AgentDraftControls | null>(null);
  const number = useRef(0);
  const setSelection = useCallback((choice: AgentDraftSelection | null) => {
    selection.current = choice
      ? { model: choice.model, effort: choice.effort }
      : null;
  }, []);
  return {
    selection,
    reset() {
      selection.current = null;
      setControls(null);
      number.current++;
    },
    controls: draft ? agentDraftToolbarControls(controls, busy) : null,
    slot: draft && (
      <DeckSlot
        key={agentId + "/" + number.current}
        name="agent.draft"
        props={{
          agentId,
          cwd: draft.cwd,
          busy,
          assistantDraft,
          setSelection,
          setControls,
        }}
      />
    ),
  };
}

export function agentDraftToolbarControls(
  draft: AgentDraftControls | null,
  busy: boolean,
): ToolbarControl[] {
  if (!draft) return [];
  const modelLabel =
    draft.models.find((model) => model.id === draft.model)?.name ??
    draft.model ??
    "Select model";
  const controls: ToolbarControl[] = [
    {
      key: "model",
      label: modelLabel,
      render: (ref) => (
        <ModelPicker
          ref={ref}
          noDefaultOption
          tone="strong"
          disabled={busy}
          value={draft.model ?? ""}
          defaultLabel={modelLabel}
          models={asModels(
            draft.models.map((model) => ({ ...model, description: null })),
          )}
          onChange={(model) => draft.onChange(model ? { model } : {})}
        />
      ),
    },
  ];
  if (
    draft.effort !== null ||
    draft.efforts.length ||
    draft.allowCustomEffort
  ) {
    const label =
      draft.effort === ""
        ? "Provider default"
        : (draft.effort ?? "Select effort");
    controls.push({
      key: "effort",
      label,
      render: (ref) => (
        <CodexValuePicker
          ref={ref}
          noDefaultOption
          tone="muted"
          disabled={busy}
          value={draft.effort ?? ""}
          defaultLabel={label}
          options={draft.efforts.map((effort) => ({
            value: effort,
            label: effort || "Provider default",
          }))}
          inputAriaLabel="Reasoning effort"
          inputPlaceholder="Search or enter a reasoning mode"
          onChange={(effort) => draft.onChange({ ...draft.selection, effort })}
        />
      ),
    });
  }
  return controls;
}

/** Use only the agent's advertised capabilities, in either conversation surface. */
export function useAgentComposer(
  view: AgentComposerState | null,
  store: Pick<
    AgentsStore,
    "setMode" | "setModel" | "setConfigOption" | "setAutoApprove"
  >,
) {
  const controls = useMemo(() => sessionControls(view), [view]);
  // The mode each session was in before Plan mode, to go back to.
  const prePlanModes = useRef(new Map<string, string | null>());
  // What the permission choice Codex Deck adds is called for this agent
  // (Antigravity's own name for approving everything is Turbo).
  const autoApproveLabel =
    (view && catalogEntry(view.agentId)?.autoApproveLabel) || "Full Access";
  function setMode(modeId: string) {
    if (controls.modeOption)
      void store.setConfigOption(controls.modeOption.id, modeId);
    else void store.setMode(modeId);
  }

  // Plan mode (the pill, `/plan`, the permission picker) remembers the mode
  // it was entered from, and leaving it goes back there rather than to the
  // agent's default mode.
  function enterPlan() {
    const { planMode } = controls;
    if (!planMode || !view) return;
    if (controls.currentMode !== planMode.id)
      prePlanModes.current.set(view.key, controls.currentMode);
    setMode(planMode.id);
  }

  function leavePlan() {
    if (!view) return;
    const saved = prePlanModes.current.get(view.key);
    prePlanModes.current.delete(view.key);
    const back =
      saved &&
      saved !== controls.planMode?.id &&
      controls.modes.some((mode) => mode.id === saved)
        ? saved
        : controls.defaultMode?.id;
    if (back) setMode(back);
  }

  /** A choice of the permission picker (see the toolbar below). */
  function choosePermission(next: string, current: string) {
    if (!next || next === current || !view) return;
    if (next === AUTO_APPROVE_CHOICE) {
      if (
        !window.confirm(
          `${autoApproveLabel}: Codex Deck will approve every action the agent asks about in this session, so it can edit files and run commands without asking you. Continue?`,
        )
      )
        return;
      // Nothing is approved for the agent while it plans.
      if (inPlan) leavePlan();
      void store.setAutoApprove(true);
      return;
    }
    if (next === ASK_CHOICE) {
      void store.setAutoApprove(false);
      return;
    }
    if (!controls.modes.some((mode) => mode.id === next)) return;
    if (controls.planMode && next === controls.planMode.id) {
      enterPlan();
      return;
    }
    prePlanModes.current.delete(view.key);
    if (controls.autoApprove) void store.setAutoApprove(false);
    setMode(next);
  }

  const inPlan =
    !!controls.planMode && controls.currentMode === controls.planMode.id;
  const plan = {
    available: !!controls.planMode && !!controls.defaultMode,
    plan: inPlan,
    // The permission picker shows the agent's other modes.
    custom: false,
  };
  const currentModeName =
    controls.modes.find((mode) => mode.id === controls.currentMode)?.name ??
    controls.currentMode;
  const toolbarControls: ToolbarControl[] = [];
  const modelChoices = modelChoicesOf(controls, view);
  const currentModel = controls.modelOption
    ? String(controls.modelOption.value)
    : (view?.models.current ?? "");
  if (modelChoices.length > 0) {
    const label =
      modelChoices.find((model) => model.id === currentModel)?.name ??
      (currentModel || "Model");
    toolbarControls.push({
      key: "model",
      label,
      render: (ref) => (
        <ModelPicker
          ref={ref}
          choicesOnly
          tone="strong"
          value={currentModel}
          defaultLabel={label}
          models={asModels(modelChoices)}
          onChange={(value) => {
            if (!value || value === currentModel) return;
            if (!modelChoices.some((model) => model.id === value)) return;
            if (controls.modelOption)
              void store.setConfigOption(controls.modelOption.id, value);
            else void store.setModel(value);
          }}
        />
      ),
    });
  }
  const choiceControl = (
    key: string,
    option: AgentConfigOption,
    labels: { aria: string; placeholder: string; prefix: boolean },
    tone: CodexValuePickerTone,
  ): ToolbarControl => {
    const choices =
      option.type === "boolean"
        ? [
            { id: "true", name: "On", description: null },
            { id: "false", name: "Off", description: null },
          ]
        : option.options;
    const value = String(option.value);
    const current = choices.find((choice) => choice.id === value);
    const named = (choiceName: string) =>
      labels.prefix ? `${option.name}: ${choiceName}` : choiceName;
    const label = named(
      current ? closedChoiceLabel(option.name, current) : value || option.name,
    );
    return {
      key,
      label,
      render: (ref) => (
        <CodexValuePicker
          ref={ref}
          choicesOnly
          tone={tone}
          value={value}
          defaultLabel={label}
          options={choices.map((choice) => ({
            value: choice.id,
            label: named(choiceLabel(option.name, choice.name)),
            ...(choice.description ? { description: choice.description } : {}),
          }))}
          inputAriaLabel={labels.aria}
          inputPlaceholder={labels.placeholder}
          onChange={(next) => {
            if (next === value) return;
            if (!choices.some((choice) => choice.id === next)) return;
            void store.setConfigOption(
              option.id,
              option.type === "boolean" ? next === "true" : next,
            );
          }}
        />
      ),
    };
  };
  if (controls.effortOption)
    toolbarControls.push(
      choiceControl(
        "effort",
        controls.effortOption,
        {
          aria: "Reasoning effort",
          placeholder: "Search or enter a reasoning mode",
          prefix: false,
        },
        "muted",
      ),
    );
  // Codex's permissions picker after reasoning effort: the agent's own
  // permission option, else its modes, else Codex Deck asking or approving.
  if (controls.permissionOption)
    toolbarControls.push(
      choiceControl(
        "permissions",
        controls.permissionOption,
        {
          aria: "Permissions",
          placeholder: "Search permissions",
          prefix: false,
        },
        "strong",
      ),
    );
  {
    const modeChoices: CodexValuePickerOption[] = controls.modes.map((mode) => {
      const label = modeLabel(mode);
      return {
        value: mode.id,
        label,
        ...(mode.description
          ? { description: mode.description }
          : label !== mode.name
            ? { description: `The agent's ${mode.name} mode` }
            : {}),
      };
    });
    const choices: CodexValuePickerOption[] = [...modeChoices];
    if (controls.modes.length === 0 && !controls.permissionOption)
      choices.push({
        value: ASK_CHOICE,
        label: "Ask for approval",
        description: "Ask you about each action the agent wants approved",
      });
    if (controls.canAutoApprove && choices.length > 0)
      choices.push({
        value: AUTO_APPROVE_CHOICE,
        label: autoApproveLabel,
        description:
          "Codex Deck approves every action the agent asks about. Use with caution.",
      });
    const value =
      controls.autoApprove && !inPlan
        ? AUTO_APPROVE_CHOICE
        : controls.modes.length > 0
          ? (controls.currentMode ?? "")
          : ASK_CHOICE;
    const label =
      choices.find((choice) => choice.value === value)?.label ??
      (currentModeName || "Mode");
    // Next to the agent's own permission option, its modes stay a plain
    // picker of their own.
    const permissionSlot = !controls.permissionOption;
    if (choices.length > 0)
      toolbarControls.push({
        key: "mode",
        label,
        render: (ref) => (
          <CodexValuePicker
            ref={ref}
            choicesOnly
            tone={permissionSlot ? "strong" : "default"}
            value={value}
            defaultLabel={label}
            options={choices}
            inputAriaLabel={permissionSlot ? "Permissions" : "Mode"}
            inputPlaceholder={
              permissionSlot ? "Search permissions" : "Search modes"
            }
            onChange={(next) => choosePermission(next, value)}
          />
        ),
      });
  }
  for (const option of controls.others)
    toolbarControls.push(
      choiceControl(
        "option:" + option.id,
        option,
        {
          aria: option.name,
          placeholder: `Search ${option.name.toLowerCase()}`,
          prefix: true,
        },
        "default",
      ),
    );

  const usage = view?.usage ?? null;
  const meter =
    usage && usage.size > 0
      ? {
          contextLeftPercent: Math.max(
            0,
            Math.min(100, 100 - (usage.used / usage.size) * 100),
          ),
          usedTokens: usage.used,
          modelContextWindow: usage.size,
          tokenUsage: null,
        }
      : usage
        ? {
            contextLeftPercent: null,
            usedTokens: usage.used,
            modelContextWindow: null,
            tokenUsage: null,
          }
        : null;

  return {
    controls,
    modelChoices,
    currentModeName,
    usage,
    meter,
    enterPlan,
    toolbarControls: view ? toolbarControls : [],
    plan: {
      ...plan,
      title: !plan.available
        ? "Plan mode is unavailable for this session"
        : "Toggle Plan mode",
      onToggle: () => {
        if (!plan.available) return;
        if (plan.plan) leavePlan();
        else enterPlan();
      },
    },
  };
}
