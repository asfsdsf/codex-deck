import { useMemo, type ComponentProps, type Ref } from "react";
import type {
  CodexModelOption,
  CodexReasoningEffort,
  CodexPermissionSelection,
  CodexPermissionSnapshot,
} from "@codex-deck/api";
import {
  FULL_ACCESS_CONFIRMATION,
  parsePermissionArgs,
} from "../permission-args";
import { REASONING_EFFORTS } from "../reasoning-efforts";
import {
  getEffortControlLabel,
  getEffortValueLabel,
  getModelControlLabel,
  getModelValueLabel,
} from "../session-config-utils";
import CodexValuePicker, {
  ModelPicker,
  type CodexValuePickerOption,
} from "./codex-value-picker";
import {
  ComposerCard,
  type ComposerCardHandle,
  type ToolbarControl,
} from "./composer-card";
import ServiceTierSelect from "./service-tier-select";

type Props = Omit<ComponentProps<typeof ComposerCard>, "controls"> & {
  ref?: Ref<ComposerCardHandle>;
  models: CodexModelOption[];
  selectedModelId: string;
  effectiveModelId: string | null;
  onModel(value: string): void;
  fetchingModels: boolean;
  onRefresh(): Promise<void>;
  selectedEffort: string;
  effectiveReasoningEffort: CodexReasoningEffort | null;
  onEffort(value: string): void;
  serviceTier: string;
  onServiceTier(value: string): void;
  permissions: CodexPermissionSnapshot | null;
  applyingPermissions: boolean;
  onPermission(selection: CodexPermissionSelection, key: string): void;
  onError(message: string): void;
};

