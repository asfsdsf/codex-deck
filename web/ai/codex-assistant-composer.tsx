import { useEffect, useRef, useState } from "react";
import type {
  CodexCollaborationModeOption,
  CodexConfigDefaultsResponse,
  CodexModelOption,
  CodexPermissionSnapshot,
  CodexSessionContextResponse,
} from "@codex-deck/api";
import { serviceTierOverride } from "../../api/service-tiers";
import {
  fetchCodexModels,
  getCodexConfigDefaults,
  getCodexPermissions,
  getSessionContext,
  listCodexModels,
  listCodexCollaborationModes,
  previewCodexPermissions,
  setCodexPermissions,
} from "../api";
import { apiCodexHomeId } from "../codex-home-scope";
import { CodexComposerCard } from "../components/codex-composer-card";
import type { ComposerCardHandle } from "../components/composer-card";
import MessageComposer, {
  type MessageComposerSubmitPayload,
} from "../components/message-composer";
import VoiceSessionBar from "../components/voice-session-bar";
import VoiceSettings from "../components/voice-settings";
import { getVoiceController } from "../voice/voice-controller";
import { composerAudioInput } from "../voice/voice-support";
import {
  getCollaborationModeRequestValue,
  getEffectiveModelId,
  getEffectiveReasoningEffort,
  mergeCodexModels,
} from "../session-config-utils";
import type { NativeComposerProps } from "./ai-composer";
import { messageOf } from "./assistant";

/** A separate set of controls per destination. Never read the selection of
 * the main workspace, which can be showing another thread or another home. */
export function CodexAssistantComposer({
  home,
  view,
  composer,
  cwd,
  onSend,
  onError,
  onJump,
}: NativeComposerProps & { cwd: string | null; onJump(): void }) {
  const card = useRef<ComposerCardHandle>(null);
  const [models, setModels] = useState<CodexModelOption[]>([]);
  const [modes, setModes] = useState<CodexCollaborationModeOption[]>([]);
  const [configDefaults, setDefaults] = useState<CodexConfigDefaultsResponse>({
    model: null,
    reasoningEffort: null,
    planModeReasoningEffort: null,
  });
  const [fetching, setFetching] = useState(false);
  const [selectedModelId, setModel] = useState("");
  const [selectedEffort, setEffort] = useState("");
  const [serviceTier, setTier] = useState("");
  const [plan, setPlan] = useState(false);
  const [context, setContext] = useState<CodexSessionContextResponse | null>(
    null,
  );
  const [permissions, setPermissions] =
    useState<CodexPermissionSnapshot | null>(null);
  const [applying, setApplying] = useState(false);
  const [permissionKey, setPermissionKey] = useState<string>();
  const [voiceSettings, setVoiceSettings] = useState(false);
  const sessionId = view?.session ?? null;
  const homeId = home.id;
  const lastTurn = view?.turns.at(-1);
  const sameHome = apiCodexHomeId() === homeId;
  useEffect(() => {
    if (!home.available) return;
    let current = true;
    // Each capability is optional. An older home may lack collaboration modes.
    void listCodexModels(homeId)
      .then((loaded) => {
        if (current) setModels((old) => mergeCodexModels(loaded, old));
      })
      .catch(() => {});
    void listCodexCollaborationModes(homeId)
      .then((loaded) => {
        if (current) setModes(loaded);
      })
      .catch(() => {});
    void getCodexConfigDefaults(homeId)
      .then((loaded) => {
        if (current) setDefaults(loaded);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [homeId, home.available]);

  useEffect(() => {
    setPermissionKey(undefined);
    setVoiceSettings(false);
    setPermissions(null);
    if (!home.available || view === undefined) return;
    let current = true;
    const lookup = sessionId
      ? getCodexPermissions(sessionId, { homeId, resume: false })
      : previewCodexPermissions(homeId, cwd);
    void lookup
      .then((value) => {
        if (current) setPermissions(value);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [homeId, home.available, sessionId, cwd, view === undefined]);

  useEffect(() => {
    if (!sessionId) {
      setContext(null);
      return;
    }
    let current = true;
    void getSessionContext(sessionId, homeId)
      .then((data) => {
        if (current) setContext(data);
      })
      .catch(() => {
        if (current) setContext(null);
      });
    return () => {
      current = false;
    };
  }, [homeId, sessionId, lastTurn?.id, lastTurn?.status]);

  const hasPlanMode = !modes.length || modes.some((m) => m.mode === "plan");
  const selectedModeKey = plan && hasPlanMode ? "plan" : "default";
  const selectedModeOption =
    modes.find((m) => m.mode === selectedModeKey) ?? null;
  const effectiveModelId = getEffectiveModelId({
    selectedModelId,
    selectedModeOption,
    models,
    configDefaults,
  });
  const effectiveReasoningEffort = getEffectiveReasoningEffort({
    selectedEffort,
    selectedModeKey,
    selectedModeOption,
    models,
    configDefaults,
    effectiveModelId,
  });
  const currentModel = models.find((model) => model.id === effectiveModelId);
  useEffect(() => setTier(""), [effectiveModelId]);
  const refreshModels = async () => {
    if (fetching) return;
    setFetching(true);
    onError("");
    try {
      const loaded = await fetchCodexModels(view?.cwd ?? cwd, homeId);
      setModels((old) => mergeCodexModels(old, loaded));
    } catch (cause) {
      onError(messageOf(cause));
    } finally {
      setFetching(false);
    }
  };
  const submit = (
    message: MessageComposerSubmitPayload,
    action: "send" | "interrupt" = "send",
  ) => {
    if (applying || composer.isSendingLocked) return Promise.resolve(false);
    const collaborationMode = getCollaborationModeRequestValue({
      selectedModeKey,
      selectedModeOption,
      effectiveModelId,
      effectiveReasoningEffort,
    });
    if (selectedModeKey === "plan" && !collaborationMode) {
      onError("Select a model before sending in Plan mode.");
      return Promise.resolve(false);
    }
    return onSend(
      message,
      {
        model: effectiveModelId ?? undefined,
        effort: effectiveReasoningEffort ?? undefined,
        serviceTier: serviceTierOverride(currentModel, serviceTier),
        collaborationMode,
        permissionKey: sessionId ? undefined : permissionKey,
      },
      action,
    );
  };
  const toggleVoice = async () => {
    if (!sessionId) {
      onError("Send your first message to start a session before using voice.");
      return false;
    }
    if (!sameHome) {
      onError("Open the session to use voice in " + home.label + ".");
      return false;
    }
    void getVoiceController().toggle(sessionId);
    return true;
  };
  const availablePermissions =
    permissions?.settings.threadId === (sessionId ?? "") ? permissions : null;
  return (
    <>
      {sameHome && sessionId && (
        <>
          <VoiceSessionBar
            threadId={sessionId}
            working={!!view?.running}
            onStartVoice={() => void toggleVoice()}
            onOpenSettings={() => setVoiceSettings((open) => !open)}
          />
          {voiceSettings && (
            <div className="max-h-[36cqh] overflow-auto px-3 py-2">
              <button
                type="button"
                className="mb-1 text-xs"
                onClick={() => setVoiceSettings(false)}
              >
                Close voice settings
              </button>
              <VoiceSettings threadId={sessionId} />
            </div>
          )}
        </>
      )}
      <CodexComposerCard
        defaultExpanded
        ref={card}
        sessionId={sessionId}
        plan={{
          available: hasPlanMode,
          plan: selectedModeKey === "plan",
          custom: false,
          title: hasPlanMode
            ? "Toggle Plan mode"
            : "Plan mode is unavailable for this session",
          onToggle: () => setPlan((current) => !current),
        }}
        models={models}
        selectedModelId={selectedModelId}
        effectiveModelId={effectiveModelId}
        onModel={setModel}
        fetchingModels={fetching}
        onRefresh={refreshModels}
        selectedEffort={selectedEffort}
        effectiveReasoningEffort={effectiveReasoningEffort}
        onEffort={setEffort}
        serviceTier={serviceTier}
        onServiceTier={setTier}
        permissions={availablePermissions}
        applyingPermissions={applying}
        onPermission={async (selection, key) => {
          if (!sessionId) {
            setPermissionKey(key);
            setPermissions(
              (snapshot) =>
                snapshot && {
                  ...snapshot,
                  options: snapshot.options.map((option) => ({
                    ...option,
                    isCurrent: option.key === key,
                  })),
                },
            );
            return;
          }
          setApplying(true);
          onError("");
          try {
            setPermissions(
              await setCodexPermissions(sessionId, selection, homeId),
            );
          } catch (cause) {
            onError(messageOf(cause));
          } finally {
            setApplying(false);
          }
        }}
        onError={onError}
        meter={
          context?.sessionId === sessionId
            ? context
            : {
                contextLeftPercent: null,
                usedTokens: null,
                modelContextWindow: null,
                tokenUsage: null,
              }
        }
        renderComposer={(layout) => (
          <MessageComposer
            {...composer}
            {...layout}
            isSendingLocked={composer.isSendingLocked || applying}
            audioInput={composerAudioInput(
              models,
              selectedModelId,
              selectedModeOption?.model,
            )}
            slashCommands={[
              { name: "/model", description: "Choose a model" },
              ...(hasPlanMode
                ? [{ name: "/plan", description: "Toggle Plan mode" }]
                : []),
              ...(availablePermissions?.options.length
                ? [
                    {
                      name: "/permissions",
                      description: "Choose a permission profile",
                    },
                  ]
                : []),
              ...(sessionId
                ? [
                    { name: "/mention", description: "Mention a file" },
                    { name: "/open", description: "Open the full session" },
                  ]
                : []),
              ...(sessionId && sameHome
                ? [
                    {
                      name: "/voice",
                      description: "Start or stop a voice conversation",
                    },
                  ]
                : []),
            ]}
            onRunSlashCommand={async (name) => {
              if (name === "/plan") {
                setPlan((value) => !value);
                return true;
              }
              if (name === "/voice") return toggleVoice();
              if (name === "/open") {
                onJump();
                return true;
              }
              return card.current?.openControl(name.slice(1)) ?? false;
            }}
            onSendMessage={submit}
            onInterruptAndSend={(message) => submit(message, "interrupt")}
          />
        )}
      />
    </>
  );
}