/** One responsive Codex toolbar for full sessions and embedded conversations. */
export function CodexComposerCard({
  ref,
  models,
  selectedModelId,
  effectiveModelId,
  onModel,
  fetchingModels,
  onRefresh,
  selectedEffort,
  effectiveReasoningEffort,
  onEffort,
  serviceTier,
  onServiceTier,
  permissions: composerPermissions,
  applyingPermissions,
  onPermission,
  onError,
  ...card
}: Props) {
  const filteredModels = useMemo(
    () => models.filter((model) => !model.hidden),
    [models],
  );
  const effortOptions = useMemo(() => {
    const selectedModel =
      filteredModels.find((model) => model.id === selectedModelId) ?? null;

    const effortSet = new Set<CodexReasoningEffort>();

    // Max and ultra are app-server capabilities. Older model catalogs may not
    // advertise them even though the current Codex runtime accepts both.
    effortSet.add("max");
    effortSet.add("ultra");

    if (selectedModel && selectedModel.supportedReasoningEfforts.length > 0) {
      for (const effort of selectedModel.supportedReasoningEfforts) {
        effortSet.add(effort);
      }
    } else {
      for (const model of filteredModels) {
        for (const effort of model.supportedReasoningEfforts) {
          effortSet.add(effort);
        }
      }
    }

    if (selectedEffort) {
      effortSet.add(selectedEffort);
    }

    const knownEfforts = REASONING_EFFORTS.filter((effort) =>
      effortSet.has(effort),
    );
    const customEfforts = [...effortSet].filter(
      (effort) => !REASONING_EFFORTS.includes(effort),
    );
    return [...knownEfforts, ...customEfforts];
  }, [filteredModels, selectedModelId, selectedEffort]);
  const effortPickerOptions = useMemo<CodexValuePickerOption[]>(
    () =>
      effortOptions.map((effort) => ({
        value: effort,
        label: effort,
        description:
          effort === "max"
            ? "Maximum reasoning depth for the hardest problems"
            : effort === "ultra"
              ? "Maximum reasoning with automatic task delegation"
              : undefined,
      })),
    [effortOptions],
  );
  const modelControlLabel = useMemo(
    () => getModelControlLabel(models, effectiveModelId),
    [effectiveModelId, models],
  );
  const effortControlLabel = useMemo(
    () => getEffortControlLabel(effectiveReasoningEffort),
    [effectiveReasoningEffort],
  );
  const modelValueLabel = useMemo(
    () => getModelValueLabel(models, effectiveModelId),
    [effectiveModelId, models],
  );
  const effortValueLabel = getEffortValueLabel(effectiveReasoningEffort);
  const selectedTierModel = models.find(
    (model) => model.id === effectiveModelId,
  );
  const availableServiceTiers = selectedTierModel?.serviceTiers ?? [];
  const currentPermissionOption =
    composerPermissions?.options.find((option) => option.isCurrent) ?? null;
  const permissionValueLabel =
    currentPermissionOption?.label ??
    composerPermissions?.settings.activePermissionProfile?.id ??
    (composerPermissions?.settings.approvalPolicy ||
    composerPermissions?.settings.sandboxPolicy
      ? "Custom permissions"
      : "Permissions");
  const permissionPickerOptions = useMemo<CodexValuePickerOption[]>(
    () =>
      (composerPermissions?.options ?? []).map((option) => ({
        value: option.key,
        label: option.label,
        description: option.disabledReason
          ? `${option.description} (${option.disabledReason})`
          : option.description,
        disabled: !!option.disabledReason,
      })),
    [composerPermissions],
  );

  const controls: ToolbarControl[] = [
    {
      key: "model",
      label: selectedModelId
        ? (filteredModels.find((model) => model.id === selectedModelId)
            ?.displayName ?? selectedModelId)
        : modelValueLabel,
      render: (ref) => (
        <ModelPicker
          ref={ref}
          value={selectedModelId}
          defaultLabel={modelControlLabel}
          defaultValueLabel={modelValueLabel}
          models={filteredModels}
          onChange={onModel}
          onRefresh={onRefresh}
          refreshing={fetchingModels}
          tone="strong"
        />
      ),
    },
    {
      key: "effort",
      label: selectedEffort || effortValueLabel,
      render: (ref) => (
        <CodexValuePicker
          ref={ref}
          value={selectedEffort}
          defaultLabel={effortControlLabel}
          defaultValueLabel={effortValueLabel}
          options={effortPickerOptions}
          onChange={onEffort}
          inputAriaLabel="Reasoning effort"
          inputPlaceholder="Search or enter a reasoning mode"
          tone="muted"
        />
      ),
    },
  ];
  if (permissionPickerOptions.length) {
    const choose = (value: string) => {
      if (!value) return;
      const option = composerPermissions?.options.find(
        (entry) => entry.key === value,
      );
      let selection: CodexPermissionSelection;
      if (option) {
        if (option.isCurrent || option.disabledReason) {
          return;
        }
        selection = {
          profileId: option.profileId,
          approvalPolicy: option.approvalPolicy,
          approvalsReviewer: option.approvalsReviewer,
        };
      } else {
        // A custom value takes `/permissions` arguments.
        try {
          selection = parsePermissionArgs(value);
        } catch (error) {
          onError(error instanceof Error ? error.message : String(error));
          return;
        }
      }
      if (
        (option?.requiresConfirmation ||
          selection.profileId === ":danger-full-access") &&
        !window.confirm(FULL_ACCESS_CONFIRMATION)
      ) {
        return;
      }
      onPermission(selection, value);
    };
    controls.push({
      key: "permissions",
      label: permissionValueLabel,
      render: (ref) => (
        <CodexValuePicker
          ref={ref}
          value={currentPermissionOption?.key ?? ""}
          defaultLabel={permissionValueLabel}
          options={permissionPickerOptions}
          onChange={choose}
          noDefaultOption
          choicesOnly={!card.sessionId}
          tone="strong"
          disabled={applyingPermissions}
          inputAriaLabel="Permissions"
          inputPlaceholder={
            card.sessionId
              ? "Search or enter a permission profile"
              : "Search permissions"
          }
        />
      ),
    });
  }
  if (availableServiceTiers.length) {
    controls.push({
      key: "tier",
      label:
        availableServiceTiers.find((t) => t.id === serviceTier)?.name ??
        (serviceTier === "default" ? "Standard speed" : "Default speed"),
      render: () => (
        <ServiceTierSelect
          tiers={availableServiceTiers}
          value={serviceTier}
          onChange={onServiceTier}
        />
      ),
    });
  }
  return <ComposerCard {...card} ref={ref} controls={controls} />;
}
